# The next version of GenClass 1: which senses and actions, and why

Runtime 1.0.0 mends few of the visits that end wrong. On its exam (910 visits to 35 apps it was not made with, `heal`, one
line installed) it made 21 of 511 right and broke 4 of 399 good ones. Two reasons are known: in many of these visits the
network is never asked, and in others it has no action that would help. This page ranks what could be added, by the visits
each could reach. The ranking and the exam's rules were written on 2026-12-29, before
anything was trained; "What is built" was brought up to date on 2026-12-30, before the exam was opened.

**Result (2026-12-30): not shown to be better than 1.0.0.** 51 of 1,064 wrong visits put right (1.0.0: 50), 12 of 756 good ones
broken (12), no harm in the lab. All numbers: [`RESULTS.md`](RESULTS.md) section 36. The ceilings below say why: most wrong visits have more than
one cause, and what is built reaches one of them.

## How it was measured

1,175 visits to the 168 training apps (seeds 104000000 and 105000000), one line installed, `heal`, with the network of 1.0.0.
None of the exam's apps is in them. With 1.0.0, 749 of them end wrong. Each visit was then played again with one repair always
done, by a stand-in that knows the truth about the server (`realapps/src/world/whatif.ts`). So these are **ceilings**: GenClass
knows less, and may not always act. "Mended" and "broken" are visits against 1.0.0; damage is the cost of `cost.ts`.

| Repair | Mended | Broken | Damage | Visits |
|---|---|---|---|---|
| **Second presses, 0.3 to 2.5 s after the first**, kept when nobody meant them | 18 | 0 | −2.7% | 672 |
| Second presses under 0.3 s that 1.0.0 lets through | 6 | 1 | −1.9% | 672 |
| **A failed PUT, PATCH or DELETE sent again after a look** that says it was not done, | 15 | 5 | −2.2% | 1,175 |
| the same, not after a 500 | 5 | 2 | −1.4% | 672 |
| the same, and lost POSTs too | 14 | 3 | −4.5% | 672 |
| A slow read asked a second time at 3 times its usual time | 18 | 5 | −4.4% | 1,175 |
| the same, with what GenClass knows: 5 answers timed, and the read gave the same twice | 4 | 0 | −0.5% | 672 |
| A failed read sent again up to 3 times | 9 | 4 | −1.5% | 1,175 |
| Reads that say what is true when they arrive (nobody can do that) | 13 | 1 | −2.1% | 1,175 |
| reads that a write overlapped, asked again (what could be done of it) | 2 | 5 | +2.3% | 503 |
| A second write to one address waits for the first | 5 | 3 | +0.1% | 1,175 |
| **Pushed messages** that wait for the visitor's own write | 0 | 2 | +0.6% | 1,175 |
| pushed messages all once and in order (nobody can do that) | 1 | 1 | −0.3% | 1,175 |

Taking the causes away shows how much no repair can reach. If no request ever failed, 62 of 314 wrong visits would be right; if
every answer came at once, 67; with no failures, no broken streams and every press judged perfectly, 82 (503 visits). The rest
are the apps' own mistakes. A "100x" is not there to be had.

## What is built: look before sending again

(`failure`, `retry`, `heal` only; `packages/runtime/src/reflex/writes.ts`.) After a network error, 502, 503 or 520 to 523 nobody
knows whether a write was done, so 1.0.0 leaves it (of 658 such failures it sent 8 again). Now the thing is read again first, at its
own address or in the list right above it, wherever the app had read it, no sooner than a second after the write left, or twice its
usual time. Only where the whole thing is still as it was is it sent. In any other case the app gets its failure, never an invented success. Only writes that set new values of
fields the app had read; never a POST. Not after a 500: the app's own server code ran and may have sent a mail before it broke, which
no look can see.

