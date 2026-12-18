package com.xhd2005.puretone.plugins

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.graphics.Path
import android.graphics.RectF
import android.net.Uri
import android.view.Gravity
import android.view.MotionEvent
import android.graphics.SurfaceTexture
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import kotlin.math.roundToInt

/**
 * Native motion-cover player (v2.4).
 *
 * Apple animated covers are usually HEVC, which the Android WebView
 * cannot decode, so the cover video is played by Media3 ExoPlayer
 * (hardware HEVC / H.264, FFmpeg extension renderer as fallback) into a
 * TextureView overlaid exactly on top of the WebView cover rect. The JS
 * side (MotionCover.vue) tracks the cover's getBoundingClientRect every
 * animation frame while it moves (carousel swipe, sheet drag, mode
 * transitions) and forwards rect + alpha + badge rect here; this plugin
 * only positions/clips/plays.
 *
 * Overlay trade-offs handled here:
 * - Touch: the overlay never consumes touches (onTouchEvent /
 *   onInterceptTouchEvent return false, not clickable/focusable), so
 *   cover tap / swipe gestures reach the WebView underneath.
 * - Badges: the Hi-Res badge row sits inside the cover's bottom-right
 *   corner in the WebView, underneath this overlay. JS sends its rect
 *   and the overlay clips that rounded rect out of its own drawing, so
 *   the badge shows through a notch in the video instead of being
 *   covered. The heart-burst overlay is handled JS-side by hiding this
 *   overlay for its 650ms.
 * - Static cover: the overlay stays INVISIBLE until the first frame is
 *   rendered (and again on every source change / error), so the static
 *   artwork underneath shows instead of a black box.
 * - Local only: only content://, file:// and bare absolute paths are
 *   accepted; http(s) is rejected so a motion cover can never trigger
 *   network traffic. content:// is streamed in place (MediaStore /
 *   persisted SAF grant), never copied.
 *
 * v2.5 additions:
 * - Backdrop mode (immersive fullscreen): the overlay moves BEHIND the
 *   WebView and the WebView background goes transparent, so the video
 *   shows fullscreen while meta/controls and the gradient scrim
 *   composite over it in the WebView. This replaces the v2.4 clip
 *   notch that confined video to the sharp upper region. Since v2.6.3
 *   the video aspect-fits (whole frame, never cropped) and the area
 *   around it is filled by a darkened cover-palette gradient painted
 *   as the overlay background — never blank/white space.
 * - Preload: a second paused player prepares the next track's cover;
 *   show() swaps it in when the source matches, so a track switch does
 *   not pay decoder init + first-frame latency again.
 * - release() keeps the player warm (paused, hidden) instead of
 *   destroying it; only activity destroy tears players down.
 * - First-frame latency is measured (prepare -> onRenderedFirstFrame)
 *   and reported to JS as motionCoverFirstFrame.
 */
@CapacitorPlugin(name = "MotionCover")
class MotionCoverPlugin : Plugin() {

    private companion object {
        const val PAUSE_GRACE_MS = 450L
    }

    private var player: ExoPlayer? = null
    private var overlay: MotionCoverOverlayView? = null
    private var textureView: TextureView? = null

    // Preload slot: next track's cover, prepared and paused (v2.5).
    private var preloadPlayer: ExoPlayer? = null
    private var preloadSrc: String = ""
    private var preloadFirstFrame: Boolean = false

    private var backdropMode: Boolean = false
    // Owner-handoff grace (album header / mini player -> fullscreen):
    // the outgoing owner hides or deactivates a frame before the
    // incoming owner shows; pausing instantly made the cover stutter
    // or freeze mid-transition. Playback continues briefly while the
    // overlay itself already hides, and the incoming show cancels it.
    private var pauseGraceUntilMs: Long = 0L
    private val graceHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var backdropGradientKey: String = ""
    private var savedWebViewBg: Int? = null
    private var prepareStartedAtMs: Long = 0L

    private var currentOwner: String = ""
    private var currentPriority: Int = 0
    // Surface-claim registry (v2.8.4): every visible surface's last
    // show payload, so the highest-priority claim is always elected
    // and a leaving owner is replaced immediately (mini -> immersive
    // -> mini) instead of pausing at priority 0 with nobody promoted.
    private data class ClaimPayload(
        val owner: String,
        val src: String,
        val xCss: Double,
        val yCss: Double,
        val widthCss: Double,
        val heightCss: Double,
        val cornerRadiusCss: Double,
        val alpha: Double,
        val active: Boolean,
        val dpr: Double,
        val backdrop: Boolean,
        val backdropColors: List<String>,
        val priority: Int,
        val badgeCss: DoubleArray?,
        val seq: Long,
    )

