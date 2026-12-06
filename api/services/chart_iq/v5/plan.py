"""The trade plan: what a trader would write on the chart before taking it. Built from the read, never from new detection.

  entry    a long setup that fired TODAY (entry at the close, its own stop: TSLA 2024-11-05's UnR, not the far pivot), else
           the first live trigger, in this order: the current base's pivot (forming / retest), the flat top, an inside day's
           high, a recent-hold UnR level. None when there is no trigger (then there is no plan).
  stop     the trigger's own stop when it has one (inside day low; under the UnR level by 0.5 ATR); for a pivot or flat top the
           lowest low of the last 10 sessions (the right side / handle), never more than MAX_STOP under the entry (the
           O'Neil / Minervini 7-8% rule): a wider right side is capped and flagged.
  target   the nearest resistance at least 1R over the entry; else the measured move (base depth added to the pivot); else
           TARGET_R x the risk. Each says where it came from.
  size     the UCT formula: account risk % = position size % x stop distance %, so position = risk / stop, capped at
           MAX_POSITION. Risk RISK_PCT of the account by default (UCT: max 2%, prefer under 1%).
  weekly   the weekly trend from the same daily bars: close over a rising 10-week line, and the 10-week over the 30-week
           (agrees), or not (against): a daily setup against the weekly trend is a lower-odds trade.
In a downtrend there is no long plan (the read already says no longs), except an UnR / inside day trigger the read kept.
"""
from __future__ import annotations

MAX_STOP = 0.08
MAX_POSITION = 25.0          # % of the account (UCT regime table: GREEN + A+ is 20-25%)
RISK_PCT = 1.0               # % of the account risked per trade
TARGET_R = 3.0


def weekly(S):
    """Weekly closes from the daily bars (one per ISO week, the week's last close), then the 10/30-week trend."""
    import datetime as dt
    wk, closes = None, []
    for k in range(S.n):
        y, w, _ = dt.date.fromisoformat(S.t(k)).isocalendar()
        if (y, w) != wk:
            closes.append(S.c[k])
            wk = (y, w)
        else:
            closes[-1] = S.c[k]
    if len(closes) < 31:
        return {"state": "unknown", "why": "fewer than 31 weeks of bars", "weeks": len(closes)}
    s10 = sum(closes[-10:]) / 10
    s10p = sum(closes[-11:-1]) / 10
    s30 = sum(closes[-30:]) / 30
    c = closes[-1]
    if c > s10 and s10 > s10p and s10 > s30:
        return {"state": "agrees", "why": "weekly close %.2f over a rising 10-week (%.2f), 10-week over the 30-week (%.2f)" % (c, s10, s30)}
    if c < s10 and s10 < s30:
        return {"state": "against", "why": "weekly close %.2f under the 10-week (%.2f), 10-week under the 30-week (%.2f)" % (c, s10, s30)}
    return {"state": "mixed", "why": "weekly close %.2f, 10-week %.2f (%s), 30-week %.2f" % (c, s10, "rising" if s10 > s10p else "falling", s30)}


NOT_AN_ENTRY = ("Gap up · faded", "Tight closes", "Reversal extension")


def build(S, cur, watch, levels, downtrend, risk_pct=RISK_PCT, max_position=MAX_POSITION, today=()):
    k = S.n - 1
    a = S.atr[k]
    wk = weekly(S)
    trig = None
    x = next((x for x in today if x.k == k and x.name not in NOT_AN_ENTRY and x.stop and x.stop < S.c[k]), None)
    if x:
        trig = {"kind": x.name, "price": S.c[k], "stop": x.stop, "text": "%s today: in at the close" % x.name}
    for kind in ("pivot", "flat top", "inside day", "UnR"):
        w = next((x for x in watch if x["kind"] == kind), None)
        if trig is None and w and not (downtrend and kind in ("pivot", "flat top")):
            trig = w
            break
    if trig is None:
        return {"entry": None, "why": "no live trigger" + (" (downtrend: no base or flat-top long)" if downtrend else ""), "weekly": wk}
    entry = trig["price"]
    flags = []
    if trig.get("stop"):
        stop, stop_why = trig["stop"], "the %s's low" % trig["kind"]
    elif trig["kind"] == "UnR":
        stop, stop_why = entry - 0.5 * a, "0.5 ATR under the %.2f hold" % entry
    else:
        stop, stop_why = min(S.l[k - 9:k + 1]), "the low of the last 10 sessions"
    if stop >= entry:
        stop, stop_why = entry - a, "1 ATR under the entry (the right side is over it)"
    if (entry - stop) / entry > MAX_STOP:
        stop, stop_why = entry * (1 - MAX_STOP), "capped at %.0f%% under the entry" % (100 * MAX_STOP)
        flags.append("the right side is wider than %.0f%%: the stop is capped, not structural" % (100 * MAX_STOP))
    risk = entry - stop
    res = sorted((lv.price for lv in levels if lv.role == "resistance" and lv.price >= entry + risk), key=float)
    if res:
        target, target_why = res[0], "the nearest resistance at least 1R up"
    elif cur is not None and trig["kind"] == "pivot":
        target, target_why = cur.pivot + (cur.pivot - cur.low), "the measured move (the base's depth over the pivot)"
    else:
        near = [lv.price for lv in levels if lv.role == "resistance" and entry < lv.price < entry + risk]
        target, target_why = entry + TARGET_R * risk, ("%.0fR (resistance at %.2f is under 1R: expect a stall there)" % (TARGET_R, min(near))
                                                       if near else "%.0fR (no resistance overhead)" % TARGET_R)
    stop_pct = 100 * risk / entry
    pos = min(max_position, risk_pct / (stop_pct / 100)) if stop_pct > 0 else 0.0
    if pos >= max_position:
        flags.append("position capped at %.0f%% of the account (the stop is tight)" % max_position)
    if risk > 0 and (target - entry) / risk < 2:
        flags.append("under 2 to 1: resistance is close overhead")
    if wk["state"] == "against":
        flags.append("against the weekly trend")
    return {"entry": round(entry, 4), "trigger": trig["kind"], "stop": round(stop, 4), "stop_why": stop_why,
            "stop_pct": round(stop_pct, 2), "target": round(target, 4), "target_why": target_why,
            "rr": round((target - entry) / risk, 2) if risk > 0 else None,
            "risk_pct": risk_pct, "position_pct": round(pos, 1), "weekly": wk, "flags": flags,
            "why": "%s at %.2f" % (trig["text"], entry)}
