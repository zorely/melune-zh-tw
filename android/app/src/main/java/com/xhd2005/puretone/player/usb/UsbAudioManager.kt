package com.xhd2005.puretone.player.usb

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import com.xhd2005.puretone.player.UsbV27Options
import com.xhd2005.puretone.player.V27Logic

/**
 * USB DAC exclusive output manager (v2.6).
 *
 * Owns device enumeration/permission, descriptor parsing, format
 * negotiation (alt setting + UAC2 clock / UAC1 endpoint rate), hardware
 * volume via the Feature Unit, and the native streaming session.
 * The audio data path lives in [UsbAudioSink]; this class is the
 * control plane. Everything is opt-in: nothing claims a device until
 * the user enables exclusive mode in settings.
 *
 * Volume safety: claiming a DAC can leave it at maximum hardware volume.
 * On stream open we therefore apply the stored hardware volume (or mute
 * when unknown) before unpausing the native stream, and the digital
 * volume path defaults to a conservative level.
 */
class UsbAudioManager(private val appContext: Context) {

    enum class VolumeMode { HARDWARE, DIGITAL, FIXED_0DB }

    data class DeviceSummary(
        val deviceId: Int,
        val deviceName: String,
        val productName: String,
        val manufacturerName: String,
        val vendorId: Int,
        val productId: Int,
        val hasPermission: Boolean,
        val isAudioClass: Boolean,
        val isUac2: Boolean,
    )

    data class StreamFormat(
        val sampleRate: Int,
        val channels: Int,
        val bitResolution: Int,
        val subslotBytes: Int,
        val altSetting: Int,
        val interfaceNumber: Int,
        val feedbackEndpoint: Int,
        val syncType: Int,
    ) {
        val frameBytes: Int get() = channels * subslotBytes
    }

    data class Diagnostics(
        val enabled: Boolean,
        val deviceName: String,
        val productName: String,
        val isUac2: Boolean,
        val hasPermission: Boolean,
        val streaming: Boolean,
        val format: StreamFormat?,
        val volumeMode: String,
        val hardwareVolumeDb: Double?,
        val digitalVolumePercent: Int,
        val submittedFrames: Long,
        val queuedFrames: Long,
        val underrunFrames: Long,
        val errorCount: Long,
        val feedbackFramesPerPacket: Double,
        val lastError: String,
    )

    private val usbManager: UsbManager? =
        appContext.getSystemService(Context.USB_SERVICE) as? UsbManager

    @Volatile
    var exclusiveEnabled: Boolean = false
        private set

    @Volatile
    var volumeMode: VolumeMode = VolumeMode.DIGITAL
        private set

    /** Digital volume 0..100 percent (DIGITAL mode). */
    @Volatile
    var digitalVolumePercent: Int = 70
        private set

    /** Hardware volume in dB when known/applied (HARDWARE mode). */
    @Volatile
    var hardwareVolumeDb: Double? = null
        private set

    @Volatile
    var promptOnInsert: Boolean = false
        private set

    /** v2.7 USB advanced options (bit-perfect, warm-up, buffer, limits...). */
    @Volatile
    var v27Options: UsbV27Options = UsbV27Options()
        private set

    /** Last bit-perfect decision for the current source (signal path). */
    @Volatile
    var bitPerfectDecision: V27Logic.BitPerfectDecision =
        V27Logic.BitPerfectDecision(false, false, true, "off")
        private set

    fun setV27Options(options: UsbV27Options) {
        v27Options = options
    }

    /** DAC supported sample rates / max bit depth from descriptors. */
    fun dacCapabilities(): Pair<List<Int>, Int> {
        val device = firstAudioDevice() ?: return emptyList<Int>() to 0
        val info = cachedInfo(device) ?: return emptyList<Int>() to 0
        val rates = info.playableAltSettings.flatMap { it.sampleRates }.distinct()
        val maxDepth = info.playableAltSettings.maxOfOrNull { it.bitResolution } ?: 0
        return rates to maxDepth
    }

    fun updateBitPerfectDecision(sourceSampleRate: Int, sourceBitDepth: Int) {
        val (rates, maxDepth) = dacCapabilities()
        bitPerfectDecision = V27Logic.decideBitPerfect(
            v27Options.bitPerfectMode, sourceSampleRate, sourceBitDepth, rates, maxDepth,
        )
    }

