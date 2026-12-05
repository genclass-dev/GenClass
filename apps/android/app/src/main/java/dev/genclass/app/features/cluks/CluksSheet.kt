// Cluks's chat, in the full-height sheet the middle of the bottom bar opens (AppShell.kt). A person types a question
// about the current app, or taps one of the starters, and reads the answer. The app's name at the top says which app
// the questions are about; with more than one app it is the AppSwitcher, and picking another app there makes it the
// current app for every tab and shows that app's own conversation (CluksModel). The port of
// apps/ios/GenClass/Features/Cluks/CluksView.swift.
//
// Invariants:
// - The sheet is the shell's (a ModalBottomSheet on paper, padded for the navigation bar and the keyboard); this fills
//   it. `onClose` hides the sheet (the close button; the sheet also closes on a swipe down and on back).
// - An answer is shown as text: paragraphs, lines that start with "- " as a list, `code` spans in code and **bold** in
//   bold, and nothing else read from it (core/AnswerBlocks.kt; the dashboard's Cluks shows it the same way,
//   cluks-ui.ts). Nothing in an answer can be tapped: it repeats page names and element labels any visitor can send,
//   so a Markdown link stays the characters it was sent as. It can be selected and copied.
// - Nothing moves on its own while Cluks works on an answer but the system's small spinner. A new line fades in and the
//   conversation scrolls to its end when something is added (the iPhone's transition and scroll), never on a timer.
// - The conversation opens where the iPhone's does (its top) and scrolls to its end when a line is added, an answer
//   starts or another app is picked.
// - A question is at most CluksModel.maxQuestion characters: the field stops there.

package dev.genclass.app.features.cluks

import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.NorthEast
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.AnswerBlocks
import dev.genclass.app.core.Project
import dev.genclass.app.core.prefix
import dev.genclass.app.ui.AppSwitcher
import dev.genclass.app.ui.CluksMark
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.NoCurrentApp
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.PlainButton
import dev.genclass.app.ui.TextLink
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TopBar
import dev.genclass.app.ui.TopBarTitle
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.pressable
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight

/** the rounded square of the question field and the send button (the iPhone's 14 pt continuous corners) */
private val FieldShape = RoundedCornerShape(14.dp)

/** a person's bubble */
private val BubbleShape = RoundedCornerShape(16.dp)

/** Cluks's chat about the current app, filling the sheet. `onClose` closes the sheet. */
@Composable
fun CluksSheet(onClose: () -> Unit) {
    val cluks = LocalCluks.current
    val session = LocalSession.current
    val app = cluks.app
    Column(Modifier.fillMaxSize().imePadding()) {
        TopBar(
            title = { CluksTitle() },
            windowInsets = WindowInsets(0),
            navigationIcon = {
                if (!session.isSample && cluks.messages.isNotEmpty()) {
                    PlainButton(
                        "New chat",
                        Modifier.padding(start = 12.dp).heightIn(min = 48.dp),
                        style = Theme.type.subheadline,
                        color = Theme.green,
                    ) { cluks.newChat() }
                }
            },
            actions = {
                IconButton(onClick = onClose) {
                    Icon(Icons.Filled.Close, contentDescription = "Close Cluks", tint = Theme.ink2, modifier = Modifier.size(20.dp))
                }
            },
        )
        when {
            session.isSample -> Column(
                Modifier.fillMaxWidth().weight(1f),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                CluksMark(Modifier.padding(bottom = 28.dp), size = 120.dp)
                Notice(
                    "Ask Cluks about your app",
                    text = "Cluks answers questions about your own app from its numbers. Sign in to ask.",
                    action = "Sign in",
                ) {
                    onClose()
                    session.leaveSample()
                }
            }
            app != null -> {
                Conversation(app, Modifier.fillMaxWidth().weight(1f))
                Composer(app)
            }
            // no app to ask about: the apps could not load, are on their way, or there are none yet
            else -> Column(
                Modifier.fillMaxWidth().weight(1f).padding(horizontal = Theme.side),
                verticalArrangement = Arrangement.Center,
            ) {
                NoCurrentApp(then = "Then Cluks can tell you what is going on with it.", rows = false)
            }
        }
    }
}

