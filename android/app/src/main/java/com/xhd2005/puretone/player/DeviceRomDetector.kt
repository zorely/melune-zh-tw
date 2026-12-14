package com.xhd2005.puretone.player

enum class DeviceRom(val id: String, val displayNameCn: String) {
    COLOR_OS("coloros", "OPPO / 一加 / 真我 ColorOS"),
    ORIGIN_OS("originos", "vivo / iQOO OriginOS"),
    HYPER_OS("hyperos", "小米 / Redmi HyperOS"),
    MAGIC_OS("magicos", "榮耀 MagicOS"),
    FLYME("flyme", "魅族 Flyme"),
    ONE_UI("oneui", "三星 One UI"),
    HARMONY_EMUI("harmony", "華為 HarmonyOS / EMUI"),
    AOSP("aosp", "Android 原生 / 其他系統"),
}

/**
 * Pure JVM-testable OEM ROM detector used for background keep-alive settings deep links
 * and ColorOS standard MediaSession lyric metadata publishing.
 */
object DeviceRomDetector {

    fun detectDeviceRom(
        manufacturer: String?,
        brand: String?,
        display: String? = null,
    ): DeviceRom {
        val m = (manufacturer ?: "").trim().lowercase()
        val b = (brand ?: "").trim().lowercase()
        val d = (display ?: "").trim().lowercase()
        val combined = "$m $b $d"
        return when {
            m.contains("oppo") || b.contains("oppo") ||
                m.contains("oneplus") || b.contains("oneplus") ||
                m.contains("realme") || b.contains("realme") ||
                combined.contains("coloros") -> DeviceRom.COLOR_OS
            m.contains("vivo") || b.contains("vivo") ||
                m.contains("iqoo") || b.contains("iqoo") ||
                combined.contains("originos") -> DeviceRom.ORIGIN_OS
            m.contains("xiaomi") || b.contains("xiaomi") ||
                m.contains("redmi") || b.contains("redmi") ||
                m.contains("poco") || b.contains("poco") ||
                combined.contains("hyperos") || combined.contains("miui") -> DeviceRom.HYPER_OS
            m.contains("honor") || b.contains("honor") ||
                combined.contains("magicos") -> DeviceRom.MAGIC_OS
            m.contains("meizu") || b.contains("meizu") ||
                combined.contains("flyme") -> DeviceRom.FLYME
            m.contains("samsung") || b.contains("samsung") -> DeviceRom.ONE_UI
            m.contains("huawei") || b.contains("huawei") ||
                combined.contains("harmony") -> DeviceRom.HARMONY_EMUI
            else -> DeviceRom.AOSP
        }
    }
}
