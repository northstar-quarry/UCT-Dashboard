"""PR0 of "one intraday truth": does a resample of the vendor's minute files (the lake) equal the vendor's OWN bars?

READ-ONLY measurement. Nothing here writes to a store, a lake or production.

The design (`intraday-truth-plan-1222`, section 3) makes Massive's 1-minute day files (`us_stocks_sip/minute_aggs_v1`,
the history lake's input) the arbiter for SETTLED days: every timeframe of a settled day = a resample of the day's
minutes at the server's grain. Before anything is written on that rule, this tool measures it against Massive's own
aggregate REST bars (`/v2/aggs/ticker/{T}/range/{m}/{minute|day}`) for the same ticker and day:

    1m   file minute            vs REST range/1/minute
    5m   resample of minutes    vs REST range/5/minute
    15m  resample of minutes    vs REST range/15/minute
    30m  resample of minutes    vs REST range/30/minute
    60m  resample (ET clock hour, the lake's `60e` grid; the vendor's hourly grid)   vs REST range/60/minute
    D    the day's session minutes (04:00 to close + 4 h), and the regular session alone   vs REST range/1/day

At the server's grain (`vendor_minutes.server_minute_row`, `bars_fetch`): prices rounded to 4 decimals, volume a
whole number of shares. A lake volume is reported under two rules: `exact` = the exact sum of the minutes, truncated
once (the device's `serverVolume`), and `parts` = the sum of the parts' whole shares (for 30m / 60m: the 15m bars,
`tools/history_lake/server_volume.py`, bars-api's own rule; for 5m / 15m / D: the minutes). Both sides are UNADJUSTED
(`adjusted=false`): the lake's pieces are raw, so a split after the day is not a disagreement here.

Every bucket of the union is classified (`classify`):

    equal                    every field equal at the grain
    vendor_outside_session   a REST bucket starting outside 04:00..close+4h (bars-api and the lake keep none)
    vendor_only              a REST bucket inside the session with no minute in the file
    file_gap_early_close     the same, between a 13:00 early close and 16:00 (the files hold no minute there)
    lake_only                a file bucket REST does not have
    rounding                 prices differ at 4 dp but by under 1e-4 raw (a 4th-decimal rounding edge)
    price_extreme            only the high and/or low differ (an extreme print kept by one side)
    price_first_last         the open and/or close differ (another first / last trade)
    volume_grain             prices equal, volume off by one share, or (30m / 60m) by no more than the bucket's 15m
                             parts (bars-api's rule truncates each part: fraction truncation, not a print)
    volume_vendor_more       prices equal, REST holds more shares (prints the minutes do not carry: odd lots, ...)
    volume_vendor_less       prices equal, REST holds fewer shares

and, for 5m and up, ATTRIBUTED (`attribute`): `minute` when REST's own 1m bars of the bucket already disagree with the
file (a correction after the file was cut, or a file gap: the minute files are the stale side), `aggregation` when
REST's 1m bars equal the file and only the multi-minute bar differs (the vendor's aggregate counts prints its minutes
do not: the minutes cannot reproduce it, whatever the resample does).

    python tools/intraday_truth_parity.py extract  --cache DIR [--raw C:/D-drive/uct-history/raw]   # heavy: day files
    python tools/intraday_truth_parity.py vendor   --cache DIR [--env .../uct-intelligence/.env] [--max-requests 400]
    python tools/intraday_truth_parity.py compare  --cache DIR [--json out.json]
    python tools/intraday_truth_parity.py pieces   --cache DIR [--packs C:/D-drive/uct-history/packs-7]  # lake as built

`extract` reads each sampled day file ONCE (run it under the heavy lock) and keeps only the sampled tickers' minutes.
`vendor` spends at most `--max-requests` paced REST reads (`--rps`, default 1.6), caches every answer under the cache
folder (re-runs spend nothing) and reads the key from the .env the history-lake tools use (`MASSIVE_API_KEY`); the key
is sent in a header, never printed, logged or written. `compare` is offline. The cache holds raw vendor rows: keep it
outside the repo. Exit (compare): 0 every compared bucket equal, 1 any differs, 2 nothing could be compared.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tools.history_lake import bucketing  # noqa: E402

BASE = "https://api.massive.com"
SCALE = 10 ** 6                                   # the lake's work scale (piece.WORK_SCALE)
TFS = ("1", "5", "15", "30", "60", "D")
#: tf -> (lake series, REST multiplier, REST timespan)
TF_SPEC = {"1": ("1", 1, "minute"), "5": ("5", 5, "minute"), "15": ("15", 15, "minute"),
           "30": ("30", 30, "minute"), "60": ("60e", 60, "minute"), "D": (None, 1, "day")}
PRICES = ("o", "h", "l", "c")
#: the parts whose whole shares a bucket's `parts` volume sums
PARTS_OF = {"5": "1", "15": "1", "30": "15", "60": "15", "D": "1"}
RTH_OPEN_MIN = 9 * 60 + 30

# --------------------------------------------------------------------------------------------------------------------
# the sample (2026-12-22): ~60 tickers, one window of settled days each. Named tickers are the liquid set and the
# wrong-candle tickers of OFFHRS1222 on their own days; each window adds one ticker drawn from its first day file
# (`pick`: a thin name or a sub-$1 name, seeded), so the strata do not depend on what anyone remembered.
# --------------------------------------------------------------------------------------------------------------------
WINDOWS = [
    # id, first day, last day, liquid, wrong-candle tickers, drawn stratum
    ("w01", "2024-03-11", "2024-03-15", ["SPY"], [], "thin"),
    ("w02", "2024-11-25", "2024-11-29", ["AAPL"], [], "sub1"),           # 11-29 closes 13:00
    ("w03", "2025-06-09", "2025-06-13", ["NVDA"], [], "thin"),
    ("w04", "2025-12-22", "2025-12-26", ["QQQ"], [], "sub1"),            # 12-24 closes 13:00
    ("w05", "2026-02-23", "2026-02-27", ["TSLA"], [], "thin"),           # first fractional volumes
    ("w06", "2026-06-01", "2026-06-05", ["XLF"], ["USCB", "SGP"], "sub1"),
    ("w07", "2026-06-15", "2026-06-19", ["IWM"], ["CZFS"], "thin"),
    ("w08", "2026-06-22", "2026-06-26", ["AMD"], ["AGD"], "sub1"),
    ("w09", "2026-07-27", "2026-07-31", ["JPM"], ["SFL", "QBIG", "LQ"], "thin"),
    ("w10", "2026-08-10", "2026-08-14", ["MU"], ["APLZ", "PST", "SHE"], "sub1"),
    ("w11", "2026-08-17", "2026-08-21", ["PLTR"], ["BRNY"], "thin"),
    ("w12", "2026-08-24", "2026-08-28", ["META"], ["ARAI"], "sub1"),
    ("w13", "2026-09-01", "2026-09-04", ["SMH"], ["RXI", "TARK"], "thin"),
    ("w14", "2026-10-12", "2026-10-16", ["AMZN"], ["GFGF", "HYGU"], "sub1"),
    ("w15", "2026-11-02", "2026-11-06", ["GOOGL"], ["CLIM"], "thin"),
    ("w16", "2026-12-07", "2026-12-11", ["SPY"], ["HNI", "JOBY", "AVXL", "GSVF"], "sub1"),  # overnight files from 12-07
    ("w17", "2026-12-15", "2026-12-21", ["NVDA"], ["IDU", "DCGO", "SCLX", "CDIG", "CONX", "FSIG", "SNX"], "thin"),
]
#: named sub-$1 tickers (stratum label only)
SUB1_NAMED = {"DCGO", "AVXL", "SCLX"}
_PLAIN = re.compile(r"^[A-Z]{1,5}$")


def window_tickers(win) -> List[Tuple[str, str]]:
    """[(ticker, stratum)] the window names (its drawn ticker is added by `extract`)."""
    _, _, _, liquid, wrong, _ = win
    out = [(t, "liquid") for t in liquid]
    out += [(t, "sub1" if t in SUB1_NAMED else "wrong-candle") for t in wrong]
    return out


def pick(day_rows: Dict[str, np.ndarray], stratum: str, seed: str, exclude: Iterable[str] = ()) -> Optional[str]:
    """One ticker of `stratum` from a day's minutes ({ticker: rows}), seeded: `thin` = 5..60 minutes that day at a
    $1+ close; `sub1` = 20+ minutes that day, last close under $1. Plain tickers only (1-5 capitals)."""
    ex = set(exclude)
    cands = []
    for t, rows in day_rows.items():
        if t in ex or not _PLAIN.match(t) or rows.size == 0:
            continue
        n, last_c = rows.shape[0], int(rows[-1, 4])
        if stratum == "thin" and 5 <= n <= 60 and last_c >= SCALE:
            cands.append(t)
        elif stratum == "sub1" and n >= 20 and last_c < SCALE:
            cands.append(t)
    if not cands:
        return None
    return random.Random(seed).choice(sorted(cands))


# --------------------------------------------------------------------------------------------------------------------
# the lake side: minutes -> bars, exactly as tools/history_lake/build.aggregate (pinned by test)
# --------------------------------------------------------------------------------------------------------------------

def resample(rows: np.ndarray, series: str, day: str) -> np.ndarray:
    """One ticker's minutes of ET date `day` (int64 [t, o, h, l, c, v, n] at 1e-6, time-ordered, inside the session)
    as bars of a lake series: O first, H max, L min, C last, V and N summed. Equal to build.aggregate."""
    rows = np.asarray(rows, dtype=np.int64).reshape(-1, 7)
    if series == "1" or rows.shape[0] == 0:
        return rows.copy()
    b = np.asarray(bucketing.series_bucket_starts(rows[:, 0], series, day), dtype=np.int64)
    first = np.flatnonzero(np.concatenate(([True], b[1:] != b[:-1])))
    last = np.append(first[1:], rows.shape[0]) - 1
    out = np.empty((first.size, 7), dtype=np.int64)
    out[:, 0] = b[first]
    out[:, 1] = rows[first, 1]
    out[:, 2] = np.maximum.reduceat(rows[:, 2], first)
    out[:, 3] = np.minimum.reduceat(rows[:, 3], first)
    out[:, 4] = rows[last, 4]
    out[:, 5] = np.add.reduceat(rows[:, 5], first)
    out[:, 6] = np.add.reduceat(rows[:, 6], first)
    return out


def parts_volume(rows: np.ndarray, series: str, day: str, parts_series: str) -> Dict[int, int]:
    """{bucket start: the sum of the whole shares of the bucket's parts} (parts = the lake's `parts_series` bars):
    bars-api's 30 / 60 / 60e rule with parts 15 (server_volume.py), or the minutes' whole shares with parts 1."""
    parts = resample(rows, parts_series, day)
    if parts.shape[0] == 0:
        return {}
    b = np.asarray(bucketing.series_bucket_starts(parts[:, 0], series, day), dtype=np.int64) \
        if series != "1" else parts[:, 0]
    whole = parts[:, 5] // SCALE
    out: Dict[int, int] = defaultdict(int)
    for k, w in zip(b.tolist(), whole.tolist()):
        out[int(k)] += int(w)
    return dict(out)


def day_bar(rows: np.ndarray, day: str, rth_only: bool = False) -> Optional[np.ndarray]:
    """The day's one bar from its minutes (the session's, or the regular session's alone): [t=ET midnight, o, h, l,
    c, v, n] at 1e-6; None when no minute qualifies."""
    rows = np.asarray(rows, dtype=np.int64).reshape(-1, 7)
    if rth_only and rows.shape[0]:
        mod = bucketing.et_minute_of_day(rows[:, 0], day)
        close = bucketing.rth_close_minute(day)
        rows = rows[(mod >= RTH_OPEN_MIN) & (mod < close)]
    if rows.shape[0] == 0:
        return None
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    return np.array([ctx.mid0, rows[0, 1], rows[:, 2].max(), rows[:, 3].min(), rows[-1, 4], rows[:, 5].sum(),
                     rows[:, 6].sum()], dtype=np.int64)


# --------------------------------------------------------------------------------------------------------------------
# the server's grain
# --------------------------------------------------------------------------------------------------------------------

#: how a lake price at 1e-6 becomes a 4-decimal price. `server`: Python's round of the float, what bars-api and
#: the device do (`bars_fetch`, `deviceStore/price.js serverPrice`); `halfup`: decimal half-up on the exact integer,
#: what the vendor's own REST bars carry (measured 2026-12-22: REST prices are at 4 decimals, the files at up to 6).
PRICE_RULES = ("server", "halfup")


def grain_price(x: int, rule: str = "server") -> float:
    """A 1e-6 integer price at 4 decimals under `rule` (PRICE_RULES)."""
    if rule == "server":
        return round(x / SCALE, 4)
    if rule == "halfup":
        return ((int(x) + 50) // 100) / 10 ** 4
    raise ValueError(f"unknown price rule {rule!r}")


def lake_grain(bar: Sequence[int], v_whole: Optional[int] = None, price_rule: str = "server") -> dict:
    """A lake bar at the server's grain: prices at 4 decimals (`price_rule`), volume truncated once (or `v_whole`)."""
    t, o, h, l, c, v, n = (int(x) for x in bar)
    gp = lambda x: grain_price(x, price_rule)  # noqa: E731
    return {"t": t, "o": gp(o), "h": gp(h), "l": gp(l), "c": gp(c),
            "v": v // SCALE if v_whole is None else int(v_whole), "n": n,
            "raw": {"o": o, "h": h, "l": l, "c": c}}


