package com.xhd2005.puretone.player.usb

/**
 * USB Audio Class descriptor parser (UAC1 + UAC2), pure Kotlin over the
 * raw descriptor bytes from UsbDeviceConnection.getRawDescriptors().
 * JVM unit-testable with synthetic descriptors.
 *
 * Only what playback needs: AudioControl interface (clock source, feature
 * unit for hardware volume), AudioStreaming alt settings with their
 * isochronous OUT endpoint, format (channels / subslot / bit resolution /
 * discrete sample rates for UAC1), and the explicit feedback IN endpoint
 * when present.
 */
object UsbAudioDescriptors {

    data class EndpointInfo(
        val address: Int,
        val maxPacketSize: Int,
        /** Extra transactions per microframe (HS), from wMaxPacketSize bits 12:11. */
        val transactionsPerMicroframe: Int,
        val interval: Int,
        /** bmAttributes sync type: 0 none, 1 async, 2 adaptive, 3 sync. */
        val syncType: Int,
        /** bmAttributes usage type: 0 data, 1 feedback, 2 implicit feedback. */
        val usageType: Int,
        val isIn: Boolean,
    ) {
        val effectiveMaxPacketSize: Int
            get() = maxPacketSize * (transactionsPerMicroframe + 1)
    }

    data class AltSetting(
        val interfaceNumber: Int,
        val alternateSetting: Int,
        val channels: Int,
        val subslotBytes: Int,
        val bitResolution: Int,
        /** Discrete rates for UAC1; empty for UAC2 (clock ranges instead). */
        val sampleRates: List<Int>,
        val outEndpoint: EndpointInfo?,
        val feedbackEndpoint: EndpointInfo?,
        /** UAC2 terminal link / UAC1 terminal link of the AS interface. */
        val terminalLink: Int,
    ) {
        val frameBytes: Int get() = channels * subslotBytes
    }

    data class AudioDeviceInfo(
        val isUac2: Boolean,
        val audioControlInterface: Int,
        val clockSourceId: Int,
        val featureUnitId: Int,
        /** Feature unit has a master-channel volume control. */
        val featureUnitHasVolume: Boolean,
        val featureUnitHasMute: Boolean,
        val altSettings: List<AltSetting>,
    ) {
        /** Alt settings that can actually stream PCM out. */
        val playableAltSettings: List<AltSetting>
            get() = altSettings.filter {
                it.outEndpoint != null && it.channels > 0 && it.subslotBytes > 0 &&
                    it.alternateSetting > 0
            }
    }

    private const val DESC_INTERFACE = 0x04
    private const val DESC_ENDPOINT = 0x05
    private const val DESC_CS_INTERFACE = 0x24
    private const val DESC_CS_ENDPOINT = 0x25

    private const val CLASS_AUDIO = 0x01
    private const val SUBCLASS_AUDIO_CONTROL = 0x01
    private const val SUBCLASS_AUDIO_STREAMING = 0x02
    private const val PROTOCOL_UAC2 = 0x20

    // UAC2 AC descriptor subtypes
    private const val UAC2_AC_HEADER = 0x01
    private const val UAC2_AC_CLOCK_SOURCE = 0x0A
    private const val UAC2_AC_FEATURE_UNIT = 0x06
    // UAC1 AC descriptor subtypes
    private const val UAC1_AC_FEATURE_UNIT = 0x06
    // AS descriptor subtypes (both versions)
    private const val AS_GENERAL = 0x01
    private const val AS_FORMAT_TYPE = 0x02

    private class InterfaceContext(
        val number: Int,
        val alternateSetting: Int,
        val interfaceClass: Int,
        val interfaceSubclass: Int,
        val protocol: Int,
    ) {
        var channels: Int = 0
        var subslotBytes: Int = 0
        var bitResolution: Int = 0
        var sampleRates: List<Int> = emptyList()
        var terminalLink: Int = 0
        var outEndpoint: EndpointInfo? = null
        var feedbackEndpoint: EndpointInfo? = null
        var pendingEndpoint: EndpointInfo? = null
    }

