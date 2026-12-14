package com.xhd2005.puretone.audio

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.xhd2005.puretone.MainActivity
import com.xhd2005.puretone.R
import com.xhd2005.puretone.plugins.EchoSystemPlugin

/**
 * Android Foreground Service (`foregroundServiceType="microphone"`) enabling background
 * song recognition with an ongoing status bar notification, persistent floating orb progress sync,
 * and native 500ms capture ticks so JS fingerprint probing stays alive even when WebView is backgrounded.
 */
class AudioMatchForegroundService : Service() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var tickerRunning = false

    private val ticker = object : Runnable {
        override fun run() {
            if (!tickerRunning) return
            val snap = sharedRecorder.snapshot(includePcm = false)
            AudioMatchOrbManager.updateListeningProgress(applicationContext, snap.durationMs.toLong(), snap.level)
            EchoSystemPlugin.dispatchAudioMatchCaptureTick(
                durationMs = snap.durationMs.toLong(),
                level = snap.level,
                active = snap.isRecording,
            )
            if (!snap.isRecording) {
                stopSelfCleanly()
                return
            }
            mainHandler.postDelayed(this, 500L)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelfCleanly()
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val maxDurationMs = intent.getIntExtra(EXTRA_MAX_DURATION_MS, 16_000)
                val showCapsule = intent.getBooleanExtra(EXTRA_SHOW_CAPSULE, false)
                ensureChannels(this)
                val notif = buildOngoingNotification()
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        startForeground(
                            ONGOING_NOTIFICATION_ID,
                            notif,
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                        )
                    } else {
                        startForeground(ONGOING_NOTIFICATION_ID, notif)
                    }
                } catch (_: Exception) {
                    stopSelfCleanly()
                    return START_NOT_STICKY
                }

                if (!sharedRecorder.isActive()) {
                    val ok = sharedRecorder.start(maxDurationMs)
                    if (!ok) {
                        stopSelfCleanly()
                        return START_NOT_STICKY
                    }
                }

                if (showCapsule && !AudioMatchOrbManager.isPersistentVisible()) {
                    AudioMatchOrbManager.setVisible(applicationContext, true)
                }
                if (AudioMatchOrbManager.isPersistentVisible()) {
                    AudioMatchOrbManager.updateListeningProgress(applicationContext, 0L, 0.0)
                }

                if (!tickerRunning) {
                    tickerRunning = true
                    mainHandler.postDelayed(ticker, 350L)
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        tickerRunning = false
        mainHandler.removeCallbacks(ticker)
        super.onDestroy()
    }

    private fun stopSelfCleanly() {
        tickerRunning = false
        mainHandler.removeCallbacks(ticker)
        val finalSnap = sharedRecorder.snapshot(includePcm = false)
        sharedRecorder.stop()
        AudioMatchOrbManager.onNativeCaptureStopped()
        EchoSystemPlugin.dispatchAudioMatchCaptureTick(
            durationMs = finalSnap.durationMs.toLong(),
            level = 0.0,
            active = false,
        )
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun buildOngoingNotification() = NotificationCompat.Builder(this, CHANNEL_ONGOING_ID)
        .setSmallIcon(R.mipmap.ic_launcher_melune)
        .setContentTitle("MELUNE 正在听歌识曲")
        .setContentText("正在后台聆听环境声音，识别结果将自动通知")
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setContentIntent(buildOpenAppPendingIntent(this, 4101))
        .addAction(
            0,
            "停止识曲",
            PendingIntent.getService(
                this,
                4102,
                Intent(this, AudioMatchForegroundService::class.java).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        .build()

    companion object {
        const val ACTION_START = "tw.zorely.miyin.audio.ACTION_AUDIO_MATCH_START"
        const val ACTION_STOP = "tw.zorely.miyin.audio.ACTION_AUDIO_MATCH_STOP"
        const val EXTRA_MAX_DURATION_MS = "maxDurationMs"
        const val EXTRA_SHOW_CAPSULE = "showCapsule"

        private const val CHANNEL_ONGOING_ID = "melune_audio_match_ongoing"
        private const val CHANNEL_RESULT_ID = "melune_audio_match_result"
        private const val ONGOING_NOTIFICATION_ID = 41001
        private const val RESULT_NOTIFICATION_ID = 41002

        internal val sharedRecorder = AudioMatchRecorder()

        fun startForegroundCapture(
            context: Context,
            maxDurationMs: Int = 15_000,
            showCapsule: Boolean = false,
        ) {
            val intent = Intent(context, AudioMatchForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_MAX_DURATION_MS, maxDurationMs)
                putExtra(EXTRA_SHOW_CAPSULE, showCapsule)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stopCapture(context: Context) {
            sharedRecorder.stop()
            try {
                context.stopService(Intent(context, AudioMatchForegroundService::class.java))
            } catch (_: Exception) {
            }
        }

        fun notifyMatchResult(context: Context, title: String, artist: String) {
            ensureChannels(context)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val body = if (artist.isNotBlank()) "$title — $artist" else title
            val notif = NotificationCompat.Builder(context, CHANNEL_RESULT_ID)
                .setSmallIcon(R.mipmap.ic_launcher_melune)
                .setContentTitle("听歌识曲结果")
                .setContentText(body)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(buildOpenAppPendingIntent(context, 4103))
                .build()
            try {
                nm.notify(RESULT_NOTIFICATION_ID, notif)
            } catch (_: Exception) {
            }
        }

        private fun buildOpenAppPendingIntent(context: Context, requestCode: Int): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP,
                )
                putExtra("openPluginId", "melune-audio-match")
            }
            return PendingIntent.getActivity(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        private fun ensureChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (nm.getNotificationChannel(CHANNEL_ONGOING_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_ONGOING_ID,
                        "后台听歌识曲",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        setShowBadge(false)
                    },
                )
            }
            if (nm.getNotificationChannel(CHANNEL_RESULT_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_RESULT_ID,
                        "听歌识曲结果通知",
                        NotificationManager.IMPORTANCE_HIGH,
                    ),
                )
            }
        }
    }
}