/** "Cluks", and under it the app the questions are about: the AppSwitcher, a menu when the account has several. */
@Composable
private fun CluksTitle() {
    val session = LocalSession.current
    val store = LocalStore.current
    if (session.isSample || store.currentApp == null) {
        TopBarTitle("Cluks")
    } else {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("Cluks", Modifier.semantics { heading() }, style = Theme.type.caption, color = Theme.ink3, maxLines = 1)
            AppSwitcher()
        }
    }
}

/** What the conversation's end was last time it was drawn: a change scrolls there (Swift's `onChange`, not on opening). */
private class Seen(var app: String, var count: Int, var thinking: Boolean)

/** The current app's conversation, or its greeting and the starters while it is empty. */
@Composable
private fun Conversation(app: Project, modifier: Modifier) {
    val cluks = LocalCluks.current
    val messages = cluks.messages
    val thinking = cluks.thinking
    val list = rememberLazyListState()
    // the index of the last row: the greeting (while empty), the lines, the working line, the end
    val end = (if (messages.isEmpty()) 1 else 0) + messages.size + (if (thinking) 1 else 0)
    val seen = remember { Seen(app.id, messages.size, thinking) }
    LaunchedEffect(app.id, messages.size, thinking) {
        val picked = seen.app != app.id
        val changed = picked || seen.count != messages.size || seen.thinking != thinking
        seen.app = app.id
        seen.count = messages.size
        seen.thinking = thinking
        if (!changed) return@LaunchedEffect
        // another app picked: its own conversation, at its end; a new line or the working line: there, smoothly
        if (picked) list.scrollToItem(end) else list.animateScrollToItem(end)
    }
    // dragging the conversation down puts the keyboard away (Swift's `.scrollDismissesKeyboard(.interactively)`)
    val keyboard = LocalSoftwareKeyboardController.current
    val putKeyboardAway = remember(keyboard) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y > 0f) keyboard?.hide()
                return Offset.Zero
            }
        }
    }
    val fadeIn = tween<Float>(220, easing = LinearOutSlowInEasing)
    LazyColumn(
        modifier.nestedScroll(putKeyboardAway),
        state = list,
        contentPadding = PaddingValues(horizontal = Theme.side, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (messages.isEmpty()) {
            item(key = "hello") { Hello(app, Modifier.animateItem(fadeInSpec = fadeIn, fadeOutSpec = null)) }
        }
        items(messages, key = { it.id }) { m ->
            Bubble(m, Modifier.animateItem(fadeInSpec = fadeIn, placementSpec = tween(220, easing = LinearOutSlowInEasing), fadeOutSpec = null))
        }
        if (thinking) {
            item(key = "working") { Working(Modifier.animateItem(fadeInSpec = fadeIn, fadeOutSpec = null)) }
        }
        item(key = "end") { Spacer(Modifier.fillMaxWidth().height(1.dp)) }
    }
}

