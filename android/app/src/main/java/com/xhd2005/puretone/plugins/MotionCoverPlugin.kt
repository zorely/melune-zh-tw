package com.xhd2005.puretone.plugins

import android.content.Context
import android.graphics.Canvas
import android.graphics.Path
import android.graphics.RectF
import android.net.Uri
import android.view.Gravity
import android.view.MotionEvent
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
 */
@CapacitorPlugin(name = "MotionCover")
class MotionCoverPlugin : Plugin() {

    private var player: ExoPlayer? = null
    private var overlay: MotionCoverOverlayView? = null
    private var textureView: TextureView? = null

    private var currentOwner: String = ""
    private var currentSrc: String = ""
    private var failedSrc: String = ""
    private var desiredVisible: Boolean = false
    private var desiredActive: Boolean = false
    private var lifecyclePaused: Boolean = false
    private var firstFrameRendered: Boolean = false

    private var containerWidthPx: Int = 0
    private var containerHeightPx: Int = 0
    private var videoAspect: Float = 0f // effective (rotation applied) w/h
    private var videoRotationDeg: Int = 0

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
        call.resolve()
        val act = activity ?: return
        act.runOnUiThread {
            runCatching {
                applyShow(
                    owner, src, x, y, width, height, cornerRadius, alpha,
                    active, visible, dpr,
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
        activity?.runOnUiThread {
            if (owner.isNotEmpty() && owner != currentOwner) return@runOnUiThread
            desiredVisible = false
            desiredActive = false
            applyPlaybackState()
        }
    }

    @PluginMethod
    fun release(call: PluginCall) {
        val owner = call.data.optString("owner", "")
        call.resolve()
        activity?.runOnUiThread {
            if (owner.isNotEmpty() && owner != currentOwner) return@runOnUiThread
            releaseAll()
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

    private fun applyShow(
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
        badgeCss: DoubleArray?,
    ) {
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
        currentOwner = owner
        desiredVisible = visible
        desiredActive = active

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
            currentSrc = src
            firstFrameRendered = false
            if (src != failedSrc) {
                val exo = ensurePlayer(act)
                exo.setMediaItem(MediaItem.fromUri(uri))
                exo.prepare()
            }
        }
        applyPlaybackState()
    }

    private fun applyPlaybackState() {
        val exo = player
        val playable = currentSrc.isNotEmpty() && currentSrc != failedSrc
        overlay?.visibility =
            if (desiredVisible && firstFrameRendered && playable) View.VISIBLE else View.INVISIBLE
        exo?.playWhenReady = desiredVisible && desiredActive && !lifecyclePaused && playable
    }

    private fun ensureOverlay(act: android.app.Activity): MotionCoverOverlayView {
        overlay?.let { existing ->
            if (existing.parent != null) return existing
        }
        val decor = act.window.decorView as ViewGroup
        val container = MotionCoverOverlayView(act)
        val texture = TextureView(act).apply {
            isOpaque = false
            isClickable = false
            isFocusable = false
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
        decor.addView(
            container,
            FrameLayout.LayoutParams(1, 1),
        )
        overlay = container
        textureView = texture
        player?.setVideoTextureView(texture)
        return container
    }

    private fun ensurePlayer(act: android.app.Activity): ExoPlayer {
        player?.let { return it }
        val renderersFactory = DefaultRenderersFactory(act)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
        val loadControl = DefaultLoadControl.Builder()
            // Local file: a few seconds of buffer is plenty and keeps a
            // 90MB 2160p cover from being buffered wholesale.
            .setBufferDurationsMs(1500, 5000, 500, 1000)
            .build()
        val exo = ExoPlayer.Builder(act, renderersFactory)
            .setLoadControl(loadControl)
            .build()
        exo.repeatMode = Player.REPEAT_MODE_ALL
        exo.volume = 0f
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        exo.addListener(object : Player.Listener {
            override fun onRenderedFirstFrame() {
                firstFrameRendered = true
                applyPlaybackState()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width <= 0 || videoSize.height <= 0) return
                videoRotationDeg = videoSize.unappliedRotationDegrees
                var aspect = videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height
                if (videoRotationDeg == 90 || videoRotationDeg == 270) {
                    aspect = 1f / aspect
                }
                videoAspect = aspect
                applyTextureLayout()
            }

            override fun onPlayerError(error: PlaybackException) {
                failedSrc = currentSrc
                emitError(currentOwner, currentSrc, error.message ?: "playback error")
                applyPlaybackState()
            }
        })
        textureView?.let { exo.setVideoTextureView(it) }
        player = exo
        return exo
    }

    /**
     * object-fit: cover — size the TextureView to the smallest rect with
     * the video's aspect that covers the container, centered; the
     * container clip crops the overflow. Rotation metadata (rare on
     * Apple covers, which store portrait pixels) is applied as a view
     * rotation with swapped layout dims.
     */
    private fun applyTextureLayout() {
        val texture = textureView ?: return
        if (containerWidthPx <= 0 || containerHeightPx <= 0) return
        if (videoAspect <= 0f) {
            texture.layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER,
            )
            texture.rotation = 0f
            return
        }
        val containerAspect = containerWidthPx.toFloat() / containerHeightPx.toFloat()
        val visualWidth: Int
        val visualHeight: Int
        if (videoAspect > containerAspect) {
            visualHeight = containerHeightPx
            visualWidth = (containerHeightPx * videoAspect).roundToInt()
        } else {
            visualWidth = containerWidthPx
            visualHeight = (containerWidthPx / videoAspect).roundToInt()
        }
        val rotated = videoRotationDeg == 90 || videoRotationDeg == 270
        texture.layoutParams = FrameLayout.LayoutParams(
            if (rotated) visualHeight else visualWidth,
            if (rotated) visualWidth else visualHeight,
            Gravity.CENTER,
        )
        texture.rotation = videoRotationDeg.toFloat()
    }

    private fun releaseAll() {
        player?.let { exo ->
            textureView?.let { exo.clearVideoTextureView(it) }
            exo.release()
        }
        player = null
        overlay?.let { (it.parent as? ViewGroup)?.removeView(it) }
        overlay = null
        textureView = null
        currentOwner = ""
        currentSrc = ""
        failedSrc = ""
        desiredVisible = false
        desiredActive = false
        firstFrameRendered = false
        videoAspect = 0f
        videoRotationDeg = 0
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
