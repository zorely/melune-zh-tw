package com.xhd2005.puretone.player

import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile

/**
 * SACD ISO 解析與未壓縮 DSD 曲目擷取（v2.8）。
 *
 * 結構（公開 Scarlet Book 概念）：2048-byte 邏輯 sector；Master TOC
 * 位於 LSN 510/520/530（"SACDMTOC"），指向兩個 Audio Area 的
 * Area TOC（"SACDATOC"）；Area TOC 含聲道數、DST 旗標、曲目數與
 * 每曲 start/length LSN 表。ISO9660 Primary Volume Descriptor 位於
 * LSN 16（"CD001"），一併解析 volume id。
 *
 * 播放：未壓縮（Plain DSD）曲目以 Audio Sector packet demux 擷取
 * DSD byte 流，寫成 DSF 檔交給既有 DsdExtractor 播放（轉 PCM 或 DoP）。
 * DST 壓縮曲目不解碼，明確回報限制。未以真實 SACD ISO 驗證，
 * 解析器附自製 fixture 單元測試。
 */
object SacdIso {
    const val SECTOR_SIZE = 2048
    const val MASTER_TOC_LSN = 510

    data class SacdTrack(
        val areaIndex: Int,
        val trackNumber: Int,
        val title: String,
        val startLsn: Long,
        val lengthLsn: Long,
        val durationSec: Long,
        val channels: Int,
        val dst: Boolean,
    )

    data class SacdArea(
        val areaIndex: Int,
        val kind: String, // stereo | multi
        val channels: Int,
        val dst: Boolean,
        val frameFormat: Int,
        val tocLsn: Long,
        val tracks: List<SacdTrack>,
    )

    data class SacdDisc(
        val albumTitle: String,
        val iso9660VolumeId: String,
        val areas: List<SacdArea>,
    ) {
        val tracks: List<SacdTrack> get() = areas.flatMap { it.tracks }
    }

    class SacdException(message: String) : Exception(message)

    /** 解析 ISO 檔（path 或 content:// 已由呼叫端落盤為暫存檔路徑）。 */
    fun parse(file: File): SacdDisc {
        if (!file.exists() || file.length() < (MASTER_TOC_LSN + 1) * SECTOR_SIZE) {
            throw SacdException("檔案不存在或太小，不是 SACD ISO")
        }
        RandomAccessFile(file, "r").use { raf ->
            val volumeId = parseIso9660VolumeId(raf)
            val master = readMasterToc(raf)
                ?: throw SacdException("找不到 SACD Master TOC（SACDMTOC），可能不是 SACD ISO")
            val areas = mutableListOf<SacdArea>()
            for ((index, tocLsn) in master.areaTocLsns.withIndex()) {
                if (tocLsn <= 0) continue
                val area = parseAreaToc(raf, index, tocLsn) ?: continue
                if (areas.none { it.tocLsn == area.tocLsn }) areas.add(area)
            }
            // Master TOC 指標異常時，sector 對齊掃描 SACDATOC 簽名補救。
            if (areas.isEmpty()) {
                for (lsn in scanAreaTocSignatures(raf)) {
                    val area = parseAreaToc(raf, areas.size, lsn) ?: continue
                    if (areas.none { it.tocLsn == area.tocLsn }) areas.add(area)
                    if (areas.size >= 2) break
                }
            }
            if (areas.isEmpty()) {
                throw SacdException("找不到 SACD Area TOC（SACDATOC），無法列出曲目")
            }
            return SacdDisc(
                albumTitle = master.albumTitle,
                iso9660VolumeId = volumeId,
                areas = areas,
            )
        }
    }

    private data class MasterToc(
        val albumTitle: String,
        val areaTocLsns: List<Long>,
    )

    private fun readSector(raf: RandomAccessFile, lsn: Long): ByteArray? {
        val offset = lsn * SECTOR_SIZE
        if (offset < 0 || offset + SECTOR_SIZE > raf.length()) return null
        val buffer = ByteArray(SECTOR_SIZE)
        raf.seek(offset)
        raf.readFully(buffer)
        return buffer
    }

