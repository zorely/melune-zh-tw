package com.xhd2005.puretone

import androidx.media3.common.C
import com.xhd2005.puretone.player.AiffExtractor
import com.xhd2005.puretone.plugins.EchoSystemPlugin
import com.xhd2005.puretone.plugins.LocalAudioTagParser
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.charset.Charset
import java.nio.charset.StandardCharsets

class AiffAndLyricsTest {

    // ---------- format recognition ----------

    @Test
    fun newExtensionsAreEligibleLocalAudio() {
        for (name in listOf("song.aif", "song.AIFF", "movie.ac3", "movie.eac3", "track.mp4")) {
            assertTrue(
                "$name must be eligible",
                EchoSystemPlugin.isEligibleLocalAudio(200_000L, 5_000_000L, name, "", 15),
            )
        }
        assertFalse(
            EchoSystemPlugin.isEligibleLocalAudio(200_000L, 5_000_000L, "notes.txt", "text/plain", 15),
        )
    }

    @Test
    fun inferAudioFormatLabelCoversNewFormatsHonestly() {
        assertEquals("AIFF", EchoSystemPlugin.inferAudioFormatLabel("song.aif", ""))
        assertEquals("AIFF", EchoSystemPlugin.inferAudioFormatLabel("song.aiff", "audio/aiff"))
        assertEquals("AC3", EchoSystemPlugin.inferAudioFormatLabel("movie.ac3", "audio/ac3"))
        assertEquals("EAC3", EchoSystemPlugin.inferAudioFormatLabel("movie.eac3", "audio/eac3"))
        assertEquals("MP4", EchoSystemPlugin.inferAudioFormatLabel("track.mp4", "audio/mp4"))
        assertEquals("ALAC", EchoSystemPlugin.inferAudioFormatLabel("track.alac", ""))
        // .m4a without codec evidence stays M4A (no fake AAC/ALAC label)...
        assertEquals("M4A", EchoSystemPlugin.inferAudioFormatLabel("track.m4a", "audio/mp4"))
        assertEquals("M4A", EchoSystemPlugin.inferAudioFormatLabel("track.m4a", ""))
        // ...but a mime that names the codec is honoured.
        assertEquals("ALAC", EchoSystemPlugin.inferAudioFormatLabel("track.m4a", "audio/alac"))
        assertEquals("AAC", EchoSystemPlugin.inferAudioFormatLabel("track.m4a", "audio/mp4a-latm"))
        // mime-only fallbacks
        assertEquals("AIFF", EchoSystemPlugin.inferAudioFormatLabel("noext", "audio/x-aiff"))
        assertEquals("EAC3", EchoSystemPlugin.inferAudioFormatLabel("noext", "audio/eac3"))
        assertEquals("AC3", EchoSystemPlugin.inferAudioFormatLabel("noext", "audio/ac3"))
        assertEquals("AAC", EchoSystemPlugin.inferAudioFormatLabel("noext", "audio/aac"))
    }

    // ---------- AIFF ----------

    private fun commPayload(
        channels: Int,
        frames: Long,
        bits: Int,
        rate80: ByteArray,
        compression: String? = null,
    ): ByteArray {
        val out = ByteArrayOutputStream()
        out.write((channels ushr 8) and 0xFF)
        out.write(channels and 0xFF)
        for (shift in 24 downTo 0 step 8) out.write(((frames ushr shift) and 0xFF).toInt())
        out.write((bits ushr 8) and 0xFF)
        out.write(bits and 0xFF)
        out.write(rate80)
        if (compression != null) {
            out.write(compression.toByteArray(StandardCharsets.US_ASCII))
            out.write(0) // empty Pascal-string compression name
        }
        return out.toByteArray()
    }

    private fun rate80(hex: String): ByteArray =
        hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun aiffExtendedFloat80SampleRates() {
        assertEquals(44100.0, AiffExtractor.parseExtendedFloat80(rate80("400eac44000000000000"), 0), 0.01)
        assertEquals(48000.0, AiffExtractor.parseExtendedFloat80(rate80("400ebb80000000000000"), 0), 0.01)
        assertEquals(22050.0, AiffExtractor.parseExtendedFloat80(rate80("400dac44000000000000"), 0), 0.01)
        assertEquals(96000.0, AiffExtractor.parseExtendedFloat80(rate80("400fbb80000000000000"), 0), 0.01)
        assertEquals(0.0, AiffExtractor.parseExtendedFloat80(ByteArray(10), 0), 0.0)
    }

