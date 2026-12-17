package com.xhd2005.puretone.player.usb

import android.media.AudioDeviceInfo
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.AuxEffectInfo
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * Media3 [AudioSink] feeding the USB DAC exclusive stream.
 *
 * Input is the DSP-processed PCM from HiResDspAudioSink (float for
 * high-resolution, 16-bit otherwise); conversion to the DAC's integer
 * format happens here with the manager's digital gain. Position is
 * anchored to frames the native layer has actually submitted to the
 * device, so progress/lyrics track audible output.
 *
 * Contract notes:
 * - handleBuffer returns false when the native ring cannot take the
 *   whole buffer (renderer retries with the same buffer).
 * - Playback speed is locked to 1x: USB exclusive cannot time-stretch
 *   without resampling, so getPlaybackParameters reports 1x honestly
 *   and the service disables crossfade/speed in this mode.
 * - Pause keeps the iso stream alive with silence (DAC clock stays
 *   locked, no re-lock pop on resume); position freezes.
 */
@OptIn(UnstableApi::class)
class UsbAudioSink(private val manager: UsbAudioManager) : AudioSink {

    private var listener: AudioSink.Listener? = null
    private var audioAttributes: AudioAttributes = AudioAttributes.DEFAULT
    private var volume: Float = 1.0f
    private var playbackParameters: PlaybackParameters = PlaybackParameters.DEFAULT
    private var skipSilenceEnabled: Boolean = false

    private var configuredFormat: Format? = null
    private var streamFormat: UsbAudioManager.StreamFormat? = null
    private var startPtsUs: Long = C.TIME_UNSET
    private var submittedAtStart: Long = 0L
    private var lastPositionUs: Long = 0L
    private var discontinuityPending: Boolean = true
    private var endOfStream: Boolean = false
    private var framesWritten: Long = 0L

    override fun setListener(listener: AudioSink.Listener) {
        this.listener = listener
    }

    override fun supportsFormat(format: Format): Boolean =
        getFormatSupport(format) != AudioSink.SINK_FORMAT_UNSUPPORTED

    override fun getFormatSupport(format: Format): Int {
        if (MimeTypes.AUDIO_RAW != format.sampleMimeType) {
            return AudioSink.SINK_FORMAT_UNSUPPORTED
        }
        if (format.pcmEncoding != C.ENCODING_PCM_FLOAT &&
            format.pcmEncoding != C.ENCODING_PCM_16BIT &&
            format.pcmEncoding != C.ENCODING_PCM_24BIT
        ) {
            return AudioSink.SINK_FORMAT_UNSUPPORTED
        }
        return if (manager.canPlay(format.sampleRate, format.channelCount)) {
            AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY
        } else {
            AudioSink.SINK_FORMAT_UNSUPPORTED
        }
    }

    override fun configure(
        inputFormat: Format,
        specifiedBufferSize: Int,
        outputChannels: IntArray?,
    ) {
        val channels = outputChannels?.size ?: inputFormat.channelCount
        val format = manager.openStream(inputFormat.sampleRate, channels)
            ?: throw AudioSink.ConfigurationException(
                manager.diagnostics().lastError.ifBlank { "USB 獨佔輸出無法啟動" },
                inputFormat,
            )
        configuredFormat = inputFormat
        streamFormat = format
        // DAC warm-up silence (v2.7): feed silence first so the DAC clock
        // locks before real audio, reducing start pops/missing head.
        val warmupMs = manager.v27Options.warmupSilenceMs
        if (warmupMs > 0) {
            val silenceFrames = format.sampleRate * warmupMs / 1000
            val silence = ByteArray(silenceFrames * format.frameBytes)
            var offset = 0
            while (offset < silence.size) {
                val accepted = manager.writePcm(silence, offset, silence.size - offset)
                if (accepted <= 0) break
                offset += accepted
            }
        }
        discontinuityPending = true
        endOfStream = false
        framesWritten = 0L
        submittedAtStart = manager.streamStats().getOrElse(0) { 0L }
        lastPositionUs = 0L
    }

    override fun play() {
        manager.setStreamPaused(false)
    }

    override fun pause() {
        manager.setStreamPaused(true)
    }

