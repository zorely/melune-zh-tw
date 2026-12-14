package com.xhd2005.puretone.plugins

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets

data class AudioTagMetadata(
    val title: String = "",
    val artist: String = "",
    val album: String = "",
    val lyrics: String = "",
)

/**
 * Streaming MP3 (ID3v2.3) & FLAC (Vorbis Comment + Picture) tag writer ported cleanly from
 * echo-music-download v2.4.5. Streams audio frames via 64 KB buffer so large Hi-Res/FLAC files
 * never hold double copies in RAM or WebView memory.
 */
object AudioTagWriter {
    private const val IO_BUFFER_BYTES = 64 * 1024

    fun detectImageMime(bytes: ByteArray?): String {
        if (bytes == null || bytes.size < 4) return "image/jpeg"
        val b0 = bytes[0].toInt() and 0xFF
        val b1 = bytes[1].toInt() and 0xFF
        val b2 = bytes[2].toInt() and 0xFF
        val b3 = bytes[3].toInt() and 0xFF
        if (b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47) return "image/png"
        if (b0 == 0x47 && b1 == 0x49 && b2 == 0x46) return "image/gif"
        if (bytes.size >= 12 &&
            b0 == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46 &&
            (bytes[8].toInt() and 0xFF) == 0x57 && (bytes[9].toInt() and 0xFF) == 0x45 &&
            (bytes[10].toInt() and 0xFF) == 0x42 && (bytes[11].toInt() and 0xFF) == 0x50
        ) {
            return "image/webp"
        }
        return "image/jpeg"
    }

    fun sanitizeFileName(raw: String?, fallback: String = "untitled"): String {
        var clean = (raw ?: "")
            .replace(Regex("""[<>:"/\\|?*\u0000-\u001F]"""), "_")
            .replace(Regex("""\s+"""), " ")
            .trim(' ', '.')
        if (clean.isEmpty()) clean = fallback
        if (clean.length > 96) clean = clean.substring(0, 96).trim(' ', '.')
        return if (clean.isEmpty()) fallback else clean
    }

    private fun encodeUtf16LeWithBom(text: String): ByteArray {
        val body = text.toByteArray(StandardCharsets.UTF_16LE)
        val out = ByteArray(2 + body.size)
        out[0] = 0xFF.toByte()
        out[1] = 0xFE.toByte()
        System.arraycopy(body, 0, out, 2, body.size)
        return out
    }

    private fun writeUInt32BE(out: ByteArrayOutputStream, value: Int) {
        out.write((value ushr 24) and 0xFF)
        out.write((value ushr 16) and 0xFF)
        out.write((value ushr 8) and 0xFF)
        out.write(value and 0xFF)
    }

    private fun writeUInt32LE(out: ByteArrayOutputStream, value: Int) {
        out.write(value and 0xFF)
        out.write((value ushr 8) and 0xFF)
        out.write((value ushr 16) and 0xFF)
        out.write((value ushr 24) and 0xFF)
    }

    private fun writeSynchsafe32(buf: ByteArray, offset: Int, value: Int) {
        buf[offset] = ((value ushr 21) and 0x7F).toByte()
        buf[offset + 1] = ((value ushr 14) and 0x7F).toByte()
        buf[offset + 2] = ((value ushr 7) and 0x7F).toByte()
        buf[offset + 3] = (value and 0x7F).toByte()
    }

    private fun readSynchsafe32(buf: ByteArray, offset: Int): Int {
        return ((buf[offset].toInt() and 0x7F) shl 21) or
            ((buf[offset + 1].toInt() and 0x7F) shl 14) or
            ((buf[offset + 2].toInt() and 0x7F) shl 7) or
            (buf[offset + 3].toInt() and 0x7F)
    }

    private fun buildId3Frame(frameId: String, payload: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(10 + payload.size)
        val idBytes = frameId.padEnd(4, ' ').substring(0, 4).toByteArray(StandardCharsets.US_ASCII)
        out.write(idBytes)
        writeUInt32BE(out, payload.size)
        out.write(0)
        out.write(0)
        out.write(payload)
        return out.toByteArray()
    }

    private fun buildId3TextFrame(frameId: String, text: String): ByteArray? {
        val clean = text.trim()
        if (clean.isEmpty()) return null
        val textBytes = encodeUtf16LeWithBom(clean)
        val payload = ByteArray(1 + textBytes.size)
        payload[0] = 0x01
        System.arraycopy(textBytes, 0, payload, 1, textBytes.size)
        return buildId3Frame(frameId, payload)
    }

    private fun buildId3UsltFrame(lyrics: String): ByteArray? {
        val clean = lyrics.trim()
        if (clean.isEmpty()) return null
        val lyricBytes = encodeUtf16LeWithBom(clean)
        val out = ByteArrayOutputStream(8 + lyricBytes.size)
        out.write(0x01)
        out.write('z'.code)
        out.write('h'.code)
        out.write('o'.code)
        out.write(0xFF)
        out.write(0xFE)
        out.write(0x00)
        out.write(0x00)
        out.write(lyricBytes)
        return buildId3Frame("USLT", out.toByteArray())
    }