    private val claims = LinkedHashMap<String, ClaimPayload>()
    private var claimSeq: Long = 0L
    private val takeoverLog = mutableListOf<String>()
    private var lastRejectedPair: String = ""
    // Load watchdog (v2.8.4): first-frame deadline with one retry.
    private var loadStartedAtMs: Long = 0L
    private var loadRetries: Int = 0
    private val watchdogHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var watchdogRunning: Boolean = false
    private var currentSrc: String = ""
    private var failedSrc: String = ""
    private var failedAtMs: Long = 0L
    // Set when the TextureView surface is destroyed / the overlay is
    // reparented; the next show() rebinds the player instead of
    // rendering into a dead surface (frozen static cover).
    private var needsSurfaceRebind: Boolean = false
    private var desiredVisible: Boolean = false
    private var desiredActive: Boolean = false
    private var lifecyclePaused: Boolean = false
    private var firstFrameRendered: Boolean = false
    private var lastError: String = ""
    private var lastErrorCode: String = ""
    private var lastRectCss: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0, 0.0)

    private var containerWidthPx: Int = 0
    private var containerHeightPx: Int = 0
    // Effective (rotation applied) w/h per player slot. v2.6.1: the
    // preload slot must remember its own aspect — its onVideoSizeChanged
    // fires while it is still the preload player, and after the swap no
    // new callback arrives, so the old code kept the previous track's
    // aspect (or none) and the video sat off-size instead of
    // aspect-fitting its rect.
    private var videoAspect: Float = 0f
    private var videoRotationDeg: Int = 0
    private var preloadVideoAspect: Float = 0f
    private var preloadVideoRotationDeg: Int = 0

    @PluginMethod
    fun show(call: PluginCall) {
        val data = call.data
        val owner = data.optString("owner", "")
        val src = data.optString("src", "").trim()
        val x = data.optDouble("x", 0.0)
        val y = data.optDouble("y", 0.0)
        val width = data.optDouble("width", 0.0)
        val height = data.optDouble("height", 0.0)
        val cornerRadius = data.optDouble("cornerRadius", 0.0)
        val alpha = data.optDouble("alpha", 1.0)
        val active = data.optBoolean("active", false)
        val visible = data.optBoolean("visible", true)
        val dpr = data.optDouble("dpr", 0.0)
        val badge = data.optJSONObject("badge")
        val backdrop = data.optBoolean("backdrop", false)
        val priority = data.optInt("priority", 0)
        val backdropColors = data.optJSONArray("backdropColors")?.let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                arr.optString(i).takeIf { it.isNotEmpty() }
            }
        } ?: emptyList()
        call.resolve()
        val act = activity ?: return
        act.runOnUiThread {
            runCatching {
                registerShow(
                    owner, src, x, y, width, height, cornerRadius, alpha,
                    active, visible, dpr, backdrop, backdropColors, priority,
                    badge?.let {
                        doubleArrayOf(
                            it.optDouble("x", 0.0),
                            it.optDouble("y", 0.0),
                            it.optDouble("width", 0.0),
                            it.optDouble("height", 0.0),
                            it.optDouble("radius", 0.0),
                        )
                    },
                )
            }.onFailure { emitError(owner, src, it.message ?: "motion cover failed") }
        }
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        val owner = call.data.optString("owner", "")
        call.resolve()
        activity?.runOnUiThread { removeClaim(owner, "hide") }
    }

    @PluginMethod
    fun release(call: PluginCall) {
        val owner = call.data.optString("owner", "")
        call.resolve()
        activity?.runOnUiThread {
            // v2.5: keep the player warm for the next open (decoder init
            // is the slow part). v2.8.4: releasing one surface promotes
            // the next registered claim instead of pausing outright.
            removeClaim(owner, "release")
        }
    }

    /** Prepares [src] in the paused preload player (next-track warm-up). */
    @PluginMethod
    fun preload(call: PluginCall) {
        val src = call.data.optString("src", "").trim()
        call.resolve()
        val act = activity ?: return
        act.runOnUiThread {
            runCatching { applyPreload(act, src) }
        }
    }

    /**
     * Diagnostic snapshot for the signal-path panel (v2.6.2): which
     * motion-cover file was found, whether the native player is
     * actually playing it, and where it is being shown — so a user
     * screenshot can pinpoint where it is stuck.
     */
    @PluginMethod
    fun getState(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.resolve(JSObject().put("supported", true).put("hasVideo", false))
            return
        }
        act.runOnUiThread {
            val src = currentSrc
            val uri = localUriOrNull(src)
            var fileName = ""
            var sizeBytes = -1L
            if (uri != null) {
                fileName = uri.lastPathSegment?.substringAfterLast('/') ?: ""
                sizeBytes = runCatching {
                    when (uri.scheme) {
                        "file" -> File(uri.path ?: "").length()
                        "content" -> act.contentResolver
                            .query(uri, arrayOf(android.provider.OpenableColumns.SIZE, android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
                            ?.use { cursor ->
                                if (cursor.moveToFirst()) {
                                    val nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                                    if (nameIdx >= 0) cursor.getString(nameIdx)?.let { fileName = it }
                                    val sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE)
                                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else -1L
                                } else -1L
                            } ?: -1L
                        else -> -1L
                    }
                }.getOrDefault(-1L)
            }
            val exo = player
            val videoFormat = exo?.videoFormat
            call.resolve(
                JSObject()
                    .put("supported", true)
                    .put("hasVideo", src.isNotEmpty())
                    .put("fileName", fileName)
                    .put("sizeBytes", sizeBytes)
                    .put("owner", currentOwner)
                    .put("desiredVisible", desiredVisible)
                    .put("desiredActive", desiredActive)
                    .put("overlayVisible", overlay?.visibility == View.VISIBLE)
                    .put("firstFrameRendered", firstFrameRendered)
                    .put("isPlaying", exo?.isPlaying ?: false)
                    .put("playbackState", exo?.playbackState ?: 0)
                    .put("playWhenReady", exo?.playWhenReady ?: false)
                    .put("backdrop", backdropMode)
                    .put("rectWidth", lastRectCss.getOrElse(2) { 0.0 })
                    .put("rectHeight", lastRectCss.getOrElse(3) { 0.0 })
                    .put("videoAspect", videoAspect.toDouble())
                    .put("videoMime", videoFormat?.sampleMimeType ?: "")
                    .put("videoCodecs", videoFormat?.codecs ?: "")
                    .put("videoWidth", videoFormat?.width ?: 0)
                    .put("videoHeight", videoFormat?.height ?: 0)
                    .put("failed", src.isNotEmpty() && src == failedSrc)
                    .put("error", lastError)
                    .put("errorCode", lastErrorCode)
                    .put("priority", currentPriority)
                    .put("srcScheme", uri?.scheme ?: "")
                    .put("rectX", lastRectCss.getOrElse(0) { 0.0 })
                    .put("rectY", lastRectCss.getOrElse(1) { 0.0 })
                    .put(
                        "videoTrackSelected",
                        exo?.currentTracks?.groups?.any { group ->
                            group.type == C.TRACK_TYPE_VIDEO && group.isSelected
                        } ?: false,
                    )
                    .put("positionMs", exo?.currentPosition?.coerceAtLeast(0L) ?: 0L)
                    .put(
                        "durationMs",
                        exo?.duration?.takeIf { it > 0L } ?: 0L,
                    )
                    .put(
                        "playbackStateName",
                        when (exo?.playbackState ?: 0) {
                            Player.STATE_IDLE -> "IDLE"
                            Player.STATE_BUFFERING -> "BUFFERING"
                            Player.STATE_READY -> "READY"
                            Player.STATE_ENDED -> "ENDED"
                            else -> "UNKNOWN"
                        },
                    )
                    .put("surfaceAvailable", textureView?.isAvailable ?: false)
                    .put(
                        "loadElapsedMs",
                        if (loadStartedAtMs > 0L && !firstFrameRendered) {
                            SystemClock.elapsedRealtime() - loadStartedAtMs
                        } else {
                            0L
                        },
                    )
                    .put("loadRetries", loadRetries)
                    .put(
                        "claims",
                        claims.values
                            .sortedByDescending { it.priority }
                            .joinToString("；") {
                                "${shortOwner(it.owner)}·${it.priority}" +
                                    if (it.active) "·播放中" else "·待命"
                            },
                    )
                    .put("takeoverLog", takeoverLog.joinToString(" / ")),
            )
        }
    }

    // -----------------------------------------------------------------
    // 抓取的動態封面快取（v2.8.1 第 19 條）
    //
    // 使用者主動按「抓動態封面」時，JS 先向第三方公開服務查到
    // Apple Music 動態封面的 HLS 清單，再把解析出的單檔 mp4
    // 網址交給這裡下載到 filesDir/animated-artwork。之後播放只
    // 讀本地檔（show() 的本地來源守衛不變），離線照樣動。
    // 寫不進專輯資料夾（SAF 授權範圍外）是預期行為，快取目錄
    // 加 JS 側 mapping 對應關係就是正式落點。
    // -----------------------------------------------------------------

    private val artworkExecutor = java.util.concurrent.Executors.newSingleThreadExecutor()

    private fun artworkCacheDir(): File =
        File(context.filesDir, "animated-artwork").apply { mkdirs() }

    /**
     * 下載一個 mp4 到快取目錄。只接受 https 與單純的 .mp4 檔名
     * （不含路徑分隔），上限 96MB，先寫 .part 再改名，
     * 中斷不會留下半成品被當成完整封面。
     */
    @PluginMethod
    fun downloadArtwork(call: PluginCall) {
        val url = call.data.optString("url", "").trim()
        val fileName = call.data.optString("fileName", "").trim()
        if (!url.startsWith("https://", ignoreCase = true)) {
            call.reject("artwork url must be https")
            return
        }
        if (!fileName.matches(Regex("[A-Za-z0-9._-]+\\.mp4"))) {
            call.reject("invalid artwork file name")
            return
        }
        artworkExecutor.execute {
            val dir = artworkCacheDir()
            val target = File(dir, fileName)
            val part = File(dir, "$fileName.part")
            try {
                val request = okhttp3.Request.Builder()
                    .url(url)
                    .header("User-Agent", "MIYIN-Android")
                    .build()
                okhttp3.OkHttpClient().newCall(request).execute().use { res ->
                    if (!res.isSuccessful) {
                        throw IllegalStateException("HTTP ${res.code}")
                    }
                    val body = res.body ?: throw IllegalStateException("empty body")
                    val maxBytes = 96L * 1024 * 1024
                    if (body.contentLength() > maxBytes) {
                        throw IllegalStateException("artwork too large")
                    }
                    var received = 0L
                    body.byteStream().use { input ->
                        java.io.BufferedOutputStream(
                            java.io.FileOutputStream(part), 64 * 1024,
                        ).use { output ->
                            val buf = ByteArray(32 * 1024)
                            while (true) {
                                val read = input.read(buf)
                                if (read <= 0) break
                                received += read
                                if (received > maxBytes) {
                                    throw IllegalStateException("artwork too large")
                                }
                                output.write(buf, 0, read)
                            }
                            output.flush()
                        }
                    }
                    if (received <= 0L) throw IllegalStateException("empty download")
                }
                if (target.exists()) target.delete()
                if (!part.renameTo(target)) {
                    part.copyTo(target, overwrite = true)
                    part.delete()
                }
                call.resolve(
                    JSObject()
                        .put("path", target.absolutePath)
                        .put("bytes", target.length()),
                )
            } catch (e: Exception) {
                runCatching { if (part.exists()) part.delete() }
                call.reject(e.message ?: "artwork download failed", e)
            }
        }
    }

    @PluginMethod
    fun clearArtworkCache(call: PluginCall) {
        artworkExecutor.execute {
            val dir = artworkCacheDir()
            var files = 0
            dir.listFiles()?.forEach { file ->
                if (file.isFile && file.delete()) files += 1
            }
            call.resolve(JSObject().put("cleared", true).put("files", files))
        }
    }

    @PluginMethod
    fun getArtworkCacheStats(call: PluginCall) {
        artworkExecutor.execute {
            val dir = artworkCacheDir()
            var files = 0
            var bytes = 0L
            dir.listFiles()?.forEach { file ->
                if (file.isFile && file.name.endsWith(".mp4")) {
                    files += 1
                    bytes += file.length()
                }
            }
            call.resolve(JSObject().put("files", files).put("bytes", bytes))
        }
    }

    override fun handleOnPause() {
        super.handleOnPause()
        lifecyclePaused = true
        applyPlaybackState()
    }

    override fun handleOnResume() {
        super.handleOnResume()
        lifecyclePaused = false
        applyPlaybackState()
    }

    override fun handleOnDestroy() {
        releaseAll()
        super.handleOnDestroy()
    }

    private fun logTakeover(entry: String) {
        takeoverLog.add(entry)
        while (takeoverLog.size > 6) takeoverLog.removeAt(0)
    }

    private fun shortOwner(owner: String): String =
        owner.removePrefix("motion-cover-").ifEmpty { "無" }

    /**
     * Registry arbitration (v2.8.4): register this surface's claim,
     * elect the highest-priority visible claim, and apply only the
     * elected payload. A lower-priority re-assert (mini behind the
     * sheet, album header, shelf preview) is recorded but never
     * steals or pauses the foreground surface; a higher-priority
     * surface appearing takes over immediately in the same call.
     */
    private fun registerShow(
        owner: String,
        src: String,
        xCss: Double,
        yCss: Double,
        widthCss: Double,
        heightCss: Double,
        cornerRadiusCss: Double,
        alpha: Double,
        active: Boolean,
        visible: Boolean,
        dpr: Double,
        backdrop: Boolean,
        backdropColors: List<String>,
        priority: Int,
        badgeCss: DoubleArray?,
    ) {
        if (owner.isEmpty()) return
        if (!visible) {
            removeClaim(owner, "hidden")
            return
        }
        val previous = claims[owner]
        // Bump the sequence only on a genuinely new claim shape, so
        // 500ms re-asserts from two same-priority surfaces cannot
        // flip-flop the election.
        val seq = if (previous == null ||
            previous.priority != priority ||
            previous.src != src ||
            previous.backdrop != backdrop
        ) {
            ++claimSeq
        } else {
            previous.seq
        }
        val claim = ClaimPayload(
            owner, src, xCss, yCss, widthCss, heightCss, cornerRadiusCss,
            alpha, active, dpr, backdrop, backdropColors, priority, badgeCss, seq,
        )
        claims[owner] = claim
        val elected = MotionCover.electOwner(
            claims.values.map {
                MotionCover.SurfaceClaim(it.owner, it.priority, true, it.active, it.seq)
            },
        ) ?: return
        if (elected.owner != owner) {
            val pair = "$owner<${elected.owner}"
            if (pair != lastRejectedPair) {
                lastRejectedPair = pair
                logTakeover(
                    "${shortOwner(owner)}($priority) 讓給 " +
                        "${shortOwner(elected.owner)}(${elected.priority})",
                )
            }
            return
        }
        lastRejectedPair = ""
        if (currentOwner.isNotEmpty() && currentOwner != owner) {
            logTakeover(
                "${shortOwner(currentOwner)}($currentPriority) → " +
                    "${shortOwner(owner)}($priority)",
            )
        }
        applyShowInternal(claim)
    }

    /**
     * A surface leaves (hide / release / obscured): drop its claim
     * and immediately promote the next highest-priority registered
     * surface, re-applying its stored payload so playback continues
     * on the same player/source without pausing. Only when no claim
     * remains does the overlay hide with the pause grace.
     */
    private fun removeClaim(owner: String, reason: String) {
        if (owner.isEmpty()) {
            claims.clear()
        } else {
            claims.remove(owner)
        }
        if (owner.isNotEmpty() && owner != currentOwner) return
        val next = MotionCover.electOwner(
            claims.values.map {
                MotionCover.SurfaceClaim(it.owner, it.priority, true, it.active, it.seq)
            },
        )
        val nextClaim = next?.let { claims[it.owner] }
        if (nextClaim != null) {
            logTakeover(
                "${shortOwner(owner)} 退場($reason) → " +
                    "${shortOwner(nextClaim.owner)}(${nextClaim.priority}) 接管",
            )
            applyShowInternal(nextClaim)
            return
        }
        if (currentOwner.isNotEmpty()) {
            logTakeover("${shortOwner(currentOwner)} 退場($reason)，無表面接管")
        }
        currentOwner = ""
        currentPriority = 0
        desiredVisible = false
        desiredActive = false
        beginPauseGrace()
        setBackdropMode(false)
        applyPlaybackState()
    }

    private fun applyShowInternal(claim: ClaimPayload) {
        val owner = claim.owner
        val src = claim.src
        val xCss = claim.xCss
        val yCss = claim.yCss
        val widthCss = claim.widthCss
        val heightCss = claim.heightCss
        val cornerRadiusCss = claim.cornerRadiusCss
        val alpha = claim.alpha
        val active = claim.active
        val visible = true
        val dpr = claim.dpr
        val backdrop = claim.backdrop
        val backdropColors = claim.backdropColors
        val priority = claim.priority
        val badgeCss = claim.badgeCss
        val act = activity ?: return
        val uri = localUriOrNull(src)
        if (uri == null || widthCss <= 0.0 || heightCss <= 0.0) {
            if (owner == currentOwner || currentOwner.isEmpty()) {
                desiredVisible = false
                desiredActive = false
                applyPlaybackState()
            }
            return
        }
        val wasActive = desiredVisible && desiredActive
        currentOwner = owner
        currentPriority = priority
        lastRectCss = doubleArrayOf(xCss, yCss, widthCss, heightCss)
        desiredVisible = visible
        desiredActive = active
        if (visible && active) {
            pauseGraceUntilMs = 0L
        } else if (wasActive) {
            beginPauseGrace()
        }
        setBackdropMode(backdrop)
        applyBackdropGradient(backdrop, backdropColors)

        val overlayView = ensureOverlay(act)
        val scale = if (dpr > 0.0) dpr else act.resources.displayMetrics.density.toDouble()
        // JS rects are CSS px relative to the WebView viewport; the
        // overlay lives in the decor view, so add the WebView's own
        // offset within the window (edge-to-edge: normally 0,0).
        val webViewLocation = IntArray(2)
        bridge?.webView?.getLocationInWindow(webViewLocation)
        val widthPx = (widthCss * scale).roundToInt().coerceAtLeast(1)
        val heightPx = (heightCss * scale).roundToInt().coerceAtLeast(1)
        containerWidthPx = widthPx
        containerHeightPx = heightPx
        val params = overlayView.layoutParams as? FrameLayout.LayoutParams
            ?: FrameLayout.LayoutParams(widthPx, heightPx)
        params.width = widthPx
        params.height = heightPx
        params.leftMargin = webViewLocation[0] + (xCss * scale).roundToInt()
        params.topMargin = webViewLocation[1] + (yCss * scale).roundToInt()
        overlayView.layoutParams = params
        overlayView.alpha = alpha.toFloat().coerceIn(0f, 1f)
        overlayView.setClip(
            cornerRadiusPx = (cornerRadiusCss * scale).toFloat(),
            badgeRectPx = badgeCss?.takeIf { it[2] > 0.0 && it[3] > 0.0 }?.let {
                RectF(
                    (it[0] * scale).toFloat(),
                    (it[1] * scale).toFloat(),
                    ((it[0] + it[2]) * scale).toFloat(),
                    ((it[1] + it[3]) * scale).toFloat(),
                )
            },
            badgeRadiusPx = ((badgeCss?.getOrNull(4) ?: 0.0) * scale).toFloat(),
        )
        applyTextureLayout()

        if (src != currentSrc) {
            if (src == preloadSrc && preloadPlayer != null && src != failedSrc) {
                // Swap the preloaded player in: its decoder is already
                // prepared, so the first frame is (nearly) instant. The
                // outgoing player becomes the preload slot for swipe-back.
                val outgoing = player
                val outgoingSrc = currentSrc
                val outgoingFirstFrame = firstFrameRendered
                val outgoingAspect = videoAspect
                val outgoingRotation = videoRotationDeg
                player = preloadPlayer
                preloadPlayer = outgoing
                preloadSrc = outgoingSrc
                preloadFirstFrame = outgoingFirstFrame
                videoAspect = preloadVideoAspect
                videoRotationDeg = preloadVideoRotationDeg
                preloadVideoAspect = outgoingAspect
                preloadVideoRotationDeg = outgoingRotation
                currentSrc = src
                // 預載播放器沒有掛 TextureView，它的「首幀」從未畫進
                // 目前 surface；換入後必須等 onRenderedFirstFrame 在
                // 目前 surface 真的畫出幀，才通知 JS 讓靜態封面退場。
                // 舊版直接補發就緒，JS 藏起靜態封面後只剩空白漸層。
                firstFrameRendered = false
                applyTextureLayout()
                preloadPlayer?.playWhenReady = false
                textureView?.let { tex ->
                    preloadPlayer?.clearVideoTextureView(tex)
                    player?.setVideoTextureView(tex)
                }
            } else {
                currentSrc = src
                lastError = ""
                lastErrorCode = ""
                firstFrameRendered = false
                // Unknown until onVideoSizeChanged (arrives before the
                // first frame); never lay the new video out with the
                // previous track's aspect.
                videoAspect = 0f
                videoRotationDeg = 0
                // Retry a failed source after the cooldown (or when a
                // new surface asks): the old latch made one transient
                // error kill that album's cover until app restart.
                if (src != failedSrc ||
                    MotionCover.retryDue(failedAtMs, SystemClock.elapsedRealtime())
                ) {
                    if (src == failedSrc) {
                        failedSrc = ""
                        failedAtMs = 0L
                    }
                    val exo = ensurePlayer(act)
                    prepareStartedAtMs = SystemClock.elapsedRealtime()
                    loadStartedAtMs = prepareStartedAtMs
                    loadRetries = 0
                    exo.setMediaItem(MediaItem.fromUri(uri))
                    exo.prepare()
                    scheduleLoadWatchdog()
                }
            }
        }
        if (src == currentSrc && src == failedSrc &&
            MotionCover.retryDue(failedAtMs, SystemClock.elapsedRealtime())
        ) {
            failedSrc = ""
            failedAtMs = 0L
            lastError = ""
            lastErrorCode = ""
            firstFrameRendered = false
            val exo = ensurePlayer(act)
            prepareStartedAtMs = SystemClock.elapsedRealtime()
            loadStartedAtMs = prepareStartedAtMs
            loadRetries = 0
            exo.setMediaItem(MediaItem.fromUri(uri))
            exo.prepare()
            scheduleLoadWatchdog()
        }
        // Rebind after surface teardown / reparenting (rotation,
        // backdrop switch): rendering into the dead surface froze the
        // cover on the static artwork.
        if (needsSurfaceRebind) {
            needsSurfaceRebind = false
            textureView?.let { tex -> player?.setVideoTextureView(tex) }
        }
        // Cap track selection near the on-screen size (floored and
        // bucketed, see MotionCover.trackCapForRect): multi-rendition
        // files pick a rendition that covers the rect without
        // re-setting parameters on every rect frame.
        player?.let { exo ->
            val (capWidth, capHeight) = MotionCover.trackCapForRect(widthPx, heightPx)
            val current = exo.trackSelectionParameters
            if (current.maxVideoWidth != capWidth || current.maxVideoHeight != capHeight) {
                exo.trackSelectionParameters = current.buildUpon()
                    .setMaxVideoSize(capWidth, capHeight)
                    .build()
            }
        }
        applyPlaybackState()
        // Same source, new owner/mode (album header -> immersive
        // backdrop, square -> tall surface): the first frame already
        // rendered, so onRenderedFirstFrame will not fire again.
        // Without re-emitting, the JS backdrop-ready gate never opens
        // and the static cover stays over the playing video.
        if (src == currentSrc && firstFrameRendered && src != failedSrc) {
            emitFirstFrame(owner, src, 0L)
        }
        // Owner 交接同來源但首幀未畫出：重綁 surface 並啟動看門狗，
        // 新表面必須真的起播，不能繼承舊表面的暫停／載入死狀態。
        if (src == currentSrc && !firstFrameRendered && src != failedSrc) {
            textureView?.let { tex -> player?.setVideoTextureView(tex) }
            if (loadStartedAtMs <= 0L) {
                loadStartedAtMs = SystemClock.elapsedRealtime()
            }
            scheduleLoadWatchdog()
            applyPlaybackState()
        }
    }

    /**
     * Backdrop mode placement (v2.5): behind the WebView content with a
     * transparent WebView background, or back on top with the original
     * background restored. Re-adding the overlay detaches the
     * TextureView surface, so the player is re-attached afterwards.
     */
    private fun setBackdropMode(enabled: Boolean) {
        if (enabled == backdropMode && overlay?.parent != null) return
        val act = activity ?: return
        val decor = act.window.decorView as ViewGroup
        val overlayView = ensureOverlay(act)
        backdropMode = enabled
        // Reparent 會銷毀並重建 TextureView surface：舊 surface 畫過的
        // 幀不算數。重置首幀旗標，JS 靜態封面繼續墊底，直到新
        // surface 真的畫出幀才補發就緒（暫停時尤其重要，舊版一進
        // 沉浸就藏起靜態封面、影片卻沒畫出來，只剩棕色空白）。
        firstFrameRendered = false
        (overlayView.parent as? ViewGroup)?.removeView(overlayView)
        if (enabled) {
            decor.addView(overlayView, 0, overlayView.layoutParams)
            bridge?.webView?.let { wv ->
                if (savedWebViewBg == null) {
                    savedWebViewBg =
                        (wv.background as? ColorDrawable)?.color ?: Color.TRANSPARENT
                }
                wv.setBackgroundColor(Color.TRANSPARENT)
            }
        } else {
            decor.addView(overlayView, overlayView.layoutParams)
            bridge?.webView?.let { wv ->
                savedWebViewBg?.let { wv.setBackgroundColor(it) }
            }
            savedWebViewBg = null
        }
        textureView?.let { tex -> player?.setVideoTextureView(tex) }
        needsSurfaceRebind = true
        overlayView.requestLayout()
        applyTextureLayout()
        applyPlaybackState()
    }

    /**
     * Palette-gradient extension behind the aspect-fit backdrop video
     * (v2.6.3): paints the overlay background with the cover palette
     * (darkened) so the letterbox area is a colour extension of the
     * artwork, never blank/white. Non-backdrop surfaces clear the
     * background so the blurred static cover in the WebView shows
     * through around the fitted video instead.
     */
    private fun applyBackdropGradient(backdrop: Boolean, colors: List<String>) {
        val overlayView = overlay ?: return
        val key = if (backdrop) colors.joinToString(",") else ""
        if (key == backdropGradientKey) return
        backdropGradientKey = key
        if (!backdrop) {
            overlayView.background = null
            return
        }
        val parsed = colors.mapNotNull { hex ->
            runCatching { Color.parseColor(hex) }.getOrNull()
        }.map { color ->
            Color.rgb(
                (Color.red(color) * 0.55f).toInt(),
                (Color.green(color) * 0.55f).toInt(),
                (Color.blue(color) * 0.55f).toInt(),
            )
        }
        val gradientColors = when {
            parsed.size >= 2 -> parsed.toIntArray()
            parsed.size == 1 -> intArrayOf(parsed[0], Color.rgb(11, 11, 14))
            else -> intArrayOf(Color.rgb(24, 26, 38), Color.rgb(11, 11, 14))
        }
        overlayView.background = GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            gradientColors,
        )
    }

    private fun applyPreload(act: android.app.Activity, src: String) {
        if (src.isEmpty() || src == currentSrc || src == preloadSrc || src == failedSrc) return
        // Do not allocate a second decoder while the foreground cover
        // is still starting: single-HEVC-decoder devices can fail the
        // foreground player, and preload is only an optimisation.
        if (currentSrc.isNotEmpty() && desiredActive && !firstFrameRendered) return
        val uri = localUriOrNull(src) ?: return
        val exo = preloadPlayer ?: createPlayer(act, isPreload = true).also { preloadPlayer = it }
        preloadSrc = src
        preloadFirstFrame = false
        preloadVideoAspect = 0f
        preloadVideoRotationDeg = 0
        exo.playWhenReady = false
        exo.setMediaItem(MediaItem.fromUri(uri))
        exo.prepare()
    }

    /**
     * Keep decoding briefly after the outgoing owner hides, so an
     * owner handoff (album header / mini player -> fullscreen, and
     * back) neither pauses nor restarts the same source. The overlay
     * still hides immediately; only the pause is deferred, and an
     * incoming active show cancels the grace.
     */
    private fun beginPauseGrace() {
        if (currentSrc.isEmpty() || currentSrc == failedSrc) return
        pauseGraceUntilMs = SystemClock.elapsedRealtime() + PAUSE_GRACE_MS
        graceHandler.postDelayed({ applyPlaybackState() }, PAUSE_GRACE_MS + 16L)
    }

    private fun applyPlaybackState() {
        val exo = player
        val playable = currentSrc.isNotEmpty() && currentSrc != failedSrc
        // v2.8.4 首幀死鎖修正：舊版 overlay 在首幀前 INVISIBLE，
        // TextureView surface 可能因此一直不就緒，解碼器等不到
        // surface 就永遠 BUFFERING、無首幀、無錯誤（真機「載入中」
        // 卡死）。TextureView 未畫幀時是透明的（isOpaque=false），
        // 直接 VISIBLE 不會遮住底下靜態封面，surface 才能建立。
        overlay?.visibility =
            if (desiredVisible && playable) View.VISIBLE else View.INVISIBLE
        val inGrace = SystemClock.elapsedRealtime() < pauseGraceUntilMs
        // 首幀前強制起播：音樂暫停／owner 交接瞬間 desiredActive
        // 為 false 時，paused prepare 可能不推首幀；先播到首幀
        // 畫出再依 desiredActive 暫停，交接不黑屏也不卡載入。
        val firstFrameBoost = desiredVisible && !firstFrameRendered
        exo?.playWhenReady =
            playable && !lifecyclePaused &&
            ((desiredVisible && (desiredActive || firstFrameBoost)) || inGrace)
    }

    /**
     * Load watchdog (v2.8.4): while a visible surface waits for the
     * first frame, check the deadline once a second. Retry prepare
     * once (surface rebind included), then fail with LOAD_TIMEOUT
     * so JS falls back to the static cover and diagnostics say why,
     * instead of BUFFERING forever with no error.
     */
    private fun scheduleLoadWatchdog() {
        if (watchdogRunning) return
        watchdogRunning = true
        watchdogHandler.postDelayed(object : Runnable {
            override fun run() {
                val waiting = desiredVisible && currentSrc.isNotEmpty() &&
                    currentSrc != failedSrc && !firstFrameRendered &&
                    currentOwner.isNotEmpty()
                if (!waiting) {
                    watchdogRunning = false
                    return
                }
                if (loadStartedAtMs <= 0L) {
                    loadStartedAtMs = SystemClock.elapsedRealtime()
                }
                val elapsed = SystemClock.elapsedRealtime() - loadStartedAtMs
                when (MotionCover.loadAction(elapsed, firstFrameRendered, loadRetries)) {
                    MotionCover.LoadAction.RETRY -> {
                        loadRetries += 1
                        logTakeover("首幀逾時 ${elapsed}ms，自動重試第 $loadRetries 次")
                        val uri = localUriOrNull(currentSrc)
                        val act = activity
                        if (uri != null && act != null) {
                            textureView?.let { tex -> player?.setVideoTextureView(tex) }
                            val exo = ensurePlayer(act)
                            prepareStartedAtMs = SystemClock.elapsedRealtime()
                            exo.setMediaItem(MediaItem.fromUri(uri))
                            exo.prepare()
                            applyPlaybackState()
                        }
                    }
                    MotionCover.LoadAction.FAIL -> {
                        watchdogRunning = false
                        failedSrc = currentSrc
                        failedAtMs = SystemClock.elapsedRealtime()
                        lastError = "載入逾時（${elapsed}ms，已重試 $loadRetries 次）"
                        lastErrorCode = "LOAD_TIMEOUT"
                        logTakeover("載入逾時退回靜態封面（${elapsed}ms）")
                        emitError(currentOwner, currentSrc, "LOAD_TIMEOUT: $lastError")
                        applyPlaybackState()
                        return
                    }
                    MotionCover.LoadAction.WAIT -> Unit
                }
                watchdogHandler.postDelayed(this, 1000L)
            }
        }, 1000L)
    }

    private fun ensureOverlay(act: android.app.Activity): MotionCoverOverlayView {
        overlay?.let { existing ->
            if (existing.parent != null) return existing
        }
        val decor = act.window.decorView as ViewGroup
        backdropGradientKey = ""
        // 全新 overlay／surface 尚未畫出任何幀，首幀旗標一併重置。
        firstFrameRendered = false
        val container = MotionCoverOverlayView(act)
        val texture = TextureView(act).apply {
            isOpaque = false
            isClickable = false
            isFocusable = false
            // Re-adding the overlay (backdrop switch on rotation, decor
            // reparenting) destroys and recreates the surface; without
            // re-attaching, ExoPlayer keeps rendering into the dead
            // surface and the cover freezes on the static artwork —
            // the landscape "video never moves" report (v2.6.1).
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(
                    surface: SurfaceTexture,
                    width: Int,
                    height: Int,
                ) {
                    player?.setVideoTextureView(this@apply)
                    applyTextureLayout()
                    applyPlaybackState()
                }

                override fun onSurfaceTextureSizeChanged(
                    surface: SurfaceTexture,
                    width: Int,
                    height: Int,
                ) {
                    applyTextureLayout()
                }

                override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                    needsSurfaceRebind = true
                    // Surface 已死，畫面上的幀跟著消失：首幀旗標退回，
                    // JS 心跳停止後靜態封面自動退回墊底，不留空白。
                    firstFrameRendered = false
                    applyPlaybackState()
                    return true
                }

                override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
            }
        }
        container.addView(
            texture,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER,
            ),
        )
        container.visibility = View.INVISIBLE
        if (backdropMode) {
            decor.addView(container, 0, FrameLayout.LayoutParams(1, 1))
        } else {
            decor.addView(
                container,
                FrameLayout.LayoutParams(1, 1),
            )
        }
        overlay = container
        textureView = texture
        player?.setVideoTextureView(texture)
        return container
    }

    private fun ensurePlayer(act: android.app.Activity): ExoPlayer {
        player?.let { return it }
        val exo = createPlayer(act, isPreload = false)
        textureView?.let { exo.setVideoTextureView(it) }
        player = exo
        return exo
    }

    private fun createPlayer(act: android.app.Activity, isPreload: Boolean): ExoPlayer {
        val renderersFactory = DefaultRenderersFactory(act)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            // Hardware HEVC/H.264 first; FFmpeg extension only as fallback.
            .setEnableDecoderFallback(true)
        val loadControl = DefaultLoadControl.Builder()
            // Local file: start on a sliver of buffer (v2.5 loading:
            // 250ms to first frame instead of 500ms) and never buffer a
            // 90MB 2160p cover wholesale.
            .setBufferDurationsMs(1000, 4000, 250, 500)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()
        val exo = ExoPlayer.Builder(act, renderersFactory)
            .setLoadControl(loadControl)
            .build()
        exo.repeatMode = Player.REPEAT_MODE_ALL
        exo.volume = 0f
        exo.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        exo.addListener(object : Player.Listener {
            override fun onRenderedFirstFrame() {
                // The listener follows its player across preload swaps:
                // identity decides which slot's flag it sets.
                if (exo === player) {
                    firstFrameRendered = true
                    // A rendered frame supersedes any earlier transient
                    // error; diagnostics must not keep reporting it.
                    lastError = ""
                    lastErrorCode = ""
                    val elapsed =
                        if (prepareStartedAtMs > 0L) {
                            SystemClock.elapsedRealtime() - prepareStartedAtMs
                        } else {
                            0L
                        }
                    prepareStartedAtMs = 0L
                    emitFirstFrame(currentOwner, currentSrc, elapsed)
                    applyTextureLayout()
                    applyPlaybackState()
                } else if (exo === preloadPlayer) {
                    preloadFirstFrame = true
                }
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width <= 0 || videoSize.height <= 0) return
                val rotation = videoSize.unappliedRotationDegrees
                val aspect = MotionCover.effectiveAspect(
                    videoSize.width,
                    videoSize.height,
                    videoSize.pixelWidthHeightRatio,
                    rotation,
                )
                if (exo === player) {
                    videoAspect = aspect
                    videoRotationDeg = rotation
                    applyTextureLayout()
                } else if (exo === preloadPlayer) {
                    // Remembered for the swap; no callback re-fires then.
                    preloadVideoAspect = aspect
                    preloadVideoRotationDeg = rotation
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                if (exo === player) {
                    firstFrameRendered = false
                    failedSrc = currentSrc
                    failedAtMs = SystemClock.elapsedRealtime()
                    lastError = error.message ?: "playback error"
                    lastErrorCode = error.errorCodeName
                    emitError(
                        currentOwner,
                        currentSrc,
                        "${error.errorCodeName}: ${error.message ?: "playback error"}",
                    )
                    applyPlaybackState()
                } else if (exo === preloadPlayer) {
                    // Preload failure is silent: show() will retry in the
                    // primary player and surface the error then.
                    preloadSrc = ""
                    preloadFirstFrame = false
                }
            }
        })
        return exo
    }

    /**
     * Aspect-fit (object-fit: contain) for every surface — fullscreen
     * backdrop, landscape card, square cover, 3D/shelf/stack centre,
     * album header (v2.6.3, replaces aspect-fill): size the TextureView
     * to the largest rect with the video's aspect that fits inside the
     * container, centered, so the whole frame shows and nothing is
     * cropped; the remaining area is the blurred cover extension /
     * palette gradient underneath. Recomputed on every rect change
     * (rotation / foldable resize arrives as a new JS rect) and on
     * every video-size change. LayoutParams are only replaced when the
     * size actually changes, so per-frame rect updates never resize
     * the surface needlessly.
     */
    private fun applyTextureLayout() {
        val texture = textureView ?: return
        if (containerWidthPx <= 0 || containerHeightPx <= 0) return
        // Portrait immersive backdrop with a tall rendition: full-width
        // 3:4 rect pinned to the top, complete frame uncropped (Apple
        // Music treatment); the mirrored blurred extension + gradient
        // below it are the WebView UI layer's job. Square / landscape
        // renditions and every framed cover aspect-fit centred.
        val tallBackdrop = backdropMode && MotionCover.isTallBackdropVideo(videoAspect)
        val fit = if (tallBackdrop) {
            MotionCover.backdropTallLayout(
                containerWidthPx,
                containerHeightPx,
                videoAspect,
                videoRotationDeg,
            )
        } else {
            MotionCover.aspectFitLayout(
                containerWidthPx,
                containerHeightPx,
                videoAspect,
                videoRotationDeg,
            )
        }
        val targetGravity = if (tallBackdrop) {
            Gravity.TOP or Gravity.CENTER_HORIZONTAL
        } else {
            Gravity.CENTER
        }
        val targetWidth = fit?.layoutWidthPx ?: ViewGroup.LayoutParams.MATCH_PARENT
        val targetHeight = fit?.layoutHeightPx ?: ViewGroup.LayoutParams.MATCH_PARENT
        val current = texture.layoutParams as? FrameLayout.LayoutParams
        if (current == null ||
            current.width != targetWidth ||
            current.height != targetHeight ||
            current.gravity != targetGravity
        ) {
            texture.layoutParams = FrameLayout.LayoutParams(
                targetWidth,
                targetHeight,
                targetGravity,
            )
        }
        texture.rotation = if (fit != null) videoRotationDeg.toFloat() else 0f
    }

    private fun releaseAll() {
        setBackdropMode(false)
        player?.let { exo ->
            textureView?.let { exo.clearVideoTextureView(it) }
            exo.release()
        }
        player = null
        preloadPlayer?.release()
        preloadPlayer = null
        preloadSrc = ""
        preloadFirstFrame = false
        overlay?.let { (it.parent as? ViewGroup)?.removeView(it) }
        overlay = null
        textureView = null
        claims.clear()
        takeoverLog.clear()
        currentOwner = ""
        currentPriority = 0
        currentSrc = ""
        failedSrc = ""
        failedAtMs = 0L
        needsSurfaceRebind = false
        desiredVisible = false
        desiredActive = false
        firstFrameRendered = false
        videoAspect = 0f
        videoRotationDeg = 0
        preloadVideoAspect = 0f
        preloadVideoRotationDeg = 0
    }

    private fun emitFirstFrame(owner: String, src: String, firstFrameMs: Long) {
        notifyListeners(
            "motionCoverFirstFrame",
            JSObject()
                .put("owner", owner)
                .put("src", src)
                .put("firstFrameMs", firstFrameMs),
        )
    }

    private fun emitError(owner: String, src: String, message: String) {
        notifyListeners(
            "motionCoverError",
            JSObject()
                .put("owner", owner)
                .put("src", src)
                .put("message", message),
        )
    }

    /** Local sources only — a motion cover must never hit the network. */
    private fun localUriOrNull(src: String): Uri? {
        if (src.isEmpty()) return null
        return when {
            src.startsWith("content://", ignoreCase = true) -> Uri.parse(src)
            src.startsWith("file://", ignoreCase = true) -> Uri.parse(src)
            src.startsWith("/") -> Uri.fromFile(File(src))
            else -> null
        }
    }
}

