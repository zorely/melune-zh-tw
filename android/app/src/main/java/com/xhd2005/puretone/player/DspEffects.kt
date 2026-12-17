package com.xhd2005.puretone.player

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tanh

/**
 * v2.6 DSP building blocks: compressor, algorithmic reverb impulse
 * generation, granular pitch shifter and TPDF dither. Pure Kotlin (no
 * Android dependencies) so every piece is JVM unit-testable.
 */

// ---------------------------------------------------------------------------
// Compressor
// ---------------------------------------------------------------------------

data class CompressorConfig(
    val enabled: Boolean = false,
    val thresholdDb: Double = -18.0,
    val ratio: Double = 3.0,
    val attackMs: Double = 10.0,
    val releaseMs: Double = 180.0,
    val makeupDb: Double = 0.0,
) {
    fun sanitized(): CompressorConfig = copy(
        thresholdDb = if (thresholdDb.isFinite()) thresholdDb.coerceIn(-60.0, 0.0) else -18.0,
        ratio = if (ratio.isFinite()) ratio.coerceIn(1.0, 20.0) else 3.0,
        attackMs = if (attackMs.isFinite()) attackMs.coerceIn(0.1, 500.0) else 10.0,
        releaseMs = if (releaseMs.isFinite()) releaseMs.coerceIn(10.0, 2000.0) else 180.0,
        makeupDb = if (makeupDb.isFinite()) makeupDb.coerceIn(-12.0, 24.0) else 0.0,
    )

    companion object {
        /** Named starting points shown in the UI; values are plain settings. */
        val PRESETS: Map<String, CompressorConfig> = linkedMapOf(
            "gentle" to CompressorConfig(true, -20.0, 2.0, 20.0, 250.0, 1.5),
            "vocal" to CompressorConfig(true, -16.0, 3.5, 5.0, 140.0, 3.0),
            "punch" to CompressorConfig(true, -14.0, 4.0, 2.0, 110.0, 3.5),
            "night" to CompressorConfig(true, -28.0, 6.0, 8.0, 320.0, 5.0),
        )
    }
}

/**
 * Stereo-linked feed-forward compressor. The detector follows the louder
 * channel so the stereo image never wanders; gain reduction is smoothed
 * with separate attack/release coefficients derived from the sample rate.
 */
class CompressorDsp {
    @Volatile
    var config: CompressorConfig = CompressorConfig()
        set(value) {
            field = value.sanitized()
        }

    private var sampleRateHz: Double = 48000.0
    private var envelope: Double = 0.0
    private var gainReductionDb: Double = 0.0

    /** Most recent gain reduction (dB, <= 0) for UI/telemetry. */
    @Volatile
    var currentGainReductionDb: Double = 0.0
        private set

    fun configure(sampleRateHz: Double) {
        this.sampleRateHz = sampleRateHz.coerceIn(8000.0, 768000.0)
        reset()
    }

    fun reset() {
        envelope = 0.0
        gainReductionDb = 0.0
        currentGainReductionDb = 0.0
    }

    fun isActive(): Boolean = config.enabled

    /** Processes one interleaved frame in place (1..n channels). */
    fun processFrame(samples: DoubleArray, channels: Int) {
        val cfg = config
        if (!cfg.enabled) return
        var peak = 0.0
        for (c in 0 until channels) {
            val a = abs(samples[c])
            if (a > peak) peak = a
        }
        val attackCoeff = coeffForMs(cfg.attackMs)
        val releaseCoeff = coeffForMs(cfg.releaseMs)
        val coeff = if (peak > envelope) attackCoeff else releaseCoeff
        envelope += coeff * (peak - envelope)

        val envDb = if (envelope > 1e-9) 20.0 * log10(envelope) else -180.0
        val overDb = envDb - cfg.thresholdDb
        // Soft knee of 6 dB around the threshold for transparency.
        val targetReductionDb = when {
            overDb <= -3.0 -> 0.0
            overDb >= 3.0 -> -(overDb * (1.0 - 1.0 / cfg.ratio))
            else -> {
                val x = overDb + 3.0
                -((1.0 - 1.0 / cfg.ratio) * x * x / 12.0)
            }
        }
        val grCoeff = if (targetReductionDb < gainReductionDb) attackCoeff else releaseCoeff
        gainReductionDb += grCoeff * (targetReductionDb - gainReductionDb)
        currentGainReductionDb = gainReductionDb

        val gain = 10.0.pow((gainReductionDb + cfg.makeupDb) / 20.0)
        for (c in 0 until channels) {
            samples[c] *= gain
        }
    }

