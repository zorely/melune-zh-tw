package com.xhd2005.puretone.player.format

/**
 * JNI bridge to the vendored WavPack 5.9.0 decoder (BSD-3-Clause,
 * android/app/src/main/cpp/wavpack/, see NOTICE.md there).
 *
 * The native library is built by the CMake fragment in
 * [CMakeLists.fragment.txt] next to this file; until the coordinator merges
 * that fragment into cpp/CMakeLists.txt, [isAvailable] is false and
 * [WavPackExtractor] must not be registered.
 */
object WavPackNative {

    /** WavpackGetMode() bits (include/wavpack.h). */
    const val MODE_LOSSLESS = 0x2
    const val MODE_HYBRID = 0x4
    const val MODE_FLOAT = 0x8

    val isAvailable: Boolean = try {
        System.loadLibrary("miyin_wavpack")
        true
    } catch (_: Throwable) {
        false
    }

    data class SegmentInfo(
        val channels: Int,
        val sampleRateHz: Int,
        val bitsPerSample: Int,
        val mode: Int,
        val frames: Int,
    ) {
        val isFloat: Boolean get() = mode and MODE_FLOAT != 0
        val isLossless: Boolean get() = mode and MODE_LOSSLESS != 0
        val isHybrid: Boolean get() = mode and MODE_HYBRID != 0
    }

    class DecodedSegment(val info: SegmentInfo, val samples: IntArray)

    /**
     * Decodes one WavPack segment: concatenated blocks from an
     * INITIAL_BLOCK through its FINAL_BLOCK (one block for mono/stereo).
     * Samples are interleaved int32 at native magnitude (16-bit file ->
     * +/-32767, 24-bit -> +/-8388607); float files return IEEE float bit
     * patterns normalized to +/-1.0. Returns null on any decode failure.
     */
    fun decodeSegment(segment: ByteArray): DecodedSegment? {
        if (!isAvailable || segment.size < BLOCK_HEADER_BYTES) return null
        val infoOut = IntArray(5)
        val samples = try {
            decodeSegment(segment, infoOut)
        } catch (_: Throwable) {
            null
        } ?: return null
        val info = SegmentInfo(
            channels = infoOut[0],
            sampleRateHz = infoOut[1],
            bitsPerSample = infoOut[2],
            mode = infoOut[3],
            frames = infoOut[4],
        )
        if (info.channels <= 0 || info.frames <= 0 ||
            samples.size < info.frames * info.channels
        ) {
            return null
        }
        return DecodedSegment(info, samples)
    }

    fun versionString(): String? =
        if (isAvailable) runCatching { libraryVersion() }.getOrNull() else null

    // External names must match the JNI symbols in wavpack_jni.c exactly.
    private external fun decodeSegment(data: ByteArray, infoOut: IntArray): IntArray?

    private external fun libraryVersion(): String?

    const val BLOCK_HEADER_BYTES = 32
}
