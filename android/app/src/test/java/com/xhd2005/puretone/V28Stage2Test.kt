package com.xhd2005.puretone

import com.xhd2005.puretone.player.DopPacker
import com.xhd2005.puretone.player.FlacVerbatimEncoder
import com.xhd2005.puretone.player.SacdIso
import com.xhd2005.puretone.player.V28Config
import com.xhd2005.puretone.player.V28Logic
import com.xhd2005.puretone.player.WavStreamHeader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.RandomAccessFile

class V28Stage2Test {

    @Test
    fun dopPackingAlternatesMarkers() {
        val dsd = byteArrayOf(0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88.toByte())
        val result = DopPacker.pack(dsd, 0, dsd.size, channels = 2)
        assertEquals(12, result.pcm.size)
        assertEquals(0x05, result.pcm[2].toInt() and 0xFF)
        assertEquals(0x05, result.pcm[5].toInt() and 0xFF)
        assertEquals(0xFA, result.pcm[8].toInt() and 0xFF)
        assertEquals(0xFA, result.pcm[11].toInt() and 0xFF)
        assertEquals(0x22, result.pcm[0].toInt() and 0xFF)
        assertEquals(0x11, result.pcm[1].toInt() and 0xFF)
        assertEquals(DopPacker.MARKER_A, result.nextMarker)
        assertTrue(DopPacker.isDopFrame(result.pcm, 0, 2, DopPacker.MARKER_A))
        assertTrue(DopPacker.isDopFrame(result.pcm, 6, 2, DopPacker.MARKER_B))
        assertEquals(176400, V28Logic.dopCarrierSampleRate(2822400))
        assertEquals(352800, V28Logic.dopCarrierSampleRate(5644800))
        assertEquals(705600, V28Logic.dopCarrierSampleRate(11289600))
    }

    @Test
    fun dsdModeDecisions() {
        assertEquals(
            "pcm",
            V28Logic.decideDsdMode("dop", false, false, true).effective,
        )
        assertEquals(
            "dop",
            V28Logic.decideDsdMode("native", true, false, true).effective,
        )
        assertEquals(
            "native",
            V28Logic.decideDsdMode("native", true, true, false).effective,
        )
        assertTrue(
            V28Logic.decideDsdMode("dop", true, false, false).notice.isNotBlank(),
        )
    }

    @Test
    fun castSampleRateCaps() {
        assertEquals(96000, V28Logic.castStreamSampleRate(192000, 96000))
        assertEquals(48000, V28Logic.castStreamSampleRate(192000, 48000))
        assertEquals(44100, V28Logic.castStreamSampleRate(44100, 96000))
        assertEquals(192000, V28Logic.castStreamSampleRate(192000, 0))
    }

    @Test
    fun hiresDeviceMatchingAndPolicyParsing() {
        assertTrue(V28Logic.matchHiResDirectDevice("LG", "LM-V500N").brandMatched)
        assertTrue(V28Logic.matchHiResDirectDevice("Sony", "XQ-DQ72").brandMatched)
        assertTrue(V28Logic.matchHiResDirectDevice("FiiO", "M11").brandMatched)
        assertFalse(V28Logic.matchHiResDirectDevice("Unknown", "X1").brandMatched)
        val xml = """
            <audioPolicyConfiguration><modules><module name="primary">
            <mixPorts>
            <mixPort name="direct_pcm" role="source" flags="AUDIO_OUTPUT_FLAG_DIRECT">
              <profile name="" format="AUDIO_FORMAT_PCM_24_BIT_PACKED"
                samplingRates="44100,48000,96000,192000"
                channelMasks="AUDIO_CHANNEL_OUT_STEREO"/>
            </mixPort>
            <mixPort name="primary output" role="source" flags="AUDIO_OUTPUT_FLAG_PRIMARY">
              <profile name="" format="AUDIO_FORMAT_PCM_16_BIT" samplingRates="48000"/>
            </mixPort>
            </mixPorts></module></modules></audioPolicyConfiguration>
        """.trimIndent()
        val outputs = V28Logic.parseAudioPolicyConfiguration(xml)
        assertEquals(1, outputs.count { it.isDirect })
        assertTrue(V28Logic.hiResDirectSupportedRates(outputs).contains(192000))
    }

    @Test
    fun wavAndFlacStreamHeaders() {
        val wav = WavStreamHeader.build(48000, 2, 16)
        assertEquals("RIFF", String(wav, 0, 4, Charsets.US_ASCII))
        assertEquals("WAVE", String(wav, 8, 4, Charsets.US_ASCII))
        val encoder = FlacVerbatimEncoder(48000, 2, 16)
        val header = encoder.streamHeader()
        assertEquals("fLaC", String(header, 0, 4, Charsets.US_ASCII))
        val pcm = ByteArray(4096 * 2 * 2) { (it % 251).toByte() }
        val frame = encoder.encodeFrame(pcm, 0, pcm.size)
        assertTrue(frame.isNotEmpty())
        // FLAC frame sync: 0xFFF8/0xFFF9
        assertEquals(0xFF, frame[0].toInt() and 0xFF)
        assertTrue((frame[1].toInt() and 0xFE) == 0xF8)
    }

