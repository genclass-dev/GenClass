"""Teaches a finished Reflex network a number it does not read yet, and changes nothing else.

  python extend.py <cache.npz>[,...] <base.pt> <out.pt> --new w.look,k.slow [--fold k/5]

Every other weight stays what it was. A new number gets one row in the first layer, zero to begin with, and only these rows are
trained, on the moments that know the number. Where a number is unknown its row adds nothing, so every other moment is
answered exactly as by the base (6 bits a weight, one scale per row: also in the file that ships). For numbers that are 1 or
unknown and mark moments nobody was asked about before; the margins stay those of the base. Same target, same loss as train.py.
With --fold, <base.pt> has to be a network trained without that fold; what is said about the apps left out goes to
<out>.oof.npz. The exam rows (split "test") are never read."""
from __future__ import annotations
import argparse, time
import numpy as np, torch, torch.nn.functional as F
from data import DIAG, PAIRS, TRIG, by_pair
from net import Net, checkpoint, encode, predict
from train import LIVE, folds, load


def widen(c, new):
    """The checkpoint with `new` numbers at the end of what it reads: weight 0, so it says what it said."""
    k = int(c["keep"].sum()); A = c["state"]["a.weight"]; n = len(new); z = torch.zeros(A.shape[0], n); o = dict(c); more = lambda v, x: np.concatenate([v, np.full(n, x, v.dtype)])
    assert not set(new) & set(c["cols"]), "the base knows it already"
    o["cols"] = [*c["cols"], *new]; o["keep"] = more(c["keep"], True); o["mid"] = more(c["mid"], 0); o["scale"] = more(c["scale"], 1); o["din"] = c["din"] + 2 * n
    o["state"] = {**c["state"], "a.weight": torch.cat([A[:, :k], z, A[:, k:2 * k], z, A[:, 2 * k:]], 1)}; return o, slice(k, k + n)


