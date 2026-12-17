package com.xhd2005.puretone.player

import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * v2.8（階段二）原生設定模型與純邏輯，與前端
 * src/services/v28/v28Core.ts 同口徑。獨立實作，僅參考公開規格行為
 * （DoP 開放規格、UPnP AV、FLAC 格式規格、Android audio policy）。
 */
data class UpnpRendererV28Options(
    val serviceName: String = "迷音 MIYIN",
    val autoStart: Boolean = false,
    val shareLibrary: Boolean = false,
)

data class ProcessedCastV28Options(
    val sourceMode: String = "processed", // processed | original
    val format: String = "wav", // wav | flac
    val forceDsdAsPcm: Boolean = true,
    val sampleRateCapHz: Int = 96000,
)

data class DsdV28Options(
    val mode: String = "pcm", // pcm | dop | native
)

data class HiResDirectV28Options(
    val enabled: Boolean = false,
    val format: String = "auto", // auto | packed24 | format824 | int16 | int32 | float
    val bitPerfectMode: String = "whenPossible", // off | on | whenPossible
    val bufferBytes: Int = 0,
)

data class V28Config(
    val upnpRenderer: UpnpRendererV28Options = UpnpRendererV28Options(),
    val processedCast: ProcessedCastV28Options = ProcessedCastV28Options(),
    val dsd: DsdV28Options = DsdV28Options(),
    val hiresDirect: HiResDirectV28Options = HiResDirectV28Options(),
) {
    companion object {
        fun fromJson(root: JSONObject?): V28Config {
            if (root == null) return V28Config()
            val renderer = root.optJSONObject("upnpRenderer") ?: JSONObject()
            val cast = root.optJSONObject("processedCast") ?: JSONObject()
            val dsd = root.optJSONObject("dsd") ?: JSONObject()
            val hires = root.optJSONObject("hiresDirect") ?: JSONObject()
            return V28Config(
                upnpRenderer = UpnpRendererV28Options(
                    serviceName = renderer.optString("serviceName", "迷音 MIYIN")
                        .trim().ifBlank { "迷音 MIYIN" }.take(64),
                    autoStart = renderer.optBoolean("autoStart", false),
                    shareLibrary = renderer.optBoolean("shareLibrary", false),
                ),
                processedCast = ProcessedCastV28Options(
                    sourceMode = if (cast.optString("sourceMode") == "original") {
                        "original"
                    } else {
                        "processed"
                    },
                    format = if (cast.optString("format") == "flac") "flac" else "wav",
                    forceDsdAsPcm = cast.optBoolean("forceDsdAsPcm", true),
                    sampleRateCapHz = pickInt(
                        cast.optInt("sampleRateCapHz", 96000),
                        intArrayOf(0, 48000, 96000, 192000),
                        96000,
                    ),
                ),
                dsd = DsdV28Options(
                    mode = when (dsd.optString("mode")) {
                        "dop", "native" -> dsd.optString("mode")
                        else -> "pcm"
                    },
                ),
                hiresDirect = HiResDirectV28Options(
                    enabled = hires.optBoolean("enabled", false),
                    format = when (hires.optString("format")) {
                        "packed24", "format824", "int16", "int32", "float" ->
                            hires.optString("format")
                        else -> "auto"
                    },
                    bitPerfectMode = when (hires.optString("bitPerfectMode")) {
                        "off", "on" -> hires.optString("bitPerfectMode")
                        else -> "whenPossible"
                    },
                    bufferBytes = pickInt(
                        hires.optInt("bufferBytes", 0),
                        intArrayOf(0, 4096, 8192, 16384, 32768, 65536),
                        0,
                    ),
                ),
            )
        }

        private fun pickInt(value: Int, allowed: IntArray, fallback: Int): Int =
            if (allowed.contains(value)) value else fallback
    }
}

object V28Logic {
    /** 投放串流實際採樣率：不超過上限，且只降到標準檔位。 */
    fun castStreamSampleRate(sourceRate: Int, capHz: Int): Int {
        val rate = sourceRate.coerceIn(8000, 768000)
        if (capHz <= 0 || rate <= capHz) return rate
        val ladder = intArrayOf(192000, 176400, 96000, 88200, 48000, 44100)
        return ladder.firstOrNull { it <= capHz } ?: 44100
    }

