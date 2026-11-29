"""A COPY of the Breadth workstream's analogue math (AUDIT S7, option c): the study layer must not depend on another
team's private functions, which that team's CI would rename without seeing us.

Copied VERBATIM (bodies unchanged, so distances are bit-equal) from
  api/services/breadth_analogues.py  blob d88f4b2a0a3468dc702a2f022f48b71cd775dfe2  (last commit 3aa501adcc)
    ANALOGUE_METRICS, _compute_stats, _normalized_distance

DRIFT GOES RED ON AGENT CI: tests/test_uct_agent_study_similar.py compares this copy against the live engine functions
on fixed vectors and on the live-parity fixture (bit-equal), and pins ANALOGUE_METRICS. When it fails, re-copy from the
engine (and update the blob sha above); never edit the math here on its own. Nothing under the Breadth team's files is
touched by the study layer.
"""
from __future__ import annotations

import math

ANALOGUE_METRICS = [
    ("breadth_score",      3.0),
    ("uct_exposure",       2.5),
    ("pct_above_50sma",    2.0),
    ("pct_above_200sma",   2.0),
    ("pct_above_20ema",    1.5),
    ("ratio_5day",         1.5),
    ("ratio_10day",        1.0),
    ("vix",                2.0),
    ("mcclellan_osc",      1.5),
    ("cnn_fear_greed",     1.0),
    ("aaii_spread",        1.0),
    ("cboe_putcall",       1.0),
    ("new_52w_highs",      1.0),
    ("new_52w_lows",       1.0),
    ("hi_ratio",           1.0),
    ("stage2_count",       1.0),
]


def _compute_stats(rows: list[dict]) -> tuple[dict, dict]:
    """Compute mean and std for each metric across all rows (for normalization)."""
    sums = {}
    sq_sums = {}
    counts = {}
    for row in rows:
        for key, _ in ANALOGUE_METRICS:
            v = row.get(key)
            if v is not None:
                fv = float(v)
                sums[key] = sums.get(key, 0.0) + fv
                sq_sums[key] = sq_sums.get(key, 0.0) + fv * fv
                counts[key] = counts.get(key, 0) + 1

    means = {}
    stds = {}
    for key, _ in ANALOGUE_METRICS:
        n = counts.get(key, 0)
        if n < 2:
            means[key] = 0.0
            stds[key] = 1.0  # avoid division by zero
        else:
            mu = sums[key] / n
            var = (sq_sums[key] / n) - (mu * mu)
            means[key] = mu
            stds[key] = max(math.sqrt(max(var, 0)), 0.01)  # floor at 0.01

    return means, stds


def _normalized_distance(vec_a: list, vec_b: list, means: dict, stds: dict) -> float:
    """Weighted normalized euclidean distance between two feature vectors."""
    total = 0.0
    weight_sum = 0.0
    for i, (key, weight) in enumerate(ANALOGUE_METRICS):
        a = vec_a[i]
        b = vec_b[i]
        if a is None or b is None:
            continue
        # Z-score normalize
        std = stds.get(key, 1.0)
        norm_a = (a - means.get(key, 0)) / std
        norm_b = (b - means.get(key, 0)) / std
        diff = norm_a - norm_b
        total += weight * (diff * diff)
        weight_sum += weight

    if weight_sum == 0:
        return float("inf")
    return math.sqrt(total / weight_sum)