    @Test
    fun aiffCommChunkParsing() {
        val aiff = AiffExtractor.parseCommChunk(
            commPayload(2, 441000L, 16, rate80("400eac44000000000000")),
            isAifc = false,
        )
        assertNotNull(aiff)
        assertEquals(2, aiff!!.channels)
        assertEquals(441000L, aiff.sampleFrames)
        assertEquals(16, aiff.bitsPerSample)
        assertEquals(44100, aiff.sampleRateHz)
        assertFalse(aiff.littleEndian)
        assertEquals(4, aiff.frameSize)
        assertEquals(C.ENCODING_PCM_16BIT, AiffExtractor.outputPcmEncoding(aiff))

        val sowt = AiffExtractor.parseCommChunk(
            commPayload(2, 1000L, 24, rate80("400ebb80000000000000"), compression = "sowt"),
            isAifc = true,
        )
        assertNotNull(sowt)
        assertTrue(sowt!!.littleEndian)
        assertEquals(48000, sowt.sampleRateHz)
        assertEquals(C.ENCODING_PCM_24BIT, AiffExtractor.outputPcmEncoding(sowt))

        val fl32 = AiffExtractor.parseCommChunk(
            commPayload(1, 1000L, 32, rate80("400eac44000000000000"), compression = "fl32"),
            isAifc = true,
        )
        assertNotNull(fl32)
        assertTrue(fl32!!.floatPcm)
        assertEquals(C.ENCODING_PCM_FLOAT, AiffExtractor.outputPcmEncoding(fl32))

        // Compressed AIFC is rejected, not silently mis-decoded.
        assertNull(
            AiffExtractor.parseCommChunk(
                commPayload(2, 1000L, 16, rate80("400eac44000000000000"), compression = "ima4"),
                isAifc = true,
            ),
        )
        // Implausible values are rejected.
        assertNull(
            AiffExtractor.parseCommChunk(
                commPayload(0, 1000L, 16, rate80("400eac44000000000000")),
                isAifc = false,
            ),
        )
    }

    @Test
    fun aiffPcmConversionByteOrderAndDepths() {
        // 16-bit big-endian stereo -> little-endian swap
        val comm16 = AiffExtractor.CommInfo(2, 2L, 16, 44100, false, false, false)
        val raw16 = byteArrayOf(0x12, 0x34, 0x7F.toByte(), 0xFF.toByte(), 0x80.toByte(), 0x00, 0x00, 0x01)
        val out16 = ByteArray(8)
        assertEquals(8, AiffExtractor.convertPcmChunk(raw16, 2, comm16, out16))
        assertArrayEquals(
            byteArrayOf(0x34, 0x12, 0xFF.toByte(), 0x7F, 0x00, 0x80.toByte(), 0x01, 0x00),
            out16,
        )

        // 24-bit sowt (little-endian) passes through unchanged
        val comm24le = AiffExtractor.CommInfo(1, 1L, 24, 48000, true, false, false)
        val raw24 = byteArrayOf(0x01, 0x02, 0x03)
        val out24 = ByteArray(3)
        assertEquals(3, AiffExtractor.convertPcmChunk(raw24, 1, comm24le, out24))
        assertArrayEquals(raw24, out24)

        // 24-bit big-endian reverses each triplet
        val comm24be = AiffExtractor.CommInfo(1, 1L, 24, 48000, false, false, false)
        val out24be = ByteArray(3)
        AiffExtractor.convertPcmChunk(byteArrayOf(0x03, 0x02, 0x01), 1, comm24be, out24be)
        assertArrayEquals(byteArrayOf(0x01, 0x02, 0x03), out24be)

        // 8-bit signed -> float: 0x40 = 64/128 = 0.5, 0x80 = -1.0
        val comm8 = AiffExtractor.CommInfo(1, 2L, 8, 22050, false, false, false)
        val out8 = ByteArray(8)
        assertEquals(8, AiffExtractor.convertPcmChunk(byteArrayOf(0x40, 0x80.toByte()), 2, comm8, out8))
        val bb = java.nio.ByteBuffer.wrap(out8).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        assertEquals(0.5f, bb.getFloat(0), 0.0001f)
        assertEquals(-1.0f, bb.getFloat(4), 0.0001f)

        // unsigned 8-bit ('raw '): 0xFF -> 127/128, 0x00 -> -1.0
        val commRaw = AiffExtractor.CommInfo(1, 2L, 8, 22050, false, true, false)
        val outRaw = ByteArray(8)
        AiffExtractor.convertPcmChunk(byteArrayOf(0xFF.toByte(), 0x00), 2, commRaw, outRaw)
        val bb2 = java.nio.ByteBuffer.wrap(outRaw).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        assertEquals(127f / 128f, bb2.getFloat(0), 0.0001f)
        assertEquals(-1.0f, bb2.getFloat(4), 0.0001f)
    }

