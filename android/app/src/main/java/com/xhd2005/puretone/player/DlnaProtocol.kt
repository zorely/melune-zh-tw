package com.xhd2005.puretone.player

/**
 * Minimal UPnP/DLNA AVTransport protocol helpers (v2.6), implemented from
 * the public UPnP Device Architecture / AVTransport service descriptions.
 * Pure string logic so SSDP/SOAP parsing is JVM unit-testable; networking
 * lives in [DlnaController].
 */
object DlnaProtocol {

    const val AV_TRANSPORT_TYPE = "urn:schemas-upnp-org:service:AVTransport:1"
    const val MEDIA_RENDERER_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1"
    const val CONTENT_DIRECTORY_TYPE = "urn:schemas-upnp-org:service:ContentDirectory:1"
    const val MEDIA_SERVER_TYPE = "urn:schemas-upnp-org:device:MediaServer:1"

    data class SsdpResponse(
        val location: String,
        val usn: String,
        val searchTarget: String,
        val server: String,
    )

    data class RendererDescription(
        val friendlyName: String,
        val manufacturer: String,
        val modelName: String,
        val udn: String,
        val avTransportControlUrl: String,
        val renderingControlUrl: String,
    )

    data class ServerDescription(
        val friendlyName: String,
        val manufacturer: String,
        val modelName: String,
        val udn: String,
        val contentDirectoryControlUrl: String,
    )

    data class PositionInfo(
        val trackDurationMs: Long,
        val relativeTimeMs: Long,
        val trackUri: String,
    )

    fun buildMSearch(searchTarget: String = MEDIA_RENDERER_TYPE, mxSeconds: Int = 2): ByteArray {
        val text = buildString {
            append("M-SEARCH * HTTP/1.1\r\n")
            append("HOST: 239.255.255.250:1900\r\n")
            append("MAN: \"ssdp:discover\"\r\n")
            append("MX: ${mxSeconds.coerceIn(1, 5)}\r\n")
            append("ST: $searchTarget\r\n")
            append("\r\n")
        }
        return text.toByteArray(Charsets.US_ASCII)
    }

    /** Parses an SSDP response datagram; null when it carries no LOCATION. */
    fun parseSsdpResponse(datagram: ByteArray, length: Int): SsdpResponse? {
        val text = String(datagram, 0, length.coerceIn(0, datagram.size), Charsets.UTF_8)
        val headers = mutableMapOf<String, String>()
        for (line in text.lineSequence().drop(1)) {
            val idx = line.indexOf(':')
            if (idx <= 0) continue
            val key = line.substring(0, idx).trim().uppercase()
            val value = line.substring(idx + 1).trim()
            if (key.isNotEmpty() && value.isNotEmpty()) headers[key] = value
        }
        val location = headers["LOCATION"] ?: return null
        if (!location.startsWith("http", ignoreCase = true)) return null
        return SsdpResponse(
            location = location,
            usn = headers["USN"].orEmpty(),
            searchTarget = headers["ST"].orEmpty(),
            server = headers["SERVER"].orEmpty(),
        )
    }

    /**
     * Parses a UPnP device description XML. Deliberately tolerant: tag
     * matching is case-insensitive and namespace prefixes are ignored,
     * because renderer firmware varies widely.
     */
    fun parseDeviceDescription(xml: String, baseUrl: String): RendererDescription? {
        val friendlyName = tagText(xml, "friendlyName") ?: return null
        var avTransportControl: String? = null
        var renderingControl: String? = null
        // Walk each <service> block and match by serviceType.
        val serviceBlocks = Regex(
            "<(?:\\w+:)?service\\b[^>]*>(.*?)</(?:\\w+:)?service>",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
        ).findAll(xml)
        for (block in serviceBlocks) {
            val body = block.groupValues[1]
            val type = tagText(body, "serviceType").orEmpty()
            val control = tagText(body, "controlURL").orEmpty()
            if (control.isBlank()) continue
            when {
                type.contains("AVTransport", ignoreCase = true) ->
                    avTransportControl = resolveUrl(baseUrl, control)
                type.contains("RenderingControl", ignoreCase = true) ->
                    renderingControl = resolveUrl(baseUrl, control)
            }
        }
        val controlUrl = avTransportControl ?: return null
        return RendererDescription(
            friendlyName = friendlyName,
            manufacturer = tagText(xml, "manufacturer").orEmpty(),
            modelName = tagText(xml, "modelName").orEmpty(),
            udn = tagText(xml, "UDN").orEmpty(),
            avTransportControlUrl = controlUrl,
            renderingControlUrl = renderingControl.orEmpty(),
        )
    }

