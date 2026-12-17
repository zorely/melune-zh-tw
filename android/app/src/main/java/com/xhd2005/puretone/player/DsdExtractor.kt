package com.xhd2005.puretone.player

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.SeekPoint
import androidx.media3.extractor.TrackOutput
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * Pure-Kotlin zero-bloat Media3 Extractor for native DSD64 / DSD128 / DSD256 playback
 * (.dsf, .dff, .dsd). Decimates 1-bit PDM in real time via a 64-tap Blackman-windowed
 * low-pass FIR 256-entry byte-lookup table into 88.2 kHz 32-bit float stereo PCM.
 */
@UnstableApi
class DsdExtractor : Extractor {

    private enum class Kind { DSF, DFF }

    private data class DsdHeader(
        val kind: Kind,
        val sampleRateHz: Int,
        val channels: Int,
        val sampleCountPerChannel: Long,
        val blockSizePerChannel: Int,
        val lsbFirst: Boolean,
        val dataOffset: Long,
        val dataByteLen: Long,
    ) {
        val totalChannelBytes: Long get() = sampleCountPerChannel / 8L
        val bytesPerPcmFrame: Int
            get() {
                val ratio = (sampleRateHz / TARGET_PCM_RATE).coerceAtLeast(8)
                return (ratio / 8).coerceAtLeast(1)
            }
        val durationUs: Long
            get() = if (sampleRateHz <= 0) C.TIME_UNSET else (sampleCountPerChannel * 1_000_000L) / sampleRateHz.toLong()
    }

    private class ChannelDecimator(private val lsbFirst: Boolean) {
        private val ring = ByteArray(8) { 0x69.toByte() }
        private var pos = 0

        fun reset() {
            ring.fill(0x69.toByte())
            pos = 0
        }

        fun pushByte(b: Byte) {
            ring[pos] = b
            pos = (pos + 1) and 7
        }

        fun sample(): Float {
            val table = if (lsbFirst) FIR_LUT_LSB else FIR_LUT_MSB
            var sum = 0f
            for (i in 0 until 8) {
                val idx = (pos + i) and 7
                sum += table[i][ring[idx].toInt() and 0xFF]
            }
            return sum.coerceIn(-1f, 1f)
        }
    }

    private var extractorOutput: ExtractorOutput? = null
    private var trackOutput: TrackOutput? = null
    private var header: DsdHeader? = null
    private var decL: ChannelDecimator? = null
    private var decR: ChannelDecimator? = null
    private var curChannelByte = 0L
    private var emittedPcmFrames = 0L
    private var pendingSeekByteOffset: Long = -1L

    private var dopMode: Boolean = false
    private var dopMarker: Int = DopPacker.MARKER_A
    private var blockBuf = ByteArray(0)
    private var dffBuf = ByteArray(0)
    private val pcmScratch = ParsableByteArray(8192)

    override fun sniff(input: ExtractorInput): Boolean {
        val magic = ByteArray(16)
        return try {
            input.peekFully(magic, 0, 16)
            val isDsf = magic[0] == 'D'.code.toByte() && magic[1] == 'S'.code.toByte() &&
                magic[2] == 'D'.code.toByte() && magic[3] == ' '.code.toByte()
            val isDff = magic[0] == 'F'.code.toByte() && magic[1] == 'R'.code.toByte() &&
                magic[2] == 'M'.code.toByte() && magic[3] == '8'.code.toByte() &&
                magic[12] == 'D'.code.toByte() && magic[13] == 'S'.code.toByte() &&
                magic[14] == 'D'.code.toByte() && magic[15] == ' '.code.toByte()
            isDsf || isDff
        } catch (_: Exception) {
            false
        }
    }

    override fun init(output: ExtractorOutput) {
        extractorOutput = output
        trackOutput = output.track(0, C.TRACK_TYPE_AUDIO)
    }