    private fun coeffForMs(ms: Double): Double {
        val samples = (ms / 1000.0) * sampleRateHz
        if (samples <= 0.0) return 1.0
        return 1.0 - exp(-1.0 / samples)
    }
}

// ---------------------------------------------------------------------------
// Algorithmic reverb (synthetic impulse response -> existing convolver)
// ---------------------------------------------------------------------------

enum class ReverbPreset(val id: String, val decaySeconds: Double, val predelayMs: Double, val damping: Double) {
    ROOM("room", 0.9, 8.0, 0.45),
    HALL("hall", 2.6, 24.0, 0.32),
    CONCERT("concert", 3.8, 36.0, 0.26),
    KTV("ktv", 1.4, 14.0, 0.5),
    THEATRE("theatre", 2.0, 20.0, 0.38),
    CATHEDRAL("cathedral", 5.5, 48.0, 0.2);

    companion object {
        fun fromId(id: String?): ReverbPreset? = entries.firstOrNull { it.id == id }
    }
}

object ReverbIrGenerator {
    /**
     * Generates a stereo synthetic impulse response as 16-bit PCM WAV bytes
     * suitable for [ConvolverDsp.loadImpulseBytes]: exponentially decaying
     * decorrelated noise with one-pole low-pass damping that increases over
     * time (air absorption) and a short predelay. Deterministic seed so the
     * same preset always sounds the same.
     */
    fun generateWavBytes(preset: ReverbPreset, sampleRateHz: Int = 48000): ByteArray {
        val rate = sampleRateHz.coerceIn(22050, 96000)
        val predelayFrames = (preset.predelayMs / 1000.0 * rate).toInt()
        val decayFrames = (preset.decaySeconds * rate).toInt()
        val totalFrames = predelayFrames + decayFrames
        val left = DoubleArray(totalFrames)
        val right = DoubleArray(totalFrames)
        fillChannel(left, predelayFrames, decayFrames, preset, seed = 0x5EED1234L)
        fillChannel(right, predelayFrames, decayFrames, preset, seed = 0x5EED9876L)
        return encodeStereoWav16(left, right, rate)
    }

    private fun fillChannel(
        out: DoubleArray,
        predelayFrames: Int,
        decayFrames: Int,
        preset: ReverbPreset,
        seed: Long,
    ) {
        val random = Random(seed)
        var lpState = 0.0
        // RT60: amplitude reaches -60 dB at decaySeconds.
        val decayPerSample = exp(ln(0.001) / decayFrames.coerceAtLeast(1))
        var amp = 1.0
        for (i in 0 until decayFrames) {
            val progress = i.toDouble() / decayFrames.coerceAtLeast(1)
            // Early reflections: a few sparse taps in the first 80 ms.
            var sample = random.nextGaussian() * 0.6
            if (i < decayFrames / 12 && random.nextDouble() < 0.002) {
                sample += (if (random.nextBoolean()) 1.0 else -1.0) * (0.5 - progress * 0.4)
            }
            // Damping grows with time: high frequencies die first.
            val lpCoeff = (1.0 - preset.damping * (0.35 + 0.65 * progress)).coerceIn(0.02, 1.0)
            lpState += lpCoeff * (sample - lpState)
            out[predelayFrames + i] = lpState * amp
            amp *= decayPerSample
        }
        // Normalize to a sane peak so wet/dry mix behaves predictably.
        var peak = 0.0
        for (v in out) {
            val a = abs(v)
            if (a > peak) peak = a
        }
        if (peak > 0.0) {
            val scale = 0.7 / peak
            for (i in out.indices) out[i] *= scale
        }
    }

