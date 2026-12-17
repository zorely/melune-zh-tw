package com.xhd2005.puretone.player

import android.content.Context
import android.net.Uri
import java.io.BufferedReader
import java.io.File
import java.io.FileInputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 處理後音訊即時串流伺服器（v2.8）：播放鏈 DSP 後的 PCM 經 tap 進入
 * ring queue，LAN HTTP 以 WAV / FLAC（verbatim）即時封裝餵給
 * UPnP renderer 或 Chromecast。另提供原檔 token 路由（送原檔模式）。
 *
 * 安全模型：伺服器只在使用者主動投放時啟動，路徑帶不可猜測 token，
 * 停止投放即關閉；本地播放本身不開啟任何網路服務。
 */
class ProcessedAudioStreamServer(private val appContext: Context) {

    data class StreamSession(
        val token: String,
        val format: String, // wav | flac
        val sampleRateCapHz: Int,
        val forceDsdAsPcm: Boolean,
    )

    private val running = AtomicBoolean(false)
    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var listenPort: Int = 0
    private val workerExecutor = Executors.newCachedThreadPool()
    private val random = SecureRandom()

    @Volatile private var session: StreamSession? = null
    private val originalFiles = ConcurrentHashMap<String, OriginalFile>()

    private data class OriginalFile(val path: String, val mimeType: String)

    // DSP tap ring：PCM16 交錯 byte 區塊佇列（上限約 8 秒 192kHz 立體聲）。
    private val pcmQueue = LinkedBlockingQueue<PcmChunk>(256)
    @Volatile private var tapSampleRate: Int = 0
    @Volatile private var tapChannels: Int = 2
    @Volatile var tapEnabled: Boolean = false
        private set

    private data class PcmChunk(val bytes: ByteArray, val sampleRate: Int, val channels: Int)

    fun isRunning(): Boolean = running.get()

    /**
     * 啟動處理後串流 session，回傳 LAN URL（失敗回 null）。
     * 同時開啟 DSP tap（由播放服務把處理後 PCM 餵進 [onProcessedPcm]）。
     */
    fun startProcessedStream(
        format: String,
        sampleRateCapHz: Int,
        forceDsdAsPcm: Boolean,
    ): String? {
        if (!ensureSocketBound()) return null
        val ip = detectLanIpv4() ?: return null
        val token = randomHex(24)
        session = StreamSession(
            token = token,
            format = if (format == "flac") "flac" else "wav",
            sampleRateCapHz = sampleRateCapHz,
            forceDsdAsPcm = forceDsdAsPcm,
        )
        pcmQueue.clear()
        tapEnabled = true
        val ext = if (format == "flac") "flac" else "wav"
        return "http://$ip:$listenPort/processed/$token.$ext"
    }

    /** 註冊原檔 token 路由（送原檔投放），回傳 LAN URL。 */
    fun registerOriginalFile(path: String, mimeType: String): String? {
        if (!ensureSocketBound()) return null
        val ip = detectLanIpv4() ?: return null
        val token = randomHex(24)
        originalFiles[token] = OriginalFile(path, mimeType.ifBlank { "audio/*" })
        val ext = path.substringAfterLast('.', "bin").substringBefore('?').take(8)
        return "http://$ip:$listenPort/original/$token.$ext"
    }

    fun stopProcessedStream() {
        tapEnabled = false
        session = null
        pcmQueue.clear()
    }

    fun stopAll() {
        stopProcessedStream()
        originalFiles.clear()
        running.set(false)
        runCatching { serverSocket?.close() }
        serverSocket = null
        listenPort = 0
    }

    /**
     * DSP tap 入口（播放執行緒呼叫）：把處理後 PCM 轉 PCM16 並依
     * 採樣率上限線性重取樣後入列。佇列滿時丟棄最舊區塊避免延遲累積。
     * [encoding] 為 Media3 C.ENCODING_* 值（float=4? 見常數對照）。
     */
    fun onProcessedPcm(
        buffer: java.nio.ByteBuffer,
        sampleRate: Int,
        channels: Int,
        encoding: Int,
    ) {
        if (!tapEnabled) return
        val current = session ?: return
        val pcm16 = convertToPcm16(buffer, channels, encoding) ?: return
        val targetRate = V28Logic.castStreamSampleRate(sampleRate, current.sampleRateCapHz)
        val resampled = if (targetRate != sampleRate) {
            resamplePcm16(pcm16, channels, sampleRate, targetRate)
        } else {
            pcm16
        }
        tapSampleRate = targetRate
        tapChannels = channels
        val chunk = PcmChunk(resampled, targetRate, channels)
        while (!pcmQueue.offer(chunk)) {
            pcmQueue.poll() // 丟棄最舊，保即時性
        }
    }