    /** Parses a MediaServer description; null without ContentDirectory. */
    fun parseServerDescription(xml: String, baseUrl: String): ServerDescription? {
        val friendlyName = tagText(xml, "friendlyName") ?: return null
        var control: String? = null
        val serviceBlocks = Regex(
            "<(?:\\w+:)?service\\b[^>]*>(.*?)</(?:\\w+:)?service>",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
        ).findAll(xml)
        for (block in serviceBlocks) {
            val body = block.groupValues[1]
            val type = tagText(body, "serviceType").orEmpty()
            val controlUrl = tagText(body, "controlURL").orEmpty()
            if (controlUrl.isBlank()) continue
            if (type.contains("ContentDirectory", ignoreCase = true)) {
                control = resolveUrl(baseUrl, controlUrl)
            }
        }
        val controlUrl = control ?: return null
        return ServerDescription(
            friendlyName = friendlyName,
            manufacturer = tagText(xml, "manufacturer").orEmpty(),
            modelName = tagText(xml, "modelName").orEmpty(),
            udn = tagText(xml, "UDN").orEmpty(),
            contentDirectoryControlUrl = controlUrl,
        )
    }

    private fun tagText(xml: String, tag: String): String? {
        val match = Regex(
            "<(?:\\w+:)?$tag\\b[^>]*>(.*?)</(?:\\w+:)?$tag>",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
        ).find(xml) ?: return null
        return unescapeXml(match.groupValues[1].trim()).ifBlank { null }
    }

    /** Resolves a possibly-relative UPnP URL against the description URL. */
    fun resolveUrl(baseUrl: String, maybeRelative: String): String {
        val rel = maybeRelative.trim()
        if (rel.startsWith("http://", ignoreCase = true) ||
            rel.startsWith("https://", ignoreCase = true)
        ) {
            return rel
        }
        return runCatching {
            java.net.URL(java.net.URL(baseUrl), rel).toString()
        }.getOrDefault(rel)
    }

    fun escapeXml(raw: String): String = raw
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&apos;")

    fun unescapeXml(raw: String): String = raw
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")

