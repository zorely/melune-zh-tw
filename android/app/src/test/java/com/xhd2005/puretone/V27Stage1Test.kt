package com.xhd2005.puretone

import com.xhd2005.puretone.player.CrossfeedDsp
import com.xhd2005.puretone.player.DlnaProtocol
import com.xhd2005.puretone.player.NetworkV27Options
import com.xhd2005.puretone.player.ReplayGainV27Options
import com.xhd2005.puretone.player.V27Config
import com.xhd2005.puretone.player.V27Logic
import com.xhd2005.puretone.player.applyMono
import com.xhd2005.puretone.player.balanceGains
import com.xhd2005.puretone.plugins.LocalAudioTagParser
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import kotlin.math.abs

class V27Stage1Test {

    @Test
    fun bitPerfectDecisions() {
        assertFalse(
            V27Logic.decideBitPerfect("off", 96000, 24, listOf(48000), 16).bypassDsp,
        )
        val forced = V27Logic.decideBitPerfect("on", 96000, 24, listOf(48000), 16)
        assertTrue(forced.bypassDsp)
        assertTrue(forced.bypassDigitalVolume)
        assertFalse(forced.supported)
        assertEquals("unsupportedRate", forced.reason)
        assertTrue(
            V27Logic.decideBitPerfect("whenPossible", 48000, 16, listOf(48000), 24).bypassDsp,
        )
        assertFalse(
            V27Logic.decideBitPerfect("whenPossible", 192000, 24, listOf(48000), 24).bypassDsp,
        )
    }

    @Test
    fun volumeCurveAndSteps() {
        assertEquals(0.0, V27Logic.hardwareVolumeDbForPercent(100.0, 1.0), 0.001)
        assertEquals(-60.0, V27Logic.hardwareVolumeDbForPercent(0.0, 1.0), 0.001)
        assertTrue(
            V27Logic.hardwareVolumeDbForPercent(50.0, 0.3333) >
                V27Logic.hardwareVolumeDbForPercent(50.0, 1.0),
        )
        assertEquals(50.0, V27Logic.quantizeVolumePercent(52.0, 20), 0.001)
        assertEquals(48000, V27Logic.limitedSampleRate(96000, 48000))
        assertEquals(96000, V27Logic.limitedSampleRate(96000, 0))
    }

    @Test
    fun crossfeedFeedsLowPassedOppositeChannel() {
        val dsp = CrossfeedDsp().apply {
            enabled = true
            strengthDb = 4.5
            cutoffHz = 700.0
            configure(48000.0)
        }
        // DC left-only signal: right channel must pick up the feed.
        var right = 0.0
        repeat(4800) {
            val frame = doubleArrayOf(1.0, 0.0)
            dsp.processFrame(frame, 2)
            right = frame[1]
        }
        assertTrue("right feed should be audible, was $right", right > 0.1)
        assertTrue(right < 1.0)
        // Disabled = untouched.
        dsp.enabled = false
        val frame = doubleArrayOf(0.5, -0.5)
        dsp.processFrame(frame, 2)
        assertEquals(0.5, frame[0], 0.0)
        assertEquals(-0.5, frame[1], 0.0)
    }

    @Test
    fun balanceAndMono() {
        assertEquals(1.0, balanceGains(0.0)[0], 0.001)
        assertEquals(1.0, balanceGains(0.0)[1], 0.001)
        assertEquals(0.0, balanceGains(-1.0)[1], 0.001)
        assertEquals(0.0, balanceGains(1.0)[0], 0.001)
        val frame = doubleArrayOf(1.0, 0.0)
        applyMono(frame, 2)
        assertEquals(0.5, frame[0], 0.0)
        assertEquals(0.5, frame[1], 0.0)
    }

