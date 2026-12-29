"""Rows (with measured outcomes, or only named) into one compact .npz per dataset, so that training never parses JSON twice.

  python cache.py <out.npz> [--gold DIR ...] [--names DIR ...] [--skip DIR:trigger,... ...] [--unname DIR:trigger,... ...]

Every number any row has becomes a column (`cols`, sorted); train.py's --drop-cols says which the network does not read. Per row and
action: G the mean gain over doing nothing, U the mean value of that gain (data.utility, per future: harm in one future of
five is not the harm of the mean), W the share of the futures that ended 1 or more worse, F the number of futures. BROKE and
FIXED: the visit ends right (wrong) without the action and wrong (right) with it (see `ends`).
`natural`: how many moments of each kind the --names directories hold (every moment of a visit) and in how many visits, a
directory only where that kind was not skipped; last the writes an equal one could answer, and the requests they are a share of."""
from __future__ import annotations
import argparse, glob, json, os
from multiprocessing import Pool
import numpy as np
from data import ACTIONS, DIAG, PAIRS, PASSIVE, PIX, SPLIT, TRIG, utility


def wrong(p):
    """What visits.ts calls a wrong end: the page or the server is not what it should be."""
    return p["final_client"] > .05 or p["final_server"] > .05


def old_rules(x, t, adv, sight):
    """Rows made before round 2 offered some actions that the runtime no longer offers there: they leave those rows."""
    x.pop("can.refresh", None)
    if sight == "none":  # nothing of the app's state was seen: "wrote nothing" said nothing
        x["a.stores"] = 0
        for k in ("f.wrote", "h.n"): x.pop(k, None)
    if t == "failure" and not x.get("q.get") and not x.get("q.key") and x.get("f.status") not in (429, 503):
        adv.pop("retry", None); x["can.retry"] = 0  # a write without a key goes out again only after an answer that says it was not taken on
    if t == "delivery" and not x.get("d.conflicts", 0):
        adv.pop("defer", None); x["can.defer"] = 0  # only what is on the page waits
        if "y.newer" in x and (not x.get("y.flips") or x.get("y.acts") or x.get("y.kept") or x.get("y.left")): adv.pop("discard", None)


def old_merges(x, adv, login):
    """Rows made before 1.0.0 was done: GenClass still gave equal writes one answer. Now only the renewals of a login that
    ran out are merged (`login`: the app has one, and nothing else in it was ever sent twice by one cause); that a write is a
    repeat, the network is told on its own (t.repeat)."""
    if x.get("t.n") and "t.repeat" not in x: x["t.repeat"] = x.get("can.coalesce", 0)
    if not x.get("q.get") and not (login and x.get("t.sameRoot")): adv.pop("coalesce", None); x["can.coalesce"] = 0


def late_press(x):
    """Whether the runtime still asks about this press, and `k.slow` where it came 0.3 s or more after the first. The rows of
    1.2.0 were made while it asked on every button that does not count, step or take back; now (second.ts, `settles`) only on
    one that sends a form or says that it is done once."""
    if "k.slow" in x or x.get("k.hold") or x.get("k.skips") or x.get("k.gap", 0) < np.log1p(300) - 1e-4: return True
    x["k.slow"] = 1
    return bool(x.get("k.submit") or (x.get("k.once") and not x.get("k.count"))) and not any(x.get(f"k.{k}") for k in ("plus", "minus", "digit", "step", "undo"))


def ends(w0, w1):
    """How far the action breaks and repairs the visit. A visit whose end hangs on the server's mood ends right or wrong by
    luck, with the action as without: counted one future at a time, that looks like a break as often as like a repair. So
    each future is counted on the side the others are on: luck comes out as nothing, what the action does as itself."""
    d = np.subtract(w1, w0, dtype=float)
    if len(d) < 2: return float(d[0] > 0), float(d[0] < 0)
    o = np.sign(d.sum() - d); return float((d * (o > 0)).mean()), float((-d * (o < 0)).mean())


def worse(g, t):
    """The share of the futures that end at least 1 worse. For a press as `ends` counts: after a press that is not passed on
    the page asks for less, so everything later in the visit meets the network at another moment, for better as often as for
    worse. Counted singly, a judge who knows which presses were meant would do harm in 0.75% of them."""
    if t != "press" or len(g) < 2: return (g <= -1).mean()
    return (((g <= -1).astype(float) - (g >= 1)) * (g.sum() - g < 0)).mean()


