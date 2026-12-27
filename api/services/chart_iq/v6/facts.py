"""Chart IQ v6 facts (r19 B1, v6.18): the checklist facts a swing trader reads before the lines, as dated numbers.

    Trend template: misses 200-day rising · Stage 2 since 3/14 · 5d range 3.1%, 8th pctl of 1y

Pure: the Series compose already built (``S``) and the held reads the pipeline routes in through ``ctx.opts`` (never a
database, a clock or a vendor call here). Never a score, never a forecast: each fact is a check that passed or did not, a
date, or a percentile of the chart's own history.

  breakout   the breakout day of the current base: its volume against the 50-day average (the bars before it), where it
             closed in its range, whether it gapped over the pivot, and whether the RS line made a new high that day
             (``ctx.opts["rs"]["nh"]``, the dates ``relative_strength.compute_phase1_columns`` marks ``rsNH``; the pipeline
             computes it; absent = not said). Pivot state: active / extended / failed, with the date it began.
  template   the 8 trend-template checks (close over the 150- and 200-day, 150 over 200, 200-day rising a month, 50 over
             150 and 200, close over the 50-day, 30%+ over the 52-week low, within 25% of the 52-week high, RS rating 70+).
             The RS rating is the nightly rating (``ctx.opts["rs_rating"]``, ``context.read_rs_rating``, the ONE RS rating
             authority); a check whose data is not there (a 200-day on 120 bars, no held rating) is None, never a guess.
  stage      the stage on the 30-week average of weekly closes (one per ISO week, the week's last close): 2 = close over a
             rising 30-week, 4 = under a falling one, 1 / 3 = the flat (or mixed) stretch after a 4 / a 2. Dated by the
             first week of the current run (a one-week interruption does not restart it).
  tight      the current N-session high-low range in % of the close (N = 5) as a percentile of the same range over the
             last year (Deepvue's RMV idea; 0 = the tightest). A window that holds a gap day is never a reading of
             tightness: it is left out of the reference, and when the gap is in the current window the reading uses only
             the sessions after it (3+), else there is none (Deepvue's documented failure: right after a gap a normal
             range reads tight against a reference the gap inflated).
  history    under a year of bars (no data break): the session count and the first session. 52-week and 200-day checks
             are None there, the pattern area names the first base an IPO base.
  ants       12+ up closes in the last 15 sessions (MarketSurge / Deepvue "Ants"), with the 15-session move. Said in
             the now chip (client nowChip), never in the fact row and never as ink.

``build`` returns the block compose attaches as ``payload["facts"]`` (contract OPTIONAL key), with ``items`` [{key, text}]
for the client's fact row; every text passes ``common.check``.
"""
from __future__ import annotations

import datetime as _dt
from typing import Optional

from . import common as C

# ---- knobs ---------------------------------------------------------------------------------------------------------------
YEAR = 252                 # sessions in the 52-week checks and the tightness reference
SHORT_HISTORY = 252        # under this many bars (and no data break) the chart is a short history / IPO
RISING_BARS = 22           # the 200-day "rising for a month"
LOW_OVER = 0.30            # close 30%+ over the 52-week low
HIGH_WITHIN = 0.25         # close within 25% of the 52-week high
RS_MIN = 70                # RS rating 70+
STAGE_MA_WEEKS = 30        # the 30-week average
STAGE_SLOPE_WEEKS = 4      # its slope: the change over the last 4 weeks ...
STAGE_FLAT = 0.01          # ... under 1% either way is flat
TIGHT_BARS = 5             # the tightness window (sessions)
TIGHT_MIN_BARS = 3         # a post-gap reading needs this many sessions after the gap day
TIGHT_REF_MIN = 60         # at least this many clean reference windows, else no percentile
GAP_ATR = 0.5              # a gap day: its range does not overlap the prior day's and the gap is 0.5+ ATR (prior)
ANTS_UP, ANTS_OF = 12, 15  # Ants: 12+ up closes in the last 15 sessions
EXTENDED = 0.05            # pattern.BUY_ZONE: a close more than 5% over the pivot is extended
SEP = " · "

TEMPLATE = (               # key, the check in words (the client's tick titles), its short name in the fact row
    ("c_150_200", "Close over the 150- and 200-day", "close over 150/200"),
    ("150_200", "150-day over the 200-day", "150 over 200"),
    ("200_rising", "200-day rising for a month", "200-day rising"),
    ("50_150_200", "50-day over the 150- and 200-day", "50 over 150/200"),
    ("c_50", "Close over the 50-day", "close over 50-day"),
    ("low_30", "30%+ over the 52-week low", "30% off the low"),
    ("high_25", "Within 25% of the 52-week high", "near the high"),
    ("rs_70", "RS rating 70+", "RS 70+"),
)


