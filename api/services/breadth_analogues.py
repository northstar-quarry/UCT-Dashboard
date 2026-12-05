"""api/services/breadth_analogues.py

Historical breadth pattern matching ("analogues").
Finds past dates where market breadth looked most similar to today,
then reports what SPY did in the following 5/10/20/60 trading days.

⛔ KNOWABILITY (2026-12-05, owner direction; knowability audit L2). A session's
breadth is published only AFTER that session's close, so nobody could act on a
match at the match's own close. Every forward return here (the matches, the
base rate beside them, and the event studies that share them) is measured from
the NEXT session's close: entry i + 1, target i + 1 + N. The card states it in
words (FORWARD_RULE). Before this, returns ran from the match's own close, one
session of look-ahead.

Uses the same breadth_monitor.db as the main breadth service.
"""

import json
import math
import time
from typing import Optional

from api.services.breadth_monitor import _conn, get_history


# ── Cache ──────────────────────────────────────────────────────────────────────

# ⛔ ONE ENTRY PER `top_n`, NOT ONE SLOT WITH A `top_n` STAMP.
#
# The single-slot version was correct but thrashed: it compared the stored
# `top_n` and recomputed on a mismatch, so two callers alternating between 5 and
# 10 matches EVICTED EACH OTHER on every request — a full 500-row similarity
# pass each time, on the single-process pod, with the six-hour TTL never once
# doing its job. The whole search is identical up to the final `top_n` cut, so
# both answers can simply be held.
#
# Bounded by construction: `top_n` is `ge=3, le=10` at the router, so this holds
# at most eight entries of a few kilobytes each.
_cache: dict[int, dict] = {}
_CACHE_TTL = 6 * 3600  # 6 hours


# ── Metrics used for similarity comparison ─────────────────────────────────────
# These are the key breadth metrics that characterize market regime.
# Each tuple: (metric_key, weight)
# Higher weight = more important in the similarity calculation.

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


def _get_all_snapshots(lookback_days: int = 500) -> list[dict]:
    """Fetch up to lookback_days of breadth snapshots, newest first."""
    return get_history(lookback_days)


def _extract_vector(row: dict) -> Optional[list[float]]:
    """Extract the analogue feature vector from a breadth row.
    Returns None if too many key metrics are missing."""
    vals = []
    missing = 0
    for key, _weight in ANALOGUE_METRICS:
        v = row.get(key)
        if v is None:
            missing += 1
            vals.append(None)
        else:
            vals.append(float(v))
    # Require at least 60% of metrics present
    if missing > len(ANALOGUE_METRICS) * 0.4:
        return None
    return vals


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


#: THE ENTRY RULE (2026-12-05): breadth is known after the close, so returns start at the NEXT session's close.
FORWARD_ENTRY = "next_close"
FORWARD_ENTRY_OFFSET = 1
#: the member-facing sentence (value-free) both cards show beside their returns
FORWARD_RULE = ("Breadth for a session is published after that session's close, so what SPY did after each match is "
                "measured from the next session's close, not the match's own.")


def _compute_forward_returns(rows_asc: list[dict], idx: int) -> dict:
    """Compute SPY forward returns after the row at `idx` in the ascending-ordered list, entering at the NEXT row's
    close (FORWARD_ENTRY). Returns dict with keys like 'fwd_5d', 'fwd_10d', etc."""
    entry = idx + FORWARD_ENTRY_OFFSET
    if entry >= len(rows_asc):
        return {}
    base_close = rows_asc[entry].get("sp500_close")
    if base_close is None or base_close == 0:
        return {}

    result = {}
    for label, offset in [("fwd_5d", 5), ("fwd_10d", 10), ("fwd_20d", 20), ("fwd_60d", 60)]:
        target_idx = entry + offset
        if target_idx < len(rows_asc):
            future_close = rows_asc[target_idx].get("sp500_close")
            if future_close is not None:
                result[label] = round((future_close - base_close) / base_close * 100, 2)
    return result


