"""api/services/breadth_event_studies.py

Event studies: every time a named Event Ledger signal fired since 2008, and what
SPY did over the next 5/10/20/60 sessions — beside the base rate over every
session in the same span.

⭐ THE DEFINITIONS ARE THE LEDGER'S. `app/src/pages/breadth/views/breadthEvents.js`
owns them (thresholds from the metric's own tier, a published formula, or a
percentile). They are ported here one for one; where the client's definition
cannot be carried across 2008+ unchanged the port says so in `study_note`:

  * The two percentile events rank "the loaded window" on the client. Over 18
    years that becomes a TRAILING window of PCTILE_WINDOW sessions (no
    look-ahead), and they rank `lo_ratio` / `hi_ratio` (share of the universe)
    rather than the raw counts, because counts in rows rebuilt from price history
    are scaled by that day's bars coverage.
  * The McClellan / HVC / ATR tier events keep the tier thresholds, which are on
    counts; before 2026 those counts are coverage-scaled, so the note says so.
  * Every detector is null-aware: a session where the input is absent is "not
    measurable", never "did not fire". Each event reports how many sessions it
    could be measured on and from when — an event that only exists in collector
    rows shows that instead of a misleading zero.

Clustered firings are de-duplicated with a COOLDOWN: after a counted firing,
further firings within COOLDOWN sessions are not new occurrences.

The history, the price series and the base rate are the analogue engine's
(`breadth_analogues.deep_state`) — one reader, one forward-return rule: since
2026-12-05 that rule enters at the NEXT session's close (a firing is seen only
once that session's breadth is published, after its close), and the answer
says so (`forward_entry`, `forward_rule`).
"""
from __future__ import annotations

import bisect
import threading
import time
from typing import Optional

from api.services import breadth_analogues as ba

COOLDOWN = 10
PCTILE_WINDOW = 252
PCTILE_Q = 0.95
PCTILE_MIN_N = 20                     # ceil(1 / (1 - 0.95)), the client's floor
ZWEIG_PERIOD = 10
ZWEIG_LOW = 0.40
ZWEIG_HIGH = 0.615
ZWEIG_WINDOW = 10
VOL_SHARE = 0.9

_lock = threading.Lock()
_cache: dict = {}


def invalidate_cache() -> None:
    with _lock:
        _cache.clear()


# ── detectors: (rows_asc, ctx, i) -> True / False / None (not measurable) ─────

def _num(v):
    return ba._num(v)


def _vol_share(row) -> Optional[float]:
    r = _num(row.get("up_vol_ratio"))
    if r is None or r < 0:
        return None
    return r / (1 + r)


def _tier_between(key, lo, hi):
    """Fires when lo < value <= hi (the heatmap getTier bands)."""
    def detect(rows, ctx, i):
        v = _num(rows[i].get(key))
        if v is None:
            return None
        return lo < v <= hi
    return detect


def _ftd(rows, ctx, i):
    # (owner 2026-12-03) O'Neil's rule on the index bars (breadth_bottoming.oneil_ftd): day 4+ of a rally attempt, the
    # S&P 500 or the Nasdaq up 1.25%+ on higher volume than the session before. None where the bars are missing.
    return ctx["bottom"]["ftd"][i]


# A Follow-Through Day that lands within this many sessions of an earlier one is "stacked" (owner 2026-12-03: "a
# follow-through day stacked after a follow-through day … multiple in a row").
FTD_STACK_WINDOW = 10


def ftd_stack_count(ftd: list, i, window: int = FTD_STACK_WINDOW) -> Optional[int]:
    """How many Follow-Through Days (`ftd`: the per-session list), today's included, fell in the last `window`
    sessions — None when today's is unmeasurable, 0 when today is not one."""
    if ftd[i] is None:
        return None
    if ftd[i] is not True:
        return 0
    return 1 + sum(1 for k in range(max(0, i - window), i) if ftd[k] is True)


def _ftd_stack(rows, ctx, i):
    k = ftd_stack_count(ctx["bottom"]["ftd"], i)
    return None if k is None else k >= 2


def _zweig(rows, ctx, i):
    e = ctx["zweig"]
    if e[i] is None:
        return None
    if e[i] <= ZWEIG_HIGH:
        return False
    return any(e[k] is not None and e[k] < ZWEIG_LOW for k in range(max(0, i - ZWEIG_WINDOW), i))


def _vol90up(rows, ctx, i):
    s = _vol_share(rows[i])
    return None if s is None else s >= VOL_SHARE


