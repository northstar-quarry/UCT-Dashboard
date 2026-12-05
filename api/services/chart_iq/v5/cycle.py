"""The cycle of price action (Oliver Kell), on the 10/20 EMAs, as a state machine. Events are emitted on the bar they become
true and never revised; the CURRENT state is the latest event unless the tape since then says otherwise.

  Reversal extension   in a downtrend, a new 20-session low stretched >= EXT ATR under the 10 EMA, closing in the bar's upper half
  Wedge pop            after >= 5 sessions under the 10 EMA (or with the 10 under the 20), a close back over both EMAs on a strong bar
  EMA crossback        10 EMA over the 20, price had pulled away (>= 1 ATR over the 10) and comes back to tag the 10/20 and holds
                       the 20 at the close
  Base n' break        a tight pause over the 20 EMA (10-session range <= 3.5 ATR) and a close over its high
  Exhaustion extension after >= 15 sessions over the 20 EMA, the close stretches >= EXT_HI ATR over the 10 EMA
  Wedge drop           after an uptrend (10 over 20 for 5+ sessions), a close under both EMAs
  Downtrend (no long)  10 under 20 and the close under the 50-day: no long setups, whatever else fires
EXT (1.5 ATR, QuantVue's definition) and EXT_HI are knobs; the defaults are the design doc's.
"""
from __future__ import annotations

from dataclasses import dataclass

EXT = 1.5
EXT_HI = 2.5
STALE = 25

STATES = ["Reversal extension", "Wedge pop", "EMA crossback", "Base n' break", "Exhaustion extension", "Wedge drop",
          "Downtrend (no long)", "Unclear"]
BEAR = {"Wedge drop", "Downtrend (no long)", "Exhaustion extension"}


@dataclass(frozen=True)
class Event:
    k: int
    state: str
    why: str


def _upper_half(S, k):
    r = S.h[k] - S.l[k]
    return r > 0 and (S.c[k] - S.l[k]) / r >= 0.5


def events(S, start=60, ext=EXT, ext_hi=EXT_HI):
    out = []
    last = {}
    pulled_away = False
    down_run = up_run = above20_run = 0
    for k in range(max(1, start), S.n):
        e10, e20, a = S.e10[k], S.e20[k], S.atr[k]
        c, l, h = S.c[k], S.l[k], S.h[k]
        s50 = S.s50[k]
        up_run = up_run + 1 if e10 > e20 else 0
        down_run = down_run + 1 if (c < e10 or e10 < e20) else 0
        above20_run = above20_run + 1 if c > e20 else 0

        def emit(state, why, gap=5):
            if k - last.get(state, -999) >= gap:
                out.append(Event(k, state, why))
                last[state] = k

        if e10 < e20 and s50 and c < s50 and S.c[k - 1] >= (S.s50[k - 1] or 0):
            emit("Downtrend (no long)", "10 EMA under the 20 and the close lost the 50-day", 10)
        if e10 < e20 and l <= e10 - ext * a and _upper_half(S, k) and l <= min(S.l[max(0, k - 20):k]):
            why = "stretched %.1f ATR under the 10 EMA and closed in the upper half" % ((e10 - l) / a)
            if out and out[-1].state == "Reversal extension" and k - out[-1].k < 5 and l < S.l[out[-1].k]:
                out[-1] = Event(k, "Reversal extension", why)          # a lower stretch replaces the earlier one
                last["Reversal extension"] = k
            else:
                emit("Reversal extension", why)
        prev_down = down_run == 0 and k >= 6 and all(S.c[j] < S.e10[j] or S.e10[j] < S.e20[j] for j in range(k - 5, k))
        if c > e10 and c > e20 and prev_down and _upper_half(S, k) and (h - l) >= 0.8 * a:
            emit("Wedge pop", "first strong close back over the 10 and 20 EMA after %d sessions under" % 5)
        if e10 < e20:
            pulled_away = False
        elif c - e10 >= a:
            pulled_away = True
        if e10 > e20 and pulled_away and l <= max(e10, e20) + 0.25 * a and c >= e20:
            emit("EMA crossback", "pulled back to the 10/20 EMA (%.2f) and held the 20 at the close" % e20)
            pulled_away = False
        if k >= 11 and c > e20:
            hi10, lo10 = max(S.h[k - 10:k]), min(S.l[k - 10:k])
            if hi10 - lo10 <= 3.5 * a and c > hi10 and min(S.c[k - 10:k]) > S.e20[k - 1] * 0.98:
                emit("Base n' break", "closed over a tight 10-session range (%.2f-%.2f)" % (lo10, hi10), 10)
        if above20_run >= 15 and c - e10 >= ext_hi * a:
            emit("Exhaustion extension", "%.1f ATR over the 10 EMA after %d sessions over the 20" % ((c - e10) / a, above20_run))
        if up_run == 0 and k >= 6 and all(S.e10[j] > S.e20[j] for j in range(k - 5, k)) and c < e10 and c < e20:
            emit("Wedge drop", "closed under the 10 and 20 EMA after an uptrend")
    return out


def current(S, evs):
    """(state, why, since_k). The latest event, overridden by the tape when that event is stale or contradicted."""
    k = S.n - 1
    e10, e20, c, s50 = S.e10[k], S.e20[k], S.c[k], S.s50[k]
    down = e10 < e20 and s50 is not None and c < s50
    if down:
        ev = next((e for e in reversed(evs) if e.state in ("Reversal extension",) and k - e.k <= 5), None)
        if ev:
            return ev.state, ev.why, ev.k
        return "Downtrend (no long)", "10 EMA under the 20 and the close under the 50-day", k
    if not evs:
        return "Unclear", "no cycle event yet", k
    ev = evs[-1]
    if k - ev.k <= STALE:
        return ev.state, ev.why, ev.k
    if c > e20 and e10 > e20:
        return "EMA crossback", "riding over the 10/20 EMA (last event %s, %d sessions ago)" % (ev.state, k - ev.k), ev.k
    return "Unclear", "between the EMAs with no recent event", k