def vendor_grain(bar: dict) -> dict:
    """A REST aggregate at the server's grain (vendor_minutes.server_minute_row): prices round(x, 4), volume int(v)."""
    v = bar.get("v")
    return {"t": int(bar["t"]) // 1000, "o": round(float(bar["o"]), 4), "h": round(float(bar["h"]), 4),
            "l": round(float(bar["l"]), 4), "c": round(float(bar["c"]), 4), "v": int(0 if v is None else v),
            "n": int(bar.get("n") or 0),
            "raw": {k: int(round(float(bar[k]) * SCALE)) for k in PRICES}}


# --------------------------------------------------------------------------------------------------------------------
# compare + classify
# --------------------------------------------------------------------------------------------------------------------

def classify(lake: Optional[dict], vendor: Optional[dict], inside: bool = True, minutes: int = 1) -> Tuple[str, list]:
    """(class, differing fields) of one bucket. `inside`: the bucket starts inside the session; `minutes`: the
    number of truncated parts (the volume_grain tolerance: under a share lost per part)."""
    if lake is None and vendor is None:
        raise ValueError("an empty bucket")
    if lake is None:
        return ("vendor_only" if inside else "vendor_outside_session"), []
    if vendor is None:
        return "lake_only", []
    pdiff = [k for k in PRICES if lake[k] != vendor[k]]
    vdiff = lake["v"] != vendor["v"]
    fields = pdiff + (["v"] if vdiff else [])
    if not fields:
        return "equal", []
    if not pdiff:
        dv = vendor["v"] - lake["v"]
        if abs(dv) <= max(1, minutes):
            return "volume_grain", fields
        return ("volume_vendor_more" if dv > 0 else "volume_vendor_less"), fields
    if all(abs(lake["raw"][k] - vendor["raw"][k]) < 100 for k in pdiff):     # under 1e-4 at 1e-6
        return "rounding", fields
    if set(pdiff) <= {"h", "l"}:
        return "price_extreme", fields
    return "price_first_last", fields


