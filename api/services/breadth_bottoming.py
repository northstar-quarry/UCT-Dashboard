"""api/services/breadth_bottoming.py — the bottoming sequence: capitulation zone → climax day → upside reversal → rally.

Owner 2026-12-02: "I'm not sure we'd be watching for a follow-through day yet as the market is still drilling making
new lows. We'd probably look for a capitulation / climax day and/or upside reversal … this would only apply if we had
some major extreme readings, especially with VIX and market down consecutive days in a row and short-term extended
down." The UCT method says the same: a washout (under 20% of stocks above the 50-day) "doesn't mean buy tomorrow"; the
follow-through day matters only after the selling exhausts.

  STAGE         WHEN                                                         THE WATCH LINE
  none          no extremes                                                  (none — most down days)
  zone          ≥ ZONE_MIN of the six extremes below, now or in the last 3   look for a climax day, then a reversal
  capitulation  a climax day fired in the zone (in the last 3 sessions)      look for the upside reversal
  rally         an upside reversal fired and its low has held                the follow-through day count

THE SIX EXTREMES (each against its own trailing history where it can be — no look-ahead):
  vix          VIX ≥ 30, or in the top 5% of the trailing year
  down         the S&P down on at least 4 of the last 5 sessions
  stretched    the S&P's distance below its 20-day average in the most extreme 5% of the trailing year
  washout      under 20% of stocks above the 50-day (the UCT washout line), or 10% or fewer above the 20-day
  vol90        a 90% down-volume day in the last 5 sessions (Lowry)
  mcclellan    the McClellan oscillator at −80 or lower (its oversold tier)

THE TWO SIGNALS
  Capitulation day   in the zone, a 90% down-volume day, the VIX extreme, and new lows in their top 5% of the year
  Upside reversal    within 3 sessions of the zone, the S&P undercuts the prior day's low, then closes above the prior
                     close in the top half of its range (needs the S&P / SPY daily high and low). It FAILS once a later
                     session trades below the reversal day's low.

These thresholds are practitioner conventions (Lowry's 90% days, VIX ≈ 30, the UCT 20% line); the event-studies engine
measures how they did since 2008 before the brief leans on them.
"""
from __future__ import annotations

import bisect
from typing import Optional

ZONE_MIN = 4
ZONE_RECENT = 3              # the zone counts for this many sessions after it was last on
TRAIL = 252                  # a trading year
TAIL = 0.05
VIX_FLOOR = 30.0
WASHOUT_50 = 20.0
WASHOUT_20 = 10.0
MCC_OVERSOLD = -80.0
VOL_SHARE = 0.9
RALLY_MAX = 25               # a rally attempt older than this without a follow-through day is no longer "the" attempt

# ── O'Neil's Follow-Through Day (owner 2026-12-03: "up 1.25% or more on more volume than the previous day") ───────
# IBD's rule: in a market correction, day 1 of a rally attempt is the first up close off the low; the attempt fails if
# the index undercuts that low; from DAY 4 on, a FOLLOW-THROUGH DAY is the S&P 500 or the Nasdaq closing up
# FTD_GAIN% or more ON HIGHER VOLUME THAN THE SESSION BEFORE. (IBD's threshold has moved over the years — 1% in
# O'Neil's original, ~2% around 2000-03, ~1.2-1.25% in its recent teaching; 1.25% here.) "In a correction" is not
# defined to the decimal by IBD: here, the index closed CORRECTION_PCT% or more below its 3-month closing high.
FTD_GAIN = 1.25
FTD_MIN_DAY = 4
CORRECTION_PCT = 7.0
ATTEMPT_LOOKBACK = 63
ATTEMPT_MAX = 25            # an attempt without a follow-through day this many sessions in is over

CHECK_LABELS = {
    "vix": "VIX extreme", "down": "S&P down 4 of 5 days", "stretched": "S&P stretched below its 20-day",
    "washout": "washout breadth", "vol90": "90% down-volume day", "mcclellan": "McClellan oversold",
}


