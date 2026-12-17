package com.xhd2005.puretone

import com.xhd2005.puretone.player.CompressorConfig
import com.xhd2005.puretone.player.CompressorDsp
import com.xhd2005.puretone.player.CueSheet
import com.xhd2005.puretone.player.DlnaProtocol
import com.xhd2005.puretone.player.ParametricBand
import com.xhd2005.puretone.player.ParametricBandType
import com.xhd2005.puretone.player.ParametricEqDesign
import com.xhd2005.puretone.player.ParametricEqPreset
import com.xhd2005.puretone.player.PitchShifterDsp
import com.xhd2005.puretone.player.ReverbIrGenerator
import com.xhd2005.puretone.player.ReverbPreset
import com.xhd2005.puretone.player.TpdfDither
import com.xhd2005.puretone.player.dbToLinear
import com.xhd2005.puretone.player.linearToDb
import com.xhd2005.puretone.player.softCeiling
import com.xhd2005.puretone.player.usb.UsbAudioDescriptors
import java.nio.charset.Charset
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * v2.6 pure-module unit tests: parametric EQ, DSP effects (compressor /
 * reverb IR / pitch shifter / TPDF dither), CUE sheet, DLNA protocol and
 * USB audio descriptors. No Android runtime, no native libraries: every
 * module under test is plain Kotlin/JVM logic.
 *
 * Note: ParametricEq.kt documents a JSON preset format but ships no
 * serializer/parser yet, so the JSON surface covered here is the band-type
 * name mapping plus sanitize() tolerance for out-of-range values a bad
 * file could contain.
 */
class V26PureModulesTest {

    // ------------------------------------------------------------------
    // Parametric EQ: sanitize / limits / band types
    // ------------------------------------------------------------------

    @Test
    fun parametricBandSanitizeClampsEveryField() {
        val high = ParametricBand(
            ParametricBandType.PEAKING, frequencyHz = 999_999.0, gainDb = 60.0, q = 500.0,
        ).sanitized()
        assertEquals(ParametricBand.MAX_FREQUENCY_HZ, high.frequencyHz, 0.0)
        assertEquals(ParametricBand.MAX_GAIN_DB, high.gainDb, 0.0)
        assertEquals(ParametricBand.MAX_Q, high.q, 0.0)

        val low = ParametricBand(
            ParametricBandType.PEAKING, frequencyHz = 1.0, gainDb = -60.0, q = 0.001,
        ).sanitized()
        assertEquals(ParametricBand.MIN_FREQUENCY_HZ, low.frequencyHz, 0.0)
        assertEquals(-ParametricBand.MAX_GAIN_DB, low.gainDb, 0.0)
        assertEquals(ParametricBand.MIN_Q, low.q, 0.0)
    }

    @Test
    fun parametricBandSanitizeReplacesNonFiniteWithDefaults() {
        val band = ParametricBand(
            frequencyHz = Double.NaN,
            gainDb = Double.POSITIVE_INFINITY,
            q = Double.NEGATIVE_INFINITY,
        ).sanitized()
        assertEquals(1000.0, band.frequencyHz, 0.0)
        assertEquals(0.0, band.gainDb, 0.0)
        assertEquals(1.414, band.q, 0.0)
    }

    @Test
    fun parametricPresetCapsAt32BandsAndClampsGainsAndName() {
        val preset = ParametricEqPreset(
            name = "x".repeat(200),
            inputGainDb = -99.0,
            outputGainDb = Double.NaN,
            bands = List(40) { ParametricBand(frequencyHz = 100.0 + it) },
        ).sanitized()
        assertEquals(ParametricEqPreset.MAX_BANDS, preset.bands.size)
        assertEquals(32, preset.bands.size)
        // First bands are kept, in order.
        assertEquals(100.0, preset.bands.first().frequencyHz, 0.0)
        assertEquals(131.0, preset.bands.last().frequencyHz, 0.0)
        assertEquals(80, preset.name.length)
        assertEquals(-24.0, preset.inputGainDb, 0.0)
        assertEquals(0.0, preset.outputGainDb, 0.0)
        assertEquals(24.0, ParametricEqPreset.sanitizeGain(1e9), 0.0)
        assertEquals(0.0, ParametricEqPreset.sanitizeGain(Double.NaN), 0.0)
    }

    @Test
    fun parametricBandTypeJsonNamesRoundTripAndTolerateBadInput() {
        for (type in ParametricBandType.entries) {
            assertEquals(type, ParametricBandType.fromJsonName(type.jsonName))
        }
        assertEquals(ParametricBandType.LOW_SHELF, ParametricBandType.fromJsonName(" Low-Shelf "))
        assertEquals(ParametricBandType.HIGH_PASS, ParametricBandType.fromJsonName("HIGH-PASS"))
        // Unknown / missing names from a bad or newer file fall back, never throw.
        assertEquals(ParametricBandType.PEAKING, ParametricBandType.fromJsonName("notch"))
        assertEquals(ParametricBandType.PEAKING, ParametricBandType.fromJsonName(""))
        assertEquals(ParametricBandType.PEAKING, ParametricBandType.fromJsonName(null))
        // JSON names are unique so a round-trip cannot alias two types.
        assertEquals(
            ParametricBandType.entries.size,
            ParametricBandType.entries.map { it.jsonName }.toSet().size,
        )
    }

    @Test
    fun parametricBandNeutralDetection() {
        assertTrue(ParametricBand(gainDb = 0.0).isNeutral)
        assertTrue(ParametricBand(gainDb = 6.0, enabled = false).isNeutral)
        assertTrue(
            ParametricBand(ParametricBandType.LOW_SHELF, gainDb = 0.005).isNeutral,
        )
        assertFalse(ParametricBand(gainDb = 0.5).isNeutral)
        // Pass filters act even at 0 dB gain.
        assertFalse(ParametricBand(ParametricBandType.LOW_PASS, gainDb = 0.0).isNeutral)
        assertFalse(ParametricBand(ParametricBandType.HIGH_PASS, gainDb = 0.0).isNeutral)
    }

    // ------------------------------------------------------------------
    // Parametric EQ: RBJ magnitude response key points
    // ------------------------------------------------------------------

    private fun magDb(
        type: ParametricBandType,
        fc: Double,
        gainDb: Double,
        q: Double,
        atHz: Double,
        fs: Double = 48000.0,
        enabled: Boolean = true,
    ): Double = ParametricEqDesign.magnitudeDb(
        ParametricBand(type, fc, gainDb, q, enabled), atHz, fs,
    )

    @Test
    fun peakingMagnitudeHitsGainAtCenterAndFlatFarAway() {
        assertEquals(6.0, magDb(ParametricBandType.PEAKING, 1000.0, 6.0, 1.414, 1000.0), 0.01)
        assertEquals(-6.0, magDb(ParametricBandType.PEAKING, 1000.0, -6.0, 1.414, 1000.0), 0.01)
        assertEquals(12.0, magDb(ParametricBandType.PEAKING, 250.0, 12.0, 0.5, 250.0), 0.01)
        // Two+ octaves away the band is essentially out of the picture.
        assertTrue(abs(magDb(ParametricBandType.PEAKING, 1000.0, 6.0, 1.414, 100.0)) < 0.1)
        assertTrue(abs(magDb(ParametricBandType.PEAKING, 1000.0, 6.0, 1.414, 12000.0)) < 0.1)
        // Higher Q = narrower: less effect one octave away.
        val wide = abs(magDb(ParametricBandType.PEAKING, 1000.0, 6.0, 0.5, 2000.0))
        val narrow = abs(magDb(ParametricBandType.PEAKING, 1000.0, 6.0, 8.0, 2000.0))
        assertTrue("wide=$wide narrow=$narrow", wide > narrow)
    }

    @Test
    fun shelfMagnitudeKeyPoints() {
        // Half the shelf gain at the corner, full gain deep in the shelf,
        // flat on the other side.
        assertEquals(3.0, magDb(ParametricBandType.LOW_SHELF, 105.0, 6.0, 0.707, 105.0), 0.05)
        val lowDeep = magDb(ParametricBandType.LOW_SHELF, 105.0, 6.0, 0.707, 20.0)
        assertTrue("low shelf deep=$lowDeep", lowDeep in 5.8..6.3)
        assertTrue(abs(magDb(ParametricBandType.LOW_SHELF, 105.0, 6.0, 0.707, 10000.0)) < 0.05)
        assertEquals(-3.0, magDb(ParametricBandType.LOW_SHELF, 105.0, -6.0, 0.707, 105.0), 0.05)

        assertEquals(3.0, magDb(ParametricBandType.HIGH_SHELF, 8000.0, 6.0, 0.707, 8000.0), 0.05)
        val highDeep = magDb(ParametricBandType.HIGH_SHELF, 8000.0, 6.0, 0.707, 20000.0)
        assertTrue("high shelf deep=$highDeep", highDeep in 5.8..6.3)
        assertTrue(abs(magDb(ParametricBandType.HIGH_SHELF, 8000.0, 6.0, 0.707, 100.0)) < 0.05)
    }