def attribute(bucket_t: int, tf: str, day: str, minute_classes: Dict[int, str],
              vendor_minutes: Iterable[int]) -> str:
    """For a 5m+ disagreement: `minute` when REST's own 1m bars inside the bucket disagree with the file (or REST
    has 1m bars there the file lacks), else `aggregation` (REST's minutes equal the file; only its multi-minute bar
    differs). `minute_classes`: {1m start: class} of the same ticker-day, `vendor_minutes`: REST's 1m starts."""
    if tf == "1":
        return "minute"
    series = TF_SPEC[tf][0]
    keys = set(minute_classes) | set(vendor_minutes)
    if tf == "D":
        inside = keys
    else:
        arr = np.array(sorted(keys), dtype=np.int64)
        if arr.size == 0:
            return "aggregation"
        b = np.asarray(bucketing.series_bucket_starts(arr, series, day), dtype=np.int64)
        inside = set(arr[b == bucket_t].tolist())
    for m in inside:
        cls = minute_classes.get(m)
        if cls is not None and cls not in ("equal", "vendor_outside_session"):
            return "minute"
    return "aggregation"


def et_day(ts_s: int) -> str:
    return datetime.fromtimestamp(int(ts_s), bucketing.ET).strftime("%Y-%m-%d")


def early_close_afternoon(bucket_t: int, day: str) -> bool:
    """A bucket starting between a 13:00 early close and 16:00: measured 2026-12-22, the vendor's day FILES of
    early-close days hold no minute there (AAPL 2024-11-29: one at 13:00, then 16:00 on) while its REST bars do."""
    if bucketing.rth_close_minute(day) != bucketing.EARLY_CLOSE_MIN:
        return False
    mod = int(bucketing.et_minute_of_day([bucket_t], day)[0])
    return bucketing.EARLY_CLOSE_MIN <= mod < bucketing.RTH_CLOSE_MIN


