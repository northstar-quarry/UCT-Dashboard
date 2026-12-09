"""Chart IQ v6 plan: "the chart's levels" (roadmap item 2, owner ruling D1 12/08). Deterministic, run AFTER compose.

It reads the composed payload (its bars and its final marks) and detects nothing new. It answers four questions with
numbers: where is the trigger, where is the setup wrong, how far is the stop, how much room is there to the first
resistance. It also gives the size at the member's own account risk %. Long side only.

  trigger     the EARLIEST live one (owner ruling 12/08: get in on the team's earlier call, with the tighter stop and the
              better reward to risk, rather than wait for the textbook pivot). A pivot that already fired (the close in
              its buy zone; the trigger day is the breakout day) stands as it is. Otherwise each live candidate below is
              gathered and the lowest price over the close wins; a tie goes to this order:
                pivot          the current bull base's live (forming / retest) pivot within TRIGGER_REACH over the close;
                day high       the as-of bar's high (a move over it tomorrow), in a chart that is not in a downtrend and
                               closed over its 20 EMA: the most common stated trigger;
                setup          a pattern setup marker (Inside day, UnR, Pullback 10 EMA, ...) on the last SETUP_RECENT
                               sessions whose trigger price the close has not taken out yet;
                trigger level  sr.trigger_level (the prior-day / mother-bar high just over the close);
                candle         candle_now's confirm price on a bull now-candle;
                avwap          r19 B3: "AVWAP reclaim", a drawn anchored VWAP (v6/ref.py) within RECLAIM_ATR over the
                               close that price closed on or over within RECLAIM_LOOK sessions (an undercut of the
                               line); its fail price is the low since it lost the line.
              A pivot over the earlier trigger is then the room line ("to the pivot"): the breakout is the add.
              r16 N11: a day-high call with a pivot / setup / trigger level within SAME_CALL_ATR over it gives way to
              that structural call (the day high moves daily; the source flipped on 27 of 60 day-to-day transitions).
              r15 H3: the earliest call is picked among VALID calls only. The plan respects the cycle (cycle_now):
              no long trigger at all while the phase is an extension or a bear phase (BLOCK_PHASES: Exhaustion /
              Reversal extension, Bear crossback, Wedge drop, Down phase, Stretched down) or the close is more than
              EXT_EMA_ATR (2) ATR over the 10 EMA ("no trigger" with the cycle's reason); and when the cycle line
              names "next buy is a pullback to X", buying over today's high is chasing, so the trigger IS that
              pullback (source "pullback", a level under the close, state "waiting"; its tight stop is the 20 EMA
              under it, else the next structural low).
              A downtrend chart gets no pivot or trigger-level long (v5's rule). Nothing live: status "no trigger",
              never an invented one.
  fails below the close that ends the setup: the setup's own `invalid`, the candle's cancel price, the base's
              max(low, pivot x (1 - FAIL_CUT)); else the structure stop.
  stops       tight      the trigger-day low (the team default): the breakout day's low once a pivot fired, else the
                         setup bar's / the as-of bar's low (the bar before the trigger day). Its distance in % and in
                         ATR; over_atr when it is more than TIGHT_FLAG_ATR ATR (then the entry is the problem).
              structure  the 20 EMA when it sits under the tight stop (the team trails and stops on it); else the
                         handle / flag / base low of the current bull base, else the highest drawn S/R support that
                         sr.tag_structural named (hold / reclaim / breakout / base floor / gap low / HVE), else the 20
                         EMA under the trigger; only within STRUCT_REACH under the trigger, else "no structural support
                         within ~15%".
  room        the first drawn resistance (S/R near edge, or the pivot when it is not the trigger) more than ROOM_MIN_ATR
              over the trigger: % / ATR / multiple of the tight stop distance. None: "no marked resistance overhead".
              r15 H13: a room smaller than the tight-stop risk carries room.warn and room_note ROOM_SHORT.
  size        the UCT formula: Account Risk % = Position Size % x Stop Distance %, so Position % = Risk % / Stop %.
              Risk RISK_PCT by default (the member sets their own, at most MAX_RISK_PCT), the position capped at
              MAX_POSITION_PCT of the account.
  anatomy     the current base's facts for the "now" chip (roadmap item 13): name, base count (late stage at 3+), weeks,
              depth vs the advance into it, VCP contractions, volume dry-up. Numbers only; the client writes the words.

No odds, no win rates, no forecasts, no targets: arithmetic on the chart's own levels. `contract.validate_plan` guards
the words. Every price is rounded the way the marks are (common.rp).
"""
from __future__ import annotations

