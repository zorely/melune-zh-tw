package com.xhd2005.puretone.plugins

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.media.MediaMetadataRetriever
import android.media.MediaScannerConnection
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Size
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import androidx.activity.result.ActivityResult
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.xhd2005.puretone.BuildConfig
import com.xhd2005.puretone.audio.AudioMatchForegroundService
import com.xhd2005.puretone.audio.AudioMatchOrbManager
import com.xhd2005.puretone.audio.AudioMatchRecorder
import com.xhd2005.puretone.overlay.DesktopLyricsOverlayManager
import com.xhd2005.puretone.player.CueSheet
import com.xhd2005.puretone.player.DeviceRom
import com.xhd2005.puretone.player.DlnaController
import com.xhd2005.puretone.player.DlnaProtocol
import com.xhd2005.puretone.player.format.AsfWmaProbe
import com.xhd2005.puretone.player.DeviceRomDetector
import com.xhd2005.puretone.player.EchoPlaybackService
import com.xhd2005.puretone.ui.FluidTransitionCurtainView
import com.xhd2005.puretone.ui.QrScannerActivity
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private class PureToneKvDbHelper(context: Context) :
    SQLiteOpenHelper(context, "puretone_kv.db", null, 1) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS kv_store (
                k TEXT PRIMARY KEY NOT NULL,
                v TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
}

/**
 * Hardware-backed Android Keystore AES-256-GCM cipher for sensitive KV keys (e.g. `accounts.v1`).
 * Seamlessly reads legacy plaintext values from v2.4.11 and earlier, flagging them for silent
 * background migration, and falls back gracefully on broken OEM Keystore implementations.
 */
private object SensitiveKvCipher {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "melune_kv_master_key_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_IV_LEN = 12
    private const val GCM_TAG_BITS = 128
    const val ENC_PREFIX = "ptenc:v1:"

    @Synchronized
    private fun getOrCreateKey(): SecretKey? {
        return try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
            if (existing != null) return existing

            val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            val spec = KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            kg.init(spec)
            kg.generateKey()
        } catch (_: Exception) {
            null
        }
    }

    fun encrypt(plain: String): String {
        if (plain.isEmpty()) return plain
        return try {
            val key = getOrCreateKey() ?: return plain
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            if (iv == null || iv.size != GCM_IV_LEN) return plain
            val cipherBytes = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(GCM_IV_LEN + cipherBytes.size)
            System.arraycopy(iv, 0, combined, 0, GCM_IV_LEN)
            System.arraycopy(cipherBytes, 0, combined, GCM_IV_LEN, cipherBytes.size)
            ENC_PREFIX + Base64.encodeToString(combined, Base64.NO_WRAP)
        } catch (_: Exception) {
            // Graceful fallback on exotic ROM Keystore failures so accounts are never lost
            plain
        }
    }

    /**
     * Returns `(decodedValue, needsMigration)`.
     * Legacy unencrypted values are returned losslessly with `needsMigration = true`.
     */
    fun decrypt(stored: String): Pair<String?, Boolean> {
        if (!stored.startsWith(ENC_PREFIX)) {
            return stored to true
        }
        return try {
            val key = getOrCreateKey() ?: return null to false
            val payload = Base64.decode(stored.substring(ENC_PREFIX.length), Base64.NO_WRAP)
            if (payload.size <= GCM_IV_LEN) return null to false
            val iv = payload.copyOfRange(0, GCM_IV_LEN)
            val cipherBytes = payload.copyOfRange(GCM_IV_LEN, payload.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            val plainBytes = cipher.doFinal(cipherBytes)
            String(plainBytes, Charsets.UTF_8) to false
        } catch (_: Exception) {
            null to false
        }
    }
}

@CapacitorPlugin(
    name = "EchoSystem",
    permissions = [
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
        // READ_MEDIA_VIDEO rides along so the local scan can find album
        // motion-cover videos in the same folders; audio alone still
        // grants the scan (video denial only disables motion covers).
        Permission(
            strings = [Manifest.permission.READ_MEDIA_AUDIO, Manifest.permission.READ_MEDIA_VIDEO],
            alias = "audioMedia",
        ),
        Permission(strings = [Manifest.permission.READ_MEDIA_VIDEO], alias = "videoMedia"),
        Permission(strings = [Manifest.permission.READ_EXTERNAL_STORAGE], alias = "legacyStorage"),
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
    ],
)
class EchoSystemPlugin : Plugin() {

    private lateinit var dbHelper: PureToneKvDbHelper
    private val uiHandler = Handler(Looper.getMainLooper())
    private val audioMatchRecorder: AudioMatchRecorder
        get() = AudioMatchForegroundService.sharedRecorder
    private val orientationTransitionSeq = AtomicInteger(0)
    private var orientationCurtainView: FluidTransitionCurtainView? = null
    private var curtainAutoDismissRunnable: Runnable? = null
    private var pendingOrientationResolver: (() -> Unit)? = null
    private val updateExecutor = Executors.newSingleThreadExecutor()
    private val ioExecutor = Executors.newSingleThreadExecutor()

    // Background cover/tag backfill: scan-time extraction is budget-capped
    // (count + deadline) to keep listing fast; tracks cut off by the budget
    // are queued here and extracted after the scan resolves, updating the
    // cover cache so the next scan / list re-entry shows their artwork.
    private data class CoverBackfillItem(
        val contentUri: String,
        val sizeBytes: Long,
        val formatHint: String,
    )
    private val coverBackfillExecutor = Executors.newSingleThreadExecutor()
    private val dlnaController by lazy { DlnaController(context.applicationContext) }
    private val dlnaRenderers = ConcurrentHashMap<String, DlnaController.Renderer>()
    @Volatile private var activeDlnaStreamUrl: String = ""
    private val dlnaExecutor = Executors.newFixedThreadPool(2)
    private val safCueUrisByKey = ConcurrentHashMap<String, String>()
    private val coverBackfillQueue = java.util.concurrent.ConcurrentLinkedQueue<CoverBackfillItem>()
    private val coverBackfillQueuedKeys = ConcurrentHashMap.newKeySet<String>()
    private val coverBackfillRunning = AtomicBoolean(false)
    private val downloadExecutor = Executors.newFixedThreadPool(4)
    private val activeDownloadCalls = ConcurrentHashMap<String, okhttp3.Call>()
    private val cancelledDownloadIds = ConcurrentHashMap.newKeySet<String>()
    private val updateDownloadInProgress = AtomicBoolean(false)
    private val updateDownloadCancelled = AtomicBoolean(false)
    private val activeUpdateCall = AtomicReference<okhttp3.Call?>(null)
    private val lanDiscoveryExecutor = Executors.newSingleThreadExecutor()
    private val lanHttpExecutor = Executors.newFixedThreadPool(2)
    private val lanDiscoveryRunning = AtomicBoolean(false)
    private val discoveredLanPeers = ConcurrentHashMap<String, JSONObject>()
    private var lanDiscoverySocket: DatagramSocket? = null
    private var lanMulticastLock: WifiManager.MulticastLock? = null
    @Volatile private var lanHostServer: MeluneLanHostServer? = null