def parse(arg):
    f, kind, skip, unname, src = arg; out = []; V = []; at = {}; loop = {}; seen = np.zeros(len(TRIG)); merge = 0
    for line in open(f, "rb"):
        r = json.loads(line)
        if "features" not in r: continue
        m = r["meta"]; t = m["trigger"]; x = r["features"]
        if t not in PASSIVE or t in skip or (t == "press" and not late_press(x)): continue
        cf = m.get("cost_futures"); adv = {}; end = {}; ew = m.get("ends_wrong")
        if cf:
            base = cf[PASSIVE[t]]; cp = m.get("cost_parts") or {}
            if not ew: ew = {a: [wrong(c)] for a, c in cp.items()}  # (rows made before round 2: the first future only)
            for a, xs in cf.items():
                if a != PASSIVE[t] and (t, a) in PIX:
                    g = np.subtract(base, xs); adv[a] = (g.mean(), utility(g).mean(), worse(g, t), len(g))
                    if a in ew and PASSIVE[t] in ew: end[a] = ends(ew[PASSIVE[t]], ew[a])
        else:
            if m.get("diagnosis") not in DIAG or r["split"] == "test": continue
            adv = {a: None for a in m.get("actions", []) if (t, a) in PIX}
            k = (m["seed"], t, m.get("subject_feature"), m.get("diagnosis")); loop[k] = loop.get(k, 0) + 1
            if loop[k] > 12: continue  # an app that crashes in a loop, or polls a dead server, says the same thing hundreds of times
            if kind == "names": seen[TRIG.index(t)] += 1
        if t == "request": old_merges(x, adv, "auth" in (m.get("program_family") or r.get("family", "")))
        if "a.stores" not in x: old_rules(x, t, adv, m.get("sight"))
        if "merge" in skip and t == "request" and not x.get("q.get"): adv.pop("coalesce", None); x["can.coalesce"] = 0  # DIR:merge: the runtime merged writes by other rules then
        if kind == "names" and not cf: merge += t == "request" and not x.get("q.get") and "coalesce" in adv
        V.append([(at.setdefault(k, len(at)), z) for k, z in x.items()])
        d = m.get("diagnosis"); out.append((r["id"], t, SPLIT[r["split"]], adv, end, DIAG.index(d) if d in DIAG and t not in unname else -1, int(m["seed"]), m.get("program_family") or r.get("family", ""), m.get("subject_feature") or "", m.get("sight") or "atoms", src))
    M = np.full((len(V), len(at)), np.nan, np.float32)
    for i, v in enumerate(V):
        for j, z in v: M[i, j] = z
    return out, M, list(at), seen, merge


def main():
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--gold", nargs="*", default=[]); p.add_argument("--jobs", type=int, default=5)
    p.add_argument("--names", nargs="*", default=[], help="DIRs of whole visits without measured costs: they teach the names only, and how often each kind of moment comes")
    p.add_argument("--skip", nargs="*", default=[], help="DIR:trigger,... leaves those decisions of that directory out: made by an older build"); p.add_argument("--unname", nargs="*", default=[], help="DIR:trigger,... keeps their costs but not their names: labelled by a rule that was wrong")
    a = p.parse_args(); per = lambda xs: {k: set(v.split(",")) for k, v in (x.rsplit(":", 1) for x in xs)}; skip, un = per(a.skip), per(a.unname); dirs = [(d, "gold") for d in a.gold] + [(d, "names") for d in a.names]
    files = [(f, kind, skip.get(d, set()), un.get(d, set()), i) for i, (d, kind) in enumerate(dirs) for f in sorted(glob.glob(os.path.join(d, "parts", "part-*.*.jsonl")))]
    for d, _ in dirs:
        if not glob.glob(os.path.join(d, "parts", "part-*.*.jsonl")): raise SystemExit(f"no rows in {d}")
    with Pool(a.jobs) as pool: got = pool.map(parse, files, chunksize=4)
    cols = sorted({c for g in got for c in g[2]}); at = {c: i for i, c in enumerate(cols)}; n = sum(len(g[0]) for g in got); X = np.full((n, len(cols)), np.nan, np.float32); i = 0
    for g in got:
        if len(g[0]): X[i:i + len(g[0]), [at[c] for c in g[2]]] = g[1]; i += len(g[0])
    rows = [r for g in got for r in g[0]]; count = [(f[4], g[3], g[4]) for f, g in zip(files, got)]; del got
    G = np.full((n, len(PAIRS)), np.nan, np.float32); U = G.copy(); W = G.copy(); F = np.zeros((n, len(PAIRS)), np.int8); offered = np.zeros((n, len(PAIRS)), bool); BROKE = np.zeros((n, len(PAIRS)), np.float32); FIXED = BROKE.copy(); visits = set()
    for i, (_, t, _, adv, end, *_, sd, _, _, _, src) in enumerate(rows):
        for ac, v in adv.items():
            j = PIX[t, ac]; offered[i, j] = True
            if v: G[i, j], U[i, j], W[i, j], F[i, j] = v
            if ac in end: BROKE[i, j], FIXED[i, j] = end[ac]
        if dirs[src][1] == "names": visits.add((src, sd))
    nat = np.zeros((2, len(TRIG) + 1)); many = np.bincount([s for s, _ in visits], minlength=len(dirs)); req = TRIG.index("request")
    for s, (d, kind) in enumerate(dirs):
        if kind != "names": continue
        no = skip.get(d, set()); seen = sum((c for i, c, _ in count if i == s), np.zeros(len(TRIG))); k = np.array([t not in no for t in TRIG]); nat[0, :-1] += seen * k; nat[1, :-1] += many[s] * k
        if k[req] and "merge" not in no: nat[0, -1] += sum(c for i, _, c in count if i == s); nat[1, -1] += seen[req]
    z = list(zip(*rows)); get = X[:, at["q.get"]] == 1 if "q.get" in at else np.ones(n, bool)
    np.savez(a.out, cols=np.array(cols), pairs=np.array(["/".join(p) for p in PAIRS]), X=X, G=G, U=U, W=W, F=F, offered=offered, BROKE=BROKE, FIXED=FIXED, get=get.astype(np.int8), trig=np.array([TRIG.index(t) for t in z[1]], np.int8), split=np.array(z[2], np.int8), diag=np.array(z[5], np.int8), seed=np.array(z[6], np.int64),
             fam=np.array(z[7]), feat=np.array(z[8]), sight=np.array(z[9]), ids=np.array(z[0]), src=np.array(z[10], np.int16), srcs=np.array([d for d, _ in dirs]), natural=nat)
    print(n, "rows", len(cols), "columns", int((F > 0).any(1).sum()), "with costs;", len(visits), "ordinary visits,", " ".join(f"{t} {v / n:.2f}" if n else f"{t} ?" for t, v, n in zip(TRIG, *nat)), "a visit")


if __name__ == "__main__":
    main()