import re
from typing import Optional

from . import common as C

RISK_PCT = 1.0               # % of the account risked per trade (member default; stored on the member's device)
MAX_RISK_PCT = 2.0           # UCT: never more than 2% of the account on one trade
MAX_POSITION_PCT = 25.0      # % of the account in one name (v5 plan.py; UCT regime table GREEN + A+ is 20-25%)
TIGHT_FLAG_ATR = 1.0         # a tight stop wider than this (x ATR) is flagged: the entry is the problem
STRUCT_REACH = 0.15          # a structure stop more than 15% under the trigger is no stop: "no structural support"
TRIGGER_REACH = 0.15         # a pivot more than 15% over the close is not tomorrow's trigger (compose C9's reach)
EMA_STOP = 20                # the structure stop's moving average (the 20 EMA)
BUY_ZONE = 0.05              # pattern.BUY_ZONE: a pivot fired and the close within 5% over it is still "in the zone"
FAIL_CUT = 0.08              # pattern.FAIL_CUT: a close 8% under the pivot (or under the base low) fails the base
SETUP_RECENT = 3             # a setup marker on the last 3 sessions is live
ROOM_MIN_ATR = 0.1           # resistance closer than this over the trigger is the trigger's own level
ADR_BARS = 20                # ADR%: mean (high / low - 1) of the last 20 sessions (the community's ADR)
ADVANCE_LOOK = 126           # anatomy: the advance into a base is measured from the lowest low of the 6 months before it
DRYUP_BARS = 10              # anatomy: volume of the last 10 sessions vs the 50-day average
LATE_STAGE = 3               # anatomy: a 3rd base or later is late stage
STRUCT_KINDS = ("holding", "reclaimed", "breakout", "base-floor", "gap-low", "hve")
FLAG_NAMES = ("Flag", "PEG flag", "High tight flag", "Pennant", "Bull flag")
LIVE_PIVOT = ("forming", "retest")
TWT_ADDON = True             # r19 B1: 3 weeks tight's high is a trigger candidate (the add-on point)
AVWAP_RECLAIM = True         # r19 B3: a drawn AVWAP just over the close that price lost lately is a trigger candidate
RECLAIM_LOOK = 10            # ... "lately": a close on or over the line within this many sessions (an undercut of the
                             # line, not a stock living under it)
RECLAIM_ATR = 1.5            # ... and the line within this many ATR over the close
RECLAIM_YIELD_ATR = 1.0      # ... a structural call (pivot, setup, trigger level) within this over the reclaim is the call:
                             # the AVWAP moves every session, the structure does not (and its fail price is the base's;
                             # r19 B3 gate: the reclaim taking a setup marker's call cost the Focus view a setup object)
EDUCATION = "Education only, not advice."
NO_TRIGGER = "no trigger"
BLOCK_PHASES = ("Exhaustion extension", "Reversal extension", "Bear crossback", "Wedge drop", "Down phase",
                "Stretched down", "Chop")   # r15 H3 (+ Chop, r16 N10): the cycle's own "no longs" / "no edge" phases
BLOCK_WORDS = ("too wide", "no longs", "no new longs", "no edge", "do not chase")   # r16 N10: the cycle line's verdicts
ROOM_SHORT = "the room to the first resistance is smaller than the tight-stop risk"  # r15 H13
SAME_CALL_ATR = 0.25         # r16 N11: a structural call this close over the day high is the same call (and the stable one)
EXT_EMA_ATR = 2.0            # r15 H3: a close this far (x ATR) over the 10 EMA gets no long trigger
PULLBACK_RX = re.compile(r"next buy is a pullback to (\d+(?:\.\d+)?)")
NO_STRUCTURE = "no structural support within ~15%"
NO_ROOM = "no marked resistance overhead"
NO_STOP = "no valid stop: the nearest low is within noise of the trigger and no structural low sits under it"
STOP_FLOOR_PCT = 0.0025      # r15 H4: a stop closer than max(0.25%, 0.2 ATR) to the trigger is noise, not a stop
STOP_FLOOR_ATR = 0.2
SWING_LOOK = 40              # r15 H4: the structural lows searched (sessions back) for a stop under a noise stop


