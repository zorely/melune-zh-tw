package com.xhd2005.puretone.plugins

import android.content.Context
import android.net.Uri
import java.io.BufferedInputStream
import java.io.InputStream
import java.nio.charset.Charset
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

data class ExtractedAudioTags(
    val title: String = "",
    val artist: String = "",
    val album: String = "",
    val durationMs: Long = 0L,
    // v2.7: disc/track numbers, ReplayGain tags, encoder (MQA detection).
    val discNumber: Int = 0,
    val trackNumber: Int = 0,
    val replayGainTrackDb: Double? = null,
    val replayGainAlbumDb: Double? = null,
    val replayGainTrackPeak: Double? = null,
    val replayGainAlbumPeak: Double? = null,
    val encoder: String = "",
) {
    fun hasAnyText(): Boolean = title.isNotBlank() || artist.isNotBlank() || album.isNotBlank()
}

/**
 * MP4/M4A stream facts probed from the moov box: actual codec (ALAC vs AAC
 * vs E-AC-3 inside the same .m4a container), bit depth / sample rate, iTunes
 * purchase evidence, and Dolby Atmos (dec3 JOC) evidence. Booleans only for
 * purchase/ADM — account atom values are never read out.
 */
data class Mp4AudioProbe(
    val codec: String? = null,
    val bitDepth: Int = 0,
    val sampleRate: Int = 0,
    val isItunesPurchase: Boolean = false,
    val isAppleDigitalMaster: Boolean = false,
    val isDolbyAtmos: Boolean = false,
    val dolbyAtmosSpec: String? = null,
)

/**
 * File spec probed from a local file's header (never the decoder output):
 * actual codec, bit depth (lossless only), sample rate, and the stream
 * bitrate when the header carries it (MP3 frame header). Zero/null means
 * unknown — callers must not invent a value.
 */
data class LocalAudioSpec(
    val codec: String? = null,
    val bitDepth: Int = 0,
    val sampleRate: Int = 0,
    val bitrateKbps: Int = 0,
)

/**
 * Outcome of a direct embedded-cover parse. The three states matter for the
 * cover cache: only [NotPresent] (the container was read cleanly end to end
 * and holds no picture) may be cached as a permanent ".none" miss.
 * [Unreadable] covers I/O failures, truncation, malformed structures and
 * oversized tags — the file may well have a cover, so the miss must not be
 * cached and a later scan retries.
 */
sealed class EmbeddedCoverResult {
    class Found(val bytes: ByteArray, val mimeType: String) : EmbeddedCoverResult()
    object NotPresent : EmbeddedCoverResult()
    object Unreadable : EmbeddedCoverResult()
}

/**
 * Pure-Kotlin, JVM-testable embedded audio metadata parser and charset cleaner.
 * Handles:
 * - GBK / GB18030 CJK tags mis-decoded as ISO-8859-1 (common in older MP3 ID3v1/v2.3 files)
 * - Direct ID3v2.2 / v2.3 / v2.4 header frame parsing (TIT2, TPE1, TPE2, TALB)
 * - Direct FLAC VORBIS_COMMENT block parsing (TITLE, ARTIST, ALBUMARTIST, ALBUM)
 * - Direct embedded cover parsing (MP4 covr, FLAC PICTURE, ID3v2 APIC/PIC)
 *   as a fallback when MediaMetadataRetriever misses the picture
 * - Graceful merging with Android MediaStore + filename inference
 */
object LocalAudioTagParser {

    private val GB18030: Charset by lazy {
        runCatching { Charset.forName("GB18030") }
            .recoverCatching { Charset.forName("GBK") }
            .getOrDefault(StandardCharsets.UTF_8)
    }

    /**
     * v2.7 user-selected metadata encoding ("auto" = existing heuristics).
     * Applied to legacy 8-bit tag text (ID3 encoding 0 / mojibake repair).
     */
    @Volatile
    var preferredMetadataEncoding: String = "auto"

    private fun preferredCharset(): Charset? = when (preferredMetadataEncoding) {
        "big5" -> runCatching { Charset.forName("Big5") }.getOrNull()
        "gb18030" -> GB18030
        "utf-8" -> StandardCharsets.UTF_8
        "shift_jis" -> runCatching { Charset.forName("Shift_JIS") }.getOrNull()
        "euc-kr" -> runCatching { Charset.forName("EUC-KR") }.getOrNull()
        "iso-8859-1" -> StandardCharsets.ISO_8859_1
        else -> null
    }

    /** Parses "2/3" style disc/track values; 0 when absent/invalid. */
    fun parseDiscOrTrackNumber(raw: String?): Int {
        val head = raw?.trim()?.substringBefore('/')?.trim().orEmpty()
        return head.toIntOrNull()?.takeIf { it in 1..999 } ?: 0
    }

    fun parseReplayGainDb(raw: String?): Double? {
        val match = raw?.trim()?.let { Regex("^[+-]?\\d+(?:\\.\\d+)?").find(it) } ?: return null
        return match.value.toDoubleOrNull()?.takeIf { it.isFinite() }?.coerceIn(-24.0, 24.0)
    }

    fun parseReplayGainPeak(raw: String?): Double? {
        val value = raw?.trim()?.toDoubleOrNull() ?: return null
        return value.takeIf { it.isFinite() && it > 0.0 }?.coerceAtMost(4.0)
    }

    private val UNKNOWN_VALUES = setOf(
        "",
        "<unknown>",
        "unknown",
        "unknown artist",
        "unknown album",
        "未知歌手",
        "未知專輯",
        "未知藝術家",
        "null",
    )

    fun isUnknownTagValue(raw: String?): Boolean {
        val clean = raw?.trim().orEmpty()
        if (clean.isEmpty()) return true
        return clean.lowercase() in UNKNOWN_VALUES
    }

    fun containsCjk(text: String): Boolean {
        for (ch in text) {
            val code = ch.code
            if (code in 0x4E00..0x9FFF || code in 0x3400..0x4DBF || code in 0x3040..0x30FF || code in 0xAC00..0xD7AF) {
                return true
            }
        }
        return false
    }

    /**
     * Repairs classic MP3 ID3 Latin-1 mojibake where GBK/GB18030 bytes were read as ISO-8859-1.
     * Leaves valid ASCII, UTF-8 CJK, and European accented Latin strings untouched.
     */
    fun repairMojibake(raw: String?): String {
        val cleaned = raw?.replace("\u0000", "")?.trim().orEmpty()
        if (cleaned.isEmpty()) return ""
        if (containsCjk(cleaned)) return cleaned

        var highLatinCount = 0
        for (ch in cleaned) {
            val code = ch.code
            if (code > 0xFF) return cleaned
            if (code in 0x80..0xFF) highLatinCount += 1
        }
        if (highLatinCount < 2) return cleaned

        val rawBytes = cleaned.toByteArray(StandardCharsets.ISO_8859_1)
        val charset = preferredCharset()
        if (charset != null && charset != StandardCharsets.ISO_8859_1) {
            val forced = runCatching { String(rawBytes, charset).trim() }.getOrDefault("")
            if (forced.isNotEmpty() && !forced.contains('\uFFFD')) return forced
        }
        val decoded = runCatching { String(rawBytes, GB18030).trim() }.getOrDefault("")
        if (decoded.isEmpty() || decoded.contains('\uFFFD')) return cleaned
        // Accept GB18030 repair only when it genuinely recovers CJK characters
        return if (containsCjk(decoded)) decoded else cleaned
    }

    fun parseFlacVorbisComments(input: InputStream): ExtractedAudioTags? {
        val bis = if (input is BufferedInputStream) input else BufferedInputStream(input, 8192)
        val magic = ByteArray(4)
        if (!readFully(bis, magic) || String(magic, StandardCharsets.US_ASCII) != "fLaC") {
            return null
        }

        var blocksRead = 0
        while (blocksRead < 32) {
            blocksRead += 1
            val hdr = ByteArray(4)
            if (!readFully(bis, hdr)) break
            val isLast = (hdr[0].toInt() and 0x80) != 0
            val blockType = hdr[0].toInt() and 0x7F
            val length = ((hdr[1].toInt() and 0xFF) shl 16) or
                ((hdr[2].toInt() and 0xFF) shl 8) or
                (hdr[3].toInt() and 0xFF)

            if (blockType == 4 && length in 8..(2 * 1024 * 1024)) {
                val payload = ByteArray(length)
                if (!readFully(bis, payload)) return null
                return decodeVorbisCommentPayload(payload)
            } else {
                if (length > 0 && !skipFully(bis, length.toLong())) break
            }
            if (isLast) break
        }
        return null
    }

    /**
     * Raw (key, value) entries of a Vorbis Comment payload (FLAC block type 4 / Ogg),
     * keys upper-cased, values as stored (UTF-8). Empty list on malformed payload.
     */
    fun parseVorbisCommentEntries(payload: ByteArray): List<Pair<String, String>> {
        var offset = 0
        if (payload.size < 8) return emptyList()
        val vendorLen = readLittleEndianInt(payload, offset)
        offset += 4
        if (vendorLen < 0 || offset + vendorLen + 4 > payload.size) return emptyList()
        offset += vendorLen

        val commentCount = readLittleEndianInt(payload, offset).coerceIn(0, 256)
        offset += 4

        val entries = ArrayList<Pair<String, String>>()
        for (i in 0 until commentCount) {
            if (offset + 4 > payload.size) break
            val len = readLittleEndianInt(payload, offset)
            offset += 4
            if (len <= 0 || offset + len > payload.size) break
            val entry = String(payload, offset, len, StandardCharsets.UTF_8)
            offset += len
            val eq = entry.indexOf('=')
            if (eq <= 0) continue
            entries.add(entry.substring(0, eq).trim().uppercase() to entry.substring(eq + 1))
        }
        return entries
    }

    private fun decodeVorbisCommentPayload(payload: ByteArray): ExtractedAudioTags? {
        if (payload.size < 8) return null
        var title = ""
        var artist = ""
        var albumArtist = ""
        var album = ""
        var discNumber = 0
        var trackNumber = 0
        var rgTrack: Double? = null
        var rgAlbum: Double? = null
        var rgTrackPeak: Double? = null
        var rgAlbumPeak: Double? = null
        var encoder = ""

        for ((key, rawValue) in parseVorbisCommentEntries(payload)) {
            val value = repairMojibake(rawValue)
            if (value.isEmpty()) continue
            when (key) {
                "DISCNUMBER", "DISC", "DISC NUMBER" ->
                    if (discNumber == 0) discNumber = parseDiscOrTrackNumber(value)
                "TRACKNUMBER", "TRACK" ->
                    if (trackNumber == 0) trackNumber = parseDiscOrTrackNumber(value)
                "REPLAYGAIN_TRACK_GAIN" -> rgTrack = parseReplayGainDb(value)
                "REPLAYGAIN_ALBUM_GAIN" -> rgAlbum = parseReplayGainDb(value)
                "REPLAYGAIN_TRACK_PEAK" -> rgTrackPeak = parseReplayGainPeak(value)
                "REPLAYGAIN_ALBUM_PEAK" -> rgAlbumPeak = parseReplayGainPeak(value)
                "ENCODER", "ENCODED BY", "ENCODING" -> if (encoder.isEmpty()) encoder = value
                else -> {
                    if (isUnknownTagValue(value)) continue
                    when (key) {
                        "TITLE" -> if (title.isEmpty()) title = value
                        "ARTIST" -> artist = if (artist.isEmpty()) value else if (!artist.contains(value)) "$artist / $value" else artist
                        "ALBUMARTIST", "ALBUM ARTIST" -> if (albumArtist.isEmpty()) albumArtist = value
                        "ALBUM" -> if (album.isEmpty()) album = value
                    }
                }
            }
        }

        val finalArtist = artist.ifEmpty { albumArtist }
        val result = ExtractedAudioTags(
            title = title, artist = finalArtist, album = album,
            discNumber = discNumber, trackNumber = trackNumber,
            replayGainTrackDb = rgTrack, replayGainAlbumDb = rgAlbum,
            replayGainTrackPeak = rgTrackPeak, replayGainAlbumPeak = rgAlbumPeak,
            encoder = encoder,
        )
        return if (result.hasAnyText() || discNumber > 0 || rgTrack != null ||
            rgAlbum != null || encoder.isNotEmpty()
        ) result else null
    }

