package com.xhd2005.puretone.player

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Parametric equalizer model (v2.6).
 *
 * Own JSON preset format (documented here, version 1):
 * {
 *   "format": "miyin-parametric-eq",
 *   "version": 1,
 *   "name": "My preset",
 *   "inputGainDb": -6.0,
 *   "outputGainDb": 0.0,
 *   "bands": [
 *     {"type":"peaking","frequencyHz":1000,"gainDb":-3.0,"q":1.41,"enabled":true},
 *     {"type":"low-shelf","frequencyHz":105,"gainDb":4.0,"q":0.7,"enabled":true}
 *   ]
 * }
 * Band types: peaking | low-shelf | high-shelf | low-pass | high-pass.
 * At most [MAX_BANDS] bands; frequencies clamp to 10 Hz..24 kHz,
 * gain to -24..+24 dB, Q to 0.1..20. Unknown fields are ignored so
 * newer files stay readable by older builds.
 */
enum class ParametricBandType(val jsonName: String) {
    PEAKING("peaking"),
    LOW_SHELF("low-shelf"),
    HIGH_SHELF("high-shelf"),
    LOW_PASS("low-pass"),
    HIGH_PASS("high-pass");

    companion object {
        fun fromJsonName(name: String?): ParametricBandType =
            entries.firstOrNull { it.jsonName == name?.trim()?.lowercase() } ?: PEAKING
    }
}

data class ParametricBand(
    val type: ParametricBandType = ParametricBandType.PEAKING,
    val frequencyHz: Double = 1000.0,
    val gainDb: Double = 0.0,
    val q: Double = 1.414,
    val enabled: Boolean = true,
) {
    fun sanitized(): ParametricBand = copy(
        frequencyHz = if (frequencyHz.isFinite()) {
            frequencyHz.coerceIn(MIN_FREQUENCY_HZ, MAX_FREQUENCY_HZ)
        } else {
            1000.0
        },
        gainDb = if (gainDb.isFinite()) gainDb.coerceIn(-MAX_GAIN_DB, MAX_GAIN_DB) else 0.0,
        q = if (q.isFinite()) q.coerceIn(MIN_Q, MAX_Q) else 1.414,
    )

    /** True when this band audibly does nothing (flat gain peaking/shelf). */
    val isNeutral: Boolean
        get() = !enabled ||
            ((type == ParametricBandType.PEAKING ||
                type == ParametricBandType.LOW_SHELF ||
                type == ParametricBandType.HIGH_SHELF) && abs(gainDb) < 0.01)

    companion object {
        const val MIN_FREQUENCY_HZ = 10.0
        const val MAX_FREQUENCY_HZ = 24000.0
        const val MAX_GAIN_DB = 24.0
        const val MIN_Q = 0.1
        const val MAX_Q = 20.0
    }
}

data class ParametricEqPreset(
    val name: String = "",
    val inputGainDb: Double = 0.0,
    val outputGainDb: Double = 0.0,
    val bands: List<ParametricBand> = emptyList(),
) {
    fun sanitized(): ParametricEqPreset = copy(
        name = name.take(80),
        inputGainDb = sanitizeGain(inputGainDb),
        outputGainDb = sanitizeGain(outputGainDb),
        bands = bands.take(MAX_BANDS).map { it.sanitized() },
    )

    companion object {
        const val MAX_BANDS = 32
        fun sanitizeGain(db: Double): Double =
            if (db.isFinite()) db.coerceIn(-24.0, 24.0) else 0.0
    }
}

/** RBJ Audio EQ Cookbook biquad design for every parametric band type. */
object ParametricEqDesign {

    class Coeffs(
        var b0: Double = 1.0,
        var b1: Double = 0.0,
        var b2: Double = 0.0,
        var a1: Double = 0.0,
        var a2: Double = 0.0,
    ) {
        fun setIdentity() {
            b0 = 1.0; b1 = 0.0; b2 = 0.0; a1 = 0.0; a2 = 0.0
        }
    }

