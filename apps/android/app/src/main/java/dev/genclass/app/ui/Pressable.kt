// How a tappable card or the bar's buttons feel under a finger: a little smaller while pressed, back on release
// (Swift's `Pressable` button style in apps/ios/GenClass/App/MainView.swift), with no ripple, as on the iPhone.
//
// Invariants:
// - It moves only while a finger is down: nothing here runs on its own (views stay still).
// - `pressable` is a button for TalkBack (role Button unless told otherwise) and merges what is inside it into one
//   thing to read, as `clickable` does; `pressScale` is only the look, for a control that brings its own semantics
//   (a tab: `selectable`).

package dev.genclass.app.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role

/** the size of something pressed, as on the iPhone */
private const val PRESSED = 0.94f

/**
 * Tappable with the iPhone's press: a little smaller while pressed (a 0.2 s spring), no ripple. `onClickLabel` is what
 * TalkBack says the tap does ("Opens the visit"); leave it null when the words on the thing say it.
 */
@Composable
fun Modifier.pressable(
    enabled: Boolean = true,
    role: Role? = Role.Button,
    onClickLabel: String? = null,
    onClick: () -> Unit,
): Modifier {
    val source = remember { MutableInteractionSource() }
    // the touch area keeps its size; only what is drawn in it shrinks, so a press at the edge is not lost
    return this
        .clickable(interactionSource = source, indication = null, enabled = enabled, onClickLabel = onClickLabel, role = role, onClick = onClick)
        .pressScale(source)
}

/**
 * Only the press's look, for a control with its own click and semantics: pass it the control's interaction source,
 * and put it after the click in the chain (`.selectable(...).pressScale(source)`) so the touch area keeps its size.
 */
@Composable
fun Modifier.pressScale(source: InteractionSource): Modifier {
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) PRESSED else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 1000f),
        label = "press",
    )
    return this.graphicsLayer {
        scaleX = scale
        scaleY = scale
    }
}
