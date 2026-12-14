package com.xhd2005.puretone.player

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.TreeMap

data class NativeKugouSession(
    val dfid: String = "-",
    val mid: String = "",
    val userid: String = "",
    val token: String = "",
    val vipToken: String = "",
    val vipType: Int = 0,
    val quality: String = "320",
    val fmMode: String = "normal",
    val fmPoolId: Int = 0,
    val fmStationId: String = "",
    val fmStationType: Int = 2,
) {
    fun hasValidDeviceIdentity(): Boolean = mid.isNotBlank()
}

data class NativeCatalogTrack(
    val id: String,
    val hash: String,
    val hash320: String = "",
    val hashFlac: String = "",
    val hashHigh: String = "",
    val title: String,
    val artist: String,
    val album: String = "",
    val coverUrl: String? = null,
    val durationMs: Long = 0L,
    val albumId: String = "",
    val mixSongId: Long = 0L,
    val resolvedUrl: String = "",
) {
    fun toMetadataPayload(): TrackMetadataPayload = TrackMetadataPayload(
        title = title.ifBlank { "未知歌曲" },
        artist = artist.ifBlank { "未知歌手" },
        album = album,
        coverUrl = coverUrl,
        durationMs = durationMs,
    )
}

data class ResolvedNativeStream(
    val url: String,
    val quality: String,
    val cacheKey: String?,
    val durationMs: Long,
    val isTrial: Boolean,
)

/**
 * Pure-Kotlin autonomous KuGou playback URL & Personal FM resolver.
 * Runs exclusively inside [EchoPlaybackService] over OkHttp when background WebView JS
 * is frozen or throttled by aggressive OEM ROMs (ColorOS Hans, OriginOS, HyperOS, etc.),
 * keeping playlists and Personal FM playing indefinitely with zero WebView dependency.
 *
 * Resolution chain:
 *   0a. Local audio URI (`content://` / `file://`) -> 0ms offline
 *   0b. Media3 SimpleCache offline hit (official + previously unblocked tracks) -> 0ms offline
 *   1.  `/v2/get_res_privilege/lite` real quality hash enrichment (when higher-tier hashes missing)
 *   2.  `/v5/url` across quality tiers + empty-quality fallback (with Doze transient socket retry)
 *   3.  `/v6/priv_url` multi-quality fallback
 *
 * Security boundary: session credentials exist ONLY in process RAM (never persisted plaintext).
 */
object NativeTrackResolver {

    const val LITE_APPID = "3116"
    const val LITE_CLIENTVER = "11621"
    const val STD_APPID = "1005"
    const val STD_CLIENTVER = "12029"

    private const val LITE_ANDROID_SALT = "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA"
    private const val STD_ANDROID_SALT = "OIlwieks28dk2k092lksi2UIkp"
    private const val LITE_KEY_SALT = "185672dd44712f60bb1736df5a377e82"
    private const val STD_KEY_SALT = "57ae12eb6890223e355ccfcb74edf70d"
    private const val GATEWAY_BASE = "https://gateway.kugou.com"
    private const val DEFAULT_UA = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi"
    private const val DFID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    private val secureRandom = SecureRandom()

    private val CACHE_BUCKETS = listOf("official", "kugou-alt", "kuwo", "joox", "bilibili", "unblock")

    fun ensureDfid(rawDfid: String?): String {
        val clean = rawDfid?.trim().orEmpty()
        if (clean.length >= 16 && clean != "-") return clean
        val sb = StringBuilder(24)
        for (i in 0 until 24) {
            sb.append(DFID_ALPHABET[secureRandom.nextInt(DFID_ALPHABET.length)])
        }
        return sb.toString()
    }

    fun md5Hex(input: String): String {
        val digest = MessageDigest.getInstance("MD5").digest(input.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            val v = b.toInt() and 0xFF
            if (v < 0x10) sb.append('0')
            sb.append(Integer.toHexString(v))
        }
        return sb.toString()
    }

    /**
     * Exact byte-for-byte Kotlin equivalent of `signKey()` in KuGouMusicApi `util/helper.js`.
     */
    fun signKey(
        hash: String,
        mid: String,
        userid: String = "0",
        appid: String = LITE_APPID,
        isLite: Boolean = true,
    ): String {
        val salt = if (isLite) LITE_KEY_SALT else STD_KEY_SALT
        val safeUid = userid.ifBlank { "0" }
        return md5Hex("${hash}${salt}${appid}${mid}${safeUid}")
    }

