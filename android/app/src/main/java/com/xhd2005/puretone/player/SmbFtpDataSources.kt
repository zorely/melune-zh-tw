package com.xhd2005.puretone.player

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import com.hierynomus.msdtyp.AccessMask
import com.hierynomus.msfscc.FileAttributes
import com.hierynomus.mssmb2.SMB2CreateDisposition
import com.hierynomus.mssmb2.SMB2ShareAccess
import com.hierynomus.smbj.SMBClient
import com.hierynomus.smbj.auth.AuthenticationContext
import com.hierynomus.smbj.share.DiskShare
import org.apache.commons.net.ftp.FTP
import org.apache.commons.net.ftp.FTPClient
import org.apache.commons.net.ftp.FTPSClient
import java.io.IOException
import java.io.InputStream
import java.util.EnumSet

/**
 * SMB（smbj，Apache-2.0）與 FTP/FTPS（Apache Commons Net，Apache-2.0）
 * 來源：瀏覽 + Media3 DataSource 串流。僅在使用者主動瀏覽/播放時連線，
 * 本地播放零聯網守衛不受影響。授權聲明見 docs/licenses-v28.md。
 */
data class RemoteEntry(
    val name: String,
    val path: String,
    val isDirectory: Boolean,
    val sizeBytes: Long,
    val modifiedMs: Long,
)

data class SmbConfig(
    val host: String,
    val share: String,
    val username: String,
    val password: String,
    val domain: String,
)

data class FtpConfig(
    val host: String,
    val port: Int,
    val username: String,
    val password: String,
    val passive: Boolean,
    val secure: Boolean,
)

object SmbBrowser {
    fun browse(config: SmbConfig, path: String): List<RemoteEntry> {
        val client = SMBClient()
        try {
            val connection = client.connect(config.host)
            val auth = if (config.username.isBlank()) {
                AuthenticationContext.guest()
            } else {
                AuthenticationContext(
                    config.username,
                    config.password.toCharArray(),
                    config.domain.ifBlank { null },
                )
            }
            val session = connection.authenticate(auth)
            val share = session.connectShare(config.share) as DiskShare
            try {
                val cleanPath = path.replace('/', '\\').trim('\\')
                return share.list(cleanPath)
                    .filter { it.fileName != "." && it.fileName != ".." }
                    .map { info ->
                        val isDir = info.fileAttributes and
                            FileAttributes.FILE_ATTRIBUTE_DIRECTORY.value != 0L
                        RemoteEntry(
                            name = info.fileName,
                            path = if (cleanPath.isBlank()) {
                                info.fileName
                            } else {
                                "${cleanPath.replace('\\', '/')}/${info.fileName}"
                            },
                            isDirectory = isDir,
                            sizeBytes = info.endOfFile,
                            modifiedMs = info.changeTime?.toEpochMillis() ?: 0L,
                        )
                    }
                    .sortedWith(
                        compareByDescending<RemoteEntry> { it.isDirectory }
                            .thenBy { it.name.lowercase() },
                    )
            } finally {
                runCatching { share.close() }
                runCatching { session.close() }
                runCatching { connection.close() }
            }
        } finally {
            runCatching { client.close() }
        }
    }

    /** 解析 smb://[domain%5Cuser:pass@]host/share/path 串流 URI。 */
    fun parseStreamUri(uri: Uri): Pair<SmbConfig, String>? {
        val host = uri.host ?: return null
        val segments = uri.pathSegments
        if (segments.size < 2) return null
        val userInfo = uri.userInfo.orEmpty()
        val userPass = userInfo.split(':', limit = 2)
        var username = userPass.getOrElse(0) { "" }
        val password = userPass.getOrElse(1) { "" }
        var domain = ""
        if (username.contains('\\')) {
            domain = username.substringBefore('\\')
            username = username.substringAfter('\\')
        }
        val config = SmbConfig(
            host = host,
            share = segments[0],
            username = username,
            password = password,
            domain = domain,
        )
        val path = segments.drop(1).joinToString("/")
        return config to path
    }
}

/** SMB 串流 DataSource：smbj 開檔後以 InputStream 讀取，支援 seek 位置。 */
@UnstableApi
class SmbDataSource : DataSource {
    private var uri: Uri? = null
    private var client: SMBClient? = null
    private var connection: com.hierynomus.smbj.connection.Connection? = null
    private var session: com.hierynomus.smbj.session.Session? = null
    private var share: DiskShare? = null
    private var file: com.hierynomus.smbj.share.File? = null
    private var input: InputStream? = null
    private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()

