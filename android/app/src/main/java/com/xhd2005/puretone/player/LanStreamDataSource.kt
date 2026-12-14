package com.xhd2005.puretone.player

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets

/**
 * Pure-Kotlin RFC1918-guarded Media3 DataSource for zero-copy MIYIN PC Lossless NAS streaming
 * (FLAC / Hi-Res / WAV / MP3 / M4A / DSD64~256) with standard HTTP 206 Partial Content Range seeking.
 *
 * Uses a direct TCP socket strictly limited to site-local / loopback / link-local addresses and the
 * `/api/v1/stream/local` path so global Android `cleartextTrafficPermitted="false"` stays intact!
 */
@UnstableApi
class LanStreamDataSource : BaseDataSource(/* isNetwork = */ true) {

    private var currentUri: Uri? = null
    private var socket: Socket? = null
    private var inputStream: InputStream? = null
    private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()
    private var opened: Boolean = false
    private var responseHeadersMap: Map<String, List<String>> = emptyMap()

    override fun open(dataSpec: DataSpec): Long {
        val uri = dataSpec.uri
        if (!isLanNasStreamUri(uri)) {
            throw IOException("Blocked non-LAN NAS stream URI")
        }
        val host = uri.host?.trim().orEmpty()
        val port = if (uri.port > 0) uri.port else 80
        val addr = InetAddress.getByName(host)
        if (!addr.isSiteLocalAddress && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
            throw IOException("Blocked non-RFC1918 LAN host: $host")
        }

        currentUri = uri
        transferInitializing(dataSpec)

        val rawPath = uri.encodedPath?.takeIf { it.isNotEmpty() } ?: "/"
        val rawQuery = uri.encodedQuery
        val pathAndQuery = if (rawQuery.isNullOrEmpty()) rawPath else "$rawPath?$rawQuery"

        val startPos = dataSpec.position.coerceAtLeast(0L)
        val reqLen = dataSpec.length

        val req = StringBuilder()
        req.append("GET ").append(pathAndQuery).append(" HTTP/1.1\r\n")
        req.append("Host: ").append(host).append(':').append(port).append("\r\n")
        req.append("User-Agent: MELUNE-Android-NAS/2.8\r\n")
        req.append("Accept: */*\r\n")
        if (startPos > 0L || reqLen != C.LENGTH_UNSET.toLong()) {
            req.append("Range: bytes=").append(startPos).append('-')
            if (reqLen != C.LENGTH_UNSET.toLong() && reqLen > 0L) {
                req.append(startPos + reqLen - 1L)
            }
            req.append("\r\n")
        }
        req.append("Connection: close\r\n\r\n")

        val sock = Socket()
        try {
            sock.tcpNoDelay = true
            sock.soTimeout = 15_000
            sock.connect(InetSocketAddress(addr, port), 5_000)

            val out = sock.getOutputStream()
            out.write(req.toString().toByteArray(StandardCharsets.UTF_8))
            out.flush()

            val buffered = BufferedInputStream(sock.getInputStream(), 64 * 1024)
            val headerBlock = readHttpHeaderBlock(buffered)
            val lines = headerBlock.split("\r\n")
            val statusLine = lines.firstOrNull().orEmpty()
            val statusCode = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: 0

            val parsedHeaders = HashMap<String, MutableList<String>>()
            var contentLength = C.LENGTH_UNSET.toLong()
            for (i in 1 until lines.size) {
                val line = lines[i]
                val colon = line.indexOf(':')
                if (colon <= 0) continue
                val key = line.substring(0, colon).trim()
                val value = line.substring(colon + 1).trim()
                parsedHeaders.getOrPut(key) { ArrayList() }.add(value)
                if (key.equals("Content-Length", ignoreCase = true)) {
                    contentLength = value.toLongOrNull() ?: contentLength
                }
            }

            if (statusCode != 200 && statusCode != 206) {
                throw HttpDataSource.InvalidResponseCodeException(
                    statusCode,
                    statusLine,
                    IOException("PC NAS returned HTTP $statusCode ($statusLine)"),
                    parsedHeaders,
                    dataSpec,
                    Util.EMPTY_BYTE_ARRAY,
                )
            }

            // If server ignored Range and returned 200 OK while caller requested a non-zero offset, skip cleanly.
            if (statusCode == 200 && startPos > 0L) {
                var toSkip = startPos
                val discard = ByteArray(8192)
                while (toSkip > 0L) {
                    val n = buffered.read(discard, 0, minOf(discard.size.toLong(), toSkip).toInt())
                    if (n < 0) {
                        throw IOException("Unexpected EOF while skipping to byte $startPos")
                    }
                    toSkip -= n.toLong()
                }
                if (contentLength != C.LENGTH_UNSET.toLong()) {
                    contentLength = (contentLength - startPos).coerceAtLeast(0L)
                }
            }

            socket = sock
            inputStream = buffered
            responseHeadersMap = parsedHeaders
            bytesRemaining = if (reqLen != C.LENGTH_UNSET.toLong()) {
                if (contentLength != C.LENGTH_UNSET.toLong()) minOf(reqLen, contentLength) else reqLen
            } else {
                contentLength
            }
            opened = true
            transferStarted(dataSpec)
            return bytesRemaining
        } catch (ex: Exception) {
            try {
                sock.close()
            } catch (_: Exception) {
            }
            if (ex is IOException) throw ex
            throw IOException("PC NAS stream open failed: ${ex.message}", ex)
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val stream = inputStream ?: return C.RESULT_END_OF_INPUT
        val maxToRead = if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
            minOf(length.toLong(), bytesRemaining).toInt()
        } else {
            length
        }
        val bytesRead = stream.read(buffer, offset, maxToRead)
        if (bytesRead == -1) {
            return C.RESULT_END_OF_INPUT
        }
        if (bytesRemaining != C.LENGTH_UNSET.toLong()) {
            bytesRemaining = (bytesRemaining - bytesRead.toLong()).coerceAtLeast(0L)
        }
        bytesTransferred(bytesRead)
        return bytesRead
    }

