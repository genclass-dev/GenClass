# Should a "stale" report wait until the answer has written something?

Proposal and measurement, 2026-12-26. The owner chose "build it, mark them" the same day (sections 5 and 6). It is built on
the local branch `design/stale-report-wait`, on top of 0.3.6; not pushed, merged or released. Sections 1 to 4 are the
proposal as measured by replay, where a report that is held back counts as gone; what was built, and what it does, are in
sections 6 and 7. CONTRACT.md section 8 is the binding text.

## 1. Short answer

Yes, in observe mode. On the 29 pages of RESULTS.md section 33 it removes every wrong "stale" report and no right one.
On 21 new ordinary pages it takes visits with a wrong report from 50 to 10 of 96, and all 43 visits that ended wrong
are still reported. It costs a report about one second of delay. It has one known blind spot, a page that writes an
answer straight into the HTML (section 4), and it is a new reporting rule, not only a recorded fact (section 5).

## 2. Why the reports are wrong today

In observe the answer goes to the app at once. The model is asked in the background, on what was known when the answer
arrived: "newer data is there, and this request usually writes that field". A correct page and a buggy one look the
same at that moment. They differ in what happens next: the correct page ignores the answer. The report is made when
the model answers, usually about 1 ms *before* the page writes (fetch pages wait for the runtime's look at the body),
so checking at that moment is not enough: in all 142 reports whose conflicting field was written, the write came after
the decision.

## 3. The rule

When a decision in **observe** about a **delivered response** would be reported, keep the report back until one of:

1. **An operation of the response's own chain writes state** (the request itself, or a timer or request its handler
   started): report, now.
2. **A store this request usually writes is written and nobody knows by what** (no operation, or only timers and tasks
   that no user action, request or message started): report, now. The write may be this answer's.
3. **The runtime cannot tell**: the page is being hidden or left, the runtime is being destroyed, the body was not read
   to its end, a request the handler started has no response yet at the limit, the request's signature has never been
   seen writing a store that still exists, or the page's state is not seen at all. Report, now.
4. **1,000 ms passed** since the body was read (2,000 ms when a request the handler started was answered meanwhile), and
   none of the above: the page ignored the answer. It is reported at the "possible" tier with `Decision.wroteNothing`,
   whatever tier it had. If its chain writes state later still, that write is triaged as a mutation of its own.

Nothing the app does is delayed or changed (rule 1): the answer was delivered before the model was asked. Only the
report waits. Guard, heal, holds, actions, the gate and the text the model reads stay as they are (rule 3). The wait
uses the injected `Clock` (rule 5).

**When state cannot be seen.** A page with no visible state is not affected: the question is only asked when a field
this request is known to write holds newer data, and in the recorded runs of 0.3.4 on pages with no store there were 0
"stale" reports in 464 visits. The risk is a page seen only in part, which is what points 2 and 3 are for.

**Where it sits** (`packages/runtime/src/runtime.ts`): `onDecision` keeps the report and the `decide` and `shadow`
events back, `onApplied` notes on every write which delivered responses its chain goes back to and which stores were
written by nothing known, and `lookAtAnswer` makes the report. The `decide` event moves with the report, so telemetry
and the devtools get one event with the final tier; the coding-agent link counts a waiting report as part of the run.
The decision is in `rt.decisions()` meanwhile, without a tier. There is no limit on how many wait.

**Three ways to read "has written something":**

| | wrong reports left | right reports lost |
|---|---|---|
| any write by the answer's chain | those of pages that note a late answer somewhere (a cache, a loading count) | none that changed a value, except the blind spots |
| a write to one of the conflicting fields | 0 | every report on the autosave bug, 5 of 5 visits: it overwrites the text, the conflict is on the status |
| **any write, or one with an unknown cause (proposed)** | same as the first | as the first, and keeps answers whose cause was lost |

## 4. Measurement

Real model (genclass-runtime-r17 2.0.0-rc4t, q8, WASM, one thread), observe, headless Chromium, development Mac, 8
visits a page, 5 of them with answers out of order. **The runtime was not changed**: the rule was replayed on the
event history of each visit, which holds every write with its time and cause. "Report" leaves out "slow". No run failed.

| pages | | today | with the rule |
|---|---|---|---|
| **the 29 pages**, recorded 2026-12-25 | correct: visits with a wrong report | 23 of 160 | **0 of 160** |
| | correct: "stale" reports | 44 | 0 |
| | buggy: visits that ended wrong and were reported | 20 of 45 | **20 of 45** |
| the same, build that keeps names | correct / buggy | 25 of 160 / 20 of 45 | 0 of 160 / 20 of 45 |
| the same, model reads 2,400 characters | correct / buggy | 27 of 160 / 20 of 45 | 0 of 160 / 20 of 45 |
| the same, 8 rounds in one visit, correct only | visits with a wrong report | 12 of 30 | 0 of 30 |
| **21 new ordinary pages** (12 correct, 9 buggy) | correct: visits with a wrong report | 50 of 96 | **10 of 96** |
| | correct: "stale" reports (likely ones) | 146 (73) | 31 (10) |
| | buggy: visits that ended wrong and were reported | 43 of 43 | **43 of 43** |
| | buggy: "stale" reports (likely ones) | 139 (67) | 125 (63) |
| **5 pages made to break the rule** | see below | | |

