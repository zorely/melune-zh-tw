package com.xhd2005.puretone.player

import android.media.AudioFormat
import android.media.AudioTrack
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessorChain
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap

/**
 * Empty [AudioProcessorChain] for the delegate [androidx.media3.exoplayer.audio.DefaultAudioSink].
 *
 * The default chain appends SilenceSkipping + Sonic (16-bit only) after the
 * user processors, and with float output enabled DefaultAudioSink bypasses
 * the whole chain for high-resolution input. Neither can stay: speed is
 * applied by the AudioTrack itself (setEnableAudioTrackPlaybackParams), so
 * this chain only has to report identity duration / no skipped silence.
 * Skip-silence is therefore unsupported and honestly reported as disabled.
 */
@OptIn(UnstableApi::class)
class IdentityAudioProcessorChain : AudioProcessorChain {
    override fun getAudioProcessors(): Array<AudioProcessor> = emptyArray()

    override fun applyPlaybackParameters(
        playbackParameters: PlaybackParameters,
    ): PlaybackParameters = playbackParameters

    override fun applySkipSilenceEnabled(skipSilenceEnabled: Boolean): Boolean = false

    override fun getMediaDuration(playoutDuration: Long): Long = playoutDuration

    override fun getSkippedOutputFrameCount(): Long = 0L
}

/**
 * True 24-bit output sink (v2.4).
 *
 * Why this wrapper exists: Media3 1.5.1 [androidx.media3.exoplayer.audio.DefaultAudioSink]
 * cannot run user processors on a float path. With enableFloatOutput=false
 * its pipeline is ToInt16 -> channel mapping -> trimming -> user chain, so a
 * float/24-bit buffer is truncated to 16-bit *before* the DSP ever sees it
 * (claiming SINK_FORMAT_SUPPORTED_DIRECTLY for float in a forwarding sink
 * does not change that). With enableFloatOutput=true the pipeline for
 * high-resolution input is only ToFloatPcmAudioProcessor and the user chain
 * (EQ / loudness / spatial) is bypassed entirely.
 *
 * So the DSP moves in front of the sink: this wrapper owns
 * [PureToneDspAudioProcessor], feeds it the decoder's raw PCM, and hands the
 * delegate a buffer that already matches the delegate's configuration:
 * - high-resolution input (float / 24-bit / 32-bit) -> PCM float out,
 *   delegate configured as float (AudioTrack ENCODING_PCM_FLOAT). 24-bit
 *   values are exact in float32, low bits included.
 * - 16/8-bit input -> 16-bit out, delegate configured as 16-bit. No fake
 *   up-conversion: a 16-bit file stays a 16-bit output.
 * - if the device cannot open a float AudioTrack for the stream's sample
 *   rate / channel count, high-resolution input is converted to 16-bit by
 *   the DSP instead and [getFormatSupport] reports float as transcoding so
 *   FFmpeg decoders emit 16-bit directly rather than float we would crush.
 * - encoded passthrough/offload formats are forwarded untouched (no DSP,
 *   exactly as before).
 *
 * Speed: the delegate is built with enableAudioTrackPlaybackParams=true and
 * an [IdentityAudioProcessorChain], so 0.75x-1.5x playback and crossfade
 * speed blending run through AudioTrack.setPlaybackParams on both the
 * float and 16-bit paths (Sonic only ever accepted 16-bit).
 *
 * Backpressure: DefaultAudioSink remembers the exact buffer object it was
 * given until fully consumed and asserts retries pass the same object. The
 * processed buffer is therefore retained as pending and re-offered verbatim
 * until the delegate accepts it; the renderer's input buffer is only
 * consumed then, so a retry never double-processes audio.
 */