    /** Effective stream rate after the user sample-rate limit. */
    fun effectiveSampleRate(sourceRate: Int): Int =
        V27Logic.limitedSampleRate(sourceRate, v27Options.sampleRateLimitHz)

    /** Per-channel digital gain (separate L/R volume + bit-perfect bypass). */
    fun channelGain(channel: Int): Double {
        if (bitPerfectDecision.bypassDigitalVolume) return 1.0
        val base = digitalGain()
        if (!v27Options.separateChannelVolume) return base
        val percent = if (channel == 0) v27Options.leftVolumePercent
        else v27Options.rightVolumePercent
        return base * (percent.coerceIn(0, 100) / 100.0)
    }

    /** Applies hardware volume from a 0..100 percent via curve + step quantization. */
    fun setHardwareVolumePercent(percent: Double) {
        val quantized = V27Logic.quantizeVolumePercent(percent, v27Options.volumeSteps)
        setHardwareVolumeDb(
            V27Logic.hardwareVolumeDbForPercent(quantized, v27Options.hardwareVolumeCurve),
        )
    }

    fun deviceKey(): String {
        val device = activeDevice ?: firstAudioDevice() ?: return ""
        return "${device.vendorId}:${device.productId}:${device.deviceName}"
    }

    /** Deck allowed to claim USB (service sets this to the active deck). */
    @Volatile
    var preferredDeckIndex: Int = 0

    @Volatile
    private var lastError: String = ""

    // Active session state
    private var connection: UsbDeviceConnection? = null
    private var claimedInterfaces: List<UsbInterface> = emptyList()
    private var activeDevice: UsbDevice? = null
    private var activeInfo: UsbAudioDescriptors.AudioDeviceInfo? = null
    private var nativeHandle: Long = 0L

    @Volatile
    var activeFormat: StreamFormat? = null
        private set

    private val sessionLock = Any()
    private val permissionReceiverRegistered = AtomicBoolean(false)
    private var permissionCallback: ((Boolean) -> Unit)? = null

    fun setExclusiveEnabled(enabled: Boolean) {
        exclusiveEnabled = enabled
        if (!enabled) closeStream()
    }

    fun setVolumeMode(mode: VolumeMode) {
        volumeMode = mode
        if (mode == VolumeMode.HARDWARE) {
            hardwareVolumeDb?.let { applyHardwareVolumeDb(it) }
        }
    }

    fun setDigitalVolumePercent(percent: Int) {
        digitalVolumePercent = percent.coerceIn(0, 100)
    }

    fun setPromptOnInsert(enabled: Boolean) {
        promptOnInsert = enabled
    }

    /** Digital gain applied in the sink conversion (1.0 unless DIGITAL). */
    fun digitalGain(): Double = when (volumeMode) {
        VolumeMode.DIGITAL -> digitalVolumePercent / 100.0
        else -> 1.0
    }

    fun listDevices(): List<DeviceSummary> {
        val manager = usbManager ?: return emptyList()
        return manager.deviceList.values.map { device ->
            val info = if (manager.hasPermission(device)) parseDevice(device) else null
            DeviceSummary(
                deviceId = device.deviceId,
                deviceName = device.deviceName,
                productName = runCatching { device.productName }.getOrNull().orEmpty(),
                manufacturerName = runCatching { device.manufacturerName }.getOrNull().orEmpty(),
                vendorId = device.vendorId,
                productId = device.productId,
                hasPermission = manager.hasPermission(device),
                isAudioClass = isAudioClassDevice(device),
                isUac2 = info?.isUac2 ?: false,
            )
        }.filter { it.isAudioClass }
    }

    fun firstAudioDevice(): UsbDevice? {
        val manager = usbManager ?: return null
        return manager.deviceList.values.firstOrNull { isAudioClassDevice(it) }
    }

    fun hasPermissionForFirstDevice(): Boolean {
        val manager = usbManager ?: return false
        val device = firstAudioDevice() ?: return false
        return manager.hasPermission(device)
    }

