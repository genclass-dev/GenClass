"""Sets the margins at which Reflex may act and the confidence at which it names a problem, and measures both on apps that
neither the networks nor the margins saw.

  python calibrate.py <cache.npz>[,...] <gate.json> --oof '<x>.oof.npz' [--no-price]

A margin is the lowest with the best net effect from which every higher one keeps to these limits, per profile and mode, the
first two as upper confidence bounds:
  healthy  share of all healthy moments (nothing was wrong) that are touched. One budget for all kinds of moments together, in
           the mix of an ordinary visit; one kind may use up to twice the next profile's.
  harm     share of the moments of a kind that end at least 1 cost unit worse than without us, and the same for every single
           action among the moments that offer it: a new action answers for itself, with the rows it has.
  broken   visits in 1,000 that would have ended right and end wrong, all kinds of moments together.
Net effect: cost units per visit, harm counted LAM times. The price: the score of an action is its expected gain less
price x P(nothing is wrong); margins and price are fitted together and may not leave the limits either way. PRICE_OF: kinds of
moments whose price is set."""
from __future__ import annotations
import argparse, glob, json
import numpy as np
from data import DIAG, GUARD, LAM, PAIRS, PAIRS_1, PIX, TRIG, by_pair
from train import LIVE, NATURAL, folds, load

HEAL = np.array([a not in GUARD for _, a in PAIRS])
LEVELS = ("cautious", "balanced", "eager")
HEALTHY = {"cautious": (.0005, .0025), "balanced": (.0015, .005), "eager": (.005, .015)}  # (guard, heal): half of what the text model's profiles allowed, because apps of kinds never seen are touched more often than the folds say
HARM = {"cautious": (.002, .01), "balanced": (.003, .01), "eager": (.01, .03)}
HARM_IN = {("failure", "balanced"): .02}  # something has already failed there: a perfect predictor would end worse in 1.3 to 2.4%
BROKEN = {"cautious": 1.0, "balanced": 1.17, "eager": 2.35}  # what 1.0.0 breaks by the same count, on the practice data of 1.1.0
CLUSTER = 4.0  # broken moments per broken visit: moments come in bunches. Version 1.0.0's gate breaks 8.6 moments in 1,000 visits by the folds and 6 visits in 4,000 when whole visits are played (sim/src/visits.ts); a looser one 14 and 16
NAMES = {"cautious": (.005, .95), "balanced": (.01, .9), "eager": (.03, .8)}  # (healthy moments that get a name, how often a name is right)
OWN = {"cautious": .003, "balanced": .01, "eager": .03}  # false names per visit, over the kinds of moments that may be healthy:
MAY_BE_WELL = ("mutation", "request", "delivery", "inconsistency", "transition", "press")  # (a failed request never is)
GRID = np.concatenate([np.arange(0, 6, .1), np.arange(6, 30, .5)]); NEVER = 99.0; EARN = 1.02; PRICES = (0, .5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 13, 17, 22, 30); Z = 1.645
PRICE_OF = {"press": 50.0}  # a kind of moment with a price of its own, the same in every profile. A press that is not passed on is gone, so the chance that it was meant counts more than what holding it back would bring: at one in 200 meant presses held back, 708 broken visits mended at 50, 517 at 0 (and 16 broken, 15)
MERGEABLE = .0014  # share of the request decisions of ordinary visits that are writes an equal one could answer
MOMENTS = 8.0  # number of the moments of an ordinary visit of round 1; a cache with whole visits (cache.py --names) brings its own


def upper(p, n, z=Z):
    """Wilson's upper bound for a share p seen in n rows."""
    n = np.maximum(n, 1e-9); p = np.clip(p, 0, 1); return (p + z * z / (2 * n) + z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n)


def usual(D):
    """Moments of each kind in an ordinary visit: the mean of use (LIVE) and of whole simulated visits, and the share of
    mergeable writes among the requests."""
    (k, n), live = D["natural"], np.array([LIVE[t] for t in TRIG], float); live /= live.sum(); per = np.where(n >= 200, k / np.maximum(n, 1), np.array([*(NATURAL[t] * MOMENTS for t in TRIG), MERGEABLE])); r, per = per[-1], per[:-1]
    return (live + per / per.sum()) / 2 * per.sum(), r