    private fun parseIso9660VolumeId(raf: RandomAccessFile): String {
        val sector = readSector(raf, 16) ?: return ""
        // PVD: type 1, "CD001" at 1..5, volume id at 40..71
        if (sector[0].toInt() != 1) return ""
        val magic = String(sector, 1, 5, Charsets.US_ASCII)
        if (magic != "CD001") return ""
        return String(sector, 40, 32, Charsets.US_ASCII).trim { it <= ' ' }
    }

    private fun readMasterToc(raf: RandomAccessFile): MasterToc? {
        for (lsn in longArrayOf(510, 520, 530)) {
            val sector = readSector(raf, lsn) ?: continue
            if (String(sector, 0, 8, Charsets.US_ASCII) != "SACDMTOC") continue
            // Area TOC 指標：disc_area_1_toc_1_start 起，每區 4 個 u32
            // （toc1 start/size、toc2 start/size），offset 0x40。
            val area1Toc1 = u32be(sector, 0x40)
            val area2Toc1 = u32be(sector, 0x50)
            val catalog = String(sector, 10, 16, Charsets.US_ASCII)
                .trim { it <= ' ' || it == '\u0000' }
            return MasterToc(
                albumTitle = catalog,
                areaTocLsns = listOf(area1Toc1, area2Toc1),
            )
        }
        return null
    }

    private fun scanAreaTocSignatures(raf: RandomAccessFile): List<Long> {
        val found = mutableListOf<Long>()
        val totalSectors = raf.length() / SECTOR_SIZE
        // 只掃前段與 TOC 常見區域，避免整檔掃描數 GB。
        val limit = minOf(totalSectors, 200_000L)
        val buffer = ByteArray(SECTOR_SIZE)
        var lsn = 540L
        while (lsn < limit && found.size < 4) {
            raf.seek(lsn * SECTOR_SIZE)
            raf.readFully(buffer)
            if (String(buffer, 0, 8, Charsets.US_ASCII) == "SACDATOC") {
                found.add(lsn)
                // 跳過同一 Area TOC 的連續 sector
                lsn += 16
            } else {
                lsn += 1
            }
        }
        return found
    }

    /**
     * Area TOC 解析。欄位配置（公開結構）：
     * 0x00 "SACDATOC"，0x08 spec version，0x0A size(u16)，
     * 0x0C max_byte_rate(u16)，0x0E sample_frequency，
     * 0x0F frame_format，0x10 channel_count，0x11 extra_settings，
     * 0x12 loudspeaker_config，0x13 max_available_channels，
     * 0x14 area_uses_dst，0x15 area_is_copyrighted，
     * 0x18 起 11 組 start/size 指標（toc1/toc2/description/copyright/
     * isrc/manufacturer/area_text/track_text/index_list/access_list），
     * 0x70 n_tracks，0x71 track_offset，0x74 track_start_lsn[255]，
     * 之後 track_length_lsn[255]。曲目表跨多個 sector，整段讀入。
     */
    private fun parseAreaToc(raf: RandomAccessFile, areaIndex: Int, tocLsn: Long): SacdArea? {
        val first = readSector(raf, tocLsn) ?: return null
        if (String(first, 0, 8, Charsets.US_ASCII) != "SACDATOC") return null
        // 讀入 Area TOC 全段（曲目表需要 0x74 + 255*8 ≈ 2116 byte，至少 2 sector；
        // 保守讀 16 sector 涵蓋 text/index 指標區）。
        val tocBytes = ByteArray(SECTOR_SIZE * 16)
        for (i in 0 until 16) {
            val sector = readSector(raf, tocLsn + i) ?: break
            System.arraycopy(sector, 0, tocBytes, i * SECTOR_SIZE, SECTOR_SIZE)
        }
        val frameFormat = tocBytes[0x0F].toInt() and 0xFF
        val channels = (tocBytes[0x10].toInt() and 0xFF).takeIf { it in 1..6 } ?: 2
        val usesDst = (tocBytes[0x14].toInt() and 0xFF) != 0 || frameFormat == 0
        val trackCount = (tocBytes[0x70].toInt() and 0xFF).coerceIn(0, 255)
        if (trackCount == 0) return null
        val startTableOffset = 0x74
        val lengthTableOffset = startTableOffset + 255 * 4
        val tracks = mutableListOf<SacdTrack>()
        for (i in 0 until trackCount) {
            val startLsn = u32be(tocBytes, startTableOffset + i * 4)
            val lengthLsn = u32be(tocBytes, lengthTableOffset + i * 4)
            if (startLsn <= 0 || lengthLsn <= 0) continue
            tracks.add(
                SacdTrack(
                    areaIndex = areaIndex,
                    trackNumber = i + 1,
                    title = "",
                    startLsn = startLsn,
                    lengthLsn = lengthLsn,
                    // Plain DSD 每 frame 1/75 秒；以 sector 數粗估時長
                    // （3-in-14: 每 14 sector 3 frame；3-in-16: 每 16 sector 3 frame）。
                    durationSec = estimateDurationSec(lengthLsn, frameFormat, channels),
                    channels = channels,
                    dst = usesDst,
                ),
            )
        }
        if (tracks.isEmpty()) return null
        return SacdArea(
            areaIndex = areaIndex,
            kind = if (channels > 2) "multi" else "stereo",
            channels = channels,
            dst = usesDst,
            frameFormat = frameFormat,
            tocLsn = tocLsn,
            tracks = tracks,
        )
    }