    /** Requests USB permission for the first audio device; callback on result. */
    fun requestPermission(callback: (Boolean) -> Unit) {
        val manager = usbManager
        val device = firstAudioDevice()
        if (manager == null || device == null) {
            callback(false)
            return
        }
        if (manager.hasPermission(device)) {
            callback(true)
            return
        }
        permissionCallback = callback
        registerPermissionReceiver()
        val intent = Intent(ACTION_USB_PERMISSION).setPackage(appContext.packageName)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else {
            0
        }
        val pendingIntent = PendingIntent.getBroadcast(appContext, 0, intent, flags)
        manager.requestPermission(device, pendingIntent)
    }

    private fun registerPermissionReceiver() {
        if (!permissionReceiverRegistered.compareAndSet(false, true)) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != ACTION_USB_PERMISSION) return
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                val callback = permissionCallback
                permissionCallback = null
                callback?.invoke(granted)
            }
        }
        val filter = IntentFilter(ACTION_USB_PERMISSION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            appContext.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            appContext.registerReceiver(receiver, filter)
        }
    }

    private fun isAudioClassDevice(device: UsbDevice): Boolean {
        if (device.deviceClass == UsbConstants.USB_CLASS_AUDIO) return true
        for (i in 0 until device.interfaceCount) {
            if (device.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_AUDIO) {
                return true
            }
        }
        return false
    }

    private fun parseDevice(device: UsbDevice): UsbAudioDescriptors.AudioDeviceInfo? {
        val manager = usbManager ?: return null
        if (!manager.hasPermission(device)) return null
        val conn = manager.openDevice(device) ?: return null
        return try {
            UsbAudioDescriptors.parse(conn.rawDescriptors)
        } finally {
            conn.close()
        }
    }

    /**
     * Whether exclusive output could carry [sampleRate]/[channels] right
     * now (enabled + device + permission + a fitting alt setting).
     * Cheap enough for sink configure; descriptor parse is cached per
     * device id.
     */
    fun canPlay(sampleRate: Int, channels: Int): Boolean {
        if (!exclusiveEnabled) return false
        val device = firstAudioDevice() ?: return false
        val manager = usbManager ?: return false
        if (!manager.hasPermission(device)) return false
        val info = cachedInfo(device) ?: return false
        return UsbAudioDescriptors.chooseAltSetting(
            info,
            effectiveSampleRate(sampleRate),
            channels,
            highSpeed = isHighSpeed(device),
        ) != null
    }

    private var cachedInfoDeviceId: Int = -1
    private var cachedInfo: UsbAudioDescriptors.AudioDeviceInfo? = null

    private fun cachedInfo(device: UsbDevice): UsbAudioDescriptors.AudioDeviceInfo? {
        if (cachedInfoDeviceId == device.deviceId && cachedInfo != null) return cachedInfo
        val parsed = parseDevice(device)
        cachedInfoDeviceId = device.deviceId
        cachedInfo = parsed
        return parsed
    }

    private fun isHighSpeed(device: UsbDevice): Boolean {
        // UsbDevice.getSpeed() is API 31+; older devices: infer from the
        // endpoint interval/max packet via alt settings (HS dongles expose
        // >1023-byte packets or 24-bit/192k alt settings). Default HS,
        // which matches virtually every USB-C DAC dongle.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // UsbDevice.getSpeed() / USB_SPEED_* are not in the compile SDK
            // stubs for this AGP; read via reflection (3=high,5=super,6=super+).
            return runCatching {
                val speed = device.javaClass.getMethod("getSpeed").invoke(device) as? Int ?: 3
                speed >= 3
            }.getOrDefault(true)
        }
        return true
    }

    /**
     * Opens the native stream for [sampleRate]/[channels]. Returns the
     * negotiated format, or null (with [Diagnostics.lastError] set) when
     * anything fails — the caller then falls back to system output.
     * Reuses the session when the format is unchanged.
     */
    fun openStream(requestedSampleRate: Int, channels: Int): StreamFormat? {
        val sampleRate = effectiveSampleRate(requestedSampleRate)
        synchronized(sessionLock) {
            activeFormat?.let { current ->
                if (current.sampleRate == sampleRate && current.channels == channels &&
                    nativeHandle != 0L
                ) {
                    return current
                }
            }
            closeStreamLocked()
            if (!exclusiveEnabled) {
                lastError = "USB 獨佔輸出未啟用"
                return null
            }
            if (!UsbAudioNative.ensureLoaded()) {
                lastError = "原生 USB 模組載入失敗：${UsbAudioNative.loadError}"
                return null
            }
            val manager = usbManager ?: run {
                lastError = "此裝置不支援 USB Host"
                return null
            }
            val device = firstAudioDevice() ?: run {
                lastError = "未偵測到 USB 音訊裝置"
                return null
            }
            if (!manager.hasPermission(device)) {
                lastError = "尚未取得 USB 裝置授權"
                return null
            }
            val conn = manager.openDevice(device) ?: run {
                lastError = "無法開啟 USB 裝置"
                return null
            }
            val info = UsbAudioDescriptors.parse(conn.rawDescriptors) ?: run {
                conn.close()
                lastError = "無法解析 USB 音訊描述符"
                return null
            }
            val highSpeed = isHighSpeed(device)
            val alt = UsbAudioDescriptors.chooseAltSetting(info, sampleRate, channels, highSpeed)
                ?: run {
                    conn.close()
                    lastError = "DAC 不支援 ${sampleRate}Hz / ${channels} 聲道"
                    return null
                }
            val outEndpoint = alt.outEndpoint ?: run {
                conn.close()
                lastError = "找不到等時輸出端點"
                return null
            }

            // Claim AudioControl + the streaming interface (force-detach
            // the kernel snd-usb-audio driver; system output loses the DAC
            // until we release, which is the point of exclusive mode).
            val toClaim = mutableListOf<UsbInterface>()
            for (i in 0 until device.interfaceCount) {
                val iface = device.getInterface(i)
                if (iface.interfaceClass != UsbConstants.USB_CLASS_AUDIO) continue
                val wanted = iface.id == info.audioControlInterface ||
                    (iface.id == alt.interfaceNumber &&
                        iface.alternateSetting == alt.alternateSetting) ||
                    (iface.id == alt.interfaceNumber && iface.alternateSetting == 0)
                if (wanted && toClaim.none { it.id == iface.id && it.alternateSetting == iface.alternateSetting }) {
                    toClaim.add(iface)
                }
            }
            val claimed = mutableListOf<UsbInterface>()
            for (iface in toClaim) {
                if (conn.claimInterface(iface, true)) {
                    claimed.add(iface)
                }
            }
            val streamingIface = claimed.firstOrNull {
                it.id == alt.interfaceNumber && it.alternateSetting == alt.alternateSetting
            }
            if (streamingIface == null) {
                claimed.forEach { runCatching { conn.releaseInterface(it) } }
                conn.close()
                lastError = "無法取得 USB 音訊介面（可能被其他程式占用）"
                return null
            }

            // Set sample rate before selecting the streaming alt setting.
            val rateOk = if (info.isUac2) {
                setUac2Clock(conn, info, sampleRate)
            } else {
                setUac1EndpointRate(conn, outEndpoint.address, sampleRate)
            }
            if (!rateOk) {
                // Some DACs only accept the clock after alt selection or
                // reject SET_CUR for their fixed rate; continue and let
                // the stream attempt prove it, but remember the warning.
                lastError = "取樣率設定未被 DAC 確認，嘗試直接串流"
            }
            if (!conn.setInterface(streamingIface)) {
                claimed.forEach { runCatching { conn.releaseInterface(it) } }
                conn.close()
                lastError = "無法切換 USB 介面替代設定"
                return null
            }
            if (info.isUac2) {
                // Re-assert clock after alt selection (several dongles
                // reset it on SET_INTERFACE).
                setUac2Clock(conn, info, sampleRate)
            }

            // Volume safety before any audio flows.
            connection = conn
            activeDevice = device
            activeInfo = info
            claimedInterfaces = claimed
            // Per-device initial volume memory (v2.7): restore the percent
            // last used with this DAC before any audio flows.
            val rememberedPercent = v27Options.deviceInitialVolume[deviceKey()]
            if (rememberedPercent != null) {
                when (volumeMode) {
                    VolumeMode.HARDWARE -> setHardwareVolumePercent(rememberedPercent.toDouble())
                    VolumeMode.DIGITAL -> digitalVolumePercent = rememberedPercent.coerceIn(0, 100)
                    VolumeMode.FIXED_0DB -> Unit
                }
            }
            when (volumeMode) {
                VolumeMode.HARDWARE -> {
                    val db = hardwareVolumeDb ?: DEFAULT_HARDWARE_VOLUME_DB
                    applyHardwareVolumeDb(db)
                }
                VolumeMode.FIXED_0DB -> applyHardwareVolumeDb(0.0)
                VolumeMode.DIGITAL -> Unit // digital gain starts conservative
            }

            val handle = UsbAudioNative.nativeOpen(
                fd = conn.fileDescriptor,
                outEndpoint = outEndpoint.address,
                // Feedback sync can be disabled by the user (v2.7).
                feedbackEndpoint = if (v27Options.feedbackEnabled) {
                    alt.feedbackEndpoint?.address ?: -1
                } else {
                    -1
                },
                maxPacket = outEndpoint.effectiveMaxPacketSize,
                feedbackMaxPacket = alt.feedbackEndpoint?.effectiveMaxPacketSize ?: 4,
                highSpeed = highSpeed,
                sampleRate = sampleRate,
                frameBytes = alt.frameBytes,
            )
            if (handle == 0L) {
                lastError = "原生 USB 串流啟動失敗"
                closeStreamLocked()
                return null
            }
            nativeHandle = handle
            val format = StreamFormat(
                sampleRate = sampleRate,
                channels = channels,
                // Force 16-bit output (v2.7) caps the DAC word length.
                bitResolution = if (v27Options.force16Bit) {
                    minOf(16, alt.bitResolution)
                } else {
                    alt.bitResolution
                },
                subslotBytes = alt.subslotBytes,
                altSetting = alt.alternateSetting,
                interfaceNumber = alt.interfaceNumber,
                feedbackEndpoint = alt.feedbackEndpoint?.address ?: -1,
                syncType = outEndpoint.syncType,
            )
            activeFormat = format
            if (rateOk) lastError = ""
            return format
        }
    }

    fun writePcm(data: ByteArray, offset: Int, length: Int): Int {
        val handle = nativeHandle
        if (handle == 0L) return 0
        return UsbAudioNative.nativeWrite(handle, data, offset, length)
    }

    fun setStreamPaused(paused: Boolean) {
        val handle = nativeHandle
        if (handle != 0L) UsbAudioNative.nativeSetPaused(handle, paused)
    }

    fun flushStream() {
        val handle = nativeHandle
        if (handle != 0L) UsbAudioNative.nativeFlush(handle)
    }

    /** [submitted, queued, underrun, errors, feedbackMilli, fatal] */
    fun streamStats(): LongArray {
        val handle = nativeHandle
        return if (handle != 0L) {
            UsbAudioNative.nativeStats(handle)
        } else {
            LongArray(6)
        }
    }

    fun isStreaming(): Boolean = nativeHandle != 0L

    fun closeStream() {
        synchronized(sessionLock) { closeStreamLocked() }
    }

    private fun closeStreamLocked() {
        val handle = nativeHandle
        nativeHandle = 0L
        activeFormat = null
        if (handle != 0L) {
            runCatching { UsbAudioNative.nativeClose(handle) }
        }
        val conn = connection
        connection = null
        if (conn != null) {
            // Return the streaming interface to alt 0 and release claims so
            // the kernel driver can take the DAC back for system output.
            claimedInterfaces.forEach { iface ->
                runCatching { conn.releaseInterface(iface) }
            }
            claimedInterfaces = emptyList()
            runCatching { conn.close() }
        }
        activeDevice = null
        activeInfo = null
    }

    // ---- Control transfers -------------------------------------------------

    private fun setUac2Clock(
        conn: UsbDeviceConnection,
        info: UsbAudioDescriptors.AudioDeviceInfo,
        sampleRate: Int,
    ): Boolean {
        if (info.clockSourceId == 0 || info.audioControlInterface < 0) return false
        val data = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(sampleRate).array()
        val sent = conn.controlTransfer(
            0x21, // host->device, class, interface
            0x01, // SET_CUR
            0x0100, // CS_SAMPLING_FREQ_CONTROL << 8
            (info.clockSourceId shl 8) or info.audioControlInterface,
            data,
            data.size,
            1000,
        )
        if (sent < 0) return false
        // Verify with GET_CUR when the device supports it.
        val readBack = ByteArray(4)
        val received = conn.controlTransfer(
            0xA1, // device->host, class, interface
            0x01, // CUR (direction carried by bmRequestType)
            0x0100,
            (info.clockSourceId shl 8) or info.audioControlInterface,
            readBack,
            readBack.size,
            1000,
        )
        if (received >= 4) {
            val actual = ByteBuffer.wrap(readBack).order(ByteOrder.LITTLE_ENDIAN).int
            return actual == sampleRate
        }
        return true // SET accepted; verification unsupported
    }

    private fun setUac1EndpointRate(
        conn: UsbDeviceConnection,
        endpointAddress: Int,
        sampleRate: Int,
    ): Boolean {
        val data = byteArrayOf(
            (sampleRate and 0xFF).toByte(),
            ((sampleRate shr 8) and 0xFF).toByte(),
            ((sampleRate shr 16) and 0xFF).toByte(),
        )
        val sent = conn.controlTransfer(
            0x22, // host->device, class, endpoint
            0x01, // SET_CUR
            0x0100, // SAMPLING_FREQ_CONTROL << 8
            endpointAddress,
            data,
            data.size,
            1000,
        )
        return sent >= 0
    }

    /**
     * Applies Feature Unit hardware volume (dB). Returns false when the
     * device/session does not expose it. Value encoding: signed 16-bit,
     * 1/256 dB steps.
     */
    fun applyHardwareVolumeDb(db: Double): Boolean {
        val conn = connection ?: return false
        val info = activeInfo ?: return false
        if (info.featureUnitId == 0 || !info.featureUnitHasVolume) return false
        val clamped = db.coerceIn(-60.0, 0.0)
        val raw = (clamped * 256.0).toInt()
        val data = byteArrayOf(
            (raw and 0xFF).toByte(),
            ((raw shr 8) and 0xFF).toByte(),
        )
        val sent = conn.controlTransfer(
            0x21,
            0x01, // SET_CUR
            0x0200, // CS_VOLUME_CONTROL << 8 | master channel 0
            (info.featureUnitId shl 8) or info.audioControlInterface,
            data,
            data.size,
            1000,
        )
        if (sent >= 0) {
            hardwareVolumeDb = clamped
            return true
        }
        return false
    }

    fun setHardwareVolumeDb(db: Double) {
        hardwareVolumeDb = db.coerceIn(-60.0, 0.0)
        if (volumeMode == VolumeMode.HARDWARE) {
            applyHardwareVolumeDb(hardwareVolumeDb!!)
        }
    }

    fun diagnostics(): Diagnostics {
        val device = firstAudioDevice()
        val manager = usbManager
        val stats = streamStats()
        val nativeError = if (nativeHandle != 0L) {
            runCatching { UsbAudioNative.nativeLastError(nativeHandle) }.getOrDefault("")
        } else {
            ""
        }
        return Diagnostics(
            enabled = exclusiveEnabled,
            deviceName = device?.deviceName.orEmpty(),
            productName = device?.let {
                runCatching { it.productName }.getOrNull().orEmpty()
            }.orEmpty(),
            isUac2 = activeInfo?.isUac2 ?: (device?.let { cachedInfo(it)?.isUac2 } ?: false),
            hasPermission = device != null && manager?.hasPermission(device) == true,
            streaming = isStreaming(),
            format = activeFormat,
            volumeMode = volumeMode.name.lowercase(),
            hardwareVolumeDb = hardwareVolumeDb,
            digitalVolumePercent = digitalVolumePercent,
            submittedFrames = stats.getOrElse(0) { 0L },
            queuedFrames = stats.getOrElse(1) { 0L },
            underrunFrames = stats.getOrElse(2) { 0L },
            errorCount = stats.getOrElse(3) { 0L },
            feedbackFramesPerPacket = stats.getOrElse(4) { 0L } / 1000.0,
            lastError = nativeError.ifBlank { lastError },
        )
    }

    companion object {
        private const val ACTION_USB_PERMISSION = "tw.zorely.miyin.USB_PERMISSION"
        private const val DEFAULT_HARDWARE_VOLUME_DB = -20.0
    }
}