def _num(v) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _trailing_rank(vals: list, window: int = TRAIL, min_n: int = 60) -> list:
    """For each i, the share of the trailing `window` values (including i) that are ≤ vals[i]; None until min_n."""
    out, win, queue = [], [], []
    for v in vals:
        if v is not None:
            bisect.insort(win, v)
            queue.append(v)
            if len(queue) > window:
                old = queue.pop(0)
                del win[bisect.bisect_left(win, old)]
        if v is None or len(win) < min_n:
            out.append(None)
        else:
            out.append(bisect.bisect_right(win, v) / len(win))
    return out


def _vol_share(row) -> Optional[float]:
    r = _num(row.get("up_vol_ratio"))
    return None if r is None or r < 0 else r / (1 + r)


def oneil_ftd(dates: list, bars: dict) -> tuple[list, list]:
    """Per session (`dates` oldest first, `bars` {date: {o,h,l,c,v}} of ONE index): (follow-through day True / False /
    None when unmeasurable, the rally-attempt day number or None)."""
    n = len(dates)
    ftd, day = [None] * n, [None] * n
    closes = [(_num((bars.get(d) or {}).get("c"))) for d in dates]
    attempt_start, attempt_low, last_ftd = None, None, None
    for i in range(n):
        b, c = bars.get(dates[i]) or {}, closes[i]
        lo, v = _num(b.get("l")), _num(b.get("v"))
        if c is None or i == 0 or closes[i - 1] is None:
            continue
        prev_c, prev_v = closes[i - 1], _num((bars.get(dates[i - 1]) or {}).get("v"))
        win = [x for x in closes[max(0, i - ATTEMPT_LOOKBACK): i] if x is not None]
        high = max(win) if win else None
        in_correction = high is not None and (min(c, prev_c) / high - 1) * 100 <= -CORRECTION_PCT
        if attempt_start is not None:
            # the attempt fails on an undercut of its low, and ends when it runs too long without confirming
            undercut = lo is not None and attempt_low is not None and lo < attempt_low
            stale = last_ftd is None and i - attempt_start >= ATTEMPT_MAX
            done = last_ftd is not None and i - last_ftd > 10 and not in_correction
            if undercut or stale or done:
                attempt_start, attempt_low, last_ftd = None, None, None
        if attempt_start is None:
            if in_correction and c > prev_c:
                attempt_start = i
                # the low the attempt must hold: the lowest low of the sessions around the turn
                lows = [_num((bars.get(dates[k]) or {}).get("l")) for k in range(max(0, i - 2), i + 1)]
                lows = [x for x in lows if x is not None]
                attempt_low = min(lows) if lows else None
                day[i] = 1
            ftd[i] = False
            continue
        k = i - attempt_start + 1
        day[i] = k
        gain = (c / prev_c - 1) * 100
        if v is None or prev_v is None:
            ftd[i] = None
            continue
        ftd[i] = k >= FTD_MIN_DAY and gain >= FTD_GAIN and v > prev_v
        if ftd[i]:
            last_ftd = i
    return ftd, day


def follow_through(dates: list, *index_bars: dict) -> tuple[list, list]:
    """A follow-through day in ANY of the indexes (the S&P 500 and the Nasdaq); the attempt day of the first index
    that has one."""
    runs = [oneil_ftd(dates, b) for b in index_bars if b]
    if not runs:
        return [None] * len(dates), [None] * len(dates)
    ftd, day = [], []
    for i in range(len(dates)):
        vals = [r[0][i] for r in runs]
        ftd.append(True if any(v is True for v in vals) else (False if any(v is False for v in vals) else None))
        day.append(next((r[1][i] for r in runs if r[1][i] is not None), None))
    return ftd, day