    /** DoP 載波採樣率：DSD64 -> 176400、DSD128 -> 352800、DSD256 -> 705600。 */
    fun dopCarrierSampleRate(dsdRateHz: Int): Int = dsdRateHz / 16

    data class DsdModeDecision(val effective: String, val notice: String)

    /** DSD 模式決策，與前端 decideDsdMode 同口徑。 */
    fun decideDsdMode(
        mode: String,
        usbExclusiveActive: Boolean,
        dacSupportsNativeDsd: Boolean,
        dacSupportsDopCarrier: Boolean,
    ): DsdModeDecision {
        if (mode == "pcm") return DsdModeDecision("pcm", "")
        if (!usbExclusiveActive) {
            return DsdModeDecision(
                "pcm",
                "DoP／原生 DSD 需開啟 USB 獨佔輸出，目前先以 PCM 播放。",
            )
        }
        if (mode == "native") {
            if (dacSupportsNativeDsd) return DsdModeDecision("native", "")
            if (dacSupportsDopCarrier) {
                return DsdModeDecision("dop", "此 DAC 未宣告原生 DSD 格式，已自動改用 DoP 輸出。")
            }
            return DsdModeDecision(
                "pcm",
                "此 DAC 不支援原生 DSD 與 DoP 載波採樣率，已改以 PCM 播放。",
            )
        }
        if (dacSupportsDopCarrier) return DsdModeDecision("dop", "")
        return DsdModeDecision(
            "pcm",
            "此 DAC 不支援 DoP 載波採樣率（DSD64 需 176.4kHz／24-bit），已改以 PCM 播放。",
        )
    }

    // ---- HiRes Direct 機型判斷（與前端同口徑） ----

    val HIRES_DIRECT_BRANDS = listOf(
        "lg", "hiby", "fiio", "cayin", "shanling", "ibasso", "sony", "samsung",
        "asus", "onkyo", "pioneer", "tempotec", "astell&kern", "ak", "cowon",
        "hidizs", "xduoo", "luxury&precision", "lotoo", "questyle", "meizu",
    )

    val HIRES_DIRECT_MODEL_HINTS = listOf(
        "v10", "v20", "v30", "v35", "v40", "v50", "v60", "g6", "g7", "g8",
        "r5", "r6", "r8", "rs2", "rs6", "rs8",
        "m11", "m15", "m17", "m23", "m27",
        "n3pro", "n6", "n7", "n8",
        "m3x", "m6", "m7", "m8", "m9",
        "dx160", "dx220", "dx240", "dx300", "dx320", "dx340",
        "nw-wm", "nw-zx", "nw-a", "xperia",
        "rog phone", "zenfone",
        "dp-x1", "dp-s1", "xdp-",
        "v1", "v3", "v6",
    )

    data class HiResDeviceMatch(
        val brandMatched: Boolean,
        val modelMatched: Boolean,
        val matchedBrand: String,
    )

    fun matchHiResDirectDevice(brand: String, model: String): HiResDeviceMatch {
        val b = brand.trim().lowercase()
        val m = model.trim().lowercase()
        val matched = HIRES_DIRECT_BRANDS.firstOrNull { b == it || b.contains(it) } ?: ""
        return HiResDeviceMatch(
            brandMatched = matched.isNotEmpty(),
            modelMatched = HIRES_DIRECT_MODEL_HINTS.any { m.contains(it) },
            matchedBrand = matched,
        )
    }

    data class AudioPolicyOutput(
        val name: String,
        val flags: String,
        val samplingRates: List<Int>,
        val formats: List<String>,
        val channelMasks: List<String>,
        val isDirect: Boolean,
    )

