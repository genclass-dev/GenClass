"""Moments with the network's answers as PyTorch gives them for the rounded weights, for parity.mjs:
python parity.py <cache.npz>[,...] <ckpt.pt> <out.json> [n]"""
import json, sys
import numpy as np
from data import DIAG, PAIRS, TRIG
from export import rounded
from net import checkpoint, predict
from train import load

if __name__ == "__main__":
    D = load(sys.argv[1]); c = checkpoint(sys.argv[2]); n = int(sys.argv[4]) if len(sys.argv) > 4 else 400; ok = np.where(D["split"] != 2)[0]; ix = np.sort(np.random.default_rng(0).choice(ok, min(n, len(ok)), replace=False)); G, Q = predict(c, D, ix, state=rounded(c)); out = []
    for i, g, q in zip(ix, G, Q):
        t = TRIG[D["trig"][i]]; out.append({"features": {k: float(v) for k, v in zip(D["cols"], D["X"][i]) if np.isfinite(v)}, "trigger": t, "gain": {a: float(g[j]) for j, (tr, a) in enumerate(PAIRS) if tr == t and np.isfinite(g[j])}, "diagnosis": dict(zip(DIAG, map(float, q)))})
    json.dump(out, open(sys.argv[3], "w")); print(len(out), "moments")
