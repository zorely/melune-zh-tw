package com.xhd2005.puretone

import androidx.media3.common.HeartRating
import androidx.media3.common.Player
import androidx.media3.common.StarRating
import com.xhd2005.puretone.player.ColorOsLyricsPublisher
import com.xhd2005.puretone.player.DeviceRom
import com.xhd2005.puretone.player.DeviceRomDetector
import com.xhd2005.puretone.player.EchoPlaybackService
import com.xhd2005.puretone.player.ExternalLyricsBridge
import com.xhd2005.puretone.player.FlightEvent
import com.xhd2005.puretone.player.LyricGetterSink
import com.xhd2005.puretone.player.NativeCatalogTrack
import com.xhd2005.puretone.player.NativeLyricLine
import com.xhd2005.puretone.player.NativeLyricWord
import com.xhd2005.puretone.player.NativeTrackResolver
import com.xhd2005.puretone.player.PlaybackFlightRecorder
import com.xhd2005.puretone.player.ProcessExitSummary
import com.xhd2005.puretone.player.SuperLyricV4Bridge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NativePlaybackAndIslandTest {

    @Test
    fun nativeTrackResolver_md5SignaturesMatchKuGouHelperSpec() {
        assertEquals("900150983cd24fb0d6963f7d28e17f72", NativeTrackResolver.md5Hex("abc"))

        val expectedLiteKey = NativeTrackResolver.md5Hex(
            "abcdef0123456789abcdef0123456789185672dd44712f60bb1736df5a377e823116mid123456789",
        )
        assertEquals(
            expectedLiteKey,
            NativeTrackResolver.signKey("abcdef0123456789abcdef0123456789", "mid1234", "56789", "3116", isLite = true),
        )

        val expectedZeroUid = NativeTrackResolver.md5Hex(
            "h123185672dd44712f60bb1736df5a377e823116m990",
        )
        assertEquals(expectedZeroUid, NativeTrackResolver.signKey("h123", "m99", "", "3116", isLite = true))

        val expectedParamsKey = NativeTrackResolver.md5Hex(
            "3116LnT6xpN3khm36zse0QzvmgTZ3waWdRSA116211700000000000",
        )
        assertEquals(expectedParamsKey, NativeTrackResolver.signParamsKey("1700000000000", "3116", "11621", isLite = true))

        val p1 = linkedMapOf("z" to "9", "a" to "1", "m" to "5")
        val p2 = linkedMapOf("a" to "1", "m" to "5", "z" to "9")
        val sig1 = NativeTrackResolver.signatureAndroidParams(p1, """{"ok":1}""", isLite = true)
        val sig2 = NativeTrackResolver.signatureAndroidParams(p2, """{"ok":1}""", isLite = true)
        assertEquals(sig1, sig2)
        val expectedSig = NativeTrackResolver.md5Hex(
            """LnT6xpN3khm36zse0QzvmgTZ3waWdRSAa=1m=5z=9{"ok":1}LnT6xpN3khm36zse0QzvmgTZ3waWdRSA""",
        )
        assertEquals(expectedSig, sig1)
    }

    @Test
    fun nativeTrackResolver_qualityFallbackOrderAndCacheKeyGuard() {
        val track = NativeCatalogTrack(
            id = "kg_1",
            hash = "11111111111111111111111111111111",
            hash320 = "22222222222222222222222222222222",
            hashFlac = "33333333333333333333333333333333",
            hashHigh = "44444444444444444444444444444444",
            title = "晴天",
            artist = "周杰伦",
            durationMs = 269_000L,
        )
        assertEquals(listOf("high", "flac", "320", "128"), NativeTrackResolver.buildQualityFallbackOrder("high", track).map { it.first })
        assertEquals(listOf("flac", "320", "128"), NativeTrackResolver.buildQualityFallbackOrder("flac", track).map { it.first })
        assertEquals(listOf("320", "128"), NativeTrackResolver.buildQualityFallbackOrder("320", track).map { it.first })

        assertNull(NativeTrackResolver.buildNativeCacheKey(track, "320", isTrial = true))
        assertEquals(
            "v2:11111111111111111111111111111111:flac:official",
            NativeTrackResolver.buildNativeCacheKey(track, "flac", isTrial = false),
        )
    }

    @Test
    fun deviceRomDetector_identifiesMajorAndroidOemsAndLegacyChannelsCleaned() {
        assertEquals(DeviceRom.COLOR_OS, DeviceRomDetector.detectDeviceRom("OPPO", "OPPO", "CPH2651_17.0.1.200"))
        assertEquals(DeviceRom.COLOR_OS, DeviceRomDetector.detectDeviceRom("OnePlus", "OnePlus", ""))
        assertEquals(DeviceRom.COLOR_OS, DeviceRomDetector.detectDeviceRom("realme", "realme", ""))
        assertEquals(DeviceRom.ORIGIN_OS, DeviceRomDetector.detectDeviceRom("vivo", "vivo", "OriginOS 6"))
        assertEquals(DeviceRom.ORIGIN_OS, DeviceRomDetector.detectDeviceRom("vivo", "iQOO", ""))
        assertEquals(DeviceRom.HYPER_OS, DeviceRomDetector.detectDeviceRom("Xiaomi", "Redmi", "HyperOS 3"))
        assertEquals(DeviceRom.MAGIC_OS, DeviceRomDetector.detectDeviceRom("HONOR", "HONOR", "MagicOS 9"))
        assertEquals(DeviceRom.FLYME, DeviceRomDetector.detectDeviceRom("Meizu", "meizu", "Flyme 11"))
        assertEquals(DeviceRom.ONE_UI, DeviceRomDetector.detectDeviceRom("samsung", "samsung", ""))
        assertEquals(DeviceRom.HARMONY_EMUI, DeviceRomDetector.detectDeviceRom("HUAWEI", "HUAWEI", ""))
        assertEquals(DeviceRom.AOSP, DeviceRomDetector.detectDeviceRom("Google", "google", "Pixel 10"))

        val legacyChannels = EchoPlaybackService.LEGACY_NOTIFICATION_CHANNELS
        assertTrue(legacyChannels.contains("puretone_media_playback"))
        assertTrue(legacyChannels.contains("melune_live_island_v1"))
        assertTrue(legacyChannels.contains("melune_live_island_v2"))
        assertTrue(legacyChannels.contains("puretone_daily_vip_reminder"))
        assertFalse(legacyChannels.contains(EchoPlaybackService.MEDIA_CHANNEL_ID))
    }

    @Test
    fun mediaSessionStandardSpec_heartRatingAndBinderSafeArtworkSizing() {
        // Explicit HeartRating(true / false) maps directly; unrated HeartRating toggles current state
        assertTrue(EchoPlaybackService.resolveHeartRatingFavorite(HeartRating(true), currentFavorite = false))
        assertFalse(EchoPlaybackService.resolveHeartRatingFavorite(HeartRating(false), currentFavorite = true))
        assertTrue(EchoPlaybackService.resolveHeartRatingFavorite(HeartRating(), currentFavorite = false))
        assertFalse(EchoPlaybackService.resolveHeartRatingFavorite(HeartRating(), currentFavorite = true))
        assertTrue(EchoPlaybackService.resolveHeartRatingFavorite(StarRating(5), currentFavorite = false))

        // Square artwork target size caps at 640x640 while preserving smaller images
        assertEquals(640 to 640, EchoPlaybackService.computeMediaSessionArtworkTargetSize(2000, 1500))
        assertEquals(640 to 640, EchoPlaybackService.computeMediaSessionArtworkTargetSize(1200, 1200))
        assertEquals(480 to 480, EchoPlaybackService.computeMediaSessionArtworkTargetSize(480, 600))
        assertEquals(300 to 300, EchoPlaybackService.computeMediaSessionArtworkTargetSize(300, 300))
    }

    @Test
    fun colorOsLyricsPublisher_formatsValidLrcJsonWithOptionalTranslation() {
        assertNull(ColorOsLyricsPublisher.buildLyricInfoJson("晴天", "周杰伦", "叶惠美", emptyList()))

        val json = ColorOsLyricsPublisher.buildLyricInfoJson(
            title = "Lemon",
            artist = "米津玄師",
            album = "Lemon",
            lines = listOf(
                NativeLyricLine(startMs = 1_250L, text = "夢ならばどれほどよかったでしょう", translation = "如果这是一场梦该有多好"),
                NativeLyricLine(startMs = 65_005L, text = "未だにあなたのことを夢にみる", translation = "至今仍会梦见你的身影"),
            ),
        )
        assertNotNull(json)
        val body = json!!
        assertTrue(body.contains("\"songName\":\"Lemon\""))
        assertTrue(body.contains("\"artist\":\"米津玄師\""))
        assertTrue(body.contains("\"album\":\"Lemon\""))
        assertTrue(body.contains("\"lyricType\":0,\"noLyric\":false"))
        assertTrue(body.contains("[00:01.250]夢ならばどれほどよかったでしょう\\n[01:05.005]未だにあなたのことを夢にみる"))
        assertTrue(body.contains("\"translation\":\"[00:01.250]如果这是一场梦该有多好\\n[01:05.005]至今仍会梦见你的身影\""))

        // Issue #20 regression guard: title mismatch prevents Song 1 lyrics from sticking on Song 2
        assertTrue(ColorOsLyricsPublisher.shouldAttachLyricsToMetadata("晴天", "晴天"))
        assertFalse(ColorOsLyricsPublisher.shouldAttachLyricsToMetadata("如愿", "晴天"))
        assertFalse(ColorOsLyricsPublisher.shouldAttachLyricsToMetadata("如愿", ""))

        val noLyric = ColorOsLyricsPublisher.buildNoLyricInfoJson("如愿", "王菲", "如愿", songId = "42")
        assertTrue(noLyric.contains("\"songName\":\"如愿\""))
        assertTrue(noLyric.contains("\"songId\":\"42\""))
        assertTrue(noLyric.contains("\"noLyric\":true"))
    }

    @Test
    fun playbackService_backgroundReliabilityConstantsAndPurePolicies() {
        assertEquals(45_000L, EchoPlaybackService.BACKGROUND_LOCK_GRACE_MS)
        assertEquals(6_000L, EchoPlaybackService.RECOVERY_FALLBACK_TIMEOUT_MS)
        assertEquals(4 * 60_000L, EchoPlaybackService.URL_STALE_TTL_MS)
        assertEquals(28_000L, EchoPlaybackService.STANDBY_PREPARE_LEAD_MS)
        assertEquals(5_000L, EchoPlaybackService.START_OF_TRACK_FAILURE_MS)

        assertFalse(EchoPlaybackService.isQueuedEntryStale(resolvedAtMs = 0L, nowMs = 500_000L))
        assertFalse(EchoPlaybackService.isQueuedEntryStale(resolvedAtMs = 100_000L, nowMs = 300_000L))
        assertTrue(EchoPlaybackService.isQueuedEntryStale(resolvedAtMs = 100_000L, nowMs = 350_000L))

        assertFalse(EchoPlaybackService.shouldPrepareStandbyNow(durationMs = 240_000L, positionMs = 0L))
        assertFalse(EchoPlaybackService.shouldPrepareStandbyNow(durationMs = 240_000L, positionMs = 180_000L))
        assertTrue(EchoPlaybackService.shouldPrepareStandbyNow(durationMs = 240_000L, positionMs = 215_000L))
        assertFalse(EchoPlaybackService.shouldPrepareStandbyNow(durationMs = 0L, positionMs = 0L))

        assertTrue(EchoPlaybackService.isStartOfTrackFailure(0L))
        assertTrue(EchoPlaybackService.isStartOfTrackFailure(4_999L))
        assertFalse(EchoPlaybackService.isStartOfTrackFailure(5_000L))
        assertFalse(EchoPlaybackService.isStartOfTrackFailure(90_000L))
    }

    @Test
    fun playbackService_backgroundAutoStopFixes_eofGuardDualDeckTickerAndLookahead() {
        // RC-1: STATE_ENDED keeps playWhenReady=true in ExoPlayer — autonomous fallback MUST still run!
        assertTrue(
            EchoPlaybackService.shouldRunEofAutonomousFallback(
                isPlaying = false,
                playWhenReady = true,
                playbackState = Player.STATE_ENDED,
            ),
        )
        assertTrue(
            EchoPlaybackService.shouldRunEofAutonomousFallback(
                isPlaying = false,
                playWhenReady = true,
                playbackState = Player.STATE_IDLE,
            ),
        )
        assertFalse(
            EchoPlaybackService.shouldRunEofAutonomousFallback(
                isPlaying = true,
                playWhenReady = true,
                playbackState = Player.STATE_READY,
            ),
        )
        assertFalse(
            EchoPlaybackService.shouldRunEofAutonomousFallback(
                isPlaying = false,
                playWhenReady = true,
                playbackState = Player.STATE_BUFFERING,
            ),
        )

        // RC-4: Dual-deck crossfade ONLY when foreground + screen-ON; single-deck native gapless when bg/screen-OFF
        assertTrue(EchoPlaybackService.shouldUseDualDeckOverlap("rhythm", isAppInForeground = true, isScreenOn = true))
        assertTrue(EchoPlaybackService.shouldUseDualDeckOverlap("natural", isAppInForeground = true, isScreenOn = true))
        assertTrue(EchoPlaybackService.shouldUseDualDeckOverlap("fade", isAppInForeground = true, isScreenOn = true))
        assertFalse(EchoPlaybackService.shouldUseDualDeckOverlap("gapless", isAppInForeground = true, isScreenOn = true))
        assertFalse(EchoPlaybackService.shouldUseDualDeckOverlap("off", isAppInForeground = true, isScreenOn = true))
        assertFalse(EchoPlaybackService.shouldUseDualDeckOverlap("rhythm", isAppInForeground = false, isScreenOn = true))
        assertFalse(EchoPlaybackService.shouldUseDualDeckOverlap("rhythm", isAppInForeground = true, isScreenOn = false))
        assertFalse(EchoPlaybackService.shouldUseDualDeckOverlap("fade", isAppInForeground = false, isScreenOn = false))

        // RC-5: Adaptive ticker stops completely when inactive (0ms) and backs off when screen-off (1500ms)
        assertEquals(0L, EchoPlaybackService.computeTickerIntervalMs(false, true, true, true))
        assertEquals(160L, EchoPlaybackService.computeTickerIntervalMs(true, true, true, false))
        assertEquals(320L, EchoPlaybackService.computeTickerIntervalMs(true, false, true, true))
        assertEquals(1_500L, EchoPlaybackService.computeTickerIntervalMs(true, false, true, false))
        assertEquals(1_500L, EchoPlaybackService.computeTickerIntervalMs(true, false, false, true))

        // Proactive 35s lookahead prevents STATE_ENDED from ever firing between tracks
        assertFalse(
            EchoPlaybackService.shouldTriggerProactiveNativeLookahead(
                durationMs = 240_000L,
                positionMs = 100_000L,
                queuedCount = 1,
                nextEntryStale = false,
                alreadyTriggeredForSeq = false,
            ),
        )
        assertTrue(
            EchoPlaybackService.shouldTriggerProactiveNativeLookahead(
                durationMs = 240_000L,
                positionMs = 206_000L,
                queuedCount = 1,
                nextEntryStale = false,
                alreadyTriggeredForSeq = false,
            ),
        )
        assertFalse(
            EchoPlaybackService.shouldTriggerProactiveNativeLookahead(
                durationMs = 240_000L,
                positionMs = 220_000L,
                queuedCount = 2,
                nextEntryStale = false,
                alreadyTriggeredForSeq = false,
            ),
        )
        assertTrue(
            EchoPlaybackService.shouldTriggerProactiveNativeLookahead(
                durationMs = 240_000L,
                positionMs = 220_000L,
                queuedCount = 2,
                nextEntryStale = true,
                alreadyTriggeredForSeq = false,
            ),
        )
        assertFalse(
            EchoPlaybackService.shouldTriggerProactiveNativeLookahead(
                durationMs = 240_000L,
                positionMs = 220_000L,
                queuedCount = 1,
                nextEntryStale = true,
                alreadyTriggeredForSeq = true,
            ),
        )

        assertEquals(3_500L, EchoPlaybackService.TRIAL_RECOVERY_FALLBACK_TIMEOUT_MS)
        assertEquals(8, EchoPlaybackService.MAX_CONSECUTIVE_NATIVE_SKIPS)
    }

    @Test
    fun nativeTrackResolver_dfidCacheKeysPrivilegeHashesAndV6Parser() {
        val generated = NativeTrackResolver.ensureDfid("-")
        assertEquals(24, generated.length)
        assertTrue(generated.all { it.isLetterOrDigit() })
        assertEquals("existingDfid123456789012", NativeTrackResolver.ensureDfid("existingDfid123456789012"))

        val track = NativeCatalogTrack(
            id = "kg_42",
            hash = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            title = "夜曲",
            artist = "周杰伦",
            durationMs = 226_000L,
        )
        val keys = NativeTrackResolver.buildCandidateCacheKeys(track, "flac").map { it.second }
        assertTrue(keys.first() == "v2:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:flac:official")
        assertTrue(keys.contains("v2:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:320:official"))
        assertTrue(keys.contains("v2:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:128:kuwo"))

        val privJson = """{"status":1,"data":[{"relate_goods":[{"quality":"320","hash":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"},{"quality":"flac","hash":"CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"},{"quality":"high","hash":"DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"}]}]}"""
        val enriched = NativeTrackResolver.extractPrivilegeHashesFromJson(privJson, track)
        assertEquals("BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", enriched.hash320)
        assertEquals("CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", enriched.hashFlac)
        assertEquals("DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD", enriched.hashHigh)

        val v6Json = """{"status":1,"url":["https://cdn.example.com/song.flac"],"timeLength":226000,"trans_param":{"musicpack_advance":0}}"""
        val parsedFull = NativeTrackResolver.parseV6PrivUrlResponse(v6Json, track, "flac")
        assertNotNull(parsedFull)
        assertEquals("https://cdn.example.com/song.flac", parsedFull!!.url)
        assertFalse(parsedFull.isTrial)

        val v6TrialJson = """{"status":1,"url":["https://cdn.example.com/trial.mp3"],"timeLength":60000}"""
        val parsedTrial = NativeTrackResolver.parseV6PrivUrlResponse(v6TrialJson, track, "128")
        assertNotNull(parsedTrial)
        assertTrue(parsedTrial!!.isTrial)
    }

    @Test
    fun playbackFlightRecorder_boundedRingBufferSerializationAndExitDescriptions() {
        val ring = ArrayDeque<FlightEvent>()
        for (i in 1..55) {
            PlaybackFlightRecorder.appendBounded(ring, FlightEvent(1000L * i, "TAG_$i", "detail\t$i\nline"), maxSize = 40)
        }
        assertEquals(40, ring.size)
        assertEquals("TAG_16", ring.first().tag)
        assertEquals("TAG_55", ring.last().tag)

        val raw = PlaybackFlightRecorder.serializeEvents(ring)
        val restored = PlaybackFlightRecorder.deserializeEvents(raw, maxSize = 40)
        assertEquals(40, restored.size)
        assertEquals("TAG_16", restored.first().tag)
        assertEquals("TAG_55", restored.last().tag)
        assertFalse(restored.last().detail.contains('\t'))
        assertFalse(restored.last().detail.contains('\n'))

        assertTrue(PlaybackFlightRecorder.describeExitReason(3).contains("LMK"))
        assertTrue(PlaybackFlightRecorder.describeExitReason(9).contains("EXCESSIVE_RESOURCE"))
        assertTrue(PlaybackFlightRecorder.describeExitReason(14).contains("OS_FREEZER"))

        val report = PlaybackFlightRecorder.formatDiagnosticsReport(
            events = listOf(FlightEvent(1700000000000L, "EOF_AUTO", "triggering native advance")),
            processExits = listOf(ProcessExitSummary(1700000001000L, 9, PlaybackFlightRecorder.describeExitReason(9), "bg drain", 400)),
        )
        assertTrue(report.contains("系統程序歷史退出記錄"))
        assertTrue(report.contains("EXCESSIVE_RESOURCE"))
        assertTrue(report.contains("EOF_AUTO: triggering native advance"))
    }

    @Test
    fun superLyricV4Bridge_normalizesDirtyTimelineWordsOffsetAndRejectsBlankTracks() {
        assertNull(SuperLyricV4Bridge.buildDocument("", "晴天", "周杰伦", "", 200_000L, listOf(NativeLyricLine(0L, "故事的小黄花"))))
        assertNull(SuperLyricV4Bridge.buildDocument("id_1", "   ", "周杰伦", "", 200_000L, listOf(NativeLyricLine(0L, "故事的小黄花"))))
        assertNull(SuperLyricV4Bridge.buildDocument("id_1", "晴天", "周杰伦", "", 200_000L, emptyList()))

        val doc = SuperLyricV4Bridge.buildDocument(
            songId = "kg_42",
            title = "梦的点滴",
            artist = "松たか子",
            album = "いつかの桜",
            durationMs = 280_000L,
            offsetMs = 500L,
            lines = listOf(
                // Intentionally unsorted + inverted endMs + blank line + KRC word timing
                NativeLyricLine(
                    startMs = 5_000L,
                    endMs = 0L,
                    text = "愛される度に 私になってゆくの",
                    translation = "每当被爱之时 我便愈发成为自己",
                    phonetic = "aisareru tabi ni",
                    words = listOf(
                        NativeLyricWord(startMs = 6_000L, endMs = 6_800L, text = "私に"),
                        NativeLyricWord(startMs = 5_000L, endMs = 5_900L, text = "愛される度に"),
                    ),
                ),
                NativeLyricLine(startMs = 300L, endMs = 200L, text = "前奏开始"),
                NativeLyricLine(startMs = 9_000L, endMs = 12_000L, text = "   "),
            ),
        )
        assertNotNull(doc)
        val lyric = doc!!
        assertEquals("kg_42", lyric.id)
        assertEquals("梦的点滴", lyric.title)
        assertEquals(2, lyric.lineCount)

        // Line 0: sorted first, negative offset clamped to 0, end inferred from next line start (4500ms)
        val first = lyric.lines[0]
        assertEquals("前奏开始", first.text)
        assertEquals(0L, first.start)
        assertEquals(4_500L, first.end)

        // Line 1: offset applied (-500ms), words sorted ascending, translation + phonetic preserved
        val second = lyric.lines[1]
        assertEquals(4_500L, second.start)
        assertEquals(280_000L, second.end)
        assertEquals("每当被爱之时 我便愈发成为自己", second.translation)
        assertEquals("aisareru tabi ni", second.phonetic)
        assertEquals(2, second.words?.size)
        assertEquals("愛される度に", second.words!![0].text)
        assertEquals(4_500L, second.words!![0].start)
        assertEquals(5_400L, second.words!![0].end)
        assertEquals("私に", second.words!![1].text)
    }

    @Test
    fun externalLyricsBridge_lyricGetterDedupesClearsOnPauseAndRestoresOnResume() {
        val events = mutableListOf<String>()
        var getterEnabled = true
        val fakeSink = object : LyricGetterSink {
            override fun isEnabled(): Boolean = getterEnabled
            override fun sendLyric(lyric: String, packageName: String, delayMs: Int) {
                events.add("SEND:$packageName:$delayMs:$lyric")
            }
            override fun clearLyric() {
                events.add("CLEAR")
            }
        }
        val bridge = ExternalLyricsBridge(
            packageName = "com.xhd2005.puretone",
            lyricGetterSink = fakeSink,
            enableSuperLyric = false,
        )

        assertTrue(bridge.isLyricGetterActive())
        bridge.onActiveLyricLineChanged("如果说 你曾苦过我的甜", 4200L, isPlaying = true)
        // Duplicate same line should be deduplicated
        bridge.onActiveLyricLineChanged("如果说 你曾苦过我的甜", 4200L, isPlaying = true)
        // Pause clears immediately
        bridge.onPlaybackStateChanged(isPlaying = false)
        // Resume restores the cached active line immediately
        bridge.onPlaybackStateChanged(isPlaying = true)
        // Track switch clears immediately
        bridge.onTrackChanged()

        assertEquals(
            listOf(
                "SEND:com.xhd2005.puretone:4200:如果说 你曾苦过我的甜",
                "CLEAR",
                "SEND:com.xhd2005.puretone:4200:如果说 你曾苦过我的甜",
                "CLEAR",
            ),
            events,
        )

        // When module is disabled, bridge is a complete zero-work no-op
        events.clear()
        getterEnabled = false
        assertFalse(bridge.isLyricGetterActive())
        bridge.onActiveLyricLineChanged("不会推送", 3000L, isPlaying = true)
        assertTrue(events.isEmpty())

        // Active line duration helper uses explicit endMs or falls back to next line delta
        val durLines = listOf(
            NativeLyricLine(startMs = 1_000L, endMs = 4_500L, text = "L1"),
            NativeLyricLine(startMs = 5_000L, endMs = 0L, text = "L2"),
            NativeLyricLine(startMs = 9_200L, endMs = 0L, text = "L3"),
        )
        assertEquals(3_500L, ExternalLyricsBridge.resolveActiveLineDurationMs(durLines, positionMs = 2_000L))
        assertEquals(4_200L, ExternalLyricsBridge.resolveActiveLineDurationMs(durLines, positionMs = 6_000L))
    }

    @Test
    fun playbackErrorPolicy_networkAndLocalNeverAutoSkip() {
        // Classification mirrors the JS policy.
        assertEquals("network", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT", "timeout", false))
        assertEquals("network", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_IO_BAD_HTTP_STATUS", "HTTP 503", false))
        assertEquals("network", EchoPlaybackService.classifyPlaybackErrorClass("PREMATURE_EOF", "音訊流傳輸中斷", false))
        assertEquals("expired_link", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_IO_BAD_HTTP_STATUS", "HTTP 403", false))
        assertEquals("unplayable", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_IO_BAD_HTTP_STATUS", "HTTP 404", false))
        assertEquals("decode_unsupported", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_DECODING_FORMAT_UNSUPPORTED", "codec", false))
        assertEquals("local", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_IO_FILE_NOT_FOUND", "HTTP 404", true))
        assertEquals("unknown", EchoPlaybackService.classifyPlaybackErrorClass("ERROR_CODE_UNSPECIFIED", "???", false))

        // Auto-skip only for confirmed-unplayable/expired at start with setting on.
        assertTrue(EchoPlaybackService.shouldNativeAutoSkip("unplayable", true, true, 0))
        assertTrue(EchoPlaybackService.shouldNativeAutoSkip("expired_link", true, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("unplayable", true, false, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("unplayable", false, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("network", true, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("local", true, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("unknown", true, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("decode_unsupported", true, true, 0))
        assertFalse(EchoPlaybackService.shouldNativeAutoSkip("unplayable", true, true, 99))

        // Backoff sequence 1/2/4/8/15s capped.
        assertEquals(1_000L, EchoPlaybackService.nativeNetworkBackoffMs(1))
        assertEquals(2_000L, EchoPlaybackService.nativeNetworkBackoffMs(2))
        assertEquals(4_000L, EchoPlaybackService.nativeNetworkBackoffMs(3))
        assertEquals(8_000L, EchoPlaybackService.nativeNetworkBackoffMs(4))
        assertEquals(15_000L, EchoPlaybackService.nativeNetworkBackoffMs(5))
        assertEquals(15_000L, EchoPlaybackService.nativeNetworkBackoffMs(99))

        // Local URI forms beyond content/file (plugin bare paths, bridges).
        assertTrue(EchoPlaybackService.isLocalAudioUri("asset://local/a.mp3"))
        assertTrue(EchoPlaybackService.isLocalAudioUri("/storage/emulated/0/Music/a.mp3"))
        assertTrue(EchoPlaybackService.isLocalAudioUri("https://localhost/_capacitor_file_/storage/a.mp3"))
        assertFalse(EchoPlaybackService.isLocalAudioUri("https://cdn.example.com/a.mp3"))
    }
}
