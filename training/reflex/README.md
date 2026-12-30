# Training Reflex

Reflex is the engine that decides in the page from 1.0.0 (`packages/runtime/src/reflex/`). It is a three-layer network over
about 350 numbers and yes/no facts (`features.ts`), trained here and written to
`packages/runtime/src/reflex/weights.ts`, 6 bits a weight. Everything runs on one computer.

```bash
export PYTHON=…/venv/bin/python        # numpy and torch
./round.sh out/round2                  # writes out/round2/round.conf: which data, how much, which old rows. Read it.
./round.sh out/round2                  # the round. Stopped? The same command goes on where it was.
./round.sh out/round2 gate export      # only these steps (move their marks in out/round2/done away to do them again)
BEFORE=1.0.0.pt:gate.json ./round.sh out/round2 exam   # the held-out apps, once, at the very end
```

| Step | What it does | File |
|---|---|---|
| data | Every permitted action is forced in the same visit and measured, in the simulator and in small apps built with real libraries. Runs from a copy of the generators, so that edits during the round do not reach it | `sim`, `realapps` |
| cache | Rows into one file: numbers, gains, names, whether the visit ended right | `cache.py` |
| columns | Off unless `COLUMNS` says how many: which numbers can go at the least cost to any kind of name or decision | `select_cols.py` |
| teachers, students | Three large networks, then small ones that also learn from their answers. The first small one ships | `train.py`, `soft.py` |
| folds | The same again five times, each without a fifth of the apps: what the network says about apps it never saw | `train.py --fold` |
| gate | From those answers: the margins at which it may act, the price on "nothing is wrong", the thresholds of the names | `calibrate.py` |
| compare | After `columns`: the folds with all numbers against those without the ones that went | `versus.py` |
| export, parity | `weights.ts`, and the same answers from JavaScript as from PyTorch | `export.py`, `parity.py`, `parity.mjs` |

A cache and a checkpoint name their columns and heads. A round may therefore add numbers and actions: older rows do not know
them. An action with fewer than 150 measured outcomes, or fewer than 15 that helped, stays silent and out of `weights.ts`. A
new family (rows that know a number round 1 did not have) counts more per row, or 800,000 older rows would drown it
(`--small`). `python rehearse.py` checks both with a made-up family; run it after a change to `train.py`.

What the data has to look like, learned the hard way:

- **Visits as short as real ones** (`--short`). In long visits nearly every write has been answered before on the page. A
  network trained on those alone never stopped a customer's first double order, and its test tables looked better for it.
- **Pages that did nothing yet** (`--bare`). A page made on the server has loaded nothing when its order button is pressed;
  no simulated app is that quiet, and the network took the silence for a sign that something was odd.
- **First writes count four times** (`--fresh 4`): there are few of them, and they are the ones that cost a customer money.
- **Repeated writes in quantity** (`--repeats`), weighted back to the share they have in ordinary visits when margins are
  fitted: the directories with every moment of a visit (`names`) say how often each kind happens (`natural` in the cache).
- **Five futures for a failure, up to three for the rest.** Whether a retry helps depends on what the server does next, which
  one future says by luck. The later ones are played where the first says that it matters what is done, also when it says
  that the action hurts: until round 2 only what helped was looked at again, and acting looked worse than it is.
- **A break is counted without luck** (`ends` in `cache.py`): a visit that ends right or wrong by the server's mood does so
  with the action as without.
- **The rules of the runtime that made it.** An action the runtime stops offering must leave the older rows too
  (`old_rules` and `old_merges` in `cache.py`, `--skip DIR:merge`), and so must names a generator got wrong
  (`--unname DIR:trigger`). Until 1.0.0 was done, the writes of two presses got one answer; in the recorded visits that
  merge fixed 22 and broke 9, and the merges of writes with one origin (a login renewed by several parts of a page) fixed 3
  and broke none. Of the latter only the renewal of a login is left: two equal rows of an import have one origin too. The
  press itself is asked about, when it comes less than 0.3 s after the one before it, and only then.
- **Rare moments are asked for by name.** `--triggers failure:w.look` labels only failed writes that are looked up before they
  are sent again. With `VISITOR_PACE=3` people count three times as slowly: at the usual pace nobody in the simulator who means
  it takes a second between two presses, and a network would learn that a slow press never is meant.
- **Pages as customers have them.** Of the real apps' visits, 60% run "as installed": one line, no store handed over, and
  GenClass has only what automatic state discovery finds (`realapps/README.md`). `sight` in the cache says it: `auto`; the
  others are `atoms` and `none`. `versus.py` has a table and a line of names for each. A directory from before this has no
  `auto`.
- **Sizes mean what was said.** `q.body` is the length of a request's body; for GraphQL only that of its variables. The
  query's text made five quick presses of a "+1" look like a double order.
