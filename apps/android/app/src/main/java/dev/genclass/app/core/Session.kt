// Who is using the app: signed out, signed in to a GenClass account, or looking at genclass.dev's sample app.
// The sign-in is the device flow the `genclass` command uses (RFC 8628, telemetry-worker/src/auth.ts): the app asks
// for a code, the person signs in and approves it on genclass.dev in a Custom Tab (Google, GitHub, an email and a
// password, a passkey: whatever the site offers), and the app receives a session for that account. The port of
// apps/ios/GenClass/Core/Session.swift.
//
// Invariants:
// - The app never sees a password, a passkey or a Google or GitHub token: those stay between the person and
//   genclass.dev in the browser's tab, which shares the browser's own sign-ins.
// - The session is kept in the SecureStore only (SecureStore.kt) and is used only for the host it was made for.
// - The approval page is opened only when it is on the host (a code's page the server names elsewhere is not opened;
//   the code on screen can still be approved on genclass.dev from any device).
// - Signing out ends the session on the server and removes it, and the disk copy of the numbers, from the phone.
// - State is Compose snapshot state, changed on the main thread only: `scope` must run on the main thread
//   (Dispatchers.Main.immediate) and outlive the screens (the sign-out call runs in it after the screen is gone).
// - A release build talks to https://genclass.dev only. A debug build may talk to the collector named by the launch
//   intent's string extra "GCHost" (`adb shell am start -n dev.genclass.app.debug/dev.genclass.app.MainActivity
//   -e GCHost http://10.0.2.2:8798`), remembered in a private debug preference until another is given.

package dev.genclass.app.core

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.genclass.app.BuildConfig
import dev.genclass.app.MainActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference
import java.net.URI
import java.time.Instant

/** A session on one host. Its toString never names the token. */
data class Credentials(val host: URI, val token: String, val account: Account) {
    override fun toString(): String = "Credentials(host=$host, account=${account.id})"

    /** What the SecureStore keeps. */
    fun toJson(): Json = Json.obj("host" to host.toString(), "token" to token, "account" to account.toJson())

    companion object {
        /** The credentials kept before, or null when the text is not them. */
        fun from(json: Json): Credentials? {
            val host = json["host"].string?.let { runCatching { URI(it) }.getOrNull() } ?: return null
            val token = json["token"].string?.takeIf { it.isNotEmpty() } ?: return null
            return Credentials(host, token, Account(json["account"]))
        }
    }
}