def _vol90dn(rows, ctx, i):
    s = _vol_share(rows[i])
    return None if s is None else s <= 1 - VOL_SHARE


def _pctile(field):
    def detect(rows, ctx, i):
        cut = ctx["cuts"][field][i]
        v = _num(rows[i].get(field))
        return None if (cut is None or v is None) else v >= cut
    return detect


_COUNT_NOTE = "Tier thresholds are on counts; before 2026 counts are scaled by bars coverage"


def _bottom(kind):
    """The bottoming sequence's two signals (`breadth_bottoming`, owner 2026-12-02), read off the context."""
    def detect(rows, ctx, i):
        return ctx["bottom"][kind][i]
    return detect


# ── research signals (owner 2026-12-03: "build 1, 2, 4 and 7") ────────────────
#   Deemer Breakaway Momentum   10-day advancing / 10-day declining crosses ABOVE 1.97 (Walter Deemer). A ratio of
#                               two counts scaled by the same coverage, so it holds before 2026 too.
#   Lowry 90% pair              a 90% up-volume day within LOWRY_WINDOW sessions after a 90% down-volume day.
#   Hindenburg Omen             CONFIRMED: a 2nd split-market day within HINDENBURG_CONFIRM sessions of another. A
#                               split-market day: new highs AND new lows each ≥ HINDENBURG_SHARE% of the universe, new
#                               highs ≤ 2× new lows, the S&P above its close 50 sessions ago, McClellan below zero.
#                               The 2.2% line is NYSE issues; ours is the UCT universe — the history decides if it fits.
#   A/D line divergence         the S&P closes at a 252-session high while the advance-decline line (cumulative
#                               (adv − dec) / (adv + dec), the share form so coverage cannot bend it) is below a high it
#                               set at least AD_DIV_MIN_AGE sessions earlier.
DEEMER_PERIOD = 10
DEEMER_RATIO = 1.97
LOWRY_WINDOW = 10
HINDENBURG_SHARE = 2.2
HINDENBURG_CONFIRM = 36
AD_DIV_LOOKBACK = 252
AD_DIV_MIN_AGE = 20


def deemer_ratios(rows: list, period: int = DEEMER_PERIOD) -> list:
    out = []
    for i in range(len(rows)):
        if i + 1 < period:
            out.append(None)
            continue
        win = rows[i + 1 - period: i + 1]
        a = [_num(r.get("advancing")) for r in win]
        d = [_num(r.get("declining")) for r in win]
        if any(v is None for v in a + d) or sum(d) <= 0:
            out.append(None)
        else:
            out.append(sum(a) / sum(d))
    return out


def _deemer(rows, ctx, i):
    r = ctx["deemer"]
    if r[i] is None or i == 0 or r[i - 1] is None:
        return None
    return r[i] > DEEMER_RATIO and r[i - 1] <= DEEMER_RATIO


def lowry_pair_gap(rows, i, window: int = LOWRY_WINDOW) -> Optional[int]:
    """Sessions since the 90% down-volume day that today's 90% up-volume day answers — None when unmeasurable or no
    pair (0 is never returned)."""
    s = _vol_share(rows[i])
    if s is None or s < VOL_SHARE:
        return None
    for k in range(i - 1, max(-1, i - window - 1), -1):
        sk = _vol_share(rows[k])
        if sk is not None and sk <= 1 - VOL_SHARE:
            return i - k
    return None


def _lowry_pair(rows, ctx, i):
    if _vol_share(rows[i]) is None:
        return None
    return lowry_pair_gap(rows, i) is not None


_nyse_cache: dict = {}
NYSE_TTL = 3600


def load_nyse_hl() -> dict:
    """{date: {nh, nl, adv, dec}} for the NYSE universe from the canonical store; {} when there is none (dev)."""
    hit = _nyse_cache.get("v")
    if hit and time.time() - hit[0] < NYSE_TTL:
        return hit[1]
    out: dict = {}
    try:
        from api.services import breadth_daily_ohlc as bdo
        for key, metric in (("nh", "new_52w_highs"), ("nl", "new_52w_lows"), ("adv", "advancing"),
                            ("dec", "declining")):
            for d, v in (bdo.history(metric, 8000, "nyse") or {}).items():
                x = _num(v.get("c") if isinstance(v, dict) else v)
                if x is not None:
                    out.setdefault(d, {})[key] = x
    except Exception:
        out = {}
    out = {d: v for d, v in out.items() if len(v) == 4}
    _nyse_cache["v"] = (time.time(), out)
    return out


