package com.xhd2005.puretone

import com.xhd2005.puretone.player.DecoderAdaptation
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Soft/hard decoder adaptation policy: ALAC/AC-3/E-AC-3 always software
 * (platform decoders absent/broken on many devices — the v2.1 real-device
 * ALAC failure), common formats hardware first, runtime hardware failure
 * flips a mime to software for the in-place retry.
 */
class DecoderAdaptationTest {

    @Test
    fun alacAndDolbyAlwaysSoftware() {
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode("audio/alac"))
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode("audio/ac3"))
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode("audio/eac3"))
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode("audio/eac3-joc"))
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode("AUDIO/ALAC"))
    }

    @Test
    fun commonFormatsStayHardwareFirst() {
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode("audio/mp4a-latm"))
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode("audio/mpeg"))
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode("audio/flac"))
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode(null))
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode(""))
    }

    @Test
    fun runtimeHardwareFailureFlipsToSoftwareOnce() {
        val mime = "audio/x-test-runtime-failure"
        assertFalse(DecoderAdaptation.shouldForceSoftwareDecode(mime))
        assertTrue(DecoderAdaptation.markHardDecodeFailed(mime))
        assertTrue(DecoderAdaptation.shouldForceSoftwareDecode(mime))
        // Second mark is a no-op: retrying again would loop.
        assertFalse(DecoderAdaptation.markHardDecodeFailed(mime))
        // Already-software mimes never report a fresh flip.
        assertFalse(DecoderAdaptation.markHardDecodeFailed("audio/alac"))
    }
}