def _build_metrics_summary(row: dict) -> dict:
    """Extract key metrics for display in the analogue card."""
    keys_to_show = [
        "breadth_score", "uct_exposure", "pct_above_50sma", "pct_above_200sma",
        "vix", "mcclellan_osc", "ratio_5day", "new_52w_highs", "new_52w_lows",
        "cnn_fear_greed", "aaii_spread", "sp500_close",
    ]
    return {k: row.get(k) for k in keys_to_show if row.get(k) is not None}


def find_analogues(
    current_snapshot: Optional[dict] = None,
    lookback_days: int = 500,
    top_n: int = 5,
    min_gap_days: int = 10,
) -> dict:
    """Find the top_n most similar historical breadth dates.

    Args:
        current_snapshot: Override for 'today' snapshot. If None, uses latest row.
        lookback_days: How many trading days of history to search.
        top_n: Number of analogues to return.
        min_gap_days: Minimum trading days between analogue matches (avoid clustering).

    Returns:
        dict with 'reference_date', 'analogues' list, and 'reference_metrics'.
    """
    # Keyed BY top_n. A request for 10 matches must never be served a result
    # computed for 5 (that was the original defect), and asking for 5 again
    # must not throw away the 10 (that was the fix's own cost).
    now = time.time()
    hit = _cache.get(top_n)
    if hit is not None and (now - hit["ts"]) < _CACHE_TTL:
        return hit["data"]

    rows = _get_all_snapshots(lookback_days)
    if len(rows) < 20:
        return {"reference_date": None, "analogues": [], "reference_metrics": {}}

    # rows is newest-first; reverse for chronological order
    rows_asc = list(reversed(rows))

    # Current snapshot = most recent (last element of ascending list)
    if current_snapshot is None:
        current_snapshot = rows_asc[-1]

    current_vec = _extract_vector(current_snapshot)
    if current_vec is None:
        return {"reference_date": current_snapshot.get("date"), "analogues": [], "reference_metrics": {}}

    # Compute normalization stats across all rows
    means, stds = _compute_stats(rows_asc)

    # Build date → index map for forward return lookup
    date_to_idx = {r["date"]: i for i, r in enumerate(rows_asc)}

    # Score each historical date (exclude last 5 trading days — too recent to be a useful analogue)
    candidates = []
    for i, row in enumerate(rows_asc[:-5]):
        vec = _extract_vector(row)
        if vec is None:
            continue
        dist = _normalized_distance(current_vec, vec, means, stds)
        candidates.append((dist, i, row))

    # Sort by distance (lower = more similar)
    candidates.sort(key=lambda x: x[0])

    # Pick top_n with minimum gap between matches
    selected = []
    used_indices = set()
    for dist, idx, row in candidates:
        if len(selected) >= top_n:
            break
        # Check gap from already-selected indices
        too_close = False
        for used_idx in used_indices:
            if abs(idx - used_idx) < min_gap_days:
                too_close = True
                break
        if too_close:
            continue

        used_indices.add(idx)

        # Similarity score: convert distance to a 0-100% similarity
        # Using exponential decay: sim = 100 * exp(-dist)
        similarity = round(100 * math.exp(-dist), 1)

        forward = _compute_forward_returns(rows_asc, idx)

        selected.append({
            "date": row["date"],
            "similarity": similarity,
            "distance": round(dist, 3),
            "metrics_then": _build_metrics_summary(row),
            "forward_returns": forward,
        })

    result = {
        "reference_date": current_snapshot.get("date"),
        "reference_metrics": _build_metrics_summary(current_snapshot),
        "analogues": selected,
        "forward_entry": FORWARD_ENTRY,
        "forward_rule": FORWARD_RULE,
    }

    # Cache result under its own top_n
    _cache[top_n] = {"ts": now, "data": result}

    return result


