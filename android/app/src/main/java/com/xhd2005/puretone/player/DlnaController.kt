package com.xhd2005.puretone.player

import android.content.Context
import android.net.wifi.WifiManager
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.DatagramPacket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * DLNA renderer discovery + AVTransport control (v2.6).
 *
 * Discovery: SSDP M-SEARCH to 239.255.255.250:1900 for MediaRenderer,
 * then fetch each device description and keep those exposing an
 * AVTransport control URL. Control: SOAP POSTs built by [DlnaProtocol].
 * All methods block; call from a background thread. Nothing here runs
 * until the user explicitly opens the cast panel (local playback stays
 * zero-network by default).
 */
class DlnaController(private val appContext: Context) {

    data class Renderer(
        val id: String,
        val friendlyName: String,
        val manufacturer: String,
        val modelName: String,
        val descriptionUrl: String,
        val avTransportControlUrl: String,
    )

    data class MediaServer(
        val id: String,
        val friendlyName: String,
        val manufacturer: String,
        val modelName: String,
        val descriptionUrl: String,
        val contentDirectoryControlUrl: String,
    )

    data class CastState(
        val rendererId: String,
        val rendererName: String,
        val transportState: String,
        val positionMs: Long,
        val durationMs: Long,
        val uri: String,
    )

    @Volatile
    private var activeRenderer: Renderer? = null

    @Volatile
    private var activeUri: String = ""

    fun isCasting(): Boolean = activeRenderer != null

    /**
     * Discovers renderers for [timeoutMs]. Holds a Wi-Fi multicast lock
     * only for the duration of the search.
     */
    fun discover(timeoutMs: Long = 3500L): List<Renderer> {
        val locations = ssdpLocations(
            listOf(DlnaProtocol.MEDIA_RENDERER_TYPE, DlnaProtocol.AV_TRANSPORT_TYPE),
            timeoutMs,
        )
        val renderers = mutableListOf<Renderer>()
        for ((location, ssdp) in locations) {
            val xml = httpGet(location, timeoutMs = 4000) ?: continue
            val description = DlnaProtocol.parseDeviceDescription(xml, location) ?: continue
            val id = description.udn.ifBlank { ssdp.usn }.ifBlank { location }
            if (renderers.any { it.id == id }) continue
            renderers.add(
                Renderer(
                    id = id,
                    friendlyName = description.friendlyName,
                    manufacturer = description.manufacturer,
                    modelName = description.modelName,
                    descriptionUrl = location,
                    avTransportControlUrl = description.avTransportControlUrl,
                ),
            )
        }
        return renderers.sortedBy { it.friendlyName.lowercase() }
    }

    /** Discovers UPnP MediaServers (NAS) exposing ContentDirectory (v2.7). */
    fun discoverServers(timeoutMs: Long = 4000L): List<MediaServer> {
        val locations = ssdpLocations(
            listOf(DlnaProtocol.MEDIA_SERVER_TYPE, DlnaProtocol.CONTENT_DIRECTORY_TYPE),
            timeoutMs,
        )
        val servers = mutableListOf<MediaServer>()
        for ((location, ssdp) in locations) {
            val xml = httpGet(location, timeoutMs = 4000) ?: continue
            val description = DlnaProtocol.parseServerDescription(xml, location) ?: continue
            val id = description.udn.ifBlank { ssdp.usn }.ifBlank { location }
            if (servers.any { it.id == id }) continue
            servers.add(
                MediaServer(
                    id = id,
                    friendlyName = description.friendlyName,
                    manufacturer = description.manufacturer,
                    modelName = description.modelName,
                    descriptionUrl = location,
                    contentDirectoryControlUrl = description.contentDirectoryControlUrl,
                ),
            )
        }
        return servers.sortedBy { it.friendlyName.lowercase() }
    }

    private fun ssdpLocations(
        targets: List<String>,
        timeoutMs: Long,
    ): Map<String, DlnaProtocol.SsdpResponse> {
        val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = wifi?.createMulticastLock("miyin-dlna-discovery")?.apply {
            setReferenceCounted(false)
            runCatching { acquire() }
        }
        val locations = ConcurrentHashMap<String, DlnaProtocol.SsdpResponse>()
        try {
            val group = InetAddress.getByName("239.255.255.250")
            val socket = MulticastSocket()
            socket.soTimeout = 400
            socket.timeToLive = 2
            // Bind to a LAN interface when one exists so M-SEARCH leaves
            // via Wi-Fi/Ethernet instead of a VPN/tunnel interface.
            runCatching {
                val lanInterface = NetworkInterface.getNetworkInterfaces().toList()
                    .firstOrNull { iface ->
                        iface.isUp && !iface.isLoopback &&
                            iface.inetAddresses.toList().any { addr ->
                                !addr.isLoopbackAddress && addr.hostAddress?.contains('.') == true
                            }
                    }
                if (lanInterface != null) socket.networkInterface = lanInterface
            }
            for (target in targets) {
                val packet = DlnaProtocol.buildMSearch(target)
                socket.send(DatagramPacket(packet, packet.size, group, 1900))
            }
            val deadline = System.currentTimeMillis() + timeoutMs
            val buffer = ByteArray(8192)
            while (System.currentTimeMillis() < deadline) {
                val datagram = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(datagram)
                } catch (_: Exception) {
                    continue
                }
                val parsed = DlnaProtocol.parseSsdpResponse(datagram.data, datagram.length)
                    ?: continue
                locations[parsed.location] = parsed
            }
            socket.close()
        } catch (_: Exception) {
            // No network / multicast unavailable: return what we have.
        } finally {
            runCatching { lock?.release() }
        }

