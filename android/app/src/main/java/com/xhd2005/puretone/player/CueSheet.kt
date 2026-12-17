package com.xhd2005.puretone.player

import java.nio.charset.Charset

/**
 * CUE sheet parser (v2.6): splits a whole-album single file into virtual
 * tracks. Pure logic, JVM unit-testable. Encoding detection covers UTF-8
 * (with/without BOM), UTF-16 LE/BE BOM, GB18030 and Big5 — the encodings
 * real-world CUE files actually ship in.
 */
object CueSheet {

    data class CueTrack(
        val number: Int,
        val title: String,
        val performer: String,
        /** Start offset within the audio file, milliseconds. */
        val startMs: Long,
        /** Pregap (INDEX 00) start when present, else -1. */
        val pregapMs: Long = -1L,
    )

    data class CueAlbum(
        val title: String,
        val performer: String,
        val fileName: String,
        val tracks: List<CueTrack>,
    )

    /** Decodes raw CUE bytes with BOM sniffing + GB18030/Big5 fallback. */
    fun decode(bytes: ByteArray): String {
        if (bytes.size >= 3 &&
            bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()
        ) {
            return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        }
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
            return String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
        }
        // Strict UTF-8 first; CUE keywords are ASCII so a decode failure
        // (replacement chars in quoted fields) means a legacy encoding.
        val utf8 = String(bytes, Charsets.UTF_8)
        if (!utf8.contains('\uFFFD')) return utf8
        val gb = runCatching { String(bytes, Charset.forName("GB18030")) }.getOrNull()
        val big5 = runCatching { String(bytes, Charset.forName("Big5")) }.getOrNull()
        return pickLegacyDecoding(gb, big5) ?: utf8
    }

    /**
     * Chooses between GB18030 and Big5 decodings by counting replacement
     * characters and private-use codepoints (wrong-codepage mojibake
     * produces many of both). Ties prefer GB18030 (more common for CUE).
     */
    internal fun pickLegacyDecoding(gb: String?, big5: String?): String? {
        if (gb == null) return big5
        if (big5 == null) return gb
        // GB18030 happily decodes Big5 bytes into valid-looking kana /
        // Greek / Cyrillic / rare CJK, so replacement counting alone
        // mis-detects most Traditional titles. Penalize foreign scripts
        // and reward common Traditional characters.
        val commonTraditional = "臺灣樂專輯歌曲標題繁體中文測試張學友演唱會蔡琴民歌鄧麗君鳳飛飛國語愛情夢想心裡這裡們個為與時後來過還麼點開關門問間聞聲聽說讀寫買賣車馬龍雲風雨電話語認讓給結絕綠紅藍黃黑白長門隊隨險難雙雜離雜"
        fun score(s: String): Int {
            var bad = 0
            for (ch in s) {
                when {
                    ch == '\uFFFD' || ch in '\uE000'..'\uF8FF' -> bad += 3
                    ch in '\u3040'..'\u30FF' -> bad += 2 // kana
                    ch in '\u0370'..'\u03FF' -> bad += 2 // Greek
                    ch in '\u0400'..'\u04FF' -> bad += 2 // Cyrillic
                    ch in '\uAC00'..'\uD7AF' -> bad += 2 // Hangul
                    ch in commonTraditional -> bad -= 1
                }
            }
            return bad
        }
        return if (score(big5) < score(gb)) big5 else gb
    }

    /** Parses CUE text; returns null when no FILE/TRACK structure exists. */
    fun parse(text: String): CueAlbum? {
        var albumTitle = ""
        var albumPerformer = ""
        var fileName = ""
        val tracks = mutableListOf<CueTrack>()
        var currentNumber = -1
        var currentTitle = ""
        var currentPerformer = ""
        var currentStartMs = -1L
        var currentPregapMs = -1L
        var inTrack = false

        fun flushTrack() {
            if (inTrack && currentNumber > 0 && currentStartMs >= 0L) {
                tracks.add(
                    CueTrack(
                        number = currentNumber,
                        title = currentTitle,
                        performer = currentPerformer.ifBlank { albumPerformer },
                        startMs = currentStartMs,
                        pregapMs = currentPregapMs,
                    ),
                )
            }
        }

        for (rawLine in text.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val keyword = line.substringBefore(' ').uppercase()
            val rest = line.substringAfter(' ', "").trim()
            when (keyword) {
                "FILE" -> {
                    if (fileName.isEmpty()) fileName = unquote(rest.substringBeforeLast(' ').ifBlank { rest })
                }
                "TRACK" -> {
                    flushTrack()
                    inTrack = true
                    currentNumber = rest.substringBefore(' ').toIntOrNull() ?: -1
                    currentTitle = ""
                    currentPerformer = ""
                    currentStartMs = -1L
                    currentPregapMs = -1L
                }
                "TITLE" -> {
                    if (inTrack) currentTitle = unquote(rest) else albumTitle = unquote(rest)
                }
                "PERFORMER" -> {
                    if (inTrack) currentPerformer = unquote(rest) else albumPerformer = unquote(rest)
                }
                "INDEX" -> {
                    if (!inTrack) continue
                    val parts = rest.split(Regex("\\s+"))
                    if (parts.size >= 2) {
                        val ms = parseCueTimeMs(parts[1])
                        when (parts[0]) {
                            "00" -> currentPregapMs = ms
                            "01" -> currentStartMs = ms
                        }
                    }
                }
            }
        }
        flushTrack()
        if (tracks.isEmpty()) return null
        val sorted = tracks.sortedBy { it.startMs }
        return CueAlbum(
            title = albumTitle,
            performer = albumPerformer,
            fileName = fileName,
            tracks = sorted,
        )
    }

    fun parseBytes(bytes: ByteArray): CueAlbum? = parse(decode(bytes))

    /** "MM:SS:FF" (75 frames per second) -> milliseconds; -1 if invalid. */
    fun parseCueTimeMs(raw: String): Long {
        val parts = raw.trim().split(":")
        if (parts.size != 3) return -1L
        val minutes = parts[0].toLongOrNull() ?: return -1L
        val seconds = parts[1].toLongOrNull() ?: return -1L
        val frames = parts[2].toLongOrNull() ?: return -1L
        if (minutes < 0 || seconds !in 0..59 || frames !in 0..74) return -1L
        return (minutes * 60 + seconds) * 1000L + frames * 1000L / 75L
    }

    /**
     * End offset (exclusive) for track [index]: next track's pregap when
     * present (pregap belongs to the following track's intro on CD, but
     * for file playback the audible split is INDEX 01; we end at the next
     * INDEX 01 so no audio is lost), else [fileDurationMs].
     */
    fun trackEndMs(album: CueAlbum, index: Int, fileDurationMs: Long): Long {
        val next = album.tracks.getOrNull(index + 1) ?: return fileDurationMs
        return next.startMs
    }

    private fun unquote(raw: String): String {
        val trimmed = raw.trim()
        return if (trimmed.length >= 2 && trimmed.first() == '"' && trimmed.last() == '"') {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
    }
}
