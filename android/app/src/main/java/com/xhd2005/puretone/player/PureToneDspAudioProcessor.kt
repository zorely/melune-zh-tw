package com.xhd2005.puretone.player

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan
import kotlin.math.tanh

/**
 * Pure software DSP processor driven by [HiResDspAudioSink] in front of ExoPlayer's
 * [androidx.media3.exoplayer.audio.DefaultAudioSink].
 *
 * True 24-bit path (v2.4): high-resolution input (PCM float / 24-bit / 32-bit,
 * little- or big-endian) is output as PCM float so the low bits of a 24-bit
 * file survive to the AudioTrack — a 24-bit integer is exactly representable
 * in float32, so flat conversion is bit-exact. 16-bit (and 8-bit) input stays
 * 16-bit: the output container never pretends to add resolution the file
 * does not have. [outputEncodingOverride] lets the sink force 16-bit output
 * on devices without a float AudioTrack for the stream's rate/channels.
 *
 * Replaces OEM Android [android.media.audiofx.Equalizer] / [android.media.audiofx.BassBoost] /
 * [android.media.audiofx.LoudnessEnhancer] to achieve:
 * 1. Mathematically zero-pop preset & loudness switching (35ms dual-bank cosine crossfade).
 * 2. True ITU-R BS.1770-4 K-weighted loudness measurement with bidirectional AGC
 *    (-15.9 dB attenuation .. +11.0 dB boost), 22ms fast attack / 2.0s smooth release,
 *    per-track initial gain pre-seeding, and real-time telemetry reporting.
 * 3. Transparent -0.3 dBFS soft-knee tanh limiter so peaks never digitally clip or crackle.
 * 4. True Bit-Perfect passthrough when preset == "flat" and volumeLeveling == false.
 */
@OptIn(UnstableApi::class)
class PureToneDspAudioProcessor : BaseAudioProcessor() {

    data class LoudnessSnapshot(
        val measuredLufs: Double,
        val targetLufs: Double,
        val appliedGainDb: Double,
        val levelingEnabled: Boolean,
        val integratedLufs: Double,
    )

    internal class BiquadCoeffs(
        var b0: Double = 1.0,
        var b1: Double = 0.0,
        var b2: Double = 0.0,
        var a1: Double = 0.0,
        var a2: Double = 0.0,
    ) {
        fun setIdentity() {
            b0 = 1.0
            b1 = 0.0
            b2 = 0.0
            a1 = 0.0
            a2 = 0.0
        }

        fun copyFrom(other: BiquadCoeffs) {
            b0 = other.b0
            b1 = other.b1
            b2 = other.b2
            a1 = other.a1
            a2 = other.a2
        }
    }

    private class BiquadChannelBank(bandCount: Int) {
        val z1 = DoubleArray(bandCount)
        val z2 = DoubleArray(bandCount)

        fun reset() {
            z1.fill(0.0)
            z2.fill(0.0)
        }

        fun processSample(input: Double, coeffs: Array<BiquadCoeffs>): Double {
            var x = input
            for (b in coeffs.indices) {
                val c = coeffs[b]
                val y = c.b0 * x + z1[b]
                z1[b] = c.b1 * x - c.a1 * y + z2[b]
                z2[b] = c.b2 * x - c.a2 * y
                x = y
            }
            return x
        }
    }

    private class CascadedBiquad {
        private var s0z1 = 0.0
        private var s0z2 = 0.0
        private var s1z1 = 0.0
        private var s1z2 = 0.0

        fun reset() {
            s0z1 = 0.0
            s0z2 = 0.0
            s1z1 = 0.0
            s1z2 = 0.0
        }

        fun processSample(input: Double, c: BiquadCoeffs): Double {
            val y0 = c.b0 * input + s0z1
            s0z1 = c.b1 * input - c.a1 * y0 + s0z2
            s0z2 = c.b2 * input - c.a2 * y0
            val y1 = c.b0 * y0 + s1z1
            s1z1 = c.b1 * y0 - c.a1 * y1 + s1z2
            s1z2 = c.b2 * y0 - c.a2 * y1
            return y1
        }
    }

    @Volatile
    private var desiredPreset: String = "flat"

    @Volatile
    private var desiredCustomBands: DoubleArray = DoubleArray(BAND_FREQS_HZ.size) { 0.0 }

    private val customBandsVersion = AtomicInteger(0)
    private var appliedCustomBandsVersion = -1

    @Volatile
    private var desiredLeveling: Boolean = false

    @Volatile
    private var desiredOutputGainDb: Double = 0.0

    @Volatile
    private var desiredTargetLufs: Double = DEFAULT_TARGET_LUFS

    @Volatile
    private var desiredInitialGainDb: Double = 0.0

    @Volatile
    private var lastMeasuredLufs: Double = DEFAULT_TARGET_LUFS

    @Volatile
    private var lastAppliedGainDb: Double = 0.0

    @Volatile
    private var lastIntegratedLufs: Double = -70.0

    private val configVersion = AtomicInteger(0)
    private val trackResetVersion = AtomicInteger(0)
    private val processedFrames = AtomicLong(0L)
    private var appliedVersion = -1
    private var appliedTrackResetVersion = -1

    fun getProcessedFrames(): Long = processedFrames.get()

    /**
     * Forces the output encoding chosen in [onConfigure] (PCM float or
     * 16-bit). Set by [HiResDspAudioSink] before [configure] when the device
     * cannot open a float AudioTrack for this stream; null = automatic
     * (high-resolution input -> float, otherwise 16-bit).
     */
    @Volatile
    internal var outputEncodingOverride: Int? = null

    private var appliedOutputEncodingOverride: Int? = null

    private var currentPreset: String = "flat"
    private var currentTargetLufs: Double = DEFAULT_TARGET_LUFS
    private var activeBankIndex: Int = 0
    private val bankCoeffs: Array<Array<BiquadCoeffs>> = Array(2) {
        Array(ParametricEqPreset.MAX_BANDS) { BiquadCoeffs() }
    }
    private var channelBanks: Array<Array<BiquadChannelBank>> = emptyArray()

    // ITU-R BS.1770-4 K-weighting analysis side-chain (never alters audio path directly)
    private val kWeightCoeffs: Array<BiquadCoeffs> = Array(2) { BiquadCoeffs() }
    private var kWeightBanks: Array<BiquadChannelBank> = emptyArray()

    // Dual-bank crossfade state (35ms cosine equal-power ramp for mathematically click-free switch)
    private var crossfadeTotalFrames: Int = 1543
    private var crossfadeRemainingFrames: Int = 0

    // Per-sample smoothed makeup gain (linear)
    private var currentMakeupLinear: Double = 1.0
    private var startMakeupLinear: Double = 1.0
    private var targetMakeupLinear: Double = 1.0

    // Per-sample smoothed loudness leveling wet factor (0.0 .. 1.0)
    private var currentLevelerWet: Double = 0.0
    private var targetLevelerWet: Double = 0.0
    private var levelerWetStep: Double = 0.001

    // Smooth stereo stage width factor for "live" preset (0.0 .. 1.0)
    private var currentLiveWidthWet: Double = 0.0
    private var targetLiveWidthWet: Double = 0.0

    // Smooth output loudness compensation gain (0.0 .. +6.0 dB)
    private var currentOutputGainLinear: Double = 1.0
    private var targetOutputGainLinear: Double = 1.0

    // Uniformly partitioned overlap-add FFT stereo spatial convolver (.irs / .wav)
    private val convolver = ConvolverDsp()
    private val convolverFramePair = DoubleArray(2)

    // ---- v2.6: parametric EQ / compressor / pitch / dither / reverb ----
    enum class EqMode { GRAPHIC, PARAMETRIC }

    @Volatile
    private var desiredEqMode: EqMode = EqMode.GRAPHIC
    private var appliedEqMode: EqMode = EqMode.GRAPHIC

    @Volatile
    private var desiredParametric: ParametricEqPreset = ParametricEqPreset()
    private val parametricVersion = AtomicInteger(0)
    private var appliedParametricVersion = -1

    private var currentEqInputLinear: Double = 1.0
    private var targetEqInputLinear: Double = 1.0
    private var currentEqOutputLinear: Double = 1.0
    private var targetEqOutputLinear: Double = 1.0

    val compressor = CompressorDsp()
    val pitchShifter = PitchShifterDsp()

    // ---- v2.7: crossfeed / balance / mono / ReplayGain / bit-perfect ----
    val crossfeed = CrossfeedDsp()

    @Volatile
    var balance: Double = 0.0
        private set

    @Volatile
    var monoEnabled: Boolean = false
        private set

    /** ReplayGain applied gain (dB); null = no RG tag / mode off. */
    @Volatile
    var replayGainAppliedDb: Double? = null
        private set

    @Volatile
    var replayGainMode: String = "off"
        private set

    /** USB bit-perfect: bypass the whole DSP chain (decided by service). */
    @Volatile
    var bitPerfectBypass: Boolean = false
        private set

    /** DoP passthrough (v2.8): 24-bit DoP frames must reach the DAC untouched. */
    @Volatile
    var dopPassthrough: Boolean = false

    /**
     * Spectrum visualisation tap (v1.0.1): read-only FFT over the input PCM,
     * fed only while the user enabled the Now Playing bars. No microphone
     * permission involved — the frames are already here. DoP frames are
     * skipped (they are DSD markers, not PCM).
     */
    private val spectrumTap = SpectrumTap()