    private fun buildId3ApicFrame(coverBytes: ByteArray?, coverMime: String?): ByteArray? {
        if (coverBytes == null || coverBytes.isEmpty()) return null
        val mime = if (!coverMime.isNullOrBlank()) coverMime else detectImageMime(coverBytes)
        val mimeBytes = mime.toByteArray(StandardCharsets.US_ASCII)
        val out = ByteArrayOutputStream(4 + mimeBytes.size + coverBytes.size)
        out.write(0x00) // ISO-8859-1 MIME encoding
        out.write(mimeBytes)
        out.write(0x00)
        out.write(0x03) // Cover (front)
        out.write(0x00) // Empty description
        out.write(coverBytes)
        return buildId3Frame("APIC", out.toByteArray())
    }

    private fun copyStreamRange(source: File, skipBytes: Long, target: OutputStream) {
        val buf = ByteArray(IO_BUFFER_BYTES)
        FileInputStream(source).use { fis ->
            var remaining = skipBytes
            while (remaining > 0L) {
                val skipped = fis.skip(remaining)
                if (skipped > 0L) {
                    remaining -= skipped
                } else {
                    val b = fis.read()
                    if (b < 0) break
                    remaining -= 1L
                }
            }
            while (true) {
                val read = fis.read(buf)
                if (read <= 0) break
                target.write(buf, 0, read)
            }
        }
    }

    fun writeMp3WithId3v23(
        source: File,
        target: OutputStream,
        meta: AudioTagMetadata,
        coverBytes: ByteArray? = null,
        coverMime: String? = null,
    ): Boolean {
        val frames = ByteArrayOutputStream()
        buildId3TextFrame("TIT2", meta.title)?.let { frames.write(it) }
        buildId3TextFrame("TPE1", meta.artist)?.let { frames.write(it) }
        buildId3TextFrame("TALB", meta.album)?.let { frames.write(it) }
        if (meta.lyrics.isNotBlank()) {
            buildId3UsltFrame(meta.lyrics)?.let { frames.write(it) }
        }
        if (coverBytes != null && coverBytes.isNotEmpty()) {
            buildId3ApicFrame(coverBytes, coverMime)?.let { frames.write(it) }
        }

        val frameBytes = frames.toByteArray()
        if (frameBytes.isEmpty()) {
            copyStreamRange(source, 0L, target)
            return false
        }

        // Skip pre-existing ID3v2 header if present so tags never double-nest
        var audioStartOffset = 0L
        val fileLen = source.length()
        if (fileLen >= 10L) {
            val probe = ByteArray(10)
            FileInputStream(source).use { fis ->
                if (fis.read(probe) == 10 &&
                    probe[0] == 'I'.code.toByte() &&
                    probe[1] == 'D'.code.toByte() &&
                    probe[2] == '3'.code.toByte()
                ) {
                    val oldFlags = probe[5].toInt() and 0xFF
                    val oldSize = readSynchsafe32(probe, 6).toLong()
                    val footerSize = if ((oldFlags and 0x10) != 0) 10L else 0L
                    val candidate = 10L + oldSize + footerSize
                    if (candidate in 10L..fileLen) {
                        audioStartOffset = candidate
                    }
                }
            }
        }

        val header = ByteArray(10)
        header[0] = 'I'.code.toByte()
        header[1] = 'D'.code.toByte()
        header[2] = '3'.code.toByte()
        header[3] = 0x03
        header[4] = 0x00
        header[5] = 0x00
        writeSynchsafe32(header, 6, frameBytes.size)

        target.write(header)
        target.write(frameBytes)
        copyStreamRange(source, audioStartOffset, target)
        return true
    }

    private fun buildFlacVorbisCommentBody(meta: AudioTagMetadata): ByteArray {
        val vendorBytes = "MIYIN Song Download v1.0".toByteArray(StandardCharsets.UTF_8)
        val comments = mutableListOf<ByteArray>()
        fun pushComment(key: String, value: String) {
            val clean = value.trim()
            if (clean.isNotEmpty()) {
                comments.add("$key=$clean".toByteArray(StandardCharsets.UTF_8))
            }
        }
        pushComment("TITLE", meta.title)
        pushComment("ARTIST", meta.artist)
        pushComment("ALBUM", meta.album)
        if (meta.lyrics.isNotBlank()) pushComment("LYRICS", meta.lyrics)

        val out = ByteArrayOutputStream(64 + vendorBytes.size)
        writeUInt32LE(out, vendorBytes.size)
        out.write(vendorBytes)
        writeUInt32LE(out, comments.size)
        for (entry in comments) {
            writeUInt32LE(out, entry.size)
            out.write(entry)
        }
        return out.toByteArray()
    }