    /**
     * Exact byte-for-byte Kotlin equivalent of `signParamsKey()` in KuGouMusicApi `util/helper.js`.
     */
    fun signParamsKey(
        data: String,
        appid: String = LITE_APPID,
        clientver: String = LITE_CLIENTVER,
        isLite: Boolean = true,
    ): String {
        val salt = if (isLite) LITE_ANDROID_SALT else STD_ANDROID_SALT
        return md5Hex("${appid}${salt}${clientver}${data}")
    }

    /**
     * Exact byte-for-byte Kotlin equivalent of `signatureAndroidParams()` in KuGouMusicApi `util/helper.js`.
     */
    fun signatureAndroidParams(
        params: Map<String, String>,
        body: String = "",
        isLite: Boolean = true,
    ): String {
        val salt = if (isLite) LITE_ANDROID_SALT else STD_ANDROID_SALT
        val sorted = TreeMap<String, String>(params)
        val joined = buildString {
            for ((k, v) in sorted) {
                append(k)
                append('=')
                append(v)
            }
        }
        return md5Hex("${salt}${joined}${body}${salt}")
    }

    fun buildQualityFallbackOrder(preferredQuality: String, track: NativeCatalogTrack): List<Pair<String, String>> {
        val cleanPref = preferredQuality.trim().lowercase()
        val baseHash = track.hash.trim()
        val h320 = track.hash320.trim().ifEmpty { baseHash }
        val hFlac = track.hashFlac.trim().ifEmpty { baseHash }
        val hHigh = track.hashHigh.trim().ifEmpty { hFlac }

        val ordered = mutableListOf<Pair<String, String>>()
        fun addTier(q: String, h: String) {
            if (h.length < 16) return
            if (ordered.none { it.first == q && it.second.equals(h, ignoreCase = true) }) {
                ordered.add(q to h)
            }
        }

        when (cleanPref) {
            "high" -> {
                if (track.hashHigh.trim().length >= 16) addTier("high", hHigh)
                if (track.hashFlac.trim().length >= 16) addTier("flac", hFlac)
                addTier("320", h320)
                addTier("128", baseHash)
            }
            "flac" -> {
                if (track.hashFlac.trim().length >= 16) addTier("flac", hFlac)
                addTier("320", h320)
                addTier("128", baseHash)
            }
            "320" -> {
                addTier("320", h320)
                addTier("128", baseHash)
            }
            else -> {
                addTier("128", baseHash)
                if (h320 != baseHash) addTier("320", h320)
            }
        }
        return ordered
    }

    fun buildNativeCacheKey(track: NativeCatalogTrack, quality: String, isTrial: Boolean): String? {
        if (isTrial) return null
        val key = track.hash.trim().lowercase().ifEmpty { track.id.trim().lowercase() }
        if (key.isEmpty()) return null
        return "v2:$key:$quality:official"
    }

    fun buildCandidateCacheKeys(track: NativeCatalogTrack, preferredQuality: String): List<Pair<String, String>> {
        val baseKey = track.hash.trim().lowercase().ifEmpty { track.id.trim().lowercase() }
        if (baseKey.isEmpty()) return emptyList()
        val cleanPref = preferredQuality.trim().lowercase().ifEmpty { "320" }
        val qualities = linkedSetOf(cleanPref, "high", "flac", "320", "128")
        val out = ArrayList<Pair<String, String>>(qualities.size * CACHE_BUCKETS.size)
        for (q in qualities) {
            for (bucket in CACHE_BUCKETS) {
                out.add(q to "v2:$baseKey:$q:$bucket")
            }
        }
        return out
    }

    fun findCachedStreamForTrack(
        appContext: Context?,
        track: NativeCatalogTrack,
        preferredQuality: String,
    ): ResolvedNativeStream? {
        val ctx = appContext ?: return null
        val candidates = buildCandidateCacheKeys(track, preferredQuality)
        for ((q, key) in candidates) {
            if (EchoPlaybackService.isTrackCached(ctx, key)) {
                return ResolvedNativeStream(
                    url = "https://melune.local.cache/${URLEncoder.encode(key, "UTF-8")}",
                    quality = q,
                    cacheKey = key,
                    durationMs = track.durationMs,
                    isTrial = false,
                )
            }
        }
        return null
    }