def split_market_days(rows: list, nyse: dict) -> list:
    """Per session: True / False / None — the Hindenburg Omen's split-market conditions (unconfirmed), measured on
    the NYSE as the Omen is defined (calibrated 2026-12-03 on production, count-only: the UCT universe matched 2 of 8
    documented Omens, the NYSE 5 of 8; the misses are months driven by bond funds and preferreds, which our
    common-stock NYSE universe leaves out). Share = of issues traded (advancing + declining); McClellan = 19/39-day
    EMAs of NYSE net advances; the S&P stands in for the NYSE Composite's 50-day rule."""
    days = [nyse.get(r.get("date")) for r in rows]
    k19, k39 = 2 / 20, 2 / 40
    e19 = e39 = None
    mcc = []
    for d in days:
        if d is None:
            mcc.append(None)
            continue
        net = d["adv"] - d["dec"]
        e19 = net if e19 is None else net * k19 + e19 * (1 - k19)
        e39 = net if e39 is None else net * k39 + e39 * (1 - k39)
        mcc.append(e19 - e39)
    out = []
    for i, r in enumerate(rows):
        d = days[i]
        c = _num(r.get("sp500_close"))
        c50 = _num(rows[i - 50].get("sp500_close")) if i >= 50 else None
        tot = (d["adv"] + d["dec"]) if d else 0
        if d is None or not tot or c is None or c50 is None or mcc[i] is None:
            out.append(None)
            continue
        hi, lo = d["nh"] / tot * 100, d["nl"] / tot * 100
        out.append(hi >= HINDENBURG_SHARE and lo >= HINDENBURG_SHARE and d["nh"] <= 2 * d["nl"] and c > c50
                   and mcc[i] < 0)
    return out


def confirmed_omens(split: list, confirm: int = HINDENBURG_CONFIRM) -> list:
    """Per session: a CONFIRMED Omen (a split day with another in the previous `confirm` sessions); None where the
    day is unmeasurable."""
    return [None if s is None else bool(s) and any(split[k] for k in range(max(0, i - confirm), i))
            for i, s in enumerate(split)]


def _hindenburg(rows, ctx, i):
    """One warning per cluster: the first confirmed day with no confirmed day in the previous 36 sessions."""
    c = ctx["omen"]
    if c[i] is None:
        return None
    return c[i] and not any(c[k] for k in range(max(0, i - HINDENBURG_CONFIRM), i))


def ad_line(rows: list) -> list:
    """The cumulative advance-decline line in share form; a missing session carries the line (None before the first)."""
    out, total, seen = [], 0.0, False
    for r in rows:
        a, d = _num(r.get("advancing")), _num(r.get("declining"))
        if a is not None and d is not None and a + d > 0:
            total += (a - d) / (a + d)
            seen = True
        out.append(total if seen else None)
    return out


def ad_divergence_age(rows, ctx, i) -> Optional[int]:
    """When the S&P closes at a AD_DIV_LOOKBACK-session high: how many sessions ago the A/D line set the high it is
    still below (0 = no divergence). None when unmeasurable."""
    if i < AD_DIV_LOOKBACK:
        return None
    closes = [_num(rows[k].get("sp500_close")) for k in range(i - AD_DIV_LOOKBACK + 1, i + 1)]
    line = ctx["ad"][i - AD_DIV_LOOKBACK + 1: i + 1]
    if any(v is None for v in closes) or any(v is None for v in line):
        return None
    if closes[-1] < max(closes):
        return 0
    top = max(range(len(line)), key=lambda k: line[k])
    age = len(line) - 1 - top
    return age if line[-1] < line[top] else 0


def _ad_divergence(rows, ctx, i):
    age = ad_divergence_age(rows, ctx, i)
    return None if age is None else age >= AD_DIV_MIN_AGE