def analyze(rows: list, ohlc: Optional[dict] = None, qqq: Optional[dict] = None) -> dict:
    """Per session (rows OLDEST FIRST): the checks, the zone, the two signals and the stage. `ohlc` {date: {o,h,l,c}}
    of the S&P / SPY — without it the upside reversal is unmeasurable (None) and the stage never reaches "rally"."""
    n = len(rows)
    ohlc = ohlc or {}
    close = [_num(r.get("sp500_close")) for r in rows]
    vix = [_num(r.get("vix")) for r in rows]
    vix_rank = _trailing_rank(vix)
    # distance below the 20-day average, in %
    dist = []
    for i in range(n):
        win = [c for c in close[max(0, i - 19): i + 1] if c is not None]
        dist.append((close[i] / (sum(win) / len(win)) - 1) * 100 if close[i] is not None and len(win) >= 15 else None)
    dist_rank = _trailing_rank(dist)
    lows_key = "lo_ratio" if any(_num(r.get("lo_ratio")) is not None for r in rows) else "new_52w_lows"
    lows_rank = _trailing_rank([_num(r.get(lows_key)) for r in rows])
    v90 = [(lambda s: None if s is None else s <= 1 - VOL_SHARE)(_vol_share(r)) for r in rows]
    v90up = [(lambda s: None if s is None else s >= VOL_SHARE)(_vol_share(r)) for r in rows]

    checks, met, zone = [], [], []
    for i in range(n):
        r = rows[i]
        c = {}
        if vix[i] is not None:
            c["vix"] = vix[i] >= VIX_FLOOR or (vix_rank[i] is not None and vix_rank[i] >= 1 - TAIL)
        diffs = [(close[k] - close[k - 1]) for k in range(max(1, i - 4), i + 1)
                 if close[k] is not None and close[k - 1] is not None]
        if len(diffs) == 5:
            c["down"] = sum(1 for d in diffs if d < 0) >= 4
        if dist[i] is not None and dist_rank[i] is not None:
            c["stretched"] = dist[i] < 0 and dist_rank[i] <= TAIL
        p50, p20 = _num(r.get("pct_above_50sma")), _num(r.get("pct_above_20sma"))
        if p50 is not None or p20 is not None:
            c["washout"] = (p50 is not None and p50 < WASHOUT_50) or (p20 is not None and p20 <= WASHOUT_20)
        recent = [v90[k] for k in range(max(0, i - 4), i + 1) if v90[k] is not None]
        if recent:
            c["vol90"] = any(recent)
        mc = _num(r.get("mcclellan_osc"))
        if mc is not None:
            c["mcclellan"] = mc <= MCC_OVERSOLD
        checks.append(c)
        k = sum(1 for v in c.values() if v)
        met.append(k)
        zone.append(k >= ZONE_MIN)

    def zone_recent(i):
        return any(zone[k] for k in range(max(0, i - ZONE_RECENT), i + 1))

    capitulation, reversal = [], []
    for i in range(n):
        if v90[i] is None or vix[i] is None:
            capitulation.append(None)
        else:
            lows_hot = lows_rank[i] is not None and lows_rank[i] >= 1 - TAIL
            capitulation.append(bool(zone[i] and v90[i] and checks[i].get("vix") and lows_hot))
        d0, d1 = rows[i].get("date"), rows[i - 1].get("date") if i else None
        a, b = ohlc.get(d0), ohlc.get(d1) if d1 else None
        if not a or not b or any(_num(a.get(k)) is None for k in "hlc") or any(_num(b.get(k)) is None for k in "lc"):
            reversal.append(None)
        else:
            h, lo, c0 = float(a["h"]), float(a["l"]), float(a["c"])
            rng = h - lo
            reversal.append(bool(zone_recent(i) and lo < float(b["l"]) and c0 > float(b["c"])
                                 and rng > 0 and (c0 - lo) >= 0.5 * rng))

    # Lowry's confirmation of a climax: a 90% UP-volume day with the S&P higher, within the zone's reach. It opens a
    # rally attempt like an upside reversal does (owner 2026-12-02: "climax day and/or upside reversal").
    thrust = [bool(v90up[i] and zone_recent(i) and i and close[i] is not None and close[i - 1] is not None
                   and close[i] > close[i - 1]) for i in range(n)]

    # the stage, walking forward: a reversal (or a 90% up day) opens a rally attempt that lives until its low is undercut
    stage, rally_day, rally_low, since = [], [], None, None
    for i in range(n):
        if (reversal[i] or thrust[i]) and since is None:
            bar = ohlc.get(rows[i].get("date"))
            rally_low = float(bar["l"]) if bar and _num(bar.get("l")) is not None else None
            since = i
        elif since is not None:
            bar = ohlc.get(rows[i].get("date"))
            undercut = (rally_low is not None and bar is not None and _num(bar.get("l")) is not None
                        and float(bar["l"]) < rally_low)
            if undercut or i - since >= RALLY_MAX:
                rally_low, since = None, None
        if since is not None:
            stage.append("rally")
            rally_day.append(i - since + 1)
        elif any(capitulation[k] for k in range(max(0, i - ZONE_RECENT), i + 1)):
            stage.append("capitulation")
            rally_day.append(None)
        elif zone_recent(i):
            stage.append("zone")
            rally_day.append(None)
        else:
            stage.append("none")
            rally_day.append(None)

    # O'Neil's follow-through day, on the S&P 500 (SPY) and the Nasdaq 100 (QQQ) bars (owner 2026-12-03)
    ftd, attempt_day = follow_through([r.get("date") for r in rows], ohlc, qqq or {})
    return {"checks": checks, "met": met, "zone": zone, "capitulation": capitulation, "reversal": reversal,
            "thrust": thrust,
            "stage": stage, "rally_day": rally_day, "ftd": ftd, "attempt_day": attempt_day}