    private fun convertToPcm16(
        buffer: java.nio.ByteBuffer,
        channels: Int,
        encoding: Int,
    ): ByteArray? {
        if (channels <= 0) return null
        val dup = buffer.duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN)
        // encoding 為 Media3 C.ENCODING_PCM_* 值。
        return when (encoding) {
            androidx.media3.common.C.ENCODING_PCM_16BIT -> {
                val bytes = ByteArray(dup.remaining())
                dup.get(bytes)
                bytes
            }
            androidx.media3.common.C.ENCODING_PCM_FLOAT -> {
                val frames = dup.remaining() / 4
                val out = ByteArray(frames * 2)
                var pos = 0
                repeat(frames) {
                    val sample = dup.float.coerceIn(-1f, 1f)
                    val value = (sample * 32767f).toInt()
                    out[pos] = (value and 0xFF).toByte()
                    out[pos + 1] = ((value shr 8) and 0xFF).toByte()
                    pos += 2
                }
                out
            }
            androidx.media3.common.C.ENCODING_PCM_24BIT -> {
                val frames = dup.remaining() / 3
                val out = ByteArray(frames * 2)
                var pos = 0
                repeat(frames) {
                    dup.get() // 低位元組丟棄
                    out[pos] = dup.get()
                    out[pos + 1] = dup.get()
                    pos += 2
                }
                out
            }
            androidx.media3.common.C.ENCODING_PCM_32BIT -> {
                val frames = dup.remaining() / 4
                val out = ByteArray(frames * 2)
                var pos = 0
                repeat(frames) {
                    val value = dup.int shr 16
                    out[pos] = (value and 0xFF).toByte()
                    out[pos + 1] = ((value shr 8) and 0xFF).toByte()
                    pos += 2
                }
                out
            }
            else -> null
        }
    }

    private fun resamplePcm16(
        pcm: ByteArray,
        channels: Int,
        fromRate: Int,
        toRate: Int,
    ): ByteArray {
        val frameBytes = channels * 2
        val inFrames = pcm.size / frameBytes
        if (inFrames <= 0 || fromRate <= 0 || toRate <= 0) return pcm
        val outFrames = maxOf(1, (inFrames.toLong() * toRate / fromRate).toInt())
        val out = ByteArray(outFrames * frameBytes)
        fun sample(frame: Int, ch: Int): Int {
            val pos = frame * frameBytes + ch * 2
            return (pcm[pos].toInt() and 0xFF) or (pcm[pos + 1].toInt() shl 8)
        }
        for (f in 0 until outFrames) {
            val srcPos = f.toDouble() * fromRate / toRate
            val srcIndex = srcPos.toInt().coerceIn(0, inFrames - 1)
            val frac = (srcPos - srcIndex).coerceIn(0.0, 1.0)
            val nextIndex = minOf(srcIndex + 1, inFrames - 1)
            for (ch in 0 until channels) {
                val a = sample(srcIndex, ch).toDouble()
                val b = sample(nextIndex, ch).toDouble()
                val value = (a + (b - a) * frac).toInt().coerceIn(-32768, 32767)
                val pos = f * frameBytes + ch * 2
                out[pos] = (value and 0xFF).toByte()
                out[pos + 1] = ((value shr 8) and 0xFF).toByte()
            }
        }
        return out
    }

    private fun ensureSocketBound(): Boolean {
        if (running.get() && serverSocket != null) return true
        val socket = try {
            ServerSocket(0).apply { reuseAddress = true }
        } catch (_: Exception) {
            return false
        }
        serverSocket = socket
        listenPort = socket.localPort
        running.set(true)
        workerExecutor.execute { acceptLoop(socket) }
        return true
    }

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
            val reader = BufferedReader(InputStreamReader(client.getInputStream(), Charsets.US_ASCII))
            val requestLine = reader.readLine() ?: return
            val parts = requestLine.split(' ')
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val path = parts[1].substringBefore('?')
            var rangeHeader = ""
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                if (line.startsWith("Range:", ignoreCase = true)) {
                    rangeHeader = line.substringAfter(':').trim()
                }
            }
            val out = client.getOutputStream()
            when {
                path.startsWith("/processed/") -> serveProcessed(out, path, method)
                path.startsWith("/original/") -> serveOriginal(out, path, method, rangeHeader)
                else -> writeStatus(out, 404, "Not Found")
            }
            out.flush()
        } catch (_: Exception) {
            // renderer 中斷連線屬正常情況
        } finally {
            runCatching { client.close() }
        }
    }

    private fun serveProcessed(out: OutputStream, path: String, method: String) {
        val current = session
        val token = path.removePrefix("/processed/").substringBefore('.')
        if (current == null || token != current.token) {
            writeStatus(out, 404, "Not Found")
            return
        }
        val isFlac = current.format == "flac"
        val contentType = if (isFlac) "audio/flac" else "audio/wav"
        writeHeaders(
            out,
            200,
            "OK",
            contentType,
            contentLength = -1,
            extra = mapOf(
                "TransferMode.DLNA.ORG" to "Streaming",
                "contentFeatures.DLNA.ORG" to
                    "DLNA.ORG_PN=${if (isFlac) "FLAC" else "LPCM"};DLNA.ORG_OP=00;DLNA.ORG_CI=1",
            ),
        )
        if (method == "HEAD") return
        // 等第一個 tap 區塊確定採樣率/聲道（最多 5 秒），之後持續串流。
        var first = pcmQueue.poll(5, TimeUnit.SECONDS)
        val sampleRate = first?.sampleRate ?: tapSampleRate.takeIf { it > 0 } ?: 48000
        val channels = first?.channels ?: tapChannels
        val flac = if (isFlac) FlacVerbatimEncoder(sampleRate, channels) else null
        if (flac != null) {
            out.write(flac.streamHeader())
        } else {
            out.write(WavStreamHeader.build(sampleRate, channels, 16))
        }
        out.flush()
        while (tapEnabled && session?.token == current.token) {
            val chunk = first ?: pcmQueue.poll(2, TimeUnit.SECONDS)
            first = null
            if (chunk == null) {
                // 暫停/緩衝中：送少量靜音保持連線（約 100ms）。
                val silenceFrames = sampleRate / 10
                val silence = ByteArray(silenceFrames * channels * 2)
                if (flac != null) {
                    out.write(flac.encodeFrame(silence, 0, silence.size))
                } else {
                    out.write(silence)
                }
                out.flush()
                continue
            }
            if (chunk.sampleRate != sampleRate || chunk.channels != channels) {
                // 格式變更（換曲）：略過不一致區塊，避免 renderer 解碼錯誤。
                continue
            }
            if (flac != null) {
                // FLAC frame 以約 4096 samples 切分。
                val frameBytes = 4096 * channels * 2
                var offset = 0
                while (offset < chunk.bytes.size) {
                    val len = minOf(frameBytes, chunk.bytes.size - offset)
                    out.write(flac.encodeFrame(chunk.bytes, offset, len))
                    offset += len
                }
            } else {
                out.write(chunk.bytes)
            }
            out.flush()
        }
    }

    private fun serveOriginal(out: OutputStream, path: String, method: String, range: String) {
        val token = path.removePrefix("/original/").substringBefore('.')
        val entry = originalFiles[token]
        if (entry == null) {
            writeStatus(out, 404, "Not Found")
            return
        }
        val input = openLocalInput(entry.path)
        if (input == null) {
            writeStatus(out, 404, "Not Found")
            return
        }
        input.use { stream ->
            val total = runCatching { stream.available().toLong() }.getOrDefault(-1L)
            var start = 0L
            var end = if (total > 0) total - 1 else -1L
            val rangeMatch = Regex("""bytes=(\d+)-(\d*)""").find(range)
            if (rangeMatch != null && total > 0) {
                start = rangeMatch.groupValues[1].toLongOrNull() ?: 0L
                end = rangeMatch.groupValues[2].toLongOrNull() ?: (total - 1)
                end = minOf(end, total - 1)
            }
            val length = if (total > 0) (end - start + 1).coerceAtLeast(0) else -1L
            val headers = mutableMapOf("Accept-Ranges" to "bytes")
            if (rangeMatch != null && total > 0) {
                headers["Content-Range"] = "bytes $start-$end/$total"
            }
            writeHeaders(
                out,
                if (rangeMatch != null && total > 0) 206 else 200,
                if (rangeMatch != null && total > 0) "Partial Content" else "OK",
                entry.mimeType,
                contentLength = length,
                extra = headers,
            )
            if (method == "HEAD") return
            var remaining = length
            var toSkip = start
            val buffer = ByteArray(64 * 1024)
            while (toSkip > 0) {
                val skipped = stream.skip(minOf(toSkip, 1024 * 1024))
                if (skipped <= 0) break
                toSkip -= skipped
            }
            while (remaining != 0L) {
                val want = if (remaining > 0) minOf(buffer.size.toLong(), remaining).toInt() else buffer.size
                val read = stream.read(buffer, 0, want)
                if (read <= 0) break
                out.write(buffer, 0, read)
                if (remaining > 0) remaining -= read
            }
            out.flush()
        }
    }

    private fun openLocalInput(path: String): java.io.InputStream? {
        return try {
            when {
                path.startsWith("content://") ->
                    appContext.contentResolver.openInputStream(Uri.parse(path))
                path.startsWith("file://") -> FileInputStream(File(Uri.parse(path).path ?: return null))
                else -> FileInputStream(File(path))
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun writeStatus(out: OutputStream, code: Int, text: String) {
        writeHeaders(out, code, text, "text/plain; charset=utf-8", contentLength = 0)
    }

    private fun writeHeaders(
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
        sb.append("Server: MIYIN/2.8 UPnP\r\n")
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
        /** tap 正規化標記：PCM16。 */
        const val ENCODING_PCM16 = 16

        /** tap 正規化標記：float32。 */
        const val ENCODING_FLOAT = 32

        fun detectLanIpv4(): String? {
            return try {
                val interfaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
                for (iface in interfaces) {
                    if (!iface.isUp || iface.isLoopback) continue
                    for (addr in iface.inetAddresses.toList()) {
                        val host = addr.hostAddress ?: continue
                        if (!addr.isLoopbackAddress && host.contains('.') &&
                            !host.startsWith("169.254.")
                        ) {
                            return host
                        }
                    }
                }
                null
            } catch (_: Exception) {
                null
            }
        }
    }
}
