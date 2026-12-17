package com.xhd2005.puretone

import com.xhd2005.puretone.plugins.LocalAudioTagParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets

/**
 * MP4/M4A codec + iTunes purchase + Dolby Atmos (dec3 JOC) probe.
 * Synthetic boxes only — no real Atmos/JOC file was available, so the JOC
 * case is a constructed dec3 extension per ETSI TS 103 420.
 */
class Mp4AudioProbeTest {

    private fun atom(type: String, body: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        val size = 8 + body.size
        out.write(byteArrayOf((size shr 24).toByte(), (size shr 16).toByte(), (size shr 8).toByte(), size.toByte()))
        out.write(type.toByteArray(StandardCharsets.ISO_8859_1))
        out.write(body)
        return out.toByteArray()
    }

    private fun u16(v: Int) = byteArrayOf((v shr 8).toByte(), v.toByte())
    private fun u32(v: Int) =
        byteArrayOf((v shr 24).toByte(), (v shr 16).toByte(), (v shr 8).toByte(), v.toByte())

    /** AudioSampleEntry fixed part (28 bytes) + child boxes. */
    private fun sampleEntry(
        type: String,
        channels: Int,
        sampleSize: Int,
        rate: Int,
        children: ByteArray,
        version: Int = 0,
        extension: ByteArray = ByteArray(0),
    ): ByteArray {
        val body = ByteArrayOutputStream()
        body.write(ByteArray(6)) // reserved
        body.write(u16(1)) // data reference index
        body.write(u16(version))
        body.write(u16(0)) // revision
        body.write(u32(0)) // vendor
        body.write(u16(channels))
        body.write(u16(sampleSize))
        body.write(u16(0)) // compression
        body.write(u16(0)) // packet size
        body.write(u32(rate shl 16)) // 16.16 fixed point
        body.write(extension)
        body.write(children)
        return atom(type, body.toByteArray())
    }

    /** Bare 24-byte ALACSpecificConfig (no FullBox version/flags). */
    private fun alacCookie(bitDepth: Int, sampleRate: Int): ByteArray {
        val cookie = ByteArrayOutputStream()
        cookie.write(u32(4096)) // frameLength
        cookie.write(0) // compatible version
        cookie.write(bitDepth)
        cookie.write(byteArrayOf(40, 10, 14, 2)) // pb, mb, kb, channels
        cookie.write(u16(255)) // max run
        cookie.write(u32(0)) // max frame bytes
        cookie.write(u32(0)) // avg bit rate
        cookie.write(u32(sampleRate))
        return cookie.toByteArray()
    }

    private fun mp4(entry: ByteArray, ilstAtoms: ByteArray = ByteArray(0)): ByteArray {
        val stsdBody = ByteArrayOutputStream()
        stsdBody.write(u32(0)) // version/flags
        stsdBody.write(u32(1)) // entry count
        stsdBody.write(entry)
        val stbl = atom("stbl", atom("stsd", stsdBody.toByteArray()))
        val trak = atom("trak", atom("mdia", atom("minf", stbl)))
        val metaBody = ByteArrayOutputStream()
        metaBody.write(u32(0)) // version/flags
        metaBody.write(atom("ilst", ilstAtoms))
        val udta = atom("udta", atom("meta", metaBody.toByteArray()))
        val moovBody = ByteArrayOutputStream()
        moovBody.write(trak)
        moovBody.write(udta)
        val ftyp = atom("ftyp", "M4A ".toByteArray(StandardCharsets.US_ASCII) + u32(0))
        return ftyp + atom("moov", moovBody.toByteArray())
    }

