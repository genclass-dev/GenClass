// The first screen: sign in on genclass.dev in a Custom Tab (Google, GitHub, an email and a password or a passkey:
// whatever the site offers), or look at the sample app. The app shows the sign-in code so the person can check it is
// the one on the page they approve. The port of apps/ios/GenClass/Features/SignIn/SignInView.swift.
//
// Invariants:
// - The app never sees a password: the person signs in on the site, in the browser's tab, and approves the code
//   there; the Session polls for the approval (POST /api/device/token).
// - The words are the iPhone's. The only things that move are the system's spinners while a code is asked for and
//   while the approval is awaited, and the cross-fade between those steps.
// - Edge to edge: padded for the system bars and cut-outs; on a short screen or with large text it scrolls.

package dev.genclass.app.features.signin

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.genclass.app.core.Session
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.Mark
import dev.genclass.app.ui.PlainButton
import dev.genclass.app.ui.QuietButton
import dev.genclass.app.ui.SolidButton
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.monospaced
import dev.genclass.app.ui.page
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.weight

/** Signed out: the mark, the line, and the way in (sign in, or the sample app). */
@Composable
fun SignInScreen() {
    BoxWithConstraints(Modifier.page().safeDrawingPadding()) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .heightIn(min = maxHeight),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Spacer(Modifier.height(24.dp))
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(18.dp)) {
                Mark(size = 72.dp, color = Theme.ink)
                Text("GenClass", style = Theme.type.largeTitle.weight(FontWeight.Bold), color = Theme.ink)
                Text("See what breaks. Fix it live.", style = Theme.type.title3, color = Theme.ink2, textAlign = TextAlign.Center)
            }
            Column(Modifier.padding(top = 24.dp)) {
                WayIn(Modifier.padding(horizontal = 28.dp).padding(bottom = 28.dp))
            }
        }
    }
}

/** What step of the sign-in shows: the first step and a failed one are the same step (the button, under the reason). */
private fun step(s: Session.SignIn): Int = when (s) {
    Session.SignIn.Idle, is Session.SignIn.Failed -> 0
    Session.SignIn.Starting -> 1
    is Session.SignIn.Waiting -> 2
}

@Composable
private fun WayIn(modifier: Modifier) {
    val session = LocalSession.current
    val context = LocalContext.current
    AnimatedContent(
        targetState = session.signIn,
        modifier = modifier,
        contentKey = { step(it) },
        transitionSpec = { fadeIn(tween(200)) togetherWith fadeOut(tween(200)) },
        contentAlignment = Alignment.BottomCenter,
        label = "sign-in",
    ) { s ->
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when (s) {
                Session.SignIn.Idle, is Session.SignIn.Failed -> {
                    if (s is Session.SignIn.Failed) {
                        Text(s.message, style = Theme.type.subheadline, color = Theme.red, textAlign = TextAlign.Center)
                    }
                    SolidButton("Sign in") { session.startSignIn(context) }
                    Text(
                        "With Google, GitHub, your email or a passkey. New here? The same button makes your free account.",
                        style = Theme.type.footnote,
                        color = Theme.ink3,
                        textAlign = TextAlign.Center,
                    )
                    PlainButton("See a sample app", Modifier.padding(top = 6.dp)) { session.useSample() }
                }
                Session.SignIn.Starting -> {
                    CircularProgressIndicator(
                        Modifier.padding(vertical = 7.dp).size(36.dp),
                        color = Theme.green,
                        strokeWidth = 3.dp,
                    )
                    Text("Getting a sign-in code", style = Theme.type.subheadline, color = Theme.ink2)
                }
                is Session.SignIn.Waiting -> {
                    Column(
                        Modifier.panel(padding = 18.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text("Your sign-in code", style = Theme.type.footnote, color = Theme.ink3)
                        SelectionContainer {
                            Text(
                                s.code,
                                style = Theme.type.title.copy(fontSize = 30.sp, lineHeight = 36.sp).weight(FontWeight.SemiBold).monospaced(),
                                color = Theme.ink,
                            )
                        }
                        Text(
                            "Check that ${session.siteName} shows this code, then approve it there.",
                            style = Theme.type.subheadline,
                            color = Theme.ink2,
                            textAlign = TextAlign.Center,
                        )
                    }
                    Row(
                        Modifier.padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CircularProgressIndicator(Modifier.size(18.dp), color = Theme.green, strokeWidth = 2.dp)
                        Text("Waiting for your approval", style = Theme.type.subheadline, color = Theme.ink2)
                    }
                    QuietButton("Open the page again") { session.reopen(context) }
                    PlainButton("Cancel", style = Theme.type.subheadline, color = Theme.ink3) { session.cancelSignIn() }
                }
            }
        }
    }
}
