// Cluks on the phone: a conversation about the current app (Store.currentApp, the app every tab shows). Each question
// goes to genclass.dev (POST /api/cli/ask), where the model answers from that app's own dashboard numbers; the answer
// comes back whole. The port of apps/ios/GenClass/Features/Cluks/CluksModel.swift.
//
// Invariants:
// - One per process, made by AppModel with the process's Session, Store and main-thread scope; read in composition
//   through LocalCluks (MainActivity provides it). Its state is Compose snapshot state, read and changed on the main
//   thread only (`scope` runs there; the network itself runs on Dispatchers.IO, Api.kt).
// - A conversation belongs to its app: each app has its own, and switching the current app shows that app's. An answer
//   still on its way when the app is switched lands in the conversation it was asked in.
// - Conversations live in memory only: they are gone when the app closes, when the person starts a new chat (that
//   app's only), signs out or changes account (AppModel calls `reset()` when the person changes). Nothing asked or
//   answered is written to disk or logged, here or on the server.
// - A question carries the app's id, the period and at most the three earlier questions and answers of its
//   conversation (the server's own limit). Nothing about the phone is sent.
// - What the server says is shown as text. When there is no answer the reason is said plainly: no model on this
//   server, the day's questions used, the plan, an app no longer in the account, or a failure. A request whose
//   conversation was closed (a new chat, a sign-out) is never shown (its job is cancelled, and ApiError.of gives null
//   for a cancelled call).

package dev.genclass.app.features.cluks

import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.staticCompositionLocalOf
import dev.genclass.app.core.ApiError
import dev.genclass.app.core.AskAnswer
import dev.genclass.app.core.Project
import dev.genclass.app.core.Session
import dev.genclass.app.core.StatsRange
import dev.genclass.app.core.Store
import dev.genclass.app.core.prefix
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.net.URI

class CluksModel(
    private val session: Session,
    private val store: Store,
    private val scope: CoroutineScope,
) {
    /** One line of a conversation: the person's question, Cluks's answer, or why there is no answer (a notice). */
    data class Message(
        val id: Int,
        val role: Role,
        val text: String,
        /** where the plan with more questions starts, when the server named it */
        val link: URI? = null,
    ) {
        enum class Role { Person, Cluks, Notice }
    }

    /** One app's conversation: what was said, the turns sent back with the next question, and whether an answer is on its way. */
    data class Conversation(
        val messages: List<Message> = emptyList(),
        /** each (question, answer) answered so far; the last three go with the next question (ApiClient.ask) */
        val answered: List<Pair<String, String>> = emptyList(),
        val thinking: Boolean = false,
    )

    companion object {
        /** the longest question the server reads (telemetry-worker/src/ask.ts MAX_QUESTION) */
        const val maxQuestion = 600
        val starters = listOf("What's going on with my app?", "What should I fix first?", "Where do visitors drop off?", "Is anything slow?")
    }

    private val conversationMap = mutableStateMapOf<String, Conversation>()

    /** every app's conversation by the app's id, while the app runs */
    val conversations: Map<String, Conversation> get() = conversationMap

    /** the question on its way, per app; cancelled when that app's conversation is closed (not observed) */
    private val tasks = HashMap<String, Job>()
    private var next = 0

    /** The app the questions are about: the current app of every tab (AppSwitcher changes it). */
    val app: Project? get() = store.currentApp

    /** The current app's conversation. */
    val messages: List<Message> get() = app?.let { conversationMap[it.id]?.messages } ?: emptyList()

    /** An answer about the current app is on its way. */
    val thinking: Boolean get() = app?.let { conversationMap[it.id]?.thinking } ?: false

    /** Starts the current app's conversation again; the other apps' stay. */
    fun newChat() {
        val id = app?.id ?: return
        tasks.remove(id)?.cancel()
        conversationMap.remove(id)
    }

    /** Forgets every conversation: on sign-out and when the person changes (AppModel calls it, Swift's Root does). */
    fun reset() {
        for (t in tasks.values) t.cancel()
        tasks.clear()
        conversationMap.clear()
    }

    /**
     * Asks `raw` (trimmed, cut to `maxQuestion` characters) about the current app. Does nothing for an empty question,
     * without a current app, or while an answer about it is on its way.
     */
    fun send(raw: String) {
        val question = prefix(raw.trim(), maxQuestion)
        val id = app?.id ?: return
        if (question.isEmpty() || conversationMap[id]?.thinking == true) return
        add(id, Message.Role.Person, question)
        update(id) { it.copy(thinking = true) }
        val api = session.api
        val history = conversationMap[id]?.answered ?: emptyList()
        val job = scope.launch(start = CoroutineStart.LAZY) {
            var answer: AskAnswer? = null
            var error: Exception? = null
            try {
                answer = api.ask(id, StatsRange.Week, question, history)
            } catch (e: Exception) {
                error = e
            }
            // a new chat or a sign-out closed this conversation while the answer was on its way: it is not shown
            if (!isActive) return@launch
            answered(id, question, answer, error, coroutineContext[Job])
        }
        tasks[id] = job
        job.start()
    }

    /** The answer to `question` in app `id`'s conversation, or why there is none. */
    private fun answered(id: String, question: String, answer: AskAnswer?, error: Exception?, job: Job?) {
        if (tasks[id] === job) tasks.remove(id)
        val c = conversationMap[id] ?: return
        conversationMap[id] = c.copy(thinking = false)
        if (answer != null) {
            val text = answer.answer
            if (text != null) {
                update(id) { it.copy(answered = it.answered + (question to text)) }
                add(id, Message.Role.Cluks, text)
            } else {
                when (answer.why) {
                    "no-model" -> add(id, Message.Role.Notice, "Cluks is not set up on this GenClass server.")
                    "limit" -> add(id, Message.Role.Notice, "You have used today's questions. They start again at midnight UTC.", answer.upgradeURL)
                    else -> add(id, Message.Role.Notice, "Cluks could not answer just now. Ask again in a moment.")
                }
            }
            return
        }
        val e = error?.let { ApiError.of(it) } ?: return
        when (e.kind) {
            ApiError.Kind.SignedOut -> session.sessionEnded()
            ApiError.Kind.Gone -> {
                // the app left the account (deleted, moved, a seat that ended): the list of apps is asked for again,
                // and the current app falls back to one still there
                add(id, Message.Role.Notice, e.line)
                scope.launch { store.refresh() }
            }
            else -> add(id, Message.Role.Notice, e.line, e.upgradeURL)
        }
    }

    private fun add(id: String, role: Message.Role, text: String, link: URI? = null) {
        val m = Message(next, role, text, link)
        next += 1
        update(id) { it.copy(messages = it.messages + m) }
    }

    /** Changes app `id`'s conversation, starting one when it has none. */
    private inline fun update(id: String, change: (Conversation) -> Conversation) {
        conversationMap[id] = change(conversationMap[id] ?: Conversation())
    }
}

/** The process's CluksModel (Swift: `@Environment(CluksModel.self)`). MainActivity provides it. */
val LocalCluks = staticCompositionLocalOf<CluksModel> { error("No CluksModel: provide LocalCluks (MainActivity does)") }