def main():
    p = argparse.ArgumentParser(); A = p.add_argument; A("data"); A("base"); A("out"); A("--new", required=True); A("--fold", default=""); A("--steps", type=int, default=300); A("--lr", type=float, default=.01); A("--decay", type=float, default=.01, help="what the size of a new row costs: with few rows it stays near what the base says")
    A("--diag", type=float, default=.3); A("--stake", type=float, default=.5); A("--real", type=float, default=.3, help="share of the weight that rows of real apps get"); A("--trace", action="store_true", help="print the loss on the apps left out as it goes"); a = p.parse_args(); t0 = time.time(); torch.manual_seed(0)
    new = a.new.split(","); D = load(a.data, ("S",)); at = {n: i for i, n in enumerate(D["cols"])}; c, where = widen(checkpoint(a.base), new); V = np.stack([D["X"][:, at[n]] for n in new], 1); has = np.isfinite(V).any(1) & (D["split"] != 2); assert set(np.unique(V[np.isfinite(V)])) <= {0.0, 1.0}, "only for numbers that are 1 or unknown"
    out = np.zeros(len(has), bool)
    if a.fold: k_, n_ = map(int, a.fold.split("/")); out = folds(D, n_) == k_
    assert list(c["triggers"]) == TRIG, "the base counts fewer kinds of moment: its columns are elsewhere"
    assert not a.fold or c["args"].get("fold") == a.fold, "the base has seen the apps this fold leaves out"
    ix = np.where(has)[0]; X = np.full((len(ix), len(c["cols"])), np.nan, np.float32); got = [i for i, n in enumerate(c["cols"]) if n in at]; X[:, got] = D["X"][ix][:, [at[c["cols"][i]] for i in got]]
    x = torch.tensor(encode(X, D["trig"][ix], c["mid"], c["scale"], c["keep"], c["edges"])[:, :c["din"]]); m = Net(c["din"], tuple(map(int, c["h"].split(","))), 0, len(c["pairs"])); m.load_state_dict(c["state"]); m.eval(); [q.requires_grad_(False) for q in m.parameters()]
    with torch.no_grad(): h0 = m.a(x)
    v = x[:, where]; R = torch.zeros(len(new), h0.shape[1], requires_grad=True); sd = torch.tensor(np.asarray(c["sd"], np.float32)); pi = [PAIRS.index(q) if q in PAIRS else -1 for q in c["pairs"]]
    U = np.where(np.array(pi) >= 0, D["U"][ix][:, np.maximum(pi, 0)], np.nan); M = ~np.isnan(U) & c["alive"]; dg = torch.tensor(D["diag"][ix].astype(np.int64)); real = D["real"][ix]; fut = np.nan_to_num(D["F"][ix]).max(1); which = np.nan_to_num(V[ix]).argmax(1)
    w = (1 + np.abs(np.where(M, U, 0)).max(1)) ** a.stake * M.any(1) / (1 - .5 * (1 - 1 / np.maximum(fut, 1))); nw = (D["diag"][ix] >= 0).astype(float); tr = ~out[ix]
    for j in range(len(new)):  # every number has the same say, and in it real apps their share
        for z in (w, nw):
            r, s = tr & (which == j) & real, tr & (which == j) & ~real; f = a.real if s.any() else 1
            for g, share in ((r, f), (s, 1 - f)):
                if z[g].sum(): z[(which == j) & (real if g is r else ~real)] *= share / z[g].sum()
    Y, Mt, w, nw = (torch.tensor(q, dtype=torch.float32) for q in (np.where(M, U, 0), M, w, nw)); low = lambda s, k: torch.where(k > 0, s, torch.full_like(s, -1e4)); zero = torch.zeros(len(ix), 1); want = torch.softmax(torch.cat([zero, low(Y, Mt)], 1), 1)
    def loss(R, k):
        h = F.relu(h0 + v @ R); h = F.relu(m.b(h)); h = h + F.relu(m.c(h)) if m.c.in_features == m.c.out_features else F.relu(m.c(h)); g, d = m.gain(h) * sd, m.diag(h)
        lp = F.log_softmax(torch.cat([zero, low(g, Mt)], 1), 1).clamp(min=-60); return -((want * lp).sum(1) * w)[k].sum() / w[k].sum() * len(new), -(F.log_softmax(d, 1).gather(1, dg.clamp(min=0)[:, None])[:, 0] * nw)[k].sum() / nw[k].sum() * len(new)
    tr, te = torch.tensor(tr), torch.tensor(~tr if (~tr).any() else tr); opt = torch.optim.Adam([R], a.lr); say = []
    for n in range(a.steps + 1):
        if n % 50 == 0 or n == a.steps:
            with torch.no_grad(): say.append((n, *(float(q) for q in loss(R, tr)), *(float(q) for q in loss(R, te))))
        if n == a.steps: break
        x_, y_ = loss(R, tr); l = x_ + a.diag * y_ + a.decay * (R ** 2).sum(); opt.zero_grad(); l.backward(); opt.step()
    if a.trace: print("step, learned from: preference, name; left out: preference, name"); [print(f"{q[0]:5d}  {q[1]:.4f} {q[2]:.4f}   {q[3]:.4f} {q[4]:.4f}") for q in say]
    c["state"]["a.weight"][:, where] = R.detach().T; c["pairs"] = ["/".join(q) for q in c["pairs"]]; c["extended"] = dict(new=new, base=a.base.rsplit("/", 1)[-1], rows={n: int((tr.numpy() & (which == j)).sum()) for j, n in enumerate(new)}, args=vars(a)); torch.save(c, a.out)
    if a.fold: j = np.where((D["split"] != 2) & out)[0]; P, Q = predict(a.out, D, j); np.savez(a.out + ".oof.npz", ids=D["ids"][j], P=P, Q=Q, pairs=["/".join(q) for q in PAIRS])
    print(f"{c['extended']['rows']} rows, loss of the preferences {say[0][1]:.4f} to {say[-1][1]:.4f}{f', on the apps left out {say[0][3]:.4f} to {say[-1][3]:.4f}' if a.fold else ''}; done after {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