    @Test
    fun passFilterMagnitudeKeyPoints() {
        // Butterworth Q: -3 dB at the corner, flat in the passband,
        // steep rejection in the stopband.
        assertEquals(-3.01, magDb(ParametricBandType.LOW_PASS, 1000.0, 0.0, 0.707, 1000.0), 0.1)
        assertTrue(abs(magDb(ParametricBandType.LOW_PASS, 1000.0, 0.0, 0.707, 100.0)) < 0.05)
        assertTrue(magDb(ParametricBandType.LOW_PASS, 1000.0, 0.0, 0.707, 10000.0) < -35.0)

        assertEquals(-3.01, magDb(ParametricBandType.HIGH_PASS, 1000.0, 0.0, 0.707, 1000.0), 0.1)
        assertTrue(abs(magDb(ParametricBandType.HIGH_PASS, 1000.0, 0.0, 0.707, 10000.0)) < 0.05)
        assertTrue(magDb(ParametricBandType.HIGH_PASS, 1000.0, 0.0, 0.707, 100.0) < -35.0)
    }

    @Test
    fun neutralOrDisabledBandIsIdentityEverywhere() {
        for (at in listOf(20.0, 1000.0, 20000.0)) {
            assertEquals(0.0, magDb(ParametricBandType.PEAKING, 1000.0, 0.0, 1.0, at), 1e-9)
            assertEquals(
                0.0,
                magDb(ParametricBandType.PEAKING, 1000.0, 12.0, 1.0, at, enabled = false),
                1e-9,
            )
        }
        val coeffs = ParametricEqDesign.Coeffs(2.0, 3.0, 4.0, 5.0, 6.0)
        ParametricEqDesign.design(ParametricBand(gainDb = 0.0), 48000.0, coeffs)
        assertEquals(1.0, coeffs.b0, 0.0)
        assertEquals(0.0, coeffs.b1, 0.0)
        assertEquals(0.0, coeffs.b2, 0.0)
        assertEquals(0.0, coeffs.a1, 0.0)
        assertEquals(0.0, coeffs.a2, 0.0)
    }

    @Test
    fun designStaysFiniteAtExtremes() {
        // Corner at/above Nyquist, max gain/Q, odd sample rates: the
        // design must clamp instead of producing NaN/Inf coefficients.
        for (type in ParametricBandType.entries) {
            for (fs in listOf(8000.0, 44100.0, 48000.0, 192000.0)) {
                val coeffs = ParametricEqDesign.Coeffs()
                ParametricEqDesign.design(
                    ParametricBand(type, 24000.0, 24.0, 20.0), fs, coeffs,
                )
                for (v in listOf(coeffs.b0, coeffs.b1, coeffs.b2, coeffs.a1, coeffs.a2)) {
                    assertTrue("$type@$fs coeff $v", v.isFinite())
                }
                assertTrue(magDb(type, 24000.0, 24.0, 20.0, 1000.0, fs).isFinite())
            }
        }
    }

    // ------------------------------------------------------------------
    // Compressor
    // ------------------------------------------------------------------

    @Test
    fun compressorDefaultsAndPresets() {
        val def = CompressorConfig()
        assertFalse(def.enabled)
        assertEquals(-18.0, def.thresholdDb, 0.0)
        assertEquals(3.0, def.ratio, 0.0)
        assertEquals(10.0, def.attackMs, 0.0)
        assertEquals(180.0, def.releaseMs, 0.0)
        assertEquals(0.0, def.makeupDb, 0.0)

        assertEquals(
            listOf("gentle", "vocal", "punch", "night"),
            CompressorConfig.PRESETS.keys.toList(),
        )
        for ((name, preset) in CompressorConfig.PRESETS) {
            assertTrue("$name must be enabled", preset.enabled)
            assertEquals("$name must already be in range", preset, preset.sanitized())
        }
        // Night mode is the most aggressive squasher of the set.
        val night = CompressorConfig.PRESETS.getValue("night")
        assertTrue(CompressorConfig.PRESETS.values.all { night.ratio >= it.ratio })
        assertTrue(CompressorConfig.PRESETS.values.all { night.thresholdDb <= it.thresholdDb })
    }

    @Test
    fun compressorConfigSanitizeClampsAndDefaultsNonFinite() {
        val clamped = CompressorConfig(
            enabled = true, thresholdDb = 10.0, ratio = 100.0,
            attackMs = 0.0, releaseMs = 99999.0, makeupDb = 99.0,
        ).sanitized()
        assertEquals(0.0, clamped.thresholdDb, 0.0)
        assertEquals(20.0, clamped.ratio, 0.0)
        assertEquals(0.1, clamped.attackMs, 0.0)
        assertEquals(2000.0, clamped.releaseMs, 0.0)
        assertEquals(24.0, clamped.makeupDb, 0.0)

        val nan = CompressorConfig(
            thresholdDb = Double.NaN, ratio = Double.POSITIVE_INFINITY,
            attackMs = Double.NaN, releaseMs = Double.NaN, makeupDb = Double.NaN,
        ).sanitized()
        assertEquals(CompressorConfig(), nan.copy(enabled = false))

        // The DSP setter sanitizes whatever the UI hands it.
        val dsp = CompressorDsp()
        dsp.config = CompressorConfig(true, thresholdDb = -999.0, ratio = 0.5)
        assertEquals(-60.0, dsp.config.thresholdDb, 0.0)
        assertEquals(1.0, dsp.config.ratio, 0.0)
        assertTrue(dsp.isActive())
    }

    @Test
    fun compressorDisabledIsPassthrough() {
        val dsp = CompressorDsp()
        dsp.configure(48000.0)
        assertFalse(dsp.isActive())
        val frame = doubleArrayOf(0.9, -0.9)
        repeat(1000) { dsp.processFrame(frame, 2) }
        assertArrayEquals(doubleArrayOf(0.9, -0.9), frame, 0.0)
        assertEquals(0.0, dsp.currentGainReductionDb, 0.0)
    }

    @Test
    fun compressorLeavesBelowThresholdSignalAlone() {
        val dsp = CompressorDsp()
        dsp.configure(48000.0)
        dsp.config = CompressorConfig(true, -18.0, 4.0, 1.0, 100.0, 0.0)
        // -40 dBFS, far under the soft knee: no gain change.
        var frame = doubleArrayOf(0.01, 0.01)
        repeat(48000) {
            frame = doubleArrayOf(0.01, 0.01)
            dsp.processFrame(frame, 2)
        }
        assertEquals(0.01, frame[0], 1e-9)
        assertEquals(0.0, dsp.currentGainReductionDb, 1e-6)
    }

    @Test
    fun compressorMakeupGainAppliesWithoutReduction() {
        val dsp = CompressorDsp()
        dsp.configure(48000.0)
        dsp.config = CompressorConfig(true, 0.0, 3.0, 10.0, 180.0, 6.0)
        val frame = doubleArrayOf(0.1, -0.1)
        dsp.processFrame(frame, 2)
        // +6 dB makeup, no reduction (signal is under threshold).
        assertEquals(0.1 * dbToLinear(6.0), frame[0], 1e-9)
        assertEquals(-0.1 * dbToLinear(6.0), frame[1], 1e-9)
    }

    @Test
    fun compressorSteadyStateGainReductionAndStereoLink() {
        val dsp = CompressorDsp()
        dsp.configure(48000.0)
        dsp.config = CompressorConfig(true, -18.0, 3.0, 10.0, 180.0, 0.0)
        var frame = doubleArrayOf(0.9, 0.45)
        repeat(48000) {
            frame = doubleArrayOf(0.9, 0.45)
            dsp.processFrame(frame, 2)
        }
        // Envelope 0.9 = -0.92 dB, 17.08 dB over threshold, ratio 3:1
        // => reduction -(17.08 * 2/3) = -11.39 dB.
        assertEquals(-11.39, dsp.currentGainReductionDb, 0.05)
        assertEquals(0.9 * dbToLinear(-11.39), frame[0], 0.005)
        // Stereo-linked: both channels get the same gain, image intact.
        assertEquals(2.0, frame[0] / frame[1], 1e-9)
        assertTrue(frame[0] < 0.9 && frame[0] > 0.0)

        dsp.reset()
        assertEquals(0.0, dsp.currentGainReductionDb, 0.0)
    }

    @Test
    fun compressorHigherRatioReducesMoreAndReleaseRecovers() {
        fun steadyGr(ratio: Double): Double {
            val dsp = CompressorDsp()
            dsp.configure(48000.0)
            dsp.config = CompressorConfig(true, -18.0, ratio, 1.0, 50.0, 0.0)
            repeat(24000) { dsp.processFrame(doubleArrayOf(0.9, 0.9), 2) }
            return dsp.currentGainReductionDb
        }
        assertTrue(steadyGr(2.0) > steadyGr(4.0))
        assertTrue(steadyGr(4.0) > steadyGr(20.0))
        assertEquals(0.0, steadyGr(1.0), 0.01)

        // After the loud signal stops, gain reduction releases toward 0.
        val dsp = CompressorDsp()
        dsp.configure(48000.0)
        dsp.config = CompressorConfig(true, -18.0, 4.0, 1.0, 50.0, 0.0)
        repeat(24000) { dsp.processFrame(doubleArrayOf(0.9, 0.9), 2) }
        val grLoud = dsp.currentGainReductionDb
        repeat(48000) { dsp.processFrame(doubleArrayOf(0.0, 0.0), 2) }
        assertTrue("gr $grLoud -> ${dsp.currentGainReductionDb}",
            dsp.currentGainReductionDb > grLoud)
        assertTrue(abs(dsp.currentGainReductionDb) < 0.5)
    }

    // ------------------------------------------------------------------
    // Reverb impulse response generation
    // ------------------------------------------------------------------

    private fun le16(bytes: ByteArray, offset: Int): Int =
        (bytes[offset].toInt() and 0xFF) or ((bytes[offset + 1].toInt() and 0xFF) shl 8)

