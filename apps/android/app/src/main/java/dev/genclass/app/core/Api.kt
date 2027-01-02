// The app's calls to genclass.dev: the device sign-in (RFC 8628) and the routes the `genclass` command reads
// (telemetry-worker/src/auth.ts and src/cli.ts). The app is a client of that API and nothing more: it holds no rule
// about plans or limits of its own, it shows what the server answers. The port of apps/ios/GenClass/Core/API.swift.
//
// Invariants:
// - Every call goes to the one host this client was made for, with that host's session as a bearer token. A redirect
//   is never followed (instanceFollowRedirects = false): its 3xx answer is an error, so the token never follows one to
//   another host.
// - No cookies (the app never installs a CookieHandler), no HTTP cache (useCaches = false, no HttpResponseCache), no
//   credentials storage of its own.
// - A link the server sends (a dashboard, a plan page) is kept only when it is on this host.
// - The network runs on Dispatchers.IO; every function here may be called from the main thread.
// - A request its caller cancelled ends in a CancellationException, never an ApiError of kind `Network`: nobody stores
//   or shows it (`ApiError.of` gives null for it). Cancelling the caller closes the connection at once.
// - A 404 from a route that reads one app or one visit (cli.ts app, ask, watch; watch.ts storyAnswer) is `Gone`: the
//   server knows the route and the thing is not in the account any more. `Missing` is kept for a route this server
//   does not have (a 404 from a route without a resource, or one whose body is not the collector's JSON).
// - A plan's lock is `Locked` as the server sends it (auth.ts lockedJson, cli.ts needs_pro and ask, watch.ts): its
//   sentence without the address (`line`), the address on this host (`upgradeURL`), the plan, price and free days when
//   sent, and `appPastPlan` for an app past the apps its account's plan covers (402 with `needs_plan`).
// - Nothing here logs; the token is in no toString.

package dev.genclass.app.core

import dev.genclass.app.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.time.Instant

/**
 * Why a call did not give an answer. An Exception, so a call throws it; `ApiError.of` turns anything a call threw into
 * the error to store or show.
 */