def invalidate_cache():
    """Clear the analogues cache (e.g. after new breadth push).

    Every entry, not just the last one written: a push makes yesterday's answer
    stale at EVERY match count, and leaving the others behind would serve a
    pre-push deck to whichever caller asked for a different `top_n`.

    It also drops the deep engine's prepared history and its answers (below), so
    a push is seen by the route on its next request, not six hours later.
    """
    _cache.clear()
    with _deep_lock:
        _deep_state.clear()
        _deep_results.clear()
    try:
        from api.services import breadth_event_studies as _es
        _es.invalidate_cache()
    except Exception:
        pass


# ══════════════════════════════════════════════════════════════════════════════
# DEEP ANALOGUES (2008+) — what the route serves
# ══════════════════════════════════════════════════════════════════════════════
#
# ⭐ WHY A SECOND ENGINE INSTEAD OF EDITING THE ONE ABOVE. `find_analogues` /
# `ANALOGUE_METRICS` / `_compute_stats` / `_normalized_distance` are pinned by the
# UCT Agent (a drift-tested verbatim copy in `uct_agent/study/ops/similar_math.py`
# and parity rails in `tests/test_uct_agent_study_similar.py`). They stay exactly
# as they were. The route now answers from `find_deep_analogues`, and it mirrors
# its close-basis answer into `_cache[top_n]` so `breadth_analogues_held` keeps
# handing the Agent "the answer the route served".
#
# ⭐ WHAT CHANGED AND WHY.
#   * HISTORY: `breadth_monitor.get_history_deep` (collector rows from 2026, rows
#     rebuilt from price history before that) back to DEEP_HISTORY_START, not the
#     ~500 collector-era rows. The old engine could only ever match 2026.
#   * FEATURES: only measures that mean the same thing before and after 2026.
#     Rebuilt rows get the `pct_above_*` family EXACTLY (a share is invariant to
#     how many names the bars store priced that day), but every COUNT comes back
#     scaled by that session's bars coverage (see `breadth_history_recon`'s
#     header), so raw counts are replaced by their share/ratio forms. Survey and
#     rating fields are present only where imported, so every candidate is also
#     put through a RUNTIME coverage rule — a feature is used only if it is
#     non-null on at least MIN_FEATURE_COVERAGE of the sessions since the start.
#     A metric that exists only from 2026 therefore can never dominate: it is
#     simply not in the vector.
#   * DISTANCE: weighted z-scored Euclidean over the features BOTH rows have,
#     and a candidate must carry at least MIN_ROW_WEIGHT_SHARE of the used weight.
#   * RECENCY + SPACING: the last EXCLUDE_RECENT sessions are never matches (they
#     are "today" with a lag), and picks are at least MIN_GAP sessions apart.
#   * FORWARD RETURNS: SPY daily closes from the local bars store (S&P 500 close
#     off the rows only as a fallback), so 2008+ matches have 60-day answers.
#     They start at the NEXT session's close (FORWARD_ENTRY, 2026-12-05: breadth
#     is published after the close), the base rate likewise.
#   * SUMMARY: the 20 closest matches per horizon, beside the base rate over every
#     session since the start — a match set is only interesting against that.

import bisect
import statistics
import threading

DEEP_HISTORY_START = "2008-01-01"
DEEP_SESSIONS = 6000                 # > sessions since 2008; warm-up rows before it are fine
HORIZONS = (("fwd_5d", 5), ("fwd_10d", 10), ("fwd_20d", 20), ("fwd_60d", 60))
SUMMARY_N = 20
EXCLUDE_RECENT = 20
MIN_GAP = 10
MIN_FEATURE_COVERAGE = 0.85
MIN_ROW_WEIGHT_SHARE = 0.7
_DEEP_TTL = 6 * 3600
_LIVE_TTL = 5 * 60
_MIN_DEEP_ROWS = 60