EVENTS = [
    {"key": "ftd", "label": "Follow-Through Day", "family": "thrust", "basis": "formula",
     "detect": _ftd, "study_note": "O'Neil: day 4+ of a rally attempt, the S&P 500 or Nasdaq 100 up 1.25%+ on higher volume than the day before"},
    {"key": "ftdStack", "label": "Stacked Follow-Through Day", "family": "thrust", "basis": "formula",
     "detect": _ftd_stack,
     "study_note": f"A Follow-Through Day with another in the previous {FTD_STACK_WINDOW} sessions"},
    {"key": "zweig", "label": "Zweig Breadth Thrust", "family": "thrust", "basis": "formula",
     "detect": _zweig, "study_note": None},
    {"key": "vol90up", "label": "90% Up Volume Day", "family": "volume", "basis": "formula",
     "detect": _vol90up, "study_note": None},
    {"key": "vol90dn", "label": "90% Down Volume Day", "family": "volume", "basis": "formula",
     "detect": _vol90dn, "study_note": None},
    {"key": "mcclellanHot", "label": "McClellan Overbought", "family": "oscillator", "basis": "tier",
     "detect": _tier_between("mcclellan_osc", 80, 200), "study_note": _COUNT_NOTE},
    {"key": "mcclellanCold", "label": "McClellan Oversold", "family": "oscillator", "basis": "tier",
     "detect": _tier_between("mcclellan_osc", -200, -80), "study_note": _COUNT_NOTE},
    {"key": "hvcSurge", "label": "HVC Surge", "family": "supply", "basis": "tier",
     "detect": _tier_between("hvc_52w", 100, float("inf")), "study_note": _COUNT_NOTE},
    {"key": "atrFroth", "label": "ATR Extension Froth", "family": "supply", "basis": "tier",
     "detect": _tier_between("atr_ext_7", 50, float("inf")), "study_note": _COUNT_NOTE},
    {"key": "lowWashout", "label": "New-Low Washout", "family": "washout", "basis": "percentile",
     "detect": _pctile("lo_ratio"),
     "study_note": f"% at 52-week lows in the top 5% of the trailing {PCTILE_WINDOW} sessions"},
    {"key": "highThrust", "label": "New-High Thrust", "family": "thrust", "basis": "percentile",
     "detect": _pctile("hi_ratio"),
     "study_note": f"% at 52-week highs in the top 5% of the trailing {PCTILE_WINDOW} sessions"},
    {"key": "capitulation", "label": "Capitulation Day", "family": "washout", "basis": "composite",
     "detect": _bottom("capitulation"),
     "study_note": "In a capitulation zone (4 of 6 extremes): a 90% down-volume day, the VIX extreme and new lows in the top 5% of the year"},
    {"key": "upsideReversal", "label": "Upside Reversal", "family": "washout", "basis": "composite",
     "detect": _bottom("reversal"),
     "study_note": "Within 3 sessions of a capitulation zone: SPY undercuts the prior low, then closes above the prior close in the top half of its range"},
    {"key": "deemer", "label": "Deemer Breakaway Momentum", "family": "thrust", "basis": "formula",
     "detect": _deemer,
     "study_note": f"{DEEMER_PERIOD}-day advancing ÷ {DEEMER_PERIOD}-day declining crosses above {DEEMER_RATIO}"},
    {"key": "lowryPair", "label": "Lowry 90% Pair", "family": "volume", "basis": "formula",
     "detect": _lowry_pair,
     "study_note": f"A 90% up-volume day within {LOWRY_WINDOW} sessions after a 90% down-volume day"},
    {"key": "hindenburg", "label": "Hindenburg Omen", "family": "warning", "basis": "formula",
     "detect": _hindenburg,
     "study_note": (f"On the NYSE, one per cluster: a 2nd split-market day within {HINDENBURG_CONFIRM} sessions (new "
                    f"highs and lows each ≥ {HINDENBURG_SHARE}% of issues, highs ≤ 2× lows, S&P above 50 sessions ago, "
                    f"NYSE McClellan below zero). Our NYSE is common stock only, without the bond funds behind some "
                    f"published Omens")},
    {"key": "adDivergence", "label": "A/D Line Divergence", "family": "warning", "basis": "formula",
     "detect": _ad_divergence,
     "study_note": (f"The S&P at a {AD_DIV_LOOKBACK}-session closing high while the advance-decline line is below a "
                    f"high it set {AD_DIV_MIN_AGE}+ sessions earlier")},
]


# ── context ────────────────────────────────────────────────────────────────────

def zweig_ema(ratios: list) -> list:
    k = 2 / (ZWEIG_PERIOD + 1)
    out, ema, seen = [], None, 0
    for r in ratios:
        if r is None:
            out.append(None)
            continue
        seen += 1
        ema = r if ema is None else r * k + ema * (1 - k)
        out.append(ema if seen >= ZWEIG_PERIOD else None)
    return out


def trailing_cuts(vals: list, window: int = PCTILE_WINDOW, q: float = PCTILE_Q,
                  min_n: int = PCTILE_MIN_N) -> list:
    """The q-quantile (client rule: sorted[floor(n*q)]) of the trailing `window`
    non-null values INCLUDING the current session; None until min_n exist."""
    out, sorted_win, queue = [], [], []
    for v in vals:
        if v is not None:
            bisect.insort(sorted_win, v)
            queue.append(v)
            if len(queue) > window:
                old = queue.pop(0)
                del sorted_win[bisect.bisect_left(sorted_win, old)]
        n = len(sorted_win)
        out.append(sorted_win[min(n - 1, int(n * q))] if n >= min_n else None)
    return out


