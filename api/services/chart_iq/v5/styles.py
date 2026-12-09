"""Style lenses: "chart like XYZ trader". One read, seen through a popular style: what that trader draws, what they check,
and what they would do. Every lens is computed on every chart (read["lenses"]); opts style picks the one the drawings show.

  all          everything (the default: overbuild first, narrow later)
  team         the UCT team's setups: UnR / oops, HVC, launch pad, inside day, gaps, flat tops, bases, levels, the plan
  kell         Oliver Kell's cycle of price action: wedge pop, EMA crossback, base n' break, exhaustion / reversal extension,
               the 10/20 EMA; trendlines; the current base only
  minervini    Mark Minervini's SEPA: the trend template (8 checks), VCP / flat bases, pivots, pocket and mid-range pivots,
               breakouts, tight closes and inside days, the plan with a 7-8% max stop
  qullamaggie  Kristjan Kullamagi: episodic pivots and power gaps, flags and high tight flags, breakouts, the 10/20 EMA,
               ADR% and 1/3/6-month momentum (he trades the top movers)
  drendel      gaps first: every open gap zone (common ones too), each volume gap's open and low/high lines, gap setups
  swing        support and resistance: levels, trendlines, the flat top, volume-gap lines, the plan

Families come from each drawing's kind and name, so a new detector lands in a style by its name (see FAMILY).
"""
from __future__ import annotations

from api.services.rs_weighted_return import IBD_COMPONENTS

#: 1m / 3m / 6m momentum lookbacks, read from the ONE RS lookback table
#: (``rs_weighted_return``), never restated here.
_MOMENTUM_BARS = tuple(dict(IBD_COMPONENTS)[k] for k in ("m1", "m3", "m6"))

STYLES = {
    "all": "Everything",
    "team": "UCT team",
    "kell": "Oliver Kell (cycle of price action)",
    "minervini": "Mark Minervini (SEPA / VCP)",
    "qullamaggie": "Qullamaggie (breakouts, EPs, flags)",
    "drendel": "Drendel (gaps)",
    "swing": "Swing support / resistance",
}

KELL_SETUPS = ("Wedge pop", "EMA crossback", "Reversal extension", "UnR at 20EMA", "Base n' break", "Wedge drop")
MINERVINI_SETUPS = ("Pocket pivot", "Mid-range pivot", "Breakout", "Tight closes", "Inside day", "Launch pad")
QULLA_SETUPS = ("Episodic pivot", "Power gap", "Gap up", "Breakout", "HVC", "EMA crossback", "Wedge pop")
DRENDEL_SETUPS = ("Power gap", "Gap up", "Episodic pivot", "Gap up kicker")
TEAM_SETUPS = ("UnR", "Oops reversal", "HVC", "Launch pad", "Inside day", "Power gap", "Gap up", "Breakout", "Pocket pivot",
               "Mid-range pivot", "MA remount", "Episodic pivot", "Wedge pop", "EMA crossback")


def family(o):
    """The drawing's family: base, flag, level, gap, gapline, trendline, flattop, plan, setup."""
    k, p = o["kind"], o.get("ptype") or ""
    if k == "base":
        return "flag" if ("flag" in p.lower()) else "base"
    if k == "trendline":
        return "trendline"
    if k == "zone":
        return "gap"
    if k == "candle":
        return "setup"
    if p.startswith("Plan "):
        return "plan"
    if p.startswith("Volume gap"):
        return "gapline"
    if "flat top" in p.lower() or p.startswith("Flat-top"):
        return "flattop"
    return "level"


def _setup_in(o, names):
    return any((o.get("ptype") or "").startswith(n) for n in names)


def keep(style, o, current_base_start=None):
    if style == "all":
        return True
    f = family(o)
    if style == "team":
        return f != "setup" or _setup_in(o, TEAM_SETUPS)
    if style == "kell":
        return f in ("trendline", "plan") or (f in ("base", "flag") and o.get("start") == current_base_start) or \
            (f == "setup" and _setup_in(o, KELL_SETUPS))
    if style == "minervini":
        return f in ("base", "flattop", "plan") or (f == "setup" and _setup_in(o, MINERVINI_SETUPS))
    if style == "qullamaggie":
        return f in ("flag", "gapline", "trendline", "plan") or (f == "base" and o.get("start") == current_base_start) or \
            (f == "setup" and _setup_in(o, QULLA_SETUPS))
    if style == "drendel":
        return f in ("gap", "gapline") or (f == "setup" and _setup_in(o, DRENDEL_SETUPS))
    if style == "swing":
        return f in ("level", "gap", "trendline", "flattop", "gapline", "plan")
    return True


def _sma(xs, n, k):
    return sum(xs[k - n + 1:k + 1]) / n if k >= n - 1 else None


