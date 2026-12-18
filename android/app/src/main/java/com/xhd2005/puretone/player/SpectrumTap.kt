package com.xhd2005.puretone.player

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Real-time spectrum tap for the Now Playing bars visualisation (v1.0.1).
 *
 * Fed mono PCM frames from [PureToneDspAudioProcessor.queueInput] only
 * while the user has the visualisation enabled; otherwise it is never
 * touched and costs nothing. This deliberately avoids the platform
 * Visualizer API, which would need the RECORD_AUDIO
 * runtime permission — the DSP already sees every PCM frame, so the
 * spectrum comes from the actual decoded signal with no new permission.
 *
 * A 2048-point Hann-windowed FFT runs every 1024 new frames (~21 ms at
 * 48 kHz) on the audio thread; 32 log-spaced bands (30 Hz–16 kHz) with
 * peak decay are published through a volatile snapshot for the UI thread.
 */
class SpectrumTap {

    data class Snapshot(val bands: IntArray, val energy: Float)

    private val ring = FloatArray(FFT_SIZE)
    private var writePos = 0
    private var framesSinceCompute = 0
    private var filled = false
    private var sampleRate = 48_000

    private val window = DoubleArray(FFT_SIZE) { i ->
        0.5 - 0.5 * cos(2.0 * PI * i / (FFT_SIZE - 1))
    }
    private val re = DoubleArray(FFT_SIZE)
    private val im = DoubleArray(FFT_SIZE)
    private val bandLevels = DoubleArray(BAND_COUNT)

    @Volatile
    private var published: Snapshot = Snapshot(IntArray(BAND_COUNT), 0f)

    fun configure(sampleRateHz: Int) {
        if (sampleRateHz > 0) sampleRate = sampleRateHz
        reset()
    }

    fun reset() {
        ring.fill(0f)
        writePos = 0
        framesSinceCompute = 0
        filled = false
        bandLevels.fill(0.0)
        published = Snapshot(IntArray(BAND_COUNT), 0f)
    }

    /** Audio thread only. [mono] holds [count] mono frames in [-1, 1]. */
    fun feed(mono: FloatArray, count: Int) {
        var i = 0
        while (i < count) {
            ring[writePos] = mono[i]
            writePos += 1
            if (writePos >= FFT_SIZE) {
                writePos = 0
                filled = true
            }
            i += 1
            framesSinceCompute += 1
            if (filled && framesSinceCompute >= HOP_FRAMES) {
                framesSinceCompute = 0
                compute()
            }
        }
    }

    fun snapshot(): Snapshot = published

    private fun compute() {
        var sumSq = 0.0
        for (i in 0 until FFT_SIZE) {
            val sample = ring[(writePos + i) % FFT_SIZE].toDouble()
            sumSq += sample * sample
            re[i] = sample * window[i]
            im[i] = 0.0
        }
        fft(re, im)
        val rms = sqrt(sumSq / FFT_SIZE)
        val nyquistBin = FFT_SIZE / 2
        val binHz = sampleRate.toDouble() / FFT_SIZE
        // Hann coherent gain 0.5: a full-scale sine peaks at FFT_SIZE / 4.
        val norm = FFT_SIZE / 4.0
        for (band in 0 until BAND_COUNT) {
            val lowHz = BAND_LOW_HZ * (BAND_HIGH_HZ / BAND_LOW_HZ).pow(band.toDouble() / BAND_COUNT)
            val highHz = BAND_LOW_HZ * (BAND_HIGH_HZ / BAND_LOW_HZ).pow((band + 1).toDouble() / BAND_COUNT)
            var lo = (lowHz / binHz).toInt().coerceIn(1, nyquistBin - 1)
            var hi = (highHz / binHz).toInt().coerceIn(lo + 1, nyquistBin)
            if (hi <= lo) hi = lo + 1
            var peak = 0.0
            for (bin in lo until hi) {
                val mag = sqrt(re[bin] * re[bin] + im[bin] * im[bin]) / norm
                if (mag > peak) peak = mag
            }
            val db = 20.0 * log10(peak + 1e-9)
            val level = ((db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)).coerceIn(0.0, 1.0)
            // Peak decay: fall smoothly between hops instead of flickering.
            bandLevels[band] = maxOf(level, bandLevels[band] * DECAY)
        }
        val bands = IntArray(BAND_COUNT) { (bandLevels[it] * 255.0).toInt().coerceIn(0, 255) }
        published = Snapshot(bands, (rms * 1.6).toFloat().coerceIn(0f, 1f))
    }

    companion object {
        const val BAND_COUNT = 32
        private const val FFT_SIZE = 2048
        private const val HOP_FRAMES = 1024
        private const val BAND_LOW_HZ = 30.0
        private const val BAND_HIGH_HZ = 16_000.0
        private const val FLOOR_DB = -66.0
        private const val CEILING_DB = -6.0
        private const val DECAY = 0.84

        /** Iterative radix-2 Cooley–Tukey FFT, in place. */
        internal fun fft(re: DoubleArray, im: DoubleArray) {
            val n = re.size
            var j = 0
            for (i in 1 until n) {
                var bit = n shr 1
                while (j and bit != 0) {
                    j = j xor bit
                    bit = bit shr 1
                }
                j = j or bit
                if (i < j) {
                    var tmp = re[i]; re[i] = re[j]; re[j] = tmp
                    tmp = im[i]; im[i] = im[j]; im[j] = tmp
                }
            }
            var len = 2
            while (len <= n) {
                val ang = -2.0 * PI / len
                val wRe = cos(ang)
                val wIm = sin(ang)
                var i = 0
                while (i < n) {
                    var curRe = 1.0
                    var curIm = 0.0
                    for (k in 0 until len / 2) {
                        val uRe = re[i + k]
                        val uIm = im[i + k]
                        val vRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm
                        val vIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe
                        re[i + k] = uRe + vRe
                        im[i + k] = uIm + vIm
                        re[i + k + len / 2] = uRe - vRe
                        im[i + k + len / 2] = uIm - vIm
                        val nextRe = curRe * wRe - curIm * wIm
                        curIm = curRe * wIm + curIm * wRe
                        curRe = nextRe
                    }
                    i += len
                }
                len = len shl 1
            }
        }
    }
}
