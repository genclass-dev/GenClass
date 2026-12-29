"""Trains the Reflex network on measured outcomes and writes a checkpoint.

  python train.py <cache.npz>[,<more.npz>] <out.pt> --size teacher|student [--soft soft.npz] [--drop-cols drop.json] [--fold k/5] [--seed 0]

Target per (kind of moment, action): how much better the app ended than when nothing was done, from forcing both in the same
visit (one future or several). Harm counts LAM times as much as help, so the network learns the value of acting for somebody
who minds a broken page more than a missed repair. It learns the preference between the offered actions, p ~ exp(value), and
the name of the moment. A student also learns from the mean answer of the teachers (soft.py). The exam rows (split "test") are
never read here: versus.py does that, once."""
from __future__ import annotations
import argparse, json, math, os, time, zlib
import numpy as np, torch, torch.nn.functional as F
from data import CLIP, DIAG, LAM, PAIRS, PAIRS_1, PIX, TRIG, by_pair, utility
from net import Encode, Net, on_device, checkpoint

# Shares of the kinds of moments in an ordinary visit of round 1, and how often each comes up in use: a JSON file of the same
# form named by LIVE_SHARES (ours is not published; without one, the shares of round 1)
NATURAL = {"request": .452, "failure": .330, "error": .027, "delivery": .061, "mutation": .074, "transition": .015, "inconsistency": .005, "stall": .037, "press": .04}
LIVE = json.load(open(os.environ["LIVE_SHARES"])) if os.environ.get("LIVE_SHARES") else NATURAL
SIZE = {"teacher": dict(h="512,256,256", epochs=12, bs=512, nb=1536, drop=.15, fdrop=.05, diag=1.0, tce=0.0, tw=0.0), "student": dict(h="256,128,128", epochs=5, bs=2048, nb=0, drop=.05, fdrop=.02, diag=.3, tce=3.0, tw=3.0)}
MIN_ROWS, MIN_HELP = 150, 15  # a head that saw fewer measured outcomes, or fewer that helped, stays silent
FIRST = json.load(open(__file__.rsplit("/", 1)[0] + "/cols-1.0.0.json")) if "/" in __file__ else json.load(open("cols-1.0.0.json"))


def isotonic(x, y, bins=24):
    """Monotone mean of y over quantile bins of x (pool adjacent violators), linear between bin centres."""
    o = np.argsort(x); parts = np.array_split(o, bins); cx = [float(x[q].mean()) for q in parts]; v = [[float(np.mean(y[q])), len(q)] for q in parts]; st = []
    for m, n in v:
        st.append([m, n, 1])
        while len(st) > 1 and st[-2][0] > st[-1][0]:
            m2, n2, c2 = st.pop(); m1, n1, c1 = st.pop(); st.append([(m1 * n1 + m2 * n2) / (n1 + n2), n1 + n2, c1 + c2])
    ys = [m for m, _, c in st for _ in range(c)]
    return lambda q: np.interp(q, cx, ys)


def load(paths, skip=("S",)):
    """Caches (cache.py) as one, columns joined by name; those of round 1 are read too."""
    zs = [np.load(p, allow_pickle=False) for p in paths.split(",")]; names = [[str(c) for c in z["cols"]] if "cols" in z.files else FIRST for z in zs]; cols = names[0] if all(n == names[0] for n in names) else sorted(set().union(*names)); at = {c: i for i, c in enumerate(cols)}
    n = [len(z["trig"]) for z in zs]; X = np.full((sum(n), len(cols)), np.nan, np.float32); i = 0; parts = []
    for z, nm in zip(zs, names):
        k = len(z["trig"]); x = z["X"]
        if nm == cols: X[i:i + k] = x
        else: X[i:i + k, [at[c] for c in nm]] = x
        i += k; pairs = [str(p) for p in z["pairs"]] if "pairs" in z.files else PAIRS_1; d = {}
        for f in z.files:
            if f in ("X", "cols", "pairs", "srcs", "natural", *skip): continue
            d[f] = by_pair(z[f], pairs, np.nan if z[f].dtype.kind == "f" else 0) if z[f].ndim == 2 and f != "TD" else z[f]
        g = d["G"]
        if "U" not in d: d["U"] = utility(g).astype(np.float32); d["W"] = np.where(np.isnan(g), np.nan, g <= -1).astype(np.float32); d["BROKE"] = np.zeros(g.shape, bool); d["FIXED"] = d["BROKE"]
        d.setdefault("sight", np.full(k, "?"))  # what the runtime saw of the app's state; caches of round 1 do not say
        d["natural"] = z["natural"] if "natural" in z.files and z["natural"].ndim == 2 else np.zeros((2, len(TRIG) + 1)); d["natural"] = np.insert(d["natural"], [d["natural"].shape[1] - 1] * (len(TRIG) + 1 - d["natural"].shape[1]), 0, 1); parts.append(d)  # (one from before a kind of moment was known counted none of it)
    D = {f: np.concatenate([p[f] for p in parts]) for f in parts[0] if f != "natural" and all(f in p for p in parts)}; D["natural"] = sum(p["natural"] for p in parts); D["X"] = X; D["cols"] = cols
    D["real"] = np.char.startswith(D["ids"].astype(str), "real-"); return D