# ------------------------------------------------------------------------------------------------------------ helpers

def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and abs(x) != float("inf")


def atr_of(bars: list) -> float:
    """The engine's Wilder ATR (v5 series.wilder_atr) at the last bar."""
    return C.wilder_atr(bars)[-1] if bars else 0.0


def adr_pct(bars: list, n: int = ADR_BARS) -> Optional[float]:
    xs = [b["h"] / b["l"] - 1 for b in bars[-n:] if b.get("l")]
    return round(100 * sum(xs) / len(xs), 2) if xs else None


def _marks(payload: dict, area: str) -> list:
    """The area's marks at the default sensitivity level (v6.13: the sens 4-5 extras never move the plan)."""
    out = []
    for m in (payload.get("areas") or {}).get(area) or []:
        if not isinstance(m, dict):
            continue
        sv = m.get("sens")
        if isinstance(sv, int) and not isinstance(sv, bool) and sv > C.SENS_DEFAULT:
            continue
        out.append(m)
    return out


def _current_shape(payload: dict) -> Optional[dict]:
    shapes = [m for m in _marks(payload, "pattern") if m.get("type") in ("box", "bowl", "w")
              and (m.get("detail") or {}).get("current", True)]
    return max(shapes, key=lambda m: m.get("priority", 0)) if shapes else None


def _pivot(payload: dict) -> Optional[dict]:
    return next((m for m in _marks(payload, "pattern") if m.get("type") == "pivot"
                 and (m.get("detail") or {}).get("role", "bull") != "bear"), None)


def _lo_hi(m: dict) -> tuple:
    if m.get("lo") is not None and m.get("hi") is not None:
        return float(m["lo"]), float(m["hi"])
    p = float(m["price"])
    return p, p


def _stop(kind: str, price: float, why: str, trigger: float, atr: float, risk_pct: float, mark_id=None) -> dict:
    dist = max(0.0, trigger - price)
    pct = 100 * dist / trigger if trigger else 0.0
    pos = min(MAX_POSITION_PCT, 100 * risk_pct / pct) if pct > 0 else MAX_POSITION_PCT
    out = {"kind": kind, "price": C.rp(price), "why": why, "pct": round(pct, 2),
           "atr": round(dist / atr, 2) if atr else None, "over_atr": bool(atr and dist > TIGHT_FLAG_ATR * atr),
           "position_pct": round(pos, 1), "capped": bool(pct <= 0 or 100 * risk_pct / pct >= MAX_POSITION_PCT)}
    if mark_id:
        out["mark_id"] = mark_id
    return out


def position_pct(risk_pct: float, stop_pct: float, max_position: float = MAX_POSITION_PCT) -> float:
    """The UCT formula: Account Risk % = Position Size % x Stop Distance % (risk capped at MAX_RISK_PCT)."""
    r = max(0.0, min(MAX_RISK_PCT, float(risk_pct)))
    return min(max_position, 100 * r / stop_pct) if stop_pct > 0 else max_position


# ------------------------------------------------------------------------------------------------------------ trigger