# (key, weight, label, transform). `transform="log"` for unbounded ratios so one
# lopsided week cannot own the z-score.
#   * pct_above_*: exact in rebuilt rows — the backbone of the vector.
#   * ratio_5day / ratio_10day: up-4% vs down-4% counts; both counts are scaled by
#     the same coverage, so their quotient survives.
#   * hi_ratio / lo_ratio: % of the universe at 52-week highs / lows (the share
#     form of new_52w_highs / new_52w_lows).
#   * ad_share_ema10 (derived): 10-session EMA of advancing/(advancing+declining)
#     — the share form of the McClellan / A-D family, same EMA as Zweig.
#   * stage2_share (derived): stage2_count / universe_count, the share form.
#   * cboe_putcall, aaii_spread, cnn_fear_greed, vix: imported or collected
#     series; kept only if the coverage rule passes on the deployed store.
DEEP_FEATURES = [
    ("pct_above_10sma",  1.0, "% above 10-day MA",   None),
    ("pct_above_20sma",  1.5, "% above 20-day MA",   None),
    ("pct_above_50sma",  2.0, "% above 50-day MA",   None),
    ("pct_above_200sma", 2.0, "% above 200-day MA",  None),
    ("ratio_5day",       1.5, "5-day up/down ratio", "log"),
    ("ratio_10day",      1.0, "10-day up/down ratio", "log"),
    ("hi_ratio",         1.0, "% at 52-week highs",  None),
    ("lo_ratio",         1.0, "% at 52-week lows",   None),
    ("ad_share_ema10",   1.5, "Advancers share (10-day EMA)", None),
    ("stage2_share",     1.0, "Stage 2 share",       None),
    ("cboe_putcall",     0.75, "CBOE put/call",      None),
    ("vix",              1.5, "VIX",                 None),
    ("aaii_spread",      0.5, "AAII bull-bear spread", None),
    ("cnn_fear_greed",   0.5, "CNN Fear & Greed",    None),
]

# Never in the vector, by design (the coverage rule would not catch these: they
# can be non-null pre-2026 and still mean something different there).
DEEP_EXCLUDED = [
    ("breadth_score", "Composite whose inputs differ between rebuilt and collected rows"),
    ("uct_exposure", "A rating, not a measurement; pre-2026 values are a model's estimate"),
    ("new_52w_highs", "Count scaled by bars coverage before 2026; hi_ratio used instead"),
    ("new_52w_lows", "Count scaled by bars coverage before 2026; lo_ratio used instead"),
    ("stage2_count", "Count scaled by bars coverage before 2026; stage2_share used instead"),
    ("mcclellan_osc", "Built from coverage-scaled counts; ad_share_ema10 used instead"),
]

_DERIVED = {"ad_share_ema10", "stage2_share"}
_DISPLAY_EXTRA = ("pct_above_20sma", "hi_ratio", "lo_ratio", "cboe_putcall")

_deep_lock = threading.Lock()
_deep_state: dict = {}               # {"ts", "token", ...prepared history}
_deep_results: dict = {}             # {(reference_date, kind): {"ts", "data"}}


# ── seams (tests monkeypatch these; production reads the stores) ──────────────

def _load_deep_rows() -> list:
    """Deep Monitor history, newest first (the Monitor's own reader, no second one)."""
    from api.services import breadth_monitor as bm
    return bm.get_history_deep(DEEP_SESSIONS)


def _load_price_closes() -> dict:
    """{YYYY-MM-DD: SPY daily close} from the local bars store (no network)."""
    try:
        from api.services import local_bars
        bars = local_bars.read_bars("SPY", local_bars.DAILY_TF, 8000) or []
    except Exception:
        bars = []
    out = {}
    for b in bars:
        t = str(b.get("t") or "")
        c = b.get("c")
        if len(t) == 8 and isinstance(c, (int, float)) and c > 0:
            out[f"{t[:4]}-{t[4:6]}-{t[6:]}"] = float(c)
    return out


# ── pure helpers ──────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _transform(v: Optional[float], how: Optional[str]) -> Optional[float]:
    if v is None:
        return None
    if how == "log":
        return math.log(v) if v > 0 else None
    return v