    fun design(band: ParametricBand, sampleRateHz: Double, out: Coeffs) {
        val clean = band.sanitized()
        if (clean.isNeutral) {
            out.setIdentity()
            return
        }
        val fs = sampleRateHz.coerceIn(8000.0, 768000.0)
        val fc = clean.frequencyHz.coerceAtMost(fs * 0.49)
        val w0 = 2.0 * PI * fc / fs
        val cosW0 = cos(w0)
        val sinW0 = sin(w0)
        val alpha = sinW0 / (2.0 * clean.q)
        when (clean.type) {
            ParametricBandType.PEAKING -> {
                val a = 10.0.pow(clean.gainDb / 40.0)
                normalize(
                    out,
                    b0 = 1.0 + alpha * a,
                    b1 = -2.0 * cosW0,
                    b2 = 1.0 - alpha * a,
                    a0 = 1.0 + alpha / a,
                    a1 = -2.0 * cosW0,
                    a2 = 1.0 - alpha / a,
                )
            }
            ParametricBandType.LOW_SHELF -> {
                val a = 10.0.pow(clean.gainDb / 40.0)
                val shelfAlpha = shelfAlpha(sinW0, a, clean.q)
                val twoSqrtAAlpha = 2.0 * sqrt(a) * shelfAlpha
                normalize(
                    out,
                    b0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha),
                    b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0),
                    b2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha),
                    a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha,
                    a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0),
                    a2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha,
                )
            }
            ParametricBandType.HIGH_SHELF -> {
                val a = 10.0.pow(clean.gainDb / 40.0)
                val shelfAlpha = shelfAlpha(sinW0, a, clean.q)
                val twoSqrtAAlpha = 2.0 * sqrt(a) * shelfAlpha
                normalize(
                    out,
                    b0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha),
                    b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0),
                    b2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha),
                    a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha,
                    a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0),
                    a2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha,
                )
            }
            ParametricBandType.LOW_PASS -> {
                normalize(
                    out,
                    b0 = (1.0 - cosW0) / 2.0,
                    b1 = 1.0 - cosW0,
                    b2 = (1.0 - cosW0) / 2.0,
                    a0 = 1.0 + alpha,
                    a1 = -2.0 * cosW0,
                    a2 = 1.0 - alpha,
                )
            }
            ParametricBandType.HIGH_PASS -> {
                normalize(
                    out,
                    b0 = (1.0 + cosW0) / 2.0,
                    b1 = -(1.0 + cosW0),
                    b2 = (1.0 + cosW0) / 2.0,
                    a0 = 1.0 + alpha,
                    a1 = -2.0 * cosW0,
                    a2 = 1.0 - alpha,
                )
            }
        }
    }

    /**
     * Shelf alpha from Q. The cookbook defines shelf slope S; mapping
     * S = 1/Q keeps Q=0.707 close to the classic maximally-flat shelf
     * and matches how AutoEQ-style tools expose shelf Q.
     */
    private fun shelfAlpha(sinW0: Double, a: Double, q: Double): Double {
        val slope = (1.0 / q).coerceIn(0.1, 10.0)
        val inner = (a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0
        return sinW0 / 2.0 * sqrt(inner.coerceAtLeast(0.0))
    }

    private fun normalize(
        out: Coeffs,
        b0: Double,
        b1: Double,
        b2: Double,
        a0: Double,
        a1: Double,
        a2: Double,
    ) {
        if (a0 == 0.0 || !a0.isFinite()) {
            out.setIdentity()
            return
        }
        out.b0 = b0 / a0
        out.b1 = b1 / a0
        out.b2 = b2 / a0
        out.a1 = a1 / a0
        out.a2 = a2 / a0
    }

    /** Magnitude response (dB) of one band at [freqHz]; used by tests/UI preview. */
    fun magnitudeDb(band: ParametricBand, freqHz: Double, sampleRateHz: Double): Double {
        val c = Coeffs()
        design(band, sampleRateHz, c)
        val omega = 2.0 * PI * freqHz / sampleRateHz
        val cosW = cos(omega)
        val sinW = -sin(omega)
        val cos2W = cosW * cosW - sinW * sinW
        val sin2W = 2.0 * cosW * sinW
        val numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W
        val numIm = c.b1 * sinW + c.b2 * sin2W
        val denRe = 1.0 + c.a1 * cosW + c.a2 * cos2W
        val denIm = c.a1 * sinW + c.a2 * sin2W
        val magSq = (numRe * numRe + numIm * numIm) /
            (denRe * denRe + denIm * denIm).coerceAtLeast(1e-18)
        return 10.0 * kotlin.math.log10(magSq.coerceAtLeast(1e-12))
    }
}
