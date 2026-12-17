package com.xhd2005.puretone.player.usb

/**
 * JNI bridge to libmiyin_usb.so (usbdevfs isochronous streaming).
 * Loaded lazily on first USB use so JVM unit tests and non-USB playback
 * never touch the native library.
 */
object UsbAudioNative {

    @Volatile
    private var loaded = false

    @Volatile
    var loadError: String = ""
        private set

    fun ensureLoaded(): Boolean {
        if (loaded) return true
        return try {
            System.loadLibrary("miyin_usb")
            loaded = true
            true
        } catch (e: Throwable) {
            loadError = e.message ?: e.javaClass.simpleName
            false
        }
    }

    external fun nativeOpen(
        fd: Int,
        outEndpoint: Int,
        feedbackEndpoint: Int,
        maxPacket: Int,
        feedbackMaxPacket: Int,
        highSpeed: Boolean,
        sampleRate: Int,
        frameBytes: Int,
    ): Long

    external fun nativeWrite(handle: Long, data: ByteArray, offset: Int, length: Int): Int

    external fun nativeSetPaused(handle: Long, paused: Boolean)

    external fun nativeFlush(handle: Long)

    /** [submittedFrames, queuedFrames, underrunFrames, errors, feedbackMilli, fatal] */
    external fun nativeStats(handle: Long): LongArray

    external fun nativeLastError(handle: Long): String

    external fun nativeClose(handle: Long)
}