def find_trigger(payload: dict, bars: list, atr: float, downtrend: bool) -> Optional[dict]:
    """The earliest live long trigger (owner ruling 12/08: the team's earlier call over the textbook pivot, for the
    tighter stop and the better reward to risk) with its trigger-day low and its own fail price.

    A pivot that already fired (the close in its buy zone) is the trigger as it stands. Otherwise every live candidate
    is gathered and the LOWEST price over the close wins; a tie goes to the module docstring order (the pivot first,
    since it carries its own fail price). A pivot the earlier call sits under is then the room line ("to the pivot")."""
    k = len(bars) - 1
    close = bars[-1]["c"]
    idx = {b["t"]: i for i, b in enumerate(bars)}
    shape, piv = _current_shape(payload), _pivot(payload)
    sd = (shape or {}).get("detail") or {}
    cands: list = []
    # 1. the pivot: fired (in its buy zone) is final; live (forming / retest) within TRIGGER_REACH is a candidate
    if piv is not None and not downtrend and shape is not None and shape.get("role") != "bear":
        p = float(piv["price"])
        state = (piv.get("detail") or {}).get("state") or sd.get("state")
        fail = max(float(sd["low"]), p * (1 - FAIL_CUT)) if _num(sd.get("low")) else p * (1 - FAIL_CUT)
        name = sd.get("name") or "base"
        bk = sd.get("breakout_d")
        if state == "buy zone" and p <= close <= p * (1 + BUY_ZONE) and bk in idx:
            return {"price": p, "source": "pivot", "label": "%s pivot" % name, "state": "fired",
                    "d": bk, "low": bars[idx[bk]]["l"], "low_why": "the breakout day's low", "fail": fail,
                    "fail_why": "the base fails on a close under it", "mark_id": piv["id"]}
        if state in LIVE_PIVOT and close < p <= close * (1 + TRIGGER_REACH):
            cands.append({"price": p, "source": "pivot", "label": "%s pivot" % name, "state": "waiting",
                          "d": bars[-1]["t"], "low": bars[-1]["l"], "low_why": "the low of the bar before the trigger day",
                          "fail": fail, "fail_why": "the base fails on a close under it", "mark_id": piv["id"]})
    # 2. the day high: a move over the as-of bar's high, over the 20 EMA, not in a downtrend
    e20 = C.ema([b["c"] for b in bars], EMA_STOP)[-1]
    if not downtrend and close >= e20 and bars[-1]["h"] >= close:
        cands.append({"price": float(bars[-1]["h"]), "source": "day high", "label": "Day high", "state": "waiting",
                      "d": bars[-1]["t"], "low": bars[-1]["l"], "low_why": "the day's low", "fail": None,
                      "fail_why": None, "mark_id": None})
    # 3. a recent setup marker whose trigger price is still over the close (newest first on a tie)
    first = bars[max(0, k - SETUP_RECENT + 1)]["t"]
    setups = sorted([m for m in _marks(payload, "pattern") if m.get("type") == "marker" and m.get("role") == "bull"
                     and _num((m.get("detail") or {}).get("trigger")) and (m.get("d0") or "") >= first],
                    key=lambda m: m.get("d0") or "", reverse=True)
    for m in setups:
        d = m["detail"]
        t = float(d["trigger"])
        if close < t <= close * (1 + TRIGGER_REACH) and m.get("d0") in idx:
            low = bars[idx[m["d0"]]]["l"]
            cands.append({"price": t, "source": "setup", "label": "%s high" % m["label"], "state": "waiting",
                          "d": m["d0"], "low": low, "low_why": "the %s day's low" % m["label"],
                          "fail": float(d["invalid"]) if _num(d.get("invalid")) else low,
                          "fail_why": "the setup ends on a close under it", "mark_id": m["id"]})
    # 4. sr.trigger_level
    if not downtrend:
        for m in _marks(payload, "sr"):
            d = m.get("detail") or {}
            if d.get("trigger") and _num(m.get("price")) and close < m["price"] <= close * (1 + TRIGGER_REACH):
                kind = str(d["trigger"])
                cands.append({"price": float(m["price"]), "source": "trigger level", "label": kind[0].upper() + kind[1:],
                              "state": "waiting", "d": bars[-1]["t"], "low": bars[-1]["l"],
                              "low_why": "the low of the bar before the trigger day", "fail": None, "fail_why": None,
                              "mark_id": m["id"]})
    # 5. the now candle's confirm price
    cn = payload.get("candle_now") or {}
    conf, cancel = cn.get("confirm"), cn.get("cancel")
    cm = next((m for m in _marks(payload, "candle") if m.get("id") == cn.get("id")), None)
    if _num(conf) and cm is not None and cm.get("role") == "bull" and close < conf <= close * (1 + TRIGGER_REACH) \
            and cm.get("d0") in idx:
        low = bars[idx[cm["d0"]]]["l"]
        cands.append({"price": float(conf), "source": "candle", "label": "%s confirm" % cm["label"],
                      "state": "waiting", "d": cm["d0"], "low": low, "low_why": "the %s day's low" % cm["label"],
                      "fail": float(cancel) if _num(cancel) else None,
                      "fail_why": "the candle read is cancelled on a close under it" if _num(cancel) else None,
                      "mark_id": cm["id"]})
    # 6. r19 B1 item 6: 3 weeks tight drawn at the default level: a move over the tight weeks' high is the add-on
    # point (IBD); it joins the same earliest-valid-call rule as a setup (its fail price is the tight weeks' low)
    for m in _marks(payload, "pattern"):
        d = m.get("detail") or {}
        if not TWT_ADDON or d.get("kind") != "3wt" or not _num(d.get("top")) or downtrend:
            continue
        if close < d["top"] <= close * (1 + TRIGGER_REACH):
            cands.append({"price": float(d["top"]), "source": "setup", "label": "3 weeks tight high", "state": "waiting",
                          "d": bars[-1]["t"], "low": bars[-1]["l"], "low_why": "the low of the bar before the trigger day",
                          "fail": float(d["low"]) if _num(d.get("low")) else None,
                          "fail_why": "the tight weeks end on a close under their low", "mark_id": m["id"]})
    # 7. r19 B3 item 4: AVWAP reclaim. A drawn AVWAP (the ref area's, default level) just over the close that price
    # closed on or over within RECLAIM_LOOK sessions: a move back over it is the call; it fails under the undercut's low
    if AVWAP_RECLAIM and not downtrend:
        for m in _marks(payload, "ref"):
            d = m.get("detail") or {}
            if d.get("kind") != "avwap" or not _num(d.get("now")):
                continue
            v = float(d["now"])
            if not (close < v <= min(close + RECLAIM_ATR * atr, close * (1 + TRIGGER_REACH))):
                continue
            line = {q.get("d"): q.get("p") for q in m.get("pts") or [] if isinstance(q, dict)}
            over = [i for i in range(max(0, k - RECLAIM_LOOK), k) if _num(line.get(bars[i]["t"]))
                    and bars[i]["c"] >= line[bars[i]["t"]]]
            if not over:
                continue
            low = min(b["l"] for b in bars[over[-1] + 1:k + 1])
            # a reclaim straight into a drawn resistance closer than its own risk is no call (the room check below
            # would only warn about it): the next resistance must sit at least the trigger-day risk over the line
            risk = v - bars[-1]["l"]
            over_line = [p for mm in _marks(payload, "sr") if mm.get("role") == "resistance"
                         for p in (_lo_hi(mm)[0],) if p > v + ROOM_MIN_ATR * atr]
            if over_line and min(over_line) - v < risk:
                continue
            cands.append({"price": v, "source": "avwap", "label": "AVWAP reclaim", "state": "waiting",
                          "d": bars[-1]["t"], "low": bars[-1]["l"], "low_why": "the low of the bar before the trigger day",
                          "fail": low, "fail_why": "the reclaim fails on a close under the undercut's low",
                          "mark_id": m["id"]})
    # r15 H6: a candidate whose own fail price the close is already under has failed: it is not a live call
    cands = [c for c in cands if not (_num(c.get("fail")) and close < c["fail"])]
    if not cands:
        return None
    best = min(enumerate(cands), key=lambda ic: (ic[1]["price"], ic[0]))[1]
    if best["source"] == "avwap":
        near = [c for c in cands if c["source"] in ("pivot", "setup", "trigger level")
                and c["price"] - best["price"] <= RECLAIM_YIELD_ATR * atr]
        if near:
            best = min(near, key=lambda c: c["price"])
    if best["source"] == "day high":
        # r16 N11: the day high moves every session and the earliest-call rule flipped the source daily (pivot -> day
        # high -> pivot); a structural call within SAME_CALL_ATR over it is the same call, and it is the stable one
        near = [c for c in cands if c["source"] in ("pivot", "setup", "trigger level", "avwap")
                and c["price"] - best["price"] <= SAME_CALL_ATR * atr]
        if near:
            best = min(near, key=lambda c: c["price"])
    return best


