// What the Android port does on its own, beside ModelTests (the iPhone app's tests): JSON read through org.json and
// written back for the disk copy, the cuts and roundings Swift makes, no token in any toString, the request's address,
// the credentials kept for their host only, and the Store's disk copy (open on it, keep the pick, forget it on sign-out).
// No test touches the network: the scope the Session and the Store launch in is a TestScope that is never run.

package dev.genclass.app

import dev.genclass.app.core.Account
import dev.genclass.app.core.ApiClient
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Credentials
import dev.genclass.app.core.DeviceAnswer
import dev.genclass.app.core.DiskCache
import dev.genclass.app.core.Format
import dev.genclass.app.core.Json
import dev.genclass.app.core.MemorySecureStore
import dev.genclass.app.core.Session
import dev.genclass.app.core.StatsRange
import dev.genclass.app.core.Store
import kotlinx.coroutines.test.TestScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI
import java.nio.file.Files
import java.time.Instant
import java.util.Locale

private val host = URI("https://genclass.dev")
private val client = ApiClient(host, null)
private val token = "gcs_" + "a1B2".repeat(8)

private fun sample(): Json = Json.parse(checkNotNull(CoreTests::class.java.getResource("/sample-7d.json")).readText())

private fun credentials(account: String) = Credentials(host, token, Account(Json.obj("id" to account, "email" to "dev@example.com")))

class CoreTests {
    @Test fun readsOnlyJson() {
        assertEquals(Json.Null, Json.parse("not json"))
        assertEquals(Json.Null, Json.parse("{\"a\":1} and more"))
        assertEquals(Json.Null, Json.parse(""))
        assertEquals(Json.Null, Json.parse("  \n"))
        assertEquals(Json.Str("x"), Json.parse("\"x\""))
        assertEquals(Json.Arr(listOf(Json.Num(1.0), Json.Num(2.5), Json.Bool(true), Json.Null)), Json.parse(" [1, 2.5, true, null] "))
        assertEquals(1.0, Json.parse("﻿{\"a\":1}")["a"].number)
        // nested past any stack: no answer, never a crash
        assertEquals(Json.Null, Json.parse("[".repeat(200_000)))
        // a key or an index that is not there, on any value
        assertEquals(Json.Null, Json.parse("[1]")["a"][3])
    }

    @Test fun countsAndCutsAsSwiftDoes() {
        assertEquals(3, Json.Num(2.5).count)
        assertEquals(2, Json.Num(2.4).count)
        assertEquals(0, Json.Num(-3.0).count)
        // Swift's JSON.most is 10^15; here 10^9, so two counts at the cap still add up inside an Int
        assertEquals(Json.MOST, Json.Num(1e300).count)
        // not finite is no count, as Swift's JSON.whole (JSON cannot carry one; a Json built in code can)
        assertEquals(0, Json.Num(Double.POSITIVE_INFINITY).count)
        assertEquals(0, Json.Num(Double.NaN).count)
        assertEquals(Json.MOST, Json.Num(3e9).count)
        assertEquals(999_999_999, Json.Num(999_999_999.0).count)
        assertEquals(0, Json.Str("5").count)
        assertEquals(0, Json.Bool(true).count)
        assertNull(Json.Null.countOrNil)
        assertEquals(0, Json.Num(-1.0).countOrNil)
        assertTrue(Json.Bool(true).flag)
        assertFalse(Json.Num(1.0).flag)
        // a cut keeps a character whole: an emoji with its skin tone is one
        assertEquals("a👍🏽", Json.Str("a👍🏽b").text(2))
        assertNull(Json.Str("").text())
    }

    @Test fun writesBackWhatItRead() {
        val j = sample()
        assertEquals(j, Json.parse(j.encode()))
        val s = AppStats(j, client)
        assertEquals(AppStats(s.source, client), AppStats(Json.parse(s.source.encode()), client))
        assertEquals("{\"a\":\"line\\none \\\"two\\\"\",\"b\":[1,2.5,null,false]}", Json.obj("a" to "line\none \"two\"", "b" to listOf(1, 2.5, null, false)).encode())
    }