    override fun getUri(): Uri? = currentUri

    override fun getResponseHeaders(): Map<String, List<String>> = responseHeadersMap

    override fun close() {
        currentUri = null
        responseHeadersMap = emptyMap()
        try {
            inputStream?.close()
        } catch (_: Exception) {
        } finally {
            inputStream = null
        }
        try {
            socket?.close()
        } catch (_: Exception) {
        } finally {
            socket = null
        }
        if (opened) {
            opened = false
            transferEnded()
        }
    }

    private fun readHttpHeaderBlock(stream: InputStream): String {
        val baos = ByteArrayOutputStream(512)
        var state = 0
        while (baos.size() < 32 * 1024) {
            val b = stream.read()
            if (b == -1) {
                throw IOException("Unexpected EOF while reading PC NAS response headers")
            }
            baos.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            if (state == 4) {
                val raw = baos.toByteArray()
                return String(raw, 0, raw.size - 4, StandardCharsets.ISO_8859_1)
            }
        }
        throw IOException("PC NAS HTTP response headers too large")
    }

    companion object {
        fun isLanNasStreamUri(uri: Uri?): Boolean {
            if (uri == null) return false
            if (!"http".equals(uri.scheme, ignoreCase = true)) return false
            val path = uri.path.orEmpty()
            if (!path.startsWith("/api/v1/stream/local")) return false
            val host = uri.host?.trim().orEmpty()
            if (host.isEmpty()) return false
            return host == "127.0.0.1" ||
                host.startsWith("192.168.") ||
                host.startsWith("10.") ||
                host.startsWith("169.254.") ||
                isRfc172Private(host)
        }

        private fun isRfc172Private(host: String): Boolean {
            if (!host.startsWith("172.")) return false
            val second = host.split('.').getOrNull(1)?.toIntOrNull() ?: return false
            return second in 16..31
        }
    }
}
