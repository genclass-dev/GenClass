// The bar at the top of a screen and what goes in it: the title (the current app's name, the AppSwitcher, or the
// screen's word), the way back from a page opened inside a tab, and the period menu. The port of the iPhone's inline
// navigation bars (`.toolbar` with a `.principal` title) and of RangeMenu in apps/ios/GenClass/Features/Home/HomeView.swift.
//
// Invariants:
// - Flat paper, ink words, no tonal tint and no shadow: the bar looks like the page under it, as on the iPhone.
// - The title is centred (CenterAlignedTopAppBar), one line in the headline size.
// - Back is the system's gesture (BackHandler in the shell); the arrow here does the same for a tap and for TalkBack.
// - RangeMenu holds nothing but whether it is open: the period is the caller's (Store.range).

package dev.genclass.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.StatsRange

/**
 * The bar at the top of a screen: `title` in the middle, a back arrow when `onBack` is given (a page opened inside a
 * tab: a visit), `actions` at the end (RangeMenu). It pads itself for the status bar; inside a sheet, pass
 * `windowInsets = WindowInsets(0)`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TopBar(
    title: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    windowInsets: WindowInsets = TopAppBarDefaults.windowInsets,
    navigationIcon: (@Composable () -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    val c = Theme.colors
    CenterAlignedTopAppBar(
        title = title,
        modifier = modifier,
        navigationIcon = {
            when {
                navigationIcon != null -> navigationIcon()
                onBack != null -> IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.ink)
                }
            }
        },
        actions = actions,
        windowInsets = windowInsets,
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = c.paper,
            scrolledContainerColor = c.paper,
            navigationIconContentColor = c.ink,
            titleContentColor = c.ink,
            actionIconContentColor = c.ink,
        ),
    )
}

/** A screen's word in the bar ("Account", "Visit"): the headline size, ink, one line. TalkBack reads it as a heading. */
@Composable
fun TopBarTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.semantics { heading() },
        style = Theme.type.headline,
        color = Theme.ink,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

/**
 * The title of a tab about the current app (Overview, Live, Problems): the AppSwitcher while there is a current app,
 * else the tab's own word (`fallback`) while the apps load, cannot load, or there are none.
 */
@Composable
fun AppTitle(fallback: String, modifier: Modifier = Modifier) {
    if (LocalStore.current.currentApp != null) AppSwitcher(modifier) else TopBarTitle(fallback, modifier)
}

/**
 * The period menu at the end of the bar (Overview, Problems): "24h ⌄", and a menu of "Last 24h", "Last 7 days",
 * "Last 30 days" with the one shown ticked. `onSelect` is called with the period picked (set Store.range). TalkBack
 * reads "Period: last 24h".
 */
@Composable
fun RangeMenu(range: StatsRange, onSelect: (StatsRange) -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val c = Theme.colors
    Box(modifier) {
        Row(
            Modifier
                .clip(Theme.shape)
                .clickable(onClickLabel = "Changes the period", role = Role.Button) { open = true }
                .semantics(mergeDescendants = true) { contentDescription = "Period: last " + range.short }
                .heightIn(min = 48.dp)
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(range.short, style = Theme.type.subheadline.weight(FontWeight.SemiBold), color = c.ink, maxLines = 1)
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = c.ink, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            containerColor = c.panel,
            border = BorderStroke(1.dp, c.rule),
        ) {
            for (r in StatsRange.entries) {
                val current = r == range
                DropdownMenuItem(
                    text = { Text("Last " + r.short, style = Theme.type.body, color = c.ink, maxLines = 1) },
                    onClick = {
                        open = false
                        if (r != range) onSelect(r)
                    },
                    modifier = Modifier.semantics { selected = current },
                    leadingIcon = {
                        if (current) {
                            Icon(Icons.Filled.Check, contentDescription = null, tint = c.ink, modifier = Modifier.size(20.dp))
                        } else {
                            Spacer(Modifier.size(20.dp))
                        }
                    },
                )
            }
        }
    }
}
