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
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * Pure-Kotlin Media3 Extractor for AIFF / AIFC (.aiff, .aif), which Media3 has no
 * built-in extractor for. Parses FORM/AIFF and uncompressed AIFC (compression types
 * NONE / twos = big-endian PCM, sowt = little-endian PCM, raw = unsigned 8-bit,
 * fl32 / fl64 = IEEE float) and emits little-endian audio/raw PCM samples, mirroring
 * [DsdExtractor]'s structure and Media3 API usage.
 *
 * Output encoding: 16-bit -> PCM_16BIT, 24-bit -> PCM_24BIT, 32-bit int -> PCM_32BIT
 * (same encodings WavExtractor produces, which PureToneDspAudioProcessor accepts);
 * every other depth (8-bit, 20-bit, float) is converted to PCM_FLOAT.
 *
 * Limitations: compressed AIFC (ima4, ulaw, alaw, MAC3/MAC6, ...) is unsupported and
 * sniff() still matches, so such files fail extraction instead of playing; the COMM
 * chunk must precede SSND (true for practically all writers); channel layout beyond
 * the channel count is not signalled (AIFF has no channel mask in COMM).
 */
@UnstableApi
class AiffExtractor : Extractor {

    /** Parsed COMM chunk. Pure data so it can be unit-tested on the JVM. */
    data class CommInfo(
        val channels: Int,
        val sampleFrames: Long,
        val bitsPerSample: Int,
        val sampleRateHz: Int,
        val littleEndian: Boolean,
        val unsigned8: Boolean,
        val floatPcm: Boolean,
    ) {
        val bytesPerSample: Int get() = (bitsPerSample + 7) / 8
        val frameSize: Int get() = channels * bytesPerSample
    }

    private data class AiffHeader(
        val comm: CommInfo,
        val dataOffset: Long,
        val dataByteLen: Long,
    ) {
        val totalFrames: Long
            get() {
                val byBytes = if (comm.frameSize > 0) dataByteLen / comm.frameSize else 0L
                return if (comm.sampleFrames > 0L) minOf(comm.sampleFrames, byBytes) else byBytes
            }
        val durationUs: Long
            get() = if (comm.sampleRateHz <= 0) {
                C.TIME_UNSET
            } else {
                (totalFrames * 1_000_000L) / comm.sampleRateHz.toLong()
            }
    }

    private var extractorOutput: ExtractorOutput? = null
    private var trackOutput: TrackOutput? = null
    private var header: AiffHeader? = null
    private var emittedFrames = 0L
    private var pendingSeekByteOffset: Long = -1L

    private var rawBuf = ByteArray(0)
    private val pcmScratch = ParsableByteArray(8192)

