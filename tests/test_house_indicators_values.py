"""⭐ THE HOUSE SET'S VALUES — every UCT house indicator against an independent calculation.

`app/src/components/chart/house/houseIndicators.json` is what the UCT tab installs. For each
indicator, every output tree is evaluated by the server's own evaluator
(`ast_interpret.interpret`, the Python twin of the chart's) over deterministic daily bars, and
compared, bar by bar, with a calculation written here in plain Python from what the indicator is
SAID to do (its summary), using no engine code.

First run on real bars, 2026-11-16 (SPY and NVDA, 300 bars each): every output agreed on every
bar. This file holds that on synthetic bars so it runs anywhere and fails if the set, or the
engine under it, moves.

⛔ A house indicator with no reference here FAILS (`test_every_output_has_a_reference`): none can
be added to the set unchecked.
"""
from __future__ import annotations

import datetime as dt
import json
import math
import pathlib
import random

import pytest

from api.services import ast_interpret

ROOT = pathlib.Path(__file__).resolve().parents[1]
HOUSE = json.loads((ROOT / "app/src/components/chart/house/houseIndicators.json").read_text(encoding="utf-8"))
NAN = float("nan")


def ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def num(v):
    if v is True:
        return 1.0
    if v is False:
        return 0.0
    return float(v) if ok(v) else NAN


#: US market holidays in the span the bars cover. ⚠️ THEY MATTER: the engine knows the exchange
#: calendar, so a bar dated on a holiday is not a session it expects, and the week after one
#: came out a week behind on the first version of these bars (which traded every weekday).
#: Real bars have no such days; neither do these.
HOLIDAYS = {dt.date.fromisoformat(d) for d in (
    "2024-01-01", "2024-01-15", "2024-02-19", "2024-03-29", "2024-05-27", "2024-06-19", "2024-07-04",
    "2024-09-02", "2024-11-28", "2024-12-25",
    "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19",
    "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03",
    "2026-09-07", "2026-11-26", "2026-12-25")}


def _walk(seed: int, n: int = 620, drift: float = 0.0004, vol: float = 0.02, gaps: bool = True) -> list[dict]:
    """Daily bars on real trading days, with real ranges, overnight gaps, and volume surges."""
    rnd = random.Random(seed)
    out, close, day = [], 100.0, dt.date(2024, 1, 1)
    while len(out) < n:
        if day.weekday() < 5 and day not in HOLIDAYS:
            gap = rnd.choice([0.0] * 14 + [0.05, 0.06, -0.05]) if gaps else 0.0
            o = close * (1 + gap + rnd.uniform(-0.004, 0.004))
            c = o * (1 + drift + rnd.uniform(-vol, vol))
            h = max(o, c) * (1 + rnd.uniform(0.0, vol / 2))
            l = min(o, c) * (1 - rnd.uniform(0.0, vol / 2))
            v = 1_000_000 * (1 + rnd.random()) * (rnd.choice([1] * 8 + [2.2, 3.0]))
            out.append({"t": day.isoformat(), "o": round(o, 4), "h": round(h, 4), "l": round(l, 4),
                        "c": round(c, 4), "v": float(int(v))})
            close = c
        day += dt.timedelta(days=1)
    return out


BARS = _walk(7)
SPY = _walk(11, vol=0.008, gaps=False)

#: A RARE CONDITION NEEDS BARS ON WHICH IT OCCURS. The follow-through day is true on 0 of the default
#: series' last 300 bars, so agreement there would be 0 == 0 on every bar and would have passed the two
#: builds of it that could not fire at all (`test_the_conditions_actually_happen_on_these_bars` is what
#: refused it). On this wider-ranging series it is true on 7 of the last 300.
BARS_FOR = {"follow_through_day": _walk(41, vol=0.04)}
#: ⭐ (2026-11-29, starter library A2) A LONG WARM-UP NEEDS A LONGER SERIES: the swing VWAPs look back as far as 832
#: bars and the 52-week volume day 503, so on 620 bars the last 300 would be mostly warm-up. These read 1,250 bars.
#: The volume day's line also needs a RISING series: on a flat walk a later close undercuts it within days, and the
#: line would have a value on only 16 of the last 300 bars.
BARS_FOR["swing_anchored_vwaps"] = _walk(7, n=1250)
BARS_FOR["highest_volume_day_52_weeks"] = _walk(19, n=1250, drift=0.004)


