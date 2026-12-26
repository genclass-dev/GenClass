"""Which numbers the network can do without: writes a list for train.py --drop-cols.

  python select_cols.py <cache.npz>[,...] <drop.json> '<x>{k}.pt' [--n 76] [--keep a.b,c.d]

Every fold's network answers about apps it never saw, with one number after the other hidden (an unknown number is something
the network knows, train.py --fdrop). What that costs is measured in cells, not on average: each name of each kind of moment,
on real apps and in the simulator apart, and the value of the decisions of each kind of moment. A number's cost is that of
the cell it hurts most: an average gives away "duplicate" at an inconsistency (0.3% of all moments) for nothing. The cheapest
go, a few at a time, and the rest is measured again without them: of two numbers that say the same one can go, not both.
Numbers that are new this round stay: they are known in few rows yet. Train again without the list and look at every kind of
name (versus.py) before believing it."""
from __future__ import annotations
import argparse, json, time
import numpy as np, torch
from data import DIAG, PAIRS, TRIG
from net import Net, checkpoint, on_device
from train import FIRST, folds, load

PER, LEAST = 250, 40  # rows a cell is measured on, and the fewest that make one


def sample(D, rng):
    """Rows of every cell, and the cell sums: [(name, rows, kind)], kind "name" or "act"."""
    ok = D["split"] != 2; cells = []
    for i, t in enumerate(TRIG):
        for r in (True, False):
            for d, n in enumerate(DIAG):
                ix = np.where(ok & (D["trig"] == i) & (D["real"] == r) & (D["diag"] == d))[0]
                if len(ix) >= LEAST and len(np.unique(D["fam"][ix])) >= 4: cells.append((f"{t} {n}{' (real)' if r else ''}", rng.permutation(ix)[:PER * (4 if d == 0 else 1)], "name"))
            ix = np.where(ok & (D["trig"] == i) & (D["real"] == r) & (D["F"] > 0).any(1))[0]
            if len(ix) >= 300: cells.append((f"{t} decisions{' (real)' if r else ''}", rng.permutation(ix)[:3000], "act"))
    return cells


def main():
    p = argparse.ArgumentParser(); A = p.add_argument; A("data"); A("out"); A("ck"); A("--n", type=int, default=76); A("--step", type=int, default=8); A("--keep", default=""); a = p.parse_args(); t0 = time.time()
    D = load(a.data); rng = np.random.default_rng(0); fold = folds(D); cells = sample(D, rng); rows = np.unique(np.concatenate([c[1] for c in cells])); at = {r: i for i, r in enumerate(rows)}; dev = "mps" if torch.backends.mps.is_available() else "cpu"
    C = [checkpoint(a.ck.replace("{k}", str(k))) for k in range(5)]; cols = C[0]["cols"]; gone = [j for j, c in enumerate(cols) if not any(x["keep"][j] for x in C)]; new = {c for c in cols if c not in FIRST}; fixed = set(filter(None, a.keep.split(","))) | new; pick = [D["cols"].index(c) if c in D["cols"] else -1 for c in cols]
    X = D["X"][rows][:, np.maximum(pick, 0)]; X[:, np.array(pick) < 0] = np.nan; X = torch.tensor(X, device=dev); T = torch.tensor(D["trig"][rows].astype(np.int64), device=dev); Y = torch.tensor(D["diag"][rows].astype(np.int64), device=dev); U = np.nan_to_num(D["U"][rows], nan=-1e4)
    alive = np.all([c["alive"] for c in C], 0); U[:, ~alive] = -1e4; U = torch.tensor(U, device=dev); nets = []
    for c in C:
        m = Net(c["din"], tuple(map(int, c["h"].split(","))), 0, len(c["pairs"])); m.load_state_dict(c["state"]); m.eval().to(dev)
        class E: mid, scale, keep, edges = c["mid"], c["scale"], c["keep"], c["edges"]
        nets.append((m, on_device(E, dev), torch.tensor(c["sd"], device=dev)))
    of = [torch.tensor(np.where(fold[rows] == k)[0], device=dev) for k in range(5)]; G = torch.zeros((len(rows), 2), device=dev)
    idx = [torch.tensor([at[r] for r in c[1]], device=dev) for c in cells]; kind = [c[2] for c in cells]; stake = torch.stack([torch.where(U > -1e3, U, 0).clamp(min=0).amax(1)[i].mean() if k == "act" else torch.tensor(1.0, device=dev) for i, k in zip(idx, kind)])
    def cost(hide):
        """Per cell: how wrong the names are (their surprise, at most 4) or what share of the improvement is not expected."""
        with torch.no_grad():
            for (m, enc, sd), i in zip(nets, of):
                x = X[i]; x[:, hide] = torch.nan; g, d = m(enc(x, T[i])); s = torch.where(U[i] > -1e3, g * sd, torch.full_like(g, -1e4)); q = torch.softmax(torch.cat([torch.zeros(len(i), 1, device=dev), s], 1), 1); G[i, 0] = -torch.log_softmax(d, 1).gather(1, Y[i].clamp(min=0)[:, None])[:, 0].clamp(min=-4); G[i, 1] = -(q[:, 1:] * torch.where(U[i] > -1e3, U[i], 0)).sum(1)
            return torch.stack([G[i, 0].mean() if k == "name" else G[i, 1].mean() / b.clamp(min=.05) for i, k, b in zip(idx, kind, stake)])
    left = [j for j in range(len(cols)) if j not in gone and cols[j] not in fixed]; hide = list(gone); base = cost(hide); print(f"{len(rows)} moments in {len(cells)} cells, {len(left)} numbers to choose from, {len(new)} new ones stay, {len(gone)} not read anyway", flush=True)
    while len(hide) - len(gone) < a.n:
        got = torch.stack([(cost(hide + [j]) - base) for j in left]); worst, where = got.max(1); o = torch.argsort(worst).cpu().numpy(); take = o[:min(a.step, a.n - len(hide) + len(gone))]
        # one step may cost no cell more than two hundredths by the single measurements: what hides behind another shows next time
        spent, done = {}, []
        for i in take:
            w = int(where[i]); v = max(0.0, float(worst[i]))
            if done and spent.get(w, 0) + v > .02: continue
            spent[w] = spent.get(w, 0) + v; done.append(i)
        hide += [left[i] for i in done]; now = cost(hide); c = int((now - base).argmax()); print(f"{len(hide) - len(gone):3d} out after {time.time() - t0:.0f} s: {' '.join(cols[left[i]] for i in done)} | the worst cell so far: {cells[c][0]} +{float((now - base)[c]):.3f}", flush=True); left = [j for i, j in enumerate(left) if i not in done]
    now = cost(hide); o = torch.argsort(now - base, descending=True)[:8].cpu().numpy(); print("cells that lose most, before training again:", ", ".join(f"{cells[i][0]} +{float((now - base)[i]):.3f}" for i in o)); json.dump(sorted(cols[j] for j in hide), open(a.out, "w"), indent=0)


if __name__ == "__main__":
    main()