# ---------------------------------------------------------------------------------------------------------- structure

def find_structure(payload: dict, trigger: float, tight: float, close: float, e20: Optional[float] = None) -> Optional[dict]:
    """The structure stop (module docstring): the 20 EMA under the tight stop; else the base's handle / flag / base low;
    else the highest support sr.tag_structural named. Within STRUCT_REACH under the trigger, and always UNDER the tight
    stop (r13 fix 12: a live chart drew its structure stop over its tight stop; a structural level at or over the
    tight stop is not a stop, the next one under it is, and with none the plan shows the tight stop alone)."""
    floor = trigger * (1 - STRUCT_REACH)
    ref = min(trigger, close)
    if e20 is not None and floor <= e20 < tight:
        return {"price": e20, "why": "the 20 EMA", "mark_id": None}
    shape = _current_shape(payload)
    if shape is not None and shape.get("role") != "bear":
        d = shape.get("detail") or {}
        h = d.get("handle") or {}
        name = d.get("name") or ""
        for p, why in ((h.get("low"), "the handle low"),
                       (d.get("low"), "the flag low" if name in FLAG_NAMES else "the base low")):
            if _num(p) and floor <= p < min(ref, tight):
                return {"price": float(p), "why": why, "mark_id": shape["id"]}
    sup = []
    for m in _marks(payload, "sr"):
        if m.get("role") != "support" or (m.get("price") is None and m.get("lo") is None):
            continue
        lo, hi = _lo_hi(m)
        if hi >= ref:
            continue
        sup.append((hi, lo, m))
    sup.sort(key=lambda x: -x[0])
    for hi, lo, m in sup:
        kind = (m.get("detail") or {}).get("structural")
        if kind not in STRUCT_KINDS or lo < floor:
            continue
        if lo >= tight:
            continue                       # its low is not under the tight stop: the next support down
        return {"price": lo, "why": "under the %s support %s" % (kind.replace("-", " "), C.px(hi)), "mark_id": m["id"]}
    return None