# ---- breakout day ---------------------------------------------------------------------------------------------------------

def rs_nh_dates(opts: Optional[dict]) -> Optional[set]:
    """The sessions the RS line made a new 52-week high (``ctx.opts["rs"]["nh"]``), None when the pipeline held none."""
    rs = (opts or {}).get("rs")
    if not isinstance(rs, dict) or not isinstance(rs.get("nh"), (list, tuple, set)):
        return None
    return set(rs["nh"])


def breakout(S, bk: int, pivot: float, rs_nh: Optional[set] = None) -> Optional[dict]:
    """The breakout day's facts: {d, vol_x, close_pos, gap_pct, gapped_over, rs_new_high}. None without a bar."""
    if bk is None or not 0 < bk < S.n or not pivot:
        return None
    av = C.avg_volume(S, bk)                                # the 50 sessions BEFORE the breakout (IPO: what exists)
    rng = S.h[bk] - S.l[bk]
    pos = (S.c[bk] - S.l[bk]) / rng if rng > 0 else 1.0
    gap = S.o[bk] / S.c[bk - 1] - 1 if S.c[bk - 1] > 0 else 0.0
    d = S.t(bk)
    return {"d": d,
            "vol_x": round(S.v[bk] / av, 1) if av and S.v[bk] > 0 else None,
            "close_pos": int(round(100 * pos)),
            "gap_pct": round(100 * gap, 1),
            "gapped_over": bool(S.o[bk] > pivot >= S.c[bk - 1]),
            "rs_new_high": (d in rs_nh) if rs_nh is not None else None}


def breakout_text(f: Optional[dict], ref: Optional[str] = None) -> str:
    """'Breakout 11/24: 2.3x the 50-day volume, closed at 85% of its range, gapped over the pivot, RS line at a new
    high.' Only the facts that exist."""
    if not f:
        return ""
    bits = []
    if f.get("vol_x") is not None:
        bits.append("%.1fx the 50-day volume" % f["vol_x"])
    bits.append("closed at %d%% of its range" % f["close_pos"])
    if f.get("gapped_over"):
        bits.append("gapped over the pivot (%+.1f%%)" % f["gap_pct"])
    if f.get("rs_new_high") is True:
        bits.append("RS line at a new high")
    elif f.get("rs_new_high") is False:
        bits.append("RS line not at a new high")
    return "Breakout %s: %s." % (C.md(f["d"], ref=ref), ", ".join(bits))


def pivot_state(S, bk: Optional[int], pivot: float, state: str, fail_k: Optional[int] = None) -> Optional[dict]:
    """{state: active | extended | failed | forming, since: date}. active = in the buy zone or back under the pivot after
    the breakout (since the breakout day, or since the close came back into the zone); extended = since the first close
    of the current run over pivot + 5%; failed = the close that failed it."""
    if state == "forming" or bk is None:
        return {"state": "forming", "since": None}
    n = S.n
    if state == "failed":
        return {"state": "failed", "since": S.t(fail_k) if fail_k is not None else None}
    top = pivot * (1 + EXTENDED)
    if state == "extended":
        j = n - 1
        while j - 1 >= bk and S.c[j - 1] > top:
            j -= 1
        return {"state": "extended", "since": S.t(j)}
    if state == "broke out":                    # a breakout in a downtrend: no buy zone, dated by the breakout
        return {"state": "broke out", "since": S.t(bk)}
    if state in ("buy zone", "retest"):
        j = n - 1
        while j - 1 >= bk and S.c[j - 1] <= top:
            j -= 1
        return {"state": "active", "since": S.t(j)}
    return {"state": state, "since": None}


# ---- life stage (r19 B2 item 8) -------------------------------------------------------------------------------------------
# One pattern's life with the date of each step: forming -> actionable -> triggered -> working | extended -> failed /
# expired. Built ON pivot_state (one reading of the close against the pivot, never a second one): the post-breakout
# step is pivot_state's, and its date is pivot_state's `since`.
ACTIONABLE = 0.05          # forming with the close within 5% under the pivot: in reach, actionable
TRIGGER_DAYS = 2           # the breakout session and the next one are "triggered"; after that "working" (or extended)
LIFE_WORDS = {"forming": "forming", "actionable": "actionable", "triggered": "triggered", "working": "working",
              "extended": "extended", "failed": "failed", "expired": "expired"}


