package com.xhd2005.puretone

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import com.xhd2005.puretone.player.HiResDspAudioSink
import com.xhd2005.puretone.player.IdentityAudioProcessorChain
import com.xhd2005.puretone.player.PureToneDspAudioProcessor
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * True 24-bit output (v2.4): high-resolution input must reach the AudioTrack
 * as float with every 24-bit value exact, EQ/loudness must still run on that
 * path, 16-bit input must stay 16-bit, and devices without a float
 * AudioTrack must fall back honestly instead of promising direct float.
 */
class HiResOutputTest {

    // ---- DSP conversion exactness ----

    @Test
    fun flat24BitToFloatIsExactIncludingLowBits() {
        val dsp = PureToneDspAudioProcessor().apply { setPreset("flat") }
        val samples = intArrayOf(
            0x000001, 0x123456, -0x800000, 0x7FFFFF,
            -1, 0, 0x400000, -0x123456,
        )
        val out = dsp.processPcm24SamplesForTest(samples, 48000, 2)
        assertEquals(samples.size, out.size)
        for (i in samples.indices) {
            val expected = samples[i].toFloat() / 8388608.0f
            assertEquals(
                "sample ${samples[i]} must survive exactly",
                expected.toRawBits(),
                out[i].toRawBits(),
            )
        }
        // The lowest bit is not truncated away (the old 16-bit path zeroed it).
        assertTrue(out[0] != 0.0f)
        assertTrue(abs(out[1] - (0x123400.toFloat() / 8388608.0f)) > 0.0f)
    }

    @Test
    fun flat24BitPeakIsNotSoftLimited() {
        // Flat conversion must bypass the limiter knee: full-scale 24-bit
        // peaks pass at their exact value, not compressed to ~0.977.
        val dsp = PureToneDspAudioProcessor().apply { setPreset("flat") }
        val out = dsp.processPcm24SamplesForTest(
            intArrayOf(0x7FFFFF, -0x800000),
            48000,
            2,
        )
        assertEquals((0x7FFFFF.toFloat() / 8388608.0f).toRawBits(), out[0].toRawBits())
        assertEquals((-1.0f).toRawBits(), out[1].toRawBits())
    }

    @Test
    fun eqStillAppliesOn24BitFloatPath() {
        val sampleRate = 48000
        val frames = 16384
        val tone24 = IntArray(frames * 2) { idx ->
            val f = idx / 2
            (0.25 * sin(2.0 * PI * 40.0 * f / sampleRate) * 8388607.0).toInt()
        }
        fun rms(values: FloatArray): Double {
            var sum = 0.0
            for (v in values) sum += v.toDouble() * v.toDouble()
            return sqrt(sum / values.size)
        }
        val flat = PureToneDspAudioProcessor().apply { setPreset("flat") }
        val bass = PureToneDspAudioProcessor().apply { setPreset("bass") }
        val flatOut = flat.processPcm24SamplesForTest(tone24.copyOf(), sampleRate, 2)
        val bassOut = bass.processPcm24SamplesForTest(tone24.copyOf(), sampleRate, 2)
        assertTrue(
            "bass EQ must boost sub-bass on the float path: flat=${rms(flatOut)} bass=${rms(bassOut)}",
            rms(bassOut) > rms(flatOut) * 1.45,
        )
    }

    @Test
    fun outputGainStillAppliesOn24BitFloatPath() {
        val dsp = PureToneDspAudioProcessor().apply {
            setPreset("flat")
            setOutputGainDb(6.0)
        }
        val out = dsp.processPcm24SamplesForTest(
            intArrayOf(0x100000, 0x100000),
            48000,
            2,
        )
        // 0x100000 / 2^23 = 0.125; +6 dB is ~1.995x, below the limiter knee.
        assertTrue("expected ~0.249, got ${out[0]}", abs(out[0] - 0.2494f) < 0.01f)
    }

    @Test
    fun sixteenBitInputStaysSixteenBit() {
        val dsp = PureToneDspAudioProcessor().apply { setPreset("flat") }
        val bytes = ByteArray(8)
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(0x1234)
        buf.putShort((-0x1234).toShort())
        buf.putShort(32767)
        buf.putShort(-32768)
        val out = dsp.processRawSamplesForTest(bytes, C.ENCODING_PCM_16BIT, 48000, 2)
        assertEquals("16-bit in must stay 16-bit out (no fake up-conversion)", 8, out.size)
        assertTrue(bytes.contentEquals(out))
    }