def feature_rows(rows_asc: list) -> list:
    """One {feature_key: transformed value or None} per row, oldest first.

    Derived features are computed IN ORDER (the EMA is path-dependent), so a live
    row appended at the end gets the EMA its stored history implies."""
    out = []
    k = 2.0 / 11.0
    ema, seen = None, 0
    for r in rows_asc:
        fv = {}
        for key, _w, _l, how in DEEP_FEATURES:
            if key in _DERIVED:
                continue
            fv[key] = _transform(_num(r.get(key)), how)
        a, d = _num(r.get("advancing")), _num(r.get("declining"))
        share = a / (a + d) if (a is not None and d is not None and (a + d) > 0) else None
        if share is not None:
            seen += 1
            ema = share if ema is None else share * k + ema * (1 - k)
        fv["ad_share_ema10"] = (ema * 100.0) if (share is not None and seen >= 10) else None
        s2, uni = _num(r.get("stage2_count")), _num(r.get("universe_count"))
        fv["stage2_share"] = (s2 / uni * 100.0) if (s2 is not None and uni) else None
        out.append(fv)
    return out


def feature_coverage(feats: list) -> dict:
    """{key: share of rows where the feature is non-null}."""
    n = len(feats) or 1
    return {key: sum(1 for f in feats if f.get(key) is not None) / n for key, *_ in DEEP_FEATURES}


def feature_stats(feats: list, keys: list) -> tuple:
    means, stds = {}, {}
    for key in keys:
        vals = [f[key] for f in feats if f.get(key) is not None]
        if len(vals) < 2:
            means[key], stds[key] = 0.0, 1.0
            continue
        mu = sum(vals) / len(vals)
        var = sum((v - mu) ** 2 for v in vals) / len(vals)
        means[key], stds[key] = mu, max(math.sqrt(var), 1e-6)
    return means, stds


def deep_distance(ref: dict, cand: dict, used: list, stds: dict) -> Optional[float]:
    """Weighted z-scored Euclidean over the used features both rows carry. None when
    the candidate carries less than MIN_ROW_WEIGHT_SHARE of the used weight."""
    total_w = sum(w for _k, w in used)
    acc = w_sum = 0.0
    for key, w in used:
        a, b = ref.get(key), cand.get(key)
        if a is None or b is None:
            continue
        z = (a - b) / stds[key]
        acc += w * z * z
        w_sum += w
    if total_w <= 0 or w_sum < MIN_ROW_WEIGHT_SHARE * total_w:
        return None
    return math.sqrt(acc / w_sum)


def forward_returns_for(date_str: str, price_dates: list, closes: dict) -> dict:
    """{fwd_Nd: pct} on the price series' own session calendar, entering at the NEXT session's close (FORWARD_ENTRY:
    breadth for `date_str` is published after its close). Absent = not yet."""
    i = bisect.bisect_left(price_dates, date_str)
    if i >= len(price_dates) or price_dates[i] != date_str:
        return {}
    e = i + FORWARD_ENTRY_OFFSET
    if e >= len(price_dates):
        return {}
    base = closes[price_dates[e]]
    out = {}
    for label, off in HORIZONS:
        j = e + off
        if j < len(price_dates):
            out[label] = round((closes[price_dates[j]] / base - 1.0) * 100.0, 2)
    return out


def horizon_stats(vals: list) -> dict:
    """n / share_higher / median / worst / best over a list of forward returns."""
    vals = [v for v in vals if v is not None]
    if not vals:
        return {"n": 0, "higher": 0, "share_higher": None, "median": None, "worst": None, "best": None}
    higher = sum(1 for v in vals if v > 0)
    return {"n": len(vals), "higher": higher, "share_higher": round(higher / len(vals), 4),
            "median": round(statistics.median(vals), 2), "worst": round(min(vals), 2),
            "best": round(max(vals), 2)}


def select_spaced(scored: list, n: int, min_gap: int) -> list:
    """Greedy pick from [(dist, idx, ...)] sorted by (dist, idx), at least min_gap apart."""
    picked = []
    for item in sorted(scored, key=lambda x: (x[0], x[1])):
        if len(picked) >= n:
            break
        if any(abs(item[1] - p[1]) < min_gap for p in picked):
            continue
        picked.append(item)
    return picked