    @Test
    fun aiffFormMagicSniff() {
        assertTrue(AiffExtractor.isAiffFormHeader("FORM".toByteArray() + ByteArray(4) + "AIFF".toByteArray()))
        assertTrue(AiffExtractor.isAiffFormHeader("FORM".toByteArray() + ByteArray(4) + "AIFC".toByteArray()))
        assertFalse(AiffExtractor.isAiffFormHeader("RIFF".toByteArray() + ByteArray(4) + "WAVE".toByteArray()))
        assertFalse(AiffExtractor.isAiffFormHeader(ByteArray(4)))
    }

    // ---------- embedded lyrics: ID3 ----------

    private fun id3v23Tag(frames: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write("ID3".toByteArray(StandardCharsets.ISO_8859_1))
        out.write(3)
        out.write(0)
        out.write(0)
        out.write((frames.size ushr 21) and 0x7F)
        out.write((frames.size ushr 14) and 0x7F)
        out.write((frames.size ushr 7) and 0x7F)
        out.write(frames.size and 0x7F)
        out.write(frames)
        return out.toByteArray()
    }

    private fun id3Frame(id: String, payload: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(id.toByteArray(StandardCharsets.ISO_8859_1))
        out.write((payload.size ushr 24) and 0xFF)
        out.write((payload.size ushr 16) and 0xFF)
        out.write((payload.size ushr 8) and 0xFF)
        out.write(payload.size and 0xFF)
        out.write(0)
        out.write(0)
        out.write(payload)
        return out.toByteArray()
    }

    @Test
    fun id3UsltLyricsExtraction() {
        val lyricText = "[00:01.00]第一行歌詞\n[00:05.00]第二行"
        val payload = ByteArrayOutputStream()
        payload.write(3) // UTF-8
        payload.write("zho".toByteArray(StandardCharsets.US_ASCII))
        payload.write(0) // empty descriptor terminator
        payload.write(lyricText.toByteArray(StandardCharsets.UTF_8))

        val tag = id3v23Tag(id3Frame("USLT", payload.toByteArray()))
        assertEquals(lyricText, LocalAudioTagParser.parseId3Lyrics(tag))
        assertEquals(lyricText, LocalAudioTagParser.extractEmbeddedLyrics(tag))
    }

    @Test
    fun id3SyltLyricsBecomeLrc() {
        val payload = ByteArrayOutputStream()
        payload.write(3) // UTF-8
        payload.write("eng".toByteArray(StandardCharsets.US_ASCII))
        payload.write(2) // timestamp format: milliseconds
        payload.write(1) // content type: lyrics
        payload.write(0) // empty descriptor
        fun entry(text: String, ms: Int) {
            payload.write(text.toByteArray(StandardCharsets.UTF_8))
            payload.write(0)
            payload.write((ms ushr 24) and 0xFF)
            payload.write((ms ushr 16) and 0xFF)
            payload.write((ms ushr 8) and 0xFF)
            payload.write(ms and 0xFF)
        }
        entry("hello", 1500)
        entry("world", 65_250)

        val tag = id3v23Tag(id3Frame("SYLT", payload.toByteArray()))
        assertEquals("[00:01.500]hello\n[01:05.250]world", LocalAudioTagParser.parseId3Lyrics(tag))
    }

