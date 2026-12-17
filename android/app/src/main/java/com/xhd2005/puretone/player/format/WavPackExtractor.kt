package com.xhd2005.puretone.player.format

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
import java.io.ByteArrayOutputStream

/**
 * Media3 Extractor for WavPack (.wv), which Media3 1.5.1 has no extractor
 * or MIME type for. Decoding is done segment-by-segment through the
 * vendored official libwavpack (see [WavPackNative]); this class only
 * walks block headers, so seek/duration come from the 40-bit
 * total_samples / block_index fields in each 32-byte block header.
 *
 * Output is audio/raw PCM, mirroring AiffExtractor/DsdExtractor:
 * float -> PCM_FLOAT, <=16-bit -> PCM_16BIT, 17..24-bit -> PCM_24BIT,
 * >24-bit -> PCM_32BIT (values shifted up to the container depth).
 *
 * Limitations (fail as end-of-input rather than mis-playing):
 * - DSD-in-WavPack (flags DSD_FLAG) and pre-4.0 legacy files: the vendored
 *   decoder is built without ENABLE_DSD / ENABLE_LEGACY.
 * - Hybrid correction file (.wvc) is not read; a hybrid .wv plays its
 *   lossy part only.
 * - ID3v2-prefixed .wv is not sniffed (APEv2 tail tags are the standard;
 *   see [ApeTagParser] for scan-time metadata/cover).
 * - Seek scans block headers from the current position (or from 0 when
 *   seeking backwards); there is no seek table in the format.
 * - Channel mask is not signalled (Media3 1.5.1 Format has no
 *   setChannelMask); multichannel order is WavPack's WAVE order.
 *
 * Register only when [WavPackNative.isAvailable], ahead of the default
 * extractors, exactly like DsdExtractor/AiffExtractor.
 */
@UnstableApi
class WavPackExtractor : Extractor {

    /** Parsed 32-byte WavpackHeader. Pure data, unit-testable on the JVM. */
    data class BlockHeader(
        val blockBytes: Long,
        val version: Int,
        val totalSamples: Long,
        val blockIndex: Long,
        val blockSamples: Long,
        val flags: Long,
    ) {
        val isInitialBlock: Boolean get() = flags and FLAG_INITIAL_BLOCK != 0L
        val isFinalBlock: Boolean get() = flags and FLAG_FINAL_BLOCK != 0L
        val isDsd: Boolean get() = flags and FLAG_DSD != 0L
    }

    private var extractorOutput: ExtractorOutput? = null
    private var trackOutput: TrackOutput? = null

    private var formatEmitted = false
    private var channels = 0
    private var sampleRateHz = 0
    private var bitsPerSample = 0
    private var isFloat = false
    private var totalSamples = -1L
    private var fileLength = -1L

    /** Sample index of the next segment the input is positioned at. */
    private var nextSampleIndex = 0L

    /** Byte position of the next segment, or -1 when unknown. */
    private var nextBytePosition = 0L

    private var seekTargetSample = -1L
    private var seekTargetTimeUs = -1L

    private var pending: WavPackNative.DecodedSegment? = null
    private var pendingStartSample = 0L
    private var pendingDropFrames = 0

    private val pcmScratch = ParsableByteArray(8192)

    override fun sniff(input: ExtractorInput): Boolean {
        val magic = ByteArray(4)
        return try {
            input.peekFully(magic, 0, 4)
            isWavPackMagic(magic)
        } catch (_: Exception) {
            false
        }
    }

    override fun init(output: ExtractorOutput) {
        extractorOutput = output
        trackOutput = output.track(0, C.TRACK_TYPE_AUDIO)
    }

    override fun seek(position: Long, timeUs: Long) {
        // Byte position is only a hint (our SeekMap reports 0); the scan in
        // read() works from the sample target, so ignore [position].
        seekTargetTimeUs = timeUs.coerceAtLeast(0L)
        seekTargetSample = if (sampleRateHz > 0) {
            (seekTargetTimeUs * sampleRateHz.toLong()) / 1_000_000L
        } else {
            -1L
        }
        pending = null
        pendingDropFrames = 0
    }

