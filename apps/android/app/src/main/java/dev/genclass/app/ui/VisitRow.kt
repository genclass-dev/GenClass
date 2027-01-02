// One visit in a list: where from, on what, for how long, and whether something went wrong. Live's lists and the
// Overview's Visits part both show visits this way. The port of VisitRow in apps/ios/GenClass/Features/Live/LiveView.swift.
//
// Invariants:
// - A visitor is a device, a place and what they did; nothing typed is in a Visit, so nothing typed can show here.
// - Still: the time is "now" for a visitor on the site, else how long ago the visit started, worked out when drawn
//   (no ticking). Problems are counted in red; everything else is ink, ink3, or green for "now".
// - TalkBack reads the row as one button that opens the visit.

package dev.genclass.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material.icons.outlined.Tablet
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Format
import dev.genclass.app.core.Place
import dev.genclass.app.core.Visit

/**
 * One visit: its device, its place (with the country's flag) and the page it came in on, its length, pages and clicks,
 * "now" or when it started, and its problems. `live`: the visitor is on the site now (the list's last answer is fresh).
 * The whole row is the button; `onClick` opens the visit.
 */
@Composable
fun VisitRow(visit: Visit, live: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val c = Theme.colors
    val icon = when (visit.device) {
        "mobile" -> Icons.Outlined.Smartphone
        "tablet" -> Icons.Outlined.Tablet
        else -> Icons.Outlined.DesktopWindows
    }
    Row(
        modifier
            .fillMaxWidth()
            .clickable(onClickLabel = "Opens the visit", role = Role.Button, onClick = onClick)
            .padding(vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(30.dp), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = if (live) c.green else c.ink2, modifier = Modifier.size(24.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (visit.country != null) Text(Place.flag(visit.country), style = Theme.type.subheadline)
                Text(
                    visit.place ?: "Somewhere",
                    style = Theme.type.subheadline.weight(FontWeight.Medium),
                    color = c.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                visit.entry ?: "/",
                style = Theme.type.caption.monospaced(),
                color = c.ink3,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
            Text(
                listOf(
                    Format.length(visit.durationMs),
                    Format.plural(visit.pages, "page", "pages"),
                    Format.plural(visit.clicks, "click", "clicks"),
                ).joinToString(" · "),
                style = Theme.type.caption,
                color = c.ink3,
            )
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                if (live) "now" else Format.ago(visit.started),
                style = Theme.type.caption,
                color = if (live) c.green else c.ink3,
            )
            if (visit.flags > 0) {
                Text(Format.plural(visit.flags, "problem", "problems"), style = Theme.type.caption.weight(FontWeight.SemiBold), color = c.red)
            }
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.ink3, modifier = Modifier.size(18.dp))
    }
}
