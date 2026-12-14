package com.xhd2005.puretone.player

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.util.concurrent.TimeUnit

/**
 * Manages downloaded and locally imported `.irs` / `.wav` spatial impulse files inside
 * `context.filesDir/spatial_irs/` with strict RIFF WAVE validation.
 */
internal class SpatialEffectRepository(context: Context) {

    data class CachedSpatialEffect(
        val id: String,
        val name: String,
        val source: String,
        val fileName: String,
        val sizeBytes: Long,
        val addedAt: Long,
    )

    private val rootDir = File(context.applicationContext.filesDir, "spatial_irs").apply { mkdirs() }
    private val indexFile = File(rootDir, "index.json")

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    @Synchronized
    fun listCached(): List<CachedSpatialEffect> {
        val entries = readIndexLocked()
        return entries.filter { File(rootDir, it.fileName).isFile }
    }

    @Synchronized
    fun readCachedBytes(id: String): ByteArray? {
        val cleanId = sanitizeId(id)
        if (cleanId.isEmpty()) return null
        val file = File(rootDir, "$cleanId.irs")
        if (!file.isFile) return null
        return try {
            file.readBytes()
        } catch (_: Exception) {
            null
        }
    }

    fun getOrDownloadBytes(
        id: String,
        name: String,
        source: String,
        url: String?,
        fallbackUrls: List<String> = emptyList(),
    ): ByteArray? {
        readCachedBytes(id)?.let { return it }
        val candidates = LinkedHashSet<String>()
        if (!url.isNullOrBlank()) candidates.add(normalizeUrl(url))
        for (fb in fallbackUrls) {
            if (fb.isNotBlank()) candidates.add(normalizeUrl(fb))
        }
        val validCandidates = candidates.filter { isAllowedUrl(it) }
        if (validCandidates.isEmpty()) return null

        var lastError: Exception? = null
        for (cleanUrl in validCandidates) {
            try {
                val req = Request.Builder().url(cleanUrl).build()
                val rawBytes = httpClient.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) throw IllegalStateException("HTTP ${res.code} 下載音效失敗")
                    val body = res.body ?: throw IllegalStateException("音效檔案響應為空")
                    val bytes = body.bytes()
                    if (bytes.size > MAX_EFFECT_BYTES) {
                        throw IllegalStateException("音效檔案超過 8 MB 限制")
                    }
                    bytes
                }
                if (ConvolverDsp.parseWavImpulse(rawBytes) == null) {
                    throw IllegalStateException("無效的 .irs / .wav 脈衝音效格式")
                }
                saveValidatedEffect(id = id, name = name, source = source, bytes = rawBytes)
                return rawBytes
            } catch (e: Exception) {
                lastError = e
            }
        }
        if (lastError != null) throw lastError
        return null
    }

    fun importFromUri(resolver: ContentResolver, uri: Uri, displayName: String?): CachedSpatialEffect {
        val rawBytes = resolver.openInputStream(uri)?.use { input ->
            val buf = input.readBytes()
            if (buf.size > MAX_EFFECT_BYTES) {
                throw IllegalStateException("本地音效檔案不能超過 8 MB")
            }
            buf
        } ?: throw IllegalStateException("無法讀取所選檔案")

        if (ConvolverDsp.parseWavImpulse(rawBytes) == null) {
            throw IllegalStateException("僅支援標準 RIFF WAVE 格式的 .irs 或 .wav 音效檔案")
        }

        val cleanName = (displayName ?: uri.lastPathSegment ?: "自定義音效")
            .substringAfterLast('/')
            .replace(Regex("\\.(irs|wav)$", RegexOption.IGNORE_CASE), "")
            .trim()
            .ifEmpty { "自定義音效" }
        val id = "local_${System.currentTimeMillis()}"
        return saveValidatedEffect(id = id, name = cleanName, source = "local", bytes = rawBytes)
    }

    @Synchronized
    fun saveValidatedEffect(id: String, name: String, source: String, bytes: ByteArray): CachedSpatialEffect {
        val cleanId = sanitizeId(id).ifEmpty { "fx_${System.currentTimeMillis()}" }
        val fileName = "$cleanId.irs"
        val partFile = File(rootDir, "$fileName.part")
        val targetFile = File(rootDir, fileName)
        FileOutputStream(partFile).use { it.write(bytes) }
        if (targetFile.exists()) targetFile.delete()
        if (!partFile.renameTo(targetFile)) {
            partFile.copyTo(targetFile, overwrite = true)
            partFile.delete()
        }

        val entry = CachedSpatialEffect(
            id = cleanId,
            name = name.trim().ifEmpty { cleanId },
            source = source.trim().ifEmpty { "local" },
            fileName = fileName,
            sizeBytes = bytes.size.toLong(),
            addedAt = System.currentTimeMillis(),
        )
        val next = readIndexLocked().filterNot { it.id == cleanId }.toMutableList()
        next.add(0, entry)
        writeIndexLocked(next)
        return entry
    }

    @Synchronized
    fun deleteCached(id: String): Boolean {
        val cleanId = sanitizeId(id)
        if (cleanId.isEmpty()) return false
        val file = File(rootDir, "$cleanId.irs")
        val deleted = if (file.exists()) file.delete() else true
        val next = readIndexLocked().filterNot { it.id == cleanId }
        writeIndexLocked(next)
        return deleted
    }

    private fun readIndexLocked(): List<CachedSpatialEffect> {
        if (!indexFile.isFile) return emptyList()
        return try {
            val arr = JSONArray(indexFile.readText(Charsets.UTF_8))
            buildList {
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val id = obj.optString("id").trim()
                    val fileName = obj.optString("fileName").trim()
                    if (id.isNotEmpty() && fileName.isNotEmpty()) {
                        add(
                            CachedSpatialEffect(
                                id = id,
                                name = obj.optString("name", id),
                                source = obj.optString("source", "local"),
                                fileName = fileName,
                                sizeBytes = obj.optLong("sizeBytes", 0L),
                                addedAt = obj.optLong("addedAt", 0L),
                            ),
                        )
                    }
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeIndexLocked(list: List<CachedSpatialEffect>) {
        try {
            val arr = JSONArray()
            for (item in list) {
                arr.put(
                    JSONObject()
                        .put("id", item.id)
                        .put("name", item.name)
                        .put("source", item.source)
                        .put("fileName", item.fileName)
                        .put("sizeBytes", item.sizeBytes)
                        .put("addedAt", item.addedAt),
                )
            }
            indexFile.writeText(arr.toString(), Charsets.UTF_8)
        } catch (_: Exception) {
        }
    }

    companion object {
        private const val MAX_EFFECT_BYTES = 8 * 1024 * 1024

        fun sanitizeId(raw: String): String {
            return raw.trim().replace(Regex("[^a-zA-Z0-9._-]"), "_")
        }

        fun normalizeUrl(raw: String): String {
            return raw.trim().replace(Regex("([^:])//+"), "$1/")
        }

        private fun isAllowedUrl(url: String): Boolean {
            return try {
                val scheme = URI(url).scheme?.lowercase()
                scheme == "http" || scheme == "https"
            } catch (_: Exception) {
                false
            }
        }
    }
}