    // ---------- embedded lyrics: FLAC ----------

    private fun writeLeInt(out: ByteArrayOutputStream, v: Int) {
        out.write(v and 0xFF)
        out.write((v ushr 8) and 0xFF)
        out.write((v ushr 16) and 0xFF)
        out.write((v ushr 24) and 0xFF)
    }

    @Test
    fun flacVorbisLyricsExtraction() {
        val comment = ByteArrayOutputStream()
        val vendor = "test".toByteArray(StandardCharsets.UTF_8)
        writeLeInt(comment, vendor.size)
        comment.write(vendor)
        val fields = listOf("TITLE=夜曲", "LYRICS=[00:02.00]為你彈奏蕭邦的夜曲")
        writeLeInt(comment, fields.size)
        for (f in fields) {
            val b = f.toByteArray(StandardCharsets.UTF_8)
            writeLeInt(comment, b.size)
            comment.write(b)
        }
        val payload = comment.toByteArray()
        val flac = ByteArrayOutputStream()
        flac.write("fLaC".toByteArray(StandardCharsets.US_ASCII))
        flac.write(0x84) // last block | VORBIS_COMMENT
        flac.write((payload.size ushr 16) and 0xFF)
        flac.write((payload.size ushr 8) and 0xFF)
        flac.write(payload.size and 0xFF)
        flac.write(payload)

        assertEquals(
            "[00:02.00]為你彈奏蕭邦的夜曲",
            LocalAudioTagParser.extractEmbeddedLyrics(flac.toByteArray()),
        )
    }

    // ---------- embedded lyrics: MP4 ----------

    private fun mp4Atom(type: String, body: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        val size = body.size + 8
        out.write((size ushr 24) and 0xFF)
        out.write((size ushr 16) and 0xFF)
        out.write((size ushr 8) and 0xFF)
        out.write(size and 0xFF)
        out.write(type.toByteArray(StandardCharsets.ISO_8859_1))
        out.write(body)
        return out.toByteArray()
    }

    private fun mp4WithLyrics(lyricText: String, mdatPayloadBytes: Int): ByteArray {
        val dataBody = ByteArrayOutputStream()
        dataBody.write(byteArrayOf(0, 0, 0, 1)) // type indicator: UTF-8
        dataBody.write(byteArrayOf(0, 0, 0, 0)) // locale
        dataBody.write(lyricText.toByteArray(StandardCharsets.UTF_8))
        val lyr = mp4Atom("\u00A9lyr", mp4Atom("data", dataBody.toByteArray()))
        val ilst = mp4Atom("ilst", lyr)
        val meta = mp4Atom("meta", byteArrayOf(0, 0, 0, 0) + ilst)
        val udta = mp4Atom("udta", meta)
        val moov = mp4Atom("moov", udta)
        val ftyp = mp4Atom("ftyp", "M4A ".toByteArray(StandardCharsets.US_ASCII) + ByteArray(8))
        val mdat = mp4Atom("mdat", ByteArray(mdatPayloadBytes))
        return ftyp + mdat + moov
    }

    @Test
    fun mp4CopyrightLyricsExtraction() {
        val bytes = mp4WithLyrics("[00:03.00]蘋果歌詞", mdatPayloadBytes = 64)
        assertEquals("[00:03.00]蘋果歌詞", LocalAudioTagParser.extractEmbeddedLyrics(bytes))
    }

    @Test
    fun mp4MoovAtTailFoundViaRandomAccess() {
        // moov sits past the 8 MiB head window; random access must still find it.
        val bytes = mp4WithLyrics("tail lyrics", mdatPayloadBytes = 8_600_000)
        val found = LocalAudioTagParser.extractEmbeddedLyrics(bytes.size.toLong()) { offset, length ->
            if (offset >= bytes.size) {
                null
            } else {
                bytes.copyOfRange(offset.toInt(), minOf(bytes.size.toLong(), offset + length).toInt())
            }
        }
        assertEquals("tail lyrics", found)
    }

    // ---------- embedded lyrics: WAV / AIFF id3 chunk ----------

