// What more than one screen says in the same words: that the numbers are the sample app's (SampleBanner, from
// apps/ios/GenClass/Features/Home/HomeView.swift) and why an app's numbers, visits or timings did not come
// (AppUnavailable, from apps/ios/GenClass/Features/AppDetail/AppDashboard.swift). Overview, Live and Problems use them.
//
// Invariants:
// - Sample data is always said to be simulated, with the way to the person's own app.
// - No Try again where asking again cannot change the answer (ApiError.isFinal): an app past its plan's apps, a part
//   the plan leaves out, an app or visit no longer in the account. Those say so plainly, with the way to a plan when
//   the server gave one.
// - Helper words are ink2, never amber.

package dev.genclass.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.ApiError

/** "Sample app": the numbers on screen are simulated, and a way to sign in for the person's own. */
@Composable
fun SampleBanner(modifier: Modifier = Modifier) {
    val session = LocalSession.current
    Column(modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Sample app", style = Theme.type.subheadline.weight(FontWeight.SemiBold), color = Theme.ink)
        Text("These numbers are simulated. They are not a real site's.", style = Theme.type.subheadline, color = Theme.ink2)
        PlainButton("Sign in to see your own app") { session.leaveSample() }
    }
}

/**
 * Why an app's numbers, visits or timings did not come, in plain words. An app past the apps its plan covers says so
 * with the way to a plan; a part the plan leaves out says the server's sentence (without its address) with the way to
 * a plan; an app or visit no longer in the account says that. None of these offers Try again, which cannot change
 * them; anything else (offline, a server error) does when `retry` is given.
 */
@Composable
fun AppUnavailable(title: String, error: ApiError, modifier: Modifier = Modifier, retry: (() -> Unit)? = null) {
    val open = rememberOpenLink()
    val plans: (() -> Unit)? = error.upgradeURL?.let { url -> { open(url) } }
    when {
        error.appPastPlan ->
            Notice("This app is past your plan's apps", modifier, text = error.line, action = if (plans == null) null else "See plans", run = plans)
        error.kind == ApiError.Kind.Locked ->
            Notice(title, modifier, text = error.line, action = if (plans == null) null else "See plans", run = plans)
        error.isFinal ->
            Notice(title, modifier, text = error.line)
        else ->
            Notice(title, modifier, text = error.line, action = if (retry == null) null else "Try again", run = retry)
    }
}