class Rows:
    """Per decision: the best permitted action under each mode, what came of it, and how much the row stands for."""
    def __init__(s, D, ix, P, Q, price=0.0, per=None):
        if per is None: per, share = usual(D); s.per = per, share
        else: s.per = per; per, share = per
        s.t = D["trig"][ix].astype(int); s.real = D["real"][ix]; s.q = Q; s.diag = D["diag"][ix]; s.healthy = s.diag == 0; s.names = Q.argmax(1) != 0; G = D["G"][ix]; ok = ~np.isnan(G) & ~np.isnan(P); full = np.where(np.isnan(G), 0, np.clip(G, -25, 25)); s.best = np.maximum(full.max(1), 0); s.ok = ok
        own = np.array([PRICE_OF.get(t, 0) for t in TRIG])[s.t]; s.pay = np.where(own > 0, 0, Q[:, 0])  # (what a price that is searched for is on)
        P = P - (price * s.pay + own * Q[:, 0])[:, None]; r = np.arange(len(ix)); s.m = {}
        for mode, allow in (("guard", ~HEAL), ("heal", np.ones(len(PAIRS), bool))):
            p = np.where(ok & allow, P, -1e9); a = p.argmax(1); none = p[r, a] < -1e8; pick = lambda M: np.where(none, 0, np.nan_to_num(M[r, a]).astype(float))
            s.m[mode] = dict(p=p[r, a], a=np.where(none, -1, a), g=pick(full), u=pick(np.clip(D["U"][ix], -75, 25)), harm=pick(D["W"][ix]), futures=pick(D["F"][ix]), broke=pick(D["BROKE"][ix]), fixed=pick(D["FIXED"][ix]))
        # repeated writes were made on purpose (--repeats): back to the share they have in ordinary visits, simulator and real apps apart
        w = np.ones(len(ix)); j = PIX["request", "coalesce"]; req = s.t == TRIG.index("request"); rep = req & D["offered"][ix, j] & (D["get"][ix] == 0)
        for g in (s.real, ~s.real):
            n, k = (req & g).sum(), (rep & g).sum()
            if k and n > k: w[rep & g] = min(1, share / (1 - share) * (n - k) / k)
        tot = np.bincount(s.t, w, minlength=len(TRIG)); s.w = w; s.v = w * (per / np.maximum(tot, 1e-9))[s.t]  # v: how many such moments an ordinary visit has

    def of(s, k):
        r = object.__new__(Rows); r.per = s.per
        for f in ("t", "real", "q", "pay", "diag", "healthy", "names", "best", "ok", "w", "v"): setattr(r, f, getattr(s, f)[k])
        r.m = {m: {f: x[k] for f, x in v.items()} for m, v in s.m.items()}; tot = np.bincount(r.t, r.w, minlength=len(TRIG)); r.v = r.w * (s.per[0] / np.maximum(tot, 1e-9))[r.t]; return r

    def fired(s, g, mode):
        """Which rows act under a fitted gate `g` ({mode: {margins, price}}); s must hold scores without a price."""
        m = s.m[mode]; x = g[mode]; p = m["p"] - x["price"] * s.pay; heal = HEAL[m["a"]]; th = np.where(heal, x["heal"][s.t], x["guard"][s.t]); return (m["a"] >= 0) & s.names & (p > np.maximum(th, x["own"][m["a"]]))


def above(p, vals, grid):
    """For every margin: the sums of `vals` over the rows whose score is higher."""
    o = np.argsort(p); c = np.concatenate([np.zeros((1, vals.shape[1])), np.cumsum(vals[o], 0)]); return c[-1] - c[np.searchsorted(p[o], grid, side="right")]


def limit(t, level, heal): return HARM_IN.get((t, level), HARM[level][1]) if heal else HARM[level][0]


def own_margins(R, mode, level):
    """The lowest margin of each action by itself: from it on, it keeps to the harm limit among the moments that offer it."""
    m = R.m[mode]; out = np.zeros(len(PAIRS))
    for j, (t, a) in enumerate(PAIRS):
        offered = R.ok[:, j]; w = R.w[offered]; k = (m["a"] == j) & R.names
        if not k.any(): out[j] = NEVER if not offered.any() else 0; continue
        n = w.sum() ** 2 / (w ** 2).sum(); h = above(m["p"][k], (R.w * m["harm"])[k][:, None], GRID)[:, 0] / w.sum(); bad = upper(h, n) > limit(t, level, HEAL[j] or mode == "heal"); out[j] = 0 if not bad.any() else NEVER if bad[-1] else GRID[np.where(bad)[0][-1] + 1]
    return out