    private fun alacEntry(bitDepth: Int, sampleRate: Int): ByteArray {
        // ALACSpecificConfig cookie: frameLength, version, bitDepth, …, sampleRate.
        val cookie = ByteArrayOutputStream()
        cookie.write(u32(0)) // FullBox version/flags
        cookie.write(u32(4096))
        cookie.write(0) // compatible version
        cookie.write(bitDepth)
        cookie.write(byteArrayOf(40, 10, 14, 2)) // pb, mb, kb, channels
        cookie.write(u16(255)) // max run
        cookie.write(u32(0)) // max frame bytes
        cookie.write(u32(0)) // avg bit rate
        cookie.write(u32(sampleRate))
        // stsd rate field truncates above 65 535 Hz (96 kHz stored as 48 kHz).
        val storedRate = if (sampleRate > 65_535) sampleRate / 2 else sampleRate
        return sampleEntry("alac", 2, bitDepth, storedRate, atom("alac", cookie.toByteArray()))
    }

    private fun dataAtom(typeIndicator: Int, value: ByteArray): ByteArray =
        atom("data", u32(typeIndicator) + u32(0) + value)

    @Test
    fun alac24bit96kReportsTrueSpecFromCookie() {
        val probe = LocalAudioTagParser.probeMp4Audio(mp4(alacEntry(24, 96_000)))
        assertEquals("ALAC", probe.codec)
        assertEquals(24, probe.bitDepth)
        assertEquals(96_000, probe.sampleRate)
        assertFalse(probe.isItunesPurchase)
        assertFalse(probe.isDolbyAtmos)
    }

    @Test
    fun alacCookieWinsOverStsdSampleSize16() {
        // The reported bug: 24-bit/48kHz ALAC whose stsd sampleSize says
        // 16 (common encoder behaviour). The cookie is authoritative.
        val entry = sampleEntry(
            "alac", 2, 16, 48_000,
            atom("alac", u32(0) + alacCookie(24, 48_000)),
        )
        val probe = LocalAudioTagParser.probeMp4Audio(mp4(entry))
        assertEquals("ALAC", probe.codec)
        assertEquals(24, probe.bitDepth)
        assertEquals(48_000, probe.sampleRate)
    }

    @Test
    fun alacBareCookieWithoutFullBoxHeader() {
        val entry = sampleEntry(
            "alac", 2, 16, 48_000,
            atom("alac", alacCookie(24, 48_000)),
        )
        val probe = LocalAudioTagParser.probeMp4Audio(mp4(entry))
        assertEquals(24, probe.bitDepth)
        assertEquals(48_000, probe.sampleRate)
    }

    @Test
    fun alacQuickTimeVersion1And2SampleEntries() {
        // Version 1: 16-byte extension before the child boxes.
        val v1 = sampleEntry(
            "alac", 2, 16, 48_000,
            atom("alac", u32(0) + alacCookie(24, 48_000)),
            version = 1,
            extension = ByteArray(16),
        )
        assertEquals(24, LocalAudioTagParser.probeMp4Audio(mp4(v1)).bitDepth)

        // Version 2: 36-byte extension, sampleSize pinned to 16, real
        // bitsPerChannel at extension offset 24; cookie still present.
        val ext = ByteArrayOutputStream()
        ext.write(u32(72)) // sizeOfStructOnly
        ext.write(ByteArray(8)) // sampleRate f64
        ext.write(u32(2)) // numChannels
        ext.write(u32(0x7F000000)) // always7F000000
        ext.write(u32(24)) // bitsPerChannel
        ext.write(u32(0)) // formatSpecificFlags
        ext.write(u32(0)) // constBytesPerAudioPacket
        ext.write(u32(0)) // constLPCMFramesPerAudioPacket
        val v2 = sampleEntry(
            "alac", 2, 16, 48_000,
            atom("alac", u32(0) + alacCookie(24, 48_000)),
            version = 2,
            extension = ext.toByteArray(),
        )
        val probe2 = LocalAudioTagParser.probeMp4Audio(mp4(v2))
        assertEquals(24, probe2.bitDepth)
        assertEquals(48_000, probe2.sampleRate)
    }

    @Test
    fun alacCookieInsideWaveContainer() {
        val wave = atom("wave", atom("alac", u32(0) + alacCookie(24, 96_000)))
        val entry = sampleEntry("alac", 2, 16, 48_000, wave)
        val probe = LocalAudioTagParser.probeMp4Audio(mp4(entry))
        assertEquals(24, probe.bitDepth)
        assertEquals(96_000, probe.sampleRate)
    }

