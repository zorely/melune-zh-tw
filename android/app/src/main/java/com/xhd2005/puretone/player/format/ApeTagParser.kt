package com.xhd2005.puretone.player.format

import java.nio.charset.StandardCharsets

/**
 * APEv2 tag parser for WavPack (.wv) scan-time metadata and cover art.
 * WavPack's standard tag is an APEv2 tag at the end of the file
 * (optionally followed by a 128-byte ID3v1 tag); MediaMetadataRetriever
 * does not read .wv, so the scanner needs this to show title/artist/
 * album/cover instead of the file name.
 *
 * Pure Kotlin over a random-access reader so it is unit-testable and can
 * be wired into LocalAudioTagParser/EchoSystemPlugin by the coordinator
 * without touching playback. Text items are UTF-8; "Cover Art (Front)"
 * is a binary item: NUL-terminated file name, then image bytes.
 */
object ApeTagParser {

    data class ApeTags(
        val title: String = "",
        val artist: String = "",
        val album: String = "",
        val albumArtist: String = "",
        val track: String = "",
        val year: String = "",
        val genre: String = "",
        val composer: String = "",
        val coverBytes: ByteArray? = null,
        val coverMimeType: String = "",
    ) {
        fun hasAnyText(): Boolean =
            title.isNotBlank() || artist.isNotBlank() || album.isNotBlank()
    }

    private const val FOOTER_BYTES = 32
    private const val ID3V1_BYTES = 128
    private const val MAX_TAG_BYTES = 16L * 1024L * 1024L
    private const val FLAG_THIS_IS_HEADER = 0x20000000L
    private const val ITEM_TYPE_MASK = 0x6L
    private const val ITEM_TYPE_BINARY = 0x2L

    /**
     * @param fileSize total file length
     * @param readAt random-access read; returns exactly [length] bytes or null
     */
    fun parse(fileSize: Long, readAt: (offset: Long, length: Int) -> ByteArray?): ApeTags? {
        if (fileSize < FOOTER_BYTES) return null
        // Footer is at EOF, or just before a trailing ID3v1 tag.
        var footerOffset = fileSize - FOOTER_BYTES
        var footer = readAt(footerOffset, FOOTER_BYTES) ?: return null
        if (!isApePreamble(footer)) {
            if (fileSize < FOOTER_BYTES + ID3V1_BYTES) return null
            footerOffset = fileSize - ID3V1_BYTES - FOOTER_BYTES
            footer = readAt(footerOffset, FOOTER_BYTES) ?: return null
            if (!isApePreamble(footer)) return null
        }
        if (u32Le(footer, 24) and FLAG_THIS_IS_HEADER != 0L) return null
        val tagSize = u32Le(footer, 12) // items + footer, excluding header
        val itemCount = u32Le(footer, 16)
        if (tagSize < FOOTER_BYTES || tagSize > MAX_TAG_BYTES || itemCount > 4096L) {
            return null
        }
        val itemsBytes = (tagSize - FOOTER_BYTES).toInt()
        val itemsOffset = footerOffset - itemsBytes
        if (itemsOffset < 0L) return null
        val items = if (itemsBytes == 0) ByteArray(0) else readAt(itemsOffset, itemsBytes)
            ?: return null
        return parseItems(items, itemCount.toInt())
    }

    /** Parses the item area only (exposed for tests). */
    fun parseItems(items: ByteArray, itemCount: Int): ApeTags? {
        var pos = 0
        var title = ""
        var artist = ""
        var album = ""
        var albumArtist = ""
        var track = ""
        var year = ""
        var genre = ""
        var composer = ""
        var coverBytes: ByteArray? = null
        var coverMime = ""
        var parsed = 0
        while (parsed < itemCount && pos + 8 <= items.size) {
            val valueSize = u32Le(items, pos)
            val flags = u32Le(items, pos + 4)
            pos += 8
            val keyEnd = indexOf(items, 0, pos)
            if (keyEnd < 0 || valueSize > items.size) break
            val key = String(items, pos, keyEnd - pos, StandardCharsets.US_ASCII)
            val valueStart = keyEnd + 1
            val valueEnd = valueStart + valueSize.toInt()
            if (valueEnd > items.size) break
            val isBinary = flags and ITEM_TYPE_MASK == ITEM_TYPE_BINARY
            val isCoverKey = key.equals("Cover Art (Front)", ignoreCase = true) ||
                (coverBytes == null && key.startsWith("Cover Art", ignoreCase = true))
            if (isCoverKey) {
                // Standard form is binary: file name, NUL, image bytes.
                // Some writers (incl. the wavpack CLI) store the image
                // directly with a text flag; accept both.
                val imageStart = if (isBinary && !looksLikeImage(items, valueStart)) {
                    val nameEnd = indexOf(items, 0, valueStart)
                    if (nameEnd in valueStart until valueEnd) nameEnd + 1 else valueStart
                } else {
                    valueStart
                }
                if (imageStart < valueEnd) {
                    coverBytes = items.copyOfRange(imageStart, valueEnd)
                    coverMime = sniffImageMime(coverBytes)
                }
            } else if (!isBinary) {
                // Multi-value text items are NUL-separated; keep the first.
                val raw = String(
                    items, valueStart, valueEnd - valueStart, StandardCharsets.UTF_8,
                )
                val value = raw.substringBefore('\u0000').trim()
                when (key.lowercase()) {
                    "title" -> title = value
                    "artist" -> artist = value
                    "album" -> album = value
                    "album artist", "albumartist" -> albumArtist = value
                    "track" -> track = value
                    "year", "date" -> if (year.isEmpty()) year = value
                    "genre" -> genre = value
                    "composer" -> composer = value
                }
            }
            pos = valueEnd
            parsed++
        }
        if (parsed == 0) return null
        return ApeTags(
            title = title,
            artist = artist,
            album = album,
            albumArtist = albumArtist,
            track = track,
            year = year,
            genre = genre,
            composer = composer,
            coverBytes = coverBytes,
            coverMimeType = coverMime,
        )
    }

    private fun isApePreamble(bytes: ByteArray): Boolean =
        bytes.size >= 8 &&
            String(bytes, 0, 8, StandardCharsets.US_ASCII) == "APETAGEX"

    private fun looksLikeImage(bytes: ByteArray, offset: Int): Boolean {
        if (offset + 4 > bytes.size) return false
        return (bytes[offset] == 0xFF.toByte() && bytes[offset + 1] == 0xD8.toByte()) ||
            (bytes[offset] == 0x89.toByte() && bytes[offset + 1] == 'P'.code.toByte()) ||
            (bytes[offset] == 'G'.code.toByte() && bytes[offset + 1] == 'I'.code.toByte())
    }

    private fun sniffImageMime(bytes: ByteArray?): String = when {
        bytes == null || bytes.size < 4 -> ""
        bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() -> "image/jpeg"
        bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() -> "image/png"
        bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() -> "image/gif"
        bytes[0] == 'R'.code.toByte() && bytes[8] == 'W'.code.toByte() -> "image/webp"
        else -> "image/jpeg"
    }

    private fun indexOf(bytes: ByteArray, value: Int, from: Int): Int {
        for (i in from until bytes.size) {
            if (bytes[i].toInt() == value) return i
        }
        return -1
    }

    private fun u32Le(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFFL) or
            ((b[off + 1].toLong() and 0xFFL) shl 8) or
            ((b[off + 2].toLong() and 0xFFL) shl 16) or
            ((b[off + 3].toLong() and 0xFFL) shl 24)
}