def tables(R, i, mode, own):
    """For one kind of moment, at every margin: what the actions above it did, and the upper bounds of the limits."""
    s = R.t == i; m = {f: x[s] for f, x in R.m[mode].items()}; w, v, pb = R.w[s], R.v[s], R.healthy[s]; W, H = max(1e-9, w.sum()), max(1e-9, w[pb].sum()); ne, nh = W ** 2 / max(1e-9, (w ** 2).sum()), w[pb].sum() ** 2 / max(1e-9, (w[pb] ** 2).sum())
    base = R.names[s] & (m["a"] >= 0) & (m["p"] > own[m["a"]]); heal = HEAL[m["a"]]; cols = np.stack([np.ones(len(w)), v * m["u"], w * pb, w * m["harm"], w * m["harm"] * R.risk[mode][i]], 1); few = pb.sum() < 60
    def level(x):
        fir = x[..., 2] / H; return dict(n=x[..., 0], u=x[..., 1], fir=0 * fir if few else upper(fir, nh), near=0 * fir if few else np.where(x[..., 0] > 0, upper(fir, nh, 1.0), 0), harm=upper(x[..., 3] / W, ne), broke=np.where(x[..., 0] > 0, x[..., 4] / W + .5 / ne, 0) * R.per[0][i] * 1000 / CLUSTER)
    if mode == "guard": return level(above(m["p"][base], cols[base], G1))
    a, b = above(m["p"][base & heal], cols[base & heal], G1), above(m["p"][base & ~heal], cols[base & ~heal], G1); out = level(b[:, None] + a[None]); out["na"], out["nb"] = a[:, 0], b[:, 0]; return out


G1 = np.array([NEVER, *GRID[::-1]])  # from "never" down


def cells(T, i, mode, level, h):
    """The pairs of margins (guard action, heal action) of one kind of moment from which every higher pair keeps to the limits:
    their net effect, the healthy moments they touch as a share of all healthy ones, and the visits they break."""
    cap = HEALTHY[LEVELS[min(2, LEVELS.index(level) + 1)]]; k = int(mode == "heal"); ok = (T["fir"] <= 4 * cap[k]) & (T["harm"] <= limit(TRIG[i], level, k == 1)); few = lambda n: (n >= 8) | (n == 0)
    if not k: ok = np.logical_and.accumulate(ok) & few(T["n"]); ok[0] = True; x = np.where(ok)[0]; at = np.stack([x, 0 * x], 1)
    else: ok = np.logical_and.accumulate(ok, 1) & np.logical_and.accumulate(ok[:, 0])[:, None] & few(T["nb"])[:, None] & few(T["na"])[None]; ok[0, 0] = True; at = np.argwhere(ok); x = (at[:, 0], at[:, 1])
    return at, T["u"][x], h * T["near"][x], T["broke"][x]


CHARGES = np.array([0, *np.geomspace(.01, 1000, 28)])  # what a touched healthy moment, and a broken visit, cost beyond their outcome, in units of their limit


