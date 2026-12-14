package com.xhd2005.puretone.audio

import android.Manifest
import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.xhd2005.puretone.MainActivity
import com.xhd2005.puretone.plugins.EchoSystemPlugin
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * KuGou-Concept-style persistent controllable floating song-recognition orb (极速一键流).
 *
 * Lifecycle & Gesture Model:
 * - IDLE (docked 48dp glowing orb, ZERO microphone usage):
 *   - Single tap (230ms double-tap guard): starts [AudioMatchForegroundService] & expands into LISTENING pill.
 *   - Double tap: brings MIYIN to foreground (3-tier BAL-safe strategy) and opens the Audio Match panel.
 *   - Long press (550ms): expands compact confirmation pill [MENU] ("返回应用" / "关闭悬浮球" / "✕") to prevent accidental dismissal.
 * - LISTENING / PROBING (full-pill draggable capsule):
 *   - Live elapsed seconds + pulsing emerald indicator + "停止" (collapse to IDLE) + "返回" (bring MIYIN to front & open panel).
 * - MATCHED (compact result card):
 *   - Tap song title/artist header to bring MIYIN to front & open panel; drag anywhere on header; "✕" collapses to IDLE.
 *   - Actions: "播放", "收藏" (flips immediately to green "已收藏 ✓"), "再识".
 */
object AudioMatchOrbManager {

    enum class Phase {
        IDLE,
        MENU,
        LISTENING,
        PROBING,
        MATCHED,
        EMPTY,
        ERROR,
    }

    data class OrbState(
        val phase: Phase = Phase.IDLE,
        val durationMs: Long = 0L,
        val level: Double = 0.0,
        val title: String = "",
        val artist: String = "",
        val hash: String = "",
        val message: String = "",
        val favorited: Boolean = false,
    )

    private const val DOUBLE_TAP_WINDOW_MS = 230L
    private const val LONG_PRESS_TIMEOUT_MS = 550L
    private const val OPEN_APP_PENDING_INTENT_REQ = 4199

    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var persistentVisible = false

    private var appContext: Context? = null
    private var windowManager: WindowManager? = null
    private var rootContainer: FrameLayout? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var currentState: OrbState = OrbState()

    // References to live-updated widgets in LISTENING/PROBING mode to avoid rebuilding view every 500ms
    private var listeningLabelView: TextView? = null
    private var listeningDotView: View? = null
    private var pulseTick = 0

    private var autoCollapseRunnable: Runnable? = null
    private var pendingSingleTapRunnable: Runnable? = null
    private var lastIdleTapAtMs: Long = 0L