    @Volatile
    private var spectrumTapEnabled: Boolean = false

    fun setSpectrumTapEnabled(enabled: Boolean) {
        spectrumTapEnabled = enabled
        if (!enabled) spectrumTap.reset()
    }

    fun spectrumSnapshot(): SpectrumTap.Snapshot = spectrumTap.snapshot()

    fun setCrossfeed(enabled: Boolean, strengthDb: Double, cutoffHz: Int) {
        crossfeed.enabled = enabled
        crossfeed.strengthDb = strengthDb
        crossfeed.cutoffHz = cutoffHz.toDouble()
        configVersion.incrementAndGet()
    }

    fun setBalance(value: Double) {
        balance = if (value.isFinite()) value.coerceIn(-1.0, 1.0) else 0.0
        configVersion.incrementAndGet()
    }

    fun setMonoEnabled(enabled: Boolean) {
        monoEnabled = enabled
        configVersion.incrementAndGet()
    }

    fun setReplayGain(mode: String, appliedDb: Double?) {
        replayGainMode = mode
        replayGainAppliedDb = appliedDb?.takeIf { it.isFinite() }?.coerceIn(-24.0, 24.0)
        configVersion.incrementAndGet()
    }

    fun setBitPerfectBypass(enabled: Boolean) {
        bitPerfectBypass = enabled
        configVersion.incrementAndGet()
    }

    @Volatile
    var tpdfDitherEnabled: Boolean = false
    private val tpdfDither = TpdfDither()

    @Volatile
    var activeReverbId: String = ""
        private set

    data class DspSnapshot(
        val eqMode: String,
        val eqPreset: String,
        val parametricBandCount: Int,
        val parametricActiveBands: Int,
        val eqInputGainDb: Double,
        val eqOutputGainDb: Double,
        val compressorEnabled: Boolean,
        val compressorGainReductionDb: Double,
        val spatialActive: Boolean,
        val spatialEffectId: String,
        val reverbId: String,
        val levelingEnabled: Boolean,
        val outputGainDb: Double,
        val pitchRatio: Double,
        val ditherEnabled: Boolean,
        val processedFrames: Long,
        val crossfeedEnabled: Boolean = false,
        val crossfeedStrengthDb: Double = 0.0,
        val crossfeedCutoffHz: Int = 0,
        val balance: Double = 0.0,
        val monoEnabled: Boolean = false,
        val replayGainMode: String = "off",
        val replayGainAppliedDb: Double = 0.0,
        val bitPerfectBypass: Boolean = false,
    )

    fun snapshot(): DspSnapshot {
        val parametric = desiredParametric
        return DspSnapshot(
            eqMode = desiredEqMode.name.lowercase(),
            eqPreset = desiredPreset,
            parametricBandCount = parametric.bands.size,
            parametricActiveBands = parametric.bands.count { !it.isNeutral },
            eqInputGainDb = parametric.inputGainDb,
            eqOutputGainDb = parametric.outputGainDb,
            compressorEnabled = compressor.isActive(),
            compressorGainReductionDb = compressor.currentGainReductionDb,
            spatialActive = convolver.isActive(),
            spatialEffectId = convolver.getActiveEffectId(),
            reverbId = activeReverbId,
            levelingEnabled = desiredLeveling,
            outputGainDb = desiredOutputGainDb,
            pitchRatio = pitchShifter.ratio,
            ditherEnabled = tpdfDitherEnabled,
            processedFrames = processedFrames.get(),
            crossfeedEnabled = crossfeed.isActive(),
            crossfeedStrengthDb = crossfeed.strengthDb,
            crossfeedCutoffHz = crossfeed.cutoffHz.toInt(),
            balance = balance,
            monoEnabled = monoEnabled,
            replayGainMode = replayGainMode,
            replayGainAppliedDb = replayGainAppliedDb ?: 0.0,
            bitPerfectBypass = bitPerfectBypass,
        )
    }

    /** Switches to parametric EQ with [preset] (max 32 bands). */
    fun setParametricEq(preset: ParametricEqPreset) {
        desiredParametric = preset.sanitized()
        desiredEqMode = EqMode.PARAMETRIC
        parametricVersion.incrementAndGet()
        configVersion.incrementAndGet()
    }

    fun getParametricEq(): ParametricEqPreset = desiredParametric

    fun getEqMode(): EqMode = desiredEqMode

    fun setCompressorConfig(config: CompressorConfig) {
        compressor.config = config.sanitized()
        configVersion.incrementAndGet()
    }

    fun setPitchRatio(ratio: Double) {
        pitchShifter.ratio = if (ratio.isFinite()) ratio.coerceIn(0.5, 2.0) else 1.0
        configVersion.incrementAndGet()
    }

    fun setDitherEnabled(enabled: Boolean) {
        tpdfDitherEnabled = enabled
        configVersion.incrementAndGet()
    }

    /**
     * Algorithmic reverb: generates a synthetic impulse response and runs
     * it through the same convolver as spatial effects (mutually exclusive
     * with a loaded .irs — selecting one replaces the other, and the UI
     * says so). Returns false for an unknown preset id.
     */
    private var loadedReverbWetMix: Double = -1.0

    fun setReverbPreset(presetId: String, wetMix: Double): Boolean {
        val preset = ReverbPreset.fromId(presetId) ?: return false
        val cleanWet = if (wetMix.isFinite()) wetMix.coerceIn(0.0, 1.0) else 0.35
        // applyDspSettingsToDeck runs on every track load; regenerating a
        // multi-second IR each time would stall the main thread. Reuse the
        // loaded impulse when only the wet mix changed.
        if (activeReverbId == preset.id && convolver.isActive()) {
            if (kotlin.math.abs(cleanWet - loadedReverbWetMix) > 1e-4) {
                convolver.setWetMix(cleanWet)
                loadedReverbWetMix = cleanWet
            }
            configVersion.incrementAndGet()
            return true
        }
        val wav = ReverbIrGenerator.generateWavBytes(preset)
        val ok = convolver.loadImpulseBytes("reverb:${preset.id}", wav, cleanWet)
        if (ok) {
            activeReverbId = preset.id
            loadedReverbWetMix = cleanWet
        }
        configVersion.incrementAndGet()
        return ok
    }

    fun clearReverb() {
        if (activeReverbId.isNotEmpty()) {
            convolver.clearImpulse()
            activeReverbId = ""
            loadedReverbWetMix = -1.0
            configVersion.incrementAndGet()
        }
    }

    // BS.1770 K-weighted momentary power envelope + asymmetric bidirectional AGC
    private var kPowerEnvelope: Double = lufsToKMeanSqSum(DEFAULT_TARGET_LUFS)
    private var smoothedLevelerGain: Double = 1.0
    private var kAttackAlpha: Double = 0.001
    private var kMomentaryReleaseAlpha: Double = 0.0001
    private var gainDownAttackAlpha: Double = 0.001
    private var gainUpReleaseAlpha: Double = 0.00001
    private var gainFastInitialAlpha: Double = 0.0002
    private var framesSinceTrackReset: Long = 0L
    private var initialLockFrames: Long = 21600L

    // Gated integrated loudness accumulator for cross-session TrackLoudnessStore memory
    private var integratedKPowerSum: Double = 0.0
    private var integratedFrameCount: Long = 0L
    private var telemetryEmitCounter: Int = 0
    private var telemetryIntervalFrames: Int = 4800

    fun setPreset(preset: String) {
        val clean = sanitizePreset(preset)
        desiredEqMode = EqMode.GRAPHIC
        desiredPreset = clean
        desiredCustomBands = presetGainsDb(clean)
        configVersion.incrementAndGet()
    }

    fun setCustomEqBands(gainsDb: DoubleArray) {
        desiredEqMode = EqMode.GRAPHIC
        val clean = DoubleArray(BAND_FREQS_HZ.size) { idx ->
            val v = if (idx < gainsDb.size) gainsDb[idx] else 0.0
            if (v.isFinite()) v.coerceIn(-12.0, 12.0) else 0.0
        }
        desiredCustomBands = clean
        desiredPreset = if (clean.all { abs(it) < 0.05 }) "flat" else "custom"
        customBandsVersion.incrementAndGet()
        configVersion.incrementAndGet()
    }

    fun setSpatialImpulse(effectId: String, wavBytes: ByteArray?, wetMix: Double): Boolean {
        val ok = convolver.loadImpulseBytes(effectId, wavBytes, wetMix)
        if (ok && !effectId.startsWith("reverb:")) {
            activeReverbId = ""
            loadedReverbWetMix = -1.0
        }
        configVersion.incrementAndGet()
        return ok
    }

    fun setSpatialWetMix(wetMix: Double) {
        convolver.setWetMix(wetMix)
        configVersion.incrementAndGet()
    }

    fun clearSpatialEffect() {
        convolver.clearImpulse()
        activeReverbId = ""
        loadedReverbWetMix = -1.0
        configVersion.incrementAndGet()
    }

    fun setVolumeLeveling(enabled: Boolean) {
        if (desiredLeveling != enabled) {
            desiredLeveling = enabled
            configVersion.incrementAndGet()
        }
    }

    fun setOutputGainDb(gainDb: Double) {
        val clean = sanitizeOutputGainDb(gainDb)
        if (abs(desiredOutputGainDb - clean) > 1e-4) {
            desiredOutputGainDb = clean
            configVersion.incrementAndGet()
        }
    }

