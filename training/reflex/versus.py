"""Two networks with their margins on the same moments: what each repairs, breaks and names, by kind of moment, by family that
is new this round and on real apps (these also by what the runtime saw of the app's state: "atoms", "none", "auto" for a page
with the one line and nothing handed over), and whether the difference is more than luck (apps drawn again 1,000 times, both
networks on the same draw).

  python versus.py <cache.npz>[,...] <A> <B> [--level balanced] [--mode heal] [--exam]

A and B are either '<x>.oof.npz' (a pattern in quotes: answers about apps left out; the margins are fitted without them too) or
<ckpt.pt>:<gate.json>. Checkpoints saw the training apps: they are only judged on the exam rows (split "test"), with --exam.
That is for the end of a round and once; nothing may be chosen by it."""
from __future__ import annotations
import argparse
import numpy as np
from calibrate import Rows, cross, draws, flipped, name_gate, named, names_of_gate, of_gate, oof, sums, stats, upper
from data import TRIG
from net import predict
from train import folds, group, load


def main():
    p = argparse.ArgumentParser(); A = p.add_argument; A("data"); A("a"); A("b"); A("--level", default="balanced", choices=["cautious", "balanced", "eager"]); A("--mode", default="heal", choices=["guard", "heal"]); A("--exam", action="store_true"); A("--no-price", action="store_true"); A("--real-names", type=float, default=.5); a = p.parse_args()
    D = load(a.data); part = D["split"] == 2 if a.exam else D["split"] != 2; got = []
    for x in (a.a, a.b):
        if x.endswith(".oof.npz"):
            if a.exam: raise SystemExit("the exam needs <ckpt.pt>:<gate.json>")
            got.append((*oof(D, [x]), None))
        else:
            if not a.exam: raise SystemExit("a checkpoint saw these apps: give its .oof.npz files, or --exam")
            import json; ck, g = x.rsplit(":", 1); ix = np.where(part)[0]; p_, q_ = predict(ck, D, ix); P = np.full((len(part), p_.shape[1]), np.nan); Q = np.full((len(part), q_.shape[1]), np.nan); P[ix], Q[ix] = p_, q_; g = json.load(open(g)); got.append((P, Q, part, g.get("profiles", {}).get(a.level, g)))
    has = got[0][2] & got[1][2] & part; ix = np.where(has & (D["F"] > 0).any(1))[0]; kn = np.where(has & (D["diag"] >= 0))[0]; fold = folds(D); every, fam = np.unique(D["fam"], return_inverse=True); n = len(every); fams = group(D); per = None; f, R, N = [], [], []
    for P, Q, _, g in got:
        r = Rows(D, ix, P[ix], Q[ix], per=per); per = r.per; R.append(r); q, y, t, re_, fl = Q[kn], D["diag"][kn], D["trig"][kn].astype(int), D["real"][kn], flipped(D, kn)
        if g is None:
            f.append(cross(r, fold[ix], a.level, not a.no_price, (a.mode,))[0][a.mode]); m = np.zeros(len(kn), bool)
            for k in np.unique(fold[kn]): s = fold[kn] == k; m |= s & named(q, t, fl, name_gate(q[~s], y[~s], t[~s], re_[~s], fl[~s], a.level, a.real_names))
        else: f.append(r.fired(of_gate(g, a.mode), a.mode)); m = named(q, t, fl, names_of_gate(g))
        N.append((m, q.argmax(1) == y))
    W = draws(fam[ix], R[0].real, n); rng = np.random.default_rng(1); used = np.unique(fam[kn]); Wn = np.zeros((1000, n), np.float32)
    for g in (True, False):
        s = np.unique(fam[kn][re_ == g])
        for b in range(1000 if len(s) else 0): Wn[b, s] = np.bincount(rng.integers(0, len(s), len(s)), minlength=len(s))
    rg = lambda v: f"({np.percentile(v, 2.5):+.2f} to {np.percentile(v, 97.5):+.2f})"; NAMES = ((0, "improvement taken %"), (7, ".. in an ordinary visit %"), (2, "healthy touched %"), (3, "ended 1+ worse %"), (4, "right to wrong, visits in 1,000"), (5, "wrong to right, visits in 1,000"), (6, "acts per 1,000 moments"))
    print(f"{a.mode} {a.level}, {len(ix)} decisions, {len(kn)} names, {len(np.unique(fam[ix]))} kinds of apps{' (the exam)' if a.exam else ' left out of training'}")
    def table(nm, k):
        s = [sums(R[i].of(k), f[i][k], a.mode, fam[ix][k], n) for i in (0, 1)]; v = [stats(x.sum(0)) for x in s]; b = [stats(W @ x) for x in s]; print(f"\n{nm}: {k.sum()} decisions".ljust(48) + f"{'A':>8s}{'B':>8s}   B - A")
        for j, l in NAMES: print(f"  {l:38s}{v[0][j]:8.2f}{v[1][j]:8.2f}   {v[1][j] - v[0][j]:+.2f} {rg((b[1] - b[0])[:, j])}")
    table("all", np.ones(len(ix), bool)); table("real apps", R[0].real) if R[0].real.any() else None
    see = D["sight"].astype(str); sights = [(f"real, sight {s}", D["real"] & (see == s)) for s in np.unique(see[D["real"] & part])]
    for nm, m in sights:
        if m[ix].sum() >= 40: table(nm, m[ix])
    print("\nimprovement taken, by kind of moment            A       B   B - A")
    cut = [(TRIG[t_], R[0].t == t_) for t_ in range(len(TRIG))] + [("new: " + g, m[ix]) for g, m in fams]
    for nm, k in cut:
        if k.sum() < 40: continue
        s = [sums(R[i].of(k), f[i][k], a.mode, fam[ix][k], n) for i in (0, 1)]; v = [stats(x.sum(0)) for x in s]; b = [stats(W @ x) for x in s]; print(f"  {nm:36s}{int(k.sum()):7d}{v[0][0]:8.1f}{v[1][0]:8.1f}   {v[1][0] - v[0][0]:+.1f} {rg((b[1] - b[0])[:, 0])}   ended 1+ worse {v[0][3]:.2f} {v[1][3]:.2f}")
    print("\nproblems named rightly %                        A       B   B - A" + " " * 24 + "healthy named %")
    bad, ok = y > 0, y == 0
    def line(nm, k):
        if (bad & k).sum() < 20: return
        x = [np.stack([np.bincount(fam[kn], bad & k & m & r, n), np.bincount(fam[kn], bad & k, n), np.bincount(fam[kn], ok & k & m, n), np.bincount(fam[kn], ok & k, n)], 1) for m, r in N]; v = [100 * z.sum(0)[[0, 2]] / np.maximum(z.sum(0)[[1, 3]], 1) for z in x]; b = [Wn @ z for z in x]; d = [100 * z[:, 0] / np.maximum(z[:, 1], 1) for z in b]; print(f"  {nm:36s}{int((bad & k).sum()):7d}{v[0][0]:8.1f}{v[1][0]:8.1f}   {v[1][0] - v[0][0]:+.1f} {rg(d[1] - d[0])}".ljust(82) + f"{v[0][1]:6.2f}{v[1][1]:6.2f}")
    line("all", bad | ok); line("real apps", re_); line("simulator", ~re_); line("flips that were seen", fl); [line(f"{'real ' if r else ''}{TRIG[i]}", (t == i) & (re_ == r)) for r in (True, False) for i in range(len(TRIG))]; [line("new: " + g, m[kn]) for g, m in fams]; [line(nm, m[kn]) for nm, m in sights]


if __name__ == "__main__":
    main()