    fun parseId3v2Frames(input: InputStream): ExtractedAudioTags? {
        val bis = if (input is BufferedInputStream) input else BufferedInputStream(input, 8192)
        val header = ByteArray(10)
        if (!readFully(bis, header)) return null
        if (header[0] != 'I'.code.toByte() || header[1] != 'D'.code.toByte() || header[2] != '3'.code.toByte()) {
            return null
        }
        val majorVersion = header[3].toInt() and 0xFF
        if (majorVersion !in 2..4) return null
        val flags = header[5].toInt() and 0xFF
        val tagSize = ((header[6].toInt() and 0x7F) shl 21) or
            ((header[7].toInt() and 0x7F) shl 14) or
            ((header[8].toInt() and 0x7F) shl 7) or
            (header[9].toInt() and 0x7F)
        if (tagSize <= 0) return null

        val readLimit = tagSize.coerceAtMost(512 * 1024)
        val buf = ByteArray(readLimit)
        val actualLen = readUpTo(bis, buf)
        if (actualLen <= 0) return null

        var pos = 0
        // Skip extended header if present (v2.3 / v2.4)
        if ((flags and 0x40) != 0 && majorVersion >= 3 && pos + 4 <= actualLen) {
            val extSize = if (majorVersion == 4) {
                readSynchsafeInt(buf, pos)
            } else {
                readBigEndianInt(buf, pos) + 4
            }
            if (extSize in 4..(actualLen - pos)) {
                pos += extSize
            }
        }

        var title = ""
        var artist = ""
        var albumArtist = ""
        var album = ""
        var discNumber = 0
        var trackNumber = 0
        var rgTrack: Double? = null
        var rgAlbum: Double? = null
        var rgTrackPeak: Double? = null
        var rgAlbumPeak: Double? = null
        var encoder = ""

        val frameHeaderLen = if (majorVersion == 2) 6 else 10
        while (pos + frameHeaderLen <= actualLen) {
            if (buf[pos].toInt() == 0) break // padding
            val frameId: String
            val frameSize: Int
            if (majorVersion == 2) {
                frameId = String(buf, pos, 3, StandardCharsets.ISO_8859_1)
                frameSize = ((buf[pos + 3].toInt() and 0xFF) shl 16) or
                    ((buf[pos + 4].toInt() and 0xFF) shl 8) or
                    (buf[pos + 5].toInt() and 0xFF)
            } else {
                frameId = String(buf, pos, 4, StandardCharsets.ISO_8859_1)
                frameSize = if (majorVersion == 4) {
                    readSynchsafeInt(buf, pos + 4)
                } else {
                    readBigEndianInt(buf, pos + 4)
                }
            }
            pos += frameHeaderLen
            if (frameSize <= 0 || pos + frameSize > actualLen) break

            val normalizedId = when (frameId) {
                "TIT2", "TT2" -> "TITLE"
                "TPE1", "TP1" -> "ARTIST"
                "TPE2", "TP2" -> "ALBUMARTIST"
                "TALB", "TAL" -> "ALBUM"
                "TPOS", "TPA" -> "DISC"
                "TRCK", "TRK" -> "TRACK"
                "TENC", "TEN" -> "ENCODER"
                "TXXX", "TXX" -> "TXXX"
                else -> ""
            }
            if (normalizedId.isNotEmpty() && frameSize > 1) {
                val decoded = decodeId3TextFrame(buf, pos, frameSize)
                if (decoded.isNotEmpty()) {
                    when (normalizedId) {
                        "TITLE" -> if (!isUnknownTagValue(decoded) && title.isEmpty()) title = decoded
                        "ARTIST" -> if (!isUnknownTagValue(decoded) && artist.isEmpty()) artist = decoded
                        "ALBUMARTIST" -> if (!isUnknownTagValue(decoded) && albumArtist.isEmpty()) albumArtist = decoded
                        "ALBUM" -> if (!isUnknownTagValue(decoded) && album.isEmpty()) album = decoded
                        "DISC" -> if (discNumber == 0) discNumber = parseDiscOrTrackNumber(decoded)
                        "TRACK" -> if (trackNumber == 0) trackNumber = parseDiscOrTrackNumber(decoded)
                        "ENCODER" -> if (encoder.isEmpty()) encoder = decoded
                        "TXXX" -> {
                            // "DESCRIPTION / value" (NUL became " / " in decode).
                            val parts = decoded.split(" / ", limit = 2)
                            if (parts.size == 2) {
                                when (parts[0].trim().uppercase()) {
                                    "REPLAYGAIN_TRACK_GAIN" -> rgTrack = parseReplayGainDb(parts[1])
                                    "REPLAYGAIN_ALBUM_GAIN" -> rgAlbum = parseReplayGainDb(parts[1])
                                    "REPLAYGAIN_TRACK_PEAK" -> rgTrackPeak = parseReplayGainPeak(parts[1])
                                    "REPLAYGAIN_ALBUM_PEAK" -> rgAlbumPeak = parseReplayGainPeak(parts[1])
                                    "ENCODER" -> if (encoder.isEmpty()) encoder = parts[1].trim()
                                }
                            }
                        }
                    }
                }
            }
            pos += frameSize
        }

        val finalArtist = artist.ifEmpty { albumArtist }
        val result = ExtractedAudioTags(
            title = title, artist = finalArtist, album = album,
            discNumber = discNumber, trackNumber = trackNumber,
            replayGainTrackDb = rgTrack, replayGainAlbumDb = rgAlbum,
            replayGainTrackPeak = rgTrackPeak, replayGainAlbumPeak = rgAlbumPeak,
            encoder = encoder,
        )
        return if (result.hasAnyText() || discNumber > 0 || rgTrack != null ||
            rgAlbum != null || encoder.isNotEmpty()
        ) result else null
    }

    private fun decodeId3TextFrame(buf: ByteArray, offset: Int, length: Int): String {
        if (length <= 1) return ""
        val encoding = buf[offset].toInt() and 0xFF
        val dataStart = offset + 1
        val dataLen = length - 1
        val raw = when (encoding) {
            0 -> {
                // ISO-8859-1 (often actually GBK/GB18030 in Chinese MP3 libraries)
                val latin = String(buf, dataStart, dataLen, StandardCharsets.ISO_8859_1)
                repairMojibake(latin)
            }
            1 -> runCatching { String(buf, dataStart, dataLen, StandardCharsets.UTF_16) }.getOrDefault("")
            2 -> runCatching { String(buf, dataStart, dataLen, StandardCharsets.UTF_16BE) }.getOrDefault("")
            3 -> String(buf, dataStart, dataLen, StandardCharsets.UTF_8)
            else -> repairMojibake(String(buf, dataStart, dataLen, StandardCharsets.ISO_8859_1))
        }
        return raw.replace("\u0000", " / ").trim().trim('/').trim()
    }

    // ---------------------------------------------------------------------
    // Embedded lyrics extraction (pure / JVM-testable)
    //
    // Sources: ID3v2 USLT/SYLT (MP3, and the 'id3 ' chunk inside WAV/AIFF),
    // FLAC Vorbis LYRICS / UNSYNCEDLYRICS, MP4 ©lyr (moov/udta/meta/ilst).
    // All reads are capped; a missing or malformed tag yields null, never a guess.
    // ---------------------------------------------------------------------

    private const val LYRICS_HEAD_CAP_BYTES = 8 * 1024 * 1024
    private const val LYRICS_TAG_CAP_BYTES = 16 * 1024 * 1024
    private const val LYRICS_TEXT_CAP_CHARS = 2 * 1024 * 1024

    /** Embedded lyrics from an in-memory copy of (the head of) an audio file. */
    fun extractEmbeddedLyrics(bytes: ByteArray): String? =
        extractEmbeddedLyrics(bytes.size.toLong()) { offset, length ->
            if (offset < 0L || offset >= bytes.size || length <= 0) {
                null
            } else {
                val end = minOf(bytes.size.toLong(), offset + length).toInt()
                bytes.copyOfRange(offset.toInt(), end)
            }
        }

    /**
     * Embedded lyrics via random access, so metadata at the tail of the file is found
     * without reading the whole file: MP4 moov-after-mdat, WAV/AIFF 'id3 ' chunk after
     * the data chunk, FLAC comment block behind a large picture block, oversized ID3.
     * [readAt] must return up to [length] bytes starting at the given offset (fewer at
     * EOF, null when unreadable).
     */
    fun extractEmbeddedLyrics(fileSize: Long, readAt: (offset: Long, length: Int) -> ByteArray?): String? {
        if (fileSize <= 0L) return null
        val headLen = minOf(fileSize, LYRICS_HEAD_CAP_BYTES.toLong()).toInt()
        val head = readAt(0L, headLen) ?: return null
        if (head.isEmpty()) return null
        extractEmbeddedLyricsFromHead(head)?.let { return it }
        if (fileSize <= head.size) return null // whole file already searched

        return runCatching {
            when {
                isId3Header(head, 0) -> {
                    // Tag larger than the head window (e.g. huge cover art before USLT).
                    val tagTotal = 10L + id3TagSize(head, 0)
                    val want = minOf(fileSize, tagTotal, LYRICS_TAG_CAP_BYTES.toLong()).toInt()
                    if (want > head.size) readAt(0L, want)?.let { parseId3Lyrics(it, 0) } else null
                }
                isFlacHeader(head, 0) -> extractFlacLyricsRandomAccess(fileSize, readAt)
                isMp4Header(head) -> extractMp4LyricsRandomAccess(fileSize, readAt)
                isRiffWaveHeader(head) -> extractChunkedId3Lyrics(fileSize, readAt, bigEndian = false)
                isAiffHeader(head) -> extractChunkedId3Lyrics(fileSize, readAt, bigEndian = true)
                else -> null
            }
        }.getOrNull()
    }

    private fun extractEmbeddedLyricsFromHead(head: ByteArray): String? {
        return when {
            isId3Header(head, 0) -> {
                parseId3Lyrics(head, 0) ?: run {
                    // Some FLAC files carry an ID3 tag in front of the fLaC marker.
                    val flacOffset = 10 + id3TagSize(head, 0)
                    if (flacOffset in 0 until head.size && isFlacHeader(head, flacOffset)) {
                        parseFlacLyrics(head, flacOffset)
                    } else {
                        null
                    }
                }
            }
            isFlacHeader(head, 0) -> parseFlacLyrics(head, 0)
            isMp4Header(head) -> parseMp4Lyrics(head, 0, head.size)
            isRiffWaveHeader(head) -> parseRiffId3Lyrics(head, bigEndian = false)
            isAiffHeader(head) -> parseRiffId3Lyrics(head, bigEndian = true)
            else -> null
        }
    }

    private fun isId3Header(bytes: ByteArray, offset: Int): Boolean =
        offset + 3 <= bytes.size &&
            bytes[offset] == 'I'.code.toByte() &&
            bytes[offset + 1] == 'D'.code.toByte() &&
            bytes[offset + 2] == '3'.code.toByte()

    private fun isFlacHeader(bytes: ByteArray, offset: Int): Boolean =
        offset + 4 <= bytes.size &&
            bytes[offset] == 'f'.code.toByte() &&
            bytes[offset + 1] == 'L'.code.toByte() &&
            bytes[offset + 2] == 'a'.code.toByte() &&
            bytes[offset + 3] == 'C'.code.toByte()

    private fun isMp4Header(bytes: ByteArray): Boolean =
        bytes.size >= 8 && String(bytes, 4, 4, StandardCharsets.US_ASCII) == "ftyp"

    private fun isRiffWaveHeader(bytes: ByteArray): Boolean =
        bytes.size >= 12 &&
            String(bytes, 0, 4, StandardCharsets.US_ASCII) == "RIFF" &&
            String(bytes, 8, 4, StandardCharsets.US_ASCII) == "WAVE"

    private fun isAiffHeader(bytes: ByteArray): Boolean {
        if (bytes.size < 12) return false
        val formType = String(bytes, 8, 4, StandardCharsets.US_ASCII)
        return String(bytes, 0, 4, StandardCharsets.US_ASCII) == "FORM" &&
            (formType == "AIFF" || formType == "AIFC")
    }

