// The small parts the screens share: a number with its label, a bar list, a sparkline, the live clock, the plan line,
// the states a screen can be in while it loads or has no app, the buttons, the panel and the page. Views only; no loading and no rules here.
// The port of apps/ios/GenClass/UI/Components.swift (and of `panel`, `sectionLabel` and `page` in Theme.swift).
//
// Invariants:
// - Nothing here moves on its own: no timer, no pulse, no shimmer, nothing that dims or redraws while a screen waits
//   (the owner's rule: views stay still). LiveClock redraws once, at the moment a live count stops being "now", and
//   never ticks. The one thing that moves is the iPhone's own: NoCurrentApp's small spinner while a chat's apps load.
// - A status word is one of the dashboard's five, in its degree's colour; an app that has sent nothing yet has none
//   and is drawn in ink3 (Verdict.waiting).
// - Colours come from Theme only; helper text under a number is ink3, never amber.
// - Never throws into the screen: a link that no app on the phone can open does nothing.

package dev.genclass.app.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Format
import dev.genclass.app.core.Verdict
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.URI
import java.time.Duration
import java.time.Instant
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// ------------------------------------------------------------------------------------------------ page and panel

/** The screens' page: the paper colour behind everything, the whole window (edge to edge; a screen pads for the bars). */
@Composable
fun Modifier.page(): Modifier = this.fillMaxSize().background(Theme.paper)

/** A panel: the dashboard's card, flat, with a hairline. Fills the width; its content starts at the leading edge. */
@Composable
fun Modifier.panel(padding: Dp = 14.dp): Modifier {
    val c = Theme.colors
    return this
        .fillMaxWidth()
        .background(c.panel, Theme.shape)
        .border(1.dp, c.rule, Theme.shape)
        .padding(padding)
}

/** The small label over a group of rows (Swift's `.sectionLabel()`). TalkBack reads it as a heading. */
@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.fillMaxWidth().semantics { heading() },
        style = Theme.type.footnote.weight(FontWeight.SemiBold),
        color = Theme.ink3,
    )
}

// ------------------------------------------------------------------------------------------------------ numbers

