package com.xhd2005.puretone.player.format

import java.nio.charset.StandardCharsets

/**
 * Read-only ASF/WMA header probe: identifies the WMA variant, stream spec
 * and embedded metadata so the scanner/UI can label .wma files honestly.
 *
 * This is NOT a decoder and does not make WMA playable. Media3 1.5.1 has
 * no ASF extractor and no WMA MIME type, and the bundled Jellyfin FFmpeg
 * decoder contains no wmav1/wmav2/wmapro/wmalossless, so playback would
 * need a self-built FFmpeg extension (decoders + a custom ASF extractor
 * or libavformat) — see the format-division report. Until then .wma must
 * be shown as unsupported, never silently scanned as playable.
 *
 * Parses only the ASF Header Object (GUID + size + sub-objects):
 * File Properties (duration/bitrate), Stream Properties (WAVEFORMATEX),
 * Content Description and Extended Content Description (title/artist/
 * album/WM/Picture cover). Pure Kotlin over a head buffer.
 */
object AsfWmaProbe {

    enum class WmaVariant(val codecId: Int, val label: String) {
        V1(0x0160, "WMA 1"),
        V2(0x0161, "WMA 2"),
        PRO(0x0162, "WMA Pro"),
        LOSSLESS(0x0163, "WMA Lossless"),
        VOICE(0x000A, "WMA Voice"),
        UNKNOWN(-1, "WMA"),
        ;

        companion object {
            fun fromCodecId(id: Int): WmaVariant =
                entries.firstOrNull { it.codecId == id } ?: UNKNOWN
        }
    }

    data class AsfInfo(
        val variant: WmaVariant,
        val codecId: Int,
        val channels: Int,
        val sampleRateHz: Int,
        val bitsPerSample: Int,
        val averageBitrateBps: Int,
        val durationMs: Long,
        val title: String = "",
        val artist: String = "",
        val album: String = "",
        val coverBytes: ByteArray? = null,
        val coverMimeType: String = "",
        val isDrmProtected: Boolean = false,
    )

