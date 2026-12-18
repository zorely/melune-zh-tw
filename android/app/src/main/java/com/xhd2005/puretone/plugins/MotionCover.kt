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

    /**
     * Video extensions treated as motion-cover candidates. m4v is
     * included: Apple animated covers saved by download tools often
     * land as .m4v, and Media3's Mp4Extractor plays it; leaving it
     * out made those album folders look like they had no video.
     */
    val VIDEO_EXTENSIONS = setOf("mp4", "m4v", "mov", "webm")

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

    /**
     * [sizeBytes] < 0 means "size unknown" (SAF providers that omit
     * COLUMN_SIZE): the file is still a candidate — rejecting it made
     * whole SAF album folders lose their motion cover. A known-empty
     * file (0) is rejected.
     */
    fun isMotionCoverCandidate(displayName: String, sizeBytes: Long): Boolean {
        if (displayName.startsWith(".")) return false
        if (extensionOf(displayName) !in VIDEO_EXTENSIONS) return false
        return sizeBytes < 0L || sizeBytes in 1..MAX_MOTION_COVER_BYTES
    }

    /**
     * Loading-speed size bucket (v2.5): a mid-size rendition (roughly
     * 1080p-class, 6-64MB) decodes fast and still covers a fullscreen
     * phone; smaller files load faster but go soft fullscreen; tiny
     * files are likely thumbnails. Within a bucket the smallest wins.
     */
    private fun sizeBucket(sizeBytes: Long): Int = when {
        sizeBytes < 0L -> 2 // unknown size: after known-adequate renditions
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

    /**
     * Explicit cover names win: `cover.*` plus the variants real
     * downloads produce (`cover (1).mp4`, `album-cover.mp4`,
     * `motion-cover.mp4`, `animated_cover.mp4`).
     */
    fun isCoverNamed(displayName: String): Boolean {
        val base = displayName.substringBeforeLast('.').trim().lowercase()
        if (base in setOf("cover", "folder", "artwork", "animated", "motion", "front")) {
            return true
        }
        val tokens = base.split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        return tokens.any { it in setOf("cover", "artwork", "animated") }
    }

    /**
     * Folder inheritance: a motion video in the album folder also
     * covers tracks in disc subfolders (`Album/cover.mp4` +
     * `Album/Disc 1/01.m4a`). Returns the nearest ancestor folder's
     * chosen URI for [folder], or null. Folder keys use '/' separators
     * with no trailing slash.
     */
    fun inheritFolderCover(folder: String, chosenByFolder: Map<String, String>): String? {
        // Folder keys compare case-insensitively: MediaStore audio and
        // video RELATIVE_PATH rows (and SAF tree paths) do not always
        // agree on case, and an exact-case miss silently dropped the
        // cover for the whole album.
        val byLower = HashMap<String, String>(chosenByFolder.size)
        for ((key, value) in chosenByFolder) {
            val lower = key.trim().trim('/').lowercase()
            if (!byLower.containsKey(lower)) byLower[lower] = value
        }
        var current = folder.trim().trim('/')
        while (current.isNotEmpty()) {
            byLower[current.lowercase()]?.let { return it }
            val cut = current.lastIndexOf('/')
            if (cut < 0) break
            current = current.substring(0, cut)
        }
        return null
    }

    // --- Owner arbitration (v2.8.1, mirrored in utils/motionCover.ts) --
    // The single native overlay belongs to the highest-priority visible
    // owner (now-playing 100, album header 60, previews 40). A
    // lower-priority surface mounted behind the sheet must not steal
    // it with its periodic re-assert.

    fun shouldAcceptShow(
        currentOwner: String,
        currentPriority: Int,
        currentVisible: Boolean,
        incomingOwner: String,
        incomingPriority: Int,
        incomingVisible: Boolean,
    ): Boolean {
        if (!incomingVisible) return incomingOwner == currentOwner
        if (currentOwner.isEmpty() || !currentVisible) return true
        if (incomingOwner == currentOwner) return true
        return incomingPriority >= currentPriority
    }

    /** Failed-source retry cooldown; see MOTION_COVER_RETRY_COOLDOWN_MS. */
    const val RETRY_COOLDOWN_MS = 5000L

    fun retryDue(failedAtMs: Long, nowMs: Long): Boolean =
        failedAtMs <= 0L || nowMs - failedAtMs >= RETRY_COOLDOWN_MS

    private fun extensionRank(displayName: String): Int = when (extensionOf(displayName)) {
        "mp4", "m4v" -> 0
        "mov" -> 1
        else -> 2 // webm
    }

    // --- Surface-claim registry arbitration (v2.8.4) -----------------
    // Mirrors electMotionCoverOwner in utils/motionCover.ts. The old
    // single-owner state deadlocked on device: the mini player
    // (48x48, priority 50) hid under the sheet, which zeroed the
    // priority and paused playback while the owner field still named
    // the mini surface; if the fullscreen surface's show was delayed
    // by measurement/obscured checks, nothing was ever promoted and
    // diagnostics sat at "owner mini, priority 0, paused, loading".
    // Now every visible surface registers a claim and the highest
    // priority claim is always elected; when the owner leaves, the
    // next claim is promoted immediately and playback continues.

    data class SurfaceClaim(
        val owner: String,
        val priority: Int,
        val visible: Boolean,
        val active: Boolean,
        val seq: Long,
    )

    /** Highest-priority visible claim; ties go to the latest claim. */
    fun electOwner(claims: Collection<SurfaceClaim>): SurfaceClaim? =
        claims
            .filter { it.visible && it.owner.isNotEmpty() }
            .maxWithOrNull(compareBy<SurfaceClaim>({ it.priority }, { it.seq }))

    // --- Load watchdog (v2.8.4) --------------------------------------
    // A 35MB-class fMP4 that stalls before the first frame (surface
    // not ready, decoder contention, moov-at-end seek) used to sit
    // in BUFFERING forever with no error. Retry prepare once, then
    // fail explicitly (LOAD_TIMEOUT) so the static cover returns.

    const val LOAD_RETRY_MS = 6000L
    const val LOAD_TIMEOUT_MS = 14000L

    enum class LoadAction { WAIT, RETRY, FAIL }

    fun loadAction(elapsedMs: Long, firstFrameRendered: Boolean, retries: Int): LoadAction {
        if (firstFrameRendered || elapsedMs < 0L) return LoadAction.WAIT
        if (elapsedMs >= LOAD_TIMEOUT_MS) return LoadAction.FAIL
        if (elapsedMs >= LOAD_RETRY_MS && retries < 1) return LoadAction.RETRY
        return LoadAction.WAIT
    }

    /**
     * Track-selection size cap for a cover rect. The cap is floored at
     * 1080x1080 so a small square/mini rect never excludes the only
     * 1080 rendition from adaptive selection, and rounded up to a
     * 240px bucket so per-frame rect changes during sheet drag /
     * carousel morph do not re-set track parameters (and re-init the
     * renderer) every frame.
     */
    fun trackCapForRect(widthPx: Int, heightPx: Int): Pair<Int, Int> {
        fun bucket(px: Int): Int {
            val floored = maxOf(px, 1080)
            return ((floored + 239) / 240) * 240
        }
        return bucket(widthPx) to bucket(heightPx)
    }

    /**
     * Effective display aspect (w/h) of a video frame: pixel aspect ratio
     * applied, 90/270 rotation metadata swaps the axes. 0 when unknown.
     */
    fun effectiveAspect(
        width: Int,
        height: Int,
        pixelWidthHeightRatio: Float,
        rotationDeg: Int,
    ): Float {
        if (width <= 0 || height <= 0) return 0f
        val par = if (pixelWidthHeightRatio > 0f) pixelWidthHeightRatio else 1f
        var aspect = width * par / height
        if (rotationDeg == 90 || rotationDeg == 270) aspect = 1f / aspect
        return aspect
    }

    data class AspectFitLayout(
        /** TextureView layout size (pre-rotation axes). */
        val layoutWidthPx: Int,
        val layoutHeightPx: Int,
        /** On-screen size after rotation: always inside the container. */
        val visualWidthPx: Int,
        val visualHeightPx: Int,
    )

    /**
     * Aspect-fit (object-fit: contain) layout, v2.6.3 user request
     * (replaces the v2.6.1 aspect-fill): the largest rect with the
     * video's aspect that fits entirely inside the container, centered
     * by the parent's gravity, so the whole frame is always visible
     * and the subject is never cropped. The remaining area shows the
     * blurred cover extension (WebView) or the palette gradient
     * (fullscreen backdrop) underneath. Never stretches. Floor (not
     * round) so a fractional pixel can never overflow and crop. Null
     * when the video aspect or container size is not known yet.
     */
    fun aspectFitLayout(
        containerWidthPx: Int,
        containerHeightPx: Int,
        videoAspect: Float,
        rotationDeg: Int,
    ): AspectFitLayout? {
        if (containerWidthPx <= 0 || containerHeightPx <= 0 || videoAspect <= 0f) return null
        val containerAspect = containerWidthPx.toFloat() / containerHeightPx.toFloat()
        val visualWidth: Int
        val visualHeight: Int
        if (videoAspect > containerAspect) {
            visualWidth = containerWidthPx
            visualHeight = kotlin.math.floor(containerWidthPx / videoAspect).toInt()
                .coerceAtLeast(1)
        } else {
            visualHeight = containerHeightPx
            visualWidth = kotlin.math.floor(containerHeightPx * videoAspect).toInt()
                .coerceAtLeast(1)
        }
        val rotated = rotationDeg == 90 || rotationDeg == 270
        return AspectFitLayout(
            layoutWidthPx = if (rotated) visualHeight else visualWidth,
            layoutHeightPx = if (rotated) visualWidth else visualHeight,
            visualWidthPx = visualWidth,
            visualHeightPx = visualHeight,
        )
    }

    /**
     * Whether a backdrop rendition is the tall (portrait) variant:
     * 1080x1440 = 0.75 or 1080x1920 = 0.5625, both < 0.9. Square and
     * landscape renditions take the centred aspect-fit path instead.
     */
    fun isTallBackdropVideo(videoAspect: Float): Boolean =
        videoAspect > 0f && videoAspect < 0.9f

    /**
     * Height of the tall backdrop rect (Apple Music treatment, v2.8.2):
     * full screen width, 3:4, pinned to the top — NOT an aspect-fill
     * fullscreen crop. The lower half of the screen is the mirrored
     * blurred extension + colour gradient (WebView UI layer), so the
     * video itself keeps its whole frame and subject uncropped.
     */
    fun backdropTallRectHeight(containerWidthPx: Int, containerHeightPx: Int): Int =
        minOf(containerHeightPx, containerWidthPx * 4 / 3)

    /**
     * Tall backdrop layout: aspect-fit (complete, uncropped) inside the
     * full-width 3:4 top rect. A 3:4 rendition fills it exactly; a
     * taller 9:16 rendition fits by height and centres horizontally.
     * The caller pins the TextureView to the top of the container.
     */
    fun backdropTallLayout(
        containerWidthPx: Int,
        containerHeightPx: Int,
        videoAspect: Float,
        rotationDeg: Int,
    ): AspectFitLayout? = aspectFitLayout(
        containerWidthPx,
        backdropTallRectHeight(containerWidthPx, containerHeightPx),
        videoAspect,
        rotationDeg,
    )
}