It is an offer: the network chooses and the gate applies, as for every action. Four harms stay possible: a read from a copy of the
database or a store that lags behind says "not done" about a write that was done; a server that breaks between its mail and its save
sends the mail again, once (a second gateway's error ends it); the first write of its kind may still be at work after a second; a
GET that changes something does so once more. The first two are known limits in the harm lab
(`test/browser/harm/cases/look.mjs`), all four are in `API.md`. The exam's servers do a write whole or not at all, so it cannot show the second.

**What a second reader found, before the exam was opened.** The first version also believed a list of the same name elsewhere
(another team's members), which could send a finished write twice and take the write's login to another origin. It read protected
addresses again, compared the wrong object of an answer that holds several, and went through whatever the app had put around its
`fetch`. All of that is fixed, with a test for each. The outcomes in the table below were measured before that; it only takes looks away.

**What was trained: 256 weights.** The network of 1.0.0 gets one number more, `w.look` (this write has to be looked up first), and
only that number's row in the first layer is learned (`training/reflex/extend.py`, five seconds). Where the number is unknown the
row adds nothing, so every other decision is the same as in 1.0.0, and its margins stay. 4,694 such moments, 3,386 of them with
measured outcomes, from 634 kinds of training apps. On apps left out (five folds, `heal`, `balanced`, 1.0.0's margins):

| | acts on | of the possible gain | ends 1+ worse, of the looks | of all failed requests (upper bound, limit 2%) | put right | broken |
|---|---|---|---|---|---|---|
| 1.0.0's network, not trained | 35.0% | 28.4% | 3.67% | 2.00% (2.13%) | 27 | 6 |
| with the row | 13.7% | 12.0% | 1.67% | 1.81% (1.93%) | 8 | 4 |

The row makes the network act less, not judge better: of 100 second sends 12 end worse with it and 10 without. It is there
because without it the harm limit for failed requests is not kept.

**A full retraining was tried first and dropped,** before the exam was opened. Three teachers and two students on 1.26 million rows were
no better on apps left out than 1.0.0's recipe (visits put right 17.24 against 17.23 in 1,000), acted on only 2% of the looks, and
let an order button pressed twice 0.28 s apart send two orders, which 1.0.0 does not.

## Built and taken out again: the impatient press

People press again after a second because nothing seems to happen, while the first write is still on its way: the largest ceiling in the
table. The network was asked about a press up to 2.5 s after the one before it, while something that press sent had no answer and nothing
the visitor can see had changed. The training apps spoke against it before the exam was opened:

- On "Scan", "Re-run" or "I'll bring it" 176 such presses were accidents and 156 were meant, and no number the network reads tells them
  apart. So it was asked only on buttons that send a form or say that they are done once ("Order", "Save").
- There 86 of 593 were still meant. A press that is kept back is gone, so the gate asks for near certainty, and held back 21 of the 593: no visit
  put right, 0.7 broken (a mean over three futures), one meant press lost.

A part that adds code and risk and mends nothing does not ship. What would change that is a number that tells an impatient press from
a second wish, not a bigger network.

## What is not built

- **Pushed messages.** The task named them as a weak spot, and they are: the network is never asked. But there is next to
  nothing to win: even a perfect stream mends 1 of 749 visits, and waiting makes visits worse.
- **Lost POSTs.** The largest ceiling of the writes, and the one that can charge a card twice. Decided against on 2026-12-25 and
  still: an entry that is not in the list yet is no proof.
- **Asking slow reads twice.** Worth it only with knowledge GenClass does not have in short visits. A later version could keep each address's usual time
  between visits.
- **Waiting writes, reads asked again after a write.** They cost more than they bring.

## The exam, written down first

- **Apps:** the 35 held-out apps of 1.0.0's exam (`splitOf(app, []) === "test"`). They are in no training row, no margin and no
  table on this page.
- **Visits:** 1.0.0's own 910 (`--rounds 26 --seed 990000000`), and 910 that no network was ever scored on (`--seed 995000000`).
- **Conditions:** `none`, `guard` and `heal` as installed, with this version and with 1.0.0 (`@old`), by one harness. A visit
  is the same whenever it is played, so 1.0.0's half is recorded first; `none` in both halves shows that they are the same visits.
- **First number:** visits mended and good visits broken, `heal`, one line installed, against `none`, over all 1,820; next to it the same for 1.0.0.
- **Better** means: mended less broken is higher than 1.0.0's, with the 90% interval over apps above zero, and no more good visits
  broken than 1.0.0 breaks. Anything else is reported as "not shown to be better".
- **Meant presses:** the same apps, 910 visits with people who count at a slower pace (`VISITOR_PACE=3 --seed 996000000`): the share of meant presses that
  are kept from the page, next to 1.0.0's.
- **Once.** The network, the margins and the rules are frozen before. (Taking the impatient press out and choosing the one-row training
  were decided on the training apps, before any visit of this exam was played with a new network.) What the exam shows is not repaired and scored again.
- **Hand checks:** a real order button pressed twice on an empty page, a "+1" pressed five times, plain and GraphQL, and the
  same with a second between the presses.