/** The empty conversation: the big mark, the greeting, what Cluks answers from, and four questions to start with. */
@Composable
private fun Hello(app: Project, modifier: Modifier = Modifier) {
    val cluks = LocalCluks.current
    Column(
        modifier.fillMaxWidth().padding(horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        CluksMark(Modifier.padding(top = 30.dp, bottom = 6.dp), size = 120.dp)
        Text(
            "Hi, I'm Cluks",
            Modifier.semantics { heading() },
            style = Theme.type.title2.weight(FontWeight.Bold),
            color = Theme.ink,
            textAlign = TextAlign.Center,
        )
        Text(
            "Ask me what is going on with " + app.name + ". I answer from its numbers of the last 7 days.",
            style = Theme.type.subheadline,
            color = Theme.ink2,
            textAlign = TextAlign.Center,
        )
        Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (s in CluksModel.starters) {
                Row(
                    Modifier.pressable { cluks.send(s) }.panel(13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(s, Modifier.weight(1f), style = Theme.type.subheadline, color = Theme.ink)
                    Icon(Icons.Filled.NorthEast, contentDescription = null, tint = Theme.ink3, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}

/** Cluks is working on an answer: its mark, the system's small spinner and the words, read by TalkBack as one line. */
@Composable
private fun Working(modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "Cluks is working on an answer" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        CluksMark(size = 26.dp)
        CircularProgressIndicator(Modifier.size(16.dp), color = Theme.ink3, strokeWidth = 2.dp)
        Text("Working on an answer", style = Theme.type.subheadline, color = Theme.ink3)
    }
}

/** One line of the conversation: the person's question in green on the right, Cluks's answer under its mark, or a notice. */
@Composable
private fun Bubble(message: CluksModel.Message, modifier: Modifier = Modifier) {
    when (message.role) {
        CluksModel.Message.Role.Person -> Row(modifier.fillMaxWidth().padding(start = 48.dp), horizontalArrangement = Arrangement.End) {
            Text(
                message.text,
                Modifier.background(Theme.green, BubbleShape).padding(horizontal = 14.dp, vertical = 10.dp),
                style = Theme.type.body,
                color = Theme.onGreen,
            )
        }
        CluksModel.Message.Role.Cluks -> Row(
            modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CluksMark(Modifier.padding(top = 1.dp), size = 26.dp)
            val blocks = remember(message.text) { AnswerBlocks.of(message.text) }
            SelectionContainer(Modifier.weight(1f)) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    for (block in blocks) {
                        when (block) {
                            is AnswerBlocks.Block.Text -> Text(answerText(block.text), Modifier.fillMaxWidth(), style = Theme.type.body, color = Theme.ink)
                            is AnswerBlocks.Block.Bullets -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                for (item in block.items) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text("•", Modifier.alignByBaseline().clearAndSetSemantics {}, style = Theme.type.body, color = Theme.ink3)
                                        Text(answerText(item), Modifier.weight(1f).alignByBaseline(), style = Theme.type.body, color = Theme.ink)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        CluksModel.Message.Role.Notice -> {
            val open = rememberOpenLink()
            Column(modifier.panel(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(message.text, style = Theme.type.subheadline, color = Theme.ink2)
                val link = message.link
                if (link != null) {
                    TextLink("See plans", style = Theme.type.subheadline.weight(FontWeight.SemiBold), color = Theme.green) { open(link) }
                }
            }
        }
    }
}

/**
 * A paragraph or a list item of an answer, its `code` spans in the fixed-width font and its **bold** spans in bold
 * (AnswerBlocks.inline). No link is made of anything in it.
 */
private fun answerText(text: String): AnnotatedString = buildAnnotatedString {
    for (run in AnswerBlocks.inline(text)) {
        when (run.style) {
            AnswerBlocks.Run.Style.Plain -> append(run.text)
            AnswerBlocks.Run.Style.Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(run.text) }
            AnswerBlocks.Run.Style.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(run.text) }
        }
    }
}

/** The question field and the send button, under a hairline; the keyboard pushes them up. */
@Composable
private fun Composer(app: Project) {
    val cluks = LocalCluks.current
    var draft by rememberSaveable { mutableStateOf("") }
    val canSend = !cluks.thinking && draft.isNotBlank()
    val send: () -> Unit = {
        if (canSend) {
            cluks.send(draft)
            draft = ""
        }
    }
    Column(Modifier.fillMaxWidth().background(Theme.paper)) {
        HorizontalDivider(thickness = 1.dp, color = Theme.rule)
        Row(
            Modifier.fillMaxWidth().padding(horizontal = Theme.side, vertical = 10.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val placeholder = "Ask about " + app.name
            BasicTextField(
                value = draft,
                onValueChange = { v -> draft = if (v.length > CluksModel.maxQuestion) prefix(v, CluksModel.maxQuestion) else v },
                modifier = Modifier.weight(1f),
                textStyle = Theme.type.body.copy(color = Theme.ink),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { send() }),
                maxLines = 5,
                minLines = 1,
                cursorBrush = SolidColor(Theme.green),
                decorationBox = { field ->
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .background(Theme.panel, FieldShape)
                            .border(1.dp, Theme.rule, FieldShape)
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                    ) {
                        if (draft.isEmpty()) {
                            Text(placeholder, style = Theme.type.body, color = Theme.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        field()
                    }
                },
            )
            Box(
                Modifier
                    .size(44.dp)
                    .clip(FieldShape)
                    .background(if (canSend) Theme.green else Theme.ink3.copy(alpha = 0.4f))
                    .clickable(enabled = canSend, role = Role.Button, onClick = send)
                    .semantics { contentDescription = "Send" },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Filled.ArrowUpward, contentDescription = null, tint = Theme.onGreen, modifier = Modifier.size(22.dp))
            }
        }
    }
}