    // ASF GUIDs, stored mixed-endian (first three fields little-endian).
    private fun guid(text: String): ByteArray {
        val parts = text.split("-")
        val out = ByteArray(16)
        fun putLe(value: Long, offset: Int, bytes: Int) {
            for (i in 0 until bytes) {
                out[offset + i] = ((value shr (8 * i)) and 0xFF).toByte()
            }
        }
        putLe(parts[0].toLong(16), 0, 4)
        putLe(parts[1].toLong(16), 4, 2)
        putLe(parts[2].toLong(16), 6, 2)
        val tail = parts[3] + parts[4]
        for (i in 0 until 8) {
            out[8 + i] = tail.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    private val GUID_HEADER = guid("75B22630-668E-11CF-A6D9-00AA0062CE6C")
    private val GUID_FILE_PROPERTIES = guid("8CABDCA1-A947-11CF-8EE4-00C00C205365")
    private val GUID_STREAM_PROPERTIES = guid("B7DC0791-A9B7-11CF-8EE6-00C00C205365")
    private val GUID_AUDIO_MEDIA = guid("F8699E40-5B4D-11CF-A8FD-00805F5C442B")
    private val GUID_CONTENT_DESCRIPTION = guid("75B22633-668E-11CF-A6D9-00AA0062CE6C")
    private val GUID_EXT_CONTENT_DESCRIPTION = guid("75B22640-668E-11CF-A6D9-00AA0062CE6C")
    private val GUID_CONTENT_ENCRYPTION = guid("2211B3FB-BD23-11D2-B4B7-00A0C955FC6E")
    private val GUID_EXT_CONTENT_ENCRYPTION = guid("298AE614-2622-4C17-B935-DAE07EE9289C")

    fun isAsf(bytes: ByteArray): Boolean =
        bytes.size >= 16 && guidEquals(bytes, 0, GUID_HEADER)

    /** @param head first bytes of the file; 256 KB covers typical headers. */
    fun parse(head: ByteArray): AsfInfo? {
        if (!isAsf(head) || head.size < 30) return null
        val headerSize = u64Le(head, 16)
        val headerEnd = minOf(
            if (headerSize > 0L) headerSize else head.size.toLong(),
            head.size.toLong(),
        ).toInt()
        val objectCount = u32Le(head, 24).toInt()
        var pos = 30
        var codecId = -1
        var channels = 0
        var sampleRate = 0
        var bits = 0
        var avgBytesPerSec = 0
        var durationMs = 0L
        var maxBitrate = 0
        var title = ""
        var artist = ""
        var album = ""
        var cover: ByteArray? = null
        var coverMime = ""
        var drm = false
        var seen = 0
        while (seen < objectCount && pos + 24 <= headerEnd) {
            val size = u64Le(head, pos + 16)
            if (size < 24L || pos + size > head.size.toLong() + 24L) break
            val bodyStart = pos + 24
            val bodyEnd = minOf(pos + size, head.size.toLong()).toInt()
            when {
                guidEquals(head, pos, GUID_FILE_PROPERTIES) && bodyEnd - bodyStart >= 80 -> {
                    // playDuration (100ns) at +40, preroll (ms) at +56,
                    // maxBitrate at +76.
                    val playDuration100ns = u64Le(head, bodyStart + 40)
                    val prerollMs = u64Le(head, bodyStart + 56)
                    durationMs = (playDuration100ns / 10_000L - prerollMs)
                        .coerceAtLeast(0L)
                    maxBitrate = u32Le(head, bodyStart + 76).toInt()
                }
                guidEquals(head, pos, GUID_STREAM_PROPERTIES) &&
                    bodyEnd - bodyStart >= 54 &&
                    guidEquals(head, bodyStart, GUID_AUDIO_MEDIA) -> {
                    // WAVEFORMATEX at +54: codecId, channels, sampleRate,
                    // avgBytesPerSec, blockAlign, bitsPerSample, cbSize.
                    val wf = bodyStart + 54
                    if (wf + 18 <= bodyEnd) {
                        codecId = u16Le(head, wf)
                        channels = u16Le(head, wf + 2)
                        sampleRate = u32Le(head, wf + 4).toInt()
                        avgBytesPerSec = u32Le(head, wf + 8).toInt()
                        bits = u16Le(head, wf + 14)
                    }
                }
                guidEquals(head, pos, GUID_CONTENT_DESCRIPTION) &&
                    bodyEnd - bodyStart >= 10 -> {
                    val lens = IntArray(5) { u16Le(head, bodyStart + it * 2) }
                    var p = bodyStart + 10
                    val fields = ArrayList<String>(5)
                    for (len in lens) {
                        if (p + len > bodyEnd) break
                        fields.add(utf16Le(head, p, len))
                        p += len
                    }
                    if (fields.size > 0) title = fields[0]
                    if (fields.size > 1) artist = fields[1]
                }
                guidEquals(head, pos, GUID_EXT_CONTENT_DESCRIPTION) &&
                    bodyEnd - bodyStart >= 2 -> {
                    val count = u16Le(head, bodyStart)
                    var p = bodyStart + 2
                    repeat(count) {
                        if (p + 2 > bodyEnd) return@repeat
                        val nameLen = u16Le(head, p)
                        p += 2
                        if (p + nameLen + 4 > bodyEnd) return@repeat
                        val name = utf16Le(head, p, nameLen)
                        p += nameLen
                        val valueType = u16Le(head, p)
                        val valueLen = u16Le(head, p + 2)
                        p += 4
                        if (p + valueLen > bodyEnd) return@repeat
                        when {
                            name.equals("WM/AlbumTitle", true) && valueType == 0 ->
                                album = utf16Le(head, p, valueLen)
                            name.equals("WM/AlbumArtist", true) && valueType == 0 &&
                                artist.isEmpty() ->
                                artist = utf16Le(head, p, valueLen)
                            name.equals("WM/Picture", true) && valueType == 1 -> {
                                val pic = parseWmPicture(head, p, valueLen)
                                if (pic != null) {
                                    cover = pic.first
                                    coverMime = pic.second
                                }
                            }
                        }
                        p += valueLen
                    }
                }
                guidEquals(head, pos, GUID_CONTENT_ENCRYPTION) ||
                    guidEquals(head, pos, GUID_EXT_CONTENT_ENCRYPTION) -> drm = true
            }
            if (size <= 0L) break
            pos += size.toInt()
            seen++
        }
        if (codecId < 0 && durationMs == 0L && title.isEmpty()) return null
        return AsfInfo(
            variant = WmaVariant.fromCodecId(codecId),
            codecId = codecId,
            channels = channels,
            sampleRateHz = sampleRate,
            bitsPerSample = bits,
            averageBitrateBps = when {
                avgBytesPerSec > 0 -> avgBytesPerSec * 8
                else -> maxBitrate
            },
            durationMs = durationMs,
            title = title,
            artist = artist,
            album = album,
            coverBytes = cover,
            coverMimeType = coverMime,
            isDrmProtected = drm,
        )
    }

    /** WM/Picture: pictureType(1) + dataSize(4) + mime UTF-16 NUL + desc UTF-16 NUL + data. */
    private fun parseWmPicture(
        bytes: ByteArray,
        start: Int,
        length: Int,
    ): Pair<ByteArray, String>? {
        if (length < 6) return null
        val dataSize = u32Le(bytes, start + 1).toInt()
        var p = start + 5
        val end = start + length
        fun readUtf16Z(): String? {
            var q = p
            while (q + 1 < end && !(bytes[q] == 0.toByte() && bytes[q + 1] == 0.toByte())) {
                q += 2
            }
            if (q + 1 >= end) return null
            val text = utf16Le(bytes, p, q - p)
            p = q + 2
            return text
        }
        val mime = readUtf16Z() ?: return null
        readUtf16Z() ?: return null
        if (dataSize <= 0 || p + dataSize > end) return null
        return bytes.copyOfRange(p, p + dataSize) to mime.ifBlank { "image/jpeg" }
    }

    private fun guidEquals(bytes: ByteArray, offset: Int, guid: ByteArray): Boolean {
        if (offset + 16 > bytes.size) return false
        for (i in 0 until 16) {
            if (bytes[offset + i] != guid[i]) return false
        }
        return true
    }

    private fun utf16Le(bytes: ByteArray, offset: Int, length: Int): String {
        if (length <= 0) return ""
        return String(bytes, offset, length, StandardCharsets.UTF_16LE)
            .trimEnd('\u0000')
            .trim()
    }

    private fun u16Le(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

    private fun u32Le(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFFL) or
            ((b[off + 1].toLong() and 0xFFL) shl 8) or
            ((b[off + 2].toLong() and 0xFFL) shl 16) or
            ((b[off + 3].toLong() and 0xFFL) shl 24)

    private fun u64Le(b: ByteArray, off: Int): Long =
        u32Le(b, off) or (u32Le(b, off + 4) shl 32)
}