def find_room(payload: dict, trigger: float, atr: float, trigger_id: Optional[str]) -> Optional[dict]:
    """The first drawn resistance over the trigger (by its near edge), or the pivot when it is not the trigger."""
    best = None
    cands = [m for m in _marks(payload, "sr") if m.get("role") == "resistance"]
    piv = _pivot(payload)
    if piv is not None:
        cands.append(piv)
    for m in cands:
        if m.get("id") == trigger_id or (m.get("price") is None and m.get("lo") is None):
            continue
        lo, _ = _lo_hi(m)
        if lo > trigger + ROOM_MIN_ATR * atr and (best is None or lo < best[0]):
            best = (lo, m)
    if best is None:
        return None
    p, m = best
    word = "the pivot" if m.get("type") == "pivot" else "resistance"
    return {"price": p, "why": "%s %s" % (word, C.px(p)), "mark_id": m["id"]}


# ------------------------------------------------------------------------------------------------------------ anatomy

def anatomy(payload: dict, bars: list) -> Optional[dict]:
    """The current base's facts (numbers only) for the now chip; None without a current bull base."""
    shape = _current_shape(payload)
    if shape is None or shape.get("role") == "bear":
        return None
    d = shape.get("detail") or {}
    idx = {b["t"]: i for i, b in enumerate(bars)}
    out = {"name": d.get("name") or shape.get("label"), "base_count": d.get("base_count"),
           "late_stage": bool(isinstance(d.get("base_count"), int) and d["base_count"] >= LATE_STAGE),
           "weeks": d.get("weeks"), "depth_pct": d.get("depth_pct"), "contractions": d.get("contractions") or None,
           "state": d.get("state"), "advance_pct": None, "depth_vs_advance": None, "dryup": None}
    s = idx.get(d.get("start"))
    if s is not None and s > 0:
        top = max(b["h"] for b in bars[s:s + 5])
        lo = min(b["l"] for b in bars[max(0, s - ADVANCE_LOOK):s])
        if lo > 0 and top > lo:
            out["advance_pct"] = round(100 * (top / lo - 1), 1)
            if _num(out["depth_pct"]) and out["advance_pct"] > 0:
                out["depth_vs_advance"] = round(out["depth_pct"] / out["advance_pct"], 2)
    vols = [float(b.get("v") or 0) for b in bars]
    if len(vols) >= 60:
        base = [v for v in vols[-60:-DRYUP_BARS] if v > 0]
        last = [v for v in vols[-DRYUP_BARS:] if v > 0]
        if base and last:
            out["dryup"] = round((sum(last) / len(last)) / (sum(base) / len(base)), 2)
    return out


# ---------------------------------------------------------------------------------------------------- withheld (r15)