    /**
     * 解析 audio_policy_configuration.xml：找 output mixPort，
     * 標記 flags 含 AUDIO_OUTPUT_FLAG_DIRECT 的 direct 輸出。
     */
    fun parseAudioPolicyConfiguration(xml: String): List<AudioPolicyOutput> {
        val outputs = mutableListOf<AudioPolicyOutput>()
        val mixPortRe = Regex("""<mixPort\b([^>]*)>([\s\S]*?)</mixPort>""", RegexOption.IGNORE_CASE)
        fun attr(attrs: String, name: String): String =
            Regex("""\b$name\s*=\s*"([^"]*)"""", RegexOption.IGNORE_CASE)
                .find(attrs)?.groupValues?.get(1) ?: ""
        for (match in mixPortRe.findAll(xml)) {
            val attrs = match.groupValues[1]
            val body = match.groupValues[2]
            val role = attr(attrs, "role")
            if (role.isNotEmpty() && role != "source") continue
            val flags = attr(attrs, "flags")
            val rates = sortedSetOf<Int>()
            val formats = linkedSetOf<String>()
            val masks = linkedSetOf<String>()
            for (profile in Regex("""<profile\b([^>]*)/?>""", RegexOption.IGNORE_CASE).findAll(body)) {
                val pAttrs = profile.groupValues[1]
                attr(pAttrs, "samplingRates").split(Regex("""[\s,]+""")).forEach { token ->
                    token.toIntOrNull()?.let { if (it > 0) rates.add(it) }
                }
                attr(pAttrs, "format").split(Regex("""[\s,]+""")).forEach {
                    if (it.isNotBlank()) formats.add(it)
                }
                attr(pAttrs, "channelMasks").split(Regex("""[\s,]+""")).forEach {
                    if (it.isNotBlank()) masks.add(it)
                }
            }
            outputs.add(
                AudioPolicyOutput(
                    name = attr(attrs, "name"),
                    flags = flags,
                    samplingRates = rates.toList(),
                    formats = formats.toList(),
                    channelMasks = masks.toList(),
                    isDirect = flags.contains("AUDIO_OUTPUT_FLAG_DIRECT", ignoreCase = true),
                ),
            )
        }
        return outputs
    }

    fun hiResDirectSupportedRates(outputs: List<AudioPolicyOutput>): List<Int> =
        outputs.filter { it.isDirect }.flatMap { it.samplingRates }.toSortedSet().toList()
}

/**
 * DoP（DSD over PCM）封裝：每聲道 2 個 DSD byte 打進 24-bit PCM sample，
 * 最高 byte 為標記 0x05 / 0xFA 交替（DoP 開放規格）。
 * 輸入交錯 DSD byte（每聲道連續 2 byte 一幀），輸出 24-bit LE PCM。
 */
object DopPacker {
    const val MARKER_A = 0x05
    const val MARKER_B = 0xFA

    data class PackResult(val pcm: ByteArray, val nextMarker: Int)

    fun pack(
        dsdInterleaved: ByteArray,
        offset: Int,
        length: Int,
        channels: Int,
        startMarker: Int = MARKER_A,
    ): PackResult {
        val frameDsdBytes = channels * 2
        val frames = length / frameDsdBytes
        val pcm = ByteArray(frames * channels * 3)
        var marker = startMarker
        var out = 0
        for (f in 0 until frames) {
            for (ch in 0 until channels) {
                val base = offset + f * frameDsdBytes + ch * 2
                // 24-bit sample = marker<<16 | dsdByte0<<8 | dsdByte1，LE 寫出。
                pcm[out] = dsdInterleaved[base + 1]
                pcm[out + 1] = dsdInterleaved[base]
                pcm[out + 2] = marker.toByte()
                out += 3
            }
            marker = if (marker == MARKER_A) MARKER_B else MARKER_A
        }
        return PackResult(pcm, marker)
    }

