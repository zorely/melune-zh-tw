package com.xhd2005.puretone.plugins

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import android.Manifest
import android.content.pm.PackageManager
import com.xhd2005.puretone.player.DlnaController
import com.google.common.util.concurrent.ListenableFuture
import com.xhd2005.puretone.MainActivity
import com.xhd2005.puretone.player.CompressorConfig
import com.xhd2005.puretone.player.EchoPlaybackService
import com.xhd2005.puretone.player.NativeCatalogTrack
import com.xhd2005.puretone.player.NativeKugouSession
import com.xhd2005.puretone.player.NativeLyricLine
import com.xhd2005.puretone.player.NativeLyricWord
import com.xhd2005.puretone.player.ParametricBand
import com.xhd2005.puretone.player.ParametricBandType
import com.xhd2005.puretone.player.ParametricEqPreset
import com.xhd2005.puretone.player.PlaybackFlightRecorder
import com.xhd2005.puretone.player.PlayerBridgeListener
import com.xhd2005.puretone.player.QueuedTrackEntry
import com.xhd2005.puretone.player.SpatialEffectRepository
import com.xhd2005.puretone.player.TrackMetadataPayload
import org.json.JSONObject
import java.util.concurrent.Executors

@OptIn(UnstableApi::class)
@CapacitorPlugin(
    name = "EchoPlayer",
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
    ],
)
class EchoPlayerPlugin : Plugin(), PlayerBridgeListener {

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val spatialRepo by lazy { SpatialEffectRepository(context) }

    override fun load() {
        super.load()
        EchoPlaybackService.bridgeListener = this
        ensureServiceBound {}
    }

    override fun handleOnDestroy() {
        if (EchoPlaybackService.bridgeListener === this) {
            EchoPlaybackService.bridgeListener = null
        }
        ioExecutor.shutdownNow()
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
        super.handleOnDestroy()
    }

    private fun startPlaybackServiceIfNeeded(autoPlay: Boolean) {
        if (!autoPlay) return
        try {
            val intent = Intent(context, EchoPlaybackService::class.java)
            context.startService(intent)
        } catch (_: Exception) {
            // Fallback to MediaController bind when OS restricts background service start;
            // Media3 promotes to foreground automatically once playback starts.
        }
    }

    private fun ensureServiceBound(
        onTimeout: (() -> Unit)? = null,
        onReady: (EchoPlaybackService) -> Unit,
    ) {
        EchoPlaybackService.activeService?.let {
            onReady(it)
            return
        }
        mainHandler.post {
            EchoPlaybackService.activeService?.let {
                onReady(it)
                return@post
            }
            if (controllerFuture == null) {
                val token = SessionToken(context, ComponentName(context, EchoPlaybackService::class.java))
                controllerFuture = MediaController.Builder(context, token).buildAsync()
            }
            val settled = java.util.concurrent.atomic.AtomicBoolean(false)
            fun deliver(svc: EchoPlaybackService) {
                if (settled.compareAndSet(false, true)) {
                    onReady(svc)
                }
            }
            fun failTimeout() {
                if (settled.compareAndSet(false, true)) {
                    onTimeout?.invoke()
                }
            }
            val deadlineMs = android.os.SystemClock.uptimeMillis() + 2400L
            fun pollUntilReady() {
                if (settled.get()) return
                val svc = EchoPlaybackService.activeService
                if (svc != null) {
                    deliver(svc)
                    return
                }
                if (android.os.SystemClock.uptimeMillis() >= deadlineMs) {
                    failTimeout()
                    return
                }
                mainHandler.postDelayed({ pollUntilReady() }, 120L)
            }
            controllerFuture?.addListener(
                {
                    val svc = EchoPlaybackService.activeService
                    if (svc != null) {
                        deliver(svc)
                    } else {
                        pollUntilReady()
                    }
                },
                ContextCompat.getMainExecutor(context),
            )
            // Start bounded polling even if controllerFuture stalls so PluginCall NEVER hangs forever
            mainHandler.postDelayed({ pollUntilReady() }, 180L)
        }
    }

    private fun parseMetadata(obj: JSObject?): TrackMetadataPayload {
        val cover = if (obj != null && !obj.isNull("coverUrl")) {
            obj.optString("coverUrl", "").takeIf { it.isNotBlank() }
        } else {
            null
        }
        return TrackMetadataPayload(
            title = obj?.optString("title", "未知歌曲") ?: "未知歌曲",
            artist = obj?.optString("artist", "未知歌手") ?: "未知歌手",
            album = obj?.optString("album", "") ?: "",
            coverUrl = cover,
            durationMs = obj?.optLong("durationMs", 0L) ?: 0L,
            replayGainTrackDb = obj?.takeIf { it.has("replayGainTrackDb") && !it.isNull("replayGainTrackDb") }
                ?.optDouble("replayGainTrackDb"),
            replayGainAlbumDb = obj?.takeIf { it.has("replayGainAlbumDb") && !it.isNull("replayGainAlbumDb") }
                ?.optDouble("replayGainAlbumDb"),
            replayGainTrackPeak = obj?.takeIf { it.has("replayGainTrackPeak") && !it.isNull("replayGainTrackPeak") }
                ?.optDouble("replayGainTrackPeak"),
            replayGainAlbumPeak = obj?.takeIf { it.has("replayGainAlbumPeak") && !it.isNull("replayGainAlbumPeak") }
                ?.optDouble("replayGainAlbumPeak"),
            encoder = obj?.optString("encoder", "") ?: "",
        )
    }