def life(S, bk: Optional[int], pivot: float, state: str, fail_k: Optional[int] = None, k0: Optional[int] = None,
         role: str = "bull", expired_k: Optional[int] = None) -> Optional[dict]:
    """{stage, since, path: [{stage, d}]} for a pattern's pivot (bull), None for a bear pattern or no pivot. `state` is
    the pattern's own state word (forming / buy zone / retest / extended / failed / broke out / worked / open);
    `expired_k` the session its breakout aged out of the current read (a past base that neither failed nor worked)."""
    if role != "bull" or not pivot or S.n == 0:
        return None
    n = S.n
    path = []
    if k0 is not None and 0 <= k0 < n:
        path.append({"stage": "forming", "d": S.t(k0)})
    if bk is None or state == "forming":
        top, lo = pivot, pivot * (1 - ACTIONABLE)
        j = n - 1
        if lo <= S.c[j] <= top:
            while j - 1 >= max(0, k0 or 0) and lo <= S.c[j - 1] <= top:
                j -= 1
            path.append({"stage": "actionable", "d": S.t(j)})
        cur = path[-1] if path else {"stage": "forming", "d": None}
        return {"stage": cur["stage"], "since": cur["d"], "path": path}
    path.append({"stage": "triggered", "d": S.t(bk)})
    if state == "failed" or (fail_k is not None and state not in ("worked",)):
        if fail_k is not None:
            path.append({"stage": "failed", "d": S.t(fail_k)})
        cur = path[-1]
        return {"stage": cur["stage"] if fail_k is not None else "failed", "since": cur["d"], "path": path}
    if state in ("worked", "open") or expired_k is not None:
        # a past base: worked (+20%) reads as extended, the rest aged out
        if state == "worked":
            path.append({"stage": "extended", "d": None})
        elif expired_k is not None and 0 <= expired_k < n:
            path.append({"stage": "expired", "d": S.t(expired_k)})
        cur = path[-1]
        return {"stage": cur["stage"], "since": cur["d"], "path": path}
    ps = pivot_state(S, bk, pivot, state, fail_k) or {}
    if ps.get("state") == "extended":
        if n - 1 - bk >= TRIGGER_DAYS and ps.get("since") and S.idx().get(ps["since"], bk) > bk + TRIGGER_DAYS - 1:
            path.append({"stage": "working", "d": S.t(bk + TRIGGER_DAYS)})
        path.append({"stage": "extended", "d": ps.get("since")})
    elif n - 1 - bk >= TRIGGER_DAYS:
        path.append({"stage": "working", "d": S.t(bk + TRIGGER_DAYS)})
    cur = path[-1]
    return {"stage": cur["stage"], "since": cur["d"], "path": path}


def life_text(lf: Optional[dict], ref: Optional[str] = None) -> str:
    """'Forming 10/1, triggered 11/24, extended since 12/3.' (dated steps; an undated one says its word only)."""
    if not lf or not lf.get("path"):
        return ""
    bits = []
    last = len(lf["path"]) - 1
    for i, st in enumerate(lf["path"]):
        w = LIFE_WORDS.get(st["stage"], st["stage"])
        if st.get("d"):
            w = "%s %s%s" % (w, "since " if i == last and st["stage"] in ("actionable", "working", "extended") else "",
                             C.md(st["d"], ref=ref))
        bits.append(w)
    out = ", ".join(bits) + "."
    return out[0].upper() + out[1:]


# ---- trend template ------------------------------------------------------------------------------------------------------

def template(S, rs_rating: Optional[int] = None) -> dict:
    """The 8 checks: [{key, text, ok}] with ok True / False / None (the data to judge it is not there)."""
    k = S.n - 1
    c = S.c[k]
    s50, s200 = S.s50[k], S.s200[k]
    s150 = C.sma(S.c, 150)[k] if S.n >= 150 else None
    s200p = S.s200[k - RISING_BARS] if k >= RISING_BARS else None
    n52 = C.year_len()
    year = S.n >= n52
    lo52 = min(S.l[k - n52 + 1:k + 1]) if year else None
    hi52 = max(S.h[k - n52 + 1:k + 1]) if year else None

    def both(x, a, b):
        return None if a is None or b is None or x is None else bool(x > a and x > b)

    ok = {
        "c_150_200": both(c, s150, s200),
        "150_200": None if s150 is None or s200 is None else bool(s150 > s200),
        "200_rising": None if s200 is None or s200p is None else bool(s200 > s200p),
        "50_150_200": both(s50, s150, s200),
        "c_50": None if s50 is None else bool(c > s50),
        "low_30": None if not lo52 else bool(c >= lo52 * (1 + LOW_OVER)),
        "high_25": None if not hi52 else bool(c >= hi52 * (1 - HIGH_WITHIN)),
        "rs_70": None if rs_rating is None else bool(int(rs_rating) >= RS_MIN),
    }
    checks = [{"key": key, "text": text, "short": short, "ok": ok[key]} for key, text, short in TEMPLATE]
    return {"checks": checks, "passed": sum(1 for x in checks if x["ok"] is True),
            "failed": sum(1 for x in checks if x["ok"] is False),
            "unknown": sum(1 for x in checks if x["ok"] is None), "rs_rating": rs_rating}