_ohlc_cache: dict = {}
OHLC_TTL_S = 600          # the Monitor's history builder reads these on every build: one bars read per 10 min


def load_index_ohlc(symbol: str, want: int = 8000) -> dict:
    """{YYYY-MM-DD: {o,h,l,c,v}} daily bars of an index ETF from the local bars store (no network); {} when none.
    Cached for OHLC_TTL_S per (symbol, want)."""
    import time as _t
    hit = _ohlc_cache.get((symbol, want))
    if hit and _t.time() - hit[0] < OHLC_TTL_S:
        return hit[1]
    out = _read_index_ohlc(symbol, want)
    _ohlc_cache[(symbol, want)] = (_t.time(), out)
    return out


def _read_index_ohlc(symbol: str, want: int) -> dict:
    try:
        from api.services import local_bars
        bars = local_bars.read_bars(symbol, local_bars.DAILY_TF, want) or []
    except Exception:
        bars = []
    out = {}
    for b in bars:
        t = str(b.get("t") or "")
        if len(t) == 8 and all(isinstance(b.get(k), (int, float)) for k in "ohlc"):
            bar = {k: float(b[k]) for k in "ohlc"}
            if isinstance(b.get("v"), (int, float)):
                bar["v"] = float(b["v"])
            out[f"{t[:4]}-{t[4:6]}-{t[6:]}"] = bar
    return out


def load_spy_ohlc(want: int = 8000) -> dict:
    return load_index_ohlc("SPY", want)


def load_qqq_ohlc(want: int = 8000) -> dict:
    return load_index_ohlc("QQQ", want)


def ohlc_from_path(points: list) -> Optional[dict]:
    """A session's {o,h,l,c} from its intraday [[t, price], …] (today's bar before the daily one exists)."""
    vals = [p[1] for p in points or [] if _num(p[1]) is not None]
    if not vals:
        return None
    return {"o": vals[0], "h": max(vals), "l": min(vals), "c": vals[-1]}