    @Test fun formatsAsTheIPhoneDoes() {
        val was = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            assertEquals("1,234", Format.number(1234))
            assertEquals("9,999", Format.short(9999))
            assertEquals("10K", Format.short(10_000))
            assertEquals("12.3K", Format.short(12_345))
            assertEquals("120K", Format.short(120_000))
            assertEquals("2.15B", Format.short(Int.MAX_VALUE))
            // %.1f rounds the exact value, a tie to even: 1.25 is 1.2, 1.35 (a little over in binary) is 1.4
            assertEquals("1.2 s", Format.paint(1250))
            assertEquals("1.4 s", Format.paint(1350))
            assertEquals("240 ms", Format.paint(240))
            val now = Instant.parse("2026-12-05T12:00:00Z")
            assertEquals("just now", Format.ago(now.minusSeconds(30), now))
            assertEquals("2 min ago", Format.ago(now.minusSeconds(150), now))
            assertEquals("1 hour ago", Format.ago(now.minusSeconds(3600), now))
            assertEquals("2 days ago", Format.ago(now.minusSeconds(2 * 86_400 + 5), now))
            assertEquals("never", Format.ago(null, now))
            assertEquals("1 min ago", Format.ago(now.minusSeconds(45), now))
            assertEquals("59 min ago", Format.ago(now.minusSeconds(3599), now))
            assertEquals("23 hours ago", Format.ago(now.minusSeconds(86_399), now))
            assertEquals("1 day ago", Format.ago(now.minusSeconds(86_400), now))
            // a moment ahead of the phone's clock (a clock a little behind the server's) is "just now"
            assertEquals("just now", Format.ago(now.plusSeconds(3600), now))
            // past 68 years the seconds no longer fit an Int: still days, never wrapped to "just now"
            assertEquals("36,525 days ago", Format.ago(now.minusSeconds(36_525L * 86_400), now))
            // a far year (an Instant toEpochMilli cannot hold) is no crash
            assertEquals("just now", Format.ago(Instant.MAX, now))
            assertTrue(Format.ago(Instant.MIN, now).endsWith(" days ago"))
            assertEquals("1 h 4 min", Format.length(3_840_000))
            assertEquals("same as the 24 hours before", Format.change(5, 5, StatsRange.Day))
            assertEquals("none in the previous 30 days", Format.change(5, 0, StatsRange.Month))
        } finally {
            Locale.setDefault(was)
        }
    }

    @Test fun theTokenIsInNoToStringAndGoesOnlyToItsHost() {
        val c = credentials("acc1")
        assertFalse(c.toString().contains(token))
        assertFalse(c.toString().contains("dev@example.com"))
        assertFalse(ApiClient(host, token).toString().contains(token))
        assertFalse(DeviceAnswer.Approved(token, c.account).toString().contains(token))
        assertEquals(c, Credentials.from(Json.parse(c.toJson().encode())))
        assertEquals(
            "https://genclass.dev/api/cli/app?id=a%20b%2Bc&range=7d",
            client.endpoint("/api/cli/app", listOf("id" to "a b+c", "range" to "7d")).toString(),
        )
        assertTrue(client.isOnHost(URI("https://genclass.dev/login/device?code=ABCD-EFGH")))
        assertFalse(client.isOnHost(URI("https://genclass.dev.evil.example/login/device")))
    }

    @Test fun credentialsAreUsedOnlyForTheHostTheyWereMadeFor() {
        val dir = Files.createTempDirectory("genclass-test").toFile()
        val kept = MemorySecureStore(credentials("acc1").toJson().encode())
        val here = Session(null, host, kept, DiskCache(dir), TestScope())
        assertEquals(Session.State.SignedIn(credentials("acc1")), here.state)
        assertEquals("genclass.dev", here.siteName)
        assertEquals(token, here.api.token)
        val local = Session(null, URI("http://localhost:8798"), kept, DiskCache(dir), TestScope())
        assertEquals(Session.State.SignedOut, local.state)
        assertEquals("localhost:8798", local.siteName)
        assertNull(local.api.token)
        assertNull(Session.validHost("ftp://example.com"))
        assertNull(Session.validHost("not a url"))
        assertEquals("http://10.0.2.2:8798", Session.validHost("http://10.0.2.2:8798").toString())
        // the sample needs no account and leaves no session
        local.useSample()
        assertTrue(local.isSample)
        local.leaveSample()
        assertEquals(Session.State.SignedOut, local.state)
        dir.deleteRecursively()
    }

    @Test fun theStoreOpensOnItsAccountsDiskCopyAndForgetsItOnSignOut() {
        val dir = Files.createTempDirectory("genclass-test").toFile()
        val cache = DiskCache(dir)
        val scope = TestScope()
        cache.write(
            "apps",
            Json.obj(
                "account" to "acc1",
                "apps" to listOf(Json.obj("id" to "p1", "name" to "Shop"), Json.obj("id" to "p2", "name" to "Blog")),
                "main" to "p1", "picked" to "p2", "at" to "2026-12-04T10:00:00Z",
            ),
        )
        cache.write("stats-p2-7d", AppStats(sample(), client).source)
        val session = Session(null, host, MemorySecureStore(credentials("acc1").toJson().encode()), cache, scope)
        val store = Store(session, scope)
        assertEquals(listOf("p1", "p2"), store.apps.map { it.id })
        assertEquals("p2", store.currentApp?.id)
        assertEquals("p1", store.mainApp?.id)
        assertEquals(Instant.parse("2026-12-04T10:00:00Z"), store.lastRefresh)
        assertEquals(1793, store.stats("p2", StatsRange.Week)?.pageLoads)
        assertNull(store.stats("p1", StatsRange.Week))
        assertNull(store.liveNow)

        // the pick is kept; the disk copy written back opens the same
        store.select("p1")
        store.select("not-an-app")
        assertEquals("p1", store.currentApp?.id)
        store.persist()
        val again = Store(session, scope)
        assertEquals("p1", again.currentApp?.id)
        assertEquals(store.stats.toMap(), again.stats.toMap())
        assertEquals(store.lastRefresh, again.lastRefresh)

        // another account never opens on it
        val other = Session(null, host, MemorySecureStore(credentials("acc2").toJson().encode()), cache, scope)
        assertTrue(Store(other, scope).apps.isEmpty())

        // reset forgets what is on screen; signing out deletes the disk copy and the session
        again.reset()
        assertTrue(again.apps.isEmpty())
        assertTrue(again.stats.isEmpty())
        assertNull(again.currentApp)
        session.signOut()
        assertEquals(Session.State.SignedOut, session.state)
        assertNull(cache.read("apps"))
        assertNull(cache.read("stats-p2-7d"))
        dir.deleteRecursively()
    }
}
