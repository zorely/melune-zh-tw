package com.xhd2005.puretone

import com.xhd2005.puretone.player.HiResDspAudioSink
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * v2.6 reverse-playback frame reversal. [HiResDspAudioSink.reverseFrames]
 * is a pure companion function (ByteArray in, ByteBuffer out); calling it
 * does not instantiate the sink or touch AudioTrack/native code, so this
 * stays a plain JVM unit test like the existing HiResOutputTest cases
 * that call companion helpers.
 */
class V26ReverseFramesTest {

    private fun bytesOf(buffer: ByteBuffer): ByteArray {
        val dup = buffer.duplicate()
        val out = ByteArray(dup.remaining())
        dup.get(out)
        return out
    }

    @Test
    fun reversesStereo16BitFramesKeepingChannelsTogether() {
        // Three stereo 16-bit frames: (1,2) (3,4) (5,6) as LE shorts.
        val input = byteArrayOf(
            1, 0, 2, 0,
            3, 0, 4, 0,
            5, 0, 6, 0,
        )
        val out = HiResDspAudioSink.reverseFrames(input, frameBytes = 4)
        assertEquals(0, out.position())
        assertEquals(input.size, out.remaining())
        assertArrayEquals(
            byteArrayOf(
                5, 0, 6, 0,
                3, 0, 4, 0,
                1, 0, 2, 0,
            ),
            bytesOf(out),
        )
    }

    @Test
    fun reverses24BitAndFloatFramesByteExact() {
        // 24-bit stereo: 6-byte frames, bytes inside a frame untouched.
        val input24 = ByteArray(18) { it.toByte() }
        val out24 = bytesOf(HiResDspAudioSink.reverseFrames(input24, frameBytes = 6))
        assertArrayEquals(
            byteArrayOf(
                12, 13, 14, 15, 16, 17,
                6, 7, 8, 9, 10, 11,
                0, 1, 2, 3, 4, 5,
            ),
            out24,
        )
        // Float stereo: 8-byte frames.
        val inputF = ByteArray(16) { (it * 7).toByte() }
        val outF = bytesOf(HiResDspAudioSink.reverseFrames(inputF, frameBytes = 8))
        assertArrayEquals(inputF.copyOfRange(8, 16) + inputF.copyOfRange(0, 8), outF)
        // Mono 16-bit: 2-byte frames.
        val mono = byteArrayOf(10, 0, 20, 0, 30, 0)
        assertArrayEquals(
            byteArrayOf(30, 0, 20, 0, 10, 0),
            bytesOf(HiResDspAudioSink.reverseFrames(mono, frameBytes = 2)),
        )
    }

    @Test
    fun doubleReverseRestoresOriginal() {
        val input = ByteArray(4 * 257) { (it % 251).toByte() }
        val once = bytesOf(HiResDspAudioSink.reverseFrames(input, frameBytes = 4))
        val twice = bytesOf(HiResDspAudioSink.reverseFrames(once, frameBytes = 4))
        assertArrayEquals(input, twice)
        assertTrue(!input.contentEquals(once))
    }

    @Test
    fun trailingPartialFrameIsDropped() {
        // 10 bytes with 4-byte frames: 2 whole frames, 2 stray bytes.
        val input = byteArrayOf(1, 0, 2, 0, 3, 0, 4, 0, 99, 98)
        val out = HiResDspAudioSink.reverseFrames(input, frameBytes = 4)
        assertEquals(8, out.remaining())
        assertArrayEquals(
            byteArrayOf(3, 0, 4, 0, 1, 0, 2, 0),
            bytesOf(out),
        )
    }

    @Test
    fun degenerateInputsYieldEmptyBuffer() {
        assertEquals(
            0,
            HiResDspAudioSink.reverseFrames(ByteArray(0), frameBytes = 4).remaining(),
        )
        assertEquals(
            0,
            HiResDspAudioSink.reverseFrames(byteArrayOf(1, 2, 3), frameBytes = 4).remaining(),
        )
        assertEquals(
            0,
            HiResDspAudioSink.reverseFrames(byteArrayOf(1, 2, 3, 4), frameBytes = 0)
                .remaining(),
        )
        assertEquals(
            0,
            HiResDspAudioSink.reverseFrames(byteArrayOf(1, 2, 3, 4), frameBytes = -4)
                .remaining(),
        )
        // A single frame reverses to itself.
        val single = byteArrayOf(9, 8, 7, 6)
        assertArrayEquals(
            single,
            bytesOf(HiResDspAudioSink.reverseFrames(single, frameBytes = 4)),
        )
    }
}
