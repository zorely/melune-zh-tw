package com.xhd2005.puretone.plugins

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Album-folder motion-cover candidate selection (v2.3, streaming v2.4). */
class MotionCoverTest {

    private fun candidate(name: String, size: Long = 5_000_000L) =
        MotionCover.Candidate(name, "content://tree/$name", size, 1234L)

    @Test
    fun coverNamedVideoWinsOverOthers() {
        val chosen = MotionCover.choose(
            listOf(candidate("aaa.mp4"), candidate("cover.webm"), candidate("zzz.mp4")),
        )
        assertEquals("cover.webm", chosen?.displayName)
    }

    @Test
    fun coverNameIsCaseInsensitiveAndMp4Preferred() {
        val chosen = MotionCover.choose(
            listOf(candidate("Cover.mov"), candidate("COVER.mp4")),
        )
        assertEquals("COVER.mp4", chosen?.displayName)
    }

    @Test
    fun otherwiseFirstByExtensionRankThenName() {
        val chosen = MotionCover.choose(
            listOf(candidate("b.mov"), candidate("a.webm"), candidate("c.mp4")),
        )
        assertEquals("c.mp4", chosen?.displayName)
        val byName = MotionCover.choose(listOf(candidate("b.mp4"), candidate("a.mp4")))
        assertEquals("a.mp4", byName?.displayName)
    }

    @Test
    fun nonVideosHiddenAndOversizedAreRejected() {
        assertNull(
            MotionCover.choose(
                listOf(
                    candidate("song.m4a"),
                    candidate(".hidden.mp4"),
                    candidate("huge.mp4", MotionCover.MAX_MOTION_COVER_BYTES + 1),
                    candidate("empty.mp4", 0L),
                ),
            ),
        )
    }

    @Test
    fun largeHevcRenditionIsAccepted() {
        // 2160x2160 HEVC Apple cover, ~90MB: streamed natively, no copy.
        val chosen = MotionCover.choose(
            listOf(candidate("2160.mp4", 90L * 1024L * 1024L)),
        )
        assertEquals("2160.mp4", chosen?.displayName)
    }

    @Test
    fun smallerRenditionPreferredOverOversizedOne() {
        // Several Apple renditions in one folder: the 1080x1440 HEVC
        // (~13MB) already exceeds the on-screen cover; prefer it over
        // the 2160x2160 HEVC (~90MB) for decode power.
        val chosen = MotionCover.choose(
            listOf(
                candidate("2160.mp4", 90L * 1024L * 1024L),
                candidate("1080.mp4", 13L * 1024L * 1024L),
            ),
        )
        assertEquals("1080.mp4", chosen?.displayName)
    }

    @Test
    fun smallestAdequateRenditionLoadsFirst() {
        // v2.5 loading: among mid-size renditions the smallest wins;
        // a tiny thumbnail-sized file does not beat a 1080p-class one.
        val mb = 1024L * 1024L
        val chosen = MotionCover.choose(
            listOf(
                candidate("1440.mp4", 23L * mb),
                candidate("1080.mp4", 13L * mb),
                candidate("486.mp4", 2L * mb),
                candidate("thumb.mp4", 300L * 1024L),
            ),
        )
        assertEquals("1080.mp4", chosen?.displayName)
    }

    @Test
    fun explicitCoverNameBeatsSizeTier() {
        val chosen = MotionCover.choose(
            listOf(
                candidate("aaa.mp4", 13L * 1024L * 1024L),
                candidate("cover.mp4", 90L * 1024L * 1024L),
            ),
        )
        assertEquals("cover.mp4", chosen?.displayName)
    }

    // --- v2.6.1 aspect-fill (object-fit: cover) -------------------------

    @Test
    fun squareVideoFillsPortraitScreenByCroppingSides() {
        // 2160x2160 Apple cover on a 1080x2400 phone: height matches,
        // width overflows and is centre-cropped; never letterboxed.
        val fill = MotionCover.aspectFillLayout(1080, 2400, 1f, 0)!!
        assertEquals(2400, fill.visualWidthPx)
        assertEquals(2400, fill.visualHeightPx)
        assertTrue(fill.visualWidthPx >= 1080 && fill.visualHeightPx >= 2400)
    }

    @Test
    fun portraitVideoFillsSquareCoverFrame() {
        // 1080x1440 (3:4) in a 630x630 landscape cover card.
        val fill = MotionCover.aspectFillLayout(630, 630, 1080f / 1440f, 0)!!
        assertEquals(630, fill.visualWidthPx)
        assertEquals(840, fill.visualHeightPx)
    }

    @Test
    fun tallVideoFillsLandscapeArea() {
        // 9:16 video in a 1600x900 landscape area.
        val fill = MotionCover.aspectFillLayout(1600, 900, 9f / 16f, 0)!!
        assertEquals(1600, fill.visualWidthPx)
        assertTrue(fill.visualHeightPx >= 900)
    }

    @Test
    fun wideVideoFillsPortraitScreen() {
        // 16:9 video on a 1080x2400 phone.
        val fill = MotionCover.aspectFillLayout(1080, 2400, 16f / 9f, 0)!!
        assertEquals(2400, fill.visualHeightPx)
        assertTrue(fill.visualWidthPx >= 1080)
    }

    @Test
    fun exactAspectMatchesContainerAndFractionalPixelsCeil() {
        val exact = MotionCover.aspectFillLayout(1080, 1440, 0.75f, 0)!!
        assertEquals(1080, exact.visualWidthPx)
        assertEquals(1440, exact.visualHeightPx)
        // 1000 / 0.999 = 1001.001… must ceil so no 1px edge is uncovered.
        val frac = MotionCover.aspectFillLayout(1000, 1000, 0.999f, 0)!!
        assertTrue(frac.visualHeightPx >= 1001)
    }

    @Test
    fun rotationSwapsLayoutAxesButVisualStillCovers() {
        val aspect = MotionCover.effectiveAspect(1920, 1080, 1f, 90)
        assertEquals(1080f / 1920f, aspect, 0.0001f)
        val fill = MotionCover.aspectFillLayout(1080, 2400, aspect, 90)!!
        assertEquals(fill.visualHeightPx, fill.layoutWidthPx)
        assertEquals(fill.visualWidthPx, fill.layoutHeightPx)
        assertTrue(fill.visualWidthPx >= 1080 && fill.visualHeightPx >= 2400)
    }

    @Test
    fun unknownAspectOrContainerYieldsNoLayout() {
        assertNull(MotionCover.aspectFillLayout(1080, 2400, 0f, 0))
        assertNull(MotionCover.aspectFillLayout(0, 2400, 1f, 0))
        assertEquals(0f, MotionCover.effectiveAspect(0, 1080, 1f, 0), 0f)
    }
}