    override fun read(input: ExtractorInput, seekPosition: PositionHolder): Int {
        if (!WavPackNative.isAvailable) return Extractor.RESULT_END_OF_INPUT
        if (fileLength < 0L && input.length > 0L) fileLength = input.length

        if (!formatEmitted) {
            if (input.position != 0L) {
                seekPosition.position = 0L
                return Extractor.RESULT_SEEK
            }
            val first = readSegment(input) ?: return Extractor.RESULT_END_OF_INPUT
            channels = first.decoded.info.channels
            sampleRateHz = first.decoded.info.sampleRateHz
            bitsPerSample = first.decoded.info.bitsPerSample
            isFloat = first.decoded.info.isFloat
            totalSamples = first.header.totalSamples
            pending = first.decoded
            pendingStartSample = first.header.blockIndex
            nextSampleIndex = first.header.blockIndex + first.decoded.info.frames
            nextBytePosition = input.position
            emitFormat()
            formatEmitted = true
            if (seekTargetTimeUs >= 0L && seekTargetSample < 0L) {
                seekTargetSample =
                    (seekTargetTimeUs * sampleRateHz.toLong()) / 1_000_000L
            }
        }

        if (seekTargetSample >= 0L) {
            val target = seekTargetSample
            seekTargetSample = -1L
            seekTargetTimeUs = -1L
            val result = performSeek(input, seekPosition, target)
            if (result != Extractor.RESULT_CONTINUE) return result
        } else if (pending == null) {
            if (input.position != nextBytePosition) {
                // Loader repositioned us somewhere we did not track; the
                // only safe resync point is the start of the file.
                if (input.position == 0L) {
                    nextSampleIndex = 0L
                    nextBytePosition = 0L
                } else {
                    seekPosition.position = 0L
                    nextSampleIndex = 0L
                    nextBytePosition = 0L
                    return Extractor.RESULT_SEEK
                }
            }
            val segment = readSegment(input) ?: return Extractor.RESULT_END_OF_INPUT
            pending = segment.decoded
            pendingStartSample = segment.header.blockIndex
            pendingDropFrames = 0
            nextSampleIndex = segment.header.blockIndex + segment.decoded.info.frames
            nextBytePosition = input.position
        }

        val decoded = pending ?: return Extractor.RESULT_END_OF_INPUT
        pending = null
        emitPcm(decoded, pendingStartSample, pendingDropFrames)
        pendingDropFrames = 0
        return Extractor.RESULT_CONTINUE
    }

    override fun release() {
        pending = null
        formatEmitted = false
        nextSampleIndex = 0L
        nextBytePosition = 0L
        seekTargetSample = -1L
        seekTargetTimeUs = -1L
    }

    private fun emitFormat() {
        val durationUs = durationUs()
        val averageBitrate = if (fileLength > 0L && durationUs > 0L) {
            (fileLength * 8_000_000L / durationUs)
                .coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        } else {
            Format.NO_VALUE
        }
        trackOutput?.format(
            Format.Builder()
                .setSampleMimeType(MimeTypes.AUDIO_RAW)
                .setCodecs("wvpk")
                .setChannelCount(channels)
                .setSampleRate(sampleRateHz)
                .setPcmEncoding(pcmEncoding(bitsPerSample, isFloat))
                .setAverageBitrate(averageBitrate)
                .build(),
        )
        extractorOutput?.seekMap(createSeekMap(durationUs))
        extractorOutput?.endTracks()
    }

    private fun durationUs(): Long =
        if (totalSamples > 0L && sampleRateHz > 0) {
            totalSamples * 1_000_000L / sampleRateHz.toLong()
        } else {
            C.TIME_UNSET
        }

    private fun createSeekMap(durationUs: Long): SeekMap = object : SeekMap {
        override fun isSeekable(): Boolean = durationUs != C.TIME_UNSET
        override fun getDurationUs(): Long = durationUs
        override fun getSeekPoints(timeUs: Long): SeekMap.SeekPoints {
            // No seek table exists; position 0 plus the header scan in
            // read() is the honest mechanism.
            val clamped = if (durationUs == C.TIME_UNSET) {
                timeUs.coerceAtLeast(0L)
            } else {
                timeUs.coerceIn(0L, durationUs)
            }
            return SeekMap.SeekPoints(SeekPoint(clamped, 0L))
        }
    }