    private fun le32(bytes: ByteArray, offset: Int): Int =
        le16(bytes, offset) or (le16(bytes, offset + 2) shl 16)

    private fun ascii(bytes: ByteArray, offset: Int, length: Int): String =
        String(bytes, offset, length, Charsets.US_ASCII)

    @Test
    fun reverbPresetLookup() {
        assertEquals(ReverbPreset.ROOM, ReverbPreset.fromId("room"))
        assertEquals(ReverbPreset.CATHEDRAL, ReverbPreset.fromId("cathedral"))
        assertNull(ReverbPreset.fromId("ROOM"))
        assertNull(ReverbPreset.fromId("plate"))
        assertNull(ReverbPreset.fromId(null))
        assertEquals(6, ReverbPreset.entries.size)
    }

    @Test
    fun reverbWavHeaderAndLength() {
        val wav = ReverbIrGenerator.generateWavBytes(ReverbPreset.ROOM, 48000)
        // 8 ms predelay + 0.9 s decay at 48 kHz, stereo 16-bit.
        val frames = (0.008 * 48000).toInt() + (0.9 * 48000).toInt()
        assertEquals(44 + frames * 4, wav.size)
        assertEquals("RIFF", ascii(wav, 0, 4))
        assertEquals(wav.size - 8, le32(wav, 4))
        assertEquals("WAVE", ascii(wav, 8, 4))
        assertEquals("fmt ", ascii(wav, 12, 4))
        assertEquals(16, le32(wav, 16))
        assertEquals(1, le16(wav, 20)) // PCM
        assertEquals(2, le16(wav, 22)) // stereo
        assertEquals(48000, le32(wav, 24))
        assertEquals(48000 * 4, le32(wav, 28)) // byte rate
        assertEquals(4, le16(wav, 32)) // block align
        assertEquals(16, le16(wav, 34)) // bits
        assertEquals("data", ascii(wav, 36, 4))
        assertEquals(frames * 4, le32(wav, 40))
    }

    @Test
    fun reverbPredelayIsSilentAndTailDecays() {
        val preset = ReverbPreset.HALL
        val wav = ReverbIrGenerator.generateWavBytes(preset, 48000)
        val predelayFrames = (preset.predelayMs / 1000.0 * 48000).toInt()
        for (frame in 0 until predelayFrames) {
            assertEquals(0, le16(wav, 44 + frame * 4).toShort().toInt())
            assertEquals(0, le16(wav, 44 + frame * 4 + 2).toShort().toInt())
        }
        fun rms(fromFrame: Int, toFrame: Int): Double {
            var sum = 0.0
            var count = 0
            for (frame in fromFrame until toFrame) {
                val s = le16(wav, 44 + frame * 4).toShort().toDouble() / 32767.0
                sum += s * s
                count++
            }
            return sqrt(sum / count)
        }
        val totalFrames = (wav.size - 44) / 4
        val head = rms(predelayFrames, predelayFrames + 4800)
        val tail = rms(totalFrames - 4800, totalFrames)
        assertTrue("head=$head tail=$tail", head > tail * 5)
        assertTrue(head > 0.001)
    }

    @Test
    fun reverbPresetsDifferInLengthDeterministicAndDecorrelated() {
        val sizes = ReverbPreset.entries.associateWith {
            ReverbIrGenerator.generateWavBytes(it, 48000).size
        }
        assertTrue(sizes.getValue(ReverbPreset.ROOM) < sizes.getValue(ReverbPreset.KTV))
        assertTrue(sizes.getValue(ReverbPreset.KTV) < sizes.getValue(ReverbPreset.THEATRE))
        assertTrue(sizes.getValue(ReverbPreset.THEATRE) < sizes.getValue(ReverbPreset.HALL))
        assertTrue(sizes.getValue(ReverbPreset.HALL) < sizes.getValue(ReverbPreset.CONCERT))
        assertTrue(sizes.getValue(ReverbPreset.CONCERT) < sizes.getValue(ReverbPreset.CATHEDRAL))

        val a = ReverbIrGenerator.generateWavBytes(ReverbPreset.ROOM, 48000)
        val b = ReverbIrGenerator.generateWavBytes(ReverbPreset.ROOM, 48000)
        assertArrayEquals(a, b)

        // Left and right are decorrelated, each normalized to ~0.7 peak.
        var peakL = 0
        var peakR = 0
        var identical = true
        val frames = (a.size - 44) / 4
        for (frame in 0 until frames) {
            val l = abs(le16(a, 44 + frame * 4).toShort().toInt())
            val r = abs(le16(a, 44 + frame * 4 + 2).toShort().toInt())
            if (l > peakL) peakL = l
            if (r > peakR) peakR = r
            if (l != r) identical = false
        }
        assertFalse(identical)
        assertEquals(0.7 * 32767, peakL.toDouble(), 2.0)
        assertEquals(0.7 * 32767, peakR.toDouble(), 2.0)
    }

    @Test
    fun reverbSampleRateClampedAndEncoderClips() {
        assertEquals(22050, le32(ReverbIrGenerator.generateWavBytes(ReverbPreset.ROOM, 8000), 24))
        assertEquals(96000, le32(ReverbIrGenerator.generateWavBytes(ReverbPreset.ROOM, 192000), 24))

        val wav = ReverbIrGenerator.encodeStereoWav16(
            doubleArrayOf(2.0, -2.0, 0.5),
            doubleArrayOf(1.0, -1.0), // shorter channel wins
            44100,
        )
        assertEquals(44 + 2 * 4, wav.size)
        assertEquals(32767, le16(wav, 44).toShort().toInt())
        assertEquals(32767, le16(wav, 46).toShort().toInt())
        assertEquals(-32767, le16(wav, 48).toShort().toInt())
        assertEquals(-32767, le16(wav, 50).toShort().toInt())
    }

    // ------------------------------------------------------------------
    // Pitch shifter
    // ------------------------------------------------------------------

    @Test
    fun pitchShifterRatioClampAndActiveFlag() {
        val ps = PitchShifterDsp()
        ps.ratio = 0.1
        assertEquals(0.5, ps.ratio, 0.0)
        ps.ratio = 4.0
        assertEquals(2.0, ps.ratio, 0.0)
        ps.ratio = Double.NaN
        assertEquals(1.0, ps.ratio, 0.0)
        assertFalse(ps.isActive())
        ps.ratio = Double.POSITIVE_INFINITY
        assertEquals(1.0, ps.ratio, 0.0)
        ps.ratio = 1.0001
        assertFalse(ps.isActive())
        ps.ratio = 1.01
        assertTrue(ps.isActive())
        ps.ratio = 0.5
        assertTrue(ps.isActive())
    }

    @Test
    fun pitchShifterUnityRatioIsPassthroughAndSilenceStaysSilent() {
        val ps = PitchShifterDsp()
        ps.configure(48000.0)
        ps.ratio = 1.0
        val frame = doubleArrayOf(0.3, -0.7)
        ps.processFrame(frame, 2)
        assertArrayEquals(doubleArrayOf(0.3, -0.7), frame, 0.0)

        ps.ratio = 1.5
        repeat(10000) {
            val silent = doubleArrayOf(0.0, 0.0)
            ps.processFrame(silent, 2)
            assertArrayEquals(doubleArrayOf(0.0, 0.0), silent, 0.0)
        }
    }

    @Test
    fun pitchShifterPreservesLengthDcAndBounds() {
        // In-place processing: N frames in, N frames out, duration kept.
        // A DC signal must come back as the same DC once the delay line
        // is full (the two raised-cosine taps sum to unity gain).
        for (ratio in listOf(0.5, 0.75, 1.5, 2.0)) {
            val ps = PitchShifterDsp()
            ps.configure(48000.0)
            ps.ratio = ratio
            var outFrames = 0
            var lastL = 0.0
            var lastR = 0.0
            for (i in 0 until 48000) {
                val frame = doubleArrayOf(0.5, -0.25)
                ps.processFrame(frame, 2)
                outFrames++
                assertTrue(frame[0].isFinite() && frame[1].isFinite())
                if (i >= 24000) {
                    assertEquals("ratio $ratio DC L", 0.5, frame[0], 0.01)
                    assertEquals("ratio $ratio DC R", -0.25, frame[1], 0.01)
                }
                lastL = frame[0]
                lastR = frame[1]
            }
            assertEquals(48000, outFrames)
            assertEquals(0.5, lastL, 0.01)
            assertEquals(-0.25, lastR, 0.01)
        }

        // A full-scale sine stays bounded (no runaway feedback).
        val ps = PitchShifterDsp()
        ps.configure(48000.0)
        ps.ratio = 2.0
        for (i in 0 until 48000) {
            val s = sin(2.0 * PI * 440.0 * i / 48000.0)
            val frame = doubleArrayOf(s, s)
            ps.processFrame(frame, 2)
            assertTrue("frame $i out ${frame[0]}", abs(frame[0]) <= 1.05)
        }

        // Mono input only touches channel 0.
        val mono = PitchShifterDsp()
        mono.configure(48000.0)
        mono.ratio = 1.5
        repeat(20000) { mono.processFrame(doubleArrayOf(0.5), 1) }
        val frame = doubleArrayOf(0.5)
        mono.processFrame(frame, 1)
        assertEquals(0.5, frame[0], 0.01)
    }

    // ------------------------------------------------------------------
    // TPDF dither + shared helpers
    // ------------------------------------------------------------------

