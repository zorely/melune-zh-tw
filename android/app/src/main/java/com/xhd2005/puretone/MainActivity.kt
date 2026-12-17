package com.xhd2005.puretone

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.WindowCompat
import com.getcapacitor.BridgeActivity
import com.xhd2005.puretone.overlay.DesktopLyricsOverlayManager
import com.xhd2005.puretone.player.EchoPlaybackService
import com.xhd2005.puretone.plugins.DeviceFormFactorDetector
import com.xhd2005.puretone.plugins.EchoHttpPlugin
import com.xhd2005.puretone.plugins.EchoPlayerPlugin
import com.xhd2005.puretone.plugins.EchoSystemPlugin
import com.xhd2005.puretone.plugins.EchoWebAuthPlugin
import com.xhd2005.puretone.plugins.MotionCoverPlugin
import com.xhd2005.puretone.plugins.TabletOrientationPolicy
import java.lang.ref.WeakReference

class MainActivity : BridgeActivity() {

    companion object {
        @Volatile
        private var activeActivityRef: WeakReference<MainActivity>? = null

        /**
         * Gently nudges WebView timers & JS task queue back awake when EchoPlaybackService
         * emits a critical track-transition or recovery event while backgrounded.
         */
        fun ensureWebViewAwakeForPlayback() {
            val act = activeActivityRef?.get() ?: return
            if (act.isFinishing || act.isDestroyed) return
            // Only wake WebView when the screen is interactive (never force Chromium awake in screen-off Doze!)
            val pm = act.getSystemService(POWER_SERVICE) as? android.os.PowerManager
            if (pm != null && !pm.isInteractive) return
            act.runOnUiThread {
                try {
                    act.bridge?.webView?.onResume()
                    act.bridge?.webView?.resumeTimers()
                } catch (_: Exception) {
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Hold the native AndroidX SplashScreen smoothly until Vue paints its very first frame
        // (hard-capped at 900ms) so cold launches NEVER flash a blank white or navy intermediate screen.
        val launchStartedAtMs = SystemClock.elapsedRealtime()
        EchoSystemPlugin.isFirstFrameReady = false
        val splashScreen = installSplashScreen()
        splashScreen.setKeepOnScreenCondition {
            !EchoSystemPlugin.isFirstFrameReady &&
                (SystemClock.elapsedRealtime() - launchStartedAtMs) < 900L
        }

        activeActivityRef = WeakReference(this)
        // Strictly allow WebView remote debugging in Debug builds only (never leak tokens in Release)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        registerPlugin(EchoHttpPlugin::class.java)
        registerPlugin(EchoPlayerPlugin::class.java)
        registerPlugin(EchoSystemPlugin::class.java)
        registerPlugin(EchoWebAuthPlugin::class.java)
        registerPlugin(MotionCoverPlugin::class.java)
        super.onCreate(savedInstanceState)

        // Always bind hardware volume keys to STREAM_MUSIC so connecting Bluetooth mid-playback
        // never gets stuck adjusting ringtone or voice-call volume instead of media volume.
        volumeControlStream = AudioManager.STREAM_MUSIC

        // Edge-to-edge layout on Phone/Tablet/TV; strictly respect opaque Top Status + Bottom HVAC bars on Android Automotive OS
        val detectedFormFactor = DeviceFormFactorDetector.detect(this).formFactor
        WindowCompat.setDecorFitsSystemWindows(window, detectedFormFactor == "car")
        // Match system Day/Night canvas immediately so first paint never flashes navy or mismatched white
        val isNightMode =
            (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val initialBackdrop = Color.parseColor(if (isNightMode) "#0A0A0D" else "#FFFFFF")
        window.setBackgroundDrawable(ColorDrawable(initialBackdrop))
        bridge?.webView?.setBackgroundColor(initialBackdrop)
        bridge?.webView?.let { wv ->
            // Strictly prevent ColorOS / OriginOS / HyperOS OEM Force Dark from inverting MIYIN's own OLED Dark & Light palettes
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                wv.isForceDarkAllowed = false
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                try {
                    wv.settings.isAlgorithmicDarkeningAllowed = false
                } catch (_: Exception) {
                }
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        requestHighRefreshRate()
        applyAdaptiveOrientationPolicy(resources.configuration.smallestScreenWidthDp)

        handleLaunchIntent(intent, isColdStart = true)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!EchoSystemPlugin.dispatchHardwareBack()) {
                    moveTaskToBack(true)
                }
            }
        })
    }

    override fun onResume() {
        super.onResume()
        volumeControlStream = AudioManager.STREAM_MUSIC
        activeActivityRef = WeakReference(this)
        EchoPlaybackService.setAppInForeground(true)
        requestHighRefreshRate()
        applyAdaptiveOrientationPolicy(resources.configuration.smallestScreenWidthDp)
        DesktopLyricsOverlayManager.onAppResume(applicationContext)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyAdaptiveOrientationPolicy(newConfig.smallestScreenWidthDp)
    }

    private fun applyAdaptiveOrientationPolicy(smallestScreenWidthDp: Int) {
        if (EchoSystemPlugin.isLandscapeStageActive) return
        val detected = DeviceFormFactorDetector.detect(this)
        val desired = TabletOrientationPolicy.defaultOrientationFor(smallestScreenWidthDp, detected.formFactor)
        if (requestedOrientation != desired) {
            requestedOrientation = desired
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            val mappedKey = when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
                KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
                KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
                KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
                KeyEvent.KEYCODE_DPAD_CENTER,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_NUMPAD_ENTER,
                -> "Enter"
                KeyEvent.KEYCODE_MENU -> "ContextMenu"
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "MediaPlayPause"
                KeyEvent.KEYCODE_MEDIA_NEXT -> "MediaTrackNext"
                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "MediaTrackPrevious"
                else -> null
            }
            if (mappedKey != null && EchoSystemPlugin.dispatchTvKeyEvent(mappedKey)) {
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    /**
     * Unlocks 90Hz / 120Hz / 144Hz LTPO high-refresh rendering for WebView animations and lyrics
     * on Android devices (OriginOS / ColorOS / HyperOS / OneUI) that otherwise throttle to 60Hz.
     */
    private fun requestHighRefreshRate() {
        try {
            val activeDisplay = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display
            } else {
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay
            } ?: return
            val currentMode = activeDisplay.mode ?: return
            val bestMode = activeDisplay.supportedModes
                ?.filter {
                    it.physicalWidth == currentMode.physicalWidth &&
                        it.physicalHeight == currentMode.physicalHeight
                }
                ?.maxByOrNull { it.refreshRate }
                ?: return
            val params = window.attributes
            if (params.preferredDisplayModeId != bestMode.modeId) {
                params.preferredDisplayModeId = bestMode.modeId
                window.attributes = params
            }
        } catch (_: Exception) {
            // Non-fatal on exotic displays
        }
    }

    override fun onPause() {
        super.onPause()
        EchoPlaybackService.setAppInForeground(false)
        DesktopLyricsOverlayManager.setAppInForeground(applicationContext, false)
    }

    override fun onStop() {
        super.onStop()
        EchoPlaybackService.setAppInForeground(false)
        DesktopLyricsOverlayManager.setAppInForeground(applicationContext, false)
    }

    override fun onDestroy() {
        if (activeActivityRef?.get() === this) {
            activeActivityRef = null
        }
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent, isColdStart = false)
    }

    private fun handleLaunchIntent(intent: Intent?, isColdStart: Boolean) {
        if (intent == null) return
        if (intent.getBooleanExtra("openNowPlaying", false)) {
            if (isColdStart) EchoSystemPlugin.pendingOpenNowPlaying = true
            else EchoSystemPlugin.dispatchOpenNowPlayingIntent()
        }
        val pluginId = intent.getStringExtra("openPluginId")?.trim().orEmpty()
        if (pluginId.isNotEmpty()) {
            if (isColdStart) EchoSystemPlugin.pendingOpenPluginId = pluginId
            else EchoSystemPlugin.dispatchOpenPluginIntent(pluginId)
        }
        val uriStr = intent.dataString?.trim().orEmpty()
        if (EchoSystemPlugin.isAllowedMeluneDeepLink(uriStr)) {
            if (isColdStart) EchoSystemPlugin.pendingDeepLink = uriStr
            else EchoSystemPlugin.dispatchDeepLink(uriStr)
        }
    }
}