    @Test
    fun wavAndAiffId3ChunkLyrics() {
        val payload = ByteArrayOutputStream()
        payload.write(3)
        payload.write("zho".toByteArray(StandardCharsets.US_ASCII))
        payload.write(0)
        payload.write("chunk lyrics".toByteArray(StandardCharsets.UTF_8))
        val id3 = id3v23Tag(id3Frame("USLT", payload.toByteArray()))

        fun chunk(id: String, body: ByteArray, bigEndian: Boolean): ByteArray {
            val out = ByteArrayOutputStream()
            out.write(id.toByteArray(StandardCharsets.US_ASCII))
            if (bigEndian) {
                out.write((body.size ushr 24) and 0xFF)
                out.write((body.size ushr 16) and 0xFF)
                out.write((body.size ushr 8) and 0xFF)
                out.write(body.size and 0xFF)
            } else {
                writeLeInt(out, body.size)
            }
            out.write(body)
            if (body.size % 2 == 1) out.write(0)
            return out.toByteArray()
        }

        // WAV: fmt + data chunks before the id3 chunk
        val wavBody = chunk("fmt ", ByteArray(16), bigEndian = false) +
            chunk("data", ByteArray(100), bigEndian = false) +
            chunk("id3 ", id3, bigEndian = false)
        val wav = ByteArrayOutputStream()
        wav.write("RIFF".toByteArray(StandardCharsets.US_ASCII))
        writeLeInt(wav, wavBody.size + 4)
        wav.write("WAVE".toByteArray(StandardCharsets.US_ASCII))
        wav.write(wavBody)
        assertEquals("chunk lyrics", LocalAudioTagParser.extractEmbeddedLyrics(wav.toByteArray()))

        // AIFF: COMM + SSND before the ID3 chunk
        val aiffBody = chunk(
            "COMM",
            commPayload(2, 100L, 16, rate80("400eac44000000000000")),
            bigEndian = true,
        ) + chunk("SSND", ByteArray(8 + 400), bigEndian = true) +
            chunk("ID3 ", id3, bigEndian = true)
        val aiff = ByteArrayOutputStream()
        aiff.write("FORM".toByteArray(StandardCharsets.US_ASCII))
        val formSize = aiffBody.size + 4
        aiff.write((formSize ushr 24) and 0xFF)
        aiff.write((formSize ushr 16) and 0xFF)
        aiff.write((formSize ushr 8) and 0xFF)
        aiff.write(formSize and 0xFF)
        aiff.write("AIFF".toByteArray(StandardCharsets.US_ASCII))
        aiff.write(aiffBody)
        assertEquals("chunk lyrics", LocalAudioTagParser.extractEmbeddedLyrics(aiff.toByteArray()))
    }

    @Test
    fun noLyricsReturnsNull() {
        assertNull(LocalAudioTagParser.extractEmbeddedLyrics(ByteArray(0)))
        assertNull(LocalAudioTagParser.extractEmbeddedLyrics("not audio at all".toByteArray()))
        val tagWithoutLyrics = id3v23Tag(id3Frame("TIT2", byteArrayOf(3) + "title".toByteArray()))
        assertNull(LocalAudioTagParser.extractEmbeddedLyrics(tagWithoutLyrics))
    }

    // ---------- sidecar .lrc decoding ----------

    @Test
    fun sidecarLyricsDecodingCharsets() {
        val text = "[00:01.00]繁體中文歌詞"
        assertEquals(text, LocalAudioTagParser.decodeLyricsBytes(text.toByteArray(StandardCharsets.UTF_8)))
        assertEquals(
            text,
            LocalAudioTagParser.decodeLyricsBytes(
                byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) +
                    text.toByteArray(StandardCharsets.UTF_8),
            ),
        )
        assertEquals(text, LocalAudioTagParser.decodeLyricsBytes(text.toByteArray(Charset.forName("Big5"))))

        val simplified = "[00:01.00]简体中文歌词"
        assertEquals(
            simplified,
            LocalAudioTagParser.decodeLyricsBytes(simplified.toByteArray(Charset.forName("GB18030"))),
        )
        assertNull(LocalAudioTagParser.decodeLyricsBytes(ByteArray(0)))
    }
}
