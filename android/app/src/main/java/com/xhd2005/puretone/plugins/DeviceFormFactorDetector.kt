package com.xhd2005.puretone.plugins

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.BatteryManager
import android.os.Build
import android.os.Vibrator

/**
 * Unified single-APK device form-factor classifier for MIYIN:
 * auto-detects Android TV (`tv`), Android Automotive / Chinese car head units (`car`),
 * tablets/unfolded foldables (`tablet`), and smartphones (`phone`).
 */
object DeviceFormFactorDetector {

    const val FORM_PHONE = "phone"
    const val FORM_TABLET = "tablet"
    const val FORM_CAR = "car"
    const val FORM_TV = "tv"

    private val CAR_HARDWARE_TOKENS = listOf(
        "byd",
        "dilink",
        "ecarx",
        "desaysv",
        "autochips",
        "sa8155",
        "sa8295",
        "8155p",
        "8295p",
        "ac8257",
        "ac8227",
        "xyauto",
        "fyt",
        "topway",
        "ts10",
        "ts18",
        "uis7862",
        "uis8581",
        "t507",
        "mt8666",
        "mt8675",
        "allwinner_car",
        "rockchip_car",
        "hangsheng",
        "pateo",
        "tsinghua_car",
        "carplay",
        "carlife",
        "hicar",
        "zeekr",
        "liauto",
        "xpeng",
        "deepal",
        "avatr",
        "lynkco",
        "galaxy_auto",
        "harmony_car",
        "qnx_android",
        "nio_car",
        "geely_auto",
        "changan_auto",
        "automotive",
        "car_emulator",
        "sdk_car",
    )

    private val TV_HARDWARE_TOKENS = listOf(
        "xgimi",
        "jmgo",
        "dangbei",
        "zidoo",
        "hisense_tv",
        "skyworth_tv",
        "tcl_tv",
        "ffalcon",
        "mi_tv",
        "mitv",
        "mibox",
        "firetv",
        "shield_tv",
        "onn_tv",
        "chromecast",
        "amlogic",
        "s905",
        "s922",
        "rk3588_tv",
        "atv_box",
        "ott_box",
    )

    data class FormFactorSignals(
        val uiModeType: Int,
        val hasLeanbackFeature: Boolean,
        val hasLiveTvFeature: Boolean,
        val hasAutomotiveFeature: Boolean,
        val hasTouchscreen: Boolean,
        val hasTelephony: Boolean,
        val hasVibrator: Boolean,
        val hasBattery: Boolean,
        val isAcPlugged: Boolean,
        val smallestScreenWidthDp: Int,
        val screenWidthDp: Int,
        val screenHeightDp: Int,
        val manufacturer: String = "",
        val brand: String = "",
        val model: String = "",
        val device: String = "",
        val board: String = "",
        val hardware: String = "",
        val product: String = "",
    )

    data class FormFactorResult(
        val formFactor: String,
        val reason: String,
        val isUltraWide: Boolean,
    )

