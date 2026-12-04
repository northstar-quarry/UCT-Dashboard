"""api/services/breadth_brief.py — "Today's brief": what breadth says today, in a few plain sentences.

Owner 2026-12-02: "a brief that basically explains the breadth for the day … also versus the indexes", one brief
that takes every universe into account, accurate, "covering the key points while not having too much information".

STEP 1 (this module): the FACT SHEET, its RANKING and a TEMPLATE brief — no AI. Step 2 will hand the top facts to
Claude to write the prose; this module stays the source of every number either version prints.

  facts(snapshot)    every candidate fact, each scored 0..1 by how unusual it is (how far from history, how big
                     against a normal day, a signal that fired, breadth disagreeing with the index, a phase change)
  compose(snapshot)  the brief: a verdict headline (index direction × how broad), then at most 3 bullets — the
                     highest-scoring facts — and nothing on a quiet day. Capped at MAX_WORDS.

⛔ NO THRESHOLD INVENTED HERE FOR A SIGNAL: "fired today" is the Event Ledger's own detector, as ported to the server
(`breadth_event_studies.EVENTS`). "Unusual" is always measured against the stored history (percentiles, the median
daily move), never a constant guess. Every number in a sentence comes from the snapshot.

The snapshot (one dict; the endpoint builds it from the stores, the dev demo from its synthetic data):
  date      the session (YYYY-MM-DD)          live   True while the session is open
  as_of     "1:00 PM" (ET) or None            rows   UCT's stored daily rows, NEWEST FIRST (today's may lead)
  today     {universe: {metric: value}}        the latest intraday reading per universe (uct, us, nyse, nasdaq)
  prior     {universe: {metric: value}}        each universe's previous session close
  index     {"spy": {"now", "prior"}, "qqq": {"now", "prior"}}
  path      {metric: [[epoch, value], …]}      UCT's session so far (for the shape of the day)
"""
from __future__ import annotations

import math
from typing import Optional

MAX_WORDS = 80
MAX_BULLETS = 3
# A fact must be at least this unusual to earn a bullet; a quiet day gets the headline alone.
BULLET_FLOOR = 0.35
# The history a "normal day" and a percentile are measured over.
TYPICAL_SESSIONS = 60
MIN_RECORD = 20
MIN_STREAK = 3
# A day move counts as news from this many normal days' moves.
MOVE_NEWS = 2.5
# "Where the day sits" is said ONLY for an extreme day (owner 2026-12-02: "not … if it's just an ordinary day"):
# participation in the bottom or top this-share of the stored sessions.
EXTREME_TAIL = 0.10
# The phases where a Follow-Through Day is the thing to watch (the market is not in an uptrend).
FTD_WATCH_PHASES = {"under pressure", "uptrend under pressure", "correction", "market in correction", "rally attempt"}
# The collector's FTD rules (api/services/breadth_monitor.py; mirrored in the client's signalsModel.js)
FTD_QQQ = 1.25          # O'Neil: the S&P 500 or the Nasdaq up this much, on higher volume than the day before
FTD_RALLY = 4

UNIVERSE_LABEL = {"uct": "UCT", "us": "all U.S. stocks", "nyse": "the NYSE", "nasdaq": "the Nasdaq"}

# The measures whose day move is weighed against a normal day.
MOVE_MEASURES = [
    ("pct_above_20ema", "% above the 20-day EMA", "pct"),
    ("pct_above_20sma", "% above the 20-day", "pct"),
    ("pct_above_50sma", "% above the 50-day", "pct"),
    ("pct_above_200sma", "% above the 200-day", "pct"),
    ("breadth_score", "Health", "score"),
    ("mcclellan_osc", "the McClellan oscillator", "osc"),
    # (2026-12-03 readiness check, owner: "look at all our breadth metrics") the rest of the MA ladder
    ("pct_above_10sma", "% above the 10-day", "pct"),
    ("pct_above_100sma", "% above the 100-day", "pct"),
]
RECORD_MEASURES = [
    ("pct_above_20ema", "% above the 20-day EMA", "pct", "loss"),
    ("pct_above_20sma", "% above the 20-day", "pct", "loss"),
    ("pct_above_50sma", "% above the 50-day", "pct", "loss"),
    ("pct_above_200sma", "% above the 200-day", "pct", "loss"),
    ("breadth_score", "Health", "score", "loss"),
    ("new_52w_lows", "New 52-week lows", "count", "gain"),
    ("new_52w_highs", "New 52-week highs", "count", "loss"),
    # (2026-12-03) the rest of what UCT tracks daily: the ladder, the 20-day highs / lows, Stage 2, the big movers
    ("pct_above_10sma", "% above the 10-day", "pct", "loss"),
    ("pct_above_100sma", "% above the 100-day", "pct", "loss"),
    ("new_20d_highs", "New 20-day highs", "count", "loss"),
    ("new_20d_lows", "New 20-day lows", "count", "gain"),
    ("stage2_count", "Stocks in Stage 2", "count", "loss"),
    ("up_4pct_today", "Stocks up 4% or more", "count", "loss"),
    ("down_4pct_today", "Stocks down 4% or more", "count", "gain"),
    ("up_20pct_5d", "Stocks up 20% in five days", "count", "loss"),
    ("down_20pct_5d", "Stocks down 20% in five days", "count", "gain"),
]


# ── small helpers ──────────────────────────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _minus(s: str) -> str:
    return s.replace("-", "−")


def fmt(kind: str, v: float) -> str:
    if kind == "pct":
        return f"{v:.1f}%"
    if kind in ("score", "osc"):
        return _minus(f"{v:.1f}")
    if kind == "count":
        return f"{int(round(v)):,}"
    if kind == "net":
        return _minus(f"{int(round(v)):+,}")
    return str(v)


def fmt_change(kind: str, v: float) -> str:
    """A move in the measure's own units: points for a percent / score, a count otherwise."""
    if kind == "pct":
        return f"{abs(v):.1f} point{'' if round(abs(v), 1) == 1 else 's'}"
    if kind in ("score", "osc"):
        return f"{abs(v):.1f}"
    return f"{int(round(abs(v))):,}"


def pct_move(now, prior) -> Optional[float]:
    a, b = _num(now), _num(prior)
    if a is None or b is None or b == 0:
        return None
    return (a / b - 1) * 100


def signed_pct(v: float) -> str:
    return _minus(f"{v:+.1f}%")


def ordinal(k: int) -> str:
    if 11 <= k % 100 <= 13:
        return f"{k}th"
    return f"{k}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(k % 10, 'th') }".replace(" ", "")


def share_text(share: float) -> str:
    """"71%"; under 1% or over 99% with a decimal ("0.4%"), so a washout never reads "0% of stocks"."""
    v = share * 100
    return f"{v:.1f}%" if v < 1 or v > 99 else f"{v:.0f}%"


def share_up(m: dict) -> Optional[float]:
    a, d = _num((m or {}).get("advancing")), _num((m or {}).get("declining"))
    return a / (a + d) if a is not None and d is not None and a + d > 0 else None


def stored(rows: list) -> list:
    """The finished sessions (a live row excluded), newest first."""
    return [r for r in rows if not r.get("_live")]


