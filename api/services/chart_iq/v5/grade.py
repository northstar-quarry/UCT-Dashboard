"""The setup-quality grade for the current base: a table of named factors, each shown with its value and whether it passes.
read.py shows the count of passed factors, not a letter: on 2018-2021 random charts (lab dump_features.py, volatility-adjusted
+3 ATR / -1.5 ATR after the breakout) the letter did not order outcomes (A 1.06, B 1.24, C 1.12, D 1.07 win/loss), so a letter
would claim a ranking the data does not support. letter() is kept for the older consumers of this module.

Factors (IBD/MarketSurge conventions):
  trend           close over a rising 50-day, 50-day over the 200-day
  prior advance   >= 30% into the left side (20% minimum to be a base at all)
  depth           inside the type's normal range (flat <= 15%, cup/double bottom 12-33%, flag <= 15%, high tight flag <= 25%)
  length          at least the type's minimum (flat 5 weeks, cup/double bottom 6-7 weeks, flag 2 weeks)
  tight right     the last 10 closes of the base within 1.5 ATR of each other (the right side is quiet)
  volume dry-up   average volume of the base's last 10 sessions under 85% of the 50-day average
  closing range   the base's last 10 sessions closed in the upper half of their ranges on average
  RS line         the relative-strength line (close / SPY) within 5% of its 52-week high (only when a benchmark is given)
  stage           stage 1 or 2 (late-stage bases fail more often)
  breakout volume >= 1.4x average on the breakout day (only once it has broken out)
  no faults       none of structure.py's faults (wide and loose, V-shape, wedging handle, undercut 200-day)
"""
from __future__ import annotations

NORMS = {  # type: (max depth, min sessions)
    "Flat base": (0.15, 25), "Cup with handle": (0.33, 35), "Cup": (0.33, 35), "Double bottom": (0.33, 35),
    "VCP": (0.30, 20), "Flag at highs": (0.15, 8), "High tight flag": (0.25, 10), "Consolidation": (0.25, 20),
    "Ascending base": (0.20, 45),
}


def _f(name, ok, value):
    return {"name": name, "ok": bool(ok), "value": value}


def factors(S, b, bench=None):
    """bench: {date: benchmark close} (SPY), optional."""
    k = S.n - 1
    out = []
    s50, s50p, s200 = S.s50[k], S.s50[max(0, k - 10)], S.s200[k]
    out.append(_f("trend", s50 and s200 and s50p and S.c[k] > s50 >= s50p and s50 > s200,
                  "close %.2f, 50-day %s, 200-day %s" % (S.c[k], "%.2f" % s50 if s50 else "-", "%.2f" % s200 if s200 else "-")))
    out.append(_f("prior advance", b.advance >= 0.30 or b.factors.get("young"), "%.0f%%" % (100 * b.advance)))
    mx, mn = NORMS.get(b.type, (0.35, 15))
    out.append(_f("depth", b.depth <= mx, "%.0f%% (normal <= %.0f%%)" % (100 * b.depth, 100 * mx)))
    out.append(_f("length", b.length >= mn, "%d sessions (min %d)" % (b.length, mn)))
    tail = range(max(b.k0, b.kend - 9), b.kend + 1)
    cs = [S.c[j] for j in tail]
    a = S.atr[b.kend]
    out.append(_f("tight right side", max(cs) - min(cs) <= 1.5 * a,
                  "last %d closes span %.2f (%.1f ATR)" % (len(cs), max(cs) - min(cs), (max(cs) - min(cs)) / a)))
    av = S.av50[b.kend]
    if av:
        dry = sum(S.v[j] for j in tail) / len(cs) / av
        out.append(_f("volume dry-up", dry < 0.85, "%.0f%% of average" % (100 * dry)))
    cr = sum((S.c[j] - S.l[j]) / (S.h[j] - S.l[j]) for j in tail if S.h[j] > S.l[j]) / max(1, len(cs))
    out.append(_f("closing range", cr >= 0.5, "%.0f%% of the range" % (100 * cr)))
    if bench:
        rs = [S.c[j] / bench[S.t(j)] for j in range(S.n) if bench.get(S.t(j))]
        if len(rs) >= 60:
            hi = max(rs[-252:])
            out.append(_f("RS line", rs[-1] >= 0.95 * hi, "%.0f%% of its 52-week high" % (100 * rs[-1] / hi)))
    if b.stage:
        st = int("".join(ch for ch in b.stage if ch.isdigit()) or 0)
        out.append(_f("stage", st <= 2, "stage %s" % b.stage))
    if b.breakout_k is not None and b.breakout_vol is not None:
        out.append(_f("breakout volume", b.breakout_vol >= 1.4, "%.1fx average" % b.breakout_vol))
    out.append(_f("no faults", not b.faults, "; ".join(b.faults) or "none"))
    return out


def letter(fs):
    n = len(fs)
    ok = sum(1 for f in fs if f["ok"])
    if n and ok >= n - 1:
        return "A"
    if n and ok / n >= 0.7:
        return "B"
    if n and ok / n >= 0.5:
        return "C"
    return "D"