    @JvmStatic
    fun detectFromSignals(s: FormFactorSignals): FormFactorResult {
        val maxDim = maxOf(s.screenWidthDp, s.screenHeightDp).coerceAtLeast(1)
        val minDim = minOf(s.screenWidthDp, s.screenHeightDp).coerceAtLeast(1)
        val aspectRatio = maxDim.toFloat() / minDim.toFloat()
        val isUltraWide = s.screenWidthDp >= 1200 && aspectRatio >= 2.0f

        // 1. Android TV / Google TV / Leanback boxes
        if (s.uiModeType == Configuration.UI_MODE_TYPE_TELEVISION) {
            return FormFactorResult(FORM_TV, "ui_mode_television", isUltraWide)
        }
        if (s.hasLeanbackFeature || s.hasLiveTvFeature) {
            return FormFactorResult(FORM_TV, "feature_leanback", isUltraWide)
        }
        if (!s.hasTouchscreen && s.smallestScreenWidthDp >= 500) {
            return FormFactorResult(FORM_TV, "no_touchscreen_large_display", isUltraWide)
        }

        val fingerprint = listOf(
            s.manufacturer,
            s.brand,
            s.model,
            s.device,
            s.board,
            s.hardware,
            s.product,
        ).joinToString(" ").lowercase()

        if (!s.hasTelephony && maxDim >= 720) {
            val matchedTvToken = TV_HARDWARE_TOKENS.firstOrNull { token -> fingerprint.contains(token) }
            if (matchedTvToken != null) {
                return FormFactorResult(FORM_TV, "tv_hardware_signature:$matchedTvToken", isUltraWide)
            }
        }

        // 2. Android Automotive OS (AAOS) & Car Dock Mode
        if (s.uiModeType == Configuration.UI_MODE_TYPE_CAR) {
            return FormFactorResult(FORM_CAR, "ui_mode_car", isUltraWide)
        }
        if (s.hasAutomotiveFeature) {
            return FormFactorResult(FORM_CAR, "feature_automotive", isUltraWide)
        }

        // 3. Chinese Android Car Head-Unit Heuristics (BYD DiLink, 8155/8295, ECARX, DesaySV, FYT, UIS7862...)
        val matchedToken = CAR_HARDWARE_TOKENS.firstOrNull { token -> fingerprint.contains(token) }
        if (matchedToken != null) {
            return FormFactorResult(FORM_CAR, "car_hardware_signature:$matchedToken", isUltraWide)
        }
        if ((!s.hasBattery || s.isAcPlugged) && !s.hasTelephony && !s.hasVibrator && maxDim >= 900 && aspectRatio >= 1.65f) {
            return FormFactorResult(FORM_CAR, "car_power_display_heuristic", isUltraWide)
        }

        // 4. Tablet / Unfolded Foldable
        if (s.smallestScreenWidthDp >= TabletOrientationPolicy.TABLET_MIN_SMALLEST_WIDTH_DP) {
            return FormFactorResult(FORM_TABLET, "tablet_sw600dp", isUltraWide)
        }

        // 5. Default Smartphone
        return FormFactorResult(FORM_PHONE, "default_phone", isUltraWide)
    }

    @JvmStatic
    fun detect(context: Context): FormFactorResult {
        val cfg = context.resources.configuration
        val pm = context.packageManager
        val uiModeType = cfg.uiMode and Configuration.UI_MODE_TYPE_MASK

        val hasLeanback = pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
        val hasLiveTv = pm.hasSystemFeature(PackageManager.FEATURE_LIVE_TV)
        val hasAutomotive = pm.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE)
        val hasTouchscreen = pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
        val hasTelephony = pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)

        val hasVibrator = try {
            @Suppress("DEPRECATION")
            (context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.hasVibrator() == true
        } catch (_: Exception) {
            false
        }

        var hasBattery = true
        var isAcPlugged = false
        try {
            val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            if (batteryIntent != null) {
                hasBattery = batteryIntent.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true)
                val plugged = batteryIntent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                isAcPlugged = plugged == BatteryManager.BATTERY_PLUGGED_AC
            }
        } catch (_: Exception) {
        }

        val signals = FormFactorSignals(
            uiModeType = uiModeType,
            hasLeanbackFeature = hasLeanback,
            hasLiveTvFeature = hasLiveTv,
            hasAutomotiveFeature = hasAutomotive,
            hasTouchscreen = hasTouchscreen,
            hasTelephony = hasTelephony,
            hasVibrator = hasVibrator,
            hasBattery = hasBattery,
            isAcPlugged = isAcPlugged,
            smallestScreenWidthDp = cfg.smallestScreenWidthDp,
            screenWidthDp = cfg.screenWidthDp,
            screenHeightDp = cfg.screenHeightDp,
            manufacturer = Build.MANUFACTURER.orEmpty(),
            brand = Build.BRAND.orEmpty(),
            model = Build.MODEL.orEmpty(),
            device = Build.DEVICE.orEmpty(),
            board = Build.BOARD.orEmpty(),
            hardware = Build.HARDWARE.orEmpty(),
            product = Build.PRODUCT.orEmpty(),
        )
        return detectFromSignals(signals)
    }
}