def vendor_day(t_ms: int, tf: str) -> str:
    """The ET trading day a REST bar belongs to. An intraday bar: the ET date of its start. A DAY bar: the vendor
    stamps it at the ET midnight of its day, and since the overnight session (measured 2026-12-22: bars of 12-07 on)
    at 21:00 ET of the evening BEFORE it, so its day is the ET date 12 hours after its stamp."""
    s = int(t_ms) // 1000
    return et_day(s + 12 * 3600 if tf == "D" else s)


def compare_ticker_day(minutes: np.ndarray, day: str, vendor: Dict[str, List[dict]],
                       price_rule: str = "server") -> List[dict]:
    """Every bucket of every tf for one ticker-day: [{tf, t, class, fields, attribution, v_alt_equal, n_equal}].
    `minutes`: the file's session minutes; `vendor`: {tf: REST bars of that ET day} (absent tf = not compared)."""
    out: List[dict] = []
    minute_cls: Dict[int, str] = {}
    vmin = [vendor_grain(b)["t"] for b in vendor.get("1", [])]
    for tf in TFS:
        if tf not in vendor:
            continue
        series = TF_SPEC[tf][0]
        vb = {g["t"]: g for g in (vendor_grain(b) for b in vendor[tf])}
        if tf == "D":
            lb: Dict[int, dict] = {}
            full = day_bar(minutes, day)
            rth = day_bar(minutes, day, rth_only=True)
            ctx = bucketing.day_context(bucketing.to_ymd(day))
            for k in list(vb):                     # the vendor's day `t` is its ET midnight; key both on it
                if k != ctx.mid0:
                    vb[ctx.mid0] = vb.pop(k)
            if full is not None:
                pv = sum(int(r[5]) // SCALE for r in minutes)
                lb[ctx.mid0] = lake_grain(full, price_rule=price_rule)
                lb[ctx.mid0]["v_parts"] = pv
                lb[ctx.mid0]["rth"] = lake_grain(rth, price_rule=price_rule) if rth is not None else None
            counts = {}
        else:
            bars = resample(minutes, series, day)
            pv = parts_volume(minutes, series, day, PARTS_OF[tf]) if tf in PARTS_OF else {}
            lb = {}
            for r in bars:
                g = lake_grain(r, price_rule=price_rule)
                g["v_parts"] = pv.get(int(r[0]), g["v"]) if pv else g["v"]
                lb[g["t"]] = g
            counts = {}
            if tf in ("30", "60") and minutes.shape[0]:
                # the volume_grain tolerance: bars-api's rule loses under a share per 15m part of the bucket
                parts = resample(minutes, "15", day)
                counts = Counter(int(x) for x in bucketing.series_bucket_starts(parts[:, 0], series, day))
        keys = sorted(set(lb) | set(vb))
        inside = dict(zip(keys, bucketing.inside_session(np.array(keys, dtype=np.int64)).tolist())) if keys else {}
        if tf == "D":
            inside = {k: True for k in keys}
        for k in keys:
            lake, ven = lb.get(k), vb.get(k)
            # bars-api's own volume rule is the reported one for 30 / 60 (parts = 15m); the other is kept beside it
            rule_parts = tf in ("30", "60")
            if lake is not None and rule_parts:
                lake = dict(lake, v=lake["v_parts"], v_exact=lake["v"])
            cls, fields = classify(lake, ven, inside=inside.get(k, True), minutes=counts.get(k, 1))
            if cls == "vendor_only" and tf != "D" and early_close_afternoon(k, day):
                cls = "file_gap_early_close"
            rec = {"tf": tf, "t": k, "class": cls, "fields": fields}
            if lake is not None and ven is not None:
                alt = lake["v_exact"] if rule_parts else lake["v_parts"]
                rec["v_alt_equal"] = alt == ven["v"]
                rec["n_equal"] = lake["n"] == ven["n"]
                rec["dv"] = ven["v"] - lake["v"]
                if tf == "D" and lake.get("rth") is not None:
                    rcls, _ = classify(lake["rth"], ven)
                    rec["rth_class"] = rcls
            if ven is not None and lake is None:
                rec["vendor_v"] = ven["v"]
            if tf == "1":
                minute_cls[k] = cls
            elif cls != "equal" and cls != "vendor_outside_session":
                rec["attribution"] = attribute(k, tf, day, minute_cls, vmin)
            out.append(rec)
    return out


#: tf -> bucket length in minutes (the early-close span rule asks whether a bucket overlaps 13:00-16:00)
TF_MINUTES = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60}