    @Test
    fun forced16BitOutputRoundsInsteadOfTruncating() {
        val dsp = PureToneDspAudioProcessor().apply { setPreset("flat") }
        // 0x1234FF: low byte 0xFF must round the 16-bit result up to 0x1235.
        val samples = intArrayOf(0x1234FF, 0x123480)
        val bytes = ByteArray(samples.size * 3)
        samples.forEachIndexed { i, sample ->
            bytes[i * 3] = (sample and 0xFF).toByte()
            bytes[i * 3 + 1] = ((sample ushr 8) and 0xFF).toByte()
            bytes[i * 3 + 2] = ((sample ushr 16) and 0xFF).toByte()
        }
        val out = dsp.processRawSamplesForTest(
            bytes,
            C.ENCODING_PCM_24BIT,
            48000,
            2,
            outputEncodingOverride = C.ENCODING_PCM_16BIT,
        )
        val outBuf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x1235, outBuf.getShort().toInt())
        assertEquals(0x1235, outBuf.getShort().toInt())
    }

    @Test
    fun bigEndian24BitConvertsExactly() {
        val dsp = PureToneDspAudioProcessor().apply { setPreset("flat") }
        // 0x123456 and -0x800000 in big-endian byte order.
        val bytes = byteArrayOf(0x12, 0x34, 0x56, -0x80, 0x00, 0x00)
        val out = dsp.processRawSamplesForTest(
            bytes,
            C.ENCODING_PCM_24BIT_BIG_ENDIAN,
            48000,
            2,
        )
        val outBuf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(
            (0x123456.toFloat() / 8388608.0f).toRawBits(),
            outBuf.getFloat().toRawBits(),
        )
        assertEquals((-1.0f).toRawBits(), outBuf.getFloat().toRawBits())
    }

    @Test
    fun outputEncodingPolicy() {
        assertEquals(
            C.ENCODING_PCM_FLOAT,
            PureToneDspAudioProcessor.defaultOutputEncoding(C.ENCODING_PCM_24BIT),
        )
        assertEquals(
            C.ENCODING_PCM_FLOAT,
            PureToneDspAudioProcessor.defaultOutputEncoding(C.ENCODING_PCM_FLOAT),
        )
        assertEquals(
            C.ENCODING_PCM_FLOAT,
            PureToneDspAudioProcessor.defaultOutputEncoding(C.ENCODING_PCM_32BIT),
        )
        assertEquals(
            C.ENCODING_PCM_16BIT,
            PureToneDspAudioProcessor.defaultOutputEncoding(C.ENCODING_PCM_16BIT),
        )
        assertEquals(32, HiResDspAudioSink.outputBitDepthForEncoding(C.ENCODING_PCM_FLOAT))
        assertEquals(16, HiResDspAudioSink.outputBitDepthForEncoding(C.ENCODING_PCM_16BIT))
        assertEquals(0, HiResDspAudioSink.outputBitDepthForEncoding(C.ENCODING_INVALID))
    }

    // ---- Sink wrapper ----

    private class FakeDelegate : ForwardingAudioSink(dummySink()) {
        var acceptBuffers: Boolean = true
        var configuredFormat: Format? = null
        var configuredOutputChannels: IntArray? = null
        var flushCount: Int = 0
        val received = mutableListOf<ByteArray>()
        val receivedPtsUs = mutableListOf<Long>()

        override fun getFormatSupport(format: Format): Int {
            if (MimeTypes.AUDIO_RAW != format.sampleMimeType) {
                return AudioSink.SINK_FORMAT_UNSUPPORTED
            }
            return if (format.pcmEncoding == C.ENCODING_PCM_16BIT ||
                format.pcmEncoding == C.ENCODING_PCM_FLOAT
            ) {
                AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY
            } else {
                AudioSink.SINK_FORMAT_SUPPORTED_WITH_TRANSCODING
            }
        }

        override fun configure(
            inputFormat: Format,
            specifiedBufferSize: Int,
            outputChannels: IntArray?,
        ) {
            configuredFormat = inputFormat
            configuredOutputChannels = outputChannels
        }

        override fun handleBuffer(
            buffer: ByteBuffer,
            presentationTimeUs: Long,
            encodedAccessUnitCount: Int,
        ): Boolean {
            if (!acceptBuffers) return false
            val bytes = ByteArray(buffer.remaining())
            buffer.duplicate().get(bytes)
            received.add(bytes)
            receivedPtsUs.add(presentationTimeUs)
            buffer.position(buffer.limit())
            return true
        }

        override fun flush() {
            flushCount++
        }

        override fun isEnded(): Boolean = true

        override fun hasPendingData(): Boolean = false

        companion object {
            private fun dummySink(): AudioSink {
                return Proxy.newProxyInstance(
                    AudioSink::class.java.classLoader,
                    arrayOf(AudioSink::class.java),
                ) { _, method, _ ->
                    when (method.returnType) {
                        java.lang.Boolean.TYPE -> false
                        Integer.TYPE -> 0
                        java.lang.Long.TYPE -> 0L
                        java.lang.Float.TYPE -> 0f
                        PlaybackParameters::class.java -> PlaybackParameters.DEFAULT
                        else -> null
                    }
                } as AudioSink
            }
        }
    }

    private fun pcmFormat(encoding: Int, sampleRate: Int = 48000, channels: Int = 2): Format {
        return Format.Builder()
            .setSampleMimeType(MimeTypes.AUDIO_RAW)
            .setSampleRate(sampleRate)
            .setChannelCount(channels)
            .setPcmEncoding(encoding)
            .build()
    }

    private fun pcm24Buffer(samples: IntArray): ByteBuffer {
        val buffer = ByteBuffer.allocateDirect(samples.size * 3)
            .order(ByteOrder.LITTLE_ENDIAN)
        for (sample in samples) {
            buffer.put((sample and 0xFF).toByte())
            buffer.put(((sample ushr 8) and 0xFF).toByte())
            buffer.put(((sample ushr 16) and 0xFF).toByte())
        }
        buffer.flip()
        return buffer
    }

    @Test
    fun sinkConfiguresDelegateAsFloatFor24Bit() {
        val delegate = FakeDelegate()
        val sink = HiResDspAudioSink(delegate, PureToneDspAudioProcessor()) { _, _ -> true }
        sink.configure(pcmFormat(C.ENCODING_PCM_24BIT), 0, null)
        assertEquals(C.ENCODING_PCM_FLOAT, delegate.configuredFormat?.pcmEncoding)
        assertEquals(C.ENCODING_PCM_FLOAT, sink.outputEncoding)

        val input = pcm24Buffer(intArrayOf(0x000001, 0x123456))
        assertTrue(sink.handleBuffer(input, 0L, 0))
        assertEquals(1, delegate.received.size)
        val out = ByteBuffer.wrap(delegate.received[0]).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(
            (0x000001.toFloat() / 8388608.0f).toRawBits(),
            out.getFloat().toRawBits(),
        )
        assertEquals(
            (0x123456.toFloat() / 8388608.0f).toRawBits(),
            out.getFloat().toRawBits(),
        )
        // Input consumed only after the delegate accepted the processed buffer.
        assertFalse(input.hasRemaining())
    }

    @Test
    fun sinkKeeps16BitPathFor16BitInput() {
        val delegate = FakeDelegate()
        val sink = HiResDspAudioSink(delegate, PureToneDspAudioProcessor()) { _, _ -> true }
        sink.configure(pcmFormat(C.ENCODING_PCM_16BIT), 0, null)
        assertEquals(C.ENCODING_PCM_16BIT, delegate.configuredFormat?.pcmEncoding)
        assertEquals(C.ENCODING_PCM_16BIT, sink.outputEncoding)
    }

    @Test
    fun sinkFallsBackTo16BitWhenFloatTrackUnsupported() {
        val delegate = FakeDelegate()
        val sink = HiResDspAudioSink(delegate, PureToneDspAudioProcessor()) { _, _ -> false }
        // FFmpeg must be told float is transcoding so it emits 16-bit itself.
        assertEquals(
            AudioSink.SINK_FORMAT_SUPPORTED_WITH_TRANSCODING,
            sink.getFormatSupport(pcmFormat(C.ENCODING_PCM_FLOAT)),
        )
        sink.configure(pcmFormat(C.ENCODING_PCM_24BIT), 0, null)
        assertEquals(C.ENCODING_PCM_16BIT, delegate.configuredFormat?.pcmEncoding)
        assertEquals(C.ENCODING_PCM_16BIT, sink.outputEncoding)
    }

    @Test
    fun sinkBackpressureRetriesSameProcessedBufferWithoutDoubleProcessing() {
        val delegate = FakeDelegate()
        val dsp = PureToneDspAudioProcessor().apply { setOutputGainDb(6.0) }
        val sink = HiResDspAudioSink(delegate, dsp) { _, _ -> true }
        sink.configure(pcmFormat(C.ENCODING_PCM_24BIT), 0, null)

        delegate.acceptBuffers = false
        val input = pcm24Buffer(intArrayOf(0x100000, 0x100000))
        assertFalse(sink.handleBuffer(input, 1000L, 0))
        assertTrue("input must not be consumed on backpressure", input.hasRemaining())
        assertTrue(sink.hasPendingData())
        assertFalse(sink.isEnded())

        delegate.acceptBuffers = true
        assertTrue(sink.handleBuffer(input, 1000L, 0))
        assertEquals(1, delegate.received.size)
        val out = ByteBuffer.wrap(delegate.received[0]).order(ByteOrder.LITTLE_ENDIAN)
        // +6 dB applied exactly once (~0.249), not twice (~0.497).
        assertTrue(abs(out.getFloat() - 0.2494f) < 0.01f)
        assertFalse(input.hasRemaining())
    }

    @Test
    fun sinkTrimsEncoderDelayOnFloatPath() {
        val delegate = FakeDelegate()
        val sink = HiResDspAudioSink(delegate, PureToneDspAudioProcessor()) { _, _ -> true }
        val format = Format.Builder()
            .setSampleMimeType(MimeTypes.AUDIO_RAW)
            .setSampleRate(48000)
            .setChannelCount(2)
            .setPcmEncoding(C.ENCODING_PCM_FLOAT)
            .setEncoderDelay(2)
            .setEncoderPadding(0)
            .build()
        sink.configure(format, 0, null)
        val input = ByteBuffer.allocateDirect(4 * 2 * 4).order(ByteOrder.LITTLE_ENDIAN)
        repeat(4) {
            input.putFloat(0.5f)
            input.putFloat(0.5f)
        }
        input.flip()
        assertTrue(sink.handleBuffer(input, 0L, 0))
        assertEquals(1, delegate.received.size)
        // 2 priming frames dropped, 2 frames remain.
        assertEquals(2 * 2 * 4, delegate.received[0].size)
        // PTS advanced by the trimmed duration (2 frames @ 48 kHz = 41us).
        assertEquals(41L, delegate.receivedPtsUs[0])
    }

    @Test
    fun sinkAppliesChannelMap() {
        val delegate = FakeDelegate()
        val sink = HiResDspAudioSink(delegate, PureToneDspAudioProcessor()) { _, _ -> true }
        // 5.1 -> stereo pick of front L/R (indices 0 and 1 of 6).
        sink.configure(pcmFormat(C.ENCODING_PCM_FLOAT, channels = 6), 0, intArrayOf(0, 1))
        assertEquals(2, delegate.configuredFormat?.channelCount)
        val input = ByteBuffer.allocateDirect(6 * 4).order(ByteOrder.LITTLE_ENDIAN)
        for (ch in 0 until 6) input.putFloat((ch + 1) / 10.0f)
        input.flip()
        assertTrue(sink.handleBuffer(input, 0L, 0))
        val out = ByteBuffer.wrap(delegate.received[0]).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0.1f, out.getFloat(), 0.0f)
        assertEquals(0.2f, out.getFloat(), 0.0f)
        assertFalse(out.hasRemaining())
    }

    @Test
    fun identityChainReportsNoSpeedOrSilenceProcessing() {
        val chain = IdentityAudioProcessorChain()
        assertEquals(0, chain.audioProcessors.size)
        val params = PlaybackParameters(1.5f)
        assertEquals(params, chain.applyPlaybackParameters(params))
        assertFalse(chain.applySkipSilenceEnabled(true))
        assertEquals(123456L, chain.getMediaDuration(123456L))
        assertEquals(0L, chain.getSkippedOutputFrameCount())
    }

    @Test
    fun specifiedBufferSizeScalesToOutputFrames() {
        // 24-bit stereo frame = 6 bytes, float stereo frame = 8 bytes.
        assertEquals(
            8000,
            HiResDspAudioSink.scaleSpecifiedBufferSize(6000, 6, 8),
        )
        assertEquals(0, HiResDspAudioSink.scaleSpecifiedBufferSize(0, 6, 8))
        assertEquals(6000, HiResDspAudioSink.scaleSpecifiedBufferSize(6000, 6, 6))
    }
}
