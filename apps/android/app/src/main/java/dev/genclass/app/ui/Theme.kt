// The dashboard's own colours and shapes (telemetry-worker/src/pages.ts :root), in the phone's light and dark
// appearance, and the text sizes the screens use. One flat colour per surface: no gradients. The port of
// apps/ios/GenClass/UI/Theme.swift (the Mark is in Mark.kt, the panel and the section label in Components.kt).
//
// Invariants:
// - Every colour here has a light and a dark value, the iPhone's exactly; a screen uses these (Theme.ink, ...), never a
//   literal. Light or dark follows the phone (isSystemInDarkTheme); there is no dynamic colour (Material You).
// - Status is said in words, coloured by degree; there is no status dot (the owner's rule for the dashboard). An app
//   that has sent nothing yet (Verdict.waiting) has no status colour: it is drawn in ink3.
// - `amber` colours a status word of degree "warn" only, never helper text on a card (the owner's rule): a caution
//   under a number is said in ink2 or ink3.
// - MaterialTheme is set from these colours (GenClassTheme), so a Material component (a menu, a sheet, a text field)
//   looks like the app: no tonal tint, no Material default colour.

package dev.genclass.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.Verdict

/** One appearance's colours. Read them through `Theme` (Theme.ink, Theme.colors) inside a GenClassTheme. */
@Immutable
data class GenClassColors(
    val dark: Boolean,
    val paper: Color,
    val panel: Color,
    val panel2: Color,
    val ink: Color,
    val ink2: Color,
    val ink3: Color,
    val rule: Color,
    val green: Color,
    val greenTint: Color,
    val onGreen: Color,
    val amber: Color,
    val red: Color,
    val redTint: Color,
    val bar: Color,
    /** the dashboard chart's colours for the model's kinds, in Kinds.order */
    val kinds: List<Color>,
    /** "everything else" in the chart */
    val kindOther: Color,
)

private fun rgb(hex: Long): Color = Color(0xFF000000 or hex)

/** The light appearance (the first value of each Theme.swift colour). */
val LightColors = GenClassColors(
    dark = false,
    paper = rgb(0xFAF8F4),
    panel = rgb(0xFFFFFF),
    panel2 = rgb(0xF3F0E9),
    ink = rgb(0x15171F),
    ink2 = rgb(0x4A4E5C),
    ink3 = rgb(0x5F6473),
    rule = rgb(0xE6E2D9),
    green = rgb(0x0A6A49),
    greenTint = rgb(0xE9F2EC),
    onGreen = rgb(0xFAF8F4),
    amber = rgb(0x8A5A00),
    red = rgb(0xB53A25),
    redTint = rgb(0xFBEDE9),
    bar = rgb(0xA9ACB6),
    kinds = listOf(rgb(0x2470D6), rgb(0xD4502B), rgb(0x1388AD), rgb(0xA86C00), rgb(0xA04FB5)),
    kindOther = rgb(0x7C7D74),
)

/** The dark appearance (the second value of each Theme.swift colour). */
val DarkColors = GenClassColors(
    dark = true,
    paper = rgb(0x0C0E12),
    panel = rgb(0x14171D),
    panel2 = rgb(0x1B1F27),
    ink = rgb(0xE9EBF1),
    ink2 = rgb(0xAEB4C2),
    ink3 = rgb(0x8B92A2),
    rule = rgb(0x222731),
    green = rgb(0x3DDC97),
    greenTint = rgb(0x10241B),
    onGreen = rgb(0x0C0E12),
    amber = rgb(0xE0A63C),
    red = rgb(0xFF8A70),
    redTint = rgb(0x2A1511),
    bar = rgb(0x8B92A2),
    kinds = listOf(rgb(0x3987E5), rgb(0xE8552F), rgb(0x2AA3C7), rgb(0xC98500), rgb(0xB964C9)),
    kindOther = rgb(0x88897F),
)

/** The colours of the appearance in use; GenClassTheme provides them. Light outside a GenClassTheme (previews). */
val LocalGenClassColors = staticCompositionLocalOf { LightColors }

/**
 * The text sizes, named as the iPhone's text styles so a screen reads like its Swift (`.subheadline` is
 * `Theme.type.subheadline`, `.title3.weight(.semibold)` is `Theme.type.title3.weight(FontWeight.SemiBold)`). Android's
 * body size (16 sp, the iPhone's is 17 pt) sets the scale; the weights are the iPhone's: headline is semibold, every
 * other style (the titles too) regular. The font is the phone's own. Sizes are sp, so they follow the phone's text size
 * setting.
 */