    private fun estimateDurationSec(lengthLsn: Long, frameFormat: Int, channels: Int): Long {
        // DSD64 每聲道 byte rate = 2822400/8；sector 有效 payload 約 2016 byte。
        val bytesPerSecond = 352_800L * channels
        val payloadBytes = lengthLsn * 2016L
        return (payloadBytes / bytesPerSecond).coerceAtLeast(0)
    }

    /**
     * 擷取未壓縮 DSD 曲目為 DSF 檔。DST 曲目丟出繁體限制訊息。
     * Audio Sector demux：sector 首 byte 含 packet/frame info 計數，
     * packet_info 每筆 2 byte（data_type + 長度），frame_info 每筆
     * 4 byte；data_type=2 為 audio packet，依序串接即 DSD byte 流
     * （交錯聲道）。解析異常時退回整 sector payload 串接並由
     * 呼叫端提示未驗證。
     */
    fun extractTrackToDsf(isoFile: File, track: SacdTrack, outFile: File): File {
        if (track.dst) {
            throw SacdException("此曲目為 DST 壓縮，尚不支援解碼；請改選未壓縮 DSD 曲目")
        }
        val dsdBytes = demuxPlainDsd(isoFile, track)
        if (dsdBytes.isEmpty()) {
            throw SacdException("無法從 ISO 擷取 DSD 資料，曲目區段可能損壞或格式不支援")
        }
        writeDsf(outFile, dsdBytes, track.channels)
        return outFile
    }

