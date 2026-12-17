package com.xhd2005.puretone.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastDevice
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient

/**
 * Chromecast（v2.8）：Cast SDK（play-services-cast-framework）+
 * Default Media Receiver。自訂接收器需向 Google 註冊 receiver app id，
 * 本程式未註冊，故使用 Default Media Receiver 播放本地串流伺服器
 * 提供的處理後音訊（WAV/FLAC）或原檔，限制已在 UI 繁體說明。
 * 授權/依賴說明見 docs/licenses-v28.md。
 */
class MiyinCastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions {
        return CastOptions.Builder()
            .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
            .build()
    }

    override fun getAdditionalSessionProviders(
        context: Context,
    ): MutableList<com.google.android.gms.cast.framework.SessionProvider>? = null
}

class ChromecastController(private val appContext: Context) {

    data class DeviceInfo(val id: String, val name: String, val modelName: String)

    data class CastState(
        val connected: Boolean,
        val deviceId: String,
        val deviceName: String,
        val volumePercent: Int,
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile private var discoveredRoutes: List<MediaRouter.RouteInfo> = emptyList()
    @Volatile private var connectedDeviceId: String = ""
    @Volatile private var connectedDeviceName: String = ""

    private fun castContext(): CastContext? = try {
        CastContext.getSharedInstance(appContext)
    } catch (_: Exception) {
        null
    }

    private fun selector(): MediaRouteSelector =
        MediaRouteSelector.Builder()
            .addControlCategory(
                CastMediaControlIntent.categoryForCast(
                    CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID,
                ),
            )
            .build()

    /**
     * 搜尋 Chromecast 裝置（約 [timeoutMs] 毫秒的 MediaRouter 探索）。
     * 僅在使用者主動點選搜尋時呼叫。
     */
    fun discover(timeoutMs: Long = 4000L, callback: (List<DeviceInfo>, String?) -> Unit) {
        mainHandler.post {
            val context = castContext()
            if (context == null) {
                callback(emptyList(), "此裝置不支援 Chromecast（缺少 Google Play 服務）")
                return@post
            }
            val router = MediaRouter.getInstance(appContext)
            val selector = selector()
            val callbackRef = object : MediaRouter.Callback() {}
            router.addCallback(
                selector,
                callbackRef,
                MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN,
            )
            mainHandler.postDelayed({
                runCatching { router.removeCallback(callbackRef) }
                val routes = router.routes.filter { route ->
                    route.matchesSelector(selector) && !route.isDefault &&
                        CastDevice.getFromBundle(route.extras) != null
                }
                discoveredRoutes = routes
                val devices = routes.map { route ->
                    val device = CastDevice.getFromBundle(route.extras)
                    DeviceInfo(
                        id = device?.deviceId ?: route.id,
                        name = route.name,
                        modelName = device?.modelName ?: "",
                    )
                }
                callback(devices, null)
            }, timeoutMs)
        }
    }

    /**
     * 連接裝置並載入串流 URL。Cast session 建立為非同步，
     * [onResult] 回傳錯誤訊息（null = 已送出載入）。
     */
    fun startCast(
        deviceId: String,
        streamUrl: String,
        contentType: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        onResult: (String?) -> Unit,
    ) {
        mainHandler.post {
            val context = castContext()
            if (context == null) {
                onResult("此裝置不支援 Chromecast（缺少 Google Play 服務）")
                return@post
            }
            val router = MediaRouter.getInstance(appContext)
            val route = discoveredRoutes.firstOrNull { candidate ->
                val device = CastDevice.getFromBundle(candidate.extras)
                (device?.deviceId ?: candidate.id) == deviceId
            } ?: router.routes.firstOrNull { candidate ->
                val device = CastDevice.getFromBundle(candidate.extras)
                (device?.deviceId ?: candidate.id) == deviceId
            }
            if (route == null) {
                onResult("找不到 Chromecast 裝置，請重新搜尋")
                return@post
            }
            val sessionManager = context.sessionManager
            val existing = sessionManager.currentCastSession
            if (existing != null && existing.isConnected) {
                connectedDeviceId = deviceId
                connectedDeviceName = route.name
                loadMedia(existing, streamUrl, contentType, title, artist, album, durationMs, onResult)
                return@post
            }
            val listener = object : SessionManagerListener<CastSession> {
                override fun onSessionStarted(session: CastSession, sessionId: String) {
                    sessionManager.removeSessionManagerListener(this, CastSession::class.java)
                    connectedDeviceId = deviceId
                    connectedDeviceName = route.name
                    loadMedia(session, streamUrl, contentType, title, artist, album, durationMs, onResult)
                }

                override fun onSessionStartFailed(session: CastSession, error: Int) {
                    sessionManager.removeSessionManagerListener(this, CastSession::class.java)
                    onResult("Chromecast 連接失敗（錯誤 $error）")
                }

                override fun onSessionStarting(session: CastSession) = Unit
                override fun onSessionEnding(session: CastSession) = Unit
                override fun onSessionEnded(session: CastSession, error: Int) {
                    connectedDeviceId = ""
                    connectedDeviceName = ""
                }
                override fun onSessionResuming(session: CastSession, sessionId: String) = Unit
                override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = Unit
                override fun onSessionResumeFailed(session: CastSession, error: Int) = Unit
                override fun onSessionSuspended(session: CastSession, reason: Int) = Unit
            }
            sessionManager.addSessionManagerListener(listener, CastSession::class.java)
            router.selectRoute(route)
            // 逾時保護：15 秒未建立 session 視為失敗。
            mainHandler.postDelayed({
                if (connectedDeviceId != deviceId) {
                    runCatching {
                        sessionManager.removeSessionManagerListener(listener, CastSession::class.java)
                    }
                    if (sessionManager.currentCastSession?.isConnected != true) {
                        onResult("Chromecast 連接逾時，請確認裝置在同一區域網路")
                    }
                }
            }, 15000L)
        }
    }

    private fun loadMedia(
        session: CastSession,
        streamUrl: String,
        contentType: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        onResult: (String?) -> Unit,
    ) {
        val remoteMediaClient: RemoteMediaClient? = session.remoteMediaClient
        if (remoteMediaClient == null) {
            onResult("Chromecast 媒體通道未就緒")
            return
        }
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_MUSIC_TRACK).apply {
            putString(MediaMetadata.KEY_TITLE, title.ifBlank { "迷音 MIYIN" })
            putString(MediaMetadata.KEY_ARTIST, artist)
            putString(MediaMetadata.KEY_ALBUM_TITLE, album)
        }
        val mediaInfo = MediaInfo.Builder(streamUrl)
            .setStreamType(
                if (durationMs > 0) MediaInfo.STREAM_TYPE_BUFFERED else MediaInfo.STREAM_TYPE_LIVE,
            )
            .setContentType(contentType)
            .setMetadata(metadata)
            .apply {
                if (durationMs > 0) setStreamDuration(durationMs)
            }
            .build()
        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(mediaInfo)
            .setAutoplay(true)
            .build()
        remoteMediaClient.load(request)
            .setResultCallback { result ->
                if (result.status.isSuccess) {
                    onResult(null)
                } else {
                    onResult("Chromecast 載入失敗（${result.status.statusMessage ?: result.status.statusCode}）")
                }
            }
    }

    fun setVolumePercent(percent: Int) {
        mainHandler.post {
            val session = castContext()?.sessionManager?.currentCastSession ?: return@post
            runCatching { session.setVolume(percent.coerceIn(0, 100) / 100.0) }
        }
    }

    fun stop() {
        mainHandler.post {
            runCatching {
                castContext()?.sessionManager?.endCurrentSession(true)
            }
            connectedDeviceId = ""
            connectedDeviceName = ""
        }
    }

    fun state(): CastState {
        val session = castContext()?.sessionManager?.currentCastSession
        val connected = session?.isConnected == true
        val volume = if (connected) {
            runCatching { (session.volume * 100).toInt() }.getOrDefault(0)
        } else {
            0
        }
        return CastState(
            connected = connected,
            deviceId = if (connected) connectedDeviceId else "",
            deviceName = if (connected) connectedDeviceName else "",
            volumePercent = volume.coerceIn(0, 100),
        )
    }

    companion object {
        fun contentTypeForFormat(format: String): String =
            if (format == "flac") "audio/flac" else "audio/wav"
    }
}