    private fun parseHeaders(obj: JSObject?): Map<String, String> {
        val map = mutableMapOf<String, String>()
        if (obj != null) {
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (!obj.isNull(k)) {
                    map[k] = obj.optString(k, "")
                }
            }
        }
        return map
    }

    @PluginMethod
    fun load(call: PluginCall) {
        val url = call.getString("url")?.trim()
        if (url.isNullOrEmpty()) {
            call.reject("Missing url")
            return
        }
        val headers = parseHeaders(call.getObject("headers"))
        val metadata = parseMetadata(call.getObject("metadata"))
        val autoPlay = call.getBoolean("autoPlay", true) ?: true
        val trackSeq = call.getInt("trackSeq") ?: 0
        val cacheKey = call.getString("cacheKey")?.takeIf { it.isNotBlank() }
        val queueIndex = call.getInt("queueIndex") ?: -1
        val startPositionMs = (
            call.getInt("startPositionMs")?.toLong()
                ?: call.getDouble("startPositionMs")?.toLong()
                ?: 0L
            ).coerceAtLeast(0L)
        val isRecovery = call.getBoolean("isRecovery", false) ?: false
        val variantId = call.getString("variantId")?.trim().orEmpty()
        val audioTrackIndex = call.getInt("audioTrackIndex") ?: -1
        val resolvedAtMs = call.getDouble("resolvedAtMs")?.toLong()
            ?: call.getInt("resolvedAtMs")?.toLong()
            ?: System.currentTimeMillis()
        val songId = call.getString("songId")?.trim().orEmpty()
        val hash = call.getString("hash")?.trim().orEmpty()
        val albumId = call.getString("albumId")?.trim().orEmpty()
        val mixSongId = call.getDouble("mixSongId")?.toLong()
            ?: call.getInt("mixSongId")?.toLong()
            ?: 0L
        val cueStartMs = call.getDouble("cueStartMs")?.toLong()
            ?: call.getInt("cueStartMs")?.toLong() ?: -1L
        val cueEndMs = call.getDouble("cueEndMs")?.toLong()
            ?: call.getInt("cueEndMs")?.toLong() ?: -1L

        startPlaybackServiceIfNeeded(autoPlay)
        ensureServiceBound(onTimeout = { call.reject("Playback service unavailable") }) { svc ->
            svc.loadTrack(
                url = url,
                headers = headers,
                metadata = metadata,
                autoPlay = autoPlay,
                trackSeq = trackSeq,
                cacheKey = cacheKey,
                queueIndex = queueIndex,
                startPositionMs = startPositionMs,
                isRecovery = isRecovery,
                variantId = variantId,
                audioTrackIndex = audioTrackIndex,
                resolvedAtMs = resolvedAtMs,
                songId = songId,
                hash = hash,
                albumId = albumId,
                mixSongId = mixSongId,
                cueStartMs = cueStartMs,
                cueEndMs = cueEndMs,
            )
            call.resolve()
        }
    }

    @PluginMethod
    fun crossfadeToTrack(call: PluginCall) {
        val url = call.getString("url")?.trim()
        if (url.isNullOrEmpty()) {
            call.reject("Missing url")
            return
        }
        val headers = parseHeaders(call.getObject("headers"))
        val metadata = parseMetadata(call.getObject("metadata"))
        val autoPlay = call.getBoolean("autoPlay", true) ?: true
        val trackSeq = call.getInt("trackSeq") ?: 0
        val cacheKey = call.getString("cacheKey")?.takeIf { it.isNotBlank() }
        val queueIndex = call.getInt("queueIndex") ?: -1
        val fadeDurationMs = (
            call.getInt("fadeDurationMs")?.toLong()
                ?: EchoPlaybackService.DEFAULT_MANUAL_CROSSFADE_MS
            ).coerceIn(200L, 4000L)
        val variantId = call.getString("variantId")?.trim().orEmpty()
        val audioTrackIndex = call.getInt("audioTrackIndex") ?: -1
        val resolvedAtMs = call.getDouble("resolvedAtMs")?.toLong()
            ?: call.getInt("resolvedAtMs")?.toLong()
            ?: System.currentTimeMillis()
        val songId = call.getString("songId")?.trim().orEmpty()
        val hash = call.getString("hash")?.trim().orEmpty()
        val albumId = call.getString("albumId")?.trim().orEmpty()
        val mixSongId = call.getDouble("mixSongId")?.toLong()
            ?: call.getInt("mixSongId")?.toLong()
            ?: 0L
        val cueStartMs = call.getDouble("cueStartMs")?.toLong()
            ?: call.getInt("cueStartMs")?.toLong() ?: -1L
        val cueEndMs = call.getDouble("cueEndMs")?.toLong()
            ?: call.getInt("cueEndMs")?.toLong() ?: -1L

        startPlaybackServiceIfNeeded(autoPlay)
        ensureServiceBound(onTimeout = { call.reject("Playback service unavailable") }) { svc ->
            svc.crossfadeToTrack(
                url = url,
                headers = headers,
                metadata = metadata,
                autoPlay = autoPlay,
                trackSeq = trackSeq,
                cacheKey = cacheKey,
                queueIndex = queueIndex,
                fadeDurationMs = fadeDurationMs,
                variantId = variantId,
                audioTrackIndex = audioTrackIndex,
                resolvedAtMs = resolvedAtMs,
                songId = songId,
                hash = hash,
                albumId = albumId,
                mixSongId = mixSongId,
                cueStartMs = cueStartMs,
                cueEndMs = cueEndMs,
            )
            call.resolve()
        }
    }

    @PluginMethod
    fun syncUpcomingTracks(call: PluginCall) {
        val rawArr = call.getArray("tracks")
        val entries = mutableListOf<QueuedTrackEntry>()
        if (rawArr != null) {
            for (i in 0 until rawArr.length()) {
                val itemObj = rawArr.optJSONObject(i) ?: continue
                val url = itemObj.optString("url", "").trim()
                if (url.isEmpty()) continue
                val metaJson = itemObj.optJSONObject("metadata")
                val cover = metaJson?.optString("coverUrl", "")?.takeIf { it.isNotBlank() && it != "null" }
                val meta = TrackMetadataPayload(
                    title = metaJson?.optString("title", "未知歌曲") ?: "未知歌曲",
                    artist = metaJson?.optString("artist", "未知歌手") ?: "未知歌手",
                    album = metaJson?.optString("album", "") ?: "",
                    coverUrl = cover,
                    durationMs = metaJson?.optLong("durationMs", 0L) ?: 0L,
                    replayGainTrackDb = metaJson?.takeIf { it.has("replayGainTrackDb") && !it.isNull("replayGainTrackDb") }
                        ?.optDouble("replayGainTrackDb"),
                    replayGainAlbumDb = metaJson?.takeIf { it.has("replayGainAlbumDb") && !it.isNull("replayGainAlbumDb") }
                        ?.optDouble("replayGainAlbumDb"),
                    replayGainTrackPeak = metaJson?.takeIf { it.has("replayGainTrackPeak") && !it.isNull("replayGainTrackPeak") }
                        ?.optDouble("replayGainTrackPeak"),
                    replayGainAlbumPeak = metaJson?.takeIf { it.has("replayGainAlbumPeak") && !it.isNull("replayGainAlbumPeak") }
                        ?.optDouble("replayGainAlbumPeak"),
                    encoder = metaJson?.optString("encoder", "") ?: "",
                )
                val headersMap = mutableMapOf<String, String>()
                val hJson: JSONObject? = itemObj.optJSONObject("headers")
                if (hJson != null) {
                    val keys = hJson.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        if (!hJson.isNull(k)) headersMap[k] = hJson.optString(k, "")
                    }
                }
                val qIdx = itemObj.optInt("queueIndex", -1)
                val cKey = itemObj.optString("cacheKey", "").takeIf { it.isNotBlank() && it != "null" }
                val mId = itemObj.optString("mediaId", "").takeIf { it.isNotBlank() }
                    ?: "pt_up_${i}_${qIdx}_${meta.title.hashCode()}"
                val vId = itemObj.optString("variantId", "").trim()
                val trackIdx = if (itemObj.has("audioTrackIndex") && !itemObj.isNull("audioTrackIndex")) {
                    itemObj.optInt("audioTrackIndex", -1)
                } else {
                    -1
                }
                val resAt = itemObj.optLong("resolvedAtMs", System.currentTimeMillis())
                val sId = itemObj.optString("songId", "").trim()
                val hStr = itemObj.optString("hash", "").trim()
                val albId = itemObj.optString("albumId", "").trim()
                val mixId = itemObj.optLong("mixSongId", 0L)
                val cueStart = itemObj.optLong("cueStartMs", -1L)
                val cueEnd = itemObj.optLong("cueEndMs", -1L)
                entries.add(
                    QueuedTrackEntry(
                        mediaId = mId,
                        queueIndex = qIdx,
                        url = url,
                        headers = headersMap,
                        metadata = meta,
                        cacheKey = cKey,
                        variantId = vId,
                        audioTrackIndex = trackIdx,
                        resolvedAtMs = resAt,
                        songId = sId,
                        hash = hStr,
                        albumId = albId,
                        mixSongId = mixId,
                        cueStartMs = cueStart,
                        cueEndMs = cueEnd,
                    ),
                )
            }
        }
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.syncUpcomingTracks(entries)
            call.resolve()
        }
    }

    @PluginMethod
    fun prepareNext(call: PluginCall) {
        val url = call.getString("url")?.trim()
        if (url.isNullOrEmpty()) {
            call.resolve()
            return
        }
        val headers = parseHeaders(call.getObject("headers"))
        val metadata = parseMetadata(call.getObject("metadata"))
        val cacheKey = call.getString("cacheKey")?.takeIf { it.isNotBlank() }
        val queueIndex = call.getInt("queueIndex") ?: -1
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.prepareNextTrack(url, headers, metadata, cacheKey, queueIndex)
            call.resolve()
        }
    }

    @PluginMethod
    fun clearNext(call: PluginCall) {
        EchoPlaybackService.activeService?.clearNextTrack()
        call.resolve()
    }

    @PluginMethod
    fun play(call: PluginCall) {
        startPlaybackServiceIfNeeded(true)
        ensureServiceBound(onTimeout = { call.reject("Playback service unavailable") }) { svc ->
            svc.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        EchoPlaybackService.activeService?.pause()
        call.resolve()
    }

    @PluginMethod
    fun fadeOutAndPause(call: PluginCall) {
        val durationMs = call.getInt("durationMs")?.toLong() ?: 3000L
        EchoPlaybackService.activeService?.fadeOutAndPause(durationMs)
        call.resolve()
    }

    @PluginMethod
    fun setSleepTimer(call: PluginCall) {
        val mode = call.getString("mode") ?: "off"
        val durationMs = call.getDouble("durationMs")?.toLong()
            ?: call.getInt("durationMs")?.toLong()
            ?: 0L
        if (mode == "off") {
            EchoPlaybackService.activeService?.clearSleepTimer()
            call.resolve()
            return
        }
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setSleepTimer(durationMs, mode)
            call.resolve()
        }
    }

    @PluginMethod
    fun clearSleepTimer(call: PluginCall) {
        EchoPlaybackService.activeService?.clearSleepTimer()
        call.resolve()
    }

    @PluginMethod
    fun getSleepTimerState(call: PluginCall) {
        val svc = EchoPlaybackService.activeService
        call.resolve(
            JSObject()
                .put("mode", svc?.getSleepTimerMode() ?: "off")
                .put("remainingMs", svc?.getSleepTimerRemainingMs() ?: 0L),
        )
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        EchoPlaybackService.activeService?.stopPlayback()
        call.resolve()
    }

    @PluginMethod
    fun seek(call: PluginCall) {
        val positionMs = call.getInt("positionMs")?.toLong() ?: call.getDouble("positionMs")?.toLong() ?: 0L
        EchoPlaybackService.activeService?.seekTo(positionMs)
        call.resolve()
    }

    @PluginMethod
    fun setVolume(call: PluginCall) {
        val volume = call.getDouble("volume")?.toFloat() ?: 1f
        EchoPlaybackService.activeService?.setVolume(volume)
        call.resolve()
    }

    @PluginMethod
    fun setSpeed(call: PluginCall) {
        val speed = call.getDouble("speed")?.toFloat() ?: 1f
        EchoPlaybackService.activeService?.setSpeed(speed)
        call.resolve()
    }

    @PluginMethod
    fun setRepeatOne(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        EchoPlaybackService.activeService?.setRepeatOne(enabled)
        call.resolve()
    }

    @PluginMethod
    fun setFavoriteState(call: PluginCall) {
        val favorite = call.getBoolean("favorite", false) ?: false
        EchoPlaybackService.activeService?.setFavoriteState(favorite)
        call.resolve()
    }

    @PluginMethod
    fun setPlaybackPolicy(call: PluginCall) {
        val autoSkip = call.getBoolean("autoSkipUnplayable", true) ?: true
        val localOffline = call.getBoolean("localOfflineMode", true) ?: true
        EchoPlaybackService.activeService?.setPlaybackPolicy(autoSkip, localOffline)
        call.resolve()
    }

    @PluginMethod
    fun setPlayModeState(call: PluginCall) {
        val mode = call.getString("mode") ?: "sequence"
        EchoPlaybackService.activeService?.setPlayModeState(mode)
        call.resolve()
    }

    @PluginMethod
    fun setLiveLyric(call: PluginCall) {
        val line = call.getString("line") ?: ""
        EchoPlaybackService.activeService?.setLiveLyric(line)
        call.resolve()
    }

    @PluginMethod
    fun setNativeLiveLyricSyncEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        EchoPlaybackService.activeService?.setNativeLiveLyricSyncEnabled(enabled)
        call.resolve()
    }

    @PluginMethod
    fun setDesktopLyricsLines(call: PluginCall) {
        val current = call.getString("current") ?: ""
        val next = call.getString("next") ?: ""
        val translation = call.getString("translation") ?: ""
        EchoPlaybackService.activeService?.setDesktopLyricsLines(current, next, translation)
        call.resolve()
    }

    @PluginMethod
    fun setDesktopLyricsTimeline(call: PluginCall) {
        val rawLines = call.getArray("lines")
        val offsetMs = (call.getInt("offsetMs") ?: 0).toLong()
        val showTranslation = call.getBoolean("showTranslation", true) ?: true
        val parsed = ArrayList<NativeLyricLine>(rawLines?.length() ?: 0)
        if (rawLines != null) {
            for (i in 0 until rawLines.length()) {
                val obj = rawLines.optJSONObject(i) ?: continue
                val text = obj.optString("text", "").trim()
                if (text.isEmpty()) continue
                val startMs = obj.optLong("startMs", 0L).coerceAtLeast(0L)
                val endMs = obj.optLong("endMs", 0L).coerceAtLeast(0L)
                val translation = obj.optString("translation", "").trim()
                val phonetic = obj.optString("phonetic", "").trim()
                val rawWords = obj.optJSONArray("words")
                val words = if (rawWords != null && rawWords.length() > 0) {
                    val wordList = ArrayList<NativeLyricWord>(rawWords.length())
                    for (wIdx in 0 until rawWords.length()) {
                        val wObj = rawWords.optJSONObject(wIdx) ?: continue
                        val wText = wObj.optString("text", "")
                        if (wText.isEmpty()) continue
                        val wStart = wObj.optLong("startMs", startMs).coerceAtLeast(0L)
                        val wEnd = wObj.optLong("endMs", wStart).coerceAtLeast(wStart)
                        wordList.add(NativeLyricWord(startMs = wStart, endMs = wEnd, text = wText))
                    }
                    wordList
                } else {
                    emptyList()
                }
                parsed.add(
                    NativeLyricLine(
                        startMs = startMs,
                        text = text,
                        translation = translation,
                        endMs = endMs,
                        phonetic = phonetic,
                        words = words,
                    ),
                )
            }
        }
        EchoPlaybackService.activeService?.setDesktopLyricsTimeline(parsed, offsetMs, showTranslation)
        call.resolve()
    }

    @PluginMethod
    fun setEqPreset(call: PluginCall) {
        val preset = call.getString("preset") ?: "flat"
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setEqPreset(preset)
            call.resolve()
        }
    }

    @PluginMethod
    fun setSpectrumTapEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setSpectrumTapEnabled(enabled)
            call.resolve()
        }
    }

    @PluginMethod
    fun setEqBands(call: PluginCall) {
        val arr = call.getArray("bands") ?: call.getArray("gainsDb")
        val gains = DoubleArray(10) { idx ->
            if (arr != null && idx < arr.length()) arr.optDouble(idx, 0.0) else 0.0
        }
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setEqBands(gains)
            call.resolve()
        }
    }

    // ---- v2.6 audio chain ----

    @PluginMethod
    fun setParametricEq(call: PluginCall) {
        val presetObj = call.getObject("preset")
        val bandsArr = presetObj?.optJSONArray("bands") ?: call.getArray("bands")
        val bands = mutableListOf<ParametricBand>()
        if (bandsArr != null) {
            for (i in 0 until minOf(bandsArr.length(), ParametricEqPreset.MAX_BANDS)) {
                val obj = bandsArr.optJSONObject(i) ?: continue
                bands.add(
                    ParametricBand(
                        type = ParametricBandType.fromJsonName(obj.optString("type", "peaking")),
                        frequencyHz = obj.optDouble("frequencyHz", 1000.0),
                        gainDb = obj.optDouble("gainDb", 0.0),
                        q = obj.optDouble("q", 1.414),
                        enabled = obj.optBoolean("enabled", true),
                    ),
                )
            }
        }
        val preset = ParametricEqPreset(
            name = presetObj?.optString("name", "") ?: "",
            inputGainDb = presetObj?.optDouble("inputGainDb", 0.0) ?: 0.0,
            outputGainDb = presetObj?.optDouble("outputGainDb", 0.0) ?: 0.0,
            bands = bands,
        ).sanitized()
        ensureServiceBound(
            onTimeout = {
                call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒"))
            },
        ) { svc ->
            svc.setParametricEq(preset)
            call.resolve(JSObject().put("ok", true).put("bandCount", preset.bands.size))
        }
    }

    @PluginMethod
    fun setCompressorConfig(call: PluginCall) {
        val config = CompressorConfig(
            enabled = call.getBoolean("enabled", false) ?: false,
            thresholdDb = call.getDouble("thresholdDb") ?: -18.0,
            ratio = call.getDouble("ratio") ?: 3.0,
            attackMs = call.getDouble("attackMs") ?: 10.0,
            releaseMs = call.getDouble("releaseMs") ?: 180.0,
            makeupDb = call.getDouble("makeupDb") ?: 0.0,
        ).sanitized()
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.setCompressorConfig(config)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun setReverbPreset(call: PluginCall) {
        val presetId = call.getString("presetId")?.trim().orEmpty()
        val wetMix = call.getDouble("wetMix") ?: 0.35
        ensureServiceBound(
            onTimeout = {
                call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒"))
            },
        ) { svc ->
            val ok = svc.setReverbPreset(presetId, wetMix)
            call.resolve(
                JSObject().put("ok", ok)
                    .put("error", if (ok) "" else "未知的混響預設"),
            )
        }
    }

    @PluginMethod
    fun setPitchRatio(call: PluginCall) {
        val ratio = call.getDouble("ratio") ?: 1.0
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.setPitchRatio(ratio)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun setReverseEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        ensureServiceBound(
            onTimeout = {
                call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒"))
            },
        ) { svc ->
            val error = svc.setReverseEnabled(enabled)
            call.resolve(
                JSObject().put("ok", error == null).put("error", error ?: ""),
            )
        }
    }

    @PluginMethod
    fun setOutputMode(call: PluginCall) {
        val mode = call.getString("mode") ?: "auto"
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.setOutputMode(mode)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun setDitherEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.setDitherEnabled(enabled)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun setLyricDisplayModes(call: PluginCall) {
        val car = call.getBoolean("carBluetooth", false) ?: false
        val notification = call.getBoolean("notification", false) ?: false
        val statusBarMode = call.getString("statusBarMode") ?: "auto"
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.setLyricDisplayModes(car, notification, statusBarMode)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun getSignalPath(call: PluginCall) {
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false)) },
        ) { svc ->
            mainHandler.post {
                val out = JSObject().put("ok", true)
                svc.signalPathSnapshot().forEach { (k, v) -> out.put(k, v) }
                call.resolve(out)
            }
        }
    }

    // ---- v2.6 USB DAC exclusive ----

    private fun usbStateJson(svc: EchoPlaybackService): JSObject {
        val diag = svc.usbDiagnostics()
        val devices = JSArray()
        for (device in svc.usbDevices()) {
            devices.put(
                JSObject()
                    .put("deviceId", device.deviceId)
                    .put("deviceName", device.deviceName)
                    .put("productName", device.productName)
                    .put("manufacturerName", device.manufacturerName)
                    .put("vendorId", device.vendorId)
                    .put("productId", device.productId)
                    .put("hasPermission", device.hasPermission)
                    .put("isUac2", device.isUac2),
            )
        }
        val format = diag.format
        return JSObject()
            .put("ok", true)
            .put("enabled", diag.enabled)
            .put("deviceName", diag.deviceName)
            .put("productName", diag.productName)
            .put("isUac2", diag.isUac2)
            .put("hasPermission", diag.hasPermission)
            .put("streaming", diag.streaming)
            .put("sampleRate", format?.sampleRate ?: 0)
            .put("channels", format?.channels ?: 0)
            .put("bitResolution", format?.bitResolution ?: 0)
            .put("subslotBytes", format?.subslotBytes ?: 0)
            .put("altSetting", format?.altSetting ?: -1)
            .put("feedbackEndpoint", format?.feedbackEndpoint ?: -1)
            .put("volumeMode", diag.volumeMode)
            .put("hardwareVolumeDb", diag.hardwareVolumeDb ?: JSONObject.NULL)
            .put("digitalVolumePercent", diag.digitalVolumePercent)
            .put("submittedFrames", diag.submittedFrames)
            .put("queuedFrames", diag.queuedFrames)
            .put("underrunFrames", diag.underrunFrames)
            .put("errorCount", diag.errorCount)
            .put("feedbackFramesPerPacket", diag.feedbackFramesPerPacket)
            .put("lastError", diag.lastError)
            .put("devices", devices)
    }

    @PluginMethod
    fun getUsbAudioState(call: PluginCall) {
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) },
        ) { svc ->
            call.resolve(usbStateJson(svc))
        }
    }

    @PluginMethod
    fun requestUsbAudioPermission(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false).put("granted", false)
                        .put("error", "播放服務未就緒"),
                )
            },
        ) { svc ->
            svc.requestUsbPermission { granted ->
                val out = usbStateJson(svc)
                out.put("granted", granted)
                if (!granted) out.put("error", "未取得 USB 裝置授權")
                call.resolve(out)
            }
        }
    }

    @PluginMethod
    fun setUsbAudioConfig(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val promptOnInsert = call.getBoolean("promptOnInsert", false) ?: false
        val volumeMode = call.getString("volumeMode") ?: "digital"
        val digitalVolumePercent = call.getInt("digitalVolumePercent") ?: 70
        val hardwareVolumeDb = call.getDouble("hardwareVolumeDb")
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) },
        ) { svc ->
            svc.setUsbAudioConfig(
                enabled = enabled,
                promptOnInsert = promptOnInsert,
                volumeMode = volumeMode,
                digitalVolumePercent = digitalVolumePercent,
                hardwareVolumeDb = hardwareVolumeDb,
            )
            // Config applies on the main handler; report state shortly after
            // so diagnostics reflect the switch attempt.
            mainHandler.postDelayed({ call.resolve(usbStateJson(svc)) }, 350L)
        }
    }

    // ---- v2.7 ----

    @PluginMethod
    fun setV27Config(call: PluginCall) {
        val config = call.getObject("config")
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) },
        ) { svc ->
            svc.setV27Config(config)
            call.resolve(JSObject().put("ok", true))
        }
    }

    // ---- v2.8 階段二 ----

    private fun remoteEntriesJson(entries: List<com.xhd2005.puretone.player.RemoteEntry>): JSArray {
        val arr = JSArray()
        for (entry in entries) {
            arr.put(
                JSObject()
                    .put("name", entry.name)
                    .put("path", entry.path)
                    .put("isDirectory", entry.isDirectory)
                    .put("sizeBytes", entry.sizeBytes)
                    .put("modifiedMs", entry.modifiedMs),
            )
        }
        return arr
    }

    @PluginMethod
    fun setV28Config(call: PluginCall) {
        val config = call.getObject("config")
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) },
        ) { svc ->
            svc.setV28Config(config)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun browseSmb(call: PluginCall) {
        val cfg = call.getObject("config") ?: JSONObject()
        val path = call.getString("path")?.trim().orEmpty()
        ioExecutor.execute {
            try {
                val entries = com.xhd2005.puretone.player.SmbBrowser.browse(
                    com.xhd2005.puretone.player.SmbConfig(
                        host = cfg.optString("host").trim(),
                        share = cfg.optString("share").trim(),
                        username = cfg.optString("username").trim(),
                        password = cfg.optString("password"),
                        domain = cfg.optString("domain").trim(),
                    ),
                    path,
                )
                call.resolve(
                    JSObject().put("ok", true).put("entries", remoteEntriesJson(entries)),
                )
            } catch (e: Exception) {
                call.resolve(
                    JSObject().put("ok", false).put("entries", JSArray())
                        .put("error", "SMB 連線失敗，請檢查主機、共用名稱、帳號密碼與區域網路後重試"),
                )
            }
        }
    }

    @PluginMethod
    fun browseFtp(call: PluginCall) {
        val cfg = call.getObject("config") ?: JSONObject()
        val path = call.getString("path")?.trim().orEmpty()
        ioExecutor.execute {
            try {
                val entries = com.xhd2005.puretone.player.FtpBrowser.browse(
                    com.xhd2005.puretone.player.FtpConfig(
                        host = cfg.optString("host").trim(),
                        port = cfg.optInt("port", 21).coerceIn(1, 65535),
                        username = cfg.optString("username").trim(),
                        password = cfg.optString("password"),
                        passive = cfg.optBoolean("passive", true),
                        secure = cfg.optBoolean("secure", false),
                    ),
                    path,
                )
                call.resolve(
                    JSObject().put("ok", true).put("entries", remoteEntriesJson(entries)),
                )
            } catch (e: Exception) {
                call.resolve(
                    JSObject().put("ok", false).put("entries", JSArray())
                        .put("error", "FTP 連線失敗，請檢查主機、連接埠、帳號密碼與被動模式設定後重試"),
                )
            }
        }
    }

    private fun upnpRendererStateJson(
        info: com.xhd2005.puretone.player.UpnpRendererServer.ServerInfo,
        error: String? = null,
    ): JSObject {
        val obj = JSObject()
            .put("ok", error == null)
            .put("running", info.running)
            .put("serviceName", info.serviceName)
            .put("rendererUrl", info.rendererUrl)
            .put("serverUrl", info.serverUrl)
            .put("libraryTrackCount", info.libraryTrackCount)
        if (error != null) obj.put("error", error)
        return obj
    }

    @PluginMethod
    fun startUpnpRenderer(call: PluginCall) {
        val serviceName = call.getString("serviceName")?.trim().orEmpty()
        val shareLibrary = call.getBoolean("shareLibrary", false) ?: false
        val libraryArr = call.getArray("library")
        val library = mutableListOf<com.xhd2005.puretone.player.UpnpRendererServer.LibraryTrack>()
        if (libraryArr != null) {
            for (i in 0 until libraryArr.length()) {
                val item = libraryArr.optJSONObject(i) ?: continue
                val path = item.optString("path").trim()
                if (path.isBlank()) continue
                library.add(
                    com.xhd2005.puretone.player.UpnpRendererServer.LibraryTrack(
                        title = item.optString("title"),
                        artist = item.optString("artist"),
                        album = item.optString("album"),
                        path = path,
                        durationSec = item.optLong("durationSec", 0L),
                    ),
                )
            }
        }
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false).put("running", false)
                        .put("serviceName", serviceName).put("rendererUrl", "")
                        .put("serverUrl", "").put("libraryTrackCount", 0)
                        .put("error", "播放服務未就緒，請稍後再試"),
                )
            },
        ) { svc ->
            ioExecutor.execute {
                val info = svc.startUpnpRenderer(serviceName, shareLibrary, library)
                call.resolve(
                    upnpRendererStateJson(
                        info,
                        if (info.running) null else "UPnP 服務啟動失敗，請確認已連上 Wi-Fi 後重試",
                    ),
                )
            }
        }
    }

    @PluginMethod
    fun stopUpnpRenderer(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", true).put("running", false)
                        .put("serviceName", "").put("rendererUrl", "")
                        .put("serverUrl", "").put("libraryTrackCount", 0),
                )
            },
        ) { svc ->
            ioExecutor.execute { call.resolve(upnpRendererStateJson(svc.stopUpnpRenderer())) }
        }
    }

    @PluginMethod
    fun getUpnpRendererState(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", true).put("running", false)
                        .put("serviceName", "").put("rendererUrl", "")
                        .put("serverUrl", "").put("libraryTrackCount", 0),
                )
            },
        ) { svc -> call.resolve(upnpRendererStateJson(svc.upnpRendererInfo())) }
    }

    @PluginMethod
    fun castProcessedToUpnp(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒，請稍後再試"))
            },
        ) { svc ->
            svc.castProcessedToUpnp(
                rendererId = call.getString("rendererId")?.trim().orEmpty(),
                rendererName = call.getString("rendererName")?.trim().orEmpty(),
                avTransportControlUrl = call.getString("avTransportControlUrl")?.trim().orEmpty(),
                sourceMode = call.getString("sourceMode")?.trim().orEmpty(),
                format = call.getString("format")?.trim().orEmpty(),
                forceDsdAsPcm = call.getBoolean("forceDsdAsPcm", true) ?: true,
                sampleRateCapHz = call.getInt("sampleRateCapHz") ?: 96000,
                title = call.getString("title")?.trim().orEmpty(),
                artist = call.getString("artist")?.trim().orEmpty(),
                album = call.getString("album")?.trim().orEmpty(),
                durationMs = (call.getInt("durationMs") ?: 0).toLong(),
                originalFilePath = call.getString("originalFilePath")?.trim().orEmpty(),
                originalMimeType = call.getString("originalMimeType")?.trim().orEmpty(),
            ) { error, streamUrl ->
                val obj = JSObject().put("ok", error == null)
                if (error != null) obj.put("error", error)
                if (streamUrl != null) obj.put("streamUrl", streamUrl)
                call.resolve(obj)
            }
        }
    }

    @PluginMethod
    fun stopProcessedCast(call: PluginCall) {
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", true)) },
        ) { svc ->
            svc.stopProcessedCast()
            call.resolve(JSObject().put("ok", true))
        }
    }

    private fun chromecastStateJson(
        state: com.xhd2005.puretone.player.ChromecastController.CastState?,
        error: String? = null,
    ): JSObject {
        val obj = JSObject()
            .put("ok", error == null)
            .put("connected", state?.connected ?: false)
            .put("deviceId", state?.deviceId.orEmpty())
            .put("deviceName", state?.deviceName.orEmpty())
            .put("volumePercent", state?.volumePercent ?: 0)
        if (error != null) obj.put("error", error)
        return obj
    }

    @PluginMethod
    fun discoverChromecast(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false).put("devices", JSArray())
                        .put("error", "播放服務未就緒，請稍後再試"),
                )
            },
        ) { svc ->
            svc.discoverChromecast { devices, error ->
                val arr = JSArray()
                for (device in devices) {
                    arr.put(
                        JSObject().put("id", device.id).put("name", device.name)
                            .put("modelName", device.modelName),
                    )
                }
                val obj = JSObject().put("ok", error == null).put("devices", arr)
                if (error != null) obj.put("error", error)
                call.resolve(obj)
            }
        }
    }

    @PluginMethod
    fun startChromecast(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(chromecastStateJson(null, "播放服務未就緒，請稍後再試"))
            },
        ) { svc ->
            svc.startChromecast(
                deviceId = call.getString("deviceId")?.trim().orEmpty(),
                sampleRateCapHz = call.getInt("sampleRateCapHz") ?: 96000,
                useProcessedAudio = call.getBoolean("useProcessedAudio", true) ?: true,
                format = call.getString("format")?.trim().orEmpty(),
                title = call.getString("title")?.trim().orEmpty(),
                artist = call.getString("artist")?.trim().orEmpty(),
                album = call.getString("album")?.trim().orEmpty(),
                durationMs = (call.getInt("durationMs") ?: 0).toLong(),
                originalFilePath = call.getString("originalFilePath")?.trim().orEmpty(),
                originalMimeType = call.getString("originalMimeType")?.trim().orEmpty(),
            ) { error ->
                // Cast session 建立為非同步，稍等再回報狀態。
                mainHandler.postDelayed(
                    { call.resolve(chromecastStateJson(svc.chromecastState(), error)) },
                    if (error == null) 600L else 0L,
                )
            }
        }
    }

    @PluginMethod
    fun stopChromecast(call: PluginCall) {
        ensureServiceBound(
            onTimeout = { call.resolve(chromecastStateJson(null)) },
        ) { svc ->
            svc.stopChromecast()
            call.resolve(chromecastStateJson(svc.chromecastState()))
        }
    }

    @PluginMethod
    fun setChromecastVolume(call: PluginCall) {
        val percent = (call.getInt("volumePercent") ?: 50).coerceIn(0, 100)
        ensureServiceBound(
            onTimeout = { call.resolve(chromecastStateJson(null)) },
        ) { svc ->
            svc.setChromecastVolumePercent(percent)
            mainHandler.postDelayed(
                { call.resolve(chromecastStateJson(svc.chromecastState())) },
                300L,
            )
        }
    }

    @PluginMethod
    fun getChromecastState(call: PluginCall) {
        ensureServiceBound(
            onTimeout = { call.resolve(chromecastStateJson(null)) },
        ) { svc -> call.resolve(chromecastStateJson(svc.chromecastState())) }
    }

    @PluginMethod
    fun probeHiResDirect(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false).put("brand", "").put("model", "")
                        .put("brandMatched", false).put("modelMatched", false)
                        .put("policyFiles", JSArray()).put("directOutputs", JSArray())
                        .put("supportedRates", JSArray())
                        .put("error", "播放服務未就緒，請稍後再試"),
                )
            },
        ) { svc ->
            ioExecutor.execute {
                call.resolve(JSObject.fromJSONObject(svc.probeHiResDirect()))
            }
        }
    }

    @PluginMethod
    fun listSacdTracks(call: PluginCall) {
        val path = call.getString("path")?.trim().orEmpty()
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false)
                        .put("error", "播放服務未就緒，請稍後再試"),
                )
            },
        ) { svc ->
            ioExecutor.execute {
                call.resolve(JSObject.fromJSONObject(svc.listSacdTracks(path)))
            }
        }
    }

    @PluginMethod
    fun extractSacdTrack(call: PluginCall) {
        val path = call.getString("path")?.trim().orEmpty()
        val areaIndex = call.getInt("areaIndex") ?: 0
        val trackNumber = call.getInt("trackNumber") ?: 1
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false).put("fileUri", "").put("title", "")
                        .put("durationSec", 0)
                        .put("error", "播放服務未就緒，請稍後再試"),
                )
            },
        ) { svc ->
            ioExecutor.execute {
                call.resolve(
                    JSObject.fromJSONObject(
                        svc.extractSacdTrack(path, areaIndex, trackNumber),
                    ),
                )
            }
        }
    }

    @PluginMethod
    fun pickSacdIso(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            startActivityForResult(call, intent, "onSacdIsoPicked")
        } catch (e: Exception) {
            call.resolve(
                JSObject().put("ok", false).put("path", "")
                    .put("error", "無法開啟檔案選擇器，請改貼上 ISO 檔案路徑"),
            )
        }
    }

    @ActivityCallback
    private fun onSacdIsoPicked(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("ok", false).put("path", ""))
            return
        }
        val uri = result.data!!.data!!
        runCatching {
            context.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }
        call.resolve(JSObject().put("ok", true).put("path", uri.toString()))
    }

    @PluginMethod
    fun speakTts(call: PluginCall) {
        val text = call.getString("text")?.trim().orEmpty()
        val volumePercent = call.getInt("volumePercent") ?: 70
        val voiceName = call.getString("voiceName")?.trim().orEmpty()
        val ducking = call.getBoolean("ducking", true) ?: true
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) },
        ) { svc ->
            svc.speakTts(text, volumePercent, voiceName, ducking)
            call.resolve(JSObject().put("ok", true))
        }
    }

    @PluginMethod
    fun listTtsVoices(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(JSObject().put("ok", false).put("voices", JSArray()))
            },
        ) { svc ->
            svc.listTtsVoices { voices ->
                val arr = JSArray()
                voices.forEach { arr.put(it) }
                call.resolve(JSObject().put("ok", true).put("voices", arr))
            }
        }
    }

    @PluginMethod
    fun getStreamStats(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject().put("ok", false)
                        .put("downloadRateMbps", 0.0)
                        .put("wifiLinkSpeedMbps", 0)
                        .put("isWifi", false)
                        .put("icyTitle", ""),
                )
            },
        ) { svc ->
            val stats = svc.streamStats()
            call.resolve(
                JSObject().put("ok", true)
                    .put("downloadRateMbps", stats.downloadRateMbps)
                    .put("wifiLinkSpeedMbps", stats.wifiLinkSpeedMbps)
                    .put("isWifi", stats.isWifi)
                    .put("icyTitle", stats.icyTitle),
            )
        }
    }

    @PluginMethod
    fun discoverUpnpServers(call: PluginCall) {
        val timeoutMs = (call.getInt("timeoutMs") ?: 4000).coerceIn(1000, 10000).toLong()
        ioExecutor.execute {
            val servers = runCatching {
                DlnaController(context.applicationContext).discoverServers(timeoutMs)
            }.getOrDefault(emptyList())
            val arr = JSArray()
            for (server in servers) {
                arr.put(
                    JSObject()
                        .put("id", server.id)
                        .put("name", server.friendlyName)
                        .put("manufacturer", server.manufacturer)
                        .put("modelName", server.modelName)
                        .put("descriptionUrl", server.descriptionUrl)
                        .put("contentDirectoryControlUrl", server.contentDirectoryControlUrl),
                )
            }
            call.resolve(JSObject().put("ok", true).put("servers", arr))
        }
    }

    private fun isRecordAudioGranted(): Boolean =
        ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED

    @PluginMethod
    fun checkRecordAudioPermission(call: PluginCall) {
        call.resolve(JSObject().put("granted", isRecordAudioGranted()))
    }

    @PluginMethod
    fun requestRecordAudioPermission(call: PluginCall) {
        if (isRecordAudioGranted()) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias("microphone", call, "recordAudioPermissionCallback")
    }

    @PermissionCallback
    private fun recordAudioPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", isRecordAudioGranted()))
    }

    @PluginMethod
    fun applySpatialEffect(call: PluginCall) {
        val id = call.getString("id")?.trim().orEmpty()
        val name = call.getString("name")?.trim().orEmpty().ifEmpty { id }
        val source = call.getString("source")?.trim().orEmpty().ifEmpty { "artist" }
        val url = call.getString("url")?.trim()
        val urlsArr = call.getArray("urls")
        val fallbackUrls = buildList {
            if (urlsArr != null) {
                for (i in 0 until urlsArr.length()) {
                    val u = urlsArr.optString(i)?.trim().orEmpty()
                    if (u.isNotEmpty()) add(u)
                }
            }
        }
        val wetMix = call.getDouble("wetMix") ?: 0.85
        if (id.isEmpty()) {
            ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) }) { svc ->
                svc.clearSpatialEffect()
                call.resolve(JSObject().put("ok", true))
            }
            return
        }
        ioExecutor.execute {
            try {
                val bytes = spatialRepo.getOrDownloadBytes(
                    id = id,
                    name = name,
                    source = source,
                    url = url,
                    fallbackUrls = fallbackUrls,
                )
                if (bytes == null || bytes.isEmpty()) {
                    call.resolve(JSObject().put("ok", false).put("error", "未找到音效檔案"))
                    return@execute
                }
                ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "播放服務未就緒")) }) { svc ->
                    svc.applySpatialEffectBytes(id, bytes, wetMix)
                    call.resolve(JSObject().put("ok", true).put("id", SpatialEffectRepository.sanitizeId(id)))
                }
            } catch (e: Exception) {
                call.resolve(JSObject().put("ok", false).put("error", e.message ?: "音效載入失敗"))
            }
        }
    }

    @PluginMethod
    fun setSpatialEffectWetMix(call: PluginCall) {
        val wetMix = call.getDouble("wetMix") ?: 0.85
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setSpatialWetMix(wetMix)
            call.resolve()
        }
    }

    @PluginMethod
    fun clearSpatialEffect(call: PluginCall) {
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.clearSpatialEffect()
            call.resolve()
        }
    }

    @PluginMethod
    fun listLocalSpatialEffects(call: PluginCall) {
        ioExecutor.execute {
            val items = spatialRepo.listCached()
            val arr = JSArray()
            for (item in items) {
                arr.put(
                    JSObject()
                        .put("id", item.id)
                        .put("name", item.name)
                        .put("source", item.source)
                        .put("sizeBytes", item.sizeBytes)
                        .put("addedAt", item.addedAt),
                )
            }
            call.resolve(JSObject().put("items", arr))
        }
    }

    @PluginMethod
    fun deleteLocalSpatialEffect(call: PluginCall) {
        val id = call.getString("id")?.trim().orEmpty()
        ioExecutor.execute {
            val ok = spatialRepo.deleteCached(id)
            call.resolve(JSObject().put("ok", ok))
        }
    }

    @PluginMethod
    fun importLocalSpatialEffect(call: PluginCall) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/wav", "audio/x-wav", "application/octet-stream", "audio/*"))
            }
            startActivityForResult(call, intent, "onSpatialEffectPicked")
        } catch (e: Exception) {
            call.resolve(JSObject().put("ok", false).put("error", e.message ?: "無法開啟檔案選擇器"))
        }
    }

    @ActivityCallback
    private fun onSpatialEffectPicked(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("ok", false).put("cancelled", true))
            return
        }
        val uri = result.data!!.data!!
        ioExecutor.execute {
            try {
                var displayName: String? = null
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) displayName = c.getString(0)
                }
                val saved = spatialRepo.importFromUri(context.contentResolver, uri, displayName)
                call.resolve(
                    JSObject()
                        .put("ok", true)
                        .put("cancelled", false)
                        .put("id", saved.id)
                        .put("name", saved.name)
                        .put("source", saved.source)
                        .put("sizeBytes", saved.sizeBytes)
                        .put("addedAt", saved.addedAt),
                )
            } catch (e: Exception) {
                call.resolve(JSObject().put("ok", false).put("cancelled", false).put("error", e.message ?: "匯入失敗"))
            }
        }
    }

    @PluginMethod
    fun setVocalRemovalConfig(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val strength = call.getDouble("strength") ?: 1.0
        val lowCutHz = call.getDouble("lowCutHz") ?: 100.0
        val highCutHz = call.getDouble("highCutHz") ?: 7500.0
        val bassBoostDb = call.getDouble("bassBoostDb") ?: 1.5
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setVocalRemovalConfig(enabled, strength, lowCutHz, highCutHz, bassBoostDb)
            call.resolve()
        }
    }

    @PluginMethod
    fun setOutputGainDb(call: PluginCall) {
        val gainDb = call.getDouble("gainDb") ?: 2.5
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setOutputGainDb(gainDb)
            call.resolve()
        }
    }

    @PluginMethod
    fun getTrackVariantStatus(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject()
                        .put("activeVariantId", "")
                        .put("isVariantActive", false)
                        .put("audioTrackIndex", -1)
                        .put("availableAudioTracks", 0),
                )
            },
        ) { svc ->
            mainHandler.post {
                val snap = svc.getTrackVariantStatusSnapshot()
                call.resolve(
                    JSObject()
                        .put("activeVariantId", snap.activeVariantId)
                        .put("isVariantActive", snap.isVariantActive)
                        .put("audioTrackIndex", snap.audioTrackIndex)
                        .put("availableAudioTracks", snap.availableAudioTracks),
                )
            }
        }
    }

    @PluginMethod
    fun swapTrackVariantStream(call: PluginCall) {
        val url = call.getString("url")?.trim().orEmpty()
        if (url.isEmpty()) {
            call.resolve(JSObject().put("ok", false).put("error", "Missing variant url"))
            return
        }
        val headers = parseHeaders(call.getObject("headers"))
        val variantId = call.getString("variantId") ?: "accompany"
        val audioTrackIndex = call.getInt("audioTrackIndex") ?: -1
        ensureServiceBound(
            onTimeout = { call.resolve(JSObject().put("ok", false).put("error", "Playback service unavailable")) },
        ) { svc ->
            svc.swapTrackVariantStream(url, headers, variantId, audioTrackIndex) { ok, err ->
                call.resolve(
                    JSObject()
                        .put("ok", ok)
                        .put("error", err ?: ""),
                )
            }
        }
    }

    @PluginMethod
    fun selectVariantAudioTrack(call: PluginCall) {
        val audioTrackIndex = call.getInt("audioTrackIndex") ?: 0
        val variantId = call.getString("variantId")
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.selectVariantAudioTrack(audioTrackIndex, variantId) { ok ->
                call.resolve(JSObject().put("ok", ok))
            }
        }
    }

    @PluginMethod
    fun restoreOriginalTrackStream(call: PluginCall) {
        ensureServiceBound(onTimeout = { call.resolve(JSObject().put("ok", false)) }) { svc ->
            svc.restoreOriginalTrackStream { ok ->
                call.resolve(JSObject().put("ok", ok))
            }
        }
    }

    @PluginMethod
    fun setTransitionConfig(call: PluginCall) {
        val mode = call.getString("mode") ?: "rhythm"
        val durationMs = call.getInt("durationMs") ?: 4500
        val beatSync = call.getBoolean("beatSync", false) ?: false
        val fadeInEnabled = call.getBoolean("fadeInEnabled", true) ?: true
        val fadeInMs = call.getInt("fadeInMs") ?: 1000
        // v1.0.1 crossfade 細則（舊版 JS 未傳時為 null，原生自行推導）
        val crossfadeAutoEnabled = call.getBoolean("crossfadeAutoEnabled")
        val crossfadeAutoDurationMs = call.getInt("crossfadeAutoDurationMs")
        val crossfadeManualEnabled = call.getBoolean("crossfadeManualEnabled")
        val crossfadeManualDurationMs = call.getInt("crossfadeManualDurationMs")
        val gaplessEnabled = call.getBoolean("gaplessEnabled")
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setTransitionConfig(
                mode,
                durationMs,
                beatSync,
                fadeInEnabled,
                fadeInMs,
                crossfadeAutoEnabled,
                crossfadeAutoDurationMs,
                crossfadeManualEnabled,
                crossfadeManualDurationMs,
                gaplessEnabled,
            )
            call.resolve()
        }
    }

    /** v1.0.1 per-output：目前輸出裝置（類型／名稱／VID/PID），供設定檔套用。 */
    @PluginMethod
    fun getCurrentOutputDevice(call: PluginCall) {
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject()
                        .put("ok", false)
                        .put("kind", "unknown")
                        .put("deviceName", "")
                        .put("nativeType", -1)
                        .put("vendorId", 0)
                        .put("productId", 0),
                )
            },
        ) { svc ->
            val device = svc.currentOutputDevice()
            call.resolve(
                JSObject()
                    .put("ok", true)
                    .put("kind", device.kind)
                    .put("deviceName", device.deviceName)
                    .put("nativeType", device.nativeType)
                    .put("vendorId", device.vendorId)
                    .put("productId", device.productId),
            )
        }
    }

    @PluginMethod
    fun setTransitionFadeMs(call: PluginCall) {
        val fadeMs = call.getInt("fadeMs") ?: 1500
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setTransitionFadeMs(fadeMs)
            call.resolve()
        }
    }

    @PluginMethod
    fun setLoudnessConfig(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val targetLufs = call.getDouble("targetLufs") ?: -14.0
        ensureServiceBound(
            onTimeout = {
                call.resolve(
                    JSObject()
                        .put("measuredLufs", -14.0)
                        .put("targetLufs", targetLufs)
                        .put("appliedGainDb", 0.0)
                        .put("integratedLufs", -70.0)
                        .put("levelingEnabled", enabled),
                )
            },
        ) { svc ->
            svc.setLoudnessConfig(enabled, targetLufs)
            val snap = svc.getLoudnessSnapshot()
            call.resolve(
                JSObject()
                    .put("measuredLufs", snap.measuredLufs)
                    .put("targetLufs", snap.targetLufs)
                    .put("appliedGainDb", snap.appliedGainDb)
                    .put("integratedLufs", snap.integratedLufs)
                    .put("levelingEnabled", snap.levelingEnabled),
            )
        }
    }

    @PluginMethod
    fun getAudioSpec(call: PluginCall) {
        val snap = EchoPlaybackService.activeService?.getLatestAudioSpec()
        if (snap == null) {
            call.resolve(JSObject())
            return
        }
        call.resolve(
            JSObject()
                .put("codec", snap.codec)
                .put("sampleRate", snap.sampleRate)
                .put("bitDepth", snap.bitDepth)
                .put("bitrateKbps", snap.bitrateKbps)
                .put("channels", snap.channels)
                .put("outputSampleRate", snap.outputSampleRate)
                .put("trackSeq", snap.trackSeq)
                .put("outputBitDepth", snap.outputBitDepth)
                .put("outputIsFloat", snap.outputIsFloat)
                .put("isDolbyAtmos", snap.isDolbyAtmos),
        )
    }

    @PluginMethod
    fun getLoudnessStats(call: PluginCall) {
        val svc = EchoPlaybackService.activeService
        if (svc == null) {
            call.resolve(
                JSObject()
                    .put("measuredLufs", -14.0)
                    .put("targetLufs", -14.0)
                    .put("appliedGainDb", 0.0)
                    .put("integratedLufs", -70.0)
                    .put("levelingEnabled", false),
            )
            return
        }
        mainHandler.post {
            val snap = svc.getLoudnessSnapshot()
            call.resolve(
                JSObject()
                    .put("measuredLufs", snap.measuredLufs)
                    .put("targetLufs", snap.targetLufs)
                    .put("appliedGainDb", snap.appliedGainDb)
                    .put("integratedLufs", snap.integratedLufs)
                    .put("levelingEnabled", snap.levelingEnabled),
            )
        }
    }

    @PluginMethod
    fun getTrackAcousticProfile(call: PluginCall) {
        val trackKey = call.getString("trackKey")
        val svc = EchoPlaybackService.activeService
        if (svc == null) {
            call.resolve(JSObject().put("found", false))
            return
        }
        mainHandler.post {
            val profile = svc.getTrackAcousticProfile(trackKey)
            if (profile == null) {
                call.resolve(JSObject().put("found", false))
            } else {
                call.resolve(
                    JSObject()
                        .put("found", true)
                        .put("trackKey", profile.trackKey)
                        .put("measuredLufs", profile.measuredLufs)
                        .put("estimatedBpm", profile.estimatedBpm)
                        .put("introSoftEndMs", profile.introSoftEndMs)
                        .put("outroSoftAtMs", profile.outroSoftAtMs)
                        .put("climaxStartMs", profile.climaxStartMs)
                        .put("climaxEndMs", profile.climaxEndMs),
                )
            }
        }
    }

    @PluginMethod
    fun setVolumeLeveling(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.setVolumeLeveling(enabled)
            call.resolve()
        }
    }

    @PluginMethod
    fun updateMetadata(call: PluginCall) {
        val metadata = parseMetadata(call.data)
        EchoPlaybackService.activeService?.updateMetadata(metadata)
        call.resolve()
    }

    @PluginMethod
    fun getAudioCacheStats(call: PluginCall) {
        val appCtx = context.applicationContext
        val bytes = EchoPlaybackService.getAudioCacheSizeBytes(appCtx)
        val maxMb = EchoPlaybackService.getAudioCacheMaxMb(appCtx)
        val maxBytes = EchoPlaybackService.audioCacheMbToBytes(maxMb)
        call.resolve(
            JSObject()
                .put("usedBytes", bytes)
                .put("maxBytes", maxBytes)
                .put("maxMb", maxMb),
        )
    }

    @PluginMethod
    fun setAudioCacheMaxMb(call: PluginCall) {
        val rawMb = call.getInt("maxMb") ?: EchoPlaybackService.DEFAULT_AUDIO_CACHE_MAX_MB
        val appCtx = context.applicationContext
        Thread {
            val maxBytes = EchoPlaybackService.setAudioCacheMaxMb(appCtx, rawMb)
            val usedBytes = EchoPlaybackService.getAudioCacheSizeBytes(appCtx)
            val cleanMb = EchoPlaybackService.sanitizeAudioCacheMaxMb(rawMb)
            call.resolve(
                JSObject()
                    .put("usedBytes", usedBytes)
                    .put("maxBytes", maxBytes)
                    .put("maxMb", cleanMb),
            )
        }.start()
    }

    @PluginMethod
    fun isTrackCached(call: PluginCall) {
        val cacheKey = call.getString("cacheKey")?.trim() ?: ""
        val appCtx = context.applicationContext
        Thread {
            val cached = EchoPlaybackService.isTrackCached(appCtx, cacheKey)
            call.resolve(JSObject().put("cached", cached))
        }.start()
    }

    @PluginMethod
    fun removeCachedTrack(call: PluginCall) {
        val cacheKey = call.getString("cacheKey")?.trim() ?: ""
        val appCtx = context.applicationContext
        Thread {
            val removed = EchoPlaybackService.removeAudioCacheKey(appCtx, cacheKey)
            call.resolve(JSObject().put("removed", removed))
        }.start()
    }

    @PluginMethod
    fun clearAudioCache(call: PluginCall) {
        val ok = EchoPlaybackService.clearAudioCache(context.applicationContext)
        call.resolve(JSObject().put("cleared", ok))
    }

    @PluginMethod
    fun syncNativePlaybackContext(call: PluginCall) {
        val session = NativeKugouSession(
            dfid = call.getString("dfid")?.trim().orEmpty().ifEmpty { "-" },
            mid = call.getString("mid")?.trim().orEmpty(),
            userid = call.getString("userid")?.trim().orEmpty(),
            token = call.getString("token")?.trim().orEmpty(),
            vipToken = call.getString("vipToken")?.trim().orEmpty(),
            vipType = call.getInt("vipType") ?: 0,
            quality = call.getString("quality")?.trim().orEmpty().ifEmpty { "320" },
            fmMode = call.getString("fmMode")?.trim().orEmpty().ifEmpty { "normal" },
            fmPoolId = call.getInt("fmPoolId") ?: 0,
            fmStationId = call.getString("fmStationId")?.trim().orEmpty(),
            fmStationType = call.getInt("fmStationType") ?: 2,
        )
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.syncNativePlaybackContext(session)
            call.resolve()
        }
    }

    private fun parseCatalogTrackArray(rawArr: org.json.JSONArray?): List<NativeCatalogTrack> {
        val catalog = ArrayList<NativeCatalogTrack>(rawArr?.length() ?: 0)
        if (rawArr != null) {
            for (i in 0 until rawArr.length()) {
                val obj = rawArr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "").trim()
                val hash = obj.optString("hash", "").trim()
                val resolvedUrl = obj.optString("resolvedUrl", "").trim()
                if (id.isEmpty() && hash.isEmpty() && resolvedUrl.isEmpty()) continue
                catalog.add(
                    NativeCatalogTrack(
                        id = id.ifEmpty { hash },
                        hash = hash,
                        hash320 = obj.optString("hash320", "").trim(),
                        hashFlac = obj.optString("hashFlac", "").trim(),
                        hashHigh = obj.optString("hashHigh", "").trim(),
                        title = obj.optString("title", "未知歌曲").trim(),
                        artist = obj.optString("artist", "未知歌手").trim(),
                        album = obj.optString("album", "").trim(),
                        coverUrl = obj.optString("coverUrl", "").takeIf { it.isNotBlank() && it != "null" },
                        durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L),
                        albumId = obj.optString("albumId", "").trim(),
                        mixSongId = obj.optLong("mixSongId", 0L).coerceAtLeast(0L),
                        resolvedUrl = resolvedUrl,
                    ),
                )
            }
        }
        return catalog
    }

    @PluginMethod
    fun syncFullQueueCatalog(call: PluginCall) {
        val currentIndex = call.getInt("currentIndex") ?: -1
        val catalog = parseCatalogTrackArray(call.getArray("tracks"))
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.syncFullQueueCatalog(catalog, currentIndex)
            call.resolve()
        }
    }

    @PluginMethod
    fun syncCarBrowseCollections(call: PluginCall) {
        val favorites = parseCatalogTrackArray(call.getArray("favorites"))
        val localTracks = parseCatalogTrackArray(call.getArray("localTracks"))
        ensureServiceBound(onTimeout = { call.resolve() }) { svc ->
            svc.syncCarBrowseCollections(favorites, localTracks)
            call.resolve()
        }
    }

    @PluginMethod
    fun drainNativeAppendedFmTracks(call: PluginCall) {
        val svc = EchoPlaybackService.activeService
        if (svc == null) {
            call.resolve(JSObject().put("tracks", JSArray()))
            return
        }
        mainHandler.post {
            val drained = svc.drainNativeAppendedFmTracks()
            val arr = JSArray()
            for (t in drained) {
                arr.put(
                    JSObject()
                        .put("id", t.id)
                        .put("hash", t.hash)
                        .put("hash320", t.hash320)
                        .put("hashFlac", t.hashFlac)
                        .put("hashHigh", t.hashHigh)
                        .put("title", t.title)
                        .put("artist", t.artist)
                        .put("album", t.album)
                        .put("coverUrl", t.coverUrl ?: "")
                        .put("durationMs", t.durationMs)
                        .put("albumId", t.albumId)
                        .put("mixSongId", t.mixSongId),
                )
            }
            call.resolve(JSObject().put("tracks", arr))
        }
    }

    @PluginMethod
    fun getState(call: PluginCall) {
        val svc = EchoPlaybackService.activeService
        if (svc == null) {
            call.resolve(
                JSObject()
                    .put("isPlaying", false)
                    .put("isBuffering", false)
                    .put("currentTimeMs", 0)
                    .put("durationMs", 0)
                    .put("volume", 1.0)
                    .put("speed", 1.0)
                    .put("repeatOne", false)
                    .put("trackSeq", 0)
                    .put("currentQueueIndex", -1)
                    .put("currentSongId", "")
                    .put("hasNativeAppendedFmTracks", false),
            )
            return
        }
        mainHandler.post {
            val snap = svc.snapshotState()
            val out = JSObject()
            snap.forEach { (k, v) -> out.put(k, v) }
            call.resolve(out)
        }
    }

    @PluginMethod
    fun getPlaybackDiagnostics(call: PluginCall) {
        val appCtx = context.applicationContext
        ioExecutor.execute {
            val snap = PlaybackFlightRecorder.getSnapshot(appCtx)
            val eventsArr = JSArray()
            for (ev in snap.events) {
                eventsArr.put(
                    JSObject()
                        .put("tsMs", ev.tsMs)
                        .put("tag", ev.tag)
                        .put("detail", ev.detail),
                )
            }
            val exitsArr = JSArray()
            for (ex in snap.processExits) {
                exitsArr.put(
                    JSObject()
                        .put("tsMs", ex.tsMs)
                        .put("reasonCode", ex.reasonCode)
                        .put("reasonLabel", ex.reasonLabel)
                        .put("description", ex.description)
                        .put("importance", ex.importance),
                )
            }
            val svc = EchoPlaybackService.activeService
            if (svc != null) {
                mainHandler.post {
                    val liveObj = JSObject()
                    try {
                        svc.getLiveDiagnosticsMetadata().forEach { (k, v) -> liveObj.put(k, v) }
                    } catch (_: Exception) {
                    }
                    call.resolve(
                        JSObject()
                            .put("events", eventsArr)
                            .put("processExits", exitsArr)
                            .put("formattedText", snap.formattedText)
                            .put("live", liveObj),
                    )
                }
            } else {
                call.resolve(
                    JSObject()
                        .put("events", eventsArr)
                        .put("processExits", exitsArr)
                        .put("formattedText", snap.formattedText)
                        .put("live", JSObject().put("isPlaying", false)),
                )
            }
        }
    }

    @PluginMethod
    fun clearPlaybackDiagnostics(call: PluginCall) {
        val appCtx = context.applicationContext
        ioExecutor.execute {
            PlaybackFlightRecorder.clear(appCtx)
            call.resolve(JSObject().put("cleared", true))
        }
    }

    override fun onTimeUpdate(currentTimeMs: Long, durationMs: Long, isPlaying: Boolean, trackSeq: Int) {
        notifyListeners(
            "timeUpdate",
            JSObject()
                .put("currentTimeMs", currentTimeMs)
                .put("durationMs", durationMs)
                .put("isPlaying", isPlaying)
                .put("trackSeq", trackSeq)
                .put("sampledAt", System.currentTimeMillis()),
        )
    }

    override fun onSpectrumUpdate(bands: IntArray, energy: Float) {
        val arr = JSArray()
        for (band in bands) arr.put(band)
        notifyListeners(
            "spectrumUpdate",
            JSObject()
                .put("spectrum", arr)
                .put("energy", energy.toDouble()),
        )
    }

    override fun onStateChange(isPlaying: Boolean, isBuffering: Boolean, ended: Boolean, trackSeq: Int) {
        if (ended) {
            MainActivity.ensureWebViewAwakeForPlayback()
        }
        notifyListeners(
            "stateChange",
            JSObject()
                .put("isPlaying", isPlaying)
                .put("isBuffering", isBuffering)
                .put("ended", ended)
                .put("trackSeq", trackSeq),
        )
    }

    override fun onError(code: String, message: String, trackSeq: Int) {
        notifyListeners(
            "playerError",
            JSObject()
                .put("code", code)
                .put("message", message)
                .put("trackSeq", trackSeq),
        )
    }

    override fun onMediaCommand(command: String, positionMs: Long?) {
        val data = JSObject().put("command", command)
        if (positionMs != null) data.put("positionMs", positionMs)
        notifyListeners("mediaCommand", data)
    }

    override fun onNativeTrackAdvanced(queueIndex: Int, trackSeq: Int) {
        MainActivity.ensureWebViewAwakeForPlayback()
        notifyListeners(
            "trackAutoAdvanced",
            JSObject()
                .put("queueIndex", queueIndex)
                .put("trackSeq", trackSeq),
        )
    }

    override fun onPlaybackRecoveryNeeded(
        reason: String,
        positionMs: Long,
        errorCode: String,
        message: String,
        trackSeq: Int,
    ) {
        MainActivity.ensureWebViewAwakeForPlayback()
        notifyListeners(
            "playbackRecovery",
            JSObject()
                .put("reason", reason)
                .put("positionMs", positionMs)
                .put("errorCode", errorCode)
                .put("message", message)
                .put("trackSeq", trackSeq),
        )
    }

    override fun onLoudnessStats(
        measuredLufs: Double,
        targetLufs: Double,
        appliedGainDb: Double,
        integratedLufs: Double,
        levelingEnabled: Boolean,
    ) {
        notifyListeners(
            "loudnessStats",
            JSObject()
                .put("measuredLufs", measuredLufs)
                .put("targetLufs", targetLufs)
                .put("appliedGainDb", appliedGainDb)
                .put("integratedLufs", integratedLufs)
                .put("levelingEnabled", levelingEnabled),
        )
    }

    override fun onOutputDeviceChanged(
        kind: String,
        deviceName: String,
        nativeType: Int,
        vendorId: Int,
        productId: Int,
    ) {
        notifyListeners(
            "outputDeviceChanged",
            JSObject()
                .put("kind", kind)
                .put("deviceName", deviceName)
                .put("nativeType", nativeType)
                .put("vendorId", vendorId)
                .put("productId", productId)
                .put("sampleRate", 0)
                .put("isAuto", true)
                .put("fellBackToDefault", kind == "speaker"),
        )
    }

    override fun onSleepTimerEnded(mode: String) {
        MainActivity.ensureWebViewAwakeForPlayback()
        notifyListeners("sleepTimerEnded", JSObject().put("mode", mode))
    }

    override fun onAudioSpec(
        codec: String,
        sampleRate: Int,
        bitDepth: Int,
        bitrateKbps: Int,
        channels: Int,
        outputSampleRate: Int,
        trackSeq: Int,
        outputBitDepth: Int,
        outputIsFloat: Boolean,
        isDolbyAtmos: Boolean,
    ) {
        notifyListeners(
            "audioSpec",
            JSObject()
                .put("codec", codec)
                .put("sampleRate", sampleRate)
                .put("bitDepth", bitDepth)
                .put("bitrateKbps", bitrateKbps)
                .put("channels", channels)
                .put("outputSampleRate", outputSampleRate)
                .put("trackSeq", trackSeq)
                .put("outputBitDepth", outputBitDepth)
                .put("outputIsFloat", outputIsFloat)
                .put("isDolbyAtmos", isDolbyAtmos),
        )
    }
}