def fit(R0, level, priced=True, modes=("guard", "heal")):
    """The gate of a profile: per mode the margins per kind of moment, the actions' own, and the price."""
    H = np.bincount(R0.t, R0.v * R0.healthy, minlength=len(TRIG)); hs = H / max(1e-9, H.sum()); R0.risk = risk(R0); out = {}
    for mode in modes:
        lh, lb = HEALTHY[level][mode == "heal"], BROKEN[level]; top = None; ch, cb = (c.ravel() for c in np.meshgrid(CHARGES / lh, CHARGES / lb))
        for price in PRICES if priced else (0,):
            R = R0 if not price else Shift(R0, price); own = own_margins(R, mode, level); C = [cells(tables(R, i, mode, own), i, mode, level, hs[i]) for i in range(len(TRIG))]; J = np.stack([np.argmax(u[:, None] - near[:, None] * ch - broke[:, None] * cb, 0) for _, u, near, broke in C]); tot = np.stack([sum(c[f][j] for c, j in zip(C, J)) for f in (1, 2, 3)])
            c = int(np.argmax(np.where((tot[1] <= lh) & (tot[2] <= lb), tot[0], -1))); j = J[:, c].copy()  # the first pair of charges is so high that nothing acts
            for _ in range(4):  # charges only reach some points between "never" and "always": what is left of the limits goes to whom it helps most
                for i, (_, u, near, broke) in enumerate(C): others = [sum(x[f][k] for n, (x, k) in enumerate(zip(C, j)) if n != i) for f in (2, 3)]; j[i] = np.argmax(np.where((near <= lh - others[0] + 1e-12) & (broke <= lb - others[1] + 1e-12), u, -np.inf))
            value, touched, broke = (sum(x[f][k] for x, k in zip(C, j)) for f in (1, 2, 3)); at = [x[0][k] for x, k in zip(C, j)]
            if top is None or value > top[0] * EARN + 1e-6: top = value, dict(price=float(price), guard=np.array([G1[g[0]] for g in at]), heal=np.array([G1[g[1]] for g in at]), own=own, touched=touched, broke=broke)
        out[mode] = top[1]
    return out


def risk(R):
    """How many visits break for each moment that ends 1 or more worse, per kind of moment (as many rows as acts could be
    chosen from, also below any margin): broken visits themselves are too few to fit margins on, harm is not. Told by the
    moments that were played more than once, where there are such: one future alone counts bad luck as a break."""
    out = {}
    for mode, m in R.m.items():
        k = (m["p"] > 0) & (m["futures"] > 1); k = k if (R.w * m["harm"])[k].sum() >= 50 else m["p"] > 0; h, b = (np.bincount(R.t[k], (R.w * m[f])[k], minlength=len(TRIG)) for f in ("harm", "broke")); all_ = b.sum() / max(1e-9, h.sum()); out[mode] = (b + 5 * all_) / (h + 5)
    return out


class Shift(Rows):
    """The same rows with a price on "nothing is wrong"."""
    def __init__(s, R, price):
        for f, x in vars(R).items(): setattr(s, f, x)
        s.m = {mode: {**v, "p": np.where(v["a"] >= 0, v["p"] - price * R.pay, -1e9)} for mode, v in R.m.items()}


def cross(R, fold, level, priced=True, modes=("guard", "heal")):
    """Which rows act when every app is judged by margins fitted without it."""
    f = {m: np.zeros(len(R.t), bool) for m in modes}; gates = []
    for k in np.unique(fold):
        g = fit(R.of(fold != k), level, priced, modes); gates.append(g)
        for m in modes: f[m] |= R.fired(g, m) & (fold == k)
    return f, gates


STATS = ("taken", "of value", "healthy", "worse", "broken", "fixed", "acts")


def sums(R, f, mode, fam, n):
    """Per app: what the acts brought, so that any resample of apps is a weighted sum."""
    m = R.m[mode]; w, v = R.w, R.v; h = np.bincount(R.t, v * R.healthy, minlength=len(TRIG)); X = np.stack([w * f * m["g"], w * R.best, w * f * m["u"], w * R.best, v * f * R.healthy, v * R.healthy, w * f * m["harm"], w, v * f * m["broke"] * 1000 / CLUSTER, v * f * m["fixed"] * 1000 / CLUSTER, v * f, v, v * f * m["g"], v * R.best], 1); return np.stack([np.bincount(fam, X[:, j], minlength=n) for j in range(X.shape[1])], 1)


def stats(s):
    s = np.moveaxis(np.asarray(s, float), -1, 0); d = lambda a, b: 100 * s[a] / np.maximum(s[b], 1e-9); return np.stack([d(0, 1), d(2, 3), d(4, 5), d(6, 7), s[8], s[9], s[10] * 1000 / np.maximum(s[11], 1e-9), d(12, 13)], -1)


def draws(fam, real, n, B=1000, seed=0):
    """How often each app is drawn in B resamples; the few real apps and the many simulated ones apart."""
    rng = np.random.default_rng(seed); r = np.zeros(n, bool); r[fam[real]] = True; W = np.zeros((B, n), np.float32)
    for g in (np.where(r)[0], np.where(~r)[0]):
        for b in range(B if len(g) else 0): W[b, g] = np.bincount(rng.integers(0, len(g), len(g)), minlength=len(g))
    return W