def bars_for(which: str) -> list[dict]:
    return BARS_FOR.get(which, BARS)


# ---- independent helpers: plain lists, NaN until a full window ---------------------------------
def sma(x, n):
    return [sum(x[i - n + 1:i + 1]) / n if i >= n - 1 and all(ok(a) for a in x[i - n + 1:i + 1]) else NAN
            for i in range(len(x))]


def ema(x, n):
    out, k, e = [], 2 / (n + 1), None
    for i, v in enumerate(x):
        if not ok(v):
            out.append(NAN)
            continue
        if e is None:
            w = x[i - n + 1:i + 1] if i >= n - 1 else None
            if w and all(ok(a) for a in w):
                e = sum(w) / n
        else:
            e = v * k + e * (1 - k)
        out.append(e if e is not None else NAN)
    return out


def roll(x, n, f):
    return [f(x[i - n + 1:i + 1]) if i >= n - 1 and all(ok(a) for a in x[i - n + 1:i + 1]) else NAN
            for i in range(len(x))]


def prev(x):
    return [NAN] + x[:-1]


def atr(h, l, c, n):
    tr = [h[0] - l[0]] + [max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(1, len(c))]
    out, a = [], None
    for i in range(len(tr)):
        if i == n - 1:
            a = sum(tr[:n]) / n
        elif i >= n:
            a = (a * (n - 1) + tr[i]) / n
        out.append(a if a is not None else NAN)
    return out


def wilder_atr(h, l, c, n):
    """Wilder's original ATR: a true range from bar 1 (the first with a previous close), the first value the simple
    mean of n of them, then ATR + (TR - ATR) / n. (`atr` above counts bar 0's range, TradingView's seed.)"""
    tr = [NAN] + [max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(1, len(c))]
    out, a = [], None
    for i in range(len(tr)):
        if i == n:
            a = sum(tr[1:n + 1]) / n
        elif i > n:
            a = a + (tr[i] - a) / n
        out.append(a if a is not None else NAN)
    return out


def weekly(bars):
    weeks, idx = [], []
    for b in bars:
        y, w, _ = dt.date.fromisoformat(b["t"]).isocalendar()
        if not weeks or weeks[-1]["k"] != (y, w):
            weeks.append({"k": (y, w), "h": b["h"], "l": b["l"], "c": b["c"]})
        else:
            wk = weeks[-1]
            wk["h"], wk["l"], wk["c"] = max(wk["h"], b["h"]), min(wk["l"], b["l"]), b["c"]
        idx.append(len(weeks) - 1)
    return weeks, idx


