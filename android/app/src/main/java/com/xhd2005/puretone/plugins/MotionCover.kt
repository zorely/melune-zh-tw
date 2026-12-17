package com.xhd2005.puretone.plugins

import java.security.MessageDigest

/**
 * Local album motion cover: an animated-cover video sitting in the album
 * folder (Apple Music style), shared by every track in that folder. The
 * file name need not match any track; when several videos share a folder,
 * a `cover.*` file wins, otherwise the first one (deterministic order).
 *
 * Pure selection/key logic lives here so it is JVM-unit-testable; the
 * scanner in EchoSystemPlugin owns the actual SAF/MediaStore queries and
 * the copy into the app cache. The copy is required because the WebView
 * cannot play `content://` URIs (no grant reaches the renderer), while a
 * cache file path goes through Capacitor's convertFileSrc bridge exactly
 * like coverFilePath already does. Everything stays on-device: the video
 * is never read at scan time beyond the one cache copy, and nothing here
 * touches the network.
 */
object MotionCover {

    /** Video extensions treated as motion-cover candidates. */
    val VIDEO_EXTENSIONS = setOf("mp4", "mov", "webm")

    /**
     * Per-file copy cap. Animated covers are normally a few MB; anything
     * past this is almost certainly a real video that happens to share the
     * folder, and copying it would bloat the cache for no benefit.
     */
    const val MAX_MOTION_COVER_BYTES = 96L * 1024L * 1024L

    /** Total bytes one scan may copy into the motion-cover cache. */
    const val MAX_SCAN_COPY_BYTES = 384L * 1024L * 1024L

    data class Candidate(
        val displayName: String,
        val uri: String,
        val sizeBytes: Long,
        val lastModifiedMs: Long = 0L,
    )

    fun extensionOf(displayName: String): String =
        displayName.substringAfterLast('.', "").lowercase()

    fun isMotionCoverCandidate(displayName: String, sizeBytes: Long): Boolean {
        if (displayName.startsWith(".")) return false
        if (extensionOf(displayName) !in VIDEO_EXTENSIONS) return false
        return sizeBytes in 1..MAX_MOTION_COVER_BYTES
    }

    /**
     * Picks the folder's motion cover: `cover.*` first, then the rest;
     * within a group mp4 beats webm beats mov (WebView codec support:
     * H.264 mp4 always plays, HEVC mov often does not), then name order
     * so the choice is stable across scans.
     */
    fun choose(candidates: List<Candidate>): Candidate? =
        candidates
            .filter { isMotionCoverCandidate(it.displayName, it.sizeBytes) }
            .minWithOrNull(
                compareBy<Candidate>(
                    { if (isCoverNamed(it.displayName)) 0 else 1 },
                    { extensionRank(it.displayName) },
                    { it.displayName.lowercase() },
                ),
            )

    private fun isCoverNamed(displayName: String): Boolean =
        displayName.substringBeforeLast('.').trim().equals("cover", ignoreCase = true)

    private fun extensionRank(displayName: String): Int = when (extensionOf(displayName)) {
        "mp4" -> 0
        "webm" -> 1
        else -> 2 // mov
    }

    /**
     * Cache file name for a copied motion cover. Keyed by source URI +
     * size + mtime so a replaced video re-copies, while rescans of an
     * unchanged library are pure cache hits (no file content read).
     */
    fun cacheFileName(candidate: Candidate): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(
                "motion1|${candidate.uri}_${candidate.sizeBytes}_${candidate.lastModifiedMs}"
                    .toByteArray(Charsets.UTF_8),
            )
        val hash = digest.joinToString("") { "%02x".format(it) }.take(24)
        return "$hash.${extensionOf(candidate.displayName)}"
    }
}