def oof(D, pats):
    """The mean out-of-fold answer per row (NaN without one)."""
    at = {i: n for n, i in enumerate(D["ids"])}; P = np.zeros((len(D["ids"]), len(PAIRS))); Q = np.zeros((len(P), len(DIAG))); n = np.zeros(len(P))
    for f in sorted({f for g in pats for f in glob.glob(g)}): z = np.load(f); k = np.array([i in at for i in z["ids"]]); ix = np.array([at[i] for i in z["ids"][k]], int); P[ix] += by_pair(z["P"], [str(q) for q in z["pairs"]] if "pairs" in z.files else PAIRS_1)[k]; Q[ix] += z["Q"][k]; n[ix] += 1
    with np.errstate(invalid="ignore", divide="ignore"): return P / n[:, None], Q / n[:, None], n > 0


# ---------------------------------------------------------------------------------------------------------------- names

def flipped(D, ix):
    """An older answer was seen taking the newer one off the page: the surest moment there is, with a threshold of its own."""
    c = D["cols"]; f = np.zeros(len(ix), bool)
    for n in ("y.flipped", "y.landed"):
        if n in c: f |= D["X"][ix, c.index(n)] == 1
    return f & (D["trig"][ix] == TRIG.index("delivery"))


def threshold(p, ok, h, w, lim, right, few=60):
    """The lowest confidence at which few healthy moments are named and most names are right, and so are all higher ones."""
    e = w[h].sum() ** 2 / max(1e-9, (w[h] ** 2).sum()); best = None
    for z in np.arange(.99, .29, -.01):
        f = p >= z
        if (h.sum() < few or upper((w * h * f).sum() / max(1e-9, w[h].sum()), e) <= lim) and (f.sum() < 20 or (w * ok * f).sum() / (w * f).sum() >= right): best = round(float(z), 2)
        elif f.sum() >= 20: break
    return 1.0 if best is None else best  # 1: never named


def own_names(Q, y, t, real, flip, vis, level):
    """A limit per name where a moment may be healthy: on real apps one name of a kind is worth saying and another is wrong
    as often as right. Most problems named for the false names a visit gets on average (OWN), real apps and the simulator
    each for half; a name that is right too seldom on either of them is not said."""
    lim, right = OWN[level], NAMES[level][1]; a, p = Q.argmax(1), Q.max(1); cv = {}; src = [~real, real]
    nv = [max(1, len(np.unique(vis[s]))) for s in src]; pr = [max(1, ((y > 0) & s).sum()) for s in src]
    for i, n in enumerate(TRIG):
        for d in range(1, len(DIAG) if n in MAY_BE_WELL else 0):
            k = (t == i) & (a == d) & ~flip
            if k.sum() < 20: continue
            c = []
            for s in src:
                z = k & s; b = np.clip(((p[z] - .3) / .01 + 1e-6).astype(int), 0, 69); f = lambda w: np.bincount(b[w], minlength=70)[::-1].cumsum()[::-1]; c.append((f(y[z] == d), f(y[z] == 0), f(np.ones(z.sum(), bool))))
            cv[f"{n}/{DIAG[d]}"] = c
    for lam in np.geomspace(.02, 500, 80):  # what a false name costs: the least that keeps to the limit
        th, cost = {}, 0
        for n, c in cv.items():
            g = sum(c[s][0] / pr[s] - lam * c[s][1] / nv[s] for s in (0, 1)); ok = c[0][2] + c[1][2] >= 20
            for s in (0, 1): ok = ok & ((c[s][2] < 10) | (c[s][0] >= right * c[s][2]))
            g = np.where(ok, g, 0); j = int(g.argmax())
            if g[j] > 0: th[n] = round(.3 + .01 * j, 2); cost += sum(c[s][1][j] / nv[s] for s in (0, 1)) / 2
        if cost <= lim: return th
    return {}