    override fun handleBuffer(
        buffer: ByteBuffer,
        presentationTimeUs: Long,
        encodedAccessUnitCount: Int,
    ): Boolean {
        val format = streamFormat ?: return false
        val input = configuredFormat ?: return false
        if (!buffer.hasRemaining()) return true
        if (discontinuityPending) {
            startPtsUs = presentationTimeUs
            submittedAtStart = manager.streamStats().getOrElse(0) { 0L }
            lastPositionUs = presentationTimeUs
            discontinuityPending = false
        }
        val packed = convertToDacFormat(buffer.duplicate(), input, format)
            ?: return false
        // Backpressure: only accept when the whole buffer fits the ring
        // and the queued audio stays under the user buffer target (v2.7,
        // 100/200/400/600 ms). The first buffer is always accepted so
        // playback can start.
        val queuedFrames = manager.streamStats().getOrElse(1) { 0L }
        val queuedBytes = queuedFrames * format.frameBytes
        val targetBytes = format.sampleRate.toLong() *
            manager.v27Options.bufferMs / 1000L * format.frameBytes
        if (queuedFrames > 0 &&
            (queuedBytes + packed.size > RING_CAPACITY_BYTES - format.frameBytes * 4096 ||
                queuedBytes > targetBytes)
        ) {
            return false
        }
        var offset = 0
        while (offset < packed.size) {
            val accepted = manager.writePcm(packed, offset, packed.size - offset)
            if (accepted <= 0) {
                // Ring filled mid-write (should not happen after the
                // occupancy check); report backpressure. Already-written
                // frames stay queued — the renderer will retry the same
                // buffer, so track written frames to avoid duplication by
                // consuming the input and keeping the remainder here.
                pendingRemainder = packed.copyOfRange(offset, packed.size)
                buffer.position(buffer.limit())
                framesWritten += offset / format.frameBytes
                return true
            }
            offset += accepted
        }
        framesWritten += packed.size / format.frameBytes
        buffer.position(buffer.limit())
        return true
    }

    private var pendingRemainder: ByteArray? = null

    /** Flushes any remainder kept from a partial ring write. */
    private fun drainPendingRemainder(): Boolean {
        val remainder = pendingRemainder ?: return true
        val accepted = manager.writePcm(remainder, 0, remainder.size)
        if (accepted >= remainder.size) {
            pendingRemainder = null
            return true
        }
        if (accepted > 0) {
            pendingRemainder = remainder.copyOfRange(accepted, remainder.size)
        }
        return false
    }

    override fun playToEndOfStream() {
        endOfStream = true
        drainPendingRemainder()
    }

    override fun isEnded(): Boolean {
        if (!endOfStream) return false
        if (pendingRemainder != null && !drainPendingRemainder()) return false
        val queued = manager.streamStats().getOrElse(1) { 0L }
        return queued <= 0L
    }