    @Test
    fun alac16bitAndPlainAacAreNotPurchaseOrAtmos() {
        val alac = LocalAudioTagParser.probeMp4Audio(mp4(alacEntry(16, 44_100)))
        assertEquals("ALAC", alac.codec)
        assertEquals(16, alac.bitDepth)
        assertEquals(44_100, alac.sampleRate)

        // ©too encoder atom alone (every ffmpeg/iTunes rip has one) is not purchase.
        val too = atom("\u00A9too", dataAtom(1, "Lavf62.3".toByteArray(StandardCharsets.UTF_8)))
        val aac = LocalAudioTagParser.probeMp4Audio(
            mp4(sampleEntry("mp4a", 2, 16, 44_100, ByteArray(0)), too),
        )
        assertEquals("AAC", aac.codec)
        assertEquals(0, aac.bitDepth)
        assertFalse(aac.isItunesPurchase)
        assertFalse(aac.isAppleDigitalMaster)
        assertFalse(aac.isDolbyAtmos)
        assertNull(aac.dolbyAtmosSpec)
    }

    @Test
    fun itunesPurchaseAtomsDetectedWithoutAdmClaim() {
        val ilst = ByteArrayOutputStream()
        ilst.write(atom("cnID", dataAtom(21, u32(123456789))))
        ilst.write(atom("atID", dataAtom(21, u32(987654321))))
        ilst.write(atom("sfID", dataAtom(21, u32(143441))))
        ilst.write(atom("apID", dataAtom(1, "test-account@example.invalid".toByteArray(StandardCharsets.UTF_8))))
        ilst.write(atom("purd", dataAtom(1, "2024-01-15 12:00:00".toByteArray(StandardCharsets.UTF_8))))
        val probe = LocalAudioTagParser.probeMp4Audio(
            mp4(sampleEntry("mp4a", 2, 16, 44_100, ByteArray(0)), ilst.toByteArray()),
        )
        assertEquals("AAC", probe.codec)
        assertTrue(probe.isItunesPurchase)
        // Purchase evidence must never be upgraded to Apple Digital Master.
        assertFalse(probe.isAppleDigitalMaster)
    }

    @Test
    fun plainEac3SurroundIsNotAtmosButJocDec3Is() {
        // dec3 payload from an ffmpeg E-AC-3 5.1 encode (no JOC extension).
        val plainDec3 = byteArrayOf(0x0E, 0x00, 0x20, 0x0F, 0x00)
        val plain = LocalAudioTagParser.probeMp4Audio(
            mp4(sampleEntry("ec-3", 6, 16, 48_000, atom("dec3", plainDec3))),
        )
        assertEquals("E-AC-3", plain.codec)
        assertFalse(plain.isDolbyAtmos)
        assertEquals("E-AC-3 · 5.1", plain.dolbyAtmosSpec)

        // Constructed JOC dec3: base + flag byte + complexity index 12.
        val jocDec3 = byteArrayOf(0x12, 0x00, 0x0C, 0x0F, 0x02, 0x02, 0x01, 0x0C)
        val atmos = LocalAudioTagParser.probeMp4Audio(
            mp4(sampleEntry("ec-3", 6, 16, 48_000, atom("dec3", jocDec3))),
        )
        assertEquals("E-AC-3", atmos.codec)
        assertTrue(atmos.isDolbyAtmos)
        assertEquals("E-AC-3 JOC · 5.1", atmos.dolbyAtmosSpec)

        // Out-of-range complexity index is not Atmos evidence.
        val badDec3 = byteArrayOf(0x12, 0x00, 0x0C, 0x0F, 0x02, 0x02, 0x01, 0x11)
        val bad = LocalAudioTagParser.probeMp4Audio(
            mp4(sampleEntry("ec-3", 6, 16, 48_000, atom("dec3", badDec3))),
        )
        assertFalse(bad.isDolbyAtmos)
    }
}