    fun parse(raw: ByteArray): AudioDeviceInfo? {
        if (raw.size < 18) return null
        var isUac2 = false
        var audioControlInterface = -1
        var clockSourceId = 0
        var featureUnitId = 0
        var featureHasVolume = false
        var featureHasMute = false
        val interfaces = mutableListOf<InterfaceContext>()
        var current: InterfaceContext? = null

        var offset = 0
        while (offset + 2 <= raw.size) {
            val length = raw[offset].toInt() and 0xFF
            val type = raw[offset + 1].toInt() and 0xFF
            if (length < 2 || offset + length > raw.size) break
            val d = raw.copyOfRange(offset, offset + length)
            when (type) {
                DESC_INTERFACE -> {
                    if (length >= 9) {
                        current = InterfaceContext(
                            number = d[2].toInt() and 0xFF,
                            alternateSetting = d[3].toInt() and 0xFF,
                            interfaceClass = d[5].toInt() and 0xFF,
                            interfaceSubclass = d[6].toInt() and 0xFF,
                            protocol = d[7].toInt() and 0xFF,
                        ).also { interfaces.add(it) }
                        if (current.interfaceClass == CLASS_AUDIO) {
                            if (current.protocol == PROTOCOL_UAC2) isUac2 = true
                            if (current.interfaceSubclass == SUBCLASS_AUDIO_CONTROL &&
                                audioControlInterface < 0
                            ) {
                                audioControlInterface = current.number
                            }
                        }
                    }
                }
                DESC_CS_INTERFACE -> {
                    val ctx = current
                    if (ctx != null && length >= 3) {
                        val subtype = d[2].toInt() and 0xFF
                        when {
                            ctx.interfaceSubclass == SUBCLASS_AUDIO_CONTROL &&
                                subtype == UAC2_AC_CLOCK_SOURCE && length >= 8 -> {
                                // bClockID at offset 3 (UAC2 only)
                                if (clockSourceId == 0) clockSourceId = d[3].toInt() and 0xFF
                            }
                            ctx.interfaceSubclass == SUBCLASS_AUDIO_CONTROL &&
                                subtype == UAC2_AC_FEATURE_UNIT && length >= 6 -> {
                                // UAC1 and UAC2 share subtype 0x06 but differ
                                // in layout; disambiguate by protocol.
                                if (ctx.protocol == PROTOCOL_UAC2) {
                                    // UAC2: bUnitID(3) bSourceID(4) bmaControls(5..) 4 bytes each
                                    if (featureUnitId == 0) {
                                        featureUnitId = d[3].toInt() and 0xFF
                                        val masterControls = readLe32(d, 5)
                                        featureHasMute = (masterControls and 0x3L) != 0L
                                        featureHasVolume = ((masterControls shr 2) and 0x3L) != 0L
                                    }
                                } else {
                                    // UAC1: bUnitID(3) bSourceID(4) bControlSize(5) bmaControls(6..)
                                    if (featureUnitId == 0) {
                                        featureUnitId = d[3].toInt() and 0xFF
                                        val controlSize = d[5].toInt() and 0xFF
                                        if (controlSize >= 1 && length > 6) {
                                            val master = d[6].toInt() and 0xFF
                                            featureHasMute = (master and 0x01) != 0
                                            featureHasVolume = (master and 0x02) != 0
                                        }
                                    }
                                }
                            }
                            ctx.interfaceSubclass == SUBCLASS_AUDIO_STREAMING &&
                                subtype == AS_GENERAL -> {
                                if (ctx.protocol == PROTOCOL_UAC2) {
                                    // UAC2 AS_GENERAL: bTerminalLink(3) bmControls(4)
                                    // bFormatType(5) bmFormats(6..9) bNrChannels(10)
                                    if (length >= 11) {
                                        ctx.terminalLink = d[3].toInt() and 0xFF
                                        ctx.channels = d[10].toInt() and 0xFF
                                    }
                                } else {
                                    // UAC1 AS_GENERAL: bTerminalLink(3) bDelay(4..5) wFormatTag(6..7)
                                    if (length >= 8) {
                                        ctx.terminalLink = d[3].toInt() and 0xFF
                                    }
                                }
                            }
                            ctx.interfaceSubclass == SUBCLASS_AUDIO_STREAMING &&
                                subtype == AS_FORMAT_TYPE && length >= 4 -> {
                                val formatType = d[3].toInt() and 0xFF
                                if (formatType == 0x01) { // FORMAT_TYPE_I (PCM)
                                    if (ctx.protocol == PROTOCOL_UAC2) {
                                        // bSubslotSize(4) bBitResolution(5)
                                        if (length >= 6) {
                                            ctx.subslotBytes = d[4].toInt() and 0xFF
                                            ctx.bitResolution = d[5].toInt() and 0xFF
                                        }
                                    } else {
                                        // bNrChannels(4) bSubframeSize(5) bBitResolution(6)
                                        // bSamFreqType(7) then 3-byte rates / range
                                        if (length >= 8) {
                                            ctx.channels = d[4].toInt() and 0xFF
                                            ctx.subslotBytes = d[5].toInt() and 0xFF
                                            ctx.bitResolution = d[6].toInt() and 0xFF
                                            val freqType = d[7].toInt() and 0xFF
                                            ctx.sampleRates = if (freqType == 0) {
                                                // Continuous range: min/max as two 3-byte values;
                                                // expand to common rates inside the range.
                                                if (length >= 14) {
                                                    val min = readLe24(d, 8)
                                                    val max = readLe24(d, 11)
                                                    COMMON_RATES.filter { it in min..max }
                                                } else {
                                                    emptyList()
                                                }
                                            } else {
                                                (0 until freqType).mapNotNull { i ->
                                                    val at = 8 + i * 3
                                                    if (at + 3 <= length) readLe24(d, at) else null
                                                }.filter { it > 0 }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                DESC_ENDPOINT -> {
                    val ctx = current
                    if (ctx != null && length >= 7) {
                        val address = d[2].toInt() and 0xFF
                        val attributes = d[3].toInt() and 0xFF
                        val transferType = attributes and 0x03
                        if (transferType == 0x01) { // isochronous
                            val maxPacketRaw = (d[4].toInt() and 0xFF) or
                                ((d[5].toInt() and 0xFF) shl 8)
                            val endpoint = EndpointInfo(
                                address = address,
                                maxPacketSize = maxPacketRaw and 0x07FF,
                                transactionsPerMicroframe = (maxPacketRaw shr 11) and 0x03,
                                interval = d[6].toInt() and 0xFF,
                                syncType = (attributes shr 2) and 0x03,
                                usageType = (attributes shr 4) and 0x03,
                                isIn = (address and 0x80) != 0,
                            )
                            ctx.pendingEndpoint = endpoint
                            when {
                                !endpoint.isIn -> ctx.outEndpoint = endpoint
                                endpoint.usageType == 1 -> ctx.feedbackEndpoint = endpoint
                                // Implicit-feedback / data IN endpoints are not
                                // used for playback; remember as feedback only
                                // when nothing else exists and sync is async.
                                ctx.feedbackEndpoint == null &&
                                    ctx.outEndpoint?.syncType == 1 ->
                                    ctx.feedbackEndpoint = endpoint
                            }
                        }
                    }
                }
                DESC_CS_ENDPOINT -> {
                    // UAC1 endpoint-specific: bmAttributes(3) bit0 = sampling
                    // frequency control; nothing else needed for playback.
                }
            }
            offset += length
        }

        val altSettings = interfaces
            .filter {
                it.interfaceClass == CLASS_AUDIO &&
                    it.interfaceSubclass == SUBCLASS_AUDIO_STREAMING
            }
            .map { ctx ->
                AltSetting(
                    interfaceNumber = ctx.number,
                    alternateSetting = ctx.alternateSetting,
                    channels = ctx.channels,
                    subslotBytes = ctx.subslotBytes,
                    bitResolution = ctx.bitResolution,
                    sampleRates = ctx.sampleRates,
                    outEndpoint = ctx.outEndpoint,
                    feedbackEndpoint = ctx.feedbackEndpoint,
                    terminalLink = ctx.terminalLink,
                )
            }
        if (altSettings.none { it.outEndpoint != null }) return null
        return AudioDeviceInfo(
            isUac2 = isUac2,
            audioControlInterface = audioControlInterface,
            clockSourceId = clockSourceId,
            featureUnitId = featureUnitId,
            featureUnitHasVolume = featureHasVolume,
            featureUnitHasMute = featureHasMute,
            altSettings = altSettings,
        )
    }

    private fun readLe24(d: ByteArray, offset: Int): Int =
        (d[offset].toInt() and 0xFF) or
            ((d[offset + 1].toInt() and 0xFF) shl 8) or
            ((d[offset + 2].toInt() and 0xFF) shl 16)

    private fun readLe32(d: ByteArray, offset: Int): Long {
        if (offset + 4 > d.size) return 0L
        var value = 0L
        for (i in 0 until 4) {
            value = value or ((d[offset + i].toLong() and 0xFF) shl (8 * i))
        }
        return value
    }

    val COMMON_RATES = listOf(
        8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000,
        88200, 96000, 176400, 192000, 352800, 384000, 705600, 768000,
    )

    /**
     * Picks the alt setting for [sampleRate]/[channels]: exact channel
     * match first, then highest bit resolution that fits the endpoint
     * bandwidth at this rate. Returns null when nothing can carry it.
     */
    fun chooseAltSetting(
        info: AudioDeviceInfo,
        sampleRate: Int,
        channels: Int,
        highSpeed: Boolean,
    ): AltSetting? {
        val packetsPerSecond = if (highSpeed) 8000.0 else 1000.0
        val candidates = info.playableAltSettings.filter { alt ->
            alt.channels == channels &&
                (info.isUac2 || alt.sampleRates.isEmpty() || sampleRate in alt.sampleRates)
        }
        return candidates
            .filter { alt ->
                val bytesPerSecond = sampleRate.toDouble() * alt.frameBytes
                val capacity = (alt.outEndpoint?.effectiveMaxPacketSize ?: 0) * packetsPerSecond
                bytesPerSecond <= capacity
            }
            .maxWithOrNull(
                compareBy<AltSetting> { it.bitResolution }
                    .thenBy { it.subslotBytes },
            )
    }
}