    override fun addTransferListener(transferListener: TransferListener) = Unit

    override fun open(dataSpec: DataSpec): Long {
        uri = dataSpec.uri
        val (config, path) = SmbBrowser.parseStreamUri(dataSpec.uri)
            ?: throw IOException("SMB 位址無法解析")
        val smbClient = SMBClient()
        client = smbClient
        val conn = smbClient.connect(config.host)
        connection = conn
        val auth = if (config.username.isBlank()) {
            AuthenticationContext.guest()
        } else {
            AuthenticationContext(
                config.username,
                config.password.toCharArray(),
                config.domain.ifBlank { null },
            )
        }
        val sess = conn.authenticate(auth)
        session = sess
        val diskShare = sess.connectShare(config.share) as DiskShare
        share = diskShare
        val smbFile = diskShare.openFile(
            path.replace('/', '\\'),
            EnumSet.of(AccessMask.GENERIC_READ),
            null,
            SMB2ShareAccess.ALL,
            SMB2CreateDisposition.FILE_OPEN,
            null,
        )
        file = smbFile
        val totalSize = runCatching {
            smbFile.fileInformation.standardInformation.endOfFile
        }.getOrDefault(-1L)
        val stream = smbFile.inputStream
        input = stream
        if (dataSpec.position > 0) {
            var toSkip = dataSpec.position
            while (toSkip > 0) {
                val skipped = stream.skip(toSkip)
                if (skipped <= 0) break
                toSkip -= skipped
            }
        }
        bytesRemaining = when {
            dataSpec.length != C.LENGTH_UNSET.toLong() -> dataSpec.length
            totalSize > 0 -> (totalSize - dataSpec.position).coerceAtLeast(0)
            else -> C.LENGTH_UNSET.toLong()
        }
        return bytesRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val stream = input ?: return C.RESULT_END_OF_INPUT
        val want = if (bytesRemaining > 0) {
            minOf(length.toLong(), bytesRemaining).toInt()
        } else {
            length
        }
        val read = stream.read(buffer, offset, want)
        if (read > 0 && bytesRemaining > 0) bytesRemaining -= read
        return if (read <= 0) C.RESULT_END_OF_INPUT else read
    }

    override fun getUri(): Uri? = uri

    override fun getResponseHeaders(): Map<String, List<String>> = emptyMap()

    override fun close() {
        runCatching { input?.close() }
        runCatching { file?.close() }
        runCatching { share?.close() }
        runCatching { session?.close() }
        runCatching { connection?.close() }
        runCatching { client?.close() }
        input = null
        file = null
        share = null
        session = null
        connection = null
        client = null
    }
}

object FtpBrowser {
    fun connect(config: FtpConfig): FTPClient {
        val client: FTPClient = if (config.secure) {
            FTPSClient("TLS", false)
        } else {
            FTPClient()
        }
        client.connectTimeout = 15000
        client.setDataTimeout(30000)
        client.controlEncoding = "UTF-8"
        client.connect(config.host, config.port)
        if (client is FTPSClient) {
            // Explicit FTPS：AUTH TLS 後需 PBSZ 0 + PROT P 加密資料通道。
            runCatching {
                client.execPBSZ(0)
                client.execPROT("P")
            }
        }
        if (!client.login(config.username, config.password)) {
            runCatching { client.disconnect() }
            throw IOException("FTP 認證失敗，請檢查帳號密碼")
        }
        if (config.passive) {
            client.enterLocalPassiveMode()
        } else {
            client.enterLocalActiveMode()
        }
        client.setFileType(FTP.BINARY_FILE_TYPE)
        return client
    }

    fun browse(config: FtpConfig, path: String): List<RemoteEntry> {
        val client = connect(config)
        try {
            val cleanPath = path.trim('/')
            val files = client.listFiles(if (cleanPath.isBlank()) "/" else "/$cleanPath")
                ?: emptyArray()
            return files
                .filter { it.name != "." && it.name != ".." }
                .map { file ->
                    RemoteEntry(
                        name = file.name,
                        path = if (cleanPath.isBlank()) file.name else "$cleanPath/${file.name}",
                        isDirectory = file.isDirectory,
                        sizeBytes = file.size,
                        modifiedMs = file.timestamp?.timeInMillis ?: 0L,
                    )
                }
                .sortedWith(
                    compareByDescending<RemoteEntry> { it.isDirectory }
                        .thenBy { it.name.lowercase() },
                )
        } finally {
            runCatching { client.logout() }
            runCatching { client.disconnect() }
        }
    }