def _months_back(iso: str, months: int) -> dt.date:
    """The same day of the month `months` earlier, or that month's last day when it is shorter."""
    d = dt.date.fromisoformat(iso)
    y, m = divmod(d.year * 12 + d.month - 1 - months, 12)
    last = (dt.date(y + (m + 1) // 12, (m + 1) % 12 + 1, 1) - dt.timedelta(days=1)).day
    return dt.date(y, m + 1, min(d.day, last))


def quarter_held(points: list[dict], day: str, k: int):
    """⭐ starter L20, in plain words: on `day`, the LATEST quarter is the one whose filing became public most recently
    (its `knownFrom` session on or before `day`); the quarter k before it is the figure for the fiscal quarter ending
    about 3k months before the latest one (within 20 days of that date), as UCT held it when the latest filing became
    public (the newest filing published no later than it). None before the first filing, where UCT held no such quarter,
    and from the day the latest filing goes stale (`staleFrom`, no newer filing by then)."""
    filed = [p for p in points if p["knownFrom"] <= day]
    if not filed:
        return None
    latest = filed[-1]
    if latest.get("staleFrom") and day >= latest["staleFrom"]:
        return None
    if k == 0:
        return latest["v"]
    want = _months_back(latest["periodEnd"], 3 * k)
    best = None
    for q in points:
        if q["v"] is None or q["publicAt"] > latest["publicAt"]:
            continue
        if abs((dt.date.fromisoformat(q["periodEnd"]) - want).days) > 20:
            continue
        if best is None or q["publicAt"] >= best["publicAt"]:
            best = q
    return best["v"] if best is not None else None


def flat_base_boxes(bars: list[dict]) -> tuple[dict, list[dict]]:
    """⭐ starter L14, in plain words: on each daily bar, the flat base is the LONGEST window of 25 to 150 sessions (5 to 30
    weeks of 5 sessions) ending on that bar whose highest high is less than 15% above its lowest low; none when no window
    of at least 25 sessions is. `(columns, boxes)`: per bar its top (the pivot), bottom and length, and one box per run
    of consecutive base bars, framing the window of the run's last bar (the last 100 runs)."""
    h = [b["h"] for b in bars]
    l = [b["l"] for b in bars]
    n = len(bars)
    top, bottom, length = [NAN] * n, [NAN] * n, [NAN] * n
    for i in range(n):
        hh, ll = -math.inf, math.inf
        for size in range(1, min(150, i + 1) + 1):         # every window length, each one checked on its own
            hh, ll = max(hh, h[i - size + 1]), min(ll, l[i - size + 1])
            if size >= 25 and hh < ll * 1.15:
                top[i], bottom[i], length[i] = hh, ll, float(size)
    boxes = []
    for i in range(n):
        if not ok(length[i]):
            continue
        if i == 0 or not ok(length[i - 1]):
            boxes.append({})
        boxes[-1].update(left=i - int(length[i]) + 1, right=i, top=top[i], bottom=bottom[i], born=boxes[-1].get("born", i), at=i)
    for k, b in enumerate(boxes, 1):
        b["n"] = k
    return {"pivot": top, "baseLow": bottom, "baseBars": length}, boxes[-100:]


def references(which: str, bars: list[dict], spy: list[dict], filings: dict | None = None) -> dict:
    """What each output of house indicator `which` (its slug) should be, from its description. `filings`: the chart
    symbol's company-filings document (`pine_financial.read`'s answer), for an indicator that reads filing figures."""
    o = [b["o"] for b in bars]; h = [b["h"] for b in bars]; l = [b["l"] for b in bars]
    c = [b["c"] for b in bars]; v = [b["v"] for b in bars]
    n = len(c)
    c1, v1, h1, l1 = prev(c), prev(v), prev(h), prev(l)
    flag = lambda cond, known=True: (1.0 if cond else 0.0) if known else NAN       # noqa: E731
    R: dict = {}
    if which == "distribution_day_count":
        dd = [ok(c1[i]) and c[i] <= c1[i] * 0.998 and v[i] > v1[i] for i in range(n)]
        R["isDD"] = [flag(dd[i], i >= 1) for i in range(n)]
        R["ddCount"] = [NAN] * 25 + [float(sum(1 for j in range(i - 24, i + 1) if dd[j])) for i in range(25, n)]
    elif which in ("relative_strength_vs_spy", "rs_new_high_vs_spy"):
        sp = {b["t"]: b["c"] for b in spy}
        rs = [c[i] / sp[bars[i]["t"]] if bars[i]["t"] in sp else NAN for i in range(n)]
        hi = roll(rs, 252, max)
        R["rs"] = rs
        if which == "relative_strength_vs_spy":
            R["rsEma"] = ema(rs, 21)
            R["newHigh"] = [flag(ok(hi[i]) and rs[i] >= hi[i], ok(hi[i])) for i in range(n)]
            R["rsNewHigh"] = R["newHigh"]                # version 2's name for the same dot (starter L03)
        else:
            hh = roll(h, 252, max)
            R["sig"] = [flag(ok(hi[i]) and rs[i] >= hi[i] and h[i] < hh[i], ok(hi[i])) for i in range(n)]
    elif which == "atr_extension":
        s, a = sma(c, 50), atr(h, l, c, 14)
        R["ext"] = [(c[i] - s[i]) / a[i] if ok(s[i]) and ok(a[i]) else NAN for i in range(n)]
    elif which == "percent_distance_from_10_week_ma":
        weeks, idx = weekly(bars)
        ws = sma([w["c"] for w in weeks], 10)          # completed weeks only
        R["pctDist"] = [(c[i] - ws[idx[i] - 1]) / ws[idx[i] - 1] * 100 if idx[i] >= 1 and ok(ws[idx[i] - 1]) else NAN
                        for i in range(n)]
    elif which == "volume_with_50_average":
        a = sma(v, 50)
        R["vol"], R["avg"] = v, a
        # ⭐ 2026-11-18 (owner ruling) -- AN UP DAY IS A CLOSE ABOVE THE PREVIOUS CLOSE, a down day a
        # close below it. Close above the OPEN is an up BAR; version 1 of this indicator used that.
        # The first bar has no previous close, so the day is unknown there.
        R["upSurge"] = [flag(i >= 1 and ok(a[i]) and c[i] > c[i - 1] and v[i] > a[i] * 1.4, i >= 1 and ok(a[i])) for i in range(n)]
        R["downSurge"] = [flag(i >= 1 and ok(a[i]) and c[i] < c[i - 1] and v[i] > a[i] * 1.4, i >= 1 and ok(a[i])) for i in range(n)]
    elif which == "tight_weekly_closes":
        weeks, idx = weekly(bars)
        wc = [w["c"] for w in weeks]
        out = []
        for i in range(n):
            k = idx[i] - 1                             # the last completed week
            if k < 2:
                out.append(NAN)
                continue
            a3 = wc[k - 2:k + 1]
            out.append(flag((max(a3) - min(a3)) / min(a3) <= 0.015))
        R["tight"] = out
    elif which == "gap_up_on_volume":
        a = sma(v, 50)
        R["gapUpVol"] = [flag(ok(c1[i]) and ok(a[i]) and (o[i] - c1[i]) / c1[i] * 100 >= 4 and v[i] > a[i],
                              ok(a[i]) and ok(c1[i])) for i in range(n)]
        # version 2 (starter L15): the same mark, and the gap day's low held on the gap bar and the 19 after it
        R["gapSignal"] = R["gapUpVol"]
        gap = [x == 1.0 for x in R["gapUpVol"]]
        R["gapLevel"] = [next((l[k] for k in range(i, max(-1, i - 20), -1) if gap[k]), NAN) for i in range(n)]
    elif which == "inside_outside_bars":
        R["insideBar"] = [flag(i >= 1 and h[i] <= h1[i] and l[i] >= l1[i], i >= 1) for i in range(n)]
        R["outsideBar"] = [flag(i >= 1 and h[i] > h1[i] and l[i] < l1[i], i >= 1) for i in range(n)]
    elif which == "average_daily_range":
        # version 3 (owner ruling 2026-11-30): the classic ADR %, the mean of (high / low - 1) over 20 bars
        r = [h[i] / l[i] - 1 for i in range(n)]
        a = sma(r, 20)
        R["adr"] = [a[i] * 100 if ok(a[i]) else NAN for i in range(n)]
        R["todayPct"] = [r[i] / a[i] * 100 if ok(a[i]) and a[i] else NAN for i in range(n)]
    elif which == "ema_10_21_trend":
        e21, e10 = ema(c, 21), ema(c, 10)
        R["ema21"], R["ema10"] = e21, e10
        R["slow"], R["fast"] = e21, e10                # the published keys: the 21 EMA is `slow`, the 10 `fast`
        known = lambda i: i >= 1 and all(ok(x) for x in (e21[i], e10[i], e21[i - 1], e10[i - 1]))  # noqa: E731
        R["bull"] = [flag(known(i) and e10[i] > e21[i] and e10[i] > e10[i - 1] and e21[i] > e21[i - 1], known(i)) for i in range(n)]
        R["bear"] = [flag(known(i) and e10[i] < e21[i] and e10[i] < e10[i - 1] and e21[i] < e21[i - 1], known(i)) for i in range(n)]
    elif which == "trailing_stop_21_ema":
        # starter L07: from the bar price crosses above its 21 EMA, 2 ATRs (14, Wilder's) below the highest close
        # since, never lower than it was; nothing while price is at or below the EMA, or 250 bars into one run.
        e, a = ema(c, 21), wilder_atr(h, l, c, 14)
        R["ema21"] = e
        stop = []
        for i in range(n):
            above = lambda j: ok(e[j]) and c[j] > e[j]  # noqa: E731
            if not above(i):
                stop.append(NAN)
                continue
            k = i
            while k - 1 >= 0 and above(k - 1):
                k -= 1
            if k == 0 or not ok(e[k - 1]) or i - k >= 250 or not all(ok(a[j]) for j in range(k, i + 1)):
                stop.append(NAN)                      # no cross seen, or a run longer than the window
                continue
            best = hc = -math.inf
            for j in range(k, i + 1):
                hc = max(hc, c[j])
                best = max(best, hc - 2 * a[j])
            stop.append(best)
        R["stop"] = stop
    elif which == "highest_volume_day_52_weeks":
        # starter L09: a 52-week volume high (volume at or above the highest of the last 252 bars); the close of the
        # latest one, while it is within 252 bars and no later close has fallen below it.
        hv = [i >= 251 and v[i] >= max(v[i - 251:i + 1]) for i in range(n)]
        R["hvDay"] = [flag(hv[i], i >= 251) for i in range(n)]
        R["vol"] = list(v)
        level = []
        for i in range(n):
            k = next((j for j in range(i, max(-1, i - 252), -1) if hv[j]), None)
            level.append(NAN if k is None or any(c[m] < c[k] for m in range(k + 1, i + 1)) else c[k])
        R["level"] = level
    elif which == "avwap_highest_volume_60":
        # starter L11: the VWAP (typical price) from the highest-volume bar of the last 60, the newest of a tie
        tpv = [(h[i] + l[i] + c[i]) / 3 * v[i] for i in range(n)]
        out = []
        for i in range(n):
            if i < 59:
                out.append(NAN)
                continue
            top = max(v[i - 59:i + 1])
            k = max(j for j in range(i - 59, i + 1) if v[j] == top)
            # the running total before the anchor is read; the first bar of the history has none before it
            out.append(sum(tpv[k:i + 1]) / sum(v[k:i + 1]) if k > 0 else NAN)
        R["avwap"] = out
    elif which == "swing_anchored_vwaps":
        # starter L12: a swing high is a high at least as high as each of the 10 bars before it and higher than each of
        # the 10 after it (a swing low the mirror); it is known 10 bars later, and from that bar the line is the VWAP
        # (typical price) from the swing bar itself, until the next one is known (at most 400 bars on).
        tpv = [(h[i] + l[i] + c[i]) / 3 * v[i] for i in range(n)]

        def swing_vwap(is_pivot):
            conf = [i >= 20 and is_pivot(i - 10) for i in range(n)]
            out = []
            for i in range(n):
                q = next((j for j in range(i, max(-1, i - 400), -1) if conf[j]), None)
                if q is None:
                    out.append(NAN)
                    continue
                p = q - 10
                out.append(sum(tpv[p:i + 1]) / sum(v[p:i + 1]))
            return out

        R["vwapHigh"] = swing_vwap(lambda p: all(h[p] >= h[j] for j in range(p - 10, p)) and all(h[p] > h[j] for j in range(p + 1, p + 11)))
        R["vwapLow"] = swing_vwap(lambda p: all(l[p] <= l[j] for j in range(p - 10, p)) and all(l[p] < l[j] for j in range(p + 1, p + 11)))
    elif which == "flat_base":
        out = []
        for i in range(n):
            if i < 251:
                out.append(NAN)
                continue
            hh, ll = max(h[i - 24:i + 1]), min(l[i - 24:i + 1])
            out.append(flag(hh <= ll * 1.15 and c[i] >= max(h[i - 251:i + 1]) * 0.85 and c[i - 25] >= c[i - 125] * 1.2))
        R["flatBase"] = out
    elif which == "up_down_volume_ratio_50":
        # ⭐ 2026-11-18 (owner ruling): volume on days that closed above the PREVIOUS close, over
        # volume on days that closed below it (the common up/down volume ratio). Fifty such days
        # need fifty-one bars: the first has no previous close.
        up = [v[i] if i >= 1 and c[i] > c[i - 1] else 0.0 for i in range(n)]
        dn = [v[i] if i >= 1 and c[i] < c[i - 1] else 0.0 for i in range(n)]
        udr = [sum(up[i - 49:i + 1]) / sum(dn[i - 49:i + 1]) if i >= 50 and sum(dn[i - 49:i + 1]) else NAN
               for i in range(n)]
        R["udr"] = udr
        R["strong"] = [flag(ok(u) and u > 1.2, ok(u)) for u in udr]
    elif which == "follow_through_day":
        out = []
        for i in range(n):
            if i < 50:
                out.append(NAN)
                continue
            lo = min(l[i - 49:i + 1])
            ago = min(k for k in range(50) if l[i - k] == lo)          # bars back to the low, the newest of a tie
            out.append(flag((c[i] - c[i - 1]) / c[i - 1] >= 0.017 and v[i] > v[i - 1] and 4 <= ago <= 12))
        R["ftd"] = out
    elif which == "previous_week_high_low":
        weeks, idx = weekly(bars)
        R["pwh"] = [weeks[idx[i] - 1]["h"] if idx[i] >= 1 else NAN for i in range(n)]
        R["pwl"] = [weeks[idx[i] - 1]["l"] if idx[i] >= 1 else NAN for i in range(n)]
    elif which == "eps_sales_growth_4q":
        # starter L20: for each of the last four quarters, diluted EPS (and revenue) against the same quarter a year
        # earlier (four quarters before it), in percent; no value when the year-ago figure is zero or a loss
        fields = (filings or {}).get("fields") or {}
        # (the output keys name the quarter in words: a key with digits beside a colour setting's `...Width` reads as an
        # API key to the secret scanner)
        for key, field in (("eps", "EARNINGS_PER_SHARE_DILUTED:FQ"), ("sales", "TOTAL_REVENUE:FQ")):
            points = (fields.get(field) or {}).get("points") or []
            for k, when in enumerate(("Latest", "Prior", "TwoBack", "ThreeBack")):
                col = []
                for b in bars:
                    day = str(b["t"])[:10]
                    now, ago = quarter_held(points, day, k), quarter_held(points, day, k + 4)
                    col.append((now / ago - 1) * 100 if now is not None and ago is not None and ago > 0 else NAN)
                R[key + when] = col
    elif which == "flat_base_box":
        R.update(flat_base_boxes(bars)[0])
    return R


#: outputs the engine adds for colouring (a hidden column per colour rule): they repeat a
#: condition already checked through the output they colour, and carry no value of their own.
def _is_helper(key: str) -> bool:
    return key.endswith("_cs") or key == "levels"


def _trees(defn: dict) -> dict:
    """The formula trees of a formula (`ast`) document; a JavaScript (`script`) document has none (`outputs_of`)."""
    compute = defn["compute"]
    if compute.get("kind") == "script":
        return {}
    if isinstance(compute.get("trees"), dict):
        return dict(compute["trees"])
    plots = [p["key"] for p in defn.get("plots") or [] if not _is_helper(p["key"])]
    return {plots[0]: compute["ast"]}


def outputs_of(defn: dict) -> list:
    """Every output a reference is held for: a formula's trees, or a JavaScript document's declared plots."""
    if defn["compute"].get("kind") == "script":
        return [p["key"] for p in defn.get("plots") or []]
    return [k for k in _trees(defn) if not _is_helper(k)]


#: ⭐ (2026-11-30) HOUSE INDICATORS THESE SYNTHETIC BARS CANNOT VALUE, each with where it IS valued. A JavaScript
#: document has no formula tree for the server's formula evaluator (it is held by the script lanes there).
REAL_ONLY = {
    "eps_sales_growth_4q": "reads company filings (EV-F*), which a synthetic symbol has none of: held on NVIDIA's real "
                           "SEC filings and real bars by tests/test_house_starter_library.py",
}

#: smoothed outputs converge on their seed; everything else must agree to rounding.
SMOOTHED = {"rsEma", "ext", "ema21", "ema10", "slow", "fast"}
CASES = [(item["slug"], out) for item in HOUSE["indicators"] if item["slug"] not in REAL_ONLY
         for out in _trees(item["definition"]) if not _is_helper(out)]


def test_the_set_is_here_and_every_output_has_a_reference():
    assert len(HOUSE["indicators"]) >= 11
    missing = [(k, o) for k, o in CASES if o not in references(k, bars_for(k), SPY)]
    assert not missing, f"house outputs with no independent calculation: {missing}"


def test_what_these_bars_leave_out_is_named_and_valued_elsewhere():
    slugs = {i["slug"] for i in HOUSE["indicators"]}
    assert set(REAL_ONLY) <= slugs
    for slug in REAL_ONLY:
        item = next(i for i in HOUSE["indicators"] if i["slug"] == slug)
        assert item.get("starter") and item["definition"]["meta"].get("formulaDataReads"), slug
    # and nothing else is left out: every formula document but those is a case here
    assert {s for s, _ in CASES} == {i["slug"] for i in HOUSE["indicators"]
                                     if i["definition"]["compute"]["kind"] == "ast"} - set(REAL_ONLY)


@pytest.mark.parametrize("which,output", CASES)
def test_every_bar_agrees_with_the_independent_calculation(which, output):
    item = next(i for i in HOUSE["indicators"] if i["slug"] == which)
    tree = _trees(item["definition"])[output]
    bars = bars_for(which)
    got = [num(x) for x in ast_interpret.interpret(tree, bars, {}, None, None, {"tf": "D", "symbols": {"SPY": SPY}})]
    exp = references(which, bars, SPY)[output]
    tail = range(len(bars) - 300, len(bars))               # past every warm-up
    both = [i for i in tail if ok(got[i]) and ok(exp[i])]
    assert len(both) >= 40, f"only {len(both)} comparable bars: the check would prove nothing"
    # where the reference has a value the engine must too, and the other way round
    assert not [i for i in tail if ok(got[i]) != ok(exp[i])][:3], "the two disagree about WHICH bars have a value"
    slack = 5e-4 if output in SMOOTHED else 0.0
    bad = [(bars[i]["t"], got[i], exp[i]) for i in both
           if abs(got[i] - exp[i]) > 1e-6 * max(1.0, abs(exp[i])) + slack * max(1.0, abs(exp[i]))]
    assert not bad, bad[:3]


def test_the_conditions_actually_happen_on_these_bars():
    """A flag that is never true (or always true) would agree with anything: each condition
    output must be true on some bars and false on others."""
    for which, output in CASES:
        exp = [x for x in references(which, bars_for(which), SPY)[output][-300:] if ok(x)]
        if exp and set(exp) <= {0.0, 1.0}:
            assert 0 < sum(exp) < len(exp), f"{which}.{output} is constant on the test bars"


def test_CONTROL_a_wrong_window_is_caught():
    """The check can fail: the distribution count over 20 sessions is not the 25-session count."""
    item = next(i for i in HOUSE["indicators"] if i["slug"] == "distribution_day_count")
    tree = json.loads(json.dumps(_trees(item["definition"])["ddCount"]).replace('"value": 25', '"value": 20'))
    got = [num(x) for x in ast_interpret.interpret(tree, BARS, {}, None, None, {"tf": "D"})]
    exp = references("distribution_day_count", BARS, SPY)["ddCount"]
    assert any(ok(got[i]) and ok(exp[i]) and got[i] != exp[i] for i in range(len(BARS) - 300, len(BARS)))