    override fun hasPendingData(): Boolean {
        if (pendingRemainder != null) return true
        return manager.streamStats().getOrElse(1) { 0L } > 0L
    }

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
        val format = streamFormat ?: return lastPositionUs
        if (startPtsUs == C.TIME_UNSET) return lastPositionUs
        val submitted = manager.streamStats().getOrElse(0) { 0L }
        val playedFrames = (submitted - submittedAtStart).coerceAtLeast(0L)
        val position = startPtsUs + playedFrames * 1_000_000L / format.sampleRate
        // Monotonic: never report backwards within a stream segment.
        if (position > lastPositionUs) lastPositionUs = position
        return lastPositionUs
    }

    override fun handleDiscontinuity() {
        discontinuityPending = true
        manager.flushStream()
        pendingRemainder = null
        endOfStream = false
    }

    override fun setPlaybackParameters(playbackParameters: PlaybackParameters) {
        // Speed is locked to 1x on the USB path (see class doc); pitch is
        // handled upstream in the DSP, so report speed 1 honestly.
        this.playbackParameters = PlaybackParameters(1.0f, playbackParameters.pitch)
    }

    override fun getPlaybackParameters(): PlaybackParameters = playbackParameters

    override fun setSkipSilenceEnabled(skipSilenceEnabled: Boolean) {
        this.skipSilenceEnabled = false
    }

    override fun getSkipSilenceEnabled(): Boolean = false

    override fun setAudioAttributes(audioAttributes: AudioAttributes) {
        this.audioAttributes = audioAttributes
    }

    override fun getAudioAttributes(): AudioAttributes = audioAttributes

    override fun setAudioSessionId(audioSessionId: Int) {
        // No AudioTrack session on the USB path.
    }

    override fun setAuxEffectInfo(auxEffectInfo: AuxEffectInfo) {
        // Aux effects do not apply to exclusive output.
    }

    override fun setPreferredDevice(audioDeviceInfo: AudioDeviceInfo?) {
        // Routing is fixed to the claimed DAC.
    }

    override fun enableTunnelingV21() {
        // Not supported on the USB path.
    }

    override fun disableTunneling() {
        // Not supported on the USB path.
    }

    override fun setVolume(volume: Float) {
        // Bit-perfect bypasses digital volume entirely (v2.7).
        this.volume = if (manager.bitPerfectDecision.bypassDigitalVolume) {
            1.0f
        } else {
            volume.coerceIn(0f, 1f)
        }
    }

    override fun flush() {
        manager.flushStream()
        pendingRemainder = null
        endOfStream = false
        discontinuityPending = true
    }

    override fun reset() {
        flush()
        configuredFormat = null
        streamFormat = null
        startPtsUs = C.TIME_UNSET
        lastPositionUs = 0L
        framesWritten = 0L
    }

    override fun release() {
        // The manager owns the session lifecycle (shared across decks);
        // releasing one deck's sink must not kill the stream.
        reset()
    }

    /**
     * Converts DSP PCM (float or 16-bit, interleaved) to the DAC integer
     * format with digital gain. 24-bit files arrive as float where every
     * 24-bit value is exact, so float -> 24-in-32 conversion is lossless
     * at unity gain.
     */
    private fun convertToDacFormat(
        buffer: ByteBuffer,
        input: Format,
        format: UsbAudioManager.StreamFormat,
    ): ByteArray? {
        buffer.order(ByteOrder.LITTLE_ENDIAN)
        // DoP / 24-bit packed passthrough (v2.8): exact repack into the DAC
        // subslot with no gain, resampling or volume — the DoP marker byte
        // must reach the DAC untouched. Requires the DAC stream rate to
        // equal the DoP carrier rate (checked by canPlay at configure).
        if (input.pcmEncoding == C.ENCODING_PCM_24BIT) {
            if (input.sampleRate != format.sampleRate) return null
            val frames24 = buffer.remaining() / (input.channelCount * 3)
            if (frames24 <= 0) return ByteArray(0)
            val out24 = ByteArray(frames24 * format.frameBytes)
            var outPos24 = 0
            val shift = (format.subslotBytes * 8) - 24
            repeat(frames24) {
                for (channel in 0 until format.channels) {
                    val sample24 = if (channel < input.channelCount) {
                        val b0 = buffer.get().toInt() and 0xFF
                        val b1 = buffer.get().toInt() and 0xFF
                        val b2 = buffer.get().toInt() and 0xFF
                        b0 or (b1 shl 8) or (b2 shl 16)
                    } else {
                        0
                    }
                    val shifted = sample24.toLong() shl shift
                    for (i in 0 until format.subslotBytes) {
                        out24[outPos24++] = ((shifted shr (8 * i)) and 0xFF).toByte()
                    }
                }
            }
            return out24
        }
        val inputBytesPerSample = if (input.pcmEncoding == C.ENCODING_PCM_FLOAT) 4 else 2
        val frameBytesIn = input.channelCount * inputBytesPerSample
        if (frameBytesIn <= 0) return null
        val frames = buffer.remaining() / frameBytesIn
        if (frames <= 0) return ByteArray(0)
        // Decode all input frames first so the sample-rate limit resampler
        // (v2.7) can interpolate when the DAC stream rate differs.
        val decoded = Array(frames) { DoubleArray(input.channelCount) }
        for (frame in 0 until frames) {
            for (channel in 0 until input.channelCount) {
                decoded[frame][channel] = readSample(buffer, input.pcmEncoding)
            }
        }
        val inputRate = input.sampleRate.coerceAtLeast(1)
        val outputFrames = if (inputRate == format.sampleRate) {
            frames
        } else {
            maxOf(1, (frames.toLong() * format.sampleRate / inputRate).toInt())
        }
        val out = ByteArray(outputFrames * format.frameBytes)
        var outPos = 0
        val subslot = format.subslotBytes
        val bits = format.bitResolution.coerceIn(16, 32)
        for (frame in 0 until outputFrames) {
            // Linear interpolation position in the input buffer.
            val srcPos = if (outputFrames == frames) {
                frame.toDouble()
            } else {
                frame.toDouble() * inputRate / format.sampleRate
            }
            val srcIndex = srcPos.toInt().coerceIn(0, frames - 1)
            val frac = (srcPos - srcIndex).coerceIn(0.0, 1.0)
            val nextIndex = minOf(srcIndex + 1, frames - 1)
            for (channel in 0 until format.channels) {
                val sample = if (channel < input.channelCount) {
                    decoded[srcIndex][channel] * (1.0 - frac) +
                        decoded[nextIndex][channel] * frac
                } else {
                    0.0
                }
                val gain = volume.toDouble() * manager.channelGain(channel)
                val scaled = (sample * gain).coerceIn(-1.0, 1.0)
                outPos = writeIntegerSample(out, outPos, scaled, subslot, bits)
            }
        }
        return out
    }

    private fun readSample(buffer: ByteBuffer, encoding: Int): Double {
        return if (encoding == C.ENCODING_PCM_FLOAT) {
            buffer.getFloat().toDouble()
        } else {
            buffer.getShort().toDouble() / 32768.0
        }
    }

    private fun writeIntegerSample(
        out: ByteArray,
        offset: Int,
        value: Double,
        subslotBytes: Int,
        bitResolution: Int,
    ): Int {
        // Left-justify within the subslot: 24-bit in a 4-byte subslot is
        // value << 8, which is what UAC2 DACs expect.
        val maxValue = (1L shl (bitResolution - 1)) - 1L
        var intValue = (value * maxValue.toDouble()).roundToInt().toLong()
        intValue = intValue.coerceIn(-maxValue - 1, maxValue)
        val shift = (subslotBytes * 8) - bitResolution
        val shifted = intValue shl shift
        var pos = offset
        for (i in 0 until subslotBytes) {
            out[pos++] = ((shifted shr (8 * i)) and 0xFF).toByte()
        }
        return pos
    }

    companion object {
        private const val RING_CAPACITY_BYTES = 4 * 1024 * 1024
    }
}