    internal fun encodeStereoWav16(left: DoubleArray, right: DoubleArray, sampleRateHz: Int): ByteArray {
        val frames = minOf(left.size, right.size)
        val dataBytes = frames * 4
        val buffer = ByteBuffer.allocate(44 + dataBytes).order(ByteOrder.LITTLE_ENDIAN)
        buffer.put("RIFF".toByteArray(Charsets.US_ASCII))
        buffer.putInt(36 + dataBytes)
        buffer.put("WAVE".toByteArray(Charsets.US_ASCII))
        buffer.put("fmt ".toByteArray(Charsets.US_ASCII))
        buffer.putInt(16)
        buffer.putShort(1) // PCM
        buffer.putShort(2) // stereo
        buffer.putInt(sampleRateHz)
        buffer.putInt(sampleRateHz * 4)
        buffer.putShort(4)
        buffer.putShort(16)
        buffer.put("data".toByteArray(Charsets.US_ASCII))
        buffer.putInt(dataBytes)
        for (i in 0 until frames) {
            buffer.putShort((left[i].coerceIn(-1.0, 1.0) * 32767.0).toInt().toShort())
            buffer.putShort((right[i].coerceIn(-1.0, 1.0) * 32767.0).toInt().toShort())
        }
        return buffer.array()
    }
}

// ---------------------------------------------------------------------------
// Granular pitch shifter (independent of playback speed)
// ---------------------------------------------------------------------------

/**
 * Classic two-tap delay-line pitch shifter. Read pointers move through a
 * circular buffer at [ratio] relative to the write pointer; the two taps
 * are half a window apart and crossfaded with a raised-cosine window, so
 * duration is preserved while pitch scales by [ratio] (0.5 = -12 semitones,
 * 2.0 = +12 semitones). Window is ~42 ms at 48 kHz, scaled by sample rate.
 * Stereo taps share phase so the image stays stable.
 */
class PitchShifterDsp {
    @Volatile
    var ratio: Double = 1.0
        set(value) {
            field = if (value.isFinite()) value.coerceIn(0.5, 2.0) else 1.0
        }

    private var sampleRateHz: Double = 48000.0
    private var windowFrames: Int = 2048
    private var bufferL = DoubleArray(8192)
    private var bufferR = DoubleArray(8192)
    private var writePos: Int = 0
    private var phase: Double = 0.0 // 0..1 across the window

    fun configure(sampleRateHz: Double) {
        this.sampleRateHz = sampleRateHz.coerceIn(8000.0, 768000.0)
        windowFrames = (this.sampleRateHz * 0.042).toInt().coerceIn(512, 16384)
        val size = windowFrames * 4
        bufferL = DoubleArray(size)
        bufferR = DoubleArray(size)
        reset()
    }

    fun reset() {
        bufferL.fill(0.0)
        bufferR.fill(0.0)
        writePos = 0
        phase = 0.0
    }

    fun isActive(): Boolean = abs(ratio - 1.0) > 0.0005

    /** Processes one stereo frame; mono input passes channel 0 only. */
    fun processFrame(samples: DoubleArray, channels: Int) {
        if (!isActive()) return
        val size = bufferL.size
        bufferL[writePos] = samples[0]
        bufferR[writePos] = if (channels > 1) samples[1] else samples[0]

        // Delay of tap A sweeps 0..window; tap B is offset by half window.
        val delayA = phase * windowFrames
        val delayB = ((phase + 0.5) % 1.0) * windowFrames
        val gainA = windowGain(phase)
        val gainB = windowGain((phase + 0.5) % 1.0)
        samples[0] = readInterpolated(bufferL, delayA) * gainA +
            readInterpolated(bufferL, delayB) * gainB
        if (channels > 1) {
            samples[1] = readInterpolated(bufferR, delayA) * gainA +
                readInterpolated(bufferR, delayB) * gainB
        }

        writePos = (writePos + 1) % size
        // ratio > 1 (pitch up): read faster than write, delay shrinks.
        phase += (1.0 - ratio) / windowFrames
        phase -= kotlin.math.floor(phase)
    }

    private fun windowGain(p: Double): Double {
        // Raised cosine peaking mid-window, zero at the wrap point.
        val x = sin(PI * p)
        return x * x
    }

    private fun readInterpolated(buffer: DoubleArray, delayFrames: Double): Double {
        val size = buffer.size
        val readPos = writePos - delayFrames
        val base = kotlin.math.floor(readPos)
        val frac = readPos - base
        val i0 = ((base.toInt() % size) + size) % size
        val i1 = (i0 + 1) % size
        return buffer[i0] * (1.0 - frac) + buffer[i1] * frac
    }
}

// ---------------------------------------------------------------------------
// TPDF dither for 16-bit quantization
// ---------------------------------------------------------------------------

/**
 * Triangular-PDF dither at 1 LSB peak-to-peak for float/24-bit -> 16-bit
 * quantization. Decorrelates quantization error from the signal so quiet
 * reverb tails do not turn into harmonic distortion.
 */