/** A number with its label and, under it, how it changed. The value shrinks to 60% before it is cut, as on the iPhone. */
@Composable
fun StatTile(label: String, value: String, modifier: Modifier = Modifier, note: String? = null, tint: Color = Theme.ink) {
    Column(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(label, style = Theme.type.footnote, color = Theme.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        FitText(value, Theme.type.title2.weight(FontWeight.SemiBold).monospacedDigit(), tint, minScale = 0.6f)
        if (note != null) {
            Text(note, style = Theme.type.caption2, color = Theme.ink3, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * Tiles two a row (Swift's TileGrid with GridRows): a column of `TileRow`s, `spacing` between the rows.
 *
 * ```
 * TileGrid {
 *     TileRow {
 *         Tile { StatTile("Page loads", Format.number(n), note = ...) }
 *         Tile { StatTile("Problems found", ...) }
 *     }
 * }
 * ```
 */
@Composable
fun TileGrid(modifier: Modifier = Modifier, spacing: Dp = Theme.gap, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(spacing), content = content)
}

/**
 * A row of a TileGrid: its cells (`Tile`, `Cell`) share the width equally and are as tall as the tallest, their content
 * at the top. A row of one keeps it half wide, as the iPhone's grid does, with an empty `Cell {}` after it.
 */
@Composable
fun TileRow(modifier: Modifier = Modifier, spacing: Dp = Theme.gap, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.fillMaxWidth().height(IntrinsicSize.Min),
        horizontalArrangement = Arrangement.spacedBy(spacing),
        verticalAlignment = Alignment.Top,
        content = content,
    )
}

/** A stat tile in a TileRow (Swift's `.tile()`): fills its cell and its row's height, a panel around it. */
@Composable
fun RowScope.Tile(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.weight(1f).fillMaxHeight().panel(), content = content)
}

/** A cell of a TileRow without a panel (the iPhone's bare grids: the agent's numbers, a visit's). */
@Composable
fun RowScope.Cell(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit = {}) {
    Column(modifier.weight(1f), content = content)
}

/** The app's status in words, coloured by degree (Theme.status). No dot. A waiting app's line is ink3, never a status colour. */
@Composable
fun StatusWord(verdict: Verdict, modifier: Modifier = Modifier, style: TextStyle = Theme.type.subheadline.weight(FontWeight.SemiBold)) {
    Text(verdict.title, modifier, style = style, color = Theme.status(verdict))
}

/** A row of a BarList (Swift's BarList.Row). `tint` unset is Theme.bar. */
@Immutable
data class BarRow(
    val id: String,
    val title: String,
    val count: Int,
    val subtitle: String? = null,
    val tint: Color = Color.Unspecified,
)

/** Rows of a name, a bar and a count: the dashboard's breakdown lists. The first `limit` rows; `mono` for paths. */
@Composable
fun BarList(rows: List<BarRow>, modifier: Modifier = Modifier, limit: Int = 6, mono: Boolean = false) {
    val shown = rows.take(max(0, limit))
    val top = max(1, shown.maxOfOrNull { it.count } ?: 1)
    val c = Theme.colors
    val titleStyle = if (mono) Theme.type.subheadline.monospaced() else Theme.type.subheadline
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for (r in shown) {
            key(r.id) {
                Column(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Row(Modifier.fillMaxWidth()) {
                        Column(Modifier.weight(1f).alignByBaseline(), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text(r.title, style = titleStyle, color = c.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                            if (r.subtitle != null) {
                                Text(r.subtitle, style = Theme.type.caption.monospaced(), color = c.ink3, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                        Text(
                            Format.number(r.count),
                            Modifier.alignByBaseline(),
                            style = Theme.type.subheadline.weight(FontWeight.Medium).monospacedDigit(),
                            color = c.ink2,
                        )
                    }
                    val tint = if (r.tint == Color.Unspecified) c.bar else r.tint
                    val share = r.count.toFloat() / top.toFloat()
                    Canvas(Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(50))) {
                        drawRect(c.rule)
                        drawRect(tint, size = Size(max(2.dp.toPx(), size.width * share), size.height))
                    }
                }
            }
        }
    }
}

/**
 * Problems over time, small: one bar per hour or day, bottom-aligned, the empty ones a 2 dp line in the rule colour.
 * It fills the size its modifier gives (`Modifier.fillMaxWidth().height(36.dp)`). Hidden from TalkBack.
 */
@Composable
fun Sparkline(values: List<Int>, tint: Color, modifier: Modifier = Modifier) {
    val rule = Theme.rule
    Canvas(modifier.fillMaxSize()) {
        val top = max(1, values.maxOrNull() ?: 1).toFloat()
        val n = max(1, values.size)
        val gap = (if (n > 40) 1.dp else 2.dp).toPx()
        val w = max(1f, (size.width - gap * (n - 1)) / n)
        val empty = 2.dp.toPx()
        val least = 3.dp.toPx()
        values.forEachIndexed { i, v ->
            val h = if (v <= 0) empty else max(least, size.height * v / top)
            drawRect(if (v <= 0) rule else tint, topLeft = Offset(i * (w + gap), size.height - h), size = Size(w, h))
        }
    }
}

/**
 * Draws `content` with the time now, and once more at `until`: the moment a count of who is on the site stops being
 * "now" (`Store.liveUntil(app)`: the answer's time plus Store.liveFor and half a second). One
 * redraw at that moment and none before it, so an old count goes away without a ticking timer (views stay still). The
 * time is handed to `content`, so what depends on it (Store.liveCount(app, now)) is worked out again.
 */
@Composable
fun LiveClock(until: Instant?, content: @Composable (now: Instant) -> Unit) {
    var woke by remember { mutableStateOf<Instant?>(null) }
    // the time it is, not the schedule's: the first drawing comes before `until`
    val now = Instant.now().let { n -> woke?.let { maxOf(it, n) } ?: n }
    val drawnAt = rememberUpdatedState(now)
    LaunchedEffect(until) {
        if (until == null) return@LaunchedEffect
        val wait = Duration.between(Instant.now(), until).toMillis()
        if (wait > 0) delay(wait)
        // one redraw at `until`, unless the screen was drawn again after it anyway
        if (drawnAt.value < until) woke = Instant.now()
    }
    content(now)
}

// ----------------------------------------------------------------------------------------------- plans and states

/** A part the app's plan leaves out: the server's own plan name, and where it starts ("See plans" opens it in the browser). */
@Composable
fun PlanLine(text: String, url: URI?, modifier: Modifier = Modifier) {
    val open = rememberOpenLink()
    Column(modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(text, style = Theme.type.subheadline, color = Theme.ink2)
        if (url != null) {
            TextLink("See plans", style = Theme.type.subheadline.weight(FontWeight.SemiBold)) { open(url) }
        }
    }
}

/** What only the app's recordings show, in no list here: how many, and the way to the dashboard, which has them. */
@Composable
fun RecordedLine(stats: AppStats, modifier: Modifier = Modifier) {
    val open = rememberOpenLink()
    Column(modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            Format.plural(stats.recorded, "problem", "problems") + (if (stats.problems > 0) " more in recordings." else " in recordings."),
            style = Theme.type.subheadline,
            color = Theme.ink2,
        )
        stats.dashboardURL?.let { url ->
            TextLink("Open the dashboard", style = Theme.type.subheadline.weight(FontWeight.SemiBold)) { open(url) }
        }
    }
}

/** Words that open something, in green, read by TalkBack as a link (Swift's `Link`). */
@Composable
fun TextLink(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = Theme.type.subheadline.weight(FontWeight.SemiBold),
    color: Color = Theme.green,
    onClick: () -> Unit,
) {
    val linked = AnnotatedString.Builder().apply {
        withLink(LinkAnnotation.Clickable(text, TextLinkStyles(SpanStyle(color = color))) { onClick() }) { append(text) }
    }.toAnnotatedString()
    Text(linked, modifier, style = style, color = color)
}

/**
 * A screen that has nothing to show yet, or cannot: a line, and what to do. The action shows only with both its words
 * and `run` (Swift's `Notice(title:text:action:run:)`; `run` can be the trailing lambda).
 */
@Composable
fun Notice(title: String, modifier: Modifier = Modifier, text: String? = null, action: String? = null, run: (() -> Unit)? = null) {
    Column(
        modifier.fillMaxWidth().padding(vertical = 36.dp, horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(title, style = Theme.type.headline, color = Theme.ink, textAlign = TextAlign.Center)
        if (text != null) {
            Text(text, style = Theme.type.subheadline, color = Theme.ink2, textAlign = TextAlign.Center)
        }
        if (action != null && run != null) {
            QuietButton(action, Modifier.padding(top = 4.dp), onClick = run)
        }
    }
}

/** Rows standing in for numbers that are on their way: still, empty panels (nothing pulses). TalkBack reads "Loading". */
@Composable
fun LoadingRows(modifier: Modifier = Modifier, count: Int = 3) {
    val c = Theme.colors
    Column(
        modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "Loading" },
        verticalArrangement = Arrangement.spacedBy(Theme.gap),
    ) {
        repeat(count) {
            Spacer(Modifier.fillMaxWidth().height(96.dp).background(c.panel, Theme.shape).border(1.dp, c.rule, Theme.shape))
        }
    }
}

/**
 * What a tab about the current app (Store.currentApp) shows while there is none: the account's list of apps could not
 * load (Try again unless asking again cannot help), it is on its way, or the account has no app yet. It reads the Store
 * (LocalStore) and holds nothing. The same on every tab, so Overview, Live, Problems and Cluks never disagree.
 *
 * @param then the line after "No apps yet"'s set-up step: what this tab shows once there is an app
 * @param rows while the apps load: still panels (a page of numbers), or one small spinner (a chat)
 */
@Composable
fun NoCurrentApp(then: String, modifier: Modifier = Modifier, rows: Boolean = true) {
    val store = LocalStore.current
    val scope = LocalAppScope.current
    val error = store.overviewError
    if (error != null) {
        Notice("Could not load your app", modifier, text = error.line, action = if (error.isFinal) null else "Try again") {
            scope.launch { store.refresh() }
        }
    } else if (store.overview == null || store.apps.isNotEmpty()) {
        // the apps are on their way, or the most used one is being found (Store.choosingMain)
        if (rows) {
            LoadingRows(modifier)
        } else {
            Box(
                modifier.fillMaxWidth().padding(vertical = 36.dp).clearAndSetSemantics { contentDescription = "Loading your app" },
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(Modifier.size(20.dp), color = Theme.ink3, strokeWidth = 2.dp)
            }
        }
    } else {
        Notice("No apps yet", modifier, text = "Set up your first app from your computer: run npx genclass in your project's folder. $then")
    }
}

// ------------------------------------------------------------------------------------------------------- buttons

/** The main action: full width, 50 dp tall, green with the paper colour on it; a little lighter while pressed. */
@Composable
fun SolidButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    SolidButton(onClick, modifier, enabled) { Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

/** SolidButton with its own content (a spinner, an icon and words); text in it is body semibold on green. */
@Composable
fun SolidButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val c = Theme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .alpha(if (enabled) 1f else 0.5f)
            .background(c.green.copy(alpha = if (pressed) 0.8f else 1f), Theme.shape)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides c.onGreen,
            LocalTextStyle provides Theme.type.body.weight(FontWeight.SemiBold).copy(color = c.onGreen),
        ) { content() }
    }
}

/** A second action: as wide as its words, 40 dp tall, panel2 with a hairline, ink words; lighter while pressed. */
@Composable
fun QuietButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val c = Theme.colors
    Box(
        modifier
            .heightIn(min = 40.dp)
            .alpha(if (enabled) 1f else 0.5f)
            .background(c.panel2.copy(alpha = if (pressed) 0.6f else 1f), Theme.shape)
            .border(1.dp, c.rule, Theme.shape)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = Theme.type.subheadline.weight(FontWeight.SemiBold), color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Words that are a button (Swift's `Button("Cancel") { }` with a font and a colour): "See a sample app", "Cancel",
 * "New chat". As big as its words, as on the iPhone; a finger finds it anyway (Compose takes a touch near a small
 * button as on it, up to Android's 48 dp). TalkBack reads it as a button.
 */
@Composable
fun PlainButton(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = Theme.type.subheadline.weight(FontWeight.SemiBold),
    color: Color = Theme.green,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Box(
        modifier
            .clip(Theme.shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .alpha(if (enabled) 1f else 0.5f),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = style, color = color, textAlign = TextAlign.Center)
    }
}

/**
 * A row that opens something: an icon, a title, a detail, a chevron. With `onClick` the whole row is the button;
 * without, wrap it in what opens it. (Swift's `symbol` is an SF Symbol name; here it is a Material icon.)
 */
@Composable
fun OpenRow(title: String, modifier: Modifier = Modifier, detail: String? = null, icon: ImageVector? = null, onClick: (() -> Unit)? = null) {
    val c = Theme.colors
    val tap = if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier
    Row(
        modifier.fillMaxWidth().then(tap).semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = c.ink2, modifier = Modifier.size(24.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = Theme.type.body, color = c.ink)
            if (detail != null) {
                Text(detail, style = Theme.type.footnote, color = c.ink3, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.ink3, modifier = Modifier.size(20.dp))
    }
}

// --------------------------------------------------------------------------------------------------------- links

/** Opens a web address in the phone's browser (Swift's `Link` and `openURL`), from a composable. */
@Composable
fun rememberOpenLink(): (URI) -> Unit {
    val context = LocalContext.current
    return remember(context) { { uri: URI -> openLink(context, uri) } }
}

/**
 * Opens an http or https address in the phone's browser. Anything else, or no browser on the phone, does nothing:
 * returns whether it opened. Never throws.
 */
fun openLink(context: Context, uri: URI): Boolean {
    val scheme = uri.scheme?.lowercase()
    if (scheme != "https" && scheme != "http") return false
    return try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri.toString())).addCategory(Intent.CATEGORY_BROWSABLE)
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        true
    } catch (e: Exception) {
        false
    }
}

// ---------------------------------------------------------------------------------------------------------- text

/**
 * One line of text that shrinks to fit its width, down to `minScale` of its size, and is cut with "…" only below that
 * (Swift's `.lineLimit(1).minimumScaleFactor(_:)`). It is laid out once, at the size it ends up: nothing redraws.
 */
@Composable
fun FitText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier, minScale: Float = 0.6f) {
    Text(
        text,
        modifier.fitWidth(minScale),
        style = style,
        color = color,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
    )
}

/** How much a line `natural` wide is scaled to fit `available`: 1 when it fits, else down to `minScale` and no lower. */
internal fun fitScale(natural: Int, available: Int, minScale: Float): Float =
    if (natural <= available || natural <= 0) 1f else max(minScale, available.toFloat() / natural.toFloat())

/** Scales its content down to the width offered (not below `minScale`); the content is measured once, at that scale. */
private fun Modifier.fitWidth(minScale: Float): Modifier = this.layout { measurable, constraints ->
    val natural = measurable.maxIntrinsicWidth(Constraints.Infinity)
    val bounded = constraints.hasBoundedWidth
    val scale = if (bounded) fitScale(natural, constraints.maxWidth, minScale) else 1f
    val inner = if (bounded) {
        Constraints(minWidth = 0, maxWidth = floor(constraints.maxWidth / scale).toInt(), minHeight = 0, maxHeight = Constraints.Infinity)
    } else {
        constraints.copy(minWidth = 0, minHeight = 0)
    }
    val p = measurable.measure(inner)
    val width = ceil(p.width * scale).toInt().let { if (bounded) min(it, constraints.maxWidth) else it }
    val height = ceil(p.height * scale).toInt()
    // placed at the left edge in either direction: the line is as wide as its text, and the scale is about that corner
    layout(width.coerceAtLeast(constraints.minWidth), height.coerceIn(constraints.minHeight, constraints.maxHeight)) {
        if (scale == 1f) {
            p.place(0, 0)
        } else {
            p.placeWithLayer(0, 0) {
                scaleX = scale
                scaleY = scale
                transformOrigin = TransformOrigin(0f, 0f)
            }
        }
    }
}