/**
 * Overlay container: clips its child TextureView to the cover's rounded
 * rect minus the badge notch, and never intercepts touches so cover
 * gestures fall through to the WebView below.
 */
private class MotionCoverOverlayView(context: Context) : FrameLayout(context) {

    private var cornerRadiusPx: Float = 0f
    private var badgeRectPx: RectF? = null
    private var badgeRadiusPx: Float = 0f
    private val clipPath = Path()
    private var clipDirty: Boolean = true

    init {
        isClickable = false
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    fun setClip(cornerRadiusPx: Float, badgeRectPx: RectF?, badgeRadiusPx: Float) {
        if (cornerRadiusPx == this.cornerRadiusPx &&
            badgeRectPx == this.badgeRectPx &&
            badgeRadiusPx == this.badgeRadiusPx
        ) {
            return
        }
        this.cornerRadiusPx = cornerRadiusPx
        this.badgeRectPx = badgeRectPx
        this.badgeRadiusPx = badgeRadiusPx
        clipDirty = true
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        clipDirty = true
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (clipDirty) {
            clipPath.reset()
            clipPath.addRoundRect(
                RectF(0f, 0f, width.toFloat(), height.toFloat()),
                cornerRadiusPx,
                cornerRadiusPx,
                Path.Direction.CW,
            )
            badgeRectPx?.let { badge ->
                val badgePath = Path()
                badgePath.addRoundRect(badge, badgeRadiusPx, badgeRadiusPx, Path.Direction.CW)
                clipPath.op(badgePath, Path.Op.DIFFERENCE)
            }
            clipDirty = false
        }
        canvas.save()
        canvas.clipPath(clipPath)
        super.dispatchDraw(canvas)
        canvas.restore()
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = false

    override fun onTouchEvent(event: MotionEvent): Boolean = false
}