def template_text(t: dict) -> str:
    """Words, never a 'k/8': 'Trend template: all pass' / 'Trend template: misses 200-day rising'."""
    bad = [x["short"] for x in t["checks"] if x["ok"] is False]
    if not bad:
        return "Trend template: all pass" if not t["unknown"] else "Trend template: none missed"
    if len(bad) > 2:
        return "Trend template: misses %d" % len(bad)
    return "Trend template: misses %s" % ", ".join(bad)


# ---- weekly closes and the stage ----------------------------------------------------------------------------------------

def weekly_closes(S) -> list:
    """[(first session of the ISO week, last close of the week)] in order."""
    out, wk = [], None
    for k in range(S.n):
        w = _dt.date.fromisoformat(S.t(k)).isocalendar()[:2]
        if w != wk:
            out.append([S.t(k), S.c[k]])
            wk = w
        else:
            out[-1][1] = S.c[k]
    return [tuple(x) for x in out]


def _stage_of(close: float, ma: float, slope: float, prev: Optional[int]) -> int:
    if slope > STAGE_FLAT and close > ma:
        return 2
    if slope < -STAGE_FLAT and close < ma:
        return 4
    if prev in (2, 3):
        return 3
    if prev in (4, 1):
        return 1
    return 2 if close > ma else 4 if close < ma and slope < 0 else 1


def stage(S) -> Optional[dict]:
    """{stage, since, ma30w, slope_pct, weeks}; None under STAGE_MA_WEEKS + STAGE_SLOPE_WEEKS weeks."""
    wk = weekly_closes(S)
    need = STAGE_MA_WEEKS + STAGE_SLOPE_WEEKS
    if len(wk) < need:
        return None
    closes = [c for _, c in wk]
    ma = C.sma(closes, STAGE_MA_WEEKS)
    st: list = [None] * len(wk)
    prev = None
    for w in range(STAGE_MA_WEEKS - 1 + STAGE_SLOPE_WEEKS, len(wk)):
        slope = ma[w] / ma[w - STAGE_SLOPE_WEEKS] - 1 if ma[w - STAGE_SLOPE_WEEKS] else 0.0
        prev = _stage_of(closes[w], ma[w], slope, prev)
        st[w] = prev
    last = len(wk) - 1
    cur = st[last]
    j = last
    while j - 1 >= 0 and st[j - 1] is not None and (st[j - 1] == cur or (j - 2 >= 0 and st[j - 2] == cur)):
        j -= 1
    while st[j] != cur:                           # the run starts on a week of the stage itself
        j += 1
    w0 = last - STAGE_SLOPE_WEEKS
    slope = ma[last] / ma[w0] - 1 if ma[w0] else 0.0
    return {"stage": cur, "since": wk[j][0], "ma30w": C.rp(ma[last]), "slope_pct": round(100 * slope, 1),
            "weeks": last - j + 1, "full": st[STAGE_MA_WEEKS - 1 + STAGE_SLOPE_WEEKS] is not None and
            j > STAGE_MA_WEEKS - 1 + STAGE_SLOPE_WEEKS}


def stage_text(s: Optional[dict], ref: Optional[str] = None) -> str:
    if not s:
        return ""
    if not s.get("full"):                        # the run reaches back to the first week we can judge: no start date
        sl = s["slope_pct"] / 100.0
        return "Stage %d (30-week %s)" % (s["stage"], "rising" if sl > STAGE_FLAT else "falling" if sl < -STAGE_FLAT
                                          else "flat")
    return "Stage %d since %s" % (s["stage"], C.md(s["since"], ref=ref))


# ---- tightness --------------------------------------------------------------------------------------------------------------

def gap_days(S) -> set:
    """Sessions whose range does not overlap the prior session's and whose gap is GAP_ATR+ of the prior ATR."""
    out = set()
    for j in range(1, S.n):
        a = C.atr_prior(S, j) or 0.0
        up = S.l[j] - S.h[j - 1]
        dn = S.l[j - 1] - S.h[j]
        if (up > 0 and up >= GAP_ATR * a) or (dn > 0 and dn >= GAP_ATR * a):
            out.add(j)
    return out