def withheld(payload: dict, bars: list, atr: float, close: float) -> Optional[str]:
    """Why the chart gets NO long trigger at all (r15 hardening), else None. Checked before any candidate is gathered:
    a trigger that the rest of the payload contradicts is worse than none.
      H1  a data notice (an unadjusted split, missing sessions, a +300% day in the window): the bars are not one series.
      H6  a downtrend (no long of any source: a setup or candle call slipped through before), a current bearish pattern
          that broke down, a current bull pattern that failed (a close under max(low, pivot - 8%) after its breakout).
      H5  a pinned tape (common.pinned: a pending deal), H12 an extreme one (ADR over 15% or a close under $3)."""
    if payload.get("notice"):
        return "data check: the price history has a break"
    h, lo, c = [b["h"] for b in bars], [b["l"] for b in bars], [b["c"] for b in bars]
    pin = C.pinned(h, lo)
    if pin is not None:
        return "pinned: %d sessions with ADR %s%% in a %s%% range, no setups" % (C.PIN_BARS, pin["adr"], pin["range"])
    ext = C.extreme(h, lo, c)
    if ext is not None:
        return "high volatility (%s): levels only" % ext["why"]
    if (payload.get("trend_state") or {}).get("tone") == "down":
        return "downtrend: no long base trigger"
    shape = _current_shape(payload)
    if shape is not None:
        sd = shape.get("detail") or {}
        name = sd.get("name") or "pattern"
        state = sd.get("state")
        piv = sd.get("pivot")
        if shape.get("role") == "bear" and state in ("broke down", "retest") and _num(piv):
            return "the %s broke down under %s" % (name, C.px(piv))
        if shape.get("role") != "bear" and state == "failed" and _num(piv):
            fail = max(float(sd["low"]), piv * (1 - FAIL_CUT)) if _num(sd.get("low")) else piv * (1 - FAIL_CUT)
            when = (" on %s" % C.md(sd["fail_d"])) if isinstance(sd.get("fail_d"), str) else ""
            return "the %s failed: closed under %s%s" % (name, C.px(fail), when)
    cn = payload.get("cycle_now") or {}
    ph = cn.get("phase")
    line = str(cn.get("line") or "").strip()
    if ph in BLOCK_PHASES or any(w in line for w in BLOCK_WORDS):
        return "%s: %s" % (ph, line) if (ph and line) else (ph or line)
    if atr > 0 and len(bars) >= 10:
        e10 = C.ema([b["c"] for b in bars], 10)[-1]
        st = (close - e10) / atr
        if st > EXT_EMA_ATR:
            return "extended %.1f ATR over the 10 EMA %s: the next entry is a pullback to it" % (st, C.px(e10))
    return None


def stop_floor(trigger: float, atr: float) -> float:
    """r15 H4: the least distance a stop needs from its trigger: max(0.25%, 0.2 ATR)."""
    return max(STOP_FLOOR_PCT * trigger, STOP_FLOOR_ATR * (atr or 0.0))


def swing_low_under(bars: list, under: float, floor: float) -> Optional[tuple]:
    """(price, date) of the most recent swing low (a low strictly under the two bars each side) at or under `under` and not
    under `floor`, in the last SWING_LOOK sessions; None without one. The bar two sessions back is the newest that
    can be a confirmed swing."""
    k = len(bars) - 1
    for j in range(k - 2, max(1, k - SWING_LOOK) - 1, -1):
        lo = bars[j]["l"]
        if j < 2 or not (floor <= lo <= under):
            continue
        nb = [bars[i]["l"] for i in range(j - 2, j + 3) if i != j]
        if lo < min(nb):                     # strictly under its neighbours: a flat run of equal lows is no swing
            return float(lo), bars[j]["t"]
    return None


def pullback_trigger(payload: dict, bars: list, atr: float) -> Optional[dict]:
    """r15 H3: the cycle's "next buy is a pullback to X" as the trigger (module docstring), else None."""
    cn = payload.get("cycle_now") or {}
    m = PULLBACK_RX.search(str(cn.get("line") or ""))
    close = float(bars[-1]["c"])
    if not m:
        return None
    x = float(m.group(1))
    if not (0 < x < close):
        return None
    e20 = C.ema([b["c"] for b in bars], EMA_STOP)[-1]
    low, why = (e20, "the 20 EMA") if e20 < x else (x - 0.5 * atr, "half an ATR under the pullback level")
    return {"price": x, "source": "pullback", "label": "Pullback to the 10 EMA", "state": "waiting",
            "d": bars[-1]["t"], "low": low, "low_why": why, "fail": None, "fail_why": None, "mark_id": None}


# -------------------------------------------------------------------------------------------------------------- build