    @Test
    fun tpdfDitherRangeAndStatistics() {
        val dither = TpdfDither(seed = 42L)
        val n = 200_000
        var sum = 0.0
        var sumSq = 0.0
        var overHalf = 0
        repeat(n) {
            val v = dither.nextLsb()
            assertTrue("dither $v out of (-1, 1)", v > -1.0 && v < 1.0)
            sum += v
            sumSq += v * v
            if (abs(v) > 0.5) overHalf++
        }
        // Triangular PDF on (-1, 1): mean 0, variance 1/6, P(|x|>0.5)=0.25.
        assertEquals(0.0, sum / n, 0.005)
        assertEquals(1.0 / 6.0, sumSq / n, 0.005)
        assertEquals(0.25, overHalf.toDouble() / n, 0.005)

        // Seeded => deterministic sequence.
        val a = TpdfDither(7L)
        val b = TpdfDither(7L)
        repeat(1000) { assertEquals(a.nextLsb(), b.nextLsb(), 0.0) }
    }

    @Test
    fun tpdfQuantize16RangeAndUnbiasedness() {
        val dither = TpdfDither(seed = 1234L)
        assertTrue(dither.quantize16(2.0) <= 32767)
        assertEquals(32767, dither.quantize16(10.0))
        assertEquals(-32768, dither.quantize16(-10.0))
        repeat(1000) {
            val q = dither.quantize16(0.0)
            assertTrue("quantize(0)=$q", q in -1..1)
            assertTrue(dither.quantize16(1.0) >= 32766)
            assertTrue(dither.quantize16(-1.0) <= -32766)
        }
        // Mean of a dithered constant sits on the true value (no bias):
        // 0.5 * 32767 = 16383.5.
        var sum = 0L
        val n = 100_000
        repeat(n) { sum += dither.quantize16(0.5) }
        assertEquals(16383.5, sum.toDouble() / n, 1.0)
        // A sub-LSB signal still averages to its true level instead of
        // being truncated to zero (the point of dither).
        var smallSum = 0L
        repeat(n) { smallSum += dither.quantize16(0.3 / 32767.0) }
        assertEquals(0.3, smallSum.toDouble() / n, 0.05)
    }

    @Test
    fun softCeilingAndDbHelpers() {
        assertEquals(0.5, softCeiling(0.5), 0.0)
        assertEquals(-0.88, softCeiling(-0.88), 0.0)
        assertTrue(softCeiling(1.0) in 0.88..0.977)
        assertTrue(softCeiling(100.0) <= 0.977)
        assertEquals(-softCeiling(2.0), softCeiling(-2.0), 1e-12)
        assertTrue(softCeiling(0.9) < softCeiling(1.5))

        assertEquals(1.0, dbToLinear(0.0), 1e-12)
        assertEquals(10.0, dbToLinear(20.0), 1e-9)
        assertEquals(0.0, linearToDb(1.0), 1e-12)
        assertEquals(-180.0, linearToDb(0.0), 0.0)
        assertEquals(-180.0, linearToDb(-1.0), 0.0)
        assertEquals(6.0, linearToDb(dbToLinear(6.0)), 1e-9)
    }

    // ------------------------------------------------------------------
    // CUE sheet
    // ------------------------------------------------------------------

    private val sampleCue = """
        REM GENRE Rock
        PERFORMER "Album Artist"
        TITLE "Album Title"
        FILE "album.flac" WAVE
          TRACK 01 AUDIO
            TITLE "First Song"
            PERFORMER "Track Artist"
            INDEX 01 00:00:00
          TRACK 02 AUDIO
            TITLE "Second Song"
            INDEX 00 03:20:00
            INDEX 01 03:25:37
          TRACK 03 AUDIO
            TITLE "Third Song"
            INDEX 01 07:00:00
    """.trimIndent()

    @Test
    fun cueParsesAlbumTracksAndPregap() {
        val album = CueSheet.parse(sampleCue)
        assertNotNull(album)
        album!!
        assertEquals("Album Title", album.title)
        assertEquals("Album Artist", album.performer)
        assertEquals("album.flac", album.fileName)
        assertEquals(3, album.tracks.size)

        assertEquals(1, album.tracks[0].number)
        assertEquals("First Song", album.tracks[0].title)
        assertEquals("Track Artist", album.tracks[0].performer)
        assertEquals(0L, album.tracks[0].startMs)
        assertEquals(-1L, album.tracks[0].pregapMs)

        // Performer inherits from the album when the track has none.
        assertEquals("Album Artist", album.tracks[1].performer)
        assertEquals(200_000L, album.tracks[1].pregapMs) // 03:20:00
        // 03:25:37 = 205 s + 37 frames * 1000/75 = 205493 ms.
        assertEquals(205_493L, album.tracks[1].startMs)
        assertEquals(420_000L, album.tracks[2].startMs)
    }

    @Test
    fun cueTrackEndMsUsesNextStartOrFileDuration() {
        val album = CueSheet.parse(sampleCue)!!
        // End is the next track's INDEX 01 (pregap audio is not dropped).
        assertEquals(205_493L, CueSheet.trackEndMs(album, 0, 600_000L))
        assertEquals(420_000L, CueSheet.trackEndMs(album, 1, 600_000L))
        assertEquals(600_000L, CueSheet.trackEndMs(album, 2, 600_000L))
        assertEquals(600_000L, CueSheet.trackEndMs(album, 99, 600_000L))
        // Every track is a non-empty slice of the file.
        for (i in album.tracks.indices) {
            assertTrue(
                CueSheet.trackEndMs(album, i, 600_000L) > album.tracks[i].startMs,
            )
        }
    }

    @Test
    fun cueTimeParsing() {
        assertEquals(0L, CueSheet.parseCueTimeMs("00:00:00"))
        assertEquals(1000L, CueSheet.parseCueTimeMs("00:01:00"))
        assertEquals(13L, CueSheet.parseCueTimeMs("00:00:01")) // 1 frame = 13.33 ms
        assertEquals(986L, CueSheet.parseCueTimeMs("00:00:74"))
        assertEquals(3_723_000L, CueSheet.parseCueTimeMs("62:03:00"))
        assertEquals(205_493L, CueSheet.parseCueTimeMs(" 03:25:37 "))
        // Invalid shapes are rejected, not guessed.
        assertEquals(-1L, CueSheet.parseCueTimeMs("00:60:00"))
        assertEquals(-1L, CueSheet.parseCueTimeMs("00:00:75"))
        assertEquals(-1L, CueSheet.parseCueTimeMs("-01:00:00"))
        assertEquals(-1L, CueSheet.parseCueTimeMs("01:00"))
        assertEquals(-1L, CueSheet.parseCueTimeMs("01:00:00:00"))
        assertEquals(-1L, CueSheet.parseCueTimeMs("aa:bb:cc"))
        assertEquals(-1L, CueSheet.parseCueTimeMs(""))
    }

    @Test
    fun cueToleratesBadLinesAndMissingPieces() {
        assertNull(CueSheet.parse(""))
        assertNull(CueSheet.parse("TITLE \"No tracks here\"\nFILE \"x.flac\" WAVE"))
        assertNull(CueSheet.parse("garbage\nmore garbage\nINDEX 01 00:00:00"))

        val messy = """
            this is not a cue line
            FILE album.flac WAVE
              TRACK 01 AUDIO
                TITLE Unquoted Title
                INDEX 01 00:00:00
              TRACK 02 AUDIO
                TITLE "No index, dropped"
              TRACK XX AUDIO
                TITLE "Bad number, dropped"
                INDEX 01 01:00:00
              TRACK 03 AUDIO
                INDEX 01 not-a-time
              TRACK 04 AUDIO
                TITLE "Survivor"
                INDEX  01   02:00:00
                BOGUSKEYWORD whatever
        """.trimIndent()
        val album = CueSheet.parse(messy)
        assertNotNull(album)
        album!!
        assertEquals("album.flac", album.fileName)
        assertEquals(listOf(1, 4), album.tracks.map { it.number })
        assertEquals("Unquoted Title", album.tracks[0].title)
        assertEquals(120_000L, album.tracks[1].startMs)

        // Lowercase keywords and CRLF line endings both work.
        val lower = "file \"a.flac\" wave\r\n  track 01 audio\r\n" +
            "    title \"lower\"\r\n    index 01 00:00:00\r\n"
        val lowerAlbum = CueSheet.parse(lower)
        assertNotNull(lowerAlbum)
        assertEquals("lower", lowerAlbum!!.tracks[0].title)
        assertEquals("a.flac", lowerAlbum.fileName)

        // Tracks come back sorted by start even if listed out of order.
        val shuffled = """
            FILE "a.flac" WAVE
              TRACK 02 AUDIO
                TITLE "Later"
                INDEX 01 05:00:00
              TRACK 01 AUDIO
                TITLE "Earlier"
                INDEX 01 00:00:00
        """.trimIndent()
        assertEquals(
            listOf("Earlier", "Later"),
            CueSheet.parse(shuffled)!!.tracks.map { it.title },
        )

        // Quoted file names with spaces survive.
        val spaced = sampleCue.replace("\"album.flac\"", "\"my album (2026).flac\"")
        assertEquals("my album (2026).flac", CueSheet.parse(spaced)!!.fileName)
    }