    fun getOutputGainDb(): Double = desiredOutputGainDb

    fun setTargetLufs(targetLufs: Double) {
        val clean = sanitizeTargetLufs(targetLufs)
        if (abs(desiredTargetLufs - clean) > 1e-4) {
            desiredTargetLufs = clean
            if (lastMeasuredLufs > NOISE_FLOOR_LUFS) {
                lastAppliedGainDb = (clean - lastMeasuredLufs).coerceIn(MIN_GAIN_DB, MAX_GAIN_DB)
            }
            configVersion.incrementAndGet()
        }
    }

    /**
     * Pre-seeds initial gain for an incoming track whose LUFS is already known from
     * [TrackLoudnessStore] or [TrackAcousticProbe], eliminating frame-0 volume jumps.
     */
    fun setTrackInitialGainDb(gainDb: Double) {
        desiredInitialGainDb = if (gainDb.isFinite()) gainDb.coerceIn(MIN_GAIN_DB, MAX_GAIN_DB) else 0.0
        trackResetVersion.incrementAndGet()
        configVersion.incrementAndGet()
    }

    /**
     * Convenience helper that derives frame-0 initial gain from a pre-measured track LUFS.
     */
    fun seedKnownTrackLoudness(measuredLufs: Double?) {
        if (measuredLufs == null || !measuredLufs.isFinite() || measuredLufs <= NOISE_FLOOR_LUFS || measuredLufs > 0.0) {
            setTrackInitialGainDb(0.0)
            return
        }
        val gainDb = (desiredTargetLufs - measuredLufs).coerceIn(MIN_GAIN_DB, MAX_GAIN_DB)
        lastMeasuredLufs = measuredLufs
        lastIntegratedLufs = measuredLufs
        lastAppliedGainDb = gainDb
        setTrackInitialGainDb(gainDb)
    }

    fun getPreset(): String = desiredPreset

    fun isVolumeLevelingEnabled(): Boolean = desiredLeveling

    fun getTargetLufs(): Double = desiredTargetLufs

    fun getLoudnessSnapshot(): LoudnessSnapshot {
        val enabled = desiredLeveling
        val target = desiredTargetLufs
        val measured = lastMeasuredLufs
        val applied = if (enabled) lastAppliedGainDb else 0.0
        return LoudnessSnapshot(
            measuredLufs = measured,
            targetLufs = target,
            appliedGainDb = applied,
            levelingEnabled = enabled,
            integratedLufs = lastIntegratedLufs,
        )
    }

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        val encoding = inputAudioFormat.encoding
        if (!isSupportedInputEncoding(encoding)) {
            throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
        }
        val outputEncoding = outputEncodingOverride ?: defaultOutputEncoding(encoding)
        if (outputEncoding != C.ENCODING_PCM_FLOAT && outputEncoding != C.ENCODING_PCM_16BIT &&
            outputEncoding != C.ENCODING_PCM_24BIT && outputEncoding != C.ENCODING_PCM_32BIT
        ) {
            throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
        }
        appliedOutputEncodingOverride = outputEncodingOverride
        val channels = inputAudioFormat.channelCount.coerceAtLeast(1)
        val sampleRate = inputAudioFormat.sampleRate.coerceAtLeast(8000)

        channelBanks = Array(2) {
            Array(channels) { BiquadChannelBank(ParametricEqPreset.MAX_BANDS) }
        }
        val kPair = computeKWeightingCoeffs(sampleRate.toDouble())
        kWeightCoeffs[0].copyFrom(kPair.first)
        kWeightCoeffs[1].copyFrom(kPair.second)
        kWeightBanks = Array(channels) { BiquadChannelBank(2) }

        crossfadeTotalFrames = (sampleRate * CROSSFADE_SECONDS).roundToInt().coerceAtLeast(128)
        levelerWetStep = 1.0 / crossfadeTotalFrames.toDouble()
        kAttackAlpha = 1.0 - exp(-1.0 / (sampleRate * LEVELER_ATTACK_SECONDS))
        kMomentaryReleaseAlpha = 1.0 - exp(-1.0 / (sampleRate * LEVELER_WINDOW_RELEASE_SECONDS))
        gainDownAttackAlpha = 1.0 - exp(-1.0 / (sampleRate * LEVELER_ATTACK_SECONDS))
        gainUpReleaseAlpha = 1.0 - exp(-1.0 / (sampleRate * LEVELER_RELEASE_SECONDS))
        gainFastInitialAlpha = 1.0 - exp(-1.0 / (sampleRate * 0.140))
        initialLockFrames = (sampleRate * 4.5).roundToInt().toLong()
        telemetryIntervalFrames = (sampleRate * 0.10).roundToInt().coerceAtLeast(512)

        // Initialize active bank directly to current desired settings (no stale state after format change)
        val preset = desiredPreset
        val leveling = desiredLeveling
        currentTargetLufs = desiredTargetLufs
        currentPreset = preset
        appliedEqMode = desiredEqMode
        activeBankIndex = 0
        if (appliedEqMode == EqMode.PARAMETRIC) {
            computeParametricCoeffs(desiredParametric, sampleRate.toDouble(), bankCoeffs[0])
        } else if (preset == "custom") {
            computeBandsCoeffs(desiredCustomBands, sampleRate.toDouble(), bankCoeffs[0])
        } else {
            computePresetCoeffs(preset, sampleRate.toDouble(), bankCoeffs[0])
        }
        computePresetCoeffs("flat", sampleRate.toDouble(), bankCoeffs[1])
        crossfadeRemainingFrames = 0
        targetMakeupLinear = if (appliedEqMode == EqMode.PARAMETRIC) {
            // Parametric mode: the preset's own input gain (preamp) is the
            // headroom control; no extra automatic attenuation on top.
            1.0
        } else {
            computeTargetEqHeadroomLinear(preset, bankCoeffs[0], sampleRate.toDouble())
        }
        targetEqInputLinear = if (appliedEqMode == EqMode.PARAMETRIC) {
            dbToLinear(desiredParametric.inputGainDb)
        } else {
            1.0
        }
        currentEqInputLinear = targetEqInputLinear
        targetEqOutputLinear = if (appliedEqMode == EqMode.PARAMETRIC) {
            dbToLinear(desiredParametric.outputGainDb)
        } else {
            1.0
        }
        currentEqOutputLinear = targetEqOutputLinear
        compressor.configure(sampleRate.toDouble())
        pitchShifter.configure(sampleRate.toDouble())
        crossfeed.configure(sampleRate.toDouble())
        currentMakeupLinear = targetMakeupLinear
        startMakeupLinear = targetMakeupLinear
        targetLevelerWet = if (leveling) 1.0 else 0.0
        currentLevelerWet = targetLevelerWet
        targetLiveWidthWet = if (sanitizePreset(preset) == "live") 1.0 else 0.0
        currentLiveWidthWet = targetLiveWidthWet
        targetOutputGainLinear = dbToLinear(computeEffectiveOutputGainDb(desiredOutputGainDb, leveling, currentTargetLufs))
        currentOutputGainLinear = targetOutputGainLinear
        convolver.configureSampleRate(sampleRate.toDouble())
        spectrumTap.configure(sampleRate)
        resetLoudnessState(resetTrackAccumulators = true)
        appliedVersion = configVersion.get()
        appliedCustomBandsVersion = customBandsVersion.get()
        appliedParametricVersion = parametricVersion.get()
        appliedTrackResetVersion = trackResetVersion.get()