    override fun sniff(input: ExtractorInput): Boolean {
        val magic = ByteArray(12)
        return try {
            input.peekFully(magic, 0, 12)
            isAiffFormHeader(magic)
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
        val safeUs = timeUs.coerceAtLeast(0L)
        val frame = ((safeUs * hdr.comm.sampleRateHz.toLong()) / 1_000_000L)
            .coerceIn(0L, hdr.totalFrames)
        emittedFrames = frame
        pendingSeekByteOffset = hdr.dataOffset + frame * hdr.comm.frameSize.toLong()
    }

    override fun read(input: ExtractorInput, seekPosition: PositionHolder): Int {
        if (header == null) {
            if (input.position != 0L) {
                seekPosition.position = 0L
                return Extractor.RESULT_SEEK
            }
            val parsed = try {
                parseHeader(input)
            } catch (_: Exception) {
                null
            } ?: return Extractor.RESULT_END_OF_INPUT
            header = parsed
            rawBuf = ByteArray(FRAMES_PER_SAMPLE * parsed.comm.frameSize)

            trackOutput?.format(
                Format.Builder()
                    .setSampleMimeType(MimeTypes.AUDIO_RAW)
                    .setChannelCount(parsed.comm.channels)
                    .setSampleRate(parsed.comm.sampleRateHz)
                    .setPcmEncoding(outputPcmEncoding(parsed.comm))
                    .setAverageBitrate(
                        (parsed.comm.sampleRateHz.toLong() * parsed.comm.frameSize.toLong() * 8L)
                            .coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                    )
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

        val remainingFrames = hdr.totalFrames - emittedFrames
        if (remainingFrames <= 0L) return Extractor.RESULT_END_OF_INPUT

        val framesHere = minOf(remainingFrames, FRAMES_PER_SAMPLE.toLong()).toInt()
        val rawBytes = framesHere * hdr.comm.frameSize
        if (!input.readFully(rawBuf, 0, rawBytes, true)) {
            return Extractor.RESULT_END_OF_INPUT
        }

        val outBytes = framesHere * hdr.comm.channels * outputBytesPerSample(hdr.comm)
        if (pcmScratch.capacity() < outBytes) {
            pcmScratch.reset(outBytes)
        }
        val written = convertPcmChunk(rawBuf, framesHere, hdr.comm, pcmScratch.data)
        pcmScratch.setPosition(0)
        pcmScratch.setLimit(written)

        val ptsUs = (emittedFrames * 1_000_000L) / hdr.comm.sampleRateHz.toLong()
        trackOutput?.sampleData(pcmScratch, written)
        trackOutput?.sampleMetadata(ptsUs, C.BUFFER_FLAG_KEY_FRAME, written, 0, null)
        emittedFrames += framesHere.toLong()

        return Extractor.RESULT_CONTINUE
    }

    override fun release() {
        header = null
        emittedFrames = 0L
        pendingSeekByteOffset = -1L
    }

    private fun createSeekMap(hdr: AiffHeader): SeekMap {
        return object : SeekMap {
            override fun isSeekable(): Boolean = true
            override fun getDurationUs(): Long = hdr.durationUs
            override fun getSeekPoints(timeUs: Long): SeekMap.SeekPoints {
                val clampedUs = timeUs.coerceIn(0L, hdr.durationUs.coerceAtLeast(0L))
                val frame = ((clampedUs * hdr.comm.sampleRateHz.toLong()) / 1_000_000L)
                    .coerceIn(0L, hdr.totalFrames)
                val filePos = hdr.dataOffset + frame * hdr.comm.frameSize.toLong()
                return SeekMap.SeekPoints(SeekPoint(clampedUs, filePos))
            }
        }
    }

    private fun parseHeader(input: ExtractorInput): AiffHeader? {
        val form = ByteArray(12)
        if (!input.readFully(form, 0, 12, true)) return null
        if (!isAiffFormHeader(form)) return null
        val isAifc = form[11] == 'C'.code.toByte()
        val fileLen = input.length.takeIf { it > 0L } ?: Long.MAX_VALUE

        var comm: CommInfo? = null
        val chunkHdr = ByteArray(8)
        var chunksSeen = 0
        while (chunksSeen < MAX_HEADER_CHUNKS) {
            chunksSeen += 1
            if (!input.readFully(chunkHdr, 0, 8, true)) return null
            val chunkId = String(chunkHdr, 0, 4, Charsets.US_ASCII)
            val chunkSize = readU32Be(chunkHdr, 4) // unsigned, as Long
            val paddedSize = chunkSize + (chunkSize and 1L)

            when (chunkId) {
                "COMM" -> {
                    if (chunkSize < COMM_MIN_SIZE || chunkSize > MAX_COMM_SIZE) return null
                    val payload = ByteArray(chunkSize.toInt())
                    if (!input.readFully(payload, 0, payload.size, true)) return null
                    if ((chunkSize and 1L) != 0L) skipFully(input, 1L)
                    comm = parseCommChunk(payload, isAifc) ?: return null
                }
                "SSND" -> {
                    val parsedComm = comm ?: return null // COMM must precede SSND
                    if (chunkSize < 8L) return null
                    val ssndHead = ByteArray(8)
                    if (!input.readFully(ssndHead, 0, 8, true)) return null
                    val offset = readU32Be(ssndHead, 0)
                    if (offset > chunkSize - 8L) return null
                    val dataOffset = input.position + offset
                    var dataLen = chunkSize - 8L - offset
                    if (fileLen != Long.MAX_VALUE) {
                        dataLen = dataLen.coerceAtMost((fileLen - dataOffset).coerceAtLeast(0L))
                    }
                    if (dataLen <= 0L) return null
                    return AiffHeader(comm = parsedComm, dataOffset = dataOffset, dataByteLen = dataLen)
                }
                else -> {
                    // FVER, MARK, INST, APPL, free, ID3 , ... : skip payload (+ pad byte).
                    // A bogus huge size just runs into EOF and fails the parse.
                    skipFully(input, paddedSize)
                }
            }
        }
        return null
    }

    private fun skipFully(input: ExtractorInput, bytes: Long) {
        var remaining = bytes
        while (remaining > 0L) {
            val step = minOf(remaining, 1_000_000L).toInt()
            input.skipFully(step)
            remaining -= step.toLong()
        }
    }

    companion object {
        private const val FRAMES_PER_SAMPLE = 8192
        private const val MAX_HEADER_CHUNKS = 128
        private const val COMM_MIN_SIZE = 18L
        private const val MAX_COMM_SIZE = 65536L

        /** FORM....AIFF or FORM....AIFC magic (first 12 bytes). */
        fun isAiffFormHeader(head: ByteArray): Boolean {
            if (head.size < 12) return false
            fun asciiAt(offset: Int, text: String): Boolean {
                for (i in text.indices) {
                    if (head[offset + i] != text[i].code.toByte()) return false
                }
                return true
            }
            return asciiAt(0, "FORM") && (asciiAt(8, "AIFF") || asciiAt(8, "AIFC"))
        }

        /**
         * Parses a COMM chunk payload:
         * int16 channels, uint32 sampleFrames, int16 sampleSize, 80-bit float sample
         * rate, and for AIFC a 4-char compression type (+ Pascal-string name, ignored).
         * Returns null for unsupported compression or implausible values.
         */
        fun parseCommChunk(payload: ByteArray, isAifc: Boolean): CommInfo? {
            if (payload.size < 18) return null
            val channels = readI16Be(payload, 0)
            val sampleFrames = readU32Be(payload, 2)
            val bitsPerSample = readI16Be(payload, 6)
            val sampleRate = parseExtendedFloat80(payload, 8).roundToInt()

            if (channels !in 1..8) return null
            if (sampleRate !in 1000..768000) return null

            var littleEndian = false
            var unsigned8 = false
            var floatPcm = false
            if (isAifc) {
                if (payload.size < 22) return null
                when (String(payload, 18, 4, Charsets.US_ASCII)) {
                    "NONE", "twos" -> Unit // big-endian signed PCM
                    "sowt" -> littleEndian = true
                    "raw " -> unsigned8 = true
                    "fl32", "fl64" -> floatPcm = true
                    else -> return null // ima4 / ulaw / alaw / MAC* etc. unsupported
                }
            }
            val bitsOk = if (floatPcm) {
                bitsPerSample == 32 || bitsPerSample == 64
            } else if (unsigned8) {
                bitsPerSample == 8
            } else {
                bitsPerSample in 8..32
            }
            if (!bitsOk) return null

            return CommInfo(
                channels = channels,
                sampleFrames = sampleFrames,
                bitsPerSample = bitsPerSample,
                sampleRateHz = sampleRate,
                littleEndian = littleEndian,
                unsigned8 = unsigned8,
                floatPcm = floatPcm,
            )
        }

        /**
         * IEEE 754 80-bit extended float (1 sign bit, 15-bit exponent biased by 16383,
         * 64-bit mantissa with explicit integer bit) as used for the AIFF sample rate.
         */
        fun parseExtendedFloat80(bytes: ByteArray, offset: Int): Double {
            if (offset + 10 > bytes.size) return 0.0
            val sign = if ((bytes[offset].toInt() and 0x80) != 0) -1.0 else 1.0
            val exponent = (((bytes[offset].toInt() and 0x7F) shl 8) or
                (bytes[offset + 1].toInt() and 0xFF))
            if (exponent == 0) return 0.0
            if (exponent == 0x7FFF) return Double.NaN
            val mantissaHi = readU32Be(bytes, offset + 2).toDouble()
            val mantissaLo = readU32Be(bytes, offset + 6).toDouble()
            val mantissa = mantissaHi * 4294967296.0 + mantissaLo // 2^32
            return sign * mantissa * 2.0.pow((exponent - 16383 - 63).toDouble())
        }

        fun outputPcmEncoding(comm: CommInfo): Int = when {
            comm.floatPcm -> C.ENCODING_PCM_FLOAT
            comm.bitsPerSample == 16 -> C.ENCODING_PCM_16BIT
            comm.bitsPerSample == 24 -> C.ENCODING_PCM_24BIT
            comm.bitsPerSample == 32 -> C.ENCODING_PCM_32BIT
            else -> C.ENCODING_PCM_FLOAT
        }

        fun outputBytesPerSample(comm: CommInfo): Int = when (outputPcmEncoding(comm)) {
            C.ENCODING_PCM_16BIT -> 2
            C.ENCODING_PCM_24BIT -> 3
            else -> 4
        }

        /**
         * Converts [frames] interleaved AIFF frames from [raw] into little-endian PCM in
         * [out] (encoding per [outputPcmEncoding]); returns bytes written. Pure function
         * for JVM unit tests; [out] must hold frames * channels * outputBytesPerSample.
         */
        fun convertPcmChunk(raw: ByteArray, frames: Int, comm: CommInfo, out: ByteArray): Int {
            val samples = frames * comm.channels
            val srcBytes = comm.bytesPerSample
            when (outputPcmEncoding(comm)) {
                C.ENCODING_PCM_16BIT, C.ENCODING_PCM_24BIT, C.ENCODING_PCM_32BIT -> {
                    // Integer passthrough at native depth; only byte order may change.
                    if (comm.littleEndian) {
                        System.arraycopy(raw, 0, out, 0, samples * srcBytes)
                    } else {
                        var s = 0
                        var d = 0
                        repeat(samples) {
                            for (i in 0 until srcBytes) {
                                out[d + i] = raw[s + srcBytes - 1 - i]
                            }
                            s += srcBytes
                            d += srcBytes
                        }
                    }
                    return samples * srcBytes
                }
                else -> {
                    val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
                    var s = 0
                    repeat(samples) {
                        bb.putFloat(decodeSampleToFloat(raw, s, comm))
                        s += srcBytes
                    }
                    return samples * 4
                }
            }
        }

        private fun decodeSampleToFloat(raw: ByteArray, offset: Int, comm: CommInfo): Float {
            if (comm.floatPcm) {
                return if (comm.bitsPerSample == 32) {
                    Float.fromBits(readI32(raw, offset, comm.littleEndian))
                } else {
                    val bits = readI64(raw, offset, comm.littleEndian)
                    Double.fromBits(bits).toFloat()
                }
            }
            if (comm.unsigned8) {
                return ((raw[offset].toInt() and 0xFF) - 128) / 128f
            }
            // Signed integer container of bytesPerSample bytes, sign-extended.
            var value = 0L
            if (comm.littleEndian) {
                for (i in comm.bytesPerSample - 1 downTo 0) {
                    value = (value shl 8) or (raw[offset + i].toLong() and 0xFFL)
                }
            } else {
                for (i in 0 until comm.bytesPerSample) {
                    value = (value shl 8) or (raw[offset + i].toLong() and 0xFFL)
                }
            }
            val containerBits = comm.bytesPerSample * 8
            val shift = 64 - containerBits
            val signed = (value shl shift) shr shift
            return (signed.toDouble() / (1L shl (containerBits - 1)).toDouble()).toFloat()
        }

        private fun readI16Be(b: ByteArray, o: Int): Int {
            val v = ((b[o].toInt() and 0xFF) shl 8) or (b[o + 1].toInt() and 0xFF)
            return if (v >= 0x8000) v - 0x10000 else v
        }

        private fun readU32Be(b: ByteArray, o: Int): Long =
            ((b[o].toLong() and 0xFFL) shl 24) or
                ((b[o + 1].toLong() and 0xFFL) shl 16) or
                ((b[o + 2].toLong() and 0xFFL) shl 8) or
                (b[o + 3].toLong() and 0xFFL)

        private fun readI32(b: ByteArray, o: Int, littleEndian: Boolean): Int {
            return if (littleEndian) {
                (b[o].toInt() and 0xFF) or
                    ((b[o + 1].toInt() and 0xFF) shl 8) or
                    ((b[o + 2].toInt() and 0xFF) shl 16) or
                    ((b[o + 3].toInt() and 0xFF) shl 24)
            } else {
                ((b[o].toInt() and 0xFF) shl 24) or
                    ((b[o + 1].toInt() and 0xFF) shl 16) or
                    ((b[o + 2].toInt() and 0xFF) shl 8) or
                    (b[o + 3].toInt() and 0xFF)
            }
        }

        private fun readI64(b: ByteArray, o: Int, littleEndian: Boolean): Long {
            var v = 0L
            if (littleEndian) {
                for (i in 7 downTo 0) v = (v shl 8) or (b[o + i].toLong() and 0xFFL)
            } else {
                for (i in 0 until 8) v = (v shl 8) or (b[o + i].toLong() and 0xFFL)
            }
            return v
        }
    }
}