        val renderers = mutableListOf<Renderer>()
        for ((location, ssdp) in locations) {
            val xml = httpGet(location, timeoutMs = 4000) ?: continue
            val description = DlnaProtocol.parseDeviceDescription(xml, location) ?: continue
            val id = description.udn.ifBlank { ssdp.usn }.ifBlank { location }
            if (renderers.any { it.id == id }) continue
            renderers.add(
                Renderer(
                    id = id,
                    friendlyName = description.friendlyName,
                    manufacturer = description.manufacturer,
                    modelName = description.modelName,
                    descriptionUrl = location,
                    avTransportControlUrl = description.avTransportControlUrl,
                ),
            )
        }
        return renderers.sortedBy { it.friendlyName.lowercase() }
    }

    /**
     * Points [renderer] at [uri] and starts playback. Returns an error
     * message (Traditional Chinese, user-facing) or null on success.
     */
    fun cast(
        renderer: Renderer,
        uri: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        mimeType: String,
    ): String? {
        val didl = DlnaProtocol.buildDidlLite(uri, title, artist, album, durationMs, mimeType)
        val setResult = soap(renderer, "SetAVTransportURI", DlnaProtocol.soapSetAvTransportUri(uri, didl))
        if (setResult.error != null) return setResult.error
        // Some renderers need a beat between SetAVTransportURI and Play.
        Thread.sleep(250L)
        val playResult = soap(renderer, "Play", DlnaProtocol.soapPlay())
        if (playResult.error != null) return playResult.error
        activeRenderer = renderer
        activeUri = uri
        return null
    }

    fun play(): String? = activeRenderer?.let { soap(it, "Play", DlnaProtocol.soapPlay()).error }
        ?: "尚未連接投放裝置"

    fun pause(): String? = activeRenderer?.let { soap(it, "Pause", DlnaProtocol.soapPause()).error }
        ?: "尚未連接投放裝置"

    fun seek(positionMs: Long): String? =
        activeRenderer?.let { soap(it, "Seek", DlnaProtocol.soapSeek(positionMs)).error }
            ?: "尚未連接投放裝置"

    /** Stops casting and forgets the renderer. Safe to call anytime. */
    fun stop() {
        val renderer = activeRenderer
        activeRenderer = null
        activeUri = ""
        if (renderer != null) {
            runCatching { soap(renderer, "Stop", DlnaProtocol.soapStop()) }
        }
    }

    fun state(): CastState? {
        val renderer = activeRenderer ?: return null
        val transport = soap(renderer, "GetTransportInfo", DlnaProtocol.soapGetTransportInfo())
        val position = soap(renderer, "GetPositionInfo", DlnaProtocol.soapGetPositionInfo())
        val posInfo = position.body?.let { DlnaProtocol.parsePositionInfo(it) }
        return CastState(
            rendererId = renderer.id,
            rendererName = renderer.friendlyName,
            transportState = transport.body?.let { DlnaProtocol.parseTransportState(it) }.orEmpty(),
            positionMs = posInfo?.relativeTimeMs ?: -1L,
            durationMs = posInfo?.trackDurationMs ?: -1L,
            uri = posInfo?.trackUri?.ifBlank { activeUri } ?: activeUri,
        )
    }

    private data class SoapResult(val body: String?, val error: String?)

    private fun soap(renderer: Renderer, action: String, envelope: String): SoapResult {
        return try {
            val connection = (URL(renderer.avTransportControlUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"")
                setRequestProperty("SOAPACTION", DlnaProtocol.soapActionHeader(action))
            }
            connection.outputStream.use { it.write(envelope.toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.let { readFully(it) }.orEmpty()
            connection.disconnect()
            if (code in 200..299) {
                SoapResult(body, null)
            } else {
                val fault = DlnaProtocol.parseSoapFaultCode(body)
                val detail = if (fault > 0) "（UPnP 錯誤 $fault）" else ""
                SoapResult(body, "投放裝置拒絕了 $action$detail")
            }
        } catch (e: Exception) {
            SoapResult(null, "無法連接投放裝置：${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun httpGet(url: String, timeoutMs: Int): String? {
        return try {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                setRequestProperty("User-Agent", "MIYIN/2.6 UPnP")
            }
            if (connection.responseCode !in 200..299) {
                connection.disconnect()
                return null
            }
            val body = readFully(connection.inputStream)
            connection.disconnect()
            body
        } catch (_: Exception) {
            null
        }
    }

    private fun readFully(stream: java.io.InputStream): String {
        BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { reader ->
            val sb = StringBuilder()
            val buf = CharArray(8192)
            while (true) {
                val n = reader.read(buf)
                if (n <= 0) break
                sb.append(buf, 0, n)
                if (sb.length > 512 * 1024) break
            }
            return sb.toString()
        }
    }
}
