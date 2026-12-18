package com.xhd2005.puretone.player

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.hardware.usb.UsbManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.TrafficStats
import android.net.wifi.WifiManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.media3.common.Metadata
import androidx.media3.extractor.metadata.icy.IcyInfo
import org.json.JSONObject
import java.util.Locale
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.LruCache
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.HeartRating
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Rating
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheEvictor
import androidx.media3.datasource.cache.CacheSpan
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.util.TreeSet
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.mp3.Mp3Extractor
import okhttp3.ConnectionPool
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaNotification
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.xhd2005.puretone.BuildConfig
import com.xhd2005.puretone.MainActivity
import com.xhd2005.puretone.R
import com.xhd2005.puretone.overlay.DesktopLyricsOverlayManager
import com.xhd2005.puretone.plugins.LocalAudioTagParser
import com.xhd2005.puretone.plugins.Mp4AudioProbe
import com.xhd2005.puretone.player.usb.SwitchingAudioSink
import com.xhd2005.puretone.player.format.WavPackExtractor
import com.xhd2005.puretone.player.format.WavPackNative
import com.xhd2005.puretone.player.usb.UsbAudioManager
import com.xhd2005.puretone.player.usb.UsbAudioSink
import com.xhd2005.puretone.widget.PureToneWidgetProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

data class TrackMetadataPayload(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String?,
    val durationMs: Long,
    val replayGainTrackDb: Double? = null,
    val replayGainAlbumDb: Double? = null,
    val replayGainTrackPeak: Double? = null,
    val replayGainAlbumPeak: Double? = null,
    val encoder: String = "",
)

data class QueuedTrackEntry(
    val mediaId: String,
    val queueIndex: Int,
    val url: String,
    val headers: Map<String, String>,
    val metadata: TrackMetadataPayload,
    val cacheKey: String?,
    val variantId: String = "",
    val audioTrackIndex: Int = -1,
    val resolvedAtMs: Long = System.currentTimeMillis(),
    val songId: String = "",
    val hash: String = "",
    val albumId: String = "",
    val mixSongId: Long = 0L,
    /** CUE virtual-track clipping window in the source file; -1 = whole file. */
    val cueStartMs: Long = -1L,
    val cueEndMs: Long = -1L,
)

data class NativeLyricWord(
    val startMs: Long,
    val endMs: Long,
    val text: String,
)

data class NativeLyricLine(
    val startMs: Long,
    val text: String,
    val translation: String = "",
    val endMs: Long = 0L,
    val phonetic: String = "",
    val words: List<NativeLyricWord> = emptyList(),
)

data class DesktopLyricsSnapshot(
    val title: String,
    val artist: String,
    val isPlaying: Boolean,
    val accentColor: Int,
    val lyricCurrent: String,
    val lyricNext: String,
    val lyricTranslation: String = "",
)

interface DesktopLyricsStateListener {
    fun onDesktopLyricsStateChanged(snapshot: DesktopLyricsSnapshot)
}

interface PlayerBridgeListener {
    fun onTimeUpdate(currentTimeMs: Long, durationMs: Long, isPlaying: Boolean, trackSeq: Int)
    fun onStateChange(isPlaying: Boolean, isBuffering: Boolean, ended: Boolean, trackSeq: Int)
    fun onError(code: String, message: String, trackSeq: Int)
    fun onMediaCommand(command: String, positionMs: Long?)
    fun onNativeTrackAdvanced(queueIndex: Int, trackSeq: Int)
    fun onPlaybackRecoveryNeeded(
        reason: String,
        positionMs: Long,
        errorCode: String,
        message: String,
        trackSeq: Int,
    )
    fun onLoudnessStats(
        measuredLufs: Double,
        targetLufs: Double,
        appliedGainDb: Double,
        integratedLufs: Double,
        levelingEnabled: Boolean,
    )
    fun onSleepTimerEnded(mode: String) {}
    /** v1.0.1 per-output：輸出裝置切換（kind/name/nativeType/VID/PID）。 */
    fun onOutputDeviceChanged(
        kind: String,
        deviceName: String,
        nativeType: Int,
        vendorId: Int,
        productId: Int,
    ) {}
    /** Spectrum bars data (32 bands 0–255 + energy 0–1), only while enabled. */
    fun onSpectrumUpdate(bands: IntArray, energy: Float) {}
    fun onAudioSpec(
        codec: String,
        sampleRate: Int,
        bitDepth: Int,
        bitrateKbps: Int,
        channels: Int,
        outputSampleRate: Int,
        trackSeq: Int,
        outputBitDepth: Int = 0,
        outputIsFloat: Boolean = false,
        isDolbyAtmos: Boolean = false,
    ) {}
}

@OptIn(UnstableApi::class)
private class PureToneMediaNotificationProvider(
    private val context: Context,
    private val accentColorProvider: () -> Int,
    private val titleProvider: () -> String,
) : MediaNotification.Provider {

    private val delegate = DefaultMediaNotificationProvider.Builder(context)
        .setChannelId(EchoPlaybackService.MEDIA_CHANNEL_ID)
        .setChannelName(R.string.app_name)
        .build()
        .apply {
            setSmallIcon(R.drawable.ic_stat_puretone)
        }

    private fun canPostPromotedOngoing(): Boolean {
        if (Build.VERSION.SDK_INT < 36) return false
        return try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
            val method = nm.javaClass.getMethod("canPostPromotedNotifications")
            (method.invoke(nm) as? Boolean) == true
        } catch (_: Exception) {
            false
        }
    }

    override fun createNotification(
        mediaSession: MediaSession,
        customLayout: ImmutableList<CommandButton>,
        actionFactory: MediaNotification.ActionFactory,
        onNotificationChangedCallback: MediaNotification.Provider.Callback,
    ): MediaNotification {
        val mediaNotification = delegate.createNotification(
            mediaSession,
            customLayout,
            actionFactory,
            onNotificationChangedCallback,
        )
        val n = mediaNotification.notification
        n.color = accentColorProvider()
        n.visibility = Notification.VISIBILITY_PUBLIC
        n.category = Notification.CATEGORY_TRANSPORT

        // Restore Android 16+ native system Dynamic Island / Live Capsule promotion
        // (HyperOS Super Island, OriginOS Atomic Island, ColorOS Fluid Cloud, One UI Now Bar)
        // with strictly mutually-exclusive EXTRA_COLORIZED flag while preserving HeartRating!
        if (EchoPlaybackService.shouldUsePromotedLiveUpdate(Build.VERSION.SDK_INT, canPostPromotedOngoing())) {
            n.flags = n.flags or Notification.FLAG_ONGOING_EVENT
            n.extras.putBoolean(Notification.EXTRA_COLORIZED, false)
            n.extras.putBoolean("android.requestPromotedOngoing", true)
            val shortTitle = EchoPlaybackService.formatShortCriticalTitle(titleProvider())
            if (shortTitle.isNotEmpty()) {
                n.extras.putCharSequence("android.shortCriticalText", shortTitle)
            }
        } else {
            n.extras.putBoolean(Notification.EXTRA_COLORIZED, true)
            n.extras.remove("android.requestPromotedOngoing")
        }
        return mediaNotification
    }

    override fun handleCustomCommand(session: MediaSession, action: String, extras: Bundle): Boolean {
        return delegate.handleCustomCommand(session, action, extras)
    }
}

@OptIn(UnstableApi::class)
private class DynamicLruCacheEvictor(initialMaxBytes: Long) : CacheEvictor {
    private val leastRecentlyUsed = TreeSet<CacheSpan> { lhs, rhs ->
        val d = lhs.lastTouchTimestamp - rhs.lastTouchTimestamp
        if (d == 0L) lhs.compareTo(rhs) else if (d < 0L) -1 else 1
    }

    @Volatile
    private var maxBytes: Long = initialMaxBytes.coerceAtLeast(0L)
    private var currentSize: Long = 0L

    override fun requiresCacheSpanTouches(): Boolean = true

    override fun onCacheInitialized() = Unit

    @Synchronized
    override fun onStartFile(cache: Cache, key: String, position: Long, length: Long) {
        if (length != C.LENGTH_UNSET.toLong()) {
            evictCache(cache, length)
        }
    }

    @Synchronized
    override fun onSpanAdded(cache: Cache, span: CacheSpan) {
        leastRecentlyUsed.add(span)
        currentSize += span.length
        evictCache(cache, 0L)
    }

    @Synchronized
    override fun onSpanRemoved(cache: Cache, span: CacheSpan) {
        leastRecentlyUsed.remove(span)
        currentSize = (currentSize - span.length).coerceAtLeast(0L)
    }

    @Synchronized
    override fun onSpanTouched(cache: Cache, oldSpan: CacheSpan, newSpan: CacheSpan) {
        onSpanRemoved(cache, oldSpan)
        onSpanAdded(cache, newSpan)
    }

    @Synchronized
    fun setMaxBytes(newMaxBytes: Long, cache: Cache?) {
        maxBytes = newMaxBytes.coerceAtLeast(0L)
        if (cache != null) {
            evictCache(cache, 0L)
        }
    }

    private fun evictCache(cache: Cache, requiredSpace: Long) {
        val limit = maxBytes
        // limit == 0L represents Unlimited cache mode
        if (limit <= 0L) return
        while (currentSize + requiredSpace > limit && leastRecentlyUsed.isNotEmpty()) {
            val oldest = leastRecentlyUsed.first()
            try {
                cache.removeSpan(oldest)
            } catch (_: Exception) {
                leastRecentlyUsed.remove(oldest)
                currentSize = (currentSize - oldest.length).coerceAtLeast(0L)
            }
        }
    }
}

@OptIn(UnstableApi::class)
private class PerItemHeaderDataSource(
    private val delegate: DataSource,
    private val headerLookup: (cacheKey: String?, uri: String?) -> Map<String, String>,
) : DataSource {
    override fun addTransferListener(transferListener: TransferListener) {
        delegate.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val merged = EchoPlaybackService.resolveRequestHeaders(
            existingHeaders = dataSpec.httpRequestHeaders,
            itemHeaders = headerLookup(dataSpec.key, dataSpec.uri.toString()),
        )
        val updated = dataSpec.buildUpon()
            .setHttpRequestHeaders(merged)
            .build()
        return delegate.open(updated)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        // v2.7 network chunk size (32/64/256 KB) caps each upstream read.
        val cap = EchoPlaybackService.v27ChunkBytes
        return delegate.read(buffer, offset, if (cap > 0) minOf(length, cap) else length)
    }

    override fun getUri(): Uri? = delegate.uri

    override fun getResponseHeaders(): Map<String, List<String>> = delegate.responseHeaders

    override fun close() = delegate.close()
}

/**
 * Routes local device URIs (`content://`, `file://`) directly through Media3's `DefaultDataSource`
 * (bypassing `OkHttpDataSource` and `SimpleCache` so local files play at 0ms offline without
 * duplicating bytes on disk), while remote `http(s)://` streams keep the full cache + per-item
 * header pipeline untouched.
 */
@OptIn(UnstableApi::class)
private class SchemeRoutingDataSource(
    private val localFactory: () -> DataSource,
    private val lanFactory: () -> DataSource,
    private val remoteFactory: () -> DataSource,
    private val smbFactory: () -> DataSource = { SmbDataSource() },
    private val ftpFactory: () -> DataSource = { FtpDataSource() },
) : DataSource {
    private val transferListeners = ArrayList<TransferListener>()
    private var activeDelegate: DataSource? = null
    private var localSource: DataSource? = null
    private var lanSource: DataSource? = null
    private var remoteSource: DataSource? = null
    private var smbSource: DataSource? = null
    private var ftpSource: DataSource? = null

    override fun addTransferListener(transferListener: TransferListener) {
        transferListeners.add(transferListener)
        localSource?.addTransferListener(transferListener)
        lanSource?.addTransferListener(transferListener)
        remoteSource?.addTransferListener(transferListener)
        smbSource?.addTransferListener(transferListener)
        ftpSource?.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val scheme = dataSpec.uri.scheme?.lowercase().orEmpty()
        val delegate = if (scheme == "smb") {
            // v2.8 SMB 來源（使用者主動設定/點選才連線）。
            smbSource ?: smbFactory().also { src ->
                transferListeners.forEach { src.addTransferListener(it) }
                smbSource = src
            }
        } else if (scheme == "ftp" || scheme == "ftps") {
            ftpSource ?: ftpFactory().also { src ->
                transferListeners.forEach { src.addTransferListener(it) }
                ftpSource = src
            }
        } else if (EchoPlaybackService.isLocalAudioUri(dataSpec.uri.toString())) {
            localSource ?: localFactory().also { src ->
                transferListeners.forEach { src.addTransferListener(it) }
                localSource = src
            }
        } else if (LanStreamDataSource.isLanNasStreamUri(dataSpec.uri)) {
            lanSource ?: lanFactory().also { src ->
                transferListeners.forEach { src.addTransferListener(it) }
                lanSource = src
            }
        } else {
            remoteSource ?: remoteFactory().also { src ->
                transferListeners.forEach { src.addTransferListener(it) }
                remoteSource = src
            }
        }
        activeDelegate = delegate
        return delegate.open(dataSpec)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        return activeDelegate?.read(buffer, offset, length) ?: C.RESULT_END_OF_INPUT
    }

    override fun getUri(): Uri? = activeDelegate?.uri

    override fun getResponseHeaders(): Map<String, List<String>> =
        activeDelegate?.responseHeaders ?: emptyMap()

    override fun close() {
        try {
            activeDelegate?.close()
        } finally {
            activeDelegate = null
        }
    }
}

@OptIn(UnstableApi::class)
private class ResilientAudioLoadErrorPolicy : DefaultLoadErrorHandlingPolicy(5) {
    override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val ex = loadErrorInfo.exception
        if (ex is HttpDataSource.InvalidResponseCodeException) {
            // Do not waste seconds retrying expired/forbidden CDN or PC NAS URLs (401/403/404/410/503) —
            // fail fast so onPlayerError triggers immediate fresh-URL recovery or clean user notice.
            if (ex.responseCode in setOf(401, 403, 404, 410, 416, 451, 503)) {
                return C.TIME_UNSET
            }
        }
        if (loadErrorInfo.errorCount > 5) return C.TIME_UNSET
        return (loadErrorInfo.errorCount * 600L).coerceAtMost(3000L)
    }
}

@OptIn(UnstableApi::class)
class EchoPlaybackService : MediaLibraryService() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectionPool(ConnectionPool(4, 30, TimeUnit.SECONDS))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    private inner class PlaybackDeck(
        val deckIndex: Int,
        val slotName: String,
        val dsp: PureToneDspAudioProcessor,
        val sink: HiResDspAudioSink,
        val switchingSink: SwitchingAudioSink?,
        val player: ExoPlayer,
        val sessionForwardingPlayer: ForwardingPlayer,
    ) {
        var currentEntry: QueuedTrackEntry? = null
        var trackKey: String = ""
        var profile: TrackAcousticProfile? = null
    }

    // Thread-safe per-track HTTP header registry (keyed by "ck:<cacheKey>" and "uri:<url>") so
    // pre-buffering Track B (e.g. Bilibili Referer) NEVER collides with playing Track A (e.g. KuGou).
    private val itemHeadersByKey = ConcurrentHashMap<String, Map<String, String>>()
    private lateinit var decks: Array<PlaybackDeck>
    private var activeDeckIndex: Int = 0
    private var fadingOutDeckIndex: Int = -1
    private val activeDeck: PlaybackDeck get() = decks[activeDeckIndex]
    private val standbyDeck: PlaybackDeck get() = decks[1 - activeDeckIndex]
    private val exoPlayer: ExoPlayer get() = activeDeck.player
    private val dspAudioProcessor: PureToneDspAudioProcessor get() = activeDeck.dsp
    private fun isPlayerReady(): Boolean = ::decks.isInitialized

    private var mediaSession: MediaLibrarySession? = null
    private var colorOsLyricsPublisher: ColorOsLyricsPublisher? = null
    private var externalLyricsBridge: ExternalLyricsBridge? = null
    private var audioCacheDataSourceFactory: CacheDataSource.Factory? = null
    private var transitionWakeLock: PowerManager.WakeLock? = null
    private var playbackWakeLock: PowerManager.WakeLock? = null
    private var playbackWifiLock: WifiManager.WifiLock? = null
    private var delayedLockReleaseRunnable: Runnable? = null

    // Pure-Kotlin autonomous background fallback state (RAM-only, zero plaintext persistence)
    @Volatile
    private var nativeSession: NativeKugouSession = NativeKugouSession()
    private val nativeQueueCatalog = mutableListOf<NativeCatalogTrack>()
    private var nativeQueueCursor: Int = -1
    private val nativeFavoritesCatalog = mutableListOf<NativeCatalogTrack>()
    private val nativeLocalCatalog = mutableListOf<NativeCatalogTrack>()
    private val nativeAppendedFmTracks = mutableListOf<NativeCatalogTrack>()
    private var pendingStandbyEntry: QueuedTrackEntry? = null
    private var standbyPreparedMediaId: String = ""
    private var upcomingRefreshRequestedForSeq: Int = -1
    private var upcomingPrecacheJob: Job? = null
    private var nativeAutonomousJob: Job? = null
    private var proactiveLookaheadJob: Job? = null
    private var proactiveLookaheadForSeq: Int = -1
    private var eofAutonomousRunnable: Runnable? = null
    private var consecutiveNativeSkips: Int = 0
    // Playback policy synced from JS settings (persisted so background
    // autonomous recovery respects it before the WebView hydrates).
    // Defaults: auto-skip confirmed-unplayable ON, local offline mode ON.
    @Volatile
    private var autoSkipUnplayableEnabled: Boolean = true
    @Volatile
    private var localOfflineModeEnabled: Boolean = true
    private var nativeNetworkRetryAttempts: Int = 0
    @Volatile
    private var isScreenOn: Boolean = true
    @Volatile
    private var isAppInForeground: Boolean = true
    private var timeTickerScheduled: Boolean = false
    @Volatile
    private var spectrumTapEnabled: Boolean = false
    private var spectrumEmitterScheduled: Boolean = false

    private data class CachedArtwork(
        val bytes: ByteArray,
        val bitmap: Bitmap?,
        val accentColor: Int,
    )

    // 16-entry RAM cache so upcoming tracks already have decoded artwork bytes at track-switch time
    private val artworkMemoryCache = LruCache<String, CachedArtwork>(16)
    private val artworkInFlight = ConcurrentHashMap.newKeySet<String>()
    private var lastTrackChangedAt: Long = 0L

    // Service-level single AudioFocus coordinator so Deck B never steals focus from Deck A mid-crossfade.
    private var audioManager: AudioManager? = null
    private var activeFocusRequest: AudioFocusRequest? = null
    private var hasAudioFocus: Boolean = false
    private var pausedByTransientFocusLoss: Boolean = false
    private var focusDuckFactor: Float = 1.0f

    data class AudioSpecSnapshot(
        val codec: String,
        val sampleRate: Int,
        val bitDepth: Int,
        val bitrateKbps: Int,
        val channels: Int,
        val outputSampleRate: Int,
        val trackSeq: Int,
        // Actual AudioTrack output container: float = 32, 16-bit = 16,
        // 0 = not configured yet / unknown. Distinct from bitDepth, which
        // is the file's depth: a 16-bit file in a float container is not
        // high-resolution, and a 24-bit file crushed to 16-bit output on a
        // device without float AudioTrack must say so.
        val outputBitDepth: Int = 0,
        val outputIsFloat: Boolean = false,
        // E-AC-3 JOC evidence from the stream mime (audio/eac3-joc).
        // Plain E-AC-3 stays false: it is surround, not Atmos.
        val isDolbyAtmos: Boolean = false,
    )

    @Volatile
    private var latestAudioSpec: AudioSpecSnapshot? = null

    fun getLatestAudioSpec(): AudioSpecSnapshot? = latestAudioSpec

    private fun mapFormatToCodec(format: Format): String {
        val mime = (format.sampleMimeType ?: format.containerMimeType ?: "").lowercase()
        val codecs = (format.codecs ?: "").lowercase()
        return when {
            mime == MimeTypes.AUDIO_FLAC || codecs.contains("flac") -> "FLAC"
            mime == MimeTypes.AUDIO_ALAC || codecs.contains("alac") -> "ALAC"
            mime == MimeTypes.AUDIO_MPEG || mime == MimeTypes.AUDIO_MPEG_L2 || codecs.contains("mp3") -> "MP3"
            mime == MimeTypes.AUDIO_AAC || codecs.contains("mp4a") -> "AAC"
            mime == MimeTypes.AUDIO_OPUS || codecs.contains("opus") -> "OPUS"
            mime == MimeTypes.AUDIO_VORBIS || mime == MimeTypes.AUDIO_OGG || codecs.contains("vorbis") -> "OGG"
            // Atmos: Media3 reports the JOC stream mime explicitly. This
            // must win over the plain E-AC-3 branch below (v2.5: the label
            // reached the UI as EAC3-JOC but no Atmos badge followed).
            mime == "audio/eac3-joc" || codecs.contains("ec-3-joc") -> "EAC3-JOC"
            mime == MimeTypes.AUDIO_E_AC3 || codecs.contains("ec-3") -> "EAC3"
            mime == MimeTypes.AUDIO_AC3 || codecs.contains("ac-3") -> "AC3"
            mime == MimeTypes.AUDIO_RAW || mime == MimeTypes.AUDIO_WAV -> {
                val activeUrl = decks[activeDeckIndex].currentEntry?.url ?: ""
                when {
                    activeUrl.endsWith(".dsf", ignoreCase = true) ||
                        activeUrl.endsWith(".dff", ignoreCase = true) -> "DSD"
                    activeUrl.endsWith(".aiff", ignoreCase = true) ||
                        activeUrl.endsWith(".aif", ignoreCase = true) -> "AIFF"
                    activeUrl.endsWith(".wav", ignoreCase = true) -> "WAV"
                    else -> "PCM"
                }
            }
            mime.startsWith("audio/") -> mime.removePrefix("audio/").uppercase()
            else -> ""
        }
    }

    private fun mapPcmEncodingToBitDepth(pcmEncoding: Int): Int {
        return when (pcmEncoding) {
            C.ENCODING_PCM_24BIT, C.ENCODING_PCM_24BIT_BIG_ENDIAN -> 24
            C.ENCODING_PCM_32BIT, C.ENCODING_PCM_32BIT_BIG_ENDIAN, C.ENCODING_PCM_FLOAT -> 32
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_16BIT_BIG_ENDIAN -> 16
            C.ENCODING_PCM_8BIT -> 8
            // Unknown is reported as unknown. The old fallback hardcoded
            // 16 for ALAC/FLAC/WAV, which is exactly how a 24-bit ALAC
            // file showed "16-bit" in the panel: the MP4 extractor leaves
            // pcmEncoding unset for ALAC, so every ALAC track hit it.
            else -> 0
        }
    }

    // True file spec for local ALAC tracks, probed from the moov 'alac'
    // cookie (the extractor Format carries neither bit depth nor, above
    // 65 535 Hz, a trustworthy sample rate). Keyed by track URL.
    private val alacProbeCache = ConcurrentHashMap<String, Mp4AudioProbe>()
    private val alacProbeInFlight = ConcurrentHashMap.newKeySet<String>()

    private fun isLocalTrackUrl(url: String): Boolean =
        url.startsWith("content://") || url.startsWith("file://") ||
            (url.startsWith("/") && !url.startsWith("//"))

    /**
     * Returns the cached ALAC probe for [url], kicking off an async probe
     * (and a spec re-emit) on first sight. Local files only — a remote
     * stream must never trigger extra fetches for telemetry.
     */
    private fun alacProbeForUrl(url: String, player: ExoPlayer): Mp4AudioProbe? {
        alacProbeCache[url]?.let { return it }
        if (!alacProbeInFlight.add(url)) return null
        val seqAtStart = currentTrackSeq
        serviceScope.launch {
            val probe = runCatching { probeLocalMp4(url) }.getOrNull()
            alacProbeInFlight.remove(url)
            if (probe != null && (probe.bitDepth > 0 || probe.sampleRate > 0)) {
                alacProbeCache[url] = probe
                mainHandler.post {
                    // Only re-emit if this track is still the active one.
                    if (currentTrackSeq == seqAtStart &&
                        decks.getOrNull(activeDeckIndex)?.currentEntry?.url == url
                    ) {
                        emitActiveAudioSpecFromPlayer(player)
                    }
                }
            }
        }
        return null
    }

    /** Random-access moov probe of a local content:// or file track. */
    private fun probeLocalMp4(url: String): Mp4AudioProbe {
        val uri = Uri.parse(url)
        val pfd = when (uri.scheme?.lowercase()) {
            "content" -> contentResolver.openFileDescriptor(uri, "r")
            "file" -> uri.path?.let { path ->
                runCatching {
                    android.os.ParcelFileDescriptor.open(
                        File(path),
                        android.os.ParcelFileDescriptor.MODE_READ_ONLY,
                    )
                }.getOrNull()
            }
            else -> runCatching {
                android.os.ParcelFileDescriptor.open(
                    File(url),
                    android.os.ParcelFileDescriptor.MODE_READ_ONLY,
                )
            }.getOrNull()
        } ?: return Mp4AudioProbe()
        return pfd.use {
            FileInputStream(it.fileDescriptor).use { fis ->
                val channel = fis.channel
                val fileSize = runCatching { channel.size() }.getOrDefault(0L)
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
    }

    private fun emitActiveAudioSpecFromPlayer(player: ExoPlayer) {
        try {
            var chosen: Format? = null
            for (group in player.currentTracks.groups) {
                if (group.type == C.TRACK_TYPE_AUDIO && group.isSelected) {
                    for (i in 0 until group.length) {
                        if (group.isTrackSelected(i)) {
                            chosen = group.getTrackFormat(i)
                            break
                        }
                    }
                    if (chosen != null) break
                }
            }
            val fmt = chosen ?: player.audioFormat ?: return
            val codec = mapFormatToCodec(fmt)
            if (codec.isBlank()) return
            var sampleRate = if (fmt.sampleRate != Format.NO_VALUE && fmt.sampleRate > 0) fmt.sampleRate else 0
            val channels = if (fmt.channelCount != Format.NO_VALUE && fmt.channelCount > 0) fmt.channelCount else 2
            val rawBr = when {
                fmt.bitrate != Format.NO_VALUE && fmt.bitrate > 0 -> fmt.bitrate
                fmt.averageBitrate != Format.NO_VALUE && fmt.averageBitrate > 0 -> fmt.averageBitrate
                else -> 0
            }
            val bitrateKbps = if (rawBr > 0) (rawBr + 500) / 1000 else 0
            var bitDepth = mapPcmEncodingToBitDepth(fmt.pcmEncoding)
            if (codec == "ALAC") {
                // The panel spec must be the file's true spec: extractor
                // pcmEncoding is unset for ALAC and the FFmpeg renderer
                // outputs float/16-bit only (no 24-bit mode exists in the
                // Jellyfin build), so neither says "24-bit". The 'alac'
                // cookie does. Probe local files only. The float output
                // itself carries the 24-bit values exactly (see
                // HiResDspAudioSink); outputBitDepth reports it separately.
                val url = decks.getOrNull(activeDeckIndex)?.currentEntry?.url.orEmpty()
                if (url.isNotEmpty() && isLocalTrackUrl(url)) {
                    val probe = alacProbeForUrl(url, player)
                    if (probe != null) {
                        if (probe.bitDepth > 0) bitDepth = probe.bitDepth
                        if (probe.sampleRate > 0) sampleRate = probe.sampleRate
                    }
                }
            }
            val sinkOutputEncoding = decks.getOrNull(activeDeckIndex)?.sink
                ?.takeIf { sink ->
                    sink.outputEncoding != C.ENCODING_INVALID &&
                        (sampleRate == 0 || sink.outputSampleRate == sampleRate)
                }
                ?.outputEncoding ?: C.ENCODING_INVALID
            val snap = AudioSpecSnapshot(
                codec = codec,
                sampleRate = sampleRate,
                bitDepth = bitDepth,
                bitrateKbps = bitrateKbps,
                channels = channels,
                outputSampleRate = sampleRate,
                trackSeq = currentTrackSeq,
                outputBitDepth = HiResDspAudioSink
                    .outputBitDepthForEncoding(sinkOutputEncoding),
                outputIsFloat = sinkOutputEncoding == C.ENCODING_PCM_FLOAT,
                isDolbyAtmos = codec == "EAC3-JOC",
            )
            if (snap == latestAudioSpec) return
            latestAudioSpec = snap
            bridgeListener?.onAudioSpec(
                codec = snap.codec,
                sampleRate = snap.sampleRate,
                bitDepth = snap.bitDepth,
                bitrateKbps = snap.bitrateKbps,
                channels = snap.channels,
                outputSampleRate = snap.outputSampleRate,
                trackSeq = snap.trackSeq,
                outputBitDepth = snap.outputBitDepth,
                outputIsFloat = snap.outputIsFloat,
                isDolbyAtmos = snap.isDolbyAtmos,
            )
        } catch (_: Exception) {
            // non-fatal telemetry
        }
    }

    private fun effectiveIsPlaying(): Boolean {
        if (!isPlayerReady()) return false
        return computeEffectiveIsPlaying(
            isPlaying = exoPlayer.isPlaying,
            playWhenReady = exoPlayer.playWhenReady,
            playbackState = exoPlayer.playbackState,
            playbackSuppressionReason = exoPlayer.playbackSuppressionReason,
        )
    }

    private fun isCurrentlyActive(): Boolean {
        return try {
            isPlayerReady() && (
                exoPlayer.isPlaying ||
                    (exoPlayer.playWhenReady &&
                        exoPlayer.playbackState != Player.STATE_ENDED &&
                        exoPlayer.playbackState != Player.STATE_IDLE) ||
                    isBackgroundTransitionActive()
                )
        } catch (_: Exception) {
            false
        }
    }

    private var currentTrackSeq: Int = 0
    private var currentMetadata: TrackMetadataPayload? = null
    private var currentArtworkBytes: ByteArray? = null
    private var currentArtworkBitmap: Bitmap? = null
    private var currentAccentColor: Int = DEFAULT_NOTIFICATION_ACCENT
    private var currentLiveLyric: String = ""
    private var lastLiveLyricUpdatedAt: Long = 0L
    @Volatile
    private var lockScreenLyricsEnabled: Boolean = false
    // v2.6 lyric display split: car/Bluetooth metadata, notification subtitle,
    // and status-bar bridge mode are independent. Legacy lock-screen toggle
    // maps to car + notification for backward compatibility.
    @Volatile private var carBluetoothLyricsEnabled: Boolean = false
    @Volatile private var notificationLyricsEnabled: Boolean = false
    @Volatile private var statusBarLyricMode: String = "auto"
    private var desktopLyricCurrent: String = ""
    private var desktopLyricNext: String = ""
    private var desktopLyricTranslation: String = ""
    private var desktopLyricTimeline: List<NativeLyricLine> = emptyList()
    private var desktopLyricOffsetMs: Long = 0L
    private var desktopLyricShowTranslation: Boolean = true
    private var isCurrentFavorite: Boolean = false
    private var currentPlayMode: String = "sequence"
    private var targetVolume: Float = 1.0f
    private var activeDeckRawVol: Float = 1.0f
    private var fadingDeckRawVol: Float = 0.0f
    private var currentBaseSpeed: Float = 1.0f
    private var pendingNativeSeekTargetMs: Long = -1L
    private var pendingNativeSeekUntilMs: Long = 0L
    private var seekFallbackJob: Job? = null
    private var seekFallbackFile: File? = null
    private var pendingFallbackSeekMs: Long = -1L

    // EchoMusic Dual-Deck Transition & BS.1770 LUFS Settings
    private var transitionMode: String = "rhythm"
    private var transitionDurationMs: Long = 4500L
    private var transitionBeatSync: Boolean = false
    // v1.0.1 crossfade 細則（與 JS crossfadePolicy 同一套規則）
    @Volatile private var crossfadeAutoEnabled: Boolean = true
    @Volatile private var crossfadeAutoDurationMs: Long = 4500L
    @Volatile private var crossfadeManualEnabled: Boolean = true
    @Volatile private var crossfadeManualDurationMs: Long = 1700L
    @Volatile private var gaplessEnabled: Boolean = false
    private var lastEmittedOutputDeviceKey: String = ""
    private var playbackFadeInEnabled: Boolean = true
    private var playbackFadeInMs: Long = 1000L
    private var transitionFadeMs: Long = 1500L
    private var volumeLevelingEnabled: Boolean = false
    private var volumeTargetLufs: Double = PureToneDspAudioProcessor.DEFAULT_TARGET_LUFS
    private var outputGainDb: Double = 2.5
    private var eqPresetName: String = "flat"
    private var customEqBands: DoubleArray? = null
    private var spatialEffectId: String = ""
    private var spatialEffectBytes: ByteArray? = null
    private var spatialWetMix: Double = 0.85

    // ---- v2.6 audio chain state (applied to both decks) ----
    @Volatile private var parametricEqPreset: ParametricEqPreset = ParametricEqPreset()
    @Volatile private var eqModeParametric: Boolean = false
    @Volatile private var compressorConfig: CompressorConfig = CompressorConfig()
    @Volatile private var reverbPresetId: String = ""
    @Volatile private var reverbWetMix: Double = 0.35
    @Volatile private var pitchRatio: Double = 1.0
    @Volatile private var ditherEnabled: Boolean = false
    @Volatile private var outputMode: String = "auto"
    @Volatile private var reverseEnabled: Boolean = false
    private val usbAudioManager: UsbAudioManager by lazy {
        UsbAudioManager(applicationContext)
    }
    private var usbWatchdogRunnable: Runnable? = null
    private var usbWasStreaming: Boolean = false
    private var usbRecoveryInProgress: Boolean = false
    private var usbDetachReceiver: BroadcastReceiver? = null

    // ---- v2.7 state ----
    @Volatile private var v27Config: V27Config = V27Config()

    // ---- v2.8 state（階段二：投放/DoP/HiRes Direct，皆使用者主動開啟）----
    @Volatile private var v28Config: V28Config = V28Config()
    private val processedStreamServer by lazy { ProcessedAudioStreamServer(applicationContext) }
    private val chromecastController by lazy { ChromecastController(applicationContext) }
    @Volatile private var upnpRendererServer: UpnpRendererServer? = null
    @Volatile private var v28CastDlna: DlnaController? = null
    @Volatile private var v28RendererVolumePercent: Int = 70
    @Volatile private var icyTitle: String = ""
    private var ttsEngine: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var ttsDuckRestoreVolume: Float? = null
    private var homeKeyReceiver: BroadcastReceiver? = null
    private var lastRxBytes: Long = -1L
    private var lastRxAtMs: Long = 0L
    private var lastDownloadRateMbps: Double = 0.0

    // Cloud Track Variant Hot-Swap & Multi-Track MKV Audio Selection State
    private var variantOriginalEntry: QueuedTrackEntry? = null
    private var activeVariantId: String = ""
    private var activeVariantTrackSeq: Int = -1
    private var activeVariantUrl: String = ""
    private var desiredVariantAudioTrackIndex: Int = -1

    private var fadeRunnable: Runnable? = null
    private var retryRunnable: Runnable? = null
    private var recoveryFallbackRunnable: Runnable? = null
    private var sleepTimerRunnable: Runnable? = null
    @Volatile private var sleepTimerMode: String = "off"
    @Volatile private var sleepDeadlineElapsedMs: Long = 0L
    private var retriedCurrentError: Boolean = false
    private var isolatedUpcomingForSeq: Int = -1
    private var recoveredPrematureEofForSeq: Int = -1
    private var checkedShortTrialForSeq: Int = -1
    private var isCurrentLoadRecovery: Boolean = false
    private var lastPlayingPositionMs: Long = 0L
    private var lastKnownStreamDurationMs: Long = 0L
    private var originalCatalogDurationMs: Long = 0L
    private var isExplicitLoading: Boolean = false

    private val loudnessStore by lazy { TrackLoudnessStore.getInstance(applicationContext) }
    private val climaxBackfillAttemptedKeys = ConcurrentHashMap.newKeySet<String>()
    private var lastLoudnessBroadcastAt: Long = 0L
    private var lastLoudnessSaveAt: Long = 0L

    // Mirrors ExoPlayer's active queue head & lookahead items so both gapless & dual-deck crossfade stay in sync.
    private val queuedTracks = mutableListOf<QueuedTrackEntry>()
    // Recent played track history stack for 0ms lock-screen / Bluetooth / widget previous-track switching.
    private val previousTracksHistory = ArrayDeque<QueuedTrackEntry>()

    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        mainHandler.post {
            when (focusChange) {
                AudioManager.AUDIOFOCUS_LOSS -> {
                    if (v27Config.usb.releaseOnAudioFocusLoss) releaseUsbDriver()
                    hasAudioFocus = false
                    pausedByTransientFocusLoss = false
                    focusDuckFactor = 1.0f
                    PlaybackFlightRecorder.record(applicationContext, "AUDIOFOCUS_LOSS", "Permanent focus loss -> pausing")
                    pauseAllDecksForInterrupt(notifyJs = true)
                }
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                    if (v27Config.usb.releaseOnTransientFocusLoss) releaseUsbDriver()
                    val wasActive = isPlayerReady() && exoPlayer.playWhenReady
                    pausedByTransientFocusLoss = wasActive
                    PlaybackFlightRecorder.record(applicationContext, "AUDIOFOCUS_TRANSIENT", "wasActive=$wasActive")
                    if (wasActive) {
                        pauseAllDecksForInterrupt(notifyJs = true)
                    }
                }
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                    focusDuckFactor = 0.25f
                    applyDeckVolumesWithFocus()
                }
                AudioManager.AUDIOFOCUS_GAIN -> {
                    hasAudioFocus = true
                    focusDuckFactor = 1.0f
                    if (pausedByTransientFocusLoss && isPlayerReady()) {
                        pausedByTransientFocusLoss = false
                        PlaybackFlightRecorder.record(applicationContext, "AUDIOFOCUS_GAIN", "Resuming after transient loss")
                        // Bug 3 Fix: Always re-acquire WakeLock + WifiLock after transient interruption
                        // (phone call / navigation prompt / voice message), otherwise screen-off Doze kills audio!
                        acquireContinuousPlaybackLocks()
                        exoPlayer.play()
                        ensureTimeTickerRunning()
                        applyDeckVolumesWithFocus()
                        bridgeListener?.onStateChange(true, false, false, currentTrackSeq)
                        syncWidgetState()
                    } else {
                        applyDeckVolumesWithFocus()
                    }
                }
            }
        }
    }

    private var audioDeviceCallback: AudioDeviceCallback? = null
    private var audioDeviceCallbackRegisteredAtMs: Long = 0L
    private var audioRouteRecoveryRunnable: Runnable? = null

    private fun requestServiceAudioFocus(forceRefresh: Boolean = false): Boolean {
        val am = audioManager ?: (getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.also { audioManager = it }
            ?: return true
        if (hasAudioFocus && !forceRefresh) {
            if (focusDuckFactor < 0.99f) {
                focusDuckFactor = 1.0f
                applyDeckVolumesWithFocus()
            }
            return true
        }
        if (forceRefresh && hasAudioFocus) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    activeFocusRequest?.let { am.abandonAudioFocusRequest(it) }
                } else {
                    @Suppress("DEPRECATION")
                    am.abandonAudioFocus(audioFocusChangeListener)
                }
            } catch (_: Exception) {
            }
            hasAudioFocus = false
        }
        focusDuckFactor = 1.0f
        val res = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC)
                .build()
            val req = activeFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setAcceptsDelayedFocusGain(false)
                .setWillPauseWhenDucked(false)
                .setOnAudioFocusChangeListener(audioFocusChangeListener)
                .build().also { activeFocusRequest = it }
            am.requestAudioFocus(req)
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(audioFocusChangeListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        }
        hasAudioFocus = res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        applyDeckVolumesWithFocus()
        return hasAudioFocus
    }

    private fun registerExternalAudioRouteMonitor() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val am = audioManager ?: (getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.also { audioManager = it }
            ?: return
        audioDeviceCallbackRegisteredAtMs = System.currentTimeMillis()
        val cb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                if (addedDevices.isNullOrEmpty()) return
                // Ignore the initial enumeration burst fired immediately upon registration.
                if (System.currentTimeMillis() - audioDeviceCallbackRegisteredAtMs < 1_200L) return
                val externalSinks = addedDevices.filter { it.isSink && isExternalMusicOutputDeviceType(it.type) }
                if (externalSinks.isEmpty()) return
                val label = externalSinks.joinToString(",") { d ->
                    val name = d.productName?.toString()?.trim().orEmpty()
                    if (name.isNotEmpty()) "$name(t=${d.type})" else "type=${d.type}"
                }
                scheduleAudioRouteRecovery(label)
                scheduleOutputDeviceChangedEmit()
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                if (removedDevices.isNullOrEmpty()) return
                if (System.currentTimeMillis() - audioDeviceCallbackRegisteredAtMs < 1_200L) return
                val externalSinks = removedDevices.filter { it.isSink && isExternalMusicOutputDeviceType(it.type) }
                if (externalSinks.isEmpty()) return
                // 裝置拔除後路由回到喇叭等裝置，通知 JS 套用對應 per-output 設定檔。
                scheduleOutputDeviceChangedEmit()
            }
        }
        audioDeviceCallback = cb
        try {
            am.registerAudioDeviceCallback(cb, mainHandler)
        } catch (_: Exception) {
            audioDeviceCallback = null
        }
    }

    private fun unregisterExternalAudioRouteMonitor() {
        audioRouteRecoveryRunnable?.let { mainHandler.removeCallbacks(it) }
        audioRouteRecoveryRunnable = null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val cb = audioDeviceCallback ?: return
        audioDeviceCallback = null
        try {
            audioManager?.unregisterAudioDeviceCallback(cb)
        } catch (_: Exception) {
        }
    }

    private fun scheduleAudioRouteRecovery(deviceLabel: String) {
        audioRouteRecoveryRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            audioRouteRecoveryRunnable = null
            recoverAudioRouteForExternalOutput(deviceLabel)
        }
        audioRouteRecoveryRunnable = r
        // Debounce 350ms so Bluetooth A2DP + AVRCP + HFP handshakes finish before re-binding AudioTrack
        mainHandler.postDelayed(r, 350L)
    }

    private var outputDeviceEmitRunnable: Runnable? = null

    /** Debounce 後回報目前輸出裝置（per-output 設定檔切換用），同一裝置不重複回報。 */
    private fun scheduleOutputDeviceChangedEmit() {
        outputDeviceEmitRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            outputDeviceEmitRunnable = null
            emitCurrentOutputDeviceIfChanged()
        }
        outputDeviceEmitRunnable = r
        mainHandler.postDelayed(r, 400L)
    }

    fun emitCurrentOutputDeviceIfChanged() {
        val device = currentOutputDevice()
        val key = "${device.kind}|${device.deviceName.lowercase()}|${device.vendorId}:${device.productId}"
        if (key == lastEmittedOutputDeviceKey) return
        lastEmittedOutputDeviceKey = key
        bridgeListener?.onOutputDeviceChanged(
            device.kind,
            device.deviceName,
            device.nativeType,
            device.vendorId,
            device.productId,
        )
    }

    data class CurrentOutputDevice(
        val kind: String,
        val deviceName: String,
        val nativeType: Int,
        val vendorId: Int,
        val productId: Int,
    )

    /**
     * 目前輸出裝置判定：USB 獨佔啟用且有 DAC 時為 USB；否則依系統路由慣例
     * 優先序 USB > 藍牙 > 有線 > HDMI > 內建喇叭。查不到時回未知裝置，
     * JS 端用預設設定檔，不崩潰。
     */
    fun currentOutputDevice(): CurrentOutputDevice {
        if (usbAudioManager.exclusiveEnabled) {
            val usb = usbAudioManager.listDevices().firstOrNull()
            if (usb != null) {
                return CurrentOutputDevice(
                    kind = "usb",
                    deviceName = usb.productName.ifBlank { usb.deviceName },
                    nativeType = 11,
                    vendorId = usb.vendorId,
                    productId = usb.productId,
                )
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return CurrentOutputDevice("unknown", "", -1, 0, 0)
        }
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return CurrentOutputDevice("unknown", "", -1, 0, 0)
            val sinks = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { it.isSink }
            val preferred = sinks.minByOrNull { outputDevicePriority(it.type) }
                ?: return CurrentOutputDevice("unknown", "", -1, 0, 0)
            CurrentOutputDevice(
                kind = classifyOutputDeviceKind(preferred.type),
                deviceName = preferred.productName?.toString()?.trim().orEmpty(),
                nativeType = preferred.type,
                vendorId = 0,
                productId = 0,
            )
        } catch (_: Exception) {
            CurrentOutputDevice("unknown", "", -1, 0, 0)
        }
    }

    /**
     * Recovers normal full media volume & AVRCP hardware volume control when Bluetooth headphones,
     * BLE audio, USB DAC, or wired headphones connect mid-playback:
     * 1. Clears any stuck transient focus ducking (`focusDuckFactor = 1.0f`)
     * 2. Resets stuck `MODE_IN_COMMUNICATION` / SCO voice-call routing back to `MODE_NORMAL`
     * 3. Force-refreshes `USAGE_MEDIA` AudioFocus
     * 4. Re-binds Media3 `DefaultAudioSink`'s `AudioTrack` in-place via fresh AudioSessionId
     *    without losing playback position or dropping active streams.
     */
    private fun recoverAudioRouteForExternalOutput(deviceLabel: String) {
        val am = audioManager ?: (getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.also { audioManager = it }
        focusDuckFactor = 1.0f

        var resetVoiceMode = false
        if (am != null) {
            try {
                if (shouldResetStuckAudioMode(am.mode)) {
                    am.mode = AudioManager.MODE_NORMAL
                    resetVoiceMode = true
                }
                @Suppress("DEPRECATION")
                if (am.isBluetoothScoOn) {
                    @Suppress("DEPRECATION")
                    am.stopBluetoothSco()
                    @Suppress("DEPRECATION")
                    am.isBluetoothScoOn = false
                    resetVoiceMode = true
                }
            } catch (_: Exception) {
            }
        }

        if (!isPlayerReady()) {
            PlaybackFlightRecorder.record(
                applicationContext,
                "AUDIO_ROUTE_ADDED",
                "device=$deviceLabel, ready=false, resetVoiceMode=$resetVoiceMode",
            )
            return
        }

        val wasPlaying = exoPlayer.isPlaying || exoPlayer.playWhenReady
        if (wasPlaying || pausedByTransientFocusLoss) {
            requestServiceAudioFocus(forceRefresh = true)
        }

        var reboundTrack = false
        if (wasPlaying && fadingOutDeckIndex < 0) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    exoPlayer.setPreferredAudioDevice(null)
                }
                val newSessionId = am?.generateAudioSessionId() ?: AudioManager.ERROR
                if (newSessionId != AudioManager.ERROR && newSessionId > 0) {
                    // Triggers DefaultAudioSink.reset() -> releases stale speaker/HFP AudioTrack
                    // and opens a clean A2DP/Bluetooth AudioTrack in-place at exact current position!
                    exoPlayer.audioSessionId = newSessionId
                    reboundTrack = true
                }
            } catch (_: Exception) {
            }
            setActiveDeckRawVolume(targetVolume)
            animateVolume(0f, targetVolume, 80L)
        } else {
            applyDeckVolumesWithFocus()
        }

        PlaybackFlightRecorder.record(
            applicationContext,
            "AUDIO_ROUTE_RECOVERED",
            "device=$deviceLabel, wasPlaying=$wasPlaying, resetVoiceMode=$resetVoiceMode, reboundTrack=$reboundTrack",
        )
    }

    private fun abandonServiceAudioFocus() {
        val am = audioManager ?: return
        hasAudioFocus = false
        pausedByTransientFocusLoss = false
        focusDuckFactor = 1.0f
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                activeFocusRequest?.let { am.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusChangeListener)
            }
        } catch (_: Exception) {
        }
    }

    private fun applyDeckVolumesWithFocus() {
        if (!isPlayerReady()) return
        val duck = focusDuckFactor.coerceIn(0f, 1f)
        activeDeck.player.volume = (activeDeckRawVol * duck).coerceIn(0f, 1f)
        val fIdx = fadingOutDeckIndex
        if (fIdx in decks.indices && fIdx != activeDeckIndex) {
            decks[fIdx].player.volume = (fadingDeckRawVol * duck).coerceIn(0f, 1f)
        }
    }

    private fun setActiveDeckRawVolume(vol: Float) {
        activeDeckRawVol = vol.coerceIn(0f, 1f)
        if (isPlayerReady()) {
            activeDeck.player.volume = (activeDeckRawVol * focusDuckFactor).coerceIn(0f, 1f)
        }
    }

    private fun setFadingDeckRawVolume(deckIdx: Int, vol: Float) {
        fadingDeckRawVol = vol.coerceIn(0f, 1f)
        if (isPlayerReady() && deckIdx in decks.indices) {
            decks[deckIdx].player.volume = (fadingDeckRawVol * focusDuckFactor).coerceIn(0f, 1f)
        }
    }

    private fun pauseAllDecksForInterrupt(notifyJs: Boolean) {
        if (!isPlayerReady()) return
        cancelFade()
        cleanupFadingOutDeck()
        exoPlayer.pause()
        releaseContinuousPlaybackLocks()
        setActiveDeckRawVolume(targetVolume)
        if (notifyJs) {
            bridgeListener?.onStateChange(false, false, false, currentTrackSeq)
        }
        syncWidgetState()
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                mainHandler.post {
                    if (isPlayerReady() && (exoPlayer.isPlaying || fadingOutDeckIndex >= 0)) {
                        pausedByTransientFocusLoss = false
                        PlaybackFlightRecorder.record(applicationContext, "BECOMING_NOISY", "Output disconnected -> pausing")
                        pauseAllDecksForInterrupt(notifyJs = true)
                        bridgeListener?.onMediaCommand("pause", null)
                    }
                }
            }
        }
    }

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> mainHandler.post {
                    isScreenOn = false
                    PlaybackFlightRecorder.record(
                        applicationContext,
                        "SCREEN_OFF",
                        "queued=${queuedTracks.size}, catalog=${nativeQueueCatalog.size}, mode=$transitionMode",
                    )
                    // Switch cleanly to single-deck native gapless playlist while screen is off
                    if (isPlayerReady() && fadeRunnable == null && fadingOutDeckIndex < 0) {
                        applyUpcomingQueuePlan()
                    }
                }
                Intent.ACTION_SCREEN_ON -> mainHandler.post {
                    isScreenOn = true
                    PlaybackFlightRecorder.record(
                        applicationContext,
                        "SCREEN_ON",
                        "playing=${effectiveIsPlaying()}, seq=$currentTrackSeq",
                    )
                    if (isCurrentlyActive()) {
                        ensureTimeTickerRunning(immediate = true)
                    }
                }
            }
        }
    }

    fun onAppForegroundChanged(inForeground: Boolean) {
        isAppInForeground = inForeground
        mainHandler.post {
            if (!inForeground) {
                if (isPlayerReady() && fadeRunnable == null && fadingOutDeckIndex < 0 && effectiveIsPlaying()) {
                    applyUpcomingQueuePlan()
                }
            } else if (isCurrentlyActive()) {
                ensureTimeTickerRunning(immediate = true)
            }
        }
    }

    private fun ensureTimeTickerRunning(immediate: Boolean = false) {
        if (immediate) {
            mainHandler.removeCallbacks(timeTicker)
            timeTickerScheduled = false
        }
        if (timeTickerScheduled) return
        val interval = computeTickerIntervalMs(
            isActive = isCurrentlyActive(),
            isAppInForeground = isAppInForeground,
            isScreenOn = isScreenOn,
            hasDesktopLyrics = desktopLyricsListeners.isNotEmpty() || (externalLyricsBridge?.isLyricGetterActive() == true),
        )
        if (interval <= 0L) return
        timeTickerScheduled = true
        mainHandler.postDelayed(timeTicker, if (immediate) 40L else interval)
    }

    private fun stopTimeTicker() {
        mainHandler.removeCallbacks(timeTicker)
        timeTickerScheduled = false
    }

    private val timeTicker = object : Runnable {
        override fun run() {
            timeTickerScheduled = false
            val active = isCurrentlyActive()
            val foregroundUiVisible = isAppInForeground && isScreenOn
            if (isPlayerReady() && exoPlayer.isPlaying) {
                if (checkNativeSleepTimerDue()) {
                    return
                }
                val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
                val exoDur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: 0L
                val dur = exoDur.takeIf { it > 0L } ?: (currentMetadata?.durationMs ?: 0L)
                lastPlayingPositionMs = pos
                if (exoDur > 0L) {
                    lastKnownStreamDurationMs = exoDur
                }

                val nowMs = System.currentTimeMillis()
                // Drive desktop overlay lyrics (when screen-on) AND native Kotlin lockscreen/Bluetooth AVRCP
                // live lyrics (even when backgrounded or screen-off!) directly from the synced timeline.
                if (isScreenOn || lockScreenLyricsEnabled || (externalLyricsBridge?.isLyricGetterActive() == true)) {
                    syncDesktopLyricFromTimeline(pos)
                }
                // Silence 160ms/320ms WebView JS bridge spam when backgrounded or screen-off so OEMs never
                // flag Chromium renderer for high background CPU drain!
                if (foregroundUiVisible && nowMs - lastLoudnessBroadcastAt >= 320L) {
                    lastLoudnessBroadcastAt = nowMs
                    emitLoudnessTelemetry(activeDeck.dsp)
                    val snap = activeDeck.dsp.getLoudnessSnapshot()
                    if (pos >= 5_000L && nowMs - lastLoudnessSaveAt >= 8_000L && snap.integratedLufs > -60.0) {
                        lastLoudnessSaveAt = nowMs
                        loudnessStore.updateMeasuredLufs(activeDeck.trackKey, snap.integratedLufs)
                    }
                } else if (!foregroundUiVisible && pos >= 5_000L && nowMs - lastLoudnessSaveAt >= 12_000L) {
                    val snap = activeDeck.dsp.getLoudnessSnapshot()
                    if (snap.integratedLufs > -60.0) {
                        lastLoudnessSaveAt = nowMs
                        loudnessStore.updateMeasuredLufs(activeDeck.trackKey, snap.integratedLufs)
                    }
                }

                // 4-min URL Freshness Heartbeat (only wake foreground WebView; screen-off uses native lookahead!)
                if (foregroundUiVisible &&
                    queuedTracks.size >= 2 &&
                    dur > 15_000L &&
                    shouldPrepareStandbyNow(dur, pos, STANDBY_PREPARE_LEAD_MS + 8_000L) &&
                    upcomingRefreshRequestedForSeq != currentTrackSeq
                ) {
                    val nextEntry = queuedTracks[1]
                    val nextCached = !nextEntry.cacheKey.isNullOrBlank() &&
                        isTrackCached(applicationContext, nextEntry.cacheKey)
                    if (!isLocalAudioUri(nextEntry.url) &&
                        !nextCached &&
                        isQueuedEntryStale(nextEntry.resolvedAtMs, nowMs)
                    ) {
                        upcomingRefreshRequestedForSeq = currentTrackSeq
                        bridgeListener?.onPlaybackRecoveryNeeded(
                            reason = "upcoming_refresh",
                            positionMs = pos,
                            errorCode = "UPCOMING_URL_STALE",
                            message = "下一首播放地址臨近過期，自動靜默重新整理",
                            trackSeq = currentTrackSeq,
                        )
                    }
                }

                // Proactive 35s Native Lookahead: resolves & appends Track N+1 into exoPlayer BEFORE Track N
                // ever hits STATE_ENDED so Media3 never demotes foreground service between tracks!
                if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE && dur > 0L) {
                    val nextUp = queuedTracks.getOrNull(1)
                    val nextUpCached = nextUp != null && (
                        isLocalAudioUri(nextUp.url) ||
                            (!nextUp.cacheKey.isNullOrBlank() && isTrackCached(applicationContext, nextUp.cacheKey))
                        )
                    val nextUpStale = nextUp != null && !nextUpCached && isQueuedEntryStale(nextUp.resolvedAtMs, nowMs)
                    if (shouldTriggerProactiveNativeLookahead(
                            durationMs = dur,
                            positionMs = pos,
                            queuedCount = queuedTracks.size,
                            nextEntryStale = nextUpStale,
                            alreadyTriggeredForSeq = proactiveLookaheadForSeq == currentTrackSeq,
                        )
                    ) {
                        proactiveLookaheadForSeq = currentTrackSeq
                        launchProactiveNativeLookahead(currentTrackSeq, replaceStaleSecond = nextUpStale)
                    }
                }

                // Dual-Deck Just-In-Time Prepare (only active when foreground + screen-on!)
                if (isDualDeckOverlapMode() &&
                    fadeRunnable == null &&
                    fadingOutDeckIndex < 0 &&
                    exoPlayer.repeatMode != Player.REPEAT_MODE_ONE &&
                    dur > 12_000L &&
                    shouldPrepareStandbyNow(dur, pos)
                ) {
                    val targetEntry = pendingStandbyEntry ?: queuedTracks.getOrNull(1)
                    if (targetEntry != null && standbyPreparedMediaId != targetEntry.mediaId) {
                        val isCached = !targetEntry.cacheKey.isNullOrBlank() &&
                            isTrackCached(applicationContext, targetEntry.cacheKey)
                        if (!isLocalAudioUri(targetEntry.url) &&
                            !isCached &&
                            isQueuedEntryStale(targetEntry.resolvedAtMs, nowMs) &&
                            nativeSession.hasValidDeviceIdentity()
                        ) {
                            standbyPreparedMediaId = targetEntry.mediaId
                            refreshStaleStandbyEntryNatively(targetEntry, currentTrackSeq)
                        } else {
                            prepareStandbyDeckNow(targetEntry)
                        }
                    }
                }

                // Dual-Deck Ping-Pong auto transition check (foreground + screen-on only)
                if (isDualDeckOverlapMode() &&
                    fadeRunnable == null &&
                    fadingOutDeckIndex < 0 &&
                    exoPlayer.repeatMode != Player.REPEAT_MODE_ONE &&
                    queuedTracks.size >= 2 &&
                    standbyDeck.currentEntry != null &&
                    dur > 12_000L
                ) {
                    val standbyState = standbyDeck.player.playbackState
                    val standbyReady = standbyState == Player.STATE_READY ||
                        (standbyState == Player.STATE_BUFFERING && dur - pos <= 1800L)
                    if (standbyReady) {
                        val incomingEntry = queuedTracks[1]
                        val plan = computeAutoTransitionPlan(
                            mode = transitionMode,
                            configuredDurationMs = transitionDurationMs,
                            beatSync = transitionBeatSync,
                            baseSpeed = currentBaseSpeed,
                            outgoingDurationMs = dur,
                            outgoingOutroSoftAtMs = activeDeck.profile?.outroSoftAtMs ?: 0L,
                            incomingIntroSoftEndMs = standbyDeck.profile?.introSoftEndMs ?: 0L,
                            outgoingBpm = activeDeck.profile?.estimatedBpm ?: 0.0,
                            incomingBpm = standbyDeck.profile?.estimatedBpm ?: 0.0,
                        )
                        val remaining = dur - pos
                        if (plan.shouldOverlap && remaining in 80L..plan.cueLeadMs) {
                            triggerAutoDualDeckCrossfade(incomingEntry, plan)
                        }
                    }
                }

                val nowWall = System.currentTimeMillis()
                val suppressStaleSeekTick = pendingNativeSeekTargetMs >= 0L &&
                    nowWall < pendingNativeSeekUntilMs &&
                    (exoPlayer.playbackState == Player.STATE_BUFFERING || abs(pos - pendingNativeSeekTargetMs) > 1500L)
                if (pendingNativeSeekTargetMs >= 0L &&
                    exoPlayer.playbackState == Player.STATE_READY &&
                    abs(pos - pendingNativeSeekTargetMs) <= 1500L
                ) {
                    pendingNativeSeekTargetMs = -1L
                    pendingNativeSeekUntilMs = 0L
                }

                if (foregroundUiVisible && !suppressStaleSeekTick) {
                    bridgeListener?.onTimeUpdate(pos, dur, true, currentTrackSeq)
                }
            }

            val nextDelay = computeTickerIntervalMs(
                isActive = active,
                isAppInForeground = isAppInForeground,
                isScreenOn = isScreenOn,
                hasDesktopLyrics = desktopLyricsListeners.isNotEmpty() || (externalLyricsBridge?.isLyricGetterActive() == true),
            )
            if (nextDelay > 0L) {
                timeTickerScheduled = true
                mainHandler.postDelayed(this, nextDelay)
            }
        }
    }

    private val sessionCallback = object : MediaLibrarySession.Callback {
        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
        ): MediaSession.ConnectionResult {
            val base = super.onConnect(session, controller)
            val cmds = base.availableSessionCommands.buildUpon()
                .add(SessionCommand(SessionCommand.COMMAND_CODE_SESSION_SET_RATING))
                .add(CMD_TOGGLE_FAVORITE)
                .add(CMD_CYCLE_PLAY_MODE)
                .build()
            val playerCmds = base.availablePlayerCommands.buildUpon()
                .add(Player.COMMAND_PLAY_PAUSE)
                .add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                .add(Player.COMMAND_SEEK_TO_NEXT)
                .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                .add(Player.COMMAND_SEEK_TO_PREVIOUS)
                .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(cmds)
                .setAvailablePlayerCommands(playerCmds)
                .build()
        }

        override fun onSetRating(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            rating: Rating,
        ): ListenableFuture<SessionResult> {
            applyRatingFromController(rating)
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        override fun onSetRating(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaId: String,
            rating: Rating,
        ): ListenableFuture<SessionResult> {
            applyRatingFromController(rating)
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle,
        ): ListenableFuture<SessionResult> {
            when (customCommand.customAction) {
                ACTION_TOGGLE_FAVORITE -> {
                    isCurrentFavorite = !isCurrentFavorite
                    refreshCustomNotificationButtons()
                    currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
                    syncWidgetState()
                    bridgeListener?.onMediaCommand("toggleFavorite", null)
                }
                ACTION_CYCLE_PLAY_MODE -> {
                    cyclePlayModeFromController()
                }
            }
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        override fun onGetLibraryRoot(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            val rootItem = buildBrowsableFolderItem(LIBRARY_ROOT_ID, getString(R.string.app_name))
            return Futures.immediateFuture(LibraryResult.ofItem(rootItem, params))
        }

        override fun onGetChildren(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            page: Int,
            pageSize: Int,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
            val safePage = page.coerceAtLeast(0)
            val safeSize = pageSize.coerceIn(1, 200)
            val allItems: List<MediaItem> = when (parentId) {
                LIBRARY_ROOT_ID -> listOf(
                    buildBrowsableFolderItem(LIBRARY_QUEUE_ID, "當前播放佇列"),
                    buildBrowsableFolderItem(LIBRARY_FAVORITES_ID, "我喜歡的音樂"),
                    buildPlayableStationItem(LIBRARY_DAILY_ID, "每日推薦", "根據你的聽歌品味精選 30 首"),
                    buildPlayableStationItem(LIBRARY_FM_ID, "私人 FM", "一鍵開啟隨心漫遊電台"),
                    buildPlayableStationItem(LIBRARY_CLOUD_ID, "音樂雲端硬碟", "流式暢聽酷狗私有云盤曲庫"),
                    buildBrowsableFolderItem(LIBRARY_HISTORY_ID, "最近播放"),
                    buildBrowsableFolderItem(LIBRARY_LOCAL_ID, "本地音樂"),
                )
                LIBRARY_QUEUE_ID -> buildLibraryQueueItems()
                LIBRARY_FAVORITES_ID -> buildLibraryCatalogItems(nativeFavoritesCatalog, LIBRARY_FAV_ITEM_PREFIX)
                LIBRARY_HISTORY_ID -> buildLibraryHistoryItems()
                LIBRARY_LOCAL_ID -> buildLibraryCatalogItems(nativeLocalCatalog, LIBRARY_LOCAL_ITEM_PREFIX)
                else -> emptyList()
            }
            val from = (safePage * safeSize).coerceAtMost(allItems.size)
            val to = (from + safeSize).coerceAtMost(allItems.size)
            return Futures.immediateFuture(
                LibraryResult.ofItemList(ImmutableList.copyOf(allItems.subList(from, to)), params),
            )
        }

        override fun onGetItem(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            mediaId: String,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            val found = when {
                mediaId == LIBRARY_ROOT_ID -> buildBrowsableFolderItem(LIBRARY_ROOT_ID, getString(R.string.app_name))
                mediaId == LIBRARY_QUEUE_ID -> buildBrowsableFolderItem(LIBRARY_QUEUE_ID, "當前播放佇列")
                mediaId == LIBRARY_FAVORITES_ID -> buildBrowsableFolderItem(LIBRARY_FAVORITES_ID, "我喜歡的音樂")
                mediaId == LIBRARY_DAILY_ID -> buildPlayableStationItem(LIBRARY_DAILY_ID, "每日推薦", "根據你的聽歌品味精選 30 首")
                mediaId == LIBRARY_FM_ID -> buildPlayableStationItem(LIBRARY_FM_ID, "私人 FM", "一鍵開啟隨心漫遊電台")
                mediaId == LIBRARY_CLOUD_ID -> buildPlayableStationItem(LIBRARY_CLOUD_ID, "音樂雲端硬碟", "流式暢聽酷狗私有云盤曲庫")
                mediaId == LIBRARY_HISTORY_ID -> buildBrowsableFolderItem(LIBRARY_HISTORY_ID, "最近播放")
                mediaId == LIBRARY_LOCAL_ID -> buildBrowsableFolderItem(LIBRARY_LOCAL_ID, "本地音樂")
                mediaId.startsWith(LIBRARY_QUEUE_ITEM_PREFIX) -> {
                    val idx = mediaId.removePrefix(LIBRARY_QUEUE_ITEM_PREFIX).toIntOrNull()
                    if (idx != null) buildLibraryQueueItems().getOrNull(idx) else null
                }
                mediaId.startsWith(LIBRARY_FAV_ITEM_PREFIX) -> {
                    val idx = mediaId.removePrefix(LIBRARY_FAV_ITEM_PREFIX).toIntOrNull()
                    if (idx != null) buildLibraryCatalogItems(nativeFavoritesCatalog, LIBRARY_FAV_ITEM_PREFIX).getOrNull(idx) else null
                }
                mediaId.startsWith(LIBRARY_LOCAL_ITEM_PREFIX) -> {
                    val idx = mediaId.removePrefix(LIBRARY_LOCAL_ITEM_PREFIX).toIntOrNull()
                    if (idx != null) buildLibraryCatalogItems(nativeLocalCatalog, LIBRARY_LOCAL_ITEM_PREFIX).getOrNull(idx) else null
                }
                mediaId.startsWith(LIBRARY_HISTORY_ITEM_PREFIX) -> {
                    val idx = mediaId.removePrefix(LIBRARY_HISTORY_ITEM_PREFIX).toIntOrNull()
                    if (idx != null) buildLibraryHistoryItems().getOrNull(idx) else null
                }
                else -> null
            }
            return if (found != null) {
                Futures.immediateFuture(LibraryResult.ofItem(found, null))
            } else {
                Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE))
            }
        }

        override fun onAddMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
        ): ListenableFuture<MutableList<MediaItem>> {
            val firstId = mediaItems.firstOrNull()?.mediaId.orEmpty()
            if (firstId.startsWith(LIBRARY_QUEUE_ITEM_PREFIX)) {
                val idx = firstId.removePrefix(LIBRARY_QUEUE_ITEM_PREFIX).toIntOrNull()
                if (idx != null && idx >= 0) {
                    mainHandler.post { playCatalogIndexFromExternalController(idx) }
                }
            } else if (firstId.startsWith(LIBRARY_FAV_ITEM_PREFIX)) {
                val idx = firstId.removePrefix(LIBRARY_FAV_ITEM_PREFIX).toIntOrNull()
                if (idx != null && idx >= 0) {
                    mainHandler.post { playCollectionFromExternalController(nativeFavoritesCatalog, idx) }
                }
            } else if (firstId.startsWith(LIBRARY_LOCAL_ITEM_PREFIX)) {
                val idx = firstId.removePrefix(LIBRARY_LOCAL_ITEM_PREFIX).toIntOrNull()
                if (idx != null && idx >= 0) {
                    mainHandler.post { playCollectionFromExternalController(nativeLocalCatalog, idx) }
                }
            } else if (firstId == LIBRARY_FM_ID) {
                mainHandler.post {
                    val listener = bridgeListener
                    if (listener != null) {
                        listener.onMediaCommand("startPersonalFm", null)
                    } else {
                        currentPlayMode = "fm"
                        launchNativeAutonomousNextFromCatalog(currentTrackSeq)
                    }
                }
            } else if (firstId == LIBRARY_DAILY_ID) {
                mainHandler.post {
                    bridgeListener?.onMediaCommand("playDailyRecommend", null)
                }
            } else if (firstId == LIBRARY_CLOUD_ID) {
                mainHandler.post {
                    bridgeListener?.onMediaCommand("playCloudDisk", null)
                }
            } else if (firstId.startsWith(LIBRARY_HISTORY_ITEM_PREFIX)) {
                val idx = firstId.removePrefix(LIBRARY_HISTORY_ITEM_PREFIX).toIntOrNull()
                val hist = previousTracksHistory.toList().reversed().getOrNull(idx ?: -1)
                if (hist != null) {
                    mainHandler.post { commitNativeDirectEntry(hist, queuedTracks.toList()) }
                }
            }
            return Futures.immediateFuture(mediaItems)
        }
    }

    private fun buildPlayableStationItem(id: String, title: String, subtitle: String): MediaItem {
        val meta = MediaMetadata.Builder()
            .setTitle(title)
            .setDisplayTitle(title)
            .setSubtitle(subtitle)
            .setIsBrowsable(false)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_RADIO_STATION)
            .build()
        return MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(meta)
            .build()
    }

    private fun buildLibraryCatalogItems(
        list: List<NativeCatalogTrack>,
        prefix: String,
    ): List<MediaItem> {
        return list.mapIndexed { idx, track ->
            val meta = MediaMetadata.Builder()
                .setTitle(track.title.ifBlank { "未知歌曲" })
                .setDisplayTitle(track.title.ifBlank { "未知歌曲" })
                .setArtist(track.artist.ifBlank { "未知歌手" })
                .setAlbumTitle(track.album)
                .setIsBrowsable(false)
                .setIsPlayable(true)
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .apply {
                    if (track.durationMs > 0L) setDurationMs(track.durationMs)
                    if (!track.coverUrl.isNullOrBlank()) {
                        setArtworkUri(Uri.parse(normalizeArtworkUrl(track.coverUrl)))
                    }
                }
                .build()
            MediaItem.Builder()
                .setMediaId("$prefix$idx")
                .setMediaMetadata(meta)
                .build()
        }
    }

    private fun playCollectionFromExternalController(
        sourceList: List<NativeCatalogTrack>,
        targetIndex: Int,
    ) {
        if (sourceList.isEmpty()) return
        val safeIdx = targetIndex.coerceIn(0, sourceList.lastIndex)
        val snapshot = sourceList.toList()
        nativeQueueCatalog.clear()
        nativeQueueCatalog.addAll(snapshot)
        nativeQueueCursor = safeIdx
        queuedTracks.clear()
        mediaSession?.notifyChildrenChanged(LIBRARY_QUEUE_ID, snapshot.size, null)
        launchNativePlayCatalogTrack(snapshot[safeIdx], safeIdx, resumePosMs = 0L, isRecovery = false)
    }

    private fun buildBrowsableFolderItem(id: String, title: String): MediaItem {
        val meta = MediaMetadata.Builder()
            .setTitle(title)
            .setDisplayTitle(title)
            .setIsBrowsable(true)
            .setIsPlayable(false)
            .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
            .build()
        return MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(meta)
            .build()
    }

    private fun buildLibraryQueueItems(): List<MediaItem> {
        if (nativeQueueCatalog.isNotEmpty()) {
            return nativeQueueCatalog.mapIndexed { idx, track ->
                val meta = MediaMetadata.Builder()
                    .setTitle(track.title.ifBlank { "未知歌曲" })
                    .setDisplayTitle(track.title.ifBlank { "未知歌曲" })
                    .setArtist(track.artist.ifBlank { "未知歌手" })
                    .setAlbumTitle(track.album)
                    .setIsBrowsable(false)
                    .setIsPlayable(true)
                    .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                    .apply {
                        if (track.durationMs > 0L) setDurationMs(track.durationMs)
                        if (!track.coverUrl.isNullOrBlank()) {
                            setArtworkUri(Uri.parse(normalizeArtworkUrl(track.coverUrl)))
                        }
                    }
                    .build()
                MediaItem.Builder()
                    .setMediaId("$LIBRARY_QUEUE_ITEM_PREFIX$idx")
                    .setMediaMetadata(meta)
                    .build()
            }
        }
        return queuedTracks.mapIndexed { idx, entry ->
            val meta = MediaMetadata.Builder()
                .setTitle(entry.metadata.title)
                .setDisplayTitle(entry.metadata.title)
                .setArtist(entry.metadata.artist)
                .setAlbumTitle(entry.metadata.album)
                .setIsBrowsable(false)
                .setIsPlayable(true)
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .apply {
                    if (entry.metadata.durationMs > 0L) setDurationMs(entry.metadata.durationMs)
                    if (!entry.metadata.coverUrl.isNullOrBlank()) {
                        setArtworkUri(Uri.parse(normalizeArtworkUrl(entry.metadata.coverUrl)))
                    }
                }
                .build()
            MediaItem.Builder()
                .setMediaId("$LIBRARY_QUEUE_ITEM_PREFIX${entry.queueIndex.takeIf { it >= 0 } ?: idx}")
                .setMediaMetadata(meta)
                .build()
        }
    }

    private fun buildLibraryHistoryItems(): List<MediaItem> {
        return previousTracksHistory.toList().reversed().mapIndexed { idx, entry ->
            val meta = MediaMetadata.Builder()
                .setTitle(entry.metadata.title)
                .setDisplayTitle(entry.metadata.title)
                .setArtist(entry.metadata.artist)
                .setAlbumTitle(entry.metadata.album)
                .setIsBrowsable(false)
                .setIsPlayable(true)
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .apply {
                    if (entry.metadata.durationMs > 0L) setDurationMs(entry.metadata.durationMs)
                    if (!entry.metadata.coverUrl.isNullOrBlank()) {
                        setArtworkUri(Uri.parse(normalizeArtworkUrl(entry.metadata.coverUrl)))
                    }
                }
                .build()
            MediaItem.Builder()
                .setMediaId("$LIBRARY_HISTORY_ITEM_PREFIX$idx")
                .setMediaMetadata(meta)
                .build()
        }
    }

    private fun playCatalogIndexFromExternalController(targetIndex: Int) {
        if (targetIndex < 0) return
        val existingQueued = queuedTracks.firstOrNull { it.queueIndex == targetIndex && it.url.isNotBlank() }
        if (existingQueued != null && !isQueuedEntryStale(existingQueued.resolvedAtMs, System.currentTimeMillis())) {
            commitNativeDirectEntry(existingQueued, queuedTracks.filter { it !== existingQueued })
            return
        }
        val catalogTrack = nativeQueueCatalog.getOrNull(targetIndex)
        if (catalogTrack != null) {
            nativeQueueCursor = targetIndex
            launchNativePlayCatalogTrack(catalogTrack, targetIndex, resumePosMs = 0L, isRecovery = false)
            return
        }
        bridgeListener?.onMediaCommand("playIndex:$targetIndex", null)
    }

    override fun onCreate() {
        super.onCreate()
        activeService = this
        val policyPrefs = getSharedPreferences(POLICY_PREFS_NAME, Context.MODE_PRIVATE)
        autoSkipUnplayableEnabled = policyPrefs.getBoolean(KEY_AUTO_SKIP_UNPLAYABLE, true)
        localOfflineModeEnabled = policyPrefs.getBoolean(KEY_LOCAL_OFFLINE_MODE, true)
        v27PersistedBufferSec = policyPrefs.getInt(KEY_V27_BUFFER_SEC, 30)
        v27PersistedQuickStart = policyPrefs.getBoolean(KEY_V27_QUICK_START, true)

        ensureMediaNotificationChannel()
        setMediaNotificationProvider(
            PureToneMediaNotificationProvider(
                context = this,
                accentColorProvider = { currentAccentColor },
                titleProvider = { currentMetadata?.title ?: getString(R.string.app_name) },
            ),
        )

        val rawUpstreamFactory = OkHttpDataSource.Factory(okHttpClient)
        val perItemUpstreamFactory = DataSource.Factory {
            PerItemHeaderDataSource(rawUpstreamFactory.createDataSource(), ::lookupItemHeaders)
        }

        val cacheDataSourceFactory = CacheDataSource.Factory()
            .setCache(getOrCreateAudioCache(applicationContext))
            .setUpstreamDataSourceFactory(perItemUpstreamFactory)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        audioCacheDataSourceFactory = cacheDataSourceFactory

        val localDataSourceFactory = DefaultDataSource.Factory(applicationContext)
        val routingDataSourceFactory = DataSource.Factory {
            SchemeRoutingDataSource(
                localFactory = { localDataSourceFactory.createDataSource() },
                lanFactory = { LanStreamDataSource() },
                remoteFactory = { cacheDataSourceFactory.createDataSource() },
            )
        }

        val defaultExtractors = DefaultExtractorsFactory()
            .setConstantBitrateSeekingEnabled(true)
            .setConstantBitrateSeekingAlwaysEnabled(true)
            .setMp3ExtractorFlags(
                Mp3Extractor.FLAG_ENABLE_CONSTANT_BITRATE_SEEKING or
                    Mp3Extractor.FLAG_ENABLE_CONSTANT_BITRATE_SEEKING_ALWAYS,
            )
        val extractorsFactory = ExtractorsFactory {
            val base = defaultExtractors.createExtractors()
            // Custom extractors first (DSD, then AIFF which Media3 lacks); the defaults
            // cover AC3/E-AC3 (Ac3Extractor), AAC (Adts/Mp4), ALAC (Mp4) and WAV, with
            // decoding left to the device MediaCodec — not guaranteed on every device.
            val custom = mutableListOf<androidx.media3.extractor.Extractor>(
                DsdExtractor(),
                AiffExtractor(),
            )
            // WavPack (.wv): vendored libwavpack decoder; only register
            // when the native library actually loaded.
            if (WavPackNative.isAvailable) custom.add(WavPackExtractor())
            Array(base.size + custom.size) { idx ->
                if (idx < custom.size) custom[idx] else base[idx - custom.size]
            }
        }

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        // Isolate LoadControl & MediaSourceFactory per deck so Deck A and Deck B never trip
        // Media3's single-playback-Looper assertion during dual-deck pre-buffer or crossfade.
        decks = arrayOf(
            buildPlaybackDeck(0, "deckA", routingDataSourceFactory, extractorsFactory, audioAttributes),
            buildPlaybackDeck(1, "deckB", routingDataSourceFactory, extractorsFactory, audioAttributes),
        )
        activeDeckIndex = 0
        fadingOutDeckIndex = -1
        usbAudioManager.preferredDeckIndex = 0
        registerUsbDetachReceiver()
        registerHomeKeyReceiver()
        v27Config = v27Config.copy(
            network = NetworkV27Options(
                bufferSec = policyPrefs.getInt(KEY_V27_BUFFER_SEC, 30),
                chunkKb = v27Config.network.chunkKb,
                quickStart = policyPrefs.getBoolean(KEY_V27_QUICK_START, true),
            ),
        )
        v27PersistedBufferSec = v27Config.network.bufferSec
        v27PersistedQuickStart = v27Config.network.quickStart
        PlaybackFlightRecorder.record(
            applicationContext,
            "DECODER_ADAPTATION",
            "ffmpegAvailable=${DecoderAdaptation.ffmpegAvailable()} ffmpegVersion=${DecoderAdaptation.ffmpegVersion()}",
        )

        val sessionActivityIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("openNowPlaying", true)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val session = MediaLibrarySession.Builder(this, activeDeck.sessionForwardingPlayer, sessionCallback)
            .setId("puretone_media_session")
            .setSessionActivity(sessionActivityIntent)
            .build()
        mediaSession = session
        addSession(session)
        colorOsLyricsPublisher = ColorOsLyricsPublisher(session)
        externalLyricsBridge = ExternalLyricsBridge(applicationContext)
        refreshCustomNotificationButtons()

        isScreenOn = isScreenInteractive()
        setListener(object : Listener {
            override fun onForegroundServiceStartNotAllowedException() {
                PlaybackFlightRecorder.record(
                    applicationContext,
                    "FGS_DENIED",
                    "OS blocked background startForegroundService (seq=$currentTrackSeq)",
                )
            }
        })

        ContextCompat.registerReceiver(
            this,
            noisyReceiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        ContextCompat.registerReceiver(
            this,
            screenStateReceiver,
            IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
            },
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        registerExternalAudioRouteMonitor()

        DesktopLyricsOverlayManager.attach(applicationContext)
        PlaybackFlightRecorder.record(applicationContext, "SERVICE_CREATE", "screenOn=$isScreenOn")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == UsbManager.ACTION_USB_DEVICE_ATTACHED &&
            usbAudioManager.promptOnInsert
        ) {
            bridgeListener?.onMediaCommand("usbDeviceAttached", null)
        }
        if (intent?.action == ACTION_SLEEP_TIMER_EXPIRED) {
            mainHandler.post { checkNativeSleepTimerDue(forceCheck = true) }
        }
        super.onStartCommand(intent, flags, startId)
        return START_STICKY
    }

    private fun buildPlaybackDeck(
        deckIdx: Int,
        slotName: String,
        routingDataSourceFactory: DataSource.Factory,
        extractorsFactory: ExtractorsFactory,
        audioAttributes: AudioAttributes,
    ): PlaybackDeck {
        val dsp = PureToneDspAudioProcessor().apply {
            setPreset(eqPresetName)
            setVolumeLeveling(volumeLevelingEnabled)
            setTargetLufs(volumeTargetLufs)
            setOutputGainDb(outputGainDb)
            setSpectrumTapEnabled(spectrumTapEnabled)
        }
        val deckMediaSourceFactory = DefaultMediaSourceFactory(routingDataSourceFactory, extractorsFactory)
            .setLoadErrorHandlingPolicy(ResilientAudioLoadErrorPolicy())
        val deckLoadControl = createDeckLoadControl()
        // EXTENSION_RENDERER_MODE_ON: platform MediaCodec renderers stay first,
        // the FFmpeg extension renderer (media3-ffmpeg-decoder) is appended as
        // fallback for formats the device cannot decode natively — notably
        // ALAC and AC-3/E-AC-3, which have no MediaCodec on many devices and
        // previously failed playback outright. buildPlaybackDeck is shared by
        // both decks, so deck A and deck B both get the fallback.
        var deckSink: HiResDspAudioSink? = null
        var deckSwitchingSink: SwitchingAudioSink? = null
        val renderersFactory = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink {
                // True 24-bit output (v2.4): DefaultAudioSink alone cannot
                // run the DSP on a float path — float disabled truncates to
                // 16-bit in ToInt16PcmAudioProcessor before the user chain,
                // float enabled bypasses the chain entirely. So the DSP
                // lives in HiResDspAudioSink in front of the delegate, the
                // delegate gets an identity chain (no Sonic/SilenceSkipping)
                // and speed runs through AudioTrack playback params, which
                // works identically for float and 16-bit output.
                val systemSink = DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(true)
                    .setEnableAudioTrackPlaybackParams(true)
                    .setAudioProcessorChain(IdentityAudioProcessorChain())
                    .build()
                // USB exclusive sits under the DSP sink: DSP output is
                // converted to the DAC integer format in UsbAudioSink, and
                // any configure failure falls back to system output.
                val switching = SwitchingAudioSink(
                    systemSink = systemSink,
                    usbSink = UsbAudioSink(usbAudioManager),
                    manager = usbAudioManager,
                    deckIndex = deckIdx,
                )
                deckSwitchingSink = switching
                return HiResDspAudioSink(switching, dsp).also { sink ->
                    sink.onOutputFormatChanged = {
                        mainHandler.post {
                            if (isPlayerReady() && deckIdx == activeDeckIndex) {
                                emitActiveAudioSpecFromPlayer(decks[deckIdx].player)
                            }
                        }
                    }
                    deckSink = sink
                }
            }
        }.apply {
            setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            // Soft/hard adaptation: ALAC/AC-3/E-AC-3 (and any mime whose
            // hardware decoder failed at runtime) report no MediaCodec, so
            // track selection falls through to the FFmpeg software renderer
            // instead of dying on a broken/absent platform decoder.
            setMediaCodecSelector(DecoderAdaptation.mediaCodecSelector)
        }
        // Service manages AudioFocus centrally so Deck B never steals focus from Deck A during crossfades
        val player = ExoPlayer.Builder(this, renderersFactory)
            .setMediaSourceFactory(deckMediaSourceFactory)
            .setLoadControl(deckLoadControl)
            .setAudioAttributes(audioAttributes, false)
            .setHandleAudioBecomingNoisy(false)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        player.addListener(object : Player.Listener {
            override fun onMetadata(metadata: Metadata) {
                // ICY stream title for custom radio (v2.7).
                for (i in 0 until metadata.length()) {
                    val entry = metadata[i]
                    if (entry is IcyInfo) {
                        entry.title?.trim()?.takeIf { it.isNotEmpty() }?.let { icyTitle = it }
                    }
                }
            }

            override fun onTracksChanged(tracks: Tracks) {
                if (deckIdx == activeDeckIndex) {
                    if (isTrackVariantActiveForCurrentTrack() &&
                        (desiredVariantAudioTrackIndex >= 0 || activeVariantId == "accompany" || activeVariantId == "vocal")
                    ) {
                        applyDesiredAudioTrackSelection(player, desiredVariantAudioTrackIndex, activeVariantId)
                    }
                    emitActiveAudioSpecFromPlayer(player)
                    return
                }
                val deckEntry = decks[deckIdx].currentEntry
                if (deckEntry != null &&
                    deckEntry.variantId.isNotBlank() &&
                    (deckEntry.audioTrackIndex >= 0 || deckEntry.variantId == "accompany" || deckEntry.variantId == "vocal")
                ) {
                    applyDesiredAudioTrackSelection(player, deckEntry.audioTrackIndex, deckEntry.variantId)
                }
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                if (deckIdx != activeDeckIndex || isExplicitLoading || mediaItem == null) return
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && sleepTimerMode == "track") {
                    sleepTimerMode = "off"
                    sleepDeadlineElapsedMs = 0L
                    cancelSleepTimerCallbacksAndAlarm()
                    player.pause()
                    abandonServiceAudioFocus()
                    releaseContinuousPlaybackLocks()
                    stopTimeTicker()
                    PlaybackFlightRecorder.record(applicationContext, "SLEEP_TRACK_END_PAUSE", "seq=$currentTrackSeq")
                    bridgeListener?.onStateChange(false, false, false, currentTrackSeq)
                    bridgeListener?.onSleepTimerEnded("track")
                    forceRefreshNotification()
                    syncWidgetState()
                    return
                }
                val idx = player.currentMediaItemIndex
                val matched = queuedTracks.firstOrNull { it.mediaId == mediaItem.mediaId }
                    ?: queuedTracks.getOrNull(idx)
                    ?: return

                    // Guard against truncated stream / truncated cache / sneaky 60s trial hitting EOF early
                val prevEntryForCheck = queuedTracks.firstOrNull()
                val effectiveAutoTransitionPosMs = computeEffectiveEndPositionMs(
                    lastPlayingPositionMs,
                    player.currentPosition,
                )
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO &&
                    !isLocalAudioUri(prevEntryForCheck?.url) &&
                    shouldTriggerPrematureEndRecovery(
                        lastPositionMs = effectiveAutoTransitionPosMs,
                        knownStreamDurationMs = lastKnownStreamDurationMs,
                        catalogDurationMs = originalCatalogDurationMs,
                        alreadyRecovered = recoveredPrematureEofForSeq == currentTrackSeq,
                    )
                ) {
                    val prevEntry = queuedTracks.firstOrNull()
                    val resumePos = effectiveAutoTransitionPosMs.coerceAtLeast(0L)
                    val expectedSeq = currentTrackSeq
                    recoveredPrematureEofForSeq = expectedSeq
                    removeAudioCacheKey(applicationContext, prevEntry?.cacheKey)
                    cancelFade()
                    cancelRetry()
                    cancelRecoveryFallback()
                    player.pause()
                    acquireBriefTransitionWakeLock()
                    bridgeListener?.onPlaybackRecoveryNeeded(
                        reason = "premature_eof",
                        positionMs = resumePos,
                        errorCode = "PREMATURE_EOF",
                        message = "音訊流提前中斷，正在原地續播",
                        trackSeq = expectedSeq,
                    )
                    // Deep-sleep safety net: try 1 native reload on Track A, then advance if recovery fails while screen-off
                    val fallback = Runnable {
                        if (expectedSeq != currentTrackSeq || !isPlayerReady() || deckIdx != activeDeckIndex) return@Runnable
                        if (!retriedCurrentError && player.mediaItemCount > 0) {
                            retriedCurrentError = true
                            isExplicitLoading = true
                            try {
                                player.seekTo(0, resumePos)
                                player.prepare()
                                player.play()
                            } catch (_: Exception) {
                            } finally {
                                isExplicitLoading = false
                            }
                            return@Runnable
                        }
                        // Premature EOF is a network-class interruption: pause on
                        // the same track, never auto-advance to the next song.
                        player.pause()
                        bridgeListener?.onError("PREMATURE_EOF", "音訊流提前中斷，已暫停在當前進度", expectedSeq)
                        syncWidgetState()
                    }
                    recoveryFallbackRunnable = fallback
                    mainHandler.postDelayed(fallback, RECOVERY_FALLBACK_TIMEOUT_MS)
                    return
                }

                commitNativeTransition(matched, idx)
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (deckIdx != activeDeckIndex) return
                val buffering = player.playbackState == Player.STATE_BUFFERING
                val effPlaying = effectiveIsPlaying()
                bridgeListener?.onStateChange(effPlaying, buffering, false, currentTrackSeq)
                externalLyricsBridge?.onPlaybackStateChanged(effPlaying)
                syncWidgetState()
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (deckIdx != activeDeckIndex) return
                val state = player.playbackState
                val buffering = state == Player.STATE_BUFFERING
                val effectivePlaying = computeEffectiveIsPlaying(
                    isPlaying = player.isPlaying,
                    playWhenReady = playWhenReady,
                    playbackState = state,
                    playbackSuppressionReason = player.playbackSuppressionReason,
                )
                bridgeListener?.onStateChange(effectivePlaying, buffering, false, currentTrackSeq)
                syncWidgetState()
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (deckIdx != activeDeckIndex) {
                    if (playbackState == Player.STATE_READY && deckIdx != fadingOutDeckIndex) {
                        val deckObj = decks[deckIdx]
                        val sEntry = deckObj.currentEntry
                        if (sEntry != null && deckObj.profile == null) {
                            scheduleAcousticProbe(sEntry, deckObj)
                        }
                    }
                    return
                }
                val buffering = playbackState == Player.STATE_BUFFERING
                val ended = playbackState == Player.STATE_ENDED
                if (ended) {
                    val curEndIdx = player.currentMediaItemIndex.coerceAtLeast(0)
                    val activeEndEntry = queuedTracks.getOrNull(curEndIdx) ?: queuedTracks.firstOrNull()
                    val effectiveEndPosMs = computeEffectiveEndPositionMs(
                        lastPlayingPositionMs,
                        player.currentPosition,
                    )
                    if (!isLocalAudioUri(activeEndEntry?.url) &&
                        shouldTriggerPrematureEndRecovery(
                            lastPositionMs = effectiveEndPosMs,
                            knownStreamDurationMs = lastKnownStreamDurationMs,
                            catalogDurationMs = originalCatalogDurationMs,
                            alreadyRecovered = recoveredPrematureEofForSeq == currentTrackSeq,
                        )
                    ) {
                        val activeEntry = activeEndEntry
                        val resumePos = effectiveEndPosMs.coerceAtLeast(0L)
                        val expectedSeq = currentTrackSeq
                        recoveredPrematureEofForSeq = expectedSeq
                        removeAudioCacheKey(applicationContext, activeEntry?.cacheKey)
                        cancelRecoveryFallback()
                        MainActivity.ensureWebViewAwakeForPlayback()
                        acquireBriefTransitionWakeLock()
                        scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                        bridgeListener?.onPlaybackRecoveryNeeded(
                            reason = "premature_eof",
                            positionMs = resumePos,
                            errorCode = "PREMATURE_EOF",
                            message = "音訊流提前中斷，正在原地續播",
                            trackSeq = expectedSeq,
                        )
                        val fallback = Runnable {
                            if (expectedSeq != currentTrackSeq || !isPlayerReady() || deckIdx != activeDeckIndex) return@Runnable
                            launchNativeAutonomousRecoveryOrAdvance(
                                expectedSeq = expectedSeq,
                                resumePosMs = resumePos,
                                isStartOfTrack = false,
                                preferSkipOnFailure = false,
                                errorCode = "PREMATURE_EOF",
                                errMsg = "音訊流提前中斷，已暫停在當前進度",
                            )
                        }
                        recoveryFallbackRunnable = fallback
                        mainHandler.postDelayed(fallback, RECOVERY_FALLBACK_TIMEOUT_MS)
                        return
                    }
                    MainActivity.ensureWebViewAwakeForPlayback()
                    if (sleepTimerMode == "track") {
                        sleepTimerMode = "off"
                        sleepDeadlineElapsedMs = 0L
                        cancelSleepTimerCallbacksAndAlarm()
                        cancelEofAutonomousFallback()
                        abandonServiceAudioFocus()
                        releaseContinuousPlaybackLocks()
                        stopTimeTicker()
                        PlaybackFlightRecorder.record(applicationContext, "SLEEP_TRACK_EOF_PAUSE", "seq=$currentTrackSeq")
                        bridgeListener?.onStateChange(false, false, false, currentTrackSeq)
                        bridgeListener?.onSleepTimerEnded("track")
                        forceRefreshNotification()
                        syncWidgetState()
                        return
                    }
                    acquireBriefTransitionWakeLock()
                    // Bug 4 Fix: Keep WakeLock + WifiLock alive for 45s grace during EOF track transition
                    // so ColorOS/OriginOS Doze cannot freeze sockets before the next song resolves!
                    scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                    // Background Doze safety: if dual-deck mode or EOF hits with queued tracks still buffered natively,
                    // advance immediately instead of waiting on a suspended WebView JS timer!
                    if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE && advanceToQueuedNextNative(preferCrossfade = false)) {
                        PlaybackFlightRecorder.record(applicationContext, "EOF_ADVANCE_QUEUED", "seq=$currentTrackSeq")
                        return
                    }
                    val endedSeq = currentTrackSeq
                    PlaybackFlightRecorder.record(
                        applicationContext,
                        "STATE_ENDED",
                        "seq=$endedSeq, queued=${queuedTracks.size}, catalog=${nativeQueueCatalog.size}, screenOn=$isScreenOn",
                    )
                    bridgeListener?.onStateChange(false, false, true, endedSeq)
                    syncWidgetState()
                    // Autonomous pure-Kotlin fallback: if WebView JS is frozen by aggressive OEM ROM
                    // and doesn't advance within 2.5s, resolve & play the next catalog/FM track natively!
                    if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE) {
                        scheduleEofAutonomousFallback(endedSeq)
                        forceRefreshNotification()
                    }
                } else {
                    bridgeListener?.onStateChange(effectiveIsPlaying(), buffering, false, currentTrackSeq)
                    if (playbackState == Player.STATE_READY) {
                        retriedCurrentError = false
                        consecutiveNativeSkips = 0
                        nativeNetworkRetryAttempts = 0
                        val dur = player.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: 0L
                        val pos = player.currentPosition.coerceAtLeast(0L)
                        lastPlayingPositionMs = pos
                        if (dur > 0L) {
                            lastKnownStreamDurationMs = dur
                        }
                        emitActiveAudioSpecFromPlayer(player)

                        // Kick off background probe for cached/local active track if not stored yet
                        val deckObj = decks[deckIdx]
                        if (deckObj.profile == null) {
                            val activeEntry = deckObj.currentEntry ?: queuedTracks.firstOrNull()
                            if (activeEntry != null) {
                                scheduleAcousticProbe(activeEntry, deckObj)
                            }
                        }

                        // Detect 30s/60s VIP trial snippets IMMEDIATELY at header load
                        val expectedSeq = currentTrackSeq
                        val curReadyIdx = player.currentMediaItemIndex.coerceAtLeast(0)
                        val activeReadyEntry = queuedTracks.getOrNull(curReadyIdx) ?: queuedTracks.firstOrNull()
                        if (!isLocalAudioUri(activeReadyEntry?.url) &&
                            isUnexpectedShortStream(
                                actualStreamDurationMs = dur,
                                catalogDurationMs = originalCatalogDurationMs,
                                alreadyCheckedOrRecovery = isCurrentLoadRecovery || checkedShortTrialForSeq == expectedSeq,
                            )
                        ) {
                            checkedShortTrialForSeq = expectedSeq
                            val activeEntry = activeReadyEntry
                            removeAudioCacheKey(applicationContext, activeEntry?.cacheKey)
                            cancelFade()
                            cancelRecoveryFallback()
                            player.pause()
                            acquireBriefTransitionWakeLock()
                            scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                            PlaybackFlightRecorder.record(
                                applicationContext,
                                "TRIAL_DETECTED",
                                "seq=$expectedSeq, durMs=$dur, catalogMs=$originalCatalogDurationMs",
                            )
                            bridgeListener?.onPlaybackRecoveryNeeded(
                                reason = "short_trial_stream",
                                positionMs = pos,
                                errorCode = "TRIAL_SNIPPET",
                                message = "檢測到試聽片段，自動切換完整音源",
                                trackSeq = expectedSeq,
                            )
                            // Screen-off safety net: if WebView JS is frozen and doesn't unblock within 3.5s,
                            // auto-skip to the next playable song instead of pausing dead forever!
                            val trialFallback = Runnable {
                                recoveryFallbackRunnable = null
                                if (expectedSeq != currentTrackSeq || !isPlayerReady() || deckIdx != activeDeckIndex) return@Runnable
                                if (player.isPlaying) return@Runnable
                                if (!autoSkipUnplayableEnabled) {
                                    player.pause()
                                    bridgeListener?.onError("TRIAL_SNIPPET", "當前源僅為試聽片段，已停在原曲", expectedSeq)
                                    syncWidgetState()
                                    return@Runnable
                                }
                                PlaybackFlightRecorder.record(applicationContext, "TRIAL_AUTO_SKIP", "seq=$expectedSeq -> advancing")
                                if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE && advanceToQueuedNextNative(preferCrossfade = false)) {
                                    consecutiveNativeSkips += 1
                                    return@Runnable
                                }
                                launchNativeAutonomousNextFromCatalog(
                                    expectedSeq = expectedSeq,
                                    fallbackErrorCode = "TRIAL_SNIPPET",
                                    fallbackErrMsg = "當前為試聽片段且後臺無法解灰，已嘗試切下一首",
                                )
                            }
                            recoveryFallbackRunnable = trialFallback
                            mainHandler.postDelayed(trialFallback, TRIAL_RECOVERY_FALLBACK_TIMEOUT_MS)
                            forceRefreshNotification()
                            return
                        }

                        val meta = currentMetadata
                        if (dur > 0L && meta != null && abs(dur - meta.durationMs) > 2000L) {
                            currentMetadata = meta.copy(durationMs = dur)
                            applyMetadataToActiveItem(currentMetadata!!, currentArtworkBytes)
                        }
                        bridgeListener?.onTimeUpdate(pos, dur, effectiveIsPlaying(), currentTrackSeq)
                    }
                    syncWidgetState()
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                if (deckIdx != activeDeckIndex) {
                    // Isolated standby/fading deck error NEVER touches the active playing track,
                    // AND evicts the dead upcoming track so standbyDeck immediately prepares the next valid song!
                    val failedEntry = decks[deckIdx].currentEntry
                    try {
                        player.stop()
                        player.clearMediaItems()
                    } catch (_: Exception) {
                    }
                    if (deckIdx == fadingOutDeckIndex) {
                        fadingOutDeckIndex = -1
                    } else {
                        decks[deckIdx].currentEntry = null
                        decks[deckIdx].profile = null
                        if (failedEntry != null) {
                            removeAudioCacheKey(applicationContext, failedEntry.cacheKey)
                            val dropIdx = queuedTracks.indexOfFirst { idxEntry ->
                                idxEntry.mediaId == failedEntry.mediaId && idxEntry !== queuedTracks.firstOrNull()
                            }
                            if (dropIdx > 0) {
                                queuedTracks.removeAt(dropIdx)
                                rebuildItemHeaderRegistry()
                                applyUpcomingQueuePlan()
                            }
                            bridgeListener?.onPlaybackRecoveryNeeded(
                                reason = "upcoming_dropped",
                                positionMs = lastPlayingPositionMs.coerceAtLeast(0L),
                                errorCode = error.errorCodeName,
                                message = error.message ?: "預載入曲目不可用，已自動順延",
                                trackSeq = currentTrackSeq,
                            )
                        }
                    }
                    return
                }
                val curIdx = player.currentMediaItemIndex.coerceAtLeast(0)
                val activeEntry = queuedTracks.getOrNull(curIdx) ?: queuedTracks.firstOrNull()
                val savedPosMs = player.currentPosition.takeIf { it > 0L } ?: lastPlayingPositionMs.coerceAtLeast(0L)
                val hasUpcoming = player.mediaItemCount > curIdx + 1
                val failingSpec = extractFailingDataSpec(error)
                val expectedSeq = currentTrackSeq

                // STAGE 1: Isolate pre-buffering errors from upcoming tracks so a bad Track B
                // NEVER aborts or skips Track A at ~4/5 progress!
                if (isUpcomingPreloadError(
                        failingUri = failingSpec?.uri?.toString(),
                        failingKey = failingSpec?.key,
                        activeUri = activeEntry?.url,
                        activeKey = activeEntry?.cacheKey,
                        hasUpcomingItems = hasUpcoming,
                        alreadyIsolated = isolatedUpcomingForSeq == expectedSeq,
                        savedPositionMs = savedPosMs,
                        knownStreamDurationMs = lastKnownStreamDurationMs,
                    )
                ) {
                    isolatedUpcomingForSeq = expectedSeq
                    cancelRetry()
                    cancelRecoveryFallback()
                    isExplicitLoading = true
                    try {
                        if (player.mediaItemCount > curIdx + 1) {
                            player.removeMediaItems(curIdx + 1, player.mediaItemCount)
                        }
                        if (curIdx + 1 < player.mediaItemCount) {
                            player.removeMediaItem(curIdx + 1)
                        }
                        if (curIdx + 1 < queuedTracks.size) {
                            queuedTracks.removeAt(curIdx + 1)
                        }
                        rebuildItemHeaderRegistry()
                        player.seekTo(curIdx, savedPosMs)
                        player.prepare()
                        player.play()
                    } catch (_: Exception) {
                    } finally {
                        isExplicitLoading = false
                    }
                    bridgeListener?.onPlaybackRecoveryNeeded(
                        reason = "upcoming_dropped",
                        positionMs = savedPosMs,
                        errorCode = error.errorCodeName,
                        message = error.message ?: "下一首預載入異常，已隔離保護當前曲目",
                        trackSeq = expectedSeq,
                    )
                    return
                }

                // STAGE 2: Current track itself hit a stream/CDN/cache failure.
                MainActivity.ensureWebViewAwakeForPlayback()
                removeAudioCacheKey(applicationContext, activeEntry?.cacheKey)
                cancelRetry()
                cancelRecoveryFallback()
                cancelEofAutonomousFallback()
                acquireBriefTransitionWakeLock()
                scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                val isAuthExpired = isHttpAuthOrExpiredError(error)
                try {
                    okHttpClient.connectionPool.evictAll()
                } catch (_: Exception) {
                }
                val isLanNas = activeEntry?.url?.let { LanStreamDataSource.isLanNasStreamUri(Uri.parse(it)) } == true
                val invalidCodeEx = generateSequence<Throwable>(error) { it.cause }
                    .filterIsInstance<HttpDataSource.InvalidResponseCodeException>()
                    .firstOrNull()
                val errMsg = if (isLanNas && invalidCodeEx != null) {
                    "PC NAS HTTP ${invalidCodeEx.responseCode}: ${invalidCodeEx.responseMessage ?: "連線異常"}"
                } else if (error.errorCode == PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED ||
                    error.errorCode == PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES ||
                    error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
                    error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED
                ) {
                    // AC3/E-AC3/ALAC etc. rely on the device MediaCodec; many devices ship
                    // no AC3/ALAC decoder, so say so honestly instead of a generic failure.
                    "此裝置不支援此音訊格式的解碼（AC3／E-AC3／ALAC 等需裝置內建解碼器），無法播放此曲目"
                } else {
                    error.message ?: "音訊流載入中斷"
                }
                PlaybackFlightRecorder.record(
                    applicationContext,
                    "PLAYER_ERROR",
                    "seq=$expectedSeq, code=${error.errorCodeName}, posMs=$savedPosMs, auth=$isAuthExpired, lanNas=$isLanNas",
                )
                bridgeListener?.onPlaybackRecoveryNeeded(
                    reason = "stream_error",
                    positionMs = savedPosMs,
                    errorCode = if (isLanNas && invalidCodeEx != null) "LAN_NAS_HTTP_${invalidCodeEx.responseCode}" else error.errorCodeName,
                    message = errMsg,
                    trackSeq = expectedSeq,
                )

                // For LAN PC NAS streams, do not blindly fall back to KuGou native resolver; let JS handle token refresh / clean stop.
                if (isLanNas) {
                    scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                    syncWidgetState()
                    return
                }

                val isLocalEntry = isLocalAudioUri(activeEntry?.url)
                val errorClass = classifyPlaybackErrorClass(
                    errorCode = error.errorCodeName,
                    message = listOfNotNull(
                        invalidCodeEx?.let { "HTTP ${it.responseCode}" },
                        errMsg,
                    ).joinToString(" "),
                    isLocalTrack = isLocalEntry,
                )
                if (isLocalEntry) {
                    // Soft/hard adaptation: a hardware decoder init/decode
                    // failure must not end playback. Mark the mime as
                    // software-forced and retry the same track in place so
                    // track selection re-runs and picks the FFmpeg renderer.
                    val isDecoderFailure =
                        error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
                            error.errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED ||
                            error.errorCode == PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES
                    if (isDecoderFailure && DecoderAdaptation.ffmpegAvailable()) {
                        val failedMime = player.currentTracks.groups
                            .firstOrNull { it.type == C.TRACK_TYPE_AUDIO }
                            ?.getTrackFormat(0)?.sampleMimeType
                        if (DecoderAdaptation.markHardDecodeFailed(failedMime)) {
                            PlaybackFlightRecorder.record(
                                applicationContext,
                                "DECODER_SOFT_FALLBACK",
                                "seq=$expectedSeq, mime=$failedMime, code=${error.errorCodeName}",
                            )
                            try {
                                player.seekTo(curIdx, savedPosMs)
                                player.prepare()
                                player.play()
                            } catch (_: Exception) {
                            }
                            scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                            syncWidgetState()
                            return
                        }
                    }
                    // Local file error (SAF permission / SD / moved file / decode):
                    // JS recovery reloads the file itself once, then stops on the
                    // same track. Native layer must never advance or resolve an
                    // online matched stream as a replacement.
                    val localFallback = Runnable {
                        if (expectedSeq != currentTrackSeq || !isPlayerReady() || deckIdx != activeDeckIndex) return@Runnable
                        if (player.isPlaying) return@Runnable
                        player.pause()
                        // Decode-unsupported must surface its real reason, not
                        // the generic moved-file message. Still stops on the
                        // same track; never advances.
                        val isDecodeUnsupported = classifyPlaybackErrorClass(
                            errorCode = error.errorCodeName,
                            message = errMsg,
                            isLocalTrack = false,
                        ) == "decode_unsupported"
                        bridgeListener?.onError(
                            if (isDecodeUnsupported) "DECODE_UNSUPPORTED" else "LOCAL_FILE_ERROR",
                            if (isDecodeUnsupported) errMsg else "本地檔案讀取失敗，已停在原曲（檔案可能已被移動或權限失效，點播放重試）",
                            expectedSeq,
                        )
                        syncWidgetState()
                    }
                    recoveryFallbackRunnable = localFallback
                    mainHandler.postDelayed(localFallback, RECOVERY_FALLBACK_TIMEOUT_MS)
                    scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                    syncWidgetState()
                    return
                }

                val isStartOfTrack = isStartOfTrackFailure(savedPosMs)
                val fallback = Runnable {
                    if (expectedSeq != currentTrackSeq || !isPlayerReady() || deckIdx != activeDeckIndex) return@Runnable
                    // Never blindly replay a dead 401/403/410 CDN URL; only retry same URL once on transient mid-song I/O drops.
                    if (!isAuthExpired && !isStartOfTrack && !retriedCurrentError && savedPosMs >= START_OF_TRACK_FAILURE_MS) {
                        retriedCurrentError = true
                        isExplicitLoading = true
                        try {
                            player.seekTo(curIdx, savedPosMs)
                            player.prepare()
                            player.play()
                        } catch (_: Exception) {
                        } finally {
                            isExplicitLoading = false
                        }
                        return@Runnable
                    }
                    launchNativeAutonomousRecoveryOrAdvance(
                        expectedSeq = expectedSeq,
                        resumePosMs = savedPosMs,
                        isStartOfTrack = isStartOfTrack,
                        preferSkipOnFailure = shouldNativeAutoSkip(
                            errorClass,
                            isStartOfTrack,
                            autoSkipUnplayableEnabled,
                            consecutiveNativeSkips,
                        ),
                        errorCode = error.errorCodeName,
                        errMsg = errMsg,
                        errorClass = errorClass,
                    )
                }
                recoveryFallbackRunnable = fallback
                mainHandler.postDelayed(fallback, RECOVERY_FALLBACK_TIMEOUT_MS)
            }
        })

        val forwardingPlayer = object : ForwardingPlayer(player) {
            override fun getPlaybackState(): Int {
                val raw = super.getPlaybackState()
                // FGS Shield: keep Media3 MediaNotificationManager in foreground (STATE_BUFFERING)
                // during brief autonomous track-switch / recovery windows so Android 12-16 never
                // calls stopForeground() and fails with ForegroundServiceStartNotAllowedException!
                if ((raw == Player.STATE_ENDED || raw == Player.STATE_IDLE) && isBackgroundTransitionActive()) {
                    return Player.STATE_BUFFERING
                }
                return raw
            }

            override fun getDuration(): Long {
                val raw = super.getDuration()
                if (raw != C.TIME_UNSET && raw > 0L) return raw
                return currentMetadata?.durationMs?.takeIf { it > 0L } ?: C.TIME_UNSET
            }

            override fun isCurrentMediaItemSeekable(): Boolean {
                return super.isCurrentMediaItemSeekable() || (currentMetadata?.durationMs ?: 0L) > 0L
            }

            override fun hasNextMediaItem(): Boolean {
                return super.hasNextMediaItem() || nativeQueueCatalog.size > 1 || queuedTracks.size > 1
            }

            override fun hasPreviousMediaItem(): Boolean {
                return super.hasPreviousMediaItem() ||
                    previousTracksHistory.isNotEmpty() ||
                    nativeQueueCatalog.size > 1 ||
                    queuedTracks.size > 1
            }

            override fun getAvailableCommands(): Player.Commands {
                return super.getAvailableCommands().buildUpon()
                    .add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                    .add(Player.COMMAND_SEEK_TO_NEXT)
                    .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                    .add(Player.COMMAND_SEEK_TO_PREVIOUS)
                    .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                    .build()
            }

            override fun isCommandAvailable(command: Int): Boolean {
                return when (command) {
                    Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_NEXT,
                    Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                    -> true
                    else -> super.isCommandAvailable(command)
                }
            }

            override fun seekToNext() {
                handleSkipNextNative()
            }

            override fun seekToNextMediaItem() {
                handleSkipNextNative()
            }

            override fun seekToPrevious() {
                handleSkipPreviousNative()
            }

            override fun seekToPreviousMediaItem() {
                handleSkipPreviousNative()
            }
        }

        return PlaybackDeck(
            deckIndex = deckIdx,
            slotName = slotName,
            dsp = dsp,
            sink = checkNotNull(deckSink) { "audio sink not built for deck $deckIdx" },
            switchingSink = deckSwitchingSink,
            player = player,
            sessionForwardingPlayer = forwardingPlayer,
        )
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? {
        return mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val keepAlive = isPlayerReady() && (effectiveIsPlaying() || isBackgroundTransitionActive())
        PlaybackFlightRecorder.record(applicationContext, "TASK_REMOVED", "keepAlive=$keepAlive")
        if (!keepAlive) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        runCatching { upnpRendererServer?.stop() }
        runCatching { processedStreamServer.stopAll() }
        runCatching { chromecastController.stop() }
        PlaybackFlightRecorder.record(applicationContext, "SERVICE_DESTROY", "seq=$currentTrackSeq")
        resetTrackVariantStateForNewTrack()
        cancelFade()
        cancelRetry()
        cancelRecoveryFallback()
        cancelEofAutonomousFallback()
        cancelDelayedLockRelease()
        cancelSleepTimerCallbacksAndAlarm()
        sleepTimerMode = "off"
        sleepDeadlineElapsedMs = 0L
        upcomingPrecacheJob?.cancel()
        nativeAutonomousJob?.cancel()
        proactiveLookaheadJob?.cancel()
        clearSeekFallbackState(deleteFile = true)
        abandonServiceAudioFocus()
        releaseContinuousPlaybackLocks()
        releaseTransitionWakeLock()
        stopTimeTicker()
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Exception) {
        }
        try {
            unregisterReceiver(screenStateReceiver)
        } catch (_: Exception) {
        }
        unregisterExternalAudioRouteMonitor()
        unregisterUsbDetachReceiver()
        usbWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        usbWatchdogRunnable = null
        runCatching { usbAudioManager.closeStream() }
        serviceScope.cancel()
        artworkMemoryCache.evictAll()
        artworkInFlight.clear()
        DesktopLyricsOverlayManager.detach()
        colorOsLyricsPublisher?.release()
        colorOsLyricsPublisher = null
        externalLyricsBridge?.release()
        externalLyricsBridge = null
        if (activeService === this) activeService = null
        mediaSession?.release()
        mediaSession = null
        if (::decks.isInitialized) {
            for (deck in decks) {
                try {
                    deck.player.release()
                } catch (_: Exception) {
                }
            }
        }
        itemHeadersByKey.clear()
        super.onDestroy()
    }

    private fun isBackgroundTransitionActive(): Boolean {
        return delayedLockReleaseRunnable != null ||
            recoveryFallbackRunnable != null ||
            eofAutonomousRunnable != null ||
            nativeAutonomousJob?.isActive == true ||
            proactiveLookaheadJob?.isActive == true
    }

    private fun cancelDelayedLockRelease() {
        delayedLockReleaseRunnable?.let { mainHandler.removeCallbacks(it) }
        delayedLockReleaseRunnable = null
    }

    private fun scheduleDelayedLockRelease(delayMs: Long = BACKGROUND_LOCK_GRACE_MS) {
        cancelDelayedLockRelease()
        val r = Runnable {
            delayedLockReleaseRunnable = null
            if (!isCurrentlyActive()) {
                releaseContinuousPlaybackLocks()
                stopTimeTicker()
                forceRefreshNotification()
            }
        }
        delayedLockReleaseRunnable = r
        mainHandler.postDelayed(r, delayMs.coerceAtLeast(1_000L))
    }

    private fun cancelEofAutonomousFallback() {
        eofAutonomousRunnable?.let { mainHandler.removeCallbacks(it) }
        eofAutonomousRunnable = null
    }

    private fun acquireContinuousPlaybackLocks() {
        cancelDelayedLockRelease()
        try {
            if (playbackWakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                playbackWakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PureTone:BackgroundAudio")?.apply {
                    setReferenceCounted(false)
                }
            }
            // Bounded 15-minute safety lease refreshed on every play/transition/lookahead;
            // avoids multi-hour OEM high-drain WakeLock alerts while keeping transitions rock-solid.
            playbackWakeLock?.acquire(15 * 60 * 1000L)
        } catch (_: Exception) {
        }
        try {
            if (playbackWifiLock == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                @Suppress("DEPRECATION")
                val mode = WifiManager.WIFI_MODE_FULL_HIGH_PERF
                playbackWifiLock = wm?.createWifiLock(mode, "PureTone:AudioStreamWifi")?.apply {
                    setReferenceCounted(false)
                }
            }
            if (playbackWifiLock?.isHeld == false) {
                playbackWifiLock?.acquire()
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseContinuousPlaybackLocks() {
        try {
            if (playbackWakeLock?.isHeld == true) {
                playbackWakeLock?.release()
            }
        } catch (_: Exception) {
        }
        try {
            if (playbackWifiLock?.isHeld == true) {
                playbackWifiLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun acquireBriefTransitionWakeLock() {
        try {
            if (transitionWakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                transitionWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PureTone:TrackTransition").apply {
                    setReferenceCounted(false)
                }
            }
            transitionWakeLock?.acquire(10_000L)
        } catch (_: Exception) {
        }
    }

    private fun releaseTransitionWakeLock() {
        try {
            if (transitionWakeLock?.isHeld == true) {
                transitionWakeLock?.release()
            }
        } catch (_: Exception) {
        }
        transitionWakeLock = null
    }

    private fun isScreenInteractive(): Boolean {
        return try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm?.isInteractive ?: true
        } catch (_: Exception) {
            true
        }
    }

    private fun forceRefreshNotification() {
        val session = mediaSession ?: return
        try {
            onUpdateNotification(session, true)
        } catch (_: Exception) {
        }
    }

    private fun refreshCustomNotificationButtons() {
        val session = mediaSession ?: return
        val modeIcon = resolvePlayModeCommandIcon(currentPlayMode)
        val modeLabel = resolvePlayModeLabel(currentPlayMode)
        val heartIcon = if (isCurrentFavorite) {
            CommandButton.ICON_HEART_FILLED
        } else {
            CommandButton.ICON_HEART_UNFILLED
        }
        // Full 5-slot Android 13-17 system lock-screen media card:
        // [PlayMode (SLOT_BACK_SECONDARY)] [Previous] [Play/Pause] [Next] [Heart (SLOT_FORWARD_SECONDARY)]
        val modeButton = CommandButton.Builder(modeIcon)
            .setDisplayName(modeLabel)
            .setSessionCommand(CMD_CYCLE_PLAY_MODE)
            .setSlots(CommandButton.SLOT_BACK_SECONDARY)
            .build()
        val favButton = CommandButton.Builder(heartIcon)
            .setDisplayName(if (isCurrentFavorite) "取消收藏" else "收藏收藏")
            .setSessionCommand(CMD_TOGGLE_FAVORITE)
            .setSlots(CommandButton.SLOT_FORWARD_SECONDARY)
            .build()

        val buttons = ImmutableList.of(modeButton, favButton)
        session.setMediaButtonPreferences(buttons)
        session.setCustomLayout(buttons)
        forceRefreshNotification()
    }

    private fun ensureMediaNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            for (legacyId in LEGACY_NOTIFICATION_CHANNELS) {
                try {
                    nm.deleteNotificationChannel(legacyId)
                } catch (_: Exception) {
                }
            }
            val channel = NotificationChannel(
                MEDIA_CHANNEL_ID,
                "迷音 · MIYIN 音樂播控",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "用於在鎖屏介面與通知中心展示播放曲目與快捷播控"
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun cancelFade() {
        fadeRunnable?.let { mainHandler.removeCallbacks(it) }
        fadeRunnable = null
    }

    private fun cancelRetry() {
        retryRunnable?.let { mainHandler.removeCallbacks(it) }
        retryRunnable = null
    }

    private fun cancelRecoveryFallback() {
        recoveryFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        recoveryFallbackRunnable = null
    }

    private fun registerItemHeaders(entry: QueuedTrackEntry) {
        val snapshot = HashMap<String, String>(entry.headers)
        if (!entry.cacheKey.isNullOrBlank()) {
            itemHeadersByKey["ck:${entry.cacheKey}"] = snapshot
        }
        if (entry.url.isNotBlank()) {
            itemHeadersByKey["uri:${entry.url}"] = snapshot
        }
    }

    private fun rebuildItemHeaderRegistry() {
        itemHeadersByKey.clear()
        for (entry in queuedTracks) {
            registerItemHeaders(entry)
        }
    }

    private fun lookupItemHeaders(cacheKey: String?, uri: String?): Map<String, String> {
        if (!cacheKey.isNullOrBlank()) {
            itemHeadersByKey["ck:$cacheKey"]?.let { return it }
        }
        if (!uri.isNullOrBlank()) {
            itemHeadersByKey["uri:$uri"]?.let { return it }
        }
        return emptyMap()
    }

    private fun extractFailingDataSpec(error: PlaybackException): DataSpec? {
        var cur: Throwable? = error.cause
        var guard = 0
        while (cur != null && guard < 10) {
            if (cur is HttpDataSource.HttpDataSourceException) {
                return cur.dataSpec
            }
            cur = cur.cause
            guard += 1
        }
        return null
    }

    private fun isHttpAuthOrExpiredError(error: PlaybackException): Boolean {
        var cur: Throwable? = error.cause
        var guard = 0
        while (cur != null && guard < 10) {
            if (cur is HttpDataSource.InvalidResponseCodeException) {
                val code = cur.responseCode
                if (code == 401 || code == 403 || code == 404 || code == 410) return true
            }
            cur = cur.cause
            guard += 1
        }
        return false
    }

    private fun findCatalogTrackForEntry(entry: QueuedTrackEntry?): Pair<Int, NativeCatalogTrack>? {
        if (entry == null || nativeQueueCatalog.isEmpty()) return null
        if (entry.queueIndex in nativeQueueCatalog.indices) {
            val candidate = nativeQueueCatalog[entry.queueIndex]
            if (entry.songId.isBlank() || candidate.id == entry.songId || candidate.hash.equals(entry.hash, ignoreCase = true)) {
                return entry.queueIndex to candidate
            }
        }
        if (entry.songId.isNotBlank()) {
            val idx = nativeQueueCatalog.indexOfFirst { it.id == entry.songId }
            if (idx >= 0) return idx to nativeQueueCatalog[idx]
        }
        if (entry.hash.isNotBlank()) {
            val idx = nativeQueueCatalog.indexOfFirst { it.hash.equals(entry.hash, ignoreCase = true) }
            if (idx >= 0) return idx to nativeQueueCatalog[idx]
        }
        return null
    }

    private fun pickNextCatalogIndex(fromIndex: Int): Int {
        val total = nativeQueueCatalog.size
        if (total <= 0) return -1
        return when (currentPlayMode) {
            "repeat-one" -> fromIndex.coerceIn(0, total - 1)
            "shuffle" -> {
                if (total == 1) 0
                else {
                    val candidate = ((fromIndex + 1 + (System.nanoTime().toInt() and 0x7FFFFFFF) % (total - 1)) % total)
                    if (candidate == fromIndex) (fromIndex + 1) % total else candidate
                }
            }
            "fm" -> {
                val next = fromIndex + 1
                if (next < total) next else -1
            }
            else -> {
                if (fromIndex < 0) 0 else (fromIndex + 1) % total
            }
        }
    }

    private fun scheduleEofAutonomousFallback(expectedSeq: Int) {
        cancelEofAutonomousFallback()
        val r = Runnable {
            eofAutonomousRunnable = null
            if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@Runnable
            // Fix RC-1: ExoPlayer keeps playWhenReady == true on STATE_ENDED!
            if (!shouldRunEofAutonomousFallback(
                    isPlaying = exoPlayer.isPlaying,
                    playWhenReady = exoPlayer.playWhenReady,
                    playbackState = exoPlayer.playbackState,
                )
            ) {
                return@Runnable
            }
            PlaybackFlightRecorder.record(
                applicationContext,
                "EOF_FALLBACK_RUN",
                "seq=$expectedSeq, state=${exoPlayer.playbackState}, catalog=${nativeQueueCatalog.size}",
            )
            launchNativeAutonomousNextFromCatalog(expectedSeq)
        }
        eofAutonomousRunnable = r
        mainHandler.postDelayed(r, 2_500L)
    }

    /**
     * Proactive 35s Native Lookahead: resolves the next catalog/FM track BEFORE Track N reaches
     * STATE_ENDED and appends it straight into `exoPlayer`, preventing Media3 from ever leaving
     * foreground or pausing between tracks during screen-off playback.
     */
    private fun launchProactiveNativeLookahead(expectedSeq: Int, replaceStaleSecond: Boolean) {
        if (proactiveLookaheadJob?.isActive == true) return
        val sessionSnap = nativeSession
        val playModeSnap = currentPlayMode
        val curEntry = queuedTracks.firstOrNull()
        val curIdx = curEntry?.queueIndex?.takeIf { it in nativeQueueCatalog.indices } ?: nativeQueueCursor
        val catalogSnapshot = nativeQueueCatalog.toList()

        acquireBriefTransitionWakeLock()
        acquireContinuousPlaybackLocks()

        proactiveLookaheadJob = serviceScope.launch {
            var workingCatalog = catalogSnapshot
            if (playModeSnap == "fm" &&
                (workingCatalog.isEmpty() || curIdx + 3 >= workingCatalog.size) &&
                sessionSnap.hasValidDeviceIdentity()
            ) {
                val lastTrack = workingCatalog.lastOrNull()
                val fetched = NativeTrackResolver.fetchNextFmBatch(okHttpClient, sessionSnap, lastTrack)
                if (fetched.isNotEmpty()) {
                    val existingIds = workingCatalog.map { it.id }.toHashSet()
                    val deduped = fetched.filter { it.id.isNotBlank() && existingIds.add(it.id) }
                    if (deduped.isNotEmpty()) {
                        workingCatalog = workingCatalog + deduped
                        mainHandler.post {
                            nativeQueueCatalog.addAll(deduped)
                            nativeAppendedFmTracks.addAll(deduped)
                        }
                    }
                }
            }
            if (workingCatalog.isEmpty()) return@launch

            var tries = 0
            var probeIdx = curIdx
            while (tries < MAX_CONSECUTIVE_NATIVE_SKIPS && tries < workingCatalog.size) {
                val nextIdx = when (playModeSnap) {
                    "shuffle" -> {
                        if (workingCatalog.size == 1) 0
                        else ((probeIdx + 1 + tries + (System.nanoTime().toInt() and 0x7FFFFFFF) % (workingCatalog.size - 1)) % workingCatalog.size)
                    }
                    "fm" -> {
                        val candidate = probeIdx + 1
                        if (candidate < workingCatalog.size) candidate else -1
                    }
                    else -> if (probeIdx < 0) 0 else (probeIdx + 1) % workingCatalog.size
                }
                if (nextIdx !in workingCatalog.indices) break
                probeIdx = nextIdx
                tries += 1

                val candidateTrack = workingCatalog[nextIdx]
                val resolved = NativeTrackResolver.resolveFreshTrackUrl(
                    client = okHttpClient,
                    track = candidateTrack,
                    session = sessionSnap,
                    appContext = applicationContext,
                    allowTrial = false,
                )
                if (resolved != null && resolved.url.isNotBlank()) {
                    val freshEntry = QueuedTrackEntry(
                        mediaId = makeUniqueMediaId(expectedSeq + 1, nextIdx, candidateTrack.toMetadataPayload()),
                        queueIndex = nextIdx,
                        url = resolved.url,
                        headers = emptyMap(),
                        metadata = candidateTrack.toMetadataPayload().copy(
                            durationMs = if (resolved.durationMs > 0L) resolved.durationMs else candidateTrack.durationMs,
                        ),
                        cacheKey = resolved.cacheKey,
                        resolvedAtMs = System.currentTimeMillis(),
                        songId = candidateTrack.id,
                        hash = candidateTrack.hash,
                        albumId = candidateTrack.albumId,
                        mixSongId = candidateTrack.mixSongId,
                    )
                    mainHandler.post {
                        if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                        if (replaceStaleSecond && queuedTracks.size >= 2) {
                            queuedTracks[1] = freshEntry
                        } else if (queuedTracks.size < 2) {
                            queuedTracks.add(freshEntry)
                        } else {
                            return@post
                        }
                        rebuildItemHeaderRegistry()
                        applyUpcomingQueuePlan()
                        PlaybackFlightRecorder.record(
                            applicationContext,
                            "LOOKAHEAD_OK",
                            "seq=$expectedSeq -> qIdx=$nextIdx (${candidateTrack.title}), q=${resolved.quality}",
                        )
                    }
                    return@launch
                }
            }
            PlaybackFlightRecorder.record(
                applicationContext,
                "LOOKAHEAD_MISS",
                "seq=$expectedSeq, tries=$tries, hasSession=${sessionSnap.hasValidDeviceIdentity()}",
            )
        }
    }

    private fun launchNativeAutonomousRecoveryOrAdvance(
        expectedSeq: Int,
        resumePosMs: Long,
        isStartOfTrack: Boolean,
        preferSkipOnFailure: Boolean,
        errorCode: String,
        errMsg: String,
        errorClass: String = "unknown",
    ) {
        nativeAutonomousJob?.cancel()
        val activeEntry = queuedTracks.firstOrNull()
        if (isLocalAudioUri(activeEntry?.url) || errorClass == "local") {
            // Local files play the file itself; never online-match or advance.
            mainHandler.post {
                if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                bridgeListener?.onError(errorCode, errMsg, expectedSeq)
                syncWidgetState()
            }
            return
        }
        val catalogMatch = findCatalogTrackForEntry(activeEntry)
        val fallbackTrack = catalogMatch?.second ?: activeEntry?.takeIf { it.hash.isNotBlank() }?.let { e ->
            NativeCatalogTrack(
                id = e.songId.ifBlank { e.mediaId },
                hash = e.hash,
                title = e.metadata.title,
                artist = e.metadata.artist,
                album = e.metadata.album,
                coverUrl = e.metadata.coverUrl,
                durationMs = e.metadata.durationMs,
                albumId = e.albumId,
                mixSongId = e.mixSongId,
            )
        }
        val curCatalogIdx = catalogMatch?.first
            ?: activeEntry?.queueIndex?.takeIf { it in nativeQueueCatalog.indices }
            ?: nativeQueueCursor
        val sessionSnap = nativeSession

        nativeAutonomousJob = serviceScope.launch {
            // Step 1: Attempt pure-Kotlin in-place fresh URL resolution for current track (incl. SimpleCache!)
            if (fallbackTrack != null) {
                val fresh = NativeTrackResolver.resolveFreshTrackUrl(
                    client = okHttpClient,
                    track = fallbackTrack,
                    session = sessionSnap,
                    appContext = applicationContext,
                    allowTrial = false,
                )
                if (fresh != null && fresh.url.isNotBlank()) {
                    mainHandler.post {
                        if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                        val nextSeq = currentTrackSeq + 1
                        loadTrack(
                            url = fresh.url,
                            headers = emptyMap(),
                            metadata = fallbackTrack.toMetadataPayload().copy(
                                durationMs = if (fresh.durationMs > 0L) fresh.durationMs else fallbackTrack.durationMs,
                            ),
                            autoPlay = true,
                            trackSeq = nextSeq,
                            cacheKey = fresh.cacheKey,
                            queueIndex = curCatalogIdx,
                            startPositionMs = if (isStartOfTrack) 0L else resumePosMs,
                            isRecovery = true,
                            resolvedAtMs = System.currentTimeMillis(),
                            songId = fallbackTrack.id,
                            hash = fallbackTrack.hash,
                            albumId = fallbackTrack.albumId,
                            mixSongId = fallbackTrack.mixSongId,
                        )
                        bridgeListener?.onNativeTrackAdvanced(curCatalogIdx, nextSeq)
                    }
                    return@launch
                }
            }

            // Step 2: Only a confirmed-unplayable start-of-track failure with the
            // user setting on may advance. Mid-song, network, local and unknown
            // errors stay on the same track; network errors retry in place with
            // exponential backoff (1/2/4/8/15s, max 5) before pausing.
            val mayAdvance = preferSkipOnFailure && shouldNativeAutoSkip(
                errorClass,
                isStartOfTrack,
                autoSkipUnplayableEnabled,
                consecutiveNativeSkips,
            )
            if (!mayAdvance) {
                if ((errorClass == "network" || errorClass == "unknown") &&
                    nativeNetworkRetryAttempts < MAX_NATIVE_NETWORK_RETRIES
                ) {
                    nativeNetworkRetryAttempts += 1
                    val delayMs = nativeNetworkBackoffMs(nativeNetworkRetryAttempts)
                    mainHandler.postDelayed({
                        if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@postDelayed
                        launchNativeAutonomousRecoveryOrAdvance(
                            expectedSeq = expectedSeq,
                            resumePosMs = resumePosMs,
                            isStartOfTrack = isStartOfTrack,
                            preferSkipOnFailure = false,
                            errorCode = errorCode,
                            errMsg = errMsg,
                            errorClass = errorClass,
                        )
                    }, delayMs)
                    return@launch
                }
                mainHandler.post {
                    if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                    scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                    bridgeListener?.onError(errorCode, errMsg, expectedSeq)
                    syncWidgetState()
                }
                return@launch
            }

            // Step 3: Start-of-track (< 5s) failure — try queued valid track first, then autonomous catalog/FM advance
            mainHandler.post {
                if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                if (consecutiveNativeSkips < MAX_CONSECUTIVE_NATIVE_SKIPS &&
                    exoPlayer.repeatMode != Player.REPEAT_MODE_ONE &&
                    advanceToQueuedNextNative(preferCrossfade = false)
                ) {
                    consecutiveNativeSkips += 1
                    return@post
                }
                launchNativeAutonomousNextFromCatalog(expectedSeq, errorCode, errMsg)
            }
        }
    }

    private fun launchNativeAutonomousNextFromCatalog(
        expectedSeq: Int,
        fallbackErrorCode: String = "NATIVE_QUEUE_EXHAUSTED",
        fallbackErrMsg: String = "後臺自動切歌失敗，請檢查網路連線",
    ) {
        if (consecutiveNativeSkips >= MAX_CONSECUTIVE_NATIVE_SKIPS) {
            scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
            bridgeListener?.onError(fallbackErrorCode, "連續多首曲目暫不可播，已自動暫停", expectedSeq)
            syncWidgetState()
            return
        }
        val sessionSnap = nativeSession
        val playModeSnap = currentPlayMode
        val curEntry = queuedTracks.firstOrNull()
        val curIdx = curEntry?.queueIndex?.takeIf { it in nativeQueueCatalog.indices } ?: nativeQueueCursor
        val catalogSnapshot = nativeQueueCatalog.toList()
        acquireBriefTransitionWakeLock()
        acquireContinuousPlaybackLocks()

        nativeAutonomousJob?.cancel()
        nativeAutonomousJob = serviceScope.launch {
            var workingCatalog = catalogSnapshot
            var baseIdx = curIdx

            // Autonomous Personal FM batch replenishment when WebView is frozen in background!
            if (playModeSnap == "fm" &&
                (workingCatalog.isEmpty() || baseIdx + 2 >= workingCatalog.size) &&
                sessionSnap.hasValidDeviceIdentity()
            ) {
                val lastTrack = workingCatalog.lastOrNull()
                var fetched = NativeTrackResolver.fetchNextFmBatch(okHttpClient, sessionSnap, lastTrack)
                if (fetched.isEmpty()) {
                    // Single transient Doze/network hiccup retry before giving up on continuous marathon playback
                    try {
                        kotlinx.coroutines.delay(900L)
                    } catch (_: Exception) {
                    }
                    fetched = NativeTrackResolver.fetchNextFmBatch(okHttpClient, sessionSnap, lastTrack)
                }
                if (fetched.isNotEmpty()) {
                    val existingIds = workingCatalog.map { it.id }.toHashSet()
                    val deduped = fetched.filter { it.id.isNotBlank() && existingIds.add(it.id) }
                    if (deduped.isNotEmpty()) {
                        val combined = workingCatalog + deduped
                        workingCatalog = combined
                        mainHandler.post {
                            nativeQueueCatalog.addAll(deduped)
                            nativeAppendedFmTracks.addAll(deduped)
                        }
                    }
                }
            }

            if (workingCatalog.isEmpty()) {
                mainHandler.post {
                    if (expectedSeq != currentTrackSeq) return@post
                    scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                    bridgeListener?.onError(fallbackErrorCode, fallbackErrMsg, expectedSeq)
                    syncWidgetState()
                }
                return@launch
            }

            var tries = 0
            var probeIdx = baseIdx
            while (tries < MAX_CONSECUTIVE_NATIVE_SKIPS && tries < workingCatalog.size) {
                val nextIdx = when (playModeSnap) {
                    "shuffle" -> {
                        if (workingCatalog.size == 1) 0
                        else ((probeIdx + 1 + tries + (System.nanoTime().toInt() and 0x7FFFFFFF) % (workingCatalog.size - 1)) % workingCatalog.size)
                    }
                    "fm" -> {
                        val candidate = probeIdx + 1
                        if (candidate < workingCatalog.size) candidate else -1
                    }
                    else -> if (probeIdx < 0) 0 else (probeIdx + 1) % workingCatalog.size
                }
                if (nextIdx !in workingCatalog.indices) break
                probeIdx = nextIdx
                tries += 1

                val candidateTrack = workingCatalog[nextIdx]
                val resolved = NativeTrackResolver.resolveFreshTrackUrl(
                    client = okHttpClient,
                    track = candidateTrack,
                    session = sessionSnap,
                    appContext = applicationContext,
                    allowTrial = false,
                )
                if (resolved != null && resolved.url.isNotBlank()) {
                    val entry = QueuedTrackEntry(
                        mediaId = makeUniqueMediaId(expectedSeq + 1, nextIdx, candidateTrack.toMetadataPayload()),
                        queueIndex = nextIdx,
                        url = resolved.url,
                        headers = emptyMap(),
                        metadata = candidateTrack.toMetadataPayload().copy(
                            durationMs = if (resolved.durationMs > 0L) resolved.durationMs else candidateTrack.durationMs,
                        ),
                        cacheKey = resolved.cacheKey,
                        resolvedAtMs = System.currentTimeMillis(),
                        songId = candidateTrack.id,
                        hash = candidateTrack.hash,
                        albumId = candidateTrack.albumId,
                        mixSongId = candidateTrack.mixSongId,
                    )
                    mainHandler.post {
                        if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                        nativeQueueCursor = nextIdx
                        consecutiveNativeSkips = (tries - 1).coerceAtLeast(0)
                        PlaybackFlightRecorder.record(
                            applicationContext,
                            "AUTO_NEXT_OK",
                            "seq=$expectedSeq -> qIdx=$nextIdx (${candidateTrack.title}), skips=$consecutiveNativeSkips",
                        )
                        commitNativeDirectEntry(entry, emptyList())
                    }
                    return@launch
                }
            }

            mainHandler.post {
                if (expectedSeq != currentTrackSeq) return@post
                PlaybackFlightRecorder.record(
                    applicationContext,
                    "AUTO_NEXT_FAIL",
                    "seq=$expectedSeq, tries=$tries, code=$fallbackErrorCode",
                )
                scheduleDelayedLockRelease(BACKGROUND_LOCK_GRACE_MS)
                bridgeListener?.onError(fallbackErrorCode, fallbackErrMsg, expectedSeq)
                syncWidgetState()
            }
        }
    }

    private fun launchNativePlayCatalogTrack(
        track: NativeCatalogTrack,
        queueIndex: Int,
        resumePosMs: Long,
        isRecovery: Boolean,
    ) {
        val expectedSeq = currentTrackSeq
        val sessionSnap = nativeSession
        nativeAutonomousJob?.cancel()
        nativeAutonomousJob = serviceScope.launch {
            val resolved = NativeTrackResolver.resolveFreshTrackUrl(
                client = okHttpClient,
                track = track,
                session = sessionSnap,
                appContext = applicationContext,
                allowTrial = true,
            )
            if (resolved == null || resolved.url.isBlank()) {
                mainHandler.post {
                    bridgeListener?.onMediaCommand("playIndex:$queueIndex", null)
                }
                return@launch
            }
            mainHandler.post {
                if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                val nextSeq = currentTrackSeq + 1
                nativeQueueCursor = queueIndex
                loadTrack(
                    url = resolved.url,
                    headers = emptyMap(),
                    metadata = track.toMetadataPayload().copy(
                        durationMs = if (resolved.durationMs > 0L) resolved.durationMs else track.durationMs,
                    ),
                    autoPlay = true,
                    trackSeq = nextSeq,
                    cacheKey = resolved.cacheKey,
                    queueIndex = queueIndex,
                    startPositionMs = resumePosMs,
                    isRecovery = isRecovery,
                    resolvedAtMs = System.currentTimeMillis(),
                    songId = track.id,
                    hash = track.hash,
                    albumId = track.albumId,
                    mixSongId = track.mixSongId,
                )
                bridgeListener?.onNativeTrackAdvanced(queueIndex, nextSeq)
            }
        }
    }

    private fun refreshStaleStandbyEntryNatively(staleEntry: QueuedTrackEntry, expectedSeq: Int) {
        val catalogMatch = findCatalogTrackForEntry(staleEntry)?.second
        val sessionSnap = nativeSession
        if (catalogMatch == null || !sessionSnap.hasValidDeviceIdentity()) {
            // Never silently abort leaving standbyDeck unprepared! Fall back to existing entry cleanly.
            prepareStandbyDeckNow(staleEntry)
            return
        }
        serviceScope.launch {
            val resolved = NativeTrackResolver.resolveFreshTrackUrl(
                client = okHttpClient,
                track = catalogMatch,
                session = sessionSnap,
                appContext = applicationContext,
                allowTrial = false,
            )
            mainHandler.post {
                if (expectedSeq != currentTrackSeq || !isPlayerReady()) return@post
                val refreshed = if (resolved != null && resolved.url.isNotBlank()) {
                    staleEntry.copy(
                        url = resolved.url,
                        cacheKey = resolved.cacheKey ?: staleEntry.cacheKey,
                        resolvedAtMs = System.currentTimeMillis(),
                    )
                } else {
                    staleEntry
                }
                val idx = queuedTracks.indexOfFirst { it.mediaId == staleEntry.mediaId }
                if (idx > 0) {
                    queuedTracks[idx] = refreshed
                    rebuildItemHeaderRegistry()
                }
                pendingStandbyEntry = refreshed
                prepareStandbyDeckNow(refreshed)
            }
        }
    }

    private fun prepareStandbyDeckNow(nextEntry: QueuedTrackEntry) {
        if (!isPlayerReady() || fadingOutDeckIndex == standbyDeck.deckIndex) return
        val sameUrlAndIndex = standbyDeck.currentEntry?.url == nextEntry.url &&
            standbyDeck.currentEntry?.queueIndex == nextEntry.queueIndex
        val alreadyLoaded = sameUrlAndIndex &&
            standbyDeck.currentEntry?.variantId == nextEntry.variantId &&
            standbyDeck.currentEntry?.audioTrackIndex == nextEntry.audioTrackIndex &&
            standbyPreparedMediaId == nextEntry.mediaId
        if (sameUrlAndIndex && !alreadyLoaded) {
            standbyDeck.currentEntry = nextEntry
            standbyPreparedMediaId = nextEntry.mediaId
            if (nextEntry.variantId.isNotBlank()) {
                applyDesiredAudioTrackSelection(standbyDeck.player, nextEntry.audioTrackIndex, nextEntry.variantId)
            } else {
                clearAudioTrackOverrides(standbyDeck.player)
            }
            return
        }
        if (alreadyLoaded) return

        standbyDeck.currentEntry = nextEntry
        standbyDeck.profile = null
        standbyPreparedMediaId = nextEntry.mediaId
        val nextKey = TrackLoudnessStore.buildTrackKey(
            nextEntry.cacheKey, nextEntry.mediaId, nextEntry.url,
            nextEntry.metadata.title, nextEntry.metadata.artist,
        )
        standbyDeck.trackKey = nextKey
        val cachedNext = loudnessStore.get(nextKey)
        standbyDeck.profile = cachedNext
        applyDspSettingsToDeck(standbyDeck)
        standbyDeck.dsp.seedKnownTrackLoudness(cachedNext?.measuredLufs)
        val nextItem = buildMediaItem(nextEntry.mediaId, nextEntry.url, nextEntry.metadata, null, nextEntry.cacheKey, nextEntry.cueStartMs, nextEntry.cueEndMs)
        standbyDeck.player.playWhenReady = false
        standbyDeck.player.repeatMode = Player.REPEAT_MODE_OFF
        standbyDeck.player.playbackParameters = PlaybackParameters(currentBaseSpeed)
        standbyDeck.player.volume = 0f
        if (nextEntry.variantId.isNotBlank()) {
            applyDesiredAudioTrackSelection(standbyDeck.player, nextEntry.audioTrackIndex, nextEntry.variantId)
        } else {
            clearAudioTrackOverrides(standbyDeck.player)
        }
        standbyDeck.player.setMediaItem(nextItem)
        standbyDeck.player.prepare()
    }

    private fun launchUpcomingSimpleCachePrecache(entries: List<QueuedTrackEntry>) {
        upcomingPrecacheJob?.cancel()
        val factory = audioCacheDataSourceFactory ?: return
        val targets = entries
            .filter { e ->
                e.url.startsWith("http", ignoreCase = true) &&
                    !e.cacheKey.isNullOrBlank() &&
                    !isTrackCached(applicationContext, e.cacheKey)
            }
            .take(3)
        if (targets.isEmpty()) return

        upcomingPrecacheJob = serviceScope.launch {
            val buffer = ByteArray(16 * 1024)
            for (entry in targets) {
                val cKey = entry.cacheKey ?: continue
                if (isTrackCached(applicationContext, cKey)) continue
                try {
                    val dataSpec = DataSpec.Builder()
                        .setUri(Uri.parse(entry.url))
                        .setKey(cKey)
                        .setPosition(0L)
                        .setLength(MAX_PRECACHE_TRACK_BYTES)
                        .build()
                    val ds = factory.createDataSource()
                    val writer = CacheWriter(ds, dataSpec, buffer, null)
                    writer.cache()
                } catch (_: Exception) {
                    // Best-effort precache; never disrupts active playback
                }
            }
        }
    }

    fun syncNativePlaybackContext(session: NativeKugouSession) {
        nativeSession = session
    }

    fun syncFullQueueCatalog(tracks: List<NativeCatalogTrack>, currentIndex: Int) {
        mainHandler.post {
            nativeQueueCatalog.clear()
            nativeQueueCatalog.addAll(tracks)
            nativeQueueCursor = currentIndex.coerceIn(-1, tracks.lastIndex)
            mediaSession?.notifyChildrenChanged(LIBRARY_QUEUE_ID, tracks.size, null)
        }
    }

    fun syncCarBrowseCollections(
        favorites: List<NativeCatalogTrack>,
        localTracks: List<NativeCatalogTrack>,
    ) {
        mainHandler.post {
            nativeFavoritesCatalog.clear()
            nativeFavoritesCatalog.addAll(favorites.take(300))
            nativeLocalCatalog.clear()
            nativeLocalCatalog.addAll(localTracks.take(300))
            mediaSession?.notifyChildrenChanged(LIBRARY_FAVORITES_ID, nativeFavoritesCatalog.size, null)
            mediaSession?.notifyChildrenChanged(LIBRARY_LOCAL_ID, nativeLocalCatalog.size, null)
        }
    }

    fun drainNativeAppendedFmTracks(): List<NativeCatalogTrack> {
        val out = ArrayList<NativeCatalogTrack>(nativeAppendedFmTracks.size)
        out.addAll(nativeAppendedFmTracks)
        nativeAppendedFmTracks.clear()
        return out
    }

    private fun isDualDeckOverlapMode(): Boolean {
        // USB exclusive is single-deck: only the preferred deck may claim
        // the DAC, so crossfade overlap is disabled while it is on.
        if (usbAudioManager.exclusiveEnabled) return false
        // v1.0.1：自動 crossfade 與 gapless 互斥，細則開關為權威來源。
        if (!crossfadeAutoEnabled || gaplessEnabled) return false
        return shouldUseDualDeckOverlap(transitionMode, isAppInForeground, isScreenOn)
    }

    private fun syncUsbPreferredDeck() {
        usbAudioManager.preferredDeckIndex = activeDeckIndex
    }

    private fun emitLoudnessTelemetry(dsp: PureToneDspAudioProcessor = activeDeck.dsp) {
        val snap = dsp.getLoudnessSnapshot()
        bridgeListener?.onLoudnessStats(
            measuredLufs = snap.measuredLufs,
            targetLufs = snap.targetLufs,
            appliedGainDb = snap.appliedGainDb,
            integratedLufs = snap.integratedLufs,
            levelingEnabled = snap.levelingEnabled,
        )
    }

    private fun cleanupFadingOutDeck() {
        val fIdx = fadingOutDeckIndex
        fadingOutDeckIndex = -1
        fadingDeckRawVol = 0f
        if (!isPlayerReady() || fIdx !in decks.indices || fIdx == activeDeckIndex) return
        val fDeck = decks[fIdx]
        try {
            fDeck.player.playbackParameters = PlaybackParameters(currentBaseSpeed)
            fDeck.player.pause()
            fDeck.player.stop()
            fDeck.player.clearMediaItems()
            fDeck.player.volume = 0f
        } catch (_: Exception) {
        }
        fDeck.currentEntry = null
        fDeck.trackKey = ""
        fDeck.profile = null
    }

    private fun scheduleAcousticProbe(entry: QueuedTrackEntry, targetDeck: PlaybackDeck) {
        val key = TrackLoudnessStore.buildTrackKey(
            cacheKey = entry.cacheKey,
            mediaId = entry.mediaId,
            uri = entry.url,
            title = entry.metadata.title,
            artist = entry.metadata.artist,
        )
        targetDeck.trackKey = key
        if (key.isEmpty()) return

        val stored = loudnessStore.get(key)
        if (stored != null) {
            targetDeck.profile = stored
            if (targetDeck !== activeDeck || !targetDeck.player.isPlaying) {
                targetDeck.dsp.seedKnownTrackLoudness(stored.measuredLufs)
            }
            if (stored.climaxEndMs > stored.climaxStartMs || !climaxBackfillAttemptedKeys.add(key)) {
                return
            }
        } else {
            climaxBackfillAttemptedKeys.add(key)
        }

        val cache = if (!isLocalAudioUri(entry.url) && !entry.cacheKey.isNullOrBlank()) {
            try {
                getOrCreateAudioCache(applicationContext)
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }
        if (!isLocalAudioUri(entry.url) && cache == null) return

        serviceScope.launch {
            val probed = TrackAcousticProbe.probeTrack(
                context = applicationContext,
                trackKey = key,
                url = entry.url,
                cacheKey = entry.cacheKey,
                cache = cache,
            ) ?: return@launch
            loudnessStore.put(probed)
            mainHandler.post {
                if (!isPlayerReady()) return@post
                if (targetDeck.trackKey == key) {
                    targetDeck.profile = probed
                    if (targetDeck !== activeDeck) {
                        targetDeck.dsp.seedKnownTrackLoudness(probed.measuredLufs)
                    }
                }
            }
        }
    }

    private fun persistActiveIntegratedLoudnessIfReady() {
        if (!isPlayerReady()) return
        val deck = activeDeck
        if (deck.trackKey.isEmpty()) return
        val snap = deck.dsp.getLoudnessSnapshot()
        if (lastPlayingPositionMs >= 5_000L && snap.integratedLufs > -60.0) {
            loudnessStore.updateMeasuredLufs(deck.trackKey, snap.integratedLufs)
        }
    }

    private fun runDualDeckCrossfade(
        outgoingDeckIdx: Int,
        outgoingStartVol: Float,
        durationMs: Long,
        outgoingTargetSpeed: Float,
        onDone: (() -> Unit)? = null,
    ) {
        cancelFade()
        if (!isPlayerReady()) {
            fadingOutDeckIndex = -1
            onDone?.invoke()
            return
        }
        fadingOutDeckIndex = outgoingDeckIdx
        val safeDur = durationMs.coerceIn(120L, 12_000L)
        val startAt = System.currentTimeMillis()
        val outgoingDeck = decks[outgoingDeckIdx]
        val incomingTargetVol = targetVolume.coerceIn(0f, 1f)
        setFadingDeckRawVolume(outgoingDeckIdx, outgoingStartVol)
        setActiveDeckRawVolume(0f)

        val step = object : Runnable {
            override fun run() {
                if (!isPlayerReady()) {
                    fadeRunnable = null
                    return
                }
                val elapsed = (System.currentTimeMillis() - startAt).toFloat()
                val progress = (elapsed / safeDur).coerceIn(0f, 1f)
                val (outCurve, inCurve) = computeEqualPowerGains(progress)
                setFadingDeckRawVolume(outgoingDeckIdx, outgoingStartVol * outCurve)
                setActiveDeckRawVolume(incomingTargetVol * inCurve)

                if (abs(outgoingTargetSpeed - currentBaseSpeed) > 0.005f) {
                    val blendedSpeed = currentBaseSpeed + (outgoingTargetSpeed - currentBaseSpeed) * progress
                    try {
                        outgoingDeck.player.playbackParameters = PlaybackParameters(blendedSpeed.coerceIn(0.5f, 2.0f))
                    } catch (_: Exception) {
                    }
                }

                if (progress < 1f) {
                    mainHandler.postDelayed(this, 16L)
                } else {
                    fadeRunnable = null
                    cleanupFadingOutDeck()
                    setActiveDeckRawVolume(incomingTargetVol)
                    onDone?.invoke()
                }
            }
        }
        fadeRunnable = step
        mainHandler.post(step)
    }

    private fun triggerAutoDualDeckCrossfade(
        incomingEntry: QueuedTrackEntry,
        plan: AutoTransitionPlan,
    ) {
        if (!isPlayerReady() || queuedTracks.size < 2) return
        val outgoingIdx = activeDeckIndex
        val incomingIdx = 1 - outgoingIdx
        val outgoingDeck = decks[outgoingIdx]
        val incomingDeck = decks[incomingIdx]

        cancelRetry()
        cancelRecoveryFallback()
        cleanupFadingOutDeck()
        resetTrackVariantStateForNewTrack(clearDeckOverrides = false)
        persistActiveIntegratedLoudnessIfReady()

        queuedTracks.firstOrNull()?.let { prevEntry ->
            pushPreviousTrackHistory(previousTracksHistory, prevEntry)
        }
        if (queuedTracks.isNotEmpty()) {
            queuedTracks.removeAt(0)
        }
        rebuildItemHeaderRegistry()

        retriedCurrentError = false
        isolatedUpcomingForSeq = -1
        recoveredPrematureEofForSeq = -1
        checkedShortTrialForSeq = -1
        proactiveLookaheadForSeq = -1
        proactiveLookaheadJob?.cancel()
        clearSeekFallbackState(deleteFile = true)
        isCurrentLoadRecovery = false
        lastPlayingPositionMs = plan.incomingStartPosMs
        lastKnownStreamDurationMs = 0L
        originalCatalogDurationMs = incomingEntry.metadata.durationMs.coerceAtLeast(0L)
        currentTrackSeq += 1
        val newSeq = currentTrackSeq
        lastTrackChangedAt = System.currentTimeMillis()
        currentMetadata = incomingEntry.metadata
        currentLiveLyric = ""
        desktopLyricCurrent = ""
        desktopLyricNext = ""
        desktopLyricTranslation = ""
        desktopLyricTimeline = emptyList()
        lastLiveLyricUpdatedAt = 0L
        colorOsLyricsPublisher?.onTrackChanged(
            title = incomingEntry.metadata.title,
            artist = incomingEntry.metadata.artist,
            album = incomingEntry.metadata.album,
            songId = newSeq.toString(),
            durationMs = incomingEntry.metadata.durationMs,
        )
        externalLyricsBridge?.onTrackChanged()
        val cachedBytes = seedArtworkFromMemoryCache(incomingEntry.metadata.coverUrl)

        val outVol = activeDeckRawVol.coerceIn(0f, 1f)
        activeDeckIndex = incomingIdx
        applyTrackVariantStateFromEntry(incomingEntry, newSeq, incomingDeck.player)
        applyDspSettingsToDeck(incomingDeck)
        incomingDeck.profile?.measuredLufs?.let { lufs ->
            incomingDeck.dsp.seedKnownTrackLoudness(lufs)
        }

        incomingDeck.player.repeatMode = if (currentPlayMode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
        incomingDeck.player.playbackParameters = PlaybackParameters(currentBaseSpeed)
        if (plan.incomingStartPosMs > 0L) {
            incomingDeck.player.seekTo(plan.incomingStartPosMs)
        }
        if (cachedBytes != null) {
            val activeItem = incomingDeck.player.currentMediaItem
            if (activeItem != null) {
                isExplicitLoading = true
                try {
                    incomingDeck.player.replaceMediaItem(
                        incomingDeck.player.currentMediaItemIndex.coerceAtLeast(0),
                        activeItem.buildUpon().setMediaMetadata(buildMediaMetadata(incomingEntry.metadata, cachedBytes)).build(),
                    )
                } finally {
                    isExplicitLoading = false
                }
            }
        }
        incomingDeck.player.volume = 0f
        requestServiceAudioFocus()
        acquireContinuousPlaybackLocks()
        incomingDeck.player.play()
        ensureTimeTickerRunning()
        mediaSession?.setPlayer(incomingDeck.sessionForwardingPlayer)

        runDualDeckCrossfade(
            outgoingDeckIdx = outgoingIdx,
            outgoingStartVol = outVol,
            durationMs = plan.fadeDurationMs,
            outgoingTargetSpeed = plan.outgoingTargetSpeed,
        ) {
            if (isPlayerReady()) {
                applyUpcomingQueuePlan()
            }
        }

        acquireBriefTransitionWakeLock()
        forceRefreshNotification()
        syncWidgetState()
        emitLoudnessTelemetry(incomingDeck.dsp)
        if (cachedBytes == null && !incomingEntry.metadata.coverUrl.isNullOrBlank()) {
            fetchAndApplyArtwork(incomingEntry.metadata.coverUrl, newSeq, incomingEntry.metadata)
        }
        bridgeListener?.onNativeTrackAdvanced(incomingEntry.queueIndex, newSeq)
    }

    private fun commitNativeTransition(matched: QueuedTrackEntry, idx: Int) {
        resetTrackVariantStateForNewTrack(clearDeckOverrides = false)
        persistActiveIntegratedLoudnessIfReady()
        if (idx > 0 && queuedTracks.isNotEmpty()) {
            pushPreviousTrackHistory(previousTracksHistory, queuedTracks[0])
        }
        retriedCurrentError = false
        cancelRetry()
        cancelRecoveryFallback()
        isolatedUpcomingForSeq = -1
        recoveredPrematureEofForSeq = -1
        checkedShortTrialForSeq = -1
        proactiveLookaheadForSeq = -1
        proactiveLookaheadJob?.cancel()
        clearSeekFallbackState(deleteFile = true)
        isCurrentLoadRecovery = false
        lastPlayingPositionMs = 0L
        lastKnownStreamDurationMs = 0L
        originalCatalogDurationMs = matched.metadata.durationMs.coerceAtLeast(0L)
        currentTrackSeq += 1
        val newSeq = currentTrackSeq
        lastTrackChangedAt = System.currentTimeMillis()
        currentMetadata = matched.metadata
        currentLiveLyric = ""
        desktopLyricCurrent = ""
        desktopLyricNext = ""
        desktopLyricTranslation = ""
        desktopLyricTimeline = emptyList()
        lastLiveLyricUpdatedAt = 0L
        colorOsLyricsPublisher?.onTrackChanged(
            title = matched.metadata.title,
            artist = matched.metadata.artist,
            album = matched.metadata.album,
            songId = newSeq.toString(),
            durationMs = matched.metadata.durationMs,
        )
        externalLyricsBridge?.onTrackChanged()
        val cachedBytes = seedArtworkFromMemoryCache(matched.metadata.coverUrl)

        if (idx > 0 && idx < queuedTracks.size) {
            val trimmed = queuedTracks.subList(idx, queuedTracks.size).toList()
            queuedTracks.clear()
            queuedTracks.addAll(trimmed)
            if (exoPlayer.currentMediaItemIndex > 0) {
                try {
                    exoPlayer.removeMediaItems(0, exoPlayer.currentMediaItemIndex)
                } catch (_: Exception) {
                }
            }
        }
        activeDeck.currentEntry = matched
        activeDeck.profile = null
        applyTrackVariantStateFromEntry(matched, newSeq, exoPlayer)
        scheduleAcousticProbe(matched, activeDeck)
        rebuildItemHeaderRegistry()
        if (cachedBytes != null) {
            val curItem = exoPlayer.currentMediaItem
            if (curItem != null) {
                isExplicitLoading = true
                try {
                    exoPlayer.replaceMediaItem(
                        exoPlayer.currentMediaItemIndex.coerceAtLeast(0),
                        curItem.buildUpon().setMediaMetadata(buildMediaMetadata(matched.metadata, cachedBytes)).build(),
                    )
                } finally {
                    isExplicitLoading = false
                }
            }
        }

        cancelFade()
        setActiveDeckRawVolume(targetVolume)

        acquireBriefTransitionWakeLock()
        acquireContinuousPlaybackLocks()
        ensureTimeTickerRunning()
        forceRefreshNotification()
        syncWidgetState()
        PlaybackFlightRecorder.record(
            applicationContext,
            "GAPLESS_TRANSITION",
            "seq=$newSeq, qIdx=${matched.queueIndex} (${matched.metadata.title}), remQueued=${queuedTracks.size}",
        )
        emitLoudnessTelemetry(activeDeck.dsp)
        if (cachedBytes == null && !matched.metadata.coverUrl.isNullOrBlank()) {
            fetchAndApplyArtwork(matched.metadata.coverUrl, newSeq, matched.metadata)
        }
        bridgeListener?.onNativeTrackAdvanced(matched.queueIndex, newSeq)
    }

    private fun animateVolume(from: Float, to: Float, durationMs: Long, onDone: (() -> Unit)? = null) {
        cancelFade()
        if (!isPlayerReady()) {
            onDone?.invoke()
            return
        }
        val safeDur = durationMs.coerceAtLeast(16L)
        val startAt = System.currentTimeMillis()
        setActiveDeckRawVolume(from)

        val step = object : Runnable {
            override fun run() {
                if (!isPlayerReady()) return
                val elapsed = (System.currentTimeMillis() - startAt).toFloat()
                val progress = (elapsed / safeDur).coerceIn(0f, 1f)
                // Quadratic ease-in matches human logarithmic dB hearing during fade-in (-12 dB midpoint),
                // while ease-out gives a snappy zero-hang tail on pause fade-out.
                val eased = if (to > from) {
                    progress * progress
                } else {
                    progress * (2f - progress)
                }
                setActiveDeckRawVolume(from + (to - from) * eased)
                if (progress < 1f) {
                    mainHandler.postDelayed(this, 16L)
                } else {
                    fadeRunnable = null
                    onDone?.invoke()
                }
            }
        }
        fadeRunnable = step
        mainHandler.post(step)
    }

    fun loadTrack(
        url: String,
        headers: Map<String, String>,
        metadata: TrackMetadataPayload,
        autoPlay: Boolean,
        trackSeq: Int,
        cacheKey: String? = null,
        queueIndex: Int = -1,
        startPositionMs: Long = 0L,
        isRecovery: Boolean = false,
        variantId: String = "",
        audioTrackIndex: Int = -1,
        resolvedAtMs: Long = System.currentTimeMillis(),
        songId: String = "",
        hash: String = "",
        albumId: String = "",
        mixSongId: Long = 0L,
        cueStartMs: Long = -1L,
        cueEndMs: Long = -1L,
    ) {
        mainHandler.post {
            if (!isPlayerReady()) return@post
            syncUsbPreferredDeck()
            val cleanVariantId = variantId.trim()
            resetTrackVariantStateForNewTrack(clearDeckOverrides = false)
            cancelFade()
            cancelRetry()
            cancelRecoveryFallback()
            cancelEofAutonomousFallback()
            cleanupFadingOutDeck()
            persistActiveIntegratedLoudnessIfReady()

            retriedCurrentError = false
            isolatedUpcomingForSeq = -1
            recoveredPrematureEofForSeq = -1
            checkedShortTrialForSeq = -1
            upcomingRefreshRequestedForSeq = -1
            proactiveLookaheadForSeq = -1
            proactiveLookaheadJob?.cancel()
            clearSeekFallbackState(deleteFile = true)
            pendingStandbyEntry = null
            standbyPreparedMediaId = ""
            isCurrentLoadRecovery = isRecovery
            val safeStartMs = startPositionMs.coerceAtLeast(0L)
            lastPlayingPositionMs = safeStartMs
            lastKnownStreamDurationMs = 0L
            originalCatalogDurationMs = metadata.durationMs.coerceAtLeast(0L)
            if (queueIndex >= 0) nativeQueueCursor = queueIndex
            isExplicitLoading = true
            try {
                if (!isRecovery) {
                    val prevActive = queuedTracks.firstOrNull()
                    if (prevActive != null && (prevActive.queueIndex != queueIndex || prevActive.url != url)) {
                        pushPreviousTrackHistory(previousTracksHistory, prevActive)
                    }
                }
                currentTrackSeq = trackSeq
                lastTrackChangedAt = System.currentTimeMillis()
                currentMetadata = metadata
                currentLiveLyric = ""
                desktopLyricCurrent = ""
                desktopLyricNext = ""
                desktopLyricTranslation = ""
                desktopLyricTimeline = emptyList()
                lastLiveLyricUpdatedAt = 0L
                colorOsLyricsPublisher?.onTrackChanged(
                    title = metadata.title,
                    artist = metadata.artist,
                    album = metadata.album,
                    songId = trackSeq.toString(),
                    durationMs = metadata.durationMs,
                )
                externalLyricsBridge?.onTrackChanged()
                val cachedBytes = seedArtworkFromMemoryCache(metadata.coverUrl)

                val mediaId = makeUniqueMediaId(trackSeq, queueIndex, metadata)
                val entry = QueuedTrackEntry(
                    mediaId = mediaId,
                    queueIndex = queueIndex,
                    url = url,
                    headers = headers,
                    metadata = metadata,
                    cacheKey = cacheKey,
                    variantId = cleanVariantId,
                    audioTrackIndex = audioTrackIndex,
                    resolvedAtMs = resolvedAtMs,
                    songId = songId,
                    hash = hash,
                    albumId = albumId,
                    mixSongId = mixSongId,
                    cueStartMs = cueStartMs,
                    cueEndMs = cueEndMs,
                )
                queuedTracks.clear()
                queuedTracks.add(entry)
                rebuildItemHeaderRegistry()

                standbyDeck.currentEntry = null
                standbyDeck.profile = null
                try {
                    standbyDeck.player.stop()
                    standbyDeck.player.clearMediaItems()
                } catch (_: Exception) {
                }

                activeDeck.currentEntry = entry
                activeDeck.profile = null
                val trackKey = TrackLoudnessStore.buildTrackKey(
                    cacheKey, mediaId, url, metadata.title, metadata.artist,
                )
                activeDeck.trackKey = trackKey
                val cachedProfile = loudnessStore.get(trackKey)
                activeDeck.profile = cachedProfile
                applyTrackVariantStateFromEntry(entry, trackSeq, exoPlayer)
                applyDspSettingsToDeck(activeDeck)
                activeDeck.dsp.seedKnownTrackLoudness(cachedProfile?.measuredLufs)

                val item = buildMediaItem(mediaId, url, metadata, cachedBytes, cacheKey, cueStartMs, cueEndMs)
                setActiveDeckRawVolume(if (autoPlay) 0f else targetVolume)
                exoPlayer.playbackParameters = PlaybackParameters(currentBaseSpeed)
                exoPlayer.repeatMode = if (currentPlayMode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
                if (safeStartMs > 0L) {
                    exoPlayer.setMediaItem(item, safeStartMs)
                } else {
                    exoPlayer.setMediaItem(item)
                }
                if (autoPlay) {
                    requestServiceAudioFocus()
                    acquireContinuousPlaybackLocks()
                }
                exoPlayer.prepare()
                exoPlayer.playWhenReady = autoPlay
                if (autoPlay) {
                    ensureTimeTickerRunning()
                    val fadeInDur = if (safeStartMs > 0L) {
                        180L
                    } else if (playbackFadeInEnabled) {
                        (if (playbackFadeInMs > 0L) playbackFadeInMs else 1600L).coerceIn(450L, 3000L)
                    } else {
                        35L
                    }
                    animateVolume(0f, targetVolume, fadeInDur)
                }
            } finally {
                isExplicitLoading = false
            }

            forceRefreshNotification()
            syncWidgetState()
            emitLoudnessTelemetry(activeDeck.dsp)

            if (currentArtworkBytes == null && !metadata.coverUrl.isNullOrBlank()) {
                fetchAndApplyArtwork(metadata.coverUrl, trackSeq, metadata)
            }
        }
    }

    /**
     * Manual track switch that overlaps the currently playing deck smoothly (~650ms equal-power
     * cos/sin crossfade) instead of cutting abruptly to silence. Falls back cleanly to single-deck
     * [loadTrack] when paused/stopped, recovering mid-track, or when transition mode is "off".
     */
    fun crossfadeToTrack(
        url: String,
        headers: Map<String, String>,
        metadata: TrackMetadataPayload,
        autoPlay: Boolean,
        trackSeq: Int,
        cacheKey: String? = null,
        queueIndex: Int = -1,
        fadeDurationMs: Long = DEFAULT_MANUAL_CROSSFADE_MS,
        variantId: String = "",
        audioTrackIndex: Int = -1,
        resolvedAtMs: Long = System.currentTimeMillis(),
        songId: String = "",
        hash: String = "",
        albumId: String = "",
        mixSongId: Long = 0L,
        cueStartMs: Long = -1L,
        cueEndMs: Long = -1L,
    ) {
        mainHandler.post {
            val cleanVariantId = variantId.trim()
            if (!isPlayerReady() || !autoPlay || !crossfadeManualEnabled ||
                usbAudioManager.exclusiveEnabled ||
                !activeDeck.player.isPlaying || activeDeck.player.currentMediaItem == null
            ) {
                loadTrack(
                    url = url,
                    headers = headers,
                    metadata = metadata,
                    autoPlay = autoPlay,
                    trackSeq = trackSeq,
                    cacheKey = cacheKey,
                    queueIndex = queueIndex,
                    startPositionMs = 0L,
                    isRecovery = false,
                    variantId = cleanVariantId,
                    audioTrackIndex = audioTrackIndex,
                    resolvedAtMs = resolvedAtMs,
                    songId = songId,
                    hash = hash,
                    albumId = albumId,
                    mixSongId = mixSongId,
                    cueStartMs = cueStartMs,
                    cueEndMs = cueEndMs,
                )
                return@post
            }

            resetTrackVariantStateForNewTrack(clearDeckOverrides = false)
            cancelFade()
            cancelRetry()
            cancelRecoveryFallback()
            cancelEofAutonomousFallback()
            cleanupFadingOutDeck()
            persistActiveIntegratedLoudnessIfReady()

            val outgoingIdx = activeDeckIndex
            val incomingIdx = 1 - outgoingIdx
            val outgoingDeck = decks[outgoingIdx]
            val incomingDeck = decks[incomingIdx]
            val outStartVol = activeDeckRawVol.coerceIn(0f, 1f)

            retriedCurrentError = false
            isolatedUpcomingForSeq = -1
            recoveredPrematureEofForSeq = -1
            checkedShortTrialForSeq = -1
            upcomingRefreshRequestedForSeq = -1
            proactiveLookaheadForSeq = -1
            proactiveLookaheadJob?.cancel()
            clearSeekFallbackState(deleteFile = true)
            pendingStandbyEntry = null
            standbyPreparedMediaId = ""
            isCurrentLoadRecovery = false
            lastPlayingPositionMs = 0L
            lastKnownStreamDurationMs = 0L
            originalCatalogDurationMs = metadata.durationMs.coerceAtLeast(0L)
            if (queueIndex >= 0) nativeQueueCursor = queueIndex

            isExplicitLoading = true
            try {
                queuedTracks.firstOrNull()?.let { prevActive ->
                    if (prevActive.queueIndex != queueIndex || prevActive.url != url) {
                        pushPreviousTrackHistory(previousTracksHistory, prevActive)
                    }
                }
                currentTrackSeq = trackSeq
                lastTrackChangedAt = System.currentTimeMillis()
                currentMetadata = metadata
                currentLiveLyric = ""
                desktopLyricCurrent = ""
                desktopLyricNext = ""
                desktopLyricTranslation = ""
                desktopLyricTimeline = emptyList()
                lastLiveLyricUpdatedAt = 0L
                colorOsLyricsPublisher?.onTrackChanged(
                    title = metadata.title,
                    artist = metadata.artist,
                    album = metadata.album,
                    songId = trackSeq.toString(),
                    durationMs = metadata.durationMs,
                )
                externalLyricsBridge?.onTrackChanged()
                val cachedBytes = seedArtworkFromMemoryCache(metadata.coverUrl)

                val mediaId = makeUniqueMediaId(trackSeq, queueIndex, metadata)
                val entry = QueuedTrackEntry(
                    mediaId = mediaId,
                    queueIndex = queueIndex,
                    url = url,
                    headers = headers,
                    metadata = metadata,
                    cacheKey = cacheKey,
                    variantId = cleanVariantId,
                    audioTrackIndex = audioTrackIndex,
                    resolvedAtMs = resolvedAtMs,
                    songId = songId,
                    hash = hash,
                    albumId = albumId,
                    mixSongId = mixSongId,
                    cueStartMs = cueStartMs,
                    cueEndMs = cueEndMs,
                )
                queuedTracks.clear()
                queuedTracks.add(entry)
                rebuildItemHeaderRegistry()

                activeDeckIndex = incomingIdx
                incomingDeck.currentEntry = entry
                val trackKey = TrackLoudnessStore.buildTrackKey(
                    cacheKey, mediaId, url, metadata.title, metadata.artist,
                )
                incomingDeck.trackKey = trackKey
                val cachedProfile = loudnessStore.get(trackKey)
                incomingDeck.profile = cachedProfile
                applyTrackVariantStateFromEntry(entry, trackSeq, incomingDeck.player)
                applyDspSettingsToDeck(incomingDeck)
                incomingDeck.dsp.seedKnownTrackLoudness(cachedProfile?.measuredLufs)

                val item = buildMediaItem(mediaId, url, metadata, cachedBytes, cacheKey, cueStartMs, cueEndMs)
                incomingDeck.player.repeatMode = if (currentPlayMode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
                incomingDeck.player.playbackParameters = PlaybackParameters(currentBaseSpeed)
                incomingDeck.player.volume = 0f
                incomingDeck.player.setMediaItem(item)
                requestServiceAudioFocus()
                acquireContinuousPlaybackLocks()
                incomingDeck.player.prepare()
                incomingDeck.player.playWhenReady = true
                ensureTimeTickerRunning()
                mediaSession?.setPlayer(incomingDeck.sessionForwardingPlayer)

                // v1.0.1：手動切歌時長以細則設定為準（JS 明確傳入時優先），
                // gapless 不再強制 260ms——手動短淡入與無縫銜接分開設定。
                val requestedDur = if (fadeDurationMs != DEFAULT_MANUAL_CROSSFADE_MS) {
                    fadeDurationMs
                } else {
                    crossfadeManualDurationMs
                }
                val effectiveFadeDur = requestedDur.coerceIn(200L, 4000L)
                runDualDeckCrossfade(
                    outgoingDeckIdx = outgoingIdx,
                    outgoingStartVol = outStartVol,
                    durationMs = effectiveFadeDur,
                    outgoingTargetSpeed = currentBaseSpeed,
                )
            } finally {
                isExplicitLoading = false
            }

            forceRefreshNotification()
            syncWidgetState()
            emitLoudnessTelemetry(incomingDeck.dsp)
            if (currentArtworkBytes == null && !metadata.coverUrl.isNullOrBlank()) {
                fetchAndApplyArtwork(metadata.coverUrl, trackSeq, metadata)
            }
        }
    }

    private fun applyUpcomingQueuePlan() {
        if (!isPlayerReady() || queuedTracks.isEmpty()) return
        val upcoming = queuedTracks.drop(1)
        val curIdx = exoPlayer.currentMediaItemIndex.coerceAtLeast(0)
        val useDualDeck = isDualDeckOverlapMode() &&
            exoPlayer.repeatMode != Player.REPEAT_MODE_ONE &&
            upcoming.isNotEmpty()

        if (useDualDeck) {
            if (exoPlayer.mediaItemCount > curIdx + 1) {
                exoPlayer.removeMediaItems(curIdx + 1, exoPlayer.mediaItemCount)
            }
            val nextEntry = upcoming.first()
            pendingStandbyEntry = nextEntry
            if (fadingOutDeckIndex != standbyDeck.deckIndex) {
                val isCachedOrLocal = isLocalAudioUri(nextEntry.url) ||
                    (!nextEntry.cacheKey.isNullOrBlank() && isTrackCached(applicationContext, nextEntry.cacheKey))
                val curDur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L }
                    ?: (currentMetadata?.durationMs ?: 0L)
                val curPos = exoPlayer.currentPosition.coerceAtLeast(0L)
                // Bug 2 Fix (Just-In-Time Prepare): only prepare standbyDeck immediately when the
                // track is already cached/local OR we're within 28s of Track A's end; otherwise defer
                // TCP open to timeTicker so no idle CDN connection sits open for 3-5 minutes!
                if (isCachedOrLocal || shouldPrepareStandbyNow(curDur, curPos)) {
                    prepareStandbyDeckNow(nextEntry)
                } else if (standbyDeck.currentEntry?.mediaId != nextEntry.mediaId) {
                    standbyDeck.currentEntry = null
                    standbyDeck.profile = null
                    standbyPreparedMediaId = ""
                    try {
                        standbyDeck.player.stop()
                        standbyDeck.player.clearMediaItems()
                    } catch (_: Exception) {
                    }
                }
            }
        } else {
            pendingStandbyEntry = null
            standbyPreparedMediaId = ""
            if (fadingOutDeckIndex != standbyDeck.deckIndex) {
                standbyDeck.currentEntry = null
                standbyDeck.profile = null
                try {
                    standbyDeck.player.stop()
                    standbyDeck.player.clearMediaItems()
                } catch (_: Exception) {
                }
            }
            if (exoPlayer.mediaItemCount > curIdx + 1) {
                exoPlayer.removeMediaItems(curIdx + 1, exoPlayer.mediaItemCount)
            }
            if (upcoming.isNotEmpty()) {
                val items = upcoming.map { e ->
                    buildMediaItem(e.mediaId, e.url, e.metadata, null, e.cacheKey, e.cueStartMs, e.cueEndMs)
                }
                exoPlayer.addMediaItems(items)
            }
        }
    }

    fun syncUpcomingTracks(entries: List<QueuedTrackEntry>) {
        mainHandler.post {
            if (!isPlayerReady() || exoPlayer.mediaItemCount == 0) return@post
            val head = queuedTracks.firstOrNull()
            queuedTracks.clear()
            if (head != null) queuedTracks.add(head)
            queuedTracks.addAll(entries)
            rebuildItemHeaderRegistry()
            prewarmUpcomingArtworks(entries)
            applyUpcomingQueuePlan()
            launchUpcomingSimpleCachePrecache(entries)
        }
    }

    fun prepareNextTrack(
        url: String,
        headers: Map<String, String>,
        metadata: TrackMetadataPayload,
        cacheKey: String? = null,
        queueIndex: Int = -1,
    ) {
        val entry = QueuedTrackEntry(
            mediaId = makeUniqueMediaId(currentTrackSeq + 1, queueIndex, metadata),
            queueIndex = queueIndex,
            url = url,
            headers = headers,
            metadata = metadata,
            cacheKey = cacheKey,
        )
        syncUpcomingTracks(listOf(entry))
    }

    fun clearNextTrack() {
        syncUpcomingTracks(emptyList())
    }

    fun play() = mainHandler.post {
        if (!isPlayerReady()) return@post
        requestServiceAudioFocus()
        acquireContinuousPlaybackLocks()
        exoPlayer.play()
        ensureTimeTickerRunning(immediate = true)
        val fadeInDur = if (playbackFadeInEnabled) {
            min(playbackFadeInMs, 650L).coerceAtLeast(240L)
        } else {
            35L
        }
        animateVolume(0f, targetVolume, fadeInDur)
        forceRefreshNotification()
        syncWidgetState()
    }

    fun pause() = mainHandler.post {
        if (!isPlayerReady()) return@post
        pausedByTransientFocusLoss = false
        cancelEofAutonomousFallback()
        cancelDelayedLockRelease()
        nativeAutonomousJob?.cancel()
        proactiveLookaheadJob?.cancel()
        cleanupFadingOutDeck()
        releaseContinuousPlaybackLocks()
        stopTimeTicker()
        PlaybackFlightRecorder.record(applicationContext, "USER_PAUSE", "seq=$currentTrackSeq")
        if (!exoPlayer.isPlaying) {
            exoPlayer.pause()
            setActiveDeckRawVolume(targetVolume)
            abandonServiceAudioFocus()
            forceRefreshNotification()
            syncWidgetState()
            return@post
        }
        val startVol = activeDeckRawVol.coerceIn(0f, 1f)
        // Brief 65ms pop-free ramp keeps notification Pause->Play response crisp without audio clicks
        animateVolume(startVol, 0f, 65L) {
            exoPlayer.pause()
            setActiveDeckRawVolume(targetVolume)
            abandonServiceAudioFocus()
            forceRefreshNotification()
            syncWidgetState()
        }
    }

    private fun sleepTimerPendingIntent(): PendingIntent {
        val intent = Intent(this, EchoPlaybackService::class.java).apply {
            action = ACTION_SLEEP_TIMER_EXPIRED
        }
        return PendingIntent.getService(
            this,
            9204,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun cancelSleepTimerCallbacksAndAlarm() {
        sleepTimerRunnable?.let { mainHandler.removeCallbacks(it) }
        sleepTimerRunnable = null
        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            am?.cancel(sleepTimerPendingIntent())
        } catch (_: Exception) {
        }
    }

    fun setSleepTimer(durationMs: Long, mode: String) = mainHandler.post {
        cancelSleepTimerCallbacksAndAlarm()
        val normalized = mode.trim().lowercase()
        if (normalized == "off" || (normalized != "track" && durationMs <= 0L)) {
            sleepTimerMode = "off"
            sleepDeadlineElapsedMs = 0L
            return@post
        }
        if (normalized == "track") {
            sleepTimerMode = "track"
            sleepDeadlineElapsedMs = 0L
            PlaybackFlightRecorder.record(applicationContext, "SLEEP_TIMER_SET", "mode=track")
            return@post
        }
        val safeDuration = durationMs.coerceIn(5_000L, 12L * 3_600_000L)
        val deadline = SystemClock.elapsedRealtime() + safeDuration
        sleepTimerMode = "countdown"
        sleepDeadlineElapsedMs = deadline
        PlaybackFlightRecorder.record(applicationContext, "SLEEP_TIMER_SET", "mode=countdown,ms=$safeDuration")

        val checkRunnable = object : Runnable {
            override fun run() {
                if (sleepTimerMode != "countdown") return
                if (checkNativeSleepTimerDue(forceCheck = true)) return
                val rem = computeSleepRemainingMs(sleepDeadlineElapsedMs, SystemClock.elapsedRealtime())
                mainHandler.postDelayed(this, rem.coerceIn(1_000L, 15_000L))
            }
        }
        sleepTimerRunnable = checkRunnable
        mainHandler.postDelayed(checkRunnable, safeDuration.coerceIn(1_000L, 15_000L))

        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am?.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, deadline, sleepTimerPendingIntent())
            } else {
                am?.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, deadline, sleepTimerPendingIntent())
            }
        } catch (_: Exception) {
        }
    }

    fun clearSleepTimer() = mainHandler.post {
        cancelSleepTimerCallbacksAndAlarm()
        sleepTimerMode = "off"
        sleepDeadlineElapsedMs = 0L
    }

    fun getSleepTimerRemainingMs(): Long {
        if (sleepTimerMode != "countdown" || sleepDeadlineElapsedMs <= 0L) return 0L
        return computeSleepRemainingMs(sleepDeadlineElapsedMs, SystemClock.elapsedRealtime())
    }

    fun getSleepTimerMode(): String = sleepTimerMode

    private fun checkNativeSleepTimerDue(forceCheck: Boolean = false): Boolean {
        if (sleepTimerMode != "countdown" || sleepDeadlineElapsedMs <= 0L) return false
        val rem = computeSleepRemainingMs(sleepDeadlineElapsedMs, SystemClock.elapsedRealtime())
        if (rem > 0L) return false
        cancelSleepTimerCallbacksAndAlarm()
        sleepTimerMode = "off"
        sleepDeadlineElapsedMs = 0L
        PlaybackFlightRecorder.record(applicationContext, "SLEEP_TIMER_DUE", "force=$forceCheck,seq=$currentTrackSeq")
        if (isPlayerReady() && (exoPlayer.isPlaying || exoPlayer.playWhenReady)) {
            fadeOutAndPause(3000L)
        }
        bridgeListener?.onSleepTimerEnded("countdown")
        return true
    }

    fun fadeOutAndPause(durationMs: Long) = mainHandler.post {
        if (!isPlayerReady()) return@post
        cancelEofAutonomousFallback()
        cancelDelayedLockRelease()
        nativeAutonomousJob?.cancel()
        proactiveLookaheadJob?.cancel()
        cleanupFadingOutDeck()
        releaseContinuousPlaybackLocks()
        stopTimeTicker()
        PlaybackFlightRecorder.record(applicationContext, "SLEEP_FADE_PAUSE", "seq=$currentTrackSeq")
        val startVol = activeDeckRawVol.coerceIn(0f, 1f)
        animateVolume(startVol, 0f, durationMs.coerceIn(200L, 10_000L)) {
            exoPlayer.pause()
            setActiveDeckRawVolume(targetVolume)
            abandonServiceAudioFocus()
            bridgeListener?.onStateChange(false, false, false, currentTrackSeq)
            forceRefreshNotification()
            syncWidgetState()
        }
    }

    fun stopPlayback() = mainHandler.post {
        cancelFade()
        cancelRetry()
        cancelRecoveryFallback()
        cancelEofAutonomousFallback()
        cancelDelayedLockRelease()
        cancelSleepTimerCallbacksAndAlarm()
        sleepTimerMode = "off"
        sleepDeadlineElapsedMs = 0L
        upcomingPrecacheJob?.cancel()
        nativeAutonomousJob?.cancel()
        proactiveLookaheadJob?.cancel()
        clearSeekFallbackState(deleteFile = true)
        cleanupFadingOutDeck()
        abandonServiceAudioFocus()
        releaseContinuousPlaybackLocks()
        stopTimeTicker()
        PlaybackFlightRecorder.record(applicationContext, "STOP_PLAYBACK", "seq=$currentTrackSeq")
        pendingStandbyEntry = null
        standbyPreparedMediaId = ""
        isCurrentLoadRecovery = false
        lastPlayingPositionMs = 0L
        lastKnownStreamDurationMs = 0L
        originalCatalogDurationMs = 0L
        queuedTracks.clear()
        itemHeadersByKey.clear()
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.currentEntry = null
                deck.profile = null
                deck.player.stop()
                deck.player.clearMediaItems()
                deck.player.volume = targetVolume
            }
            activeDeckRawVol = targetVolume
        }
        syncWidgetState()
    }

    private fun clearSeekFallbackState(deleteFile: Boolean = true) {
        seekFallbackJob?.cancel()
        seekFallbackJob = null
        pendingFallbackSeekMs = -1L
        pendingNativeSeekTargetMs = -1L
        pendingNativeSeekUntilMs = 0L
        if (deleteFile) {
            val fileToDelete = seekFallbackFile
            seekFallbackFile = null
            if (fileToDelete != null) {
                try {
                    if (fileToDelete.exists()) fileToDelete.delete()
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun ensureSeekableThenSeek(targetMs: Long) {
        val activeEntry = queuedTracks.firstOrNull() ?: return
        val remoteUrl = activeEntry.url.trim()
        if (!remoteUrl.startsWith("http://", ignoreCase = true) && !remoteUrl.startsWith("https://", ignoreCase = true)) {
            exoPlayer.seekTo(targetMs)
            return
        }
        val expectedSeq = currentTrackSeq
        pendingFallbackSeekMs = targetMs
        pendingNativeSeekTargetMs = targetMs
        pendingNativeSeekUntilMs = System.currentTimeMillis() + 6000L
        if (seekFallbackJob?.isActive == true) {
            return
        }
        val headers = activeEntry.headers
        val meta = currentMetadata ?: activeEntry.metadata
        val mediaId = activeEntry.mediaId
        seekFallbackJob = serviceScope.launch {
            val tmpFile = File(cacheDir, "seek_fallback_${expectedSeq}.audio")
            val maxBytes = 80L * 1024L * 1024L
            var downloadedOk = false
            try {
                val reqBuilder = Request.Builder().url(remoteUrl)
                headers.forEach { (k, v) ->
                    if (k.isNotBlank() && v.isNotBlank()) reqBuilder.header(k, v)
                }
                okHttpClient.newCall(reqBuilder.build()).execute().use { res ->
                    val body = res.body
                    if (res.isSuccessful && body != null) {
                        val contentLen = body.contentLength()
                        if (contentLen <= 0L || contentLen <= maxBytes) {
                            body.byteStream().use { input ->
                                tmpFile.outputStream().use { output ->
                                    val buf = ByteArray(16 * 1024)
                                    var total = 0L
                                    while (true) {
                                        val read = input.read(buf)
                                        if (read <= 0) break
                                        total += read
                                        if (total > maxBytes) {
                                            throw IllegalStateException("seek fallback exceeded 80MB cap")
                                        }
                                        output.write(buf, 0, read)
                                    }
                                    downloadedOk = total > 4096L
                                }
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                downloadedOk = false
            }

            if (!downloadedOk) {
                try {
                    if (tmpFile.exists()) tmpFile.delete()
                } catch (_: Exception) {
                }
                mainHandler.post {
                    if (expectedSeq == currentTrackSeq && isPlayerReady()) {
                        val finalTarget = pendingFallbackSeekMs.coerceAtLeast(0L)
                        exoPlayer.seekTo(finalTarget)
                    }
                }
                return@launch
            }

            mainHandler.post {
                if (expectedSeq != currentTrackSeq || !isPlayerReady()) {
                    try {
                        if (tmpFile.exists()) tmpFile.delete()
                    } catch (_: Exception) {
                    }
                    return@post
                }
                val oldFile = seekFallbackFile
                if (oldFile != null && oldFile.absolutePath != tmpFile.absolutePath) {
                    try {
                        if (oldFile.exists()) oldFile.delete()
                    } catch (_: Exception) {
                    }
                }
                seekFallbackFile = tmpFile
                val seekTarget = pendingFallbackSeekMs.coerceAtLeast(0L)
                val wasPlaying = effectiveIsPlaying()
                val localUri = Uri.fromFile(tmpFile).toString()
                val localItem = buildMediaItem(
                    mediaId = "${mediaId}#seekable",
                    url = localUri,
                    meta = meta,
                    artworkBytes = currentArtworkBytes,
                    cacheKey = null,
                )
                isExplicitLoading = true
                try {
                    pendingNativeSeekTargetMs = seekTarget
                    pendingNativeSeekUntilMs = System.currentTimeMillis() + 2000L
                    lastPlayingPositionMs = seekTarget
                    exoPlayer.setMediaItem(localItem, seekTarget)
                    exoPlayer.prepare()
                    if (wasPlaying) {
                        exoPlayer.play()
                    }
                } finally {
                    isExplicitLoading = false
                }
                syncDesktopLyricFromTimeline(seekTarget, forceNotify = true)
                val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L }
                    ?: (currentMetadata?.durationMs ?: 0L)
                bridgeListener?.onTimeUpdate(seekTarget, dur, wasPlaying, currentTrackSeq)
            }
        }
    }

    fun seekTo(positionMs: Long) = mainHandler.post {
        if (!isPlayerReady()) return@post
        val safePos = positionMs.coerceAtLeast(0L)
        lastPlayingPositionMs = safePos
        pendingNativeSeekTargetMs = safePos
        pendingNativeSeekUntilMs = System.currentTimeMillis() + 2000L
        val activeUrl = queuedTracks.firstOrNull()?.url?.trim().orEmpty()
        val isRemoteHttp = activeUrl.startsWith("http://", ignoreCase = true) ||
            activeUrl.startsWith("https://", ignoreCase = true)
        val nonSeekableRemote = isRemoteHttp &&
            !exoPlayer.isCurrentMediaItemSeekable &&
            (exoPlayer.playbackState == Player.STATE_READY || exoPlayer.playbackState == Player.STATE_BUFFERING)
        if (nonSeekableRemote) {
            ensureSeekableThenSeek(safePos)
        } else {
            exoPlayer.seekTo(safePos)
        }
        syncDesktopLyricFromTimeline(safePos, forceNotify = true)
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L }
            ?: (currentMetadata?.durationMs ?: 0L)
        bridgeListener?.onTimeUpdate(safePos, dur, effectiveIsPlaying(), currentTrackSeq)
    }

    fun setVolume(volume: Float) = mainHandler.post {
        targetVolume = volume.coerceIn(0f, 1f)
        cancelFade()
        setActiveDeckRawVolume(targetVolume)
    }

    fun setSpeed(speed: Float) = mainHandler.post {
        // USB exclusive cannot time-stretch without resampling: speed is
        // locked to 1x there (pitch shift in the DSP still works).
        currentBaseSpeed = if (usbAudioManager.exclusiveEnabled) {
            1.0f
        } else {
            speed.coerceIn(0.5f, 2.0f)
        }
        if (isPlayerReady()) {
            exoPlayer.playbackParameters = PlaybackParameters(currentBaseSpeed)
        }
    }

    fun setRepeatOne(enabled: Boolean) = mainHandler.post {
        if (isPlayerReady()) {
            exoPlayer.repeatMode = if (enabled) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
            applyUpcomingQueuePlan()
        }
    }

    fun setFavoriteState(favorite: Boolean) = mainHandler.post {
        if (isCurrentFavorite != favorite) {
            isCurrentFavorite = favorite
            refreshCustomNotificationButtons()
            currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
            syncWidgetState()
        }
    }

    private fun applyRatingFromController(rating: Rating) {
        val desired = resolveHeartRatingFavorite(rating, isCurrentFavorite)
        if (desired != isCurrentFavorite) {
            isCurrentFavorite = desired
            refreshCustomNotificationButtons()
            currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
            syncWidgetState()
            bridgeListener?.onMediaCommand("toggleFavorite", null)
        }
    }

    fun setPlaybackPolicy(autoSkipUnplayable: Boolean, localOfflineMode: Boolean) {
        autoSkipUnplayableEnabled = autoSkipUnplayable
        localOfflineModeEnabled = localOfflineMode
        try {
            getSharedPreferences(POLICY_PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_AUTO_SKIP_UNPLAYABLE, autoSkipUnplayable)
                .putBoolean(KEY_LOCAL_OFFLINE_MODE, localOfflineMode)
                .apply()
        } catch (_: Exception) {
        }
    }

    fun setPlayModeState(mode: String) = mainHandler.post {
        if (currentPlayMode != mode) {
            currentPlayMode = mode
            if (isPlayerReady()) {
                exoPlayer.repeatMode = if (mode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
                applyUpcomingQueuePlan()
            }
            refreshCustomNotificationButtons()
        }
    }

    @Suppress("UNUSED_PARAMETER")

    fun setTransitionConfig(
        mode: String,
        durationMs: Int,
        beatSync: Boolean,
        fadeInEnabled: Boolean,
        fadeInMs: Int,
        crossfadeAutoEnabled: Boolean? = null,
        crossfadeAutoDurationMs: Int? = null,
        crossfadeManualEnabled: Boolean? = null,
        crossfadeManualDurationMs: Int? = null,
        gaplessEnabled: Boolean? = null,
    ) = mainHandler.post {
        transitionMode = sanitizeTransitionMode(mode)
        transitionDurationMs = durationMs.toLong().coerceIn(0L, 10_000L)
        transitionFadeMs = transitionDurationMs
        transitionBeatSync = beatSync
        playbackFadeInEnabled = fadeInEnabled
        playbackFadeInMs = fadeInMs.toLong().coerceIn(200L, 3000L)
        // v1.0.1 crossfade 細則；舊版 JS 未傳時由 transitionMode 推導，行為不變。
        if (crossfadeAutoEnabled == null && gaplessEnabled == null) {
            this.gaplessEnabled = transitionMode == "gapless"
            this.crossfadeAutoEnabled =
                transitionMode == "fade" || transitionMode == "rhythm" || transitionMode == "natural"
            this.crossfadeManualEnabled = transitionMode != "off"
            this.crossfadeManualDurationMs = resolveManualCrossfadeDurationMs(transitionMode)
            this.crossfadeAutoDurationMs = transitionDurationMs.coerceIn(500L, 10_000L)
        } else {
            this.gaplessEnabled = gaplessEnabled ?: false
            this.crossfadeAutoEnabled =
                if (this.gaplessEnabled) false else (crossfadeAutoEnabled ?: true)
            this.crossfadeManualEnabled = crossfadeManualEnabled ?: true
            this.crossfadeManualDurationMs =
                (crossfadeManualDurationMs?.toLong() ?: 1700L).coerceIn(200L, 4000L)
            this.crossfadeAutoDurationMs =
                (crossfadeAutoDurationMs?.toLong() ?: transitionDurationMs).coerceIn(500L, 10_000L)
            transitionDurationMs = this.crossfadeAutoDurationMs
            transitionFadeMs = transitionDurationMs
        }
        if (isPlayerReady() && queuedTracks.size > 1) {
            applyUpcomingQueuePlan()
        }
    }

    fun setTransitionFadeMs(fadeMs: Int) = mainHandler.post {
        transitionFadeMs = fadeMs.toLong().coerceIn(0L, 10_000L)
        transitionDurationMs = transitionFadeMs
        if (transitionFadeMs == 0L) {
            transitionMode = "off"
        } else if (transitionMode == "off") {
            transitionMode = "fade"
        }
        if (isPlayerReady() && queuedTracks.size > 1) {
            applyUpcomingQueuePlan()
        }
    }

    fun setLoudnessConfig(enabled: Boolean, targetLufs: Double) = mainHandler.post {
        volumeLevelingEnabled = enabled
        volumeTargetLufs = PureToneDspAudioProcessor.sanitizeTargetLufs(targetLufs)
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.setVolumeLeveling(volumeLevelingEnabled)
                deck.dsp.setTargetLufs(volumeTargetLufs)
            }
            emitLoudnessTelemetry(activeDeck.dsp)
        }
    }

    fun setVolumeLeveling(enabled: Boolean) = mainHandler.post {
        setLoudnessConfig(enabled, volumeTargetLufs)
    }

    /**
     * Spectrum bars visualisation (v1.0.1): enables the DSP PCM tap on both
     * decks and streams band snapshots to the UI at ~15 Hz, only while the
     * app is foregrounded, the screen is on and playback is running.
     */
    fun setSpectrumTapEnabled(enabled: Boolean) = mainHandler.post {
        spectrumTapEnabled = enabled
        if (isPlayerReady()) {
            for (deck in decks) deck.dsp.setSpectrumTapEnabled(enabled)
        }
        if (enabled) {
            scheduleSpectrumEmitter(0L)
        } else {
            mainHandler.removeCallbacks(spectrumEmitter)
            spectrumEmitterScheduled = false
        }
    }

    private fun scheduleSpectrumEmitter(delayMs: Long) {
        if (spectrumEmitterScheduled) return
        spectrumEmitterScheduled = true
        mainHandler.postDelayed(spectrumEmitter, delayMs)
    }

    private val spectrumEmitter = object : Runnable {
        override fun run() {
            spectrumEmitterScheduled = false
            if (!spectrumTapEnabled) return
            val visible = isAppInForeground && isScreenOn
            val playing = isPlayerReady() && exoPlayer.isPlaying
            if (visible && playing) {
                val snap = activeDeck.dsp.spectrumSnapshot()
                bridgeListener?.onSpectrumUpdate(snap.bands, snap.energy)
                scheduleSpectrumEmitter(SPECTRUM_EMIT_INTERVAL_MS)
            } else {
                // Idle: poll slowly so resuming playback/foreground picks up
                // quickly without burning wakeups in the background.
                scheduleSpectrumEmitter(if (visible) 250L else 1_000L)
            }
        }
    }

    fun getLoudnessSnapshot(): PureToneDspAudioProcessor.LoudnessSnapshot {
        return if (isPlayerReady()) {
            activeDeck.dsp.getLoudnessSnapshot()
        } else {
            PureToneDspAudioProcessor.LoudnessSnapshot(
                measuredLufs = volumeTargetLufs,
                targetLufs = volumeTargetLufs,
                appliedGainDb = 0.0,
                levelingEnabled = volumeLevelingEnabled,
                integratedLufs = -70.0,
            )
        }
    }

    private fun isTrackVariantActiveForCurrentTrack(): Boolean {
        return activeVariantId.isNotBlank() && activeVariantTrackSeq == currentTrackSeq
    }

    private fun countAudioTracks(player: ExoPlayer): Int {
        var count = 0
        for (group in player.currentTracks.groups) {
            if (group.type == C.TRACK_TYPE_AUDIO) {
                count += group.length
            }
        }
        return count
    }

    private fun clearAudioTrackOverrides(player: ExoPlayer) {
        val params = player.trackSelectionParameters
        if (params.overrides.values.any { it.type == C.TRACK_TYPE_AUDIO }) {
            player.trackSelectionParameters = params.buildUpon()
                .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                .build()
        }
    }

    private fun applyDesiredAudioTrackSelection(
        player: ExoPlayer,
        trackIndex: Int,
        variantIdOverride: String = activeVariantId,
    ): Int {
        val audioEntries = mutableListOf<Triple<Tracks.Group, Int, String?>>()
        for (group in player.currentTracks.groups) {
            if (group.type == C.TRACK_TYPE_AUDIO) {
                for (i in 0 until group.length) {
                    val label = try {
                        group.getTrackFormat(i).label
                    } catch (_: Exception) {
                        null
                    }
                    audioEntries.add(Triple(group, i, label))
                }
            }
        }
        val builder = player.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
        val resolvedIdx = resolvePreferredAudioTrackIndex(
            labels = audioEntries.map { it.third },
            variantId = variantIdOverride,
            fallbackIndex = trackIndex,
        )
        if (resolvedIdx >= 0 && audioEntries.isNotEmpty()) {
            val (targetGroup, inGroupIdx, _) = audioEntries[resolvedIdx]
            builder.addOverride(TrackSelectionOverride(targetGroup.mediaTrackGroup, listOf(inGroupIdx)))
        }
        player.trackSelectionParameters = builder.build()
        return audioEntries.size
    }

    private fun applyTrackVariantStateFromEntry(
        entry: QueuedTrackEntry,
        seq: Int,
        targetPlayer: ExoPlayer,
    ) {
        val cleanVariant = entry.variantId.trim()
        if (cleanVariant.isNotEmpty()) {
            activeVariantId = cleanVariant
            activeVariantTrackSeq = seq
            activeVariantUrl = entry.url
            desiredVariantAudioTrackIndex = entry.audioTrackIndex
            variantOriginalEntry = null
            applyDesiredAudioTrackSelection(targetPlayer, entry.audioTrackIndex, cleanVariant)
        } else {
            activeVariantId = ""
            activeVariantTrackSeq = -1
            activeVariantUrl = ""
            desiredVariantAudioTrackIndex = -1
            variantOriginalEntry = null
            clearAudioTrackOverrides(targetPlayer)
        }
    }

    private fun resetTrackVariantStateForNewTrack(clearDeckOverrides: Boolean = true) {
        activeVariantId = ""
        activeVariantTrackSeq = -1
        activeVariantUrl = ""
        desiredVariantAudioTrackIndex = -1
        variantOriginalEntry = null
        if (clearDeckOverrides && isPlayerReady()) {
            for (deck in decks) {
                clearAudioTrackOverrides(deck.player)
            }
        }
    }

    private fun applyDspSettingsToDeck(deck: PlaybackDeck) {
        val customBands = customEqBands
        if (eqModeParametric) {
            deck.dsp.setParametricEq(parametricEqPreset)
        } else if (eqPresetName == "custom" && customBands != null) {
            deck.dsp.setCustomEqBands(customBands)
        } else {
            deck.dsp.setPreset(eqPresetName)
        }
        // Reverb (generated IR) and spatial .irs share the convolver and
        // are mutually exclusive; reverb wins while selected.
        if (reverbPresetId.isNotEmpty()) {
            deck.dsp.setReverbPreset(reverbPresetId, reverbWetMix)
        } else if (spatialEffectId.isNotEmpty() && spatialEffectBytes != null) {
            deck.dsp.setSpatialImpulse(spatialEffectId, spatialEffectBytes, spatialWetMix)
        } else {
            deck.dsp.clearSpatialEffect()
        }
        deck.dsp.setCompressorConfig(compressorConfig)
        deck.dsp.setPitchRatio(pitchRatio)
        deck.dsp.setDitherEnabled(ditherEnabled)
        deck.dsp.setVolumeLeveling(volumeLevelingEnabled)
        deck.dsp.setTargetLufs(volumeTargetLufs)
        deck.dsp.setOutputGainDb(outputGainDb)
        // v2.7 DSP + ReplayGain (per-track tags) + bit-perfect bypass.
        deck.dsp.setCrossfeed(
            v27Config.dsp.crossfeedEnabled,
            v27Config.dsp.crossfeedStrengthDb,
            v27Config.dsp.crossfeedCutoffHz,
        )
        deck.dsp.setBalance(v27Config.dsp.balance)
        deck.dsp.setMonoEnabled(v27Config.dsp.monoEnabled)
        val meta = deck.currentEntry?.metadata ?: currentMetadata
        val rgApplied = V27Logic.replayGainAppliedDb(
            v27Config.replayGain,
            meta?.replayGainTrackDb, meta?.replayGainAlbumDb,
            meta?.replayGainTrackPeak, meta?.replayGainAlbumPeak,
        )
        deck.dsp.setReplayGain(v27Config.replayGain.mode, rgApplied)
        if (usbAudioManager.exclusiveEnabled) {
            usbAudioManager.updateBitPerfectDecision(
                latestAudioSpec?.sampleRate ?: 0,
                latestAudioSpec?.bitDepth ?: 0,
            )
            deck.dsp.setBitPerfectBypass(usbAudioManager.bitPerfectDecision.bypassDsp)
        } else {
            deck.dsp.setBitPerfectBypass(false)
        }
        deck.sink.outputMode = outputMode
        // v2.8: DoP 直通僅在 DSD 模式為 dop/native 且 USB 獨佔啟用時；
        // HiRes Direct 格式/緩衝下一首生效。
        val dopWanted = v28Config.dsd.mode != "pcm" && usbAudioManager.exclusiveEnabled
        deck.sink.dopPassthroughEnabled = dopWanted
        DsdExtractor.dopOutputEnabled = dopWanted
        deck.sink.hiresDirectEnabled = v28Config.hiresDirect.enabled
        deck.sink.hiresDirectFormat = v28Config.hiresDirect.format
        deck.sink.hiresBitPerfectMode = v28Config.hiresDirect.bitPerfectMode
        deck.sink.hiresBufferBytes = v28Config.hiresDirect.bufferBytes
        val entryUrl = deck.currentEntry?.url.orEmpty()
        deck.sink.reverseEnabled = reverseEnabled && entryUrl.isNotEmpty() &&
            isLocalTrackUrl(entryUrl)
    }

    private fun applyDspSettingsToAllDecks() {
        if (!isPlayerReady()) return
        for (deck in decks) applyDspSettingsToDeck(deck)
    }

    fun setOutputGainDb(gainDb: Double) = mainHandler.post {
        outputGainDb = PureToneDspAudioProcessor.sanitizeOutputGainDb(gainDb)
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.setOutputGainDb(outputGainDb)
            }
        }
    }

    /**
     * Switches EQ preset smoothly inside [PureToneDspAudioProcessor] using a 35ms dual-bank
     * cosine crossfade in 64-bit Double precision — mathematically zero pops or volume drops.
     */
    fun setEqPreset(preset: String) = mainHandler.post {
        eqModeParametric = false
        eqPresetName = preset
        customEqBands = if (preset == "custom") customEqBands else null
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.setPreset(preset)
            }
        }
    }

    fun setEqBands(gainsDb: DoubleArray) = mainHandler.post {
        eqModeParametric = false
        val copy = gainsDb.copyOf()
        customEqBands = copy
        eqPresetName = if (copy.all { kotlin.math.abs(it) < 0.05 }) "flat" else "custom"
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.setCustomEqBands(copy)
            }
        }
    }

    fun applySpatialEffectBytes(effectId: String, wavBytes: ByteArray?, wetMix: Double): Boolean {
        if (effectId.isNotEmpty()) reverbPresetId = ""
        spatialEffectId = effectId
        spatialEffectBytes = wavBytes
        spatialWetMix = if (wetMix.isFinite()) wetMix.coerceIn(0.0, 1.0) else 0.85
        var loaded = true
        mainHandler.post {
            if (isPlayerReady()) {
                for (deck in decks) {
                    val ok = deck.dsp.setSpatialImpulse(spatialEffectId, spatialEffectBytes, spatialWetMix)
                    if (!ok) loaded = false
                }
            }
        }
        return loaded
    }

    fun setSpatialWetMix(wetMix: Double) = mainHandler.post {
        spatialWetMix = if (wetMix.isFinite()) wetMix.coerceIn(0.0, 1.0) else 0.85
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.setSpatialWetMix(spatialWetMix)
            }
        }
    }

    fun clearSpatialEffect() = mainHandler.post {
        spatialEffectId = ""
        spatialEffectBytes = null
        if (isPlayerReady()) {
            for (deck in decks) {
                deck.dsp.clearSpatialEffect()
            }
        }
    }

    // ---- v2.6: parametric EQ / compressor / reverb / pitch / reverse ----

    fun setParametricEq(preset: ParametricEqPreset) = mainHandler.post {
        parametricEqPreset = preset.sanitized()
        eqModeParametric = true
        applyDspSettingsToAllDecks()
    }

    fun setCompressorConfig(config: CompressorConfig) = mainHandler.post {
        compressorConfig = config.sanitized()
        applyDspSettingsToAllDecks()
    }

    /** Returns false for an unknown preset id. Empty id clears reverb. */
    fun setReverbPreset(presetId: String, wetMix: Double): Boolean {
        val clean = presetId.trim()
        if (clean.isNotEmpty() && ReverbPreset.fromId(clean) == null) return false
        mainHandler.post {
            reverbPresetId = clean
            reverbWetMix = if (wetMix.isFinite()) wetMix.coerceIn(0.0, 1.0) else 0.35
            if (clean.isNotEmpty()) {
                // Convolver is shared with spatial effects (mutually exclusive).
                spatialEffectId = ""
                spatialEffectBytes = null
            }
            applyDspSettingsToAllDecks()
        }
        return true
    }

    fun setPitchRatio(ratio: Double) = mainHandler.post {
        pitchRatio = if (ratio.isFinite()) ratio.coerceIn(0.5, 2.0) else 1.0
        applyDspSettingsToAllDecks()
    }

    fun setDitherEnabled(enabled: Boolean) = mainHandler.post {
        ditherEnabled = enabled
        applyDspSettingsToAllDecks()
    }

    fun setOutputMode(mode: String) = mainHandler.post {
        outputMode = when (mode.trim()) {
            "float", "int16", "lowLatency" -> mode.trim()
            else -> "auto"
        }
        applyDspSettingsToAllDecks()
    }

    /**
     * Chunk reverse playback. Local files only: returns an error string
     * when the current track is a remote stream. With no track loaded the
     * setting is stored and applies to the next local track; remote tracks
     * never get reversed (sink flag is gated per entry in applyDsp).
     */
    fun setReverseEnabled(enabled: Boolean): String? {
        if (enabled && isPlayerReady()) {
            val url = activeDeck.currentEntry?.url.orEmpty()
            if (url.isNotEmpty() && !isLocalTrackUrl(url)) {
                return "倒放僅支援本地檔案，串流不支援"
            }
        }
        mainHandler.post {
            reverseEnabled = enabled
            applyDspSettingsToAllDecks()
        }
        return null
    }

    // ---- v2.6: USB DAC exclusive ----

    fun usbDiagnostics(): UsbAudioManager.Diagnostics = usbAudioManager.diagnostics()

    fun usbDevices(): List<UsbAudioManager.DeviceSummary> = usbAudioManager.listDevices()

    fun requestUsbPermission(callback: (Boolean) -> Unit) {
        usbAudioManager.requestPermission(callback)
    }

    fun setUsbAudioConfig(
        enabled: Boolean,
        promptOnInsert: Boolean,
        volumeMode: String,
        digitalVolumePercent: Int,
        hardwareVolumeDb: Double?,
    ) = mainHandler.post {
        usbAudioManager.setPromptOnInsert(promptOnInsert)
        usbAudioManager.setVolumeMode(
            when (volumeMode.trim().lowercase()) {
                "hardware" -> UsbAudioManager.VolumeMode.HARDWARE
                "fixed_0db", "fixed0db", "fixed" -> UsbAudioManager.VolumeMode.FIXED_0DB
                else -> UsbAudioManager.VolumeMode.DIGITAL
            },
        )
        usbAudioManager.setDigitalVolumePercent(digitalVolumePercent)
        recordDeviceVolumeMemory(digitalVolumePercent)
        if (hardwareVolumeDb != null && hardwareVolumeDb.isFinite()) {
            usbAudioManager.setHardwareVolumeDb(hardwareVolumeDb)
        }
        val wasEnabled = usbAudioManager.exclusiveEnabled
        usbAudioManager.setExclusiveEnabled(enabled)
        if (enabled) {
            syncUsbPreferredDeck()
            // Single-deck, speed locked to 1x in exclusive mode.
            currentBaseSpeed = 1.0f
            if (isPlayerReady()) {
                exoPlayer.playbackParameters = PlaybackParameters(1.0f)
                cleanupFadingOutDeck()
            }
            startUsbWatchdog()
            if (!wasEnabled) reconfigureActiveDeckForOutputSwitch()
        } else {
            stopUsbWatchdog()
            if (wasEnabled) reconfigureActiveDeckForOutputSwitch()
        }
        // v1.0.1 per-output：USB 獨佔開關即輸出裝置切換，通知 JS 套用設定檔。
        if (wasEnabled != enabled) scheduleOutputDeviceChangedEmit()
    }

    /**
     * Re-prepares the active deck at the current position so the sink
     * re-configures on the newly selected output path (USB <-> system).
     */
    private fun reconfigureActiveDeckForOutputSwitch() {
        if (!isPlayerReady()) return
        val entry = activeDeck.currentEntry ?: return
        val item = exoPlayer.currentMediaItem ?: return
        val posMs = exoPlayer.currentPosition.coerceAtLeast(0L)
        val wasPlaying = exoPlayer.playWhenReady
        syncUsbPreferredDeck()
        applyDspSettingsToDeck(activeDeck)
        isExplicitLoading = true
        try {
            exoPlayer.setMediaItem(item, posMs)
            exoPlayer.prepare()
            exoPlayer.playWhenReady = wasPlaying
        } finally {
            isExplicitLoading = false
        }
        PlaybackFlightRecorder.record(
            applicationContext,
            "OUTPUT_SWITCH",
            "usb=${usbAudioManager.exclusiveEnabled} pos=$posMs entry=${entry.mediaId}",
        )
    }

    private fun startUsbWatchdog() {
        if (usbWatchdogRunnable != null) return
        val runnable = object : Runnable {
            override fun run() {
                if (!usbAudioManager.exclusiveEnabled) {
                    usbWatchdogRunnable = null
                    return
                }
                val stats = usbAudioManager.streamStats()
                val streaming = usbAudioManager.isStreaming()
                val fatal = stats.getOrElse(5) { 0L } != 0L
                if (streaming) usbWasStreaming = true
                if ((fatal || (usbWasStreaming && !streaming)) && !usbRecoveryInProgress) {
                    // DAC died or was unplugged mid-stream: fall back to
                    // system output at the current position instead of
                    // leaving playback stuck on a dead sink.
                    usbRecoveryInProgress = true
                    usbWasStreaming = false
                    PlaybackFlightRecorder.record(
                        applicationContext,
                        "USB_FALLBACK",
                        "fatal=$fatal error=${usbAudioManager.diagnostics().lastError}",
                    )
                    usbAudioManager.setExclusiveEnabled(false)
                    bridgeListener?.onMediaCommand("usbExclusiveFallback", null)
                    reconfigureActiveDeckForOutputSwitch()
                    usbRecoveryInProgress = false
                    usbWatchdogRunnable = null
                    return
                }
                mainHandler.postDelayed(this, 1000L)
            }
        }
        usbWatchdogRunnable = runnable
        mainHandler.postDelayed(runnable, 1000L)
    }

    private fun stopUsbWatchdog() {
        usbWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        usbWatchdogRunnable = null
        usbWasStreaming = false
    }

    private fun registerUsbDetachReceiver() {
        if (usbDetachReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    UsbManager.ACTION_USB_DEVICE_DETACHED -> {
                        if (usbAudioManager.exclusiveEnabled) {
                            usbAudioManager.setExclusiveEnabled(false)
                            stopUsbWatchdog()
                            bridgeListener?.onMediaCommand("usbExclusiveFallback", null)
                            reconfigureActiveDeckForOutputSwitch()
                        }
                    }
                    UsbManager.ACTION_USB_DEVICE_ATTACHED -> {
                        if (v27Config.usb.autoStartOnInsert) {
                            mainHandler.post { maybeAutoStartUsb() }
                        } else if (usbAudioManager.promptOnInsert) {
                            bridgeListener?.onMediaCommand("usbDeviceAttached", null)
                        }
                    }
                }
            }
        }
        usbDetachReceiver = receiver
        val filter = IntentFilter().apply {
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
        }
        ContextCompat.registerReceiver(
            this,
            receiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    private fun unregisterUsbDetachReceiver() {
        val receiver = usbDetachReceiver ?: return
        usbDetachReceiver = null
        try {
            unregisterReceiver(receiver)
        } catch (_: Exception) {
        }
    }

    // ---- v2.7: config / TTS / stream stats / driver release ----

    fun setV27Config(configJson: JSONObject?) = mainHandler.post {
        val parsed = V27Config.fromJson(configJson)
        // Merge native per-device volume memory (recorded on volume change).
        val remembered = loadDeviceVolumeMemory()
        v27Config = if (remembered.isNotEmpty()) {
            parsed.copy(
                usb = parsed.usb.copy(
                    deviceInitialVolume = remembered + parsed.usb.deviceInitialVolume,
                ),
            )
        } else {
            parsed
        }
        usbAudioManager.setV27Options(v27Config.usb)
        LocalAudioTagParser.preferredMetadataEncoding = v27Config.metadataEncoding
        v27ChunkBytes = v27Config.network.chunkKb * 1024
        v27PersistedBufferSec = v27Config.network.bufferSec
        v27PersistedQuickStart = v27Config.network.quickStart
        // Persist network buffer for the next deck build (LoadControl is
        // immutable per player; chunk size above applies immediately).
        getSharedPreferences(POLICY_PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putInt(KEY_V27_BUFFER_SEC, v27Config.network.bufferSec)
            .putBoolean(KEY_V27_QUICK_START, v27Config.network.quickStart)
            .apply()
        applyDspSettingsToAllDecks()
        if (v27Config.usb.autoStartOnInsert && !usbAudioManager.exclusiveEnabled) {
            maybeAutoStartUsb()
        }
    }

    // ---- v2.8: 設定 / UPnP renderer+server / 處理後投放 / Chromecast /
    //      DoP / SACD ISO / HiRes Direct 偵測 ----
    // 所有網路服務只在使用者主動開啟/點選時啟動；本地播放零聯網守衛不動。

    fun setV28Config(configJson: JSONObject?) = mainHandler.post {
        v28Config = V28Config.fromJson(configJson)
        applyDspSettingsToAllDecks()
        if (v28Config.upnpRenderer.autoStart && upnpRendererServer?.isRunning() != true) {
            // 自動啟動：先以空曲庫啟動 renderer；分享曲庫需在面板按啟動
            // （曲庫清單由前端掃描後傳入，避免背景自行掃描/聯網）。
            startUpnpRenderer(
                v28Config.upnpRenderer.serviceName,
                shareLibrary = false,
                library = emptyList(),
            )
        }
    }

    private fun ensureUpnpRendererServer(): UpnpRendererServer {
        upnpRendererServer?.let { return it }
        val server = UpnpRendererServer(
            applicationContext,
            object : UpnpRendererServer.Callbacks {
                override fun onSetUri(uri: String, title: String, artist: String, album: String) {
                    mainHandler.post {
                        loadTrack(
                            url = uri,
                            headers = emptyMap(),
                            metadata = TrackMetadataPayload(
                                title = title.ifBlank { "UPnP" },
                                artist = artist,
                                album = album,
                                coverUrl = null,
                                durationMs = 0L,
                            ),
                            autoPlay = true,
                            trackSeq = currentTrackSeq + 1,
                        )
                    }
                }

                override fun onPlay() { play() }
                override fun onPause() { pause() }
                override fun onStop() { pause() }
                override fun onSeek(positionMs: Long) { seekTo(positionMs) }
                override fun onSetVolumePercent(percent: Int) {
                    v28RendererVolumePercent = percent.coerceIn(0, 100)
                    setVolume(v28RendererVolumePercent / 100f)
                }

                override fun queryState(): UpnpRendererServer.RendererState {
                    val meta = currentMetadata
                    val playing = isPlayerReady() && exoPlayer.isPlaying
                    val position = if (isPlayerReady()) {
                        exoPlayer.currentPosition.coerceAtLeast(0L)
                    } else {
                        0L
                    }
                    val duration = if (isPlayerReady() && exoPlayer.duration > 0) {
                        exoPlayer.duration
                    } else {
                        meta?.durationMs ?: 0L
                    }
                    return UpnpRendererServer.RendererState(
                        transportState = when {
                            playing -> "PLAYING"
                            meta != null -> "PAUSED_PLAYBACK"
                            else -> "STOPPED"
                        },
                        positionMs = position,
                        durationMs = duration,
                        uri = decks.getOrNull(activeDeckIndex)?.currentEntry?.url.orEmpty(),
                        title = meta?.title.orEmpty(),
                        artist = meta?.artist.orEmpty(),
                        album = meta?.album.orEmpty(),
                        volumePercent = v28RendererVolumePercent,
                    )
                }
            },
        )
        upnpRendererServer = server
        return server
    }

    fun startUpnpRenderer(
        serviceName: String,
        shareLibrary: Boolean,
        library: List<UpnpRendererServer.LibraryTrack>,
    ): UpnpRendererServer.ServerInfo = ensureUpnpRendererServer()
        .start(serviceName, shareLibrary, library)

    fun stopUpnpRenderer(): UpnpRendererServer.ServerInfo {
        upnpRendererServer?.stop()
        return upnpRendererServer?.info() ?: UpnpRendererServer.ServerInfo(
            running = false,
            serviceName = v28Config.upnpRenderer.serviceName,
            rendererUrl = "",
            serverUrl = "",
            libraryTrackCount = 0,
        )
    }

    fun upnpRendererInfo(): UpnpRendererServer.ServerInfo =
        upnpRendererServer?.info() ?: UpnpRendererServer.ServerInfo(
            running = false,
            serviceName = v28Config.upnpRenderer.serviceName,
            rendererUrl = "",
            serverUrl = "",
            libraryTrackCount = 0,
        )

    private fun setProcessedTapEnabled(enabled: Boolean) {
        if (!isPlayerReady()) return
        for (deck in decks) {
            deck.sink.processedPcmTap = if (enabled) {
                { buffer, rate, channels, encoding ->
                    processedStreamServer.onProcessedPcm(buffer, rate, channels, encoding)
                }
            } else {
                null
            }
        }
    }

    /**
     * 處理後音訊投放（UPnP）：processed = DSP 後即時串流（WAV/FLAC），
     * original = 送原檔 token 路由。forceDsdAsPcm 時 DSD 一律走處理後
     * PCM 串流（本機 DSD 已轉 PCM/DoP，投放不送 DSD 原始位元流）。
     * 回傳錯誤訊息（繁體）或 null（成功，streamUrl 經 callback）。
     */
    fun castProcessedToUpnp(
        rendererId: String,
        rendererName: String,
        avTransportControlUrl: String,
        sourceMode: String,
        format: String,
        forceDsdAsPcm: Boolean,
        sampleRateCapHz: Int,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        originalFilePath: String,
        originalMimeType: String,
        callback: (error: String?, streamUrl: String?) -> Unit,
    ) {
        serviceScope.launch {
            val isDsd = originalFilePath.endsWith(".dsf", true) ||
                originalFilePath.endsWith(".dff", true) ||
                originalFilePath.endsWith(".dsd", true)
            val useProcessed = sourceMode != "original" || (isDsd && forceDsdAsPcm)
            val streamUrl: String?
            val mimeType: String
            if (useProcessed) {
                streamUrl = processedStreamServer.startProcessedStream(
                    format, sampleRateCapHz, forceDsdAsPcm,
                )
                mimeType = if (format == "flac") "audio/flac" else "audio/wav"
                if (streamUrl != null) {
                    mainHandler.post { setProcessedTapEnabled(true) }
                }
            } else {
                if (originalFilePath.isBlank()) {
                    callback("送原檔模式需要本地檔案，請先播放本地曲目或改用處理後串流", null)
                    return@launch
                }
                streamUrl = processedStreamServer.registerOriginalFile(
                    originalFilePath,
                    originalMimeType.ifBlank {
                        UpnpRendererServer.mimeTypeForExtension(
                            originalFilePath.substringAfterLast('.', ""),
                        )
                    },
                )
                mimeType = originalMimeType.ifBlank { "audio/*" }
            }
            if (streamUrl.isNullOrBlank()) {
                callback("無法建立區域網路串流，請確認已連上 Wi-Fi 後重試", null)
                return@launch
            }
            if (avTransportControlUrl.isBlank()) {
                callback("找不到投放裝置的控制位址，請重新搜尋裝置", null)
                return@launch
            }
            val dlna = DlnaController(applicationContext)
            v28CastDlna = dlna
            val renderer = DlnaController.Renderer(
                id = rendererId,
                friendlyName = rendererName,
                manufacturer = "",
                modelName = "",
                descriptionUrl = "",
                avTransportControlUrl = avTransportControlUrl,
            )
            val error = dlna.cast(
                renderer, streamUrl, title, artist, album,
                if (useProcessed) 0L else durationMs, mimeType,
            )
            callback(error, if (error == null) streamUrl else null)
        }
    }

    fun stopProcessedCast() {
        setProcessedTapEnabled(false)
        processedStreamServer.stopAll()
        serviceScope.launch { runCatching { v28CastDlna?.stop() } }
        v28CastDlna = null
    }

    fun discoverChromecast(
        callback: (List<ChromecastController.DeviceInfo>, String?) -> Unit,
    ) = chromecastController.discover(callback = callback)

    fun startChromecast(
        deviceId: String,
        sampleRateCapHz: Int,
        useProcessedAudio: Boolean,
        format: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        originalFilePath: String,
        originalMimeType: String,
        callback: (error: String?) -> Unit,
    ) {
        val streamUrl: String?
        val contentType: String
        if (useProcessedAudio || originalFilePath.isBlank()) {
            streamUrl = processedStreamServer.startProcessedStream(
                format, sampleRateCapHz, forceDsdAsPcm = true,
            )
            contentType = ChromecastController.contentTypeForFormat(format)
            if (streamUrl != null) setProcessedTapEnabled(true)
        } else {
            streamUrl = processedStreamServer.registerOriginalFile(
                originalFilePath,
                originalMimeType.ifBlank {
                    UpnpRendererServer.mimeTypeForExtension(
                        originalFilePath.substringAfterLast('.', ""),
                    )
                },
            )
            contentType = originalMimeType.ifBlank { "audio/*" }
        }
        if (streamUrl.isNullOrBlank()) {
            callback("無法建立區域網路串流，請確認已連上 Wi-Fi 後重試")
            return
        }
        chromecastController.startCast(
            deviceId, streamUrl, contentType, title, artist, album,
            if (useProcessedAudio) 0L else durationMs, callback,
        )
    }

    fun stopChromecast() {
        chromecastController.stop()
        setProcessedTapEnabled(false)
        processedStreamServer.stopAll()
    }

    fun setChromecastVolumePercent(percent: Int) =
        chromecastController.setVolumePercent(percent)

    fun chromecastState(): ChromecastController.CastState = chromecastController.state()

    /** HiRes Direct 偵測：機型清單 + audio policy direct output 解析。 */
    fun probeHiResDirect(): JSONObject {
        val brand = Build.BRAND.orEmpty()
        val model = Build.MODEL.orEmpty()
        val match = V28Logic.matchHiResDirectDevice(brand, model)
        val policyPaths = listOf(
            "/vendor/etc/audio_policy_configuration.xml",
            "/odm/etc/audio_policy_configuration.xml",
            "/system/etc/audio_policy_configuration.xml",
            "/etc/audio_policy_configuration.xml",
        )
        val foundFiles = mutableListOf<String>()
        val outputs = mutableListOf<V28Logic.AudioPolicyOutput>()
        for (path in policyPaths) {
            val file = java.io.File(path)
            if (!file.canRead()) continue
            val xml = runCatching { file.readText() }.getOrNull() ?: continue
            foundFiles.add(path)
            outputs.addAll(V28Logic.parseAudioPolicyConfiguration(xml))
        }
        val direct = outputs.filter { it.isDirect }
        val rates = V28Logic.hiResDirectSupportedRates(outputs)
        val arr = org.json.JSONArray()
        for (out in direct) {
            arr.put(
                JSONObject()
                    .put("name", out.name)
                    .put("flags", out.flags)
                    .put("samplingRates", org.json.JSONArray(out.samplingRates))
                    .put("formats", org.json.JSONArray(out.formats))
                    .put("isDirect", true),
            )
        }
        return JSONObject()
            .put("ok", true)
            .put("brand", brand)
            .put("model", model)
            .put("brandMatched", match.brandMatched)
            .put("modelMatched", match.modelMatched)
            .put("policyFiles", org.json.JSONArray(foundFiles))
            .put("directOutputs", arr)
            .put("supportedRates", org.json.JSONArray(rates))
    }

    /** SACD ISO 曲目列表（未壓縮 DSD 可播；DST 明示不支援）。 */
    fun listSacdTracks(path: String): JSONObject {
        val file = resolveSacdFile(path)
            ?: return JSONObject().put("ok", false)
                .put("error", "找不到 SACD ISO 檔案，請重新選擇檔案")
        return try {
            val disc = SacdIso.parse(file)
            val areas = org.json.JSONArray()
            val tracks = org.json.JSONArray()
            for (area in disc.areas) {
                areas.put(
                    JSONObject()
                        .put("areaIndex", area.areaIndex)
                        .put("kind", area.kind)
                        .put("channels", area.channels)
                        .put("dst", area.dst)
                        .put("trackCount", area.tracks.size),
                )
                for (track in area.tracks) {
                    tracks.put(
                        JSONObject()
                            .put("areaIndex", track.areaIndex)
                            .put("trackNumber", track.trackNumber)
                            .put("title", track.title)
                            .put("startLsn", track.startLsn)
                            .put("lengthLsn", track.lengthLsn)
                            .put("durationSec", track.durationSec)
                            .put("channels", track.channels)
                            .put("dst", track.dst),
                    )
                }
            }
            JSONObject().put("ok", true).put(
                "disc",
                JSONObject()
                    .put("albumTitle", disc.albumTitle)
                    .put("iso9660VolumeId", disc.iso9660VolumeId)
                    .put("areas", areas)
                    .put("tracks", tracks),
            )
        } catch (e: SacdIso.SacdException) {
            JSONObject().put("ok", false).put("error", e.message ?: "SACD ISO 解析失敗")
        } catch (e: Exception) {
            JSONObject().put("ok", false)
                .put("error", "SACD ISO 解析失敗，請確認檔案完整後重試")
        }
    }

    /** 擷取未壓縮 DSD 曲目為 DSF 快取檔，回傳 file:// URI 播放。 */
    fun extractSacdTrack(path: String, areaIndex: Int, trackNumber: Int): JSONObject {
        val file = resolveSacdFile(path)
            ?: return JSONObject().put("ok", false).put("fileUri", "")
                .put("error", "找不到 SACD ISO 檔案，請重新選擇檔案")
        return try {
            val disc = SacdIso.parse(file)
            val track = disc.tracks.firstOrNull {
                it.areaIndex == areaIndex && it.trackNumber == trackNumber
            } ?: return JSONObject().put("ok", false).put("fileUri", "")
                .put("error", "找不到這首 SACD 曲目，請重新整理曲目列表")
            if (track.dst) {
                return JSONObject().put("ok", false).put("fileUri", "")
                    .put("error", "此曲目為 DST 壓縮，v2.8 僅支援未壓縮 DSD 曲目")
            }
            val dir = java.io.File(cacheDir, "sacd").apply { mkdirs() }
            val out = java.io.File(
                dir,
                "${file.nameWithoutExtension}-a$areaIndex-t$trackNumber.dsf",
            )
            if (!out.exists() || out.length() == 0L) {
                SacdIso.extractTrackToDsf(file, track, out)
            }
            JSONObject().put("ok", true)
                .put("fileUri", Uri.fromFile(out).toString())
                .put("title", track.title.ifBlank { "Track $trackNumber" })
                .put("durationSec", track.durationSec)
        } catch (e: SacdIso.SacdException) {
            JSONObject().put("ok", false).put("fileUri", "")
                .put("error", e.message ?: "SACD 曲目擷取失敗")
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("fileUri", "")
                .put("error", "SACD 曲目擷取失敗，請確認儲存空間後重試")
        }
    }

    private fun resolveSacdFile(path: String): java.io.File? {
        val clean = path.trim()
        if (clean.isBlank()) return null
        val direct = when {
            clean.startsWith("file://") -> Uri.parse(clean).path?.let { java.io.File(it) }
            clean.startsWith("/") -> java.io.File(clean)
            else -> null
        }
        if (direct != null && direct.isFile) return direct
        if (clean.startsWith("content://")) {
            // SAF 選取的 ISO 落盤到快取再解析（大檔可能需時，僅使用者點選時）。
            return runCatching {
                val dir = java.io.File(cacheDir, "sacd").apply { mkdirs() }
                val out = java.io.File(dir, "picked-${clean.hashCode()}.iso")
                if (!out.exists() || out.length() == 0L) {
                    contentResolver.openInputStream(Uri.parse(clean))?.use { input ->
                        out.outputStream().use { output -> input.copyTo(output) }
                    } ?: return null
                }
                out.takeIf { it.isFile }
            }.getOrNull()
        }
        return direct?.takeIf { it.isFile }
    }

    private fun loadDeviceVolumeMemory(): Map<String, Int> {
        val raw = getSharedPreferences(POLICY_PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_V27_DEVICE_VOLUMES, "") ?: ""
        if (raw.isBlank()) return emptyMap()
        return runCatching {
            val obj = JSONObject(raw)
            val map = mutableMapOf<String, Int>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                map[key] = obj.optInt(key, 70).coerceIn(0, 100)
            }
            map
        }.getOrDefault(emptyMap())
    }

    private fun recordDeviceVolumeMemory(percent: Int) {
        val key = usbAudioManager.deviceKey()
        if (key.isBlank()) return
        val map = loadDeviceVolumeMemory().toMutableMap()
        map[key] = percent.coerceIn(0, 100)
        val obj = JSONObject()
        for ((k, v) in map) obj.put(k, v)
        getSharedPreferences(POLICY_PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(KEY_V27_DEVICE_VOLUMES, obj.toString())
            .apply()
        v27Config = v27Config.copy(
            usb = v27Config.usb.copy(deviceInitialVolume = map),
        )
        usbAudioManager.setV27Options(v27Config.usb)
    }

    /** Releases the USB driver back to the system (v2.7 release switches). */
    private fun releaseUsbDriver() {
        if (!usbAudioManager.exclusiveEnabled) return
        usbAudioManager.setExclusiveEnabled(false)
        stopUsbWatchdog()
        bridgeListener?.onMediaCommand("usbExclusiveFallback", null)
        reconfigureActiveDeckForOutputSwitch()
    }

    private fun maybeAutoStartUsb() {
        if (!v27Config.usb.autoStartOnInsert || usbAudioManager.exclusiveEnabled) return
        if (!usbAudioManager.hasPermissionForFirstDevice()) return
        setUsbAudioConfig(
            enabled = true,
            promptOnInsert = usbAudioManager.promptOnInsert,
            volumeMode = usbAudioManager.volumeMode.name.lowercase(),
            digitalVolumePercent = usbAudioManager.digitalVolumePercent,
            hardwareVolumeDb = usbAudioManager.hardwareVolumeDb,
        )
    }

    fun registerHomeKeyReceiver() {
        if (homeKeyReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != Intent.ACTION_CLOSE_SYSTEM_DIALOGS) return
                val reason = intent.getStringExtra("reason") ?: return
                if (reason == "homekey" && v27Config.usb.releaseOnHome) {
                    mainHandler.post { releaseUsbDriver() }
                }
            }
        }
        homeKeyReceiver = receiver
        ContextCompat.registerReceiver(
            this,
            receiver,
            IntentFilter(Intent.ACTION_CLOSE_SYSTEM_DIALOGS),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    // ---- TTS announcement with ducking ----

    private fun ensureTtsEngine(onReady: (TextToSpeech) -> Unit) {
        val existing = ttsEngine
        if (existing != null && ttsReady) {
            onReady(existing)
            return
        }
        if (existing != null) return // still initializing
        ttsEngine = TextToSpeech(applicationContext) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            if (ttsReady) {
                ttsEngine?.language = Locale.TAIWAN
                ttsEngine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) = Unit
                    override fun onDone(utteranceId: String?) {
                        mainHandler.post { restoreTtsDucking() }
                    }
                    @Deprecated("deprecated")
                    override fun onError(utteranceId: String?) {
                        mainHandler.post { restoreTtsDucking() }
                    }
                })
                ttsEngine?.let(onReady)
            }
        }
    }

    private fun restoreTtsDucking() {
        val restore = ttsDuckRestoreVolume ?: return
        ttsDuckRestoreVolume = null
        if (isPlayerReady()) exoPlayer.volume = restore
    }

    fun speakTts(text: String, volumePercent: Int, voiceName: String, ducking: Boolean) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        mainHandler.post {
            ensureTtsEngine { engine ->
                if (voiceName.isNotBlank()) {
                    engine.voices?.firstOrNull { it.name == voiceName }?.let { engine.voice = it }
                }
                if (ducking && isPlayerReady() && exoPlayer.isPlaying) {
                    if (ttsDuckRestoreVolume == null) {
                        ttsDuckRestoreVolume = exoPlayer.volume
                    }
                    exoPlayer.volume = (ttsDuckRestoreVolume ?: 1.0f) * 0.25f
                }
                val params = Bundle().apply {
                    putFloat(
                        TextToSpeech.Engine.KEY_PARAM_VOLUME,
                        volumePercent.coerceIn(0, 100) / 100.0f,
                    )
                }
                engine.speak(clean, TextToSpeech.QUEUE_FLUSH, params, "miyin-tts")
            }
        }
    }

    fun listTtsVoices(callback: (List<String>) -> Unit) {
        mainHandler.post {
            ensureTtsEngine { engine ->
                callback(engine.voices?.map { it.name }?.sorted() ?: emptyList())
            }
            if (ttsEngine == null) callback(emptyList())
        }
    }

    // ---- Stream stats (download rate + Wi-Fi link speed + ICY) ----

    data class StreamStats(
        val downloadRateMbps: Double,
        val wifiLinkSpeedMbps: Int,
        val isWifi: Boolean,
        val icyTitle: String,
    )

    fun streamStats(): StreamStats {
        val now = SystemClock.elapsedRealtime()
        val rx = TrafficStats.getUidRxBytes(android.os.Process.myUid())
        if (rx >= 0 && lastRxBytes >= 0 && now > lastRxAtMs) {
            val seconds = (now - lastRxAtMs) / 1000.0
            if (seconds >= 0.5) {
                lastDownloadRateMbps =
                    ((rx - lastRxBytes).coerceAtLeast(0L) * 8.0 / seconds / 1_000_000.0)
                lastRxBytes = rx
                lastRxAtMs = now
            }
        } else if (rx >= 0) {
            lastRxBytes = rx
            lastRxAtMs = now
        }
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        @Suppress("DEPRECATION")
        val linkSpeed = runCatching { wifi?.connectionInfo?.linkSpeed ?: 0 }.getOrDefault(0)
        val connectivity =
            applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val isWifi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val caps = connectivity?.activeNetwork?.let { connectivity.getNetworkCapabilities(it) }
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        } else {
            @Suppress("DEPRECATION")
            connectivity?.activeNetworkInfo?.type == ConnectivityManager.TYPE_WIFI
        }
        return StreamStats(
            downloadRateMbps = Math.round(lastDownloadRateMbps * 100.0) / 100.0,
            wifiLinkSpeedMbps = linkSpeed.coerceAtLeast(0),
            isWifi = isWifi,
            icyTitle = icyTitle,
        )
    }

    // ---- v2.6: signal path panel ----

    /**
     * Honest signal-path snapshot: source format -> decode -> DSP state ->
     * output mode -> actual output format -> device. Values that are not
     * known are reported as empty/0 rather than invented.
     */
    fun signalPathSnapshot(): Map<String, Any> {
        val spec = latestAudioSpec
        val deck = if (isPlayerReady()) activeDeck else null
        val dspSnap = deck?.dsp?.snapshot()
        val sink = deck?.sink
        val usbDiag = usbAudioManager.diagnostics()
        val usingUsb = deck?.switchingSink?.usingUsb == true
        val entryUrl = deck?.currentEntry?.url.orEmpty()
        val outputDeviceName = when {
            usingUsb -> usbDiag.productName.ifBlank { usbDiag.deviceName }
            else -> systemOutputDeviceName()
        }
        return mapOf(
            "sourceCodec" to (spec?.codec ?: ""),
            "sourceSampleRate" to (spec?.sampleRate ?: 0),
            "sourceBitDepth" to (spec?.bitDepth ?: 0),
            "sourceChannels" to (spec?.channels ?: 0),
            "sourceBitrateKbps" to (spec?.bitrateKbps ?: 0),
            "isLocalSource" to (entryUrl.isNotEmpty() && isLocalTrackUrl(entryUrl)),
            "cueStartMs" to (deck?.currentEntry?.cueStartMs ?: -1L),
            "cueEndMs" to (deck?.currentEntry?.cueEndMs ?: -1L),
            "eqMode" to (dspSnap?.eqMode ?: "graphic"),
            "eqPreset" to (dspSnap?.eqPreset ?: eqPresetName),
            "parametricBandCount" to (dspSnap?.parametricBandCount ?: 0),
            "parametricActiveBands" to (dspSnap?.parametricActiveBands ?: 0),
            "eqInputGainDb" to (dspSnap?.eqInputGainDb ?: 0.0),
            "eqOutputGainDb" to (dspSnap?.eqOutputGainDb ?: 0.0),
            "compressorEnabled" to (dspSnap?.compressorEnabled ?: false),
            "compressorGainReductionDb" to (dspSnap?.compressorGainReductionDb ?: 0.0),
            "spatialActive" to (dspSnap?.spatialActive ?: false),
            "spatialEffectId" to (dspSnap?.spatialEffectId ?: ""),
            "reverbId" to (dspSnap?.reverbId ?: ""),
            "levelingEnabled" to (dspSnap?.levelingEnabled ?: volumeLevelingEnabled),
            "outputGainDb" to (dspSnap?.outputGainDb ?: outputGainDb),
            "pitchRatio" to (dspSnap?.pitchRatio ?: pitchRatio),
            "speed" to currentBaseSpeed.toDouble(),
            "ditherEnabled" to ditherEnabled,
            "reverseEnabled" to reverseEnabled,
            "outputMode" to outputMode,
            "outputSampleRate" to (sink?.outputSampleRate ?: 0),
            "outputChannels" to (sink?.outputChannelCount ?: 0),
            "outputEncoding" to when (sink?.outputEncoding) {
                C.ENCODING_PCM_FLOAT -> "float32"
                C.ENCODING_PCM_16BIT -> "int16"
                else -> ""
            },
            "usingUsbExclusive" to usingUsb,
            "usbExclusiveEnabled" to usbAudioManager.exclusiveEnabled,
            "outputDeviceName" to outputDeviceName,
            "processedFrames" to (dspSnap?.processedFrames ?: 0L),
            // v2.7
            "crossfeedEnabled" to (dspSnap?.crossfeedEnabled ?: false),
            "crossfeedStrengthDb" to (dspSnap?.crossfeedStrengthDb ?: 0.0),
            "crossfeedCutoffHz" to (dspSnap?.crossfeedCutoffHz ?: 0),
            "balance" to (dspSnap?.balance ?: 0.0),
            "monoEnabled" to (dspSnap?.monoEnabled ?: false),
            "replayGainMode" to (dspSnap?.replayGainMode ?: "off"),
            "replayGainAppliedDb" to (dspSnap?.replayGainAppliedDb ?: 0.0),
            "loudnessPriority" to when {
                dspSnap?.replayGainMode != null && dspSnap.replayGainMode != "off" &&
                    deck?.dsp?.replayGainAppliedDb != null -> "replayGain"
                volumeLevelingEnabled -> "bs1770"
                else -> "none"
            },
            "bitPerfectMode" to v27Config.usb.bitPerfectMode,
            "bitPerfectActive" to (dspSnap?.bitPerfectBypass ?: false),
            "bitPerfectSupported" to usbAudioManager.bitPerfectDecision.supported,
            "mqaDetected" to V27Logic.detectMqa(currentMetadata?.encoder),
            "mqaEvidence" to (currentMetadata?.encoder ?: ""),
            "icyTitle" to icyTitle,
            "downloadRateMbps" to streamStats().downloadRateMbps,
            "wifiLinkSpeedMbps" to streamStats().wifiLinkSpeedMbps,
            "isWifi" to streamStats().isWifi,
        )
    }

    private fun systemOutputDeviceName(): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return ""
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return ""
            val sinks = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                .filter { it.isSink }
            val preferred = sinks.firstOrNull { isExternalMusicOutputDeviceType(it.type) }
                ?: sinks.firstOrNull()
            preferred?.productName?.toString()?.trim().orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    /** Legacy no-op shim retained for cached melune-karaoke <3.2.0 plugin safety (local vocal removal removed). */
    fun setVocalRemovalConfig(
        @Suppress("UNUSED_PARAMETER") enabled: Boolean,
        @Suppress("UNUSED_PARAMETER") strength: Double,
        @Suppress("UNUSED_PARAMETER") lowCutHz: Double,
        @Suppress("UNUSED_PARAMETER") highCutHz: Double,
        @Suppress("UNUSED_PARAMETER") bassBoostDb: Double,
    ) {
        // Local time-domain vocal removal has been retired in favor of cloud multi-track stems.
    }

    private fun resolveCurrentTrackKeyInternal(): String {
        val existingKey = if (isPlayerReady()) activeDeck.trackKey else ""
        if (existingKey.isNotBlank()) return existingKey
        val entry = variantOriginalEntry ?: if (isPlayerReady()) activeDeck.currentEntry else null
        return if (entry != null) {
            TrackLoudnessStore.buildTrackKey(
                entry.cacheKey,
                entry.mediaId,
                entry.url,
                entry.metadata.title,
                entry.metadata.artist,
            )
        } else {
            ""
        }
    }

    fun getTrackAcousticProfile(trackKeyOverride: String? = null): TrackAcousticProfile? {
        val cleanOverride = trackKeyOverride?.trim().orEmpty()
        val key = if (cleanOverride.isNotEmpty()) cleanOverride else resolveCurrentTrackKeyInternal()
        if (key.isBlank()) return null
        return loudnessStore.get(key) ?: if (isPlayerReady() && activeDeck.trackKey == key) activeDeck.profile else null
    }

    data class TrackVariantStatusSnapshot(
        val activeVariantId: String,
        val isVariantActive: Boolean,
        val audioTrackIndex: Int,
        val availableAudioTracks: Int,
    )

    fun getTrackVariantStatusSnapshot(): TrackVariantStatusSnapshot {
        val active = isTrackVariantActiveForCurrentTrack()
        val count = if (isPlayerReady()) countAudioTracks(exoPlayer) else 0
        return TrackVariantStatusSnapshot(
            activeVariantId = if (active) activeVariantId else "",
            isVariantActive = active,
            audioTrackIndex = if (active) desiredVariantAudioTrackIndex else -1,
            availableAudioTracks = count,
        )
    }

    fun swapTrackVariantStream(
        url: String,
        headers: Map<String, String>,
        variantId: String,
        audioTrackIndex: Int = -1,
        onComplete: (ok: Boolean, error: String?) -> Unit,
    ) = mainHandler.post {
        if (!isPlayerReady()) {
            onComplete(false, "播放器尚未就緒")
            return@post
        }
        val cleanUrl = url.trim()
        val cleanVariantId = variantId.trim().ifBlank { "accompany" }
        if (cleanUrl.isEmpty()) {
            onComplete(false, "音軌地址無效")
            return@post
        }
        val baseEntry = variantOriginalEntry ?: activeDeck.currentEntry ?: queuedTracks.firstOrNull()
        if (baseEntry == null) {
            onComplete(false, "當前沒有正在播放的曲目")
            return@post
        }

        // Fast 0ms track switch when already playing the same multi-track container (e.g. MKV accompany <-> vocal)
        if (isTrackVariantActiveForCurrentTrack() && activeVariantUrl == cleanUrl && audioTrackIndex >= 0) {
            activeVariantId = cleanVariantId
            desiredVariantAudioTrackIndex = audioTrackIndex
            applyDesiredAudioTrackSelection(exoPlayer, audioTrackIndex)
            onComplete(true, null)
            return@post
        }

        variantOriginalEntry = baseEntry
        activeVariantId = cleanVariantId
        activeVariantTrackSeq = currentTrackSeq
        activeVariantUrl = cleanUrl
        desiredVariantAudioTrackIndex = audioTrackIndex

        if (headers.isNotEmpty()) {
            itemHeadersByKey["uri:$cleanUrl"] = HashMap(headers)
        }

        // Cloud accompaniment / magic track already contains separated stems — bypass local vocal DSP
        applyDspSettingsToDeck(activeDeck)

        val posMs = exoPlayer.currentPosition.coerceAtLeast(0L)
        val wasPlaying = exoPlayer.playWhenReady
        val variantItem = buildMediaItem(
            mediaId = "${baseEntry.mediaId}_var_${cleanVariantId}",
            url = cleanUrl,
            meta = baseEntry.metadata,
            artworkBytes = currentArtworkBytes,
            cacheKey = null,
        )

        isExplicitLoading = true
        try {
            cancelFade()
            if (wasPlaying) setActiveDeckRawVolume(0f)
            exoPlayer.setMediaItem(variantItem, posMs)
            applyDesiredAudioTrackSelection(exoPlayer, audioTrackIndex)
            exoPlayer.prepare()
            exoPlayer.playWhenReady = wasPlaying
            if (wasPlaying) {
                animateVolume(0f, targetVolume, 120L)
            } else {
                setActiveDeckRawVolume(targetVolume)
            }
        } finally {
            isExplicitLoading = false
        }
        emitLoudnessTelemetry(activeDeck.dsp)
        onComplete(true, null)
    }

    fun selectVariantAudioTrack(
        audioTrackIndex: Int,
        variantId: String? = null,
        onComplete: (Boolean) -> Unit,
    ) = mainHandler.post {
        if (!isPlayerReady() || !isTrackVariantActiveForCurrentTrack()) {
            onComplete(false)
            return@post
        }
        if (!variantId.isNullOrBlank()) {
            activeVariantId = variantId.trim()
        }
        desiredVariantAudioTrackIndex = audioTrackIndex
        val totalTracks = applyDesiredAudioTrackSelection(exoPlayer, audioTrackIndex)
        onComplete(totalTracks > 0)
    }

    fun restoreOriginalTrackStream(onComplete: (Boolean) -> Unit) = mainHandler.post {
        onComplete(restoreOriginalTrackStreamInternal())
    }

    private fun restoreOriginalTrackStreamInternal(): Boolean {
        val baseEntry = variantOriginalEntry ?: run {
            resetTrackVariantStateForNewTrack()
            return false
        }
        activeVariantId = ""
        activeVariantTrackSeq = -1
        activeVariantUrl = ""
        desiredVariantAudioTrackIndex = -1
        variantOriginalEntry = null
        if (!isPlayerReady()) return false

        val posMs = exoPlayer.currentPosition.coerceAtLeast(0L)
        val wasPlaying = exoPlayer.playWhenReady

        applyDspSettingsToDeck(activeDeck)
        applyDesiredAudioTrackSelection(exoPlayer, -1)

        val origItem = buildMediaItem(
            mediaId = baseEntry.mediaId,
            url = baseEntry.url,
            meta = baseEntry.metadata,
            artworkBytes = currentArtworkBytes,
            cacheKey = baseEntry.cacheKey,
        )
        isExplicitLoading = true
        try {
            cancelFade()
            if (wasPlaying) setActiveDeckRawVolume(0f)
            exoPlayer.setMediaItem(origItem, posMs)
            exoPlayer.prepare()
            exoPlayer.playWhenReady = wasPlaying
            if (wasPlaying) {
                animateVolume(0f, targetVolume, 120L)
            } else {
                setActiveDeckRawVolume(targetVolume)
            }
        } finally {
            isExplicitLoading = false
        }
        emitLoudnessTelemetry(activeDeck.dsp)
        return true
    }

    fun getDspProcessedFrames(): Long {
        return if (isPlayerReady()) activeDeck.dsp.getProcessedFrames() else 0L
    }

    fun setNativeLiveLyricSyncEnabled(enabled: Boolean) = mainHandler.post {
        // Legacy lock-screen toggle = car/Bluetooth + notification lyrics.
        lockScreenLyricsEnabled = enabled
        carBluetoothLyricsEnabled = enabled
        notificationLyricsEnabled = enabled
        refreshLiveLyricMetadata()
    }

    fun setLyricDisplayModes(
        carBluetooth: Boolean,
        notification: Boolean,
        statusBarMode: String,
    ) = mainHandler.post {
        carBluetoothLyricsEnabled = carBluetooth
        notificationLyricsEnabled = notification
        lockScreenLyricsEnabled = carBluetooth || notification
        statusBarLyricMode = when (statusBarMode.trim().lowercase()) {
            "off", "coloros", "superlyric", "floating" -> statusBarMode.trim().lowercase()
            else -> "auto"
        }
        refreshLiveLyricMetadata()
        if (isPlayerReady() && desktopLyricTimeline.isNotEmpty()) {
            val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
            syncDesktopLyricFromTimeline(pos, forceNotify = true)
            currentMetadata?.let { meta ->
                publishStatusBarLyrics(meta)
            }
        }
    }

    private fun refreshLiveLyricMetadata() {
        if (!carBluetoothLyricsEnabled && !notificationLyricsEnabled) {
            if (currentLiveLyric.isNotEmpty()) {
                currentLiveLyric = ""
                currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
            }
        } else if (isPlayerReady() && desktopLyricTimeline.isNotEmpty()) {
            val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
            syncDesktopLyricFromTimeline(pos, forceNotify = true)
        } else {
            currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
        }
    }

    private fun publishStatusBarLyrics(meta: TrackMetadataPayload) {
        val mode = statusBarLyricMode
        if (mode == "auto" || mode == "coloros") {
            val effectiveDur = if (isPlayerReady() && exoPlayer.duration > 0L) {
                exoPlayer.duration
            } else {
                meta.durationMs
            }
            colorOsLyricsPublisher?.updateLyrics(
                title = meta.title,
                artist = meta.artist,
                album = meta.album,
                lines = desktopLyricTimeline,
                durationMs = effectiveDur,
                songId = currentTrackSeq.toString(),
            )
        }
        if (mode == "auto" || mode == "superlyric") {
            val activeSongId = queuedTracks.firstOrNull()?.songId
                ?.takeIf { it.isNotBlank() } ?: currentTrackSeq.toString()
            val effectiveDur = if (isPlayerReady() && exoPlayer.duration > 0L) {
                exoPlayer.duration
            } else {
                meta.durationMs
            }
            externalLyricsBridge?.onLyricsTimelineUpdated(
                songId = activeSongId,
                title = meta.title,
                artist = meta.artist,
                album = meta.album,
                durationMs = effectiveDur,
                lines = desktopLyricTimeline,
                offsetMs = desktopLyricOffsetMs,
            )
        }
    }

    fun setLiveLyric(lyricLine: String) = mainHandler.post {
        val clean = lyricLine.trim()
        if (clean == currentLiveLyric) return@post
        val now = System.currentTimeMillis()
        if (clean.isNotEmpty()) {
            // Allow live lyric metadata updates even when screen-off for Bluetooth AVRCP car/headset displays
            if (now - lastTrackChangedAt < 1400L) return@post
            if (now - lastLiveLyricUpdatedAt < 1500L) return@post
            lastLiveLyricUpdatedAt = now
        }
        currentLiveLyric = clean
        val meta = currentMetadata ?: return@post
        applyMetadataToActiveItem(meta, currentArtworkBytes)
    }

    fun setDesktopLyricsLines(current: String, next: String, translation: String = "") = mainHandler.post {
        val c = current.trim()
        val n = next.trim()
        val tr = translation.trim()
        if (c == desktopLyricCurrent && n == desktopLyricNext && tr == desktopLyricTranslation) return@post
        desktopLyricCurrent = c
        desktopLyricNext = n
        desktopLyricTranslation = tr
        notifyDesktopLyricsListeners()
    }

    fun setDesktopLyricsTimeline(
        lines: List<NativeLyricLine>,
        offsetMs: Long = 0L,
        showTranslation: Boolean = true,
    ) = mainHandler.post {
        desktopLyricTimeline = lines.sortedBy { it.startMs }
        desktopLyricOffsetMs = offsetMs
        desktopLyricShowTranslation = showTranslation
        val pos = if (isPlayerReady()) exoPlayer.currentPosition.coerceAtLeast(0L) else lastPlayingPositionMs
        syncDesktopLyricFromTimeline(pos, forceNotify = true)
        currentMetadata?.let { meta ->
            val effectiveDur = if (isPlayerReady() && exoPlayer.duration > 0L) exoPlayer.duration else meta.durationMs
            val activeSongId = queuedTracks.firstOrNull()?.songId?.takeIf { it.isNotBlank() } ?: currentTrackSeq.toString()
            applyMetadataToActiveItem(meta, currentArtworkBytes)
            publishStatusBarLyrics(meta)
        }
    }

    private fun syncDesktopLyricFromTimeline(posMs: Long, forceNotify: Boolean = false) {
        val timeline = desktopLyricTimeline
        if (timeline.isEmpty()) return
        val (c, n, tr) = resolveDesktopLyricsFromTimeline(
            lines = timeline,
            positionMs = posMs,
            offsetMs = desktopLyricOffsetMs,
            showTranslation = desktopLyricShowTranslation,
        )
        if (!forceNotify &&
            c == desktopLyricCurrent &&
            n == desktopLyricNext &&
            tr == desktopLyricTranslation
        ) {
            return
        }
        desktopLyricCurrent = c
        desktopLyricNext = n
        desktopLyricTranslation = tr
        if (isScreenOn) {
            notifyDesktopLyricsListeners()
        }
        val activeLineDurationMs = ExternalLyricsBridge.resolveActiveLineDurationMs(
            lines = timeline,
            positionMs = posMs,
            offsetMs = desktopLyricOffsetMs,
        )
        if (statusBarLyricMode == "auto" || statusBarLyricMode == "superlyric") {
            externalLyricsBridge?.onActiveLyricLineChanged(
                lineText = c,
                lineDurationMs = activeLineDurationMs,
                isPlaying = effectiveIsPlaying(),
            )
        }
        if ((carBluetoothLyricsEnabled || notificationLyricsEnabled) &&
            c.isNotBlank() && c != currentLiveLyric
        ) {
            val now = System.currentTimeMillis()
            if (forceNotify || (now - lastTrackChangedAt >= 1400L && now - lastLiveLyricUpdatedAt >= 1500L)) {
                lastLiveLyricUpdatedAt = now
                currentLiveLyric = c
                currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
            }
        }
    }

    fun updateMetadata(metadata: TrackMetadataPayload) {
        mainHandler.post {
            currentMetadata = metadata
            applyMetadataToActiveItem(metadata, currentArtworkBytes)
            syncWidgetState()
            if (!metadata.coverUrl.isNullOrBlank() && currentArtworkBytes == null) {
                fetchAndApplyArtwork(metadata.coverUrl, currentTrackSeq, metadata)
            }
        }
    }

    private fun applyMetadataToActiveItem(meta: TrackMetadataPayload, artworkBytes: ByteArray?) {
        if (!isPlayerReady()) return
        val idx = exoPlayer.currentMediaItemIndex
        val currentItem = exoPlayer.currentMediaItem ?: return
        val updated = currentItem.buildUpon()
            .setMediaMetadata(buildMediaMetadata(meta, artworkBytes))
            .build()
        isExplicitLoading = true
        try {
            exoPlayer.replaceMediaItem(idx, updated)
        } finally {
            isExplicitLoading = false
        }
        val effectiveDur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: meta.durationMs
        if (effectiveDur > 0L) {
            colorOsLyricsPublisher?.updateTrackDuration(effectiveDur)
        }
        forceRefreshNotification()
    }

    fun handleWidgetTogglePlay() {
        mainHandler.post {
            if (!isPlayerReady() || exoPlayer.currentMediaItem == null) {
                bridgeListener?.onMediaCommand("play", null)
                return@post
            }
            if (exoPlayer.isPlaying) {
                pause()
                bridgeListener?.onMediaCommand("pause", null)
            } else {
                play()
                bridgeListener?.onMediaCommand("play", null)
            }
        }
    }

    fun handleWidgetNext() {
        mainHandler.post { handleSkipNextNative() }
    }

    fun handleWidgetPrev() {
        mainHandler.post { handleSkipPreviousNative() }
    }

    fun cyclePlayModeFromController() {
        mainHandler.post {
            val nextMode = when (currentPlayMode) {
                "sequence", "fm" -> "shuffle"
                "shuffle" -> "repeat-one"
                else -> "sequence"
            }
            currentPlayMode = nextMode
            if (isPlayerReady()) {
                exoPlayer.repeatMode = if (nextMode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
                applyUpcomingQueuePlan()
            }
            refreshCustomNotificationButtons()
            bridgeListener?.onMediaCommand("cyclePlayMode", null)
        }
    }

    private fun resolveActiveCatalogIndex(): Int {
        if (nativeQueueCatalog.isEmpty()) return -1
        if (nativeQueueCursor in nativeQueueCatalog.indices) return nativeQueueCursor
        val cur = queuedTracks.firstOrNull()
        if (cur != null) {
            if (cur.queueIndex in nativeQueueCatalog.indices) return cur.queueIndex
            val byHash = nativeQueueCatalog.indexOfFirst {
                (cur.hash.isNotBlank() && it.hash.equals(cur.hash, ignoreCase = true)) ||
                    (cur.songId.isNotBlank() && it.id == cur.songId)
            }
            if (byHash >= 0) return byHash
        }
        return 0
    }

    private fun handleSkipNextNative() {
        acquireBriefTransitionWakeLock()
        if (!isPlayerReady()) {
            bridgeListener?.onMediaCommand("next", null)
            return
        }
        if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE && exoPlayer.hasNextMediaItem()) {
            exoPlayer.seekToNextMediaItem()
            requestServiceAudioFocus()
            acquireContinuousPlaybackLocks()
            exoPlayer.play()
            return
        }
        if (exoPlayer.repeatMode != Player.REPEAT_MODE_ONE && advanceToQueuedNextNative(preferCrossfade = true)) {
            return
        }
        // Autonomous native catalog skip for locked-screen / HyperOS 4 / Bluetooth controls when WebView is frozen
        if (nativeQueueCatalog.size > 1) {
            val curIdx = resolveActiveCatalogIndex()
            val targetIdx = resolveNativeCatalogSkipIndex(curIdx, nativeQueueCatalog.size, delta = 1, playMode = currentPlayMode)
            val targetTrack = nativeQueueCatalog.getOrNull(targetIdx)
            if (targetTrack != null) {
                queuedTracks.firstOrNull()?.let { pushPreviousTrackHistory(previousTracksHistory, it) }
                nativeQueueCursor = targetIdx
                launchNativePlayCatalogTrack(targetTrack, targetIdx, resumePosMs = 0L, isRecovery = false)
                return
            }
        }
        bridgeListener?.onMediaCommand("next", null)
    }

    /**
     * Advances to `queuedTracks[1]` natively even if standbyDeck wasn't ready, crossfade was still in
     * progress, or dual-deck hit EOF cleanly in Doze while WebView JS was frozen.
     */
    private fun advanceToQueuedNextNative(preferCrossfade: Boolean): Boolean {
        if (!isPlayerReady() || queuedTracks.size < 2) return false
        val nextValidIdx = pickNextValidQueuedIndex(queuedTracks)
        if (nextValidIdx < 1 || nextValidIdx >= queuedTracks.size) return false
        val nextEntry = queuedTracks[nextValidIdx]

        val standbyEntry = standbyDeck.currentEntry
        if (preferCrossfade &&
            nextValidIdx == 1 &&
            isDualDeckOverlapMode() &&
            fadeRunnable == null &&
            fadingOutDeckIndex < 0 &&
            standbyEntry != null &&
            standbyEntry.mediaId == nextEntry.mediaId &&
            standbyDeck.player.currentMediaItem != null &&
            standbyDeck.player.playbackState == Player.STATE_READY
        ) {
            val manualDur = crossfadeManualDurationMs.coerceIn(200L, 4000L)
            val quickPlan = AutoTransitionPlan(
                shouldOverlap = true,
                cueLeadMs = manualDur,
                fadeDurationMs = manualDur,
                incomingStartPosMs = 0L,
                outgoingTargetSpeed = currentBaseSpeed,
            )
            triggerAutoDualDeckCrossfade(standbyEntry, quickPlan)
            return true
        }

        val poppedCurrent = queuedTracks.first()
        pushPreviousTrackHistory(previousTracksHistory, poppedCurrent)
        val trailingEntries = if (nextValidIdx + 1 < queuedTracks.size) {
            queuedTracks.subList(nextValidIdx + 1, queuedTracks.size).toList()
        } else {
            emptyList()
        }
        commitNativeDirectEntry(targetEntry = nextEntry, trailingEntries = trailingEntries)
        return true
    }

    private fun handleSkipPreviousNative() {
        acquireBriefTransitionWakeLock()
        val prevEntry = popPreviousTrackHistory(previousTracksHistory)
        if (prevEntry != null && isPlayerReady() && prevEntry.url.isNotBlank()) {
            commitNativePreviousTrack(prevEntry)
            return
        }
        // Autonomous native catalog previous-track skip for HyperOS 4 / Bluetooth controls while locked
        if (nativeQueueCatalog.size > 1) {
            val curIdx = resolveActiveCatalogIndex()
            val targetIdx = resolveNativeCatalogSkipIndex(curIdx, nativeQueueCatalog.size, delta = -1, playMode = currentPlayMode)
            val targetTrack = nativeQueueCatalog.getOrNull(targetIdx)
            if (targetTrack != null) {
                nativeQueueCursor = targetIdx
                launchNativePlayCatalogTrack(targetTrack, targetIdx, resumePosMs = 0L, isRecovery = false)
                return
            }
        }
        bridgeListener?.onMediaCommand("previous", null)
    }

    private fun commitNativePreviousTrack(prev: QueuedTrackEntry) {
        val currentTail = queuedTracks.filter { it.queueIndex != prev.queueIndex || it.url != prev.url }
        commitNativeDirectEntry(targetEntry = prev, trailingEntries = currentTail)
    }

    private fun commitNativeDirectEntry(
        targetEntry: QueuedTrackEntry,
        trailingEntries: List<QueuedTrackEntry>,
    ) {
        cancelFade()
        cancelRetry()
        cancelRecoveryFallback()
        cleanupFadingOutDeck()
        resetTrackVariantStateForNewTrack(clearDeckOverrides = false)
        persistActiveIntegratedLoudnessIfReady()

        retriedCurrentError = false
        isolatedUpcomingForSeq = -1
        recoveredPrematureEofForSeq = -1
        checkedShortTrialForSeq = -1
        proactiveLookaheadForSeq = -1
        proactiveLookaheadJob?.cancel()
        clearSeekFallbackState(deleteFile = true)
        isCurrentLoadRecovery = false
        lastPlayingPositionMs = 0L
        lastKnownStreamDurationMs = 0L
        originalCatalogDurationMs = targetEntry.metadata.durationMs.coerceAtLeast(0L)
        currentTrackSeq += 1
        val newSeq = currentTrackSeq
        lastTrackChangedAt = System.currentTimeMillis()
        currentMetadata = targetEntry.metadata
        currentLiveLyric = ""
        desktopLyricCurrent = ""
        desktopLyricNext = ""
        desktopLyricTranslation = ""
        desktopLyricTimeline = emptyList()
        lastLiveLyricUpdatedAt = 0L
        colorOsLyricsPublisher?.onTrackChanged(
            title = targetEntry.metadata.title,
            artist = targetEntry.metadata.artist,
            album = targetEntry.metadata.album,
            songId = newSeq.toString(),
            durationMs = targetEntry.metadata.durationMs,
        )
        externalLyricsBridge?.onTrackChanged()
        val cachedBytes = seedArtworkFromMemoryCache(targetEntry.metadata.coverUrl)

        val freshMediaId = makeUniqueMediaId(newSeq, targetEntry.queueIndex, targetEntry.metadata)
        val restoredEntry = targetEntry.copy(mediaId = freshMediaId)
        queuedTracks.clear()
        queuedTracks.add(restoredEntry)
        queuedTracks.addAll(trailingEntries)
        rebuildItemHeaderRegistry()

        activeDeck.currentEntry = restoredEntry
        val prevKey = TrackLoudnessStore.buildTrackKey(
            restoredEntry.cacheKey, freshMediaId, restoredEntry.url,
            restoredEntry.metadata.title, restoredEntry.metadata.artist,
        )
        activeDeck.trackKey = prevKey
        val cachedPrev = loudnessStore.get(prevKey)
        activeDeck.profile = cachedPrev
        applyTrackVariantStateFromEntry(restoredEntry, newSeq, exoPlayer)
        activeDeck.dsp.seedKnownTrackLoudness(cachedPrev?.measuredLufs)

        isExplicitLoading = true
        try {
            val item = buildMediaItem(restoredEntry.mediaId, restoredEntry.url, restoredEntry.metadata, cachedBytes, restoredEntry.cacheKey, restoredEntry.cueStartMs, restoredEntry.cueEndMs)
            setActiveDeckRawVolume(0f)
            exoPlayer.playbackParameters = PlaybackParameters(currentBaseSpeed)
            exoPlayer.repeatMode = if (currentPlayMode == "repeat-one") Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
            exoPlayer.setMediaItem(item, 0L)
            requestServiceAudioFocus()
            acquireContinuousPlaybackLocks()
            exoPlayer.prepare()
            exoPlayer.playWhenReady = true
            ensureTimeTickerRunning()
            animateVolume(0f, targetVolume, 220L)
        } finally {
            isExplicitLoading = false
        }

        applyUpcomingQueuePlan()
        forceRefreshNotification()
        syncWidgetState()
        emitLoudnessTelemetry(activeDeck.dsp)
        if (cachedBytes == null && !targetEntry.metadata.coverUrl.isNullOrBlank()) {
            fetchAndApplyArtwork(targetEntry.metadata.coverUrl, newSeq, targetEntry.metadata)
        }
        bridgeListener?.onNativeTrackAdvanced(targetEntry.queueIndex, newSeq)
    }

    fun handleWidgetToggleFav() {
        mainHandler.post {
            isCurrentFavorite = !isCurrentFavorite
            refreshCustomNotificationButtons()
            currentMetadata?.let { applyMetadataToActiveItem(it, currentArtworkBytes) }
            syncWidgetState()
            bridgeListener?.onMediaCommand("toggleFavorite", null)
        }
    }

    private fun syncWidgetState() {
        val meta = currentMetadata
        val playing = effectiveIsPlaying()
        PureToneWidgetProvider.updateAll(
            context = this,
            title = meta?.title ?: getString(R.string.app_name),
            artist = meta?.artist ?: getString(R.string.widget_idle_subtitle),
            isPlaying = playing,
            artwork = currentArtworkBitmap,
            accentColor = currentAccentColor,
            isFavorite = isCurrentFavorite,
        )
        notifyDesktopLyricsListeners()
    }

    fun buildDesktopLyricsSnapshot(): DesktopLyricsSnapshot {
        val meta = currentMetadata
        return DesktopLyricsSnapshot(
            title = meta?.title ?: getString(R.string.app_name),
            artist = meta?.artist ?: "",
            isPlaying = effectiveIsPlaying(),
            accentColor = currentAccentColor,
            lyricCurrent = desktopLyricCurrent,
            lyricNext = desktopLyricNext,
            lyricTranslation = desktopLyricTranslation,
        )
    }

    private fun notifyDesktopLyricsListeners() {
        if (desktopLyricsListeners.isEmpty()) return
        val snap = buildDesktopLyricsSnapshot()
        for (listener in desktopLyricsListeners) {
            listener.onDesktopLyricsStateChanged(snap)
        }
    }

    fun snapshotState(): Map<String, Any> {
        val isPlaying = effectiveIsPlaying()
        val isBuffering = if (isPlayerReady()) exoPlayer.playbackState == Player.STATE_BUFFERING else false
        val pos = if (isPlayerReady()) exoPlayer.currentPosition.coerceAtLeast(0L) else 0L
        val dur = if (isPlayerReady()) {
            exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: (currentMetadata?.durationMs ?: 0L)
        } else 0L
        val activeEntry = queuedTracks.firstOrNull()
        val curQueueIdx = activeEntry?.queueIndex?.takeIf { it >= 0 } ?: nativeQueueCursor
        val curSongId = activeEntry?.songId.orEmpty().ifBlank {
            nativeQueueCatalog.getOrNull(curQueueIdx)?.id.orEmpty()
        }
        return mapOf(
            "isPlaying" to isPlaying,
            "isBuffering" to isBuffering,
            "currentTimeMs" to pos,
            "durationMs" to dur,
            "volume" to targetVolume.toDouble(),
            "speed" to (if (isPlayerReady()) exoPlayer.playbackParameters.speed.toDouble() else 1.0),
            "repeatOne" to (if (isPlayerReady()) exoPlayer.repeatMode == Player.REPEAT_MODE_ONE else false),
            "trackSeq" to currentTrackSeq,
            "currentQueueIndex" to curQueueIdx,
            "currentSongId" to curSongId,
            "hasNativeAppendedFmTracks" to nativeAppendedFmTracks.isNotEmpty(),
        )
    }

    fun getLiveDiagnosticsMetadata(): Map<String, Any> {
        return mapOf(
            "isScreenOn" to isScreenOn,
            "isAppInForeground" to isAppInForeground,
            "dualDeckActive" to isDualDeckOverlapMode(),
            "catalogSize" to nativeQueueCatalog.size,
            "queuedCount" to queuedTracks.size,
            "hasNativeSession" to nativeSession.hasValidDeviceIdentity(),
            "playMode" to currentPlayMode,
            "transitionMode" to transitionMode,
            "isPlaying" to effectiveIsPlaying(),
        )
    }

    private fun makeUniqueMediaId(seq: Int, queueIndex: Int, meta: TrackMetadataPayload): String {
        return "pt_${seq}_${queueIndex}_${meta.title.hashCode()}_${meta.artist.hashCode()}"
    }

    private fun buildMediaMetadata(meta: TrackMetadataPayload, artworkBytes: ByteArray?): MediaMetadata {
        val showNotificationLyric = notificationLyricsEnabled &&
            currentLiveLyric.isNotBlank()
        val artistSubtitle = if (showNotificationLyric) {
            currentLiveLyric
        } else {
            meta.artist
        }
        val lrcWhole = if (carBluetoothLyricsEnabled ||
            statusBarLyricMode == "auto" || statusBarLyricMode == "coloros"
        ) {
            formatTimelineToLrc(desktopLyricTimeline, desktopLyricOffsetMs)
        } else {
            ""
        }
        return MediaMetadata.Builder()
            .setTitle(meta.title)
            .setDisplayTitle(meta.title)
            .setArtist(artistSubtitle)
            .setSubtitle(if (showNotificationLyric) meta.artist else meta.album)
            .setAlbumTitle(meta.album)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
            .setUserRating(HeartRating(isCurrentFavorite))
            .apply {
                if (meta.durationMs > 0L) {
                    setDurationMs(meta.durationMs)
                }
                if (artworkBytes != null && artworkBytes.isNotEmpty()) {
                    setArtworkData(artworkBytes, MediaMetadata.PICTURE_TYPE_FRONT_COVER)
                }
                if (lrcWhole.isNotBlank() ||
                    (carBluetoothLyricsEnabled && currentLiveLyric.isNotBlank())
                ) {
                    val extras = Bundle().apply {
                        if (carBluetoothLyricsEnabled && currentLiveLyric.isNotBlank()) {
                            putString("ucar.media.metadata.LYRIC_LINE", currentLiveLyric)
                            putString("com.android.bluetooth.avrcp.LYRIC", currentLiveLyric)
                        }
                        if (lrcWhole.isNotBlank()) {
                            putString("android.media.metadata.LYRIC", lrcWhole)
                            putString("ucar.media.metadata.LYRICS_WHOLE", lrcWhole)
                            val lyricJson = org.json.JSONObject()
                                .put("songName", meta.title)
                                .put("artist", meta.artist)
                                .put("songId", currentTrackSeq.toString())
                                .put("lyricType", 0)
                                .put("lyric", lrcWhole)
                                .put("noLyric", false)
                                .toString()
                            putString("lyricInfo", lyricJson)
                        }
                    }
                    setExtras(extras)
                }
            }
            .build()
    }

    private fun buildMediaItem(
        mediaId: String,
        url: String,
        meta: TrackMetadataPayload,
        artworkBytes: ByteArray?,
        cacheKey: String?,
        cueStartMs: Long = -1L,
        cueEndMs: Long = -1L,
    ): MediaItem {
        return MediaItem.Builder()
            .setMediaId(mediaId)
            .setUri(Uri.parse(url))
            .setMediaMetadata(buildMediaMetadata(meta, artworkBytes))
            .apply {
                if (!cacheKey.isNullOrBlank()) {
                    setCustomCacheKey(cacheKey)
                }
                // CUE virtual track: clip the whole-album file to this
                // track's window. Player position/duration/seek are then
                // relative to the virtual track, and the next queue item
                // (the following CUE track) starts at its own window.
                if (cueStartMs >= 0L) {
                    val clipping = MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(cueStartMs)
                    if (cueEndMs > cueStartMs) {
                        clipping.setEndPositionMs(cueEndMs)
                    }
                    setClippingConfiguration(clipping.build())
                }
            }
            .build()
    }

    private fun normalizeArtworkUrl(coverUrl: String?): String {
        val raw = coverUrl?.trim().orEmpty()
        if (raw.isEmpty()) return ""
        return raw.replace("/240/", "/640/").replace("/400/", "/640/")
    }

    private fun seedArtworkFromMemoryCache(coverUrl: String?): ByteArray? {
        val hdUrl = normalizeArtworkUrl(coverUrl)
        val cached = if (hdUrl.isNotEmpty()) artworkMemoryCache.get(hdUrl) else null
        return if (cached != null) {
            currentArtworkBytes = cached.bytes
            currentArtworkBitmap = cached.bitmap
            currentAccentColor = cached.accentColor
            cached.bytes
        } else {
            currentArtworkBytes = null
            currentArtworkBitmap = null
            currentAccentColor = DEFAULT_NOTIFICATION_ACCENT
            null
        }
    }

    private fun loadAndCacheArtworkSync(hdUrl: String): CachedArtwork? {
        if (hdUrl.isEmpty()) return null
        // Local offline mode: a local file never fetches a remote cover.
        if (localOfflineModeEnabled &&
            (hdUrl.startsWith("http://", ignoreCase = true) || hdUrl.startsWith("https://", ignoreCase = true)) &&
            resolveLocalArtworkFile(hdUrl) == null &&
            isLocalAudioUri(queuedTracks.firstOrNull()?.url)
        ) {
            return null
        }
        artworkMemoryCache.get(hdUrl)?.let { return it }
        return try {
            val localFile = resolveLocalArtworkFile(hdUrl)
            val bytes = if (localFile != null && localFile.isFile) {
                localFile.readBytes().takeIf { it.isNotEmpty() && it.size <= 4 * 1024 * 1024 }
            } else {
                val req = Request.Builder().url(hdUrl).build()
                okHttpClient.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) null
                    else res.body?.bytes()?.takeIf { it.isNotEmpty() && it.size <= 4 * 1024 * 1024 }
                }
            } ?: return null

            val bmp = try {
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            } catch (_: Exception) {
                null
            }
            val safeBytes = bmp?.let { compressArtworkForMediaSession(it) } ?: bytes
            val accent = bmp?.let { extractAccentColorFromBitmap(it) } ?: DEFAULT_NOTIFICATION_ACCENT
            CachedArtwork(safeBytes, bmp, accent).also { artworkMemoryCache.put(hdUrl, it) }
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveLocalArtworkFile(url: String): File? {
        if (url.startsWith("/")) return File(url)
        if (url.startsWith("file://", ignoreCase = true)) {
            return File(Uri.parse(url).path ?: return null)
        }
        val capMarker = "/_capacitor_file_"
        val capIdx = url.indexOf(capMarker)
        if (capIdx >= 0) {
            val path = Uri.decode(url.substring(capIdx + capMarker.length))
            if (path.startsWith("/")) return File(path)
        }
        return null
    }

    private fun prewarmUpcomingArtworks(entries: List<QueuedTrackEntry>) {
        if (entries.isEmpty()) return
        val urls = entries.take(5)
            .filter { !(localOfflineModeEnabled && isLocalAudioUri(it.url)) }
            .map { normalizeArtworkUrl(it.metadata.coverUrl) }.filter { it.isNotEmpty() }.distinct()
        for (hdUrl in urls) {
            if (artworkMemoryCache.get(hdUrl) != null) continue
            if (!artworkInFlight.add(hdUrl)) continue
            serviceScope.launch {
                try {
                    loadAndCacheArtworkSync(hdUrl)
                } finally {
                    artworkInFlight.remove(hdUrl)
                }
            }
        }
    }

    private fun fetchAndApplyArtwork(coverUrl: String, trackSeq: Int, meta: TrackMetadataPayload) {
        val hdUrl = normalizeArtworkUrl(coverUrl)
        if (hdUrl.isEmpty()) return
        artworkMemoryCache.get(hdUrl)?.let { cached ->
            mainHandler.post {
                if (trackSeq != currentTrackSeq || !isPlayerReady()) return@post
                currentArtworkBytes = cached.bytes
                currentArtworkBitmap = cached.bitmap
                currentAccentColor = cached.accentColor
                val activeMeta = currentMetadata ?: meta
                applyMetadataToActiveItem(activeMeta, cached.bytes)
                syncWidgetState()
            }
            return
        }
        serviceScope.launch {
            try {
                val cached = loadAndCacheArtworkSync(hdUrl) ?: return@launch
                mainHandler.post {
                    if (trackSeq != currentTrackSeq || !isPlayerReady()) return@post
                    currentArtworkBytes = cached.bytes
                    currentArtworkBitmap = cached.bitmap
                    currentAccentColor = cached.accentColor
                    val activeMeta = currentMetadata ?: meta
                    applyMetadataToActiveItem(activeMeta, cached.bytes)
                    syncWidgetState()
                }
            } catch (_: Exception) {
                // Non-fatal
            }
        }
    }

    data class AutoTransitionPlan(
        val shouldOverlap: Boolean,
        val cueLeadMs: Long,
        val fadeDurationMs: Long,
        val incomingStartPosMs: Long,
        val outgoingTargetSpeed: Float,
    )

    companion object {
        const val MEDIA_CHANNEL_ID = "puretone_media_playback_v2"
        val LEGACY_NOTIFICATION_CHANNELS = listOf(
            "puretone_media_playback",
            "melune_live_island_v1",
            "melune_live_island_v2",
            "puretone_daily_vip_reminder",
        )
        const val DEFAULT_MANUAL_CROSSFADE_MS = 650L
        const val MEDIA_SESSION_ARTWORK_MAX_EDGE_PX = 640
        const val MEDIA_SESSION_ARTWORK_MAX_BYTES = 180 * 1024

        fun resolveHeartRatingFavorite(rating: Rating, currentFavorite: Boolean): Boolean {
            return if (rating is HeartRating) {
                if (rating.isRated) rating.isHeart else !currentFavorite
            } else {
                !currentFavorite
            }
        }

        fun computeMediaSessionArtworkTargetSize(
            width: Int,
            height: Int,
            maxEdgePx: Int = MEDIA_SESSION_ARTWORK_MAX_EDGE_PX,
        ): Pair<Int, Int> {
            val safeMax = maxEdgePx.coerceIn(128, 1024)
            val squareEdge = min(width, height).coerceAtLeast(1)
            val target = min(squareEdge, safeMax)
            return target to target
        }

        /**
         * Center-crops artwork to a clean 1:1 square (`<= 640x640`) and JPEG-compresses it under
         * `180 KB` so Android Binder IPC never drops album art or ambient glow data on OEM SystemUI
         * media cards (OriginOS / ColorOS / HyperOS / OneUI / Pixel).
         */
        fun compressArtworkForMediaSession(
            bitmap: Bitmap,
            maxEdgePx: Int = MEDIA_SESSION_ARTWORK_MAX_EDGE_PX,
        ): ByteArray? {
            return try {
                val srcW = bitmap.width
                val srcH = bitmap.height
                if (srcW <= 0 || srcH <= 0) return null
                val squareEdge = min(srcW, srcH)
                val x = (srcW - squareEdge) / 2
                val y = (srcH - squareEdge) / 2
                val cropped = if (srcW != srcH) {
                    Bitmap.createBitmap(bitmap, x, y, squareEdge, squareEdge)
                } else {
                    bitmap
                }
                val (targetW, targetH) = computeMediaSessionArtworkTargetSize(srcW, srcH, maxEdgePx)
                val scaled = if (cropped.width > targetW || cropped.height > targetH) {
                    Bitmap.createScaledBitmap(cropped, targetW, targetH, true)
                } else {
                    cropped
                }
                try {
                    val out = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 86, out)
                    if (out.size() > MEDIA_SESSION_ARTWORK_MAX_BYTES) {
                        out.reset()
                        scaled.compress(Bitmap.CompressFormat.JPEG, 72, out)
                    }
                    out.toByteArray().takeIf { it.isNotEmpty() }
                } finally {
                    if (scaled !== cropped && scaled !== bitmap) scaled.recycle()
                    if (cropped !== bitmap) cropped.recycle()
                }
            } catch (_: Exception) {
                null
            }
        }

        fun createDeckLoadControl(): DefaultLoadControl {
            // v2.7 network buffer / quick-start (persisted; applies at deck build).
            val params = V27Logic.loadControlParams(
                NetworkV27Options(
                    bufferSec = v27PersistedBufferSec,
                    chunkKb = 64,
                    quickStart = v27PersistedQuickStart,
                ),
            )
            return DefaultLoadControl.Builder()
                .setBufferDurationsMs(params[0], params[1], params[2], params[3])
                .setBackBuffer(5_000, true)
                .build()
        }

        fun resolveManualCrossfadeDurationMs(mode: String): Long {
            return when (mode.trim().lowercase()) {
                "gapless" -> 260L
                "fade" -> 1300L
                "rhythm", "natural" -> 1700L
                else -> DEFAULT_MANUAL_CROSSFADE_MS
            }
        }
        val DEFAULT_USER_AGENT = "MELUNE-Android/${BuildConfig.VERSION_NAME} (Linux; Android 16)"
        const val RECOVERY_FALLBACK_TIMEOUT_MS = 6_000L
        const val SPECTRUM_EMIT_INTERVAL_MS = 66L
        const val TRIAL_RECOVERY_FALLBACK_TIMEOUT_MS = 3_500L
        const val BACKGROUND_LOCK_GRACE_MS = 45_000L
        const val URL_STALE_TTL_MS = 4 * 60_000L
        const val STANDBY_PREPARE_LEAD_MS = 28_000L
        const val PROACTIVE_LOOKAHEAD_LEAD_MS = 35_000L
        const val START_OF_TRACK_FAILURE_MS = 5_000L
        const val MAX_CONSECUTIVE_NATIVE_SKIPS = 8

        fun shouldRunEofAutonomousFallback(
            isPlaying: Boolean,
            playWhenReady: Boolean,
            playbackState: Int,
        ): Boolean {
            if (isPlaying) return false
            if (playbackState == Player.STATE_ENDED || playbackState == Player.STATE_IDLE) return true
            return !playWhenReady
        }

        fun shouldUseDualDeckOverlap(
            transitionMode: String,
            isAppInForeground: Boolean,
            isScreenOn: Boolean,
        ): Boolean {
            if (!isAppInForeground || !isScreenOn) return false
            return transitionMode == "rhythm" || transitionMode == "natural" || transitionMode == "fade"
        }

        fun computeTickerIntervalMs(
            isActive: Boolean,
            isAppInForeground: Boolean,
            isScreenOn: Boolean,
            hasDesktopLyrics: Boolean,
        ): Long {
            if (!isActive) return 0L
            if (isAppInForeground && isScreenOn) return 160L
            if (isScreenOn && hasDesktopLyrics) return 320L
            return 1_500L
        }

        fun shouldTriggerProactiveNativeLookahead(
            durationMs: Long,
            positionMs: Long,
            queuedCount: Int,
            nextEntryStale: Boolean,
            alreadyTriggeredForSeq: Boolean,
            leadMs: Long = PROACTIVE_LOOKAHEAD_LEAD_MS,
        ): Boolean {
            if (alreadyTriggeredForSeq || durationMs <= 0L) return false
            if (queuedCount >= 2 && !nextEntryStale) return false
            val pos = positionMs.coerceAtLeast(0L)
            val remaining = (durationMs - pos).coerceAtLeast(0L)
            return remaining <= leadMs.coerceAtLeast(10_000L) || (durationMs <= 45_000L && pos >= 3_000L)
        }

        fun setAppInForeground(inForeground: Boolean) {
            activeService?.onAppForegroundChanged(inForeground)
        }
        const val MAX_PRECACHE_TRACK_BYTES = 32L * 1024L * 1024L
        const val LIBRARY_ROOT_ID = "melune_root"
        const val LIBRARY_QUEUE_ID = "melune_queue"
        const val LIBRARY_FAVORITES_ID = "melune_favorites"
        const val LIBRARY_LOCAL_ID = "melune_local"
        const val LIBRARY_FM_ID = "melune_fm"
        const val LIBRARY_DAILY_ID = "melune_daily"
        const val LIBRARY_CLOUD_ID = "melune_cloud"
        const val LIBRARY_HISTORY_ID = "melune_history"
        const val LIBRARY_QUEUE_ITEM_PREFIX = "melune_q_"
        const val LIBRARY_FAV_ITEM_PREFIX = "melune_fav_"
        const val LIBRARY_LOCAL_ITEM_PREFIX = "melune_loc_"
        const val LIBRARY_HISTORY_ITEM_PREFIX = "melune_h_"

        fun isQueuedEntryStale(
            resolvedAtMs: Long,
            nowMs: Long,
            ttlMs: Long = URL_STALE_TTL_MS,
        ): Boolean {
            if (resolvedAtMs <= 0L) return false
            return (nowMs - resolvedAtMs) >= ttlMs.coerceAtLeast(15_000L)
        }

        fun shouldPrepareStandbyNow(
            durationMs: Long,
            positionMs: Long,
            leadMs: Long = STANDBY_PREPARE_LEAD_MS,
        ): Boolean {
            if (durationMs <= 0L) return false
            val remaining = (durationMs - positionMs.coerceAtLeast(0L)).coerceAtLeast(0L)
            return remaining <= leadMs.coerceAtLeast(5_000L)
        }

        fun isStartOfTrackFailure(
            positionMs: Long,
            thresholdMs: Long = START_OF_TRACK_FAILURE_MS,
        ): Boolean {
            return positionMs.coerceAtLeast(0L) < thresholdMs.coerceAtLeast(1_000L)
        }
        const val DEFAULT_AUDIO_CACHE_MAX_MB = 2048
        const val MAX_AUDIO_CACHE_BYTES = DEFAULT_AUDIO_CACHE_MAX_MB.toLong() * 1024L * 1024L
        private const val CACHE_PREFS_NAME = "melune_cache_prefs"
        private const val KEY_AUDIO_CACHE_MAX_MB = "audio_cache_max_mb"
        const val MAX_PREVIOUS_TRACK_HISTORY = 15
        const val ACTION_TOGGLE_FAVORITE = "com.meinmusic.ACTION_TOGGLE_FAVORITE"
        const val ACTION_CYCLE_PLAY_MODE = "com.meinmusic.ACTION_CYCLE_PLAY_MODE"
        private const val DEFAULT_NOTIFICATION_ACCENT = 0xFF1A2D70.toInt()

        private val desktopLyricsListeners = CopyOnWriteArraySet<DesktopLyricsStateListener>()

        fun addDesktopLyricsListener(listener: DesktopLyricsStateListener) {
            desktopLyricsListeners.add(listener)
        }

        fun removeDesktopLyricsListener(listener: DesktopLyricsStateListener) {
            desktopLyricsListeners.remove(listener)
        }

        fun formatTimelineToLrc(
            lines: List<NativeLyricLine>,
            offsetMs: Long = 0L,
        ): String {
            if (lines.isEmpty()) return ""
            val sb = StringBuilder(lines.size * 32)
            for (line in lines) {
                val text = line.text.trim()
                if (text.isEmpty()) continue
                val t = (line.startMs - offsetMs).coerceAtLeast(0L)
                val min = t / 60_000L
                val sec = (t % 60_000L) / 1000L
                val cs = (t % 1000L) / 10L
                sb.append(String.format(java.util.Locale.US, "[%02d:%02d.%02d]%s\n", min, sec, cs, text))
            }
            return sb.toString().trimEnd()
        }

        fun resolveDesktopLyricsFromTimeline(
            lines: List<NativeLyricLine>,
            positionMs: Long,
            offsetMs: Long = 0L,
            showTranslation: Boolean = true,
        ): Triple<String, String, String> {
            if (lines.isEmpty()) return Triple("", "", "")
            val effectiveMs = (positionMs + offsetMs).coerceAtLeast(0L) + 120L
            var lo = 0
            var hi = lines.size - 1
            var ans = -1
            while (lo <= hi) {
                val mid = (lo + hi) ushr 1
                if (lines[mid].startMs <= effectiveMs) {
                    ans = mid
                    lo = mid + 1
                } else {
                    hi = mid - 1
                }
            }
            val active = if (ans >= 0) lines[ans] else lines[0]
            val next = if (ans >= 0) lines.getOrNull(ans + 1) else lines.getOrNull(1)
            return Triple(
                active.text.trim(),
                next?.text?.trim().orEmpty(),
                if (showTranslation) active.translation.trim() else "",
            )
        }

        fun pushPreviousTrackHistory(
            stack: ArrayDeque<QueuedTrackEntry>,
            entry: QueuedTrackEntry,
            maxSize: Int = MAX_PREVIOUS_TRACK_HISTORY,
        ) {
            if (entry.url.isBlank()) return
            val last = stack.lastOrNull()
            if (last != null && last.queueIndex == entry.queueIndex && last.url == entry.url) {
                return
            }
            stack.addLast(entry)
            while (stack.size > maxSize.coerceAtLeast(1)) {
                stack.removeFirst()
            }
        }

        fun popPreviousTrackHistory(stack: ArrayDeque<QueuedTrackEntry>): QueuedTrackEntry? {
            return if (stack.isEmpty()) null else stack.removeLast()
        }

        fun resolvePlayModeCommandIcon(mode: String): Int {
            return when (mode) {
                "shuffle" -> CommandButton.ICON_SHUFFLE_ON
                "repeat-one" -> CommandButton.ICON_REPEAT_ONE
                else -> CommandButton.ICON_REPEAT_ALL
            }
        }

        fun resolvePlayModeLabel(mode: String): String {
            return when (mode) {
                "shuffle" -> "隨機播放"
                "repeat-one" -> "單曲循環"
                "fm" -> "私人電台"
                else -> "列表循環"
            }
        }

        fun isLocalAudioUri(uri: String?): Boolean {
            val clean = uri?.trim().orEmpty()
            if (clean.isEmpty()) return false
            if (clean.startsWith("content://", ignoreCase = true) ||
                clean.startsWith("file://", ignoreCase = true) ||
                clean.startsWith("asset://", ignoreCase = true) ||
                clean.startsWith("blob:", ignoreCase = true)
            ) {
                return true
            }
            // Capacitor file bridge / Tauri asset protocol serve on-device files.
            if (clean.contains("/_capacitor_file_") ||
                clean.startsWith("http://asset.localhost/", ignoreCase = true) ||
                clean.startsWith("https://asset.localhost/", ignoreCase = true)
            ) {
                return true
            }
            // Bare filesystem paths from local-music plugins / scanners.
            return clean.startsWith("/storage/") || clean.startsWith("/sdcard/") ||
                clean.startsWith("/mnt/") || clean.startsWith("/data/") ||
                Regex("^[a-zA-Z]:\\\\").containsMatchIn(clean)
        }

        const val POLICY_PREFS_NAME = "melune_playback_policy"
        const val KEY_AUTO_SKIP_UNPLAYABLE = "auto_skip_unplayable"
        const val KEY_LOCAL_OFFLINE_MODE = "local_offline_mode"
        const val KEY_V27_BUFFER_SEC = "v27_buffer_sec"
        const val KEY_V27_QUICK_START = "v27_quick_start"
        const val KEY_V27_DEVICE_VOLUMES = "v27_device_volumes"

        /** v2.7 network chunk cap (bytes), read by the upstream DataSource. */
        @Volatile var v27ChunkBytes: Int = 64 * 1024
        @Volatile var v27PersistedBufferSec: Int = 30
        @Volatile var v27PersistedQuickStart: Boolean = true
        const val MAX_NATIVE_NETWORK_RETRIES = 5

        /** Delay before native network retry attempt N (1-based): 1/2/4/8/15s. */
        fun nativeNetworkBackoffMs(attempt: Int): Long {
            val table = longArrayOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L)
            val idx = (attempt.coerceAtLeast(1) - 1).coerceAtMost(table.lastIndex)
            return table[idx]
        }

        /**
         * Mirrors the JS classifyPlaybackError policy:
         * "network" / "expired_link" / "unplayable" / "local" / "unknown".
         * Network, local and unknown errors must never auto-skip.
         */
        fun classifyPlaybackErrorClass(
            errorCode: String?,
            message: String?,
            isLocalTrack: Boolean,
        ): String {
            if (isLocalTrack) return "local"
            val text = "${errorCode.orEmpty()} ${message.orEmpty()}".lowercase()
            if (text.contains("trial") || text.contains("試聽片段") || text.contains("试听片段")) {
                return "unplayable"
            }
            if (text.contains("decoding_format_unsupported") ||
                text.contains("decoding_format_exceeds") ||
                text.contains("decoder_init_failed") ||
                text.contains("parsing_container_unsupported") ||
                text.contains("parsing_manifest_unsupported") ||
                text.contains("codec") || text.contains("decode") ||
                text.contains("解碼") || text.contains("解码")
            ) {
                return "decode_unsupported"
            }
            val status = Regex("\\b(401|403|404|408|410|416|425|429|451|500|502|503|504)\\b")
                .find(text)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            if (status == 401 || status == 403 || status == 410) return "expired_link"
            if (status == 404 || status == 451) return "unplayable"
            if (status == 408 || status == 416 || status == 425 || status == 429 || status >= 500) {
                return "network"
            }
            if (text.contains("forbidden") || text.contains("unauthorized") ||
                text.contains("expired") || text.contains("直鏈") || text.contains("直链")
            ) {
                return "expired_link"
            }
            if (text.contains("版權") || text.contains("版权") || text.contains("not found")) {
                return "unplayable"
            }
            if (text.contains("premature_eof") || text.contains("timeout") ||
                text.contains("timed out") || text.contains("socket") ||
                text.contains("network") || text.contains("dns") ||
                text.contains("unknown host") || text.contains("unreachable") ||
                text.contains("reset") || text.contains("broken pipe") ||
                text.contains("range") || text.contains("too many requests") ||
                text.contains("offline") || text.contains("ioexception") ||
                text.contains("source error") || text.contains("網路") ||
                text.contains("网络") || text.contains("斷線") || text.contains("断线") ||
                text.contains("傳輸中斷") || text.contains("传输中断")
            ) {
                return "network"
            }
            return "unknown"
        }

        /**
         * Native autonomous advance is allowed only for a confirmed-unplayable
         * (or expired-after-refresh) start-of-track failure with the user
         * setting on. Network/local/unknown never advance.
         */
        fun shouldNativeAutoSkip(
            errorClass: String,
            isStartOfTrack: Boolean,
            autoSkipEnabled: Boolean,
            consecutiveSkips: Int,
        ): Boolean {
            if (!autoSkipEnabled || !isStartOfTrack) return false
            if (consecutiveSkips >= MAX_CONSECUTIVE_NATIVE_SKIPS) return false
            return errorClass == "unplayable" || errorClass == "expired_link"
        }

        /**
         * Preserves stable UI playing state during transient seek/rebuffer windows (`STATE_BUFFERING`
         * while `playWhenReady == true` and no audio-focus suppression) so album artwork & transport
         * controls never flash paused or twitch when scrubbing the progress bar.
         */
        fun computeEffectiveIsPlaying(
            isPlaying: Boolean,
            playWhenReady: Boolean,
            playbackState: Int,
            playbackSuppressionReason: Int = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        ): Boolean {
            if (isPlaying) return true
            return playWhenReady &&
                playbackState == Player.STATE_BUFFERING &&
                playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE
        }

        fun resolveRequestHeaders(
            existingHeaders: Map<String, String>,
            itemHeaders: Map<String, String>,
            defaultUserAgent: String = DEFAULT_USER_AGENT,
        ): Map<String, String> {
            val merged = LinkedHashMap<String, String>(existingHeaders)
            for ((k, v) in itemHeaders) {
                if (k.isNotBlank() && v.isNotBlank()) {
                    merged[k] = v
                }
            }
            val hasUa = merged.keys.any { it.equals("User-Agent", ignoreCase = true) }
            if (!hasUa && defaultUserAgent.isNotBlank()) {
                merged["User-Agent"] = defaultUserAgent
            }
            return merged
        }

        /**
         * Determines whether a PlaybackException originated from pre-buffering an upcoming queued
         * track (which typically triggers ~30-50s before track end, right around 4/5 progress)
         * rather than the actively playing track itself.
         */
        fun isUpcomingPreloadError(
            failingUri: String?,
            failingKey: String?,
            activeUri: String?,
            activeKey: String?,
            hasUpcomingItems: Boolean,
            alreadyIsolated: Boolean,
            savedPositionMs: Long,
            knownStreamDurationMs: Long,
        ): Boolean {
            if (!hasUpcomingItems) return false
            val cleanFailKey = failingKey?.trim().orEmpty()
            val cleanActiveKey = activeKey?.trim().orEmpty()
            if (cleanFailKey.isNotEmpty() && cleanActiveKey.isNotEmpty() && cleanFailKey != cleanActiveKey) {
                return true
            }
            val cleanFailUri = failingUri?.trim().orEmpty()
            val cleanActiveUri = activeUri?.trim().orEmpty()
            if (cleanFailUri.isNotEmpty() && cleanActiveUri.isNotEmpty() && cleanFailUri != cleanActiveUri) {
                return true
            }
            // If we have an explicit DataSpec match proving it IS the active track, do NOT misclassify as upcoming
            if ((cleanFailKey.isNotEmpty() && cleanFailKey == cleanActiveKey) ||
                (cleanFailUri.isNotEmpty() && cleanFailUri == cleanActiveUri)
            ) {
                return false
            }
            // No HTTP DataSpec (e.g. ParserException while pre-preparing upcoming MediaItem):
            // isolate upcoming items once if active track was already playing well before its tail.
            if (!alreadyIsolated && savedPositionMs >= 3_000L) {
                if (knownStreamDurationMs <= 0L || savedPositionMs < knownStreamDurationMs - 5_000L) {
                    return true
                }
            }
            return false
        }

        /**
         * Detects 30s/60s VIP trial snippets immediately at STATE_READY when actual stream container
         * duration is drastically shorter than catalog song duration (stopping chorus cut-offs!).
         */
        fun isUnexpectedShortStream(
            actualStreamDurationMs: Long,
            catalogDurationMs: Long,
            alreadyCheckedOrRecovery: Boolean,
        ): Boolean {
            if (alreadyCheckedOrRecovery) return false
            if (catalogDurationMs < 90_000L) return false
            if (actualStreamDurationMs <= 0L) return false
            val diffMs = catalogDurationMs - actualStreamDurationMs
            val ratio = actualStreamDurationMs.toDouble() / catalogDurationMs.toDouble()
            return actualStreamDurationMs <= 75_000L && diffMs >= 30_000L && ratio < 0.70
        }

        fun computeEffectiveEndPositionMs(
            lastPlayingPosMs: Long,
            playerCurrentPosMs: Long,
        ): Long {
            val safeLast = lastPlayingPosMs.coerceAtLeast(0L)
            val safeCur = playerCurrentPosMs.coerceAtLeast(0L)
            return maxOf(safeLast, safeCur)
        }

        fun pickNextValidQueuedIndex(entries: List<QueuedTrackEntry>): Int {
            for (idx in 1 until entries.size) {
                if (entries[idx].url.isNotBlank()) {
                    return idx
                }
            }
            return -1
        }

        /**
         * Detects silently truncated audio streams, corrupt cache spans, or sneaky trial clips
         * that hit EOF suspiciously early (e.g. at chorus ~60s or ~4/5 progress) without error.
         */
        fun shouldTriggerPrematureEndRecovery(
            lastPositionMs: Long,
            knownStreamDurationMs: Long,
            catalogDurationMs: Long = 0L,
            alreadyRecovered: Boolean,
        ): Boolean {
            if (alreadyRecovered) return false
            if (lastPositionMs < 10_000L) return false
            // Case 1: Stream container itself says it's much longer than where EOF occurred (e.g. 4/5 cut-off)
            if (knownStreamDurationMs >= 60_000L) {
                val remainingMs = knownStreamDurationMs - lastPositionMs
                val ratio = lastPositionMs.toDouble() / knownStreamDurationMs.toDouble()
                if (remainingMs >= 12_000L && ratio < 0.92) {
                    return true
                }
            }
            // Case 2: Stream ended around ~30-75s (chorus) while catalog song is clearly a full song (>= 100s)
            if (catalogDurationMs >= 100_000L &&
                lastPositionMs <= 75_000L &&
                catalogDurationMs - lastPositionMs >= 35_000L
            ) {
                return true
            }
            return false
        }

        val CMD_TOGGLE_FAVORITE by lazy { SessionCommand(ACTION_TOGGLE_FAVORITE, Bundle.EMPTY) }
        val CMD_CYCLE_PLAY_MODE by lazy { SessionCommand(ACTION_CYCLE_PLAY_MODE, Bundle.EMPTY) }

        @Volatile
        var activeService: EchoPlaybackService? = null

        @Volatile
        var bridgeListener: PlayerBridgeListener? = null

        @Volatile
        private var sharedAudioCache: SimpleCache? = null

        @Volatile
        private var sharedCacheEvictor: DynamicLruCacheEvictor? = null

        fun sanitizeAudioCacheMaxMb(rawMb: Int): Int {
            return when (rawMb) {
                0, 500, 1024, 2048, 4096 -> rawMb
                else -> DEFAULT_AUDIO_CACHE_MAX_MB
            }
        }

        fun audioCacheMbToBytes(maxMb: Int): Long {
            val clean = sanitizeAudioCacheMaxMb(maxMb)
            return if (clean <= 0) 0L else clean.toLong() * 1024L * 1024L
        }

        fun getAudioCacheMaxMb(appContext: Context): Int {
            val prefs = appContext.getSharedPreferences(CACHE_PREFS_NAME, Context.MODE_PRIVATE)
            return sanitizeAudioCacheMaxMb(prefs.getInt(KEY_AUDIO_CACHE_MAX_MB, DEFAULT_AUDIO_CACHE_MAX_MB))
        }

        fun setAudioCacheMaxMb(appContext: Context, maxMb: Int): Long {
            val cleanMb = sanitizeAudioCacheMaxMb(maxMb)
            val maxBytes = audioCacheMbToBytes(cleanMb)
            appContext.getSharedPreferences(CACHE_PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_AUDIO_CACHE_MAX_MB, cleanMb)
                .apply()
            sharedCacheEvictor?.setMaxBytes(maxBytes, sharedAudioCache)
            return maxBytes
        }

        fun shouldUsePromotedLiveUpdate(sdkInt: Int, canPostPromoted: Boolean): Boolean {
            return sdkInt >= 36 && canPostPromoted
        }

        fun formatShortCriticalTitle(rawTitle: String): String {
            val clean = rawTitle.trim()
            if (clean.length <= 18) return clean
            return clean.take(17) + "…"
        }

        fun isActivelyPlaying(): Boolean {
            return activeService?.isCurrentlyActive() == true
        }

        fun isWarmResumeEligible(): Boolean {
            val svc = activeService ?: return false
            return svc.isCurrentlyActive() || svc.currentMetadata != null
        }

        /**
         * Pure JVM-testable native catalog skip index resolver for lockscreen/HyperOS/Bluetooth skip buttons.
         */
        fun resolveNativeCatalogSkipIndex(
            currentIdx: Int,
            catalogSize: Int,
            delta: Int,
            playMode: String,
        ): Int {
            if (catalogSize <= 0) return -1
            if (catalogSize == 1) return 0
            val safeCur = if (currentIdx in 0 until catalogSize) currentIdx else 0
            if (playMode.equals("shuffle", ignoreCase = true) && delta > 0) {
                var candidate = (safeCur + 1 + ((System.nanoTime() and 0x7FFF).toInt() % (catalogSize - 1))) % catalogSize
                if (candidate == safeCur) candidate = (safeCur + 1) % catalogSize
                return candidate
            }
            return ((safeCur + delta) % catalogSize + catalogSize) % catalogSize
        }

        fun sanitizeTransitionMode(raw: String?): String {
            return when (raw?.trim()?.lowercase()) {
                "rhythm", "natural", "fade", "gapless", "off" -> raw.trim().lowercase()
                else -> "rhythm"
            }
        }

        /**
         * Constant-power cosine/sine crossfade law: `out^2 + in^2 == 1.0`, eliminating the -3 dB
         * mid-transition loudness dip present in linear fades.
         */
        fun computeEqualPowerGains(progress: Float): Pair<Float, Float> {
            val p = progress.coerceIn(0f, 1f)
            val angle = p.toDouble() * (Math.PI * 0.5)
            return cos(angle).toFloat().coerceIn(0f, 1f) to sin(angle).toFloat().coerceIn(0f, 1f)
        }

        /**
         * Computes pitch-safe tempo alignment multiplier in `0.94..1.06` when Beat Sync is enabled
         * and outgoing/incoming BPMs sit within 12% (accounting for half/double-time equivalents).
         */
        fun computeBeatSyncSpeedRatio(outgoingBpm: Double, incomingBpm: Double): Float {
            if (!outgoingBpm.isFinite() || !incomingBpm.isFinite() || outgoingBpm <= 40.0 || incomingBpm <= 40.0) {
                return 1.0f
            }
            val candidates = doubleArrayOf(
                incomingBpm / outgoingBpm,
                (incomingBpm * 0.5) / outgoingBpm,
                (incomingBpm * 2.0) / outgoingBpm,
            )
            var best = 1.0
            var bestDist = Double.MAX_VALUE
            for (c in candidates) {
                val dist = abs(c - 1.0)
                if (dist < bestDist) {
                    bestDist = dist
                    best = c
                }
            }
            if (bestDist > 0.12) return 1.0f
            return best.toFloat().coerceIn(0.94f, 1.06f)
        }

        fun computeAutoTransitionPlan(
            mode: String,
            configuredDurationMs: Long,
            beatSync: Boolean,
            baseSpeed: Float,
            outgoingDurationMs: Long,
            outgoingOutroSoftAtMs: Long,
            incomingIntroSoftEndMs: Long,
            outgoingBpm: Double,
            incomingBpm: Double,
        ): AutoTransitionPlan {
            val cleanMode = sanitizeTransitionMode(mode)
            if (cleanMode == "off" || cleanMode == "gapless") {
                return AutoTransitionPlan(false, 0L, 0L, 0L, baseSpeed)
            }
            val safeDur = outgoingDurationMs.coerceAtLeast(0L)
            if (safeDur < 12_000L) {
                return AutoTransitionPlan(false, 0L, 0L, 0L, baseSpeed)
            }

            val capFade = configuredDurationMs.takeIf { it > 0L }?.coerceIn(1500L, 10_000L) ?: 4500L
            val softTailRemaining = if (outgoingOutroSoftAtMs in 1L until safeDur) {
                (safeDur - outgoingOutroSoftAtMs).coerceIn(1400L, 10_000L)
            } else {
                0L
            }
            val introCue = if (cleanMode == "natural" || cleanMode == "rhythm") {
                incomingIntroSoftEndMs.coerceIn(0L, 3500L)
            } else {
                0L
            }

            val fadeDur = when (cleanMode) {
                "natural" -> if (softTailRemaining > 0L) min(softTailRemaining, max(capFade, 3500L)) else min(capFade, 4200L)
                "rhythm" -> if (softTailRemaining in 1800L..6500L) softTailRemaining else capFade.coerceIn(2800L, 6000L)
                else -> capFade
            }.coerceAtMost(safeDur / 3L)

            val ratio = if (cleanMode == "rhythm" && beatSync) {
                computeBeatSyncSpeedRatio(outgoingBpm, incomingBpm)
            } else {
                1.0f
            }
            return AutoTransitionPlan(
                shouldOverlap = true,
                cueLeadMs = fadeDur,
                fadeDurationMs = fadeDur,
                incomingStartPosMs = introCue,
                outgoingTargetSpeed = (baseSpeed * ratio).coerceIn(0.5f, 2.0f),
            )
        }

        /**
         * Cosine-eased fade-out multiplier for smooth single-engine track transition.
         * Returns 1.0 outside the fade window and smoothly tapers toward 0.08 as remainingMs -> 0.
         */
        fun computeTrackFadeFactor(remainingMs: Long, fadeDurationMs: Long): Float {
            if (fadeDurationMs <= 0L || remainingMs >= fadeDurationMs) return 1.0f
            if (remainingMs <= 0L) return 0.08f
            val ratio = (remainingMs.toFloat() / fadeDurationMs.toFloat()).coerceIn(0f, 1f)
            val eased = (0.5f - 0.5f * cos(ratio * Math.PI).toFloat()).coerceIn(0f, 1f)
            return (0.08f + 0.92f * eased).coerceIn(0.08f, 1.0f)
        }

        /**
         * Pro-audio SUBTRACTIVE EQ gain curves (millibels, 100 mB = 1 dB).
         * Every band stays strictly <= 0 mB so mastered 0 dBFS music tracks NEVER clip or crackle
         * on Android DSP Equalizers while preserving crisp tonal character.
         */
        fun computeEqBandGains(preset: String, centerFreqsHz: IntArray): IntArray {
            return IntArray(centerFreqsHz.size) { idx ->
                val hz = centerFreqsHz[idx]
                when (preset) {
                    "vocal" -> when {
                        hz <= 150 -> -420
                        hz <= 500 -> -160
                        hz <= 2500 -> 0
                        hz <= 6000 -> -80
                        else -> -260
                    }
                    "bass" -> when {
                        hz <= 120 -> 0
                        hz <= 350 -> -60
                        hz <= 1200 -> -320
                        hz <= 4500 -> -260
                        else -> -180
                    }
                    "night" -> when {
                        hz <= 150 -> -80
                        hz <= 500 -> -120
                        hz <= 2500 -> -240
                        hz <= 6000 -> -420
                        else -> -540
                    }
                    "live" -> when {
                        hz <= 140 -> -40
                        hz <= 500 -> -280
                        hz <= 2000 -> -160
                        hz <= 6000 -> -40
                        else -> 0
                    }
                    else -> 0
                }
            }
        }

        const val ACTION_SLEEP_TIMER_EXPIRED = "com.meinmusic.action.SLEEP_TIMER_EXPIRED"

        fun computeSleepRemainingMs(deadlineElapsedMs: Long, nowElapsedMs: Long): Long {
            if (deadlineElapsedMs <= 0L) return 0L
            return (deadlineElapsedMs - nowElapsedMs).coerceAtLeast(0L)
        }

        fun selectNotificationAccentRgb(samples: List<Triple<Int, Int, Int>>): Triple<Int, Int, Int> {
            var bestScore = -1.0
            var bestR = 138
            var bestG = 28
            var bestB = 50
            for ((r, g, b) in samples) {
                val maxC = max(r, max(g, b))
                val minC = min(r, min(g, b))
                val delta = maxC - minC
                val sat = if (maxC == 0) 0.0 else delta.toDouble() / maxC.toDouble()
                val luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                if (luma < 0.12 || luma > 0.90) continue
                val score = sat * 1.4 + (1.0 - abs(luma - 0.45)) * 0.6
                if (sat >= 0.22 && score > bestScore) {
                    bestScore = score
                    bestR = r
                    bestG = g
                    bestB = b
                }
            }
            val factor = if ((0.299 * bestR + 0.587 * bestG + 0.114 * bestB) > 145) 0.62 else 0.84
            return Triple(
                (bestR * factor).roundToInt().coerceIn(24, 185),
                (bestG * factor).roundToInt().coerceIn(24, 185),
                (bestB * factor).roundToInt().coerceIn(24, 185),
            )
        }

        private fun extractAccentColorFromBitmap(bmp: Bitmap): Int {
            return try {
                val scaled = Bitmap.createScaledBitmap(bmp, 16, 16, true)
                val samples = ArrayList<Triple<Int, Int, Int>>(64)
                for (y in 0 until scaled.height step 2) {
                    for (x in 0 until scaled.width step 2) {
                        val px = scaled.getPixel(x, y)
                        samples.add(Triple(Color.red(px), Color.green(px), Color.blue(px)))
                    }
                }
                if (scaled !== bmp) scaled.recycle()
                val (r, g, b) = selectNotificationAccentRgb(samples)
                Color.rgb(r, g, b)
            } catch (_: Exception) {
                DEFAULT_NOTIFICATION_ACCENT
            }
        }

        @Synchronized
        fun getOrCreateAudioCache(appContext: Context): SimpleCache {
            sharedAudioCache?.let { return it }
            val cacheDir = File(appContext.cacheDir, "puretone_audio_cache")
            if (!cacheDir.exists()) cacheDir.mkdirs()
            val maxBytes = audioCacheMbToBytes(getAudioCacheMaxMb(appContext))
            val evictor = DynamicLruCacheEvictor(maxBytes)
            sharedCacheEvictor = evictor
            val dbProvider = StandaloneDatabaseProvider(appContext)
            return SimpleCache(cacheDir, evictor, dbProvider).also {
                sharedAudioCache = it
            }
        }

        fun isTrackCached(appContext: Context, cacheKey: String): Boolean {
            val cleanKey = cacheKey.trim()
            if (cleanKey.isEmpty()) return false
            return try {
                val cache = getOrCreateAudioCache(appContext)
                val contentLen = ContentMetadata.getContentLength(cache.getContentMetadata(cleanKey))
                contentLen > 0L && cache.isCached(cleanKey, 0L, contentLen)
            } catch (_: Exception) {
                false
            }
        }

        fun removeAudioCacheKey(appContext: Context, cacheKey: String?): Boolean {
            val cleanKey = cacheKey?.trim().orEmpty()
            if (cleanKey.isEmpty()) return false
            return try {
                val cache = sharedAudioCache ?: getOrCreateAudioCache(appContext)
                cache.removeResource(cleanKey)
                true
            } catch (_: Exception) {
                false
            }
        }

        fun getAudioCacheSizeBytes(appContext: Context): Long {
            val cache = sharedAudioCache
            if (cache != null) {
                return try {
                    cache.cacheSpace.coerceAtLeast(0L)
                } catch (_: Exception) {
                    0L
                }
            }
            val dir = File(appContext.cacheDir, "puretone_audio_cache")
            return computeDirSize(dir)
        }

        fun clearAudioCache(appContext: Context): Boolean {
            return try {
                val cache = sharedAudioCache
                if (cache != null) {
                    val keys = cache.keys.toList()
                    for (k in keys) {
                        try {
                            cache.removeResource(k)
                        } catch (_: Exception) {
                        }
                    }
                } else {
                    val dir = File(appContext.cacheDir, "puretone_audio_cache")
                    if (dir.exists()) dir.deleteRecursively()
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        /**
         * Resolves the desired audio track inside a multi-track Matroska container
         * (KuGou `magic_acappella` sets Track 0 = "伴奏", Track 1 = "人聲").
         * Prefers ExoPlayer `Format.label` matching before falling back to explicit track indices.
         */
        fun resolvePreferredAudioTrackIndex(
            labels: List<String?>,
            variantId: String,
            fallbackIndex: Int,
        ): Int {
            if (labels.isEmpty()) return -1
            val cleanVariant = variantId.trim().lowercase()
            if (cleanVariant == "accompany") {
                val matched = labels.indexOfFirst { raw ->
                    val label = raw?.lowercase().orEmpty()
                    label.contains("伴奏") ||
                        label.contains("accompany") ||
                        label.contains("accompaniment") ||
                        label.contains("instrumental") ||
                        label.contains("inst") ||
                        label.contains("karaoke") ||
                        label.contains("backing") ||
                        label.contains("music")
                }
                if (matched >= 0) return matched
                return if (fallbackIndex in labels.indices) fallbackIndex else 0
            }
            if (cleanVariant == "vocal") {
                val matched = labels.indexOfFirst { raw ->
                    val label = raw?.lowercase().orEmpty()
                    label.contains("人聲") || label.contains("人声") ||
                        label.contains("vocal") ||
                        label.contains("voice") ||
                        label.contains("vox") ||
                        label.contains("stem")
                }
                if (matched >= 0) return matched
                return if (fallbackIndex in labels.indices) fallbackIndex else minOf(1, labels.lastIndex)
            }
            if (fallbackIndex >= 0) {
                return fallbackIndex.coerceIn(0, labels.lastIndex)
            }
            return -1
        }

        /** AudioDeviceInfo.type -> per-output 裝置類型（與 JS classifyAndroidOutputType 一致）。 */
        fun classifyOutputDeviceKind(deviceType: Int): String {
            return when (deviceType) {
                1, 2 -> "speaker"
                3, 4, 5, 6 -> "wired"
                7, 8, 23, 26, 27, 30 -> "bluetooth"
                9, 29, 31 -> "hdmi"
                11, 12, 22 -> "usb"
                else -> "unknown"
            }
        }

        /** 系統路由優先序（數字越小越優先）：USB > 藍牙 > 有線 > HDMI > 喇叭 > 其他。 */
        fun outputDevicePriority(deviceType: Int): Int {
            return when (classifyOutputDeviceKind(deviceType)) {
                "usb" -> 0
                "bluetooth" -> 1
                "wired" -> 2
                "hdmi" -> 3
                "speaker" -> 4
                else -> 5
            }
        }

        /**
         * Returns true for external music output sink types that should trigger Bluetooth/headphone
         * route & volume recovery when connected mid-playback (A2DP, BLE Audio, Wired, USB DAC,
         * Hearing Aid). Strictly excludes built-in speaker/earpiece and telephony SCO (HFP).
         */
        fun isExternalMusicOutputDeviceType(deviceType: Int): Boolean {
            return deviceType == 8 ||  // AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                deviceType == 26 ||    // AudioDeviceInfo.TYPE_BLE_HEADSET
                deviceType == 27 ||    // AudioDeviceInfo.TYPE_BLE_SPEAKER
                deviceType == 30 ||    // AudioDeviceInfo.TYPE_BLE_BROADCAST
                deviceType == 3 ||     // AudioDeviceInfo.TYPE_WIRED_HEADSET
                deviceType == 4 ||     // AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                deviceType == 22 ||    // AudioDeviceInfo.TYPE_USB_HEADSET
                deviceType == 11 ||    // AudioDeviceInfo.TYPE_USB_DEVICE
                deviceType == 23       // AudioDeviceInfo.TYPE_HEARING_AID
        }

        /**
         * Returns true ONLY when AudioManager is stuck in VoIP/HFP communication mode
         * (`MODE_IN_COMMUNICATION == 3`), never hijacking an active cellular call (`MODE_IN_CALL == 2`)
         * or incoming ringtone (`MODE_RINGTONE == 1`).
         */
        fun shouldResetStuckAudioMode(audioMode: Int): Boolean {
            return audioMode == 3 // AudioManager.MODE_IN_COMMUNICATION
        }

        private fun computeDirSize(file: File): Long {
            if (!file.exists()) return 0L
            if (file.isFile) return file.length()
            var total = 0L
            file.listFiles()?.forEach { child ->
                total += computeDirSize(child)
            }
            return total
        }
    }
}