def name_gate(Q, y, t, real, flip, level, part, vis=None):
    """`vis`: which visit a row belongs to (−1: none, a moment recorded for its futures). `part`: the share of the evidence, per kind of moment, that rows of real apps make up."""
    lim, right = NAMES[level]; a = Q.argmax(1); p = np.where(a == 0, 0, Q.max(1)); w = np.ones(len(y)); th = {}
    for i, n in enumerate(TRIG):
        k = (t == i) & ~flip
        for sel in ((y == 0) & k, (y > 0) & k):
            r = (sel & real).sum(); o = (sel & ~real).sum()
            if part and r >= 100 and o: w[sel & real] = max(1, part / (1 - part) * o / r)
        th[n] = threshold(p[k], (a == y)[k], (y == 0)[k], w[k], lim, right)
    f = flip; r, o = (f & real).sum(), (f & ~real).sum(); w = np.where(real, part / (1 - part) * o / r if part and r >= 50 and o else 1, 1.0)
    # one healthy delivery in 800 is a flip, so the budget of healthy moments is no limit here: how often the name is right is
    th["flip"] = threshold(p[f], (a == y)[f], np.zeros(f.sum(), bool), w[f], 1, right) if f.sum() >= 100 else None
    if th["flip"] is None or th["flip"] >= th["delivery"]: th["flip"] = None
    if vis is not None: k = vis >= 0; th["own"] = own_names(Q[k], y[k], t[k], real[k], flip[k], vis[k], level); th.update({n: 1.0 for n in MAY_BE_WELL})  # a name without a limit of its own is not said
    return th


def named(Q, t, flip, th):
    own = np.array([[th.get("own", {}).get(f"{n}/{d}", th[n]) for d in DIAG] for n in TRIG]); a = Q.argmax(1)
    return (a != 0) & (Q.max(1) >= np.where(flip & (th["flip"] is not None), th["flip"] or 1, own[t, a]))


def say_names(f, Q, y, t, k):
    bad, ok = (y > 0) & k, Q.argmax(1) == y; h = (y == 0) & k; pc = lambda a, b: 100 * a.sum() / max(1, b.sum())
    return f"named rightly {pc(f & ok & bad, bad):.1f}% of the problems, healthy moments named {pc(f & h, h):.2f}%, a name is right {pc(f & ok & k, f & k):.1f}% | " + " ".join(f"{n}:{pc(f & ok & bad & (t == i), bad & (t == i)):.0f}%" for i, n in enumerate(TRIG) if (bad & (t == i)).sum() > 20)


# ----------------------------------------------------------------------------------------------------------------- main

def of_gate(j, mode):
    """The margins of a gate file for Rows.fired: those of 1.0.0 have neither a price nor margins of single actions."""
    by = lambda x: np.array([x.get("byTrigger", {}).get(t, x["default"]) for t in TRIG], float); own = j.get("own", {}).get(mode, {}); guard = by(j["guard"])
    if mode == "heal" and "guardInHeal" in j: guard = np.minimum(guard, by(j["guardInHeal"]))
    return {mode: dict(price=j.get("price", {}).get(mode, 0), guard=guard, heal=by(j["heal"]), own=np.array([own.get("/".join(p), 0) for p in PAIRS], float))}


def names_of_gate(j): return {"own": j.get("reportOwn", {}), **{t: j.get("reportBy", {}).get(t, j.get("report", .6)) for t in TRIG}, "flip": j.get("reportFlip")}


def as_gate(g, names, tau=4):
    by = lambda x: {"default": NEVER, "byTrigger": {t: round(float(x[i]), 2) for i, t in enumerate(TRIG)}}; a, b = g["guard"], g["heal"]; own = np.maximum(a["own"] * 0, b["own"]); rep = {t: names[t] for t in TRIG}
    out = {"kind": "gain", "tauGain": tau, "report": round(float(np.median(list(rep.values()))), 2), "reportBy": rep, "guard": by(a["guard"]), "heal": by(b["heal"]), "guardInHeal": by(b["guard"]), "price": {"guard": a["price"], "heal": b["price"], **PRICE_OF}}
    # an action's own margin where it is above its tier's; in guard mode the guard actions answer to the stricter limit
    for k, x, tier in (("guard", a, a["guard"]), ("heal", b, None)):
        o = {}
        for j, (t, ac) in enumerate(PAIRS):
            i = TRIG.index(t); m = x["guard"][i] if not HEAL[j] else x["heal"][i]
            if (k == "heal" or not HEAL[j]) and x["own"][j] > m: o[f"{t}/{ac}"] = round(float(x["own"][j]), 2)
        if o: out.setdefault("own", {})[k] = o
    if names["flip"] is not None: out["reportFlip"] = names["flip"]
    if names.get("own"): out["reportOwn"] = names["own"]
    return out