    /** DIDL-Lite metadata for SetAVTransportURI. */
    fun buildDidlLite(
        uri: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        mimeType: String,
    ): String {
        val duration = if (durationMs > 0) formatUpnpTime(durationMs) else "0:00:00"
        val protocolInfo = "http-get:*:${mimeType.ifBlank { "audio/mpeg" }}:*"
        return buildString {
            append("<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" ")
            append("xmlns:dc=\"http://purl.org/dc/elements/1.1/\" ")
            append("xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\">")
            append("<item id=\"miyin-1\" parentID=\"0\" restricted=\"1\">")
            append("<dc:title>").append(escapeXml(title)).append("</dc:title>")
            if (artist.isNotBlank()) {
                append("<upnp:artist>").append(escapeXml(artist)).append("</upnp:artist>")
                append("<dc:creator>").append(escapeXml(artist)).append("</dc:creator>")
            }
            if (album.isNotBlank()) {
                append("<upnp:album>").append(escapeXml(album)).append("</upnp:album>")
            }
            append("<upnp:class>object.item.audioItem.musicTrack</upnp:class>")
            append("<res protocolInfo=\"").append(escapeXml(protocolInfo))
            append("\" duration=\"").append(duration).append("\">")
            append(escapeXml(uri))
            append("</res></item></DIDL-Lite>")
        }
    }

    private fun soapEnvelope(action: String, innerXml: String): String = buildString {
        append("<?xml version=\"1.0\" encoding=\"utf-8\"?>")
        append("<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" ")
        append("s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">")
        append("<s:Body>")
        append("<u:").append(action).append(" xmlns:u=\"").append(AV_TRANSPORT_TYPE).append("\">")
        append(innerXml)
        append("</u:").append(action).append(">")
        append("</s:Body></s:Envelope>")
    }

    fun soapSetAvTransportUri(uri: String, metadataDidl: String): String = soapEnvelope(
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID>" +
            "<CurrentURI>${escapeXml(uri)}</CurrentURI>" +
            "<CurrentURIMetaData>${escapeXml(metadataDidl)}</CurrentURIMetaData>",
    )

    fun soapPlay(): String = soapEnvelope(
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>",
    )

    fun soapPause(): String = soapEnvelope("Pause", "<InstanceID>0</InstanceID>")

    fun soapStop(): String = soapEnvelope("Stop", "<InstanceID>0</InstanceID>")

    fun soapSeek(positionMs: Long): String = soapEnvelope(
        "Seek",
        "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit>" +
            "<Target>${formatUpnpTime(positionMs)}</Target>",
    )

    fun soapGetPositionInfo(): String =
        soapEnvelope("GetPositionInfo", "<InstanceID>0</InstanceID>")

    fun soapGetTransportInfo(): String =
        soapEnvelope("GetTransportInfo", "<InstanceID>0</InstanceID>")

    fun soapActionHeader(action: String): String = "\"$AV_TRANSPORT_TYPE#$action\""

    fun parsePositionInfo(soapXml: String): PositionInfo? {
        val rel = tagText(soapXml, "RelTime") ?: return null
        return PositionInfo(
            trackDurationMs = parseUpnpTime(tagText(soapXml, "TrackDuration").orEmpty()),
            relativeTimeMs = parseUpnpTime(rel),
            trackUri = tagText(soapXml, "TrackURI").orEmpty(),
        )
    }

    /** CurrentTransportState: PLAYING / PAUSED_PLAYBACK / STOPPED / ... */
    fun parseTransportState(soapXml: String): String =
        tagText(soapXml, "CurrentTransportState").orEmpty()

    /** UPnP fault errorCode (e.g. 701 transition not available), or -1. */
    fun parseSoapFaultCode(soapXml: String): Int =
        tagText(soapXml, "errorCode")?.toIntOrNull() ?: -1

    /** Milliseconds -> "H:MM:SS" (UPnP REL_TIME format). */
    fun formatUpnpTime(ms: Long): String {
        val totalSeconds = (ms.coerceAtLeast(0L) / 1000L)
        val h = totalSeconds / 3600
        val m = (totalSeconds % 3600) / 60
        val s = totalSeconds % 60
        return "%d:%02d:%02d".format(h, m, s)
    }

    /** "H:MM:SS(.fff)" -> milliseconds; -1 when unparsable. */
    fun parseUpnpTime(raw: String): Long {
        val clean = raw.trim()
        if (clean.isEmpty() || clean.equals("NOT_IMPLEMENTED", ignoreCase = true)) return -1L
        val parts = clean.split(":")
        if (parts.size != 3) return -1L
        val h = parts[0].toLongOrNull() ?: return -1L
        val m = parts[1].toLongOrNull() ?: return -1L
        val secParts = parts[2].split(".")
        val s = secParts[0].toLongOrNull() ?: return -1L
        val fracMs = if (secParts.size > 1) {
            (secParts[1].padEnd(3, '0').take(3)).toLongOrNull() ?: 0L
        } else {
            0L
        }
        return ((h * 3600 + m * 60 + s) * 1000L) + fracMs
    }

    /** Best-effort audio MIME type from a file name / URL path. */
    fun mimeTypeForName(name: String): String {
        val ext = name.substringBefore('?').substringAfterLast('.', "").lowercase()
        return when (ext) {
            "mp3" -> "audio/mpeg"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "m4a", "mp4", "aac" -> "audio/mp4"
            "ogg", "opus" -> "audio/ogg"
            "wma" -> "audio/x-ms-wma"
            "aiff", "aif" -> "audio/aiff"
            "ape" -> "audio/x-ape"
            "wv" -> "audio/x-wavpack"
            "dsf", "dff" -> "audio/x-dsd"
            else -> "audio/mpeg"
        }
    }
}