    fun hasOverlayPermission(context: Context): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    }

    fun isPersistentVisible(): Boolean = persistentVisible

    fun setVisible(context: Context, visible: Boolean): Boolean {
        val ctx = context.applicationContext
        appContext = ctx
        if (!visible) {
            persistentVisible = false
            mainHandler.post {
                cancelAutoCollapse()
                cancelPendingSingleTap()
                detachView()
                currentState = OrbState(phase = Phase.IDLE)
            }
            return true
        }
        if (!hasOverlayPermission(ctx)) {
            persistentVisible = false
            return false
        }
        persistentVisible = true
        mainHandler.post {
            ensureAttached(ctx)
            rebuildContentForCurrentState()
        }
        return true
    }

    fun updateState(
        context: Context,
        phaseRaw: String,
        title: String = "",
        artist: String = "",
        hash: String = "",
        durationMs: Long = 0L,
        message: String = "",
    ) {
        val ctx = context.applicationContext
        appContext = ctx
        val nextPhase = parsePhase(phaseRaw)
        mainHandler.post {
            cancelAutoCollapse()
            val prevPhase = currentState.phase
            val sameMatchedSong = nextPhase == Phase.MATCHED &&
                prevPhase == Phase.MATCHED &&
                hash.trim().isNotEmpty() &&
                hash.trim().equals(currentState.hash, ignoreCase = true)
            currentState = OrbState(
                phase = nextPhase,
                durationMs = durationMs.coerceAtLeast(0L),
                level = currentState.level,
                title = title.trim(),
                artist = artist.trim(),
                hash = hash.trim(),
                message = message.trim(),
                favorited = if (sameMatchedSong) currentState.favorited else false,
            )
            if (!persistentVisible) return@post
            if (!hasOverlayPermission(ctx)) {
                detachView()
                return@post
            }
            ensureAttached(ctx)
            if ((nextPhase == Phase.LISTENING || nextPhase == Phase.PROBING) &&
                (prevPhase == Phase.LISTENING || prevPhase == Phase.PROBING) &&
                listeningLabelView != null
            ) {
                updateListeningTextInPlace()
            } else {
                rebuildContentForCurrentState()
            }
            if (nextPhase == Phase.EMPTY || nextPhase == Phase.ERROR) {
                scheduleAutoCollapseToIdle(5500L)
            }
        }
    }

    fun updateListeningProgress(context: Context, durationMs: Long, level: Double) {
        val ctx = context.applicationContext
        appContext = ctx
        mainHandler.post {
            if (!persistentVisible) return@post
            val phase = currentState.phase
            if (phase != Phase.LISTENING && phase != Phase.PROBING) {
                currentState = currentState.copy(
                    phase = Phase.LISTENING,
                    durationMs = durationMs.coerceAtLeast(0L),
                    level = level.coerceIn(0.0, 1.0),
                )
                ensureAttached(ctx)
                rebuildContentForCurrentState()
                return@post
            }
            currentState = currentState.copy(
                durationMs = durationMs.coerceAtLeast(0L),
                level = level.coerceIn(0.0, 1.0),
            )
            updateListeningTextInPlace()
        }
    }

    fun onNativeCaptureStopped() {
        mainHandler.post {
            if (!persistentVisible) return@post
            if (currentState.phase == Phase.LISTENING || currentState.phase == Phase.PROBING) {
                currentState = OrbState(phase = Phase.IDLE)
                rebuildContentForCurrentState()
            }
        }
    }

    private fun cancelAutoCollapse() {
        autoCollapseRunnable?.let { mainHandler.removeCallbacks(it) }
        autoCollapseRunnable = null
    }

    private fun cancelPendingSingleTap() {
        pendingSingleTapRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSingleTapRunnable = null
    }

    private fun scheduleAutoCollapseToIdle(delayMs: Long) {
        cancelAutoCollapse()
        val r = Runnable {
            autoCollapseRunnable = null
            if (persistentVisible && (currentState.phase == Phase.EMPTY || currentState.phase == Phase.ERROR || currentState.phase == Phase.MENU)) {
                currentState = OrbState(phase = Phase.IDLE)
                rebuildContentForCurrentState()
            }
        }
        autoCollapseRunnable = r
        mainHandler.postDelayed(r, delayMs)
    }

    private fun parsePhase(raw: String): Phase {
        return when (raw.trim().lowercase()) {
            "listening" -> Phase.LISTENING
            "probing" -> Phase.PROBING
            "matched" -> Phase.MATCHED
            "empty" -> Phase.EMPTY
            "error" -> Phase.ERROR
            "menu" -> Phase.MENU
            else -> Phase.IDLE
        }
    }

    private fun ensureAttached(ctx: Context) {
        if (rootContainer != null) return
        if (!hasOverlayPermission(ctx)) return
        try {
            val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            windowManager = wm
            val density = ctx.resources.displayMetrics.density.coerceAtLeast(1f)
            val screenH = ctx.resources.displayMetrics.heightPixels

            val container = FrameLayout(ctx).apply {
                clipChildren = false
                clipToPadding = false
            }

            val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }

            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                layoutType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                val screenW = ctx.resources.displayMetrics.widthPixels
                val orbPx = (52 * density).roundToInt()
                x = (screenW - orbPx - (12 * density).roundToInt()).coerceAtLeast(0)
                y = (screenH * 0.38f).roundToInt()
            }

            wm.addView(container, params)
            rootContainer = container
            layoutParams = params
        } catch (_: Exception) {
            rootContainer = null
            layoutParams = null
        }
    }

    private fun detachView() {
        val view = rootContainer
        rootContainer = null
        layoutParams = null
        listeningLabelView = null
        listeningDotView = null
        if (view != null) {
            try {
                windowManager?.removeViewImmediate(view)
            } catch (_: Exception) {
            }
        }
    }

    private fun dp(ctx: Context, value: Float): Int {
        return (value * ctx.resources.displayMetrics.density).roundToInt()
    }

    private fun rebuildContentForCurrentState() {
        val ctx = appContext ?: return
        val root = rootContainer ?: return
        root.removeAllViews()
        listeningLabelView = null
        listeningDotView = null

        val content: View = when (currentState.phase) {
            Phase.IDLE -> buildIdleOrbView(ctx)
            Phase.MENU -> buildQuickMenuPillView(ctx)
            Phase.LISTENING, Phase.PROBING -> buildListeningPillView(ctx)
            Phase.MATCHED -> buildMatchedCardView(ctx)
            Phase.EMPTY, Phase.ERROR -> buildNoticePillView(ctx)
        }
        root.addView(content)
        clampWindowWithinScreen(ctx)
    }

    private fun updateListeningTextInPlace() {
        val label = listeningLabelView ?: return
        val sec = (currentState.durationMs / 1000L).coerceAtLeast(0L)
        label.text = if (currentState.phase == Phase.PROBING) {
            "比對中 ${sec}s"
        } else {
            "識曲中 ${sec}s"
        }
        pulseTick = (pulseTick + 1) % 2
        listeningDotView?.alpha = if (pulseTick == 0) 1.0f else 0.45f
    }

    private fun buildIdleOrbView(ctx: Context): View {
        val sizePx = dp(ctx, 48f)
        val wrapper = FrameLayout(ctx).apply {
            layoutParams = FrameLayout.LayoutParams(sizePx, sizePx)
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.parseColor("#4B7BFF"), Color.parseColor("#2A49B8")),
            ).apply {
                shape = GradientDrawable.OVAL
                setStroke(dp(ctx, 1.5f), Color.argb(190, 255, 255, 255))
            }
            elevation = dp(ctx, 7f).toFloat()
        }

        val glyph = OrbWaveGlyphView(ctx).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        wrapper.addView(glyph)

        attachDragAndClickTouchListener(
            target = wrapper,
            snapToEdge = true,
            onTap = { handleIdleOrbTap(ctx) },
            onLongPress = { openQuickMenuFromOrb() },
        )
        return wrapper
    }

    private fun handleIdleOrbTap(ctx: Context) {
        val now = android.os.SystemClock.uptimeMillis()
        if (pendingSingleTapRunnable != null && (now - lastIdleTapAtMs) <= DOUBLE_TAP_WINDOW_MS) {
            cancelPendingSingleTap()
            lastIdleTapAtMs = 0L
            bringAppToFront(ctx, openAudioMatchPanel = true)
            return
        }
        lastIdleTapAtMs = now
        cancelPendingSingleTap()
        val task = Runnable {
            pendingSingleTapRunnable = null
            lastIdleTapAtMs = 0L
            if (persistentVisible && currentState.phase == Phase.IDLE) {
                triggerStartRecognitionFromOrb(ctx)
            }
        }
        pendingSingleTapRunnable = task
        mainHandler.postDelayed(task, DOUBLE_TAP_WINDOW_MS)
    }

    private fun openQuickMenuFromOrb() {
        cancelPendingSingleTap()
        cancelAutoCollapse()
        currentState = currentState.copy(phase = Phase.MENU)
        rebuildContentForCurrentState()
        scheduleAutoCollapseToIdle(5000L)
    }

    private fun buildQuickMenuPillView(ctx: Context): View {
        val pill = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(ctx, 10f), dp(ctx, 8f), dp(ctx, 9f), dp(ctx, 8f))
            background = GradientDrawable().apply {
                setColor(Color.argb(244, 18, 25, 44))
                cornerRadius = dp(ctx, 24f).toFloat()
                setStroke(dp(ctx, 1.3f), Color.parseColor("#5C85FF"))
            }
            elevation = dp(ctx, 8f).toFloat()
        }

        val openAppBtn = createActionChip(
            ctx = ctx,
            label = "返回應用",
            bgColor = Color.parseColor("#4B7BFF"),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            collapseToIdle()
            bringAppToFront(ctx, openAudioMatchPanel = true)
        }

        val hideOrbBtn = createActionChip(
            ctx = ctx,
            label = "關閉懸浮球",
            bgColor = Color.parseColor("#E5484D"),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            setVisible(ctx, false)
            EchoSystemPlugin.dispatchAudioMatchOrbAction("dismiss")
        }

        val cancelBtn = TextView(ctx).apply {
            text = "✕"
            setTextColor(Color.argb(195, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(ctx, 5f), dp(ctx, 3f), dp(ctx, 4f), dp(ctx, 3f))
            setOnClickListener { collapseToIdle() }
        }

        pill.addView(openAppBtn)
        pill.addView(hideOrbBtn)
        pill.addView(cancelBtn)
        attachDragAndClickTouchListener(target = pill, snapToEdge = false, onTap = null, onLongPress = null)
        return pill
    }

    private fun buildListeningPillView(ctx: Context): View {
        val padH = dp(ctx, 12f)
        val padV = dp(ctx, 8f)
        val pill = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(padH, padV, dp(ctx, 9f), padV)
            background = GradientDrawable().apply {
                setColor(Color.argb(242, 18, 25, 44))
                cornerRadius = dp(ctx, 24f).toFloat()
                setStroke(dp(ctx, 1.5f), Color.parseColor("#5C85FF"))
            }
            elevation = dp(ctx, 8f).toFloat()
        }

        val dragZone = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(ctx, 2f), dp(ctx, 8f), dp(ctx, 2f))
        }

        val dotSize = dp(ctx, 8f)
        val dot = View(ctx).apply {
            layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply {
                marginEnd = dp(ctx, 7f)
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#34D399"))
            }
        }
        listeningDotView = dot

        val sec = (currentState.durationMs / 1000L).coerceAtLeast(0L)
        val statusText = TextView(ctx).apply {
            text = if (currentState.phase == Phase.PROBING) "比對中 ${sec}s" else "識曲中 ${sec}s"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
        }
        listeningLabelView = statusText
        dragZone.addView(dot)
        dragZone.addView(statusText)
        attachDragAndClickTouchListener(target = dragZone, snapToEdge = false, onTap = null, onLongPress = null)
        attachDragAndClickTouchListener(target = pill, snapToEdge = false, onTap = null, onLongPress = null)

        val stopBtn = createActionChip(
            ctx = ctx,
            label = "停止",
            bgColor = Color.parseColor("#E5484D"),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            triggerStopRecognitionFromOrb(ctx)
        }

        val backBtn = createActionChip(
            ctx = ctx,
            label = "返回",
            bgColor = Color.argb(66, 255, 255, 255),
            textColor = Color.WHITE,
            marginEndDp = 0f,
        ) {
            bringAppToFront(ctx, openAudioMatchPanel = true)
        }

        pill.addView(dragZone)
        pill.addView(stopBtn)
        pill.addView(backBtn)
        return pill
    }

    private fun buildMatchedCardView(ctx: Context): View {
        val maxW = min(dp(ctx, 286f), (ctx.resources.displayMetrics.widthPixels * 0.84f).roundToInt())
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = FrameLayout.LayoutParams(maxW, FrameLayout.LayoutParams.WRAP_CONTENT)
            setPadding(dp(ctx, 13f), dp(ctx, 10f), dp(ctx, 11f), dp(ctx, 10f))
            background = GradientDrawable().apply {
                setColor(Color.argb(246, 18, 25, 44))
                cornerRadius = dp(ctx, 18f).toFloat()
                setStroke(dp(ctx, 1.3f), Color.parseColor("#5C85FF"))
            }
            elevation = dp(ctx, 9f).toFloat()
        }

        val headerRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }

        val titleCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(ctx, 8f)
            }
        }
        val songTitle = TextView(ctx).apply {
            text = "♪ ${currentState.title.ifEmpty { "識別成功" }}"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val artistView = TextView(ctx).apply {
            val artistStr = currentState.artist.ifEmpty { "未知歌手" }
            text = "$artistStr · 點此回應用查看"
            setTextColor(Color.argb(185, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        titleCol.addView(songTitle)
        titleCol.addView(artistView)
        attachDragAndClickTouchListener(
            target = titleCol,
            snapToEdge = false,
            onTap = { bringAppToFront(ctx, openAudioMatchPanel = true) },
            onLongPress = null,
        )

        val collapseBtn = TextView(ctx).apply {
            text = "✕"
            setTextColor(Color.argb(190, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(ctx, 6f), dp(ctx, 4f), dp(ctx, 4f), dp(ctx, 4f))
            setOnClickListener { collapseToIdle() }
        }

        headerRow.addView(titleCol)
        headerRow.addView(collapseBtn)

        val actionsRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(ctx, 8f)
            }
        }

        val matchedHash = currentState.hash
        val playChip = createActionChip(
            ctx = ctx,
            label = "播放",
            bgColor = Color.parseColor("#4B7BFF"),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            EchoSystemPlugin.dispatchAudioMatchOrbAction("play", matchedHash)
            collapseToIdle()
        }
        val isFav = currentState.favorited
        val favChip = createActionChip(
            ctx = ctx,
            label = if (isFav) "已收藏 ✓" else "收藏",
            bgColor = if (isFav) Color.parseColor("#16A34A") else Color.argb(56, 255, 255, 255),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            if (!currentState.favorited) {
                currentState = currentState.copy(favorited = true)
                EchoSystemPlugin.dispatchAudioMatchOrbAction("favorite", matchedHash)
                rebuildContentForCurrentState()
            }
        }
        val retryChip = createActionChip(
            ctx = ctx,
            label = "再識",
            bgColor = Color.argb(56, 255, 255, 255),
            textColor = Color.WHITE,
            marginEndDp = 0f,
        ) {
            triggerStartRecognitionFromOrb(ctx)
        }

        actionsRow.addView(playChip)
        actionsRow.addView(favChip)
        actionsRow.addView(retryChip)

        card.addView(headerRow)
        card.addView(actionsRow)
        return card
    }

    private fun buildNoticePillView(ctx: Context): View {
        val pill = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(ctx, 12f), dp(ctx, 8f), dp(ctx, 9f), dp(ctx, 8f))
            background = GradientDrawable().apply {
                setColor(Color.argb(240, 22, 27, 42))
                cornerRadius = dp(ctx, 22f).toFloat()
                setStroke(dp(ctx, 1.2f), Color.argb(95, 255, 255, 255))
            }
            elevation = dp(ctx, 7f).toFloat()
        }

        val msgText = TextView(ctx).apply {
            text = currentState.message.ifEmpty {
                if (currentState.phase == Phase.EMPTY) "未識別到歌曲" else "識曲失敗"
            }
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, 0, dp(ctx, 8f), 0)
        }
        attachDragAndClickTouchListener(target = msgText, snapToEdge = false, onTap = null, onLongPress = null)
        attachDragAndClickTouchListener(target = pill, snapToEdge = false, onTap = null, onLongPress = null)

        val retryChip = createActionChip(
            ctx = ctx,
            label = "再識",
            bgColor = Color.parseColor("#4B7BFF"),
            textColor = Color.WHITE,
            marginEndDp = 6f,
        ) {
            triggerStartRecognitionFromOrb(ctx)
        }

        val closeChip = TextView(ctx).apply {
            text = "✕"
            setTextColor(Color.argb(190, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setPadding(dp(ctx, 4f), dp(ctx, 2f), dp(ctx, 4f), dp(ctx, 2f))
            setOnClickListener { collapseToIdle() }
        }

        pill.addView(msgText)
        pill.addView(retryChip)
        pill.addView(closeChip)
        return pill
    }

    private fun createActionChip(
        ctx: Context,
        label: String,
        bgColor: Int,
        textColor: Int,
        marginEndDp: Float,
        onClick: () -> Unit,
    ): TextView {
        return TextView(ctx).apply {
            text = label
            setTextColor(textColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(dp(ctx, 10f), dp(ctx, 5f), dp(ctx, 10f), dp(ctx, 5f))
            background = GradientDrawable().apply {
                setColor(bgColor)
                cornerRadius = dp(ctx, 14f).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                if (marginEndDp > 0f) marginEnd = dp(ctx, marginEndDp)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun triggerStartRecognitionFromOrb(ctx: Context) {
        val hasMic = ContextCompat.checkSelfPermission(
            ctx,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) {
            bringAppToFront(ctx, openAudioMatchPanel = true)
            EchoSystemPlugin.dispatchAudioMatchOrbAction("start")
            return
        }
        cancelAutoCollapse()
        currentState = OrbState(phase = Phase.LISTENING, durationMs = 0L)
        rebuildContentForCurrentState()
        try {
            AudioMatchForegroundService.startForegroundCapture(
                context = ctx,
                maxDurationMs = 16_000,
                showCapsule = false,
            )
        } catch (_: Exception) {
        }
        EchoSystemPlugin.dispatchAudioMatchOrbAction("start")
    }

    private fun triggerStopRecognitionFromOrb(ctx: Context) {
        cancelAutoCollapse()
        AudioMatchForegroundService.stopCapture(ctx)
        currentState = OrbState(phase = Phase.IDLE)
        rebuildContentForCurrentState()
        EchoSystemPlugin.dispatchAudioMatchOrbAction("stop")
    }

    private fun collapseToIdle() {
        cancelAutoCollapse()
        currentState = OrbState(phase = Phase.IDLE)
        rebuildContentForCurrentState()
    }

    /**
     * Bulletproof 3-tier foreground bring-to-front strategy for Android 8-15 & Chinese OEM ROMs
     * (HyperOS / ColorOS / OriginOS / OneUI) where raw background `startActivity()` is silently dropped:
     * 1. `ActivityManager.appTasks.moveToFront()` (instant & BAL-exempt for our live task with `REORDER_TASKS`);
     * 2. `PendingIntent.getActivity(...)` with Android 14+ `MODE_BACKGROUND_ACTIVITY_START_ALLOWED` opt-in;
     * 3. Fallback `ctx.startActivity(...)` with `REORDER_TO_FRONT | RESET_TASK_IF_NEEDED`.
     */
    private fun bringAppToFront(ctx: Context, openAudioMatchPanel: Boolean = true) {
        if (openAudioMatchPanel) {
            EchoSystemPlugin.dispatchAudioMatchOrbAction("open_app")
            EchoSystemPlugin.dispatchOpenPluginIntent("melune-audio-match")
        }

        // Tier 1: Reorder our existing task directly to foreground
        try {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val appTasks = am?.appTasks
            if (!appTasks.isNullOrEmpty()) {
                appTasks.first().moveToFront()
            }
        } catch (_: Exception) {
        }

        val openIntent = Intent(ctx, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED,
            )
            if (openAudioMatchPanel) {
                putExtra("openPluginId", "melune-audio-match")
            }
        }

        // Tier 2: PendingIntent with explicit Android 14+ BAL permission opt-in
        var launched = false
        try {
            val pending = PendingIntent.getActivity(
                ctx,
                OPEN_APP_PENDING_INTENT_REQ,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED,
                    )
                    .toBundle()
                pending.send(ctx, 0, null, null, null, null, opts)
            } else {
                pending.send()
            }
            launched = true
        } catch (_: Exception) {
        }

        // Tier 3: Direct startActivity fallback
        if (!launched) {
            try {
                ctx.startActivity(openIntent)
            } catch (_: Exception) {
            }
        }
    }

    private fun clampWindowWithinScreen(ctx: Context) {
        val root = rootContainer ?: return
        val params = layoutParams ?: return
        val wm = windowManager ?: return
        val screenW = ctx.resources.displayMetrics.widthPixels
        val screenH = ctx.resources.displayMetrics.heightPixels
        val marginX = dp(ctx, 10f)
        val marginTop = dp(ctx, 48f)
        val marginBottom = dp(ctx, 84f)
        params.y = params.y.coerceIn(marginTop, max(marginTop, screenH - marginBottom))
        if (currentState.phase == Phase.IDLE) {
            val orbPx = dp(ctx, 48f)
            val snapRight = params.x + orbPx / 2 >= screenW / 2
            params.x = if (snapRight) (screenW - orbPx - marginX).coerceAtLeast(marginX) else marginX
        } else {
            params.x = params.x.coerceIn(marginX, max(marginX, screenW - dp(ctx, 210f)))
        }
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Exception) {
        }
    }

    private fun attachDragAndClickTouchListener(
        target: View,
        snapToEdge: Boolean,
        onTap: (() -> Unit)?,
        onLongPress: (() -> Unit)?,
    ) {
        val touchSlop = ViewConfiguration.get(target.context).scaledTouchSlop
        var initialX = 0
        var initialY = 0
        var downX = 0f
        var downY = 0f
        var moved = false
        var longPressed = false
        var longPressTask: Runnable? = null

        fun cancelLongPress() {
            longPressTask?.let { mainHandler.removeCallbacks(it) }
            longPressTask = null
        }

        target.setOnTouchListener { _, event ->
            val root = rootContainer ?: return@setOnTouchListener false
            val params = layoutParams ?: return@setOnTouchListener false
            val wm = windowManager ?: return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    downX = event.rawX
                    downY = event.rawY
                    moved = false
                    longPressed = false
                    cancelLongPress()
                    if (onLongPress != null) {
                        val task = Runnable {
                            if (!moved) {
                                longPressed = true
                                onLongPress.invoke()
                            }
                        }
                        longPressTask = task
                        mainHandler.postDelayed(task, LONG_PRESS_TIMEOUT_MS)
                    }
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downX).roundToInt()
                    val dy = (event.rawY - downY).roundToInt()
                    if (abs(dx) > touchSlop || abs(dy) > touchSlop) {
                        moved = true
                        cancelLongPress()
                    }
                    if (moved) {
                        val screenW = target.resources.displayMetrics.widthPixels
                        val screenH = target.resources.displayMetrics.heightPixels
                        val marginTop = dp(target.context, 36f)
                        val marginBottom = dp(target.context, 64f)
                        params.x = (initialX + dx).coerceIn(0, max(0, screenW - root.width))
                        params.y = (initialY + dy).coerceIn(marginTop, max(marginTop, screenH - marginBottom))
                        try {
                            wm.updateViewLayout(root, params)
                        } catch (_: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    cancelLongPress()
                    if (moved && snapToEdge) {
                        val screenW = target.resources.displayMetrics.widthPixels
                        val marginX = dp(target.context, 10f)
                        val viewW = max(root.width, dp(target.context, 48f))
                        val snapRight = params.x + viewW / 2 >= screenW / 2
                        params.x = if (snapRight) (screenW - viewW - marginX).coerceAtLeast(marginX) else marginX
                        try {
                            wm.updateViewLayout(root, params)
                        } catch (_: Exception) {
                        }
                    } else if (!moved && !longPressed && event.actionMasked == MotionEvent.ACTION_UP) {
                        onTap?.invoke()
                    }
                    true
                }
                else -> false
            }
        }
    }

    /** Crisp 5-bar waveform glyph drawn in pure Canvas so it stays razor sharp at any DPI. */
    private class OrbWaveGlyphView(context: Context) : View(context) {
        private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.FILL
        }
        private val rect = RectF()
        private val heights = floatArrayOf(0.24f, 0.48f, 0.70f, 0.44f, 0.28f)

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return
            val barW = w * 0.068f
            val gap = w * 0.058f
            val totalW = heights.size * barW + (heights.size - 1) * gap
            val startX = (w - totalW) * 0.5f
            val centerY = h * 0.5f
            val radius = barW * 0.5f
            for (i in heights.indices) {
                val bh = h * heights[i] * 0.62f
                val left = startX + i * (barW + gap)
                rect.set(left, centerY - bh * 0.5f, left + barW, centerY + bh * 0.5f)
                canvas.drawRoundRect(rect, radius, radius, barPaint)
            }
        }
    }
}