    /** 驗證一幀 24-bit PCM 是否為合法 DoP（標記交替）。 */
    fun isDopFrame(pcm: ByteArray, offset: Int, channels: Int, expectedMarker: Int): Boolean {
        for (ch in 0 until channels) {
            val marker = pcm[offset + ch * 3 + 2].toInt() and 0xFF
            if (marker != expectedMarker) return false
        }
        return true
    }
}

/** WAV 串流檔頭（未知長度，data size 填 0xFFFFFFFF 供即時串流）。 */
object WavStreamHeader {
    fun build(sampleRate: Int, channels: Int, bitsPerSample: Int = 16): ByteArray {
        val byteRate = sampleRate * channels * bitsPerSample / 8
        val blockAlign = channels * bitsPerSample / 8
        val out = ByteArrayOutputStream(44)
        fun ascii(text: String) = out.write(text.toByteArray(Charsets.US_ASCII))
        fun u32le(value: Long) {
            out.write((value and 0xFF).toInt())
            out.write(((value shr 8) and 0xFF).toInt())
            out.write(((value shr 16) and 0xFF).toInt())
            out.write(((value shr 24) and 0xFF).toInt())
        }
        fun u16le(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
        }
        ascii("RIFF")
        u32le(0xFFFFFFFFL)
        ascii("WAVE")
        ascii("fmt ")
        u32le(16)
        u16le(1) // PCM
        u16le(channels)
        u32le(sampleRate.toLong())
        u32le(byteRate.toLong())
        u16le(blockAlign)
        u16le(bitsPerSample)
        ascii("data")
        u32le(0xFFFFFFFFL)
        return out.toByteArray()
    }
}

/**
 * 即時 FLAC 封裝（verbatim subframe，無壓縮但格式合法）：
 * 處理後 PCM16 以 FLAC frame 串流，renderer/Chromecast 可解碼播放。
 * 依 FLAC 格式規格獨立實作（frame header、verbatim subframe、CRC-8/16）。
 */
class FlacVerbatimEncoder(
    private val sampleRate: Int,
    private val channels: Int,
    private val bitsPerSample: Int = 16,
) {
    private var frameNumber = 0L

    /** FLAC 串流標頭：fLaC + STREAMINFO（總樣本數未知填 0）。 */
    fun streamHeader(): ByteArray {
        val out = ByteArrayOutputStream()
        out.write("fLaC".toByteArray(Charsets.US_ASCII))
        // STREAMINFO block: last-block flag + type 0, length 34
        out.write(0x80)
        out.write(0)
        out.write(0)
        out.write(34)
        // min/max blocksize（4096）
        out.write(0x10); out.write(0x00)
        out.write(0x10); out.write(0x00)
        // min/max framesize（未知 0）
        repeat(6) { out.write(0) }
        // sample rate 20 bits | channels-1 3 bits | bps-1 5 bits | total samples 36 bits
        val packed = (sampleRate.toLong() shl 44) or
            ((channels - 1).toLong() shl 41) or
            ((bitsPerSample - 1).toLong() shl 36)
        for (shift in 56 downTo 0 step 8) {
            out.write(((packed shr shift) and 0xFF).toInt())
        }
        // MD5（未知填 0）
        repeat(16) { out.write(0) }
        return out.toByteArray()
    }

    /**
     * 把一段交錯 PCM16 編成一個 FLAC frame。
     * [pcm] 為 little-endian 16-bit 交錯樣本；回傳完整 frame byte。
     */
    fun encodeFrame(pcm: ByteArray, offset: Int, length: Int): ByteArray {
        val frameBytes = channels * 2
        val samplesPerChannel = (length / frameBytes).coerceAtLeast(1)
        val writer = BitWriter()
        // Frame header
        writer.writeBits(0x3FFE, 14) // sync
        writer.writeBits(0, 1) // reserved
        writer.writeBits(0, 1) // blocking strategy: fixed
        // blocksize code: 0111 = 16-bit (samples-1) follows
        writer.writeBits(0b0111, 4)
        // sample rate code: 0000 = from STREAMINFO
        writer.writeBits(0, 4)
        // channel assignment: channels-1（1=mono, 2=stereo...）
        writer.writeBits(channels - 1, 4)
        // sample size: 100 = 16 bps（僅支援 16-bit 輸入）
        writer.writeBits(0b100, 3)
        writer.writeBits(0, 1) // reserved
        // coded frame number（UTF-8 式編碼）
        writeCodedNumber(writer, frameNumber)
        frameNumber += 1
        // blocksize-1（16-bit）
        writer.writeBits(samplesPerChannel - 1, 16)
        // CRC-8 of header so far
        val headerBytes = writer.toByteArrayPadded()
        writer.writeBits(crc8(headerBytes), 8)
        // Subframes: verbatim per channel
        for (ch in 0 until channels) {
            writer.writeBits(0, 1) // padding
            writer.writeBits(0b000000, 6) // verbatim
            writer.writeBits(0, 1) // no wasted bits
            for (i in 0 until samplesPerChannel) {
                val pos = offset + (i * channels + ch) * 2
                val sample = if (pos + 1 < offset + length) {
                    (pcm[pos].toInt() and 0xFF) or (pcm[pos + 1].toInt() shl 8)
                } else {
                    0
                }
                writer.writeBits(sample and 0xFFFF, 16)
            }
        }
        writer.alignToByte()
        val frameWithoutCrc = writer.toByteArrayPadded()
        val crc = crc16(frameWithoutCrc)
        val out = ByteArrayOutputStream(frameWithoutCrc.size + 2)
        out.write(frameWithoutCrc)
        out.write((crc shr 8) and 0xFF)
        out.write(crc and 0xFF)
        return out.toByteArray()
    }

    private fun writeCodedNumber(writer: BitWriter, value: Long) {
        // FLAC coded number: UTF-8-like variable length (spec table).
        when {
            value < 0x80 -> writer.writeBits(value.toInt(), 8)
            value < 0x800 -> {
                writer.writeBits(0xC0 or (value shr 6).toInt(), 8)
                writer.writeBits(0x80 or (value and 0x3F).toInt(), 8)
            }
            value < 0x10000 -> {
                writer.writeBits(0xE0 or (value shr 12).toInt(), 8)
                writer.writeBits(0x80 or ((value shr 6) and 0x3F).toInt(), 8)
                writer.writeBits(0x80 or (value and 0x3F).toInt(), 8)
            }
            else -> {
                writer.writeBits(0xF0 or (value shr 18).toInt(), 8)
                writer.writeBits(0x80 or ((value shr 12) and 0x3F).toInt(), 8)
                writer.writeBits(0x80 or ((value shr 6) and 0x3F).toInt(), 8)
                writer.writeBits(0x80 or (value and 0x3F).toInt(), 8)
            }
        }
    }

    companion object {
        /** FLAC CRC-8（多項式 x^8+x^2+x+1）。 */
        fun crc8(data: ByteArray): Int {
            var crc = 0
            for (byte in data) {
                crc = crc xor (byte.toInt() and 0xFF)
                repeat(8) {
                    crc = if (crc and 0x80 != 0) ((crc shl 1) xor 0x07) and 0xFF else (crc shl 1) and 0xFF
                }
            }
            return crc
        }

        /** FLAC CRC-16（多項式 x^16+x^15+x^2+1）。 */
        fun crc16(data: ByteArray): Int {
            var crc = 0
            for (byte in data) {
                crc = crc xor ((byte.toInt() and 0xFF) shl 8)
                repeat(8) {
                    crc = if (crc and 0x8000 != 0) {
                        ((crc shl 1) xor 0x8005) and 0xFFFF
                    } else {
                        (crc shl 1) and 0xFFFF
                    }
                }
            }
            return crc
        }
    }

    private class BitWriter {
        private val out = ByteArrayOutputStream()
        private var current = 0
        private var bitsFilled = 0

        fun writeBits(value: Int, count: Int) {
            for (i in count - 1 downTo 0) {
                current = (current shl 1) or ((value shr i) and 1)
                bitsFilled += 1
                if (bitsFilled == 8) {
                    out.write(current)
                    current = 0
                    bitsFilled = 0
                }
            }
        }

        fun alignToByte() {
            if (bitsFilled > 0) {
                out.write(current shl (8 - bitsFilled))
                current = 0
                bitsFilled = 0
            }
        }

        /** 目前已寫入的完整 byte（未滿 byte 的尾巴以 0 補齊預覽，不改變狀態）。 */
        fun toByteArrayPadded(): ByteArray {
            val base = out.toByteArray()
            if (bitsFilled == 0) return base
            return base + byteArrayOf((current shl (8 - bitsFilled)).toByte())
        }
    }
}