def build(payload: dict, risk_pct: float = RISK_PCT) -> Optional[dict]:
    """The plan for one composed payload (None when it has no bars). Pure: payload in, dict out."""
    bars = payload.get("bars") or []
    if len(bars) < C.MIN_BARS:
        return None
    risk_pct = max(0.0, min(MAX_RISK_PCT, float(risk_pct)))
    close = float(bars[-1]["c"])
    atr = atr_of(bars)
    downtrend = (payload.get("trend_state") or {}).get("tone") == "down"
    out = {"side": "long", "status": NO_TRIGGER, "note": NO_TRIGGER, "trigger": None, "fails_below": None,
           "stops": [], "structure_note": None, "stop_note": None, "room": None, "room_note": None, "risk_pct": risk_pct,
           "max_risk_pct": MAX_RISK_PCT, "max_position_pct": MAX_POSITION_PCT, "close": C.rp(close),
           "atr": C.rp(atr) if atr > 0 else None, "atr_pct": round(100 * atr / close, 2) if close else None,
           "adr_pct": adr_pct(bars), "anatomy": anatomy(payload, bars), "education": EDUCATION}
    why = withheld(payload, bars, atr, close)
    if why:
        out["note"] = "no trigger (%s)" % why
        return out
    t = pullback_trigger(payload, bars, atr) or find_trigger(payload, bars, atr, downtrend)
    if t is None:
        if downtrend:
            out["note"] = "no trigger (downtrend: no long base trigger)"
        return out
    p = t["price"]
    out["status"], out["note"] = "trigger", None
    out["trigger"] = {"price": C.rp(p), "source": t["source"], "label": t["label"], "state": t["state"], "d": t["d"],
                      "dist_pct": round(100 * (p / close - 1), 2) if close else None,
                      "dist_atr": round((p - close) / atr, 2) if atr else None, "mark_id": t["mark_id"]}
    tight = min(float(t["low"]), p)
    tight_why = t["low_why"]
    e20 = C.ema([b["c"] for b in bars], EMA_STOP)[-1]
    floor = stop_floor(p, atr)
    if p - tight < floor:
        # r15 H4: a stop within noise of the trigger is no stop (it sized to the cap on a 0.06% stop): the next
        # structural low under it, else no valid stop and no size
        alt = swing_low_under(bars, p - floor, p * (1 - STRUCT_REACH))
        if alt is not None:
            tight, tight_why = alt[0], "the swing low %s (the trigger day's low sits within noise of it)" % C.md(alt[1])
        else:
            st0 = find_structure(payload, p, p - floor, close, e20)
            if st0 is not None:
                tight, tight_why = st0["price"], st0["why"]
            else:
                out["stop_note"] = NO_STOP
                tight = None
    st = None
    if tight is not None:
        out["stops"].append(_stop("tight", tight, tight_why, p, atr, risk_pct))
        st = find_structure(payload, p, tight, close, e20)
    if st is not None:
        out["stops"].append(_stop("structure", st["price"], st["why"], p, atr, risk_pct, st["mark_id"]))
    elif tight is not None:
        out["structure_note"] = NO_STRUCTURE
    if _num(t.get("fail")) and t["fail"] < p:
        out["fails_below"] = {"price": C.rp(t["fail"]), "why": t["fail_why"]}
    elif st is not None:
        out["fails_below"] = {"price": C.rp(st["price"]), "why": "the structure stop"}
    fb = (out["fails_below"] or {}).get("price")
    if _num(fb) and close < fb:
        # r15 H6: the setup already failed (the close is under the price that ends it): no live trigger
        return dict(out, status=NO_TRIGGER, trigger=None, stops=[], fails_below=None, structure_note=None, stop_note=None,
                    note="no trigger (setup failed: the close %s is under %s)" % (C.px(close), C.px(fb)))
    room = find_room(payload, p, atr, t["mark_id"])
    if room is None:
        out["room_note"] = NO_ROOM
    else:
        dist = room["price"] - p
        risk = (p - tight) if tight is not None else 0.0
        out["room"] = {"price": C.rp(room["price"]), "why": room["why"], "pct": round(100 * dist / p, 2),
                       "atr": round(dist / atr, 2) if atr else None,
                       "vs_stop": round(dist / risk, 2) if risk > 0 else None, "mark_id": room["mark_id"]}
        if out["room"]["vs_stop"] is not None and out["room"]["vs_stop"] < 1:
            out["room"]["warn"] = True              # r15 H13: say it, never leave a sub-1 room unremarked
            out["room_note"] = ROOM_SHORT
    return out
