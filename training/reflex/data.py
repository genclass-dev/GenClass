"""What Reflex chooses between and what it can call a moment, the value of an outcome, and rows by name."""
from __future__ import annotations
import glob, json, os
import numpy as np

PASSIVE = {"mutation": "apply", "request": "send", "delivery": "deliver", "failure": "deliver", "stall": "wait",
           "inconsistency": "ignore", "transition": "ignore", "error": "ignore", "press": "hear"}  # a new kind goes to the end: caches and checkpoints count from the start
# One head each. Left out on purpose: request/block (a made-up error), mutation/defer (a write is only held with
# policy.holdWrites) and request/delay (0 of 61,949 decisions over the margin in round 1: its wait looks at nothing the
# server said). A new action is one more name here; its head stays silent until rows taught it (train.py, MIN_ROWS).
ACTIONS = {"mutation": ["discard"], "request": ["coalesce", "serve_cached"], "delivery": ["discard", "defer", "again"],
           "failure": ["retry", "serve_cached"], "stall": ["hedge", "serve_cached"],
           "inconsistency": ["rollback", "resync"], "transition": ["rollback", "resync"], "error": ["rollback"], "press": ["skip"]}
DIAG = ["expected", "stale", "conflict", "duplicate", "inconsistent", "failing", "slow", "overload", "unusual", "transient"]
TRIG = list(PASSIVE)
TRIG_1 = TRIG[:8]  # what version 1.0.0 was asked about
GUARD = {"discard", "defer", "coalesce", "skip"}  # actions of the guard tier (packages/runtime/src/situation/questions.ts)
PAIRS = [(t, a) for t in TRIG for a in ACTIONS[t]]
PIX = {p: i for i, p in enumerate(PAIRS)}
# The heads of version 1.0.0, in their order: its checkpoints and caches do not say so themselves
PAIRS_1 = [(t, a) for t, x in (("mutation", ["discard", "defer"]), ("request", ["coalesce", "delay", "block", "serve_cached"]), ("delivery", ["discard", "defer", "refresh"]),
           ("failure", ["retry", "serve_cached"]), ("stall", ["hedge", "serve_cached"]), ("inconsistency", ["rollback", "resync"]), ("transition", ["rollback", "resync"]), ("error", ["rollback"])) for a in x]
SPLIT = {"train": 0, "dev": 1, "test": 2}
CLIP, LAM = 10.0, 3.0


def utility(g, lam=LAM):
    """The value of a gain to somebody who minds a broken page `lam` times as much as a missed repair."""
    return np.where(g < 0, lam * np.maximum(g, -CLIP), np.minimum(g, CLIP))


def by_pair(M, pairs, fill=np.nan):
    """The columns of M (one per name in `pairs`) in the order of PAIRS; a head it does not have is `fill`."""
    pairs = [tuple(p.split("/")) if isinstance(p, str) else tuple(p) for p in pairs]
    if pairs == PAIRS: return M
    out = np.full((len(M), len(PAIRS)), fill, M.dtype)
    for j, p in enumerate(pairs):
        if p in PIX: out[:, PIX[p]] = M[:, j]
    return out
