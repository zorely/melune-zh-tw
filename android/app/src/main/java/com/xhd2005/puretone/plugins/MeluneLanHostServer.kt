package com.xhd2005.puretone.plugins

import android.content.ContentValues
import android.content.Context
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Lightweight, zero-dependency symmetric MIYIN Connect 2.0 LAN Host Server for Android Phones & Tablets.
 * Speaks the exact same `/api/v1/...` HTTP/1.1 + UDP 43827 discovery protocol as MIYIN PC `connect.rs`,
 * enabling full 3-device Phone <-> Tablet <-> PC remote control, queue handoff, Push-Next,
 * live lyrics/scrubber sync, stats merge, and reverse local lossless NAS streaming (`content://` & `file://`).
 */
class MeluneLanHostServer(
    private val appContext: Context,
    private val onEvent: (JSONObject) -> Unit,
) {
    data class PeerClient(
        val deviceId: String,
        @Volatile var deviceName: String,
        @Volatile var platform: String,
        @Volatile var hostIp: String,
        @Volatile var port: Int,
        @Volatile var lastSeenMs: Long,
        @Volatile var online: Boolean,
        @Volatile var accountFp: String = "",
    ) {
        fun toJson(
            playbackHint: JSONObject? = null,
            reversePin: String? = null,
        ): JSONObject = JSONObject().apply {
            put("deviceId", deviceId)
            put("deviceName", deviceName)
            put("platform", platform)
            put("hostIp", hostIp)
            put("port", port)
            put("accountFp", accountFp)
            put("paired", true)
            put("lastSeenMs", lastSeenMs)
            put("online", online)
            if (online && playbackHint != null) put("playbackHint", playbackHint)
            if (online && !reversePin.isNullOrBlank()) put("reversePin", reversePin)
        }
    }

    data class LocalNasTrack(
        val id: String,
        val path: String,
        val title: String,
        val artist: String,
        val album: String,
        val duration: Long,
        val sizeBytes: Long,
        val format: String,
        val mimeType: String,
        val folder: String,
        val coverDataUrl: String?,
    ) {
        val isLossless: Boolean
            get() = format.uppercase() in setOf("FLAC", "WAV", "ALAC", "AIFF", "DSF", "DFF", "DSD")

        fun toMetaJson(): JSONObject = JSONObject().apply {
            put("id", id)
            put("title", title)
            put("artist", artist)
            put("album", album)
            put("duration", duration)
            put("sizeBytes", sizeBytes)
            put("format", format)
            put("mimeType", mimeType)
            put("folder", folder)
            put("hasCover", !coverDataUrl.isNullOrEmpty() || path.isNotEmpty())
        }
    }

    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val running = AtomicBoolean(false)
    private val discoveryEnabled = AtomicBoolean(false)
    private val listenPort = AtomicInteger(0)
    private val snapshotUpdatedAtMs = AtomicLong(0L)

    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var accountSecret: String = ""
    @Volatile private var playbackSnapshot: JSONObject = defaultSnapshotJson()

    private val deviceId: String
    @Volatile private var deviceName: String
    @Volatile private var pin: String
    val platform: String

    private val authorizedTokens = ConcurrentHashMap<String, PeerClient>()
    private val nonces = ConcurrentHashMap<String, Long>()
    private val reversePins = ConcurrentHashMap<String, String>()
    private val clientPlaybackHints = ConcurrentHashMap<String, JSONObject>()
    private val nasTracks = ConcurrentHashMap<String, LocalNasTrack>()
    @Volatile private var nasOrder: List<String> = emptyList()

    // DLNA cast streams (v2.6): token -> track, only while casting.
    // The token is unguessable and the route dies with unregister/stop,
    // so a renderer can fetch the file without pairing credentials while
    // nothing is exposed outside an active cast session.
    private val dlnaTracks = ConcurrentHashMap<String, LocalNasTrack>()
    private val broadcastStarted = AtomicBoolean(false)

    private val acceptExecutor = Executors.newSingleThreadExecutor()
    private val workerExecutor = Executors.newCachedThreadPool()
    private val broadcastExecutor = Executors.newSingleThreadExecutor()

    init {
        val sw = appContext.resources.configuration.smallestScreenWidthDp
        platform = detectAndroidPlatform(sw)
        val savedId = prefs.getString("device_id", null)?.trim().orEmpty()
        deviceId = if (savedId.isNotEmpty()) {
            savedId
        } else {
            val prefix = if (platform == "android-tablet") "tablet" else "phone"
            val generated = "$prefix-${randomHex(8)}"
            prefs.edit().putString("device_id", generated).apply()
            generated
        }
        val defaultName = buildDefaultDeviceName(platform)
        deviceName = prefs.getString("device_name", null)?.trim()?.ifEmpty { defaultName } ?: defaultName
        val savedPin = prefs.getString("pin", null)?.trim().orEmpty()
        pin = if (savedPin.length == 6) {
            savedPin
        } else {
            val fresh = generatePin()
            prefs.edit().putString("pin", fresh).apply()
            fresh
        }
        loadPersistedTokens()
    }

    fun start(): JSONObject {
        discoveryEnabled.set(true)
        ensureSocketBound()
        if (running.get() && broadcastStarted.compareAndSet(false, true)) {
            broadcastExecutor.execute { runBroadcastLoop() }
        }
        return getInfoJson()
    }

    private fun ensureSocketBound(): Boolean {
        if (running.get() && serverSocket != null) return true
        if (running.compareAndSet(false, true)) {
            val bound = bindServerSocketSync()
            if (bound != null) {
                serverSocket = bound
                listenPort.set(bound.localPort)
                acceptExecutor.execute { runAcceptLoop(bound) }
                return true
            }
            running.set(false)
            return false
        }
        return serverSocket != null
    }

    /**
     * Registers a local file for DLNA casting and returns its LAN URL, or
     * null when the socket cannot bind / no LAN address exists. Does not
     * enable relay discovery: casting alone never advertises the device.
     */
    fun registerDlnaTrack(
        path: String,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        mimeType: String,
    ): String? {
        if (!ensureSocketBound()) return null
        val ip = detectLocalLanIpv4()
        val port = listenPort.get()
        if (ip.isBlank() || ip == "127.0.0.1" || port <= 0) return null
        val token = randomHex(24)
        dlnaTracks[token] = LocalNasTrack(
            id = "dlna-$token",
            path = path,
            title = title,
            artist = artist,
            album = album,
            duration = durationMs / 1000L,
            sizeBytes = 0L,
            format = path.substringAfterLast('.', "").uppercase(),
            mimeType = mimeType,
            folder = "",
            coverDataUrl = null,
        )
        return "http://$ip:$port/api/v1/dlna/stream/$token"
    }

    fun unregisterDlnaTrack(urlOrToken: String) {
        val token = urlOrToken.substringAfterLast('/').substringBefore('?')
        dlnaTracks.remove(token)
    }

    fun clearDlnaTracks() {
        dlnaTracks.clear()
    }

    private fun bindServerSocketSync(): ServerSocket? {
        return try {
            ServerSocket(DEFAULT_HTTP_PORT).apply { reuseAddress = true }
        } catch (_: Exception) {
            try {
                ServerSocket(0).apply { reuseAddress = true }
            } catch (_: Exception) {
                null
            }
        }
    }

    fun stop(): JSONObject {
        discoveryEnabled.set(false)
        clearDlnaTracks()
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Exception) {}
        serverSocket = null
        listenPort.set(0)
        return getInfoJson()
    }

    fun shutdown() {
        stop()
        acceptExecutor.shutdownNow()
        workerExecutor.shutdownNow()
        broadcastExecutor.shutdownNow()
    }

    fun setAccountSecret(secret: String) {
        accountSecret = secret.trim()
    }

    fun setDeviceName(name: String): JSONObject {
        val clean = name.trim()
        if (clean.isNotEmpty()) {
            deviceName = clean
            prefs.edit().putString("device_name", clean).apply()
        }
        return getInfoJson()
    }

    fun rotatePin(): JSONObject {
        pin = generatePin()
        authorizedTokens.clear()
        prefs.edit().putString("pin", pin).apply()
        persistTokens()
        return getInfoJson()
    }

    fun disconnectClient(targetDeviceId: String): JSONObject {
        val clean = targetDeviceId.trim()
        if (clean.isNotEmpty()) {
            var removed: PeerClient? = null
            for ((k, v) in authorizedTokens.entries.toList()) {
                if (v.deviceId == clean) {
                    authorizedTokens.remove(k)
                    removed = v
                }
            }
            if (removed != null) {
                persistTokens()
                emitEvent(
                    "peer-disconnected",
                    JSONObject().apply {
                        put("deviceId", removed.deviceId)
                        put("deviceName", removed.deviceName)
                        put("reason", "host_revoked")
                    },
                )
            }
        }
        return getInfoJson()
    }

    fun updateSnapshot(snapshot: JSONObject) {
        playbackSnapshot = snapshot
        snapshotUpdatedAtMs.set(System.currentTimeMillis())
    }

    fun syncLocalLibrary(tracksArray: JSONArray): JSONObject {
        nasTracks.clear()
        val order = ArrayList<String>(tracksArray.length())
        for (i in 0 until tracksArray.length()) {
            val item = tracksArray.optJSONObject(i) ?: continue
            val id = item.optString("id").trim()
            val path = item.optString("path").trim()
            if (id.isEmpty() || path.isEmpty()) continue
            val fmt = item.optString("format", "AUDIO").trim().uppercase().ifEmpty { "AUDIO" }
            val cover = item.optString("coverDataUrl", "").trim().takeIf { it.startsWith("data:image/") }
            val entry = LocalNasTrack(
                id = id,
                path = path,
                title = item.optString("title", "未知歌曲"),
                artist = item.optString("artist", "本地音樂"),
                album = item.optString("album", deviceName),
                duration = item.optLong("duration", 0L).coerceAtLeast(0L),
                sizeBytes = item.optLong("sizeBytes", 0L).coerceAtLeast(0L),
                format = fmt,
                mimeType = item.optString("mimeType", guessMimeType(fmt)),
                folder = item.optString("folder", ""),
                coverDataUrl = cover,
            )
            nasTracks[id] = entry
            order.add(id)
        }
        nasOrder = order
        return getInfoJson()
    }

    fun getDeviceId(): String = deviceId

    fun getInfoJson(): JSONObject {
        val ip = detectLocalLanIpv4()
        val port = listenPort.get()
        val fp = computeAccountFingerprint(accountSecret)
        val clientsArr = JSONArray()
        val peersArr = JSONArray()
        val seenIds = HashSet<String>()
        for (client in authorizedTokens.values) {
            if (seenIds.add(client.deviceId)) {
                val hint = if (client.online) clientPlaybackHints[client.deviceId] else null
                val rpin = if (client.online) reversePins[client.deviceId] else null
                val obj = client.toJson(playbackHint = hint, reversePin = rpin)
                clientsArr.put(obj)
                if (client.online && client.port > 0 && client.hostIp.isNotBlank()) {
                    peersArr.put(obj)
                }
            }
        }
        val losslessCount = nasTracks.values.count { it.isLossless }
        val pairingUrl = if (port > 0) "melune://connect?ip=$ip&port=$port&pin=$pin" else ""
        return JSONObject().apply {
            put("running", running.get() && port > 0)
            put("discoveryEnabled", discoveryEnabled.get())
            put("deviceId", deviceId)
            put("deviceName", deviceName)
            put("platform", platform)
            put("hostIp", ip)
            put("port", port)
            put("pin", pin)
            put("pairingUrl", pairingUrl)
            put("accountFp", fp)
            put("peers", peersArr)
            put("connectedClients", clientsArr)
            put("nasTrackCount", nasTracks.size)
            put("nasLosslessCount", losslessCount)
        }
    }

    private fun runAcceptLoop(srv: ServerSocket) {
        while (running.get()) {
            try {
                val client = srv.accept()
                workerExecutor.execute { handleHttpClient(client) }
            } catch (_: Exception) {
                if (!running.get()) break
            }
        }
        try {
            srv.close()
        } catch (_: Exception) {}
    }

    private fun recordClientReversePresence(
        token: String?,
        peerIp: String,
        headers: Map<String, String>,
        bodyJson: JSONObject?,
        fallbackPeer: PeerClient?,
    ) {
        val hdrPort = headers["x-melune-host-port"]?.trim()?.toIntOrNull() ?: 0
        val bodyPort = bodyJson?.optInt("clientHostPort", 0) ?: 0
        val hostPort = if (hdrPort in 1..65535) hdrPort else if (bodyPort in 1..65535) bodyPort else 0
        val cleanIp = peerIp.trim().removePrefix("::ffff:")
        val targetPeer = token?.let { authorizedTokens[it] } ?: fallbackPeer
        val targetId = headers["x-melune-host-device-id"]?.trim()?.ifEmpty { null }
            ?: bodyJson?.optString("clientHostDeviceId", "")?.trim()?.ifEmpty { null }
            ?: targetPeer?.deviceId.orEmpty()
        if (targetId.isEmpty() || targetId == deviceId) return

        if (targetPeer != null) {
            if (hostPort > 0) targetPeer.port = hostPort
            if (cleanIp.isNotEmpty() && cleanIp != "127.0.0.1") targetPeer.hostIp = cleanIp
            val rawName = headers["x-melune-host-device-name"]?.trim().orEmpty()
            val decodedName = runCatching { URLDecoder.decode(rawName, "UTF-8") }.getOrDefault(rawName)
            if (decodedName.isNotBlank()) targetPeer.deviceName = decodedName
            val hPlat = headers["x-melune-host-platform"]?.trim().orEmpty()
            if (hPlat.isNotEmpty()) targetPeer.platform = hPlat
            val hFp = headers["x-melune-account-fp"]?.trim().orEmpty()
                .ifEmpty { bodyJson?.optString("clientAccountFp", "")?.trim().orEmpty() }
            if (hFp.isNotEmpty()) targetPeer.accountFp = hFp
        }

        val revPin = headers["x-melune-host-pin"]?.trim().orEmpty()
        if (revPin.length in 4..12 && revPin.all { it.isDigit() }) {
            reversePins[targetId] = revPin
        }

        val hintB64 = headers["x-melune-client-playback"]?.trim().orEmpty()
        if (hintB64.isNotEmpty()) {
            runCatching {
                val decodedBytes = android.util.Base64.decode(hintB64, android.util.Base64.DEFAULT)
                val obj = JSONObject(String(decodedBytes, StandardCharsets.UTF_8))
                if (obj.optString("title").trim().isNotEmpty()) {
                    clientPlaybackHints[targetId] = obj
                } else {
                    clientPlaybackHints.remove(targetId)
                }
            }
        }
    }

    private fun runBroadcastLoop() {
        var sock: DatagramSocket? = null
        try {
            sock = DatagramSocket().apply { broadcast = true }
            val bcastAddr = InetAddress.getByName("255.255.255.255")
            while (running.get()) {
                try {
                    Thread.sleep(2500L)
                } catch (_: InterruptedException) {
                    break
                }
                if (!running.get()) break

                val now = System.currentTimeMillis()
                for (peer in authorizedTokens.values) {
                    if (peer.online && now - peer.lastSeenMs > CLIENT_ONLINE_TIMEOUT_MS) {
                        peer.online = false
                        emitEvent(
                            "peer-disconnected",
                            JSONObject().apply {
                                put("deviceId", peer.deviceId)
                                put("deviceName", peer.deviceName)
                                put("reason", "timeout")
                            },
                        )
                    }
                }

                if (!discoveryEnabled.get()) continue
                val port = listenPort.get()
                if (port <= 0) continue
                val ip = detectLocalLanIpv4()
                val beacon = JSONObject().apply {
                    put("app", "melune")
                    put("v", 1)
                    put("deviceId", deviceId)
                    put("deviceName", deviceName)
                    put("platform", platform)
                    put("port", port)
                    put("accountFp", computeAccountFingerprint(accountSecret))
                    put("hostIp", ip)
                    put("lastSeenMs", now)
                }
                val bytes = beacon.toString().toByteArray(StandardCharsets.UTF_8)
                try {
                    sock.send(DatagramPacket(bytes, bytes.size, bcastAddr, DISCOVERY_UDP_PORT))
                } catch (_: Exception) {
                    // non-fatal on restricted Wi-Fi
                }
            }
        } catch (_: Exception) {
        } finally {
            try {
                sock?.close()
            } catch (_: Exception) {}
        }
    }

    private fun handleHttpClient(socket: Socket) {
        try {
            socket.soTimeout = 10_000
            val input = BufferedInputStream(socket.getInputStream())
            val out = socket.getOutputStream()

            val headerBytes = readHttpHeaderBytes(input) ?: return
            val headerText = String(headerBytes, StandardCharsets.ISO_8859_1)
            val lines = headerText.split("\r\n")
            val reqLine = lines.firstOrNull().orEmpty().trim()
            val reqParts = reqLine.split(' ')
            if (reqParts.size < 2) return
            val method = reqParts[0].uppercase()
            val rawTarget = reqParts[1]

            val headers = HashMap<String, String>()
            for (line in lines.drop(1)) {
                val idx = line.indexOf(':')
                if (idx > 0) {
                    headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
                }
            }

            val qIdx = rawTarget.indexOf('?')
            val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val query = parseQuery(if (qIdx >= 0) rawTarget.substring(qIdx + 1) else "")
            val peerIp = socket.inetAddress?.hostAddress.orEmpty()

            if (method == "OPTIONS") {
                sendRaw(out, 204, "text/plain", ByteArray(0))
                return
            }

            // DLNA cast stream: token-gated, only while a cast is active.
            // Checked before the relay discovery gate so casting works
            // without enabling device advertisement.
            if ((method == "GET" || method == "HEAD") &&
                path.startsWith("/api/v1/dlna/stream/")
            ) {
                val token = path.removePrefix("/api/v1/dlna/stream/")
                    .substringBefore('/')
                val entry = dlnaTracks[token]
                if (entry == null) {
                    sendJson(out, 404, JSONObject().put("ok", false).put("error", "投放串流不存在或已結束"))
                    return
                }
                socket.soTimeout = 60_000
                streamLocalTrack(out, entry, headers["range"], method == "HEAD", dlnaHeaders = true)
                return
            }

            if (!discoveryEnabled.get()) {
                sendJson(out, 503, JSONObject().put("ok", false).put("error", "裝置當前未開啟被控接力"))
                return
            }

            // Streaming binary track upload (up to 256 MB FLAC/DSD — zero RAM buffering!)
            if (method == "POST" && path == "/api/v1/transfer/track") {
                val authHdr = headers["authorization"].orEmpty()
                val bearer = if (authHdr.startsWith("Bearer ", ignoreCase = true)) {
                    authHdr.substring(7).trim()
                } else {
                    query["token"].orEmpty().trim()
                }
                val peer = lookupToken(bearer)
                if (peer == null) {
                    sendJson(out, 401, JSONObject().put("ok", false).put("error", "未授權，請重新配對"))
                    return
                }
                val streamLen = (headers["content-length"]?.toLongOrNull() ?: 0L).coerceIn(0L, 256L * 1024L * 1024L)
                if (streamLen <= 0L) {
                    sendJson(out, 400, JSONObject().put("ok", false).put("error", "傳輸音訊內容為空"))
                    return
                }
                socket.soTimeout = 60_000
                val rawName = query["name"].orEmpty().ifEmpty {
                    URLDecoder.decode(headers["x-file-name"].orEmpty(), "UTF-8")
                }
                val autoPlay = query["autoPlay"] == "1" || query["autoPlay"].equals("true", ignoreCase = true)
                receiveStreamedTrack(input, out, streamLen, rawName, autoPlay, peer)
                return
            }

            val contentLen = (headers["content-length"]?.toIntOrNull() ?: 0).coerceIn(0, 8 * 1024 * 1024)
            val bodyBytes = ByteArray(contentLen)
            var readSoFar = 0
            while (readSoFar < contentLen) {
                val n = input.read(bodyBytes, readSoFar, contentLen - readSoFar)
                if (n <= 0) break
                readSoFar += n
            }
            val bodyStr = String(bodyBytes, 0, readSoFar, StandardCharsets.UTF_8)

            if (method == "GET" && path == "/api/v1/challenge") {
                val nonce = randomHex(12)
                nonces[nonce] = System.currentTimeMillis()
                pruneOldNonces()
                sendJson(
                    out,
                    200,
                    JSONObject().apply {
                        put("nonce", nonce)
                        put("deviceId", deviceId)
                        put("deviceName", deviceName)
                        put("platform", platform)
                        put("accountFp", computeAccountFingerprint(accountSecret))
                    },
                )
                return
            }

            if (method == "POST" && path == "/api/v1/auth/auto") {
                val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                val nonce = parsed.optString("nonce")
                val cid = parsed.optString("clientDeviceId")
                val cname = parsed.optString("clientDeviceName", "迷音裝置")
                val cplat = parsed.optString("platform", "windows")
                val proof = parsed.optString("proof")
                val issued = verifyAutoAuth(nonce, cid, cname, cplat, peerIp, proof)
                if (issued != null) {
                    recordClientReversePresence(issued, peerIp, headers, parsed, authorizedTokens[issued])
                    sendJson(
                        out,
                        200,
                        JSONObject().apply {
                            put("ok", true)
                            put("token", issued)
                            put("deviceId", deviceId)
                            put("deviceName", deviceName)
                            put("platform", platform)
                        },
                    )
                } else {
                    sendJson(out, 403, JSONObject().put("ok", false).put("error", "帳號指紋或自動握手校驗失敗"))
                }
                return
            }

            if (method == "POST" && path == "/api/v1/auth/pair") {
                val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                val inputPin = parsed.optString("pin").trim()
                val cid = parsed.optString("clientDeviceId").ifEmpty { "peer-${randomHex(4)}" }
                val cname = parsed.optString("clientDeviceName", "迷音裝置")
                val cplat = parsed.optString("platform", "windows")
                if (inputPin.isNotEmpty() && constantTimeEquals(inputPin, pin)) {
                    val token = issueTokenForClient(cid, cname, cplat, peerIp)
                    recordClientReversePresence(token, peerIp, headers, parsed, authorizedTokens[token])
                    sendJson(
                        out,
                        200,
                        JSONObject().apply {
                            put("ok", true)
                            put("token", token)
                            put("deviceId", deviceId)
                            put("deviceName", deviceName)
                            put("platform", platform)
                        },
                    )
                } else {
                    sendJson(out, 403, JSONObject().put("ok", false).put("error", "配對碼錯誤或已過期"))
                }
                return
            }

            val authHdr = headers["authorization"].orEmpty()
            val bearer = when {
                authHdr.startsWith("Bearer ", ignoreCase = true) -> authHdr.substring(7).trim()
                else -> query["token"].orEmpty().trim()
            }
            val peer = lookupToken(bearer)
            if (peer == null) {
                sendJson(out, 401, JSONObject().put("ok", false).put("error", "未授權，請重新配對"))
                return
            }

            when {
                method == "POST" && path == "/api/v1/auth/disconnect" -> {
                    authorizedTokens.remove(bearer)
                    persistTokens()
                    emitEvent(
                        "peer-disconnected",
                        JSONObject().apply {
                            put("deviceId", peer.deviceId)
                            put("deviceName", peer.deviceName)
                            put("reason", "client_disconnect")
                        },
                    )
                    sendJson(out, 200, JSONObject().put("ok", true))
                }

                method == "GET" && path == "/api/v1/status" -> {
                    recordClientReversePresence(bearer, peerIp, headers, null, peer)
                    sendJson(
                        out,
                        200,
                        JSONObject().apply {
                            put("ok", true)
                            put("deviceId", deviceId)
                            put("deviceName", deviceName)
                            put("platform", platform)
                            put("playback", computeLiveSnapshot())
                            put("nasTrackCount", nasTracks.size)
                        },
                    )
                }

                method == "POST" && path == "/api/v1/control" -> {
                    val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                    val cmd = parsed.optString("command")
                    if (cmd == "volume" && parsed.has("value")) {
                        val rawVol = parsed.optDouble("value", Double.NaN)
                        if (!rawVol.isNaN()) {
                            applySystemMediaVolume(rawVol.toFloat())
                        }
                    }
                    emitEvent(
                        "remote-command",
                        JSONObject().apply {
                            put("command", cmd)
                            if (parsed.has("value")) put("value", parsed.opt("value"))
                            put("fromDeviceId", peer.deviceId)
                            put("fromDeviceName", peer.deviceName)
                        },
                    )
                    sendJson(out, 200, JSONObject().put("ok", true))
                }

                method == "POST" && path == "/api/v1/handoff/push" -> {
                    val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                    emitEvent(
                        "handoff-incoming",
                        JSONObject().apply {
                            put("payload", parsed)
                            put("fromDeviceId", peer.deviceId)
                            put("fromDeviceName", peer.deviceName)
                        },
                    )
                    sendJson(out, 200, JSONObject().put("ok", true))
                }

                method == "GET" && path == "/api/v1/handoff/pull" -> {
                    val live = computeLiveSnapshot()
                    emitEvent(
                        "handoff-pulled",
                        JSONObject().apply {
                            put("toDeviceId", peer.deviceId)
                            put("toDeviceName", peer.deviceName)
                        },
                    )
                    sendJson(out, 200, JSONObject().put("ok", true).put("playback", live))
                }

                method == "POST" && path == "/api/v1/queue/insert-next" -> {
                    val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                    emitEvent(
                        "queue-insert-next",
                        JSONObject().apply {
                            put("payload", parsed)
                            put("fromDeviceId", peer.deviceId)
                            put("fromDeviceName", peer.deviceName)
                        },
                    )
                    sendJson(out, 200, JSONObject().put("ok", true))
                }

                method == "POST" && path == "/api/v1/sync/stats" -> {
                    val parsed = runCatching { JSONObject(bodyStr) }.getOrDefault(JSONObject())
                    emitEvent(
                        "stats-merge",
                        JSONObject().apply {
                            put("payload", parsed)
                            put("fromDeviceId", peer.deviceId)
                            put("fromDeviceName", peer.deviceName)
                        },
                    )
                    sendJson(
                        out,
                        200,
                        JSONObject()
                            .put("ok", true)
                            .put("statsJson", playbackSnapshot.optString("statsJson", "")),
                    )
                }

                method == "GET" && path == "/api/v1/library/local" -> {
                    val kw = query["q"].orEmpty().trim().lowercase()
                    val offset = (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0)
                    val limit = (query["limit"]?.toIntOrNull() ?: 200).coerceIn(1, 500)
                    val matched = ArrayList<LocalNasTrack>()
                    var totalBytes = 0L
                    var losslessCount = 0
                    for (id in nasOrder) {
                        val tr = nasTracks[id] ?: continue
                        totalBytes += tr.sizeBytes
                        if (tr.isLossless) losslessCount += 1
                        if (kw.isEmpty() ||
                            tr.title.lowercase().contains(kw) ||
                            tr.artist.lowercase().contains(kw) ||
                            tr.album.lowercase().contains(kw)
                        ) {
                            matched.add(tr)
                        }
                    }
                    val page = JSONArray()
                    val end = minOf(matched.size, offset + limit)
                    for (i in offset until end) {
                        page.put(matched[i].toMetaJson())
                    }
                    sendJson(
                        out,
                        200,
                        JSONObject().apply {
                            put("ok", true)
                            put("total", matched.size)
                            put("totalSizeBytes", totalBytes)
                            put("losslessCount", losslessCount)
                            put("tracks", page)
                        },
                    )
                }

                method == "GET" && path == "/api/v1/library/cover" -> {
                    val id = query["id"].orEmpty().trim()
                    val entry = nasTracks[id]
                    if (entry == null) {
                        sendJson(out, 404, JSONObject().put("ok", false).put("error", "曲目不存在"))
                    } else {
                        val dataUrl = loadTrackCoverDataUrl(entry)
                        sendJson(out, 200, JSONObject().put("ok", true).put("dataUrl", dataUrl))
                    }
                }

                (method == "GET" || method == "HEAD") && path == "/api/v1/stream/local" -> {
                    val id = query["id"].orEmpty().trim()
                    val entry = nasTracks[id]
                    if (entry == null) {
                        sendJson(out, 404, JSONObject().put("ok", false).put("error", "本地曲目不存在"))
                    } else {
                        streamLocalTrack(out, entry, headers["range"], method == "HEAD")
                    }
                }

                else -> sendJson(out, 404, JSONObject().put("ok", false).put("error", "Not found"))
            }
        } catch (_: Exception) {
            // Client disconnected or timeout
        } finally {
            try {
                socket.close()
            } catch (_: Exception) {}
        }
    }

    private fun verifyAutoAuth(
        nonce: String,
        cid: String,
        cname: String,
        cplat: String,
        peerIp: String,
        proof: String,
    ): String? {
        if (accountSecret.isEmpty() || nonce.isEmpty() || cid.isEmpty() || proof.isEmpty()) return null
        val issuedAt = nonces.remove(nonce) ?: return null
        if (System.currentTimeMillis() - issuedAt > 60_000L) return null
        val expected = computeAutoAuthProof(accountSecret, nonce, cid)
        if (!constantTimeEquals(expected, proof.lowercase())) return null
        return issueTokenForClient(cid, cname, cplat, peerIp)
    }

    private fun issueTokenForClient(cid: String, cname: String, cplat: String, peerIp: String): String {
        val token = randomHex(20)
        // Drop previous tokens for same clientDeviceId so list stays clean
        for ((k, v) in authorizedTokens.entries.toList()) {
            if (v.deviceId == cid) authorizedTokens.remove(k)
        }
        val peer = PeerClient(
            deviceId = cid,
            deviceName = cname.ifEmpty { "迷音裝置" },
            platform = cplat.ifEmpty { "windows" },
            hostIp = peerIp,
            port = 0,
            lastSeenMs = System.currentTimeMillis(),
            online = true,
        )
        authorizedTokens[token] = peer
        persistTokens()
        emitEvent("peer-connected", peer.toJson())
        return token
    }

    private fun lookupToken(token: String): PeerClient? {
        if (token.isEmpty()) return null
        val peer = authorizedTokens[token] ?: return null
        val wasOffline = !peer.online
        peer.lastSeenMs = System.currentTimeMillis()
        peer.online = true
        if (wasOffline) {
            emitEvent("peer-connected", peer.toJson())
        }
        return peer
    }

    private fun readSystemMediaVolumeRatio(): Double {
        return try {
            val am = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return 1.0
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, max)
            cur.toDouble() / max.toDouble()
        } catch (_: Exception) {
            1.0
        }
    }

    private fun applySystemMediaVolume(ratio: Float) {
        try {
            val am = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val target = Math.round(ratio.coerceIn(0f, 1f) * max).coerceIn(0, max)
            am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
        } catch (_: Exception) {
            // non-fatal
        }
    }

    private fun receiveStreamedTrack(
        input: BufferedInputStream,
        out: OutputStream,
        totalBytes: Long,
        rawFileName: String,
        autoPlay: Boolean,
        peer: PeerClient,
    ) {
        val safeName = sanitizeReceivedFileName(rawFileName)
        val ext = safeName.substringAfterLast('.', "").uppercase()
        val mime = guessMimeType(ext)
        try {
            var savedUriStr = ""
            var written = 0L
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Audio.Media.DISPLAY_NAME, safeName)
                    put(MediaStore.Audio.Media.MIME_TYPE, mime)
                    put(MediaStore.Audio.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MUSIC}/MIYIN")
                    put(MediaStore.Audio.Media.IS_PENDING, 1)
                }
                val resolver = appContext.contentResolver
                val itemUri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("無法寫入系統音樂目錄")
                try {
                    resolver.openOutputStream(itemUri)?.use { dst ->
                        val buf = ByteArray(64 * 1024)
                        var remaining = totalBytes
                        while (remaining > 0L) {
                            val toRead = minOf(buf.size.toLong(), remaining).toInt()
                            val n = input.read(buf, 0, toRead)
                            if (n <= 0) break
                            dst.write(buf, 0, n)
                            written += n.toLong()
                            remaining -= n.toLong()
                        }
                        dst.flush()
                    } ?: throw IllegalStateException("無法開啟寫入流")
                    val doneVals = ContentValues().apply {
                        put(MediaStore.Audio.Media.IS_PENDING, 0)
                    }
                    resolver.update(itemUri, doneVals, null, null)
                    savedUriStr = itemUri.toString()
                } catch (e: Exception) {
                    runCatching { resolver.delete(itemUri, null, null) }
                    throw e
                }
            } else {
                val baseDir = appContext.getExternalFilesDir(Environment.DIRECTORY_MUSIC)
                    ?: File(appContext.filesDir, "Music")
                val targetDir = File(baseDir, "MIYIN").apply { mkdirs() }
                val targetFile = File(targetDir, safeName)
                FileOutputStream(targetFile).use { dst ->
                    val buf = ByteArray(64 * 1024)
                    var remaining = totalBytes
                    while (remaining > 0L) {
                        val toRead = minOf(buf.size.toLong(), remaining).toInt()
                        val n = input.read(buf, 0, toRead)
                        if (n <= 0) break
                        dst.write(buf, 0, n)
                        written += n.toLong()
                        remaining -= n.toLong()
                    }
                    dst.flush()
                }
                savedUriStr = Uri.fromFile(targetFile).toString()
                runCatching {
                    MediaScannerConnection.scanFile(appContext, arrayOf(targetFile.absolutePath), arrayOf(mime), null)
                }
            }

            emitEvent(
                "track-received",
                JSONObject().apply {
                    put("fileName", safeName)
                    put("path", savedUriStr)
                    put("sizeBytes", written)
                    put("fromDeviceName", peer.deviceName)
                    put("autoPlay", autoPlay)
                },
            )
            sendJson(
                out,
                200,
                JSONObject().apply {
                    put("ok", true)
                    put("fileName", safeName)
                    put("path", savedUriStr)
                    put("sizeBytes", written)
                },
            )
        } catch (e: Exception) {
            sendJson(out, 500, JSONObject().put("ok", false).put("error", e.message ?: "儲存音訊失敗"))
        }
    }

    private fun sanitizeReceivedFileName(raw: String): String {
        val cleaned = raw.trim().replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_").trim('.')
        return if (cleaned.isNotEmpty()) cleaned else "melune_track_${System.currentTimeMillis()}.flac"
    }

    private fun computeLiveSnapshot(): JSONObject {
        val copy = JSONObject(playbackSnapshot.toString())
        val isPlaying = copy.optBoolean("isPlaying", false)
        val updatedAt = snapshotUpdatedAtMs.get()
        copy.put("updatedAtMs", updatedAt)
        copy.put("volume", readSystemMediaVolumeRatio())
        if (isPlaying && updatedAt > 0L) {
            val elapsed = (System.currentTimeMillis() - updatedAt).coerceIn(0L, 12_000L)
            val basePos = copy.optLong("positionMs", 0L).coerceAtLeast(0L)
            val dur = copy.optLong("durationMs", 0L).coerceAtLeast(0L)
            val nextPos = if (dur > 0L) minOf(dur, basePos + elapsed) else basePos + elapsed
            copy.put("positionMs", nextPos)
        }
        return copy
    }

    private fun loadTrackCoverDataUrl(entry: LocalNasTrack): String {
        if (!entry.coverDataUrl.isNullOrEmpty()) return entry.coverDataUrl
        val retriever = MediaMetadataRetriever()
        return try {
            if (entry.path.startsWith("content://")) {
                retriever.setDataSource(appContext, Uri.parse(entry.path))
            } else {
                val f = resolveLocalFile(entry.path)
                if (!f.isFile) return ""
                retriever.setDataSource(f.absolutePath)
            }
            val pic = retriever.embeddedPicture ?: return ""
            if (pic.isEmpty() || pic.size > 2 * 1024 * 1024) return ""
            val mime = if (pic.size >= 4 && pic[0] == 0x89.toByte() && pic[1] == 0x50.toByte()) {
                "image/png"
            } else {
                "image/jpeg"
            }
            "data:$mime;base64,${Base64.encodeToString(pic, Base64.NO_WRAP)}"
        } catch (_: Exception) {
            ""
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {}
        }
    }

    private fun streamLocalTrack(
        out: OutputStream,
        entry: LocalNasTrack,
        rangeHeader: String?,
        headOnly: Boolean,
        dlnaHeaders: Boolean = false,
    ) {
        try {
            val totalLen: Long
            val streamOpener: () -> InputStream?

            if (entry.path.startsWith("content://")) {
                val uri = Uri.parse(entry.path)
                val afd = appContext.contentResolver.openAssetFileDescriptor(uri, "r")
                val knownLen = afd?.length ?: -1L
                afd?.close()
                totalLen = if (knownLen > 0L) knownLen else entry.sizeBytes.coerceAtLeast(0L)
                streamOpener = { appContext.contentResolver.openInputStream(uri) }
            } else {
                val f = resolveLocalFile(entry.path)
                if (!f.isFile) {
                    sendJson(out, 404, JSONObject().put("ok", false).put("error", "本地音訊檔案不存在"))
                    return
                }
                totalLen = f.length()
                streamOpener = { FileInputStream(f) }
            }

            if (totalLen <= 0L) {
                sendJson(out, 404, JSONObject().put("ok", false).put("error", "無法讀取音訊檔案長度"))
                return
            }

            val range = parseHttpRangeHeader(rangeHeader, totalLen)
            val start = range?.first ?: 0L
            val end = range?.second ?: (totalLen - 1L)
            val contentLen = (end - start + 1L).coerceAtLeast(0L)
            val status = if (range != null) 206 else 200
            val statusText = if (status == 206) "Partial Content" else "OK"

            val hdr = StringBuilder()
            hdr.append("HTTP/1.1 $status $statusText\r\n")
            hdr.append("Content-Type: ${entry.mimeType.ifEmpty { guessMimeType(entry.format) }}\r\n")
            hdr.append("Accept-Ranges: bytes\r\n")
            hdr.append("Content-Length: $contentLen\r\n")
            if (status == 206) {
                hdr.append("Content-Range: bytes $start-$end/$totalLen\r\n")
            }
            hdr.append("Access-Control-Allow-Origin: *\r\n")
            if (dlnaHeaders) {
                hdr.append("transferMode.dlna.org: Streaming\r\n")
                hdr.append(
                    "contentFeatures.dlna.org: DLNA.ORG_OP=01;DLNA.ORG_CI=0;" +
                        "DLNA.ORG_FLAGS=01700000000000000000000000000000\r\n",
                )
            }
            hdr.append("Connection: close\r\n\r\n")
            out.write(hdr.toString().toByteArray(StandardCharsets.ISO_8859_1))

            if (headOnly) {
                out.flush()
                return
            }

            val input = streamOpener() ?: return
            input.use { stream ->
                var toSkip = start
                while (toSkip > 0L) {
                    val skipped = stream.skip(toSkip)
                    if (skipped <= 0L) {
                        if (stream.read() < 0) break
                        toSkip -= 1L
                    } else {
                        toSkip -= skipped
                    }
                }
                val buf = ByteArray(32 * 1024)
                var remaining = contentLen
                while (remaining > 0L) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val n = stream.read(buf, 0, toRead)
                    if (n <= 0) break
                    out.write(buf, 0, n)
                    remaining -= n.toLong()
                }
                out.flush()
            }
        } catch (_: Exception) {
            // Stream aborted by client
        }
    }

    private fun resolveLocalFile(raw: String): File {
        val clean = if (raw.startsWith("file://", ignoreCase = true)) {
            Uri.parse(raw).path ?: raw.removePrefix("file://")
        } else {
            raw
        }
        return File(clean)
    }

    private fun emitEvent(type: String, payload: JSONObject) {
        onEvent(
            JSONObject().apply {
                put("type", type)
                put("data", payload)
            },
        )
    }

    private fun pruneOldNonces() {
        val cutoff = System.currentTimeMillis() - 90_000L
        nonces.entries.removeIf { it.value < cutoff }
    }

    private fun persistTokens() {
        val arr = JSONArray()
        for ((token, peer) in authorizedTokens.entries) {
            arr.put(
                JSONObject().apply {
                    put("token", token)
                    put("deviceId", peer.deviceId)
                    put("deviceName", peer.deviceName)
                    put("platform", peer.platform)
                    put("hostIp", peer.hostIp)
                    put("lastSeenMs", peer.lastSeenMs)
                },
            )
        }
        prefs.edit().putString("authorized_tokens", arr.toString()).apply()
    }

    private fun loadPersistedTokens() {
        val raw = prefs.getString("authorized_tokens", null) ?: return
        runCatching {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val token = obj.optString("token").trim()
                val cid = obj.optString("deviceId").trim()
                if (token.isEmpty() || cid.isEmpty()) continue
                authorizedTokens[token] = PeerClient(
                    deviceId = cid,
                    deviceName = obj.optString("deviceName", "迷音裝置"),
                    platform = obj.optString("platform", "windows"),
                    hostIp = obj.optString("hostIp", ""),
                    port = 0,
                    lastSeenMs = obj.optLong("lastSeenMs", 0L),
                    online = false,
                )
            }
        }
    }

    private fun readHttpHeaderBytes(input: BufferedInputStream): ByteArray? {
        val out = ByteArrayOutputStream()
        var matched = 0
        while (out.size() < 64 * 1024) {
            val b = input.read()
            if (b < 0) return null
            out.write(b)
            matched = when {
                matched == 0 && b == 13 -> 1
                matched == 1 && b == 10 -> 2
                matched == 2 && b == 13 -> 3
                matched == 3 && b == 10 -> return out.toByteArray().copyOfRange(0, out.size() - 4)
                b == 13 -> 1
                else -> 0
            }
        }
        return null
    }

    private fun sendJson(out: OutputStream, status: Int, json: JSONObject) {
        sendRaw(out, status, "application/json; charset=utf-8", json.toString().toByteArray(StandardCharsets.UTF_8))
    }

    private fun sendRaw(out: OutputStream, status: Int, contentType: String, body: ByteArray) {
        val reason = when (status) {
            200 -> "OK"
            204 -> "No Content"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            503 -> "Service Unavailable"
            else -> "Error"
        }
        val hdr = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${body.size}\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Headers: Authorization, Content-Type, X-File-Name, X-Melune-Filename, X-Melune-Host-Port, X-Melune-Host-Device-Id, X-Melune-Host-Device-Name, X-Melune-Host-Platform, X-Melune-Account-Fp, X-Melune-Host-Pin, X-Melune-Client-Playback\r\n" +
            "Access-Control-Allow-Methods: GET, POST, OPTIONS, HEAD\r\n" +
            "Connection: close\r\n\r\n"
        out.write(hdr.toByteArray(StandardCharsets.ISO_8859_1))
        if (body.isNotEmpty()) out.write(body)
        out.flush()
    }

    private fun parseQuery(raw: String): Map<String, String> {
        if (raw.isEmpty()) return emptyMap()
        val out = HashMap<String, String>()
        for (pair in raw.split('&')) {
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = runCatching { URLDecoder.decode(pair.substring(0, eq), "UTF-8") }.getOrDefault(pair.substring(0, eq))
                val v = runCatching { URLDecoder.decode(pair.substring(eq + 1), "UTF-8") }.getOrDefault(pair.substring(eq + 1))
                out[k] = v
            }
        }
        return out
    }

    private fun buildDefaultDeviceName(plat: String): String {
        val model = Build.MODEL?.trim().orEmpty()
        val suffix = if (plat == "android-tablet") "迷音平板" else "迷音手機"
        return if (model.isNotEmpty()) "$model · $suffix" else suffix
    }

    companion object {
        private const val PREFS_NAME = "melune_connect_host_v1"
        private const val DEFAULT_HTTP_PORT = 43828
        private const val DISCOVERY_UDP_PORT = 43827
        private const val CLIENT_ONLINE_TIMEOUT_MS = 12_000L

        private val rng = SecureRandom()

        fun detectAndroidPlatform(smallestScreenWidthDp: Int): String {
            return if (smallestScreenWidthDp >= 600) "android-tablet" else "android-phone"
        }

        fun computeAccountFingerprint(accountSecret: String): String {
            val clean = accountSecret.trim()
            if (clean.isEmpty()) return ""
            val md = MessageDigest.getInstance("SHA-256")
            val digest = md.digest("melune-fp-v1:$clean".toByteArray(StandardCharsets.UTF_8))
            return bytesToHex(digest).substring(0, 24)
        }

        fun computeAutoAuthProof(accountSecret: String, nonce: String, clientDeviceId: String): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(accountSecret.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
            val sig = mac.doFinal("$nonce:$clientDeviceId".toByteArray(StandardCharsets.UTF_8))
            return bytesToHex(sig)
        }

        fun constantTimeEquals(a: String, b: String): Boolean {
            if (a.length != b.length) return false
            var diff = 0
            for (i in a.indices) {
                diff = diff or (a[i].code xor b[i].code)
            }
            return diff == 0
        }

        fun parseHttpRangeHeader(rangeHeader: String?, totalLength: Long): Pair<Long, Long>? {
            if (rangeHeader.isNullOrBlank() || totalLength <= 0L) return null
            val clean = rangeHeader.trim()
            if (!clean.startsWith("bytes=", ignoreCase = true)) return null
            val spec = clean.substring(6).substringBefore(',').trim()
            val dash = spec.indexOf('-')
            if (dash < 0) return null
            val startStr = spec.substring(0, dash).trim()
            val endStr = spec.substring(dash + 1).trim()
            val start: Long
            val end: Long
            if (startStr.isEmpty()) {
                val suffix = endStr.toLongOrNull() ?: return null
                if (suffix <= 0L) return null
                start = (totalLength - suffix).coerceAtLeast(0L)
                end = totalLength - 1L
            } else {
                start = startStr.toLongOrNull() ?: return null
                if (start < 0L || start >= totalLength) return null
                end = if (endStr.isEmpty()) {
                    totalLength - 1L
                } else {
                    (endStr.toLongOrNull() ?: (totalLength - 1L)).coerceIn(start, totalLength - 1L)
                }
            }
            return Pair(start, end)
        }

        fun isPreferredLanInterfaceName(rawName: String?): Boolean {
            val name = rawName?.trim()?.lowercase().orEmpty()
            if (name.isEmpty()) return false
            val blockedPrefixes = listOf("lo", "tun", "tap", "ppp", "rmnet", "ccmni", "pdp", "dummy", "utun", "wg", "ipsec", "v4-rmnet")
            return blockedPrefixes.none { name.startsWith(it) }
        }

        fun detectLocalLanIpv4(): String {
            return try {
                var preferred = ""
                var secondary = ""
                var fallback = "127.0.0.1"
                val ifaces = NetworkInterface.getNetworkInterfaces() ?: return fallback
                while (ifaces.hasMoreElements()) {
                    val iface = ifaces.nextElement()
                    if (!iface.isUp || iface.isLoopback) continue
                    val ifName = iface.name.orEmpty().lowercase()
                    if (!isPreferredLanInterfaceName(ifName)) continue
                    val isWifiOrEth = ifName.startsWith("wlan") || ifName.startsWith("eth") || ifName.startsWith("en") || ifName.startsWith("ap")
                    val addrs = iface.inetAddresses
                    while (addrs.hasMoreElements()) {
                        val addr = addrs.nextElement()
                        if (addr is Inet4Address && !addr.isLoopbackAddress) {
                            val host = addr.hostAddress.orEmpty()
                            val isPrivateLan = host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("172.")
                            if (isWifiOrEth && isPrivateLan) {
                                preferred = host
                                break
                            }
                            if (isPrivateLan && secondary.isEmpty()) secondary = host
                            if (fallback == "127.0.0.1" && host.isNotEmpty()) fallback = host
                        }
                    }
                    if (preferred.isNotEmpty()) break
                }
                when {
                    preferred.isNotEmpty() -> preferred
                    secondary.isNotEmpty() -> secondary
                    else -> fallback
                }
            } catch (_: Exception) {
                "127.0.0.1"
            }
        }

        private fun guessMimeType(format: String): String = when (format.uppercase()) {
            "FLAC" -> "audio/flac"
            "MP3" -> "audio/mpeg"
            "M4A", "AAC", "ALAC" -> "audio/mp4"
            "WAV" -> "audio/wav"
            "OGG" -> "audio/ogg"
            "OPUS" -> "audio/opus"
            "DSF", "DFF", "DSD" -> "audio/dsd"
            else -> "application/octet-stream"
        }

        private fun generatePin(): String = String.format("%06d", rng.nextInt(1_000_000))

        private fun randomHex(byteCount: Int): String {
            val bytes = ByteArray(byteCount)
            rng.nextBytes(bytes)
            return bytesToHex(bytes)
        }

        private fun bytesToHex(bytes: ByteArray): String {
            val sb = StringBuilder(bytes.size * 2)
            for (b in bytes) {
                sb.append(String.format("%02x", b.toInt() and 0xFF))
            }
            return sb.toString()
        }

        private fun defaultSnapshotJson(): JSONObject = JSONObject().apply {
            put("title", "")
            put("artist", "")
            put("album", "")
            put("coverUrl", "")
            put("isPlaying", false)
            put("positionMs", 0L)
            put("durationMs", 0L)
            put("volume", 1.0)
            put("playMode", "sequence")
            put("isFavorite", false)
            put("lyricLine", "")
            put("nextLyricLine", "")
            put("qualityLabel", "")
            put("queueJson", "[]")
            put("currentIndex", -1)
            put("statsJson", "")
        }
    }
}
