// A Cluks answer as paragraphs and lists, and each paragraph or item as its runs of plain, code and bold text, for the
// chat's bubble. The port of `Bubble.blocks`, `Bubble.Block` and `Bubble.inline` in
// apps/ios/GenClass/Features/Cluks/CluksView.swift, kept here (not in a screen) so the unit tests reach it.
//
// Invariants:
// - Pure: the same text gives the same blocks and runs. Nothing of the answer is dropped but the list marks, blank
//   lines and the code and bold marks that have their pair.
// - Nothing in an answer is ever a link: only code (between two backticks) and bold (between two pairs of asterisks)
//   are read; a Markdown link, an autolink or an address stays the characters it was sent as (the dashboard's Cluks
//   shows its answers the same way: cluks-ui.ts inline(), textContent only).

package dev.genclass.app.core

object AnswerBlocks {
    sealed interface Block {
        /** A paragraph: its lines joined by line breaks. */
        data class Text(val text: String) : Block

        /** A list: one item per line that started with "- ", "• " or "* ". */
        data class Bullets(val items: List<String>) : Block
    }

    /** A run of a paragraph's or an item's text, drawn plain, as code or in bold (Swift's inlinePresentationIntent). */
    data class Run(val text: String, val style: Style) {
        enum class Style { Plain, Code, Bold }
    }

    private val marks = listOf("- ", "• ", "* ")

    /** A space or a tab, as Swift's CharacterSet.whitespaces (not a line break). */
    private fun isSpace(c: Char): Boolean = c == '\t' || Character.getType(c) == Character.SPACE_SEPARATOR.toInt()

    /**
     * An answer as paragraphs and lists. The server asks the model for plain lines, some starting with "- "
     * (telemetry-worker/src/ask.ts): those lines become one list whose items wrap under their own text; a blank line
     * starts a new paragraph.
     */
    fun of(text: String): List<Block> {
        val out = ArrayList<Block>()
        val para = ArrayList<String>()
        val items = ArrayList<String>()
        fun flush() {
            if (para.isNotEmpty()) out.add(Block.Text(para.joinToString("\n")))
            if (items.isNotEmpty()) out.add(Block.Bullets(items.toList()))
            para.clear()
            items.clear()
        }
        for (raw in text.split("\n")) {
            val line = raw.trim(::isSpace)
            val mark = marks.firstOrNull { line.startsWith(it) }
            if (line.isEmpty()) {
                flush()
            } else if (mark != null) {
                if (para.isNotEmpty()) flush()
                items.add(line.substring(mark.length).trim(::isSpace))
            } else {
                if (items.isNotEmpty()) flush()
                para.add(line)
            }
        }
        flush()
        return out
    }

    /**
     * A paragraph or a list item of an answer as runs, read by hand for two things only: a span between two backticks
     * is code, a span between two pairs of asterisks is bold. Everything else stays the characters it was sent as, so
     * nothing in it can be tapped. A mark without its pair stays as written; an empty pair ("``", "****") is dropped.
     * Neighbouring runs of one style are one run.
     */
    fun inline(text: String): List<Run> {
        val out = ArrayList<Run>()
        val spans = text.split("`")
        for ((i, span) in spans.withIndex()) {
            val between = i % 2 == 1
            if (between && i < spans.size - 1) {
                if (span.isEmpty()) continue
                add(out, Run(span, Run.Style.Code))
            } else {
                // outside code, or after a backtick that has no pair (kept)
                bold(if (between) "`$span" else span, out)
            }
        }
        return out
    }

    /** Text with its **bold** spans in bold; a pair of asterisks without its other pair stays as written. */
    private fun bold(text: String, out: MutableList<Run>) {
        val parts = text.split("**")
        for ((i, part) in parts.withIndex()) {
            val between = i % 2 == 1
            if (between && i < parts.size - 1) {
                if (part.isEmpty()) continue
                add(out, Run(part, Run.Style.Bold))
            } else if (part.isNotEmpty() || between) {
                add(out, Run(if (between) "**$part" else part, Run.Style.Plain))
            }
        }
    }

    /** Appends `run`, joined to the last one when they have one style (as AttributedString joins its runs). */
    private fun add(out: MutableList<Run>, run: Run) {
        val last = out.lastOrNull()
        if (last != null && last.style == run.style) out[out.size - 1] = Run(last.text + run.text, run.style) else out.add(run)
    }
}