    fun resolveFreshTrackUrl(
        client: OkHttpClient,
        track: NativeCatalogTrack,
        session: NativeKugouSession,
        appContext: Context? = null,
        allowTrial: Boolean = false,
    ): ResolvedNativeStream? {
        // 0a. Local content:// or file:// URIs resolve at 0ms offline without network
        val directLocal = track.resolvedUrl.trim()
        if (EchoPlaybackService.isLocalAudioUri(directLocal)) {
            return ResolvedNativeStream(
                url = directLocal,
                quality = "local",
                cacheKey = null,
                durationMs = track.durationMs,
                isTrial = false,
            )
        }

        // Local catalog tracks must play the file itself. Without a usable
        // local URI, refuse online matching entirely (never substitute a
        // matched stream for a local file, even for the same song).
        val looksLocal = track.id.startsWith("local_") || track.id.startsWith("local:") ||
            track.hash.startsWith("local_") || track.hash.startsWith("local:")
        if (looksLocal) return null

        // 0b. Local SimpleCache offline hit (covers both official & previously unblocked VIP tracks!)
        findCachedStreamForTrack(appContext, track, session.quality)?.let { return it }

        if (!session.hasValidDeviceIdentity()) return null

        // 1. Enrich missing quality hashes via /v2/get_res_privilege/lite when higher quality is requested
        val enrichedTrack = if (track.hash.trim().length >= 16 &&
            (session.quality.equals("high", true) ||
                session.quality.equals("flac", true) ||
                session.quality.equals("320", true)) &&
            track.hashFlac.isBlank() &&
            track.hash320.isBlank()
        ) {
            fetchPrivilegeLiteHashes(client, track, session)
        } else {
            track
        }

        val tiers = buildQualityFallbackOrder(session.quality, enrichedTrack)
        if (tiers.isEmpty()) return null

        var trialFallback: ResolvedNativeStream? = null

        // 2a. Prioritize `/v6/priv_url` for VIP Hi-Res / FLAC (honors vip_token + indexed qualities array!)
        val wantsLossless = session.quality.equals("high", true) || session.quality.equals("flac", true)
        if (wantsLossless && tiers.isNotEmpty()) {
            val bestTier = tiers.first()
            val v6Priority = requestV6PrivUrl(client, enrichedTrack, bestTier.second, bestTier.first, session)
            if (v6Priority != null) {
                if (!v6Priority.isTrial) return v6Priority
                if (trialFallback == null) trialFallback = v6Priority
            }
        }

        // 2b. Primary /v5/url attempts across quality tiers
        for ((tierQuality, tierHash) in tiers) {
            val stream = requestV5TrackUrl(client, enrichedTrack, tierHash, tierQuality, session) ?: continue
            if (!stream.isTrial) return stream
            if (trialFallback == null) trialFallback = stream
        }

        // 2c. Empty-quality /v5/url fallback
        if (enrichedTrack.hash.trim().length >= 16) {
            val emptyQ = requestV5TrackUrl(client, enrichedTrack, enrichedTrack.hash.trim(), "", session)
            if (emptyQ != null) {
                if (!emptyQ.isTrial) return emptyQ
                if (trialFallback == null) trialFallback = emptyQ
            }
        }

        // 2d. Official KuGou Concept favorite-page unlock (`ppage_id=356753938`) for favorited no-copyright tracks
        if (enrichedTrack.hash.trim().length >= 16) {
            val favUnlock = requestV5TrackUrl(
                client,
                enrichedTrack,
                enrichedTrack.hash.trim(),
                "",
                session,
                ppageIdOverride = "356753938",
            )
            if (favUnlock != null && !favUnlock.isTrial) {
                return favUnlock
            }
        }

        // 3. Secondary /v6/priv_url fallback when not already tried above
        if (!wantsLossless) {
            val bestTier = tiers.first()
            val v6Stream = requestV6PrivUrl(client, enrichedTrack, bestTier.second, bestTier.first, session)
            if (v6Stream != null) {
                if (!v6Stream.isTrial) return v6Stream
                if (trialFallback == null) trialFallback = v6Stream
            }
        }

        return if (allowTrial) trialFallback else null
    }

    private fun executeWithTransientRetry(
        client: OkHttpClient,
        request: Request,
        maxRetries: Int = 2,
    ): String? {
        val backoffMs = longArrayOf(800L, 1800L)
        for (attempt in 0..maxRetries) {
            try {
                client.newCall(request).execute().use { res ->
                    if (res.isSuccessful) {
                        val raw = res.body?.string().orEmpty()
                        if (raw.isNotBlank()) return raw
                    }
                    if (res.code in 400..499) {
                        return null
                    }
                }
            } catch (_: IOException) {
                if (attempt == 0) {
                    try {
                        client.connectionPool.evictAll()
                    } catch (_: Exception) {
                    }
                }
            } catch (_: Exception) {
                return null
            }
            if (attempt < maxRetries) {
                try {
                    Thread.sleep(backoffMs[attempt.coerceAtMost(backoffMs.lastIndex)])
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    return null
                }
            }
        }
        return null
    }