    /**
     * Scans block headers until the segment containing [targetSample],
     * decodes it into [pending] with a frame drop, or asks the loader to
     * reposition to 0 when the target is behind the current position.
     */
    private fun performSeek(
        input: ExtractorInput,
        seekPosition: PositionHolder,
        targetSample: Long,
    ): Int {
        val canScanForward = input.position == nextBytePosition &&
            targetSample >= nextSampleIndex
        if (!canScanForward && input.position != 0L) {
            seekPosition.position = 0L
            nextSampleIndex = 0L
            nextBytePosition = 0L
            seekTargetSample = targetSample
            return Extractor.RESULT_SEEK
        }
        if (input.position == 0L) {
            nextSampleIndex = 0L
            nextBytePosition = 0L
        }
        while (true) {
            val headerBytes = ByteArray(WavPackNative.BLOCK_HEADER_BYTES)
            val peeked = try {
                input.peekFully(headerBytes, 0, headerBytes.size, true)
            } catch (_: Exception) {
                false
            }
            if (!peeked) return Extractor.RESULT_END_OF_INPUT
            val header = parseBlockHeader(headerBytes)
                ?: return Extractor.RESULT_END_OF_INPUT
            if (header.isDsd) return Extractor.RESULT_END_OF_INPUT
            val segmentEndSample = header.blockIndex + header.blockSamples
            if (targetSample < segmentEndSample) {
                val segment = readSegment(input)
                    ?: return Extractor.RESULT_END_OF_INPUT
                pending = segment.decoded
                pendingStartSample = segment.header.blockIndex
                pendingDropFrames =
                    (targetSample - segment.header.blockIndex)
                        .coerceIn(0L, segment.decoded.info.frames.toLong()).toInt()
                nextSampleIndex =
                    segment.header.blockIndex + segment.decoded.info.frames
                nextBytePosition = input.position
                return Extractor.RESULT_CONTINUE
            }
            // Skip this whole block and keep scanning. Multichannel
            // segments share one blockIndex, so skipping block-by-block
            // still re-checks the segment boundary each iteration.
            if (!skipFully(input, header.blockBytes)) {
                return Extractor.RESULT_END_OF_INPUT
            }
            nextBytePosition = input.position
            nextSampleIndex = segmentEndSample
        }
    }

    private class Segment(
        val header: BlockHeader,
        val decoded: WavPackNative.DecodedSegment,
    )

    /**
     * Reads one segment (INITIAL_BLOCK..FINAL_BLOCK) at the current input
     * position and decodes it. Returns null at EOF / non-WavPack tail
     * (APEv2, ID3v1) / unsupported DSD / decode failure.
     */
    private fun readSegment(input: ExtractorInput): Segment? {
        val bytes = ByteArrayOutputStream()
        var firstHeader: BlockHeader? = null
        while (true) {
            val headerBytes = ByteArray(WavPackNative.BLOCK_HEADER_BYTES)
            if (!input.readFully(headerBytes, 0, headerBytes.size, true)) {
                return null
            }
            val header = parseBlockHeader(headerBytes) ?: return null
            if (header.isDsd) return null
            if (firstHeader == null) firstHeader = header
            val bodyBytes = header.blockBytes - WavPackNative.BLOCK_HEADER_BYTES
            if (bodyBytes < 0L || bodyBytes > MAX_SEGMENT_BYTES) return null
            bytes.write(headerBytes)
            if (bodyBytes > 0L) {
                val body = ByteArray(bodyBytes.toInt())
                if (!input.readFully(body, 0, body.size, true)) return null
                bytes.write(body)
            }
            if (bytes.size() > MAX_SEGMENT_BYTES) return null
            if (header.isFinalBlock) break
            // A lone block without FINAL (very old writers) still decodes.
            if (!header.isInitialBlock && firstHeader === header) break
        }
        val decoded = WavPackNative.decodeSegment(bytes.toByteArray()) ?: return null
        return Segment(firstHeader ?: return null, decoded)
    }

    private fun emitPcm(
        decoded: WavPackNative.DecodedSegment,
        startSample: Long,
        dropFrames: Int,
    ) {
        val info = decoded.info
        val drop = dropFrames.coerceIn(0, info.frames)
        val frames = info.frames - drop
        if (frames <= 0) return
        val bytesPerSample = outputBytesPerSample(bitsPerSample, isFloat)
        val outBytes = frames * info.channels * bytesPerSample
        if (pcmScratch.capacity() < outBytes) pcmScratch.reset(outBytes)
        val out = pcmScratch.data
        var o = 0
        var i = drop * info.channels
        val end = i + frames * info.channels
        while (i < end) {
            val v = decoded.samples[i]
            when (bytesPerSample) {
                2 -> {
                    val s = (v shl (16 - bitsPerSample).coerceAtLeast(0))
                        .coerceIn(-32768, 32767)
                    out[o++] = (s and 0xFF).toByte()
                    out[o++] = ((s shr 8) and 0xFF).toByte()
                }
                3 -> {
                    val s = v shl (24 - bitsPerSample).coerceAtLeast(0)
                    out[o++] = (s and 0xFF).toByte()
                    out[o++] = ((s shr 8) and 0xFF).toByte()
                    out[o++] = ((s shr 16) and 0xFF).toByte()
                }
                else -> {
                    // PCM_FLOAT (bit pattern as-is) or PCM_32BIT.
                    val s = if (isFloat) v else v shl (32 - bitsPerSample).coerceAtLeast(0)
                    out[o++] = (s and 0xFF).toByte()
                    out[o++] = ((s shr 8) and 0xFF).toByte()
                    out[o++] = ((s shr 16) and 0xFF).toByte()
                    out[o++] = ((s shr 24) and 0xFF).toByte()
                }
            }
            i++
        }
        pcmScratch.setPosition(0)
        pcmScratch.setLimit(o)
        val ptsUs = if (sampleRateHz > 0) {
            (startSample + drop) * 1_000_000L / sampleRateHz.toLong()
        } else {
            0L
        }
        trackOutput?.sampleData(pcmScratch, o)
        trackOutput?.sampleMetadata(ptsUs, C.BUFFER_FLAG_KEY_FRAME, o, 0, null)
    }