    /** Audio Sector packet demux，回傳交錯 DSD byte 流。 */
    fun demuxPlainDsd(isoFile: File, track: SacdTrack): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        RandomAccessFile(isoFile, "r").use { raf ->
            val sector = ByteArray(SECTOR_SIZE)
            var parsedPackets = 0
            for (i in 0 until track.lengthLsn) {
                val lsn = track.startLsn + i
                if ((lsn + 1) * SECTOR_SIZE > raf.length()) break
                raf.seek(lsn * SECTOR_SIZE)
                raf.readFully(sector)
                val payload = demuxSector(sector)
                if (payload != null) {
                    parsedPackets += 1
                    out.write(payload)
                }
            }
            if (parsedPackets == 0) {
                // 退路：整 sector 串接（跳過首 byte header）。
                out.reset()
                for (i in 0 until track.lengthLsn) {
                    val lsn = track.startLsn + i
                    if ((lsn + 1) * SECTOR_SIZE > raf.length()) break
                    raf.seek(lsn * SECTOR_SIZE)
                    raf.readFully(sector)
                    out.write(sector, 1, SECTOR_SIZE - 1)
                }
            }
        }
        return out.toByteArray()
    }

    /**
     * 單一 Audio Sector demux：
     * byte0: bits0-2 packet_info_count，bits3-5 frame_info_count。
     * packet_info（每筆 2 byte BE）：data_type(3 bit) + packet_length(11 bit)
     * + 2 bit 保留；frame_info 每筆 4 byte。資料區緊接其後，
     * 依 packet 順序排列；只取 data_type=2（audio）。
     * 結構不合理時回 null。
     */
    fun demuxSector(sector: ByteArray): ByteArray? {
        if (sector.size < SECTOR_SIZE) return null
        val header = sector[0].toInt() and 0xFF
        val packetCount = header and 0x07
        val frameInfoCount = (header shr 3) and 0x07
        if (packetCount == 0 || packetCount > 7) return null
        val infoBytes = 1 + packetCount * 2 + frameInfoCount * 4
        if (infoBytes >= SECTOR_SIZE) return null
        val packets = mutableListOf<Pair<Int, Int>>() // dataType to length
        var totalLength = 0
        for (i in 0 until packetCount) {
            val pos = 1 + i * 2
            val value = ((sector[pos].toInt() and 0xFF) shl 8) or (sector[pos + 1].toInt() and 0xFF)
            val dataType = (value shr 13) and 0x07
            val length = value and 0x7FF
            if (length <= 0 || totalLength + length > SECTOR_SIZE - infoBytes) return null
            packets.add(dataType to length)
            totalLength += length
        }
        val out = java.io.ByteArrayOutputStream()
        var dataPos = infoBytes
        for ((dataType, length) in packets) {
            if (dataType == DATA_TYPE_AUDIO) {
                out.write(sector, dataPos, length)
            }
            dataPos += length
        }
        return if (out.size() > 0) out.toByteArray() else null
    }

    private const val DATA_TYPE_AUDIO = 2

    /** 寫 DSF（Sony DSD Stream File）：交錯 DSD 以每聲道 4096-byte block 排列。 */
    fun writeDsf(outFile: File, interleavedDsd: ByteArray, channels: Int) {
        val sampleRate = 2_822_400
        val blockSize = 4096
        // 交錯 -> 每聲道連續 byte
        val channelBytes = interleavedDsd.size / channels
        val perChannel = Array(channels) { ByteArray(channelBytes) }
        for (i in 0 until channelBytes) {
            for (ch in 0 until channels) {
                perChannel[ch][i] = interleavedDsd[i * channels + ch]
            }
        }
        val blocksPerChannel = (channelBytes + blockSize - 1) / blockSize
        val dataBytes = blocksPerChannel.toLong() * blockSize * channels
        val totalSize = 28L + 52L + 12L + dataBytes
        FileOutputStream(outFile).use { out ->
            fun ascii(text: String) = out.write(text.toByteArray(Charsets.US_ASCII))
            fun u32le(value: Long) {
                out.write((value and 0xFF).toInt())
                out.write(((value shr 8) and 0xFF).toInt())
                out.write(((value shr 16) and 0xFF).toInt())
                out.write(((value shr 24) and 0xFF).toInt())
            }
            fun u64le(value: Long) {
                for (shift in 0..56 step 8) out.write(((value shr shift) and 0xFF).toInt())
            }
            // DSD chunk (28)
            ascii("DSD ")
            u64le(28)
            u64le(totalSize)
            u64le(0) // metadata offset（無 ID3）
            // fmt chunk (52)
            ascii("fmt ")
            u64le(52)
            u32le(1) // format version
            u32le(0) // format id（DSD raw）
            u32le(if (channels == 2) 2 else 1) // channel type
            u32le(channels.toLong())
            u32le(sampleRate.toLong())
            u32le(1) // bits per sample
            u64le(channelBytes.toLong() * 8) // sample count per channel
            u32le(blockSize.toLong())
            u32le(0) // reserved
            // data chunk header (12)
            ascii("data")
            u64le(12 + dataBytes)
            // blocks: ch0 block, ch1 block, ...
            val silence = ByteArray(blockSize) { 0x69 }
            for (block in 0 until blocksPerChannel) {
                for (ch in 0 until channels) {
                    val start = block * blockSize
                    val available = minOf(blockSize, channelBytes - start)
                    if (available > 0) {
                        out.write(perChannel[ch], start, available)
                        if (available < blockSize) out.write(silence, 0, blockSize - available)
                    } else {
                        out.write(silence)
                    }
                }
            }
        }
    }

    private fun u32be(bytes: ByteArray, offset: Int): Long {
        if (offset + 4 > bytes.size) return 0
        return ((bytes[offset].toLong() and 0xFF) shl 24) or
            ((bytes[offset + 1].toLong() and 0xFF) shl 16) or
            ((bytes[offset + 2].toLong() and 0xFF) shl 8) or
            (bytes[offset + 3].toLong() and 0xFF)
    }
}