class Session(
    /** the app's context: what opens the tab when no screen is given, and brings the app back; null in tests (neither) */
    private val app: Context?,
    /** the site the app talks to: genclass.dev, or in a debug build the collector `configuredHost` names */
    val host: URI,
    private val secure: SecureStore,
    /** the disk copy of the numbers, deleted with the session */
    val cache: DiskCache,
    private val scope: CoroutineScope,
) {
    /**
     * The app's session: the host `configuredHost` gives for the launch `intent`, the credentials in the Keystore, the
     * disk copy in the cache folder. `scope` runs on the main thread and lives as long as the process.
     */
    constructor(
        context: Context,
        intent: Intent? = null,
        scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
    ) : this(context.applicationContext, configuredHost(context, intent), KeystoreSecureStore(context), DiskCache.inCacheDir(context), scope)

    sealed interface State {
        data object SignedOut : State
        data class SignedIn(val credentials: Credentials) : State

        /** genclass.dev's public sample app: simulated data, no account */
        data object Sample : State
    }

    sealed interface SignIn {
        data object Idle : SignIn
        data object Starting : SignIn

        /** the code is shown and the approval page is open: waiting for the approval on genclass.dev */
        data class Waiting(val code: String) : SignIn
        data class Failed(val message: String) : SignIn
    }

    var state: State by mutableStateOf(restored())
        private set
    var signIn: SignIn by mutableStateOf(SignIn.Idle)
        private set

    private var job: Job? = null

    /** the screen that started the sign-in: what opens the tab and brings the app back; the app's context once it is gone */
    private var opener: WeakReference<Context>? = null

    /** a tab was opened for this sign-in, so the app comes back to the front when it is approved */
    private var tabOpened = false

    private fun restored(): State {
        val c = secure.read()?.let { Credentials.from(Json.parse(it)) }
        return if (c != null && c.host == host) State.SignedIn(c) else State.SignedOut
    }

    companion object {
        private const val DEBUG_PREFS = "genclass.debug"
        private const val HOST_EXTRA = "GCHost"

        /**
         * genclass.dev, or in a debug build the collector named by the launch intent's string extra "GCHost" (a local
         * `wrangler dev`, as apps/ios/README.md sets one up), remembered until another is given; giving
         * https://genclass.dev goes back to it. A release build always talks to genclass.dev. Read once, when the
         * Session is made: a new host takes effect at the next start of the app.
         */
        fun configuredHost(context: Context, intent: Intent?): URI {
            if (!BuildConfig.DEBUG) return ApiClient.production
            return try {
                val prefs = context.applicationContext.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE)
                val given = intent?.getStringExtra(HOST_EXTRA)?.let { validHost(it) }
                if (given != null) {
                    prefs.edit().putString(HOST_EXTRA, given.toString()).apply()
                    given
                } else {
                    prefs.getString(HOST_EXTRA, null)?.let { validHost(it) } ?: ApiClient.production
                }
            } catch (e: Exception) {
                ApiClient.production
            }
        }

        /** An http or https address with a host, or null. */
        internal fun validHost(s: String): URI? = try {
            URI(s.trim()).takeIf { (it.scheme == "http" || it.scheme == "https") && it.host != null }
        } catch (e: Exception) {
            null
        }
    }

    val api: ApiClient
        get() {
            val s = state
            return if (s is State.SignedIn) ApiClient(s.credentials.host, s.credentials.token) else ApiClient(host, null)
        }

    /** The site the person approves on and opens, as words: "genclass.dev", or a local collector's host and port in a debug build. */
    val siteName: String
        get() {
            val h = host.host
            if (host == ApiClient.production || h == null) return "genclass.dev"
            return if (host.port != -1) "$h:${host.port}" else h
        }

    val account: Account? get() = (state as? State.SignedIn)?.credentials?.account

    val isSample: Boolean get() = state == State.Sample

    // ------------------------------------------------------------------------------------------------- sign-in

    /**
     * Asks genclass.dev for a code, shows it (`signIn` Waiting), opens the approval page in a Custom Tab over
     * `context` (the screen that asks) and polls until the code is approved, denied or expired.
     */
    fun startSignIn(context: Context) {
        cancelSignIn()
        opener = WeakReference(context)
        signIn = SignIn.Starting
        val api = ApiClient(host, null)
        job = scope.launch {
            val code = try {
                api.deviceCode()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive()
                signIn = SignIn.Failed((e as? ApiError)?.line?.takeIf { it.isNotEmpty() } ?: "The sign-in could not start. Try again.")
                return@launch
            }
            ensureActive()
            signIn = SignIn.Waiting(code.userCode)
            open(code.verification)
            poll(code, api)
        }
    }

    /** Opens the approval page again while a sign-in waits (the tab was closed before approving). */
    fun reopen(context: Context? = null) {
        val w = signIn as? SignIn.Waiting ?: return
        if (context != null) opener = WeakReference(context)
        val page = try {
            URI(host.scheme, host.rawAuthority, "/login/device", "code=${w.code}", null)
        } catch (e: Exception) {
            return
        }
        open(page)
    }

    /** Stops waiting for an approval. The browser's tab, if open, stays until the person closes it. */
    fun cancelSignIn() {
        job?.cancel()
        job = null
        tabOpened = false
        signIn = SignIn.Idle
    }

    /** Shows genclass.dev's sample app (simulated data) without an account. */
    fun useSample() {
        cancelSignIn()
        state = State.Sample
    }

    /** The same as `useSample`, by the name the screens use. */
    fun showSample() = useSample()

    fun leaveSample() {
        if (state == State.Sample) state = State.SignedOut
    }

    /** The approval page in a Custom Tab, only when it is on the host. Without a browser the code on screen still works. */
    private fun open(url: URI) {
        if (!ApiClient(host, null).isOnHost(url)) return
        val ctx = opener?.get() ?: app ?: return
        try {
            // the tab shares the browser's sign-ins, so someone already signed in to genclass.dev there only has to
            // approve; no redirect back is expected: the app learns of the approval by polling
            val tab = CustomTabsIntent.Builder().setShowTitle(true).build()
            if (ctx !is Activity) tab.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            tab.launchUrl(ctx, Uri.parse(url.toString()))
            tabOpened = true
        } catch (e: Exception) {
            // no browser that opens it: the code on screen can be approved on genclass.dev from another device
        }
    }

    /** Brings MainActivity back over the tab (singleTask: the tab above it closes), after an approval. */
    private fun bringAppBack() {
        val ctx = opener?.get() ?: app ?: return
        try {
            val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (ctx !is Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
        } catch (e: Exception) {
            // the system may refuse a start from the background: the person comes back to a signed-in app themselves
        }
    }

    private suspend fun poll(code: DeviceCode, api: ApiClient) {
        var interval = code.interval
        while (currentCoroutineContext().isActive && Instant.now().isBefore(code.expires)) {
            delay((interval * 1000).toLong())
            when (val a = api.deviceToken(code)) {
                is DeviceAnswer.Approved -> {
                    val c = Credentials(host, a.token, a.account)
                    secure.write(c.toJson().encode())
                    if (tabOpened) bringAppBack()
                    tabOpened = false
                    opener = null
                    signIn = SignIn.Idle
                    state = State.SignedIn(c)
                    return
                }
                DeviceAnswer.Pending -> continue
                is DeviceAnswer.SlowDown -> interval = minOf(60.0, maxOf(interval + 5, a.seconds))
                DeviceAnswer.Denied -> return finish("The sign-in was denied on genclass.dev.")
                DeviceAnswer.Expired -> return finish("The sign-in code expired. Start again.")
                is DeviceAnswer.Failed -> return finish(a.message)
            }
        }
        if (currentCoroutineContext().isActive) finish("The sign-in code expired. Start again.")
    }

    private fun finish(message: String) {
        tabOpened = false
        opener = null
        signIn = SignIn.Failed(message)
    }

    // ------------------------------------------------------------------------------------------------ sign-out

    /** Ends the session on the server (in the background) and forgets it, and the disk copy, on the phone. */
    fun signOut() {
        val s = state
        if (s is State.SignedIn) {
            val api = ApiClient(s.credentials.host, s.credentials.token)
            scope.launch {
                try {
                    api.signOut()
                } catch (e: Exception) {
                    // a session the server cannot end now ends on its own; the phone has forgotten it either way
                }
            }
        }
        secure.clear()
        cache.clear()
        state = State.SignedOut
    }

    /** The server said the session is gone (revoked on the account page, or expired). */
    fun sessionEnded() {
        if (state !is State.SignedIn) return
        secure.clear()
        cache.clear()
        state = State.SignedOut
        signIn = SignIn.Failed("Your sign-in ended. Sign in again.")
    }
}