def build_context(rows: list, ohlc: Optional[dict] = None, nyse: Optional[dict] = None, qqq: Optional[dict] = None) -> dict:
    """`nyse` {date: {nh, nl, adv, dec}} for the Hindenburg Omen; None reads the canonical store."""
    split = split_market_days(rows, load_nyse_hl() if nyse is None else nyse)
    ratios = []
    for r in rows:
        a, d = _num(r.get("advancing")), _num(r.get("declining"))
        ratios.append(a / (a + d) if (a is not None and d is not None and a + d > 0) else None)
    from api.services import breadth_bottoming
    return {
        "bottom": breadth_bottoming.analyze(rows, ohlc, qqq),
        "zweig": zweig_ema(ratios),
        "deemer": deemer_ratios(rows),
        "split": split,
        "omen": confirmed_omens(split),
        "ad": ad_line(rows),
        "cuts": {f: trailing_cuts([_num(r.get(f)) for r in rows]) for f in ("lo_ratio", "hi_ratio")},
    }


def dedupe(fired_idx: list, cooldown: int = COOLDOWN) -> list:
    """Keep a firing only if it is at least `cooldown` sessions after the last KEPT one."""
    kept = []
    for i in fired_idx:
        if not kept or i - kept[-1] >= cooldown:
            kept.append(i)
    return kept


def study(rows: list, fwd: list, start_idx: int = 0, cooldown: int = COOLDOWN,
          ohlc: Optional[dict] = None, qqq: Optional[dict] = None) -> list:
    """Per event over `rows` (oldest first; rows before start_idx are warm-up only). `ohlc`: SPY daily bars for the
    upside reversal (unmeasurable without them)."""
    ctx = build_context(rows, ohlc, qqq=qqq)
    out = []
    for ev in EVENTS:
        fired, measurable, first = [], 0, None
        for i in range(start_idx, len(rows)):
            hit = ev["detect"](rows, ctx, i)
            if hit is None:
                continue
            measurable += 1
            if first is None:
                first = rows[i]["date"]
            if hit:
                fired.append(i)
        kept = dedupe(fired, cooldown)
        forward = {}
        for label, _off in ba.HORIZONS:
            h = ba.horizon_stats([fwd[i].get(label) for i in kept])
            forward[label] = {k: h[k] for k in ("n", "share_higher", "median")}
        out.append({
            "key": ev["key"], "label": ev["label"], "family": ev["family"], "basis": ev["basis"],
            "study_note": ev["study_note"],
            "occurrences": len(kept), "raw_firings": len(fired),
            "measurable_sessions": measurable, "measurable_from": first,
            "last_date": rows[kept[-1]]["date"] if kept else None,
            "dates": [rows[i]["date"] for i in kept][-60:],
            "forward": forward,
        })
    return out


def _spy_ohlc() -> dict:
    from api.services import breadth_bottoming
    return breadth_bottoming.load_spy_ohlc()


def _qqq_ohlc() -> dict:
    from api.services import breadth_bottoming
    return breadth_bottoming.load_qqq_ohlc()


def event_studies() -> dict:
    st = ba.deep_state()
    if st is None:
        return {"history_start": None, "history_end": None, "sessions": 0, "events": [],
                "base_rate": None, "cooldown": COOLDOWN, "forward_basis": None}
    with _lock:
        hit = _cache.get("v")
        if hit is not None and hit["token"] == st["token"] and hit["state_ts"] == st["ts"]:
            return hit["data"]

    # Warm-up: the rows before the span feed the EMA / trailing percentile so the
    # first 2008 session is measured like any other.
    all_rows = st["all_rows"]
    start_idx = len(all_rows) - len(st["rows"])
    fwd = [{}] * start_idx + st["fwd"]
    data = {
        "history_start": st["rows"][0]["date"], "history_end": st["rows"][-1]["date"],
        "sessions": len(st["rows"]), "cooldown": COOLDOWN, "forward_basis": st["basis"],
        "forward_entry": st["forward_entry"], "forward_rule": st["forward_rule"],
        "base_rate": st["base"],
        "events": study(all_rows, fwd, start_idx=start_idx, ohlc=_spy_ohlc(), qqq=_qqq_ohlc()),
        "computed_at": time.time(),
    }
    with _lock:
        _cache["v"] = {"token": st["token"], "state_ts": st["ts"], "data": data}
    return data
