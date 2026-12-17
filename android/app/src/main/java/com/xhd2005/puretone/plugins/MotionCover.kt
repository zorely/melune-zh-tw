package com.xhd2005.puretone.plugins

/**
 * Local album motion cover: an animated-cover video sitting in the album
 * folder (Apple Music style), shared by every track in that folder. The
 * file name need not match any track; when several videos share a folder,
 * a `cover.*` file wins, otherwise the first one (deterministic order).
 *
 * Pure selection logic lives here so it is JVM-unit-testable; the scanner
 * in EchoSystemPlugin owns the actual SAF/MediaStore queries. Since v2.4
 * the scanner records the candidate's `content://` URI directly and
 * MotionCoverPlugin streams it with Media3 ExoPlayer (hardware HEVC /
 * H.264), so nothing is copied into the app cache any more — a 90MB
 * 2160x2160 HEVC cover costs no scan time or cache space, and the file
 * content is never read at scan time. Everything stays on-device;
 * nothing here touches the network.
 */
object MotionCover {

    /** Video extensions treated as motion-cover candidates. */
    val VIDEO_EXTENSIONS = setOf("mp4", "mov", "webm")

    /**
     * Per-file size cap. Animated covers run from a few MB (486x486
     * H.264) to ~90MB (2160x2160 HEVC, 15-30s); anything past this is
     * almost certainly a real video that happens to share the folder.
     * Streaming playback makes the cap a sanity bound only, not a copy
     * budget, so it can cover the largest Apple rendition.
     */
    const val MAX_MOTION_COVER_BYTES = 192L * 1024L * 1024L

    /**
     * Renditions at or below this size are preferred over larger ones:
     * when a folder holds several Apple renditions (e.g. 1080x1440 HEVC
     * ~13-23MB next to 2160x2160 HEVC ~90MB), the smaller one already
     * exceeds the on-screen cover size and decodes with far less power.
     * A lone oversized rendition is still chosen.
     */
    const val PREFERRED_MAX_BYTES = 64L * 1024L * 1024L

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
     * Loading-speed size bucket (v2.5): a mid-size rendition (roughly
     * 1080p-class, 6-64MB) decodes fast and still covers a fullscreen
     * phone; smaller files load faster but go soft fullscreen; tiny
     * files are likely thumbnails. Within a bucket the smallest wins.
     */
    private fun sizeBucket(sizeBytes: Long): Int = when {
        sizeBytes in (6L * 1024L * 1024L)..PREFERRED_MAX_BYTES -> 0
        sizeBytes in (1L * 1024L * 1024L) until (6L * 1024L * 1024L) -> 1
        sizeBytes <= PREFERRED_MAX_BYTES -> 2
        else -> 3
    }

    /**
     * Picks the folder's motion cover: `cover.*` first (an explicit name
     * always wins, even for a large file), then the fastest-loading
     * adequate rendition (size bucket, smallest first), then mp4 beats
     * mov beats webm (container support in Media3 extractors), then
     * name order so the choice is stable across scans.
     */
    fun choose(candidates: List<Candidate>): Candidate? =
        candidates
            .filter { isMotionCoverCandidate(it.displayName, it.sizeBytes) }
            .minWithOrNull(
                compareBy<Candidate>(
                    { if (isCoverNamed(it.displayName)) 0 else 1 },
                    { sizeBucket(it.sizeBytes) },
                    { it.sizeBytes },
                    { extensionRank(it.displayName) },
                    { it.displayName.lowercase() },
                ),
            )

    private fun isCoverNamed(displayName: String): Boolean =
        displayName.substringBeforeLast('.').trim().equals("cover", ignoreCase = true)

    private fun extensionRank(displayName: String): Int = when (extensionOf(displayName)) {
        "mp4" -> 0
        "mov" -> 1
        else -> 2 // webm
    }
}