The three "recorded" rows know only whether the answer's chain wrote, so they replay the first reading; the wait does
not matter there. The new rows replay the proposed one. The 8 pages of the 29 that touch this were also run again with
times: 23 of 48 correct visits reported, 0 with the rule; 10 of 10 wrong visits, 10 with it.

The new pages: Redux and Zustand stores, `useReducer`, class components, `XMLHttpRequest`, an answer shown 300 ms
later, a second request before the write, a converter and a name check each with its buggy twin, a cache by query, a
loading count, an autosave that shows a revision.

- **What stays wrong:** 31 reports on 2 pages (cache by query, loading count). They write on every late answer, but
  not over the newer data. Only the second reading removes them, and that one loses the autosave bug.
- **The 14 reports lost on ordinary buggy pages** were all about an answer with the same content as the one before
  it: nothing on the page changed. No visit lost its only report.
- **The wait:** the last first write came 416 ms after the answer (the page with the 300 ms pause); median 98 ms.
  With 100 ms the rule loses half of the right reports; 500, 1,000, 2,000 and 3,000 ms give the same counts.
  No page here had a report *and* a longer pause, so 1,000 ms is a margin, not a measured limit.

Pages made to break the rule:

| page (buggy unless said) | "stale" reports today | with the rule |
|---|---|---|
| state is guarded, but the list is written with `innerHTML` for every answer | 24, in 5 visits that ended wrong | **0: a real bug is no longer reported** |
| every second answer goes through a queue emptied by an interval timer | 12 | 12 (7 without point 2) |
| every answer goes through that queue | 0 | 0 (its writes are never learned) |
| answer shown 1.5 s later, buggy and correct | 0 | 0 |

The visitor script looks at the 1.5 s pages before their pause is over, so only their report counts are used.

## 5. Fact or pattern?

- **The input is a recorded fact**: which operation wrote which field, when. The runtime already records it for every
  write, for any app, and it says nothing about what a bug looks like.
- **Using it is a rule.** "No write within a second, so no report" overrides the model by an if/then. It does not map
  facts to a diagnosis or an action, which is what AGENTS.md rule 2 names, and it can only withhold a report, never
  make one. But it is a fixed decision that the model did not make, so it needed the owner's OK and has a line in
  rule 2, like the visual checks.
- It can be worded without naming a diagnosis: "a report about a delivered response waits for what the response did".
  Every delivery report measured here was "stale", so the counts are the same, and that wording is the less
  pattern-like one.

Not using a rule would mean giving the fact to the model. That is new model-visible text (rule 3: new tag, new data,
retraining), and the fact exists only after the write, too late for guard to act on.

## 6. What the owner chose

**Build it, and mark instead of drop** (2026-12-26). An ignored answer is still a "possible" report and says "The page
wrote nothing from this response." By default a possible report is hidden in the console and does not reach
`rt.on("detect")` or a `report` function. So the `innerHTML` bug can still be found, and the number of visits with *any*
report does not fall; the number with a *likely* one does. Where an app turned possible reports off (`detect: "likely"`
or `policy.thresholds.report` alone) nothing waits, because marking would have hidden the report there.

An independent review of the first version changed four things: a write that comes after the mark is decided on its own;
a write by a request that a timer started is not "nobody knows by what"; the time doubles when the handler asked for
something else; and telemetry files the report under the page it was decided on.

## 7. What the built runtime does

The same 34 pages, 272 visits, none failed. "Before" is what the same answers of the model gave without the wait, in the
same visits; "slow" is left out.

| pages | visits | with a report, before | with one that stays as it was | with a likely one, before | now |
|---|---|---|---|---|---|
| 12 new correct pages | 96 | 43 | **10** | 12 | **1** |
| 6 correct pages of the 29 | 48 | 22 | **0** | 3 | **0** |
| 9 new buggy pages, visits that ended wrong | 43 | 36 | **36** | 13 | **13** |
| 2 buggy pages of the 29, visits that ended wrong | 10 | 10 | **10** | 3 | **3** |
| buggy, writes each answer with `innerHTML`, visits that ended wrong | 5 | 5 | **0** | 3 | **0** |
| buggy, answers go through a queue and an interval, visits that ended wrong | 5 | 5 | **5** | 2 | **2** |

As in the replay, no wrong visit on an ordinary page lost its report. The counts differ from section 4 because the
model's probability depends on names the minifier picks, and those change with every bundle (RESULTS.md section 34).

## 8. Not checked

- Made-up pages only; the shares are not rates for real apps. The 26 new pages were written for this question by the
  author of the rule. The demos, `realapps/` and the simulator were not run (AGENTS.md: ask first).
- Point 3 of the rule is covered by unit tests only (`test/answer-wait.test.ts`, `test/observe-delivery.test.ts`): no
  visit reached it.
- **Two ways to lose the likely report of a real bug are left**, besides the `innerHTML` page: the answer is written by a
  timer of its own more than a second after it was read (the write is triaged alone, and its facts start at the timer),
  and by a second request whose *body* is still being read when the time is over (that request's own delivery covers the
  write). Both still have the possible report.
- Guard: recorded on the 29 pages only (3 wrong reports wrote nothing, 3 right ones wrote). Not changed.
- Vue, Svelte and other frameworks, Firefox, WebKit, WebGPU; slow bodies in a real browser.
- "Stale" reports about a write (not a response) are not touched: 2 wrong ones on the loading-count page remain.