    override fun seek(position: Long, timeUs: Long) {
        val hdr = header ?: return
        decL?.reset()
        decR?.reset()
        val safeUs = timeUs.coerceAtLeast(0L)
        val rawBits = (safeUs * hdr.sampleRateHz.toLong()) / 1_000_000L
        val rawBytes = rawBits / 8L
        val bppf = (if (dopMode) 2 else hdr.bytesPerPcmFrame).toLong()
        val alignedChByte = ((rawBytes / bppf) * bppf).coerceIn(0L, hdr.totalChannelBytes)

        curChannelByte = alignedChByte
        dopMarker = DopPacker.MARKER_A
        emittedPcmFrames = alignedChByte / bppf
        pendingSeekByteOffset = when (hdr.kind) {
            Kind.DSF -> {
                val blockIdx = alignedChByte / hdr.blockSizePerChannel.toLong()
                hdr.dataOffset + blockIdx * (hdr.blockSizePerChannel.toLong() * hdr.channels.toLong())
            }
            Kind.DFF -> hdr.dataOffset + alignedChByte * hdr.channels.toLong()
        }
    }

    override fun read(input: ExtractorInput, seekPosition: PositionHolder): Int {
        if (header == null) {
            val parsed = parseHeader(input) ?: return Extractor.RESULT_END_OF_INPUT
            header = parsed
            decL = ChannelDecimator(parsed.lsbFirst)
            decR = ChannelDecimator(parsed.lsbFirst)
            blockBuf = ByteArray(parsed.blockSizePerChannel * parsed.channels)
            dffBuf = ByteArray(2048 * parsed.channels)

            dopMode = dopOutputEnabled
            dopMarker = DopPacker.MARKER_A
            trackOutput?.format(
                Format.Builder()
                    .setSampleMimeType(MimeTypes.AUDIO_RAW)
                    .setChannelCount(2)
                    .setSampleRate(
                        if (dopMode) {
                            V28Logic.dopCarrierSampleRate(parsed.sampleRateHz)
                        } else {
                            TARGET_PCM_RATE
                        },
                    )
                    .setPcmEncoding(
                        if (dopMode) C.ENCODING_PCM_24BIT else C.ENCODING_PCM_FLOAT,
                    )
                    .setAverageBitrate(parsed.sampleRateHz * parsed.channels)
                    .build(),
            )
            extractorOutput?.seekMap(createSeekMap(parsed))
            extractorOutput?.endTracks()

            if (input.position != parsed.dataOffset) {
                seekPosition.position = parsed.dataOffset
                return Extractor.RESULT_SEEK
            }
        }

        val hdr = header ?: return Extractor.RESULT_END_OF_INPUT
        if (pendingSeekByteOffset >= 0L) {
            val target = pendingSeekByteOffset
            pendingSeekByteOffset = -1L
            if (input.position != target) {
                seekPosition.position = target
                return Extractor.RESULT_SEEK
            }
        }

        if (curChannelByte >= hdr.totalChannelBytes) {
            return Extractor.RESULT_END_OF_INPUT
        }

        val dl = decL ?: return Extractor.RESULT_END_OF_INPUT
        val dr = decR ?: return Extractor.RESULT_END_OF_INPUT
        val channels = hdr.channels
        if (dopMode) {
            return readDopFrames(input, hdr)
        }
        val bppf = hdr.bytesPerPcmFrame

        var framesProduced = 0
        val outFloats = FloatArray(4096)

        when (hdr.kind) {
            Kind.DSF -> {
                val blockSz = hdr.blockSizePerChannel
                val offsetInBlock = (curChannelByte % blockSz.toLong()).toInt()
                val needBytes = blockSz * channels
                val ok = input.readFully(blockBuf, 0, needBytes, true)
                if (!ok) return Extractor.RESULT_END_OF_INPUT

                val avail = minOf(blockSz - offsetInBlock, (hdr.totalChannelBytes - curChannelByte).toInt())
                val framesHere = minOf(avail / bppf, outFloats.size / 2)
                if (framesHere <= 0) return Extractor.RESULT_END_OF_INPUT

                for (f in 0 until framesHere) {
                    val base = offsetInBlock + f * bppf
                    for (k in 0 until bppf) {
                        val bl = blockBuf[base + k]
                        val br = if (channels >= 2) blockBuf[blockSz + base + k] else bl
                        dl.pushByte(bl)
                        dr.pushByte(br)
                    }
                    outFloats[f * 2] = dl.sample()
                    outFloats[f * 2 + 1] = dr.sample()
                }
                framesProduced = framesHere
                curChannelByte += framesHere.toLong() * bppf.toLong()
            }
            Kind.DFF -> {
                val remChBytes = (hdr.totalChannelBytes - curChannelByte).coerceAtMost(2048L).toInt()
                val alignedChBytes = (remChBytes / bppf) * bppf
                if (alignedChBytes <= 0) return Extractor.RESULT_END_OF_INPUT
                val toRead = alignedChBytes * channels
                val ok = input.readFully(dffBuf, 0, toRead, true)
                if (!ok) return Extractor.RESULT_END_OF_INPUT

                val framesHere = minOf(alignedChBytes / bppf, outFloats.size / 2)
                for (f in 0 until framesHere) {
                    for (k in 0 until bppf) {
                        val frameBase = (f * bppf + k) * channels
                        val bl = dffBuf[frameBase]
                        val br = if (channels >= 2) dffBuf[frameBase + 1] else bl
                        dl.pushByte(bl)
                        dr.pushByte(br)
                    }
                    outFloats[f * 2] = dl.sample()
                    outFloats[f * 2 + 1] = dr.sample()
                }
                framesProduced = framesHere
                curChannelByte += framesHere.toLong() * bppf.toLong()
            }
        }

        val byteCount = framesProduced * 2 * 4 // stereo float32
        if (pcmScratch.capacity() < byteCount) {
            pcmScratch.reset(byteCount)
        }
        val bb = ByteBuffer.wrap(pcmScratch.data, 0, byteCount).order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until framesProduced * 2) {
            bb.putFloat(outFloats[i])
        }
        pcmScratch.setPosition(0)
        pcmScratch.setLimit(byteCount)