    /** 解析 ftp(s)://user:pass@host:port/path?passive=0 串流 URI。 */
    fun parseStreamUri(uri: Uri): Pair<FtpConfig, String>? {
        val host = uri.host ?: return null
        val secure = uri.scheme.equals("ftps", ignoreCase = true)
        val userInfo = uri.userInfo.orEmpty()
        val userPass = userInfo.split(':', limit = 2)
        val config = FtpConfig(
            host = host,
            port = if (uri.port > 0) uri.port else 21,
            username = userPass.getOrElse(0) { "anonymous" }.ifBlank { "anonymous" },
            password = userPass.getOrElse(1) { "" },
            passive = uri.getQueryParameter("passive") != "0",
            secure = secure,
        )
        val path = uri.pathSegments.joinToString("/")
        return config to path
    }
}

/**
 * FTP 串流 DataSource：斷線重連——讀取失敗時以 REST 偏移重新連線
 * 續傳（最多 3 次），避免長曲目因伺服器逾時中斷。
 */
@UnstableApi
class FtpDataSource : DataSource {
    private var uri: Uri? = null
    private var config: FtpConfig? = null
    private var remotePath: String = ""
    private var client: FTPClient? = null
    private var input: InputStream? = null
    private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()
    private var bytesReadTotal: Long = 0L
    private var startPosition: Long = 0L
    private var reconnectAttempts: Int = 0

    override fun addTransferListener(transferListener: TransferListener) = Unit

    override fun open(dataSpec: DataSpec): Long {
        uri = dataSpec.uri
        val (cfg, path) = FtpBrowser.parseStreamUri(dataSpec.uri)
            ?: throw IOException("FTP 位址無法解析")
        config = cfg
        remotePath = path
        startPosition = dataSpec.position
        bytesReadTotal = 0L
        reconnectAttempts = 0
        val totalSize = openStreamAt(dataSpec.position)
        bytesRemaining = when {
            dataSpec.length != C.LENGTH_UNSET.toLong() -> dataSpec.length
            totalSize > 0 -> (totalSize - dataSpec.position).coerceAtLeast(0)
            else -> C.LENGTH_UNSET.toLong()
        }
        return bytesRemaining
    }

    /** 連線並開啟串流；回傳檔案總大小（未知回 -1）。 */
    private fun openStreamAt(position: Long): Long {
        val cfg = config ?: throw IOException("FTP 尚未設定")
        closeStreamOnly()
        val ftp = FtpBrowser.connect(cfg)
        client = ftp
        var totalSize = -1L
        runCatching {
            val files = ftp.listFiles("/$remotePath")
            if (!files.isNullOrEmpty()) totalSize = files[0].size
        }
        if (position > 0) {
            ftp.setRestartOffset(position)
        }
        val stream = ftp.retrieveFileStream("/$remotePath")
            ?: throw IOException("FTP 無法開啟檔案（${ftp.replyString?.trim() ?: "未知錯誤"}）")
        input = stream
        return totalSize
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val want = if (bytesRemaining > 0) {
            minOf(length.toLong(), bytesRemaining).toInt()
        } else {
            length
        }
        while (true) {
            try {
                val stream = input ?: return C.RESULT_END_OF_INPUT
                val read = stream.read(buffer, offset, want)
                if (read > 0) {
                    bytesReadTotal += read
                    if (bytesRemaining > 0) bytesRemaining -= read
                    reconnectAttempts = 0
                    return read
                }
                // 串流結束：若尚有未讀長度，視為斷線嘗試重連。
                if (bytesRemaining > 0 && reconnectAttempts < MAX_RECONNECTS) {
                    reconnect()
                    continue
                }
                return C.RESULT_END_OF_INPUT
            } catch (e: IOException) {
                if (reconnectAttempts >= MAX_RECONNECTS) throw e
                reconnect()
            }
        }
    }

    private fun reconnect() {
        reconnectAttempts += 1
        Thread.sleep(500L * reconnectAttempts)
        openStreamAt(startPosition + bytesReadTotal)
    }

    override fun getUri(): Uri? = uri

    override fun getResponseHeaders(): Map<String, List<String>> = emptyMap()

    private fun closeStreamOnly() {
        runCatching { input?.close() }
        input = null
        runCatching { client?.completePendingCommand() }
        runCatching { client?.logout() }
        runCatching { client?.disconnect() }
        client = null
    }

    override fun close() {
        closeStreamOnly()
    }

    companion object {
        private const val MAX_RECONNECTS = 3
    }
}