def _range_pct(S, a: int, b: int) -> Optional[float]:
    c = S.c[b]
    return 100.0 * (max(S.h[a:b + 1]) - min(S.l[a:b + 1])) / c if c > 0 else None


def tightness(S, bars: int = TIGHT_BARS) -> Optional[dict]:
    """{bars, range_pct, pctl, ref, look, post_gap} or None (no clean reading or too short a reference)."""
    k = S.n - 1
    if S.n < bars + TIGHT_REF_MIN:
        return None
    gaps = gap_days(S)
    recent = [g for g in gaps if g > k - bars]
    post_gap = False
    n = bars
    if recent:
        g = max(recent)
        n = k - g                                   # the sessions after the gap day
        if n < TIGHT_MIN_BARS:
            return None
        post_gap = True
    cur = _range_pct(S, k - n + 1, k)
    if cur is None:
        return None
    look = min(C.year_len(), k - n + 1)
    ref = []
    for j in range(k - look, k):                    # windows ending before today, none holding a gap day
        a = j - n + 1
        if a < 0 or any(a <= g <= j for g in gaps if g >= a - 1):
            continue
        r = _range_pct(S, a, j)
        if r is not None:
            ref.append(r)
    if len(ref) < TIGHT_REF_MIN:
        return None
    pctl = int(round(100.0 * sum(1 for r in ref if r < cur) / len(ref)))
    return {"bars": n, "range_pct": round(cur, 1), "pctl": pctl, "ref": len(ref), "look": look, "post_gap": post_gap}


def _span_words(sessions: int) -> str:
    if sessions >= C.year_len() - 5:
        return "1y"
    return "%d mo" % max(1, int(round(sessions * 12.0 / C.year_len())))


def tight_text(t: Optional[dict]) -> str:
    if not t:
        return ""
    return "%dd range %.1f%%, %s pctl of %s%s" % (t["bars"], t["range_pct"], _ordinal(t["pctl"]), _span_words(t["look"]),
                                                   " (after the gap)" if t["post_gap"] else "")


def _ordinal(n: int) -> str:
    n = int(n)
    suf = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return "%d%s" % (n, suf)


# ---- ants, history ------------------------------------------------------------------------------------------------------

def ants(S) -> Optional[dict]:
    """{up, of, move_pct} when ANTS_UP+ of the last ANTS_OF sessions closed up, else None."""
    k = S.n - 1
    if k < ANTS_OF:
        return None
    up = sum(1 for j in range(k - ANTS_OF + 1, k + 1) if S.c[j] > S.c[j - 1])
    if up < ANTS_UP:
        return None
    return {"up": up, "of": ANTS_OF, "move_pct": round(100.0 * (S.c[k] / S.c[k - ANTS_OF] - 1), 1)}


def history(S, broken: bool = False) -> Optional[dict]:
    """{sessions, first} when the chart has under a year of bars and no data break cut it (an IPO / a short history)."""
    if broken or S.n >= C.year_len():
        return None
    return {"sessions": S.n, "first": S.t(0)}


# ---- the block -----------------------------------------------------------------------------------------------------------

def build(S, ctx, broken: bool = False) -> dict:
    """The facts block for compose (pure). `broken` = compose cut the bars at a data break (not a short history)."""
    opts = ctx.opts or {}
    rr = opts.get("rs_rating")
    rating = int(rr["rating"]) if isinstance(rr, dict) and isinstance(rr.get("rating"), (int, float)) else None
    out = {"template": template(S, rating), "stage": stage(S), "tight": tightness(S),
           "adr_pct": round(C.adr_pct_at(S.h, S.l, S.n - 1), 2) if S.n else None,
           "history": history(S, broken), "ants": ants(S)}
    items = []
    h = out["history"]
    if h:
        items.append(("history", "Short history: %d sessions since %s" % (h["sessions"], C.md(h["first"], ref=ctx.asof))))
    tt = template_text(out["template"])
    if h and out["template"]["unknown"]:            # under a year: the 52-week / 200-day checks are not judged
        tt = tt.replace("Trend template:", "Trend template (under 1y):")
    items.append(("template", tt))
    if out["stage"]:
        items.append(("stage", stage_text(out["stage"], ref=ctx.asof)))
    if out["tight"]:
        items.append(("tight", tight_text(out["tight"])))
    out["items"] = [{"key": key, "text": text} for key, text in items if text and not C.check(text)]
    out["line"] = SEP.join(i["text"] for i in out["items"])
    return out