data class ApiError(
    val kind: Kind,
    val status: Int,
    override val message: String,
    val upgradeURL: URI? = null,
    val plan: String? = null,
    /** the free days the plan that has this starts with, when the server says (lockedJson, watch.ts, ask) */
    val trialDays: Int? = null,
    /**
     * The app itself is past the apps its account's plan covers (auth.ts lockedJson: 402 with `needs_plan`, "Free
     * covers one app, your oldest, and this one is past it"): every part of it is locked, not only the one asked for,
     * and `upgradeURL` is the app's own plan page. Trying again cannot help.
     */
    val appPastPlan: Boolean = false,
    /** the plan's price in the server's words ("US$25 a month"), when it sent one (ask's lock, needs_pro) */
    val price: String? = null,
) : Exception(message) {
    enum class Kind {
        /** no answer: offline, a timeout */
        Network,

        /** the session is gone (signed out, revoked, expired) */
        SignedOut,

        /** this sign-in is from before the server offered this; one more sign-in is needed */
        Reauth,

        /** the app's plan leaves this part out, or the app is past the apps its plan covers (402, `locked`, `needs_pro`) */
        Locked,
        RateLimited,

        /** this server has no such route */
        Missing,

        /** the app or the visit asked for is not in the account any more (deleted, moved, a seat that ended, a recording past its days) */
        Gone,

        /** the caller stopped waiting (the screen went away): never stored, never shown */
        Cancelled,
        Server,
    }

    /** One line a person can read. Empty for `Cancelled`, which is never shown. */
    val line: String
        get() = when (kind) {
            Kind.Network -> "No connection to GenClass. Check your network and pull to refresh."
            Kind.SignedOut -> "You are signed out. Sign in again to continue."
            Kind.Reauth -> "This sign-in is from before the app could show this. Sign out and sign in once more."
            Kind.Locked -> if (message.isEmpty()) "Your plan does not include this." else plainWords(message)
            Kind.RateLimited -> "Too many requests right now. Try again in a minute."
            Kind.Missing -> "This GenClass server does not offer this yet."
            Kind.Gone -> "This app or visit is no longer in your account."
            Kind.Cancelled -> ""
            Kind.Server -> if (message.isEmpty()) "GenClass answered with an error ($status)." else message
        }

    /** Trying again can give another answer (offline, a server error, too many requests); the rest stay as they are. */
    val isFinal: Boolean
        get() = when (kind) {
            Kind.Network, Kind.RateLimited, Kind.Server, Kind.Cancelled -> false
            Kind.SignedOut, Kind.Reauth, Kind.Locked, Kind.Missing, Kind.Gone -> true
        }

    companion object {
        /**
         * The error to store or show for anything a call threw, or null when the call was cancelled (the screen that
         * asked went away): an ApiError as it is, a CancellationException as nothing, an IOException as no connection,
         * anything else as a server error. Every place that catches an error goes through this.
         */
        fun of(error: Throwable): ApiError? = when (error) {
            is ApiError -> if (error.kind == Kind.Cancelled) null else error
            is CancellationException -> null
            is IOException -> ApiError(Kind.Network, 0, "")
            else -> ApiError(Kind.Server, 0, "")
        }

        /**
         * A plan message from the server as a line on a phone: without the address it ends on (the button opens that),
         * starting with a capital and ending with a full stop. "the genclass command comes with Solo Dev, 7 days free:
         * https://..." is "The genclass command comes with Solo Dev, 7 days free."
         */
        fun plainWords(s: String): String {
            var t = s
            for (cut in listOf("; see ", "; start it at ", ": http", " at http", " http")) {
                val i = t.indexOf(cut)
                if (i >= 0) t = t.substring(0, i)
            }
            t = t.trim { it.isWhitespace() || it == ';' || it == ':' || it == ',' }
            if (t.isEmpty()) return "Your plan does not include this."
            t = t.replaceFirstChar { it.uppercase() }
            return if (t.endsWith(".") || t.endsWith("?") || t.endsWith("!")) t else "$t."
        }
    }
}

/** An answer to a request, whatever its status. `status` 0: no answer at all; `cancelled`: its caller stopped waiting. */
data class ApiAnswer(val status: Int, val json: Json, val cancelled: Boolean = false) {
    val ok: Boolean get() = status in 200..299
}

/** The device sign-in's code (RFC 8628 3.2). Its toString names no code, so a log line holds nothing to sign in with. */
data class DeviceCode(
    val deviceCode: String,
    val userCode: String,
    val verification: URI,
    /** seconds between polls */
    val interval: Double,
    val expires: Instant,
) {
    override fun toString(): String = "DeviceCode(expires=$expires)"
}

/** What one poll of the device sign-in answered (RFC 8628 3.5). */
sealed interface DeviceAnswer {
    data class Approved(val token: String, val account: Account) : DeviceAnswer {
        override fun toString(): String = "Approved"
    }

    data object Pending : DeviceAnswer

    /** wait longer between polls: the server's interval in seconds, 0 when it named none */
    data class SlowDown(val seconds: Double) : DeviceAnswer
    data object Denied : DeviceAnswer
    data object Expired : DeviceAnswer
    data class Failed(val message: String) : DeviceAnswer
}