    @Test
    fun cueDecodesUtf8WithAndWithoutBom() {
        val text = sampleCue.replace("First Song", "第一首歌")
        assertEquals(text, CueSheet.decode(text.toByteArray(Charsets.UTF_8)))
        val bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) +
            text.toByteArray(Charsets.UTF_8)
        assertEquals(text, CueSheet.decode(bom))
        val album = CueSheet.parseBytes(bom)
        assertNotNull(album)
        assertEquals("第一首歌", album!!.tracks[0].title)
    }

    @Test
    fun cueDecodesUtf16LeAndBeBom() {
        val text = sampleCue.replace("First Song", "第一首歌")
        val le = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) +
            text.toByteArray(Charsets.UTF_16LE)
        assertEquals(text, CueSheet.decode(le))
        val be = byteArrayOf(0xFE.toByte(), 0xFF.toByte()) +
            text.toByteArray(Charsets.UTF_16BE)
        assertEquals(text, CueSheet.decode(be))
        assertEquals(3, CueSheet.parseBytes(le)!!.tracks.size)
        assertEquals(3, CueSheet.parseBytes(be)!!.tracks.size)
    }

    @Test
    fun cueDecodesGb18030AndBig5() {
        val gbText = """
            PERFORMER "歌手"
            TITLE "专辑标题"
            FILE "album.flac" WAVE
              TRACK 01 AUDIO
                TITLE "歌曲标题简体中文测试"
                INDEX 01 00:00:00
        """.trimIndent()
        val gbBytes = gbText.toByteArray(Charset.forName("GB18030"))
        assertEquals(gbText, CueSheet.decode(gbBytes))
        assertEquals("歌曲标题简体中文测试", CueSheet.parseBytes(gbBytes)!!.tracks[0].title)

        // NOTE: the GB18030-vs-Big5 heuristic only counts replacement /
        // private-use characters, so many Big5 strings decode as valid
        // (wrong) GB18030 and are misdetected; this sample is one the
        // current heuristic does resolve to Big5. See bug report.
        val big5Text = """
            PERFORMER "鄧麗君"
            TITLE "臺灣音樂"
            FILE "album.flac" WAVE
              TRACK 01 AUDIO
                TITLE "鳳飛飛"
                INDEX 01 00:00:00
        """.trimIndent()
        val big5Bytes = big5Text.toByteArray(Charset.forName("Big5"))
        assertEquals(big5Text, CueSheet.decode(big5Bytes))
        assertEquals("鳳飛飛", CueSheet.parseBytes(big5Bytes)!!.tracks[0].title)
    }

    @Test
    fun cueLegacyDecodingPicker() {
        assertNull(CueSheet.pickLegacyDecoding(null, null))
        assertEquals("big5", CueSheet.pickLegacyDecoding(null, "big5"))
        assertEquals("gb", CueSheet.pickLegacyDecoding("gb", null))
        // Tie (both clean) prefers GB18030.
        assertEquals("gb", CueSheet.pickLegacyDecoding("gb", "big5"))
        // Fewer replacement / private-use chars wins.
        assertEquals("clean", CueSheet.pickLegacyDecoding("bad\uFFFD\uFFFD", "clean"))
        assertEquals("clean", CueSheet.pickLegacyDecoding("clean", "bad\uE000"))
    }

    // ------------------------------------------------------------------
    // DLNA / UPnP protocol
    // ------------------------------------------------------------------

    @Test
    fun dlnaMSearchShapeAndMxClamp() {
        val text = String(DlnaProtocol.buildMSearch(), Charsets.US_ASCII)
        assertTrue(text.startsWith("M-SEARCH * HTTP/1.1\r\n"))
        assertTrue(text.contains("HOST: 239.255.255.250:1900\r\n"))
        assertTrue(text.contains("MAN: \"ssdp:discover\"\r\n"))
        assertTrue(text.contains("MX: 2\r\n"))
        assertTrue(text.contains("ST: ${DlnaProtocol.MEDIA_RENDERER_TYPE}\r\n"))
        assertTrue(text.endsWith("\r\n\r\n"))

        assertTrue(String(DlnaProtocol.buildMSearch(mxSeconds = 0)).contains("MX: 1\r\n"))
        assertTrue(String(DlnaProtocol.buildMSearch(mxSeconds = 99)).contains("MX: 5\r\n"))
        assertTrue(
            String(DlnaProtocol.buildMSearch("urn:example:device:1"))
                .contains("ST: urn:example:device:1\r\n"),
        )
    }

    @Test
    fun dlnaSsdpResponseParsing() {
        val datagram = (
            "HTTP/1.1 200 OK\r\n" +
                "CACHE-CONTROL: max-age=1800\r\n" +
                "LOCATION: http://192.168.1.20:49152/description.xml\r\n" +
                "SERVER: Linux/5.x UPnP/1.0 Renderer/2.0\r\n" +
                "ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n" +
                "USN: uuid:1234-5678::urn:schemas-upnp-org:device:MediaRenderer:1\r\n" +
                "\r\n"
            ).toByteArray(Charsets.UTF_8)
        val parsed = DlnaProtocol.parseSsdpResponse(datagram, datagram.size)
        assertNotNull(parsed)
        parsed!!
        assertEquals("http://192.168.1.20:49152/description.xml", parsed.location)
        assertEquals("uuid:1234-5678::urn:schemas-upnp-org:device:MediaRenderer:1", parsed.usn)
        assertEquals(DlnaProtocol.MEDIA_RENDERER_TYPE, parsed.searchTarget)
        assertEquals("Linux/5.x UPnP/1.0 Renderer/2.0", parsed.server)

        // Header names are case-insensitive, values keep their colons.
        val lower = "HTTP/1.1 200 OK\r\nlocation: http://host:8080/d.xml\r\n\r\n"
            .toByteArray(Charsets.UTF_8)
        val lowerParsed = DlnaProtocol.parseSsdpResponse(lower, lower.size)
        assertNotNull(lowerParsed)
        assertEquals("http://host:8080/d.xml", lowerParsed!!.location)
        assertEquals("", lowerParsed.usn)

        // No LOCATION, or a non-HTTP LOCATION, is not a usable renderer.
        val noLocation = "HTTP/1.1 200 OK\r\nST: x\r\n\r\n".toByteArray()
        assertNull(DlnaProtocol.parseSsdpResponse(noLocation, noLocation.size))
        val badLocation = "HTTP/1.1 200 OK\r\nLOCATION: ftp://host/d.xml\r\n\r\n".toByteArray()
        assertNull(DlnaProtocol.parseSsdpResponse(badLocation, badLocation.size))
        assertNull(DlnaProtocol.parseSsdpResponse(ByteArray(0), 0))

        // The length argument bounds the read (trailing junk is ignored,
        // and an over-long length is clamped instead of crashing).
        val padded = datagram + "LOCATION: http://evil.example/\r\n".toByteArray()
        assertEquals(
            "http://192.168.1.20:49152/description.xml",
            DlnaProtocol.parseSsdpResponse(padded, datagram.size)!!.location,
        )
        assertNotNull(DlnaProtocol.parseSsdpResponse(datagram, datagram.size + 500))
    }

    @Test
    fun dlnaDeviceDescriptionParsing() {
        val xml = """
            <?xml version="1.0"?>
            <root xmlns="urn:schemas-upnp-org:device-1-0">
              <device>
                <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
                <friendlyName>Living Room &amp; TV</friendlyName>
                <manufacturer>Acme</manufacturer>
                <modelName>Renderer X1</modelName>
                <UDN>uuid:abcd-1234</UDN>
                <serviceList>
                  <service>
                    <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
                    <controlURL>/upnp/rendering</controlURL>
                  </service>
                  <service>
                    <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                    <controlURL>avtransport/control</controlURL>
                  </service>
                  <service>
                    <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
                    <controlURL>/upnp/cm</controlURL>
                  </service>
                </serviceList>
              </device>
            </root>
        """.trimIndent()
        val desc = DlnaProtocol.parseDeviceDescription(
            xml, "http://192.168.1.20:49152/description.xml",
        )
        assertNotNull(desc)
        desc!!
        assertEquals("Living Room & TV", desc.friendlyName)
        assertEquals("Acme", desc.manufacturer)
        assertEquals("Renderer X1", desc.modelName)
        assertEquals("uuid:abcd-1234", desc.udn)
        assertEquals(
            "http://192.168.1.20:49152/avtransport/control",
            desc.avTransportControlUrl,
        )
        assertEquals("http://192.168.1.20:49152/upnp/rendering", desc.renderingControlUrl)

        // Absolute control URLs and namespace prefixes are handled.
        val prefixed = """
            <root><device>
              <friendlyName>Speaker</friendlyName>
              <serviceList><upnp:service>
                <upnp:serviceType>urn:schemas-upnp-org:service:AVTransport:2</upnp:serviceType>
                <upnp:controlURL>http://10.0.0.5:9000/avt</upnp:controlURL>
              </upnp:service></serviceList>
            </device></root>
        """.trimIndent()
        val prefixedDesc = DlnaProtocol.parseDeviceDescription(prefixed, "http://10.0.0.5/d.xml")
        assertNotNull(prefixedDesc)
        assertEquals("http://10.0.0.5:9000/avt", prefixedDesc!!.avTransportControlUrl)
        assertEquals("", prefixedDesc.renderingControlUrl)
        assertEquals("", prefixedDesc.manufacturer)

        // Without a friendly name or an AVTransport service it is unusable.
        assertNull(
            DlnaProtocol.parseDeviceDescription(
                xml.replace("Living Room &amp; TV", ""), "http://h/d.xml",
            ),
        )
        assertNull(
            DlnaProtocol.parseDeviceDescription(
                xml.replace("AVTransport", "SomethingElse"), "http://h/d.xml",
            ),
        )
        assertNull(DlnaProtocol.parseDeviceDescription("not xml at all", "http://h/d.xml"))
    }

    @Test
    fun dlnaResolveUrlAndXmlEscaping() {
        assertEquals(
            "http://h:1/a/b",
            DlnaProtocol.resolveUrl("http://h:1/dir/d.xml", "/a/b"),
        )
        assertEquals(
            "http://h:1/dir/rel",
            DlnaProtocol.resolveUrl("http://h:1/dir/d.xml", "rel"),
        )
        assertEquals(
            "https://other/x",
            DlnaProtocol.resolveUrl("http://h/d.xml", "https://other/x"),
        )
        assertEquals("rel", DlnaProtocol.resolveUrl("not a url", "rel"))

        val raw = """A & B <tag> "quoted" 'apos'"""
        val escaped = DlnaProtocol.escapeXml(raw)
        assertEquals("A &amp; B &lt;tag&gt; &quot;quoted&quot; &apos;apos&apos;", escaped)
        assertEquals(raw, DlnaProtocol.unescapeXml(escaped))
        // & is escaped first / unescaped last, so entities are not
        // double-processed in either direction.
        assertEquals("&amp;lt;", DlnaProtocol.escapeXml("&lt;"))
        assertEquals("&lt;", DlnaProtocol.unescapeXml("&amp;lt;"))
        assertEquals("it's", DlnaProtocol.unescapeXml("it&#39;s"))
    }

    @Test
    fun dlnaDidlLiteMetadata() {
        val didl = DlnaProtocol.buildDidlLite(
            uri = "http://192.168.1.2:8080/track.flac?a=1&b=2",
            title = "Song <One>",
            artist = "The Artist",
            album = "The Album",
            durationMs = 205_000,
            mimeType = "audio/flac",
        )
        assertTrue(didl.contains("<dc:title>Song &lt;One&gt;</dc:title>"))
        assertTrue(didl.contains("<upnp:artist>The Artist</upnp:artist>"))
        assertTrue(didl.contains("<dc:creator>The Artist</dc:creator>"))
        assertTrue(didl.contains("<upnp:album>The Album</upnp:album>"))
        assertTrue(didl.contains("object.item.audioItem.musicTrack"))
        assertTrue(didl.contains("protocolInfo=\"http-get:*:audio/flac:*\""))
        assertTrue(didl.contains("duration=\"0:03:25\""))
        assertTrue(didl.contains("http://192.168.1.2:8080/track.flac?a=1&amp;b=2"))

        // Blank artist/album are omitted; blank mime and unknown duration
        // fall back to safe defaults.
        val minimal = DlnaProtocol.buildDidlLite("http://h/t.mp3", "T", "", "", 0, "")
        assertFalse(minimal.contains("<upnp:artist>"))
        assertFalse(minimal.contains("<upnp:album>"))
        assertTrue(minimal.contains("protocolInfo=\"http-get:*:audio/mpeg:*\""))
        assertTrue(minimal.contains("duration=\"0:00:00\""))
    }

    @Test
    fun dlnaSoapEnvelopes() {
        val setUri = DlnaProtocol.soapSetAvTransportUri(
            "http://h/t.flac?x=1&y=2", "<DIDL-Lite>meta</DIDL-Lite>",
        )
        assertTrue(setUri.startsWith("<?xml version=\"1.0\" encoding=\"utf-8\"?>"))
        assertTrue(setUri.contains("<s:Envelope"))
        assertTrue(
            setUri.contains(
                "<u:SetAVTransportURI xmlns:u=\"${DlnaProtocol.AV_TRANSPORT_TYPE}\">",
            ),
        )
        assertTrue(setUri.contains("<InstanceID>0</InstanceID>"))
        assertTrue(setUri.contains("<CurrentURI>http://h/t.flac?x=1&amp;y=2</CurrentURI>"))
        assertTrue(
            setUri.contains(
                "<CurrentURIMetaData>&lt;DIDL-Lite&gt;meta&lt;/DIDL-Lite&gt;</CurrentURIMetaData>",
            ),
        )
        assertTrue(setUri.endsWith("</s:Body></s:Envelope>"))

        assertTrue(DlnaProtocol.soapPlay().contains("<u:Play "))
        assertTrue(DlnaProtocol.soapPlay().contains("<Speed>1</Speed>"))
        assertTrue(DlnaProtocol.soapPause().contains("<u:Pause "))
        assertTrue(DlnaProtocol.soapStop().contains("<u:Stop "))
        assertTrue(DlnaProtocol.soapGetPositionInfo().contains("<u:GetPositionInfo "))
        assertTrue(DlnaProtocol.soapGetTransportInfo().contains("<u:GetTransportInfo "))

        val seek = DlnaProtocol.soapSeek(3_723_000)
        assertTrue(seek.contains("<Unit>REL_TIME</Unit>"))
        assertTrue(seek.contains("<Target>1:02:03</Target>"))

        assertEquals(
            "\"${DlnaProtocol.AV_TRANSPORT_TYPE}#Play\"",
            DlnaProtocol.soapActionHeader("Play"),
        )
    }

    @Test
    fun dlnaSoapResponseAndFaultParsing() {
        val position = """
            <s:Envelope><s:Body>
              <u:GetPositionInfoResponse xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
                <Track>1</Track>
                <TrackDuration>0:03:25</TrackDuration>
                <TrackURI>http://h/t.flac?a=1&amp;b=2</TrackURI>
                <RelTime>0:01:02.500</RelTime>
                <AbsTime>NOT_IMPLEMENTED</AbsTime>
              </u:GetPositionInfoResponse>
            </s:Body></s:Envelope>
        """.trimIndent()
        val info = DlnaProtocol.parsePositionInfo(position)
        assertNotNull(info)
        info!!
        assertEquals(205_000L, info.trackDurationMs)
        assertEquals(62_500L, info.relativeTimeMs)
        assertEquals("http://h/t.flac?a=1&b=2", info.trackUri)
        assertNull(DlnaProtocol.parsePositionInfo("<s:Envelope><s:Body/></s:Envelope>"))

        val state = "<CurrentTransportState>PLAYING</CurrentTransportState>"
        assertEquals("PLAYING", DlnaProtocol.parseTransportState(state))
        assertEquals("", DlnaProtocol.parseTransportState("<nothing/>"))

        val fault = """
            <s:Envelope><s:Body><s:Fault>
              <faultcode>s:Client</faultcode>
              <detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
                <errorCode>701</errorCode>
                <errorDescription>Transition not available</errorDescription>
              </UPnPError></detail>
            </s:Fault></s:Body></s:Envelope>
        """.trimIndent()
        assertEquals(701, DlnaProtocol.parseSoapFaultCode(fault))
        assertEquals(-1, DlnaProtocol.parseSoapFaultCode(state))
        assertEquals(
            -1,
            DlnaProtocol.parseSoapFaultCode("<errorCode>abc</errorCode>"),
        )
    }

    @Test
    fun dlnaUpnpTimeFormatAndParse() {
        assertEquals("0:00:00", DlnaProtocol.formatUpnpTime(0))
        assertEquals("0:00:59", DlnaProtocol.formatUpnpTime(59_999))
        assertEquals("0:01:00", DlnaProtocol.formatUpnpTime(60_000))
        assertEquals("1:02:03", DlnaProtocol.formatUpnpTime(3_723_456))
        assertEquals("10:00:00", DlnaProtocol.formatUpnpTime(36_000_000))
        assertEquals("0:00:00", DlnaProtocol.formatUpnpTime(-5_000))

        assertEquals(0L, DlnaProtocol.parseUpnpTime("0:00:00"))
        assertEquals(3_723_000L, DlnaProtocol.parseUpnpTime("1:02:03"))
        assertEquals(62_500L, DlnaProtocol.parseUpnpTime("0:01:02.5"))
        assertEquals(62_050L, DlnaProtocol.parseUpnpTime("0:01:02.05"))
        assertEquals(62_005L, DlnaProtocol.parseUpnpTime("0:01:02.005"))
        assertEquals(62_123L, DlnaProtocol.parseUpnpTime(" 0:01:02.1234 "))
        assertEquals(-1L, DlnaProtocol.parseUpnpTime("NOT_IMPLEMENTED"))
        assertEquals(-1L, DlnaProtocol.parseUpnpTime(""))
        assertEquals(-1L, DlnaProtocol.parseUpnpTime("1:02"))
        assertEquals(-1L, DlnaProtocol.parseUpnpTime("a:b:c"))

        for (ms in listOf(0L, 59_000L, 205_000L, 3_723_000L, 36_000_000L)) {
            assertEquals(ms, DlnaProtocol.parseUpnpTime(DlnaProtocol.formatUpnpTime(ms)))
        }
    }

    @Test
    fun dlnaMimeTypeForName() {
        assertEquals("audio/mpeg", DlnaProtocol.mimeTypeForName("song.mp3"))
        assertEquals("audio/flac", DlnaProtocol.mimeTypeForName("song.FLAC"))
        assertEquals("audio/flac", DlnaProtocol.mimeTypeForName("http://h/song.flac?token=1"))
        assertEquals("audio/wav", DlnaProtocol.mimeTypeForName("song.wav"))
        assertEquals("audio/mp4", DlnaProtocol.mimeTypeForName("song.m4a"))
        assertEquals("audio/mp4", DlnaProtocol.mimeTypeForName("song.aac"))
        assertEquals("audio/ogg", DlnaProtocol.mimeTypeForName("song.opus"))
        assertEquals("audio/x-ms-wma", DlnaProtocol.mimeTypeForName("song.wma"))
        assertEquals("audio/aiff", DlnaProtocol.mimeTypeForName("song.aif"))
        assertEquals("audio/x-ape", DlnaProtocol.mimeTypeForName("song.ape"))
        assertEquals("audio/x-wavpack", DlnaProtocol.mimeTypeForName("song.wv"))
        assertEquals("audio/x-dsd", DlnaProtocol.mimeTypeForName("song.dsf"))
        assertEquals("audio/x-dsd", DlnaProtocol.mimeTypeForName("song.dff"))
        // Unknown / missing extension defaults to mp3 rather than failing.
        assertEquals("audio/mpeg", DlnaProtocol.mimeTypeForName("song.xyz"))
        assertEquals("audio/mpeg", DlnaProtocol.mimeTypeForName("song"))
        assertEquals("audio/mpeg", DlnaProtocol.mimeTypeForName(""))
    }

    // ------------------------------------------------------------------
    // USB audio descriptors (synthetic UAC1 / UAC2 blobs)
    // ------------------------------------------------------------------

    private fun desc(vararg bytes: Int): ByteArray =
        ByteArray(bytes.size) { bytes[it].toByte() }

    private fun le24(value: Int): IntArray =
        intArrayOf(value and 0xFF, (value shr 8) and 0xFF, (value shr 16) and 0xFF)

    /** 18-byte device descriptor (parser skips it, but real blobs have it). */
    private fun deviceDescriptor(): ByteArray = desc(
        18, 0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 64,
        0x34, 0x12, 0x78, 0x56, 0x00, 0x01, 1, 2, 0, 1,
    )

    private fun configDescriptor(numInterfaces: Int): ByteArray =
        desc(9, 0x02, 0, 0, numInterfaces, 1, 0, 0x80, 50)

    private fun interfaceDescriptor(
        number: Int,
        alt: Int,
        subclass: Int,
        protocol: Int,
        numEndpoints: Int,
    ): ByteArray = desc(9, 0x04, number, alt, numEndpoints, 0x01, subclass, protocol, 0)

    private fun endpointDescriptor(
        address: Int,
        attributes: Int,
        maxPacketRaw: Int,
        interval: Int = 1,
    ): ByteArray = desc(
        7, 0x05, address, attributes,
        maxPacketRaw and 0xFF, (maxPacketRaw shr 8) and 0xFF, interval,
    )

    /**
     * UAC1 DAC: AC interface with a mute+volume feature unit, AS interface
     * alt 0 (zero bandwidth), alt 1 = 16-bit/2ch 44.1+48k with explicit
     * feedback, alt 2 = 24-bit/2ch 96+192k.
     */
    private fun uac1Descriptors(): ByteArray {
        val out = mutableListOf<ByteArray>()
        out += deviceDescriptor()
        out += configDescriptor(2)
        // AudioControl interface 0.
        out += interfaceDescriptor(0, 0, subclass = 0x01, protocol = 0x00, numEndpoints = 0)
        // AC header (skipped by parser).
        out += desc(9, 0x24, 0x01, 0x00, 0x01, 0x24, 0x00, 0x01, 0x01)
        // Feature unit id 2, source 1, controlSize 1, master = mute|volume.
        out += desc(8, 0x24, 0x06, 2, 1, 1, 0x03, 0x00)
        // AudioStreaming interface 1, alt 0: no endpoints.
        out += interfaceDescriptor(1, 0, subclass = 0x02, protocol = 0x00, numEndpoints = 0)
        // Alt 1: 16-bit.
        out += interfaceDescriptor(1, 1, subclass = 0x02, protocol = 0x00, numEndpoints = 2)
        out += desc(8, 0x24, 0x01, 1, 0, 0, 0x01, 0x00) // AS_GENERAL, terminal 1, PCM
        out += desc(
            14, 0x24, 0x02, 0x01, 2, 2, 16, 2,
            *le24(44100), *le24(48000),
        ) // FORMAT_TYPE_I
        out += endpointDescriptor(0x01, 0x05, 192) // iso OUT, async
        out += desc(7, 0x25, 0x01, 0x01, 0, 0, 0) // CS endpoint (ignored)
        out += endpointDescriptor(0x81, 0x11, 4) // iso IN, usage=feedback
        // Alt 2: 24-bit in 3-byte subslots, high-speed packet with
        // 2 extra transactions per microframe (bits 12:11 = 2).
        out += interfaceDescriptor(1, 2, subclass = 0x02, protocol = 0x00, numEndpoints = 1)
        out += desc(8, 0x24, 0x01, 1, 0, 0, 0x01, 0x00)
        out += desc(
            14, 0x24, 0x02, 0x01, 2, 3, 24, 2,
            *le24(96000), *le24(192000),
        )
        out += endpointDescriptor(0x01, 0x05, 0x1400)
        return out.fold(ByteArray(0)) { acc, part -> acc + part }
    }

    /**
     * UAC2 DAC: AC interface with clock source id 1 and a volume-only
     * feature unit id 3, AS alt 1 = 32-bit/2ch, alt 2 = 24-bit/2ch
     * (channels come from AS_GENERAL, rates from the clock: none listed).
     */
    private fun uac2Descriptors(): ByteArray {
        val out = mutableListOf<ByteArray>()
        out += deviceDescriptor()
        out += configDescriptor(2)
        out += interfaceDescriptor(0, 0, subclass = 0x01, protocol = 0x20, numEndpoints = 0)
        // Clock source id 1.
        out += desc(8, 0x24, 0x0A, 1, 0x01, 0x03, 0x00, 0)
        // Feature unit id 3, source 2, master controls LE32: volume only
        // (bits 3:2 = 01), then one channel's controls.
        out += desc(13, 0x24, 0x06, 3, 2, 0x04, 0, 0, 0, 0x04, 0, 0, 0)
        out += interfaceDescriptor(1, 0, subclass = 0x02, protocol = 0x20, numEndpoints = 0)
        // Alt 1: 32-bit subslots.
        out += interfaceDescriptor(1, 1, subclass = 0x02, protocol = 0x20, numEndpoints = 2)
        out += desc(
            16, 0x24, 0x01, 2, 0x00, 0x01, 0x01, 0, 0, 0, 2, 0x03, 0, 0, 0, 0,
        ) // AS_GENERAL: terminal 2, FORMAT_TYPE_I, 2 channels at offset 10
        out += desc(6, 0x24, 0x02, 0x01, 4, 32) // subslot 4, 32-bit
        out += endpointDescriptor(0x02, 0x05, 1024) // async OUT
        out += endpointDescriptor(0x82, 0x11, 4) // feedback IN
        // Alt 2: 24-bit in 4-byte subslots, adaptive sync, no feedback ep.
        out += interfaceDescriptor(1, 2, subclass = 0x02, protocol = 0x20, numEndpoints = 1)
        out += desc(
            16, 0x24, 0x01, 2, 0x00, 0x01, 0x01, 0, 0, 0, 2, 0x03, 0, 0, 0, 0,
        )
        out += desc(6, 0x24, 0x02, 0x01, 4, 24)
        out += endpointDescriptor(0x02, 0x09, 512) // adaptive OUT
        return out.fold(ByteArray(0)) { acc, part -> acc + part }
    }

    @Test
    fun usbUac1DescriptorParsing() {
        val info = UsbAudioDescriptors.parse(uac1Descriptors())
        assertNotNull(info)
        info!!
        assertFalse(info.isUac2)
        assertEquals(0, info.audioControlInterface)
        assertEquals(0, info.clockSourceId)
        assertEquals(2, info.featureUnitId)
        assertTrue(info.featureUnitHasVolume)
        assertTrue(info.featureUnitHasMute)

        assertEquals(3, info.altSettings.size)
        // Alt 0 is the zero-bandwidth setting: listed, never playable.
        assertEquals(listOf(1, 2), info.playableAltSettings.map { it.alternateSetting })

        val alt1 = info.altSettings.first { it.alternateSetting == 1 }
        assertEquals(1, alt1.interfaceNumber)
        assertEquals(2, alt1.channels)
        assertEquals(2, alt1.subslotBytes)
        assertEquals(16, alt1.bitResolution)
        assertEquals(listOf(44100, 48000), alt1.sampleRates)
        assertEquals(4, alt1.frameBytes)
        assertEquals(1, alt1.terminalLink)
        val out1 = alt1.outEndpoint!!
        assertEquals(0x01, out1.address)
        assertFalse(out1.isIn)
        assertEquals(192, out1.maxPacketSize)
        assertEquals(0, out1.transactionsPerMicroframe)
        assertEquals(192, out1.effectiveMaxPacketSize)
        assertEquals(1, out1.syncType) // async
        assertEquals(0, out1.usageType) // data
        val feedback = alt1.feedbackEndpoint!!
        assertEquals(0x81, feedback.address)
        assertTrue(feedback.isIn)
        assertEquals(1, feedback.usageType) // feedback

        val alt2 = info.altSettings.first { it.alternateSetting == 2 }
        assertEquals(24, alt2.bitResolution)
        assertEquals(3, alt2.subslotBytes)
        assertEquals(listOf(96000, 192000), alt2.sampleRates)
        assertEquals(6, alt2.frameBytes)
        val out2 = alt2.outEndpoint!!
        assertEquals(1024, out2.maxPacketSize)
        assertEquals(2, out2.transactionsPerMicroframe)
        assertEquals(3072, out2.effectiveMaxPacketSize)
        assertNull(alt2.feedbackEndpoint)
    }

    @Test
    fun usbUac2DescriptorParsing() {
        val info = UsbAudioDescriptors.parse(uac2Descriptors())
        assertNotNull(info)
        info!!
        assertTrue(info.isUac2)
        assertEquals(0, info.audioControlInterface)
        assertEquals(1, info.clockSourceId)
        assertEquals(3, info.featureUnitId)
        assertTrue(info.featureUnitHasVolume)
        assertFalse(info.featureUnitHasMute)

        val alt1 = info.altSettings.first { it.alternateSetting == 1 }
        assertEquals(2, alt1.channels) // from AS_GENERAL, not FORMAT_TYPE
        assertEquals(4, alt1.subslotBytes)
        assertEquals(32, alt1.bitResolution)
        assertTrue(alt1.sampleRates.isEmpty()) // UAC2 rates live on the clock
        assertEquals(8, alt1.frameBytes)
        assertEquals(2, alt1.terminalLink)
        assertEquals(0x82, alt1.feedbackEndpoint!!.address)

        val alt2 = info.altSettings.first { it.alternateSetting == 2 }
        assertEquals(24, alt2.bitResolution)
        assertEquals(2, alt2.outEndpoint!!.syncType) // adaptive
        assertNull(alt2.feedbackEndpoint)
    }

    @Test
    fun usbChooseAltSettingUac1() {
        val info = UsbAudioDescriptors.parse(uac1Descriptors())!!
        // 48 kHz full-speed fits alt 1 exactly (192 B/ms = 48k * 4 B).
        assertEquals(
            1,
            UsbAudioDescriptors.chooseAltSetting(info, 48000, 2, highSpeed = false)
                ?.alternateSetting,
        )
        assertEquals(
            1,
            UsbAudioDescriptors.chooseAltSetting(info, 44100, 2, highSpeed = false)
                ?.alternateSetting,
        )
        // High rates live on the 24-bit alt setting.
        assertEquals(
            2,
            UsbAudioDescriptors.chooseAltSetting(info, 96000, 2, highSpeed = true)
                ?.alternateSetting,
        )
        assertEquals(
            2,
            UsbAudioDescriptors.chooseAltSetting(info, 192000, 2, highSpeed = true)
                ?.alternateSetting,
        )
        // Rate the device never advertised, and wrong channel count.
        assertNull(UsbAudioDescriptors.chooseAltSetting(info, 88200, 2, highSpeed = true))
        assertNull(UsbAudioDescriptors.chooseAltSetting(info, 48000, 1, highSpeed = true))
        assertNull(UsbAudioDescriptors.chooseAltSetting(info, 48000, 6, highSpeed = true))
    }

    @Test
    fun usbChooseAltSettingUac2PrefersHighestResolutionThatFits() {
        val info = UsbAudioDescriptors.parse(uac2Descriptors())!!
        // UAC2 has no per-alt rate list: any rate is a candidate, the
        // highest bit resolution that fits the bandwidth wins.
        val chosen = UsbAudioDescriptors.chooseAltSetting(info, 192000, 2, highSpeed = true)
        assertNotNull(chosen)
        assertEquals(32, chosen!!.bitResolution)
        assertEquals(1, chosen.alternateSetting)

        // At full speed neither alt can carry 192 kHz * 8 B/frame
        // (1024 B/ms capacity vs 1536 B/ms needed).
        assertNull(UsbAudioDescriptors.chooseAltSetting(info, 192000, 2, highSpeed = false))
        // ...but 48 kHz fits full-speed on the 32-bit alt.
        assertEquals(
            1,
            UsbAudioDescriptors.chooseAltSetting(info, 48000, 2, highSpeed = false)
                ?.alternateSetting,
        )
    }

    @Test
    fun usbChooseAltSettingBandwidthAndTieBreaks() {
        fun alt(
            setting: Int,
            channels: Int,
            subslot: Int,
            bits: Int,
            maxPacket: Int,
            transactions: Int = 0,
        ) = UsbAudioDescriptors.AltSetting(
            interfaceNumber = 1,
            alternateSetting = setting,
            channels = channels,
            subslotBytes = subslot,
            bitResolution = bits,
            sampleRates = emptyList(),
            outEndpoint = UsbAudioDescriptors.EndpointInfo(
                address = 0x01, maxPacketSize = maxPacket,
                transactionsPerMicroframe = transactions, interval = 1,
                syncType = 1, usageType = 0, isIn = false,
            ),
            feedbackEndpoint = null,
            terminalLink = 1,
        )
        val info = UsbAudioDescriptors.AudioDeviceInfo(
            isUac2 = true, audioControlInterface = 0, clockSourceId = 1,
            featureUnitId = 0, featureUnitHasVolume = false,
            featureUnitHasMute = false,
            altSettings = listOf(
                alt(1, channels = 2, subslot = 2, bits = 16, maxPacket = 1024),
                alt(2, channels = 2, subslot = 4, bits = 32, maxPacket = 128),
                alt(3, channels = 2, subslot = 3, bits = 24, maxPacket = 1024),
            ),
        )
        // 48 kHz HS: everything fits, 32-bit wins.
        assertEquals(
            2,
            UsbAudioDescriptors.chooseAltSetting(info, 48000, 2, highSpeed = true)
                ?.alternateSetting,
        )
        // 384 kHz HS: 32-bit alt needs 3072 B/ms > 128*8 capacity, so
        // the 24-bit alt (2304 B/ms <= 8192) is picked instead.
        assertEquals(
            3,
            UsbAudioDescriptors.chooseAltSetting(info, 384000, 2, highSpeed = true)
                ?.alternateSetting,
        )
        // Nothing carries 768 kHz stereo here.
        assertNull(UsbAudioDescriptors.chooseAltSetting(info, 768000, 2, highSpeed = false))
    }

    @Test
    fun usbUac1ContinuousRateRangeExpandsToCommonRates() {
        val blob = deviceDescriptor() + configDescriptor(2) +
            interfaceDescriptor(0, 0, subclass = 0x01, protocol = 0x00, numEndpoints = 0) +
            interfaceDescriptor(1, 1, subclass = 0x02, protocol = 0x00, numEndpoints = 1) +
            desc(8, 0x24, 0x01, 1, 0, 0, 0x01, 0x00) +
            desc(
                14, 0x24, 0x02, 0x01, 2, 3, 24, 0, // freqType 0 = range
                *le24(44100), *le24(192000),
            ) +
            endpointDescriptor(0x01, 0x05, 1024)
        val info = UsbAudioDescriptors.parse(blob)
        assertNotNull(info)
        assertEquals(
            listOf(44100, 48000, 88200, 96000, 176400, 192000),
            info!!.altSettings.single().sampleRates,
        )
        assertTrue(UsbAudioDescriptors.COMMON_RATES.contains(768000))
    }

    @Test
    fun usbImplicitFeedbackEndpointDetection() {
        fun blob(outAttributes: Int): ByteArray = deviceDescriptor() +
            configDescriptor(2) +
            interfaceDescriptor(0, 0, subclass = 0x01, protocol = 0x00, numEndpoints = 0) +
            interfaceDescriptor(1, 1, subclass = 0x02, protocol = 0x00, numEndpoints = 2) +
            desc(8, 0x24, 0x01, 1, 0, 0, 0x01, 0x00) +
            desc(11, 0x24, 0x02, 0x01, 2, 2, 16, 1, *le24(48000)) +
            endpointDescriptor(0x01, outAttributes, 192) +
            // Data IN endpoint (usage 0): implicit-feedback candidate.
            endpointDescriptor(0x81, 0x01, 192)

        // Async OUT + data IN => the IN endpoint is taken as feedback.
        val async = UsbAudioDescriptors.parse(blob(0x05))!!
        assertEquals(0x81, async.altSettings.single().feedbackEndpoint?.address)
        // Adaptive OUT does not need feedback; IN endpoint is ignored.
        val adaptive = UsbAudioDescriptors.parse(blob(0x09))!!
        assertNull(adaptive.altSettings.single().feedbackEndpoint)
    }

    @Test
    fun usbParseRejectsUnusableBlobs() {
        assertNull(UsbAudioDescriptors.parse(ByteArray(0)))
        assertNull(UsbAudioDescriptors.parse(ByteArray(17)))
        // Device + config only: no audio streaming endpoint at all.
        assertNull(
            UsbAudioDescriptors.parse(deviceDescriptor() + configDescriptor(0)),
        )
        // AS interface without any OUT endpoint.
        val noEndpoint = deviceDescriptor() + configDescriptor(1) +
            interfaceDescriptor(1, 1, subclass = 0x02, protocol = 0x00, numEndpoints = 0) +
            desc(8, 0x24, 0x01, 1, 0, 0, 0x01, 0x00)
        assertNull(UsbAudioDescriptors.parse(noEndpoint))
        // A zero-length descriptor must stop the walk, not spin forever.
        val zeroLength = uac1Descriptors() + desc(0, 0x04, 1, 2, 3)
        assertNotNull(UsbAudioDescriptors.parse(zeroLength))
        // Truncation mid-descriptor: earlier complete settings survive.
        val full = uac1Descriptors()
        val truncated = full.copyOf(full.size - 3)
        val parsed = UsbAudioDescriptors.parse(truncated)
        assertNotNull(parsed)
        assertTrue(parsed!!.playableAltSettings.isNotEmpty())
    }
}