@OptIn(UnstableApi::class)
class HiResDspAudioSink(
    delegate: AudioSink,
    private val dsp: PureToneDspAudioProcessor,
    private val floatTrackSupported: (sampleRate: Int, channelCount: Int) -> Boolean =
        { sampleRate, channelCount -> probeFloatAudioTrack(sampleRate, channelCount) },
) : ForwardingAudioSink(delegate) {

    /** Encoding of the most recent PCM configuration (INVALID before any). */
    @Volatile
    var outputEncoding: Int = C.ENCODING_INVALID
        private set

    @Volatile
    var inputEncoding: Int = C.ENCODING_INVALID
        private set

    @Volatile
    var outputSampleRate: Int = 0
        private set

    @Volatile
    var outputChannelCount: Int = 0
        private set

    /** Called (on the playback thread) after each PCM configure. */
    @Volatile
    var onOutputFormatChanged: (() -> Unit)? = null

    /**
     * Output mode (v2.6 signal-path panel):
     * - "auto": high-resolution input -> float, 16-bit input -> 16-bit.
     * - "float": always float container (16-bit files are up-converted to
     *   a float container; no resolution is invented, the panel says so).
     * - "int16": always 16-bit (TPDF dither applies when enabled).
     * - "lowLatency": auto encoding with a halved AudioTrack buffer.
     * Takes effect on the next configure (track change / seek rebuild).
     */
    @Volatile
    var outputMode: String = "auto"

    /**
     * Chunk reverse playback (v2.6): processed PCM is accumulated for
     * ~1 second, frame order reversed, then fed to the delegate. Progress
     * keeps moving forward; the audible content of each 1-second chunk is
     * reversed. Local PCM only — the service refuses to enable it for
     * remote streams, and encoded passthrough is never reversed.
     */
    @Volatile
    var reverseEnabled: Boolean = false

    /**
     * 處理後音訊 tap（v2.8 投放）：DSP 後 PCM 的副本餵給串流伺服器。
     * 只在使用者主動投放時由服務設定；null 時零成本。
     * 參數：(buffer 副本, sampleRate, channels, Media3 encoding)。
     */
    @Volatile
    var processedPcmTap: ((ByteBuffer, Int, Int, Int) -> Unit)? = null

    /** DoP 直通（v2.8）：24-bit DoP 載波不經 DSP 修改直送 USB DAC。 */
    @Volatile
    var dopPassthroughEnabled: Boolean = false

    /** HiRes Direct（v2.8 內置 DAC）：格式/位元完美/緩衝，下一首生效。 */
    @Volatile
    var hiresDirectEnabled: Boolean = false
    @Volatile
    var hiresDirectFormat: String = "auto"
    @Volatile
    var hiresBitPerfectMode: String = "whenPossible"
    @Volatile
    var hiresBufferBytes: Int = 0

    private val reverseAccum = java.io.ByteArrayOutputStream()
    private var reverseAccumFrames: Int = 0
    private var reverseFirstPtsUs: Long = 0L

    private var pcmMode: Boolean = false
    private var configuredSampleRate: Int = 0
    private var configuredInputChannels: Int = 0
    private var channelMap: IntArray? = null
    private var trimStartFramesRemaining: Int = 0

    private var pendingSource: ByteBuffer? = null
    private var pendingBuffer: ByteBuffer? = null
    private var pendingPresentationTimeUs: Long = 0L

    override fun supportsFormat(format: Format): Boolean {
        return getFormatSupport(format) != AudioSink.SINK_FORMAT_UNSUPPORTED
    }

    override fun getFormatSupport(format: Format): Int {
        val support = super.getFormatSupport(format)
        if (support == AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY &&
            MimeTypes.AUDIO_RAW == format.sampleMimeType &&
            format.pcmEncoding == C.ENCODING_PCM_FLOAT &&
            !floatTrackSupported(format.sampleRate, format.channelCount)
        ) {
            // Do not promise direct float we cannot play: FFmpeg then emits
            // 16-bit itself instead of float that would be crushed here.
            return AudioSink.SINK_FORMAT_SUPPORTED_WITH_TRANSCODING
        }
        return support
    }

    override fun configure(
        inputFormat: Format,
        specifiedBufferSize: Int,
        outputChannels: IntArray?,
    ) {
        if (pendingBuffer != null) {
            // A processed buffer was never accepted; flush so the delegate
            // does not assert on its remembered buffer identity later.
            clearPending()
            super.flush()
        }
        if (MimeTypes.AUDIO_RAW != inputFormat.sampleMimeType) {
            // Passthrough / offload: no DSP, delegate decides everything.
            pcmMode = false
            inputEncoding = C.ENCODING_INVALID
            outputEncoding = C.ENCODING_INVALID
            outputSampleRate = 0
            outputChannelCount = 0
            trimStartFramesRemaining = 0
            super.configure(inputFormat, specifiedBufferSize, outputChannels)
            return
        }

        val inEncoding = inputFormat.pcmEncoding
        if (!PureToneDspAudioProcessor.isSupportedInputEncoding(inEncoding)) {
            throw AudioSink.ConfigurationException(
                AudioProcessor.UnhandledAudioFormatException(
                    AudioProcessor.AudioFormat(
                        inputFormat.sampleRate,
                        inputFormat.channelCount,
                        inEncoding,
                    ),
                ),
                inputFormat,
            )
        }
        val inChannels = inputFormat.channelCount.coerceAtLeast(1)
        val outChannels = outputChannels?.size?.coerceAtLeast(1) ?: inChannels
        val wantFloat = when (outputMode) {
            "float" -> true
            "int16" -> false
            else -> PureToneDspAudioProcessor.isHighResolutionPcmEncoding(inEncoding)
        }
        val useFloat = wantFloat &&
            floatTrackSupported(inputFormat.sampleRate, outChannels)
        // v2.8: DoP 載波（24-bit packed）直通優先；HiRes Direct 格式次之。
        val dopActive = dopPassthroughEnabled && inEncoding == C.ENCODING_PCM_24BIT
        dsp.dopPassthrough = dopActive
        val hiresEncoding = if (hiresDirectEnabled && !dopActive) {
            when (hiresDirectFormat) {
                "packed24" -> C.ENCODING_PCM_24BIT
                // 8.24 為廠商 32-bit 容器格式，Media3 無對應常數，
                // 以 32-bit 整數容器近似（UI 已明示未逐機型驗證）。
                "format824", "int32" -> C.ENCODING_PCM_32BIT
                "int16" -> C.ENCODING_PCM_16BIT
                "float" -> if (floatTrackSupported(inputFormat.sampleRate, outChannels)) {
                    C.ENCODING_PCM_FLOAT
                } else {
                    C.ENCODING_PCM_16BIT
                }
                else -> null // auto 走既有邏輯
            }
        } else {
            null
        }
        if (hiresDirectEnabled && hiresBitPerfectMode == "on") {
            dsp.setBitPerfectBypass(true)
        }
        val outEncoding = when {
            dopActive -> C.ENCODING_PCM_24BIT
            hiresEncoding != null -> hiresEncoding
            useFloat -> C.ENCODING_PCM_FLOAT
            else -> C.ENCODING_PCM_16BIT
        }

        dsp.outputEncodingOverride = outEncoding
        try {
            dsp.configure(
                AudioProcessor.AudioFormat(
                    inputFormat.sampleRate,
                    inChannels,
                    inEncoding,
                ),
            )
        } catch (e: AudioProcessor.UnhandledAudioFormatException) {
            throw AudioSink.ConfigurationException(e, inputFormat)
        }
        dsp.flush()

        pcmMode = true
        configuredSampleRate = inputFormat.sampleRate
        configuredInputChannels = inChannels
        channelMap = outputChannels?.copyOf()
        inputEncoding = inEncoding
        outputEncoding = outEncoding
        outputSampleRate = inputFormat.sampleRate
        outputChannelCount = outChannels
        // The delegate's trimming processor only runs on its 16-bit
        // pipeline; on the float path encoder-delay (priming) frames are
        // dropped here instead. Encoder padding at end of stream is not
        // trimmed on the float path (same as upstream float output).
        trimStartFramesRemaining = if (useFloat) {
            inputFormat.encoderDelay.coerceAtLeast(0)
        } else {
            0
        }

        val delegateFormat = inputFormat.buildUpon()
            .setPcmEncoding(outEncoding)
            .setChannelCount(outChannels)
            .build()
        // Channel mapping is applied here (the delegate's mapping processor
        // is 16-bit-only and absent from its float pipeline), so the
        // delegate is configured for the final channel count with no map.
        var delegateBufferSize = scaleSpecifiedBufferSize(
            specifiedBufferSize,
            inputFrameBytes = inChannels *
                PureToneDspAudioProcessor.bytesPerSample(inEncoding),
            outputFrameBytes = outChannels *
                PureToneDspAudioProcessor.bytesPerSample(outEncoding),
        )
        if (hiresDirectEnabled && hiresBufferBytes > 0) {
            delegateBufferSize = hiresBufferBytes
        }
        if (outputMode == "lowLatency" && delegateBufferSize > 0) {
            val frameBytes = outChannels *
                PureToneDspAudioProcessor.bytesPerSample(outEncoding)
            delegateBufferSize = (delegateBufferSize / 2 / frameBytes * frameBytes)
                .coerceAtLeast(frameBytes * 1024)
        }
        super.configure(delegateFormat, delegateBufferSize, null)
        onOutputFormatChanged?.invoke()
    }

    override fun handleBuffer(
        buffer: ByteBuffer,
        presentationTimeUs: Long,
        encodedAccessUnitCount: Int,
    ): Boolean {
        if (!pcmMode) {
            return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
        }

        val pending = pendingBuffer
        if (pending != null) {
            if (buffer !== pendingSource) {
                // Renderer contract is retry-same-buffer or flush first.
                // Recover instead of tripping the delegate's identity assert.
                clearPending()
                super.flush()
                dsp.flush()
            } else {
                val accepted = super.handleBuffer(
                    pending,
                    pendingPresentationTimeUs,
                    encodedAccessUnitCount,
                )
                if (accepted) {
                    buffer.position(buffer.limit())
                    clearPending()
                }
                return accepted
            }
        }

        if (!buffer.hasRemaining()) {
            return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
        }

        val processed = processBuffer(buffer) ?: run {
            // Whole buffer was encoder-delay priming: consume and report
            // success without feeding the delegate silence it must not play.
            buffer.position(buffer.limit())
            return true
        }
        processedPcmTap?.let { tap ->
            runCatching {
                val copy = ByteBuffer.allocate(processed.remaining())
                    .order(ByteOrder.LITTLE_ENDIAN)
                copy.put(processed.duplicate())
                copy.flip()
                tap(copy, outputSampleRate, outputChannelCount, outputEncoding)
            }
        }
        if (reverseEnabled) {
            return handleReverseBuffer(buffer, processed, presentationTimeUs)
        }
        val ptsUs = presentationTimeUs + lastTrimmedDurationUs
        val accepted = super.handleBuffer(processed, ptsUs, encodedAccessUnitCount)
        if (accepted) {
            buffer.position(buffer.limit())
        } else {
            pendingSource = buffer
            pendingBuffer = processed
            pendingPresentationTimeUs = ptsUs
        }
        return accepted
    }

    private fun handleReverseBuffer(
        source: ByteBuffer,
        processed: ByteBuffer,
        presentationTimeUs: Long,
    ): Boolean {
        val frameBytes = outputChannelCount.coerceAtLeast(1) *
            PureToneDspAudioProcessor.bytesPerSample(outputEncoding)
        val frames = if (frameBytes > 0) processed.remaining() / frameBytes else 0
        if (frames == 0) {
            source.position(source.limit())
            return true
        }
        if (reverseAccumFrames == 0) {
            reverseFirstPtsUs = presentationTimeUs + lastTrimmedDurationUs
        }
        val bytes = ByteArray(frames * frameBytes)
        processed.get(bytes)
        reverseAccum.write(bytes)
        reverseAccumFrames += frames
        val chunkFrames = outputSampleRate.coerceAtLeast(8000) // ~1 second
        if (reverseAccumFrames < chunkFrames) {
            source.position(source.limit())
            return true
        }
        val reversed = reverseFrames(reverseAccum.toByteArray(), frameBytes)
        reverseAccum.reset()
        reverseAccumFrames = 0
        val accepted = super.handleBuffer(reversed, reverseFirstPtsUs, 0)
        if (accepted) {
            source.position(source.limit())
        } else {
            pendingSource = source
            pendingBuffer = reversed
            pendingPresentationTimeUs = reverseFirstPtsUs
        }
        return accepted
    }

    private fun clearReverseAccum() {
        reverseAccum.reset()
        reverseAccumFrames = 0
    }

    override fun playToEndOfStream() {
        if (pendingBuffer == null && reverseAccumFrames > 0) {
            val frameBytes = outputChannelCount.coerceAtLeast(1) *
                PureToneDspAudioProcessor.bytesPerSample(outputEncoding)
            pendingBuffer = reverseFrames(reverseAccum.toByteArray(), frameBytes)
            pendingSource = null
            pendingPresentationTimeUs = reverseFirstPtsUs
            clearReverseAccum()
        }
        val pending = pendingBuffer
        if (pending != null) {
            val accepted = super.handleBuffer(pending, pendingPresentationTimeUs, 0)
            if (!accepted) return
            pendingSource?.position(pendingSource?.limit() ?: 0)
            clearPending()
        }
        super.playToEndOfStream()
    }

    override fun isEnded(): Boolean =
        pendingBuffer == null && reverseAccumFrames == 0 && super.isEnded()

    override fun hasPendingData(): Boolean =
        pendingBuffer != null || reverseAccumFrames > 0 || super.hasPendingData()

    override fun flush() {
        clearPending()
        clearReverseAccum()
        if (pcmMode) dsp.flush()
        super.flush()
    }

    override fun reset() {
        clearPending()
        clearReverseAccum()
        pcmMode = false
        trimStartFramesRemaining = 0
        dsp.reset()
        super.reset()
    }

    override fun release() {
        clearPending()
        super.release()
    }

    private var lastTrimmedDurationUs: Long = 0L

    /**
     * Runs one input buffer through the DSP (and channel mapping / priming
     * trim). Returns null when the whole buffer was trimmed priming.
     * Does not consume [buffer]; the caller consumes it once the delegate
     * accepts the processed buffer.
     */
    private fun processBuffer(buffer: ByteBuffer): ByteBuffer? {
        lastTrimmedDurationUs = 0L
        val inFrameBytes = configuredInputChannels *
            PureToneDspAudioProcessor.bytesPerSample(inputEncoding)
        var frameCount = buffer.remaining() / inFrameBytes
        var startOffset = buffer.position()

        if (trimStartFramesRemaining > 0 && frameCount > 0) {
            val trimFrames = minOf(trimStartFramesRemaining, frameCount)
            trimStartFramesRemaining -= trimFrames
            frameCount -= trimFrames
            startOffset += trimFrames * inFrameBytes
            if (configuredSampleRate > 0) {
                lastTrimmedDurationUs =
                    trimFrames.toLong() * 1_000_000L / configuredSampleRate.toLong()
            }
            if (frameCount == 0) return null
        }

        val slice = buffer.duplicate()
        slice.position(startOffset)
        slice.limit(startOffset + frameCount * inFrameBytes)
        slice.order(ByteOrder.LITTLE_ENDIAN)
        dsp.queueInput(slice)
        val dspOut = dsp.output
        val map = channelMap
        val outBytesPerSample = PureToneDspAudioProcessor.bytesPerSample(outputEncoding)
        val result = if (map == null || isIdentityChannelMap(map, configuredInputChannels)) {
            // Copy out of the DSP's reusable buffer: the delegate may hold
            // this buffer across retries while the DSP is reused.
            val copy = ByteBuffer.allocateDirect(dspOut.remaining())
                .order(ByteOrder.LITTLE_ENDIAN)
            copy.put(dspOut)
            copy.flip()
            copy
        } else {
            applyChannelMap(dspOut, map, configuredInputChannels, outBytesPerSample)
        }
        return result
    }

    private fun clearPending() {
        pendingSource = null
        pendingBuffer = null
        pendingPresentationTimeUs = 0L
    }

    companion object {
        private val floatProbeCache = ConcurrentHashMap<Long, Boolean>()

        /**
         * Whether an ENCODING_PCM_FLOAT AudioTrack can be opened for this
         * rate / channel count. getMinBufferSize returns an error code for
         * unsupported combinations; results are cached per combination.
         */
        fun probeFloatAudioTrack(sampleRate: Int, channelCount: Int): Boolean {
            if (sampleRate <= 0 || channelCount <= 0) return false
            val key = (sampleRate.toLong() shl 8) or channelCount.toLong()
            floatProbeCache[key]?.let { return it }
            val supported = runCatching {
                val channelConfig = Util.getAudioTrackChannelConfig(channelCount)
                channelConfig != AudioFormat.CHANNEL_INVALID &&
                    AudioTrack.getMinBufferSize(
                        sampleRate,
                        channelConfig,
                        AudioFormat.ENCODING_PCM_FLOAT,
                    ) > 0
            }.getOrDefault(false)
            floatProbeCache[key] = supported
            return supported
        }

        /** Reverses interleaved PCM frame order (chunk reverse playback). */
        internal fun reverseFrames(bytes: ByteArray, frameBytes: Int): ByteBuffer {
            val frames = if (frameBytes > 0) bytes.size / frameBytes else 0
            val out = ByteBuffer.allocateDirect(frames * frameBytes)
                .order(ByteOrder.LITTLE_ENDIAN)
            for (frame in frames - 1 downTo 0) {
                out.put(bytes, frame * frameBytes, frameBytes)
            }
            out.flip()
            return out
        }

        /** Output bit depth for display: float = 32, 16-bit = 16, else 0. */
        fun outputBitDepthForEncoding(encoding: Int): Int {
            return when (encoding) {
                C.ENCODING_PCM_FLOAT -> 32
                C.ENCODING_PCM_32BIT -> 32
                C.ENCODING_PCM_24BIT -> 24
                C.ENCODING_PCM_16BIT -> 16
                else -> 0
            }
        }

        internal fun isIdentityChannelMap(map: IntArray, inputChannels: Int): Boolean {
            if (map.size != inputChannels) return false
            for (i in map.indices) {
                if (map[i] != i) return false
            }
            return true
        }

        /**
         * Applies an outputChannels map (output index -> input index, the
         * ChannelMappingAudioProcessor semantics) to interleaved PCM bytes.
         * Out-of-range indices become silence instead of crashing.
         */
        internal fun applyChannelMap(
            input: ByteBuffer,
            map: IntArray,
            inputChannels: Int,
            bytesPerSample: Int,
        ): ByteBuffer {
            val inFrameBytes = inputChannels * bytesPerSample
            val frameCount = if (inFrameBytes > 0) input.remaining() / inFrameBytes else 0
            val out = ByteBuffer.allocateDirect(frameCount * map.size * bytesPerSample)
                .order(ByteOrder.LITTLE_ENDIAN)
            val base = input.position()
            val sample = ByteArray(bytesPerSample)
            for (frame in 0 until frameCount) {
                val frameBase = base + frame * inFrameBytes
                for (inputIndex in map) {
                    if (inputIndex in 0 until inputChannels) {
                        val dup = input.duplicate()
                        dup.position(frameBase + inputIndex * bytesPerSample)
                        dup.get(sample)
                        out.put(sample)
                    } else {
                        repeat(bytesPerSample) { out.put(0) }
                    }
                }
            }
            out.flip()
            return out
        }

        /**
         * A renderer-specified buffer size is expressed for the input
         * format; rescale it to the output frame size and align it so the
         * AudioTrack buffer stays a whole number of output frames.
         */
        internal fun scaleSpecifiedBufferSize(
            specifiedBufferSize: Int,
            inputFrameBytes: Int,
            outputFrameBytes: Int,
        ): Int {
            if (specifiedBufferSize <= 0 || inputFrameBytes <= 0 || outputFrameBytes <= 0) {
                return specifiedBufferSize
            }
            if (inputFrameBytes == outputFrameBytes) return specifiedBufferSize
            val frames = specifiedBufferSize / inputFrameBytes
            return (frames * outputFrameBytes).coerceAtLeast(outputFrameBytes)
        }
    }
}