def rule_exclusion(rec: dict, unsettled_from: Optional[str] = None) -> Optional[str]:
    """Which resample rule leaves a bucket out of the arbiter's span (None: the arbiter answers for it).
    R1 `outside_session`: a REST bucket outside 04:00..close+4h (bars-api keeps none either). R2 `early_close_13_16`:
    a bucket of an early-close day overlapping 13:00-16:00 (the day files hold no minute 13:01-15:59, and their 13:00
    minute is the closing cross alone). R3 `unsettled`: a day on or after `unsettled_from` (REST re-rounds a day's
    prices to 4 decimals about a day after it; until then it carries the files' 5-6 decimals). D is never in the
    arbiter's span (R4: the vendor's day bar is not a resample of its minutes)."""
    if rec["tf"] == "D":
        return "day_bar"
    if rec["class"] == "vendor_outside_session":
        return "outside_session"
    if unsettled_from and rec["day"] >= unsettled_from:
        return "unsettled"
    if bucketing.rth_close_minute(rec["day"]) == bucketing.EARLY_CLOSE_MIN:
        mod = int(bucketing.et_minute_of_day([rec["t"]], rec["day"])[0])
        if mod + TF_MINUTES[rec["tf"]] > bucketing.EARLY_CLOSE_MIN and mod < bucketing.RTH_CLOSE_MIN:
            return "early_close_13_16"
    return None


def with_rules(records: Iterable[dict], unsettled_from: Optional[str] = None) -> dict:
    """Agreement per tf once the rules leave their spans out, the 30m / 60m volume read at the vendor's grain (the
    exact sum truncated once: `v_alt_equal`, since bars-api's own rule is a deliberate per-15m truncation)."""
    out: Dict[str, dict] = {}
    for r in records:
        why = rule_exclusion(r, unsettled_from)
        s = out.setdefault(r["tf"], {"compared": 0, "equal": 0, "left_out": Counter(), "residual": Counter()})
        if why:
            s["left_out"][why] += 1
            continue
        s["compared"] += 1
        ok = r["class"] == "equal" or (r["tf"] in ("30", "60") and r["class"] == "volume_grain"
                                       and r.get("v_alt_equal"))
        if ok:
            s["equal"] += 1
        else:
            s["residual"][r["class"] + (f"/{r['attribution']}" if r.get("attribution") else "")] += 1
    return {tf: {"compared": v["compared"], "equal": v["equal"],
                 "agreement": round(v["equal"] / v["compared"], 6) if v["compared"] else None,
                 "left_out": dict(v["left_out"]), "residual": dict(v["residual"])} for tf, v in out.items()}


def summarize(records: Iterable[dict]) -> dict:
    """Agreement per tf and field, class counts (with attribution) per tf."""
    per: Dict[str, dict] = {}
    for r in records:
        s = per.setdefault(r["tf"], {"buckets": 0, "inside": 0, "both": 0, "equal": 0, "field_equal": Counter(),
                                      "v_alt_equal": 0, "n_equal": 0, "classes": Counter(), "rth_classes": Counter()})
        s["buckets"] += 1
        cls = r["class"]
        if cls != "vendor_outside_session":
            s["inside"] += 1
        if cls == "equal":
            s["equal"] += 1
        if "v_alt_equal" in r:
            s["both"] += 1
            for k in PRICES + ("v",):
                if k not in r["fields"]:
                    s["field_equal"][k] += 1
            s["v_alt_equal"] += bool(r["v_alt_equal"])
            s["n_equal"] += bool(r["n_equal"])
        key = cls + (f"/{r['attribution']}" if r.get("attribution") else "")
        s["classes"][key] += 1
        if r.get("rth_class"):
            s["rth_classes"][r["rth_class"]] += 1
    out = {}
    for tf in TFS:
        if tf not in per:
            continue
        s = per[tf]
        both = s["both"] or 1
        out[tf] = {
            "buckets": s["buckets"], "inside_session": s["inside"], "both": s["both"], "equal": s["equal"],
            "bar_agreement": round(s["equal"] / (s["inside"] or 1), 6),
            "field_agreement": {k: round(s["field_equal"][k] / both, 6) for k in PRICES + ("v",)},
            "v_alt_rule_agreement": round(s["v_alt_equal"] / both, 6),
            "n_agreement": round(s["n_equal"] / both, 6),
            "classes": dict(sorted(s["classes"].items(), key=lambda kv: -kv[1])),
        }
        if s["rth_classes"]:
            out[tf]["d_vs_regular_session_only"] = dict(s["rth_classes"])
    return out