def group(D):
    """The families a round adds, [(name, its rows)]: a kind of moment and the first part of the name of numbers round 1 did
    not have (`u.` what a stream says, `w.` a write nobody can be sure about ...). A row may be in several."""
    new = [j for j, c in enumerate(D["cols"]) if c not in FIRST]; out = []
    for p in sorted({D["cols"][j].split(".")[0] for j in new}):
        x = D["X"][:, [j for j in new if D["cols"][j].split(".")[0] == p]]; k = (x > 0 if p == "can" else np.isfinite(x)).any(1)  # every new row knows what can not be done
        out += [(f"{n} {p}", k & (D["trig"] == i)) for i, n in enumerate(TRIG) if (k & (D["trig"] == i)).any()]
    return out


def folds(D, n=5): return np.array([zlib.crc32(str(f).encode()) % n for f in D["fam"]])


def best_cut(D, ix, P, lam=LAM):
    """Share of the improvement a perfect policy would take, at the best single margin per kind of moment, harm x lam."""
    out = {}; tot = got = 0.0
    for t, name in enumerate(TRIG):
        r = ix[D["trig"][ix] == t]
        if not len(r): continue
        G = np.clip(D["G"][r], -25, 25); ok = ~np.isnan(G); best = np.maximum(np.where(ok, G, -99).max(1), 0).sum(); p = np.where(ok & ~np.isnan(P[r]), P[r], -1e9); a = p.argmax(1); s = p[np.arange(len(r)), a]; g = G[np.arange(len(r)), a]
        k = s > -1e8; o = np.argsort(-s[k]); g = np.where(g[k][o] < 0, lam * g[k][o], g[k][o]); c = np.cumsum(g); v = float(max(0, c.max())) if len(c) else 0.0
        out[name] = round(100 * v / max(float(best), 1e-9), 1); tot += best; got += v
    return round(100 * float(got) / max(float(tot), 1e-9), 1), out