    /**
     * Pure-Kotlin parser extracting `ogg_320_hash`, `ogg_128_hash`, and `relate_goods` hashes
     * from KuGou `/v2/get_res_privilege/lite` without requiring Android `org.json` runtime.
     */
    fun extractPrivilegeHashesFromJson(rawJson: String, fallbackTrack: NativeCatalogTrack): NativeCatalogTrack {
        if (rawJson.isBlank()) return fallbackTrack
        val hashFieldRe = Regex(""""hash"\s*:\s*"([0-9a-fA-F]{16,64})"""")
        val ogg320 = Regex(""""ogg_320_hash"\s*:\s*"([0-9a-fA-F]{16,64})"""").find(rawJson)?.groupValues?.getOrNull(1).orEmpty()
        val ogg128 = Regex(""""ogg_128_hash"\s*:\s*"([0-9a-fA-F]{16,64})"""").find(rawJson)?.groupValues?.getOrNull(1).orEmpty()

        var highHash = fallbackTrack.hashHigh.trim()
        var flacHash = fallbackTrack.hashFlac.trim()
        var mp3320Hash = fallbackTrack.hash320.trim()
        var base128Hash = fallbackTrack.hash.trim()

        val goodsStart = rawJson.indexOf("\"relate_goods\"")
        if (goodsStart >= 0) {
            val arrStart = rawJson.indexOf('[', goodsStart)
            if (arrStart >= 0) {
                // Scan top-level objects inside relate_goods array
                var depth = 0
                var objStart = -1
                var inStr = false
                var escaped = false
                for (i in arrStart + 1 until rawJson.length) {
                    val ch = rawJson[i]
                    if (inStr) {
                        if (escaped) {
                            escaped = false
                        } else if (ch == '\\') {
                            escaped = true
                        } else if (ch == '"') {
                            inStr = false
                        }
                        continue
                    }
                    when (ch) {
                        '"' -> inStr = true
                        '{' -> {
                            if (depth == 0) objStart = i
                            depth += 1
                        }
                        '}' -> {
                            depth -= 1
                            if (depth == 0 && objStart >= 0) {
                                val chunk = rawJson.substring(objStart, i + 1)
                                objStart = -1
                                val h = hashFieldRe.find(chunk)?.groupValues?.getOrNull(1).orEmpty()
                                if (h.length >= 16) {
                                    val sizeZero = Regex(""""filesize"\s*:\s*0(?:\D|$)""").containsMatchIn(chunk)
                                    if (!sizeZero) {
                                        val lvl = Regex(""""level"\s*:\s*(\d+)""").find(chunk)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 0
                                        val q = Regex(""""quality"\s*:\s*"([^"]+)"""").find(chunk)?.groupValues?.getOrNull(1)?.lowercase().orEmpty()
                                        val ext = Regex(""""extname"\s*:\s*"([^"]+)"""").find(chunk)?.groupValues?.getOrNull(1)?.lowercase().orEmpty()
                                        if (highHash.isEmpty() && (lvl == 6 || q == "high") && ext != "mp3" && ext != "ogg") {
                                            highHash = h
                                        } else if (flacHash.isEmpty() && (lvl == 5 || q == "flac") && ext != "mp3" && ext != "ogg") {
                                            flacHash = h
                                        } else if (mp3320Hash.isEmpty() && (lvl == 4 || q == "320")) {
                                            mp3320Hash = h
                                        } else if (base128Hash.isEmpty() && (lvl == 2 || q == "128")) {
                                            base128Hash = h
                                        }
                                    }
                                }
                            }
                        }
                        ']' -> if (depth == 0) break
                    }
                }
            }
        }

        val resolved320 = ogg320.ifEmpty { mp3320Hash }
        val resolvedBase = base128Hash.ifEmpty { ogg128 }
        return fallbackTrack.copy(
            hash = resolvedBase.ifEmpty { fallbackTrack.hash },
            hash320 = if (resolved320.equals(resolvedBase, true)) "" else resolved320,
            hashFlac = if (flacHash.equals(resolvedBase, true) || flacHash.equals(resolved320, true)) "" else flacHash,
            hashHigh = if (highHash.equals(resolvedBase, true) || highHash.equals(flacHash, true)) "" else highHash,
        )
    }

    private fun fetchPrivilegeLiteHashes(
        client: OkHttpClient,
        track: NativeCatalogTrack,
        session: NativeKugouSession,
    ): NativeCatalogTrack {
        return try {
            val cleanHash = track.hash.trim().lowercase()
            if (cleanHash.length < 16) return track
            val dfid = ensureDfid(session.dfid)
            val mid = session.mid.trim()
            val userid = session.userid.trim()
            val token = session.token.trim()
            val clienttime = (System.currentTimeMillis() / 1000L).toString()

            val bodyJson = JSONObject().apply {
                put("appid", LITE_APPID.toInt())
                put("area_code", 1)
                put("behavior", "play")
                put("clientver", LITE_CLIENTVER.toInt())
                put("need_hash_offset", 1)
                put("relate", 1)
                put("support_verify", 1)
                put(
                    "resource",
                    JSONArray().put(
                        JSONObject().apply {
                            put("type", "audio")
                            put("page_id", 0)
                            put("hash", cleanHash)
                            put("album_id", track.albumId.toLongOrNull() ?: 0L)
                        },
                    ),
                )
                put(
                    "qualities",
                    JSONArray(listOf("128", "320", "flac", "high")),
                )
            }
            val bodyStr = bodyJson.toString()

            val params = LinkedHashMap<String, String>()
            params["dfid"] = dfid
            params["mid"] = mid
            params["uuid"] = "-"
            params["appid"] = LITE_APPID
            params["clientver"] = LITE_CLIENTVER
            params["clienttime"] = clienttime
            if (token.isNotEmpty()) params["token"] = token
            if (userid.isNotEmpty() && userid != "0") params["userid"] = userid
            params["signature"] = signatureAndroidParams(params, bodyStr, isLite = true)

            val query = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            val req = Request.Builder()
                .url("$GATEWAY_BASE/v2/get_res_privilege/lite?$query")
                .post(bodyStr.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .header("User-Agent", DEFAULT_UA)
                .header("x-router", "media.store.kugou.com")
                .header("dfid", dfid)
                .header("mid", mid)
                .header("clienttime", clienttime)
                .header("kg-rc", "1")
                .header("kg-thash", "5d816a0")
                .header("kg-rec", "1")
                .header("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F")
                .build()

            val raw = executeWithTransientRetry(client, req, maxRetries = 1) ?: return track
            extractPrivilegeHashesFromJson(raw, track)
        } catch (_: Exception) {
            track
        }
    }

    private fun requestV5TrackUrl(
        client: OkHttpClient,
        track: NativeCatalogTrack,
        targetHash: String,
        quality: String,
        session: NativeKugouSession,
        ppageIdOverride: String? = null,
    ): ResolvedNativeStream? {
        return try {
            val cleanHash = targetHash.trim().lowercase()
            val dfid = ensureDfid(session.dfid)
            val mid = session.mid.trim()
            val userid = session.userid.trim()
            val token = session.token.trim()
            val clienttime = (System.currentTimeMillis() / 1000L).toString()

            val params = LinkedHashMap<String, String>()
            params["dfid"] = dfid
            params["mid"] = mid
            params["uuid"] = "-"
            params["appid"] = LITE_APPID
            params["clientver"] = "11430"
            params["clienttime"] = clienttime
            if (token.isNotEmpty()) params["token"] = token
            if (userid.isNotEmpty() && userid != "0") params["userid"] = userid
            params["album_id"] = (track.albumId.toLongOrNull() ?: 0L).toString()
            params["area_code"] = "1"
            params["hash"] = cleanHash
            params["ssa_flag"] = "is_fromtrack"
            params["version"] = "11430"
            params["page_id"] = "967177915"
            params["quality"] = quality.ifBlank { "128" }
            params["album_audio_id"] = track.mixSongId.coerceAtLeast(0L).toString()
            params["behavior"] = "play"
            params["pid"] = "411"
            params["cmd"] = "26"
            params["pidversion"] = "3001"
            params["IsFreePart"] = "0"
            params["ppage_id"] = ppageIdOverride ?: "356753938,823673182,96748519"
            params["cdnBackup"] = "1"
            params["module"] = ""
            params["key"] = signKey(cleanHash, mid, userid.ifEmpty { "0" }, LITE_APPID, isLite = true)
            params["signature"] = signatureAndroidParams(params, "", isLite = true)

            val query = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            val req = Request.Builder()
                .url("$GATEWAY_BASE/v5/url?$query")
                .get()
                .header("User-Agent", DEFAULT_UA)
                .header("x-router", "trackercdn.kugou.com")
                .header("dfid", dfid)
                .header("mid", mid)
                .header("clienttime", clienttime)
                .header("kg-rc", "1")
                .header("kg-thash", "5d816a0")
                .header("kg-rec", "1")
                .header("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F")
                .build()

            val raw = executeWithTransientRetry(client, req, maxRetries = 2) ?: return null
            parseV5UrlResponse(raw, track, quality.ifBlank { "128" })
        } catch (_: Exception) {
            null
        }
    }

    private fun requestV6PrivUrl(
        client: OkHttpClient,
        track: NativeCatalogTrack,
        targetHash: String,
        preferredQuality: String,
        session: NativeKugouSession,
    ): ResolvedNativeStream? {
        return try {
            val cleanHash = targetHash.trim().lowercase()
            val dfid = ensureDfid(session.dfid)
            val mid = session.mid.trim()
            val userid = session.userid.trim().ifEmpty { "0" }
            val token = session.token.trim()
            val nowMs = System.currentTimeMillis()
            val clienttime = (nowMs / 1000L).toString()

            val bodyJson = JSONObject().apply {
                put("area_code", "1")
                put("behavior", "play")
                put("qualities", JSONArray(listOf("128", "320", "flac", "high")))
                put(
                    "resource",
                    JSONObject().apply {
                        if (track.mixSongId > 0L) put("album_audio_id", track.mixSongId)
                        put("collect_list_id", "3")
                        put("collect_time", nowMs)
                        put("hash", cleanHash)
                        put("id", 0)
                        put("page_id", 1)
                        put("type", "audio")
                    },
                )
                put("token", token)
                put(
                    "tracker_param",
                    JSONObject().apply {
                        put("all_m", 1)
                        put("auth", "")
                        put("is_free_part", 0)
                        put("key", signKey(cleanHash, mid, userid, LITE_APPID, isLite = true))
                        put("module_id", 0)
                        put("need_climax", 1)
                        put("need_xcdn", 1)
                        put("open_time", "")
                        put("pid", "411")
                        put("pidversion", "3001")
                        put("priv_vip_type", "6")
                        put("viptoken", session.vipToken.trim())
                    },
                )
                put("userid", userid)
                put("vip", if (session.vipType > 0) session.vipType else if (session.vipToken.isNotBlank()) 6 else 0)
            }
            val bodyStr = bodyJson.toString()

            val params = LinkedHashMap<String, String>()
            params["dfid"] = dfid
            params["mid"] = mid
            params["uuid"] = "-"
            params["appid"] = LITE_APPID
            params["clientver"] = LITE_CLIENTVER
            params["clienttime"] = clienttime
            if (token.isNotEmpty()) params["token"] = token
            if (userid.isNotEmpty() && userid != "0") params["userid"] = userid
            params["signature"] = signatureAndroidParams(params, bodyStr, isLite = true)

            val query = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            val req = Request.Builder()
                .url("$GATEWAY_BASE/v6/priv_url?$query")
                .post(bodyStr.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .header("User-Agent", DEFAULT_UA)
                .header("x-router", "tracker.kugou.com")
                .header("dfid", dfid)
                .header("mid", mid)
                .header("clienttime", clienttime)
                .header("kg-rc", "1")
                .header("kg-thash", "5d816a0")
                .header("kg-rec", "1")
                .header("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F")
                .build()

            val raw = executeWithTransientRetry(client, req, maxRetries = 1) ?: return null
            parseV6PrivUrlResponse(raw, track, preferredQuality.ifBlank { "128" })
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Pure-Kotlin parser for `/v6/priv_url` responses (works identically on Android & JVM tests).
     */
    fun parseV6PrivUrlResponse(
        rawJson: String,
        track: NativeCatalogTrack,
        preferredQuality: String,
    ): ResolvedNativeStream? {
        if (rawJson.isBlank()) return null
        val desiredIdx = when (preferredQuality.lowercase()) {
            "high" -> 3
            "flac" -> 2
            "320" -> 1
            else -> 0
        }
        val urlArrayMatch = Regex(""""url"\s*:\s*\[([^\]]*)\]""").find(rawJson)
        val indexedUrls: List<String> = if (urlArrayMatch != null) {
            Regex(""""([^"]*)"""")
                .findAll(urlArrayMatch.groupValues[1])
                .map { it.groupValues[1].replace("\\/", "/").trim() }
                .toList()
        } else {
            emptyList()
        }
        val chosenFromIndex: String? = if (indexedUrls.size > 1) {
            var idx = desiredIdx.coerceAtMost(indexedUrls.lastIndex)
            var found: String? = null
            while (idx >= 0) {
                val u = indexedUrls[idx]
                if (u.startsWith("http://", true) || u.startsWith("https://", true)) {
                    found = u
                    break
                }
                idx -= 1
            }
            found
        } else {
            indexedUrls.firstOrNull { it.startsWith("http://", true) || it.startsWith("https://", true) }
        }
        val chosen = chosenFromIndex ?: Regex(""""(https?://[^"\\]+\.(?:flac|ogg|mp3|m4a|aac|wav)[^"\\]*|https?://[^"\\]+/[^"\\]+)"""")
            .findAll(rawJson)
            .map { it.groupValues[1].replace("\\/", "/") }
            .firstOrNull { u ->
                !u.contains(".jpg", true) &&
                    !u.contains(".png", true) &&
                    !u.contains(".webp", true)
            } ?: return null
        val isFreeFlag = Regex(""""is_free_part"\s*:\s*1(?:\D|$)|"free_part"\s*:\s*1(?:\D|$)|"is_try_listen"\s*:\s*1(?:\D|$)""")
            .containsMatchIn(rawJson)
        val rawDur = Regex(""""(?:timeLength|timelength|duration)"\s*:\s*(\d+)""")
            .find(rawJson)?.groupValues?.getOrNull(1)?.toLongOrNull() ?: 0L
        val resolvedDurMs = when {
            rawDur <= 0L -> track.durationMs
            rawDur > 10_000L -> rawDur
            else -> rawDur * 1000L
        }
        val isTrialByDuration = track.durationMs >= 100_000L &&
            resolvedDurMs in 1L..75_000L &&
            (track.durationMs - resolvedDurMs) >= 30_000L
        val isTrial = isFreeFlag || isTrialByDuration
        return ResolvedNativeStream(
            url = chosen,
            quality = preferredQuality,
            cacheKey = buildNativeCacheKey(track, preferredQuality, isTrial),
            durationMs = resolvedDurMs,
            isTrial = isTrial,
        )
    }

    fun parseV5UrlResponse(
        rawJson: String,
        track: NativeCatalogTrack,
        quality: String,
    ): ResolvedNativeStream? {
        return try {
            val root = JSONObject(rawJson)
            val urls = mutableListOf<String>()
            fun collectUrls(arr: JSONArray?) {
                if (arr == null) return
                for (i in 0 until arr.length()) {
                    val u = arr.optString(i, "").trim()
                    if (u.startsWith("http://") || u.startsWith("https://")) {
                        urls.add(u)
                    }
                }
            }
            collectUrls(root.optJSONArray("url"))
            collectUrls(root.optJSONArray("backupUrl"))
            val dataObj = root.optJSONObject("data")
            if (dataObj != null) {
                collectUrls(dataObj.optJSONArray("url"))
                val playUrl = dataObj.optString("play_url", "").trim()
                if (playUrl.startsWith("http://") || playUrl.startsWith("https://")) {
                    urls.add(playUrl)
                }
            }
            val chosen = urls.firstOrNull() ?: return null

            val timeLenSec = root.optLong("timeLength", 0L).takeIf { it > 0L }
                ?: dataObj?.optLong("timelength", 0L)?.let { if (it > 10_000L) it / 1000L else it }
                ?: 0L
            val resolvedDurMs = if (timeLenSec > 0L) timeLenSec * 1000L else track.durationMs
            val isTrialByDuration = track.durationMs >= 100_000L &&
                resolvedDurMs in 1L..75_000L &&
                (track.durationMs - resolvedDurMs) >= 30_000L
            val isTrialByFlag = root.optInt("is_free_part", 0) == 1 ||
                root.optInt("free_part", 0) == 1 ||
                root.optInt("is_try_listen", 0) == 1 ||
                root.optInt("priv_status", 0) == 10
            val isTrial = isTrialByDuration || isTrialByFlag
            ResolvedNativeStream(
                url = chosen,
                quality = quality,
                cacheKey = buildNativeCacheKey(track, quality, isTrial),
                durationMs = resolvedDurMs,
                isTrial = isTrial,
            )
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Autonomously fetches the next Personal FM song batch directly from KuGou when
     * WebView JS is asleep/frozen during background FM playback.
     */
    fun fetchNextFmBatch(
        client: OkHttpClient,
        session: NativeKugouSession,
        lastTrack: NativeCatalogTrack? = null,
    ): List<NativeCatalogTrack> {
        if (!session.hasValidDeviceIdentity()) return emptyList()
        if (session.fmMode == "radio") return emptyList()
        return try {
            val dfid = ensureDfid(session.dfid)
            val mid = session.mid.trim()
            val userid = session.userid.trim()
            val token = session.token.trim()
            val nowMs = System.currentTimeMillis()
            val clienttimeSec = (nowMs / 1000L).toString()
            val mode = when (session.fmMode.trim().lowercase()) {
                "small", "peak" -> session.fmMode.trim().lowercase()
                else -> "normal"
            }

            val bodyJson = JSONObject().apply {
                put("appid", LITE_APPID.toInt())
                put("clienttime", nowMs)
                put("mid", mid)
                put("action", "play")
                put("recommend_source_locked", 0)
                put("song_pool_id", session.fmPoolId.coerceIn(0, 2))
                put("callerid", 0)
                put("m_type", 1)
                put("platform", "ios")
                put("area_code", 1)
                put("remain_songcnt", 1)
                put("clientver", LITE_CLIENTVER.toInt())
                put("is_overplay", 0)
                put("mode", mode)
                put("fakem", "ca981cfc583a4c37f28d2d49000013c16a0a")
                put("key", signParamsKey(nowMs.toString(), LITE_APPID, LITE_CLIENTVER, isLite = true))
                val uidNum = userid.toLongOrNull() ?: 0L
                if (uidNum > 0L) {
                    put("userid", uidNum)
                    put("kguid", uidNum)
                }
                if (token.isNotEmpty()) put("token", token)
                if (session.vipType > 0) put("vip_type", session.vipType)
                if (lastTrack != null && lastTrack.hash.isNotBlank()) {
                    put("hash", lastTrack.hash)
                }
            }
            val bodyStr = bodyJson.toString()

            val params = LinkedHashMap<String, String>()
            params["dfid"] = dfid
            params["mid"] = mid
            params["uuid"] = "-"
            params["appid"] = LITE_APPID
            params["clientver"] = LITE_CLIENTVER
            params["clienttime"] = clienttimeSec
            if (token.isNotEmpty()) params["token"] = token
            if (userid.isNotEmpty() && userid != "0") params["userid"] = userid
            params["signature"] = signatureAndroidParams(params, bodyStr, isLite = true)

            val query = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            val req = Request.Builder()
                .url("$GATEWAY_BASE/v2/personal_recommend?$query")
                .post(bodyStr.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .header("User-Agent", DEFAULT_UA)
                .header("x-router", "persnfm.service.kugou.com")
                .header("dfid", dfid)
                .header("mid", mid)
                .header("clienttime", clienttimeSec)
                .header("kg-rc", "1")
                .header("kg-thash", "5d816a0")
                .header("kg-rec", "1")
                .header("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F")
                .build()

            val raw = executeWithTransientRetry(client, req, maxRetries = 2) ?: return emptyList()
            parsePersonalFmResponse(raw)
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun parsePersonalFmResponse(rawJson: String): List<NativeCatalogTrack> {
        return try {
            val root = JSONObject(rawJson)
            val data = root.optJSONObject("data") ?: root
            val list = data.optJSONArray("song_list")
                ?: data.optJSONArray("list")
                ?: data.optJSONArray("info")
                ?: return emptyList()
            val out = ArrayList<NativeCatalogTrack>(list.length())
            for (i in 0 until list.length()) {
                val item = list.optJSONObject(i) ?: continue
                val hash = item.optString("hash", "").trim()
                    .ifEmpty { item.optString("Hash", "").trim() }
                    .ifEmpty { item.optString("audio_hash", "").trim() }
                if (hash.length < 16) continue
                val rawTitle = item.optString("songname", "").trim()
                    .ifEmpty { item.optString("name", "").trim() }
                    .ifEmpty { item.optString("ori_audio_name", "").trim() }
                    .ifEmpty { item.optString("filename", "").trim() }
                val rawArtist = item.optString("author_name", "").trim()
                    .ifEmpty { item.optString("singername", "").trim() }
                val title = if (rawArtist.isNotEmpty() && rawTitle.startsWith("$rawArtist - ")) {
                    rawTitle.removePrefix("$rawArtist - ").trim()
                } else {
                    rawTitle.ifEmpty { "未知歌曲" }
                }
                val artist = rawArtist.ifEmpty { "未知歌手" }
                val album = item.optString("album_name", "").trim()
                val cover = item.optString("sizable_cover", "").trim()
                    .ifEmpty { item.optString("union_cover", "").trim() }
                    .ifEmpty { item.optString("cover", "").trim() }
                    .replace("{size}", "400")
                    .takeIf { it.isNotBlank() }
                val rawDur = item.optLong("time_length", 0L).takeIf { it > 0L }
                    ?: item.optLong("timelength", 0L).takeIf { it > 0L }
                    ?: item.optLong("duration", 0L)
                val durMs = when {
                    rawDur <= 0L -> 0L
                    rawDur > 10_000L -> rawDur
                    else -> rawDur * 1000L
                }
                val albumId = item.optString("album_id", "").trim()
                val mixSongId = item.optLong("album_audio_id", 0L).takeIf { it > 0L }
                    ?: item.optLong("mixsongid", 0L)
                out.add(
                    NativeCatalogTrack(
                        id = "kg_${hash.lowercase()}",
                        hash = hash,
                        hash320 = item.optString("hash_320", "").trim().ifEmpty { item.optString("320hash", "").trim() },
                        hashFlac = item.optString("hash_flac", "").trim().ifEmpty { item.optString("sqhash", "").trim() },
                        hashHigh = item.optString("hash_high", "").trim().ifEmpty { item.optString("highhash", "").trim() },
                        title = title,
                        artist = artist,
                        album = album,
                        coverUrl = cover,
                        durationMs = durMs,
                        albumId = albumId,
                        mixSongId = mixSongId,
                    ),
                )
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }
}