    @Test
    fun replayGainApplied() {
        val track = ReplayGainV27Options(mode = "track", offsetDb = 0.0)
        assertEquals(
            -6.0,
            V27Logic.replayGainAppliedDb(track, -6.0, -4.0, 0.5, 1.0)!!,
            0.001,
        )
        // Album peak 1.0 caps at 0 dB even with +12 offset.
        assertEquals(
            0.0,
            V27Logic.replayGainAppliedDb(
                ReplayGainV27Options(mode = "album", offsetDb = 12.0),
                -6.0, -4.0, 0.5, 1.0,
            )!!,
            0.001,
        )
        assertNull(V27Logic.replayGainAppliedDb(track, null, null, null, null))
        assertNull(
            V27Logic.replayGainAppliedDb(ReplayGainV27Options(mode = "off"), -6.0, null, null, null),
        )
    }

    @Test
    fun configParsingSanitizes() {
        val config = V27Config.fromJson(
            JSONObject(
                """{"usb":{"bitPerfectMode":"whenPossible","warmupSilenceMs":500,
                   "bufferMs":999,"volumeSteps":40,"force16Bit":true},
                   "dsp":{"crossfeedEnabled":true,"crossfeedStrengthDb":99,
                   "crossfeedCutoffHz":50,"balance":2,"monoEnabled":true},
                   "replayGain":{"mode":"album","offsetDb":3},
                   "library":{"metadataEncoding":"big5"},
                   "network":{"bufferSec":45,"chunkKb":256,"quickStart":false}}""",
            ),
        )
        assertEquals("whenPossible", config.usb.bitPerfectMode)
        assertEquals(500, config.usb.warmupSilenceMs)
        assertEquals(200, config.usb.bufferMs)
        assertEquals(40, config.usb.volumeSteps)
        assertTrue(config.usb.force16Bit)
        assertEquals(15.0, config.dsp.crossfeedStrengthDb, 0.001)
        assertEquals(300, config.dsp.crossfeedCutoffHz)
        assertEquals(1.0, config.dsp.balance, 0.001)
        assertEquals("album", config.replayGain.mode)
        assertEquals("big5", config.metadataEncoding)
        assertEquals(45, config.network.bufferSec)
        assertEquals(256, config.network.chunkKb)
        assertFalse(config.network.quickStart)
    }

    @Test
    fun loadControlParams() {
        val quick = V27Logic.loadControlParams(NetworkV27Options(30, 64, true))
        assertEquals(30000, quick[1])
        val slow = V27Logic.loadControlParams(NetworkV27Options(30, 64, false))
        assertTrue(quick[2] < slow[2])
    }

    @Test
    fun mqaDetection() {
        assertTrue(V27Logic.detectMqa("MQAENCODER 1.1"))
        assertFalse(V27Logic.detectMqa("Lavf62.3"))
        assertFalse(V27Logic.detectMqa(""))
        assertFalse(V27Logic.detectMqa(null))
    }

    @Test
    fun flacTagsDiscReplayGainEncoder() {
        val entries = listOf(
            "TITLE=歌", "ARTIST=歌手", "ALBUM=專輯", "DISCNUMBER=2/3",
            "TRACKNUMBER=5", "REPLAYGAIN_TRACK_GAIN=-6.54 dB",
            "REPLAYGAIN_ALBUM_GAIN=-4.00 dB", "REPLAYGAIN_TRACK_PEAK=0.98",
            "ENCODER=MQAENCODER 1.1",
        )
        val payload = buildVorbisPayload(entries)
        val flac = buildFlacWithVorbis(payload)
        val tags = LocalAudioTagParser.parseFlacVorbisComments(ByteArrayInputStream(flac))
        assertEquals(2, tags?.discNumber)
        assertEquals(5, tags?.trackNumber)
        assertEquals(-6.54, tags?.replayGainTrackDb!!, 0.001)
        assertEquals(-4.0, tags?.replayGainAlbumDb!!, 0.001)
        assertEquals(0.98, tags?.replayGainTrackPeak!!, 0.001)
        assertEquals("MQAENCODER 1.1", tags?.encoder)
    }

