package com.xhd2005.puretone.player.usb

import android.media.AudioDeviceInfo
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.AuxEffectInfo
import androidx.media3.common.Format
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.Clock
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.audio.AudioSink
import java.nio.ByteBuffer

/**
 * Chooses between system output ([systemSink], DefaultAudioSink) and USB
 * DAC exclusive output ([usbSink]) at configure time (v2.6).
 *
 * The choice is locked for the duration of one configuration: USB is
 * used only when exclusive mode is on, this deck is the service's
 * preferred (active) deck, and the DAC can carry the format. Any USB
 * configure failure falls back to system output for that configuration
 * instead of erroring playback — the failure reason stays visible in
 * the manager diagnostics. Mid-stream USB death (unplug) is handled by
 * the service watchdog, which reconfigures on the system path.
 */
@OptIn(UnstableApi::class)
class SwitchingAudioSink(
    private val systemSink: AudioSink,
    private val usbSink: UsbAudioSink,
    private val manager: UsbAudioManager,
    private val deckIndex: Int,
) : AudioSink {

    @Volatile
    var usingUsb: Boolean = false
        private set

    private var activeSink: AudioSink = systemSink
    private var listener: AudioSink.Listener? = null

    override fun setListener(listener: AudioSink.Listener) {
        this.listener = listener
        systemSink.setListener(listener)
        usbSink.setListener(listener)
    }

    override fun setPlayerId(playerId: PlayerId?) {
        systemSink.setPlayerId(playerId)
        usbSink.setPlayerId(playerId)
    }

    override fun setClock(clock: Clock) {
        systemSink.setClock(clock)
        usbSink.setClock(clock)
    }

    override fun supportsFormat(format: Format): Boolean =
        systemSink.supportsFormat(format) || usbSink.supportsFormat(format)

    override fun getFormatSupport(format: Format): Int {
        val system = systemSink.getFormatSupport(format)
        if (system == AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY) return system
        val usb = usbSink.getFormatSupport(format)
        return if (usb != AudioSink.SINK_FORMAT_UNSUPPORTED) usb else system
    }

    override fun configure(
        inputFormat: Format,
        specifiedBufferSize: Int,
        outputChannels: IntArray?,
    ) {
        val wantUsb = manager.exclusiveEnabled &&
            deckIndex == manager.preferredDeckIndex &&
            usbSink.supportsFormat(inputFormat)
        if (wantUsb) {
            try {
                usbSink.configure(inputFormat, specifiedBufferSize, outputChannels)
                activeSink = usbSink
                usingUsb = true
                return
            } catch (e: AudioSink.ConfigurationException) {
                // Clean fallback: same configuration continues on system
                // output; diagnostics keep the USB failure reason.
                runCatching { usbSink.reset() }
            }
        }
        activeSink = systemSink
        usingUsb = false
        systemSink.configure(inputFormat, specifiedBufferSize, outputChannels)
    }

    override fun play() = activeSink.play()

    override fun pause() = activeSink.pause()

    override fun handleBuffer(
        buffer: ByteBuffer,
        presentationTimeUs: Long,
        encodedAccessUnitCount: Int,
    ): Boolean = activeSink.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)

    override fun playToEndOfStream() = activeSink.playToEndOfStream()

    override fun isEnded(): Boolean = activeSink.isEnded()

    override fun hasPendingData(): Boolean = activeSink.hasPendingData()

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long =
        activeSink.getCurrentPositionUs(sourceEnded)

    override fun handleDiscontinuity() = activeSink.handleDiscontinuity()

    override fun setPlaybackParameters(playbackParameters: PlaybackParameters) {
        systemSink.setPlaybackParameters(playbackParameters)
        usbSink.setPlaybackParameters(playbackParameters)
    }

    override fun getPlaybackParameters(): PlaybackParameters =
        activeSink.getPlaybackParameters()

    override fun setSkipSilenceEnabled(skipSilenceEnabled: Boolean) {
        systemSink.setSkipSilenceEnabled(skipSilenceEnabled)
        usbSink.setSkipSilenceEnabled(skipSilenceEnabled)
    }

    override fun getSkipSilenceEnabled(): Boolean = activeSink.getSkipSilenceEnabled()

    override fun setAudioAttributes(audioAttributes: AudioAttributes) {
        systemSink.setAudioAttributes(audioAttributes)
        usbSink.setAudioAttributes(audioAttributes)
    }

    override fun getAudioAttributes(): AudioAttributes =
        activeSink.getAudioAttributes() ?: AudioAttributes.DEFAULT

    override fun setAudioSessionId(audioSessionId: Int) {
        systemSink.setAudioSessionId(audioSessionId)
        usbSink.setAudioSessionId(audioSessionId)
    }

    override fun setAuxEffectInfo(auxEffectInfo: AuxEffectInfo) {
        systemSink.setAuxEffectInfo(auxEffectInfo)
        usbSink.setAuxEffectInfo(auxEffectInfo)
    }

    override fun setPreferredDevice(audioDeviceInfo: AudioDeviceInfo?) {
        systemSink.setPreferredDevice(audioDeviceInfo)
        usbSink.setPreferredDevice(audioDeviceInfo)
    }

    override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
        systemSink.setOutputStreamOffsetUs(outputStreamOffsetUs)
        usbSink.setOutputStreamOffsetUs(outputStreamOffsetUs)
    }

    override fun enableTunnelingV21() = systemSink.enableTunnelingV21()

    override fun disableTunneling() = systemSink.disableTunneling()

    override fun setVolume(volume: Float) {
        systemSink.setVolume(volume)
        usbSink.setVolume(volume)
    }

    override fun flush() = activeSink.flush()

    override fun reset() {
        runCatching { systemSink.reset() }
        runCatching { usbSink.reset() }
        activeSink = systemSink
        usingUsb = false
    }

    override fun release() {
        runCatching { systemSink.release() }
        runCatching { usbSink.release() }
    }
}
