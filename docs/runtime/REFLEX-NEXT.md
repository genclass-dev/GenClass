# The next version of GenClass 1: which senses and actions, and why

Runtime 1.0.0 mends few of the visits that end wrong. On its exam (910 visits to 35 apps it was not made with, `heal`, one
line installed) it made 21 of 511 right and broke 4 of 399 good ones. Two reasons are known: in many of these visits the
network is never asked, and in others it has no action that would help. This page ranks what could be added, by the visits
each could reach. It was written on 2026-12-29, before anything was trained.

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

## What is built

1. **The impatient press** (`press`, `skip`). 1.0.0 asks about a second press only within 0.3 s. People press again after a
   second because nothing seems to happen, and the first write is still on its way. The network is now asked then too: up to
   2.5 s after the press before, only while something that press made the app send has no answer, and only while nothing the
   visitor can see has changed since it. (A page that shows the next post to approve, "Listening…" or a new count, or that emptied the field, has answered,
   and a press after that is for what it shows.) Only on a button that sends a form or says that it is done once ("Order", "Send",
   "Save"). The first plan was every button but checkboxes, switches, steppers, "+1", digits, "Next" and "Undo". The rows of the
   training apps spoke against it before anything was scored: on "Scan", "Re-run" or "I'll bring it" 176 slow presses were
   accidents and 156 were meant, and no number the network reads tells them apart. On the buttons that are left it is 68 to 10.
   What 1.0.0 promises stays: a press after a failure is always heard, one slow press is skipped at most, and who presses
   again after that is heard.
2. **Look before sending again** (`failure`, `retry`). After a network error, 502, 503 or 520 to 523 nobody knows whether a write was
   done, so 1.0.0 leaves it (of 658 such failures it sent 8 again). Now the address the app itself read the thing from is
   read again first, no sooner than a second after the write left, or twice its usual time. Only where the whole
   thing is still as it was is it sent. In any other case the app gets its failure, never an invented success. Only writes that set new values of fields the app had
   read; never a POST. Not after a 500: the app's own server code ran and may have sent a mail before it broke, which no look can see.

Both are offers. The network chooses and the gate applies, as for every action. Two harms stay possible and are cases of the
harm lab (`test/browser/harm/cases/look.mjs`): a list that is read from a copy of the database that lags behind says "not done"
about a write that was done, and a button that shows nothing at all until the first answer looks the same to somebody who
wants two of the thing.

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
- **Once.** The network, the margins and the rules are frozen before. What the exam shows is not repaired and scored again.
- **Hand checks:** a real order button pressed twice on an empty page, a "+1" pressed five times, plain and GraphQL, and the
  same with a second between the presses.
