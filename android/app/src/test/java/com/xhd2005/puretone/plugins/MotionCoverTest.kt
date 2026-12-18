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

    // --- v2.6.3 aspect-fit (object-fit: contain) ----------------------
    // Whole frame always visible, never cropped; the remaining area is
    // the blurred cover extension / palette gradient underneath.

    @Test
    fun squareVideoFitsPortraitScreenWithoutCropping() {
        // 2160x2160 Apple cover on a 1080x2400 phone: width matches,
        // height is the full square; gradient fills above/below.
        val fit = MotionCover.aspectFitLayout(1080, 2400, 1f, 0)!!
        assertEquals(1080, fit.visualWidthPx)
        assertEquals(1080, fit.visualHeightPx)
        assertTrue(fit.visualWidthPx <= 1080 && fit.visualHeightPx <= 2400)
    }

    @Test
    fun portraitVideoFitsSquareCoverFrame() {
        // 1080x1440 (3:4) in a 630x630 landscape cover card.
        val fit = MotionCover.aspectFitLayout(630, 630, 1080f / 1440f, 0)!!
        assertEquals(472, fit.visualWidthPx)
        assertEquals(630, fit.visualHeightPx)
    }

    @Test
    fun tallVideoFitsLandscapeArea() {
        // 9:16 video in a 1600x900 landscape area.
        val fit = MotionCover.aspectFitLayout(1600, 900, 9f / 16f, 0)!!
        assertEquals(506, fit.visualWidthPx)
        assertEquals(900, fit.visualHeightPx)
    }

    @Test
    fun wideVideoFitsPortraitScreen() {
        // 16:9 video on a 1080x2400 phone.
        val fit = MotionCover.aspectFitLayout(1080, 2400, 16f / 9f, 0)!!
        assertEquals(1080, fit.visualWidthPx)
        assertEquals(607, fit.visualHeightPx)
    }

    @Test
    fun exactAspectMatchesContainerAndFractionalPixelsFloor() {
        val exact = MotionCover.aspectFitLayout(1080, 1440, 0.75f, 0)!!
        assertEquals(1080, exact.visualWidthPx)
        assertEquals(1440, exact.visualHeightPx)
        // 1000 * 0.999 = 999 exactly-ish; floor so it never overflows.
        val frac = MotionCover.aspectFitLayout(1000, 1000, 0.999f, 0)!!
        assertTrue(frac.visualWidthPx <= 999)
        assertEquals(1000, frac.visualHeightPx)
    }

    @Test
    fun rotationSwapsLayoutAxesButVisualStillFits() {
        val aspect = MotionCover.effectiveAspect(1920, 1080, 1f, 90)
        assertEquals(1080f / 1920f, aspect, 0.0001f)
        val fit = MotionCover.aspectFitLayout(1080, 2400, aspect, 90)!!
        assertEquals(fit.visualHeightPx, fit.layoutWidthPx)
        assertEquals(fit.visualWidthPx, fit.layoutHeightPx)
        assertTrue(fit.visualWidthPx <= 1080 && fit.visualHeightPx <= 2400)
    }

    @Test
    fun unknownAspectOrContainerYieldsNoLayout() {
        assertNull(MotionCover.aspectFitLayout(1080, 2400, 0f, 0))
        assertNull(MotionCover.aspectFitLayout(0, 2400, 1f, 0))
        assertEquals(0f, MotionCover.effectiveAspect(0, 1080, 1f, 0), 0f)
    }

    // --- v2.8.1 discovery / arbitration / retry -----------------------

    @Test
    fun unknownSizeFromSafIsStillACandidate() {
        // SAF providers may omit COLUMN_SIZE (-1 = unknown, not empty).
        assertTrue(MotionCover.isMotionCoverCandidate("cover.mp4", -1L))
        val chosen = MotionCover.choose(listOf(candidate("cover.mp4", -1L)))
        assertEquals("cover.mp4", chosen?.displayName)
    }

    @Test
    fun coverNameVariantsWin() {
        assertTrue(MotionCover.isCoverNamed("cover (1).mp4"))
        assertTrue(MotionCover.isCoverNamed("album-cover.mp4"))
        assertTrue(MotionCover.isCoverNamed("motion_cover.mov"))
        assertTrue(!MotionCover.isCoverNamed("discover.mp4"))
        val chosen = MotionCover.choose(
            listOf(candidate("aaa.mp4"), candidate("animated-cover.webm")),
        )
        assertEquals("animated-cover.webm", chosen?.displayName)
    }

    @Test
    fun discSubfolderInheritsAlbumRootCover() {
        val byFolder = mapOf(
            "Music/Album" to "content://album/cover.mp4",
            "Music/Other" to "content://other/cover.mp4",
        )
        assertEquals(
            "content://album/cover.mp4",
            MotionCover.inheritFolderCover("Music/Album/Disc 1", byFolder),
        )
        assertEquals(
            "content://album/cover.mp4",
            MotionCover.inheritFolderCover("Music/Album", byFolder),
        )
        assertNull(MotionCover.inheritFolderCover("Music/Elsewhere", byFolder))
    }

    @Test
    fun ownerArbitrationProtectsNowPlaying() {
        // Album header (60) / shelf (40) cannot steal from now-playing (100).
        assertTrue(
            !MotionCover.shouldAcceptShow("np", 100, true, "album", 60, true),
        )
        assertTrue(
            !MotionCover.shouldAcceptShow("np", 100, true, "shelf", 40, true),
        )
        // Now-playing takes over from the album header.
        assertTrue(MotionCover.shouldAcceptShow("album", 60, true, "np", 100, true))
        // Same owner re-asserts; hidden owner yields; obscured never steals.
        assertTrue(MotionCover.shouldAcceptShow("np", 100, true, "np", 100, true))
        assertTrue(MotionCover.shouldAcceptShow("np", 100, false, "shelf", 40, true))
        assertTrue(
            !MotionCover.shouldAcceptShow("np", 100, true, "album", 60, false),
        )
    }

    @Test
    fun failedSourceRetriesAfterCooldown() {
        assertTrue(MotionCover.retryDue(0L, 1000L))
        assertTrue(!MotionCover.retryDue(1000L, 2000L))
        assertTrue(MotionCover.retryDue(1000L, 6000L))
    }

    // --- v2.8.2 discovery / backdrop fill / track cap ----------------

    @Test
    fun m4vAndFolderArtworkNamesAreCandidates() {
        assertTrue(MotionCover.isMotionCoverCandidate("cover.m4v", 5_000_000L))
        assertTrue(MotionCover.isCoverNamed("folder.mp4"))
        assertTrue(MotionCover.isCoverNamed("animated-artwork.mp4"))
        val chosen = MotionCover.choose(
            listOf(candidate("aaa.mp4"), candidate("folder.m4v")),
        )
        assertEquals("folder.m4v", chosen?.displayName)
    }

    @Test
    fun folderInheritanceIgnoresCase() {
        val byFolder = mapOf("Music/Album" to "content://album/cover.mp4")
        assertEquals(
            "content://album/cover.mp4",
            MotionCover.inheritFolderCover("music/album/disc 1", byFolder),
        )
        assertEquals(
            "content://album/cover.mp4",
            MotionCover.inheritFolderCover("MUSIC/ALBUM", byFolder),
        )
    }

    @Test
    fun tallBackdropFillsScreenSquareStaysFit() {
        // Tall Apple renditions fill the portrait screen.
        assertTrue(MotionCover.backdropShouldFill(1080, 2400, 1080f / 1920f))
        assertTrue(MotionCover.backdropShouldFill(1080, 2400, 1080f / 1440f))
        // Square stays fully visible with blurred extension.
        assertTrue(!MotionCover.backdropShouldFill(1080, 2400, 1f))
        // Landscape video / landscape container never fills.
        assertTrue(!MotionCover.backdropShouldFill(1080, 2400, 16f / 9f))
        assertTrue(!MotionCover.backdropShouldFill(2400, 1080, 0.5625f))
        assertTrue(!MotionCover.backdropShouldFill(1080, 2400, 0f))
    }

    @Test
    fun aspectFillCoversWholeContainerCentered() {
        // 1080x1920 tall on 1080x2400: height matches, width overflows
        // symmetrically (subject centered, sides cropped).
        val tall = MotionCover.aspectFillLayout(1080, 2400, 1080f / 1920f, 0)!!
        assertEquals(1350, tall.visualWidthPx)
        assertEquals(2400, tall.visualHeightPx)
        // 3:4 tall on a wide album header: width covers, height overflows.
        val header = MotionCover.aspectFillLayout(1080, 734, 0.75f, 0)!!
        assertTrue(header.visualWidthPx >= 1080)
        assertTrue(header.visualHeightPx >= 734)
        // Square on album header fills full width.
        val square = MotionCover.aspectFillLayout(1080, 734, 1f, 0)!!
        assertEquals(1080, square.visualWidthPx)
        assertEquals(1080, square.visualHeightPx)
        assertNull(MotionCover.aspectFillLayout(1080, 2400, 0f, 0))
    }

    @Test
    fun trackCapFlooredAndBucketed() {
        // Mini cover rect must not exclude the only 1080 rendition.
        assertEquals(1200 to 1200, MotionCover.trackCapForRect(138, 138))
        assertEquals(1200 to 1200, MotionCover.trackCapForRect(900, 900))
        // Fullscreen tall rect buckets up, stable across small changes.
        assertEquals(1200 to 2400, MotionCover.trackCapForRect(1080, 2400))
        assertEquals(
            MotionCover.trackCapForRect(1080, 2390),
            MotionCover.trackCapForRect(1070, 2400),
        )
    }
}