def typical_move(rows: list, key: str, n: int = TYPICAL_SESSIONS) -> Optional[float]:
    """The median absolute day-to-day change over the last `n` stored sessions."""
    vals = [_num(r.get(key)) for r in stored(rows)[: n + 1]]
    diffs = sorted(abs(a - b) for a, b in zip(vals, vals[1:]) if a is not None and b is not None)
    if len(diffs) < 10:
        return None
    m = diffs[len(diffs) // 2] if len(diffs) % 2 else (diffs[len(diffs) // 2 - 1] + diffs[len(diffs) // 2]) / 2
    return m if m > 0 else None


def percentile_of(rows: list, key: str, v: float) -> Optional[float]:
    vals = [x for x in (_num(r.get(key)) for r in stored(rows)) if x is not None]
    if len(vals) < 20:
        return None
    return sum(1 for x in vals if x <= v) / len(vals)


def _fmt_date(d: Optional[str]) -> str:
    if not d:
        return ""
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    try:
        y, m, dd = d.split("-")
        return f"{months[int(m) - 1]} {int(dd)}"
    except Exception:
        return d


# ── the reading the brief is about ──────────────────────────────────────────────────────────────────

def readings(snap: dict) -> dict:
    """Today's value and the prior close for UCT: the intraday reading when there is one, else the stored row."""
    rows = snap.get("rows") or []
    date = snap.get("date")
    today = dict((snap.get("today") or {}).get("uct") or {})
    prior = dict((snap.get("prior") or {}).get("uct") or {})
    # no intraday reading (a finished session): the session's own stored row, else the newest row
    if not today:
        today = dict(next((r for r in rows if r.get("date") == date), rows[0] if rows else {}))
    # the prior close: the newest STORED session before the brief's date
    prev = next((r for r in stored(rows) if date and (r.get("date") or "") < date), {})
    for k, v in prev.items():
        prior.setdefault(k, v)
    return {"today": today, "prior": prior}


def verdict(index_move: Optional[float], share: Optional[float]) -> tuple[str, str]:
    """(verdict, tone): the index's direction against how broad the day is."""
    if share is None:
        return ("Breadth is still loading", "flat")
    # the extremes are the story whatever the index did
    if share <= 0.10:
        return ("Washout", "loss")
    if share >= 0.90:
        return ("Breadth thrust", "gain")
    if index_move is None:
        if share >= 0.65:
            return ("Broad advance", "gain")
        if share <= 0.35:
            return ("Broad decline", "loss")
        return ("Mixed breadth", "flat")
    up = index_move is not None and index_move >= 0.3
    down = index_move is not None and index_move <= -0.3
    if up:
        if share >= 0.65:
            return ("Broad rally", "gain")
        if share >= 0.5:
            return ("Rally with average participation", "gain")
        return ("Narrow rally", "loss")
    if down:
        if share <= 0.35:
            return ("Broad selloff", "loss")
        if share <= 0.5:
            return ("Selloff, mostly contained", "loss")
        return ("Index down, most stocks up", "gain")
    if share >= 0.6:
        return ("Quiet index, strong breadth", "gain")
    if share <= 0.4:
        return ("Quiet index, weak breadth", "loss")
    return ("A mixed, quiet session", "flat")


# ── the fact sheet ──────────────────────────────────────────────────────────────────────────────────

def facts(snap: dict) -> list[dict]:
    rows = snap.get("rows") or []
    r = readings(snap)
    today, prior = r["today"], r["prior"]
    out: list[dict] = []

    # Indexes and participation (context for the headline; always present when measurable)
    idx = snap.get("index") or {}
    spy = pct_move((idx.get("spy") or {}).get("now"), (idx.get("spy") or {}).get("prior"))
    qqq = pct_move((idx.get("qqq") or {}).get("now"), (idx.get("qqq") or {}).get("prior"))
    share = share_up(today)
    if spy is not None or qqq is not None:
        out.append({"id": "index", "kind": "context", "score": 0.0, "tone": "flat",
                    "data": {"spy": spy, "qqq": qqq}})
    if share is not None:
        # how unusual today's participation is against the stored days
        hist = [x for x in (share_up(x) for x in stored(rows)) if x is not None]
        pct = sum(1 for x in hist if x <= share) / len(hist) if len(hist) >= 20 else None
        out.append({"id": "participation", "kind": "context", "score": 0.0, "tone": "gain" if share >= 0.5 else "loss",
                    "data": {"share": share, "advancing": _num(today.get("advancing")),
                             "declining": _num(today.get("declining")), "percentile": pct}})

    # 1. Breadth against the index: the most important disagreement there is
    ref = spy if spy is not None else qqq
    if ref is not None and share is not None:
        if ref >= 0.3 and share < 0.5:
            out.append({"id": "divergence", "kind": "divergence", "tone": "loss",
                        "score": min(1.0, 0.7 + (0.5 - share) + ref / 10),
                        "text": f"Under the surface: the S&P is {signed_pct(ref)} but more stocks are falling than rising "
                                f"({share * 100:.0f}% up). A rally on few names is fragile."})
        elif ref <= -0.3 and share > 0.5:
            out.append({"id": "divergence", "kind": "divergence", "tone": "gain",
                        "score": min(1.0, 0.7 + (share - 0.5) + abs(ref) / 10),
                        "text": f"Under the surface: the S&P is {signed_pct(ref)} yet most stocks are up "
                                f"({share * 100:.0f}%). The selling is in the big names, not the market."})

    # 2. Across universes: only when they disagree with UCT
    shares = {u: share_up(m) for u, m in (snap.get("today") or {}).items()}
    shares = {u: s for u, s in shares.items() if s is not None}
    if share is not None and len(shares) >= 2:
        others = {u: s for u, s in shares.items() if u != "uct"}
        if others:
            lo_u = min(others, key=others.get)
            hi_u = max(others, key=others.get)
            spread = max(shares.values()) - min(shares.values())
            split = any((s >= 0.5) != (share >= 0.5) for s in others.values())
            if split or spread >= 0.15:
                weak = lo_u if share >= 0.5 else hi_u
                s_w = others[weak]
                out.append({"id": "universes", "kind": "universes", "tone": "flat",
                            "score": min(1.0, 0.45 + spread), "data": {"weak": weak, "strong_day": share >= 0.5},
                            "text": f"Not everywhere: {s_w * 100:.0f}% of {UNIVERSE_LABEL.get(weak, weak)} are up "
                                    f"against {share * 100:.0f}% in UCT."})

    # 3. Measures that moved far more than a normal day
    for key, label, kind in MOVE_MEASURES:
        v, p = _num(today.get(key)), _num(prior.get(key))
        unit = typical_move(rows, key)
        if v is None or p is None or unit is None:
            continue
        days = (v - p) / unit
        if abs(days) < MOVE_NEWS:          # 2× a normal day happens every week or two: not news
            continue
        up = days > 0
        out.append({"id": f"move:{key}", "kind": "move", "tone": "gain" if up else "loss",
                    "score": min(1.0, abs(days) / 5),
                    "text": f"{label[0].upper() + label[1:]} {'jumped' if up else 'dropped'} {fmt_change(kind, v - p)} "
                            f"to {fmt(kind, v)}, {abs(days):.1f}× a normal day's move.",
                    "data": {"key": key, "now": v, "prior": p, "days": days}})

    # 4. Records: today against the stored history
    done = stored(rows)
    hist = [x for x in done if (x.get("date") or "") < (snap.get("date") or "")]
    for key, label, kind, low_is in RECORD_MEASURES:
        v = _num(today.get(key))
        if v is None:
            continue
        for direction in ("low", "high"):
            k, since = 0, None
            for row in hist:
                x = _num(row.get(key))
                if x is None:
                    continue
                if (x > v) if direction == "low" else (x < v):
                    k += 1
                    continue
                since = row.get("date")
                break
            if k >= MIN_RECORD:
                bad = (direction == "low") == (low_is == "loss")
                when = f"since {_fmt_date(since)}" if since else f"in {k} sessions"
                out.append({"id": f"record:{key}", "kind": "record", "tone": "loss" if bad else "gain",
                            "score": min(1.0, 0.3 + math.log10(k) / 4),
                            "text": f"{label} at {fmt(kind, v)}, the {'lowest' if direction == 'low' else 'highest'} {when}.",
                            "data": {"key": key, "now": v, "sessions": k, "since": since, "direction": direction}})
                break

    # 5. Signals the Event Ledger fired today (its own detectors), with what followed past firings
    hist = _history(snap, rows, today)
    out.extend(_signal_facts(snap, hist))
    out.extend(_zone_facts(hist))

    # 6. The regime: a phase change is news; a long phase is context
    date = snap.get("date") or ""
    own = next((x for x in rows if x.get("date") == date), {})
    before = [x for x in done if (x.get("date") or "") < date]
    # a live session carries no phase of its own yet: it is still the last close's
    phase_now = today.get("market_phase") or own.get("market_phase") or (before[0].get("market_phase") if before and snap.get("live") else None)
    prev_phase = next((x.get("market_phase") for x in before if x.get("market_phase")), None)
    if phase_now and prev_phase and phase_now != prev_phase:
        out.append({"id": "phase", "kind": "phase", "tone": "flat", "score": 0.8,
                    "text": f"The market phase changed today: from {prev_phase.lower()} to {phase_now.lower()}."})

    # 7. The shape of the day: a big reversal in net advancers
    out.extend(_shape_facts(snap))

    # 8. Streaks
    out.extend(_streak_facts(snap, rows, today))

    # 9. Where today's participation sits — said only for an EXTREME day (owner rule)
    part = next((f for f in out if f["id"] == "participation"), None)
    pct = ((part or {}).get("data") or {}).get("percentile")
    hist_sh = sorted(x for x in (share_up(r) for r in stored(rows)) if x is not None)
    median = hist_sh[len(hist_sh) // 2] if hist_sh else None
    # extreme = in the tail by rank AND far from a normal day (ties on a flat history are not "extreme")
    if pct is not None and median is not None and abs(part["data"]["share"] - median) >= 0.10             and (pct <= EXTREME_TAIL or pct >= 1 - EXTREME_TAIL):
        strong = pct >= 0.5
        share_txt = share_text(part['data']['share'])
        tail = round((1 - pct if strong else pct) * 100)
        n_hist = len([x for x in stored(rows) if share_up(x) is not None])
        out.append({"id": "rank", "kind": "rank", "tone": "gain" if strong else "loss",
                    "score": 0.75 if tail <= 5 else 0.6,
                    "text": f"With {share_txt} of stocks higher, today is among the {'strongest' if strong else 'weakest'} "
                            f"{max(tail, 1)}% of the last {n_hist} sessions for participation."})

    # 10. The regime as context (a chip and a clause, never a bullet of its own)
    days = 0
    for x in [{"market_phase": phase_now}] + before:
        if phase_now and x.get("market_phase") == phase_now:
            days += 1
        else:
            break
    if phase_now:
        out.append({"id": "regime", "kind": "context", "score": 0.0, "tone": "flat",
                    "data": {"phase": phase_now, "days": days},
                    "text": f"Market phase: {phase_now.lower()}, day {days}."})

    # 11. What to watch: a signal's own conditions, never a forecast
    out.extend(_watch_facts(snap, rows, today, phase_now, hist))

    return sorted(out, key=lambda f: -f["score"])


def _rally_days(seq: list) -> int:
    """Consecutive QQQ up sessions ending today (the collector's rally count); `seq` newest first."""
    k = 0
    for r in seq:
        p = _num(r.get("qqq_day_pct"))
        if p is not None and p > 0:
            k += 1
        else:
            break
    return k


def _history(snap: dict, rows: list, today: dict):
    """The stored sessions oldest first, ending with the brief's session, and the Event Ledger context over them
    (with the bottoming sequence, measured on the snapshot's S&P daily bars). None when there is no history."""
    try:
        from api.services import breadth_event_studies as bes
    except Exception:
        return None
    date = snap.get("date") or ""
    asc = [r for r in reversed(stored(rows)) if (r.get("date") or "") <= date]
    if not asc:
        return None
    if asc[-1].get("date") != date:
        cur = dict(today, date=date)
        # a live session has no stored S&P close yet: carry the last close forward by the index's move today
        spy = (snap.get("index") or {}).get("spy") or {}
        move = pct_move(spy.get("now"), spy.get("prior"))
        last = _num(asc[-1].get("sp500_close"))
        if _num(cur.get("sp500_close")) is None and move is not None and last is not None:
            cur["sp500_close"] = last * (1 + move / 100)
        asc = asc + [cur]
    # the NYSE (the Hindenburg Omen's universe): the stored sessions, plus today's live reading
    nyse = dict(snap["nyse"]) if isinstance(snap.get("nyse"), dict) else dict(bes.load_nyse_hl())
    ny = ((snap.get("today") or {}).get("nyse") or {})
    vals = {k: _num(ny.get(m)) for k, m in (("nh", "new_52w_highs"), ("nl", "new_52w_lows"),
                                           ("adv", "advancing"), ("dec", "declining"))}
    if date not in nyse and all(v is not None for v in vals.values()):
        nyse[date] = vals
    try:
        ctx = bes.build_context(asc, snap.get("ohlc") or None, nyse, qqq=snap.get("qqq_ohlc") or None)
    except Exception:
        return None
    return asc, ctx, len(asc) - 1


def _watch_facts(snap: dict, rows: list, today: dict, phase: Optional[str], hist) -> list:
    """What to watch, by where the bottoming sequence stands (owner 2026-12-02): nothing in an ordinary decline; in a
    capitulation zone, the climax day and the reversal; after a climax, the reversal; in a rally attempt, the
    follow-through day count. The collector's own "Rally Attempt" phase is the fallback when the S&P bars are missing."""
    out = []
    b = hist[1]["bottom"] if hist else None
    i = hist[2] if hist else None
    stage = b["stage"][i] if b else "none"
    if stage == "zone":
        out.append({"id": "watch:climax", "kind": "watch", "tone": "flat", "score": 0.6,
                    "text": "Look for a climax day (a 90% down-volume day with the VIX spiking), then an upside reversal. "
                            "A Follow-Through Day is not in play yet."})
    elif stage == "capitulation":
        out.append({"id": "watch:reversal", "kind": "watch", "tone": "flat", "score": 0.6,
                    "text": "Look for an upside reversal: the S&P undercutting the prior day's low, then closing above the "
                            "prior close, near the top of its range."})
    elif stage == "rally":
        k = b["rally_day"][i]
        asc = hist[0]
        start = i - k + 1
        ftds = [j for j in range(start, i + 1) if b["ftd"][j] is True]
        if ftds:
            n = len(ftds)
            last = ftds[-1]
            ago = "today" if last == i else f"{i - last} session{'s' if i - last != 1 else ''} ago"
            text = (f"Rally confirmed: {n} Follow-Through Day{'s' if n > 1 else ''} so far, the latest {ago}. Another one "
                    f"would stack the confirmation; the attempt still fails if the S&P undercuts the reversal day's low.")
            out.append({"id": "watch:ftd", "kind": "watch", "tone": "flat", "score": 0.6, "text": text,
                        "data": {"rally_day": k}})
            return out
        if k < FTD_RALLY:
            text = (f"Day {k} of a rally attempt. A Follow-Through Day can come from day {FTD_RALLY}: the S&P 500 or Nasdaq "
                    f"up {FTD_QQQ}% or more on higher volume than the day before. The attempt fails if the S&P undercuts "
                    f"the reversal day's low.")
        else:
            text = (f"Day {k} of a rally attempt: a Follow-Through Day is possible now, with the S&P 500 or Nasdaq up "
                    f"{FTD_QQQ}% or more on higher volume than the day before.")
        out.append({"id": "watch:ftd", "kind": "watch", "tone": "flat", "score": 0.6, "text": text,
                        "data": {"rally_day": k}})
    elif phase and phase.strip().lower() == "rally attempt":
        seq = [today] + [r for r in stored(rows) if (r.get("date") or "") < (snap.get("date") or "")]
        q = _num(today.get("qqq_day_pct"))
        rd = _rally_days(seq) if q is not None and q > 0 else 0
        if rd:
            out.append({"id": "watch:ftd", "kind": "watch", "tone": "flat", "score": 0.5,
                        "text": f"Day {rd} of a rally attempt. A Follow-Through Day needs the S&P 500 or Nasdaq up "
                                f"{FTD_QQQ}% or more on higher volume than the day before, on day {FTD_RALLY} or later."})
    return out


def _zone_facts(hist) -> list:
    """The capitulation zone as a fact: which of the six extremes are met (only when the zone is on)."""
    if not hist:
        return []
    b, i = hist[1]["bottom"], hist[2]
    if b["stage"][i] not in ("zone", "capitulation") or not b["zone"][i]:
        return []
    from api.services import breadth_bottoming as bot
    on = [bot.CHECK_LABELS[k] for k, v in b["checks"][i].items() if v]
    return [{"id": "zone", "kind": "zone", "tone": "loss", "score": 0.85,
             "text": f"Capitulation zone: {len(on)} of 6 extremes at once ({', '.join(on)}).",
             "data": {"met": len(on), "checks": b["checks"][i]}}]


# Thrusts read as good news, the two top warnings as bad news; the rest stay neutral.
SIGNAL_TONE = {"deemer": "gain", "lowryPair": "gain", "zweig": "gain", "ftd": "gain", "ftdStack": "gain",
               "hindenburg": "loss", "adDivergence": "loss", "capitulation": "loss"}
_RESEARCH_TEXT = ("deemer", "lowryPair", "hindenburg", "adDivergence")


def _research_text(key: str, asc: list, ctx: dict, i: int, bes) -> Optional[str]:
    """Plain-English lines for the research signals (owner 2026-12-03). A warning is called a warning, never a sell
    signal: the Hindenburg Omen gives many false alarms."""
    if key == "deemer":
        return (f"Deemer Breakaway Momentum fired today: over the last {bes.DEEMER_PERIOD} sessions advancing stocks "
                f"outnumbered declining ones by about 2 to 1, the kind of thrust that has tended to open new advances.")
    if key == "lowryPair":
        gap = bes.lowry_pair_gap(asc, i)
        when = f"{gap} session{'s' if gap != 1 else ''} after" if gap else "soon after"
        return (f"A 90% up-volume day came {when} a 90% down-volume day: the Lowry pattern of selling "
                f"exhaustion.")
    if key == "hindenburg":
        return ("Hindenburg Omen warning: a second split-market day on the NYSE in a few weeks, with many stocks at new "
                "highs and many at new lows under a rising S&P. It flags a fractured market and gives many false alarms; it is "
                "a warning, not a sell signal.")
    if key == "adDivergence":
        age = bes.ad_divergence_age(asc, ctx, i)
        return (f"The S&P closed at a 52-week high, but the advance-decline line is still below the high it set {age} "
                f"sessions ago: fewer stocks are carrying the index.")
    return None


def _signal_facts(snap: dict, hist) -> list:
    if not hist:
        return []
    from api.services import breadth_event_studies as bes
    asc, ctx, i = hist
    out = []
    for ev in bes.EVENTS:
        try:
            fired = ev["detect"](asc, ctx, i)
        except Exception:
            fired = None
        if fired is not True:
            continue
        # what the S&P did 5 sessions after its earlier firings in the loaded history
        # each separate firing once (the Event Ledger's cooldown), not every day of a cluster
        hits = []
        for j in range(0, i - 5):
            try:
                if ev["detect"](asc, ctx, j) is True:
                    hits.append(j)
            except Exception:
                pass
        rets = []
        for j in bes.dedupe(hits):
            a, b = _num(asc[j].get("sp500_close")), _num(asc[j + 5].get("sp500_close"))
            if a and b:
                rets.append(b / a - 1)
        after = ""
        if len(rets) >= 3:
            higher = sum(1 for x in rets if x > 0)
            after = f" After its past firings the S&P was higher 5 days later {higher} of {len(rets)} times."
        live = " It confirms at the close." if snap.get("live") else ""
        text = f"{ev['label']} fired today.{live}{after}"
        if ev["key"] == "ftdStack":
            # (owner 2026-12-03) say WHICH follow-through day this is, and over how many sessions
            k = bes.ftd_stack_count(ctx["bottom"]["ftd"], i) or 2
            first = next((j for j in range(max(0, i - bes.FTD_STACK_WINDOW), i) if ctx["bottom"]["ftd"][j] is True), None)
            span = f" in {i - first + 1} sessions" if first is not None else ""
            text = (f"The {ordinal(k)} Follow-Through Day{span}: the rally is confirming again, a stacked "
                    f"follow-through.{live}{after}")
        text = _research_text(ev["key"], asc, ctx, i, bes) or text
        if ev["key"] in _RESEARCH_TEXT:
            text = f"{text}{live}{after}"
        out.append({"id": f"signal:{ev['key']}", "kind": "signal", "tone": SIGNAL_TONE.get(ev["key"], "flat"),
                    "score": 0.95 if ev["key"] == "ftdStack" else 0.9,
                    "text": text, "data": {"key": ev["key"], "n": len(rets)}})
    # a stacked follow-through day says it all: no separate plain Follow-Through Day line
    if any(f["id"] == "signal:ftdStack" for f in out):
        out = [f for f in out if f["id"] != "signal:ftd"]
    return out


def _shape_facts(snap: dict) -> list:
    path = snap.get("path") or {}
    adv, dec = path.get("advancing") or [], path.get("declining") or []
    if len(adv) < 10 or len(dec) < 10:
        return []
    by_t = {t: v for t, v in dec}
    net = [(t, a - by_t[t]) for t, a in adv if t in by_t]
    if len(net) < 10:
        return []
    vals = [v for _, v in net]
    hi, lo, now = max(vals), min(vals), vals[-1]
    rng = hi - lo
    if rng <= 0:
        return []
    out = []
    if hi > 0 and now < hi - 0.6 * rng and vals.index(hi) < len(vals) - 1:
        out.append({"id": "shape", "kind": "shape", "tone": "loss", "score": min(1.0, 0.5 + (hi - now) / (abs(hi) + abs(now) + 1)),
                    "data": {"shape": "fade"},
                    "text": f"It faded: net advancers peaked at {fmt('net', hi)} and are now {fmt('net', now)}."})
    elif lo < 0 and now > lo + 0.6 * rng and vals.index(lo) < len(vals) - 1:
        out.append({"id": "shape", "kind": "shape", "tone": "gain", "score": min(1.0, 0.5 + (now - lo) / (abs(lo) + abs(now) + 1)),
                    "data": {"shape": "recover"},
                    "text": f"It recovered: net advancers bottomed at {fmt('net', lo)} and are now {fmt('net', now)}."})
    return out


def _streak_facts(snap: dict, rows: list, today: dict) -> list:
    done = stored(rows)
    seq = [today] + [r for r in done if (r.get("date") or "") < (snap.get("date") or "")]
    out = []

    def run(side_of):
        s0 = side_of(seq[0]) if seq else None
        if not s0:
            return None, 0
        k = 0
        for x in seq:
            if side_of(x) == s0:
                k += 1
            else:
                break
        return s0, k

    def sgn(v):
        return None if v is None else (1 if v > 0 else -1 if v < 0 else 0)

    side, k = run(lambda x: sgn(None if share_up(x) is None else share_up(x) - 0.5))
    if k >= MIN_STREAK:
        out.append({"id": "streak:adv", "kind": "streak", "tone": "gain" if side > 0 else "loss",
                    "score": min(0.7, 0.25 + k / 20),
                    "text": f"The {ordinal(k)} straight session with more {'advancers than decliners' if side > 0 else 'decliners than advancers'}."})
    return out


# ── the plain-words read (owner 2026-12-03: "focus a little less on stats and readings and more on just an overall
#    reading of how market breadth is for the day in plain words") ──────────────────────────────────────────────
# The chips carry the numbers; the story says what kind of day it was. An opener per verdict, then the day's most
# notable facts translated into what they MEAN; a measure's line keeps its one notable reading ("just 49% of stocks
# above their 200-day"), signals stay plain, never "x of y times" histories. At most MAX_PLAIN_NUMBERS numbers.
MAX_PLAIN = 3
MAX_PLAIN_WORDS = 80
MAX_PLAIN_NUMBERS = 3

# (owner 2026-12-03) "if it's intraday speak in present tense, not past tense; past is only for the end-of-day brief":
# every phrase is (after the close, while the session is live).
OPENERS = {
    "Washout": ("Selling swept through nearly the whole market today; almost nothing held up.",
                "Selling is sweeping through nearly the whole market; almost nothing is holding up."),
    "Breadth thrust": ("Buying lifted nearly the whole market today, the kind of broad surge that is rare.",
                       "Buying is lifting nearly the whole market, the kind of broad surge that is rare."),
    "Broad advance": ("Most stocks rose today, with the strength spread across the market.",
                      "Most stocks are higher, with the strength spread across the market."),
    "Broad decline": ("Most stocks fell today, with the weakness spread across the market.",
                      "Most stocks are lower, with the weakness spread across the market."),
    "Mixed breadth": ("Stocks were split today, with neither side in control.",
                      "Stocks are split, with neither side in control."),
    "Broad rally": ("A healthy rally: the index rose and most stocks went with it.",
                    "A healthy rally: the index is up and most stocks are going with it."),
    "Rally with average participation": ("The index rose, but only about half the market came along.",
                                         "The index is up, but only about half the market is coming along."),
    "Narrow rally": ("The index rose, but most stocks did not: a rally carried by a few names.",
                     "The index is up, but most stocks are not: a rally carried by a few names."),
    "Broad selloff": ("A broad selloff: the index fell and most stocks fell with it.",
                      "A broad selloff: the index is down and most stocks are falling with it."),
    "Selloff, mostly contained": ("The index fell, but the damage stayed contained and plenty of stocks held up.",
                                  "The index is down, but the damage is contained and plenty of stocks are holding up."),
    "Index down, most stocks up": ("The index slipped, yet most stocks rose: the selling was in the big names, not the market.",
                                   "The index is slipping, yet most stocks are up: the selling is in the big names, not the market."),
    "Quiet index, strong breadth": ("A quiet day for the index, but underneath it most stocks rose.",
                                    "A quiet day so far for the index, but underneath it most stocks are rising."),
    "Quiet index, weak breadth": ("A quiet day for the index, but underneath it most stocks slipped.",
                                  "A quiet day so far for the index, but underneath it most stocks are slipping."),
    "A mixed, quiet session": ("A quiet, mixed session with no real push either way.",
                               "A quiet, mixed session so far, with no real push either way."),
}

SIGNAL_PLAIN = {
    "ftd": ("A Follow-Through Day confirmed the rally attempt.",
            "This is shaping up as a Follow-Through Day, confirming the rally attempt."),
    "ftdStack": ("Another Follow-Through Day stacked on the last one, confirming the rally again.",
                 "Another Follow-Through Day is stacking on the last one, confirming the rally again."),
    "zweig": ("A Zweig Breadth Thrust fired, a rare burst of broad buying.",
              "A Zweig Breadth Thrust is firing, a rare burst of broad buying."),
    "deemer": ("Deemer's breakaway momentum fired: buyers have dominated for two weeks running.",
               "Deemer's breakaway momentum is firing: buyers have dominated for two weeks running."),
    "vol90up": ("Buying was one-sided, with nearly all of the day's volume going into rising stocks.",
                "Buying is one-sided, with nearly all of today's volume going into rising stocks."),
    "vol90dn": ("Selling was one-sided, with nearly all of the day's volume in falling stocks.",
                "Selling is one-sided, with nearly all of today's volume in falling stocks."),
    "mcclellanHot": ("Short-term breadth is stretched to overbought.", "Short-term breadth is stretched to overbought."),
    "mcclellanCold": ("Short-term breadth is deeply oversold.", "Short-term breadth is deeply oversold."),
    "hvcSurge": ("Heavy volume poured into many stocks at once.", "Heavy volume is pouring into many stocks at once."),
    "atrFroth": ("Many stocks are stretched far above their averages, a sign of froth.",
                 "Many stocks are stretched far above their averages, a sign of froth."),
    "lowWashout": ("New lows reached an extreme for the year.", "New lows are at an extreme for the year."),
    "highThrust": ("New highs reached an extreme for the year.", "New highs are at an extreme for the year."),
    "capitulation": ("It had the marks of a capitulation day: panic-level selling with fear spiking.",
                     "It has the marks of a capitulation day: panic-level selling with fear spiking."),
    "upsideReversal": ("The S&P reversed, undercutting yesterday's low and then closing higher, often an early sign the selling is tiring.",
                       "The S&P is reversing, undercutting yesterday's low and then pushing higher, often an early sign the selling is tiring."),
    "lowryPair": ("A day of overwhelming buying followed a day of overwhelming selling, a classic sign of selling exhaustion.",
                  "Overwhelming buying is following a day of overwhelming selling, a classic sign of selling exhaustion."),
    "hindenburg": ("A Hindenburg Omen warning fired: many stocks at new highs and many at new lows at once, a split market.",
                   "A Hindenburg Omen warning is firing: many stocks at new highs and many at new lows at once, a split market."),
    "adDivergence": ("The S&P made a new high without most stocks, so fewer names are carrying the index.",
                     "The S&P is at a new high without most stocks, so fewer names are carrying the index."),
}

# when signals tie, the one that says the most about the day reads first
SIGNAL_RANK = ["capitulation", "upsideReversal", "ftdStack", "ftd", "zweig", "deemer", "lowryPair", "hindenburg",
               "adDivergence", "vol90dn", "vol90up", "lowWashout", "highThrust", "mcclellanCold", "mcclellanHot",
               "hvcSurge", "atrFroth"]
_TREND = {"pct_above_200sma": "the long-term trend", "pct_above_50sma": "the intermediate trend",
          "pct_above_20sma": "the short-term trend", "pct_above_20ema": "the short-term trend",
          "pct_above_10sma": "the very short-term trend", "pct_above_100sma": "the longer-term trend",
          "breadth_score": "overall breadth health", "mcclellan_osc": "short-term breadth momentum"}
_AVG = {"pct_above_200sma": "200-day", "pct_above_50sma": "50-day", "pct_above_20sma": "20-day",
        "pct_above_20ema": "20-day", "pct_above_10sma": "10-day", "pct_above_100sma": "100-day"}
# the count measures a record can be about, as a plain noun (owner 2026-12-03: every breadth metric UCT tracks)
_COUNT_NOUN = {"new_20d_highs": "new 20-day highs", "new_20d_lows": "new 20-day lows",
               "stage2_count": "stocks in a Stage 2 uptrend", "up_4pct_today": "stocks up 4% or more",
               "down_4pct_today": "stocks down 4% or more", "up_20pct_5d": "stocks up 20% in five days",
               "down_20pct_5d": "stocks down 20% in five days"}


def _span(sessions) -> str:
    k = sessions or 0
    return "in a year" if k >= 240 else "in six months" if k >= 120 else "in three months" if k >= 60 else "in weeks"


def plain_line(f: dict, live: bool = False) -> Optional[str]:
    """A fact as plain meaning, without its numbers, in the present tense while the session is live and the past
    after the close; None for a fact the opener already says (or that has no plain form)."""
    t = 1 if live else 0
    d = f.get("data") or {}
    kind = f.get("kind")
    if kind == "signal":
        pair = SIGNAL_PLAIN.get(d.get("key"))
        return pair[t] if pair else None
    if kind == "zone":
        return "Several extremes line up at once, the kind of stretched conditions that tend to show up near short-term lows."
    if kind == "move":
        # (owner 2026-12-03) "more plain English, but you can include some notable stats": the measure's own reading
        key = d.get("key")
        term = _TREND.get(key)
        if not term:
            return None
        now = _num(d.get("now"))
        down = f.get("tone") == "loss"
        if key in _AVG and now is not None:
            v = fmt("pct", now)
            return ((f"The damage reached {term}: just {v} of stocks are above their {_AVG[key]} average, a far bigger drop than on a normal day.",
                     f"The damage is reaching {term}: just {v} of stocks are above their {_AVG[key]} average, a far bigger drop than on a normal day.")
                    if down else
                    (f"{term[0].upper() + term[1:]} improved sharply: {v} of stocks are now above their {_AVG[key]} average.",
                     f"{term[0].upper() + term[1:]} is improving sharply: {v} of stocks are now above their {_AVG[key]} average."))[t]
        if now is not None:
            v = fmt("osc" if key == "mcclellan_osc" else "score", now)
            verb = ("fell", "is falling") if down else ("rose", "is rising")
            return f"{term[0].upper() + term[1:]} {verb[t]} to {v}, far more than on a normal day."
        if down:
            return (f"The damage reached {term}, a far bigger drop than on a normal day.",
                    f"The damage is reaching {term}, a far bigger drop than on a normal day.")[t]
        cap = term[0].upper() + term[1:]
        return (f"{cap} improved sharply, far more than on a normal day.",
                f"{cap} is improving sharply, far more than on a normal day.")[t]
    if kind == "record":
        key, span, low = d.get("key"), _span(d.get("sessions")), d.get("direction") == "low"
        now = _num(d.get("now"))
        if key == "new_52w_lows":
            if low:
                return None
            n = f" to {fmt('count', now)}" if now is not None else ""
            return (f"New lows piled up{n}, the most {span}.", f"New lows are piling up{n}, the most {span}.")[t]
        if key == "new_52w_highs":
            if low:
                return None
            n = f" {fmt('count', now)}" if now is not None else ""
            return (f"New highs reached{n}, the most {span}.", f"New highs are at{n}, the most {span}.")[t]
        if key in _AVG:
            v = fmt("pct", now) if now is not None else None
            if low:
                return (f"Only {v} of stocks sit above their {_AVG[key]} average, the fewest {span}." if v
                        else f"Fewer stocks sit above their {_AVG[key]} average than at any time {span}.")
            return (f"{v} of stocks sit above their {_AVG[key]} average, the most {span}." if v
                    else f"More stocks sit above their {_AVG[key]} average than at any time {span}.")
        if key == "breadth_score":
            v = f" at {fmt('score', now)}" if now is not None else ""
            return f"Overall breadth health is{v}, its {'weakest' if low else 'strongest'} {span}."
        if key in _COUNT_NOUN and now is not None:
            noun = _COUNT_NOUN[key]
            most = "fewest" if low else "most"
            return (f"{noun[0].upper() + noun[1:]} came to {fmt('count', now)}, the {most} {span}.",
                    f"{noun[0].upper() + noun[1:]} stand at {fmt('count', now)}, the {most} {span}.")[t]
        return None
    if kind == "universes":
        name = UNIVERSE_LABEL.get(d.get("weak"), d.get("weak"))
        if not name:
            return None
        if d.get("strong_day"):
            return (f"The strength was thinner in {name}.", f"The strength is thinner in {name}.")[t]
        cap = name[0].upper() + name[1:]
        return (f"{cap} held up better.", f"{cap} is holding up better.")[t]
    if kind == "shape":
        if d.get("shape") == "fade":
            return ("Breadth faded as the day went on.", "Breadth is fading as the day goes on.")[t]
        if d.get("shape") == "recover":
            return ("Breadth recovered from its early lows.", "Breadth is recovering from its early lows.")[t]
        return None
    if kind == "rank":
        broad = f.get("tone") == "gain"
        return (f"Participation was among the {'broadest' if broad else 'weakest'} of recent months.",
                f"Participation is among the {'broadest' if broad else 'weakest'} of recent months.")[t]
    if kind in ("phase", "streak"):
        return f.get("text")
    return None                       # divergence: the verdict's opener already says it


# ── context for any day (owner 2026-12-03: "put a little more info in the brief even if it's a quiet day") ─────────
# When the notable facts leave room, the brief adds where the trend stands and how the big movers lean — true on any
# day, so a quiet session still reads as a picture of the market, not one line.
def _band(v: float) -> str:
    return "weak" if v < 30 else "soft" if v < 50 else "healthy" if v < 70 else "strong"


def context_lines(snap: dict, live: bool) -> list:
    t = 1 if live else 0
    r = readings(snap)
    today = r["today"]
    date = snap.get("date") or ""
    before = [x for x in stored(snap.get("rows") or []) if (x.get("date") or "") < date]
    out = []
    v = _num(today.get("pct_above_50sma"))
    wk = _num(before[4].get("pct_above_50sma")) if len(before) >= 5 else None
    if v is not None:
        band = _band(v)
        if wk is not None and abs(v - wk) >= 3:
            way = "up from" if v > wk else "down from"
            out.append(("pct_above_50sma", f"The intermediate trend is {band}: {fmt('pct', v)} of stocks are above "
                                           f"their 50-day average, {way} {fmt('pct', wk)} a week ago."))
        else:
            out.append(("pct_above_50sma", f"The intermediate trend is {band} and steady, with {fmt('pct', v)} of "
                                           f"stocks above their 50-day average."))
    up, dn = _num(today.get("up_4pct_today")), _num(today.get("down_4pct_today"))
    if up is not None and dn is not None and up + dn > 0:
        counts = f": {fmt('count', up)} stocks up 4% or more against {fmt('count', dn)} down 4%."
        if max(up, dn) < 2 * max(1.0, min(up, dn)):
            out.append(("up_4pct_today", ("Big movers were evenly split", "Big movers are evenly split")[t] + counts))
        else:
            side = "up" if up > dn else "down"
            out.append(("up_4pct_today", (f"Big movers leaned {side}", f"Big movers lean {side}")[t] + counts))
    return out    # [(the measure, the line)]: a measure a notable fact already covered is skipped


def _stat_count(text: str) -> int:
    """The readings in a sentence; a name's number ("200-day", "52-week", "S&P 500") is not one."""
    import re
    bare = re.sub(r"\d+-(day|week)|S&P 500|Nasdaq 100|(up|down) (4|20)%", "", text)
    return len(re.findall(r"\d[\d,.]*", bare))


def plain_story(title: str, fs: list, lead_line: str, live: bool = False, extra: Optional[list] = None) -> str:
    """The opener for the verdict, then up to MAX_PLAIN of the day's notable facts in plain words — one per kind of
    fact and per measure, the longest-term damage first, never past MAX_PLAIN_WORDS."""
    pair = OPENERS.get(title)
    if not pair:
        return lead_line
    opener = pair[1 if live else 0]
    out, words, seen = [opener], _words(opener), set()
    # signals and the capitulation zone read first; among moves and records, the longest-term measure wins
    order = {"signal": 0, "zone": 1, "record": 2, "move": 3}
    cands = [f for f in fs if f.get("score", 0) >= BULLET_FLOOR and f.get("kind") not in ("context", "watch")]
    cands.sort(key=lambda f: (-round(f["score"], 1), order.get(f["kind"], 4),
                              SIGNAL_RANK.index(f["data"]["key"]) if f["kind"] == "signal" and (f.get("data") or {}).get("key") in SIGNAL_RANK else 99))
    for f in cands:
        if len(out) > MAX_PLAIN:
            break
        line = plain_line(f, live)
        if not line or line in out:
            continue
        group = f["kind"] if f["kind"] in ("move", "record", "zone", "shape") else f["id"]
        key = (f.get("data") or {}).get("key")
        if group in seen or (key and key in seen):
            continue
        if words + _words(line) > MAX_PLAIN_WORDS:
            continue
        if _stat_count(" ".join(out + [line])) > MAX_PLAIN_NUMBERS:
            continue
        out.append(line)
        words += _words(line)
        seen.update({group, key} - {None})
    # room left (a quiet day, or few notable facts): the trend and the big movers, within the same caps
    for key, line in extra or []:
        if len(out) > MAX_PLAIN:
            break
        if key in seen:                    # a notable fact already said it
            continue
        if words + _words(line) > MAX_PLAIN_WORDS or _stat_count(" ".join(out + [line])) > MAX_PLAIN_NUMBERS + 1:
            continue
        out.append(line)
        words += _words(line)
    return " ".join(out)


# ── the brief ────────────────────────────────────────────────────────────────────────────────────────

def _words(s: str) -> int:
    return len(s.split())


# ── the chips (owner 2026-12-03: "a little criteria … that decides, based on the brief and how today looks") ──
#   Nothing is shown every day (owner 2026-12-03). A chip earns its place:
#   * Stocks up     participation in the tail (the rank fact), breadth against the index (divergence), or under
#                   SHARE_NOTABLE / over 1 - SHARE_NOTABLE of stocks up.
#   * S&P 500       a move of INDEX_NOTABLE% or more.
#   * Nasdaq 100    a move of INDEX_NOTABLE% or more that is not the S&P's story again (MAX_INDEX_GAP points apart,
#                   or the S&P quiet).
#   * the facts'    a signal that fired, the VIX in a capitulation zone, a measure at a record or with an outsized
#     numbers       move, the rally-attempt day — scored as the fact is.
#   The top MAX_CHIPS by score; with nothing notable, Stocks up alone.
MAX_CHIPS = 4
MAX_INDEX_GAP = 1.0
INDEX_NOTABLE = 1.0
SHARE_NOTABLE = 0.25
CHIP_LABEL = {
    "pct_above_20ema": "Above 20-day EMA", "pct_above_20sma": "Above 20-day", "pct_above_50sma": "Above 50-day",
    "pct_above_200sma": "Above 200-day", "breadth_score": "Health", "mcclellan_osc": "McClellan",
    "new_52w_lows": "New lows", "new_52w_highs": "New highs",
    "pct_above_10sma": "Above 10-day", "pct_above_100sma": "Above 100-day",
    "new_20d_highs": "20-day highs", "new_20d_lows": "20-day lows", "stage2_count": "Stage 2",
    "up_4pct_today": "Up 4%+", "down_4pct_today": "Down 4%+", "up_20pct_5d": "Up 20% in 5d",
    "down_20pct_5d": "Down 20% in 5d",
}
CHIP_KIND = {k: kind for k, _l, kind in MOVE_MEASURES} | {k: kind for k, _l, kind, _t in RECORD_MEASURES}
SIGNAL_CHIP = {
    "ftd": "Follow-Through Day", "ftdStack": "Stacked FTD", "zweig": "Zweig thrust", "deemer": "Deemer thrust",
    "lowryPair": "Lowry 90% pair", "vol90up": "90% up day", "vol90dn": "90% down day",
    "capitulation": "Capitulation Day", "upsideReversal": "Upside reversal", "hindenburg": "Hindenburg Omen",
    "adDivergence": "A/D divergence", "mcclellanCold": "McClellan oversold", "mcclellanHot": "McClellan overbought",
    "lowWashout": "New-low washout", "highThrust": "New-high thrust", "hvcSurge": "HVC surge",
    "atrFroth": "ATR froth",
}


def _tone(v: float) -> str:
    return "gain" if v > 0 else "loss" if v < 0 else "flat"


def _story_chip(f: dict, today: dict) -> Optional[dict]:
    """The chip a fact earns, or None. Its value is the fact's own number, never a new one."""
    data = f.get("data") or {}
    if f["kind"] == "signal":
        key = data.get("key")
        return {"id": f["id"], "label": SIGNAL_CHIP.get(key, key), "tone": f["tone"],
                "value": "Warning" if f["tone"] == "loss" and key in ("hindenburg", "adDivergence") else "Today"}
    if f["kind"] == "zone":
        vix = _num(today.get("vix"))
        if (data.get("checks") or {}).get("vix") and vix is not None:
            return {"id": "vix", "label": "VIX", "value": f"{vix:.1f}", "tone": "loss"}
        return {"id": "zone", "label": "Extremes", "value": f"{data.get('met')} of 6", "tone": "loss"}
    if f["kind"] in ("move", "record"):
        key = data.get("key")
        v = _num(data.get("now")) if data.get("now") is not None else _num(today.get(key))
        if key not in CHIP_LABEL or v is None:
            return None
        return {"id": key, "label": CHIP_LABEL[key], "value": fmt(CHIP_KIND.get(key, "pct"), v), "tone": f["tone"]}
    if f["kind"] == "watch" and data.get("rally_day"):
        # (owner 2026-12-03) a label and a number, like every other chip ("Rally attempt · Day 5" read oddly)
        return {"id": "rally", "label": "Rally day", "value": str(data["rally_day"]), "tone": "flat"}
    return None


def pick_chips(fs: list, idx: dict, share: Optional[float], today: dict) -> list:
    """(owner 2026-12-03) only the day's most notable numbers: "We don't need to show the S&P every day. If it's
    making a notable move, sure." Every candidate earns a notability score; the top MAX_CHIPS show, in that order.
    A day with nothing notable shows Stocks up alone, so the verdict always has its number."""
    cands = []                                    # (score, chip)
    by_id = {f["id"]: f for f in fs}
    if share is not None:
        why = [by_id[k]["score"] for k in ("rank", "divergence") if k in by_id]
        if not why and (share <= SHARE_NOTABLE or share >= 1 - SHARE_NOTABLE):
            why = [0.5]
        if why:
            cands.append((max(why), _share_chip(share)))
    spy, qqq = idx.get("spy"), idx.get("qqq")
    if spy is not None and abs(spy) >= INDEX_NOTABLE:
        cands.append((_index_score(spy), {"id": "spy", "label": "S&P 500", "value": signed_pct(spy), "tone": _tone(spy)}))
    if qqq is not None and abs(qqq) >= INDEX_NOTABLE and (spy is None or abs(spy) < INDEX_NOTABLE
                                                          or abs(spy - qqq) >= MAX_INDEX_GAP):
        cands.append((_index_score(qqq), {"id": "qqq", "label": "Nasdaq 100", "value": signed_pct(qqq), "tone": _tone(qqq)}))
    for f in fs:
        if f["kind"] != "watch" and f["score"] < BULLET_FLOOR:
            continue
        c = _story_chip(f, today)
        if c:
            cands.append((f["score"], c))
    chips, seen = [], set()
    for _score, c in sorted(cands, key=lambda x: -x[0]):
        if c["id"] in seen:
            continue
        seen.add(c["id"])
        chips.append(c)
        if len(chips) >= MAX_CHIPS:
            break
    if not chips and share is not None:
        chips.append(_share_chip(share))
    # (owner 2026-12-02) no Phase chip: the regime is its own module
    return chips


def _index_score(move: float) -> float:
    """1% → 0.3, 2% → 0.6, 3% or more → 0.9–0.95: an ordinary up or down day loses to the day's breadth facts; a 3%+
    day is the story and keeps its chip."""
    return min(0.95, 0.3 * abs(move))


def _share_chip(share: float) -> dict:
    return {"id": "share", "label": "Stocks up", "value": share_text(share), "tone": "gain" if share >= 0.5 else "loss"}


def compose(snap: dict) -> dict:
    """The template brief: a verdict headline and up to 3 bullets, never more than MAX_WORDS."""
    fs = facts(snap)
    by_id = {f["id"]: f for f in fs}
    idx = (by_id.get("index") or {}).get("data") or {}
    part = (by_id.get("participation") or {}).get("data") or {}
    ref = idx.get("spy") if idx.get("spy") is not None else idx.get("qqq")
    share = part.get("share")
    title, tone = verdict(ref, share)

    bits = []
    if idx.get("spy") is not None:
        bits.append(f"the S&P is {signed_pct(idx['spy'])}")
    if idx.get("qqq") is not None:
        bits.append(f"the Nasdaq 100 {signed_pct(idx['qqq'])}")
    lead = ""
    if share is not None:
        adv, dec = part.get("advancing"), part.get("declining")
        counts = f" ({fmt('count', adv)} up, {fmt('count', dec)} down)" if adv is not None and dec is not None else ""
        lead = f"{share_text(share)} of stocks are higher{counts}"
    sentence = ", ".join(bits)
    headline = f"{title}. " + (f"{sentence[0].upper() + sentence[1:]}; {lead}." if sentence and lead
                                else f"{(sentence or lead)[0].upper() + (sentence or lead)[1:]}." if (sentence or lead) else "")

    bullets = []
    words = _words(headline)
    for f in fs:
        if f["kind"] in ("context", "watch") or f["score"] < BULLET_FLOOR or not f.get("text"):
            continue
        if len(bullets) >= MAX_BULLETS:
            break
        # one fact per measure: a record and a big move on the same measure say the same thing twice
        key = (f.get("data") or {}).get("key")
        if key and any((b.get("data") or {}).get("key") == key for b in bullets):
            continue
        n = _words(f["text"])
        if words + n > MAX_WORDS:
            continue
        bullets.append(f)
        words += n

    chips = pick_chips(fs, idx, share, readings(snap)["today"])
    watch = next((f for f in fs if f["kind"] == "watch"), None)
    # (owner 2026-12-03) the chips carry the index and participation numbers, so the story opens with what is notable;
    # only a quiet day (no bullets) keeps the numbers sentence, so the card is never empty
    lead_line = headline.strip()[len(title) + 2:]
    # (owner 2026-12-03) the story is a plain-words read; the stat lines stay as the facts (and the writer's input)
    story = plain_story(title, fs, lead_line, live=bool(snap.get("live")), extra=context_lines(snap, bool(snap.get("live"))))
    return {
        "date": snap.get("date"), "as_of": snap.get("as_of"), "live": bool(snap.get("live")),
        "source": "template", "verdict": title, "tone": tone, "headline": headline.strip(),
        "story": story, "watch": watch["text"] if watch else None, "chips": chips,
        "bullets": [{"id": b["id"], "text": b["text"], "tone": b["tone"]} for b in bullets],
        "words": words, "facts": [{k: v for k, v in f.items() if k != "text"} | {"text": f.get("text")} for f in fs],
    }