    private fun buildFlacPictureBody(coverBytes: ByteArray, coverMime: String?): ByteArray {
        val mime = if (!coverMime.isNullOrBlank()) coverMime else detectImageMime(coverBytes)
        val mimeBytes = mime.toByteArray(StandardCharsets.US_ASCII)
        val out = ByteArrayOutputStream(32 + mimeBytes.size + coverBytes.size)
        writeUInt32BE(out, 3) // Front cover
        writeUInt32BE(out, mimeBytes.size)
        out.write(mimeBytes)
        repeat(20) { out.write(0) } // descLen(0) + width/height/depth/colors(0)
        writeUInt32BE(out, coverBytes.size)
        out.write(coverBytes)
        return out.toByteArray()
    }

    private fun writeFlacBlock(out: OutputStream, type: Int, isLast: Boolean, body: ByteArray) {
        val len = body.size
        val header = ByteArray(4)
        header[0] = (((if (isLast) 0x80 else 0x00) or (type and 0x7F))).toByte()
        header[1] = ((len ushr 16) and 0xFF).toByte()
        header[2] = ((len ushr 8) and 0xFF).toByte()
        header[3] = (len and 0xFF).toByte()
        out.write(header)
        out.write(body)
    }

    fun writeFlacWithMetadata(
        source: File,
        target: OutputStream,
        meta: AudioTagMetadata,
        coverBytes: ByteArray? = null,
        coverMime: String? = null,
    ): Boolean {
        val fileLen = source.length()
        if (fileLen < 8L) {
            copyStreamRange(source, 0L, target)
            return false
        }

        val keptBlocks = mutableListOf<Pair<Int, ByteArray>>()
        var audioStartOffset = 0L
        var foundLast = false

        FileInputStream(source).use { fis ->
            val magic = ByteArray(4)
            if (fis.read(magic) != 4 ||
                magic[0] != 'f'.code.toByte() ||
                magic[1] != 'L'.code.toByte() ||
                magic[2] != 'a'.code.toByte() ||
                magic[3] != 'C'.code.toByte()
            ) {
                copyStreamRange(source, 0L, target)
                return false
            }
            var offset = 4L
            val hdr = ByteArray(4)
            while (offset + 4L <= fileLen) {
                if (fis.read(hdr) != 4) break
                val first = hdr[0].toInt() and 0xFF
                val isLast = (first and 0x80) != 0
                val blockType = first and 0x7F
                val blockLen =
                    ((hdr[1].toInt() and 0xFF) shl 16) or
                        ((hdr[2].toInt() and 0xFF) shl 8) or
                        (hdr[3].toInt() and 0xFF)
                val bodyStart = offset + 4L
                val bodyEnd = bodyStart + blockLen.toLong()
                if (blockLen < 0 || bodyEnd > fileLen) {
                    keptBlocks.clear()
                    break
                }
                if (blockType != 4 && blockType != 6 && blockType != 1) {
                    val body = ByteArray(blockLen)
                    var readTotal = 0
                    while (readTotal < blockLen) {
                        val n = fis.read(body, readTotal, blockLen - readTotal)
                        if (n <= 0) break
                        readTotal += n
                    }
                    if (readTotal != blockLen) {
                        keptBlocks.clear()
                        break
                    }
                    keptBlocks.add(blockType to body)
                } else {
                    var toSkip = blockLen.toLong()
                    val skipBuf = ByteArray(4096)
                    while (toSkip > 0L) {
                        val chunk = minOf(toSkip, skipBuf.size.toLong()).toInt()
                        val n = fis.read(skipBuf, 0, chunk)
                        if (n <= 0) break
                        toSkip -= n.toLong()
                    }
                    if (toSkip > 0L) {
                        keptBlocks.clear()
                        break
                    }
                }
                offset = bodyEnd
                if (isLast) {
                    foundLast = true
                    audioStartOffset = offset
                    break
                }
            }
        }

        if (!foundLast || keptBlocks.isEmpty()) {
            copyStreamRange(source, 0L, target)
            return false
        }

        val vorbisBody = buildFlacVorbisCommentBody(meta)
        keptBlocks.add(4 to vorbisBody)
        if (coverBytes != null && coverBytes.isNotEmpty() && coverBytes.size < 0xFFFFFF) {
            val picBody = buildFlacPictureBody(coverBytes, coverMime)
            if (picBody.size < 0xFFFFFF) {
                keptBlocks.add(6 to picBody)
            }
        }

        target.write(byteArrayOf('f'.code.toByte(), 'L'.code.toByte(), 'a'.code.toByte(), 'C'.code.toByte()))
        for (i in keptBlocks.indices) {
            val isLast = i == keptBlocks.lastIndex
            writeFlacBlock(target, keptBlocks[i].first, isLast, keptBlocks[i].second)
        }
        copyStreamRange(source, audioStartOffset, target)
        return true
    }
}