    @Test
    fun v28ConfigDefaultsAreOff() {
        val config = V28Config.fromJson(null)
        assertFalse(config.upnpRenderer.autoStart)
        assertFalse(config.upnpRenderer.shareLibrary)
        assertEquals("pcm", config.dsd.mode)
        assertFalse(config.hiresDirect.enabled)
        assertEquals(96000, config.processedCast.sampleRateCapHz)
    }

    /** 自製 SACD ISO fixture：PVD + Master TOC + Area TOC + 2 曲。 */
    private fun writeSacdFixture(dst: Boolean): File {
        val file = File.createTempFile("sacd-fixture", ".iso")
        file.deleteOnExit()
        val sectorSize = SacdIso.SECTOR_SIZE
        RandomAccessFile(file, "rw").use { raf ->
            raf.setLength(sectorSize * 700L)
            fun writeSector(lsn: Long, fill: (ByteArray) -> Unit) {
                val sector = ByteArray(sectorSize)
                fill(sector)
                raf.seek(lsn * sectorSize)
                raf.write(sector)
            }
            fun putU32be(sector: ByteArray, offset: Int, value: Long) {
                sector[offset] = ((value shr 24) and 0xFF).toByte()
                sector[offset + 1] = ((value shr 16) and 0xFF).toByte()
                sector[offset + 2] = ((value shr 8) and 0xFF).toByte()
                sector[offset + 3] = (value and 0xFF).toByte()
            }
            // ISO9660 PVD at LSN 16
            writeSector(16) { sector ->
                sector[0] = 1
                "CD001".toByteArray(Charsets.US_ASCII).copyInto(sector, 1)
                "SACD_TEST_VOLUME".toByteArray(Charsets.US_ASCII).copyInto(sector, 40)
            }
            // Master TOC at LSN 510, area1 toc at 540
            writeSector(510) { sector ->
                "SACDMTOC".toByteArray(Charsets.US_ASCII).copyInto(sector, 0)
                "TESTCATALOG".toByteArray(Charsets.US_ASCII).copyInto(sector, 10)
                putU32be(sector, 0x40, 540)
                putU32be(sector, 0x50, 0)
            }
            // Area TOC at LSN 540 (track table spans into next sector)
            val toc = ByteArray(sectorSize * 2)
            "SACDATOC".toByteArray(Charsets.US_ASCII).copyInto(toc, 0)
            toc[0x0F] = if (dst) 0 else 1 // frame_format (0 = DST)
            toc[0x10] = 2 // channels
            toc[0x14] = if (dst) 1 else 0 // area_uses_dst
            toc[0x70] = 2 // n_tracks
            putU32be(toc, 0x74, 600)
            putU32be(toc, 0x74 + 4, 610)
            val lengthOffset = 0x74 + 255 * 4
            putU32be(toc, lengthOffset, 10)
            putU32be(toc, lengthOffset + 4, 10)
            raf.seek(540L * sectorSize)
            raf.write(toc)
            // Audio sectors with one audio packet each (data_type=2)
            for (lsn in 600L until 620L) {
                writeSector(lsn) { sector ->
                    sector[0] = 1 // packet_info_count=1, frame_info_count=0
                    val length = 1000
                    val value = (2 shl 13) or length
                    sector[1] = ((value shr 8) and 0xFF).toByte()
                    sector[2] = (value and 0xFF).toByte()
                    for (i in 0 until length) {
                        sector[3 + i] = 0x69
                    }
                }
            }
        }
        return file
    }

    @Test
    fun sacdIsoFixtureParses() {
        val disc = SacdIso.parse(writeSacdFixture(dst = false))
        assertEquals("SACD_TEST_VOLUME", disc.iso9660VolumeId)
        assertEquals(1, disc.areas.size)
        assertEquals(2, disc.tracks.size)
        assertEquals(600L, disc.tracks[0].startLsn)
        assertFalse(disc.tracks[0].dst)
        assertEquals(2, disc.tracks[0].channels)
    }

    @Test
    fun sacdPlainDsdExtractsToDsf() {
        val iso = writeSacdFixture(dst = false)
        val disc = SacdIso.parse(iso)
        val out = File.createTempFile("sacd-track", ".dsf")
        out.deleteOnExit()
        SacdIso.extractTrackToDsf(iso, disc.tracks[0], out)
        assertTrue(out.length() > 100)
        val head = ByteArray(4)
        out.inputStream().use { it.read(head) }
        assertEquals("DSD ", String(head, Charsets.US_ASCII))
    }

    @Test
    fun sacdDstIsExplicitlyUnsupported() {
        val iso = writeSacdFixture(dst = true)
        val disc = SacdIso.parse(iso)
        assertTrue(disc.tracks[0].dst)
        try {
            SacdIso.extractTrackToDsf(
                iso,
                disc.tracks[0],
                File.createTempFile("sacd-dst", ".dsf"),
            )
            fail("DST should throw")
        } catch (e: SacdIso.SacdException) {
            assertTrue(e.message!!.contains("DST"))
        }
    }
}