object GenClassType {
    private val lines = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)

    private fun style(size: Int, line: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(
        fontFamily = FontFamily.Default,
        fontWeight = weight,
        fontSize = size.sp,
        lineHeight = line.sp,
        letterSpacing = 0.sp,
        lineHeightStyle = lines,
    )

    val largeTitle = style(32, 40)
    val title = style(26, 32)
    val title2 = style(22, 28)
    val title3 = style(20, 26)
    val headline = style(16, 22, FontWeight.SemiBold)
    val body = style(16, 22)
    val callout = style(15, 20)
    val subheadline = style(14, 20)
    val footnote = style(13, 18)
    val caption = style(12, 16)
    val caption2 = style(11, 14)

    /** MaterialTheme's scale from the same sizes, for Material components (a menu item is bodyLarge, a button labelLarge). */
    val material = Typography(
        displayLarge = style(40, 48, FontWeight.SemiBold),
        displayMedium = style(36, 44, FontWeight.SemiBold),
        displaySmall = largeTitle,
        headlineLarge = largeTitle,
        headlineMedium = title,
        headlineSmall = title2,
        titleLarge = title3,
        titleMedium = headline,
        titleSmall = subheadline.weight(FontWeight.SemiBold),
        bodyLarge = body,
        bodyMedium = subheadline,
        bodySmall = caption,
        labelLarge = subheadline.weight(FontWeight.SemiBold),
        labelMedium = caption.weight(FontWeight.Medium),
        labelSmall = caption2.weight(FontWeight.Medium),
    )
}

/** Swift's `.weight(_:)`: the same style in another weight. */
fun TextStyle.weight(weight: FontWeight): TextStyle = copy(fontWeight = weight)

/** Swift's `.monospacedDigit()`: every digit as wide as the others, so numbers line up and do not shift as they change. */
fun TextStyle.monospacedDigit(): TextStyle = copy(fontFeatureSettings = "tnum")

/** Swift's `.monospaced()`: the phone's fixed-width font (paths, codes). */
fun TextStyle.monospaced(): TextStyle = copy(fontFamily = FontFamily.Monospace)

/** The app's colours, sizes and spacing. Colours are read inside a GenClassTheme (they follow light and dark). */
object Theme {
    val colors: GenClassColors
        @Composable @ReadOnlyComposable get() = LocalGenClassColors.current

    val paper: Color @Composable @ReadOnlyComposable get() = colors.paper
    val panel: Color @Composable @ReadOnlyComposable get() = colors.panel
    val panel2: Color @Composable @ReadOnlyComposable get() = colors.panel2
    val ink: Color @Composable @ReadOnlyComposable get() = colors.ink
    val ink2: Color @Composable @ReadOnlyComposable get() = colors.ink2
    val ink3: Color @Composable @ReadOnlyComposable get() = colors.ink3
    val rule: Color @Composable @ReadOnlyComposable get() = colors.rule
    val green: Color @Composable @ReadOnlyComposable get() = colors.green
    val greenTint: Color @Composable @ReadOnlyComposable get() = colors.greenTint
    val onGreen: Color @Composable @ReadOnlyComposable get() = colors.onGreen
    val amber: Color @Composable @ReadOnlyComposable get() = colors.amber
    val red: Color @Composable @ReadOnlyComposable get() = colors.red
    val redTint: Color @Composable @ReadOnlyComposable get() = colors.redTint
    val bar: Color @Composable @ReadOnlyComposable get() = colors.bar
    val kinds: List<Color> @Composable @ReadOnlyComposable get() = colors.kinds
    val kindOther: Color @Composable @ReadOnlyComposable get() = colors.kindOther

    /** A model kind's chart colour (Kinds.order), "everything else" for any other key. */
    @Composable @ReadOnlyComposable
    fun kind(key: String): Color = colors.kind(key)

    /** A status degree's colour: Healthy green, Minor issues plain ink, Needs attention amber, Serious and Critical red. */
    @Composable @ReadOnlyComposable
    fun status(level: Verdict.Level): Color = colors.status(level)