/** A client of one host, with that host's session (`token`) or none. */
class ApiClient(val host: URI, val token: String?) {
    companion object {
        val production: URI = URI("https://genclass.dev")
        val userAgent: String = "GenClass-Android/${BuildConfig.VERSION_NAME}"

        /** What the approval page shows for this app. */
        val clientName: String = "GenClass for Android ${BuildConfig.VERSION_NAME}"

        /**
         * The routes that read one thing of the account: an app (cli.ts app, ask, watch: readableProject) or a visit
         * (watch.ts storyAnswer). Their 404 `{"error":"not found"}` means the thing is gone, not the route.
         */
        val resourceRoutes: Set<String> = setOf("/api/cli/app", "/api/cli/ask", "/api/cli/watch", "/api/cli/watch/story", "/api/cli/watch/heat")

        /** An answer longer than this is not read (it is no answer): no screen needs more, and none can run the phone out of memory. */
        private const val MAX_ANSWER_BYTES = 16 * 1024 * 1024

        private val USER_CODE = Regex("^[A-Z0-9]{4}-[A-Z0-9]{4}$")
        private val SESSION_TOKEN = Regex("^gcs_[A-Za-z0-9_-]{16,200}$")

        /** Where requests run and a cancelled caller's connection is closed. A supervisor: one failure stops nothing else. */
        private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    /** Names the host only, never the token. */
    override fun toString(): String = "ApiClient($host)"

    // ------------------------------------------------------------------------------------------------ requests

    /**
     * One JSON request. Never throws but a CancellationException when its caller is cancelled: `status` 0 is a network
     * failure. `timeoutSeconds` bounds the connection and each wait for bytes, as a URLRequest's timeout does.
     */
    suspend fun raw(
        method: String,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: Json? = null,
        timeoutSeconds: Int = 15,
        auth: Boolean = true,
    ): ApiAnswer {
        val url = endpoint(path, query) ?: return ApiAnswer(0, Json.Null)
        val payload = body?.encode()?.toByteArray(Charsets.UTF_8)
        val conn = try {
            url.openConnection() as HttpURLConnection
        } catch (e: Exception) {
            return ApiAnswer(0, Json.Null)
        }
        // not a child of the caller, so a caller that stops waiting is free at once, whatever the socket is doing
        val work = io.async { exchange(conn, method, payload, timeoutSeconds * 1000, auth) }
        return try {
            work.await()
        } catch (e: CancellationException) {
            // the caller stopped waiting: close the connection so the blocked read ends now (off the main thread,
            // since closing a TLS connection writes)
            work.cancel()
            io.launch {
                try {
                    conn.disconnect()
                } catch (x: Exception) {
                    // already closed
                }
            }
            throw e
        }
    }

    /** The blocking part of `raw`, on an IO thread. */
    private fun exchange(conn: HttpURLConnection, method: String, payload: ByteArray?, timeoutMs: Int, auth: Boolean): ApiAnswer {
        try {
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.requestMethod = method
            conn.setRequestProperty("accept", "application/json")
            conn.setRequestProperty("user-agent", userAgent)
            if (auth && token != null) conn.setRequestProperty("authorization", "Bearer $token")
            if (payload != null) {
                conn.doOutput = true
                conn.setRequestProperty("content-type", "application/json")
                conn.setFixedLengthStreamingMode(payload.size)
                conn.outputStream.use { it.write(payload) }
            }
            val status = conn.responseCode
            if (status < 0) return closed(conn)
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            if (stream == null) {
                // no body to read: nothing keeps the connection for another request
                disconnect(conn)
                return ApiAnswer(status, Json.Null)
            }
            val bytes = stream.use { read(it) } ?: return closed(conn)
            return ApiAnswer(status, Json.parse(bytes))
        } catch (e: Exception) {
            // offline, a timeout, a refused plain-HTTP host, a closed connection: no answer
            return closed(conn)
        }
    }

    /** No answer, and the connection closed (a socket left half read is never kept for the next request). */
    private fun closed(conn: HttpURLConnection): ApiAnswer {
        disconnect(conn)
        return ApiAnswer(0, Json.Null)
    }

    private fun disconnect(conn: HttpURLConnection) {
        try {
            conn.disconnect()
        } catch (e: Exception) {
            // already closed
        }
    }

    /** All of a body, or null when it is longer than MAX_ANSWER_BYTES. */
    private fun read(input: InputStream): ByteArray? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            if (out.size() + n > MAX_ANSWER_BYTES) return null
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }

    /** This host with `path` and the query, or null when they do not make a URL. */
    internal fun endpoint(path: String, query: List<Pair<String, String>>): URL? = try {
        val authority = host.rawAuthority
        if (authority == null || host.scheme == null) {
            null
        } else {
            val q = query.joinToString("&") { encode(it.first) + "=" + encode(it.second) }
            URL(host.scheme + "://" + authority + path + (if (q.isEmpty()) "" else "?$q"))
        }
    } catch (e: Exception) {
        null
    }

    private fun encode(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** A request whose answer must be a success; anything else is an ApiError that says why. */
    suspend fun call(
        method: String,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: Json? = null,
        timeoutSeconds: Int = 15,
        auth: Boolean = true,
    ): Json {
        val r = raw(method, path, query, body, timeoutSeconds, auth)
        if (r.ok) return r.json
        throw failure(r, path)
    }

    /** Why a request did not succeed, from its status and the collector's JSON (`error`, `reauth`, `locked`, ...). */
    fun failure(r: ApiAnswer, path: String): ApiError {
        if (r.cancelled) return ApiError(ApiError.Kind.Cancelled, 0, "")
        val said = r.json["error"].text(300) ?: ""
        val upgrade = link(r.json["upgrade_url"])
        when (r.status) {
            0 -> return ApiError(ApiError.Kind.Network, 0, "")
            401 -> return ApiError(ApiError.Kind.SignedOut, 401, "")
            429 -> return ApiError(ApiError.Kind.RateLimited, 429, "")
        }
        if (r.json["reauth"].flag) return ApiError(ApiError.Kind.Reauth, r.status, said)
        // 402 is always the plan's: lockedJson (an app past the apps its plan covers, a plan without the dashboard), the
        // command's needs_pro, watch.ts's Live Watch (auth.ts 2471, cli.ts 559, watch.ts 581)
        if (r.status == 402 || r.json["locked"].flag || r.json["needs_pro"].flag || upgrade != null) {
            val days = r.json["trial_days"].count
            return ApiError(
                ApiError.Kind.Locked, r.status, said,
                upgradeURL = upgrade ?: link(r.json["checkout_url"]),
                plan = r.json["plan"].text(40),
                trialDays = if (days > 0) days else null,
                appPastPlan = r.status == 402 && r.json["needs_plan"].flag,
                price = r.json["price"].text(60),
            )
        }
        if (r.status == 404) {
            // the collector's own JSON for a resource it looked for and did not find (cli.ts 253, 496; watch.ts 606)
            if (path in resourceRoutes && said == "not found") return ApiError(ApiError.Kind.Gone, 404, "")
            if (said.isEmpty() || said == "not found") return ApiError(ApiError.Kind.Missing, 404, "")
        }
        return ApiError(ApiError.Kind.Server, r.status, said)
    }

    /** A link the server sent, kept only when it is on this client's own host (same scheme, host and port). */
    fun link(v: Json): URI? {
        val s = v.string ?: return null
        val u = try {
            URI(s)
        } catch (e: Exception) {
            return null
        }
        val scheme = u.scheme ?: return null
        val name = u.host ?: return null
        if (scheme != host.scheme || name != host.host || u.port != host.port) return null
        return u
    }

    /** Whether `u` is on this client's host: the only pages the app opens with a session's sign-in. */
    fun isOnHost(u: URI): Boolean = u.scheme != null && u.scheme == host.scheme && u.host != null && u.host == host.host && u.port == host.port

    // ------------------------------------------------------------------------------------------------- sign-in

    suspend fun deviceCode(): DeviceCode = withContext(Dispatchers.IO) {
        val j = call("POST", "/api/device/code", body = Json.obj("client_name" to clientName), auth = false)
        val device = j["device_code"].string?.takeIf { it.isNotEmpty() }
        val user = j["user_code"].string?.takeIf { USER_CODE.matches(it) }
        val page = link(j["verification_uri"])
        if (device == null || user == null || page == null) throw ApiError(ApiError.Kind.Server, 200, "The server's answer had no sign-in code.")
        val whole = link(j["verification_uri_complete"]) ?: try {
            URI(page.scheme, page.rawAuthority, page.path, "code=$user", null)
        } catch (e: Exception) {
            page
        }
        val life = j["expires_in"].number ?: 600.0
        DeviceCode(device, user, whole, maxOf(1.0, j["interval"].number ?: 5.0), Instant.now().plusMillis((life * 1000).toLong()))
    }

    suspend fun deviceToken(code: DeviceCode): DeviceAnswer {
        val r = raw("POST", "/api/device/token", body = Json.obj("device_code" to code.deviceCode), auth = false)
        if (r.ok) {
            val token = r.json["access_token"].string?.takeIf { SESSION_TOKEN.matches(it) }
                ?: return DeviceAnswer.Failed("The server's answer had no session.")
            return DeviceAnswer.Approved(token, Account(r.json["account"]))
        }
        if (r.status == 0) return DeviceAnswer.Pending // offline for a moment: the next poll says
        val told = r.json["interval"].number
        if (r.status == 429) return DeviceAnswer.SlowDown(told ?: 0.0)
        return when (r.json["error"].string) {
            "authorization_pending" -> DeviceAnswer.Pending
            "slow_down" -> DeviceAnswer.SlowDown(told ?: 0.0)
            "access_denied" -> DeviceAnswer.Denied
            "expired_token" -> DeviceAnswer.Expired
            else -> DeviceAnswer.Failed(r.json["error_description"].text(200) ?: r.json["error"].text(200) ?: "The server answered ${r.status}.")
        }
    }

    /** Ends this session on the server. A session that is already gone counts as done. */
    suspend fun signOut() {
        raw("DELETE", "/api/account/sessions/current", timeoutSeconds = 8)
    }

    // -------------------------------------------------------------------------------------------------- reading

    suspend fun overview(): Overview = withContext(Dispatchers.IO) {
        Overview(call("GET", "/api/cli/overview"), this@ApiClient)
    }

    suspend fun stats(app: String, range: StatsRange): AppStats = withContext(Dispatchers.IO) {
        AppStats(call("GET", "/api/cli/app", listOf("id" to app, "range" to range.raw)), this@ApiClient)
    }

    /** genclass.dev's public sample dashboard (simulated data), which needs no account. */
    suspend fun sample(range: StatsRange): AppStats = withContext(Dispatchers.IO) {
        AppStats(call("GET", "/api/projects/sample", listOf("range" to range.raw), auth = false), this@ApiClient)
    }

    suspend fun account(): AccountDetail = withContext(Dispatchers.IO) {
        AccountDetail(call("GET", "/api/cli/account"), this@ApiClient)
    }

    suspend fun visits(app: String): VisitList = withContext(Dispatchers.IO) {
        VisitList(call("GET", "/api/cli/watch", listOf("id" to app), timeoutSeconds = 30), this@ApiClient)
    }

    suspend fun story(app: String, rec: String): VisitStory = withContext(Dispatchers.IO) {
        VisitStory(call("GET", "/api/cli/watch/story", listOf("id" to app, "rec" to rec), timeoutSeconds = 60), this@ApiClient)
    }

    suspend fun heat(app: String, days: Int = 7): Heat = withContext(Dispatchers.IO) {
        Heat(call("GET", "/api/cli/watch/heat", listOf("id" to app, "days" to days.toString()), timeoutSeconds = 60), this@ApiClient)
    }

    /**
     * A question about one app, answered by genclass.dev's model from that app's numbers. `history` is the earlier
     * turns, each (question, answer); the last three go with it.
     */
    suspend fun ask(app: String, range: StatsRange, question: String, history: List<Pair<String, String>>): AskAnswer = withContext(Dispatchers.IO) {
        val turns = history.takeLast(3).map { Json.obj("q" to it.first, "a" to it.second) }
        val body = Json.obj("id" to app, "range" to range.raw, "question" to question, "history" to turns)
        AskAnswer(call("POST", "/api/cli/ask", body = body, timeoutSeconds = 60), this@ApiClient)
    }
}