def main():
    p = argparse.ArgumentParser(); A = p.add_argument; A("data"); A("out"); A("--oof", nargs="+", required=True, help="predictions for training rows by networks that never saw their apps (train.py --fold)"); A("--no-price", action="store_true"); A("--real-names", type=float, default=.5, help="share of the evidence for the thresholds of the names that rows of real apps make up"); a = p.parse_args()
    D = load(a.data); P, Q, has = oof(D, a.oof); fold = folds(D); ix = np.where(has & (D["F"] > 0).any(1) & (D["split"] != 2))[0]; R = Rows(D, ix, P[ix], Q[ix]); fam = np.unique(D["fam"][ix], return_inverse=True)[1]; n = fam.max() + 1; W = draws(fam, R.real, n); out = {}
    kn = np.where(has & (D["diag"] >= 0) & (D["split"] != 2))[0]; y, t, q, re_, fl = D["diag"][kn], D["trig"][kn].astype(int), Q[kn], D["real"][kn], flipped(D, kn)
    vis = np.where((D["F"][kn] > 0).any(1), -1, np.unique(np.stack([D["src"][kn].astype(np.int64), D["seed"][kn].astype(np.int64)], 1), axis=0, return_inverse=True)[1].ravel()); per = lambda k: 100 / max(1, len(np.unique(vis[k & (vis >= 0)])))
    print(f"{len(ix)} decisions and {len(kn)} named moments of {n} kinds of apps, none seen by the network that answers; an ordinary visit has {R.per[0].sum():.1f} moments"); print(f"{'':24s}" + " ".join(f"{s:>24s}" for s in ("improvement taken %", ".. in an ordinary visit", "healthy touched %", "ended 1+ worse %", "right to wrong /1000", "wrong to right /1000", "acts per 1000 moments")))
    for lv in LEVELS:
        f, gates = cross(R, fold[ix], lv, not a.no_price)
        for mode in f:
            for nm, r, g, fm in (("", R, f[mode], fam), (" real apps", R.of(R.real), f[mode][R.real], fam[R.real])):
                x = sums(r, g, mode, fm, n); v, b = stats(x.sum(0)), stats(W @ x); print(f"{lv} {mode}{nm}".ljust(24) + " ".join(f"{v[j]:7.2f} ({np.percentile(b[:, j], 2.5):.2f} to {np.percentile(b[:, j], 97.5):.2f})" for j in (0, 7, 2, 3, 4, 5, 6)))
        tk = {t_: 100 * (R.w * f["heal"] * R.m["heal"]["g"])[R.t == i].sum() / max(1e-9, (R.w * R.best)[R.t == i].sum()) for i, t_ in enumerate(TRIG)}; print("   heal, by kind of moment:", " ".join(f"{k}:{v:.0f}%" for k, v in tk.items()), "| prices", [g["heal"]["price"] for g in gates])
        fn = np.zeros(len(kn), bool)
        for k in range(5): m = fold[kn] == k; fn |= m & named(q, t, fl, name_gate(q[~m], y[~m], t[~m], re_[~m], fl[~m], lv, a.real_names, vis[~m]))
        for nm, k in (("real apps", re_), ("simulator", ~re_), ("flips seen", fl)):
            if k.any(): print(f"   names, {nm}: " + say_names(fn, q, y, t, k) + (f" | false names per 100 visits {(fn & k & (vis >= 0) & (y == 0)).sum() * per(k):.2f}" if nm[0] != "f" else ""))
        g = fit(R, lv, not a.no_price); out[lv] = as_gate(g, name_gate(q, y, t, re_, fl, lv, a.real_names, vis)); print(f"   written: price {out[lv]['price']}, own margins {out[lv].get('own', {})}, a flip seen is named from {out[lv].get('reportFlip', 'as the others')}", flush=True)
    b = dict(out["balanced"]); b["profiles"] = out; json.dump(b, open(a.out, "w"), indent=1)


if __name__ == "__main__":
    main()
