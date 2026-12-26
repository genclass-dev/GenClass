"""A rehearsal for the day the new rows arrive: a made-up family with numbers and an action nobody has seen, next to all
old rows. Is it learned from few rows, does it leave the rest alone, and do heads without evidence stay silent?

  python rehearse.py make <cache.npz>[,...] <family.npz> [--rows 1500]
  python rehearse.py check <cache.npz>[,...],<family.npz> '<x>{k}.pt' [k ...]     after train.py --fold k/5 on both

The family: a feed sends a message the page may already have shown (`zz.same`), a while ago (`zz.gap`, seconds). Keeping it
back (as delivery/again) is right when it is the same one and came within 4 s, and does harm otherwise. A second new action
(press/skip) comes with 40 rows, too few to be trusted."""
from __future__ import annotations
import argparse
import numpy as np
from data import DIAG, PAIRS, PIX, TRIG, utility
from net import checkpoint, predict
from train import folds, load


def make(D, n, rng):
    """`n` deliveries of the simulator with two new numbers and measured outcomes of a new action, from n / 25 made-up apps."""
    ix = rng.choice(np.where((D["trig"] == TRIG.index("delivery")) & (D["split"] == 0) & ~D["real"])[0], n, replace=False); cx = rng.choice(np.where((D["trig"] == TRIG.index("failure")) & (D["split"] == 0) & (D["F"] > 0).any(1))[0], 40, replace=False); ix = np.concatenate([ix, cx]); m = len(ix)
    cols = [*D["cols"], "zz.same", "zz.gap"]; X = np.concatenate([D["X"][ix], np.full((m, 2), np.nan, np.float32)], 1); same = rng.random(n) < .5; gap = np.exp(rng.normal(np.log(4), 1, n)); X[:n, -2] = same; X[:n, -1] = np.where(rng.random(n) < .1, np.nan, gap); good = same & (gap < 4)
    G = np.full((m, len(PAIRS)), np.nan, np.float32); G[:n, PIX["delivery", "again"]] = np.where(good, 3, -2) + rng.normal(0, 1.5, n); G[n:, PIX["press", "skip"]] = rng.normal(2, 1, 40)
    off = np.zeros(G.shape, bool); off[:n, PIX["delivery", "again"]] = True; off[n:, PIX["press", "skip"]] = True; U = utility(G).astype(np.float32); app = rng.integers(0, max(1, n // 25), m)
    return dict(cols=np.array(cols), pairs=np.array(["/".join(p) for p in PAIRS]), X=X, G=G, U=U, W=np.where(np.isnan(G), np.nan, G <= -1).astype(np.float32), F=(off * 5).astype(np.int8), offered=off, BROKE=np.zeros(G.shape, bool), FIXED=np.zeros(G.shape, bool), get=np.ones(m, np.int8), trig=np.where(np.arange(m) < n, D["trig"][ix], TRIG.index("press")).astype(np.int8), split=np.zeros(m, np.int8),
                diag=np.concatenate([np.where(good, DIAG.index("duplicate"), 0), np.full(40, DIAG.index("failing"))]).astype(np.int8), seed=np.arange(m, dtype=np.int64), fam=np.array([f"rehearsal-{a}" for a in app]), feat=np.array(["zz"] * m), sight=np.array(["atoms"] * m), ids=np.array([f"zz-{i}" for i in range(m)]), src=np.zeros(m, np.int16), srcs=np.array(["rehearsal"]), natural=np.zeros((2, len(TRIG) + 1)))


def check(D, ck, ks):
    fam = np.char.startswith(D["fam"].astype(str), "rehearsal"); fold = folds(D); j = PIX["delivery", "again"]; got = []
    for k in ks:
        c = checkpoint(ck.replace("{k}", str(k))); ix = np.where(fam & (fold == k) & (D["trig"] == TRIG.index("delivery")))[0]; P, Q = predict(c, D, ix); u, g, p = D["U"][ix, j], D["G"][ix, j], P[:, j]
        for a in (("press", "skip"),):
            if c["alive"][PIX[a]] or np.isfinite(predict(c, D, np.where(D["trig"] == TRIG.index(a[0]))[0][:100])[0][:, PIX[a]]).any(): raise SystemExit(f"{'/'.join(a)} has a voice without evidence")
        act = (p > 0) & (Q.argmax(1) != 0); y = D["diag"][ix]; got.append((u[act].sum(), np.maximum(u, 0).sum(), (g[act] <= -1).sum(), len(ix), ((Q.argmax(1) == y) & (y > 0)).sum(), (y > 0).sum(), ((Q.argmax(1) != 0) & (y == 0)).sum(), (y == 0).sum()))
    s = np.sum(got, 0); print(f"apps of the made-up family left out: {100 * s[0] / s[1]:.0f}% of the possible value taken, {100 * s[2] / s[3]:.1f}% ended worse, {100 * s[4] / s[5]:.0f}% of the problems named, {100 * s[6] / s[7]:.1f}% of the healthy moments named; heads without evidence are silent"); return s


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("what", choices=["make", "check"]); p.add_argument("data"); p.add_argument("out"); p.add_argument("folds", nargs="*", type=int); p.add_argument("--rows", type=int, default=1500); a = p.parse_args(); D = load(a.data)
    if a.what == "make": z = make(D, a.rows, np.random.default_rng(5)); np.savez(a.out, **z); print(len(z["ids"]), "made-up moments of", len(set(z["fam"])), "apps")
    else: check(D, a.out, a.folds or [0])