    private fun skipFully(input: ExtractorInput, length: Long): Boolean {
        var remaining = length
        val scratch = ByteArray(8192)
        while (remaining > 0L) {
            val chunk = minOf(remaining, scratch.size.toLong()).toInt()
            if (!input.readFully(scratch, 0, chunk, true)) return false
            remaining -= chunk
        }
        return true
    }

    companion object {
        private const val FLAG_INITIAL_BLOCK = 0x800L
        private const val FLAG_FINAL_BLOCK = 0x1000L
        private const val FLAG_DSD = 0x80000000L
        private const val MAX_SEGMENT_BYTES = 64L * 1024L * 1024L

        fun isWavPackMagic(bytes: ByteArray): Boolean =
            bytes.size >= 4 &&
                bytes[0] == 'w'.code.toByte() && bytes[1] == 'v'.code.toByte() &&
                bytes[2] == 'p'.code.toByte() && bytes[3] == 'k'.code.toByte()

        /**
         * Parses a 32-byte little-endian WavpackHeader (wavpack.h):
         * ckID, ckSize, version, block_index_u8, total_samples_u8,
         * total_samples, block_index, block_samples, flags, crc.
         * total_samples is 40-bit with an all-ones low word = unknown (-1).
         */
        fun parseBlockHeader(bytes: ByteArray): BlockHeader? {
            if (bytes.size < WavPackNative.BLOCK_HEADER_BYTES) return null
            if (!isWavPackMagic(bytes)) return null
            val ckSize = u32Le(bytes, 4)
            val blockBytes = ckSize + 8L
            if (blockBytes < WavPackNative.BLOCK_HEADER_BYTES) return null
            val version = u16Le(bytes, 8)
            val blockIndexU8 = bytes[10].toLong() and 0xFFL
            val totalSamplesU8 = bytes[11].toLong() and 0xFFL
            val totalLow = u32Le(bytes, 12)
            val totalSamples = if (totalLow == 0xFFFFFFFFL) {
                -1L
            } else {
                totalLow + (totalSamplesU8 shl 32) - totalSamplesU8
            }
            val blockIndex = u32Le(bytes, 16) + (blockIndexU8 shl 32)
            return BlockHeader(
                blockBytes = blockBytes,
                version = version,
                totalSamples = totalSamples,
                blockIndex = blockIndex,
                blockSamples = u32Le(bytes, 20),
                flags = u32Le(bytes, 24),
            )
        }

        fun pcmEncoding(bitsPerSample: Int, isFloat: Boolean): Int = when {
            isFloat -> C.ENCODING_PCM_FLOAT
            bitsPerSample <= 16 -> C.ENCODING_PCM_16BIT
            bitsPerSample <= 24 -> C.ENCODING_PCM_24BIT
            else -> C.ENCODING_PCM_32BIT
        }

        fun outputBytesPerSample(bitsPerSample: Int, isFloat: Boolean): Int = when {
            isFloat -> 4
            bitsPerSample <= 16 -> 2
            bitsPerSample <= 24 -> 3
            else -> 4
        }

        private fun u16Le(b: ByteArray, off: Int): Int =
            (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

        private fun u32Le(b: ByteArray, off: Int): Long =
            (b[off].toLong() and 0xFFL) or
                ((b[off + 1].toLong() and 0xFFL) shl 8) or
                ((b[off + 2].toLong() and 0xFFL) shl 16) or
                ((b[off + 3].toLong() and 0xFFL) shl 24)
    }
}