    @Synchronized
    private fun getOrCreateLanHost(): MeluneLanHostServer {
        lanHostServer?.let { return it }
        return MeluneLanHostServer(context.applicationContext) { eventJson ->
            try {
                notifyListeners("connectHostEvent", JSObject.fromJSONObject(eventJson))
            } catch (_: Exception) {}
        }.also { lanHostServer = it }
    }
    private val updateHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(35, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()
    private var latestInsets: JSObject = JSObject().apply {
        put("top", 0)
        put("bottom", 0)
        put("left", 0)
        put("right", 0)
        put("imeBottom", 0)
    }

    override fun load() {
        super.load()
        instance = this
        dbHelper = PureToneKvDbHelper(context.applicationContext)
        cleanupLegacyNotificationChannels()

        activity?.runOnUiThread {
            val root = activity.window?.decorView ?: return@runOnUiThread
            val isNativeCarHeadUnit = DeviceFormFactorDetector.detect(context).formFactor == "car"
            ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
                val sysBars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
                )
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                val density = context.resources.displayMetrics.density.coerceAtLeast(1f)
                val payload = JSObject().apply {
                    // On Android Automotive OS (setDecorFitsSystemWindows = true), the OS already frames
                    // the WebView cleanly between the opaque top status bar and bottom HVAC bar — zero double padding.
                    put("top", if (isNativeCarHeadUnit) 0 else Math.round(sysBars.top / density))
                    put("bottom", if (isNativeCarHeadUnit) 0 else Math.round(sysBars.bottom / density))
                    put("left", if (isNativeCarHeadUnit) 0 else Math.round(sysBars.left / density))
                    put("right", if (isNativeCarHeadUnit) 0 else Math.round(sysBars.right / density))
                    put("imeBottom", Math.round(ime.bottom / density))
                }
                latestInsets = payload
                notifyListeners("insetsChange", payload, true)
                insets
            }
            ViewCompat.requestApplyInsets(root)
        }
    }

    override fun handleOnDestroy() {
        if (instance === this) instance = null
        orientationTransitionSeq.incrementAndGet()
        pendingOrientationResolver?.invoke()
        pendingOrientationResolver = null
        curtainAutoDismissRunnable?.let { uiHandler.removeCallbacks(it) }
        curtainAutoDismissRunnable = null
        orientationCurtainView?.let { v ->
            v.animate().cancel()
            (v.parent as? ViewGroup)?.removeView(v)
        }
        orientationCurtainView = null
        audioMatchRecorder.stop()
        AudioMatchOrbManager.setVisible(context.applicationContext, false)
        lanDiscoveryRunning.set(false)
        runCatching { dlnaController.stop() }
        if (activeDlnaStreamUrl.isNotBlank()) {
            runCatching { lanHostServer?.unregisterDlnaTrack(activeDlnaStreamUrl) }
            activeDlnaStreamUrl = ""
        }
        dlnaExecutor.shutdownNow()
        try {
            lanHostServer?.shutdown()
        } catch (_: Exception) {}
        lanHostServer = null
        try {
            lanDiscoverySocket?.close()
        } catch (_: Exception) {}
        lanDiscoverySocket = null
        try {
            if (lanMulticastLock?.isHeld == true) lanMulticastLock?.release()
        } catch (_: Exception) {}
        lanMulticastLock = null
        lanDiscoveryExecutor.shutdownNow()
        lanHttpExecutor.shutdownNow()
        updateExecutor.shutdownNow()
        ioExecutor.shutdownNow()
        coverBackfillExecutor.shutdownNow()
        if (::dbHelper.isInitialized) {
            try {
                dbHelper.close()
            } catch (_: Exception) {
            }
        }
        super.handleOnDestroy()
    }

    private fun kvWriteRaw(key: String, rawValue: String) {
        val cv = ContentValues().apply {
            put("k", key)
            put("v", rawValue)
            put("updated_at", System.currentTimeMillis())
        }
        dbHelper.writableDatabase.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    @PluginMethod
    fun kvGet(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Missing key")
        var value: String? = null
        try {
            dbHelper.readableDatabase.rawQuery("SELECT v FROM kv_store WHERE k = ?", arrayOf(key)).use { c ->
                if (c.moveToFirst()) value = c.getString(0)
            }
            if (value != null && isSensitiveKvKey(key)) {
                val (decoded, needsMigration) = SensitiveKvCipher.decrypt(value!!)
                if (needsMigration && !decoded.isNullOrEmpty()) {
                    val encrypted = SensitiveKvCipher.encrypt(decoded)
                    if (encrypted.startsWith(SensitiveKvCipher.ENC_PREFIX)) {
                        try {
                            kvWriteRaw(key, encrypted)
                        } catch (_: Exception) {
                            // Migration retry on next launch
                        }
                    }
                }
                value = decoded
            }
        } catch (_: Exception) {
            value = null
        }
        call.resolve(JSObject().put("value", value))
    }

    @PluginMethod
    fun kvSet(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Missing key")
        val value = call.getString("value") ?: ""
        try {
            val stored = if (isSensitiveKvKey(key) && value.isNotEmpty()) {
                SensitiveKvCipher.encrypt(value)
            } else {
                value
            }
            kvWriteRaw(key, stored)
            call.resolve()
        } catch (e: Exception) {
            call.reject("KV write failed: ${e.message}", e)
        }
    }

    @PluginMethod
    fun kvDelete(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Missing key")
        try {
            dbHelper.writableDatabase.delete("kv_store", "k = ?", arrayOf(key))
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun kvKeys(call: PluginCall) {
        val prefix = call.getString("prefix") ?: ""
        val keys = JSArray()
        try {
            val sql = if (prefix.isEmpty()) "SELECT k FROM kv_store" else "SELECT k FROM kv_store WHERE k LIKE ?"
            val args = if (prefix.isEmpty()) null else arrayOf("$prefix%")
            dbHelper.readableDatabase.rawQuery(sql, args).use { c ->
                while (c.moveToNext()) keys.put(c.getString(0))
            }
        } catch (_: Exception) {
        }
        call.resolve(JSObject().put("keys", keys))
    }

    @PluginMethod
    fun getInsets(call: PluginCall) {
        call.resolve(latestInsets)
    }

    @PluginMethod
    fun setStatusBarStyle(call: PluginCall) {
        val darkIcons = call.getBoolean("darkIcons", false) ?: false
        activity?.runOnUiThread {
            val window = activity.window ?: return@runOnUiThread
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = darkIcons
            controller.isAppearanceLightNavigationBars = darkIcons
            // Sync Android Window & WebView hardware backing surface with current Light/Dark/NowPlaying mode
            // so transient Chromium Skia tile reallocations in Light Mode never flash dark navy (#0B1336).
            val surfaceColor = if (darkIcons) Color.WHITE else Color.parseColor("#0D0D10")
            window.setBackgroundDrawable(ColorDrawable(surfaceColor))
            bridge?.webView?.setBackgroundColor(surfaceColor)
        }
        call.resolve()
    }

    /**
     * 統一系統列可見性：橫屏舞台隱藏整組系統列（滑動暫現）；
     * 否則依播放頁設定只隱藏狀態欄；兩者皆無時恢復顯示。
     * 退出橫屏後會依 hideStatusBarRequested 重新套用，不互相打架。
     */
    private fun applySystemBarsVisibility(window: android.view.Window) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        when {
            isLandscapeStageActive -> {
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            }
            hideStatusBarRequested -> {
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.show(WindowInsetsCompat.Type.navigationBars())
                controller.hide(WindowInsetsCompat.Type.statusBars())
            }
            else -> {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        ViewCompat.requestApplyInsets(window.decorView)
    }

    @PluginMethod
    fun setStatusBarHidden(call: PluginCall) {
        hideStatusBarRequested = call.getBoolean("hidden", false) ?: false
        activity?.runOnUiThread {
            val window = activity.window ?: return@runOnUiThread
            applySystemBarsVisibility(window)
        }
        call.resolve()
    }

    @PluginMethod
    fun notifyFirstFrameReady(call: PluginCall) {
        isFirstFrameReady = true
        call.resolve(JSObject().put("ok", true))
    }

    private fun dismissOrientationCurtainLocked(expectedTransitionId: Int = 0) {
        val currentSeq = orientationTransitionSeq.get()
        if (expectedTransitionId != 0 && expectedTransitionId != currentSeq) {
            return
        }
        curtainAutoDismissRunnable?.let { uiHandler.removeCallbacks(it) }
        curtainAutoDismissRunnable = null
        val curtain = orientationCurtainView ?: return
        curtain.animate().cancel()
        curtain.animate()
            .alpha(0f)
            .setDuration(220L)
            .setInterpolator(DecelerateInterpolator())
            .withEndAction {
                if (orientationTransitionSeq.get() == currentSeq) {
                    (curtain.parent as? ViewGroup)?.removeView(curtain)
                    if (orientationCurtainView === curtain) {
                        orientationCurtainView = null
                    }
                }
            }
            .start()
    }

    @PluginMethod
    fun setScreenOrientation(call: PluginCall) {
        val mode = call.getString("mode") ?: "portrait"
        val targetLandscape = mode == "landscape"
        val useCurtain = call.getBoolean("useCurtain", true) ?: true
        val autoDismissMs = (call.getInt("autoDismissMs") ?: 1100).coerceIn(180, 2500).toLong()
        val rawColors = call.getArray("fluidColors")?.let { arr ->
            val list = ArrayList<String>(4)
            for (i in 0 until arr.length()) {
                val c = arr.optString(i, "")
                if (c.isNotBlank()) list.add(c)
            }
            list
        }

        val resolved = AtomicBoolean(false)
        fun resolveOnce(rotated: Boolean, transitionId: Int) {
            if (resolved.compareAndSet(false, true)) {
                call.resolve(
                    JSObject()
                        .put("rotated", rotated)
                        .put("transitionId", transitionId),
                )
            }
        }

        val act = activity
        if (act == null) {
            resolveOnce(false, 0)
            return
        }

        act.runOnUiThread {
            val window = act.window
            if (window == null) {
                resolveOnce(false, 0)
                return@runOnUiThread
            }

            // Lock deep dark window & WebView surface before rotation so no white gap can ever bleed through
            window.setBackgroundDrawable(ColorDrawable(FluidTransitionCurtainView.BASE_DARK_COLOR))
            bridge?.webView?.setBackgroundColor(FluidTransitionCurtainView.BASE_DARK_COLOR)

            val swDp = act.resources.configuration.smallestScreenWidthDp
            val applyNativeOrientation = {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val lp = window.attributes
                    lp.rotationAnimation = WindowManager.LayoutParams.ROTATION_ANIMATION_CROSSFADE
                    window.attributes = lp
                }
                if (targetLandscape) {
                    isLandscapeStageActive = true
                    syncWindowKeepScreenOn(window)
                    act.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                } else {
                    isLandscapeStageActive = false
                    syncWindowKeepScreenOn(window)
                    act.requestedOrientation = TabletOrientationPolicy.exitLandscapeStageOrientationFor(swDp)
                }
                applySystemBarsVisibility(window)
            }

            val currentIsLandscape =
                act.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
            val willChangeOrientation = TabletOrientationPolicy.willRotationChange(
                currentIsLandscape = currentIsLandscape,
                targetLandscape = targetLandscape,
                smallestScreenWidthDp = swDp,
            )
            val decor = window.decorView as? ViewGroup

            // Skip unnecessary curtain fade when no physical rotation will occur (e.g., tablet already free-rotated)
            if (!useCurtain || decor == null || (!willChangeOrientation && orientationCurtainView == null)) {
                applyNativeOrientation()
                resolveOnce(willChangeOrientation, 0)
                return@runOnUiThread
            }

            val tid = orientationTransitionSeq.incrementAndGet()
            pendingOrientationResolver?.invoke()
            pendingOrientationResolver = { resolveOnce(false, 0) }
            curtainAutoDismissRunnable?.let { uiHandler.removeCallbacks(it) }
            curtainAutoDismissRunnable = null

            val curtain = orientationCurtainView ?: FluidTransitionCurtainView(act).also { created ->
                created.alpha = 0f
                decor.addView(
                    created,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
                orientationCurtainView = created
            }
            if (curtain.parent !== decor) {
                (curtain.parent as? ViewGroup)?.removeView(curtain)
                decor.addView(
                    curtain,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
            }
            curtain.bringToFront()
            curtain.setFluidColors(rawColors)

            val scheduleFailSafeDismiss = {
                val guard = Runnable { dismissOrientationCurtainLocked(tid) }
                curtainAutoDismissRunnable = guard
                uiHandler.postDelayed(guard, autoDismissMs)
            }

            val commitRotationAfterOpaqueFrame = {
                pendingOrientationResolver = null
                if (orientationTransitionSeq.get() == tid) {
                    applyNativeOrientation()
                    scheduleFailSafeDismiss()
                    resolveOnce(true, tid)
                } else {
                    resolveOnce(false, 0)
                }
            }

            curtain.animate().cancel()
            if (curtain.alpha >= 0.99f) {
                curtain.alpha = 1f
                // Ensure the updated opaque fluid curtain is committed on a VSync before OS rotation snapshot
                curtain.postOnAnimation { commitRotationAfterOpaqueFrame() }
            } else {
                curtain.animate()
                    .alpha(1f)
                    .setDuration(110L)
                    .setInterpolator(DecelerateInterpolator())
                    .withEndAction {
                        if (orientationTransitionSeq.get() == tid) {
                            curtain.alpha = 1f
                            curtain.postOnAnimation { commitRotationAfterOpaqueFrame() }
                        } else {
                            resolveOnce(false, 0)
                        }
                    }
                    .start()
            }
        }
    }

    @PluginMethod
    fun completeOrientationTransition(call: PluginCall) {
        val transitionId = call.getInt("transitionId") ?: 0
        val act = activity
        if (act == null) {
            call.resolve(JSObject().put("dismissed", false))
            return
        }
        act.runOnUiThread {
            val currentSeq = orientationTransitionSeq.get()
            if (transitionId != 0 && transitionId != currentSeq) {
                call.resolve(JSObject().put("dismissed", false))
                return@runOnUiThread
            }
            dismissOrientationCurtainLocked(transitionId)
            call.resolve(JSObject().put("dismissed", true))
        }
    }

    @PluginMethod
    fun checkLockScreenOverlayPermission(call: PluginCall) {
        val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Settings.canDrawOverlays(context)
        } else {
            true
        }
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun openLockScreenPermissionSettings(call: PluginCall) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${context.packageName}"),
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
                call.resolve(JSObject().put("opened", true))
            } catch (_: Exception) {
                call.resolve(JSObject().put("opened", false))
            }
        }
    }

    @PluginMethod
    fun getDesktopLyricsConfig(call: PluginCall) {
        val cfg = DesktopLyricsOverlayManager.readConfig(context.applicationContext)
        call.resolve(
            JSObject()
                .put("enabled", cfg.enabled)
                .put("locked", cfg.locked)
                .put("dualLine", cfg.dualLine)
                .put("fontSize", cfg.fontSize)
                .put("colorPreset", cfg.colorPreset)
                .put("style", cfg.style)
                .put("showInForeground", cfg.showInForeground)
                .put("posY", cfg.posY)
                .put("hasPermission", DesktopLyricsOverlayManager.hasOverlayPermission(context.applicationContext)),
        )
    }

    @PluginMethod
    fun setDesktopLyricsConfig(call: PluginCall) {
        val enabled = if (call.data.has("enabled")) call.getBoolean("enabled") else null
        val locked = if (call.data.has("locked")) call.getBoolean("locked") else null
        val dualLine = if (call.data.has("dualLine")) call.getBoolean("dualLine") else null
        val fontSize = if (call.data.has("fontSize")) call.getString("fontSize") else null
        val colorPreset = if (call.data.has("colorPreset")) call.getString("colorPreset") else null
        val style = if (call.data.has("style")) call.getString("style") else null
        val showInForeground = if (call.data.has("showInForeground")) call.getBoolean("showInForeground") else null

        val (cfg, needsPermission) = DesktopLyricsOverlayManager.updateConfig(
            context = context.applicationContext,
            enabled = enabled,
            locked = locked,
            dualLine = dualLine,
            fontSize = fontSize,
            colorPreset = colorPreset,
            style = style,
            showInForeground = showInForeground,
        )
        call.resolve(
            JSObject()
                .put("enabled", cfg.enabled)
                .put("locked", cfg.locked)
                .put("dualLine", cfg.dualLine)
                .put("fontSize", cfg.fontSize)
                .put("colorPreset", cfg.colorPreset)
                .put("style", cfg.style)
                .put("showInForeground", cfg.showInForeground)
                .put("posY", cfg.posY)
                .put("needsOverlayPermission", needsPermission),
        )
    }

    @PluginMethod
    fun unlockDesktopLyrics(call: PluginCall) {
        DesktopLyricsOverlayManager.setLocked(context.applicationContext, false)
        call.resolve(JSObject().put("unlocked", true))
    }

    @PluginMethod
    fun previewDesktopLyrics(call: PluginCall) {
        val durationMs = (call.getInt("durationMs") ?: 5000).coerceIn(2000, 12000).toLong()
        val shown = DesktopLyricsOverlayManager.previewForDuration(context.applicationContext, durationMs)
        call.resolve(
            JSObject()
                .put("shown", shown)
                .put("needsOverlayPermission", !shown && !DesktopLyricsOverlayManager.hasOverlayPermission(context.applicationContext)),
        )
    }

    @PluginMethod
    fun setHapticsEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        setHapticsEnabledPref(context.applicationContext, enabled)
        call.resolve()
    }

    @PluginMethod
    fun haptic(call: PluginCall) {
        if (!isHapticsEnabled(context.applicationContext)) {
            call.resolve()
            return
        }
        val style = call.getString("style") ?: "light"
        activity?.runOnUiThread {
            val view = activity.window?.decorView ?: return@runOnUiThread
            val constant = when (style) {
                "selection" -> HapticFeedbackConstants.CLOCK_TICK
                "medium" -> HapticFeedbackConstants.CONTEXT_CLICK
                "heavy" -> HapticFeedbackConstants.LONG_PRESS
                "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.KEYBOARD_TAP
                }
                else -> HapticFeedbackConstants.KEYBOARD_TAP
            }
            @Suppress("DEPRECATION")
            view.performHapticFeedback(constant, HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING)
        }
        call.resolve()
    }

    // Alternate launcher icon (hand-drawn default vs 3D clay). Exactly one
    // activity-alias stays enabled; enable the target first so the launcher
    // never sees zero entry points.
    private fun launcherAlias(variant: String): ComponentName {
        val cls = if (variant == "clay") {
            "com.xhd2005.puretone.MiyinClayLauncher"
        } else {
            "com.xhd2005.puretone.MeluneLauncher"
        }
        return ComponentName(context.packageName, cls)
    }

    private fun currentLauncherIconVariant(): String {
        val state = try {
            context.packageManager.getComponentEnabledSetting(launcherAlias("clay"))
        } catch (_: Exception) {
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        }
        // Clay alias is android:enabled="false" in the manifest, so DEFAULT
        // means hand-drawn; only an explicit ENABLED means clay is active.
        return if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) "clay" else "hand"
    }

    @PluginMethod
    fun getLauncherIcon(call: PluginCall) {
        val ret = JSObject()
        ret.put("variant", currentLauncherIconVariant())
        call.resolve(ret)
    }

    @PluginMethod
    fun setLauncherIcon(call: PluginCall) {
        val variant = if (call.getString("variant") == "clay") "clay" else "hand"
        val other = if (variant == "clay") "hand" else "clay"
        try {
            val pm = context.packageManager
            pm.setComponentEnabledSetting(
                launcherAlias(variant),
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP,
            )
            pm.setComponentEnabledSetting(
                launcherAlias(other),
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP,
            )
        } catch (e: Exception) {
            call.reject("setLauncherIcon failed: ${e.message}")
            return
        }
        val ret = JSObject()
        ret.put("variant", currentLauncherIconVariant())
        call.resolve(ret)
    }

    @PluginMethod
    fun moveToBackground(call: PluginCall) {
        activity?.runOnUiThread {
            activity.moveTaskToBack(true)
        }
        call.resolve()
    }

    @PluginMethod
    fun exitApp(call: PluginCall) {
        activity?.runOnUiThread {
            try {
                activity.finishAffinity()
            } catch (_: Exception) {
                activity.finish()
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun getLaunchFlags(call: PluginCall) {
        val pkgInfo = try {
            context.packageManager.getPackageInfo(context.packageName, 0)
        } catch (_: Exception) {
            null
        }
        val openNowPlaying = pendingOpenNowPlaying
        pendingOpenNowPlaying = false
        val deepLink = pendingDeepLink
        pendingDeepLink = ""
        val openPluginId = pendingOpenPluginId
        pendingOpenPluginId = ""

        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo?.longVersionCode?.toInt() ?: BuildConfig.VERSION_CODE
        } else {
            @Suppress("DEPRECATION")
            pkgInfo?.versionCode ?: BuildConfig.VERSION_CODE
        }
        val formFactor = DeviceFormFactorDetector.detect(context)
        call.resolve(
            JSObject()
                .put("openNowPlaying", openNowPlaying)
                .put("pendingDeepLink", deepLink)
                .put("pendingOpenPluginId", openPluginId)
                .put("playbackServiceActive", com.xhd2005.puretone.player.EchoPlaybackService.isWarmResumeEligible())
                .put("versionName", pkgInfo?.versionName ?: BuildConfig.VERSION_NAME)
                .put("versionCode", versionCode)
                .put("detectedFormFactor", formFactor.formFactor)
                .put("detectedFormFactorReason", formFactor.reason)
                .put("isUltraWide", formFactor.isUltraWide),
        )
    }

    @PluginMethod
    fun checkNotificationPermission(call: PluginCall) {
        val systemEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val runtimeGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        call.resolve(
            JSObject()
                .put("granted", systemEnabled && runtimeGranted)
                .put("systemEnabled", systemEnabled)
                .put("runtimeGranted", runtimeGranted),
        )
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(JSObject().put("granted", NotificationManagerCompat.from(context).areNotificationsEnabled()))
            return
        }
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            call.resolve(JSObject().put("granted", true))
        } else {
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback")
        }
    }

    @PermissionCallback
    private fun notificationsPermissionCallback(call: PluginCall) {
        val granted = getPermissionState("notifications") == PermissionState.GRANTED
        call.resolve(JSObject().put("granted", granted))
    }

    private fun isLocalAudioPermissionGranted(): Boolean {
        val perm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_AUDIO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
        return ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED
    }

    /** Video read access for album motion covers; legacy storage covers it pre-33. */
    private fun isLocalVideoPermissionGranted(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return isLocalAudioPermissionGranted()
        }
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_MEDIA_VIDEO,
        ) == PackageManager.PERMISSION_GRANTED
    }

    @PluginMethod
    fun checkLocalAudioPermission(call: PluginCall) {
        call.resolve(
            JSObject()
                .put("granted", isLocalAudioPermissionGranted())
                .put("videoGranted", isLocalVideoPermissionGranted())
                .put("apiLevel", Build.VERSION.SDK_INT),
        )
    }

    @PluginMethod
    fun requestLocalAudioPermission(call: PluginCall) {
        if (isLocalAudioPermissionGranted()) {
            // Existing installs granted audio before motion covers existed:
            // ask for video once here. Denial is fine — the scan proceeds
            // without motion covers and SAF folders still provide them.
            if (!isLocalVideoPermissionGranted() &&
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ) {
                requestPermissionForAlias("videoMedia", call, "localAudioPermissionCallback")
                return
            }
            call.resolve(JSObject().put("granted", true))
            return
        }
        val alias = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            "audioMedia"
        } else {
            "legacyStorage"
        }
        requestPermissionForAlias(alias, call, "localAudioPermissionCallback")
    }

    @PermissionCallback
    private fun localAudioPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", isLocalAudioPermissionGranted()))
    }

    private fun isMicrophonePermissionGranted(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
    }

    @PluginMethod
    fun startAudioMatchCapture(call: PluginCall) {
        if (!isMicrophonePermissionGranted()) {
            requestPermissionForAlias("microphone", call, "audioMatchMicPermissionCallback")
            return
        }
        startAudioMatchCaptureInternal(call)
    }

    @PermissionCallback
    private fun audioMatchMicPermissionCallback(call: PluginCall) {
        val granted = isMicrophonePermissionGranted()
        if (!granted) {
            call.resolve(
                JSObject()
                    .put("granted", false)
                    .put("permissionGranted", false)
                    .put("started", false)
                    .put("error", "未獲得麥克風錄音權限"),
            )
            return
        }
        startAudioMatchCaptureInternal(call)
    }

    private fun startAudioMatchCaptureInternal(call: PluginCall) {
        val maxDurationMs = call.getInt("maxDurationMs") ?: 12_000
        val background = call.getBoolean("background", false) ?: false
        val floatingCapsule = call.getBoolean("floatingCapsule", false) ?: false
        val ok = audioMatchRecorder.start(maxDurationMs)
        var backgroundStarted = false
        if (ok && background) {
            try {
                AudioMatchForegroundService.startForegroundCapture(
                    context = context.applicationContext,
                    maxDurationMs = maxDurationMs,
                    showCapsule = floatingCapsule,
                )
                backgroundStarted = true
            } catch (_: Exception) {
                backgroundStarted = false
            }
        }
        call.resolve(
            JSObject()
                .put("granted", true)
                .put("permissionGranted", true)
                .put("started", ok)
                .put("sampleRate", AudioMatchRecorder.SAMPLE_RATE)
                .put("backgroundActive", backgroundStarted),
        )
    }

    @PluginMethod
    fun getAudioMatchSnapshot(call: PluginCall) {
        val includePcm = call.getBoolean("includePcm", true) ?: true
        val snap = audioMatchRecorder.snapshot(includePcm = includePcm)
        call.resolve(
            JSObject()
                .put("pcmBase64", snap.pcmBase64)
                .put("bytesCount", snap.bytesCount)
                .put("durationMs", snap.durationMs)
                .put("level", snap.level)
                .put("active", snap.isRecording)
                .put("isRecording", snap.isRecording),
        )
    }

    @PluginMethod
    fun stopAudioMatchCapture(call: PluginCall) {
        AudioMatchForegroundService.stopCapture(context.applicationContext)
        call.resolve(JSObject().put("stopped", true))
    }

    @PluginMethod
    fun notifyAudioMatchResult(call: PluginCall) {
        val title = call.getString("title")?.trim().orEmpty()
        val artist = call.getString("artist")?.trim().orEmpty()
        if (title.isNotEmpty()) {
            AudioMatchForegroundService.notifyMatchResult(context.applicationContext, title, artist)
        }
        call.resolve(JSObject().put("ok", title.isNotEmpty()))
    }

    @PluginMethod
    fun setAudioMatchOrbVisible(call: PluginCall) {
        val visible = call.getBoolean("visible", false) ?: false
        val appCtx = context.applicationContext
        val hasPerm = AudioMatchOrbManager.hasOverlayPermission(appCtx)
        val ok = AudioMatchOrbManager.setVisible(appCtx, visible)
        call.resolve(
            JSObject()
                .put("ok", ok)
                .put("visible", AudioMatchOrbManager.isPersistentVisible())
                .put("hasPermission", hasPerm),
        )
    }

    @PluginMethod
    fun updateAudioMatchOrbState(call: PluginCall) {
        val phase = call.getString("phase")?.trim().orEmpty().ifEmpty { "idle" }
        val title = call.getString("title")?.trim().orEmpty()
        val artist = call.getString("artist")?.trim().orEmpty()
        val hash = call.getString("hash")?.trim().orEmpty()
        val durationMs = (call.getInt("durationMs")?.toLong() ?: call.getDouble("durationMs")?.toLong() ?: 0L).coerceAtLeast(0L)
        val message = call.getString("message")?.trim().orEmpty()
        AudioMatchOrbManager.updateState(
            context = context.applicationContext,
            phaseRaw = phase,
            title = title,
            artist = artist,
            hash = hash,
            durationMs = durationMs,
            message = message,
        )
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun pickLocalAudioFolder(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
                )
            }
            startActivityForResult(call, intent, "handlePickLocalAudioFolder")
        } catch (_: Exception) {
            call.resolve(JSObject().put("cancelled", true))
        }
    }

    @ActivityCallback
    private fun handlePickLocalAudioFolder(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }
        try {
            val flags = result.data?.flags ?: 0
            val rwFlags = flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            context.contentResolver.takePersistableUriPermission(
                treeUri,
                if (rwFlags != 0) rwFlags else Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        } catch (_: Exception) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            } catch (_: Exception) {
            }
        }

        val docId = try {
            DocumentsContract.getTreeDocumentId(treeUri)
        } catch (_: Exception) {
            ""
        }
        val (relPath, label) = parseSafTreeDocumentId(docId)
        val uriStr = treeUri.toString()
        persistSafFolderGrant(context.applicationContext, uriStr, relPath, label)

        call.resolve(
            JSObject()
                .put("cancelled", false)
                .put("treeUri", uriStr)
                .put("path", relPath)
                .put("label", label),
        )
    }

    @PluginMethod
    fun pickLocalAudioFiles(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "audio/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                putExtra(
                    Intent.EXTRA_MIME_TYPES,
                    arrayOf(
                        "audio/*",
                        "audio/mpeg",
                        "audio/flac",
                        "audio/x-flac",
                        "audio/wav",
                        "audio/x-wav",
                        "audio/mp4",
                        "audio/m4a",
                        "audio/ogg",
                        "audio/aac",
                        "audio/aiff",
                        "audio/x-aiff",
                        "audio/ac3",
                        "audio/eac3",
                        "audio/x-m4a",
                        "audio/opus",
                        "application/ogg",
                    ),
                )
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                )
            }
            startActivityForResult(call, intent, "handlePickLocalAudioFiles")
        } catch (_: Exception) {
            call.resolve(JSObject().put("cancelled", true).put("paths", JSArray()))
        }
    }

    @ActivityCallback
    private fun handlePickLocalAudioFiles(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(JSObject().put("cancelled", true).put("paths", JSArray()))
            return
        }
        val uris = ArrayList<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty()) {
            data.data?.let { uris.add(it) }
        }
        val paths = JSArray()
        for (u in uris) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    u,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            } catch (_: Exception) {
            }
            paths.put(u.toString())
        }
        call.resolve(
            JSObject()
                .put("cancelled", paths.length() == 0)
                .put("paths", paths),
        )
    }

    @PluginMethod
    fun probeUploadAudioFile(call: PluginCall) {
        val rawUri = call.getString("uri")?.trim().orEmpty()
        if (rawUri.isEmpty()) {
            call.reject("Missing uri")
            return
        }
        ioExecutor.execute {
            try {
                val maxBytes = 100L * 1024L * 1024L
                val supportedExts = setOf("mp3", "flac", "wav", "m4a", "aac", "ogg", "ape", "wma", "opus", "wv")
                val parsedUri = Uri.parse(rawUri)
                val isFileScheme = parsedUri.scheme.isNullOrEmpty() || parsedUri.scheme.equals("file", ignoreCase = true)

                var fileName = ""
                var sizeBytes = -1L

                if (isFileScheme) {
                    val file = File(if (parsedUri.scheme == "file") (parsedUri.path ?: rawUri) else rawUri)
                    if (!file.isFile) {
                        call.reject("檔案不存在或無法訪問")
                        return@execute
                    }
                    fileName = file.name
                    sizeBytes = file.length()
                } else {
                    context.contentResolver.query(
                        parsedUri,
                        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                        null,
                        null,
                        null,
                    )?.use { c ->
                        if (c.moveToFirst()) {
                            val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                            if (nameIdx >= 0) fileName = c.getString(nameIdx).orEmpty()
                            if (sizeIdx >= 0 && !c.isNull(sizeIdx)) sizeBytes = c.getLong(sizeIdx)
                        }
                    }
                    if (fileName.isBlank()) {
                        fileName = parsedUri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':') ?: "audio.mp3"
                    }
                }

                val ext = fileName.substringAfterLast('.', "").lowercase()
                val supported = supportedExts.contains(ext)
                var title = fileName.substringBeforeLast('.', fileName)
                var artist = ""
                var album = ""
                var durationMs = 0L
                var bitrateKbps = 0

                if (supported && (sizeBytes < 0L || sizeBytes <= maxBytes)) {
                    val mmr = MediaMetadataRetriever()
                    try {
                        if (isFileScheme) {
                            mmr.setDataSource(if (parsedUri.scheme == "file") (parsedUri.path ?: rawUri) else rawUri)
                        } else {
                            mmr.setDataSource(context, parsedUri)
                        }
                        mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }?.let { title = it }
                        mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.trim()?.takeIf { it.isNotEmpty() }?.let { artist = it }
                        mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() }?.let { album = it }
                        durationMs = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                        val rawBr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull() ?: 0L
                        bitrateKbps = if (rawBr > 10000L) (rawBr / 1000L).toInt() else rawBr.toInt()
                    } catch (_: Exception) {
                    } finally {
                        try { mmr.release() } catch (_: Exception) {}
                    }
                }

                var md5Hex = ""
                var countedBytes = 0L
                var exceeded = sizeBytes > maxBytes
                if (supported && !exceeded) {
                    val input = if (isFileScheme) {
                        FileInputStream(if (parsedUri.scheme == "file") (parsedUri.path ?: rawUri) else rawUri)
                    } else {
                        context.contentResolver.openInputStream(parsedUri)
                    } ?: run {
                        call.reject("無法讀取所選音訊檔案流")
                        return@execute
                    }
                    input.use { stream ->
                        val digest = MessageDigest.getInstance("MD5")
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val read = stream.read(buf)
                            if (read <= 0) break
                            countedBytes += read
                            if (countedBytes > maxBytes) {
                                exceeded = true
                                break
                            }
                            digest.update(buf, 0, read)
                        }
                        if (!exceeded) {
                            md5Hex = digest.digest().joinToString("") { "%02x".format(it) }
                        }
                    }
                    if (sizeBytes <= 0L) sizeBytes = countedBytes
                }

                val tooLarge = exceeded || sizeBytes <= 0L || sizeBytes > maxBytes
                call.resolve(
                    JSObject()
                        .put("path", rawUri)
                        .put("fileName", fileName)
                        .put("ext", ext)
                        .put("sizeBytes", sizeBytes.coerceAtLeast(0L))
                        .put("md5", md5Hex)
                        .put("title", title)
                        .put("artist", artist)
                        .put("album", album)
                        .put("durationMs", durationMs)
                        .put("bitrateKbps", bitrateKbps)
                        .put("tooLarge", tooLarge)
                        .put("supported", supported),
                )
            } catch (e: Exception) {
                call.reject("讀取檔案元資訊失敗: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun readAudioFileSliceBase64(call: PluginCall) {
        val rawUri = call.getString("uri")?.trim().orEmpty()
        val offset = (call.getDouble("offset")?.toLong() ?: call.getInt("offset")?.toLong() ?: 0L).coerceAtLeast(0L)
        val length = (call.getInt("length") ?: (1024 * 1024)).coerceIn(1, 4 * 1024 * 1024)
        if (rawUri.isEmpty()) {
            call.reject("Missing uri")
            return
        }
        ioExecutor.execute {
            try {
                val parsedUri = Uri.parse(rawUri)
                val isFileScheme = parsedUri.scheme.isNullOrEmpty() || parsedUri.scheme.equals("file", ignoreCase = true)
                val outBuf = ByteArray(length)
                var totalRead = 0
                var eof = false

                if (isFileScheme) {
                    val file = File(if (parsedUri.scheme == "file") (parsedUri.path ?: rawUri) else rawUri)
                    val fileLen = file.length()
                    if (offset >= fileLen) {
                        call.resolve(JSObject().put("base64", "").put("bytesRead", 0).put("eof", true))
                        return@execute
                    }
                    FileInputStream(file).use { fis ->
                        fis.channel.position(offset)
                        while (totalRead < length) {
                            val n = fis.read(outBuf, totalRead, length - totalRead)
                            if (n <= 0) {
                                eof = true
                                break
                            }
                            totalRead += n
                        }
                    }
                    if (offset + totalRead >= fileLen) eof = true
                } else {
                    var readViaPfd = false
                    try {
                        context.contentResolver.openFileDescriptor(parsedUri, "r")?.use { pfd ->
                            val statSize = pfd.statSize
                            if (statSize >= 0L && offset >= statSize) {
                                call.resolve(JSObject().put("base64", "").put("bytesRead", 0).put("eof", true))
                                return@execute
                            }
                            FileInputStream(pfd.fileDescriptor).use { fis ->
                                fis.channel.position(offset)
                                while (totalRead < length) {
                                    val n = fis.read(outBuf, totalRead, length - totalRead)
                                    if (n <= 0) {
                                        eof = true
                                        break
                                    }
                                    totalRead += n
                                }
                            }
                            if (statSize >= 0L && offset + totalRead >= statSize) eof = true
                            readViaPfd = true
                        }
                    } catch (_: Exception) {
                        readViaPfd = false
                        totalRead = 0
                        eof = false
                    }
                    if (!readViaPfd) {
                        val stream = context.contentResolver.openInputStream(parsedUri)
                            ?: run {
                                call.reject("無法開啟音訊檔案流")
                                return@execute
                            }
                        stream.use { s ->
                            var remainingSkip = offset
                            val skipScratch = ByteArray(64 * 1024)
                            while (remainingSkip > 0L) {
                                val skipped = s.skip(remainingSkip)
                                if (skipped > 0L) {
                                    remainingSkip -= skipped
                                } else {
                                    val r = s.read(skipScratch, 0, minOf(skipScratch.size.toLong(), remainingSkip).toInt())
                                    if (r <= 0) {
                                        eof = true
                                        break
                                    }
                                    remainingSkip -= r
                                }
                            }
                            if (!eof) {
                                while (totalRead < length) {
                                    val n = s.read(outBuf, totalRead, length - totalRead)
                                    if (n <= 0) {
                                        eof = true
                                        break
                                    }
                                    totalRead += n
                                }
                            }
                        }
                    }
                }

                val encoded = if (totalRead > 0) Base64.encodeToString(outBuf, 0, totalRead, Base64.NO_WRAP) else ""
                call.resolve(
                    JSObject()
                        .put("base64", encoded)
                        .put("bytesRead", totalRead)
                        .put("eof", eof),
                )
            } catch (e: Exception) {
                call.reject("讀取音訊分片失敗: ${e.message}", e)
            }
        }
    }

    /**
     * Local lyrics for one track: embedded tag lyrics (ID3 USLT/SYLT, FLAC Vorbis,
     * MP4 \u00A9lyr, WAV/AIFF id3 chunk) plus a same-folder .lrc sidecar when reachable.
     * Either field is JSON null when absent/unreachable; never rejects for a missing
     * lyric, only for a missing uri parameter.
     */
    /**
     * 即時提取單首本地歌曲的內嵌封面（1.0.0 封面管線簡化）：
     * 重裝後快取清空、掃描預算沒輪到這首時，播放頁直接提取，
     * 靜態封面必顯，不等下次掃描。無內嵌圖回空字串。
     */
    @PluginMethod
    fun extractLocalCover(call: PluginCall) {
        val rawUri = call.getString("uri")?.trim().orEmpty()
        if (rawUri.isEmpty()) {
            call.reject("Missing uri")
            return
        }
        val sizeBytes = call.getLong("sizeBytes") ?: 0L
        val formatHint = call.getString("format")?.trim().orEmpty()
        ioExecutor.execute {
            val result = JSObject()
            try {
                val coverDir = File(context.applicationContext.cacheDir, "local_covers").apply { mkdirs() }
                val resolution = resolveLocalAudioCoverAndTags(
                    contentUri = rawUri,
                    sizeBytes = sizeBytes,
                    formatHint = formatHint,
                    coverDir = coverDir,
                    needTags = false,
                    allowFreshExtract = true,
                )
                result.put("coverFilePath", resolution.coverFilePath)
                result.put("coverThumbFilePath", resolution.coverThumbFilePath)
            } catch (_: Exception) {
                result.put("coverFilePath", "")
                result.put("coverThumbFilePath", "")
            }
            call.resolve(result)
        }
    }

    @PluginMethod
    fun readLocalLyrics(call: PluginCall) {
        val rawUri = call.getString("uri")?.trim().orEmpty()
        if (rawUri.isEmpty()) {
            call.reject("Missing uri")
            return
        }
        ioExecutor.execute {
            var embedded: String? = null
            var sidecar: String? = null
            var ttml: String? = null
            try {
                val uri = Uri.parse(rawUri)
                embedded = runCatching { readEmbeddedLyrics(uri, rawUri) }.getOrNull()
                sidecar = runCatching { readSidecarLyrics(uri, rawUri) }.getOrNull()
                ttml = runCatching {
                    readSidecarLyrics(uri, rawUri) {
                        listOf("$it.ttml", "$it.TTML", "$it.歌詞.ttml", "$it.lyrics.ttml")
                    }
                }.getOrNull()
            } catch (_: Exception) {
            }
            val result = JSObject()
            if (embedded != null) {
                result.put("embeddedLyrics", embedded)
            } else {
                result.put("embeddedLyrics", JSONObject.NULL)
            }
            if (sidecar != null) {
                result.put("sidecarLyrics", sidecar)
            } else {
                result.put("sidecarLyrics", JSONObject.NULL)
            }
            if (ttml != null) {
                result.put("sidecarTtml", ttml)
            } else {
                result.put("sidecarTtml", JSONObject.NULL)
            }
            call.resolve(result)
        }
    }

    private fun readEmbeddedLyrics(uri: Uri, rawUri: String): String? {
        val scheme = uri.scheme?.lowercase().orEmpty()
        return when {
            scheme.isEmpty() || scheme == "file" -> {
                val file = File(if (scheme == "file") (uri.path ?: rawUri) else rawUri)
                if (!file.isFile) {
                    null
                } else {
                    FileInputStream(file).use { fis ->
                        extractLyricsFromChannel(fis.channel, file.length())
                    }
                }
            }
            scheme == "content" -> {
                val pfd = context.contentResolver.openFileDescriptor(uri, "r") ?: return null
                pfd.use {
                    FileInputStream(it.fileDescriptor).use { fis ->
                        val size = runCatching { fis.channel.size() }.getOrDefault(it.statSize)
                        extractLyricsFromChannel(fis.channel, size)
                    }
                }
            }
            else -> null // http(s) etc.: local lyrics only
        }
    }

    private fun extractLyricsFromChannel(channel: java.nio.channels.FileChannel, fileSize: Long): String? {
        if (fileSize <= 0L) return null
        return LocalAudioTagParser.extractEmbeddedLyrics(fileSize) { offset, length ->
            runCatching {
                channel.position(offset)
                val buf = ByteArray(length)
                val bb = ByteBuffer.wrap(buf)
                var total = 0
                while (total < length) {
                    val n = channel.read(bb)
                    if (n <= 0) break
                    total += n
                }
                when {
                    total <= 0 -> null
                    total < length -> buf.copyOf(total)
                    else -> buf
                }
            }.getOrNull()
        }
    }

    /**
     * MP4/M4A codec/purchase/Dolby probe for local scan badges. Reads only
     * the moov box via random access; any failure yields an empty probe and
     * the honest container label stays. Account atom values never surface.
     */
    private fun probeMp4AudioForUri(contentUri: String, sizeBytes: Long, format: String): Mp4AudioProbe {
        if (format != "M4A" && format != "MP4" && format != "ALAC") return Mp4AudioProbe()
        return runCatching {
            val uri = Uri.parse(contentUri)
            val pfd = context.contentResolver.openFileDescriptor(uri, "r") ?: return Mp4AudioProbe()
            pfd.use {
                FileInputStream(it.fileDescriptor).use { fis ->
                    val channel = fis.channel
                    val fileSize = runCatching { channel.size() }.getOrDefault(sizeBytes)
                    LocalAudioTagParser.probeMp4Audio(fileSize) { offset, length ->
                        runCatching {
                            channel.position(offset)
                            val buf = ByteArray(length)
                            val bb = ByteBuffer.wrap(buf)
                            var total = 0
                            while (total < length) {
                                val n = channel.read(bb)
                                if (n <= 0) break
                                total += n
                            }
                            when {
                                total <= 0 -> null
                                total < length -> buf.copyOf(total)
                                else -> buf
                            }
                        }.getOrNull()
                    }
                }
            }
        }.getOrDefault(Mp4AudioProbe())
    }

    /** Writes probed codec/spec/badge evidence into a scan track object. */
    private fun applyMp4Probe(trackObj: JSObject, format: String, probe: Mp4AudioProbe) {
        val codec = probe.codec
        if (codec != null) {
            trackObj.put("codec", codec)
            // .m4a container label upgrades to the actual codec (ALAC/AAC/E-AC-3).
            if (format == "M4A" || format == "MP4") trackObj.put("format", codec)
        }
        if (probe.bitDepth > 0) trackObj.put("bitDepth", probe.bitDepth)
        if (probe.sampleRate > 0) trackObj.put("sampleRate", probe.sampleRate)
        if (probe.isItunesPurchase) trackObj.put("isItunesPurchase", true)
        if (probe.isAppleDigitalMaster) trackObj.put("isAppleDigitalMaster", true)
        if (probe.isDolbyAtmos) trackObj.put("isDolbyAtmos", true)
        probe.dolbyAtmosSpec?.let { trackObj.put("dolbyAtmosSpec", it) }
    }

    /**
     * Writes the file's true spec into a scan track object: actual codec
     * (never the M4A/MP4 container label), bit depth, sample rate and
     * bitrateKbps, so lossy/lossless labels are right before playback.
     * MP4-family spec comes from [applyMp4Probe]; other formats from a
     * bounded header probe. bitrateKbps is the size/duration average
     * (embedded cover bytes excluded when known), which is the honest
     * figure for VBR and close enough for CBR labelling.
     */
    private fun applyLocalAudioSpec(
        trackObj: JSObject,
        contentUri: String,
        sizeBytes: Long,
        format: String,
        durationSec: Int,
        coverFilePath: String,
    ) {
        // WMA/ASF has no decoder in this build (no Media3 ASF extractor, no
        // WMA codec in the bundled FFmpeg): label it honestly instead of
        // scanning it as playable. WavPack plays via the vendored decoder.
        if (format == "WMA") {
            trackObj.put("playbackSupported", false)
            trackObj.put("unsupportedReason", "WMA 格式目前無法播放（缺少 ASF/WMA 解碼器）")
            val info = runCatching {
                context.contentResolver.openInputStream(Uri.parse(contentUri))?.use { ins ->
                    val head = ByteArray(256 * 1024)
                    var total = 0
                    while (total < head.size) {
                        val n = ins.read(head, total, head.size - total)
                        if (n <= 0) break
                        total += n
                    }
                    AsfWmaProbe.parse(if (total == head.size) head else head.copyOf(total))
                }
            }.getOrNull()
            if (info != null) {
                trackObj.put("codec", info.variant.label)
                if (info.sampleRateHz > 0) trackObj.put("sampleRate", info.sampleRateHz)
                if (info.bitsPerSample > 0) trackObj.put("bitDepth", info.bitsPerSample)
                if (info.averageBitrateBps > 0) trackObj.put("bitrateKbps", info.averageBitrateBps / 1000)
                if (info.title.isNotBlank() && trackObj.optString("title", "").isBlank()) {
                    trackObj.put("title", info.title)
                }
                if (info.artist.isNotBlank() && trackObj.optString("artist", "").isBlank()) {
                    trackObj.put("artist", info.artist)
                }
                if (info.album.isNotBlank() && trackObj.optString("album", "").isBlank()) {
                    trackObj.put("album", info.album)
                }
            }
        } else if (format == "WAVPACK") {
            trackObj.put("playbackSupported", true)
        }
        if (!trackObj.has("codec")) {
            val spec = probeAudioSpecForUri(contentUri, format)
            if (spec.codec != null) trackObj.put("codec", spec.codec)
            if (spec.bitDepth > 0 && !trackObj.has("bitDepth")) {
                trackObj.put("bitDepth", spec.bitDepth)
            }
            if (spec.sampleRate > 0 && !trackObj.has("sampleRate")) {
                trackObj.put("sampleRate", spec.sampleRate)
            }
            if (spec.bitrateKbps > 0) trackObj.put("bitrateKbps", spec.bitrateKbps)
            // Format labels that already name a codec (FLAC/MP3/AAC/…)
            // are the codec; M4A/MP4 are containers and stay unclaimed
            // when the moov probe could not identify the stream.
            if (!trackObj.has("codec") && format != "M4A" && format != "MP4") {
                trackObj.put("codec", format)
            }
        }
        if (!trackObj.has("bitrateKbps") && durationSec > 0 && sizeBytes > 0L) {
            var audioBytes = sizeBytes
            if (coverFilePath.isNotEmpty()) {
                val coverBytes = runCatching { File(coverFilePath).length() }.getOrDefault(0L)
                // Embedded art inflates the average (a 1 MB cover on a
                // 320 kbps track reads as ~364 kbps); subtract it when it
                // is a plausible fraction of the file.
                if (coverBytes in 1 until sizeBytes / 2) audioBytes -= coverBytes
            }
            val kbps = ((audioBytes * 8L) / (durationSec.toLong() * 1000L)).toInt()
            if (kbps > 0) trackObj.put("bitrateKbps", kbps)
        }
    }

    /** Bounded header probe (first 128 KB) for non-MP4 local formats. */
    private fun probeAudioSpecForUri(contentUri: String, format: String): LocalAudioSpec {
        if (format == "M4A" || format == "MP4" || format == "ALAC" || format == "AAC") {
            return LocalAudioSpec()
        }
        return runCatching {
            val uri = Uri.parse(contentUri)
            val input = context.contentResolver.openInputStream(uri)
                ?: return LocalAudioSpec()
            input.use { ins ->
                val head = ByteArray(128 * 1024)
                var total = 0
                while (total < head.size) {
                    val n = ins.read(head, total, head.size - total)
                    if (n <= 0) break
                    total += n
                }
                if (total <= 0) {
                    LocalAudioSpec()
                } else {
                    LocalAudioTagParser.probeAudioSpecHead(
                        if (total == head.size) head else head.copyOf(total),
                        format,
                    )
                }
            }
        }.getOrDefault(LocalAudioSpec())
    }

    private data class MediaStoreAudioInfo(
        val dataPath: String,
        val relativePath: String,
        val displayName: String,
    )

    /** Normalizes media-documents uris (document/audio%3A123) to a MediaStore audio uri. */
    private fun normalizeMediaStoreAudioUri(uri: Uri): Uri? {
        if (uri.authority == "media") return uri
        if (uri.authority == "com.android.providers.media.documents") {
            val docId = runCatching { DocumentsContract.getDocumentId(uri) }.getOrNull().orEmpty()
            val id = docId.substringAfter("audio:", "").toLongOrNull() ?: return null
            return ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
        }
        return null
    }

    private fun queryMediaStoreAudioInfo(uri: Uri): MediaStoreAudioInfo? {
        val mediaUri = normalizeMediaStoreAudioUri(uri) ?: return null
        val cols = mutableListOf(OpenableColumns.DISPLAY_NAME)
        @Suppress("DEPRECATION")
        cols.add(MediaStore.Audio.Media.DATA)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            cols.add(MediaStore.Audio.Media.RELATIVE_PATH)
        }
        return runCatching {
            context.contentResolver.query(mediaUri, cols.toTypedArray(), null, null, null)?.use { c ->
                if (!c.moveToFirst()) return@use null
                val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                @Suppress("DEPRECATION")
                val dataIdx = c.getColumnIndex(MediaStore.Audio.Media.DATA)
                val relIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    c.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                } else {
                    -1
                }
                MediaStoreAudioInfo(
                    dataPath = if (dataIdx >= 0) c.getString(dataIdx).orEmpty() else "",
                    relativePath = if (relIdx >= 0) c.getString(relIdx).orEmpty() else "",
                    displayName = if (nameIdx >= 0) c.getString(nameIdx).orEmpty() else "",
                )
            }
        }.getOrNull()
    }

    private fun queryDisplayName(uri: Uri): String {
        return runCatching {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) c.getString(idx).orEmpty() else ""
                } else {
                    ""
                }
            }.orEmpty()
        }.getOrDefault("")
    }

    private fun readSidecarLyrics(
        uri: Uri,
        rawUri: String,
        namesFor: (String) -> List<String> = { listOf("$it.lrc", "$it.LRC") },
    ): String? {
        val scheme = uri.scheme?.lowercase().orEmpty()
        val mediaInfo = if (scheme == "content") queryMediaStoreAudioInfo(uri) else null
        val displayName = when {
            mediaInfo != null && mediaInfo.displayName.isNotBlank() -> mediaInfo.displayName
            scheme == "content" -> queryDisplayName(uri)
                .ifBlank { uri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':').orEmpty() }
            else -> File(if (scheme == "file") (uri.path ?: rawUri) else rawUri).name
        }
        val baseName = displayName.substringBeforeLast('.', displayName).trim()
        if (baseName.isEmpty()) return null
        val sidecarNames = namesFor(baseName)

        // 1) SAF tree document: sibling document inside the granted tree. This is the
        //    only reliable route for SAF tracks (no filesystem path is exposed).
        if (scheme == "content") {
            readSafTreeSidecar(uri, sidecarNames)?.let { return it }
        }

        // 2) Real filesystem path: file:// / plain path, MediaStore DATA column, or an
        //    external-storage document id. Scoped storage may still deny the read for
        //    other apps' folders; that simply falls through to null.
        val knownPath = when {
            scheme.isEmpty() || scheme == "file" ->
                if (scheme == "file") (uri.path ?: rawUri) else rawUri
            mediaInfo != null && mediaInfo.dataPath.isNotBlank() -> mediaInfo.dataPath
            scheme == "content" && uri.authority == "com.android.externalstorage.documents" ->
                externalStoragePathFromDocId(
                    runCatching { DocumentsContract.getDocumentId(uri) }.getOrNull().orEmpty(),
                )
            else -> null
        }
        if (!knownPath.isNullOrBlank()) {
            val parent = File(knownPath).parentFile
            if (parent != null) {
                for (name in sidecarNames) {
                    readLyricsFileCapped(File(parent, name))?.let { return it }
                }
            }
        }

        // 3) MediaStore Files index lookup by folder + name (covers .lrc files that
        //    MediaStore indexed even when direct file access is denied).
        if (mediaInfo != null && mediaInfo.relativePath.isNotBlank()) {
            readMediaStoreFilesSidecar(mediaInfo.relativePath, sidecarNames)?.let { return it }
        }
        return null
    }

    private fun readSafTreeSidecar(uri: Uri, sidecarNames: List<String>): String? {
        if (!DocumentsContract.isTreeUri(uri)) return null
        val authority = uri.authority ?: return null
        val treeDocId = runCatching { DocumentsContract.getTreeDocumentId(uri) }.getOrNull() ?: return null
        val docId = runCatching { DocumentsContract.getDocumentId(uri) }.getOrNull() ?: return null
        if (docId == treeDocId) return null // uri points at the tree root, not a track
        val slashIdx = docId.lastIndexOf('/')
        val parentDocId = when {
            slashIdx > 0 -> docId.substring(0, slashIdx)
            docId.contains(':') -> docId.substringBefore(':') + ":"
            else -> return null
        }
        val treeUri = DocumentsContract.buildTreeDocumentUri(authority, treeDocId)
        for (name in sidecarNames) {
            val siblingId = if (parentDocId.endsWith(":")) "$parentDocId$name" else "$parentDocId/$name"
            val siblingUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, siblingId)
            val text = runCatching {
                context.contentResolver.openInputStream(siblingUri)?.use { readLyricsStreamCapped(it) }
            }.getOrNull()
            if (text != null) return text
        }
        return null
    }

    private fun externalStoragePathFromDocId(docId: String): String? {
        val colonIdx = docId.indexOf(':')
        if (colonIdx <= 0) return null
        val volume = docId.substring(0, colonIdx)
        val rel = docId.substring(colonIdx + 1).trimStart('/')
        if (rel.isEmpty()) return null
        val root = if (volume.equals("primary", ignoreCase = true)) {
            "/storage/emulated/0"
        } else {
            "/storage/$volume"
        }
        return "$root/$rel"
    }

    private fun readMediaStoreFilesSidecar(relativePath: String, sidecarNames: List<String>): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val filesUri = MediaStore.Files.getContentUri("external")
        val rel = if (relativePath.endsWith("/")) relativePath else "$relativePath/"
        for (name in sidecarNames) {
            val text = runCatching {
                // Literal column names: RELATIVE_PATH/DISPLAY_NAME on the Files table.
                context.contentResolver.query(
                    filesUri,
                    arrayOf("_id"),
                    "relative_path = ? AND display_name = ?",
                    arrayOf(rel, name),
                    null,
                )?.use { c ->
                    if (!c.moveToFirst()) return@use null
                    val id = c.getLong(0)
                    val fileUri = ContentUris.withAppendedId(filesUri, id)
                    context.contentResolver.openInputStream(fileUri)?.use { readLyricsStreamCapped(it) }
                }
            }.getOrNull()
            if (text != null) return text
        }
        return null
    }

    private fun readLyricsFileCapped(file: File): String? {
        if (!file.isFile || file.length() <= 0L) return null
        return runCatching {
            FileInputStream(file).use { readLyricsStreamCapped(it) }
        }.getOrNull()
    }

    private fun readLyricsStreamCapped(input: java.io.InputStream): String? {
        val cap = 2 * 1024 * 1024
        val out = ByteArrayOutputStream()
        val buf = ByteArray(32 * 1024)
        var total = 0
        while (total < cap) {
            val n = input.read(buf, 0, minOf(buf.size, cap - total))
            if (n <= 0) break
            out.write(buf, 0, n)
            total += n
        }
        if (total == 0) return null
        return LocalAudioTagParser.decodeLyricsBytes(out.toByteArray())
    }

    @PluginMethod
    fun scanUploadFolderPaths(call: PluginCall) {
        val rawTreeUri = call.getString("treeUri")?.trim().orEmpty()
        if (rawTreeUri.isEmpty()) {
            call.reject("Missing treeUri")
            return
        }
        ioExecutor.execute {
            try {
                val maxBytes = 100L * 1024L * 1024L
                val supportedExts = setOf("mp3", "flac", "wav", "m4a", "aac", "ogg", "ape", "wma", "opus", "wv")
                val treeUri = Uri.parse(rawTreeUri)
                val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val paths = JSArray()
                var skippedTooLarge = 0
                var skippedUnsupported = 0

                val queue = ArrayDeque<String>()
                queue.add(rootDocId)
                var visitedDirs = 0

                while (queue.isNotEmpty() && paths.length() < 300 && visitedDirs < 80) {
                    val dirDocId = queue.removeFirst()
                    visitedDirs += 1
                    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirDocId)
                    context.contentResolver.query(
                        childrenUri,
                        arrayOf(
                            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                            DocumentsContract.Document.COLUMN_MIME_TYPE,
                            DocumentsContract.Document.COLUMN_SIZE,
                        ),
                        null,
                        null,
                        null,
                    )?.use { cursor ->
                        val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                        val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                        val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                        val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                        while (cursor.moveToNext() && paths.length() < 300) {
                            val childId = if (idIdx >= 0) cursor.getString(idIdx).orEmpty() else continue
                            val name = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                            val mime = if (mimeIdx >= 0) cursor.getString(mimeIdx).orEmpty() else ""
                            val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx) else 0L
                            if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                                queue.add(childId)
                                continue
                            }
                            val ext = name.substringAfterLast('.', "").lowercase()
                            if (!supportedExts.contains(ext)) {
                                skippedUnsupported += 1
                                continue
                            }
                            if (size > maxBytes) {
                                skippedTooLarge += 1
                                continue
                            }
                            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childId)
                            paths.put(docUri.toString())
                        }
                    }
                }

                call.resolve(
                    JSObject()
                        .put("paths", paths)
                        .put("skippedTooLarge", skippedTooLarge)
                        .put("skippedUnsupported", skippedUnsupported),
                )
            } catch (e: Exception) {
                call.reject("掃描資料夾音訊失敗: ${e.message}", e)
            }
        }
    }


    @PluginMethod
    fun discoverDlnaRenderers(call: PluginCall) {
        val timeoutMs = (call.getInt("timeoutMs") ?: 3500).coerceIn(1000, 10000).toLong()
        dlnaExecutor.execute {
            val found = runCatching { dlnaController.discover(timeoutMs) }.getOrDefault(emptyList())
            dlnaRenderers.clear()
            val arr = JSArray()
            for (renderer in found) {
                dlnaRenderers[renderer.id] = renderer
                arr.put(JSObject().put("id", renderer.id).put("name", renderer.friendlyName)
                    .put("manufacturer", renderer.manufacturer).put("modelName", renderer.modelName)
                    .put("descriptionUrl", renderer.descriptionUrl)
                    .put("avTransportControlUrl", renderer.avTransportControlUrl))
            }
            call.resolve(JSObject().put("ok", true).put("renderers", arr))
        }
    }

    @PluginMethod
    fun castDlna(call: PluginCall) {
        val renderer = dlnaRenderers[call.getString("rendererId")?.trim().orEmpty()]
        if (renderer == null) {
            call.resolve(JSObject().put("ok", false).put("error", "找不到投放裝置，請重新搜尋")); return
        }
        val path = (call.getString("path") ?: call.getString("contentUri") ?: "").trim()
        if (path.isBlank() || path.startsWith("http://", true) || path.startsWith("https://", true)) {
            call.resolve(JSObject().put("ok", false).put("error", "DLNA 投放僅支援本地檔案")); return
        }
        val title = call.getString("title")?.trim().orEmpty().ifBlank { "未知歌曲" }
        val artist = call.getString("artist")?.trim().orEmpty()
        val album = call.getString("album")?.trim().orEmpty()
        val durationMs = (call.getDouble("durationMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val fileName = call.getString("fileName")?.trim().orEmpty().ifBlank { path.substringAfterLast('/') }
        val mimeType = call.getString("mimeType")?.trim().orEmpty().ifBlank { DlnaProtocol.mimeTypeForName(fileName) }
        dlnaExecutor.execute {
            runCatching { dlnaController.stop() }
            if (activeDlnaStreamUrl.isNotBlank()) {
                runCatching { getOrCreateLanHost().unregisterDlnaTrack(activeDlnaStreamUrl) }
                activeDlnaStreamUrl = ""
            }
            val url = getOrCreateLanHost().registerDlnaTrack(path, title, artist, album, durationMs, mimeType)
            if (url == null) {
                call.resolve(JSObject().put("ok", false).put("error", "無法建立區域網串流，請確認已連接 Wi-Fi")); return@execute
            }
            activeDlnaStreamUrl = url
            val error = runCatching { dlnaController.cast(renderer, url, title, artist, album, durationMs, mimeType) }
                .getOrElse { "投放失敗：${it.message ?: it.javaClass.simpleName}" }
            if (error != null) {
                runCatching { getOrCreateLanHost().unregisterDlnaTrack(url) }; activeDlnaStreamUrl = ""
                call.resolve(JSObject().put("ok", false).put("error", error))
            } else {
                call.resolve(JSObject().put("ok", true).put("rendererId", renderer.id).put("rendererName", renderer.friendlyName))
            }
        }
    }

    @PluginMethod
    fun controlDlna(call: PluginCall) {
        val action = call.getString("action")?.trim()?.lowercase().orEmpty()
        val positionMs = (call.getDouble("positionMs") ?: 0.0).toLong().coerceAtLeast(0L)
        dlnaExecutor.execute {
            when (action) {
                "play", "pause", "seek" -> {
                    val error = when (action) { "play" -> dlnaController.play(); "pause" -> dlnaController.pause(); else -> dlnaController.seek(positionMs) }
                    call.resolve(if (error == null) JSObject().put("ok", true) else JSObject().put("ok", false).put("error", error))
                }
                "stop" -> {
                    runCatching { dlnaController.stop() }
                    if (activeDlnaStreamUrl.isNotBlank()) {
                        runCatching { getOrCreateLanHost().unregisterDlnaTrack(activeDlnaStreamUrl) }; activeDlnaStreamUrl = ""
                    }
                    call.resolve(JSObject().put("ok", true).put("casting", false))
                }
                "state" -> {
                    val state = runCatching { dlnaController.state() }.getOrNull()
                    if (state == null) call.resolve(JSObject().put("ok", true).put("casting", false))
                    else call.resolve(JSObject().put("ok", true).put("casting", true)
                        .put("rendererId", state.rendererId).put("rendererName", state.rendererName)
                        .put("transportState", state.transportState).put("positionMs", state.positionMs)
                        .put("durationMs", state.durationMs))
                }
                else -> call.resolve(JSObject().put("ok", false).put("error", "不支援的投放操作"))
            }
        }
    }

    @PluginMethod
    fun openExternalTagEditor(call: PluginCall) {
        val rawUri = (call.getString("uri") ?: call.getString("contentUri") ?: call.getString("path") ?: "").trim()
        if (rawUri.isBlank() || rawUri.startsWith("http://", true) || rawUri.startsWith("https://", true)) {
            call.resolve(JSObject().put("ok", false).put("error", "僅本地檔案可交給外部標籤編輯器")); return
        }
        val uri = if (rawUri.startsWith("/")) Uri.fromFile(File(rawUri)) else Uri.parse(rawUri)
        val mimeType = call.getString("mimeType")?.trim().orEmpty()
            .ifBlank { DlnaProtocol.mimeTypeForName(rawUri.substringAfterLast('/')) }
        for (action in listOf(Intent.ACTION_EDIT, Intent.ACTION_VIEW)) {
            val intent = Intent(action).apply {
                setDataAndType(uri, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val external = runCatching {
                context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
            }.getOrDefault(emptyList()).filter { it.activityInfo.packageName != context.packageName }
            if (external.isNotEmpty()) {
                val chooser = Intent.createChooser(intent, "選擇標籤編輯器").apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                val started = runCatching { context.startActivity(chooser) }.isSuccess
                call.resolve(if (started) JSObject().put("ok", true)
                    else JSObject().put("ok", false).put("error", "無法開啟外部標籤編輯器"))
                return
            }
        }
        call.resolve(JSObject().put("ok", false).put("error", "未安裝可用的外部標籤編輯器"))
    }

    @PluginMethod
    fun scanLocalAudio(call: PluginCall) {
        val safTreeUris = extractStringList(call.getArray("safTreeUris"))
        val mediaGranted = isLocalAudioPermissionGranted()
        if (!mediaGranted && safTreeUris.isEmpty()) {
            call.resolve(
                JSObject()
                    .put("granted", false)
                    .put("tracks", JSArray())
                    .put("total", 0)
                    .put("folders", JSArray()),
            )
            return
        }
        val minDurationSec = (call.getInt("minDurationSec") ?: 15).coerceIn(0, 600)
        val limit = (call.getInt("limit") ?: 1500).coerceIn(1, 5000)
        val excludeRecordings = call.getBoolean("excludeRecordings") ?: true
        val includeFolders = extractStringList(call.getArray("includeFolders"))
        val excludeFolders = extractStringList(call.getArray("excludeFolders"))

        ioExecutor.execute {
            safCueUrisByKey.clear()
            val tracks = JSArray()
            val folderStats = LinkedHashMap<String, LocalFolderStat>()
            val seenDedupeKeys = HashSet<String>()
            // Dedupe key -> emitted track object, so the SAF walk can
            // attach a folder motion cover to the MediaStore track it
            // deduped against instead of dropping it (v2.8.2).
            val trackObjByDedupeKey = HashMap<String, JSObject>()
            val coverBackfillPending = ArrayList<CoverBackfillItem>()
            // Album motion covers: MediaStore tracks grouped by folder
            // so a folder video can be attached after the walk. Only the
            // video's content:// URI is recorded; MotionCoverPlugin
            // streams it natively (HEVC/H.264), nothing is copied.
            cleanupLegacyMotionCoverCache()
            val mediaStoreTrackFolders = ArrayList<Pair<JSObject, String>>()
            var count = 0
            if (mediaGranted) {
                try {
                    val useRelativePath = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    @Suppress("DEPRECATION")
                    val pathCol = if (useRelativePath) {
                        MediaStore.Audio.Media.RELATIVE_PATH
                    } else {
                        MediaStore.Audio.Media.DATA
                    }
                    val cols = mutableListOf(
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.DURATION,
                        MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.DISPLAY_NAME,
                        MediaStore.Audio.Media.MIME_TYPE,
                        MediaStore.Audio.Media.DATE_ADDED,
                        MediaStore.Audio.Media.IS_MUSIC,
                        pathCol,
                    )
                    if (useRelativePath) {
                        @Suppress("DEPRECATION")
                        cols.add(MediaStore.Audio.Media.DATA)
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        cols.add(MediaStore.Audio.Media.IS_ALARM)
                        cols.add(MediaStore.Audio.Media.IS_NOTIFICATION)
                        cols.add(MediaStore.Audio.Media.IS_RINGTONE)
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        cols.add(MediaStore.Audio.Media.IS_RECORDING)
                    }
                    val projection = cols.toTypedArray()
                    val selection = if (minDurationSec > 0) {
                        "${MediaStore.Audio.Media.DURATION} >= ?"
                    } else {
                        null
                    }
                    val selectionArgs = if (minDurationSec > 0) {
                        arrayOf((minDurationSec * 1000L).toString())
                    } else {
                        null
                    }
                    val sortOrder = "${MediaStore.Audio.Media.DATE_ADDED} DESC"

                    context.contentResolver.query(
                        MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                        projection,
                        selection,
                        selectionArgs,
                        sortOrder,
                    )?.use { cursor ->
                        val idIdx = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                        val titleIdx = cursor.getColumnIndex(MediaStore.Audio.Media.TITLE)
                        val artistIdx = cursor.getColumnIndex(MediaStore.Audio.Media.ARTIST)
                        val albumIdx = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM)
                        val durIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION)
                        val sizeIdx = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE)
                        val nameIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME)
                        val mimeIdx = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE)
                        val addedIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_ADDED)
                        val musicIdx = cursor.getColumnIndex(MediaStore.Audio.Media.IS_MUSIC)
                        val pathIdx = cursor.getColumnIndex(pathCol)
                        @Suppress("DEPRECATION")
                        val legacyDataIdx = if (useRelativePath) cursor.getColumnIndex(MediaStore.Audio.Media.DATA) else -1
                        val alarmIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) cursor.getColumnIndex(MediaStore.Audio.Media.IS_ALARM) else -1
                        val notifIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) cursor.getColumnIndex(MediaStore.Audio.Media.IS_NOTIFICATION) else -1
                        val ringIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) cursor.getColumnIndex(MediaStore.Audio.Media.IS_RINGTONE) else -1
                        val recIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) cursor.getColumnIndex(MediaStore.Audio.Media.IS_RECORDING) else -1

                        val coverDir = File(context.applicationContext.cacheDir, "local_covers").apply { mkdirs() }
                        val coverExtractDeadline = android.os.SystemClock.elapsedRealtime() + 2800L
                        var coverFreshExtracted = 0

                        while (cursor.moveToNext()) {
                            val id = cursor.getLong(idIdx)
                            val durationMs = if (durIdx >= 0) cursor.getLong(durIdx).coerceAtLeast(0L) else 0L
                            val sizeBytes = if (sizeIdx >= 0) cursor.getLong(sizeIdx).coerceAtLeast(0L) else 0L
                            val displayName = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                            val mimeType = if (mimeIdx >= 0) cursor.getString(mimeIdx).orEmpty() else ""

                            if (!isEligibleLocalAudio(durationMs, sizeBytes, displayName, mimeType, minDurationSec)) {
                                continue
                            }

                            val primaryRawPath = if (pathIdx >= 0) cursor.getString(pathIdx).orEmpty() else ""
                            val fallbackDataPath = if (legacyDataIdx >= 0) cursor.getString(legacyDataIdx).orEmpty() else ""
                            val relPath = if (primaryRawPath.isNotBlank()) {
                                extractRelativeAudioFolderPath(primaryRawPath, useRelativePath)
                            } else if (fallbackDataPath.isNotBlank()) {
                                extractRelativeAudioFolderPath(fallbackDataPath, isRelativeColumn = false)
                            } else {
                                "根目錄"
                            }
                            val folder = normalizeLocalAudioFolder(relPath)
                            val rawArtistPreview = if (artistIdx >= 0) cursor.getString(artistIdx)?.trim().orEmpty() else ""
                            val isMusicFlag: Boolean? = if (musicIdx >= 0) cursor.getInt(musicIdx) != 0 else null
                            val systemFlaggedRecording = (alarmIdx >= 0 && cursor.getInt(alarmIdx) == 1) ||
                                (notifIdx >= 0 && cursor.getInt(notifIdx) == 1) ||
                                (ringIdx >= 0 && cursor.getInt(ringIdx) == 1) ||
                                (recIdx >= 0 && cursor.getInt(recIdx) == 1)
                            val looksRecording = systemFlaggedRecording ||
                                isRecordingOrSystemAudioPath(
                                    relFolderPath = relPath,
                                    displayName = displayName,
                                    rawArtist = rawArtistPreview,
                                    isMusicFlag = isMusicFlag,
                                )

                            val selected = isFolderSelectedByFilter(
                                relFolderPath = relPath,
                                displayFolder = folder,
                                looksLikeRecording = looksRecording,
                                includeFolders = includeFolders,
                                excludeFolders = excludeFolders,
                                excludeRecordings = excludeRecordings,
                            )

                            val prevStat = folderStats[relPath]
                            folderStats[relPath] = LocalFolderStat(
                                displayName = folder,
                                totalCount = (prevStat?.totalCount ?: 0) + 1,
                                includedCount = (prevStat?.includedCount ?: 0) + if (selected && count < limit) 1 else 0,
                                isRecordingLike = (prevStat?.isRecordingLike ?: false) || looksRecording,
                            )

                            if (count >= limit || !selected) {
                                continue
                            }

                            val rawTitle = if (titleIdx >= 0) cursor.getString(titleIdx)?.trim().orEmpty() else ""
                            val rawArtist = if (artistIdx >= 0) cursor.getString(artistIdx)?.trim().orEmpty() else ""
                            val rawAlbum = if (albumIdx >= 0) cursor.getString(albumIdx)?.trim().orEmpty() else ""
                            val dateAdded = if (addedIdx >= 0) cursor.getLong(addedIdx).coerceAtLeast(0L) else 0L

                            val (inferredTitle, inferredArtist) = inferTitleArtistFromFileName(displayName)
                            val baseNoExt = displayName.substringBeforeLast('.').trim()
                            val format = inferAudioFormatLabel(displayName, mimeType)
                            val contentUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id).toString()
                            val needsEmbeddedTags = LocalAudioTagParser.isUnknownTagValue(rawArtist) ||
                                LocalAudioTagParser.isUnknownTagValue(rawAlbum) ||
                                rawTitle.isEmpty() ||
                                rawTitle.equals(baseNoExt, ignoreCase = true) ||
                                LocalAudioTagParser.repairMojibake(rawTitle) != rawTitle ||
                                LocalAudioTagParser.repairMojibake(rawArtist) != rawArtist
                            val coverResolution = resolveLocalAudioCoverAndTags(
                                contentUri = contentUri,
                                sizeBytes = sizeBytes,
                                formatHint = format,
                                coverDir = coverDir,
                                needTags = needsEmbeddedTags,
                                allowFreshExtract = coverFreshExtracted < 220 && android.os.SystemClock.elapsedRealtime() < coverExtractDeadline,
                            )
                            val coverFilePath = coverResolution.coverFilePath
                            val embeddedTags = coverResolution.tags
                            if (coverResolution.didExtractFresh) coverFreshExtracted += 1
                            if (coverResolution.coverPending) {
                                coverBackfillPending.add(CoverBackfillItem(contentUri, sizeBytes, format))
                            }

                            val mergedTags = LocalAudioTagParser.mergeBestLocalTags(
                                mediaStoreTitle = rawTitle,
                                mediaStoreArtist = rawArtist,
                                mediaStoreAlbum = rawAlbum,
                                embedded = embeddedTags,
                                displayName = displayName,
                                inferredTitle = inferredTitle,
                                inferredArtist = inferredArtist,
                            )
                            val title = mergedTags.title
                            val artist = mergedTags.artist
                            val album = mergedTags.album
                            val resolvedDurationSec = ((if (durationMs > 0L) durationMs else mergedTags.durationMs) / 1000L).toInt()

                            val dedupeKey =
                                buildLocalAudioDedupeKey(relPath, displayName, sizeBytes)
                            seenDedupeKeys.add(dedupeKey)
                            val trackObj = JSObject()
                                .put("id", "local_$id")
                                .put("mediaStoreId", id)
                                .put("contentUri", contentUri)
                                .put("title", title)
                                .put("artist", artist)
                                .put("album", album)
                                .put("duration", resolvedDurationSec)
                                .put("sizeBytes", sizeBytes)
                                .put("fileName", displayName)
                                .put("folder", folder)
                                .put("relativePath", relPath)
                                .put("mimeType", mimeType)
                                .put("format", format)
                                .put("dateAdded", dateAdded)
                            if (coverFilePath.isNotEmpty()) {
                                trackObj.put("coverFilePath", coverFilePath)
                            }
                            if (coverResolution.coverThumbFilePath.isNotEmpty()) {
                                trackObj.put("coverThumbFilePath", coverResolution.coverThumbFilePath)
                            }
                            applyV27Tags(trackObj, mergedTags)
                            applyMp4Probe(trackObj, format, probeMp4AudioForUri(contentUri, sizeBytes, format))
                            applyLocalAudioSpec(
                                trackObj, contentUri, sizeBytes, format,
                                resolvedDurationSec, coverFilePath,
                            )
                            tracks.put(trackObj)
                            trackObjByDedupeKey[dedupeKey] = trackObj
                            mediaStoreTrackFolders.add(trackObj to relPath)
                            count += 1
                        }
                    }
                } catch (_: Exception) {
                    // Return partial/empty gracefully on OEM MediaStore quirks
                }
                // Attach album-folder motion-cover videos (MediaStore
                // video index). Best-effort: no video permission or no
                // video in the folder simply leaves tracks without one.
                if (mediaStoreTrackFolders.isNotEmpty()) {
                    runCatching {
                        applyMediaStoreMotionCovers(mediaStoreTrackFolders)
                    }
                }
            }

            // Hybrid non-blocking SAF supplemental scan (handles .nomedia / external SD / MediaStore misses).
            // Persisted grants the user explicitly picked are always
            // walked: previously they were only included when the
            // caller passed includeFolders, which the Android library
            // scan never does, so SAF album folders (and their motion
            // covers) were never discovered at all (v2.8.2).
            val resolvedSafUris = LinkedHashSet<String>(safTreeUris)
            for (grant in loadPersistedSafGrants(context.applicationContext)) {
                val gPath = grant.second
                if (includeFolders.isEmpty() || includeFolders.any { inc ->
                        val cleanInc = inc.replace('\\', '/').trim().trim('/')
                        cleanInc.isNotEmpty() &&
                            (gPath.equals(cleanInc, ignoreCase = true) || gPath.startsWith("$cleanInc/", ignoreCase = true))
                    }
                ) {
                    resolvedSafUris.add(grant.first)
                }
            }
            if (resolvedSafUris.isNotEmpty()) {
                // Walk even at the track limit: new tracks stop being
                // added inside, but folder motion covers still attach
                // to already-emitted tracks.
                count = appendSafTreeTracks(
                    safUris = resolvedSafUris.toList(),
                    limit = limit,
                    currentCount = count,
                    tracks = tracks,
                    folderStats = folderStats,
                    seenDedupeKeys = seenDedupeKeys,
                    trackObjByDedupeKey = trackObjByDedupeKey,
                    excludeRecordings = excludeRecordings,
                    excludeFolders = excludeFolders,
                    coverBackfillPending = coverBackfillPending,
                )
            }

            val expandedTracks = expandCueTracks(tracks)
            val foldersArr = JSArray()
            folderStats.entries
                .sortedByDescending { it.value.totalCount }
                .forEach { (relPath, info) ->
                    foldersArr.put(
                        JSObject()
                            .put("name", info.displayName)
                            .put("path", relPath)
                            .put("count", info.totalCount)
                            .put("includedCount", info.includedCount)
                            .put("isRecordingLike", info.isRecordingLike)
                            .put("isRecommendedMusic", !info.isRecordingLike && isRecommendedMusicFolder(relPath)),
                    )
                }

            call.resolve(
                JSObject()
                    .put("granted", true)
                    .put("tracks", expandedTracks)
                    .put("total", expandedTracks.length())
                    .put("folders", foldersArr),
            )
            // Budget-cut tracks get their covers/tags extracted in the
            // background; results land in the cover cache for the next
            // scan or list re-entry (no JS API change).
            enqueueCoverBackfill(coverBackfillPending)
        }
    }


    /**
     * Expands whole-album files with a same-name .cue sidecar into virtual
     * tracks. SAF cue URIs were collected during the folder walk; MediaStore
     * cue files are looked up in the Files index (best-effort). Virtual tracks
     * share source contentUri/cover/lyrics; only identity, tags, duration and
     * the cue window differ.
     */
    private fun expandCueTracks(tracks: JSArray): JSArray {
        if (tracks.length() == 0) return tracks
        val mediaStoreCues = HashMap<String, String>()
        runCatching {
            val useRelativePath = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            val cols = mutableListOf(MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.DISPLAY_NAME)
            if (useRelativePath) cols.add(MediaStore.Files.FileColumns.RELATIVE_PATH)
            else { @Suppress("DEPRECATION") cols.add(MediaStore.Files.FileColumns.DATA) }
            context.contentResolver.query(
                MediaStore.Files.getContentUri("external"), cols.toTypedArray(),
                "${MediaStore.Files.FileColumns.DISPLAY_NAME} LIKE ?", arrayOf("%.cue"), null,
            )?.use { cursor ->
                val idIdx = cursor.getColumnIndex(MediaStore.Files.FileColumns._ID)
                val nameIdx = cursor.getColumnIndex(MediaStore.Files.FileColumns.DISPLAY_NAME)
                val pathIdx = cursor.getColumnIndex(
                    if (useRelativePath) MediaStore.Files.FileColumns.RELATIVE_PATH
                    else { @Suppress("DEPRECATION") MediaStore.Files.FileColumns.DATA },
                )
                var rows = 0
                while (cursor.moveToNext() && rows < 2000) {
                    rows += 1
                    val name = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                    if (!name.endsWith(".cue", ignoreCase = true)) continue
                    val id = if (idIdx >= 0) cursor.getLong(idIdx) else continue
                    val rawPath = if (pathIdx >= 0) cursor.getString(pathIdx).orEmpty() else ""
                    val folder = extractRelativeAudioFolderPath(rawPath, useRelativePath)
                    val base = name.substringBeforeLast('.', name).lowercase()
                    mediaStoreCues["${folder.lowercase()}|$base"] =
                        ContentUris.withAppendedId(MediaStore.Files.getContentUri("external"), id).toString()
                }
            }
        }
        if (mediaStoreCues.isEmpty() && safCueUrisByKey.isEmpty()) return tracks
        val out = JSArray()
        for (i in 0 until tracks.length()) {
            val obj = tracks.optJSONObject(i) ?: continue
            val fileName = obj.optString("fileName", "")
            val relPath = obj.optString("relativePath", "")
            val base = fileName.substringBeforeLast('.', fileName).lowercase()
            val key = "${relPath.lowercase()}|$base"
            val cueUri = safCueUrisByKey[key] ?: mediaStoreCues[key]
            if (cueUri == null || base.isEmpty()) { out.put(JSObject.fromJSONObject(obj)); continue }
            val album = runCatching {
                context.contentResolver.openInputStream(Uri.parse(cueUri))?.use { input ->
                    CueSheet.parseBytes(input.readBytes().take(1024 * 1024).toByteArray())
                }
            }.getOrNull()
            if (album == null || album.tracks.size < 2) { out.put(JSObject.fromJSONObject(obj)); continue }
            val fileDurationMs = obj.optLong("duration", 0L) * 1000L
            var emitted = 0
            album.tracks.forEachIndexed { index, cueTrack ->
                val endMs = CueSheet.trackEndMs(album, index, fileDurationMs)
                if (endMs <= cueTrack.startMs) return@forEachIndexed
                val virtual = JSObject.fromJSONObject(JSONObject(obj.toString()))
                virtual.put("id", "${obj.optString("id", "local")}_cue${cueTrack.number}")
                if (cueTrack.title.isNotBlank()) virtual.put("title", cueTrack.title)
                if (cueTrack.performer.isNotBlank()) virtual.put("artist", cueTrack.performer)
                if (album.title.isNotBlank()) virtual.put("album", album.title)
                virtual.put("duration", ((endMs - cueTrack.startMs) / 1000L).toInt().coerceAtLeast(1))
                virtual.put("cueStartMs", cueTrack.startMs)
                virtual.put("cueEndMs", endMs)
                virtual.put("cueTrackNumber", cueTrack.number)
                out.put(virtual); emitted += 1
            }
            if (emitted == 0) out.put(JSObject.fromJSONObject(obj))
        }
        return out
    }

    private fun appendSafTreeTracks(
        safUris: List<String>,
        limit: Int,
        currentCount: Int,
        tracks: JSArray,
        folderStats: LinkedHashMap<String, LocalFolderStat>,
        seenDedupeKeys: HashSet<String>,
        trackObjByDedupeKey: HashMap<String, JSObject>,
        excludeRecordings: Boolean,
        excludeFolders: List<String>,
        coverBackfillPending: MutableList<CoverBackfillItem>,
    ): Int {
        var count = currentCount
        var safAdded = 0
        val safMaxAdded = 600
        val safMaxDepth = 4
        val deadlineMs = android.os.SystemClock.elapsedRealtime() + 3500L
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )

        for (rawUri in safUris) {
            // No count cap here: even at the track limit the walk
            // still attaches folder motion covers to emitted tracks.
            if (android.os.SystemClock.elapsedRealtime() > deadlineMs) break
            val treeUri = try {
                Uri.parse(rawUri)
            } catch (_: Exception) {
                null
            } ?: continue
            val rootDocId = try {
                DocumentsContract.getTreeDocumentId(treeUri)
            } catch (_: Exception) {
                continue
            }
            val (baseRelPath, _) = parseSafTreeDocumentId(rootDocId)
            val queue = ArrayDeque<Triple<String, String, Int>>()
            queue.addLast(Triple(rootDocId, baseRelPath, 0))
            // Album-folder motion covers by folder, so disc subfolders
            // inherit the album root's cover.mp4 (BFS: parents first).
            val motionCoverByFolder = HashMap<String, String>()

            while (queue.isNotEmpty()) {
                if (android.os.SystemClock.elapsedRealtime() > deadlineMs) break
                val (docId, curRelPath, depth) = queue.removeFirst()
                val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
                // Motion cover for this folder: candidates and the tracks
                // they will attach to, resolved once the folder is listed.
                // The persisted tree grant already covers the video
                // file; only its URI is recorded here and streamed
                // natively at playback time (no cache copy).
                val dirMotionCandidates = ArrayList<MotionCover.Candidate>()
                val dirTrackObjs = ArrayList<JSObject>()
                try {
                    context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                        val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                        val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                        val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                        val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                        val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

                        while (cursor.moveToNext()) {
                            if (android.os.SystemClock.elapsedRealtime() > deadlineMs) break
                            val childDocId = if (idIdx >= 0) cursor.getString(idIdx).orEmpty() else ""
                            if (childDocId.isEmpty()) continue
                            val displayName = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                            val mimeType = if (mimeIdx >= 0) cursor.getString(mimeIdx).orEmpty() else ""
                            // -1 = provider omitted COLUMN_SIZE (unknown,
                            // not empty): motion-cover candidates with
                            // unknown size must not be rejected.
                            val sizeBytes = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                                cursor.getLong(sizeIdx).coerceAtLeast(0L)
                            } else {
                                -1L
                            }
                            val lastMod = if (modIdx >= 0) cursor.getLong(modIdx).coerceAtLeast(0L) else 0L

                            if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
                                if (depth < safMaxDepth && !displayName.startsWith(".")) {
                                    val subRel = if (curRelPath == "根目錄") displayName else "$curRelPath/$displayName"
                                    val subDisplay = normalizeLocalAudioFolder(subRel)
                                    val subIsRecording = isRecordingOrSystemAudioPath(subRel, null)
                                    if (!isFolderSelectedByFilter(
                                            relFolderPath = subRel,
                                            displayFolder = subDisplay,
                                            looksLikeRecording = subIsRecording,
                                            includeFolders = emptyList(),
                                            excludeFolders = excludeFolders,
                                            excludeRecordings = excludeRecordings,
                                        )
                                    ) {
                                        continue
                                    }
                                    queue.addLast(Triple(childDocId, subRel, depth + 1))
                                }
                                continue
                            }

                            if (displayName.endsWith(".cue", ignoreCase = true)) {
                                val cueBase = displayName.substringBeforeLast('.', displayName).lowercase()
                                safCueUrisByKey["${curRelPath.lowercase()}|$cueBase"] =
                                    DocumentsContract.buildDocumentUriUsingTree(treeUri, childDocId).toString()
                                continue
                            }
                            if (MotionCover.isMotionCoverCandidate(displayName, sizeBytes)) {
                                dirMotionCandidates.add(
                                    MotionCover.Candidate(
                                        displayName = displayName,
                                        uri = DocumentsContract
                                            .buildDocumentUriUsingTree(treeUri, childDocId)
                                            .toString(),
                                        sizeBytes = sizeBytes,
                                        lastModifiedMs = lastMod,
                                    ),
                                )
                                continue
                            }

                            if (!isEligibleLocalAudio(0L, sizeBytes, displayName, mimeType, minDurationSec = 0)) {
                                continue
                            }

                            val folderDisplay = normalizeLocalAudioFolder(curRelPath)
                            val looksRecording = isRecordingOrSystemAudioPath(curRelPath, displayName)
                            val allowedByFilter = isFolderSelectedByFilter(
                                relFolderPath = curRelPath,
                                displayFolder = folderDisplay,
                                looksLikeRecording = looksRecording,
                                includeFolders = emptyList(),
                                excludeFolders = excludeFolders,
                                excludeRecordings = excludeRecordings,
                            )
                            val dedupeKey = buildLocalAudioDedupeKey(curRelPath, displayName, sizeBytes)
                            if (!seenDedupeKeys.add(dedupeKey)) {
                                // Already emitted via MediaStore: keep
                                // the existing object so this folder's
                                // motion cover attaches to it instead
                                // of being dropped with the duplicate.
                                trackObjByDedupeKey[dedupeKey]?.let { dirTrackObjs.add(it) }
                                continue
                            }

                            val prevStat = folderStats[curRelPath]
                            folderStats[curRelPath] = LocalFolderStat(
                                displayName = folderDisplay,
                                totalCount = (prevStat?.totalCount ?: 0) + 1,
                                includedCount = (prevStat?.includedCount ?: 0) + if (allowedByFilter) 1 else 0,
                                isRecordingLike = (prevStat?.isRecordingLike ?: false) || looksRecording,
                            )
                            if (!allowedByFilter) {
                                continue
                            }
                            if (count >= limit || safAdded >= safMaxAdded) {
                                continue
                            }

                            val (inferredTitle, inferredArtist) = inferTitleArtistFromFileName(displayName)
                            val format = inferAudioFormatLabel(displayName, mimeType)
                            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childDocId).toString()
                            val safCoverDir = File(context.applicationContext.cacheDir, "local_covers").apply { mkdirs() }
                            val safResolution = resolveLocalAudioCoverAndTags(
                                contentUri = docUri,
                                sizeBytes = sizeBytes,
                                formatHint = format,
                                coverDir = safCoverDir,
                                needTags = true,
                                allowFreshExtract = safAdded < 160 && android.os.SystemClock.elapsedRealtime() < deadlineMs,
                            )
                            val safCoverPath = safResolution.coverFilePath
                            val safEmbedded = safResolution.tags
                            if (safResolution.coverPending) {
                                coverBackfillPending.add(CoverBackfillItem(docUri, sizeBytes, format))
                            }
                            val safMerged = LocalAudioTagParser.mergeBestLocalTags(
                                mediaStoreTitle = "",
                                mediaStoreArtist = "",
                                mediaStoreAlbum = "",
                                embedded = safEmbedded,
                                displayName = displayName,
                                inferredTitle = inferredTitle,
                                inferredArtist = inferredArtist,
                            )

                            val safTrackObj = JSObject()
                                .put("id", "saf_${dedupeKey.hashCode()}")
                                .put("contentUri", docUri)
                                .put("title", safMerged.title)
                                .put("artist", safMerged.artist)
                                .put("album", safMerged.album.ifEmpty { folderDisplay })
                                .put("duration", (safMerged.durationMs / 1000L).toInt())
                                .put("sizeBytes", sizeBytes.coerceAtLeast(0L))
                                .put("fileName", displayName)
                                .put("folder", folderDisplay)
                                .put("relativePath", curRelPath)
                                .put("mimeType", mimeType)
                                .put("format", format)
                                .put("dateAdded", lastMod / 1000L)
                            if (safCoverPath.isNotEmpty()) {
                                safTrackObj.put("coverFilePath", safCoverPath)
                            }
                            if (safResolution.coverThumbFilePath.isNotEmpty()) {
                                safTrackObj.put("coverThumbFilePath", safResolution.coverThumbFilePath)
                            }
                            applyV27Tags(safTrackObj, safMerged)
                            applyMp4Probe(safTrackObj, format, probeMp4AudioForUri(docUri, sizeBytes, format))
                            applyLocalAudioSpec(
                                safTrackObj, docUri, sizeBytes, format,
                                (safMerged.durationMs / 1000L).toInt(), safCoverPath,
                            )
                            tracks.put(safTrackObj)
                            trackObjByDedupeKey[dedupeKey] = safTrackObj
                            dirTrackObjs.add(safTrackObj)
                            count += 1
                            safAdded += 1
                        }
                    }
                    if (dirMotionCandidates.isNotEmpty()) {
                        MotionCover.choose(dirMotionCandidates)?.let { chosen ->
                            motionCoverByFolder[curRelPath] = chosen.uri
                        }
                    }
                    if (dirTrackObjs.isNotEmpty()) {
                        // Own folder first, then the nearest ancestor
                        // (album root cover for disc subfolders).
                        val inherited = MotionCover.inheritFolderCover(
                            curRelPath, motionCoverByFolder,
                        )
                        if (inherited != null) {
                            for (obj in dirTrackObjs) obj.put("motionCover", inherited)
                        }
                    }
                } catch (_: Exception) {
                }
            }
        }
        return count
    }

    /**
     * v2.3 copied motion covers into cacheDir/motion_covers because the
     * WebView could not play content:// (nor HEVC). v2.4 streams the
     * content:// URI natively, so reclaim that cache (potentially ~1GB)
     * on scan; the same scan re-derives motionCover URIs for its tracks.
     */
    private fun cleanupLegacyMotionCoverCache() {
        runCatching {
            val dir = File(context.applicationContext.cacheDir, "motion_covers")
            if (dir.isDirectory) dir.deleteRecursively()
        }
    }

    /**
     * Attaches motionCover to MediaStore tracks whose folder contains a
     * video. Queries only the folders that produced tracks (chunked IN
     * selection on RELATIVE_PATH) and records the video's content://
     * URI; video content is never read at scan time. Requires
     * READ_MEDIA_VIDEO on API 33+; without it this is a no-op and SAF
     * folders still provide covers.
     */
    private fun applyMediaStoreMotionCovers(
        trackFolders: List<Pair<JSObject, String>>,
    ) {
        if (!isLocalVideoPermissionGranted()) return
        // Query track folders plus their ancestors (up to 3 levels) so
        // an album-root cover.mp4 is found for disc-subfolder tracks.
        val folders = trackFolders
            .flatMap { (_, folder) ->
                val chain = ArrayList<String>()
                var current = folder.trim().trim('/')
                var levels = 0
                while (current.isNotEmpty() && levels < 4) {
                    chain.add(current)
                    val cut = current.lastIndexOf('/')
                    if (cut < 0) break
                    current = current.substring(0, cut)
                    levels += 1
                }
                chain
            }
            .distinct()
            .filter { it.isNotBlank() && it != "根目錄" }
        if (folders.isEmpty()) return
        val candidatesByFolder = HashMap<String, MutableList<MotionCover.Candidate>>()
        val useRelativePath = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        val cols = mutableListOf(
            MediaStore.Video.Media._ID,
            MediaStore.Video.Media.DISPLAY_NAME,
            MediaStore.Video.Media.SIZE,
            MediaStore.Video.Media.DATE_MODIFIED,
        )
        if (useRelativePath) {
            cols.add(MediaStore.Video.Media.RELATIVE_PATH)
        } else {
            @Suppress("DEPRECATION")
            cols.add(MediaStore.Video.Media.DATA)
        }
        // Chunked to stay well under SQLite variable limits.
        for (chunk in folders.chunked(100)) {
            val selection: String?
            val selectionArgs: Array<String>?
            if (useRelativePath) {
                // MediaStore stores RELATIVE_PATH with a trailing slash;
                // match both spellings, case-insensitively (audio and
                // video rows do not always agree on folder case).
                val variants = chunk.flatMap { listOf(it, "$it/") }
                selection = "${MediaStore.Video.Media.RELATIVE_PATH} COLLATE NOCASE IN " +
                    variants.joinToString(",", "(", ")") { "?" }
                selectionArgs = variants.toTypedArray()
            } else {
                selection = null
                selectionArgs = null
            }
            context.contentResolver.query(
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                cols.toTypedArray(),
                selection,
                selectionArgs,
                null,
            )?.use { cursor ->
                val idIdx = cursor.getColumnIndex(MediaStore.Video.Media._ID)
                val nameIdx = cursor.getColumnIndex(MediaStore.Video.Media.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(MediaStore.Video.Media.SIZE)
                val modIdx = cursor.getColumnIndex(MediaStore.Video.Media.DATE_MODIFIED)
                val pathIdx = cursor.getColumnIndex(
                    if (useRelativePath) {
                        MediaStore.Video.Media.RELATIVE_PATH
                    } else {
                        @Suppress("DEPRECATION")
                        MediaStore.Video.Media.DATA
                    },
                )
                var rows = 0
                while (cursor.moveToNext() && rows < 5000) {
                    rows += 1
                    val name = if (nameIdx >= 0) cursor.getString(nameIdx).orEmpty() else ""
                    val size = if (sizeIdx >= 0) cursor.getLong(sizeIdx).coerceAtLeast(0L) else 0L
                    if (!MotionCover.isMotionCoverCandidate(name, size)) continue
                    val rawPath = if (pathIdx >= 0) cursor.getString(pathIdx).orEmpty() else ""
                    val folder = extractRelativeAudioFolderPath(rawPath, useRelativePath)
                    if (chunk.none { it.equals(folder, ignoreCase = true) }) continue
                    val id = if (idIdx >= 0) cursor.getLong(idIdx) else continue
                    val modifiedSec = if (modIdx >= 0) cursor.getLong(modIdx).coerceAtLeast(0L) else 0L
                    candidatesByFolder.getOrPut(folder) { ArrayList() }.add(
                        MotionCover.Candidate(
                            displayName = name,
                            uri = ContentUris.withAppendedId(
                                MediaStore.Video.Media.EXTERNAL_CONTENT_URI, id,
                            ).toString(),
                            sizeBytes = size,
                            lastModifiedMs = modifiedSec * 1000L,
                        ),
                    )
                }
            }
            if (!useRelativePath) break // legacy path scanned the whole index once
        }
        if (candidatesByFolder.isEmpty()) return
        val uriByFolder = HashMap<String, String>()
        for ((folder, candidates) in candidatesByFolder) {
            val chosen = MotionCover.choose(candidates) ?: continue
            uriByFolder[folder] = chosen.uri
        }
        if (uriByFolder.isEmpty()) return
        for ((trackObj, folder) in trackFolders) {
            MotionCover.inheritFolderCover(folder, uriByFolder)
                ?.let { trackObj.put("motionCover", it) }
        }
    }

    /** v2.7 tag fields onto a scanned track object. */
    private fun applyV27Tags(trackObj: JSObject, tags: ExtractedAudioTags?) {
        if (tags == null) return
        if (tags.discNumber > 0) trackObj.put("discNumber", tags.discNumber)
        if (tags.trackNumber > 0) trackObj.put("trackNumber", tags.trackNumber)
        tags.replayGainTrackDb?.let { trackObj.put("replayGainTrackDb", it) }
        tags.replayGainAlbumDb?.let { trackObj.put("replayGainAlbumDb", it) }
        tags.replayGainTrackPeak?.let { trackObj.put("replayGainTrackPeak", it) }
        tags.replayGainAlbumPeak?.let { trackObj.put("replayGainAlbumPeak", it) }
        if (tags.encoder.isNotEmpty()) trackObj.put("encoder", tags.encoder)
    }

    private fun readCachedAudioTags(tagsFile: File): ExtractedAudioTags? {
        if (!tagsFile.isFile || tagsFile.length() <= 2L) return null
        return runCatching {
            val obj = JSONObject(tagsFile.readText(Charsets.UTF_8))
            ExtractedAudioTags(
                title = obj.optString("title", ""),
                artist = obj.optString("artist", ""),
                album = obj.optString("album", ""),
                durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L),
                discNumber = obj.optInt("discNumber", 0),
                trackNumber = obj.optInt("trackNumber", 0),
                replayGainTrackDb = if (obj.has("replayGainTrackDb")) obj.optDouble("replayGainTrackDb") else null,
                replayGainAlbumDb = if (obj.has("replayGainAlbumDb")) obj.optDouble("replayGainAlbumDb") else null,
                replayGainTrackPeak = if (obj.has("replayGainTrackPeak")) obj.optDouble("replayGainTrackPeak") else null,
                replayGainAlbumPeak = if (obj.has("replayGainAlbumPeak")) obj.optDouble("replayGainAlbumPeak") else null,
                encoder = obj.optString("encoder", ""),
            )
        }.getOrNull()
    }

    private fun writeCachedAudioTags(tagsFile: File, tags: ExtractedAudioTags) {
        runCatching {
            val obj = JSONObject()
                .put("title", tags.title)
                .put("artist", tags.artist)
                .put("album", tags.album)
                .put("durationMs", tags.durationMs)
                .put("discNumber", tags.discNumber)
                .put("trackNumber", tags.trackNumber)
                .put("encoder", tags.encoder)
            tags.replayGainTrackDb?.let { obj.put("replayGainTrackDb", it) }
            tags.replayGainAlbumDb?.let { obj.put("replayGainAlbumDb", it) }
            tags.replayGainTrackPeak?.let { obj.put("replayGainTrackPeak", it) }
            tags.replayGainAlbumPeak?.let { obj.put("replayGainAlbumPeak", it) }
            tagsFile.writeText(obj.toString(), Charsets.UTF_8)
        }
    }

    private data class LocalCoverResolution(
        /** Full-resolution cover for the player page. */
        val coverFilePath: String,
        /** 480px cover for lists/grids (≥2× card size); falls back to [coverFilePath]. */
        val coverThumbFilePath: String = "",
        val tags: ExtractedAudioTags? = null,
        val didExtractFresh: Boolean = false,
        /** True when the scan budget cut extraction off; queue for backfill. */
        val coverPending: Boolean = false,
    )

    private fun resolveLocalAudioCoverAndTags(
        contentUri: String,
        sizeBytes: Long,
        formatHint: String,
        coverDir: File,
        needTags: Boolean,
        allowFreshExtract: Boolean,
    ): LocalCoverResolution {
        if (contentUri.isBlank()) return LocalCoverResolution("")
        // v5 key: tiered cache (full-resolution large + 480px thumb).
        // Bumping from v4 invalidates the old 320px thumbs (short of 2×
        // on album-grid cards) and 320px system-thumbnail large tiers
        // that the player page upscaled into a blur; re-extracted once.
        // Tags keep their v3 key so the bump does not force a tag rescan.
        val key = LocalAudioTagParser.coverCacheKey(contentUri, sizeBytes)
        val imgFile = File(coverDir, "$key.jpg")
        val thumbFile = File(coverDir, "$key.thumb.jpg")
        val missFile = File(coverDir, "$key.none")
        val tagsKey = LocalAudioTagParser.coverCacheKey(contentUri, sizeBytes, version = "v4") // v2.7 fields
        val tagsFile = File(coverDir, "$tagsKey.tags.json")

        val hasCachedCover = imgFile.isFile && imgFile.length() > 128L
        val coverKnown = hasCachedCover || missFile.isFile
        val cachedTags = readCachedAudioTags(tagsFile)
        val tagsKnown = !needTags || cachedTags != null
        val cachedCoverPath = if (hasCachedCover) imgFile.absolutePath else ""
        val cachedThumbPath = when {
            thumbFile.isFile && thumbFile.length() > 128L -> thumbFile.absolutePath
            else -> cachedCoverPath
        }

        if (coverKnown && tagsKnown) {
            return LocalCoverResolution(cachedCoverPath, cachedThumbPath, cachedTags)
        }
        if (!allowFreshExtract) {
            // Scan budget exhausted: caller queues this track for the
            // background backfill instead of dropping its cover forever.
            return LocalCoverResolution(
                cachedCoverPath, cachedThumbPath, cachedTags, coverPending = true,
            )
        }

        val uri = try {
            Uri.parse(contentUri)
        } catch (_: Exception) {
            return LocalCoverResolution(cachedCoverPath, cachedThumbPath, cachedTags)
        }

        // Original embedded picture bytes, kept undecoded so the large
        // tier can store them at full resolution without a re-encode.
        var coverBytes: ByteArray? = null
        var extractedTitle = ""
        var extractedArtist = ""
        var extractedAlbum = ""
        var extractedDurMs = 0L
        var retrieverReadFailed = false
        var sawUndecodableCover = false

        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context.applicationContext, uri)
            if (!coverKnown) {
                val embedded = retriever.embeddedPicture
                if (embedded != null && embedded.size > 64) {
                    if (coverImageBounds(embedded) != null) {
                        coverBytes = embedded
                    } else {
                        sawUndecodableCover = true
                    }
                }
            }
            if (!tagsKnown || !coverKnown) {
                extractedTitle = LocalAudioTagParser.repairMojibake(
                    retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE),
                )
                val rawArt = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
                    ?.takeIf { !LocalAudioTagParser.isUnknownTagValue(it) }
                    ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)
                extractedArtist = LocalAudioTagParser.repairMojibake(rawArt)
                extractedAlbum = LocalAudioTagParser.repairMojibake(
                    retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM),
                )
                extractedDurMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                    ?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
            }
        } catch (_: Exception) {
            retrieverReadFailed = true
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
            }
        }

        // Direct embedded-cover parse (MP4 covr / FLAC PICTURE / ID3 APIC)
        // when the retriever found no picture: on real devices it misses
        // covers that are plainly in the file (notably ALAC/M4A).
        var directParse: EmbeddedCoverResult = EmbeddedCoverResult.Unreadable
        if (!coverKnown && coverBytes == null) {
            directParse = extractEmbeddedCoverForUri(uri, sizeBytes)
            if (directParse is EmbeddedCoverResult.Found) {
                if (coverImageBounds(directParse.bytes) != null) {
                    coverBytes = directParse.bytes
                } else {
                    sawUndecodableCover = true
                }
            }
        }

        // Direct ID3v2 / FLAC VorbisComment binary fallback when MediaMetadataRetriever misses embedded tags
        var finalTags = ExtractedAudioTags(
            title = extractedTitle,
            artist = extractedArtist,
            album = extractedAlbum,
            durationMs = extractedDurMs,
        )
        // v2.7: always direct-parse in the fresh path so disc/track,
        // ReplayGain and encoder tags load even for well-tagged files.
        if (true) {
            val direct = LocalAudioTagParser.parseEmbeddedTagsFromUri(context.applicationContext, contentUri, formatHint)
            if (direct != null) {
                finalTags = finalTags.copy(
                    title = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.title)) finalTags.title else direct.title,
                    artist = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.artist)) finalTags.artist else direct.artist,
                    album = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.album)) finalTags.album else direct.album,
                    durationMs = finalTags.durationMs.takeIf { it > 0L } ?: direct.durationMs,
                    discNumber = direct.discNumber,
                    trackNumber = direct.trackNumber,
                    replayGainTrackDb = direct.replayGainTrackDb,
                    replayGainAlbumDb = direct.replayGainAlbumDb,
                    replayGainTrackPeak = direct.replayGainTrackPeak,
                    replayGainAlbumPeak = direct.replayGainAlbumPeak,
                    encoder = direct.encoder,
                )
            }
        }
        // Never let a fresh extraction that came back emptier (e.g. cover
        // backfill on a file the retriever cannot open) clobber good
        // previously cached tags.
        if (cachedTags != null) {
            finalTags = finalTags.copy(
                title = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.title)) finalTags.title else cachedTags.title,
                artist = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.artist)) finalTags.artist else cachedTags.artist,
                album = if (!LocalAudioTagParser.isUnknownTagValue(finalTags.album)) finalTags.album else cachedTags.album,
                durationMs = finalTags.durationMs.takeIf { it > 0L } ?: cachedTags.durationMs,
                discNumber = if (finalTags.discNumber > 0) finalTags.discNumber else cachedTags.discNumber,
                trackNumber = if (finalTags.trackNumber > 0) finalTags.trackNumber else cachedTags.trackNumber,
                replayGainTrackDb = finalTags.replayGainTrackDb ?: cachedTags.replayGainTrackDb,
                replayGainAlbumDb = finalTags.replayGainAlbumDb ?: cachedTags.replayGainAlbumDb,
                replayGainTrackPeak = finalTags.replayGainTrackPeak ?: cachedTags.replayGainTrackPeak,
                replayGainAlbumPeak = finalTags.replayGainAlbumPeak ?: cachedTags.replayGainAlbumPeak,
                encoder = finalTags.encoder.ifEmpty { cachedTags.encoder },
            )
        }
        writeCachedAudioTags(tagsFile, finalTags)

        var resolvedCoverPath = cachedCoverPath
        var resolvedThumbPath = cachedThumbPath
        if (!coverKnown) {
            var thumbBmp: Bitmap? = null
            if (coverBytes == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    // Ask the system for a player-sized thumbnail; the
                    // old 320px request became the large tier and the
                    // player page upscaled it ~3x into a blur. The
                    // provider may still return smaller — that is the
                    // best available when no embedded art parses.
                    thumbBmp = context.applicationContext.contentResolver
                        .loadThumbnail(uri, Size(1200, 1200), null)
                } catch (_: Exception) {
                    // No system thumbnail is not evidence the file is
                    // unreadable; it does not block the miss decision.
                }
            }
            if (coverBytes == null && thumbBmp == null) {
                // Cache a permanent ".none" miss only when the direct
                // parse cleanly determined there is no embedded picture.
                // Read failures, truncation, malformed tags and
                // undecodable pictures stay uncached so a later scan
                // retries instead of hiding the cover forever.
                val readFailedWithoutCleanParse =
                    retrieverReadFailed && directParse !is EmbeddedCoverResult.NotPresent
                if (!sawUndecodableCover &&
                    LocalAudioTagParser.shouldCacheCoverMiss(directParse, readFailedWithoutCleanParse)
                ) {
                    try {
                        missFile.createNewFile()
                    } catch (_: Exception) {
                    }
                }
            } else {
                val written = writeTieredCoverCache(
                    coverDir = coverDir,
                    key = key,
                    imgFile = imgFile,
                    thumbFile = thumbFile,
                    coverBytes = coverBytes,
                    thumbBitmap = thumbBmp,
                )
                thumbBmp?.recycle()
                if (written) {
                    if (missFile.exists()) missFile.delete()
                    resolvedCoverPath = imgFile.absolutePath
                    resolvedThumbPath = thumbFile.absolutePath
                }
            }
        }
        return LocalCoverResolution(
            resolvedCoverPath, resolvedThumbPath, finalTags, didExtractFresh = true,
        )
    }

    /** (width, height) of encoded image bytes without decoding pixels. */
    private fun coverImageBounds(bytes: ByteArray): Pair<Int, Int>? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        return if (bounds.outWidth > 0 && bounds.outHeight > 0) {
            bounds.outWidth to bounds.outHeight
        } else {
            null
        }
    }

    /**
     * Writes the tiered cover cache: [imgFile] at (near) original
     * resolution for the player page, [thumbFile] at 480px for
     * lists/grids (at least 2x their CSS size).
     * A JPEG within sane bounds is stored byte-for-byte (no decode, no
     * re-encode loss); oversized or non-JPEG art is sampled down to at
     * most 1600px and re-encoded once at q90, which keeps scan memory
     * bounded (~10 MB transient bitmap worst case) while staying sharp
     * on a phone-sized player page.
     */
    private fun writeTieredCoverCache(
        coverDir: File,
        key: String,
        imgFile: File,
        thumbFile: File,
        coverBytes: ByteArray?,
        thumbBitmap: Bitmap?,
    ): Boolean {
        return runCatching {
            val largeTmp = File(coverDir, "$key.tmp")
            val thumbTmp = File(coverDir, "$key.thumb.tmp")
            if (coverBytes != null) {
                val bounds = coverImageBounds(coverBytes) ?: return false
                val maxDim = maxOf(bounds.first, bounds.second)
                val isJpeg = coverBytes.size > 3 &&
                    coverBytes[0] == 0xFF.toByte() && coverBytes[1] == 0xD8.toByte()
                if (isJpeg && maxDim <= 2048 && coverBytes.size <= 4 * 1024 * 1024) {
                    largeTmp.writeBytes(coverBytes)
                } else {
                    val bmp = decodeCoverBitmap(coverBytes, maxDimension = 1600)
                        ?: return false
                    try {
                        FileOutputStream(largeTmp).use { fos ->
                            bmp.compress(Bitmap.CompressFormat.JPEG, 90, fos)
                        }
                    } finally {
                        bmp.recycle()
                    }
                }
                val thumb = decodeCoverBitmap(coverBytes, maxDimension = 960)
                    ?: return false
                try {
                    writeScaledJpeg(thumb, 480, 85, thumbTmp)
                } finally {
                    thumb.recycle()
                }
            } else if (thumbBitmap != null) {
                // Large tier keeps the full system thumbnail (up to
                // 1200px); thumb tier is its 480px downscale — the
                // tiers must not share one small file again.
                writeScaledJpeg(thumbBitmap, 1200, 90, largeTmp)
                writeScaledJpeg(thumbBitmap, 480, 85, thumbTmp)
            } else {
                return false
            }
            moveIntoPlace(largeTmp, imgFile)
            moveIntoPlace(thumbTmp, thumbFile)
            imgFile.isFile && imgFile.length() > 128L
        }.getOrDefault(false)
    }

    private fun writeScaledJpeg(source: Bitmap, maxDimension: Int, quality: Int, out: File) {
        val scaled = if (source.width > maxDimension || source.height > maxDimension) {
            val ratio = maxDimension.toFloat() / maxOf(source.width, source.height).toFloat()
            val w = (source.width * ratio).toInt().coerceAtLeast(1)
            val h = (source.height * ratio).toInt().coerceAtLeast(1)
            Bitmap.createScaledBitmap(source, w, h, true)
        } else {
            source
        }
        try {
            FileOutputStream(out).use { fos ->
                scaled.compress(Bitmap.CompressFormat.JPEG, quality, fos)
            }
        } finally {
            if (scaled !== source) scaled.recycle()
        }
    }

    private fun moveIntoPlace(tmpFile: File, target: File) {
        if (target.exists()) target.delete()
        if (!tmpFile.renameTo(target)) {
            tmpFile.copyTo(target, overwrite = true)
            tmpFile.delete()
        }
    }

    /** Sampled decode of embedded cover bytes (max dimension ~[maxDimension]px). */
    private fun decodeCoverBitmap(bytes: ByteArray, maxDimension: Int): Bitmap? {
        if (bytes.isEmpty()) return null
        return runCatching {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
            while (maxDim / sample > maxDimension) {
                sample *= 2
            }
            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
        }.getOrNull()
    }

    /**
     * Direct embedded-cover parse via random access on the content fd.
     * Any failure to open/read is Unreadable, never a cached miss.
     */
    private fun extractEmbeddedCoverForUri(uri: Uri, sizeBytes: Long): EmbeddedCoverResult {
        return runCatching {
            val pfd = context.contentResolver.openFileDescriptor(uri, "r")
                ?: return EmbeddedCoverResult.Unreadable
            pfd.use {
                FileInputStream(it.fileDescriptor).use { fis ->
                    val channel = fis.channel
                    val fileSize = runCatching { channel.size() }.getOrDefault(sizeBytes)
                    if (fileSize <= 0L) return EmbeddedCoverResult.Unreadable
                    LocalAudioTagParser.extractEmbeddedCover(fileSize) { offset, length ->
                        runCatching {
                            channel.position(offset)
                            val buf = ByteArray(length)
                            val bb = ByteBuffer.wrap(buf)
                            var total = 0
                            while (total < length) {
                                val n = channel.read(bb)
                                if (n <= 0) break
                                total += n
                            }
                            when {
                                total <= 0 -> null
                                total < length -> buf.copyOf(total)
                                else -> buf
                            }
                        }.getOrNull()
                    }
                }
            }
        }.getOrDefault(EmbeddedCoverResult.Unreadable)
    }

    private fun enqueueCoverBackfill(items: List<CoverBackfillItem>) {
        for (item in items) {
            if (coverBackfillQueue.size >= 2000) break
            if (coverBackfillQueuedKeys.add(item.contentUri)) {
                coverBackfillQueue.add(item)
            }
        }
        startCoverBackfillIfNeeded()
    }

    private fun startCoverBackfillIfNeeded() {
        if (coverBackfillQueue.isEmpty()) return
        if (!coverBackfillRunning.compareAndSet(false, true)) return
        val started = runCatching {
            coverBackfillExecutor.execute {
                try {
                    while (true) {
                        val item = coverBackfillQueue.poll() ?: break
                        coverBackfillQueuedKeys.remove(item.contentUri)
                        runCatching {
                            val coverDir = File(
                                context.applicationContext.cacheDir,
                                "local_covers",
                            ).apply { mkdirs() }
                            resolveLocalAudioCoverAndTags(
                                contentUri = item.contentUri,
                                sizeBytes = item.sizeBytes,
                                formatHint = item.formatHint,
                                coverDir = coverDir,
                                needTags = true,
                                allowFreshExtract = true,
                            )
                        }
                    }
                } finally {
                    coverBackfillRunning.set(false)
                    // Items may have arrived between the last poll and the
                    // flag reset; restart so they are not stranded.
                    startCoverBackfillIfNeeded()
                }
            }
        }.isSuccess
        if (!started) coverBackfillRunning.set(false)
    }

    @PluginMethod
    fun isIgnoringBatteryOptimizations(call: PluginCall) {
        val ignored = try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm?.isIgnoringBatteryOptimizations(context.packageName) ?: false
        } catch (_: Exception) {
            false
        }
        call.resolve(JSObject().put("ignored", ignored))
    }

    @PluginMethod
    fun openBatteryOptimizationSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
                call.resolve(JSObject().put("opened", true))
            } catch (_: Exception) {
                call.resolve(JSObject().put("opened", false))
            }
        }
    }

    @PluginMethod
    fun openAppNotificationSettings(call: PluginCall) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                }
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            call.resolve(JSObject().put("opened", false))
        }
    }

    @PluginMethod
    fun getSnapshotCacheStats(call: PluginCall) {
        var totalBytes = 0L
        var playlistCount = 0
        try {
            val sql = """
                SELECT k, LENGTH(CAST(v AS BLOB)) AS sz
                FROM kv_store
                WHERE k LIKE 'playlist.snap.v1:%'
                   OR k LIKE 'playlists.list.v1:%'
                   OR k LIKE 'daily.recommend.v1:%'
                   OR k LIKE 'playlist.covers.%'
            """.trimIndent()
            dbHelper.readableDatabase.rawQuery(sql, null).use { c ->
                while (c.moveToNext()) {
                    val key = c.getString(0) ?: ""
                    totalBytes += c.getLong(1).coerceAtLeast(0L)
                    if (key.startsWith("playlist.snap.v1:")) {
                        playlistCount += 1
                    }
                }
            }
        } catch (_: Exception) {
        }
        call.resolve(
            JSObject()
                .put("usedBytes", totalBytes)
                .put("playlistCount", playlistCount),
        )
    }

    @PluginMethod
    fun clearSnapshotCache(call: PluginCall) {
        val cleared = try {
            dbHelper.writableDatabase.delete(
                "kv_store",
                "k LIKE 'playlist.snap.v1:%' OR k LIKE 'playlists.list.v1:%' OR k LIKE 'daily.recommend.v1:%' OR k LIKE 'playlist.covers.%'",
                null,
            )
            true
        } catch (_: Exception) {
            false
        }
        call.resolve(JSObject().put("cleared", cleared))
    }

    @PluginMethod
    fun openAppDetailsSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", context.packageName, null)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            call.resolve(JSObject().put("opened", false))
        }
    }

    @PluginMethod
    fun openExternalUrl(call: PluginCall) {
        val url = call.getString("url")?.trim() ?: ""
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            call.resolve(JSObject().put("opened", false))
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            call.resolve(JSObject().put("opened", false))
        }
    }

    @PluginMethod
    fun cancelUpdateDownload(call: PluginCall) {
        updateDownloadCancelled.set(true)
        try {
            activeUpdateCall.getAndSet(null)?.cancel()
        } catch (_: Exception) {
        }
        call.resolve(JSObject().put("cancelled", true))
    }

    @PluginMethod
    fun downloadAndInstallApk(call: PluginCall) {
        val expectedSha256 = call.getString("expectedSha256")?.trim()?.lowercase().orEmpty()
        val expectedSizeBytes = (call.getData().optLong("expectedSizeBytes", 0L)).coerceAtLeast(0L)
        val candidateList = mutableListOf<Pair<String, String>>()
        val rawCandidates = call.getArray("candidates")
        if (rawCandidates != null) {
            for (i in 0 until rawCandidates.length()) {
                val obj = rawCandidates.optJSONObject(i) ?: continue
                val u = obj.optString("url", "").trim()
                val lbl = obj.optString("label", "").trim().ifEmpty { "線路 ${i + 1}" }
                if (isUpdateCandidateAllowed(u, expectedSha256)) {
                    candidateList.add(u to lbl)
                }
            }
        }
        val fallbackUrl = call.getString("url")?.trim() ?: ""
        if (candidateList.isEmpty() && isUpdateCandidateAllowed(fallbackUrl, expectedSha256)) {
            candidateList.add(fallbackUrl to "GitHub")
        }
        if (candidateList.isEmpty()) {
            call.resolve(
                JSObject()
                    .put("started", false)
                    .put("message", "更新地址須為 HTTPS，且非 GitHub 鏡像須具備有效 SHA-256 完整性校驗"),
            )
            return
        }
        val rawName = call.getString("fileName")?.trim().orEmpty()
        val safeName = if (rawName.endsWith(".apk", ignoreCase = true)) {
            rawName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        } else {
            "MIYIN-update.apk"
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            try {
                val permIntent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                    data = Uri.parse("package:${context.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(permIntent)
            } catch (_: Exception) {
                // ignore
            }
            call.resolve(
                JSObject()
                    .put("started", false)
                    .put("needsInstallPermission", true)
                    .put("message", "請先開啟「允許安裝未知應用」，返回後再點擊立即安裝"),
            )
            return
        }

        if (!updateDownloadInProgress.compareAndSet(false, true)) {
            call.resolve(
                JSObject()
                    .put("started", false)
                    .put("message", "更新包正在下載中，請稍候"),
            )
            return
        }

        updateDownloadCancelled.set(false)
        call.resolve(JSObject().put("started", true).put("needsInstallPermission", false))

        updateExecutor.execute {
            val updatesDir = File(context.cacheDir, "updates")
            if (!updatesDir.exists()) updatesDir.mkdirs()
            val apkFile = File(updatesDir, safeName)
            var lastError = "所有更新線路均暫不可達，請稍後重試或點擊瀏覽器加速下載"

            try {
                for ((idx, pair) in candidateList.withIndex()) {
                    if (updateDownloadCancelled.get()) break
                    val (targetUrl, nodeLabel) = pair
                    if (apkFile.exists()) apkFile.delete()
                    notifyUpdateProgress(0L, expectedSizeBytes, if (idx == 0) 2 else 4, false, nodeLabel, null)

                    try {
                        val req = Request.Builder()
                            .url(targetUrl)
                            .header("User-Agent", "MELUNE-Android/${BuildConfig.VERSION_NAME}")
                            .header("Accept-Encoding", "identity")
                            .build()
                        val httpCall = updateHttpClient.newCall(req)
                        activeUpdateCall.set(httpCall)
                        val downloadedOk = httpCall.execute().use { res ->
                            if (!res.isSuccessful) {
                                lastError = "$nodeLabel 失敗（HTTP ${res.code}）"
                                return@use false
                            }
                            val body = res.body ?: run {
                                lastError = "$nodeLabel 響應為空"
                                return@use false
                            }
                            val contentLen = body.contentLength().coerceAtLeast(0L)
                            val total = if (contentLen > 0L) contentLen else expectedSizeBytes
                            var downloaded = 0L
                            var lastEmit = 0L
                            val startedAt = System.currentTimeMillis()
                            val buf = ByteArray(16 * 1024)
                            val headerBytes = ByteArray(4)
                            var headerRead = 0
                            val shaDigest = MessageDigest.getInstance("SHA-256")
                            notifyUpdateProgress(0L, total, 2, false, nodeLabel, null)

                            body.byteStream().use { input ->
                                FileOutputStream(apkFile).use { out ->
                                    while (true) {
                                        if (updateDownloadCancelled.get()) {
                                            return@use false
                                        }
                                        val read = input.read(buf)
                                        if (read == -1) break
                                        if (headerRead < 4) {
                                            val copyLen = minOf(read, 4 - headerRead)
                                            System.arraycopy(buf, 0, headerBytes, headerRead, copyLen)
                                            headerRead += copyLen
                                            if (headerRead == 4 && !isValidApkHeader(headerBytes)) {
                                                lastError = "$nodeLabel 返回非 APK 內容，正在切換線路"
                                                return@use false
                                            }
                                        }
                                        out.write(buf, 0, read)
                                        shaDigest.update(buf, 0, read)
                                        downloaded += read
                                        val now = System.currentTimeMillis()
                                        if (now - lastEmit >= 150L) {
                                            lastEmit = now
                                            val elapsedMs = (now - startedAt).coerceAtLeast(1L)
                                            val speedBps = (downloaded * 1000L) / elapsedMs
                                            val pct = if (total > 0L) {
                                                ((downloaded * 100L) / total).toInt().coerceIn(2, 99)
                                            } else {
                                                minOf(92, 6 + (downloaded / (512L * 1024L)).toInt())
                                            }
                                            notifyUpdateProgress(downloaded, total, pct, false, nodeLabel, null, speedBps, false)
                                        }
                                    }
                                    out.flush()
                                }
                            }

                            if (updateDownloadCancelled.get()) {
                                return@use false
                            }
                            if (headerRead < 4 || !isValidApkHeader(headerBytes) || downloaded < 1024L * 100L) {
                                lastError = "$nodeLabel 安裝包不完整，正在切換線路"
                                return@use false
                            }
                            if (isValidSha256Hex(expectedSha256)) {
                                val actualSha = shaDigest.digest().joinToString("") { "%02x".format(it) }
                                if (!actualSha.equals(expectedSha256, ignoreCase = true)) {
                                    lastError = "$nodeLabel 完整性校驗失敗，正在切換安全線路"
                                    return@use false
                                }
                            }

                            val elapsedMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
                            val finalSpeed = (downloaded * 1000L) / elapsedMs
                            notifyUpdateProgress(downloaded, total.coerceAtLeast(downloaded), 100, true, nodeLabel, null, finalSpeed, false)
                            true
                        }

                        if (updateDownloadCancelled.get()) {
                            if (apkFile.exists()) apkFile.delete()
                            notifyUpdateProgress(0L, expectedSizeBytes, 0, false, nodeLabel, null, 0L, true)
                            return@execute
                        }

                        if (downloadedOk) {
                            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
                            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(uri, "application/vnd.android.package-archive")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            context.startActivity(installIntent)
                            return@execute
                        }
                    } catch (e: Exception) {
                        if (updateDownloadCancelled.get()) {
                            if (apkFile.exists()) apkFile.delete()
                            notifyUpdateProgress(0L, expectedSizeBytes, 0, false, nodeLabel, null, 0L, true)
                            return@execute
                        }
                        lastError = "$nodeLabel 連線失敗：${e.message ?: "逾時"}"
                    } finally {
                        activeUpdateCall.set(null)
                        if (!apkFile.exists() || apkFile.length() < 1024L * 100L || updateDownloadCancelled.get()) {
                            apkFile.delete()
                        }
                    }
                }

                if (apkFile.exists()) apkFile.delete()
                if (updateDownloadCancelled.get()) {
                    notifyUpdateProgress(0L, expectedSizeBytes, 0, false, null, null, 0L, true)
                } else {
                    notifyUpdateProgress(0L, 0L, 0, false, null, lastError, 0L, false)
                }
            } finally {
                activeUpdateCall.set(null)
                updateDownloadInProgress.set(false)
            }
        }
    }

    private fun notifyUpdateProgress(
        downloadedBytes: Long,
        totalBytes: Long,
        percent: Int,
        done: Boolean,
        sourceLabel: String?,
        error: String?,
        speedBytesPerSec: Long = 0L,
        cancelled: Boolean = false,
    ) {
        val obj = JSObject()
            .put("downloadedBytes", downloadedBytes)
            .put("totalBytes", totalBytes)
            .put("percent", percent)
            .put("done", done)
            .put("speedBytesPerSec", speedBytesPerSec)
            .put("cancelled", cancelled)
        if (!sourceLabel.isNullOrBlank()) obj.put("sourceLabel", sourceLabel)
        if (!error.isNullOrBlank()) obj.put("error", error)
        notifyListeners("updateDownloadProgress", obj)
    }

    private fun cleanupLegacyNotificationChannels() {
        try {
            val intent = Intent().setComponent(
                ComponentName(context.packageName, "com.xhd2005.puretone.plugins.VipReminderReceiver"),
            )
            val pi = PendingIntent.getBroadcast(
                context,
                LEGACY_REMINDER_ALARM_REQ_CODE,
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
            )
            if (pi != null) {
                val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                alarmManager.cancel(pi)
                pi.cancel()
            }
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(LEGACY_REMINDER_NOTIFICATION_ID)
            nm.cancel(LEGACY_ISLAND_NOTIFICATION_ID)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                for (channelId in EchoPlaybackService.LEGACY_NOTIFICATION_CHANNELS) {
                    nm.deleteNotificationChannel(channelId)
                }
            }
        } catch (_: Exception) {
            // non-fatal legacy cleanup
        }
    }

    @PluginMethod
    fun copyToClipboard(call: PluginCall) {
        val text = call.getString("text") ?: ""
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("MIYIN", text))
        call.resolve()
    }

    @PluginMethod
    fun isWeChatInstalled(call: PluginCall) {
        call.resolve(JSObject().put("installed", isPackageInstalled(WECHAT_PKG)))
    }

    @PluginMethod
    fun launchKugouWithQr(call: PluginCall) {
        val rawB64 = call.getString("base64Image")?.trim() ?: ""
        ioExecutor.execute {
            val saved = if (rawB64.isNotEmpty()) {
                val cleanB64 = rawB64.substringAfter("base64,", rawB64)
                try {
                    val bytes = Base64.decode(cleanB64, Base64.DEFAULT)
                    saveImageToGallery(bytes, "puretone_kugou_qr_${System.currentTimeMillis()}.png", "image/png")
                } catch (_: Exception) {
                    false
                }
            } else {
                false
            }

            val targetPkg = when {
                isPackageInstalled(KUGOU_LITE_PKG) -> KUGOU_LITE_PKG
                isPackageInstalled(KUGOU_MAIN_PKG) -> KUGOU_MAIN_PKG
                else -> null
            }

            if (targetPkg == null) {
                call.resolve(
                    JSObject()
                        .put("launched", false)
                        .put("savedToGallery", saved)
                        .put("appName", "")
                        .put("message", if (saved) "二維碼已存至相簿首張，未檢測到酷狗客戶端" else "未檢測到酷狗客戶端"),
                )
                return@execute
            }

            val appLabel = if (targetPkg == KUGOU_LITE_PKG) "酷狗概念版" else "酷狗音樂"
            val launched = try {
                val launchIntent = context.packageManager.getLaunchIntentForPackage(targetPkg)
                if (launchIntent != null) {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(launchIntent)
                    true
                } else {
                    false
                }
            } catch (_: Exception) {
                false
            }

            call.resolve(
                JSObject()
                    .put("launched", launched)
                    .put("savedToGallery", saved)
                    .put("appName", appLabel)
                    .put("message", if (launched) "已存相簿首張並開啟$appLabel，點掃一掃選取相簿即可登入" else "無法喚起$appLabel"),
            )
        }
    }

    @PluginMethod
    fun launchWeChatScanWithQr(call: PluginCall) {
        val rawB64 = call.getString("base64Image")?.trim() ?: ""
        if (rawB64.isEmpty()) {
            call.reject("Missing base64Image")
            return
        }
        ioExecutor.execute {
            val cleanB64 = rawB64.substringAfter("base64,", rawB64)
            val bytes = try {
                Base64.decode(cleanB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("Invalid base64 image", e)
                return@execute
            }

            val saved = saveImageToGallery(bytes, "puretone_wx_login_${System.currentTimeMillis()}.jpg", "image/jpeg")

            if (!isPackageInstalled(WECHAT_PKG)) {
                call.resolve(
                    JSObject()
                        .put("launched", false)
                        .put("savedToGallery", saved)
                        .put("message", "未檢測到微信客戶端"),
                )
                return@execute
            }

            val launched = try {
                val scanIntent = Intent().apply {
                    component = ComponentName(WECHAT_PKG, "com.tencent.mm.ui.LauncherUI")
                    action = Intent.ACTION_VIEW
                    putExtra("LauncherUI.From.Scaner.Shortcut", true)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
                context.startActivity(scanIntent)
                true
            } catch (_: Exception) {
                try {
                    val launchIntent = context.packageManager.getLaunchIntentForPackage(WECHAT_PKG)
                    if (launchIntent != null) {
                        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(launchIntent)
                        true
                    } else {
                        false
                    }
                } catch (_: Exception) {
                    false
                }
            }

            call.resolve(
                JSObject()
                    .put("launched", launched)
                    .put("savedToGallery", saved)
                    .put("message", if (launched) "已儲存至相簿首張並開啟微信" else "無法喚起微信"),
            )
        }
    }

    @PluginMethod
    fun saveImageToGallery(call: PluginCall) {
        val rawB64 = call.getString("base64Image")?.trim() ?: ""
        if (rawB64.isEmpty()) {
            call.reject("Missing base64Image")
            return
        }
        val rawName = call.getString("fileName")?.trim().takeIf { !it.isNullOrBlank() }
            ?: "MELUNE_Poster_${System.currentTimeMillis()}.png"
        ioExecutor.execute {
            val cleanB64 = rawB64.substringAfter("base64,", rawB64)
            val bytes = try {
                Base64.decode(cleanB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("Invalid base64 image", e)
                return@execute
            }
            val safeName = rawName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val mime = if (safeName.endsWith(".jpg", true) || safeName.endsWith(".jpeg", true)) "image/jpeg" else "image/png"
            val saved = saveImageToGallery(bytes, safeName, mime)
            call.resolve(JSObject().put("saved", saved))
        }
    }

    @PluginMethod
    fun shareImage(call: PluginCall) {
        val rawB64 = call.getString("base64Image")?.trim() ?: ""
        if (rawB64.isEmpty()) {
            call.reject("Missing base64Image")
            return
        }
        val title = call.getString("title")?.trim().takeIf { !it.isNullOrBlank() } ?: "分享歌詞海報"
        ioExecutor.execute {
            val cleanB64 = rawB64.substringAfter("base64,", rawB64)
            val bytes = try {
                Base64.decode(cleanB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("Invalid base64 image", e)
                return@execute
            }
            try {
                val shareDir = File(context.cacheDir, "share").apply { if (!exists()) mkdirs() }
                val cacheFile = File(shareDir, "puretone_share_poster.png")
                cacheFile.writeBytes(bytes)
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", cacheFile)
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "image/png"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                val chooser = Intent.createChooser(shareIntent, title).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(chooser)
                call.resolve(JSObject().put("launched", true))
            } catch (e: Exception) {
                call.resolve(JSObject().put("launched", false).put("message", e.message ?: "無法調起系統分享"))
            }
        }
    }

    @PluginMethod
    fun shareQrToWeChat(call: PluginCall) {
        val rawB64 = call.getString("base64Image")?.trim() ?: ""
        if (rawB64.isEmpty()) {
            call.reject("Missing base64Image")
            return
        }
        ioExecutor.execute {
            val cleanB64 = rawB64.substringAfter("base64,", rawB64)
            val bytes = try {
                Base64.decode(cleanB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("Invalid base64 image", e)
                return@execute
            }

            try {
                val shareDir = File(context.cacheDir, "share").apply { if (!exists()) mkdirs() }
                val cacheFile = File(shareDir, "wx_login_qr.jpg")
                cacheFile.writeBytes(bytes)
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", cacheFile)

                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "image/jpeg"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }

                if (isPackageInstalled(WECHAT_PKG)) {
                    try {
                        val wxDirect = Intent(shareIntent).apply {
                            component = ComponentName(WECHAT_PKG, "com.tencent.mm.ui.tools.ShareImgUI")
                        }
                        context.startActivity(wxDirect)
                        call.resolve(JSObject().put("launched", true).put("message", "已喚起微信分享，請發給檔案傳輸助手並長按識別"))
                        return@execute
                    } catch (_: Exception) {
                        // Fallback to generic chooser
                    }
                }

                val chooser = Intent.createChooser(shareIntent, "傳送到微信完成授權").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(chooser)
                call.resolve(JSObject().put("launched", true).put("message", "請選擇微信傳送並長按識別登入"))
            } catch (e: Exception) {
                call.resolve(JSObject().put("launched", false).put("message", "喚起微信分享失敗：${e.message}"))
            }
        }
    }

    private fun isPackageInstalled(pkg: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(pkg, 0)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun saveImageToGallery(bytes: ByteArray, fileName: String, mimeType: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                    put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/MIYIN")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
                resolver.openOutputStream(uri)?.use { it.write(bytes) }
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                true
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "MIYIN")
                if (!dir.exists()) dir.mkdirs()
                val file = File(dir, fileName)
                file.writeBytes(bytes)
                MediaScannerConnection.scanFile(context, arrayOf(file.absolutePath), arrayOf(mimeType), null)
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    @PluginMethod
    fun cancelAudioDownload(call: PluginCall) {
        val taskId = call.getString("taskId")?.trim().orEmpty()
        if (taskId.isNotEmpty()) {
            cancelledDownloadIds.add(taskId)
            activeDownloadCalls.remove(taskId)?.cancel()
        }
        call.resolve(JSObject().put("cancelled", true))
    }

    @PluginMethod
    fun downloadAudioFile(call: PluginCall) {
        val taskId = call.getString("taskId")?.trim().orEmpty().ifEmpty { "dl_${System.currentTimeMillis()}" }
        val url = call.getString("url")?.trim().orEmpty()
        if (url.isEmpty()) {
            call.reject("Missing audio download url")
            return
        }
        val headersObj = call.getObject("headers")
        val rawBaseName = call.getString("baseFileName")?.trim().orEmpty()
        val ext = call.getString("ext")?.trim()?.lowercase().orEmpty().replace(".", "")
            .takeIf { it in setOf("mp3", "flac", "ogg", "m4a", "wav", "aac") } ?: "mp3"
        val baseFileName = AudioTagWriter.sanitizeFileName(rawBaseName, "MELUNE_${System.currentTimeMillis()}")
        val fullFileName = "$baseFileName.$ext"
        val rawSubfolder = call.getString("subfolder")?.trim().orEmpty()
            .replace('\\', '/')
            .split('/')
            .map { AudioTagWriter.sanitizeFileName(it, "") }
            .filter { it.isNotEmpty() }
            .joinToString("/")
        val safTreeUriStr = call.getString("safTreeUri")?.trim().orEmpty()
        val skipExisting = call.getBoolean("skipExisting") ?: true
        val embedTags = call.getBoolean("embedTags") ?: true
        val title = call.getString("title")?.trim().orEmpty()
        val artist = call.getString("artist")?.trim().orEmpty()
        val album = call.getString("album")?.trim().orEmpty()
        val coverUrl = call.getString("coverUrl")?.trim().orEmpty()
        val lyricsText = call.getString("lyricsText")?.trim().orEmpty()
        val writeLrc = call.getBoolean("writeLrc") ?: true
        val lrcContent = call.getString("lrcContent")?.trim().orEmpty()

        cancelledDownloadIds.remove(taskId)

        downloadExecutor.execute {
            val cacheDir = File(context.cacheDir, "melune-downloads").apply { mkdirs() }
            val tempFile = File(cacheDir, "${AudioTagWriter.sanitizeFileName(taskId)}.part")
            try {
                // 1. Check skipExisting
                if (skipExisting) {
                    val existing = findExistingAudioTarget(safTreeUriStr, rawSubfolder, fullFileName)
                    if (existing != null) {
                        call.resolve(
                            JSObject()
                                .put("skipped", true)
                                .put("savedPath", existing.first)
                                .put("contentUri", existing.second)
                                .put("bytesWritten", 0)
                                .put("tagged", false)
                                .put("lrcWritten", false),
                        )
                        return@execute
                    }
                }

                // 2. Stream HTTP GET to temp .part file with 250ms throttled progress events
                val reqBuilder = Request.Builder()
                    .url(url)
                    .header("User-Agent", DOWNLOAD_UA)
                headersObj?.keys()?.forEach { key ->
                    val v = headersObj.getString(key)
                    if (!v.isNullOrBlank()) reqBuilder.header(key, v)
                }

                val httpCall = updateHttpClient.newCall(reqBuilder.build())
                activeDownloadCalls[taskId] = httpCall

                var receivedBytes = 0L
                var totalBytes = -1L
                httpCall.execute().use { res ->
                    if (!res.isSuccessful) {
                        throw IllegalStateException("HTTP ${res.code} 下載失敗")
                    }
                    val body = res.body ?: throw IllegalStateException("音訊響應體為空")
                    totalBytes = body.contentLength()
                    val buf = ByteArray(32 * 1024)
                    var lastEmitMs = 0L
                    var speedWindowStart = System.currentTimeMillis()
                    var speedWindowBytes = 0L

                    body.byteStream().use { input ->
                        BufferedOutputStream(FileOutputStream(tempFile), 64 * 1024).use { output ->
                            while (true) {
                                if (cancelledDownloadIds.contains(taskId)) {
                                    throw IllegalStateException("下載已取消")
                                }
                                val read = input.read(buf)
                                if (read <= 0) break
                                output.write(buf, 0, read)
                                receivedBytes += read
                                speedWindowBytes += read
                                val now = System.currentTimeMillis()
                                if (now - lastEmitMs >= 250L) {
                                    val elapsedSec = ((now - speedWindowStart).coerceAtLeast(1L)).toDouble() / 1000.0
                                    val speed = (speedWindowBytes / elapsedSec).toLong()
                                    emitDownloadProgress(taskId, receivedBytes, totalBytes, speed, "downloading")
                                    lastEmitMs = now
                                    if (now - speedWindowStart >= 1500L) {
                                        speedWindowStart = now
                                        speedWindowBytes = 0L
                                    }
                                }
                            }
                            output.flush()
                        }
                    }
                }
                activeDownloadCalls.remove(taskId)
                if (cancelledDownloadIds.contains(taskId)) {
                    throw IllegalStateException("下載已取消")
                }

                emitDownloadProgress(taskId, receivedBytes, totalBytes, 0L, "tagging")

                // 3. Optional cover fetch for embedded artwork
                var coverBytes: ByteArray? = null
                if (embedTags && coverUrl.isNotEmpty() && (ext == "mp3" || ext == "flac")) {
                    coverBytes = fetchCoverBytesCapped(coverUrl, 4 * 1024 * 1024)
                }

                // 4. Stream-write (with metadata embedding when enabled) to SAF or public MediaStore Music/MIYIN
                val mimeType = resolveAudioMime(ext)
                val meta = AudioTagMetadata(title = title, artist = artist, album = album, lyrics = lyricsText)
                val shouldEmbed = embedTags && (ext == "mp3" || ext == "flac")

                val targetResult = if (safTreeUriStr.isNotEmpty()) {
                    writeAudioToSafTree(safTreeUriStr, rawSubfolder, fullFileName, mimeType, tempFile, shouldEmbed, ext, meta, coverBytes)
                } else {
                    writeAudioToMediaStore(rawSubfolder, fullFileName, mimeType, tempFile, shouldEmbed, ext, meta, coverBytes)
                }

                // 5. Optional .lrc sidecar
                var lrcWritten = false
                if (writeLrc && lrcContent.isNotEmpty()) {
                    lrcWritten = writeLrcSidecarFile(safTreeUriStr, rawSubfolder, "$baseFileName.lrc", lrcContent)
                }

                call.resolve(
                    JSObject()
                        .put("skipped", false)
                        .put("savedPath", targetResult.savedPath)
                        .put("contentUri", targetResult.contentUri)
                        .put("bytesWritten", targetResult.bytesWritten)
                        .put("tagged", targetResult.tagged)
                        .put("lrcWritten", lrcWritten),
                )
            } catch (e: Exception) {
                if (cancelledDownloadIds.contains(taskId)) {
                    call.reject("下載已取消")
                } else {
                    call.reject(e.message ?: "音訊下載失敗", e)
                }
            } finally {
                activeDownloadCalls.remove(taskId)
                cancelledDownloadIds.remove(taskId)
                if (tempFile.exists()) tempFile.delete()
            }
        }
    }

    private data class SavedAudioResult(
        val savedPath: String,
        val contentUri: String,
        val bytesWritten: Long,
        val tagged: Boolean,
    )

    private fun emitDownloadProgress(taskId: String, received: Long, total: Long, speed: Long, stage: String) {
        val data = JSObject()
            .put("taskId", taskId)
            .put("receivedBytes", received)
            .put("totalBytes", total)
            .put("speedBytesPerSec", speed)
            .put("stage", stage)
        notifyListeners("audioDownloadProgress", data)
    }

    private fun resolveAudioMime(ext: String): String = when (ext.lowercase()) {
        "flac" -> "audio/flac"
        "ogg", "opus" -> "audio/ogg"
        "m4a", "mp4", "alac" -> "audio/mp4"
        "wav" -> "audio/wav"
        "aac" -> "audio/aac"
        "aiff", "aif" -> "audio/aiff"
        "ac3" -> "audio/ac3"
        "eac3" -> "audio/eac3"
        "ape" -> "audio/x-ape"
        "wma" -> "audio/x-ms-wma"
        else -> "audio/mpeg"
    }

    private fun fetchCoverBytesCapped(coverUrl: String, maxBytes: Int): ByteArray? {
        return try {
            val req = Request.Builder().url(coverUrl).header("User-Agent", DOWNLOAD_UA).build()
            updateHttpClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return null
                val body = res.body ?: return null
                val stream = body.byteStream()
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val n = stream.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > maxBytes) return null
                    out.write(buf, 0, n)
                }
                out.toByteArray()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun writeTaggedOrRaw(
        source: File,
        target: OutputStream,
        shouldEmbed: Boolean,
        ext: String,
        meta: AudioTagMetadata,
        coverBytes: ByteArray?,
    ): Boolean {
        val tagged = if (shouldEmbed && ext == "mp3") {
            AudioTagWriter.writeMp3WithId3v23(source, target, meta, coverBytes)
        } else if (shouldEmbed && ext == "flac") {
            AudioTagWriter.writeFlacWithMetadata(source, target, meta, coverBytes)
        } else {
            FileInputStream(source).use { fis ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = fis.read(buf)
                    if (n <= 0) break
                    target.write(buf, 0, n)
                }
            }
            false
        }
        target.flush()
        return tagged
    }

    private fun findSafChildUri(parentDocUri: Uri, treeUri: Uri, targetName: String): Uri? {
        val parentId = try {
            DocumentsContract.getDocumentId(parentDocUri)
        } catch (_: Exception) {
            return null
        }
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE,
        )
        context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            while (cursor.moveToNext()) {
                val name = cursor.getString(nameIdx) ?: continue
                if (name.equals(targetName, ignoreCase = true)) {
                    val docId = cursor.getString(idIdx) ?: continue
                    return DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                }
            }
        }
        return null
    }

    private fun resolveOrCreateSafDir(treeUri: Uri, subfolder: String): Uri {
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        var curUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        if (subfolder.isEmpty()) return curUri
        for (seg in subfolder.split('/').filter { it.isNotBlank() }) {
            val existing = findSafChildUri(curUri, treeUri, seg)
            if (existing != null) {
                curUri = existing
            } else {
                val created = DocumentsContract.createDocument(
                    context.contentResolver,
                    curUri,
                    DocumentsContract.Document.MIME_TYPE_DIR,
                    seg,
                ) ?: throw IllegalStateException("無法在所選目錄建立子資料夾：$seg")
                curUri = created
            }
        }
        return curUri
    }

    private fun findExistingAudioTarget(safTreeUriStr: String, subfolder: String, fullFileName: String): Pair<String, String>? {
        return try {
            if (safTreeUriStr.isNotEmpty()) {
                val treeUri = Uri.parse(safTreeUriStr)
                val parentUri = resolveOrCreateSafDir(treeUri, subfolder)
                val hit = findSafChildUri(parentUri, treeUri, fullFileName) ?: return null
                val (_, label) = parseSafTreeDocumentId(DocumentsContract.getTreeDocumentId(treeUri))
                val pathLabel = if (subfolder.isNotEmpty()) "$label/$subfolder/$fullFileName" else "$label/$fullFileName"
                pathLabel to hit.toString()
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val relDir = if (subfolder.isNotEmpty()) "${Environment.DIRECTORY_MUSIC}/MIYIN/$subfolder/" else "${Environment.DIRECTORY_MUSIC}/MIYIN/"
                val selection = "${MediaStore.Audio.Media.DISPLAY_NAME} = ? AND ${MediaStore.Audio.Media.RELATIVE_PATH} = ?"
                val args = arrayOf(fullFileName, relDir)
                context.contentResolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.Audio.Media._ID, MediaStore.Audio.Media.SIZE),
                    selection,
                    args,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID))
                        val size = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE))
                        if (size > 1024L) {
                            val uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
                            return@use "$relDir$fullFileName" to uri.toString()
                        }
                    }
                }
                null
            } else {
                @Suppress("DEPRECATION")
                val baseDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "MIYIN")
                val dir = if (subfolder.isNotEmpty()) File(baseDir, subfolder) else baseDir
                val target = File(dir, fullFileName)
                if (target.exists() && target.length() > 1024L) {
                    target.absolutePath to Uri.fromFile(target).toString()
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun writeAudioToSafTree(
        safTreeUriStr: String,
        subfolder: String,
        fullFileName: String,
        mimeType: String,
        source: File,
        shouldEmbed: Boolean,
        ext: String,
        meta: AudioTagMetadata,
        coverBytes: ByteArray?,
    ): SavedAudioResult {
        val treeUri = Uri.parse(safTreeUriStr)
        val dirUri = resolveOrCreateSafDir(treeUri, subfolder)
        findSafChildUri(dirUri, treeUri, fullFileName)?.let { oldUri ->
            try {
                DocumentsContract.deleteDocument(context.contentResolver, oldUri)
            } catch (_: Exception) {
            }
        }
        val docUri = DocumentsContract.createDocument(context.contentResolver, dirUri, mimeType, fullFileName)
            ?: throw IllegalStateException("無法在所選目錄建立音訊檔案（請重新授權讀寫權限）")
        var tagged = false
        try {
            context.contentResolver.openOutputStream(docUri, "w")?.use { os ->
                BufferedOutputStream(os, 64 * 1024).use { bos ->
                    tagged = writeTaggedOrRaw(source, bos, shouldEmbed, ext, meta, coverBytes)
                }
            } ?: throw IllegalStateException("無法寫入所選 SAF 檔案")
        } catch (e: Exception) {
            try {
                DocumentsContract.deleteDocument(context.contentResolver, docUri)
            } catch (_: Exception) {
            }
            throw e
        }
        val (_, rootLabel) = parseSafTreeDocumentId(DocumentsContract.getTreeDocumentId(treeUri))
        val displayPath = if (subfolder.isNotEmpty()) "$rootLabel/$subfolder/$fullFileName" else "$rootLabel/$fullFileName"
        return SavedAudioResult(
            savedPath = displayPath,
            contentUri = docUri.toString(),
            bytesWritten = source.length(),
            tagged = tagged,
        )
    }

    private fun writeAudioToMediaStore(
        subfolder: String,
        fullFileName: String,
        mimeType: String,
        source: File,
        shouldEmbed: Boolean,
        ext: String,
        meta: AudioTagMetadata,
        coverBytes: ByteArray?,
    ): SavedAudioResult {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val relDir = if (subfolder.isNotEmpty()) "${Environment.DIRECTORY_MUSIC}/MIYIN/$subfolder" else "${Environment.DIRECTORY_MUSIC}/MIYIN"
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, fullFileName)
                put(MediaStore.Audio.Media.MIME_TYPE, mimeType)
                put(MediaStore.Audio.Media.RELATIVE_PATH, relDir)
                put(MediaStore.Audio.Media.IS_MUSIC, 1)
                if (meta.title.isNotEmpty()) put(MediaStore.Audio.Media.TITLE, meta.title)
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("MediaStore 建立音訊記錄失敗")
            var tagged = false
            try {
                resolver.openOutputStream(uri)?.use { os ->
                    BufferedOutputStream(os, 64 * 1024).use { bos ->
                        tagged = writeTaggedOrRaw(source, bos, shouldEmbed, ext, meta, coverBytes)
                    }
                } ?: throw IllegalStateException("MediaStore 寫入流開啟失敗")
                values.clear()
                values.put(MediaStore.Audio.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (e: Exception) {
                try {
                    resolver.delete(uri, null, null)
                } catch (_: Exception) {
                }
                throw e
            }
            return SavedAudioResult(
                savedPath = "$relDir/$fullFileName",
                contentUri = uri.toString(),
                bytesWritten = source.length(),
                tagged = tagged,
            )
        } else {
            @Suppress("DEPRECATION")
            val baseDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "MIYIN")
            val dir = if (subfolder.isNotEmpty()) File(baseDir, subfolder) else baseDir
            if (!dir.exists()) dir.mkdirs()
            val outFile = File(dir, fullFileName)
            var tagged = false
            BufferedOutputStream(FileOutputStream(outFile), 64 * 1024).use { bos ->
                tagged = writeTaggedOrRaw(source, bos, shouldEmbed, ext, meta, coverBytes)
            }
            MediaScannerConnection.scanFile(context, arrayOf(outFile.absolutePath), arrayOf(mimeType), null)
            return SavedAudioResult(
                savedPath = outFile.absolutePath,
                contentUri = Uri.fromFile(outFile).toString(),
                bytesWritten = outFile.length(),
                tagged = tagged,
            )
        }
    }

    private fun writeLrcSidecarFile(safTreeUriStr: String, subfolder: String, lrcFileName: String, content: String): Boolean {
        return try {
            val lrcBytes = content.toByteArray(StandardCharsets.UTF_8)
            if (safTreeUriStr.isNotEmpty()) {
                val treeUri = Uri.parse(safTreeUriStr)
                val dirUri = resolveOrCreateSafDir(treeUri, subfolder)
                findSafChildUri(dirUri, treeUri, lrcFileName)?.let { oldUri ->
                    try {
                        DocumentsContract.deleteDocument(context.contentResolver, oldUri)
                    } catch (_: Exception) {
                    }
                }
                val docUri = DocumentsContract.createDocument(context.contentResolver, dirUri, "application/lrc", lrcFileName)
                    ?: return false
                context.contentResolver.openOutputStream(docUri, "w")?.use { it.write(lrcBytes) }
                true
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val relDir = if (subfolder.isNotEmpty()) "${Environment.DIRECTORY_MUSIC}/MIYIN/$subfolder" else "${Environment.DIRECTORY_MUSIC}/MIYIN"
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Files.FileColumns.DISPLAY_NAME, lrcFileName)
                    put(MediaStore.Files.FileColumns.MIME_TYPE, "text/plain")
                    put(MediaStore.Files.FileColumns.RELATIVE_PATH, relDir)
                    put(MediaStore.Files.FileColumns.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Files.getContentUri("external"), values) ?: return false
                resolver.openOutputStream(uri)?.use { it.write(lrcBytes) }
                values.clear()
                values.put(MediaStore.Files.FileColumns.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                true
            } else {
                @Suppress("DEPRECATION")
                val baseDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "MIYIN")
                val dir = if (subfolder.isNotEmpty()) File(baseDir, subfolder) else baseDir
                if (!dir.exists()) dir.mkdirs()
                File(dir, lrcFileName).writeBytes(lrcBytes)
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    @PluginMethod
    fun setKeepScreenOn(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        userKeepScreenOnActive = enabled
        val act = activity
        if (act == null) {
            call.resolve(JSObject().put("enabled", isEffectiveKeepScreenOn()))
            return
        }
        act.runOnUiThread {
            act.window?.let { syncWindowKeepScreenOn(it) }
            call.resolve(JSObject().put("enabled", isEffectiveKeepScreenOn()))
        }
    }

    @PluginMethod
    fun getDeviceRomInfo(call: PluginCall) {
        val appCtx = context.applicationContext
        val rom = DeviceRomDetector.detectDeviceRom(Build.MANUFACTURER, Build.BRAND, Build.DISPLAY)
        val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryIgnored = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pm?.isIgnoringBatteryOptimizations(appCtx.packageName) == true
        } else {
            true
        }
        call.resolve(
            JSObject()
                .put("rom", rom.id)
                .put("romDisplayName", rom.displayNameCn)
                .put("manufacturer", Build.MANUFACTURER.orEmpty())
                .put("brand", Build.BRAND.orEmpty())
                .put("model", Build.MODEL.orEmpty())
                .put("sdkInt", Build.VERSION.SDK_INT)
                .put("batteryOptimizationIgnored", batteryIgnored),
        )
    }

    @PluginMethod
    fun openOemBackgroundSettings(call: PluginCall) {
        val pkg = context.packageName
        val rom = DeviceRomDetector.detectDeviceRom(Build.MANUFACTURER, Build.BRAND, Build.DISPLAY)
        val candidates = mutableListOf<Pair<String, Intent>>()

        when (rom) {
            DeviceRom.COLOR_OS -> {
                candidates.add(
                    "coloros_startup" to Intent().setComponent(
                        ComponentName(
                            "com.oplus.battery",
                            "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity",
                        ),
                    ),
                )
                candidates.add(
                    "coloros_autostart" to Intent().setComponent(
                        ComponentName(
                            "com.coloros.safecenter",
                            "com.coloros.safecenter.permission.startup.StartupAppListActivity",
                        ),
                    ),
                )
                candidates.add(
                    "oplus_safecenter" to Intent().setComponent(
                        ComponentName(
                            "com.oplus.safecenter",
                            "com.oplus.safecenter.permission.startup.StartupAppListActivity",
                        ),
                    ),
                )
            }
            DeviceRom.ORIGIN_OS -> {
                candidates.add(
                    "vivo_bg_power" to Intent().setComponent(
                        ComponentName(
                            "com.iqoo.powersaving",
                            "com.iqoo.powersaving.PowerSavingManagerActivity",
                        ),
                    ),
                )
                candidates.add(
                    "vivo_permission" to Intent().setComponent(
                        ComponentName(
                            "com.vivo.permissionmanager",
                            "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
                        ),
                    ),
                )
            }
            DeviceRom.HYPER_OS -> {
                candidates.add(
                    "miui_power" to Intent().setComponent(
                        ComponentName(
                            "com.miui.powerkeeper",
                            "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
                        ),
                    ).putExtra("package_name", pkg).putExtra("package_label", "迷音"),
                )
                candidates.add(
                    "miui_autostart" to Intent().setComponent(
                        ComponentName(
                            "com.miui.securitycenter",
                            "com.miui.permcenter.autostart.AutoStartManagementActivity",
                        ),
                    ),
                )
            }
            DeviceRom.MAGIC_OS, DeviceRom.HARMONY_EMUI -> {
                candidates.add(
                    "honor_startup" to Intent().setComponent(
                        ComponentName(
                            "com.hihonor.systemmanager",
                            "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
                        ),
                    ),
                )
                candidates.add(
                    "huawei_startup" to Intent().setComponent(
                        ComponentName(
                            "com.huawei.systemmanager",
                            "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
                        ),
                    ),
                )
            }
            else -> Unit
        }

        // Universal Android fallback: app info page (where battery -> unrestricted lives on every ROM)
        candidates.add(
            "app_details" to Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$pkg"),
            ),
        )

        var openedTarget = ""
        for ((name, intent) in candidates) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (intent.resolveActivity(context.packageManager) != null) {
                    context.startActivity(intent)
                    openedTarget = name
                    break
                }
            } catch (_: Exception) {
                // Try next candidate cleanly
            }
        }
        call.resolve(
            JSObject()
                .put("opened", openedTarget.isNotEmpty())
                .put("target", openedTarget),
        )
    }

        @PluginMethod
        fun startLanDiscovery(call: PluginCall) {
            if (lanDiscoveryRunning.compareAndSet(false, true)) {
                lanDiscoveryExecutor.execute {
                    try {
                        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                        if (wifi != null && lanMulticastLock == null) {
                            val lock = wifi.createMulticastLock("melune-connect-discovery")
                            lock.setReferenceCounted(false)
                            try {
                                lock.acquire()
                                lanMulticastLock = lock
                            } catch (_: Exception) {
                                // non-fatal on restricted ROMs
                            }
                        }
                        val sock = DatagramSocket(null)
                        sock.reuseAddress = true
                        sock.soTimeout = 1500
                        sock.bind(InetSocketAddress(43827))
                        lanDiscoverySocket = sock
                        val buf = ByteArray(2048)
                        while (lanDiscoveryRunning.get()) {
                            try {
                                val pkt = DatagramPacket(buf, buf.size)
                                sock.receive(pkt)
                                val text = String(pkt.data, pkt.offset, pkt.length, StandardCharsets.UTF_8)
                                val obj = JSONObject(text)
                                val peerId = obj.optString("deviceId")
                                val selfId = lanHostServer?.getDeviceId().orEmpty()
                                if (obj.optString("app") == "melune" && peerId.isNotEmpty() && peerId != selfId) {
                                    val ip = obj.optString("hostIp").ifEmpty { pkt.address?.hostAddress.orEmpty() }
                                    obj.put("hostIp", ip)
                                    obj.put("lastSeenMs", System.currentTimeMillis())
                                    discoveredLanPeers[peerId] = obj
                                }
                            } catch (_: Exception) {
                                // socket timeout or malformed packet
                            }
                            val cutoff = System.currentTimeMillis() - 15000L
                            discoveredLanPeers.entries.removeIf { it.value.optLong("lastSeenMs", 0L) < cutoff }
                        }
                    } catch (_: Exception) {
                        // non-fatal on restricted networks
                    } finally {
                        try {
                            lanDiscoverySocket?.close()
                        } catch (_: Exception) {}
                        lanDiscoverySocket = null
                        try {
                            if (lanMulticastLock?.isHeld == true) lanMulticastLock?.release()
                        } catch (_: Exception) {}
                        lanMulticastLock = null
                        lanDiscoveryRunning.set(false)
                    }
                }
            }
            call.resolve(JSObject().put("started", true))
        }

        @PluginMethod
        fun stopLanDiscovery(call: PluginCall) {
            lanDiscoveryRunning.set(false)
            try {
                lanDiscoverySocket?.close()
            } catch (_: Exception) {}
            lanDiscoverySocket = null
            try {
                if (lanMulticastLock?.isHeld == true) lanMulticastLock?.release()
            } catch (_: Exception) {}
            lanMulticastLock = null
            call.resolve(JSObject().put("stopped", true))
        }

        @PluginMethod
        fun getDiscoveredLanPeers(call: PluginCall) {
            val cutoff = System.currentTimeMillis() - 15000L
            val selfId = lanHostServer?.getDeviceId().orEmpty()
            discoveredLanPeers.entries.removeIf { it.value.optLong("lastSeenMs", 0L) < cutoff }
            val arr = JSArray()
            for (entry in discoveredLanPeers.values) {
                val peerId = entry.optString("deviceId")
                if (selfId.isNotEmpty() && peerId == selfId) continue
                arr.put(
                    JSObject().apply {
                        put("deviceId", peerId)
                        put("deviceName", entry.optString("deviceName"))
                        put("platform", entry.optString("platform", "windows"))
                        put("hostIp", entry.optString("hostIp"))
                        put("port", entry.optInt("port", 43828))
                        put("accountFp", entry.optString("accountFp"))
                        put("paired", false)
                        put("lastSeenMs", entry.optLong("lastSeenMs", System.currentTimeMillis()))
                    },
                )
            }
            call.resolve(JSObject().put("peers", arr))
        }

        @PluginMethod
        fun startLanHost(call: PluginCall) {
            lanHttpExecutor.execute {
                try {
                    val info = getOrCreateLanHost().start()
                    call.resolve(JSObject.fromJSONObject(info))
                } catch (e: Exception) {
                    call.reject(e.message ?: "startLanHost failed")
                }
            }
        }

        @PluginMethod
        fun stopLanHost(call: PluginCall) {
            lanHttpExecutor.execute {
                try {
                    val info = lanHostServer?.stop() ?: getOrCreateLanHost().getInfoJson()
                    call.resolve(JSObject.fromJSONObject(info))
                } catch (e: Exception) {
                    call.reject(e.message ?: "stopLanHost failed")
                }
            }
        }

        @PluginMethod
        fun getLanHostInfo(call: PluginCall) {
            try {
                val info = getOrCreateLanHost().getInfoJson()
                call.resolve(JSObject.fromJSONObject(info))
            } catch (e: Exception) {
                call.reject(e.message ?: "getLanHostInfo failed")
            }
        }

        @PluginMethod
        fun setLanHostAccountSecret(call: PluginCall) {
            val secret = call.getString("secret") ?: ""
            getOrCreateLanHost().setAccountSecret(secret)
            call.resolve(JSObject.fromJSONObject(getOrCreateLanHost().getInfoJson()))
        }

        @PluginMethod
        fun setLanHostDeviceName(call: PluginCall) {
            val name = call.getString("name") ?: ""
            val info = getOrCreateLanHost().setDeviceName(name)
            call.resolve(JSObject.fromJSONObject(info))
        }

        @PluginMethod
        fun rotateLanHostPin(call: PluginCall) {
            val info = getOrCreateLanHost().rotatePin()
            call.resolve(JSObject.fromJSONObject(info))
        }

        @PluginMethod
        fun disconnectLanHostClient(call: PluginCall) {
            val deviceId = call.getString("deviceId") ?: ""
            val info = getOrCreateLanHost().disconnectClient(deviceId)
            call.resolve(JSObject.fromJSONObject(info))
        }

        @PluginMethod
        fun updateLanHostSnapshot(call: PluginCall) {
            val snap = call.getObject("snapshot")
            if (snap != null) {
                getOrCreateLanHost().updateSnapshot(snap)
            }
            call.resolve(JSObject().put("ok", true))
        }

        @PluginMethod
        fun syncLanHostLocalLibrary(call: PluginCall) {
            val tracks = call.getArray("tracks") ?: JSArray()
            lanHttpExecutor.execute {
                try {
                    val info = getOrCreateLanHost().syncLocalLibrary(tracks)
                    call.resolve(JSObject.fromJSONObject(info))
                } catch (e: Exception) {
                    call.reject(e.message ?: "syncLanHostLocalLibrary failed")
                }
            }
        }

        /**
         * Strictly scoped RFC-1918 / loopback HTTP/1.1 socket client for MIYIN Connect LAN peers.
         * Keeps public Internet 100% enforced by network_security_config.xml (cleartextTrafficPermitted="false")
         * while allowing reliable same-Wi-Fi P2P handoff & remote control on Android 9-16.
         */
        @PluginMethod
        fun lanHttpRequest(call: PluginCall) {
            val rawUrl = call.getString("url")?.trim().orEmpty()
            val method = call.getString("method")?.trim()?.uppercase().orEmpty().ifEmpty { "GET" }
            val headersObj = call.getObject("headers")
            val bodyStr = call.getString("body") ?: ""
            val timeoutMs = (call.getInt("timeoutMs") ?: 5000).coerceIn(1000, 15000)

            if (rawUrl.isEmpty()) {
                call.reject("Missing url")
                return
            }

            lanHttpExecutor.execute {
                try {
                    val uri = URI(rawUrl)
                    if (!uri.scheme.equals("http", ignoreCase = true)) {
                        call.reject("lanHttpRequest only supports local http:// peers")
                        return@execute
                    }
                    val host = uri.host?.trim().orEmpty()
                    val port = if (uri.port > 0) uri.port else 80
                    if (host.isEmpty()) {
                        call.reject("Invalid LAN host")
                        return@execute
                    }
                    val addr = InetAddress.getByName(host)
                    if (!addr.isSiteLocalAddress && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
                        call.reject("Blocked non-LAN host: $host")
                        return@execute
                    }

                    val pathAndQuery = buildString {
                        append(if (uri.rawPath.isNullOrEmpty()) "/" else uri.rawPath)
                        if (!uri.rawQuery.isNullOrEmpty()) {
                            append('?')
                            append(uri.rawQuery)
                        }
                    }
                    val bodyBytes = bodyStr.toByteArray(StandardCharsets.UTF_8)

                    val reqBuilder = StringBuilder()
                    reqBuilder.append("$method $pathAndQuery HTTP/1.1\r\n")
                    reqBuilder.append("Host: $host:$port\r\n")
                    reqBuilder.append("Connection: close\r\n")
                    var hasContentType = false
                    if (headersObj != null) {
                        val keys = headersObj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            val v = headersObj.optString(k, "")
                            if (k.equals("Host", true) || k.equals("Connection", true) || k.equals("Content-Length", true)) {
                                continue
                            }
                            if (k.equals("Content-Type", true)) hasContentType = true
                            reqBuilder.append("$k: $v\r\n")
                        }
                    }
                    if (bodyBytes.isNotEmpty() || method == "POST" || method == "PUT") {
                        if (!hasContentType) {
                            reqBuilder.append("Content-Type: application/json; charset=utf-8\r\n")
                        }
                        reqBuilder.append("Content-Length: ${bodyBytes.size}\r\n")
                    }
                    reqBuilder.append("\r\n")

                    val socket = Socket()
                    try {
                        socket.connect(InetSocketAddress(addr, port), timeoutMs)
                        socket.soTimeout = timeoutMs
                        val out = socket.getOutputStream()
                        out.write(reqBuilder.toString().toByteArray(StandardCharsets.UTF_8))
                        if (bodyBytes.isNotEmpty()) {
                            out.write(bodyBytes)
                        }
                        out.flush()

                        val input = BufferedInputStream(socket.getInputStream())
                        val rawResp = ByteArrayOutputStream()
                        val chunk = ByteArray(4096)
                        while (true) {
                            val n = input.read(chunk)
                            if (n <= 0) break
                            rawResp.write(chunk, 0, n)
                            if (rawResp.size() > 4 * 1024 * 1024) break
                        }
                        val allBytes = rawResp.toByteArray()
                        var headerEnd = -1
                        for (i in 0 until allBytes.size - 3) {
                            if (allBytes[i] == 13.toByte() && allBytes[i + 1] == 10.toByte() &&
                                allBytes[i + 2] == 13.toByte() && allBytes[i + 3] == 10.toByte()
                            ) {
                                headerEnd = i
                                break
                            }
                        }
                        if (headerEnd < 0) {
                            call.resolve(JSObject().put("status", 0).put("body", "").put("headers", JSObject()))
                            return@execute
                        }

                        val headerText = String(allBytes, 0, headerEnd, StandardCharsets.ISO_8859_1)
                        val headerLines = headerText.split("\r\n")
                        val statusLine = headerLines.firstOrNull().orEmpty()
                        val statusCode = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: 0
                        val respHeaders = JSObject()
                        var isChunked = false
                        for (line in headerLines.drop(1)) {
                            val colon = line.indexOf(':')
                            if (colon > 0) {
                                val hk = line.substring(0, colon).trim().lowercase()
                                val hv = line.substring(colon + 1).trim()
                                respHeaders.put(hk, hv)
                                if (hk == "transfer-encoding" && hv.lowercase().contains("chunked")) {
                                    isChunked = true
                                }
                            }
                        }

                        val rawBody = allBytes.copyOfRange(headerEnd + 4, allBytes.size)
                        val decodedBodyBytes = if (isChunked) {
                            decodeHttpChunkedBody(rawBody)
                        } else {
                            rawBody
                        }
                        val respBody = String(decodedBodyBytes, StandardCharsets.UTF_8)
                        call.resolve(
                            JSObject()
                                .put("status", statusCode)
                                .put("body", respBody)
                                .put("headers", respHeaders),
                        )
                    } finally {
                        try {
                            socket.close()
                        } catch (_: Exception) {}
                    }
                } catch (e: Exception) {
                    call.reject(e.message ?: "LAN HTTP request failed")
                }
            }
        }

        @PluginMethod
        fun scanQrCode(call: PluginCall) {
            if (getPermissionState("camera") != PermissionState.GRANTED) {
                requestPermissionForAlias("camera", call, "onQrCameraPermission")
                return
            }
            launchQrScanner(call)
        }

        @PermissionCallback
        private fun onQrCameraPermission(call: PluginCall) {
            if (getPermissionState("camera") == PermissionState.GRANTED) {
                launchQrScanner(call)
            } else {
                // Still launch scanner so user can pick QR image from Gallery even if camera was declined
                launchQrScanner(call)
            }
        }

        private fun launchQrScanner(call: PluginCall) {
            val intent = Intent(context, QrScannerActivity::class.java)
            startActivityForResult(call, intent, "onQrScanResult")
        }

        @ActivityCallback
        private fun onQrScanResult(call: PluginCall?, result: ActivityResult) {
            if (call == null) return
            if (result.resultCode == Activity.RESULT_OK) {
                val text = result.data?.getStringExtra(QrScannerActivity.EXTRA_QR_TEXT)?.trim().orEmpty()
                call.resolve(
                    JSObject()
                        .put("scanned", text.isNotEmpty())
                        .put("text", text)
                        .put("cancelled", false),
                )
            } else {
                call.resolve(
                    JSObject()
                        .put("scanned", false)
                        .put("text", "")
                        .put("cancelled", true),
                )
            }
        }

        private fun decodeHttpChunkedBody(raw: ByteArray): ByteArray {
            val out = ByteArrayOutputStream()
            var pos = 0
            while (pos < raw.size) {
                var crlf = -1
                for (i in pos until raw.size - 1) {
                    if (raw[i] == 13.toByte() && raw[i + 1] == 10.toByte()) {
                        crlf = i
                        break
                    }
                }
                if (crlf < 0) break
                val sizeHex = String(raw, pos, crlf - pos, StandardCharsets.US_ASCII)
                    .substringBefore(';')
                    .trim()
                val chunkLen = sizeHex.toIntOrNull(16) ?: break
                pos = crlf + 2
                if (chunkLen <= 0) break
                val avail = minOf(chunkLen, raw.size - pos)
                out.write(raw, pos, avail)
                pos += avail + 2
            }
            return out.toByteArray()
        }

    companion object {
        private const val DOWNLOAD_UA =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
        private const val WECHAT_PKG = "com.tencent.mm"
        private const val KUGOU_LITE_PKG = "com.kugou.android.lite"
        private const val KUGOU_MAIN_PKG = "com.kugou.android"
        private const val SYSTEM_PREFS_NAME = "melune_system_prefs"
        private const val KEY_HAPTICS_ENABLED = "haptics_enabled"
        private const val KEY_SAF_GRANTS_JSON = "saf_folder_grants_v1"

        fun parseSafTreeDocumentId(rawDocId: String?): Pair<String, String> {
            val clean = rawDocId?.trim().orEmpty()
            if (clean.isEmpty()) return "根目錄" to "內部儲存"
            val colonIdx = clean.indexOf(':')
            val rawRel = if (colonIdx >= 0) clean.substring(colonIdx + 1) else clean
            val normalized = rawRel.replace('\\', '/').trim().trim('/')
            if (normalized.isEmpty()) {
                val vol = if (colonIdx > 0) clean.substring(0, colonIdx) else "內部儲存"
                val label = if (vol.equals("primary", ignoreCase = true)) "內部儲存" else vol
                return "根目錄" to label
            }
            val label = normalized.substringAfterLast('/', normalized).ifEmpty { normalized }
            return normalized to label
        }

        fun buildLocalAudioDedupeKey(relFolderPath: String?, displayName: String?, sizeBytes: Long): String {
            val cleanFolder = relFolderPath?.replace('\\', '/')?.trim()?.trim('/')?.lowercase().orEmpty()
            val cleanName = displayName?.trim()?.lowercase().orEmpty()
            return "$cleanFolder/$cleanName:${sizeBytes.coerceAtLeast(0L)}"
        }

        fun persistSafFolderGrant(appContext: Context, treeUri: String, relPath: String, label: String) {
            try {
                val prefs = appContext.getSharedPreferences(SYSTEM_PREFS_NAME, Context.MODE_PRIVATE)
                val existing = loadPersistedSafGrants(appContext).toMutableList()
                existing.removeAll { it.first == treeUri || it.second.equals(relPath, ignoreCase = true) }
                existing.add(Triple(treeUri, relPath, label))
                val arr = JSArray()
                existing.takeLast(24).forEach { (u, p, l) ->
                    arr.put(JSObject().put("treeUri", u).put("path", p).put("label", l))
                }
                prefs.edit().putString(KEY_SAF_GRANTS_JSON, arr.toString()).apply()
            } catch (_: Exception) {
            }
        }

        fun loadPersistedSafGrants(appContext: Context): List<Triple<String, String, String>> {
            return try {
                val prefs = appContext.getSharedPreferences(SYSTEM_PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_SAF_GRANTS_JSON, null) ?: return emptyList()
                val arr = JSArray(raw)
                val out = ArrayList<Triple<String, String, String>>(arr.length())
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val u = obj.optString("treeUri", "").trim()
                    val p = obj.optString("path", "").trim()
                    val l = obj.optString("label", "").trim()
                    if (u.isNotEmpty() && p.isNotEmpty()) out.add(Triple(u, p, l))
                }
                out
            } catch (_: Exception) {
                emptyList()
            }
        }

        @Volatile
        private var cachedHapticsEnabled: Boolean? = null

        fun isHapticsEnabled(appContext: Context): Boolean {
            cachedHapticsEnabled?.let { return it }
            val loaded = try {
                appContext.getSharedPreferences(SYSTEM_PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(KEY_HAPTICS_ENABLED, true)
            } catch (_: Exception) {
                true
            }
            cachedHapticsEnabled = loaded
            return loaded
        }

        fun setHapticsEnabledPref(appContext: Context, enabled: Boolean) {
            cachedHapticsEnabled = enabled
            try {
                appContext.getSharedPreferences(SYSTEM_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(KEY_HAPTICS_ENABLED, enabled)
                    .apply()
            } catch (_: Exception) {
            }
        }
        private const val LEGACY_REMINDER_NOTIFICATION_ID = 202611
        private const val LEGACY_ISLAND_NOTIFICATION_ID = 4118
        private const val LEGACY_REMINDER_ALARM_REQ_CODE = 202613
        private val SHA256_REGEX = Regex("^[0-9a-fA-F]{64}$")

        @Volatile
        private var instance: EchoSystemPlugin? = null

        @Volatile
        var pendingOpenNowPlaying: Boolean = false

        @Volatile
        var pendingDeepLink: String = ""

        @Volatile
        var pendingOpenPluginId: String = ""

        @Volatile
        var isLandscapeStageActive: Boolean = false

        /** v2.8.1 播放頁隱藏狀態欄需求（橫屏系統列隱藏優先於此）。 */
        @Volatile
        var hideStatusBarRequested: Boolean = false

        @Volatile
        var userKeepScreenOnActive: Boolean = false

        @Volatile
        var isFirstFrameReady: Boolean = false

        fun isEffectiveKeepScreenOn(): Boolean = isLandscapeStageActive || userKeepScreenOnActive

        private fun syncWindowKeepScreenOn(window: android.view.Window) {
            if (isEffectiveKeepScreenOn()) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        fun isAllowedMeluneDeepLink(uri: String?): Boolean {
            val clean = uri?.trim().orEmpty()
            if (!clean.startsWith("melune://ext/", ignoreCase = true)) return false
            return clean.length <= 2048
        }

        fun dispatchDeepLink(uri: String) {
            if (!isAllowedMeluneDeepLink(uri)) return
            val plugin = instance
            if (plugin != null && plugin.hasListeners("deepLink")) {
                plugin.notifyListeners("deepLink", JSObject().put("url", uri))
            } else {
                pendingDeepLink = uri
            }
        }

        fun dispatchTvKeyEvent(key: String): Boolean {
            val plugin = instance ?: return false
            if (!plugin.hasListeners("tvKey")) return false
            plugin.uiHandler.post {
                plugin.notifyListeners("tvKey", JSObject().put("key", key))
            }
            return true
        }

        fun dispatchOpenPluginIntent(pluginId: String) {
            val clean = pluginId.trim()
            if (clean.isEmpty()) return
            val plugin = instance
            if (plugin != null && plugin.hasListeners("openPluginIntent")) {
                plugin.uiHandler.post {
                    plugin.notifyListeners("openPluginIntent", JSObject().put("pluginId", clean))
                }
            } else {
                pendingOpenPluginId = clean
            }
        }

        fun dispatchHardwareBack(): Boolean {
            val plugin = instance ?: return false
            if (!plugin.hasListeners("hardwareBack")) return false
            plugin.notifyListeners("hardwareBack", JSObject())
            return true
        }

        fun dispatchOpenNowPlayingIntent() {
            val plugin = instance
            if (plugin != null && plugin.hasListeners("openNowPlayingIntent")) {
                plugin.notifyListeners("openNowPlayingIntent", JSObject())
            } else {
                pendingOpenNowPlaying = true
            }
        }

        fun dispatchAudioMatchOrbAction(action: String, hash: String = "") {
            val plugin = instance ?: return
            plugin.uiHandler.post {
                val payload = JSObject()
                    .put("action", action)
                    .put("hash", hash)
                plugin.notifyListeners("audioMatchOrbAction", payload)
            }
        }

        fun dispatchAudioMatchCaptureTick(durationMs: Long, level: Double, active: Boolean) {
            val plugin = instance ?: return
            plugin.uiHandler.post {
                val payload = JSObject()
                    .put("durationMs", durationMs)
                    .put("level", level)
                    .put("active", active)
                plugin.notifyListeners("audioMatchCaptureTick", payload)
            }
        }

        fun isSensitiveKvKey(key: String): Boolean {
            val clean = key.trim()
            return clean == "accounts.v1" || clean.startsWith("accounts.")
        }

        fun isValidSha256Hex(sha: String?): Boolean {
            val clean = sha?.trim().orEmpty()
            return SHA256_REGEX.matches(clean)
        }

        fun isOfficialGithubApkHost(host: String?): Boolean {
            val h = host?.trim()?.lowercase().orEmpty()
            return h == "github.com" ||
                h.endsWith(".github.com") ||
                h == "objects.githubusercontent.com" ||
                h == "release-assets.githubusercontent.com"
        }

        /**
         * Enforces strict APK update download security:
         * 1. Cleartext HTTP is NEVER permitted for APK updates.
         * 2. Non-GitHub mirrors/proxies MUST carry a valid 64-char SHA-256 checksum to prevent MITM tampering.
         */
        fun isUpdateCandidateAllowed(url: String?, expectedSha256: String?): Boolean {
            val clean = url?.trim().orEmpty()
            if (!clean.startsWith("https://", ignoreCase = true)) return false
            val host = try {
                URI(clean).host?.lowercase().orEmpty()
            } catch (_: Exception) {
                return false
            }
            if (host.isEmpty()) return false
            if (isOfficialGithubApkHost(host)) return true
            return isValidSha256Hex(expectedSha256)
        }

        /**
         * Validates standard ZIP/APK magic header (PK\x03\x04) to reject HTML proxy error pages.
         */
        fun isValidApkHeader(header: ByteArray): Boolean {
            return header.size >= 4 &&
                header[0] == 0x50.toByte() &&
                header[1] == 0x4B.toByte() &&
                header[2] == 0x03.toByte() &&
                header[3] == 0x04.toByte()
        }

        fun sha256Hex(data: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(data)
            return digest.joinToString("") { "%02x".format(it) }
        }

        private val AUDIO_EXT_REGEX = Regex("\\.(flac|mp3|m4a|mp4|ogg|wav|aac|ape|opus|wma|wv|alac|aiff|aif|eac3|ac3|dsf|dff|dsd)$", RegexOption.IGNORE_CASE)
        private val EXCLUDED_VOICE_EXT_REGEX = Regex("\\.(amr|awb|3gp|3gpp|mid|midi|slk|silk)$", RegexOption.IGNORE_CASE)
        private val QUALITY_BRACKET_REGEX = Regex(
            "[\\[\\(【（]\\s*(flac|hq|sq|hr|hi-?res|320k|128k|mp3|wav|m4a|lossless|無損|母帶|高品|試聽|伴奏)?\\s*(flac|hq|sq|hr|hi-?res|320k|128k|lossless|無損|母帶|高品)\\s*[\\]\\)】）]",
            RegexOption.IGNORE_CASE,
        )
        private val LEADING_TRACK_NUM_REGEX = Regex("^\\d{1,2}\\s*[\\.\\-_、]\\s*(?=\\S)")

        /**
         * Pure JVM filter deciding whether a MediaStore audio row is a legitimate music track
         * (filters out short voice alerts, call recordings, WeChat voice clips, and <4KB stubs).
         */
        private fun extractStringList(arr: JSArray?): List<String> {
            if (arr == null || arr.length() == 0) return emptyList()
            val out = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "").trim()
                if (item.isNotEmpty()) out.add(item)
            }
            return out
        }

        private data class LocalFolderStat(
            val displayName: String,
            val totalCount: Int,
            val includedCount: Int,
            val isRecordingLike: Boolean,
        )

        private val RECORDING_EXACT_SEGMENTS = setOf(
            "record", "recordings", "soundrecorder", "sound_recorder", "soundrecord", "recorder",
            "audiorecord", "audio_record", "callrecord", "call_record", "callrec", "call_rec",
            "call_recordings", "call recordings", "standard recordings",
            "voicerecorder", "voice_recorder", "voice_record", "voicenotes", "voice_notes",
            "voicememo", "voice_memo", "myrecords", "voice", "memo",
            "sounds", "ringtones", "notifications", "alarms",
            "micromsg", "wechat", "wxwork", "dingtalk", "tim", "feishu",
        )

        private val RECORDING_PATH_KEYWORDS = listOf(
            "recordings", "soundrecorder", "sound_recorder", "soundrecord", "recorder",
            "audiorecord", "audio_record", "callrecord", "call_record", "callrec", "call_rec",
            "call_recordings", "call recordings", "standard recordings",
            "voicerecorder", "voice_recorder", "voice_record",
            "voicenotes", "voice_notes", "voicememo", "voice_memo", "myrecords",
            "ringtones", "notifications", "alarms",
            "micromsg", "tencent/mobileqq", "tencent/micromsg", "miui/sound_recorder", "coloros/record",
            "wechat", "wxwork", "dingtalk",
            "錄音", "录音", "通話", "通话", "語音備忘", "语音备忘", "系統鈴聲", "系统铃声", "提示音",
        )

        private val RECORDING_NAME_SUBSTRINGS = listOf(
            "錄音", "录音", "通話錄音", "通话录音", "語音備忘", "语音备忘", "call@", "callrec", "call_rec", "callrecord", "call_record",
            "soundrecord", "audiorecord", "voice_note", "voice_memo", "voicenote", "voicememo",
        )

        private val RECORDING_NAME_PREFIXES = listOf(
            "rec_", "rec-", "record_", "record-", "recording_", "recording-", "recording ",
            "voice_", "voice-", "voice ", "msg_", "ptt_", "aud-", "call_", "call-",
        )

        private val TIMESTAMP_RECORDING_NAME_REGEX = Regex(
            "^(\\+?\\d{5,15}[_\\-\\s]+)?(19|20)\\d{2}[_\\-\\s]?\\d{2}[_\\-\\s]?\\d{2}[_\\-\\sT]?\\d{4,6}(\\s*\\(\\d+\\))?$",
        )

        private val RECORDING_VOICE_EXT_REGEX = Regex("\\.(m4a|aac|amr|awb|3gp|3gpp|ogg|opus|wav)$", RegexOption.IGNORE_CASE)

        private val RECOMMENDED_MUSIC_KEYWORDS = listOf(
            "music", "download", "netease", "cloudmusic", "qqmusic", "kugou",
            "kuwomusic", "kuwo", "hires", "flac", "lossless", "audio", "songs",
        )

        fun extractRelativeAudioFolderPath(rawPath: String?, isRelativeColumn: Boolean = true): String {
            var p = rawPath?.replace('\\', '/')?.trim().orEmpty()
            if (p.isEmpty()) return "根目錄"
            if (!isRelativeColumn && p.contains('/')) {
                p = p.substringBeforeLast('/', "")
            }
            p = p.trimStart('/')
            val prefixes = listOf(
                "storage/emulated/0/", "storage/emulated/0",
                "storage/self/primary/", "storage/self/primary",
                "mnt/sdcard/", "mnt/sdcard", "sdcard/", "sdcard",
            )
            for (prefix in prefixes) {
                if (p.equals(prefix.trimEnd('/'), ignoreCase = true)) {
                    p = ""
                    break
                }
                if (p.startsWith(prefix, ignoreCase = true)) {
                    p = p.substring(prefix.length)
                    break
                }
            }
            val cleaned = p.split('/').map { it.trim() }.filter { it.isNotEmpty() }.joinToString("/")
            return cleaned.ifEmpty { "根目錄" }
        }

        fun isRecordingOrSystemAudioPath(
            relFolderPath: String?,
            displayName: String?,
            rawArtist: String? = null,
            isMusicFlag: Boolean? = null,
        ): Boolean {
            val pathLower = relFolderPath?.replace('\\', '/')?.trim()?.lowercase().orEmpty()
            val nameLower = displayName?.trim()?.lowercase().orEmpty()
            val baseName = if (nameLower.contains('.')) nameLower.substringBeforeLast('.').trim() else nameLower

            if (nameLower.isNotEmpty()) {
                if (RECORDING_NAME_SUBSTRINGS.any { kw -> nameLower.contains(kw) } ||
                    RECORDING_NAME_PREFIXES.any { pref -> nameLower.startsWith(pref) }
                ) {
                    return true
                }
                val artistUnknown = rawArtist.isNullOrBlank() ||
                    rawArtist.equals("<unknown>", ignoreCase = true) ||
                    rawArtist.equals("unknown", ignoreCase = true) ||
                    rawArtist == "未知歌手"
                if (TIMESTAMP_RECORDING_NAME_REGEX.matches(baseName) && (artistUnknown || isMusicFlag == false)) {
                    return true
                }
            }

            if (pathLower.isNotEmpty() && pathLower != "根目錄") {
                val segments = pathLower.split('/').filter { it.isNotEmpty() }
                val matchedPath = segments.any { seg ->
                    seg in RECORDING_EXACT_SEGMENTS ||
                        RECORDING_PATH_KEYWORDS.any { kw -> !kw.contains('/') && seg.contains(kw) && (kw.length >= 6 || kw.any { it.code > 127 }) }
                } || RECORDING_PATH_KEYWORDS.any { kw -> (kw.contains('/') || kw.contains(' ')) && pathLower.contains(kw) }
                if (matchedPath) return true
            }

            // Secondary MediaStore IS_MUSIC=0 guard: catches undocumented OEM recorder folders while
            // never blocking downloaded lossless/MP3 tracks in legitimate music folders.
            if (isMusicFlag == false) {
                val inMusicFolder = isRecommendedMusicFolder(relFolderPath)
                if (!inMusicFolder) return true
                val artistUnknown = rawArtist.isNullOrBlank() ||
                    rawArtist.equals("<unknown>", ignoreCase = true) ||
                    rawArtist.equals("unknown", ignoreCase = true) ||
                    rawArtist == "未知歌手"
                if (artistUnknown && RECORDING_VOICE_EXT_REGEX.containsMatchIn(nameLower)) {
                    return true
                }
            }
            return false
        }

        fun isRecommendedMusicFolder(relFolderPath: String?): Boolean {
            val lower = relFolderPath?.trim()?.lowercase().orEmpty()
            if (lower.isEmpty() || lower == "根目錄" || lower == "根目录") return false
            val segments = lower.split('/').filter { it.isNotEmpty() }
            return segments.any { seg -> RECOMMENDED_MUSIC_KEYWORDS.any { kw -> seg.contains(kw) } }
        }

        fun isFolderSelectedByFilter(
            relFolderPath: String,
            displayFolder: String,
            looksLikeRecording: Boolean,
            includeFolders: List<String>,
            excludeFolders: List<String>,
            excludeRecordings: Boolean,
        ): Boolean {
            val normPath = relFolderPath.replace('\\', '/').trim().trim('/').lowercase()
            val normDisp = displayFolder.replace('\\', '/').trim().trim('/').lowercase()

            fun matchesFolderList(rules: List<String>, exactOnly: Boolean = false): Boolean {
                for (rawRule in rules) {
                    val rule = rawRule.replace('\\', '/').trim().trim('/').lowercase()
                    if (rule.isEmpty()) continue
                    if (normPath == rule || normDisp == rule) return true
                    if (!exactOnly && (normPath.startsWith("$rule/") || normDisp.startsWith("$rule/"))) {
                        return true
                    }
                }
                return false
            }

            if (excludeFolders.isNotEmpty() && matchesFolderList(excludeFolders)) return false
            // Always honor excludeRecordings (even inside parent includeFolders like "Music" containing
            // "Music/Recordings") unless the user explicitly selected this EXACT recording folder itself.
            if (excludeRecordings && looksLikeRecording) {
                val explicitlyIncludedRecordingDir =
                    includeFolders.isNotEmpty() && matchesFolderList(includeFolders, exactOnly = true)
                if (!explicitlyIncludedRecordingDir) return false
            }
            if (includeFolders.isNotEmpty()) {
                return matchesFolderList(includeFolders)
            }
            return true
        }

        fun isEligibleLocalAudio(
            durationMs: Long,
            sizeBytes: Long,
            displayName: String?,
            mimeType: String?,
            minDurationSec: Int = 15,
        ): Boolean {
            if (minDurationSec > 0 && durationMs < minDurationSec * 1000L) return false
            if (sizeBytes < 4096L) return false
            val name = displayName?.trim().orEmpty()
            val mime = mimeType?.trim()?.lowercase().orEmpty()
            if (EXCLUDED_VOICE_EXT_REGEX.containsMatchIn(name)) return false
            if (mime.contains("amr") || mime.contains("3gpp") || mime.contains("midi")) return false
            if (name.startsWith("msg_", ignoreCase = true) || name.startsWith("voice_", ignoreCase = true)) {
                return false
            }
            if (AUDIO_EXT_REGEX.containsMatchIn(name)) return true
            return mime.startsWith("audio/")
        }

        /**
         * Cleans common local download filenames (e.g. `01. 周杰伦 - 晴天 [FLAC].flac`)
         * into `(title, artist)` so tracks without ID3 tags still display and match cleanly.
         */
        fun inferTitleArtistFromFileName(displayName: String?): Pair<String, String> {
            val raw = displayName?.trim().orEmpty()
            if (raw.isEmpty()) return "" to ""
            val withoutExt = raw.replace(AUDIO_EXT_REGEX, "").trim()
            val withoutQuality = withoutExt.replace(QUALITY_BRACKET_REGEX, "").trim()
            val cleaned = withoutQuality.replace(LEADING_TRACK_NUM_REGEX, "").trim()
            if (cleaned.isEmpty()) return withoutExt to ""

            val spacedDash = Regex("\\s+[-–—―]\\s+")
            val spacedParts = spacedDash.split(cleaned, limit = 2)
            if (spacedParts.size == 2) {
                val left = spacedParts[0].trim()
                val right = spacedParts[1].trim()
                if (left.isNotEmpty() && right.isNotEmpty()) {
                    return right to left
                }
            }

            val tightDashIdx = cleaned.indexOf('-')
            if (tightDashIdx > 0 && tightDashIdx < cleaned.lastIndex) {
                val left = cleaned.substring(0, tightDashIdx).trim()
                val right = cleaned.substring(tightDashIdx + 1).trim()
                if (left.length >= 2 && right.isNotEmpty() && !right.contains('-')) {
                    return right to left
                }
            }

            return cleaned to ""
        }

        /**
         * Normalizes Android `RELATIVE_PATH` (`Music/QQMusic/`) or legacy `DATA`
         * (`/storage/emulated/0/Download/song.flac`) into a concise human-readable folder badge.
         */
        fun normalizeLocalAudioFolder(rawPath: String?): String {
            var p = rawPath?.trim().orEmpty().replace('\\', '/')
            if (p.isEmpty()) return "根目錄"
            // If legacy full file path, strip trailing filename segment
            val lastSlash = p.lastIndexOf('/')
            val lastSeg = if (lastSlash >= 0) p.substring(lastSlash + 1) else p
            if (AUDIO_EXT_REGEX.containsMatchIn(lastSeg)) {
                p = if (lastSlash >= 0) p.substring(0, lastSlash) else ""
            }
            p = p.trim('/')
            val prefixes = listOf(
                "storage/emulated/0/",
                "storage/emulated/0",
                "storage/self/primary/",
                "storage/self/primary",
                "mnt/sdcard/",
                "mnt/sdcard",
                "sdcard/",
                "sdcard",
            )
            for (prefix in prefixes) {
                if (p.equals(prefix.trimEnd('/'), ignoreCase = true)) {
                    p = ""
                    break
                }
                if (p.startsWith(prefix, ignoreCase = true)) {
                    p = p.substring(prefix.length)
                    break
                }
            }
            val segments = p.split('/').map { it.trim() }.filter { it.isNotEmpty() }
            if (segments.isEmpty()) return "根目錄"
            return if (segments.size <= 2) {
                segments.joinToString("/")
            } else {
                segments.takeLast(2).joinToString("/")
            }
        }

        fun inferAudioFormatLabel(displayName: String?, mimeType: String?): String {
            val name = displayName?.trim()?.lowercase().orEmpty()
            val ext = name.substringAfterLast('.', "")
            val mime = mimeType?.trim()?.lowercase().orEmpty()
            return when (ext) {
                "flac" -> "FLAC"
                "mp3" -> "MP3"
                // .m4a alone cannot tell AAC from ALAC; only label the codec when the
                // mime actually says so, otherwise keep the honest container label.
                "m4a" -> when {
                    mime.contains("alac") -> "ALAC"
                    mime.contains("aac") || mime.contains("mp4a") -> "AAC"
                    else -> "M4A"
                }
                "mp4" -> when {
                    mime.contains("alac") -> "ALAC"
                    mime.contains("aac") || mime.contains("mp4a") -> "AAC"
                    else -> "MP4"
                }
                "alac" -> "ALAC"
                "ogg" -> "OGG"
                "wav" -> "WAV"
                "aac" -> "AAC"
                "ape" -> "APE"
                "opus" -> "OPUS"
                "wma" -> "WMA"
                "wv" -> "WAVPACK"
                "aiff", "aif" -> "AIFF"
                "ac3" -> "AC3"
                "eac3" -> "EAC3"
                "dsf", "dff", "dsd" -> "DSD"
                else -> when {
                    mime.contains("flac") -> "FLAC"
                    mime.contains("mpeg") || mime.contains("mp3") -> "MP3"
                    mime.contains("alac") -> "ALAC"
                    mime.contains("eac3") || mime.contains("ec-3") -> "EAC3"
                    mime.contains("ac3") || mime.contains("ac-3") -> "AC3"
                    mime.contains("aiff") -> "AIFF"
                    mime.contains("aac") || mime.contains("mp4a") -> "AAC"
                    mime.contains("mp4") || mime.contains("m4a") -> "M4A"
                    mime.contains("opus") -> "OPUS"
                    mime.contains("ogg") -> "OGG"
                    mime.contains("wavpack") -> "WAVPACK"
                    mime.contains("x-ms-wma") || mime.contains("wma") -> "WMA"
                    mime.contains("wav") -> "WAV"
                    else -> "AUDIO"
                }
            }
        }
    }
}
