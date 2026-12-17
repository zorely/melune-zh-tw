package com.xhd2005.puretone.plugins

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets

/** Header spec probe: FLAC/WAV/MP3 file truth for scan labels (v2.3). */
class LocalAudioSpecProbeTest {

    @Test
    fun flacStreamInfoReports24Bit96k() {
        val head = ByteArrayOutputStream()
        head.write("fLaC".toByteArray(StandardCharsets.US_ASCII))
        head.write(0) // last-block flag + STREAMINFO type 0
        head.write(byteArrayOf(0, 0, 34)) // block length
        head.write(ByteArray(10)) // min/max block+frame sizes
        // sampleRate 96000 (20b), channels-1=1 (3b), bps-1=23 (5b),
        // total samples (36b) packed into 64 bits
        val packed = (96000L shl 44) or (1L shl 41) or (23L shl 36)
        for (shift in 56 downTo 0 step 8) head.write((packed shr shift).toInt())
        head.write(ByteArray(16)) // total samples + MD5
        val spec = LocalAudioTagParser.probeAudioSpecHead(head.toByteArray(), "FLAC")
        assertEquals("FLAC", spec.codec)
        assertEquals(24, spec.bitDepth)
        assertEquals(96_000, spec.sampleRate)
    }

    @Test
    fun wavFmtReports24Bit48k() {
        val head = ByteArrayOutputStream()
        head.write("RIFF".toByteArray(StandardCharsets.US_ASCII))
        head.write(byteArrayOf(36, 0, 0, 0))
        head.write("WAVE".toByteArray(StandardCharsets.US_ASCII))
        head.write("fmt ".toByteArray(StandardCharsets.US_ASCII))
        head.write(byteArrayOf(16, 0, 0, 0))
        head.write(byteArrayOf(1, 0)) // PCM
        head.write(byteArrayOf(2, 0)) // channels
        head.write(byteArrayOf(0x80.toByte(), 0xBB.toByte(), 0, 0)) // 48000 LE
        head.write(byteArrayOf(0, 0, 0, 0)) // byte rate
        head.write(byteArrayOf(6, 0)) // block align
        head.write(byteArrayOf(24, 0)) // bits per sample
        val spec = LocalAudioTagParser.probeAudioSpecHead(head.toByteArray(), "WAV")
        assertEquals("WAV", spec.codec)
        assertEquals(24, spec.bitDepth)
        assertEquals(48_000, spec.sampleRate)
    }

    @Test
    fun mp3FrameHeaderReports320k44k1AfterId3() {
        val head = ByteArrayOutputStream()
        head.write("ID3".toByteArray(StandardCharsets.US_ASCII))
        head.write(byteArrayOf(4, 0, 0)) // version + flags
        head.write(byteArrayOf(0, 0, 0, 20)) // syncsafe tag size 20
        head.write(ByteArray(20))
        // MPEG1 Layer III, 320 kbps (index 14), 44.1 kHz (index 0)
        head.write(byteArrayOf(0xFF.toByte(), 0xFB.toByte(), 0xE0.toByte(), 0x00))
        head.write(ByteArray(64))
        val spec = LocalAudioTagParser.probeAudioSpecHead(head.toByteArray(), "MP3")
        assertEquals("MP3", spec.codec)
        assertEquals(44_100, spec.sampleRate)
        assertEquals(320, spec.bitrateKbps)
        assertEquals(0, spec.bitDepth)
    }

    @Test
    fun unknownHeaderStaysUnknown() {
        val spec = LocalAudioTagParser.probeAudioSpecHead(ByteArray(64), "APE")
        assertEquals(null, spec.codec)
        assertEquals(0, spec.bitDepth)
        assertEquals(0, spec.sampleRate)
    }
}
