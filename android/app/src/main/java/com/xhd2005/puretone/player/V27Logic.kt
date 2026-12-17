package com.xhd2005.puretone.player

import org.json.JSONObject
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * v2.7（階段一）原生設定模型與純邏輯，與前端
 * src/services/v27/v27Core.ts 同口徑。獨立實作，僅參考公開規格行為。
 */
data class UsbV27Options(
    val bitPerfectMode: String = "off", // off | on | whenPossible
    val warmupSilenceMs: Int = 0,
    val bufferMs: Int = 200,
    val sampleRateLimitHz: Int = 0,
    val hardwareVolumeCurve: Double = 1.0,
    val volumeSteps: Int = 20,
    val separateChannelVolume: Boolean = false,
    val leftVolumePercent: Int = 100,
    val rightVolumePercent: Int = 100,
    val releaseOnHome: Boolean = false,
    val releaseOnAudioFocusLoss: Boolean = false,
    val releaseOnTransientFocusLoss: Boolean = false,
    val autoStartOnInsert: Boolean = false,
    val deviceInitialVolume: Map<String, Int> = emptyMap(),
    val feedbackEnabled: Boolean = true,
    val force16Bit: Boolean = false,
)

data class DspV27Options(
    val crossfeedEnabled: Boolean = false,
    val crossfeedStrengthDb: Double = 4.5,
    val crossfeedCutoffHz: Int = 700,
    val balance: Double = 0.0,
    val monoEnabled: Boolean = false,
)

data class ReplayGainV27Options(
    val mode: String = "off", // off | track | album
    val offsetDb: Double = 0.0,
)

data class NetworkV27Options(
    val bufferSec: Int = 30,
    val chunkKb: Int = 64,
    val quickStart: Boolean = true,
)

data class V27Config(
    val usb: UsbV27Options = UsbV27Options(),
    val dsp: DspV27Options = DspV27Options(),
    val replayGain: ReplayGainV27Options = ReplayGainV27Options(),
    val metadataEncoding: String = "auto",
    val network: NetworkV27Options = NetworkV27Options(),
) {
    companion object {
        fun fromJson(root: JSONObject?): V27Config {
            if (root == null) return V27Config()
            val usb = root.optJSONObject("usb") ?: JSONObject()
            val dsp = root.optJSONObject("dsp") ?: JSONObject()
            val rg = root.optJSONObject("replayGain") ?: JSONObject()
            val library = root.optJSONObject("library") ?: JSONObject()
            val network = root.optJSONObject("network") ?: JSONObject()
            val deviceVolumes = mutableMapOf<String, Int>()
            usb.optJSONObject("deviceInitialVolume")?.let { obj ->
                val keys = obj.keys()
                while (keys.hasNext() && deviceVolumes.size < 64) {
                    val key = keys.next()
                    deviceVolumes[key] = obj.optInt(key, 70).coerceIn(0, 100)
                }
            }
            return V27Config(
                usb = UsbV27Options(
                    bitPerfectMode = when (usb.optString("bitPerfectMode")) {
                        "on", "whenPossible" -> usb.optString("bitPerfectMode")
                        else -> "off"
                    },
                    warmupSilenceMs = pickInt(
                        usb.optInt("warmupSilenceMs", 0),
                        intArrayOf(0, 100, 200, 300, 400, 500, 1000, 1500, 2500), 0,
                    ),
                    bufferMs = pickInt(usb.optInt("bufferMs", 200), intArrayOf(100, 200, 400, 600), 200),
                    sampleRateLimitHz = pickInt(
                        usb.optInt("sampleRateLimitHz", 0),
                        intArrayOf(0, 44100, 48000, 88200, 96000, 176400, 192000, 384000), 0,
                    ),
                    hardwareVolumeCurve = when (usb.optDouble("hardwareVolumeCurve", 1.0)) {
                        0.3333, 0.6666 -> usb.optDouble("hardwareVolumeCurve", 1.0)
                        else -> 1.0
                    },
                    volumeSteps = pickInt(usb.optInt("volumeSteps", 20), intArrayOf(20, 40, 50, 100, 250), 20),
                    separateChannelVolume = usb.optBoolean("separateChannelVolume", false),
                    leftVolumePercent = usb.optInt("leftVolumePercent", 100).coerceIn(0, 100),
                    rightVolumePercent = usb.optInt("rightVolumePercent", 100).coerceIn(0, 100),
                    releaseOnHome = usb.optBoolean("releaseOnHome", false),
                    releaseOnAudioFocusLoss = usb.optBoolean("releaseOnAudioFocusLoss", false),
                    releaseOnTransientFocusLoss = usb.optBoolean("releaseOnTransientFocusLoss", false),
                    autoStartOnInsert = usb.optBoolean("autoStartOnInsert", false),
                    deviceInitialVolume = deviceVolumes,
                    feedbackEnabled = usb.optBoolean("feedbackEnabled", true),
                    force16Bit = usb.optBoolean("force16Bit", false),
                ),
                dsp = DspV27Options(
                    crossfeedEnabled = dsp.optBoolean("crossfeedEnabled", false),
                    crossfeedStrengthDb = dsp.optDouble("crossfeedStrengthDb", 4.5)
                        .let { if (it.isFinite()) it.coerceIn(1.0, 15.0) else 4.5 },
                    crossfeedCutoffHz = dsp.optInt("crossfeedCutoffHz", 700).coerceIn(300, 2000),
                    balance = dsp.optDouble("balance", 0.0)
                        .let { if (it.isFinite()) it.coerceIn(-1.0, 1.0) else 0.0 },
                    monoEnabled = dsp.optBoolean("monoEnabled", false),
                ),
                replayGain = ReplayGainV27Options(
                    mode = when (rg.optString("mode")) {
                        "track", "album" -> rg.optString("mode")
                        else -> "off"
                    },
                    offsetDb = rg.optDouble("offsetDb", 0.0)
                        .let { if (it.isFinite()) it.coerceIn(-12.0, 12.0) else 0.0 },
                ),
                metadataEncoding = when (library.optString("metadataEncoding")) {
                    "utf-8", "big5", "gb18030", "shift_jis", "euc-kr", "iso-8859-1" ->
                        library.optString("metadataEncoding")
                    else -> "auto"
                },
                network = NetworkV27Options(
                    bufferSec = network.optInt("bufferSec", 30).coerceIn(5, 120),
                    chunkKb = pickInt(network.optInt("chunkKb", 64), intArrayOf(32, 64, 256), 64),
                    quickStart = network.optBoolean("quickStart", true),
                ),
            )
        }

        private fun pickInt(value: Int, allowed: IntArray, fallback: Int): Int =
            if (allowed.contains(value)) value else fallback
    }
}