    /** A verdict's colour: its degree's, or ink3 for an app still waiting for its first page load (no status). */
    @Composable @ReadOnlyComposable
    fun status(verdict: Verdict): Color = colors.status(verdict)

    /** the corner radius of a panel, a button, a tile */
    val radius: Dp = 10.dp

    /** the space between panels and between tiles */
    val gap: Dp = 12.dp

    /** a page's margin at its sides */
    val side: Dp = 16.dp

    /** the panels' and buttons' shape */
    val shape = RoundedCornerShape(radius)

    /** the text sizes (GenClassType) */
    val type = GenClassType
}

/** A model kind's chart colour, outside composition (a Canvas draw block). */
fun GenClassColors.kind(key: String): Color = Kinds.order.indexOf(key).let { if (it in kinds.indices) kinds[it] else kindOther }

/** A status degree's colour, outside composition. */
fun GenClassColors.status(level: Verdict.Level): Color = when (level) {
    Verdict.Level.Ok -> green
    Verdict.Level.Minor -> ink
    Verdict.Level.Warn -> amber
    Verdict.Level.Bad -> red
}

/** A verdict's colour, outside composition: its degree's, or ink3 while the app waits for its first page load. */
fun GenClassColors.status(verdict: Verdict): Color = if (verdict.waiting) ink3 else status(verdict.level)

/** MaterialTheme's colours from the app's: surfaces are paper and panel, accents green, no tonal tint. */
private fun GenClassColors.scheme(): ColorScheme = if (dark) {
    darkColorScheme(
        primary = green, onPrimary = onGreen, primaryContainer = greenTint, onPrimaryContainer = green, inversePrimary = LightColors.green,
        secondary = ink2, onSecondary = paper, secondaryContainer = panel2, onSecondaryContainer = ink,
        tertiary = amber, onTertiary = paper, tertiaryContainer = panel2, onTertiaryContainer = ink,
        background = paper, onBackground = ink,
        surface = paper, onSurface = ink, surfaceVariant = panel2, onSurfaceVariant = ink2, surfaceTint = paper,
        inverseSurface = ink, inverseOnSurface = paper,
        error = red, onError = paper, errorContainer = redTint, onErrorContainer = red,
        outline = ink3, outlineVariant = rule, scrim = Color.Black,
        surfaceBright = panel2, surfaceDim = paper,
        surfaceContainer = panel, surfaceContainerHigh = panel, surfaceContainerHighest = panel2,
        surfaceContainerLow = panel, surfaceContainerLowest = paper,
    )
} else {
    lightColorScheme(
        primary = green, onPrimary = onGreen, primaryContainer = greenTint, onPrimaryContainer = green, inversePrimary = DarkColors.green,
        secondary = ink2, onSecondary = paper, secondaryContainer = panel2, onSecondaryContainer = ink,
        tertiary = amber, onTertiary = paper, tertiaryContainer = panel2, onTertiaryContainer = ink,
        background = paper, onBackground = ink,
        surface = paper, onSurface = ink, surfaceVariant = panel2, onSurfaceVariant = ink2, surfaceTint = paper,
        inverseSurface = ink, inverseOnSurface = paper,
        error = red, onError = paper, errorContainer = redTint, onErrorContainer = red,
        outline = ink3, outlineVariant = rule, scrim = Color.Black,
        surfaceBright = panel, surfaceDim = panel2,
        surfaceContainer = panel, surfaceContainerHigh = panel, surfaceContainerHighest = panel2,
        surfaceContainerLow = panel, surfaceContainerLowest = panel,
    )
}

private val GenClassShapes = Shapes(
    extraSmall = RoundedCornerShape(Theme.radius),
    small = RoundedCornerShape(Theme.radius),
    medium = RoundedCornerShape(Theme.radius),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

/**
 * The app's theme: the colours of the phone's appearance (LocalGenClassColors, read through `Theme`), MaterialTheme
 * set from them with the app's text sizes and corners, and ink as the default colour of text and icons.
 */
@Composable
fun GenClassTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val colors = if (dark) DarkColors else LightColors
    val scheme = remember(colors) { colors.scheme() }
    CompositionLocalProvider(LocalGenClassColors provides colors) {
        MaterialTheme(colorScheme = scheme, typography = GenClassType.material, shapes = GenClassShapes) {
            CompositionLocalProvider(LocalContentColor provides colors.ink, content = content)
        }
    }
}