    private fun id3TagSize(bytes: ByteArray, offset: Int): Int {
        if (offset + 10 > bytes.size) return 0
        return readSynchsafeInt(bytes, offset + 6)
    }

    /**
     * USLT (preferred) / SYLT lyrics from an ID3v2.2–v2.4 tag starting at [offset].
     * SYLT with millisecond timestamps is converted to LRC lines; frame-based SYLT
     * degrades to plain lines. Returns null when neither frame holds text.
     */
    fun parseId3Lyrics(bytes: ByteArray, offset: Int = 0): String? {
        if (!isId3Header(bytes, offset) || offset + 10 > bytes.size) return null
        val majorVersion = bytes[offset + 3].toInt() and 0xFF
        if (majorVersion !in 2..4) return null
        val flags = bytes[offset + 5].toInt() and 0xFF
        val tagEnd = minOf(bytes.size, offset + 10 + id3TagSize(bytes, offset))
        var pos = offset + 10
        if ((flags and 0x40) != 0 && majorVersion >= 3 && pos + 4 <= tagEnd) {
            val extSize = if (majorVersion == 4) readSynchsafeInt(bytes, pos) else readBigEndianInt(bytes, pos) + 4
            if (extSize in 4..(tagEnd - pos)) pos += extSize
        }

        var uslt: String? = null
        var sylt: String? = null
        val frameHeaderLen = if (majorVersion == 2) 6 else 10
        while (pos + frameHeaderLen <= tagEnd) {
            if (bytes[pos].toInt() == 0) break // padding
            val frameId: String
            val frameSize: Int
            if (majorVersion == 2) {
                frameId = String(bytes, pos, 3, StandardCharsets.ISO_8859_1)
                frameSize = ((bytes[pos + 3].toInt() and 0xFF) shl 16) or
                    ((bytes[pos + 4].toInt() and 0xFF) shl 8) or
                    (bytes[pos + 5].toInt() and 0xFF)
            } else {
                frameId = String(bytes, pos, 4, StandardCharsets.ISO_8859_1)
                frameSize = if (majorVersion == 4) {
                    readSynchsafeInt(bytes, pos + 4)
                } else {
                    readBigEndianInt(bytes, pos + 4)
                }
            }
            pos += frameHeaderLen
            if (frameSize <= 0 || pos + frameSize > tagEnd) break
            when (frameId) {
                "USLT", "ULT" -> if (uslt == null) uslt = decodeUsltFrame(bytes, pos, frameSize)
                "SYLT", "SLT" -> if (sylt == null) sylt = decodeSyltFrame(bytes, pos, frameSize)
            }
            if (uslt != null) return cleanLyricsText(uslt)
            pos += frameSize
        }
        return cleanLyricsText(sylt)
    }

    private fun decodeUsltFrame(buf: ByteArray, offset: Int, length: Int): String? {
        // encoding(1) + language(3) + descriptor(null-terminated) + text
        if (length < 5) return null
        val encoding = buf[offset].toInt() and 0xFF
        val descStart = offset + 4
        val textStart = skipId3Descriptor(buf, descStart, offset + length, encoding) ?: return null
        if (textStart >= offset + length) return null
        return decodeId3TextBytes(encoding, buf, textStart, offset + length - textStart)
    }

    private fun decodeSyltFrame(buf: ByteArray, offset: Int, length: Int): String? {
        // encoding(1) + language(3) + timestampFormat(1) + contentType(1)
        // + descriptor(null-terminated) + (text null-terminated + timestamp uint32)*
        if (length < 7) return null
        val encoding = buf[offset].toInt() and 0xFF
        val timestampFormat = buf[offset + 4].toInt() and 0xFF
        val end = offset + length
        var pos = skipId3Descriptor(buf, offset + 6, end, encoding) ?: return null
        val lines = StringBuilder()
        var entries = 0
        while (pos < end && entries < 10000) {
            val textEnd = findId3Terminator(buf, pos, end, encoding) ?: break
            val text = decodeId3TextBytes(encoding, buf, pos, textEnd - pos).trim()
            val termLen = if (encoding == 1 || encoding == 2) 2 else 1
            val tsPos = textEnd + termLen
            if (tsPos + 4 > end) break
            val timestamp = readBigEndianInt(buf, tsPos).toLong() and 0xFFFFFFFFL
            if (text.isNotEmpty()) {
                if (lines.isNotEmpty()) lines.append('\n')
                if (timestampFormat == 2) {
                    // milliseconds -> LRC [mm:ss.mmm]
                    val mm = timestamp / 60000L
                    val ss = (timestamp % 60000L) / 1000L
                    val ms = timestamp % 1000L
                    lines.append('[')
                        .append(mm.toString().padStart(2, '0')).append(':')
                        .append(ss.toString().padStart(2, '0')).append('.')
                        .append(ms.toString().padStart(3, '0')).append(']')
                }
                lines.append(text)
                entries += 1
            }
            pos = tsPos + 4
        }
        return lines.toString().ifEmpty { null }
    }

    /** Index just past a null-terminated ID3 descriptor, or null if unterminated. */
    private fun skipId3Descriptor(buf: ByteArray, start: Int, end: Int, encoding: Int): Int? {
        val term = findId3Terminator(buf, start, end, encoding) ?: return null
        return term + if (encoding == 1 || encoding == 2) 2 else 1
    }

    private fun findId3Terminator(buf: ByteArray, start: Int, end: Int, encoding: Int): Int? {
        if (encoding == 1 || encoding == 2) {
            var i = start
            while (i + 1 < end) {
                if (buf[i].toInt() == 0 && buf[i + 1].toInt() == 0) return i
                i += 2
            }
            return null
        }
        for (i in start until end) {
            if (buf[i].toInt() == 0) return i
        }
        return null
    }

    private fun decodeId3TextBytes(encoding: Int, buf: ByteArray, offset: Int, length: Int): String {
        if (length <= 0) return ""
        val raw = when (encoding) {
            0 -> repairMojibake(String(buf, offset, length, StandardCharsets.ISO_8859_1))
            1 -> runCatching { String(buf, offset, length, StandardCharsets.UTF_16) }.getOrDefault("")
            2 -> runCatching { String(buf, offset, length, StandardCharsets.UTF_16BE) }.getOrDefault("")
            3 -> String(buf, offset, length, StandardCharsets.UTF_8)
            else -> repairMojibake(String(buf, offset, length, StandardCharsets.ISO_8859_1))
        }
        return raw.replace("\u0000", "")
    }

    /** FLAC Vorbis LYRICS / UNSYNCEDLYRICS from bytes starting at the fLaC marker. */
    fun parseFlacLyrics(bytes: ByteArray, offset: Int = 0): String? {
        if (!isFlacHeader(bytes, offset)) return null
        var pos = offset + 4
        var blocksRead = 0
        while (blocksRead < 32 && pos + 4 <= bytes.size) {
            blocksRead += 1
            val isLast = (bytes[pos].toInt() and 0x80) != 0
            val blockType = bytes[pos].toInt() and 0x7F
            val length = ((bytes[pos + 1].toInt() and 0xFF) shl 16) or
                ((bytes[pos + 2].toInt() and 0xFF) shl 8) or
                (bytes[pos + 3].toInt() and 0xFF)
            pos += 4
            if (length < 0 || pos + length > bytes.size) return null
            if (blockType == 4) {
                return lyricsFromVorbisEntries(parseVorbisCommentEntries(bytes.copyOfRange(pos, pos + length)))
            }
            pos += length
            if (isLast) break
        }
        return null
    }

    private fun extractFlacLyricsRandomAccess(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
    ): String? {
        var pos = 4L
        var blocksRead = 0
        while (blocksRead < 32 && pos + 4 <= fileSize) {
            blocksRead += 1
            val hdr = readAt(pos, 4) ?: return null
            if (hdr.size < 4) return null
            val isLast = (hdr[0].toInt() and 0x80) != 0
            val blockType = hdr[0].toInt() and 0x7F
            val length = ((hdr[1].toInt() and 0xFF) shl 16) or
                ((hdr[2].toInt() and 0xFF) shl 8) or
                (hdr[3].toInt() and 0xFF)
            pos += 4
            if (blockType == 4) {
                if (length !in 8..(4 * 1024 * 1024)) return null
                val payload = readAt(pos, length) ?: return null
                return lyricsFromVorbisEntries(parseVorbisCommentEntries(payload))
            }
            pos += length.toLong()
            if (isLast) break
        }
        return null
    }

    private fun lyricsFromVorbisEntries(entries: List<Pair<String, String>>): String? {
        for ((key, value) in entries) {
            if (key == "LYRICS" || key == "UNSYNCEDLYRICS" || key == "UNSYNCED LYRICS") {
                cleanLyricsText(repairMojibake(value))?.let { return it }
            }
        }
        return null
    }

    /**
     * MP4/M4A ©lyr lyrics: walks moov/udta/meta/ilst atoms within [start, end).
     * [bytes] may be a whole file head or a lone moov atom read from the tail.
     */
    fun parseMp4Lyrics(bytes: ByteArray, start: Int = 0, end: Int = bytes.size): String? {
        return findMp4LyricsAtom(bytes, start, end, depth = 0)
    }