# --------------------------------------------------------------------------------------------------------------------
# vendor reads: budgeted, paced, cached; the key never leaves the header
# --------------------------------------------------------------------------------------------------------------------

def read_key(env: Path) -> str:
    for line in open(env, encoding="utf-8", errors="ignore"):
        m = re.match(r"^MASSIVE_API_KEY=(.*)$", line.strip())
        if m:
            return m.group(1).strip().strip('"').strip("'")
    raise SystemExit("MASSIVE_API_KEY not found in --env")


class BudgetSpent(RuntimeError):
    pass


class Vendor:
    """REST reads under a hard request cap, paced to `rps`, every answer cached as `cache/vendor/<name>.json`.
    `transport(url) -> dict` is injectable (tests); errors are reported by status, never with the URL."""

    def __init__(self, cache: Path, max_requests: int, rps: float, transport: Callable[[str], dict],
                 clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep):
        self.dir = Path(cache) / "vendor"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.max, self.gap = int(max_requests), 1.0 / float(rps)
        self.transport, self.clock, self.sleep = transport, clock, sleep
        self.spent, self._last = 0, None

    def _get(self, url: str) -> dict:
        if self.spent >= self.max:
            raise BudgetSpent(f"request budget {self.max} spent")
        if self._last is not None:
            wait = self.gap - (self.clock() - self._last)
            if wait > 0:
                self.sleep(wait)
        self._last = self.clock()
        self.spent += 1
        return self.transport(url)

    def aggs(self, ticker: str, mult: int, span: str, first: str, last: str, adjusted: bool = False) -> List[dict]:
        name = f"{ticker}_{mult}{span[0]}_{first}_{last}_{'adj' if adjusted else 'raw'}"
        path = self.dir / f"{name}.json"
        if path.exists():
            return json.loads(path.read_text())["results"]
        f = bucketing.day_context(bucketing.to_ymd(first)).mid0 * 1000
        t = bucketing.day_context(bucketing.to_ymd(last)).mid1 * 1000 - 1
        url = (f"{BASE}/v2/aggs/ticker/{urllib.parse.quote(ticker, safe='')}/range/{mult}/{span}/{f}/{t}"
               f"?adjusted={'true' if adjusted else 'false'}&sort=asc&limit=50000")
        rows: List[dict] = []
        data = self._get(url)
        for _ in range(20):
            if not isinstance(data, dict) or data.get("status") not in ("OK", "DELAYED"):
                raise RuntimeError(f"{name}: status {data.get('status') if isinstance(data, dict) else None!r}")
            rows.extend(data.get("results") or [])
            nxt = data.get("next_url")
            if not nxt:
                break
            data = self._get(nxt)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"results": rows}))
        os.replace(tmp, path)
        return rows


def http_transport(key: str) -> Callable[[str], dict]:
    def get(url: str) -> dict:
        err = "?"
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key,
                                                           "User-Agent": "intraday-truth-parity/1"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    return json.loads(r.read())
            except urllib.error.HTTPError as e:
                err = f"HTTP {e.code}"
                if e.code not in (429, 500, 502, 503, 504):
                    break
            except Exception as e:  # noqa: BLE001 - retried, then reported without the URL
                err = type(e).__name__
            time.sleep(2 + 3 * attempt)
        raise RuntimeError(f"vendor read failed: {err}")
    return get


# --------------------------------------------------------------------------------------------------------------------
# commands
# --------------------------------------------------------------------------------------------------------------------

def trading_days(win, raw: Path) -> List[str]:
    _, first, last, *_ = win
    d, end, out = date.fromisoformat(first), date.fromisoformat(last), []
    while d <= end:
        s = d.isoformat()
        if (raw / s[:4] / f"{s}.csv.gz").exists():
            out.append(s)
        d += timedelta(days=1)
    return out


def _write_json(path: Path, obj) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, separators=(",", ":")))
    os.replace(tmp, path)


def cmd_extract(args) -> int:
    from tools.history_lake import build
    cache, raw = Path(args.cache), Path(args.raw)
    (cache / "lake").mkdir(parents=True, exist_ok=True)
    plan_path = cache / "plan.json"
    plan = json.loads(plan_path.read_text()) if plan_path.exists() else {"windows": {}}
    for win in WINDOWS:
        wid = win[0]
        days = trading_days(win, raw)
        if not days:
            print(f"{wid}: no day files", flush=True)
            continue
        named = window_tickers(win)
        entry = plan["windows"].get(wid) or {"days": days, "tickers": named}
        for i, day in enumerate(days):
            out = cache / "lake" / f"{day}.json"
            if out.exists() and not (i == 0 and len(entry["tickers"]) == len(named)):
                continue
            want = None if i == 0 else frozenset(t for t, _ in entry["tickers"])
            t0 = time.time()
            try:
                dd = build.read_day(raw / day[:4] / f"{day}.csv.gz", day, symbols=want, foreign_rows="drop")
            except build.BuildError as exc:
                print(f"{wid} {day}: the lake builder refuses this file ({str(exc)[:160]})", flush=True)
                continue
            rows = {}
            for j, nm in enumerate(dd.names):
                a, b = int(dd.offs[j]), int(dd.offs[j + 1])
                rows[nm] = np.stack([dd.cols[k][a:b] for k in ("t", "o", "h", "l", "c", "v", "n")], axis=1)
            if i == 0 and len(entry["tickers"]) == len(named):
                drawn = pick(rows, win[5], seed=f"{wid}:{day}", exclude=[t for t, _ in named])
                if drawn:
                    entry["tickers"] = named + [(drawn, win[5])]
            keep = {t for t, _ in entry["tickers"]}
            doc = {"day": day, "stats": dd.stats, "mtime": os.path.getmtime(raw / day[:4] / f"{day}.csv.gz"),
                   "rows": {t: rows[t].tolist() for t in keep if t in rows}}
            _write_json(out, doc)
            print(f"{wid} {day}: {len(doc['rows'])}/{len(keep)} tickers, {time.time() - t0:.1f}s", flush=True)
            del dd, rows
        plan["windows"][wid] = entry
        _write_json(plan_path, plan)
    return 0