# ── prepared history (one per stored history, 6h) ─────────────────────────────

def _prepare(now: float) -> Optional[dict]:
    raw = [r for r in (_load_deep_rows() or []) if r.get("date") and not r.get("_live")]
    by = {r["date"]: r for r in raw}
    rows_asc = [by[d] for d in sorted(by)]
    feats = feature_rows(rows_asc)
    first = bisect.bisect_left([r["date"] for r in rows_asc], DEEP_HISTORY_START)
    span_rows, span_feats = rows_asc[first:], feats[first:]
    if len(span_rows) < _MIN_DEEP_ROWS:
        return None

    closes = _load_price_closes()
    if not closes:                                      # fallback: the rows' own S&P close
        closes = {r["date"]: float(r["sp500_close"]) for r in rows_asc
                  if _num(r.get("sp500_close")) and float(r["sp500_close"]) > 0}
        basis = "S&P 500 close"
    else:
        basis = "SPY daily close"
    price_dates = sorted(closes)

    fwd = [forward_returns_for(r["date"], price_dates, closes) for r in span_rows]
    base = {label: {k: v for k, v in horizon_stats([f.get(label) for f in fwd]).items()
                    if k in ("n", "share_higher", "median")}
            for label, _off in HORIZONS}

    cov = feature_coverage(span_feats)
    eligible = [key for key, *_ in DEEP_FEATURES if cov[key] >= MIN_FEATURE_COVERAGE]
    means, stds = feature_stats(span_feats, eligible)
    return {
        "forward_entry": FORWARD_ENTRY, "forward_rule": FORWARD_RULE,
        "ts": now, "token": rows_asc[-1]["date"], "rows": span_rows, "feats": span_feats,
        "all_rows": rows_asc, "fwd": fwd, "base": base, "coverage": cov, "eligible": eligible,
        "means": means, "stds": stds, "price_dates": price_dates, "closes": closes, "basis": basis,
    }


def deep_state(now: Optional[float] = None) -> Optional[dict]:
    """The prepared 2008+ history, cached 6h (and dropped on every breadth push)."""
    now = time.time() if now is None else now
    with _deep_lock:
        st = _deep_state.get("v")
        if st is not None and (now - st["ts"]) < _DEEP_TTL:
            return st
        st = _prepare(now)
        _deep_state.clear()
        if st is not None:
            _deep_state["v"] = st
        _deep_results.clear()
        return st


def _metrics_view(row: dict, extra_keys: list) -> dict:
    out = _build_metrics_summary(row)
    for k in extra_keys:
        if k in _DERIVED:
            continue
        v = row.get(k)
        if v is not None and k not in out:
            out[k] = v
    return out


def _empty(reference_date=None, top_n=5, kind="close") -> dict:
    return {"reference_date": reference_date, "reference_metrics": {}, "analogues": [],
            "top_n": top_n, "reference_kind": kind, "closest": [], "summary": None,
            "base_rate": None, "features_used": [], "features_excluded": [],
            "history_start": None, "history_end": None, "history_sessions": 0}