object V27Logic {
    data class BitPerfectDecision(
        val bypassDsp: Boolean,
        val bypassDigitalVolume: Boolean,
        val supported: Boolean,
        val reason: String,
    )

    fun decideBitPerfect(
        mode: String,
        sourceSampleRate: Int,
        sourceBitDepth: Int,
        dacSupportedRates: Collection<Int>,
        dacMaxBitDepth: Int,
    ): BitPerfectDecision {
        if (mode == "off") return BitPerfectDecision(false, false, true, "off")
        val rateOk = sourceSampleRate <= 0 || dacSupportedRates.isEmpty() ||
            dacSupportedRates.contains(sourceSampleRate)
        val depthOk = sourceBitDepth <= 0 || dacMaxBitDepth <= 0 || sourceBitDepth <= dacMaxBitDepth
        return when (mode) {
            "on" -> BitPerfectDecision(
                bypassDsp = true,
                bypassDigitalVolume = true,
                supported = rateOk && depthOk,
                reason = when {
                    !rateOk -> "unsupportedRate"
                    !depthOk -> "unsupportedDepth"
                    else -> "forced"
                },
            )
            else -> if (rateOk && depthOk) {
                BitPerfectDecision(true, true, true, "supported")
            } else {
                BitPerfectDecision(
                    false, false, false,
                    if (!rateOk) "unsupportedRate" else "unsupportedDepth",
                )
            }
        }
    }

    /** 硬體音量曲線：percent 經指數曲線映射到 dB（-60..0）。 */
    fun hardwareVolumeDbForPercent(percent: Double, curveExponent: Double): Double {
        val p = (percent / 100.0).coerceIn(0.0, 1.0)
        if (p <= 0.0) return -60.0
        val curved = p.pow(curveExponent.coerceIn(0.05, 4.0))
        return (60.0 * log10(maxOf(curved, 1e-3))).coerceIn(-60.0, 0.0)
    }

    fun quantizeVolumePercent(percent: Double, steps: Int): Double {
        val cleanSteps = if (steps in intArrayOf(20, 40, 50, 100, 250)) steps else 20
        val p = percent.coerceIn(0.0, 100.0)
        return ((p / 100.0 * cleanSteps).roundToInt().toDouble() / cleanSteps * 1000.0)
            .roundToInt() / 10.0
    }

    fun limitedSampleRate(sourceRate: Int, limitHz: Int): Int =
        if (sourceRate <= 0 || limitHz <= 0 || sourceRate <= limitHz) sourceRate else limitHz

    /** ReplayGain 實際增益（dB）；無標籤或關閉時回 null。 */
    fun replayGainAppliedDb(
        options: ReplayGainV27Options,
        trackGainDb: Double?,
        albumGainDb: Double?,
        trackPeak: Double?,
        albumPeak: Double?,
    ): Double? {
        if (options.mode == "off") return null
        val gain = if (options.mode == "track") trackGainDb ?: albumGainDb
        else albumGainDb ?: trackGainDb
        if (gain == null || !gain.isFinite()) return null
        val peak = if (options.mode == "track") trackPeak ?: albumPeak
        else albumPeak ?: trackPeak
        var applied = gain + options.offsetDb
        if (peak != null && peak > 0.0) {
            applied = minOf(applied, -20.0 * log10(peak))
        }
        return applied.coerceIn(-24.0, 24.0)
    }

    /** MQA 偵測（encoder metadata）；只偵測，不解碼。 */
    fun detectMqa(encoder: String?): Boolean {
        val text = encoder?.trim().orEmpty()
        if (text.isEmpty()) return false
        return Regex("""\bmqa\b|mqaencoder|mqa\s*encode""", RegexOption.IGNORE_CASE)
            .containsMatchIn(text)
    }

    /** 網路設定 -> LoadControl 參數（毫秒）：[min, max, forPlayback, afterRebuffer]。 */
    fun loadControlParams(network: NetworkV27Options): IntArray {
        val maxBufferMs = network.bufferSec.coerceIn(5, 120) * 1000
        return intArrayOf(
            maxOf(5000, (maxBufferMs * 0.66).toInt()),
            maxBufferMs,
            if (network.quickStart) 800 else 2500,
            if (network.quickStart) 1500 else 4000,
        )
    }
}