def cmd_vendor(args) -> int:
    cache = Path(args.cache)
    plan = json.loads((cache / "plan.json").read_text())
    ven = Vendor(cache, args.max_requests, args.rps, http_transport(read_key(Path(args.env))))
    done = skipped = 0
    try:
        for wid, entry in plan["windows"].items():
            days = entry["days"]
            for t, _ in entry["tickers"]:
                for tf in TFS:
                    _, mult, span = TF_SPEC[tf]
                    ven.aggs(t, mult, span, days[0], days[-1])
                    done += 1
            for extra in args.adjusted_too or []:
                tk, tf = extra.split(":")
                if any(tk == t for t, _ in entry["tickers"]):
                    _, mult, span = TF_SPEC[tf]
                    ven.aggs(tk, mult, span, days[0], days[-1], adjusted=True)
    except BudgetSpent as exc:
        skipped = 1
        print(f"stopped: {exc}", flush=True)
    print(f"vendor: {done} series read or cached, {ven.spent} requests spent", flush=True)
    return 2 if skipped else 0


def load_vendor_day(cache: Path, ticker: str, days: List[str]) -> Dict[str, Dict[str, List[dict]]]:
    """{day: {tf: REST bars of that ET day}} for one ticker of one window, from the cache (tfs not cached left out)."""
    out: Dict[str, Dict[str, List[dict]]] = {d: {} for d in days}
    for tf in TFS:
        _, mult, span = TF_SPEC[tf]
        p = cache / "vendor" / f"{ticker}_{mult}{span[0]}_{days[0]}_{days[-1]}_raw.json"
        if not p.exists():
            continue
        rows = json.loads(p.read_text())["results"]
        for d in days:
            out[d][tf] = []
        for b in rows:
            d = vendor_day(int(b["t"]), tf)
            if d in out:
                out[d][tf].append(b)
    return out


def cmd_compare(args) -> int:
    cache = Path(args.cache)
    plan = json.loads((cache / "plan.json").read_text())
    records, by_stratum, ticker_days, notes = [], defaultdict(list), [], []
    for wid, entry in plan["windows"].items():
        for t, stratum in entry["tickers"]:
            vend = load_vendor_day(cache, t, entry["days"])
            for d in entry["days"]:
                lp = cache / "lake" / f"{d}.json"
                if not lp.exists() or not vend[d]:
                    continue
                doc = json.loads(lp.read_text())
                minutes = np.array(doc["rows"].get(t, []), dtype=np.int64).reshape(-1, 7)
                if minutes.shape[0] == 0 and not any(vend[d].values()):
                    continue
                recs = compare_ticker_day(minutes, d, vend[d], price_rule=args.price_rule)
                for r in recs:
                    r.update(ticker=t, day=d, stratum=stratum, window=wid)
                records.extend(recs)
                by_stratum[stratum].extend(recs)
                ticker_days.append((t, d, stratum, all(r["class"] in ("equal", "vendor_outside_session")
                                                       for r in recs if r["tf"] != "D")))
    if not records:
        print("nothing compared")
        return 2
    summary = {
        "ticker_days": len(ticker_days), "tickers": len({(t) for t, *_ in ticker_days}),
        "per_tf": summarize(records),
        "per_stratum": {s: {tf: v["bar_agreement"] for tf, v in summarize(rs).items()} for s, rs in by_stratum.items()},
        "intraday_day_equal": round(sum(1 for *_, ok in ticker_days if ok) / len(ticker_days), 4),
        "top_disagreeing": Counter(f"{r['ticker']} {r['tf']}" for r in records
                                   if r["class"] not in ("equal", "vendor_outside_session")).most_common(25),
    }
    summary["with_rules"] = with_rules(records, args.unsettled_from)
    # counts only: no vendor row leaves the cache
    examples = defaultdict(list)
    for r in records:
        if r["class"] not in ("equal", "vendor_outside_session") and len(examples[(r["tf"], r["class"])]) < 4:
            examples[(r["tf"], r["class"])].append(
                {k: r.get(k) for k in ("ticker", "day", "t", "fields", "dv", "attribution", "vendor_v")})
    summary["examples"] = {f"{tf} {c}": v for (tf, c), v in sorted(examples.items())}
    text = json.dumps(summary, indent=1, default=str)
    if args.json:
        _write_json(Path(args.json), summary)
    if args.records:
        _write_json(Path(args.records), records)
    print(text)
    bad = any(v["equal"] != v["inside_session"] for v in summary["per_tf"].values())
    return 1 if bad else 0