    @Test
    fun id3TagsDiscReplayGainEncoder() {
        val frames = listOf(
            "TIT2" to "歌", "TPE1" to "歌手", "TPOS" to "1/2", "TRCK" to "3/10",
            "TENC" to "MQA Encoder",
        )
        val mp3 = buildId3v23(frames)
        val tags = LocalAudioTagParser.parseId3v2Frames(ByteArrayInputStream(mp3))
        assertEquals(1, tags?.discNumber)
        assertEquals(3, tags?.trackNumber)
        assertEquals("MQA Encoder", tags?.encoder)
        assertTrue(abs((tags?.title?.length ?: 0) - 1) == 0)
    }

    @Test
    fun upnpServerDescription() {
        val xml = """
            <root><device><friendlyName>NAS</friendlyName>
            <manufacturer>Synology</manufacturer><modelName>DS220</modelName>
            <UDN>uuid:abc</UDN><serviceList>
            <service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
            <controlURL>/ctl/ContentDir</controlURL></service>
            </serviceList></device></root>
        """.trimIndent()
        val server = DlnaProtocol.parseServerDescription(xml, "http://192.168.1.2:50001/desc.xml")
        assertEquals("NAS", server?.friendlyName)
        assertEquals(
            "http://192.168.1.2:50001/ctl/ContentDir",
            server?.contentDirectoryControlUrl,
        )
        assertNull(DlnaProtocol.parseServerDescription("<root></root>", "http://x/"))
    }

    private fun buildVorbisPayload(entries: List<String>): ByteArray {
        val out = mutableListOf<Byte>()
        fun putIntLe(value: Int) {
            out.add((value and 0xFF).toByte())
            out.add(((value shr 8) and 0xFF).toByte())
            out.add(((value shr 16) and 0xFF).toByte())
            out.add(((value shr 24) and 0xFF).toByte())
        }
        val vendor = "test".toByteArray(Charsets.UTF_8)
        putIntLe(vendor.size)
        vendor.forEach { out.add(it) }
        putIntLe(entries.size)
        for (entry in entries) {
            val bytes = entry.toByteArray(Charsets.UTF_8)
            putIntLe(bytes.size)
            bytes.forEach { out.add(it) }
        }
        return out.toByteArray()
    }

    private fun buildFlacWithVorbis(payload: ByteArray): ByteArray {
        val header = byteArrayOf(
            'f'.code.toByte(), 'L'.code.toByte(), 'a'.code.toByte(), 'C'.code.toByte(),
            (0x80 or 4).toByte(),
            ((payload.size shr 16) and 0xFF).toByte(),
            ((payload.size shr 8) and 0xFF).toByte(),
            (payload.size and 0xFF).toByte(),
        )
        return header + payload
    }

    private fun buildId3v23(frames: List<Pair<String, String>>): ByteArray {
        val body = mutableListOf<Byte>()
        for ((id, text) in frames) {
            val payload = byteArrayOf(3) + text.toByteArray(Charsets.UTF_8)
            id.toByteArray(Charsets.US_ASCII).forEach { body.add(it) }
            body.add(((payload.size shr 24) and 0xFF).toByte())
            body.add(((payload.size shr 16) and 0xFF).toByte())
            body.add(((payload.size shr 8) and 0xFF).toByte())
            body.add((payload.size and 0xFF).toByte())
            body.add(0)
            body.add(0)
            payload.forEach { body.add(it) }
        }
        val size = body.size
        val header = byteArrayOf(
            'I'.code.toByte(), 'D'.code.toByte(), '3'.code.toByte(),
            3, 0, 0,
            ((size shr 21) and 0x7F).toByte(),
            ((size shr 14) and 0x7F).toByte(),
            ((size shr 7) and 0x7F).toByte(),
            (size and 0x7F).toByte(),
        )
        return header + body.toByteArray()
    }

    private fun List<Byte>.toByteArray(): ByteArray {
        val result = ByteArray(size)
        for (i in indices) result[i] = this[i]
        return result
    }
}