- `LIVE` in `train.py` weights the kinds of moments by how often they come up in use. Ours is a file of nine shares from the
  anonymous telemetry's daily totals, and is not published: name one of your own with `LIVE_SHARES`, or it takes the shares
  of the simulated visits. No recording, page text or customer data is used.

The margins (`calibrate.py`): one budget for touching healthy moments and one for visits that end wrong because of an
action, both over all kinds of moments together, spent where they buy the most repair. The limit on
decisions that end worse holds for each kind of moment: at `balanced` 2% for failures, where something is broken already, 1%
for the others. All three are fitted on answers about left-out apps. Counting moments finds about four times as many
broken visits as playing whole visits (`CLUSTER`), so compare rounds by this count and believe only whole visits.

What is told has a budget of its own: false names per ordinary visit (`OWN`: 0.3, 1 and 3 in 100 visits), spent on the names
that are right most often. A name in a kind of moment that may be healthy is told only when it has a limit of its own; on
real apps "overload" about a request was right 11 times and wrong 13, while "failing" was nearly always right.

## The recipe and what each choice is worth

Measured on the rows of round 1 (130,074 with outcomes, 830,873 in all), only by answers about apps the network never saw,
2026-12-24. "Repairs" is the share of the improvement a perfect choice would bring in an ordinary visit, `heal` at
`balanced`, margins fitted without the app too. Another seed alone moves repairs by 1 to 2 points and real names by 1.

| Choice | Against | What came of it |
|---|---|---|
| Rows of real apps: a tenth of the weight of the decisions, three tenths of that of the names | a tenth of the names | real problems named (1% of the healthy named too) 35.6 to 42.5%, the simulator's 53.5 to 51.2%, repairs the same |
| | half of the names | real 43.3 to 42.5%, the simulator's 47.8 to 51.2% |
| A price on "nothing is wrong" (`price`) | margins alone | `guard` 1.9 to 3.5 of 100 repairs, `heal` 33.4 to 33.9, within the same limits |
| Second presses: a price of 50 of their own (`PRICE_OF`) | the common price | at one in 200 meant presses held back, 708 broken visits mended instead of 517, and 16 broken instead of 15 |
| Second presses: `k.once` and `k.count`, what the button's words say about being done once or again and again | without them | at the same margin 933 mended instead of 842, 34 broken instead of 36, meant presses held back 1.46% instead of 1.88% |
| Names of late answers from round 1's simulator left out (`--unname`: its rule was wrong) | with them | real late answers named 15.6 to 23.5% |
| All numbers | the 80 cheapest left out | `balanced` 31.7 to 33.0, `eager` 45.2 to 47.0, on real apps about 4 points (two seeds each); names the same; 262 instead of 217 KB |
| 6 bits a weight | full precision | within the noise of a seed, every kind of name |
| The text model's answers for the teachers (`TEXT`) | without | names +0 to 2 points, repairs the same: left out |
| New families count more (`--small .5`) | the same weight | 1,240 rows of a made-up family next to 800,000: 31 to 55% of its value, 38 to 87% of its problems named; 310 rows: 19 to 33%, 17 to 37%; older rows the same |

A new kind of moment therefore needs 1,500 rows with outcomes or more, from 50 apps or more.

Time on an M-series Mac with the graphics chip to itself: cache 17 s, teachers 34 s, students 20 s, folds 2.5 minutes,
gate 1 minute, export and parity 2 s; `columns` 10 minutes. The data takes the rest.

`gate.json` and `cols-1.0.0.json` are the margins and the numbers of version 1.0.0, whose caches and checkpoints did not name
them. `weights.ts` holds 1.2.0, written at 6 bits: 1.1.0, which runtime 1.0.0 shipped, with one row more.

## One number more, and nothing else changed

```bash
python extend.py <cache.npz> <base.pt> <out.pt> --new w.look [--fold k/5]
```

`extend.py` teaches a finished network a number that marks moments nobody was asked about before (it is 1 there and unknown
everywhere else). The number gets a row in the first layer, zero to begin with, and only that row is trained, on those moments. Every
other moment is answered as before, to the last digit, also in the file that ships, and the margins stay. It takes seconds and only
the rows that know the number (cut them out first: a whole cache takes 2 GB for each run). With `--fold` the base has to be the
network that was trained without that fold.

1.2.0 was made so. A whole round with the same rows was no better on apps left out and undid something: an order button
pressed twice 0.28 s apart sent two orders again. A seed does not explain it (five networks trained on the new rows let it through, the four of 1.0.0's
round that were checked did not), and what does was not found. So: a new sense first gets its own row; a whole round is for when the old
answers have to change.

A check that no table replaces: `packages/runtime/test/reflex-double-click.test.ts` presses a real order button twice.
It caught a network of 1.1.0 whose tables were all better and that let a plain double order through: the harm limit counted
luck (`worse` in `cache.py`), so the margin for presses had been set too high.

`demos/` and `compat/` are never read for training or tuning (AGENTS.md rule 4). Nothing in a round looks
at the exam rows either (split "test"): choose by the folds.
