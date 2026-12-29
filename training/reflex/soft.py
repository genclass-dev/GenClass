"""The mean answer of several networks for every row, for one small network to learn from (train.py --soft).

  python soft.py <cache.npz>[,...] <out.npz> <ckpt>[,...]

T: the expected value per offered action; TD: the names. Rows without measured outcomes get one too: situations are cheap to
make, their outcomes are not. The exam rows get none."""
import sys, numpy as np
from net import predict
from train import load

if __name__ == "__main__":
    D = load(sys.argv[1]); ix = np.where(D["split"] != 2)[0]; cks = sys.argv[3].split(","); P = Q = 0
    for c in cks: x, y = predict(c, D, ix); P = P + x; Q = Q + y
    T = np.full((len(D["trig"]), P.shape[1]), np.nan, np.float16); TD = np.full((len(T), Q.shape[1]), np.nan, np.float16); T[ix] = np.where(D["offered"][ix], P / len(cks), np.nan); TD[ix] = Q / len(cks)
    np.savez(sys.argv[2], T=T, TD=TD); print(len(ix), "rows,", int(np.isfinite(T).any(1).sum()), "with preferences")