def main():
    p = argparse.ArgumentParser(); A = p.add_argument; A("data"); A("out"); A("--size", choices=SIZE, required=True); A("--soft", default="", help="the teachers' answers for the same rows (soft.py)"); A("--seed", type=int, default=0)
    A("--h", default=""); A("--epochs", type=int); A("--bs", type=int); A("--nb", type=int, help="rows per step that only teach the names, next to --bs rows with outcomes"); A("--drop", type=float); A("--fdrop", type=float); A("--diag", type=float); A("--tce", type=float, help="weight of the teachers' preferences"); A("--tw", type=float, help="weight of the teachers' names"); A("--lr", type=float, default=2e-3); A("--wd", type=float, default=2e-2); A("--bins", type=int, default=8)
    A("--real", type=float, default=.1, help="share of the weight of the decisions that rows of real apps get"); A("--real-names", type=float, default=.5, help="their share of the weight of the names"); A("--small", type=float, default=.5, help="weight of a family that is new this round: (rows of a usual kind / its rows)^this, at most 10")
    A("--live", type=float, default=.5, help="weight of a kind of moment: (its share in use / here)^this"); A("--stake", type=float, default=.5, help="weight of a decision: (1 + what is at stake)^this"); A("--fresh", type=float, default=4.0, help="weight of a decision about merging a write its endpoint never answered before on the page: most real visits are short, so most real double orders are the first of their kind")
    A("--bare", type=float, default=.15, help="share of the request decisions shown as on a page that did nothing yet: a product page made on the server has never settled in GenClass's eyes when the order button is pressed, and no simulated app is that quiet"); A("--drop-cols", default="", help="a JSON list of numbers the network does not read (select_cols.py)")
    A("--fold", default="", help="k/n: leave the k-th of n groups of apps out (by program family) and write what the network says about them to <out>.oof.npz"); A("--on", choices=["both", "train"], default="both", help="learn from the dev apps too, or keep them for looking at"); a = p.parse_args()
    for k, v in SIZE[a.size].items():
        if getattr(a, k) in (None, ""): setattr(a, k, v)
    t0 = time.time(); torch.manual_seed(a.seed); rng = np.random.default_rng(a.seed); dev = "mps" if torch.backends.mps.is_available() else "cpu"; D = load(a.data, ("S", "ids_")); cols = D["cols"]; N = len(D["trig"]); real = D["real"]; trig = D["trig"].astype(np.int64); dg = D["diag"].astype(np.int64)
    drop = json.load(open(a.drop_cols)) if a.drop_cols else []; X = D["X"]; X[:, [cols.index(c) for c in drop if c in cols]] = np.nan
    pool = D["split"] != 2 if a.on == "both" else D["split"] == 0; out_ix = None
    if a.fold: k_, n_ = map(int, a.fold.split("/")); g_ = folds(D, n_); out_ix = np.where((D["split"] != 2) & (g_ == k_))[0]; pool = pool & (g_ != k_)
    tr = np.where(pool)[0]; enc = Encode(X[tr], a.bins, a.seed); f_enc = on_device(enc, dev); din = 2 * int(enc.keep.sum()) + len(TRIG) + len(enc.edges); h = tuple(map(int, a.h.split(",")))
    U = D["U"]; M = ~np.isnan(U); rows, helped = M[tr].sum(0), (U[tr] > .05).sum(0); alive = (rows >= MIN_ROWS) & (helped >= MIN_HELP); M = M & alive; U = np.where(M, U, np.nan)
    sd = np.array([np.nanstd(U[tr, j]) if alive[j] else 1.0 for j in range(len(PAIRS))]); sd = np.maximum(sd, .5).astype(np.float32); Sd = torch.tensor(sd, device=dev)
    if (~alive).any(): print("silent heads:", ", ".join(f"{'/'.join(PAIRS[j])} ({rows[j]} rows, {helped[j]} helped)" for j in np.where(~alive)[0]), flush=True)
    # weights: of a kind of moment, of a family that is new, of a decision, of a real app's row
    here = np.bincount(trig[tr], minlength=len(TRIG)) / len(tr); there = np.array([LIVE[t] for t in TRIG]) / sum(LIVE.values()); lw = np.clip((there + .01) / (here + .01), .1, 10) ** a.live; lw = (lw / (lw * here).sum())[trig]
    fams = group(D); some = M.any(1); cost = some & pool; named = pool & (dg >= 0); before = np.ones(N, bool)
    for _, m in fams: before &= ~m
    def small(k):  # what a row of a new family weighs among the rows `k`: a number most of them know makes no family that is small
        w = np.ones(N); per = np.bincount(trig[k & before], minlength=len(TRIG)); usual = np.median(per[per > 0]) if per.any() else 1; say = []
        for _, m in fams: n = int((m & k).sum()); v = float(np.clip((usual / max(n, 1)) ** a.small, 1, 10)); w[m] = np.maximum(w[m], v); say.append(f"{n} x{v:.1f}")
        return w, say
    (sa, na), (sn, nn_) = small(cost), small(named)
    if fams: print("new families, decisions and names:", "; ".join(f"{g}: {x}, {y}" for (g, _), x, y in zip(fams, na, nn_)), flush=True)
    aw = lw * sa * (1 + np.nan_to_num(np.abs(U)).max(1)) ** a.stake * some; fut = D["F"].max(1); aw = aw / (1 - .5 * (1 - 1 / np.maximum(fut, 1)))  # about half of one future's outcome is luck: the mean of five tells more
    if a.fresh != 1 and "e.everOk" in cols: aw[(trig == TRIG.index("request")) & M[:, PIX["request", "coalesce"]] & ~(X[:, cols.index("e.everOk")] > 0)] *= a.fresh
    nw = lw * sn
    def share(w, s, k):  # one factor for every real row, so that together they make up `s` of the weight
        r, o = w[k & real].sum(), w[k & ~real].sum()
        if s and r and o: w[real] *= s / (1 - s) * o / r
        return w
    aw = share(aw, a.real, cost); nw = share(nw, a.real_names, named); rows_ = ~some if a.nb else np.zeros(N, bool)
    nw = nw / nw[tr].mean(); Nw = torch.tensor(nw.astype(np.float32), device=dev)
    Y = np.nan_to_num(U); Mt = M.astype(np.float32); Tt = Tr = Tm = None
    if a.soft:
        z = np.load(a.soft); T, TD = z["T"].astype(np.float32), z["TD"].astype(np.float32)
        if "ids" in z.files: at = {i: n for n, i in enumerate(z["ids"])}; ix = np.array([at.get(i, -1) for i in D["ids"]]); T, TD = (np.where((ix >= 0)[:, None], v[ix], np.nan) for v in (by_pair(T, [str(q) for q in z["pairs"]]), TD))  # answers about some rows, by their names
        assert len(T) == N, "the teachers answered other rows"; T[:, ~alive] = np.nan; C = np.full(U.shape, np.nan, np.float32)
        for j in range(len(PAIRS)):  # a teacher's answer in units of value, where it answered and the outcome is known: half of the target
            ok = np.isfinite(T[:, j]); fit = np.zeros(N, bool); fit[tr] = True; fit &= ok & M[:, j]
            if fit.sum() >= 200: C[ok, j] = isotonic(T[fit, j], U[fit, j])(T[ok, j])
        has = np.isfinite(C); Y = np.where(has & M, .5 * Y + .5 * np.nan_to_num(C), Y); T_ = np.isfinite(T); rows_ &= ~T_.any(1); print(f"answers to learn from: {int(T_.any(1)[tr].sum())} preferences, {int(np.isfinite(TD).all(1)[tr].sum())} names", flush=True)
        Tt = torch.tensor(np.nan_to_num(TD), device=dev); Tw = Nw * torch.tensor(np.isfinite(TD).all(1), dtype=torch.float32, device=dev); Tm = torch.tensor(T_, dtype=torch.float32, device=dev); Tr = torch.tensor(np.clip(np.nan_to_num(T), -12, 8), device=dev)
    aw = aw / aw[tr][some[tr]].mean() if some[tr].any() else aw; Aw = torch.tensor(aw.astype(np.float32), device=dev)
    act = tr[~rows_[tr]]; names = tr[rows_[tr]]; Xt = torch.tensor(X, device=dev); Tg = torch.tensor(trig, device=dev); Dg = torch.tensor(dg, device=dev); Y = torch.tensor(Y, dtype=torch.float32, device=dev); Mt = torch.tensor(Mt, device=dev)
    cw = 1 / np.sqrt(np.bincount(dg[tr][dg[tr] >= 0], minlength=len(DIAG)) + 50); Cw = torch.tensor((cw / cw.mean()).astype(np.float32), device=dev)
    m, ema = Net(din, h, a.drop).to(dev), Net(din, h, 0).to(dev); ema.load_state_dict(m.state_dict()); steps = a.epochs * math.ceil(len(act) / a.bs); opt = torch.optim.AdamW(m.parameters(), a.lr, weight_decay=a.wd); sch = torch.optim.lr_scheduler.OneCycleLR(opt, a.lr, total_steps=steps, pct_start=.1)
    quiet = [(cols.index(c), v) for c, v in (("a.consistent", 0.0), ("a.consistentAge", torch.nan), ("a.writesSince", torch.nan)) if c in cols] if a.bare else []; order = rng.permutation(names); at_ = 0
    print(f"{len(act)} rows a pass ({int(cost.sum())} with outcomes, {int((cost & real).sum())} of real apps), {len(names)} only named; {int(enc.keep.sum())} numbers, {len(enc.edges)} steps, {sum(q.numel() for q in m.parameters())} parameters, {steps} steps; ready after {time.time() - t0:.0f} s", flush=True)
    def pred(ix):
        ema.eval(); g, d = [], []
        with torch.no_grad():
            for i in np.array_split(ix, max(1, len(ix) // 16384)): i = torch.tensor(i, device=dev); x, y = ema(f_enc(Xt[i], Tg[i])); g.append(x.cpu()); d.append(torch.softmax(y, 1).cpu())
        P = torch.cat(g).numpy() * sd; P[:, ~alive] = np.nan; return P, torch.cat(d).numpy()
    low = lambda s, k: torch.where(k > 0, s, torch.full_like(s, -1e4)); n = 0
    for ep in range(a.epochs):
        m.train(); perm = rng.permutation(act)
        for i in range(0, len(perm), a.bs):
            pick = perm[i:i + a.bs]
            if len(names):
                if at_ + a.nb > len(order): order = rng.permutation(names); at_ = 0
                pick = np.concatenate([pick, order[at_:at_ + a.nb]]); at_ += a.nb
            b = torch.tensor(pick, device=dev); x = Xt[b]
            if a.fdrop: x = torch.where(torch.rand_like(x) < a.fdrop, torch.nan, x)  # an unknown fact must not break the answer: hide some at random
            if quiet:
                q_ = (Tg[b] == TRIG.index("request")) & (torch.rand(len(b), device=dev) < a.bare); x = x.clone()
                for c_, v_ in quiet: x[:, c_] = torch.where(q_, v_, x[:, c_])
            g, d = m(f_enc(x, Tg[b])); s = g * Sd; k = Mt[b]; z0 = torch.zeros(len(b), 1, device=dev); ld = F.log_softmax(d, 1); known = (Dg[b] >= 0).float() * Nw[b] * Cw[Dg[b].clamp(min=0)]
            lp = F.log_softmax(torch.cat([z0, low(s, k)], 1), 1); q = torch.softmax(torch.cat([z0, low(Y[b], k)], 1), 1); w = (k > 0).any(1).float() * Aw[b]
            loss = -((q * lp.clamp(min=-60)).sum(1) * w).sum() / w.sum().clamp(min=1) - a.diag * (ld.gather(1, Dg[b].clamp(min=0)[:, None])[:, 0] * known).sum() / known.sum().clamp(min=1)
            if Tr is not None:
                k = Tm[b]; w = (k > 0).any(1).float(); tl = F.log_softmax(torch.cat([z0, low(s, k)], 1), 1); tq = torch.softmax(torch.cat([z0, low(Tr[b], k)], 1), 1)
                loss = loss - a.tce * ((tq * tl.clamp(min=-60)).sum(1) * w).sum() / w.sum().clamp(min=1) - a.tw * ((Tt[b] * ld).sum(1) * Tw[b]).sum() / Nw[b].sum().clamp(min=1)
            opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0); opt.step(); sch.step(); n += 1; r = min(.999, (1 + n) / (10 + n))
            with torch.no_grad():  # (one by one: torch 2.3 has no _foreach_lerp_ on Apple's GPUs)
                for e_, p_ in zip(ema.parameters(), m.parameters()): e_.lerp_(p_, 1 - r)
    if a.fold: P, Q = pred(out_ix); np.savez(a.out + ".oof.npz", ids=D["ids"][out_ix], P=P, Q=Q, pairs=["/".join(q) for q in PAIRS]); full = np.full((N, len(PAIRS)), np.nan, np.float32); full[out_ix] = P; ok = dg[out_ix] >= 0; print("apps left out: best cut", *best_cut(D, out_ix, full), f"right name {100 * (Q.argmax(1) == dg[out_ix])[ok].mean():.1f}%", flush=True)
    torch.save({"state": {k_: v.cpu() for k_, v in ema.state_dict().items()}, "sd": sd, "mid": enc.mid, "scale": enc.scale, "keep": enc.keep, "edges": enc.edges, "h": a.h, "din": din, "cols": cols, "pairs": ["/".join(q) for q in PAIRS], "triggers": TRIG, "alive": alive, "rows": rows, "args": vars(a)}, a.out); print(f"done after {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