def _compute_deep(st: dict, live_row: Optional[dict]) -> dict:
    rows, feats = st["rows"], st["feats"]
    if live_row is not None:
        kind = "live"
        ref_row = dict(live_row)
        ref_feat = feature_rows(st["all_rows"] + [ref_row])[-1]
        ref_pos = len(rows)
    else:
        kind = "close"
        ref_row, ref_feat, ref_pos = rows[-1], feats[-1], len(rows) - 1

    used_keys = [k for k in st["eligible"] if ref_feat.get(k) is not None]
    weights = {key: w for key, w, *_ in DEEP_FEATURES}
    labels = {key: lab for key, _w, lab, _t in DEEP_FEATURES}
    used = [(k, weights[k]) for k in used_keys]
    excluded = []
    for key, _w, lab, _t in DEEP_FEATURES:
        if key in used_keys:
            continue
        cov = st["coverage"][key]
        reason = (f"Present on {round(cov * 100)}% of sessions since {rows[0]['date'][:4]}"
                  if cov < MIN_FEATURE_COVERAGE else "Not in today's reading")
        excluded.append({"key": key, "label": lab, "reason": reason})
    excluded += [{"key": k, "label": k, "reason": why} for k, why in DEEP_EXCLUDED]

    out = _empty(ref_row.get("date"), kind=kind)
    out.update(features_excluded=excluded, history_start=rows[0]["date"],
               history_end=rows[-1]["date"], history_sessions=len(rows),
               base_rate=st["base"], forward_basis=st["basis"],
               forward_entry=st["forward_entry"], forward_rule=st["forward_rule"],
               reference_metrics=_metrics_view(ref_row, used_keys),
               features_used=[{"key": k, "label": labels[k], "weight": weights[k],
                               "coverage": round(st["coverage"][k], 3)} for k in used_keys],
               method={"distance": "weighted z-scored euclidean over shared features",
                       "exclude_recent": EXCLUDE_RECENT, "min_gap": MIN_GAP,
                       "min_feature_coverage": MIN_FEATURE_COVERAGE,
                       "min_row_weight_share": MIN_ROW_WEIGHT_SHARE, "summary_n": SUMMARY_N})
    if not used:
        return out

    stds = st["stds"]
    last_ok = ref_pos - EXCLUDE_RECENT
    scored = []
    for i in range(0, max(0, last_ok + 1)):
        dist = deep_distance(ref_feat, feats[i], used, stds)
        if dist is not None:
            scored.append((dist, i))
    picked = select_spaced(scored, SUMMARY_N, MIN_GAP)

    closest = []
    for dist, i in picked:
        r = rows[i]
        closest.append({
            "date": r["date"],
            "similarity": round(100 * math.exp(-dist), 1),
            "distance": round(dist, 3),
            "metrics_then": _metrics_view(r, used_keys),
            "forward_returns": st["fwd"][i],
            "reconstructed": bool(r.get("_reconstructed")),
        })
    horizons = {}
    for label, _off in HORIZONS:
        h = horizon_stats([c["forward_returns"].get(label) for c in closest])
        h["base"] = st["base"][label]
        horizons[label] = h
    out.update(closest=closest, summary={"n": len(closest), "horizons": horizons})
    return out


def find_deep_analogues(top_n: int = 5, live_row: Optional[dict] = None) -> dict:
    """The route's answer: today's (or the live) breadth matched against every
    session since DEEP_HISTORY_START. Backward compatible with `find_analogues`
    (`reference_date`, `reference_metrics`, `analogues[]` with `date`,
    `similarity`, `distance`, `metrics_then`, `forward_returns`) plus the new
    fields documented on `_compute_deep`/`_empty`."""
    now = time.time()
    st = deep_state(now)
    kind = "live" if live_row is not None else "close"
    if st is None:
        return _empty(live_row.get("date") if live_row else None, top_n=top_n, kind=kind)

    ref_date = live_row.get("date") if live_row is not None else st["token"]
    ttl = _LIVE_TTL if kind == "live" else _DEEP_TTL
    ck = (ref_date, kind)
    with _deep_lock:
        hit = _deep_results.get(ck)
    if hit is None or (now - hit["ts"]) >= ttl:
        data = _compute_deep(st, live_row)
        with _deep_lock:
            if len(_deep_results) > 16:
                _deep_results.clear()
            _deep_results[ck] = {"ts": now, "data": data}
    else:
        data = hit["data"]

    result = {**data, "top_n": top_n, "analogues": data["closest"][:top_n]}
    if kind == "close":
        # The held reader (`breadth_analogues_held`) gives the UCT Agent "the answer
        # the route served" out of `_cache` — keep handing it that.
        _cache[top_n] = {"ts": now, "data": result}
    return result
