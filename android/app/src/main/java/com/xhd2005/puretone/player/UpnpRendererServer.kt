package com.xhd2005.puretone.player

import android.content.Context
import android.net.Uri
import android.net.wifi.WifiManager
import java.io.BufferedReader
import java.io.File
import java.io.FileInputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.InetAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * UPnP MediaRenderer（手機被投）+ MediaServer 分享（v2.8）。
 *
 * - Renderer：AVTransport + RenderingControl + ConnectionManager，
 *   其他裝置可 SetAVTransportURI 並控制播放/音量。
 * - Server：ContentDirectory Browse/Search 暴露使用者開啟分享的
 *   本地曲庫，串流走 token 路由（不可猜測、停服務即失效）。
 * - SSDP：M-SEARCH 回應 + NOTIFY alive/byebye，僅在服務開啟時宣告。
 *
 * 獨立實作，僅參考 UPnP AV 公開規格行為。
 */
class UpnpRendererServer(
    private val appContext: Context,
    private val callbacks: Callbacks,
) {
    interface Callbacks {
        fun onSetUri(uri: String, title: String, artist: String, album: String)
        fun onPlay()
        fun onPause()
        fun onStop()
        fun onSeek(positionMs: Long)
        fun onSetVolumePercent(percent: Int)
        fun queryState(): RendererState
    }

    data class RendererState(
        val transportState: String, // PLAYING | PAUSED_PLAYBACK | STOPPED | TRANSITIONING
        val positionMs: Long,
        val durationMs: Long,
        val uri: String,
        val title: String,
        val artist: String,
        val album: String,
        val volumePercent: Int,
    )

    data class LibraryTrack(
        val title: String,
        val artist: String,
        val album: String,
        val path: String,
        val durationSec: Long,
    )

    data class ServerInfo(
        val running: Boolean,
        val serviceName: String,
        val rendererUrl: String,
        val serverUrl: String,
        val libraryTrackCount: Int,
    )

    private val running = AtomicBoolean(false)
    private val workerExecutor = Executors.newCachedThreadPool()
    private val random = SecureRandom()

    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var ssdpSocket: MulticastSocket? = null
    @Volatile private var listenPort: Int = 0
    @Volatile private var serviceName: String = "迷音 MIYIN"
    @Volatile private var shareLibrary: Boolean = false
    @Volatile private var library: List<LibraryTrack> = emptyList()
    private val libraryTokens = ConcurrentHashMap<String, LibraryTrack>()
    @Volatile private var nextUri: String = ""
    @Volatile private var muted: Boolean = false
    private var multicastLock: WifiManager.MulticastLock? = null

    private val rendererUdn: String = stableUdn("renderer")
    private val serverUdn: String = stableUdn("server")

    private fun stableUdn(kind: String): String {
        val prefs = appContext.getSharedPreferences("miyin_upnp", Context.MODE_PRIVATE)
        val key = "udn_$kind"
        val saved = prefs.getString(key, null)
        if (!saved.isNullOrBlank()) return saved
        val fresh = "uuid:${UUID.randomUUID()}"
        prefs.edit().putString(key, fresh).apply()
        return fresh
    }

    fun isRunning(): Boolean = running.get()

    fun info(): ServerInfo {
        val ip = ProcessedAudioStreamServer.detectLanIpv4().orEmpty()
        val base = if (ip.isNotBlank() && listenPort > 0) "http://$ip:$listenPort" else ""
        return ServerInfo(
            running = running.get(),
            serviceName = serviceName,
            rendererUrl = if (base.isNotBlank()) "$base/renderer/description.xml" else "",
            serverUrl = if (base.isNotBlank() && shareLibrary) "$base/server/description.xml" else "",
            libraryTrackCount = if (shareLibrary) library.size else 0,
        )
    }

    fun start(
        name: String,
        share: Boolean,
        tracks: List<LibraryTrack>,
    ): ServerInfo {
        serviceName = name.trim().ifBlank { "迷音 MIYIN" }.take(64)
        shareLibrary = share
        library = if (share) tracks.take(MAX_LIBRARY_TRACKS) else emptyList()
        libraryTokens.clear()
        for (track in library) {
            libraryTokens[randomHex(16)] = track
        }
        if (running.get()) {
            sendNotify(alive = true)
            return info()
        }
        val socket = try {
            ServerSocket(0).apply { reuseAddress = true }
        } catch (_: Exception) {
            return info()
        }
        serverSocket = socket
        listenPort = socket.localPort
        running.set(true)
        workerExecutor.execute { acceptLoop(socket) }
        startSsdp()
        sendNotify(alive = true)
        return info()
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        sendNotify(alive = false)
        runCatching { ssdpSocket?.close() }
        ssdpSocket = null
        runCatching { serverSocket?.close() }
        serverSocket = null
        listenPort = 0
        libraryTokens.clear()
        runCatching { multicastLock?.release() }
        multicastLock = null
    }

    // ---- SSDP ----

    private fun startSsdp() {
        val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        multicastLock = wifi?.createMulticastLock("miyin-upnp-renderer")?.apply {
            setReferenceCounted(false)
            runCatching { acquire() }
        }
        workerExecutor.execute {
            try {
                val group = InetAddress.getByName(SSDP_ADDRESS)
                val socket = MulticastSocket(SSDP_PORT)
                socket.reuseAddress = true
                socket.timeToLive = 2
                runCatching {
                    val lanInterface = NetworkInterface.getNetworkInterfaces().toList()
                        .firstOrNull { iface ->
                            iface.isUp && !iface.isLoopback &&
                                iface.inetAddresses.toList().any { addr ->
                                    !addr.isLoopbackAddress &&
                                        addr.hostAddress?.contains('.') == true
                                }
                        }
                    if (lanInterface != null) {
                        socket.networkInterface = lanInterface
                        socket.joinGroup(java.net.InetSocketAddress(group, SSDP_PORT), lanInterface)
                    } else {
                        @Suppress("DEPRECATION")
                        socket.joinGroup(group)
                    }
                }
                ssdpSocket = socket
                val buffer = ByteArray(8192)
                while (running.get() && !socket.isClosed) {
                    val packet = DatagramPacket(buffer, buffer.size)
                    try {
                        socket.receive(packet)
                    } catch (_: Exception) {
                        break
                    }
                    val text = String(packet.data, 0, packet.length, Charsets.US_ASCII)
                    if (!text.startsWith("M-SEARCH", ignoreCase = true)) continue
                    val st = Regex("""(?im)^ST:\s*(.+)$""").find(text)
                        ?.groupValues?.get(1)?.trim().orEmpty()
                    respondToSearch(socket, packet.address, packet.port, st)
                }
            } catch (_: Exception) {
                // SSDP 不可用（無 Wi-Fi 等）：HTTP 服務仍可被手動位址存取。
            }
        }
    }

    private data class SsdpTarget(val nt: String, val usn: String, val locationPath: String)

    private fun ssdpTargets(): List<SsdpTarget> {
        val targets = mutableListOf(
            SsdpTarget("upnp:rootdevice", "$rendererUdn::upnp:rootdevice", "/renderer/description.xml"),
            SsdpTarget(rendererUdn, rendererUdn, "/renderer/description.xml"),
            SsdpTarget(MEDIA_RENDERER_TYPE, "$rendererUdn::$MEDIA_RENDERER_TYPE", "/renderer/description.xml"),
            SsdpTarget(AV_TRANSPORT_TYPE, "$rendererUdn::$AV_TRANSPORT_TYPE", "/renderer/description.xml"),
            SsdpTarget(RENDERING_CONTROL_TYPE, "$rendererUdn::$RENDERING_CONTROL_TYPE", "/renderer/description.xml"),
            SsdpTarget(CONNECTION_MANAGER_TYPE, "$rendererUdn::$CONNECTION_MANAGER_TYPE", "/renderer/description.xml"),
        )
        if (shareLibrary) {
            targets += listOf(
                SsdpTarget("upnp:rootdevice", "$serverUdn::upnp:rootdevice", "/server/description.xml"),
                SsdpTarget(serverUdn, serverUdn, "/server/description.xml"),
                SsdpTarget(MEDIA_SERVER_TYPE, "$serverUdn::$MEDIA_SERVER_TYPE", "/server/description.xml"),
                SsdpTarget(CONTENT_DIRECTORY_TYPE, "$serverUdn::$CONTENT_DIRECTORY_TYPE", "/server/description.xml"),
                SsdpTarget(CONNECTION_MANAGER_TYPE, "$serverUdn::$CONNECTION_MANAGER_TYPE", "/server/description.xml"),
            )
        }
        return targets
    }

    private fun respondToSearch(
        socket: MulticastSocket,
        address: InetAddress,
        port: Int,
        st: String,
    ) {
        val ip = ProcessedAudioStreamServer.detectLanIpv4() ?: return
        for (target in ssdpTargets()) {
            if (st != "ssdp:all" && st != target.nt) continue
            val response = buildString {
                append("HTTP/1.1 200 OK\r\n")
                append("CACHE-CONTROL: max-age=1800\r\n")
                append("EXT:\r\n")
                append("LOCATION: http://$ip:$listenPort${target.locationPath}\r\n")
                append("SERVER: Android UPnP/1.0 MIYIN/2.8\r\n")
                append("ST: ${target.nt}\r\n")
                append("USN: ${target.usn}\r\n")
                append("\r\n")
            }
            val bytes = response.toByteArray(Charsets.US_ASCII)
            runCatching {
                socket.send(DatagramPacket(bytes, bytes.size, address, port))
            }
        }
    }

    private fun sendNotify(alive: Boolean) {
        val ip = ProcessedAudioStreamServer.detectLanIpv4() ?: return
        workerExecutor.execute {
            try {
                val group = InetAddress.getByName(SSDP_ADDRESS)
                val socket = MulticastSocket()
                socket.timeToLive = 2
                for (target in ssdpTargets()) {
                    val message = buildString {
                        append("NOTIFY * HTTP/1.1\r\n")
                        append("HOST: $SSDP_ADDRESS:$SSDP_PORT\r\n")
                        if (alive) {
                            append("CACHE-CONTROL: max-age=1800\r\n")
                            append("LOCATION: http://$ip:$listenPort${target.locationPath}\r\n")
                        }
                        append("NT: ${target.nt}\r\n")
                        append("NTS: ${if (alive) "ssdp:alive" else "ssdp:byebye"}\r\n")
                        append("SERVER: Android UPnP/1.0 MIYIN/2.8\r\n")
                        append("USN: ${target.usn}\r\n")
                        append("\r\n")
                    }
                    val bytes = message.toByteArray(Charsets.US_ASCII)
                    runCatching {
                        socket.send(DatagramPacket(bytes, bytes.size, group, SSDP_PORT))
                    }
                }
                socket.close()
            } catch (_: Exception) {
                // 宣告失敗不影響 HTTP 服務本身
            }
        }
    }

    // ---- HTTP ----

    private fun acceptLoop(socket: ServerSocket) {
        while (running.get() && !socket.isClosed) {
            val client = try {
                socket.accept()
            } catch (_: Exception) {
                break
            }
            workerExecutor.execute { handleClient(client) }
        }
    }

    private fun handleClient(client: Socket) {
        try {
            client.soTimeout = 15000
            val input = client.getInputStream()
            val reader = BufferedReader(InputStreamReader(input, Charsets.UTF_8))
            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(' ')
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val path = parts[1].substringBefore('?')
            var contentLength = 0
            var soapAction = ""
            var rangeHeader = ""
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val lower = line.lowercase()
                when {
                    lower.startsWith("content-length:") ->
                        contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                    lower.startsWith("soapaction:") ->
                        soapAction = line.substringAfter(':').trim().trim('"')
                    lower.startsWith("range:") ->
                        rangeHeader = line.substringAfter(':').trim()
                }
            }
            var body = ""
            if (contentLength > 0) {
                val chars = CharArray(contentLength.coerceAtMost(1024 * 1024))
                var read = 0
                while (read < chars.size) {
                    val n = reader.read(chars, read, chars.size - read)
                    if (n <= 0) break
                    read += n
                }
                body = String(chars, 0, read)
            }
            val out = client.getOutputStream()
            route(method, path, body, soapAction, rangeHeader, out)
            out.flush()
        } catch (_: Exception) {
            // 控制點中斷屬正常情況
        } finally {
            runCatching { client.close() }
        }
    }

    private fun route(
        method: String,
        path: String,
        body: String,
        soapAction: String,
        rangeHeader: String,
        out: OutputStream,
    ) {
        when {
            method == "SUBSCRIBE" -> {
                val sid = "uuid:${UUID.randomUUID()}"
                writeResponse(
                    out, 200, "OK", "text/xml; charset=utf-8", ByteArray(0),
                    mapOf("SID" to sid, "TIMEOUT" to "Second-1800"),
                )
            }
            method == "UNSUBSCRIBE" ->
                writeResponse(out, 200, "OK", "text/xml; charset=utf-8", ByteArray(0))
            path == "/renderer/description.xml" ->
                writeXml(out, rendererDescriptionXml())
            path == "/server/description.xml" && shareLibrary ->
                writeXml(out, serverDescriptionXml())
            path.endsWith("/scpd.xml") -> writeXml(out, scpdXml(path))
            path == "/renderer/avtransport/control" ->
                handleSoap(out, AV_TRANSPORT_TYPE, body, soapAction) { action, args ->
                    avTransportAction(action, args)
                }
            path == "/renderer/rendering/control" ->
                handleSoap(out, RENDERING_CONTROL_TYPE, body, soapAction) { action, args ->
                    renderingControlAction(action, args)
                }
            path.endsWith("/connection/control") ->
                handleSoap(out, CONNECTION_MANAGER_TYPE, body, soapAction) { action, _ ->
                    connectionManagerAction(action)
                }
            path == "/server/contentdirectory/control" && shareLibrary ->
                handleSoap(out, CONTENT_DIRECTORY_TYPE, body, soapAction) { action, args ->
                    contentDirectoryAction(action, args)
                }
            path.startsWith("/library/stream/") ->
                serveLibraryTrack(out, path, method, rangeHeader)
            else -> writeResponse(out, 404, "Not Found", "text/plain", ByteArray(0))
        }
    }

    // ---- 裝置描述 ----

    private fun serviceXml(type: String, id: String, base: String): String =
        "<service><serviceType>$type</serviceType><serviceId>$id</serviceId>" +
            "<SCPDURL>$base/scpd.xml</SCPDURL><controlURL>$base/control</controlURL>" +
            "<eventSubURL>$base/event</eventSubURL></service>"

    private fun rendererDescriptionXml(): String {
        val name = escapeXml(serviceName)
        return """<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<device>
<deviceType>$MEDIA_RENDERER_TYPE</deviceType>
<friendlyName>$name</friendlyName>
<manufacturer>MIYIN</manufacturer>
<modelDescription>迷音 MIYIN MediaRenderer</modelDescription>
<modelName>MIYIN Renderer</modelName>
<modelNumber>2.8</modelNumber>
<UDN>$rendererUdn</UDN>
<serviceList>
${serviceXml(AV_TRANSPORT_TYPE, "urn:upnp-org:serviceId:AVTransport", "/renderer/avtransport")}
${serviceXml(RENDERING_CONTROL_TYPE, "urn:upnp-org:serviceId:RenderingControl", "/renderer/rendering")}
${serviceXml(CONNECTION_MANAGER_TYPE, "urn:upnp-org:serviceId:ConnectionManager", "/renderer/connection")}
</serviceList>
</device>
</root>"""
    }

    private fun serverDescriptionXml(): String {
        val name = escapeXml(serviceName)
        return """<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<device>
<deviceType>$MEDIA_SERVER_TYPE</deviceType>
<friendlyName>$name</friendlyName>
<manufacturer>MIYIN</manufacturer>
<modelDescription>迷音 MIYIN MediaServer</modelDescription>
<modelName>MIYIN Server</modelName>
<modelNumber>2.8</modelNumber>
<UDN>$serverUdn</UDN>
<serviceList>
${serviceXml(CONTENT_DIRECTORY_TYPE, "urn:upnp-org:serviceId:ContentDirectory", "/server/contentdirectory")}
${serviceXml(CONNECTION_MANAGER_TYPE, "urn:upnp-org:serviceId:ConnectionManager", "/server/connection")}
</serviceList>
</device>
</root>"""
    }

    /** 最小 SCPD：宣告主要 action 與狀態變數（控制點容錯解析）。 */
    private fun scpdXml(path: String): String {
        val actions = when {
            path.contains("avtransport") -> listOf(
                "SetAVTransportURI", "SetNextAVTransportURI", "Play", "Pause", "Stop",
                "Seek", "Next", "Previous", "GetTransportInfo", "GetPositionInfo",
                "GetMediaInfo", "GetCurrentTransportActions",
            )
            path.contains("rendering") -> listOf("GetVolume", "SetVolume", "GetMute", "SetMute")
            path.contains("contentdirectory") -> listOf(
                "Browse", "Search", "GetSearchCapabilities", "GetSortCapabilities",
                "GetSystemUpdateID",
            )
            else -> listOf(
                "GetProtocolInfo", "GetCurrentConnectionIDs", "GetCurrentConnectionInfo",
            )
        }
        val actionXml = actions.joinToString("") { "<action><name>$it</name></action>" }
        return """<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<actionList>$actionXml</actionList>
<serviceStateTable>
<stateVariable sendEvents="yes"><name>LastChange</name><dataType>string</dataType></stateVariable>
</serviceStateTable>
</scpd>"""
    }

    // ---- SOAP ----

    private class SoapFault(val code: Int, message: String) : Exception(message)

    private fun handleSoap(
        out: OutputStream,
        serviceType: String,
        body: String,
        soapActionHeader: String,
        handler: (String, Map<String, String>) -> Map<String, String>,
    ) {
        val action = soapActionHeader.substringAfter('#').trim()
            .ifBlank {
                Regex("""<u:(\w+)""").find(body)?.groupValues?.get(1) ?: ""
            }
        val args = parseSoapArgs(body)
        try {
            val result = handler(action, args)
            val argsXml = result.entries.joinToString("") { (key, value) ->
                "<$key>${escapeXml(value)}</$key>"
            }
            val envelope = """<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body><u:${action}Response xmlns:u="$serviceType">$argsXml</u:${action}Response></s:Body>
</s:Envelope>"""
            writeXml(out, envelope)
        } catch (fault: SoapFault) {
            val envelope = """<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring>
<detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
<errorCode>${fault.code}</errorCode><errorDescription>${escapeXml(fault.message ?: "")}</errorDescription>
</UPnPError></detail></s:Fault></s:Body>
</s:Envelope>"""
            val bytes = envelope.toByteArray(Charsets.UTF_8)
            writeResponse(out, 500, "Internal Server Error", "text/xml; charset=utf-8", bytes)
        }
    }

    private fun parseSoapArgs(body: String): Map<String, String> {
        val args = mutableMapOf<String, String>()
        val re = Regex("""<(\w+)>([\s\S]*?)</\1>""")
        for (match in re.findAll(body)) {
            val name = match.groupValues[1]
            if (name !in args) args[name] = unescapeXml(match.groupValues[2].trim())
        }
        return args
    }

    private fun avTransportAction(action: String, args: Map<String, String>): Map<String, String> {
        val state = callbacks.queryState()
        return when (action) {
            "SetAVTransportURI" -> {
                val uri = args["CurrentURI"].orEmpty()
                if (uri.isBlank()) throw SoapFault(402, "Invalid Args")
                val metadata = parseDidlMetadata(args["CurrentURIMetaData"].orEmpty())
                callbacks.onSetUri(uri, metadata.first, metadata.second, metadata.third)
                emptyMap()
            }
            "SetNextAVTransportURI" -> {
                nextUri = args["NextURI"].orEmpty()
                emptyMap()
            }
            "Play" -> {
                callbacks.onPlay()
                emptyMap()
            }
            "Pause" -> {
                callbacks.onPause()
                emptyMap()
            }
            "Stop" -> {
                callbacks.onStop()
                emptyMap()
            }
            "Seek" -> {
                val target = args["Target"].orEmpty()
                callbacks.onSeek(parseUpnpTimeMs(target))
                emptyMap()
            }
            "Next", "Previous" -> throw SoapFault(701, "Transition not available")
            "GetTransportInfo" -> mapOf(
                "CurrentTransportState" to state.transportState,
                "CurrentTransportStatus" to "OK",
                "CurrentSpeed" to "1",
            )
            "GetPositionInfo" -> mapOf(
                "Track" to "1",
                "TrackDuration" to formatUpnpTime(state.durationMs),
                "TrackMetaData" to buildDidl(state),
                "TrackURI" to state.uri,
                "RelTime" to formatUpnpTime(state.positionMs),
                "AbsTime" to formatUpnpTime(state.positionMs),
                "RelCount" to "2147483647",
                "AbsCount" to "2147483647",
            )
            "GetMediaInfo" -> mapOf(
                "NrTracks" to "1",
                "MediaDuration" to formatUpnpTime(state.durationMs),
                "CurrentURI" to state.uri,
                "CurrentURIMetaData" to buildDidl(state),
                "NextURI" to nextUri,
                "NextURIMetaData" to "",
                "PlayMedium" to "NETWORK",
                "RecordMedium" to "NOT_IMPLEMENTED",
                "WriteStatus" to "NOT_IMPLEMENTED",
            )
            "GetCurrentTransportActions" -> mapOf(
                "Actions" to "Play,Pause,Stop,Seek",
            )
            else -> throw SoapFault(401, "Invalid Action")
        }
    }

    private fun renderingControlAction(
        action: String,
        args: Map<String, String>,
    ): Map<String, String> {
        val state = callbacks.queryState()
        return when (action) {
            "GetVolume" -> mapOf("CurrentVolume" to state.volumePercent.toString())
            "SetVolume" -> {
                val volume = args["DesiredVolume"]?.toIntOrNull()
                    ?: throw SoapFault(402, "Invalid Args")
                callbacks.onSetVolumePercent(volume.coerceIn(0, 100))
                emptyMap()
            }
            "GetMute" -> mapOf("CurrentMute" to if (muted) "1" else "0")
            "SetMute" -> {
                muted = args["DesiredMute"] == "1" || args["DesiredMute"] == "true"
                callbacks.onSetVolumePercent(if (muted) 0 else state.volumePercent)
                emptyMap()
            }
            else -> throw SoapFault(401, "Invalid Action")
        }
    }

    private fun connectionManagerAction(action: String): Map<String, String> {
        val sink = "http-get:*:audio/mpeg:*,http-get:*:audio/flac:*,http-get:*:audio/wav:*," +
            "http-get:*:audio/x-wav:*,http-get:*:audio/mp4:*,http-get:*:audio/ogg:*"
        val source = if (shareLibrary) sink else ""
        return when (action) {
            "GetProtocolInfo" -> mapOf("Source" to source, "Sink" to sink)
            "GetCurrentConnectionIDs" -> mapOf("ConnectionIDs" to "0")
            "GetCurrentConnectionInfo" -> mapOf(
                "RcsID" to "0",
                "AVTransportID" to "0",
                "ProtocolInfo" to "http-get:*:audio/mpeg:*",
                "PeerConnectionManager" to "",
                "PeerConnectionID" to "-1",
                "Direction" to "Input",
                "Status" to "OK",
            )
            else -> throw SoapFault(401, "Invalid Action")
        }
    }

    // ---- ContentDirectory ----

    private fun contentDirectoryAction(
        action: String,
        args: Map<String, String>,
    ): Map<String, String> {
        return when (action) {
            "GetSearchCapabilities" -> mapOf("SearchCaps" to "dc:title,upnp:class")
            "GetSortCapabilities" -> mapOf("SortCaps" to "dc:title")
            "GetSystemUpdateID" -> mapOf("Id" to "1")
            "Browse" -> {
                val objectId = args["ObjectID"].orEmpty().ifBlank { "0" }
                val flag = args["BrowseFlag"].orEmpty()
                val start = args["StartingIndex"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
                val count = args["RequestedCount"]?.toIntOrNull() ?: 0
                browseResult(objectId, flag, start, count, query = null)
            }
            "Search" -> {
                val criteria = args["SearchCriteria"].orEmpty()
                val keyword = Regex("""contains\s+"([^"]*)"""").find(criteria)
                    ?.groupValues?.get(1).orEmpty()
                val start = args["StartingIndex"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
                val count = args["RequestedCount"]?.toIntOrNull() ?: 0
                browseResult("library", "BrowseDirectChildren", start, count, query = keyword)
            }
            else -> throw SoapFault(401, "Invalid Action")
        }
    }

    private fun browseResult(
        objectId: String,
        flag: String,
        start: Int,
        count: Int,
        query: String?,
    ): Map<String, String> {
        val ip = ProcessedAudioStreamServer.detectLanIpv4().orEmpty()
        val base = "http://$ip:$listenPort"
        val tokenByTrack = libraryTokens.entries.associate { (token, track) -> track to token }
        fun trackItem(track: LibraryTrack, index: Int): String {
            val token = tokenByTrack[track].orEmpty()
            val ext = track.path.substringAfterLast('.', "mp3").substringBefore('?').lowercase()
            val mime = mimeTypeForExtension(ext)
            val duration = formatUpnpTime(track.durationSec * 1000)
            return """<item id="track-$index" parentID="library" restricted="1">""" +
                "<dc:title>${escapeXml(track.title)}</dc:title>" +
                "<upnp:class>object.item.audioItem.musicTrack</upnp:class>" +
                "<dc:creator>${escapeXml(track.artist)}</dc:creator>" +
                "<upnp:artist>${escapeXml(track.artist)}</upnp:artist>" +
                "<upnp:album>${escapeXml(track.album)}</upnp:album>" +
                """<res protocolInfo="http-get:*:$mime:*" duration="$duration">""" +
                "$base/library/stream/$token.$ext</res></item>"
        }
        val items: List<String>
        val total: Int
        when {
            flag == "BrowseMetadata" && objectId == "0" -> {
                items = listOf(
                    """<container id="0" parentID="-1" restricted="1" childCount="1">""" +
                        "<dc:title>${escapeXml(serviceName)}</dc:title>" +
                        "<upnp:class>object.container.storageFolder</upnp:class></container>",
                )
                total = 1
            }
            objectId == "0" -> {
                items = listOf(
                    """<container id="library" parentID="0" restricted="1" childCount="${library.size}">""" +
                        "<dc:title>本地曲庫</dc:title>" +
                        "<upnp:class>object.container.storageFolder</upnp:class></container>",
                )
                total = 1
            }
            else -> {
                val filtered = if (query.isNullOrBlank()) {
                    library
                } else {
                    library.filter {
                        it.title.contains(query, ignoreCase = true) ||
                            it.artist.contains(query, ignoreCase = true) ||
                            it.album.contains(query, ignoreCase = true)
                    }
                }
                total = filtered.size
                val page = filtered.drop(start).let {
                    if (count > 0) it.take(count) else it
                }
                items = page.mapIndexed { i, track -> trackItem(track, start + i) }
            }
        }
        val didl = """<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" """ +
            """xmlns:dc="http://purl.org/dc/elements/1.1/" """ +
            """xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">""" +
            items.joinToString("") + "</DIDL-Lite>"
        return mapOf(
            "Result" to didl,
            "NumberReturned" to items.size.toString(),
            "TotalMatches" to total.toString(),
            "UpdateID" to "1",
        )
    }

    private fun serveLibraryTrack(
        out: OutputStream,
        path: String,
        method: String,
        rangeHeader: String,
    ) {
        val token = path.removePrefix("/library/stream/").substringBefore('.')
        val track = libraryTokens[token]
        if (track == null || !shareLibrary) {
            writeResponse(out, 404, "Not Found", "text/plain", ByteArray(0))
            return
        }
        val input = try {
            when {
                track.path.startsWith("content://") ->
                    appContext.contentResolver.openInputStream(Uri.parse(track.path))
                track.path.startsWith("file://") ->
                    FileInputStream(File(Uri.parse(track.path).path ?: ""))
                else -> FileInputStream(File(track.path))
            }
        } catch (_: Exception) {
            null
        }
        if (input == null) {
            writeResponse(out, 404, "Not Found", "text/plain", ByteArray(0))
            return
        }
        val ext = track.path.substringAfterLast('.', "mp3").substringBefore('?').lowercase()
        input.use { stream ->
            val total = runCatching { stream.available().toLong() }.getOrDefault(-1L)
            var start = 0L
            var end = if (total > 0) total - 1 else -1L
            val rangeMatch = Regex("""bytes=(\d+)-(\d*)""").find(rangeHeader)
            if (rangeMatch != null && total > 0) {
                start = rangeMatch.groupValues[1].toLongOrNull() ?: 0L
                end = minOf(rangeMatch.groupValues[2].toLongOrNull() ?: (total - 1), total - 1)
            }
            val length = if (total > 0) (end - start + 1).coerceAtLeast(0) else -1L
            val headers = mutableMapOf(
                "Accept-Ranges" to "bytes",
                "TransferMode.DLNA.ORG" to "Streaming",
            )
            if (rangeMatch != null && total > 0) {
                headers["Content-Range"] = "bytes $start-$end/$total"
            }
            writeResponseHeaders(
                out,
                if (rangeMatch != null && total > 0) 206 else 200,
                if (rangeMatch != null && total > 0) "Partial Content" else "OK",
                mimeTypeForExtension(ext),
                length,
                headers,
            )
            if (method == "HEAD") return
            var toSkip = start
            while (toSkip > 0) {
                val skipped = stream.skip(minOf(toSkip, 1024 * 1024))
                if (skipped <= 0) break
                toSkip -= skipped
            }
            var remaining = length
            val buffer = ByteArray(64 * 1024)
            while (remaining != 0L) {
                val want = if (remaining > 0) {
                    minOf(buffer.size.toLong(), remaining).toInt()
                } else {
                    buffer.size
                }
                val read = stream.read(buffer, 0, want)
                if (read <= 0) break
                out.write(buffer, 0, read)
                if (remaining > 0) remaining -= read
            }
            out.flush()
        }
    }

    // ---- 小工具 ----

    private fun buildDidl(state: RendererState): String {
        if (state.uri.isBlank()) return ""
        return """<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" """ +
            """xmlns:dc="http://purl.org/dc/elements/1.1/" """ +
            """xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">""" +
            """<item id="0" parentID="-1" restricted="1">""" +
            "<dc:title>${escapeXml(state.title)}</dc:title>" +
            "<upnp:class>object.item.audioItem.musicTrack</upnp:class>" +
            "<dc:creator>${escapeXml(state.artist)}</dc:creator>" +
            "<upnp:artist>${escapeXml(state.artist)}</upnp:artist>" +
            "<upnp:album>${escapeXml(state.album)}</upnp:album>" +
            """<res protocolInfo="http-get:*:audio/mpeg:*">${escapeXml(state.uri)}</res>""" +
            "</item></DIDL-Lite>"
    }

    private fun parseDidlMetadata(didl: String): Triple<String, String, String> {
        fun tag(name: String): String =
            Regex("""<(?:\w+:)?$name\b[^>]*>([\s\S]*?)</(?:\w+:)?$name>""", RegexOption.IGNORE_CASE)
                .find(didl)?.groupValues?.get(1)?.let { unescapeXml(it.trim()) } ?: ""
        return Triple(tag("title"), tag("artist").ifBlank { tag("creator") }, tag("album"))
    }

    private fun writeXml(out: OutputStream, xml: String) {
        writeResponse(out, 200, "OK", "text/xml; charset=utf-8", xml.toByteArray(Charsets.UTF_8))
    }

    private fun writeResponse(
        out: OutputStream,
        code: Int,
        text: String,
        contentType: String,
        body: ByteArray,
        extra: Map<String, String> = emptyMap(),
    ) {
        writeResponseHeaders(out, code, text, contentType, body.size.toLong(), extra)
        if (body.isNotEmpty()) out.write(body)
    }

    private fun writeResponseHeaders(
        out: OutputStream,
        code: Int,
        text: String,
        contentType: String,
        contentLength: Long,
        extra: Map<String, String> = emptyMap(),
    ) {
        val sb = StringBuilder()
        sb.append("HTTP/1.1 $code $text\r\n")
        sb.append("Content-Type: $contentType\r\n")
        if (contentLength >= 0) sb.append("Content-Length: $contentLength\r\n")
        sb.append("Connection: close\r\n")
        sb.append("Server: Android UPnP/1.0 MIYIN/2.8\r\n")
        for ((key, value) in extra) sb.append("$key: $value\r\n")
        sb.append("\r\n")
        out.write(sb.toString().toByteArray(Charsets.US_ASCII))
    }

    private fun randomHex(bytes: Int): String {
        val data = ByteArray(bytes)
        random.nextBytes(data)
        return data.joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val SSDP_ADDRESS = "239.255.255.250"
        const val SSDP_PORT = 1900
        const val MEDIA_RENDERER_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1"
        const val MEDIA_SERVER_TYPE = "urn:schemas-upnp-org:device:MediaServer:1"
        const val AV_TRANSPORT_TYPE = "urn:schemas-upnp-org:service:AVTransport:1"
        const val RENDERING_CONTROL_TYPE = "urn:schemas-upnp-org:service:RenderingControl:1"
        const val CONNECTION_MANAGER_TYPE = "urn:schemas-upnp-org:service:ConnectionManager:1"
        const val CONTENT_DIRECTORY_TYPE = "urn:schemas-upnp-org:service:ContentDirectory:1"
        private const val MAX_LIBRARY_TRACKS = 20000

        fun escapeXml(text: String): String = text
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&apos;")

        fun unescapeXml(text: String): String = text
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&")

        fun formatUpnpTime(ms: Long): String {
            val totalSec = (ms.coerceAtLeast(0) / 1000)
            return "%d:%02d:%02d".format(totalSec / 3600, (totalSec % 3600) / 60, totalSec % 60)
        }

        fun parseUpnpTimeMs(text: String): Long {
            val match = Regex("""(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?""").find(text.trim())
                ?: return 0L
            val h = match.groupValues[1].toLongOrNull() ?: 0L
            val m = match.groupValues[2].toLongOrNull() ?: 0L
            val s = match.groupValues[3].toLongOrNull() ?: 0L
            return (h * 3600 + m * 60 + s) * 1000
        }

        fun mimeTypeForExtension(ext: String): String = when (ext.lowercase()) {
            "mp3" -> "audio/mpeg"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "m4a", "aac", "mp4" -> "audio/mp4"
            "ogg", "oga", "opus" -> "audio/ogg"
            "aif", "aiff" -> "audio/aiff"
            "wma" -> "audio/x-ms-wma"
            "dsf", "dff" -> "audio/x-dsd"
            else -> "audio/*"
        }
    }
}
