"""The Reflex network: numbers in, one expected improvement per action and the diagnosis out. Small enough to ship as a
few hundred kilobytes and to run in plain JavaScript in well under a millisecond."""
import json, os
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from data import DIAG, PAIRS, PAIRS_1, TRIG, TRIG_1, by_pair

FEW = 60  # a number known in fewer training rows than this is not read


class Encode:
    """Per feature: the value on a robust scale, `bins` steps at its quantiles (each 0 to 1 across its own range, so the
    first layer can bend a number's effect where it matters: 0.17 s between two clicks is not 1.7 s), and a bit for
    "unknown". Fitted on training rows only, every number on the rows that know it: a new one is known in few of them."""
    def __init__(self, X, bins=0, seed=0):
        n = X.shape[1]; rng = np.random.default_rng(seed); self.mid = np.zeros(n, np.float32); self.scale = np.ones(n, np.float32); self.keep = np.zeros(n, bool); self.edges = []  # (feature, low, high) of every step
        for j in range(n):
            v = X[:, j]; v = v[np.isfinite(v)]
            if len(v) < FEW: continue
            if len(v) > 100000: v = v[rng.integers(0, len(v), 100000)]
            q = np.quantile(v, [.02, .25, .5, .75, .98]); spread = max(q[3] - q[1], (q[4] - q[0]) / 3); s = v.std(); self.keep[j] = True; self.mid[j] = q[2]; self.scale[j] = spread if spread > 1e-6 else s if s > 1e-6 else 1
            if not bins or len(np.unique(v[:20000])) < 6: continue
            e = np.unique(np.round(np.quantile(v, np.linspace(0, 1, bins + 1)), 3)); self.edges += [(j, float(lo), float(hi)) for lo, hi in zip(e[:-1], e[1:])]
        self.edges = np.array(self.edges, np.float32).reshape(-1, 3)
    def __call__(self, X, trig):
        return encode(X, trig, self.mid, self.scale, self.keep, self.edges)


def encode(X, trig, mid, scale, k, edges):
    z = (X - mid) / scale; miss = ~np.isfinite(z); z = np.clip(np.where(miss, 0, z), -4, 4)
    parts = [z[:, k], miss[:, k].astype(np.float32), np.eye(len(TRIG), dtype=np.float32)[trig]]
    if len(edges):
        v = X[:, edges[:, 0].astype(int)]; parts.append(np.nan_to_num(np.clip((v - edges[:, 1]) / (edges[:, 2] - edges[:, 1]), 0, 1)))
    return np.concatenate(parts, 1).astype(np.float32)


def on_device(enc, dev, kinds=len(TRIG)):
    """encode() for a batch on the GPU. `kinds`: how many kinds of moment the network knows; the others are none of them."""
    mid, scale, keep = (torch.tensor(v, device=dev) for v in (enc.mid, enc.scale, np.where(enc.keep)[0])); eye = torch.eye(len(TRIG), device=dev)[:, :kinds]
    j, lo, hi = (torch.tensor(v, device=dev) for v in (enc.edges[:, 0].astype(np.int64), enc.edges[:, 1], enc.edges[:, 2])) if len(enc.edges) else (None,) * 3
    def f(X, t):
        z = (X[:, keep] - mid[keep]) / scale[keep]; miss = ~torch.isfinite(z); p = [torch.where(miss, 0.0, z).clamp(-4, 4), miss.float(), eye[t]]
        if j is not None: v = (X[:, j] - lo) / (hi - lo); p.append(torch.where(torch.isfinite(v), v, 0.0).clamp(0, 1))
        return torch.cat(p, 1)
    return f


class Net(nn.Module):
    def __init__(self, d, h=(256, 128, 128), drop=0.0, heads=len(PAIRS)):
        super().__init__()
        self.a = nn.Linear(d, h[0]); self.b = nn.Linear(h[0], h[1]); self.c = nn.Linear(h[1], h[2]); self.drop = nn.Dropout(drop)
        self.gain = nn.Linear(h[2], heads); self.diag = nn.Linear(h[2], len(DIAG))
    def forward(self, x):
        x = self.drop(F.relu(self.a(x))); x = F.relu(self.b(x)); x = x + F.relu(self.c(x)) if self.c.in_features == self.c.out_features else F.relu(self.c(x))
        return self.gain(x), self.diag(x)


def checkpoint(path):
    """A checkpoint with its names: which numbers it reads, in which order, and what its heads are (1.0.0 did not say)."""
    c = torch.load(path, weights_only=False, map_location="cpu")
    if "cols" not in c: c["cols"] = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "cols-1.0.0.json")))
    c["pairs"] = [tuple(p.split("/")) for p in c["pairs"]] if "pairs" in c else PAIRS_1
    c.setdefault("alive", np.ones(len(c["pairs"]), bool)); c.setdefault("triggers", TRIG_1); assert TRIG[:len(c["triggers"])] == list(c["triggers"]), f"{path} counts the kinds of moment differently"; return c


def predict(path, D, ix, size=65536, state=None):
    """What a checkpoint says about rows `ix`: gains in the order of PAIRS (NaN where it has no head that learned) and the
    probabilities of the names. `state`: other weights for the same network (export.py's rounded ones)."""
    c = checkpoint(path) if isinstance(path, str) else path; m = Net(c["din"], tuple(map(int, c["h"].split(","))), 0, len(c["pairs"])); m.load_state_dict(state or c["state"]); m.eval()
    dev = "mps" if torch.backends.mps.is_available() else "cpu"; m.to(dev); at = {n: i for i, n in enumerate(D["cols"])}; pick = np.array([at.get(n, -1) for n in c["cols"]]); G, Q = [], []
    class E: mid, scale, keep, edges = c["mid"], c["scale"], c["keep"], c.get("edges", np.zeros((0, 3), np.float32))
    enc = on_device(E, dev, len(c["triggers"]))
    for i in range(0, len(ix), size):
        j = ix[i:i + size]; X = D["X"][j][:, np.maximum(pick, 0)]; X[:, pick < 0] = np.nan
        with torch.no_grad(): g, d = m(enc(torch.tensor(X, device=dev), torch.tensor(D["trig"][j].astype(np.int64), device=dev)))
        G.append(g.cpu().numpy() * c["sd"]); Q.append(torch.softmax(d, 1).cpu().numpy())
    if not G: return np.zeros((0, len(PAIRS)), np.float32), np.zeros((0, len(DIAG)), np.float32)
    P = np.concatenate(G); P[:, ~c["alive"]] = np.nan; return by_pair(P, c["pairs"]), np.concatenate(Q)