class TpdfDither(seed: Long = 0xD17E5L) {
    private val random = Random(seed)

    /** Returns dither in 16-bit LSB units, triangular in (-1, 1). */
    fun nextLsb(): Double = random.nextDouble() - random.nextDouble()

    /** Quantizes a [-1, 1] sample to 16-bit with TPDF dither applied. */
    fun quantize16(value: Double): Int {
        val scaled = value * 32767.0 + nextLsb()
        return kotlin.math.round(scaled).toInt().coerceIn(-32768, 32767)
    }
}

/** Soft ceiling shared by effect stages (same curve as the main limiter). */
internal fun softCeiling(x: Double): Double {
    val knee = 0.88
    val ceiling = 0.977
    val ax = abs(x)
    if (ax <= knee) return x
    val headroom = ceiling - knee
    val compressed = knee + headroom * tanh((ax - knee) / headroom)
    return if (x >= 0.0) compressed else -compressed
}

internal fun dbToLinear(db: Double): Double = 10.0.pow(db / 20.0)

internal fun linearToDb(linear: Double): Double =
    if (linear > 1e-9) 20.0 * log10(linear) else -180.0


// ---------------------------------------------------------------------------
// v2.7: Crossfeed (Bauer-style) / balance / mono
// ---------------------------------------------------------------------------

/**
 * Bauer-style crossfeed: each channel receives a low-passed, attenuated
 * copy of the opposite channel, approximating loudspeaker listening on
 * headphones. [strengthDb] 1.0–15.0 dB (higher = weaker feed),
 * [cutoffHz] 300–2000 Hz one-pole low-pass. Independent implementation
 * from the public principle; no third-party code.
 */
class CrossfeedDsp {
    @Volatile
    var enabled: Boolean = false

    @Volatile
    var strengthDb: Double = 4.5
        set(value) {
            field = if (value.isFinite()) value.coerceIn(1.0, 15.0) else 4.5
        }

    @Volatile
    var cutoffHz: Double = 700.0
        set(value) {
            field = if (value.isFinite()) value.coerceIn(300.0, 2000.0) else 700.0
            updateCoefficients()
        }

    private var sampleRateHz: Double = 48000.0
    private var lpCoeff: Double = 0.0
    private var lpLeft: Double = 0.0
    private var lpRight: Double = 0.0

    fun configure(sampleRateHz: Double) {
        if (sampleRateHz > 0.0) this.sampleRateHz = sampleRateHz
        updateCoefficients()
    }

    private fun updateCoefficients() {
        // One-pole low-pass coefficient for the cutoff frequency.
        lpCoeff = 1.0 - exp(-2.0 * PI * cutoffHz / sampleRateHz)
    }

    fun reset() {
        lpLeft = 0.0
        lpRight = 0.0
    }

    fun isActive(): Boolean = enabled

    /** Feed gain (linear) derived from strength: 10^(-dB/20). */
    fun feedGain(): Double = dbToLinear(-strengthDb)

    fun processFrame(samples: DoubleArray, channels: Int) {
        if (!enabled || channels < 2) return
        val left = samples[0]
        val right = samples[1]
        lpLeft += lpCoeff * (left - lpLeft)
        lpRight += lpCoeff * (right - lpRight)
        val feed = feedGain()
        // Compensate overall level so enabling crossfeed does not jump.
        val norm = 1.0 / (1.0 + feed)
        samples[0] = (left + feed * lpRight) * norm
        samples[1] = (right + feed * lpLeft) * norm
    }
}

/** Equal-power balance gains for balance in -1 (full left) .. 1 (full right). */
fun balanceGains(balance: Double): DoubleArray {
    val b = if (balance.isFinite()) balance.coerceIn(-1.0, 1.0) else 0.0
    val angle = (b + 1.0) * PI / 4.0
    return doubleArrayOf(
        minOf(1.0, kotlin.math.cos(angle) * sqrt2),
        minOf(1.0, sin(angle) * sqrt2),
    )
}

private const val sqrt2: Double = 1.4142135623730951

/** In-place mono mixdown for the first two channels. */
fun applyMono(samples: DoubleArray, channels: Int) {
    if (channels < 2) return
    val mid = 0.5 * (samples[0] + samples[1])
    samples[0] = mid
    samples[1] = mid
}