def trend_template(S):
    """Minervini's trend template on the last bar. RS rank is not computable from one chart, so 7 checks, named."""
    k = S.n - 1
    c = S.c[k]
    s50, s150, s200 = _sma(S.c, 50, k), _sma(S.c, 150, k), _sma(S.c, 200, k)
    s200m = _sma(S.c, 200, k - 21) if k >= 221 else None
    lo52, hi52 = min(S.l[max(0, k - 251):k + 1]), max(S.h[max(0, k - 251):k + 1])
    if s200 is None or s150 is None:
        return []
    return [
        {"name": "over the 150 and 200-day", "ok": c > s150 and c > s200},
        {"name": "150-day over the 200-day", "ok": s150 > s200},
        {"name": "200-day rising for a month", "ok": s200m is not None and s200 > s200m},
        {"name": "50-day over the 150 and 200", "ok": s50 > s150 and s50 > s200},
        {"name": "over the 50-day", "ok": c > s50},
        {"name": "30%+ over the 52-week low", "ok": c >= 1.3 * lo52},
        {"name": "within 25% of the 52-week high", "ok": c >= 0.75 * hi52},
    ]


def adr_pct(S, n=20):
    k = S.n - 1
    return 100 * sum(S.h[j] / S.l[j] - 1 for j in range(k - n + 1, k + 1)) / n


def lenses(S, read):
    """One short read per style, from facts the read already holds plus the style's own checks."""
    k = S.n - 1
    c = S.c[k]
    cyc = read["cycle"]
    cur = read["bases"][read["current_base"]] if read.get("current_base") is not None else None
    setups = [x for x in read["setups"] if x["d"] >= S.t(max(0, k - 10))]
    out = {}

    stretch = (c - S.e10[k]) / S.atr[k] if S.atr[k] else 0
    kell_do = {"Wedge pop": "first entry: buy the wedge pop, stop under its low", "EMA crossback": "add / enter on the crossback to the 10/20 EMA",
               "Base n' break": "buy the break of the tight base", "Exhaustion extension": "trim: stretched far over the 10 EMA",
               "Reversal extension": "a turn is possible: wait for the wedge pop", "Wedge drop": "sell / no longs: the 10/20 EMA failed",
               "Downtrend (no long)": "no longs until the wedge pop"}
    out["kell"] = {"state": cyc["state"], "text": "Cycle: %s. %.1f ATR from the 10 EMA. Kell: %s." % (
        cyc["state"], stretch, kell_do.get(cyc["state"], "wait for the next cycle event"))}

    tt = trend_template(S)
    n_ok = sum(x["ok"] for x in tt)
    out["minervini"] = {"checks": tt, "text": "Trend template %d of %d%s. %s" % (
        n_ok, len(tt), (" (short: " + ", ".join(x["name"] for x in tt if not x["ok"]) + ")") if n_ok < len(tt) else "",
        ("%s, pivot %.2f, %s." % (cur["type"], cur["pivot"], cur["status"])) if cur else "No base to buy.")
        + (" Stage 2 candidate." if tt and n_ok == len(tt) else " Not a stage 2 chart yet." if tt else "")}

    adr = adr_pct(S)
    r1, r3, r6 = [(100 * (c / S.c[k - n] - 1)) if k >= n else None for n in _MOMENTUM_BARS]
    surf = "over the 10 and 20 EMA" if c > S.e10[k] and c > S.e20[k] else "over the 20 EMA" if c > S.e20[k] else "under the 20 EMA"
    q_events = [x["name"] for x in setups if x["name"] in ("Episodic pivot", "Power gap", "Breakout")]
    out["qullamaggie"] = {"adr": round(adr, 1), "text": "ADR %.1f%%%s. Momentum 1m %s, 3m %s, 6m %s. Price %s.%s" % (
        adr, " (he wants 4%+)" if adr < 4 else "", *("%+.0f%%" % r if r is not None else "-" for r in (r1, r3, r6)), surf,
        (" Recent: " + ", ".join(q_events) + ".") if q_events else "")}

    gaps = read.get("gaps") or []
    up_open = [g for g in gaps if g["up"] and g["top"] <= c]
    dn_open = [g for g in gaps if not g["up"] and g["bot"] >= c]
    sup = max(up_open, key=lambda g: g["top"], default=None)
    res = min(dn_open, key=lambda g: g["bot"], default=None)
    out["drendel"] = {"text": "%d open gaps in view (%d up under price, %d down over it).%s%s" % (
        len(gaps), len(up_open), len(dn_open),
        (" Nearest gap support %.2f-%.2f (%s, %s)." % (sup["bot"], sup["top"], sup["d"], sup["cls"])) if sup else "",
        (" Nearest gap overhead %.2f-%.2f (%s)." % (res["bot"], res["top"], res["d"])) if res else "")}

    lv = read.get("levels") or []
    s_ = max((x["price"] for x in lv if x["role"] == "support"), default=None)
    r_ = min((x["price"] for x in lv if x["role"] == "resistance"), default=None)
    out["swing"] = {"text": "Support %s; resistance %s.%s" % (
        ("%.2f (%.1f%% under)" % (s_, 100 * (1 - s_ / c))) if s_ else "none close",
        ("%.2f (%.1f%% over)" % (r_, 100 * (r_ / c - 1))) if r_ else "none close",
        (" Room: %.1f to 1 from support to resistance." % ((r_ - c) / (c - s_))) if s_ and r_ and c > s_ else "")}

    team = [x["name"] for x in setups if x["name"].split(" ")[0] in ("UnR", "Oops", "HVC", "Launch", "Inside", "Power", "Gap", "Breakout")]
    out["team"] = {"text": ("Team setups in the last 10 sessions: " + ", ".join(dict.fromkeys(team)) + ".") if team else
                   "No team setup in the last 10 sessions."}
    return out