    private fun findMp4LyricsAtom(bytes: ByteArray, start: Int, end: Int, depth: Int): String? {
        if (depth > 6) return null
        var pos = start
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            var headerLen = 8
            val atomSize: Long = when (size32) {
                0L -> (end - pos).toLong()
                1L -> {
                    if (pos + 16 > end) return null
                    headerLen = 16
                    readBigEndianLong(bytes, pos + 8)
                }
                else -> size32
            }
            if (atomSize < headerLen) return null
            val atomEnd = minOf(end.toLong(), pos + atomSize).toInt()
            val bodyStart = pos + headerLen
            when (type) {
                "moov", "udta", "ilst" ->
                    findMp4LyricsAtom(bytes, bodyStart, atomEnd, depth + 1)?.let { return it }
                "meta" -> {
                    // meta carries 4 bytes of version/flags before its child atoms.
                    if (bodyStart + 4 <= atomEnd) {
                        findMp4LyricsAtom(bytes, bodyStart + 4, atomEnd, depth + 1)?.let { return it }
                    }
                }
                "\u00A9lyr" -> return decodeMp4LyricsItem(bytes, bodyStart, atomEnd)
            }
            if (pos + atomSize <= pos) return null
            pos = (pos + atomSize).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            if (atomSize >= (end - start).toLong()) break
        }
        return null
    }

    private fun decodeMp4LyricsItem(bytes: ByteArray, start: Int, end: Int): String? {
        // ©lyr contains a 'data' atom: size + 'data' + type indicator(4) + locale(4) + text.
        var pos = start
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            if (size32 < 8L) return null
            val atomEnd = minOf(end.toLong(), pos + size32).toInt()
            if (type == "data") {
                val textStart = pos + 16
                if (textStart >= atomEnd) return null
                val dataType = if (pos + 12 <= end) readBigEndianInt(bytes, pos + 8) else 1
                val text = if (dataType == 2) {
                    runCatching {
                        String(bytes, textStart, atomEnd - textStart, StandardCharsets.UTF_16BE)
                    }.getOrDefault("")
                } else {
                    String(bytes, textStart, atomEnd - textStart, StandardCharsets.UTF_8)
                }
                return cleanLyricsText(text.replace("\u0000", ""))
            }
            pos = (pos + size32).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return null
    }

    private fun extractMp4LyricsRandomAccess(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
    ): String? {
        var pos = 0L
        var atomsSeen = 0
        while (pos + 8 <= fileSize && atomsSeen < 64) {
            atomsSeen += 1
            val hdr = readAt(pos, 16) ?: return null
            if (hdr.size < 8) return null
            val size32 = readBigEndianInt(hdr, 0).toLong() and 0xFFFFFFFFL
            val type = String(hdr, 4, 4, StandardCharsets.US_ASCII)
            val atomSize: Long = when (size32) {
                0L -> fileSize - pos
                1L -> if (hdr.size >= 16) readBigEndianLong(hdr, 8) else return null
                else -> size32
            }
            if (atomSize < 8L) return null
            if (type == "moov") {
                if (atomSize > LYRICS_TAG_CAP_BYTES) return null // huge moov: give up, don't OOM
                val moov = readAt(pos, atomSize.toInt()) ?: return null
                return parseMp4Lyrics(moov, 0, moov.size)
            }
            pos += atomSize
        }
        return null
    }

    // ---------------------------------------------------------------------
    // MP4/M4A codec + purchase + Dolby probe (pure / JVM-testable)
    //
    // One moov walk answers: stsd sample entry codec (alac / mp4a / ec-3 /
    // ac-3), ALAC cookie bit depth + sample rate (the stsd rate field
    // truncates above 65 535 Hz), ilst iTunes purchase atoms, explicit ADM
    // marker names, and dec3 JOC Atmos evidence. Plain E-AC-3 surround is
    // never upgraded to Atmos, and purchase atoms never imply ADM.
    // ---------------------------------------------------------------------

    private val ITUNES_PURCHASE_ATOMS = setOf("cnID", "atID", "plID", "sfID", "apID", "akID", "purd")

    /** Probe from an in-memory copy of (the head of) an MP4 file. */
    fun probeMp4Audio(bytes: ByteArray): Mp4AudioProbe =
        probeMp4Audio(bytes.size.toLong()) { offset, length ->
            if (offset < 0L || offset >= bytes.size || length <= 0) {
                null
            } else {
                val end = minOf(bytes.size.toLong(), offset + length).toInt()
                bytes.copyOfRange(offset.toInt(), end)
            }
        }

    /** Probe via random access, reading only the moov box (capped). */
    fun probeMp4Audio(fileSize: Long, readAt: (offset: Long, length: Int) -> ByteArray?): Mp4AudioProbe {
        if (fileSize <= 0L) return Mp4AudioProbe()
        return runCatching {
            var pos = 0L
            var atomsSeen = 0
            while (pos + 8 <= fileSize && atomsSeen < 64) {
                atomsSeen += 1
                val hdr = readAt(pos, 16) ?: return Mp4AudioProbe()
                if (hdr.size < 8) return Mp4AudioProbe()
                val size32 = readBigEndianInt(hdr, 0).toLong() and 0xFFFFFFFFL
                val type = String(hdr, 4, 4, StandardCharsets.US_ASCII)
                val atomSize: Long = when (size32) {
                    0L -> fileSize - pos
                    1L -> if (hdr.size >= 16) readBigEndianLong(hdr, 8) else return Mp4AudioProbe()
                    else -> size32
                }
                if (atomSize < 8L) return Mp4AudioProbe()
                if (type == "moov") {
                    if (atomSize > LYRICS_TAG_CAP_BYTES) return Mp4AudioProbe()
                    val moov = readAt(pos, atomSize.toInt()) ?: return Mp4AudioProbe()
                    return scanMoovForMp4Probe(moov, 0, moov.size, depth = 0)
                }
                pos += atomSize
            }
            Mp4AudioProbe()
        }.getOrDefault(Mp4AudioProbe())
    }

    private fun scanMoovForMp4Probe(bytes: ByteArray, start: Int, end: Int, depth: Int): Mp4AudioProbe {
        if (depth > 8) return Mp4AudioProbe()
        var probe = Mp4AudioProbe()
        var pos = start
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            var headerLen = 8
            val atomSize: Long = when (size32) {
                0L -> (end - pos).toLong()
                1L -> {
                    if (pos + 16 > end) return probe
                    headerLen = 16
                    readBigEndianLong(bytes, pos + 8)
                }
                else -> size32
            }
            if (atomSize < headerLen) return probe
            val atomEnd = minOf(end.toLong(), pos + atomSize).toInt()
            val bodyStart = pos + headerLen
            val found = when (type) {
                "moov", "trak", "mdia", "minf", "stbl", "udta" ->
                    scanMoovForMp4Probe(bytes, bodyStart, atomEnd, depth + 1)
                "meta" ->
                    if (bodyStart + 4 <= atomEnd) {
                        scanMoovForMp4Probe(bytes, bodyStart + 4, atomEnd, depth + 1)
                    } else {
                        Mp4AudioProbe()
                    }
                // stsd: version/flags + entry count before the entries.
                "stsd" ->
                    if (bodyStart + 8 <= atomEnd) {
                        scanMoovForMp4Probe(bytes, bodyStart + 8, atomEnd, depth + 1)
                    } else {
                        Mp4AudioProbe()
                    }
                "alac", "mp4a", "ec-3", "ac-3" -> parseMp4SampleEntry(bytes, type, bodyStart, atomEnd)
                "ilst" -> scanIlstForItunesMarkers(bytes, bodyStart, atomEnd)
                else -> Mp4AudioProbe()
            }
            probe = mergeMp4Probe(probe, found)
            if (pos + atomSize <= pos) return probe
            pos = (pos + atomSize).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            if (atomSize >= (end - start).toLong()) break
        }
        return probe
    }

    private fun mergeMp4Probe(a: Mp4AudioProbe, b: Mp4AudioProbe): Mp4AudioProbe = Mp4AudioProbe(
        codec = a.codec ?: b.codec,
        bitDepth = if (a.bitDepth > 0) a.bitDepth else b.bitDepth,
        sampleRate = if (a.sampleRate > 0) a.sampleRate else b.sampleRate,
        isItunesPurchase = a.isItunesPurchase || b.isItunesPurchase,
        isAppleDigitalMaster = a.isAppleDigitalMaster || b.isAppleDigitalMaster,
        isDolbyAtmos = a.isDolbyAtmos || b.isDolbyAtmos,
        dolbyAtmosSpec = a.dolbyAtmosSpec ?: b.dolbyAtmosSpec,
    )

    /** ALAC bit depths that actually occur in files; anything else is a misparse. */
    private val VALID_ALAC_BIT_DEPTHS = setOf(16, 20, 24, 32)

    private fun parseMp4SampleEntry(bytes: ByteArray, type: String, bodyStart: Int, atomEnd: Int): Mp4AudioProbe {
        // AudioSampleEntry fixed part: reserved6 dataRef2 version2 revision2
        // vendor4 channels2 sampleSize2 compression2 packetSize2 rate4 (16.16).
        if (bodyStart + 28 > atomEnd) return Mp4AudioProbe()
        val version = ((bytes[bodyStart + 8].toInt() and 0xFF) shl 8) or
            (bytes[bodyStart + 9].toInt() and 0xFF)
        val sampleSize = ((bytes[bodyStart + 18].toInt() and 0xFF) shl 8) or
            (bytes[bodyStart + 19].toInt() and 0xFF)
        val rateFixed = readBigEndianInt(bytes, bodyStart + 24).toLong() and 0xFFFFFFFFL
        var sampleRate = (rateFixed shr 16).toInt()
        var bitDepth = 0
        var isAtmos = false
        var dolbySpec: String? = null
        val codec = when (type) {
            "alac" -> "ALAC"
            "mp4a" -> "AAC"
            "ec-3" -> "E-AC-3"
            else -> "AC-3"
        }
        // The stsd sampleSize is only a fallback: encoders routinely write
        // 16 there for 24-bit ALAC. The 'alac' cookie below is authoritative
        // and overrides it whenever present.
        if (type == "alac" && sampleSize in VALID_ALAC_BIT_DEPTHS) bitDepth = sampleSize
        // QuickTime sound description extensions sit between the fixed part
        // and the child boxes: version 1 adds 16 bytes, version 2 adds 36
        // (and pins sampleSize to 16, carrying the real bitsPerChannel in
        // the extension). Skipping them is required to reach the cookie.
        var pos = bodyStart + 28
        when (version) {
            1 -> pos += 16
            2 -> {
                // v2 extension: sizeOfStructOnly4 sampleRate8(f64)
                // numChannels4 always7F0000004 bitsPerChannel4 flags4 …
                if (type == "alac" && pos + 28 <= atomEnd) {
                    val bitsPerChannel = readBigEndianInt(bytes, pos + 24)
                    if (bitsPerChannel in VALID_ALAC_BIT_DEPTHS) bitDepth = bitsPerChannel
                }
                pos += 36
            }
        }
        while (pos + 8 <= atomEnd) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val childType = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            if (size32 < 8L) break
            val childEnd = minOf(atomEnd.toLong(), pos + size32).toInt()
            val payloadStart = pos + 8
            when (childType) {
                "alac" -> {
                    val cookie = parseAlacCookie(bytes, payloadStart, childEnd)
                    if (cookie != null) {
                        if (cookie.first in VALID_ALAC_BIT_DEPTHS) bitDepth = cookie.first
                        if (cookie.second in 1_000..768_000) sampleRate = cookie.second
                    }
                }
                // QuickTime wraps codec config boxes in a 'wave' container.
                "wave" -> {
                    val nested = parseMp4SampleEntryChildren(bytes, payloadStart, childEnd)
                    if (nested.first in VALID_ALAC_BIT_DEPTHS) bitDepth = nested.first
                    if (nested.second in 1_000..768_000) sampleRate = nested.second
                }
                "dec3" -> {
                    val dec3 = parseDec3(bytes, payloadStart, childEnd)
                    if (dec3 != null) {
                        isAtmos = dec3.second != null
                        dolbySpec = if (isAtmos) "E-AC-3 JOC · ${dec3.first}" else "E-AC-3 · ${dec3.first}"
                    }
                }
                "dac3" -> {
                    val layout = parseDac3Layout(bytes, payloadStart, childEnd)
                    if (layout != null) dolbySpec = "AC-3 · $layout"
                }
            }
            pos = (pos + size32).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return Mp4AudioProbe(
            codec = codec,
            bitDepth = bitDepth,
            sampleRate = sampleRate,
            isDolbyAtmos = isAtmos,
            dolbyAtmosSpec = dolbySpec,
        )
    }

    /** Scans child boxes (e.g. inside 'wave') for an 'alac' cookie. */
    private fun parseMp4SampleEntryChildren(
        bytes: ByteArray,
        start: Int,
        end: Int,
    ): Pair<Int, Int> {
        var pos = start
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            if (size32 < 8L) break
            val childType = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            val childEnd = minOf(end.toLong(), pos + size32).toInt()
            if (childType == "alac") {
                parseAlacCookie(bytes, pos + 8, childEnd)?.let { return it }
            }
            pos = (pos + size32).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return 0 to 0
    }

    /**
     * ALACSpecificConfig cookie → (bitDepth, sampleRate), or null.
     * Two layouts occur in the wild: the ISO FullBox form (version/flags
     * u32 = 0, then the 24-byte config) and a bare 24-byte config written
     * by some encoders. The config starts with frameLength (typically
     * 4096, never 0), which disambiguates the two.
     * Config: frameLength4 compatibleVersion1 bitDepth1 pb1 mb1 kb1
     * channels1 maxRun2 maxFrameBytes4 avgBitRate4 sampleRate4.
     */
    private fun parseAlacCookie(bytes: ByteArray, start: Int, end: Int): Pair<Int, Int>? {
        val available = end - start
        if (available < 24) return null
        val configStart = when {
            available >= 28 && readBigEndianInt(bytes, start) == 0 -> start + 4
            readBigEndianInt(bytes, start) != 0 -> start
            else -> return null
        }
        if (configStart + 24 > end) return null
        val bitDepth = bytes[configStart + 5].toInt() and 0xFF
        val sampleRate = readBigEndianInt(bytes, configStart + 20)
        return bitDepth to sampleRate
    }

    /** Returns (layout, jocComplexityIndex?) for an EC3SpecificBox payload. */
    private fun parseDec3(bytes: ByteArray, start: Int, end: Int): Pair<String, Int?>? {
        val reader = Mp4BitReader(bytes, start, end)
        reader.bits(13) ?: return null // data_rate
        val numIndSub = (reader.bits(3) ?: return null) + 1
        var layout = ""
        for (sub in 0 until numIndSub) {
            reader.bits(2) ?: return null // fscod
            reader.bits(5) ?: return null // bsid
            reader.bits(1) ?: return null // reserved
            reader.bits(1) ?: return null // asvc
            reader.bits(3) ?: return null // bsmod
            val acmod = reader.bits(3) ?: return null
            val lfeon = (reader.bits(1) ?: return null) == 1
            reader.bits(3) ?: return null // reserved
            val numDepSub = reader.bits(4) ?: return null
            if (numDepSub > 0) reader.bits(9) ?: return null // chan_loc
            if (sub == 0) layout = layoutLabel(acmodChannels(acmod), lfeon)
        }
        // TS 103 420 JOC extension: byte-aligned flag byte (LSB) + index 1..16.
        val extStart = start + (reader.bitPos + 7) / 8
        val joc = if (extStart + 1 < end &&
            (bytes[extStart].toInt() and 1) == 1 &&
            (bytes[extStart + 1].toInt() and 0xFF) in 1..16
        ) {
            bytes[extStart + 1].toInt() and 0xFF
        } else {
            null
        }
        return layout to joc
    }

    private fun parseDac3Layout(bytes: ByteArray, start: Int, end: Int): String? {
        val reader = Mp4BitReader(bytes, start, end)
        reader.bits(2) ?: return null // fscod
        reader.bits(5) ?: return null // bsid
        reader.bits(3) ?: return null // bsmod
        val acmod = reader.bits(3) ?: return null
        val lfeon = (reader.bits(1) ?: return null) == 1
        return layoutLabel(acmodChannels(acmod), lfeon)
    }

    private fun acmodChannels(acmod: Int): Int = when (acmod) {
        0 -> 2
        1 -> 1
        2 -> 2
        3 -> 3
        4 -> 3
        5 -> 4
        6 -> 4
        else -> 5
    }

    private fun layoutLabel(fullRange: Int, lfe: Boolean): String =
        if (lfe) "$fullRange.1" else "$fullRange.0"

    private class Mp4BitReader(
        private val bytes: ByteArray,
        private val start: Int,
        private val end: Int,
    ) {
        var bitPos: Int = 0
            private set

        fun bits(count: Int): Int? {
            var value = 0
            repeat(count) {
                val byteIndex = start + bitPos / 8
                if (byteIndex >= end || byteIndex >= bytes.size) return null
                val bit = (bytes[byteIndex].toInt() shr (7 - bitPos % 8)) and 1
                value = (value shl 1) or bit
                bitPos += 1
            }
            return value
        }
    }

    private fun scanIlstForItunesMarkers(bytes: ByteArray, start: Int, end: Int): Mp4AudioProbe {
        var purchase = false
        var adm = false
        var pos = start
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            if (size32 < 8L) break
            val atomEnd = minOf(end.toLong(), pos + size32).toInt()
            when {
                // Type-only match: apID/ownr values are never read out.
                type in ITUNES_PURCHASE_ATOMS -> purchase = true
                type == "----" -> {
                    // Freeform name/value only; iTunSMPB etc. prove nothing.
                    // ADM requires an explicit marker phrase in the name or
                    // the data value — purchase atoms alone never imply ADM,
                    // and no public file-side atom distinguishes a plain
                    // iTunes purchase from an Apple Digital Master purchase.
                    var sub = pos + 8
                    var markerText = ""
                    while (sub + 8 <= atomEnd) {
                        val subSize = readBigEndianInt(bytes, sub).toLong() and 0xFFFFFFFFL
                        val subType = String(bytes, sub + 4, 4, StandardCharsets.ISO_8859_1)
                        if (subSize < 8L) break
                        val subEnd = minOf(atomEnd.toLong(), sub + subSize).toInt()
                        if ((subType == "name" || subType == "data") && sub + 16 <= subEnd) {
                            markerText += " " + String(
                                bytes, sub + 16, subEnd - (sub + 16), StandardCharsets.UTF_8,
                            ).lowercase()
                        }
                        sub = (sub + subSize).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                    }
                    if (containsAdmMarker(markerText)) adm = true
                }
                // \u00A9too encoder text carrying an explicit ADM phrase.
                type == "\u00A9too" -> {
                    val encoderText = readIlstDataText(bytes, pos + 8, atomEnd)
                    if (containsAdmMarker(encoderText)) adm = true
                }
            }
            pos = (pos + size32).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            if (size32 >= (end - start).toLong()) break
        }
        return Mp4AudioProbe(isItunesPurchase = purchase, isAppleDigitalMaster = adm)
    }

    /** Explicit Apple Digital Master marker phrases only (squashed compare). */
    private fun containsAdmMarker(text: String): Boolean {
        val squashed = text.lowercase().filter { it.isLetterOrDigit() }
        return squashed.contains("appledigitalmaster") ||
            squashed.contains("masteredforitunes") ||
            squashed.contains("ismasteredforitunes")
    }

    /** Text of the first 'data' sub-atom inside an ilst item, or "". */
    private fun readIlstDataText(bytes: ByteArray, start: Int, end: Int): String {
        var sub = start
        while (sub + 8 <= end) {
            val subSize = readBigEndianInt(bytes, sub).toLong() and 0xFFFFFFFFL
            val subType = String(bytes, sub + 4, 4, StandardCharsets.ISO_8859_1)
            if (subSize < 8L) break
            val subEnd = minOf(end.toLong(), sub + subSize).toInt()
            if (subType == "data" && sub + 16 <= subEnd) {
                return String(bytes, sub + 16, subEnd - (sub + 16), StandardCharsets.UTF_8)
            }
            sub = (sub + subSize).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return ""
    }

    /** WAV (RIFF, little-endian sizes) / AIFF (FORM, big-endian sizes) 'id3 ' chunk. */
    private fun parseRiffId3Lyrics(bytes: ByteArray, bigEndian: Boolean): String? {
        var pos = 12
        var chunksSeen = 0
        while (pos + 8 <= bytes.size && chunksSeen < 128) {
            chunksSeen += 1
            val chunkId = String(bytes, pos, 4, StandardCharsets.US_ASCII)
            val chunkSize = if (bigEndian) {
                readBigEndianInt(bytes, pos + 4).toLong() and 0xFFFFFFFFL
            } else {
                readLittleEndianInt(bytes, pos + 4).toLong() and 0xFFFFFFFFL
            }
            val bodyStart = pos + 8
            if (chunkId.equals("id3 ", ignoreCase = true) || chunkId == "ID3 ") {
                val avail = minOf(chunkSize, (bytes.size - bodyStart).toLong()).toInt()
                if (avail > 10) return parseId3Lyrics(bytes.copyOfRange(bodyStart, bodyStart + avail), 0)
                return null
            }
            val padded = chunkSize + (chunkSize and 1L)
            if (padded <= 0L || bodyStart + padded > bytes.size) return null
            pos = (bodyStart + padded).toInt()
        }
        return null
    }

    private fun extractChunkedId3Lyrics(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
        bigEndian: Boolean,
    ): String? {
        var pos = 12L
        var chunksSeen = 0
        while (pos + 8 <= fileSize && chunksSeen < 128) {
            chunksSeen += 1
            val hdr = readAt(pos, 8) ?: return null
            if (hdr.size < 8) return null
            val chunkId = String(hdr, 0, 4, StandardCharsets.US_ASCII)
            val chunkSize = if (bigEndian) {
                readBigEndianInt(hdr, 4).toLong() and 0xFFFFFFFFL
            } else {
                readLittleEndianInt(hdr, 4).toLong() and 0xFFFFFFFFL
            }
            val bodyStart = pos + 8
            if (chunkId.equals("id3 ", ignoreCase = true) || chunkId == "ID3 ") {
                val want = minOf(chunkSize, LYRICS_TAG_CAP_BYTES.toLong()).toInt()
                if (want <= 10) return null
                val payload = readAt(bodyStart, want) ?: return null
                return parseId3Lyrics(payload, 0)
            }
            val padded = chunkSize + (chunkSize and 1L)
            if (padded <= 0L) return null
            pos = bodyStart + padded
        }
        return null
    }

    private fun cleanLyricsText(raw: String?): String? {
        val clean = raw?.replace("\uFEFF", "")?.replace("\r\n", "\n")?.replace('\r', '\n')?.trim().orEmpty()
        if (clean.isEmpty()) return null
        return if (clean.length > LYRICS_TEXT_CAP_CHARS) clean.substring(0, LYRICS_TEXT_CAP_CHARS) else clean
    }

    /**
     * Decodes a sidecar .lrc file: BOM-aware, strict UTF-8 first, then GB18030 vs Big5
     * scored by replacement/private-use characters (Big5 is common in Taiwan libraries
     * and GB18030 strict decoding would otherwise swallow it as mojibake).
     */
    fun decodeLyricsBytes(bytes: ByteArray): String? {
        if (bytes.isEmpty()) return null
        val capped = if (bytes.size > 2 * 1024 * 1024) bytes.copyOf(2 * 1024 * 1024) else bytes
        if (capped.size >= 3 &&
            capped[0] == 0xEF.toByte() && capped[1] == 0xBB.toByte() && capped[2] == 0xBF.toByte()
        ) {
            return cleanLyricsText(String(capped, 3, capped.size - 3, StandardCharsets.UTF_8))
        }
        if (capped.size >= 2 && capped[0] == 0xFF.toByte() && capped[1] == 0xFE.toByte()) {
            return cleanLyricsText(String(capped, StandardCharsets.UTF_16LE))
        }
        if (capped.size >= 2 && capped[0] == 0xFE.toByte() && capped[1] == 0xFF.toByte()) {
            return cleanLyricsText(String(capped, StandardCharsets.UTF_16BE))
        }
        decodeStrict(capped, StandardCharsets.UTF_8)?.let { return cleanLyricsText(it) }

        val gb = runCatching { String(capped, GB18030) }.getOrNull()
        val big5 = runCatching { String(capped, Charset.forName("Big5")) }.getOrNull()
        val best = when {
            gb == null -> big5
            big5 == null -> gb
            else -> if (mojibakeScore(big5) < mojibakeScore(gb)) big5 else gb
        }
        return cleanLyricsText(best)
    }

    private fun decodeStrict(bytes: ByteArray, charset: Charset): String? = runCatching {
        charset.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
            .decode(java.nio.ByteBuffer.wrap(bytes))
            .toString()
    }.getOrNull()

    private fun mojibakeScore(text: String): Int {
        var score = 0
        for (ch in text) {
            when {
                ch == '\uFFFD' -> score += 10
                ch.code in 0xE000..0xF8FF -> score += 3 // private use: typical Big5-as-GB artifact
                ch.code in 0x3040..0x30FF -> score += 5 // kana: Big5 bytes misread as GB18030 often yield kana
                ch.code < 0x20 && ch != '\n' && ch != '\r' && ch != '\t' -> score += 5
            }
        }
        return score
    }

    private fun readBigEndianLong(buf: ByteArray, offset: Int): Long {
        var v = 0L
        for (i in 0 until 8) {
            v = (v shl 8) or (buf[offset + i].toLong() and 0xFFL)
        }
        return v
    }

    // ---------------------------------------------------------------------
    // Embedded cover extraction (pure / JVM-testable)
    //
    // Fallback for when MediaMetadataRetriever.embeddedPicture comes back
    // empty even though the file carries art (seen on real devices with
    // ALAC/M4A covr and some FLAC/MP3 taggings). Parses the picture
    // directly: MP4 moov/udta/meta/ilst/covr/data, FLAC PICTURE block
    // (plus Vorbis METADATA_BLOCK_PICTURE), ID3v2 APIC / v2.2 PIC.
    // All reads are capped and random-access, so moov-after-mdat and
    // picture blocks behind large metadata are found without reading the
    // whole file. Containers this parser does not handle (OGG, WAV, ...)
    // report NotPresent: MediaMetadataRetriever + loadThumbnail remain
    // the authority for those, exactly as before this fallback existed.
    // ---------------------------------------------------------------------

    // ---------------------------------------------------------------------
    // Local file spec probe (pure / JVM-testable)
    //
    // The scan must hand the frontend the file's true spec before
    // playback: actual codec, bit depth and sample rate. MP4/M4A is
    // covered by probeMp4Audio above; this covers the header-cheap
    // formats from the first bytes of the file. Anything not provable
    // from the header stays 0/null.
    // ---------------------------------------------------------------------

    /**
     * Probes [head] (first bytes of the file, 128 KB is plenty) for the
     * file spec. [formatHint] is the scanner's format label (FLAC, MP3…);
     * magic bytes win over the hint when they disagree.
     */
    fun probeAudioSpecHead(head: ByteArray, formatHint: String): LocalAudioSpec {
        if (head.size < 16) return LocalAudioSpec()
        return runCatching {
            when {
                head.startsWithAscii("fLaC") -> probeFlacSpec(head)
                head.startsWithAscii("RIFF") && head.asciiAt(8, 4) == "WAVE" ->
                    probeWavSpec(head)
                head.startsWithAscii("FORM") &&
                    (head.asciiAt(8, 4) == "AIFF" || head.asciiAt(8, 4) == "AIFC") ->
                    probeAiffSpec(head)
                head.startsWithAscii("OggS") -> probeOggSpec(head)
                formatHint == "MP3" || head.startsWithAscii("ID3") -> probeMp3Spec(head)
                else -> LocalAudioSpec()
            }
        }.getOrDefault(LocalAudioSpec())
    }

    private fun ByteArray.startsWithAscii(prefix: String): Boolean =
        size >= prefix.length && asciiAt(0, prefix.length) == prefix

    private fun ByteArray.asciiAt(offset: Int, length: Int): String =
        if (offset + length <= size) {
            String(this, offset, length, StandardCharsets.ISO_8859_1)
        } else {
            ""
        }

    /** FLAC STREAMINFO: sampleRate 20 bits, channels-1 3, bps-1 5. */
    private fun probeFlacSpec(head: ByteArray): LocalAudioSpec {
        // "fLaC" + metadata block header (4) + STREAMINFO (34). The packed
        // rate/channels/bps field starts at STREAMINFO offset 10.
        if (head.size < 4 + 4 + 18) return LocalAudioSpec(codec = "FLAC")
        val blockType = head[4].toInt() and 0x7F
        if (blockType != 0) return LocalAudioSpec(codec = "FLAC")
        val p = 4 + 4 + 10
        val sampleRate = ((head[p].toInt() and 0xFF) shl 12) or
            ((head[p + 1].toInt() and 0xFF) shl 4) or
            ((head[p + 2].toInt() and 0xFF) shr 4)
        val bitDepth = (((head[p + 2].toInt() and 0x01) shl 4) or
            ((head[p + 3].toInt() and 0xFF) shr 4)) + 1
        return LocalAudioSpec(
            codec = "FLAC",
            bitDepth = if (bitDepth in 4..32) bitDepth else 0,
            sampleRate = if (sampleRate in 1_000..768_000) sampleRate else 0,
        )
    }

    /** WAV 'fmt ' chunk: channels, sampleRate, bitsPerSample. */
    private fun probeWavSpec(head: ByteArray): LocalAudioSpec {
        var pos = 12
        while (pos + 8 <= head.size) {
            val chunkId = head.asciiAt(pos, 4)
            val chunkSize = readLittleEndianInt(head, pos + 4).toLong() and 0xFFFFFFFFL
            val body = pos + 8
            if (chunkId == "fmt " && body + 16 <= head.size) {
                val sampleRate = readLittleEndianInt(head, body + 4)
                val bitDepth = ((head[body + 15].toInt() and 0xFF) shl 8) or
                    (head[body + 14].toInt() and 0xFF)
                return LocalAudioSpec(
                    codec = "WAV",
                    bitDepth = if (bitDepth in setOf(8, 16, 24, 32, 64)) bitDepth else 0,
                    sampleRate = if (sampleRate in 1_000..768_000) sampleRate else 0,
                )
            }
            if (chunkSize <= 0L) break
            pos = (body + chunkSize + (chunkSize and 1L)).toInt()
            if (pos <= body) break
        }
        return LocalAudioSpec(codec = "WAV")
    }

    /** AIFF COMM chunk: channels, frames, bitsPerSample, rate (80-bit float). */
    private fun probeAiffSpec(head: ByteArray): LocalAudioSpec {
        var pos = 12
        while (pos + 8 <= head.size) {
            val chunkId = head.asciiAt(pos, 4)
            val chunkSize = readBigEndianInt(head, pos + 4).toLong() and 0xFFFFFFFFL
            val body = pos + 8
            if (chunkId == "COMM" && body + 18 <= head.size) {
                val bitDepth = ((head[body + 6].toInt() and 0xFF) shl 8) or
                    (head[body + 7].toInt() and 0xFF)
                val sampleRate = parseExtendedFloat80(head, body + 8)
                return LocalAudioSpec(
                    codec = "AIFF",
                    bitDepth = if (bitDepth in setOf(8, 16, 24, 32, 64)) bitDepth else 0,
                    sampleRate = if (sampleRate in 1_000..768_000) sampleRate else 0,
                )
            }
            if (chunkSize <= 0L) break
            pos = (body + chunkSize + (chunkSize and 1L)).toInt()
            if (pos <= body) break
        }
        return LocalAudioSpec(codec = "AIFF")
    }

    /** IEEE 754 80-bit extended float (AIFF sample rate) → rounded Int. */
    private fun parseExtendedFloat80(bytes: ByteArray, offset: Int): Int {
        if (offset + 10 > bytes.size) return 0
        val exponent = (((bytes[offset].toInt() and 0x7F) shl 8) or
            (bytes[offset + 1].toInt() and 0xFF)) - 16383
        if (exponent < 0 || exponent > 30) return 0
        var mantissa = 0L
        for (i in 0 until 8) {
            mantissa = (mantissa shl 8) or (bytes[offset + 2 + i].toLong() and 0xFF)
        }
        // value = mantissa / 2^63 * 2^exponent
        val shift = 63 - exponent
        return if (shift in 0..63) (mantissa shr shift).toInt() else 0
    }

    /** Ogg Vorbis id header / OpusHead: codec + sample rate. */
    private fun probeOggSpec(head: ByteArray): LocalAudioSpec {
        val text = String(head, 0, minOf(head.size, 256), StandardCharsets.ISO_8859_1)
        val vorbisIdx = text.indexOf("\u0001vorbis")
        if (vorbisIdx >= 0) {
            // version4 channels1 sampleRate4 (little-endian)
            val p = vorbisIdx + 7 + 4 + 1
            if (p + 4 <= head.size) {
                val sampleRate = readLittleEndianInt(head, p)
                return LocalAudioSpec(
                    codec = "OGG",
                    sampleRate = if (sampleRate in 1_000..768_000) sampleRate else 0,
                )
            }
            return LocalAudioSpec(codec = "OGG")
        }
        if (text.contains("OpusHead")) {
            // Opus always decodes at 48 kHz; the header's input rate is
            // informational only, so report the real output rate.
            return LocalAudioSpec(codec = "OPUS", sampleRate = 48_000)
        }
        if (text.contains("fLaC") || text.contains("\u007F" + "FLAC")) {
            return LocalAudioSpec(codec = "FLAC")
        }
        return LocalAudioSpec(codec = "OGG")
    }

    /**
     * MP3: skip ID3v2, then read the first MPEG audio frame header for
     * sample rate and bitrate. Xing/Info VBR headers still carry a valid
     * first-frame header; the scanner's size/duration average is the
     * fallback when this finds nothing.
     */
    private fun probeMp3Spec(head: ByteArray): LocalAudioSpec {
        var pos = 0
        if (head.startsWithAscii("ID3") && head.size >= 10) {
            val tagSize = ((head[6].toInt() and 0x7F) shl 21) or
                ((head[7].toInt() and 0x7F) shl 14) or
                ((head[8].toInt() and 0x7F) shl 7) or
                (head[9].toInt() and 0x7F)
            pos = 10 + tagSize
            if (pos >= head.size) return LocalAudioSpec(codec = "MP3")
        }
        val limit = minOf(head.size - 4, pos + 64 * 1024)
        var i = pos
        while (i <= limit) {
            val spec = parseMpegFrameHeader(head, i)
            if (spec != null) return spec
            i += 1
        }
        return LocalAudioSpec(codec = "MP3")
    }

    private fun parseMpegFrameHeader(head: ByteArray, offset: Int): LocalAudioSpec? {
        if (offset + 4 > head.size) return null
        val b0 = head[offset].toInt() and 0xFF
        val b1 = head[offset + 1].toInt() and 0xFF
        if (b0 != 0xFF || (b1 and 0xE0) != 0xE0) return null
        val versionBits = (b1 shr 3) and 0x03 // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
        val layerBits = (b1 shr 1) and 0x03 // 1=Layer III
        if (versionBits == 1 || layerBits != 1) return null
        val b2 = head[offset + 2].toInt() and 0xFF
        val bitrateIndex = (b2 shr 4) and 0x0F
        val rateIndex = (b2 shr 2) and 0x03
        if (bitrateIndex == 0 || bitrateIndex == 15 || rateIndex == 3) return null
        val bitrateKbps = if (versionBits == 3) {
            intArrayOf(0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)[bitrateIndex]
        } else {
            intArrayOf(0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)[bitrateIndex]
        }
        val baseRate = intArrayOf(44_100, 48_000, 32_000)[rateIndex]
        val sampleRate = when (versionBits) {
            3 -> baseRate
            2 -> baseRate / 2
            else -> baseRate / 4
        }
        return LocalAudioSpec(codec = "MP3", sampleRate = sampleRate, bitrateKbps = bitrateKbps)
    }

    /**
     * Cover-cache key version. Bumped to v2 when direct cover parsing
     * landed so ".none" misses cached by the old retriever-only path
     * (which permanently hid covers it failed to read) are invalidated
     * and every track is re-checked once with the new parser.
     */
    // v3 (v2.2): Dolby Atmos E-AC-3 covers were missed when covr sat under
    // container atoms the v2 walk did not recurse into (trak/udta/meta
    // variants in Apple Atmos m4a); bump so cached ".none" misses from the
    // narrower walk are invalidated and re-checked once.
    // v4 (v2.3): covers were cached as a single 320px JPEG q82 (sampled
    // decode capped at 480px), which the player page upscaled into a blur.
    // The cache is now tiered (full-resolution large + 320px thumb); bump
    // so every blurry v3 image is re-extracted once at full resolution.
    const val COVER_CACHE_KEY_VERSION = "v5"

    fun coverCacheKey(
        contentUri: String,
        sizeBytes: Long,
        version: String = COVER_CACHE_KEY_VERSION,
    ): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$version|${contentUri}_$sizeBytes".toByteArray(StandardCharsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(20)
    }

    /**
     * A ".none" miss marker may only be cached when the direct parse
     * cleanly determined there is no embedded picture and no read failure
     * left the question open. [readFailedWithoutCleanParse] is true when
     * the file could not be read (retriever/fd errors) and the direct
     * parse did not cleanly read it either.
     */
    fun shouldCacheCoverMiss(
        directParse: EmbeddedCoverResult,
        readFailedWithoutCleanParse: Boolean,
    ): Boolean =
        directParse is EmbeddedCoverResult.NotPresent && !readFailedWithoutCleanParse

    private const val COVER_IMAGE_CAP_BYTES = 24 * 1024 * 1024
    private const val COVER_TAG_CAP_BYTES = 32 * 1024 * 1024
    private const val COVER_MIN_IMAGE_BYTES = 16

    /** Embedded cover from an in-memory copy of (the head of) an audio file. */
    fun extractEmbeddedCover(bytes: ByteArray): EmbeddedCoverResult =
        extractEmbeddedCover(bytes.size.toLong()) { offset, length ->
            if (offset < 0L || offset >= bytes.size || length <= 0) {
                null
            } else {
                val end = minOf(bytes.size.toLong(), offset + length).toInt()
                bytes.copyOfRange(offset.toInt(), end)
            }
        }

    /**
     * Embedded cover via random access. [readAt] must return up to [length]
     * bytes starting at the given offset (fewer at EOF, null when unreadable).
     */
    fun extractEmbeddedCover(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
    ): EmbeddedCoverResult {
        if (fileSize <= 0L) return EmbeddedCoverResult.Unreadable
        return runCatching {
            val head = readAt(0L, minOf(fileSize, 64L).toInt())
                ?: return EmbeddedCoverResult.Unreadable
            if (head.size < 12) return EmbeddedCoverResult.Unreadable
            when {
                isId3Header(head, 0) -> extractId3Cover(fileSize, readAt, 0L)
                isFlacHeader(head, 0) -> extractFlacCover(fileSize, readAt, 0L)
                isMp4Header(head) -> extractMp4Cover(fileSize, readAt)
                else -> EmbeddedCoverResult.NotPresent
            }
        }.getOrDefault(EmbeddedCoverResult.Unreadable)
    }

    private fun sniffImageMime(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset): String? {
        if (length < COVER_MIN_IMAGE_BYTES || offset < 0 || offset + length > bytes.size) return null
        fun b(i: Int) = bytes[offset + i].toInt() and 0xFF
        return when {
            b(0) == 0xFF && b(1) == 0xD8 && b(2) == 0xFF -> "image/jpeg"
            b(0) == 0x89 && b(1) == 0x50 && b(2) == 0x4E && b(3) == 0x47 -> "image/png"
            b(0) == 'G'.code && b(1) == 'I'.code && b(2) == 'F'.code && b(3) == '8'.code -> "image/gif"
            length >= 12 &&
                b(0) == 'R'.code && b(1) == 'I'.code && b(2) == 'F'.code && b(3) == 'F'.code &&
                b(8) == 'W'.code && b(9) == 'E'.code && b(10) == 'B'.code && b(11) == 'P'.code ->
                "image/webp"
            b(0) == 'B'.code && b(1) == 'M'.code -> "image/bmp"
            else -> null
        }
    }

    /** Validates image magic/size and wraps a candidate, or null when invalid. */
    private fun coverCandidate(bytes: ByteArray, declaredMime: String?): EmbeddedCoverResult.Found? {
        if (bytes.size > COVER_IMAGE_CAP_BYTES) return null
        val sniffed = sniffImageMime(bytes) ?: return null
        val mime = declaredMime?.takeIf { it.startsWith("image/") } ?: sniffed
        return EmbeddedCoverResult.Found(bytes, mime)
    }

    // --- MP4 covr -------------------------------------------------------

    private fun extractMp4Cover(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
    ): EmbeddedCoverResult {
        var pos = 0L
        var atomsSeen = 0
        var sawUnreadableBox = false
        while (pos + 8 <= fileSize && atomsSeen < 64) {
            atomsSeen += 1
            val hdr = readAt(pos, 16) ?: return EmbeddedCoverResult.Unreadable
            if (hdr.size < 8) return EmbeddedCoverResult.Unreadable
            val size32 = readBigEndianInt(hdr, 0).toLong() and 0xFFFFFFFFL
            val type = String(hdr, 4, 4, StandardCharsets.US_ASCII)
            val atomSize: Long = when (size32) {
                0L -> fileSize - pos
                1L -> if (hdr.size >= 16) readBigEndianLong(hdr, 8) else return EmbeddedCoverResult.Unreadable
                else -> size32
            }
            if (atomSize < 8L) return EmbeddedCoverResult.Unreadable
            if (type == "moov" || type == "meta" || type == "udta" || type == "covr") {
                // Some Dolby Atmos E-AC-3 m4a carry metadata (covr) in a
                // top-level meta/udta box instead of inside moov; scan
                // every metadata-bearing top-level atom, not just moov.
                if (atomSize > COVER_TAG_CAP_BYTES) return EmbeddedCoverResult.Unreadable
                if (pos + atomSize > fileSize) return EmbeddedCoverResult.Unreadable
                val box = readAt(pos, atomSize.toInt()) ?: return EmbeddedCoverResult.Unreadable
                if (box.size < atomSize) return EmbeddedCoverResult.Unreadable
                val found = scanMoovForCover(box, 0, box.size, depth = 0)
                if (found is EmbeddedCoverResult.Found) return found
                if (found is EmbeddedCoverResult.Unreadable) sawUnreadableBox = true
            }
            pos += atomSize
        }
        // Walked the top level without finding a cover: clean EOF means
        // the file genuinely carries none; overshoot or an unreadable
        // metadata box proves nothing.
        return if (pos == fileSize && !sawUnreadableBox) {
            EmbeddedCoverResult.NotPresent
        } else {
            EmbeddedCoverResult.Unreadable
        }
    }

    private fun scanMoovForCover(bytes: ByteArray, start: Int, end: Int, depth: Int): EmbeddedCoverResult {
        if (depth > 10) return EmbeddedCoverResult.Unreadable
        var pos = start
        var sawInvalidCover = false
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            var headerLen = 8
            val atomSize: Long = when (size32) {
                0L -> (end - pos).toLong()
                1L -> {
                    if (pos + 16 > end) return EmbeddedCoverResult.Unreadable
                    headerLen = 16
                    readBigEndianLong(bytes, pos + 8)
                }
                else -> size32
            }
            if (atomSize < headerLen || pos + atomSize > end) {
                return EmbeddedCoverResult.Unreadable
            }
            val atomEnd = (pos + atomSize).toInt()
            val bodyStart = pos + headerLen
            val found = when (type) {
                // Recurse every container that can hold metadata in MP4/M4A
                // variants (Apple Dolby Atmos E-AC-3 files included): covr
                // is not always at moov/udta/meta/ilst.
                "moov", "udta", "ilst", "trak", "mdia", "minf", "stbl",
                "edts", "dinf", "mvex", "moof", "traf" ->
                    scanMoovForCover(bytes, bodyStart, atomEnd, depth + 1)
                "meta" -> {
                    // meta carries 4 bytes of version/flags before its child atoms.
                    if (bodyStart + 4 <= atomEnd) {
                        scanMoovForCover(bytes, bodyStart + 4, atomEnd, depth + 1)
                    } else {
                        EmbeddedCoverResult.Unreadable
                    }
                }
                "covr" -> parseCovrAtom(bytes, bodyStart, atomEnd)
                else -> null
            }
            when (found) {
                is EmbeddedCoverResult.Found -> return found
                EmbeddedCoverResult.Unreadable -> {
                    // A malformed container/covr proves nothing about the
                    // rest of the box; keep walking siblings, but remember
                    // the walk was not clean.
                    sawInvalidCover = true
                }
                else -> Unit
            }
            pos = atomEnd
        }
        if (pos != end) return EmbeddedCoverResult.Unreadable
        return if (sawInvalidCover) EmbeddedCoverResult.Unreadable else EmbeddedCoverResult.NotPresent
    }

    private fun parseCovrAtom(bytes: ByteArray, start: Int, end: Int): EmbeddedCoverResult {
        var pos = start
        var sawInvalidCover = false
        while (pos + 8 <= end) {
            val size32 = readBigEndianInt(bytes, pos).toLong() and 0xFFFFFFFFL
            val type = String(bytes, pos + 4, 4, StandardCharsets.ISO_8859_1)
            if (size32 < 8L || pos + size32 > end) return EmbeddedCoverResult.Unreadable
            val atomEnd = (pos + size32).toInt()
            if (type == "data") {
                // data atom: type indicator(4) + locale(4) + image bytes.
                // Type 13 = JPEG, 14 = PNG; magic bytes are authoritative.
                val payloadStart = pos + 16
                if (payloadStart >= atomEnd) {
                    sawInvalidCover = true
                } else {
                    val dataType = readBigEndianInt(bytes, pos + 8)
                    val declaredMime = when (dataType) {
                        13 -> "image/jpeg"
                        14 -> "image/png"
                        else -> null
                    }
                    val payload = bytes.copyOfRange(payloadStart, atomEnd)
                    coverCandidate(payload, declaredMime)?.let { return it }
                    sawInvalidCover = true
                }
            }
            pos = atomEnd
        }
        if (pos != end) return EmbeddedCoverResult.Unreadable
        return if (sawInvalidCover) EmbeddedCoverResult.Unreadable else EmbeddedCoverResult.NotPresent
    }

    // --- FLAC PICTURE ---------------------------------------------------

    private fun extractFlacCover(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
        offset: Long,
    ): EmbeddedCoverResult {
        var pos = offset + 4
        var blocksRead = 0
        var cleanEnd = false
        var sawInvalidCover = false
        var best: Pair<Int, EmbeddedCoverResult.Found>? = null
        var vorbisPictureBase64: String? = null
        while (blocksRead < 64) {
            blocksRead += 1
            if (pos + 4 > fileSize) return EmbeddedCoverResult.Unreadable
            val hdr = readAt(pos, 4) ?: return EmbeddedCoverResult.Unreadable
            if (hdr.size < 4) return EmbeddedCoverResult.Unreadable
            val isLast = (hdr[0].toInt() and 0x80) != 0
            val blockType = hdr[0].toInt() and 0x7F
            val length = ((hdr[1].toInt() and 0xFF) shl 16) or
                ((hdr[2].toInt() and 0xFF) shl 8) or
                (hdr[3].toInt() and 0xFF)
            val bodyPos = pos + 4
            if (bodyPos + length > fileSize) return EmbeddedCoverResult.Unreadable
            when (blockType) {
                6 -> {
                    val payload = readAt(bodyPos, length) ?: return EmbeddedCoverResult.Unreadable
                    if (payload.size < length) return EmbeddedCoverResult.Unreadable
                    val parsed = parseFlacPictureBlock(payload)
                    val parsedFound = parsed?.second
                    if (parsedFound != null) {
                        if (parsed.first == 3) return parsedFound
                        if (best == null) best = parsed.first to parsedFound
                    } else {
                        sawInvalidCover = true
                    }
                }
                4 -> {
                    if (length in 8..(4 * 1024 * 1024) && vorbisPictureBase64 == null) {
                        val payload = readAt(bodyPos, length) ?: return EmbeddedCoverResult.Unreadable
                        if (payload.size >= length) {
                            vorbisPictureBase64 = parseVorbisCommentEntries(payload)
                                .firstOrNull { it.first == "METADATA_BLOCK_PICTURE" }?.second
                        }
                    }
                }
            }
            pos = bodyPos + length
            if (isLast) {
                cleanEnd = true
                break
            }
        }
        best?.let { return it.second }
        if (vorbisPictureBase64 != null) {
            val decoded = decodeBase64(vorbisPictureBase64)
            val parsed = decoded?.let { parseFlacPictureBlock(it) }
            val parsedFound = parsed?.second
            if (parsedFound != null) return parsedFound
            sawInvalidCover = true
        }
        if (sawInvalidCover || !cleanEnd) return EmbeddedCoverResult.Unreadable
        return EmbeddedCoverResult.NotPresent
    }

    /**
     * FLAC PICTURE block payload (also the METADATA_BLOCK_PICTURE body):
     * pictureType, mime, description, width/height/depth/colors, image data
     * — all length-prefixed big-endian. Returns (pictureType, found) where
     * found is null when the structure or image bytes are invalid, and the
     * pair itself is null when the payload is too short to hold a picture.
     */
    private fun parseFlacPictureBlock(payload: ByteArray): Pair<Int, EmbeddedCoverResult.Found?>? {
        if (payload.size < 32) return null
        var pos = 0
        fun u32(): Long? {
            if (pos + 4 > payload.size) return null
            val v = readBigEndianInt(payload, pos).toLong() and 0xFFFFFFFFL
            pos += 4
            return v
        }
        val pictureType = u32()?.toInt() ?: return null
        val mimeLen = u32() ?: return pictureType to null
        if (mimeLen > payload.size - pos) return pictureType to null
        val mime = String(payload, pos, mimeLen.toInt(), StandardCharsets.US_ASCII)
        pos += mimeLen.toInt()
        val descLen = u32() ?: return pictureType to null
        if (descLen > payload.size - pos) return pictureType to null
        pos += descLen.toInt()
        if (pos + 16 > payload.size) return pictureType to null
        pos += 16 // width, height, color depth, indexed colors
        val dataLen = u32() ?: return pictureType to null
        if (dataLen > payload.size - pos || dataLen > COVER_IMAGE_CAP_BYTES) {
            return pictureType to null
        }
        val image = payload.copyOfRange(pos, pos + dataLen.toInt())
        return pictureType to coverCandidate(image, mime)
    }

    private fun decodeBase64(text: String): ByteArray? {
        val clean = text.filter { !it.isWhitespace() }
        if (clean.isEmpty() || clean.length > (COVER_IMAGE_CAP_BYTES * 4 / 3 + 1024)) return null
        val table = IntArray(128) { -1 }
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        for (i in alphabet.indices) table[alphabet[i].code] = i
        val out = java.io.ByteArrayOutputStream(clean.length * 3 / 4)
        var acc = 0
        var accBits = 0
        for (ch in clean) {
            if (ch == '=') break
            if (ch.code >= 128 || table[ch.code] < 0) return null
            acc = (acc shl 6) or table[ch.code]
            accBits += 6
            if (accBits >= 8) {
                accBits -= 8
                out.write((acc shr accBits) and 0xFF)
            }
        }
        return out.toByteArray().takeIf { it.isNotEmpty() }
    }

    // --- ID3v2 APIC -----------------------------------------------------

    private fun extractId3Cover(
        fileSize: Long,
        readAt: (offset: Long, length: Int) -> ByteArray?,
        offset: Long,
    ): EmbeddedCoverResult {
        val header = readAt(offset, 10) ?: return EmbeddedCoverResult.Unreadable
        if (header.size < 10 || !isId3Header(header, 0)) return EmbeddedCoverResult.Unreadable
        val majorVersion = header[3].toInt() and 0xFF
        if (majorVersion !in 2..4) return EmbeddedCoverResult.Unreadable
        val flags = header[5].toInt() and 0xFF
        val tagTotal = 10L + id3TagSize(header, 0)
        val available = fileSize - offset
        val readLen = minOf(tagTotal, available, COVER_TAG_CAP_BYTES.toLong()).toInt()
        if (readLen < 10) return EmbeddedCoverResult.Unreadable
        var tag = readAt(offset, readLen) ?: return EmbeddedCoverResult.Unreadable
        if (tag.size < readLen) return EmbeddedCoverResult.Unreadable
        if ((flags and 0x80) != 0) {
            // Unsynchronisation: 0xFF 0x00 in the stored tag is a literal
            // 0xFF. De-unsynchronise the body before frame parsing so APIC
            // image bytes come back intact.
            tag = tag.copyOfRange(0, 10) + deUnsynchronise(tag, 10, tag.size)
        }
        val tagEnd = minOf(tag.size.toLong(), tagTotal).toInt()
        var pos = 10
        if ((flags and 0x40) != 0 && majorVersion >= 3 && pos + 4 <= tagEnd) {
            val extSize = if (majorVersion == 4) {
                readSynchsafeInt(tag, pos)
            } else {
                readBigEndianInt(tag, pos) + 4
            }
            if (extSize in 4..(tagEnd - pos)) pos += extSize
        }

        var best: Pair<Int, EmbeddedCoverResult.Found>? = null
        var sawInvalidCover = false
        var cleanWalk = false
        var malformedFrame = false
        val frameHeaderLen = if (majorVersion == 2) 6 else 10
        while (pos + frameHeaderLen <= tagEnd) {
            if (tag[pos].toInt() == 0) {
                cleanWalk = true // padding: no more frames
                break
            }
            val frameId: String
            val frameSize: Int
            if (majorVersion == 2) {
                frameId = String(tag, pos, 3, StandardCharsets.ISO_8859_1)
                frameSize = ((tag[pos + 3].toInt() and 0xFF) shl 16) or
                    ((tag[pos + 4].toInt() and 0xFF) shl 8) or
                    (tag[pos + 5].toInt() and 0xFF)
            } else {
                frameId = String(tag, pos, 4, StandardCharsets.ISO_8859_1)
                frameSize = if (majorVersion == 4) {
                    readSynchsafeInt(tag, pos + 4)
                } else {
                    readBigEndianInt(tag, pos + 4)
                }
            }
            if (!frameId.all { it in 'A'..'Z' || it in '0'..'9' }) {
                malformedFrame = true
                break
            }
            pos += frameHeaderLen
            if (frameSize < 0 || pos + frameSize > tagEnd) {
                malformedFrame = true
                break
            }
            if (frameId == "APIC" || frameId == "PIC") {
                val parsed = parseApicFrame(tag, pos, frameSize, majorVersion)
                val parsedFound = parsed?.second
                if (parsedFound != null) {
                    if (parsed.first == 3) return parsedFound
                    if (best == null) best = parsed.first to parsedFound
                } else if (parsed != null) {
                    sawInvalidCover = true
                }
                // parsed == null: linked picture ("-->" mime) — determined
                // to hold no embedded bytes, not an error.
            }
            pos += frameSize
            if (pos >= tagEnd) cleanWalk = true
        }
        if (!malformedFrame && pos + frameHeaderLen > tagEnd && tagTotal <= readLen) {
            cleanWalk = true
        }
        best?.let { return it.second }
        if (sawInvalidCover) return EmbeddedCoverResult.Unreadable
        if (!cleanWalk) return EmbeddedCoverResult.Unreadable
        // Some FLAC files carry an ID3 tag in front of the fLaC marker.
        val flacOffset = offset + tagTotal
        if (flacOffset + 4 <= fileSize) {
            val marker = readAt(flacOffset, 4)
            if (marker != null && marker.size >= 4 && isFlacHeader(marker, 0)) {
                return extractFlacCover(fileSize, readAt, flacOffset)
            }
        }
        return EmbeddedCoverResult.NotPresent
    }

    private fun deUnsynchronise(bytes: ByteArray, start: Int, end: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream(end - start)
        var i = start
        while (i < end) {
            val b = bytes[i]
            out.write(b.toInt())
            if (b == 0xFF.toByte() && i + 1 < end && bytes[i + 1].toInt() == 0) {
                i += 1 // drop the stuffed zero
            }
            i += 1
        }
        return out.toByteArray()
    }

    /**
     * APIC (v2.3/v2.4) / PIC (v2.2) frame body. Returns (pictureType, found),
     * found null when image bytes are invalid, or null overall for a linked
     * picture (mime "-->") which holds no embedded bytes by definition.
     */
    private fun parseApicFrame(
        buf: ByteArray,
        offset: Int,
        length: Int,
        majorVersion: Int,
    ): Pair<Int, EmbeddedCoverResult.Found?>? {
        val end = offset + length
        if (length < 4) return -1 to null
        val encoding = buf[offset].toInt() and 0xFF
        var pos = offset + 1
        val mime: String
        if (majorVersion == 2) {
            if (pos + 3 > end) return -1 to null
            val format = String(buf, pos, 3, StandardCharsets.US_ASCII).uppercase()
            mime = when (format) {
                "JPG" -> "image/jpeg"
                "PNG" -> "image/png"
                "GIF" -> "image/gif"
                "BMP" -> "image/bmp"
                else -> ""
            }
            pos += 3
        } else {
            val mimeEnd = findId3Terminator(buf, pos, end, 0) ?: return -1 to null
            mime = String(buf, pos, mimeEnd - pos, StandardCharsets.ISO_8859_1).trim().lowercase()
            if (mime == "-->") return null
            pos = mimeEnd + 1
        }
        if (pos >= end) return -1 to null
        val pictureType = buf[pos].toInt() and 0xFF
        pos += 1
        val descEnd = findId3Terminator(buf, pos, end, encoding) ?: return pictureType to null
        pos = descEnd + if (encoding == 1 || encoding == 2) 2 else 1
        if (pos >= end) return pictureType to null
        val image = buf.copyOfRange(pos, end)
        return pictureType to coverCandidate(image, mime)
    }

    fun parseEmbeddedTagsFromUri(context: Context, contentUri: String, formatHint: String): ExtractedAudioTags? {
        val uri = runCatching { Uri.parse(contentUri) }.getOrNull() ?: return null
        val upper = formatHint.uppercase()
        return runCatching {
            context.contentResolver.openInputStream(uri)?.use { stream ->
                val bis = BufferedInputStream(stream, 8192)
                bis.mark(16)
                val head = ByteArray(4)
                val n = bis.read(head)
                bis.reset()
                if (n < 3) return null
                when {
                    head[0] == 'f'.code.toByte() && head[1] == 'L'.code.toByte() && head[2] == 'a'.code.toByte() ->
                        parseFlacVorbisComments(bis)
                    head[0] == 'I'.code.toByte() && head[1] == 'D'.code.toByte() && head[2] == '3'.code.toByte() ->
                        parseId3v2Frames(bis)
                    upper == "FLAC" -> parseFlacVorbisComments(bis)
                    upper == "MP3" -> parseId3v2Frames(bis)
                    else -> null
                }
            }
        }.getOrNull()
    }

    fun mergeBestLocalTags(
        mediaStoreTitle: String,
        mediaStoreArtist: String,
        mediaStoreAlbum: String,
        embedded: ExtractedAudioTags?,
        displayName: String,
        inferredTitle: String,
        inferredArtist: String,
    ): ExtractedAudioTags {
        val baseNoExt = displayName.substringBeforeLast('.').trim()

        val cleanMsTitle = repairMojibake(mediaStoreTitle)
        val cleanMsArtist = repairMojibake(mediaStoreArtist)
        val cleanMsAlbum = repairMojibake(mediaStoreAlbum)

        val embTitle = repairMojibake(embedded?.title)
        val embArtist = repairMojibake(embedded?.artist)
        val embAlbum = repairMojibake(embedded?.album)

        val msTitleLooksFilename = cleanMsTitle.isEmpty() ||
            cleanMsTitle.equals(baseNoExt, ignoreCase = true) ||
            cleanMsTitle.equals(displayName, ignoreCase = true)

        val finalTitle = when {
            !isUnknownTagValue(embTitle) && !embTitle.equals(displayName, ignoreCase = true) -> embTitle
            !isUnknownTagValue(cleanMsTitle) && !msTitleLooksFilename -> cleanMsTitle
            inferredTitle.isNotEmpty() -> inferredTitle
            !isUnknownTagValue(cleanMsTitle) -> cleanMsTitle
            else -> baseNoExt.ifEmpty { "本地音訊" }
        }

        val finalArtist = when {
            !isUnknownTagValue(embArtist) -> embArtist
            !isUnknownTagValue(cleanMsArtist) -> cleanMsArtist
            inferredArtist.isNotEmpty() -> inferredArtist
            else -> "未知歌手"
        }

        val finalAlbum = when {
            !isUnknownTagValue(embAlbum) -> embAlbum
            !isUnknownTagValue(cleanMsAlbum) -> cleanMsAlbum
            else -> ""
        }

        return ExtractedAudioTags(
            title = finalTitle,
            artist = finalArtist,
            album = finalAlbum,
            durationMs = embedded?.durationMs ?: 0L,
            discNumber = embedded?.discNumber ?: 0,
            trackNumber = embedded?.trackNumber ?: 0,
            replayGainTrackDb = embedded?.replayGainTrackDb,
            replayGainAlbumDb = embedded?.replayGainAlbumDb,
            replayGainTrackPeak = embedded?.replayGainTrackPeak,
            replayGainAlbumPeak = embedded?.replayGainAlbumPeak,
            encoder = embedded?.encoder.orEmpty(),
        )
    }

    private fun readFully(input: InputStream, dst: ByteArray): Boolean {
        var offset = 0
        while (offset < dst.size) {
            val n = input.read(dst, offset, dst.size - offset)
            if (n <= 0) return false
            offset += n
        }
        return true
    }

    private fun readUpTo(input: InputStream, dst: ByteArray): Int {
        var offset = 0
        while (offset < dst.size) {
            val n = input.read(dst, offset, dst.size - offset)
            if (n <= 0) break
            offset += n
        }
        return offset
    }

    private fun skipFully(input: InputStream, bytes: Long): Boolean {
        var rem = bytes
        while (rem > 0) {
            val skipped = input.skip(rem)
            if (skipped > 0) {
                rem -= skipped
            } else {
                if (input.read() < 0) return false
                rem -= 1
            }
        }
        return true
    }

    private fun readLittleEndianInt(buf: ByteArray, offset: Int): Int {
        return (buf[offset].toInt() and 0xFF) or
            ((buf[offset + 1].toInt() and 0xFF) shl 8) or
            ((buf[offset + 2].toInt() and 0xFF) shl 16) or
            ((buf[offset + 3].toInt() and 0xFF) shl 24)
    }

    private fun readBigEndianInt(buf: ByteArray, offset: Int): Int {
        return ((buf[offset].toInt() and 0xFF) shl 24) or
            ((buf[offset + 1].toInt() and 0xFF) shl 16) or
            ((buf[offset + 2].toInt() and 0xFF) shl 8) or
            (buf[offset + 3].toInt() and 0xFF)
    }

    private fun readSynchsafeInt(buf: ByteArray, offset: Int): Int {
        return ((buf[offset].toInt() and 0x7F) shl 21) or
            ((buf[offset + 1].toInt() and 0x7F) shl 14) or
            ((buf[offset + 2].toInt() and 0x7F) shl 7) or
            (buf[offset + 3].toInt() and 0x7F)
    }
}