        val ptsUs = (emittedPcmFrames * 1_000_000L) / TARGET_PCM_RATE.toLong()
        trackOutput?.sampleData(pcmScratch, byteCount)
        trackOutput?.sampleMetadata(ptsUs, C.BUFFER_FLAG_KEY_FRAME, byteCount, 0, null)
        emittedPcmFrames += framesProduced.toLong()

        return Extractor.RESULT_CONTINUE
    }

    /**
     * DoP 輸出（v2.8）：每聲道 2 個 DSD byte 封裝成 24-bit PCM 幀
     * （0x05/0xFA 交替標記），載波率 = DSD 率 / 16。位元序：DSF 為
     * LSB-first 時先反轉每 byte 位元，符合 DoP 規格的 MSB-first。
     */
    private fun readDopFrames(input: ExtractorInput, hdr: DsdHeader): Int {
        val channels = hdr.channels
        val framesWanted = 2048
        val interleaved = ByteArray(framesWanted * 2 * 2)
        var framesHere = 0
        fun bitReverse(b: Byte): Byte {
            var v = b.toInt() and 0xFF
            v = ((v and 0x55) shl 1) or ((v shr 1) and 0x55)
            v = ((v and 0x33) shl 2) or ((v shr 2) and 0x33)
            v = ((v and 0x0F) shl 4) or ((v shr 4) and 0x0F)
            return v.toByte()
        }
        fun fix(b: Byte): Byte = if (hdr.lsbFirst) bitReverse(b) else b
        when (hdr.kind) {
            Kind.DSF -> {
                val blockSz = hdr.blockSizePerChannel
                val offsetInBlock = (curChannelByte % blockSz.toLong()).toInt()
                val needBytes = blockSz * channels
                if (!input.readFully(blockBuf, 0, needBytes, true)) {
                    return Extractor.RESULT_END_OF_INPUT
                }
                val avail = minOf(
                    blockSz - offsetInBlock,
                    (hdr.totalChannelBytes - curChannelByte).toInt(),
                )
                framesHere = minOf(avail / 2, framesWanted)
                if (framesHere <= 0) return Extractor.RESULT_END_OF_INPUT
                for (f in 0 until framesHere) {
                    val base = offsetInBlock + f * 2
                    interleaved[f * 4] = fix(blockBuf[base])
                    interleaved[f * 4 + 1] = fix(blockBuf[base + 1])
                    val br0 = if (channels >= 2) blockBuf[blockSz + base] else blockBuf[base]
                    val br1 = if (channels >= 2) blockBuf[blockSz + base + 1] else blockBuf[base + 1]
                    interleaved[f * 4 + 2] = fix(br0)
                    interleaved[f * 4 + 3] = fix(br1)
                }
            }
            Kind.DFF -> {
                val remChBytes = (hdr.totalChannelBytes - curChannelByte)
                    .coerceAtMost((framesWanted * 2).toLong()).toInt()
                val alignedChBytes = (remChBytes / 2) * 2
                if (alignedChBytes <= 0) return Extractor.RESULT_END_OF_INPUT
                val toRead = alignedChBytes * channels
                if (!input.readFully(dffBuf, 0, toRead, true)) {
                    return Extractor.RESULT_END_OF_INPUT
                }
                framesHere = alignedChBytes / 2
                for (f in 0 until framesHere) {
                    for (k in 0 until 2) {
                        val frameBase = (f * 2 + k) * channels
                        interleaved[f * 4 + k] = fix(dffBuf[frameBase])
                        interleaved[f * 4 + 2 + k] =
                            fix(if (channels >= 2) dffBuf[frameBase + 1] else dffBuf[frameBase])
                    }
                }
            }
        }
        val packed = DopPacker.pack(interleaved, 0, framesHere * 4, 2, dopMarker)
        dopMarker = packed.nextMarker
        val byteCount = packed.pcm.size
        if (pcmScratch.capacity() < byteCount) pcmScratch.reset(byteCount)
        System.arraycopy(packed.pcm, 0, pcmScratch.data, 0, byteCount)
        pcmScratch.setPosition(0)
        pcmScratch.setLimit(byteCount)
        val carrierRate = V28Logic.dopCarrierSampleRate(hdr.sampleRateHz)
            .coerceAtLeast(1)
        val ptsUs = (emittedPcmFrames * 1_000_000L) / carrierRate.toLong()
        trackOutput?.sampleData(pcmScratch, byteCount)
        trackOutput?.sampleMetadata(ptsUs, C.BUFFER_FLAG_KEY_FRAME, byteCount, 0, null)
        emittedPcmFrames += framesHere.toLong()
        curChannelByte += framesHere.toLong() * 2L
        return Extractor.RESULT_CONTINUE
    }

    override fun release() {
        header = null
        decL = null
        decR = null
    }

    private fun createSeekMap(hdr: DsdHeader): SeekMap {
        return object : SeekMap {
            override fun isSeekable(): Boolean = true
            override fun getDurationUs(): Long = hdr.durationUs
            override fun getSeekPoints(timeUs: Long): SeekMap.SeekPoints {
                val clampedUs = timeUs.coerceIn(0L, hdr.durationUs.coerceAtLeast(0L))
                val rawBytes = ((clampedUs * hdr.sampleRateHz.toLong()) / 1_000_000L) / 8L
                val bppf = hdr.bytesPerPcmFrame.toLong()
                val alignedChByte = ((rawBytes / bppf) * bppf).coerceIn(0L, hdr.totalChannelBytes)
                val filePos = when (hdr.kind) {
                    Kind.DSF -> hdr.dataOffset + (alignedChByte / hdr.blockSizePerChannel.toLong()) *
                        (hdr.blockSizePerChannel.toLong() * hdr.channels.toLong())
                    Kind.DFF -> hdr.dataOffset + alignedChByte * hdr.channels.toLong()
                }
                val point = SeekPoint(clampedUs, filePos)
                return SeekMap.SeekPoints(point)
            }
        }
    }

    private fun parseHeader(input: ExtractorInput): DsdHeader? {
        val head = ByteArray(16)
        if (!input.readFully(head, 0, 16, true)) return null
        val fileLen = input.length.takeIf { it > 0L } ?: Long.MAX_VALUE

        if (head[0] == 'D'.code.toByte() && head[1] == 'S'.code.toByte() &&
            head[2] == 'D'.code.toByte() && head[3] == ' '.code.toByte()
        ) {
            // Sony DSF: remaining 12 bytes of DSD chunk + 52 bytes fmt chunk + 12 bytes data header
            val rest = ByteArray(12)
            if (!input.readFully(rest, 0, 12, true)) return null
            val chunkSize = readU64Le(head, 4)
            if (chunkSize > 28L) {
                input.skipFully((chunkSize - 28L).toInt())
            }
            val fmt = ByteArray(52)
            if (!input.readFully(fmt, 0, 52, true)) return null
            if (fmt[0] != 'f'.code.toByte() || fmt[1] != 'm'.code.toByte()) return null
            val fmtSize = readU64Le(fmt, 4)
            val formatId = readU32Le(fmt, 16)
            if (formatId != 0) return null
            val channels = readU32Le(fmt, 24).coerceAtLeast(1)
            val sampleRate = readU32Le(fmt, 28).takeIf { it > 0 } ?: DSD64_BASE_RATE
            val bitsPerSample = readU32Le(fmt, 32)
            val sampleCount = readU64Le(fmt, 36)
            val blockSize = readU32Le(fmt, 44).coerceAtLeast(1)
            if (fmtSize > 52L) {
                input.skipFully((fmtSize - 52L).toInt())
            }
            val dataHdr = ByteArray(12)
            if (!input.readFully(dataHdr, 0, 12, true)) return null
            if (dataHdr[0] != 'd'.code.toByte() || dataHdr[1] != 'a'.code.toByte()) return null
            val dataChunkSize = readU64Le(dataHdr, 4)
            val dataOffset = input.position
            val dataLen = (dataChunkSize - 12L).coerceAtLeast(0L).coerceAtMost(fileLen - dataOffset)
            return DsdHeader(
                kind = Kind.DSF,
                sampleRateHz = sampleRate,
                channels = channels,
                sampleCountPerChannel = sampleCount,
                blockSizePerChannel = blockSize,
                lsbFirst = bitsPerSample <= 1,
                dataOffset = dataOffset,
                dataByteLen = dataLen,
            )
        }

        if (head[0] == 'F'.code.toByte() && head[1] == 'R'.code.toByte() &&
            head[2] == 'M'.code.toByte() && head[3] == '8'.code.toByte() &&
            head[12] == 'D'.code.toByte() && head[13] == 'S'.code.toByte() &&
            head[14] == 'D'.code.toByte() && head[15] == ' '.code.toByte()
        ) {
            // Philips DSDIFF (.dff)
            var sampleRate = DSD64_BASE_RATE
            var channels = 2
            var dataOffset = 0L
            var dataLen = 0L
            val formEnd = (12L + readU64Be(head, 4)).coerceAtMost(fileLen)
            val chdr = ByteArray(12)

            while (input.position + 12L <= formEnd) {
                if (!input.readFully(chdr, 0, 12, true)) break
                val cid = String(chdr, 0, 4, Charsets.US_ASCII)
                val csize = readU64Be(chdr, 4)
                val padded = csize + (csize and 1L)

                if (cid == "PROP" && csize >= 4L) {
                    val propBytes = ByteArray(csize.coerceAtMost(16384L).toInt())
                    if (!input.readFully(propBytes, 0, propBytes.size, true)) break
                    if (csize > propBytes.size) input.skipFully((csize - propBytes.size).toInt())
                    if ((csize and 1L) != 0L) input.skipFully(1)

                    if (propBytes.size >= 4 && String(propBytes, 0, 4, Charsets.US_ASCII) == "SND ") {
                        var p = 4
                        while (p + 12 <= propBytes.size) {
                            val scid = String(propBytes, p, 4, Charsets.US_ASCII)
                            val scsize = readU64Be(propBytes, p + 4).toInt()
                            val sbody = p + 12
                            if (scid == "FS  " && sbody + 4 <= propBytes.size) {
                                sampleRate = readU32Be(propBytes, sbody).takeIf { it > 0 } ?: DSD64_BASE_RATE
                            } else if (scid == "CHNL" && sbody + 2 <= propBytes.size) {
                                channels = (((propBytes[sbody].toInt() and 0xFF) shl 8) or (propBytes[sbody + 1].toInt() and 0xFF))
                                    .coerceAtLeast(1)
                            } else if (scid == "CMPR" && sbody + 4 <= propBytes.size) {
                                if (String(propBytes, sbody, 4, Charsets.US_ASCII) == "DST ") {
                                    return null // DST compressed DFF unsupported
                                }
                            }
                            p = sbody + scsize + (scsize and 1)
                        }
                    }
                } else if (cid == "DSD ") {
                    dataOffset = input.position
                    dataLen = csize.coerceAtMost(fileLen - dataOffset)
                    break
                } else if (cid == "DST ") {
                    return null
                } else {
                    input.skipFully(padded.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                }
            }

            if (dataOffset <= 0L || dataLen <= 0L) return null
            val sampleCount = (dataLen / channels.toLong()) * 8L
            return DsdHeader(
                kind = Kind.DFF,
                sampleRateHz = sampleRate,
                channels = channels,
                sampleCountPerChannel = sampleCount,
                blockSizePerChannel = 1,
                lsbFirst = false,
                dataOffset = dataOffset,
                dataByteLen = dataLen,
            )
        }
        return null
    }

    companion object {
        /**
         * DoP 輸出開關（v2.8）：由播放服務依 DSD 模式 + USB 獨佔狀態設定，
         * 下一首 DSD 曲目生效。關閉時維持既有轉 PCM 路徑。
         */
        @Volatile
        var dopOutputEnabled: Boolean = false

        private const val DSD64_BASE_RATE = 2_822_400
        private const val TARGET_PCM_RATE = 88_200

        private val FIR_LUT_LSB: Array<FloatArray>
        private val FIR_LUT_MSB: Array<FloatArray>

        init {
            val taps = 64
            val fc = 0.0155
            val h = DoubleArray(taps)
            val m = (taps - 1).toDouble()
            var sum = 0.0
            for (i in 0 until taps) {
                val n = i - m * 0.5
                val sinc = if (abs(n) < 1e-12) 2.0 * fc else sin(2.0 * PI * fc * n) / (PI * n)
                val w = 0.42 - 0.5 * cos(2.0 * PI * i / m) + 0.08 * cos(4.0 * PI * i / m)
                val v = sinc * w
                h[i] = v
                sum += v
            }
            val norm = if (abs(sum) > 1e-12) 0.7079 / sum else 1.0
            for (i in 0 until taps) h[i] *= norm

            FIR_LUT_LSB = Array(8) { FloatArray(256) }
            FIR_LUT_MSB = Array(8) { FloatArray(256) }
            for (byteIdx in 0 until 8) {
                for (v in 0 until 256) {
                    var accL = 0.0
                    var accM = 0.0
                    for (bit in 0 until 8) {
                        val tap = h[byteIdx * 8 + bit]
                        accL += (if (((v shr bit) and 1) != 0) 1.0 else -1.0) * tap
                        accM += (if (((v shr (7 - bit)) and 1) != 0) 1.0 else -1.0) * tap
                    }
                    FIR_LUT_LSB[byteIdx][v] = accL.toFloat()
                    FIR_LUT_MSB[byteIdx][v] = accM.toFloat()
                }
            }
        }

        private fun readU32Le(b: ByteArray, o: Int): Int =
            (b[o].toInt() and 0xFF) or
                ((b[o + 1].toInt() and 0xFF) shl 8) or
                ((b[o + 2].toInt() and 0xFF) shl 16) or
                ((b[o + 3].toInt() and 0xFF) shl 24)

        private fun readU64Le(b: ByteArray, o: Int): Long =
            (b[o].toLong() and 0xFFL) or
                ((b[o + 1].toLong() and 0xFFL) shl 8) or
                ((b[o + 2].toLong() and 0xFFL) shl 16) or
                ((b[o + 3].toLong() and 0xFFL) shl 24) or
                ((b[o + 4].toLong() and 0xFFL) shl 32) or
                ((b[o + 5].toLong() and 0xFFL) shl 40) or
                ((b[o + 6].toLong() and 0xFFL) shl 48) or
                ((b[o + 7].toLong() and 0xFFL) shl 56)

        private fun readU32Be(b: ByteArray, o: Int): Int =
            ((b[o].toInt() and 0xFF) shl 24) or
                ((b[o + 1].toInt() and 0xFF) shl 16) or
                ((b[o + 2].toInt() and 0xFF) shl 8) or
                (b[o + 3].toInt() and 0xFF)

        private fun readU64Be(b: ByteArray, o: Int): Long =
            ((b[o].toLong() and 0xFFL) shl 56) or
                ((b[o + 1].toLong() and 0xFFL) shl 48) or
                ((b[o + 2].toLong() and 0xFFL) shl 40) or
                ((b[o + 3].toLong() and 0xFFL) shl 32) or
                ((b[o + 4].toLong() and 0xFFL) shl 24) or
                ((b[o + 5].toLong() and 0xFFL) shl 16) or
                ((b[o + 6].toLong() and 0xFFL) shl 8) or
                (b[o + 7].toLong() and 0xFFL)
    }
}
