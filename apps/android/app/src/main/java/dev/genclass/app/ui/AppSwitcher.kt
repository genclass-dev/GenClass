// The current app's name, at the top of a tab: the app the whole phone is about (Store.currentApp). With more than one
// app in the account it opens a menu of them by name, the current one ticked; picking one makes it current for
// Overview, Live, Cluks and Problems together (Store.select). With one app it is just its name. The port of
// apps/ios/GenClass/UI/AppSwitcher.swift.
//
// Invariants:
// - It reads the Store (LocalStore unless one is given) and holds no state of its own but whether its menu is open:
//   what it shows is Store.currentApp. Nothing while there is none (the apps load, or the account has none).
// - Plain words only: the app's own name, no count of apps and nothing added up across them.
// - Made for a top bar's title or the top of a page: one line in the headline size, cut at the end when long, in ink.
// - TalkBack reads "App: <name>"; with a menu, its action is "Switches the app" and the current app is the selected one.

package dev.genclass.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Store

@Composable
fun AppSwitcher(modifier: Modifier = Modifier, store: Store = LocalStore.current, color: Color = Theme.ink) {
    val app = store.currentApp ?: return
    val apps = store.apps
    val style = Theme.type.headline
    if (apps.size > 1) {
        var open by remember { mutableStateOf(false) }
        Box(modifier) {
            Row(
                modifier = Modifier
                    .clip(Theme.shape)
                    .clickable(onClickLabel = "Switches the app", role = Role.Button) { open = true }
                    .semantics(mergeDescendants = true) { contentDescription = "App: " + app.name }
                    // a finger's size, as a menu in a bar is on Android
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(app.name, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = color, modifier = Modifier.size(18.dp))
            }
            DropdownMenu(
                expanded = open,
                onDismissRequest = { open = false },
                containerColor = Theme.panel,
                border = BorderStroke(1.dp, Theme.rule),
            ) {
                for (a in apps) {
                    val current = a.id == app.id
                    DropdownMenuItem(
                        text = { Text(a.name, style = Theme.type.body, color = Theme.ink, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        onClick = {
                            open = false
                            store.select(a.id)
                        },
                        modifier = Modifier.semantics { selected = current },
                        leadingIcon = {
                            if (current) {
                                Icon(Icons.Filled.Check, contentDescription = null, tint = Theme.ink, modifier = Modifier.size(20.dp))
                            } else {
                                Spacer(Modifier.size(20.dp))
                            }
                        },
                    )
                }
            }
        }
    } else {
        Text(
            app.name, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = modifier.semantics { contentDescription = "App: " + app.name },
        )
    }
}
