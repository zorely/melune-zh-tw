package com.xhd2005.puretone.player

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.mediacodec.MediaCodecUtil
import java.util.concurrent.ConcurrentHashMap

/**
 * Soft/hard decoder adaptation (v2.2, user-reported ALAC still failing on a
 * real device after the v2.1 FFmpeg fallback landed).
 *
 * Root cause of the v2.1 miss: EXTENSION_RENDERER_MODE_ON appends the
 * FFmpeg renderer *after* the platform MediaCodec renderer. When a device
 * declares an ALAC/AC-3/E-AC-3 MediaCodec that is absent, broken, or fails
 * at init/decode time, ExoPlayer picks that renderer first and never falls
 * through to FFmpeg on error — playback just fails.
 *
 * Adaptation policy:
 * - Formats with no reliable platform decoder (ALAC, AC-3, E-AC-3/JOC,
 *   TrueHD, DTS) always go to the bundled FFmpeg software decoder when it
 *   is available, by reporting no MediaCodec for those mimes.
 * - Everything else keeps hardware decoding first.
 * - If a hardware decoder still fails at init/decode time for some other
 *   mime, [markHardDecodeFailed] adds that mime to the software set so the
 *   in-place retry re-selects the FFmpeg renderer instead of failing again.
 */
@OptIn(UnstableApi::class)
object DecoderAdaptation {

    /** Mimes that must not be trusted to a platform MediaCodec. */
    private val ALWAYS_SOFTWARE_MIMES = setOf(
        "audio/alac",
        "audio/ac3",
        "audio/eac3",
        "audio/eac3-joc",
        "audio/true-hd",
        "audio/vnd.dts",
        "audio/vnd.dts.hd",
    )

    /** Mimes whose hardware decoder failed at runtime on this device. */
    private val runtimeFailedMimes: MutableSet<String> =
        ConcurrentHashMap.newKeySet<String>()

    fun shouldForceSoftwareDecode(mimeType: String?): Boolean {
        val mime = mimeType?.lowercase()?.trim().orEmpty()
        if (mime.isEmpty()) return false
        return mime in ALWAYS_SOFTWARE_MIMES || mime in runtimeFailedMimes
    }

    /** Returns true when this mime was newly marked (i.e. a retry may help). */
    fun markHardDecodeFailed(mimeType: String?): Boolean {
        val mime = mimeType?.lowercase()?.trim().orEmpty()
        if (mime.isEmpty() || mime in ALWAYS_SOFTWARE_MIMES) return false
        return runtimeFailedMimes.add(mime)
    }

    fun ffmpegAvailable(): Boolean = runCatching { FfmpegLibrary.isAvailable() }.getOrDefault(false)

    fun ffmpegVersion(): String =
        runCatching { FfmpegLibrary.getVersion() }.getOrNull() ?: "unavailable"

    /**
     * MediaCodecSelector that hides platform decoders for software-forced
     * mimes (only while FFmpeg is actually loadable; otherwise hardware is
     * still better than nothing).
     */
    val mediaCodecSelector: MediaCodecSelector = MediaCodecSelector { mimeType, requiresSecureDecoder, requiresTunnelingDecoder ->
        if (shouldForceSoftwareDecode(mimeType) && ffmpegAvailable()) {
            emptyList<MediaCodecInfo>()
        } else {
            MediaCodecUtil.getDecoderInfos(mimeType, requiresSecureDecoder, requiresTunnelingDecoder)
        }
    }
}