def piece_day_bars(decoded: dict, day: str) -> np.ndarray:
    """A decoded lake piece's bars of ET date `day` as int64 [t, o, h, l, c, v, n] at 1e-6."""
    h = decoded["header"]
    ps, vs = int(h["pscale"]), int(h["vscale"])
    ctx = bucketing.day_context(bucketing.to_ymd(day))
    t = np.asarray(decoded["t"], dtype=np.int64)
    m = (t >= ctx.mid0) & (t < ctx.mid1)
    cols = [t[m]] + [np.asarray(decoded[k], dtype=np.int64)[m] * (SCALE // ps) for k in PRICES] + \
        [np.asarray(decoded["v"], dtype=np.int64)[m] * (SCALE // vs), np.asarray(decoded["n"], dtype=np.int64)[m]]
    return np.stack(cols, axis=1) if m.any() else np.zeros((0, 7), dtype=np.int64)


def compare_pieces(minutes: np.ndarray, day: str, held: Dict[str, np.ndarray]) -> List[dict]:
    """The lake as BUILT (`held`: {series: the piece's bars of the day}) against the resample of the same minutes,
    at the server's grain; 30 / 60 / 60e volumes are bars-api's rule in both (server_volume.py)."""
    out = []
    for series, bars in held.items():
        mine = resample(minutes, series, day)
        pv = parts_volume(minutes, series, day, "15") if series in ("30", "60", "60e") else {}
        a = {int(r[0]): lake_grain(r, pv.get(int(r[0])) if pv else None) for r in mine}
        b = {int(r[0]): lake_grain(r) for r in bars}
        for k in sorted(set(a) | set(b)):
            x, y = a.get(k), b.get(k)
            if x is None:
                cls = "piece_only"
            elif y is None:
                cls = "resample_only"
            else:
                cls = classify(x, dict(y, raw=y["raw"]))[0]
            out.append({"tf": series, "t": k, "class": cls})
    return out


def cmd_pieces(args) -> int:
    """The lake as built (`--packs`: the daily builder's pack tree) against the resample of the cached minutes."""
    from tools.history_lake import pack, piece
    cache, root = Path(args.cache), Path(args.packs)
    plan = json.loads((cache / "plan.json").read_text())
    counts: Dict[str, Counter] = defaultdict(Counter)
    readers: Dict[Tuple[str, str], object] = {}
    compared = 0
    for wid, entry in plan["windows"].items():
        for d in entry["days"]:
            lp = cache / "lake" / f"{d}.json"
            if not lp.exists():
                continue
            doc = json.loads(lp.read_text())
            for t, _ in entry["tickers"]:
                minutes = np.array(doc["rows"].get(t, []), dtype=np.int64).reshape(-1, 7)
                held = {}
                for series in ("5", "15", "30", "60", "60e"):
                    key = (series, piece.period_of(series, d))
                    if key not in readers:
                        readers[key] = pack.PackReader.open(root, *key)
                    r = readers[key]
                    blob = r.get(t) if r is not None else None
                    if blob is None:
                        continue
                    held[series] = piece_day_bars(piece.decode_piece(blob), d)
                if not held:
                    continue
                compared += 1
                for rec in compare_pieces(minutes, d, held):
                    counts[rec["tf"]][rec["class"]] += 1
    for r in readers.values():
        if r is not None:
            r.close()
    summary = {"ticker_days": compared, "per_series": {k: dict(v) for k, v in counts.items()}}
    print(json.dumps(summary, indent=1))
    if args.json:
        _write_json(Path(args.json), summary)
    if not compared:
        return 2
    return 1 if any(c != "equal" for v in counts.values() for c in v) else 0


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract")
    e.add_argument("--cache", required=True)
    e.add_argument("--raw", default="C:/D-drive/uct-history/raw")
    v = sub.add_parser("vendor")
    v.add_argument("--cache", required=True)
    v.add_argument("--env", default=str(Path.home() / "uct-intelligence" / ".env"))
    v.add_argument("--max-requests", type=int, default=400)
    v.add_argument("--rps", type=float, default=1.6)
    v.add_argument("--adjusted-too", nargs="*", help="TICKER:TF pairs also read adjusted=true (split questions)")
    c = sub.add_parser("compare")
    c.add_argument("--cache", required=True)
    c.add_argument("--json")
    c.add_argument("--records", help="every bucket's record (local only: carries no prices)")
    c.add_argument("--price-rule", choices=PRICE_RULES, default="server")
    c.add_argument("--unsettled-from", help="YYYY-MM-DD: days from this one on are not settled (left out by the rules)")
    pc = sub.add_parser("pieces")
    pc.add_argument("--cache", required=True)
    pc.add_argument("--packs", default="C:/D-drive/uct-history/packs-7")
    pc.add_argument("--json")
    args = ap.parse_args(argv)
    return {"extract": cmd_extract, "vendor": cmd_vendor, "compare": cmd_compare, "pieces": cmd_pieces}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