        // Output encoding differs from input for high-resolution streams:
        // float out preserves every 24-bit value exactly, 16-bit in stays
        // 16-bit out. Sample rate / channel count pass through untouched.
        return AudioFormat(
            inputAudioFormat.sampleRate,
            inputAudioFormat.channelCount,
            outputEncoding,
        )
    }

    private fun resetLoudnessState(resetTrackAccumulators: Boolean) {
        val initDb = desiredInitialGainDb
        val seedGain = if (initDb.isFinite()) {
            dbToLinear(initDb).coerceIn(LEVELER_MIN_GAIN, LEVELER_MAX_GAIN)
        } else {
            1.0
        }
        smoothedLevelerGain = seedGain
        val impliedLufs = (currentTargetLufs - linearToDb(seedGain)).coerceIn(-60.0, 0.0)
        kPowerEnvelope = lufsToKMeanSqSum(impliedLufs)
        framesSinceTrackReset = 0L
        telemetryEmitCounter = 0
        lastMeasuredLufs = impliedLufs
        lastAppliedGainDb = linearToDb(seedGain)
        if (resetTrackAccumulators) {
            integratedKPowerSum = 0.0
            integratedFrameCount = 0L
            lastIntegratedLufs = if (abs(initDb) > 1e-4) impliedLufs else -70.0
        }
    }

    override fun onFlush() {
        spectrumTap.reset()
        for (bank in channelBanks) {
            for (ch in bank) ch.reset()
        }
        for (ch in kWeightBanks) ch.reset()
        convolver.reset()
        compressor.reset()
        pitchShifter.reset()
        crossfeed.reset()
        crossfadeRemainingFrames = 0
        currentMakeupLinear = targetMakeupLinear
        currentEqInputLinear = targetEqInputLinear
        currentEqOutputLinear = targetEqOutputLinear
        currentLevelerWet = targetLevelerWet
        currentLiveWidthWet = targetLiveWidthWet
        currentOutputGainLinear = targetOutputGainLinear
        resetLoudnessState(resetTrackAccumulators = false)
    }

    override fun onReset() {
        spectrumTap.reset()
        channelBanks = emptyArray()
        kWeightBanks = emptyArray()
        convolver.reset()
        compressor.reset()
        pitchShifter.reset()
        crossfadeRemainingFrames = 0
        appliedVersion = -1
        appliedCustomBandsVersion = -1
        appliedParametricVersion = -1
        appliedTrackResetVersion = -1
    }

    private fun syncPendingConfig(sampleRateHz: Double) {
        val tVer = trackResetVersion.get()
        val cVer = customBandsVersion.get()
        val pVer = parametricVersion.get()
        val ver = configVersion.get()
        if (ver == appliedVersion && cVer == appliedCustomBandsVersion &&
            pVer == appliedParametricVersion && tVer == appliedTrackResetVersion
        ) return
        appliedVersion = ver

        currentTargetLufs = desiredTargetLufs
        val nextPreset = desiredPreset
        val nextLeveling = desiredLeveling
        targetLevelerWet = if (nextLeveling) 1.0 else 0.0
        targetLiveWidthWet = if (nextPreset == "live") 1.0 else 0.0
        targetOutputGainLinear = dbToLinear(computeEffectiveOutputGainDb(desiredOutputGainDb, nextLeveling, currentTargetLufs))

        if (tVer != appliedTrackResetVersion) {
            appliedTrackResetVersion = tVer
            resetLoudnessState(resetTrackAccumulators = true)
        }

        val customChanged = cVer != appliedCustomBandsVersion
        appliedCustomBandsVersion = cVer
        val parametricChanged = pVer != appliedParametricVersion
        appliedParametricVersion = pVer
        val nextMode = desiredEqMode
        val modeChanged = nextMode != appliedEqMode
        targetEqInputLinear = if (nextMode == EqMode.PARAMETRIC) {
            dbToLinear(desiredParametric.inputGainDb)
        } else {
            1.0
        }
        targetEqOutputLinear = if (nextMode == EqMode.PARAMETRIC) {
            dbToLinear(desiredParametric.outputGainDb)
        } else {
            1.0
        }
        val eqChanged = modeChanged ||
            (nextMode == EqMode.PARAMETRIC && parametricChanged) ||
            (nextMode == EqMode.GRAPHIC &&
                (nextPreset != currentPreset || (nextPreset == "custom" && customChanged)))
        if (eqChanged) {
            val incomingBank = 1 - activeBankIndex
            when {
                nextMode == EqMode.PARAMETRIC ->
                    computeParametricCoeffs(desiredParametric, sampleRateHz, bankCoeffs[incomingBank])
                nextPreset == "custom" ->
                    computeBandsCoeffs(desiredCustomBands, sampleRateHz, bankCoeffs[incomingBank])
                else ->
                    computePresetCoeffs(nextPreset, sampleRateHz, bankCoeffs[incomingBank])
            }
            if (channelBanks.size == 2) {
                for (ch in channelBanks[incomingBank]) ch.reset()
            }
            startMakeupLinear = currentMakeupLinear
            targetMakeupLinear = if (nextMode == EqMode.PARAMETRIC) {
                1.0
            } else {
                computeTargetEqHeadroomLinear(nextPreset, bankCoeffs[incomingBank], sampleRateHz)
            }
            currentPreset = nextPreset
            appliedEqMode = nextMode
            crossfadeRemainingFrames = crossfadeTotalFrames
        }
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return

        val format = inputAudioFormat
        val inputEncoding = format.encoding
        val outputEncoding = outputAudioFormat.encoding
        val channels = format.channelCount.coerceAtLeast(1)
        val sampleRate = format.sampleRate.coerceAtLeast(8000).toDouble()
        val inputFrameBytes = channels * bytesPerSample(inputEncoding)
        val outputFrameBytes = channels * bytesPerSample(outputEncoding)
        val frameCount = remaining / inputFrameBytes
        processedFrames.addAndGet(frameCount.toLong())
        syncPendingConfig(sampleRate)

        // Media3 PCM buffers are little-endian; big-endian encodings are
        // read byte-by-byte below, so forcing the order is safe for both.
        inputBuffer.order(ByteOrder.LITTLE_ENDIAN)

        // True Bit-Perfect passthrough when flat EQ + spatial OFF + leveling
        // OFF + 0dB output gain + no active transitions. The soft limiter in
        // processFrameInPlace must not touch a flat stream either: a flat
        // 24-bit -> float conversion is exact integer-to-float scaling with
        // no limiter, EQ or gain in between.
        val parametricFlat = appliedEqMode == EqMode.PARAMETRIC &&
            desiredParametric.bands.all { it.isNeutral } &&
            abs(desiredParametric.inputGainDb) < 0.01 &&
            abs(desiredParametric.outputGainDb) < 0.01
        val eqFlat = if (appliedEqMode == EqMode.PARAMETRIC) {
            parametricFlat
        } else {
            currentPreset == "flat"
        }
        val isBitPerfect = dopPassthrough || bitPerfectBypass || (eqFlat &&
            !convolver.isActive() &&
            !compressor.isActive() &&
            !pitchShifter.isActive() &&
            !crossfeed.isActive() &&
            abs(balance) < 0.005 &&
            !monoEnabled &&
            replayGainAppliedDb == null &&
            !(tpdfDitherEnabled && outputEncoding == C.ENCODING_PCM_16BIT &&
                inputEncoding != C.ENCODING_PCM_16BIT) &&
            crossfadeRemainingFrames == 0 &&
            targetLevelerWet == 0.0 &&
            currentLevelerWet == 0.0 &&
            targetLiveWidthWet == 0.0 &&
            currentLiveWidthWet == 0.0 &&
            abs(targetOutputGainLinear - 1.0) < 1e-6 &&
            abs(currentOutputGainLinear - 1.0) < 1e-6 &&
            abs(currentMakeupLinear - 1.0) < 1e-6)

        if (spectrumTapEnabled && !dopPassthrough && frameCount > 0) {
            // Read-only tap on a duplicate: the real buffer position and the
            // bit-perfect copy below are untouched.
            val tapBuffer = inputBuffer.duplicate()
            tapBuffer.order(ByteOrder.LITTLE_ENDIAN)
            val mono = FloatArray(frameCount)
            for (frame in 0 until frameCount) {
                var sum = 0.0
                for (c in 0 until channels) {
                    sum += decodeSample(tapBuffer, inputEncoding)
                }
                mono[frame] = (sum / channels).toFloat()
            }
            spectrumTap.feed(mono, frameCount)
        }

        val trailingBytes = remaining - frameCount * inputFrameBytes
        val outputSize = frameCount * outputFrameBytes +
            if (inputEncoding == outputEncoding) trailingBytes else 0
        val out = replaceOutputBuffer(outputSize)
        out.order(ByteOrder.LITTLE_ENDIAN)

        when {
            isBitPerfect && inputEncoding == outputEncoding -> {
                out.put(inputBuffer)
            }
            isBitPerfect -> {
                repeat(frameCount * channels) {
                    convertSampleExact(inputBuffer, inputEncoding, out, outputEncoding)
                }
                // Trailing partial-frame bytes cannot be converted; renderer
                // buffers are frame-aligned, so this only drops corruption.
                inputBuffer.position(inputBuffer.limit())
            }
            else -> {
                val frameBuf = DoubleArray(channels)
                repeat(frameCount) {
                    for (c in 0 until channels) {
                        frameBuf[c] = decodeSample(inputBuffer, inputEncoding)
                    }
                    processFrameInPlace(frameBuf, channels)
                    for (c in 0 until channels) {
                        encodeSample(out, outputEncoding, frameBuf[c])
                    }
                }
                inputBuffer.position(inputBuffer.limit())
            }
        }
        out.flip()
    }

    /** Reads one sample as a Double in [-1.0, 1.0). */
    private fun decodeSample(input: ByteBuffer, encoding: Int): Double {
        return when (encoding) {
            C.ENCODING_PCM_FLOAT -> input.getFloat().toDouble()
            C.ENCODING_PCM_32BIT -> input.getInt().toDouble() / 2147483648.0
            C.ENCODING_PCM_32BIT_BIG_ENDIAN -> readInt32BigEndian(input).toDouble() / 2147483648.0
            C.ENCODING_PCM_24BIT -> readInt24LittleEndian(input).toDouble() / 8388608.0
            C.ENCODING_PCM_24BIT_BIG_ENDIAN -> readInt24BigEndian(input).toDouble() / 8388608.0
            C.ENCODING_PCM_16BIT_BIG_ENDIAN -> readInt16BigEndian(input).toDouble() / 32768.0
            C.ENCODING_PCM_8BIT -> ((input.get().toInt() and 0xFF) - 128).toDouble() / 128.0
            else -> input.getShort().toDouble() / 32768.0
        }
    }

    /** Writes one processed sample (float / 16 / 24 packed / 32-bit). */
    private fun encodeSample(output: ByteBuffer, encoding: Int, value: Double) {
        if (encoding == C.ENCODING_PCM_FLOAT) {
            output.putFloat(value.toFloat())
        } else if (encoding == C.ENCODING_PCM_24BIT) {
            val scaled = (value * 8388607.0).roundToInt().coerceIn(-8388608, 8388607)
            output.put((scaled and 0xFF).toByte())
            output.put(((scaled shr 8) and 0xFF).toByte())
            output.put(((scaled shr 16) and 0xFF).toByte())
        } else if (encoding == C.ENCODING_PCM_32BIT) {
            val scaled = (value * 2147483647.0).toLong().coerceIn(-2147483648L, 2147483647L)
            output.putInt(scaled.toInt())
        } else if (tpdfDitherEnabled) {
            output.putShort(tpdfDither.quantize16(value).toShort())
        } else {
            val scaled = (value * 32767.0).roundToInt().coerceIn(-32768, 32767)
            output.putShort(scaled.toShort())
        }
    }

    /**
     * Flat (no DSP) format conversion with no limiter/gain. 24-bit -> float
     * is exact: every 24-bit integer divided by 2^23 is representable in
     * float32, low bits included. High-resolution -> 16-bit (float AudioTrack
     * unavailable) rounds to nearest instead of truncating.
     */
    private fun convertSampleExact(
        input: ByteBuffer,
        inputEncoding: Int,
        output: ByteBuffer,
        outputEncoding: Int,
    ) {
        if (outputEncoding == C.ENCODING_PCM_24BIT || outputEncoding == C.ENCODING_PCM_32BIT) {
            // Exact integer scaling through Double (53-bit mantissa covers
            // 32-bit integers exactly).
            encodeSample(output, outputEncoding, decodeSample(input, inputEncoding))
            return
        }
        if (outputEncoding == C.ENCODING_PCM_FLOAT) {
            val value = when (inputEncoding) {
                C.ENCODING_PCM_24BIT -> readInt24LittleEndian(input).toFloat() / 8388608.0f
                C.ENCODING_PCM_24BIT_BIG_ENDIAN -> readInt24BigEndian(input).toFloat() / 8388608.0f
                C.ENCODING_PCM_32BIT -> input.getInt().toFloat() / 2147483648.0f
                C.ENCODING_PCM_32BIT_BIG_ENDIAN -> readInt32BigEndian(input).toFloat() / 2147483648.0f
                C.ENCODING_PCM_16BIT_BIG_ENDIAN -> readInt16BigEndian(input).toFloat() / 32768.0f
                C.ENCODING_PCM_8BIT -> ((input.get().toInt() and 0xFF) - 128).toFloat() / 128.0f
                else -> input.getShort().toFloat() / 32768.0f
            }
            output.putFloat(value)
        } else {
            val value16 = when (inputEncoding) {
                C.ENCODING_PCM_FLOAT -> {
                    val clamped = input.getFloat().coerceIn(-1.0f, 1.0f)
                    (clamped * 32768.0f).roundToInt().coerceIn(-32768, 32767)
                }
                C.ENCODING_PCM_24BIT -> ((readInt24LittleEndian(input) + 128) shr 8)
                    .coerceIn(-32768, 32767)
                C.ENCODING_PCM_24BIT_BIG_ENDIAN -> ((readInt24BigEndian(input) + 128) shr 8)
                    .coerceIn(-32768, 32767)
                C.ENCODING_PCM_32BIT -> (((input.getInt().toLong() + 32768L) shr 16).toInt())
                    .coerceIn(-32768, 32767)
                C.ENCODING_PCM_32BIT_BIG_ENDIAN ->
                    (((readInt32BigEndian(input).toLong() + 32768L) shr 16).toInt())
                        .coerceIn(-32768, 32767)
                C.ENCODING_PCM_16BIT_BIG_ENDIAN -> readInt16BigEndian(input)
                C.ENCODING_PCM_8BIT -> ((input.get().toInt() and 0xFF) - 128) shl 8
                else -> input.getShort().toInt()
            }
            output.putShort(value16.toShort())
        }
    }

    private fun readInt24LittleEndian(input: ByteBuffer): Int {
        val b0 = input.get().toInt() and 0xFF
        val b1 = input.get().toInt() and 0xFF
        val b2 = input.get().toInt() // Keep sign bit on high byte
        return b0 or (b1 shl 8) or (b2 shl 16)
    }

    private fun readInt24BigEndian(input: ByteBuffer): Int {
        val b0 = input.get().toInt() // Keep sign bit on high byte
        val b1 = input.get().toInt() and 0xFF
        val b2 = input.get().toInt() and 0xFF
        return (b0 shl 16) or (b1 shl 8) or b2
    }

    private fun readInt32BigEndian(input: ByteBuffer): Int {
        val b0 = input.get().toInt()
        val b1 = input.get().toInt() and 0xFF
        val b2 = input.get().toInt() and 0xFF
        val b3 = input.get().toInt() and 0xFF
        return (b0 shl 24) or (b1 shl 16) or (b2 shl 8) or b3
    }

    private fun readInt16BigEndian(input: ByteBuffer): Int {
        val b0 = input.get().toInt()
        val b1 = input.get().toInt() and 0xFF
        return ((b0 shl 8) or b1).toShort().toInt()
    }


    private fun processFrameInPlace(samples: DoubleArray, channels: Int) {
        val hasBanks = channelBanks.size == 2 && channelBanks[0].size >= channels
        val activeIdx = activeBankIndex
        val incomingIdx = 1 - activeIdx

        // Advance dual-bank crossfade smoothly
        var crossfadeAlpha = 0.0
        val isCrossfading = crossfadeRemainingFrames > 0
        if (isCrossfading) {
            val progress = 1.0 - (crossfadeRemainingFrames.toDouble() / crossfadeTotalFrames.toDouble())
            crossfadeAlpha = 0.5 * (1.0 - cos(PI * progress))
            currentMakeupLinear = startMakeupLinear + (targetMakeupLinear - startMakeupLinear) * crossfadeAlpha
            crossfadeRemainingFrames -= 1
            if (crossfadeRemainingFrames == 0) {
                activeBankIndex = incomingIdx
                currentMakeupLinear = targetMakeupLinear
            }
        } else {
            currentMakeupLinear = targetMakeupLinear
        }

        // Advance volume-leveler wet ramp smoothly (zero click on toggle)
        if (currentLevelerWet < targetLevelerWet) {
            currentLevelerWet = (currentLevelerWet + levelerWetStep).coerceAtMost(targetLevelerWet)
        } else if (currentLevelerWet > targetLevelerWet) {
            currentLevelerWet = (currentLevelerWet - levelerWetStep).coerceAtLeast(targetLevelerWet)
        }

        // Advance Live stereo stage width ramp smoothly
        if (currentLiveWidthWet < targetLiveWidthWet) {
            currentLiveWidthWet = (currentLiveWidthWet + levelerWetStep).coerceAtMost(targetLiveWidthWet)
        } else if (currentLiveWidthWet > targetLiveWidthWet) {
            currentLiveWidthWet = (currentLiveWidthWet - levelerWetStep).coerceAtLeast(targetLiveWidthWet)
        }

        // Advance parametric EQ input/output gain smoothly
        val eqGainStep = 2.0 * levelerWetStep
        if (currentEqInputLinear < targetEqInputLinear) {
            currentEqInputLinear = (currentEqInputLinear + eqGainStep).coerceAtMost(targetEqInputLinear)
        } else if (currentEqInputLinear > targetEqInputLinear) {
            currentEqInputLinear = (currentEqInputLinear - eqGainStep).coerceAtLeast(targetEqInputLinear)
        }
        if (currentEqOutputLinear < targetEqOutputLinear) {
            currentEqOutputLinear = (currentEqOutputLinear + eqGainStep).coerceAtMost(targetEqOutputLinear)
        } else if (currentEqOutputLinear > targetEqOutputLinear) {
            currentEqOutputLinear = (currentEqOutputLinear - eqGainStep).coerceAtLeast(targetEqOutputLinear)
        }

        // Advance output loudness gain smoothly (~35ms ramp)
        val outGainStep = 2.0 * levelerWetStep
        if (currentOutputGainLinear < targetOutputGainLinear) {
            currentOutputGainLinear = (currentOutputGainLinear + outGainStep).coerceAtMost(targetOutputGainLinear)
        } else if (currentOutputGainLinear > targetOutputGainLinear) {
            currentOutputGainLinear = (currentOutputGainLinear - outGainStep).coerceAtLeast(targetOutputGainLinear)
        }

        // Capture dry pre-EQ / pre-convolver loudness side-chain so EQ & spatial reverb NEVER cause AGC volume pumping
        var dryKMeanSqSum = 0.0
        // ReplayGain priority: with an RG tag applied, BS.1770 leveling pauses.
        val measureLoudness = currentLevelerWet > 1e-6 && replayGainAppliedDb == null
        if (measureLoudness) {
            val hasKBanks = kWeightBanks.size >= channels
            for (c in 0 until channels) {
                val drySample = samples[c]
                val kSample = if (hasKBanks) {
                    kWeightBanks[c].processSample(drySample, kWeightCoeffs)
                } else {
                    drySample
                }
                dryKMeanSqSum += kSample * kSample
            }
        }

        // Stage 1: 10-band 64-bit Double biquad EQ (with pre-EQ headroom + dual-bank crossfade when switching)
        if (hasBanks) {
            val activeCoeffs = bankCoeffs[activeIdx]
            val incomingCoeffs = bankCoeffs[incomingIdx]
            val activeCh = channelBanks[activeIdx]
            val incomingCh = channelBanks[incomingIdx]
            val runEq = isCrossfading ||
                (appliedEqMode == EqMode.PARAMETRIC &&
                    desiredParametric.bands.any { !it.isNeutral }) ||
                (appliedEqMode == EqMode.GRAPHIC && currentPreset != "flat")
            for (c in 0 until channels) {
                val x = samples[c] * currentEqInputLinear
                val eqOut = if (isCrossfading) {
                    val oldVal = activeCh[c].processSample(x, activeCoeffs)
                    val newVal = incomingCh[c].processSample(x, incomingCoeffs)
                    oldVal * (1.0 - crossfadeAlpha) + newVal * crossfadeAlpha
                } else if (runEq) {
                    activeCh[c].processSample(x, activeCoeffs)
                } else {
                    x
                }
                samples[c] = eqOut * currentMakeupLinear
            }
        } else {
            for (c in 0 until channels) {
                samples[c] *= currentEqInputLinear * currentMakeupLinear
            }
        }

        // Stage 1.25: independent pitch shift (duration preserved).
        // The granular shifter is stereo-coherent; multichannel (>2)
        // content is left unshifted rather than partially processed.
        if (channels <= 2 && pitchShifter.isActive()) {
            pitchShifter.processFrame(samples, channels)
        }

        // Gentle M/S stereo width enhancement for "live" preset
        if (channels == 2 && currentLiveWidthWet > 1e-6) {
            val mid = 0.5 * (samples[0] + samples[1])
            val side = 0.5 * (samples[0] - samples[1]) * (1.0 + 0.22 * currentLiveWidthWet)
            samples[0] = mid + side
            samples[1] = mid - side
        }

        // Stage 1.5: Partitioned FFT spatial convolution (.irs / .wav impulse)
        if (channels == 2 && convolver.isActive()) {
            convolver.processStereoSample(samples[0], samples[1], convolverFramePair)
            samples[0] = convolverFramePair[0]
            samples[1] = convolverFramePair[1]
        }

        // Stage 1.75: feed-forward compressor (after EQ/reverb, before AGC)
        if (compressor.isActive()) {
            compressor.processFrame(samples, channels)
        }

        // Stage 1.9 (v2.7): crossfeed, then mono/balance.
        if (channels == 2 && crossfeed.isActive()) {
            crossfeed.processFrame(samples, channels)
        }
        if (channels >= 2 && monoEnabled) {
            applyMono(samples, channels)
        }
        if (channels >= 2 && abs(balance) > 0.005) {
            val gains = balanceGains(balance)
            samples[0] *= gains[0]
            samples[1] *= gains[1]
        }

        // Stage 2: ITU-R BS.1770-4 dry-side-chain bidirectional AGC (immune to EQ/Spatial pumping)
        var dynamicGain = 1.0
        if (measureLoudness) {
            val kMeanSqSum = dryKMeanSqSum

            val instantaneousLufs = meanSqToLufs(kMeanSqSum)
            if (instantaneousLufs > NOISE_ACTIVITY_GATE_LUFS) {
                framesSinceTrackReset++
                val envAlpha = if (kMeanSqSum > kPowerEnvelope) kAttackAlpha else kMomentaryReleaseAlpha
                kPowerEnvelope += envAlpha * (kMeanSqSum - kPowerEnvelope)
            } else {
                // Very gentle decay during near-silence intros/outros so ambient noise is never boosted +11dB
                kPowerEnvelope += (kMomentaryReleaseAlpha * 0.08) * (kMeanSqSum - kPowerEnvelope)
            }

            if (instantaneousLufs > INTEGRATED_GATE_LUFS) {
                integratedKPowerSum += kMeanSqSum
                integratedFrameCount++
            }

            val momentaryLufs = meanSqToLufs(kPowerEnvelope)
            val desiredGain = computeDesiredGainLinear(momentaryLufs, currentTargetLufs)
            val gainAlpha = if (desiredGain < smoothedLevelerGain) {
                gainDownAttackAlpha
            } else if (framesSinceTrackReset <= initialLockFrames && abs(desiredInitialGainDb) < 0.01) {
                gainFastInitialAlpha
            } else {
                gainUpReleaseAlpha
            }
            smoothedLevelerGain += gainAlpha * (desiredGain - smoothedLevelerGain)
            dynamicGain = 1.0 + (smoothedLevelerGain - 1.0) * currentLevelerWet

            telemetryEmitCounter++
            if (telemetryEmitCounter >= telemetryIntervalFrames) {
                telemetryEmitCounter = 0
                lastMeasuredLufs = momentaryLufs
                lastAppliedGainDb = linearToDb(dynamicGain)
                if (integratedFrameCount > 0L) {
                    lastIntegratedLufs = meanSqToLufs(integratedKPowerSum / integratedFrameCount.toDouble())
                }
            }
        }

        // Stage 3: Apply dynamic gain + user output loudness compensation + transparent -0.2 dBFS soft-knee tanh limiter
        val replayGainLinear = replayGainAppliedDb?.let { dbToLinear(it) } ?: 1.0
        val totalStage3Gain = dynamicGain * currentOutputGainLinear * currentEqOutputLinear * replayGainLinear
        for (c in 0 until channels) {
            samples[c] = softLimit(samples[c] * totalStage3Gain)
        }
    }

    /**
     * Pure-JVM helper for unit testing DSP curves, soft limiting, passthrough, and zero-pop transitions.
     */
    internal fun processFloatSamplesForTest(
        interleavedSamples: FloatArray,
        sampleRateHz: Int = 48000,
        channels: Int = 2,
    ): FloatArray {
        outputEncodingOverride = null
        val format = AudioFormat(sampleRateHz, channels, C.ENCODING_PCM_FLOAT)
        if (inputAudioFormat != format || appliedOutputEncodingOverride != null) {
            configure(format)
            flush()
        }
        val inBuf = ByteBuffer.allocateDirect(interleavedSamples.size * 4)
            .order(java.nio.ByteOrder.nativeOrder())
        for (s in interleavedSamples) inBuf.putFloat(s)
        inBuf.flip()
        queueInput(inBuf)
        val outBuf = output
        val out = FloatArray(outBuf.remaining() / 4)
        for (i in out.indices) out[i] = outBuf.getFloat()
        return out
    }

    internal fun processPcm16SamplesForTest(
        interleavedSamples: ShortArray,
        sampleRateHz: Int = 48000,
        channels: Int = 2,
    ): ShortArray {
        outputEncodingOverride = null
        val format = AudioFormat(sampleRateHz, channels, C.ENCODING_PCM_16BIT)
        if (inputAudioFormat != format || appliedOutputEncodingOverride != null) {
            configure(format)
            flush()
        }
        val inBuf = ByteBuffer.allocateDirect(interleavedSamples.size * 2)
            .order(java.nio.ByteOrder.nativeOrder())
        for (s in interleavedSamples) inBuf.putShort(s)
        inBuf.flip()
        queueInput(inBuf)
        val outBuf = output
        val out = ShortArray(outBuf.remaining() / 2)
        for (i in out.indices) out[i] = outBuf.getShort()
        return out
    }

    /**
     * Pure-JVM helper: feeds raw little-endian PCM bytes in [encoding] and
     * returns the raw output bytes (float for high-resolution input unless
     * [outputEncodingOverride] forces 16-bit, 16-bit otherwise).
     */
    internal fun processRawSamplesForTest(
        inputBytes: ByteArray,
        encoding: Int,
        sampleRateHz: Int = 48000,
        channels: Int = 2,
        outputEncodingOverride: Int? = null,
    ): ByteArray {
        this.outputEncodingOverride = outputEncodingOverride
        val format = AudioFormat(sampleRateHz, channels, encoding)
        if (inputAudioFormat != format ||
            appliedOutputEncodingOverride != outputEncodingOverride
        ) {
            configure(format)
            flush()
        }
        val inBuf = ByteBuffer.allocateDirect(inputBytes.size)
            .order(ByteOrder.LITTLE_ENDIAN)
        inBuf.put(inputBytes)
        inBuf.flip()
        queueInput(inBuf)
        val outBuf = output
        val out = ByteArray(outBuf.remaining())
        outBuf.get(out)
        return out
    }

    /**
     * Pure-JVM helper: 24-bit integer samples in, float samples out. Flat
     * conversion must be exact (sample / 2^23) for every value.
     */
    internal fun processPcm24SamplesForTest(
        interleavedSamples24: IntArray,
        sampleRateHz: Int = 48000,
        channels: Int = 2,
    ): FloatArray {
        val bytes = ByteArray(interleavedSamples24.size * 3)
        interleavedSamples24.forEachIndexed { i, sample ->
            bytes[i * 3] = (sample and 0xFF).toByte()
            bytes[i * 3 + 1] = ((sample ushr 8) and 0xFF).toByte()
            bytes[i * 3 + 2] = ((sample ushr 16) and 0xFF).toByte()
        }
        val outBytes = processRawSamplesForTest(
            bytes,
            C.ENCODING_PCM_24BIT,
            sampleRateHz,
            channels,
        )
        val outBuf = ByteBuffer.wrap(outBytes).order(ByteOrder.LITTLE_ENDIAN)
        return FloatArray(outBytes.size / 4) { outBuf.getFloat() }
    }

    companion object {
        private const val CROSSFADE_SECONDS = 0.035 // 35ms click-free dual-bank ramp
        private const val SOFT_LIMIT_KNEE = 0.88    // ~ -1.1 dBFS: transparent 1:1 below knee
        private const val SOFT_LIMIT_CEILING = 0.977 // ~ -0.2 dBFS: loud headroom with zero hard clipping

        const val DEFAULT_TARGET_LUFS = -11.0
        const val MIN_TARGET_LUFS = -24.0
        const val MAX_TARGET_LUFS = -8.0
        const val MIN_OUTPUT_GAIN_DB = 0.0
        const val MAX_OUTPUT_GAIN_DB = 6.0
        const val LEVELER_MIN_GAIN = 0.126           // ~ -18.0 dB attenuation for hot masters (-0..6 LUFS -> night comfort)
        const val LEVELER_MAX_GAIN = 2.37            // ~ +7.5 dB clean lift without cranking quiet intros/noise
        const val MIN_GAIN_DB = -18.0
        const val MAX_GAIN_DB = 7.5
        const val NOISE_FLOOR_LUFS = -58.0

        /** Encodings carrying more than 16 bits of resolution. */
        fun isHighResolutionPcmEncoding(encoding: Int): Boolean {
            return encoding == C.ENCODING_PCM_FLOAT ||
                encoding == C.ENCODING_PCM_24BIT ||
                encoding == C.ENCODING_PCM_24BIT_BIG_ENDIAN ||
                encoding == C.ENCODING_PCM_32BIT ||
                encoding == C.ENCODING_PCM_32BIT_BIG_ENDIAN
        }

        fun isSupportedInputEncoding(encoding: Int): Boolean {
            return isHighResolutionPcmEncoding(encoding) ||
                encoding == C.ENCODING_PCM_16BIT ||
                encoding == C.ENCODING_PCM_16BIT_BIG_ENDIAN ||
                encoding == C.ENCODING_PCM_8BIT
        }

        /**
         * Automatic output encoding: high-resolution input -> PCM float
         * (24-bit values survive exactly), 16/8-bit input -> 16-bit (no
         * fake up-conversion of resolution the file does not have).
         */
        fun defaultOutputEncoding(inputEncoding: Int): Int {
            return if (isHighResolutionPcmEncoding(inputEncoding)) {
                C.ENCODING_PCM_FLOAT
            } else {
                C.ENCODING_PCM_16BIT
            }
        }

        fun bytesPerSample(encoding: Int): Int {
            return when (encoding) {
                C.ENCODING_PCM_FLOAT,
                C.ENCODING_PCM_32BIT,
                C.ENCODING_PCM_32BIT_BIG_ENDIAN,
                -> 4
                C.ENCODING_PCM_24BIT,
                C.ENCODING_PCM_24BIT_BIG_ENDIAN,
                -> 3
                C.ENCODING_PCM_8BIT -> 1
                else -> 2
            }
        }

        fun sanitizeOutputGainDb(raw: Double): Double {
            if (!raw.isFinite()) return 0.0
            return raw.coerceIn(MIN_OUTPUT_GAIN_DB, MAX_OUTPUT_GAIN_DB)
        }

        /**
         * Decouples Volume Protection (Loudness Leveler) from Output Loudness Boost so they never fight:
         * - Night Soft protection (`targetLufs <= -15.0`) bypasses extra output gain (`0 dB`).
         * - Standard protection caps stacked extra output boost at `+2.5 dB` to preserve headroom.
         */
        fun computeEffectiveOutputGainDb(
            rawOutputGainDb: Double,
            levelingEnabled: Boolean,
            targetLufs: Double,
        ): Double {
            val clean = sanitizeOutputGainDb(rawOutputGainDb)
            if (!levelingEnabled) return clean
            if (sanitizeTargetLufs(targetLufs) <= -15.0) return 0.0
            return clean.coerceAtMost(2.5)
        }

        /**
         * Exact EchoMusic 512-point log-spaced cascaded biquad frequency response sweep.
         * Computes `1 / max(|H(f)|)` across DC, 512 log points (10 Hz..Nyquist), all 10 band centers,
         * and Nyquist so multi-band EQ boosts NEVER clip or saturate downstream stages.
         */
        internal fun computeEqHeadroomLinear(
            coeffs: Array<BiquadCoeffs>,
            sampleRateHz: Double,
        ): Double {
            val nyquist = (sampleRateHz.coerceAtLeast(8000.0)) * 0.5
            val logMin = 10.0.coerceAtMost(nyquist)
            val logSpan = ln((nyquist / logMin).coerceAtLeast(1.0))
            var peak = 1.0

            fun observeFreq(freqHz: Double) {
                val omega = PI * (freqHz / nyquist).coerceIn(0.0, 1.0)
                val cosW = cos(omega)
                val sinW = -sin(omega) // e^{-j*omega}
                val cos2W = cosW * cosW - sinW * sinW
                val sin2W = 2.0 * cosW * sinW

                var magSq = 1.0
                for (c in coeffs) {
                    if (abs(c.b0 - 1.0) < 1e-9 && abs(c.b1) < 1e-9 && abs(c.b2) < 1e-9 && abs(c.a1) < 1e-9 && abs(c.a2) < 1e-9) {
                        continue
                    }
                    val numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W
                    val numIm = c.b1 * sinW + c.b2 * sin2W
                    val denRe = 1.0 + c.a1 * cosW + c.a2 * cos2W
                    val denIm = c.a1 * sinW + c.a2 * sin2W
                    val denSq = denRe * denRe + denIm * denIm
                    if (denSq > 1e-18) {
                        magSq *= (numRe * numRe + numIm * numIm) / denSq
                    }
                }
                val gain = sqrt(magSq.coerceAtLeast(0.0))
                if (gain.isFinite() && gain > peak) {
                    peak = gain
                }
            }

            observeFreq(0.0)
            val logPoints = 512
            for (i in 0 until logPoints) {
                val frac = i.toDouble() / (logPoints - 1).toDouble()
                observeFreq(logMin * exp(logSpan * frac))
            }
            for (fc in BAND_FREQS_HZ) {
                if (fc < nyquist) observeFreq(fc)
            }
            observeFreq(nyquist)
            return if (peak <= 1.0) 1.0 else (1.0 / peak).coerceIn(0.22, 1.0)
        }

        private fun computeTargetEqHeadroomLinear(
            preset: String,
            coeffs: Array<BiquadCoeffs>,
            sampleRateHz: Double,
        ): Double {
            val clean = sanitizePreset(preset)
            if (clean == "flat") return 1.0
            // Retain legacy compatibility presets' exact tuning curves
            if (clean == "vocal" || clean == "bass" || clean == "night" || clean == "live") {
                return dbToLinear(presetMakeupGainDb(clean))
            }
            return computeEqHeadroomLinear(coeffs, sampleRateHz)
        }

        private const val NOISE_ACTIVITY_GATE_LUFS = -44.0
        private const val INTEGRATED_GATE_LUFS = -65.0
        private const val LEVELER_ATTACK_SECONDS = 0.022         // 22ms fast downward protection against blasts
        private const val LEVELER_WINDOW_RELEASE_SECONDS = 0.350 // BS.1770 momentary measurement decay
        private const val LEVELER_RELEASE_SECONDS = 1.250        // 1.25s smooth upward release without pumping

        fun sanitizeTargetLufs(raw: Double): Double {
            if (!raw.isFinite()) return DEFAULT_TARGET_LUFS
            return raw.coerceIn(MIN_TARGET_LUFS, MAX_TARGET_LUFS)
        }

        fun meanSqToLufs(kMeanSqSum: Double): Double {
            if (!kMeanSqSum.isFinite() || kMeanSqSum <= 1e-10) return -70.0
            return (-0.691 + 10.0 * log10(kMeanSqSum)).coerceIn(-70.0, 0.0)
        }

        fun lufsToKMeanSqSum(lufs: Double): Double {
            val clean = lufs.coerceIn(-70.0, 0.0)
            return 10.0.pow((clean + 0.691) / 10.0)
        }

        fun linearToDb(linear: Double): Double {
            if (!linear.isFinite() || linear <= 1e-6) return -120.0
            return 20.0 * log10(linear)
        }

        fun computeDesiredGainLinear(measuredLufs: Double, targetLufs: Double): Double {
            if (!measuredLufs.isFinite() || measuredLufs <= NOISE_FLOOR_LUFS) {
                return 1.0
            }
            val cleanTarget = sanitizeTargetLufs(targetLufs)
            val gainDb = (cleanTarget - measuredLufs).coerceIn(MIN_GAIN_DB, MAX_GAIN_DB)
            return dbToLinear(gainDb).coerceIn(LEVELER_MIN_GAIN, LEVELER_MAX_GAIN)
        }

        /**
         * Exact bilinear-transformed ITU-R BS.1770-4 two-stage K-weighting analysis filters:
         * Stage 1: High-shelf (+4.0 dB @ 1681.97 Hz) modelling acoustic head diffraction.
         * Stage 2: Revised Low-frequency B-weighting (RLB) high-pass (@ 38.135 Hz).
         */
        internal fun computeKWeightingCoeffs(sampleRateHz: Double): Pair<BiquadCoeffs, BiquadCoeffs> {
            val fs = sampleRateHz.coerceIn(8000.0, 192000.0)

            // Stage 1: +3.99984385 dB High Shelf
            val db = 3.999843853973347
            val f0 = 1681.974450955533
            val q = 0.7071752369554196
            val k1 = tan(PI * f0 / fs)
            val vh = 10.0.pow(db / 20.0)
            val vb = vh.pow(0.4996667741545416)
            val a01 = 1.0 + k1 / q + k1 * k1
            val stage1 = BiquadCoeffs(
                b0 = (vh + vb * k1 / q + k1 * k1) / a01,
                b1 = 2.0 * (k1 * k1 - vh) / a01,
                b2 = (vh - vb * k1 / q + k1 * k1) / a01,
                a1 = 2.0 * (k1 * k1 - 1.0) / a01,
                a2 = (1.0 - k1 / q + k1 * k1) / a01,
            )

            // Stage 2: RLB High-pass
            val f0Hp = 38.13547087602444
            val qHp = 0.5003270373238773
            val k2 = tan(PI * f0Hp / fs)
            val a02 = 1.0 + k2 / qHp + k2 * k2
            val stage2 = BiquadCoeffs(
                b0 = 1.0 / a02,
                b1 = -2.0 / a02,
                b2 = 1.0 / a02,
                a1 = 2.0 * (k2 * k2 - 1.0) / a02,
                a2 = (1.0 - k2 / qHp + k2 * k2) / a02,
            )
            return stage1 to stage2
        }

        // 10-band studio ISO centers: LowShelf(31), 8 Peaking bands(62..8k), HighShelf(16k)
        val BAND_FREQS_HZ = doubleArrayOf(
            31.0,
            62.0,
            125.0,
            250.0,
            500.0,
            1000.0,
            2000.0,
            4000.0,
            8000.0,
            16000.0,
        )

        fun sanitizePreset(preset: String): String {
            return when (preset.trim().lowercase()) {
                "pop",
                "rock",
                "classical",
                "jazz",
                "electronic",
                "metal",
                "folk",
                "vocal",
                "bass",
                "night",
                "live",
                "custom",
                -> preset.trim().lowercase()
                else -> "flat"
            }
        }

        /**
         * Returns 10-band dB gains `[31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k]` (in [-12, +12] dB).
         */
        fun presetGainsDb(preset: String): DoubleArray {
            return when (sanitizePreset(preset)) {
                "pop" -> doubleArrayOf(3.0, 3.0, 2.3, 0.7, -1.4, -4.0, -4.0, -3.2, -1.2, 3.0)
                "rock" -> doubleArrayOf(5.0, 5.0, 4.3, 3.4, 0.8, -1.0, -1.0, -0.6, 1.2, 5.0)
                "classical" -> doubleArrayOf(4.0, 4.0, 3.3, 2.4, 1.3, 0.0, 0.0, 0.4, 1.4, 4.0)
                "jazz" -> doubleArrayOf(3.0, 3.0, 2.3, 1.4, 1.7, -1.0, -1.0, -0.6, 0.4, 3.0)
                "electronic" -> doubleArrayOf(6.0, 6.0, 5.3, 1.8, -1.4, -4.0, -1.5, 0.8, 2.8, 6.0)
                "metal" -> doubleArrayOf(4.0, 4.1, 5.4, 4.7, 1.1, -2.0, -0.7, 0.8, 3.2, 4.0)
                "folk" -> doubleArrayOf(2.0, 2.0, 1.3, 0.4, 0.7, 2.0, 2.0, 1.6, 0.6, 2.0)
                // Legacy 5-band compatibility mappings
                "vocal" -> doubleArrayOf(-3.0, -2.5, -1.5, -0.5, 1.5, 3.6, 4.0, 4.2, 2.0, 1.5)
                "bass" -> doubleArrayOf(6.8, 6.0, 4.5, 2.5, 0.0, -1.5, -0.5, 0.4, 1.0, 1.2)
                "night" -> doubleArrayOf(1.5, 2.0, 1.5, 0.5, -0.5, -1.2, -3.2, -5.5, -9.5, -11.5)
                "live" -> doubleArrayOf(4.0, 3.5, 1.0, -2.0, -2.0, 0.8, 2.0, 3.6, 4.5, 5.0)
                else -> DoubleArray(BAND_FREQS_HZ.size) { 0.0 }
            }
        }

        /**
         * Perceived loudness makeup gain (dB) per preset so switching presets keeps full loudness.
         */
        fun presetMakeupGainDb(preset: String): Double {
            return when (sanitizePreset(preset)) {
                "vocal" -> 0.5
                "night" -> 0.8
                "live" -> 0.3
                else -> 0.0
            }
        }

        fun dbToLinear(db: Double): Double = 10.0.pow(db / 20.0)

        /**
         * C1-continuous transparent soft-knee limiter.
         * Signals within [-0.85, +0.85] pass 1:1 completely unaltered; peaks smoothly saturate
         * below 0.966 (-0.3 dBFS) so digital clipping/crackling is mathematically impossible.
         */
        fun softLimit(x: Double): Double {
            val ax = abs(x)
            if (ax <= SOFT_LIMIT_KNEE) return x
            val headroom = SOFT_LIMIT_CEILING - SOFT_LIMIT_KNEE
            val compressed = SOFT_LIMIT_KNEE + headroom * tanh((ax - SOFT_LIMIT_KNEE) / headroom)
            return if (x >= 0.0) compressed else -compressed
        }

        private fun computePresetCoeffs(preset: String, sampleRate: Double, out: Array<BiquadCoeffs>) {
            computeBandsCoeffs(presetGainsDb(preset), sampleRate, out)
        }

        private fun computeParametricCoeffs(
            preset: ParametricEqPreset,
            sampleRate: Double,
            out: Array<BiquadCoeffs>,
        ) {
            val tmp = ParametricEqDesign.Coeffs()
            for (i in out.indices) {
                val band = preset.bands.getOrNull(i)
                if (band == null) {
                    out[i].setIdentity()
                } else {
                    ParametricEqDesign.design(band, sampleRate, tmp)
                    out[i].b0 = tmp.b0
                    out[i].b1 = tmp.b1
                    out[i].b2 = tmp.b2
                    out[i].a1 = tmp.a1
                    out[i].a2 = tmp.a2
                }
            }
        }

        private fun computeBandsCoeffs(gains: DoubleArray, sampleRate: Double, out: Array<BiquadCoeffs>) {
            for (i in BAND_FREQS_HZ.size until out.size) out[i].setIdentity()
            for (i in BAND_FREQS_HZ.indices) {
                val gainDb = (if (i < gains.size) gains[i] else 0.0).coerceIn(-12.0, 12.0)
                if (abs(gainDb) < 0.01) {
                    out[i].setIdentity()
                    continue
                }
                val fc = BAND_FREQS_HZ[i].coerceAtMost(sampleRate * 0.44)
                when (i) {
                    0 -> designLowShelf(fc, sampleRate, gainDb, 0.85, out[i])
                    BAND_FREQS_HZ.lastIndex -> designHighShelf(fc, sampleRate, gainDb, 0.85, out[i])
                    else -> designPeaking(fc, sampleRate, gainDb, 1.414, out[i])
                }
            }
        }

        // Robert Bristow-Johnson Audio EQ Cookbook formulas (64-bit Double)
        private fun designPeaking(fc: Double, fs: Double, gainDb: Double, q: Double, out: BiquadCoeffs) {
            val a = 10.0.pow(gainDb / 40.0)
            val w0 = 2.0 * PI * fc / fs
            val cosW0 = cos(w0)
            val alpha = sin(w0) / (2.0 * q)

            val b0 = 1.0 + alpha * a
            val b1 = -2.0 * cosW0
            val b2 = 1.0 - alpha * a
            val a0 = 1.0 + alpha / a
            val a1 = -2.0 * cosW0
            val a2 = 1.0 - alpha / a

            out.b0 = b0 / a0
            out.b1 = b1 / a0
            out.b2 = b2 / a0
            out.a1 = a1 / a0
            out.a2 = a2 / a0
        }

        private fun designLowShelf(fc: Double, fs: Double, gainDb: Double, slope: Double, out: BiquadCoeffs) {
            val a = 10.0.pow(gainDb / 40.0)
            val w0 = 2.0 * PI * fc / fs
            val cosW0 = cos(w0)
            val sinW0 = sin(w0)
            val alpha = sinW0 / 2.0 * sqrt((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0)
            val twoSqrtAAlpha = 2.0 * sqrt(a) * alpha

            val b0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha)
            val b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0)
            val b2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha)
            val a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha
            val a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0)
            val a2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha

            out.b0 = b0 / a0
            out.b1 = b1 / a0
            out.b2 = b2 / a0
            out.a1 = a1 / a0
            out.a2 = a2 / a0
        }

        private fun designHighShelf(fc: Double, fs: Double, gainDb: Double, slope: Double, out: BiquadCoeffs) {
            val a = 10.0.pow(gainDb / 40.0)
            val w0 = 2.0 * PI * fc / fs
            val cosW0 = cos(w0)
            val sinW0 = sin(w0)
            val alpha = sinW0 / 2.0 * sqrt((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0)
            val twoSqrtAAlpha = 2.0 * sqrt(a) * alpha

            val b0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha)
            val b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0)
            val b2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha)
            val a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha
            val a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0)
            val a2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha

            out.b0 = b0 / a0
            out.b1 = b1 / a0
            out.b2 = b2 / a0
            out.a1 = a1 / a0
            out.a2 = a2 / a0
        }
    }
}
