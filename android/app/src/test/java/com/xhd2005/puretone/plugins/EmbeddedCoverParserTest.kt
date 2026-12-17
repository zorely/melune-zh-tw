package com.xhd2005.puretone.plugins

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

/**
 * Direct embedded-cover parsing (MP4 covr / FLAC PICTURE / ID3v2 APIC) —
 * the fallback for MediaMetadataRetriever missing artwork that is plainly
 * in the file — plus the ".none" miss-cache decision and v2 cache key.
 *
 * Real fixtures come from src-tauri/tests/fixtures/codec (the ALAC/AAC
 * files carry a PNG covr, eac3-51.m4a carries none); the rest are
 * constructed containers.
 */
class EmbeddedCoverParserTest {

    // 1x1 transparent PNG (67 bytes) and a minimal JPEG header payload.
    private val pngBytes: ByteArray = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    )
    private val jpegBytes: ByteArray =
        byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()) +
            ByteArray(64) { 0x11 } +
            byteArrayOf(0xFF.toByte(), 0xD9.toByte())

    private fun fixture(name: String): ByteArray {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(8) {
            val candidate = File(dir, "src-tauri/tests/fixtures/codec/$name")
            if (candidate.isFile) return candidate.readBytes()
            dir = dir?.parentFile
        }
        fail("fixture $name not found from ${System.getProperty("user.dir")}")
        throw AssertionError("unreachable")
    }

    private fun assertFound(result: EmbeddedCoverResult, mime: String): EmbeddedCoverResult.Found {
        assertTrue("expected Found, got $result", result is EmbeddedCoverResult.Found)
        val found = result as EmbeddedCoverResult.Found
        assertEquals(mime, found.mimeType)
        return found
    }

    // --- Real fixtures ---------------------------------------------------

    @Test
    fun alacFixturesCarryPngCovr() {
        for (name in listOf("alac-44100-16.m4a", "alac-48000-24.m4a", "alac-96000-24.m4a")) {
            val found = assertFound(
                LocalAudioTagParser.extractEmbeddedCover(fixture(name)),
                "image/png",
            )
            assertEquals("$name covr payload", 178, found.bytes.size)
            assertEquals(0x89.toByte(), found.bytes[0])
        }
    }

    @Test
    fun aacFixtureCarriesPngCovr() {
        assertFound(
            LocalAudioTagParser.extractEmbeddedCover(fixture("aac-lc-44100-256k.m4a")),
            "image/png",
        )
    }

    @Test
    fun eac3FixtureHasNoCoverDeterminedCleanly() {
        // moov walks cleanly and holds no covr: this is the one outcome
        // that may be cached as a permanent ".none" miss.
        assertEquals(
            EmbeddedCoverResult.NotPresent,
            LocalAudioTagParser.extractEmbeddedCover(fixture("eac3-51.m4a")),
        )
    }

    @Test
    fun randomAccessMatchesInMemory() {
        val bytes = fixture("alac-44100-16.m4a")
        val viaRandomAccess = LocalAudioTagParser.extractEmbeddedCover(bytes.size.toLong()) { offset, length ->
            if (offset < 0L || offset >= bytes.size) {
                null
            } else {
                bytes.copyOfRange(offset.toInt(), minOf(bytes.size.toLong(), offset + length).toInt())
            }
        }
        val found = assertFound(viaRandomAccess, "image/png")
        assertEquals(178, found.bytes.size)
    }

    @Test
    fun unreadableSourceIsUnreadableNotMiss() {
        val result = LocalAudioTagParser.extractEmbeddedCover(4096L) { _, _ -> null }
        assertEquals(EmbeddedCoverResult.Unreadable, result)
    }

    // --- Constructed MP4 covr ---------------------------------------------

    private fun u32(v: Int) =
        byteArrayOf((v shr 24).toByte(), (v shr 16).toByte(), (v shr 8).toByte(), v.toByte())

    private fun atom(type: String, body: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(u32(8 + body.size))
        out.write(type.toByteArray(StandardCharsets.ISO_8859_1))
        out.write(body)
        return out.toByteArray()
    }

    private fun mp4WithIlst(ilstAtoms: ByteArray): ByteArray {
        val metaBody = ByteArrayOutputStream()
        metaBody.write(u32(0)) // version/flags
        metaBody.write(atom("ilst", ilstAtoms))
        val udta = atom("udta", atom("meta", metaBody.toByteArray()))
        val ftyp = atom("ftyp", "M4A ".toByteArray(StandardCharsets.US_ASCII) + u32(0))
        val mdat = atom("mdat", ByteArray(32))
        return ftyp + mdat + atom("moov", udta)
    }

    private fun covrAtom(dataType: Int, payload: ByteArray): ByteArray {
        val dataBody = ByteArrayOutputStream()
        dataBody.write(u32(dataType))
        dataBody.write(u32(0)) // locale
        dataBody.write(payload)
        return atom("covr", atom("data", dataBody.toByteArray()))
    }

    @Test
    fun covrJpegType13() {
        val found = assertFound(
            LocalAudioTagParser.extractEmbeddedCover(mp4WithIlst(covrAtom(13, jpegBytes))),
            "image/jpeg",
        )
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun covrPngType14() {
        val found = assertFound(
            LocalAudioTagParser.extractEmbeddedCover(mp4WithIlst(covrAtom(14, pngBytes))),
            "image/png",
        )
        assertArrayEquals(pngBytes, found.bytes)
    }

    @Test
    fun covrInTopLevelMetaAtmosVariant() {
        // Apple Dolby Atmos E-AC-3 m4a variant: metadata in a top-level
        // meta box, moov itself carries no covr.
        val metaBody = ByteArrayOutputStream()
        metaBody.write(u32(0))
        metaBody.write(atom("ilst", covrAtom(13, jpegBytes)))
        val ftyp = atom("ftyp", "M4A ".toByteArray(StandardCharsets.US_ASCII) + u32(0))
        val file = ftyp + atom("mdat", ByteArray(32)) +
            atom("moov", atom("mvhd", ByteArray(16))) +
            atom("meta", metaBody.toByteArray())
        val found = assertFound(
            LocalAudioTagParser.extractEmbeddedCover(file),
            "image/jpeg",
        )
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun covrUnderTrakUdtaAtmosVariant() {
        val metaBody = ByteArrayOutputStream()
        metaBody.write(u32(0))
        metaBody.write(atom("ilst", covrAtom(14, pngBytes)))
        val trak = atom("trak", atom("udta", atom("meta", metaBody.toByteArray())))
        val ftyp = atom("ftyp", "M4A ".toByteArray(StandardCharsets.US_ASCII) + u32(0))
        val file = ftyp + atom("mdat", ByteArray(32)) + atom("moov", trak)
        val found = assertFound(
            LocalAudioTagParser.extractEmbeddedCover(file),
            "image/png",
        )
        assertArrayEquals(pngBytes, found.bytes)
    }

    @Test
    fun mp4WithoutCovrIsNotPresent() {
        val result = LocalAudioTagParser.extractEmbeddedCover(mp4WithIlst(ByteArray(0)))
        assertEquals(EmbeddedCoverResult.NotPresent, result)
    }

    @Test
    fun covrWithGarbagePayloadIsUnreadable() {
        // A covr exists but its payload is not an image: not "determined
        // no cover", so no ".none" may be cached.
        val result = LocalAudioTagParser.extractEmbeddedCover(
            mp4WithIlst(covrAtom(13, ByteArray(64) { 0x42 })),
        )
        assertEquals(EmbeddedCoverResult.Unreadable, result)
    }

    @Test
    fun truncatedMoovIsUnreadable() {
        val full = mp4WithIlst(covrAtom(14, pngBytes))
        val truncated = full.copyOf(full.size - 40)
        assertEquals(
            EmbeddedCoverResult.Unreadable,
            LocalAudioTagParser.extractEmbeddedCover(truncated),
        )
    }

    // --- ID3v2 APIC -------------------------------------------------------

    private fun synchsafe(v: Int) = byteArrayOf(
        ((v shr 21) and 0x7F).toByte(),
        ((v shr 14) and 0x7F).toByte(),
        ((v shr 7) and 0x7F).toByte(),
        (v and 0x7F).toByte(),
    )

    private fun id3Frame(id: String, body: ByteArray, majorVersion: Int): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(id.toByteArray(StandardCharsets.US_ASCII))
        if (majorVersion == 2) {
            out.write(
                byteArrayOf(
                    ((body.size shr 16) and 0xFF).toByte(),
                    ((body.size shr 8) and 0xFF).toByte(),
                    (body.size and 0xFF).toByte(),
                ),
            )
        } else {
            out.write(if (majorVersion == 4) synchsafe(body.size) else u32(body.size))
            out.write(byteArrayOf(0, 0)) // frame flags
        }
        out.write(body)
        return out.toByteArray()
    }

    private fun id3Tag(majorVersion: Int, frames: ByteArray, flags: Int = 0): ByteArray {
        val out = ByteArrayOutputStream()
        out.write("ID3".toByteArray(StandardCharsets.US_ASCII))
        out.write(byteArrayOf(majorVersion.toByte(), 0, flags.toByte()))
        out.write(synchsafe(frames.size))
        out.write(frames)
        out.write(ByteArray(64)) // fake audio
        return out.toByteArray()
    }

    private fun apicBody(mime: String, pictureType: Int, image: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(0) // ISO-8859-1 descriptor encoding
        out.write(mime.toByteArray(StandardCharsets.US_ASCII))
        out.write(0)
        out.write(pictureType)
        out.write("cover".toByteArray(StandardCharsets.US_ASCII))
        out.write(0)
        out.write(image)
        return out.toByteArray()
    }

    @Test
    fun apicV23FrontCover() {
        val tag = id3Tag(3, id3Frame("APIC", apicBody("image/jpeg", 3, jpegBytes), 3))
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(tag), "image/jpeg")
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun apicV24SynchsafeFrameSize() {
        val tag = id3Tag(4, id3Frame("APIC", apicBody("image/png", 3, pngBytes), 4))
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(tag), "image/png")
        assertArrayEquals(pngBytes, found.bytes)
    }

    @Test
    fun apicPrefersFrontCoverOverOtherPicture() {
        val frames = id3Frame("APIC", apicBody("image/png", 0, pngBytes), 3) +
            id3Frame("APIC", apicBody("image/jpeg", 3, jpegBytes), 3)
        val found = assertFound(
            LocalAudioTagParser.extractEmbeddedCover(id3Tag(3, frames)),
            "image/jpeg",
        )
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun picV22() {
        val body = ByteArrayOutputStream()
        body.write(0) // encoding
        body.write("JPG".toByteArray(StandardCharsets.US_ASCII))
        body.write(3) // front cover
        body.write(0) // empty description
        body.write(jpegBytes)
        val tag = id3Tag(2, id3Frame("PIC", body.toByteArray(), 2))
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(tag), "image/jpeg")
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun apicLinkedPictureIsNotPresent() {
        val tag = id3Tag(3, id3Frame("APIC", apicBody("-->", 3, "https://example.invalid/x.jpg".toByteArray()), 3))
        assertEquals(EmbeddedCoverResult.NotPresent, LocalAudioTagParser.extractEmbeddedCover(tag))
    }

    @Test
    fun id3WithoutApicIsNotPresent() {
        val title = byteArrayOf(3) + "Song".toByteArray(StandardCharsets.UTF_8)
        val tag = id3Tag(3, id3Frame("TIT2", title, 3))
        assertEquals(EmbeddedCoverResult.NotPresent, LocalAudioTagParser.extractEmbeddedCover(tag))
    }

    @Test
    fun id3TruncatedApicFrameIsUnreadable() {
        val full = id3Tag(3, id3Frame("APIC", apicBody("image/jpeg", 3, jpegBytes), 3))
        // Header still promises the full tag; the file ends mid-frame.
        val truncated = full.copyOf(10 + 10 + 8)
        assertEquals(
            EmbeddedCoverResult.Unreadable,
            LocalAudioTagParser.extractEmbeddedCover(truncated),
        )
    }

    @Test
    fun id3ApicFrameSizeBeyondTagIsUnreadable() {
        // Tag is fully present but the APIC frame size lies beyond the tag
        // end: malformed, not "determined no cover".
        val body = apicBody("image/jpeg", 3, jpegBytes)
        val frame = ByteArrayOutputStream()
        frame.write("APIC".toByteArray(StandardCharsets.US_ASCII))
        frame.write(u32(body.size + 5000))
        frame.write(byteArrayOf(0, 0))
        frame.write(body)
        val tag = id3Tag(3, frame.toByteArray())
        assertEquals(
            EmbeddedCoverResult.Unreadable,
            LocalAudioTagParser.extractEmbeddedCover(tag),
        )
    }

    @Test
    fun apicUnsynchronisedTagIsDeUnsynchronised() {
        // Stored form: every 0xFF in the tag body is followed by a stuffed
        // 0x00. The parser must hand back the original image bytes.
        val frames = id3Frame("APIC", apicBody("image/jpeg", 3, jpegBytes), 3)
        val stuffed = ByteArrayOutputStream()
        for (b in frames) {
            stuffed.write(b.toInt())
            if (b == 0xFF.toByte()) stuffed.write(0)
        }
        val tag = id3Tag(3, stuffed.toByteArray(), flags = 0x80)
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(tag), "image/jpeg")
        assertArrayEquals(jpegBytes, found.bytes)
    }

    // --- FLAC PICTURE -----------------------------------------------------

    private fun flacPicturePayload(pictureType: Int, mime: String, image: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(u32(pictureType))
        out.write(u32(mime.length))
        out.write(mime.toByteArray(StandardCharsets.US_ASCII))
        out.write(u32(0)) // description
        out.write(u32(1)); out.write(u32(1)); out.write(u32(24)); out.write(u32(0))
        out.write(u32(image.size))
        out.write(image)
        return out.toByteArray()
    }

    private fun flacBlock(type: Int, payload: ByteArray, isLast: Boolean): ByteArray {
        val out = ByteArrayOutputStream()
        out.write((if (isLast) 0x80 else 0) or type)
        out.write(
            byteArrayOf(
                ((payload.size shr 16) and 0xFF).toByte(),
                ((payload.size shr 8) and 0xFF).toByte(),
                (payload.size and 0xFF).toByte(),
            ),
        )
        out.write(payload)
        return out.toByteArray()
    }

    private fun flacFile(blocks: ByteArray): ByteArray =
        "fLaC".toByteArray(StandardCharsets.US_ASCII) + blocks + ByteArray(64)

    @Test
    fun flacPictureBlock() {
        val file = flacFile(
            flacBlock(0, ByteArray(34), isLast = false) +
                flacBlock(6, flacPicturePayload(3, "image/png", pngBytes), isLast = true),
        )
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(file), "image/png")
        assertArrayEquals(pngBytes, found.bytes)
    }

    @Test
    fun flacPrefersFrontCoverPicture() {
        val file = flacFile(
            flacBlock(0, ByteArray(34), isLast = false) +
                flacBlock(6, flacPicturePayload(0, "image/png", pngBytes), isLast = false) +
                flacBlock(6, flacPicturePayload(3, "image/jpeg", jpegBytes), isLast = true),
        )
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(file), "image/jpeg")
        assertArrayEquals(jpegBytes, found.bytes)
    }

    @Test
    fun flacWithoutPictureIsNotPresent() {
        val file = flacFile(flacBlock(0, ByteArray(34), isLast = true))
        assertEquals(EmbeddedCoverResult.NotPresent, LocalAudioTagParser.extractEmbeddedCover(file))
    }

    @Test
    fun flacTruncatedPictureBlockIsUnreadable() {
        val full = flacFile(
            flacBlock(0, ByteArray(34), isLast = false) +
                flacBlock(6, flacPicturePayload(3, "image/png", pngBytes), isLast = true),
        )
        val truncated = full.copyOf(full.size - 80)
        assertEquals(
            EmbeddedCoverResult.Unreadable,
            LocalAudioTagParser.extractEmbeddedCover(truncated),
        )
    }

    @Test
    fun flacMetadataBlockPictureVorbisComment() {
        val pictureB64 = Base64.getEncoder()
            .encodeToString(flacPicturePayload(3, "image/jpeg", jpegBytes))
        val comment = ByteArrayOutputStream()
        val vendor = "test".toByteArray(StandardCharsets.UTF_8)
        comment.write(byteArrayOf(vendor.size.toByte(), 0, 0, 0)) // vendor len LE
        comment.write(vendor)
        comment.write(byteArrayOf(1, 0, 0, 0)) // one entry LE
        val entry = "METADATA_BLOCK_PICTURE=$pictureB64".toByteArray(StandardCharsets.UTF_8)
        comment.write(
            byteArrayOf(
                (entry.size and 0xFF).toByte(),
                ((entry.size shr 8) and 0xFF).toByte(),
                ((entry.size shr 16) and 0xFF).toByte(),
                ((entry.size shr 24) and 0xFF).toByte(),
            ),
        )
        comment.write(entry)
        val file = flacFile(
            flacBlock(0, ByteArray(34), isLast = false) +
                flacBlock(4, comment.toByteArray(), isLast = true),
        )
        val found = assertFound(LocalAudioTagParser.extractEmbeddedCover(file), "image/jpeg")
        assertArrayEquals(jpegBytes, found.bytes)
    }

    // --- ".none" miss decision + cache key --------------------------------

    @Test
    fun missMarkerOnlyForCleanlyDeterminedAbsence() {
        assertTrue(
            LocalAudioTagParser.shouldCacheCoverMiss(EmbeddedCoverResult.NotPresent, false),
        )
        // Read failure left the question open: never cache the miss.
        assertFalse(
            LocalAudioTagParser.shouldCacheCoverMiss(EmbeddedCoverResult.NotPresent, true),
        )
        assertFalse(
            LocalAudioTagParser.shouldCacheCoverMiss(EmbeddedCoverResult.Unreadable, false),
        )
        assertFalse(
            LocalAudioTagParser.shouldCacheCoverMiss(
                EmbeddedCoverResult.Found(pngBytes, "image/png"),
                false,
            ),
        )
    }

    @Test
    fun coverCacheKeyIsVersionedAndStable() {
        val uri = "content://media/external/audio/media/42"
        val key = LocalAudioTagParser.coverCacheKey(uri, 123456L)
        assertEquals(key, LocalAudioTagParser.coverCacheKey(uri, 123456L))
        assertEquals(20, key.length)
        // The pre-v2 key (sha256 of "uri_size") must not collide, so stale
        // ".none" misses from the retriever-only path are invalidated.
        val legacy = MessageDigest.getInstance("SHA-256")
            .digest("${uri}_123456".toByteArray(StandardCharsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
            .take(20)
        assertNotEquals(legacy, key)
        // v4: tiered cover cache; the bump invalidates blurry 320px v3
        // images so they are re-extracted at full resolution once.
        assertEquals("v4", LocalAudioTagParser.COVER_CACHE_KEY_VERSION)
        assertNotEquals(
            LocalAudioTagParser.coverCacheKey(uri, 123456L, version = "v3"),
            key,
        )
    }

    // --- FFmpeg decoder presence ------------------------------------------

    @Test
    fun ffmpegAudioRendererIsOnClasspath() {
        // DefaultRenderersFactory finds the extension renderer reflectively
        // by this exact class name; if the dependency drops off the
        // classpath, ALAC/AC-3 fallback silently disappears. (The native
        // decoder itself cannot run on the JVM; device playback is the
        // real check.)
        val resource = javaClass.classLoader
            ?.getResource("androidx/media3/decoder/ffmpeg/FfmpegAudioRenderer.class")
        assertTrue("FfmpegAudioRenderer missing from classpath", resource != null)
    }
}
