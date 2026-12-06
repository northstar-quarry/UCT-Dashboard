"""The v5 read: every layer run once over one chart, assembled into one typed answer.

  analyze_bars(bars, ticker, bench=None, opts=None) -> dict with
    "read"    the typed read (structure, levels, gaps, cycle, setups, grade): what every other output is rendered from
    "clean"   drawings in the shape the site's ChartIqOverlay already draws (kind hline / zone / base / trendline / candle),
              under ONE object budget, so v5 can be shown without a frontend change
    "card"    [[row, text], ...] for the read box
    "thesis"  one paragraph rendered from the read's fields (no regex over English)
    "label"   the read in the answer-key shape (eval/score.py), for scoring

opts (trader-language knobs, all optional):
  levels_per_side   1-6 (default 4)            show_common_gaps  bool (default False)
  level_range       how far from price a level may sit (fraction, default 0.20)
  pivots            pocket / mid-range pivot marks drawn on top of `marks` (default 6)   pivot_look  their window (default 40)
  Defaults chosen 2026-12-05 on the owner's ask for more pivots and more potential levels, on the team ledger's DEV half:
  mean edge +0.142 (2 levels within 15%, no pivot budget) -> +0.145 (4 within 20%, 6 pivots in 40 sessions). Out to 25%
  hurt (+0.131: far lines hit control charts as often as calls); 8 pivots over 60 sessions hurt (+0.138).
  trendlines        up to N lines (default 3): the falling resistance line, a rising support line under the swing lows, a
                    major support line on the bigger swings. tl_near_atr (1.5): the falling line only when price is within that
                    many ATR of breaking it (3 hurt: +0.141); sl_near_atr (3.0): a support line only within that many ATR under
                    price. Lines on 14% -> 54% of charts, edge unchanged (+0.145).
  flags             earlier flags / high tight flags in view that did not fail, drawn on top of the current + last base
                    (default 4); flags per chart 0.38 -> 0.68, edge unchanged.
  extension_atr     the Kell stretch in ATR (default 1.5)
  history           "current" (default: the live base + one prior) | "all" (every base in view)
  marks             max recent setup marks (default 4; was 2)   recent  sessions a mark counts as recent (default 5)
  flat_tops         draw the flat-top line (3+ highs within 1.5%) and its breakout (default on)
  er_gaps           draw each volume gap's open and low/high lines, last 60 sessions (default on)
  Round 4 (2026-12-05, owner: "overbuild, then narrow"): a 2-3 session UnR and an UnR of the prior low, a faded volume gap,
  the flat-top line, volume-gap lines, 4 marks. DEV mean edge +0.145 -> +0.157; overall recall 0.52 -> 0.58 (v4 0.58).
  Flat-top breakout card +0.10 -> +0.26; ER gap +0.13 -> +0.19; UnR +0.05 -> +0.06 (without the prior-low UnR -0.00).
  Named "Volume gap", never "ER gap": as "ER gap" the lines matched the ER card on 77% of control charts (edge -0.03).
"""
from __future__ import annotations

from dataclasses import asdict

from . import cycle as CY
from . import gaps as GP
from . import grade as GR
from . import levels as LV
from . import odds as OD
from . import plan as PL
from . import series as SE
from . import setups as ST
from . import structure as SR
from . import styles as SY
from . import swings as SW

VERSION = "v5.0"
PRIORITY = ["Episodic pivot", "Power gap", "Gap up kicker", "Breakout", "Breakout (light volume)", "Oops reversal", "UnR at 20EMA", "UnR", "Wedge pop", "EMA crossback",
            "Reversal extension", "HVC", "Inside day", "Mid-range pivot", "Pocket pivot", "MA remount", "Launch pad", "Tight closes", "Gap up",
            "Gap up · faded", "Breakout · flat top"]
# Kept in the read, never marked on the chart. Measured on the team ledger's DEV half (lab ledger_compare.py, 2026-12-05):
#   Tight closes: no signal (0.17 on the team's calls vs 0.17 on control charts).
# NOT hidden, because the ledger says they carry the team's calls: Inside day (the "Inside day / tight" card: edge +0.38 drawn,
# 0.00 hidden) and Gap up (the "ER gap" card: +0.13 drawn, +0.10 hidden). Inside day ranks above Pocket pivot in PRIORITY
# so it keeps one of the 2 default marks (mean edge over 15 cards +0.128, vs +0.124 with 3 marks and inside day last).
# A breakout is drawn whatever its volume and ranks right after a full-volume one: the team buys the flat-top breakout, and
# on the ledger's dev "Flat-top breakout" calls 5 of 30 broke out on light volume that day (light volume is a grade fault).
NOT_DRAWN = {"Tight closes"}
PIVOT_MARKS = ("Pocket pivot", "Mid-range pivot")
# The current base must be one a trader could act on (owner ask 2026-12-05, "base on 82% of charts"): price within 15% of the
# pivot, a prior uptrend, and in a downtrend no more than 8% under the pivot. Others stay in the read, undrawn.
CUR_MAX_UNDER = 0.15
CUR_MAX_UNDER_DOWNTREND = 0.08
LABEL_NAME = {"UnR at 20EMA": "UnR", "Power gap": "ER gap", "Breakout (light volume)": "Breakout", "Gap up kicker": "ER gap",
              "Gap up": "Other", "Gap up · faded": "Other", "Breakout · flat top": "Breakout"}   # -> eval/labels.py names
PTYPE = {"Cup": "Cup without handle", "Consolidation": "Consolidation / range", "VCP": "Base (VCP)"}


def _ptype_base(b):
    if b.type == "Double bottom":
        name = "Double bottom (undercut)"
    else:
        name = PTYPE.get(b.type, b.type)
    if b.factors.get("flat_top", 0) >= 3:
        name += " · flat top (%d tests)" % b.factors["flat_top"]
    return name


def actionable_base(S, b, downtrend):
    """A base still forming counts as THE current base only when a trader could act on it."""
    if b.factors.get("no_prior_uptrend"):
        return False
    k = S.n - 1
    under = 1 - max(S.c[max(b.k0, k - 4):k + 1]) / b.pivot     # the best close of the last 5: a base does not flicker daily
    return under <= (CUR_MAX_UNDER_DOWNTREND if downtrend else CUR_MAX_UNDER)


def _trendline(S, piv, bases, downtrend, near_atr=1.5):
    """A line through the two most recent LOWER swing highs (1.5 ATR scale) after the last major high, not yet broken by a
    close. Flag line inside a forming flag, pullback line in an uptrend, downtrend line in a downtrend."""
    hs = [p for p in piv.get(1.5, []) if p.kind == "H"]
    if len(hs) < 2:
        return None
    a, b = hs[-2], hs[-1]
    if not (b.p < a.p and b.k - a.k >= 3):
        return None
    slope = (b.p - a.p) / (b.k - a.k)
    k = S.n - 1
    for j in range(b.k + 1, k + 1):
        if S.c[j] > a.p + slope * (j - a.k):
            return None
    if (a.p + slope * (k - a.k)) - S.c[k] > near_atr * S.atr[k]:      # only when a break is close enough to matter
        return None
    cur = next((x for x in bases if x.kend == k and x.status == "forming"), None)
    name = "Flag line (early entry)" if cur and cur.type in ("Flag at highs", "High tight flag") else (
        "Downtrend line" if downtrend else "Pullback line")
    return {"kind": "trendline", "ptype": name, "d1": S.t(a.k), "p1": round(a.p, 4), "d2": S.t(b.k), "p2": round(b.p, 4),
            "extend": True, "src": "v5"}


def _support_line(S, piv, scale, name, near_atr):
    """A rising line under the two most recent HIGHER swing lows of one scale, not broken by a close since the second, with
    price no more than `near_atr` ATR over it (a line far under price is not where the next decision is)."""
    ls = [p for p in piv.get(scale, []) if p.kind == "L"]
    if len(ls) < 2:
        return None
    a, b = ls[-2], ls[-1]
    k = S.n - 1
    if not (b.p > a.p and b.k - a.k >= 5):
        return None
    slope = (b.p - a.p) / (b.k - a.k)
    for j in range(b.k + 1, k + 1):
        if S.c[j] < a.p + slope * (j - a.k):
            return None
    if S.c[k] - (a.p + slope * (k - a.k)) > near_atr * S.atr[k]:
        return None
    return {"kind": "trendline", "ptype": name, "d1": S.t(a.k), "p1": round(a.p, 4), "d2": S.t(b.k), "p2": round(b.p, 4),
            "extend": True, "src": "v5"}


def _trendlines(S, piv, bases, downtrend, o):
    """Up to `trendlines` lines: the falling resistance line (_trendline), a rising support line under the swing lows, and a
    major support line on the bigger swings when it is a different line."""
    out = []
    tl = _trendline(S, piv, bases, downtrend, o["tl_near_atr"])
    if tl:
        out.append(tl)
    if o["trendlines"] >= 2 and not downtrend:
        for scale, name in ((1.5, "Uptrend line (support)"), (3.0, "Major uptrend line (support)")):
            ln = _support_line(S, piv, scale, name, o["sl_near_atr"] * (1 if scale == 1.5 else 2))
            if ln and not any(x["d1"] == ln["d1"] and x["d2"] == ln["d2"] for x in out):
                out.append(ln)
    return out[:max(0, int(o["trendlines"]))]


def _flat_top(S, look=60, tol=0.015, min_tests=3):
    """A flat top: 3+ local highs within `tol` of each other over 8+ sessions, never traded through (no high over it by more
    than 0.3%, so no close either) until the last test. Forming (price within 10% under it) or broken out within the last 10 sessions. The line the team's
    "flat-top breakout" is bought over (CRWD 2024-07-05, BHF 2025-02-14), whatever base type the structure layer names.
    Returns {top, tests, broke} or None; the most tests wins, then the newest."""
    k = S.n - 1
    highs = [j for j in range(max(2, k - look), k - 1) if S.h[j] >= max(S.h[j - 2:j + 3])]
    best = None
    for j in highs:
        top = S.h[j]
        tests = [i for i in highs if top * (1 - tol) <= S.h[i] <= top]
        if len(tests) < min_tests or tests[-1] - tests[0] < 8 or max(S.h[tests[0]:tests[-1] + 1]) > top * 1.003:
            continue
        after = [i for i in range(tests[-1] + 1, k + 1) if S.c[i] > top * 1.005]
        broke = after[0] if after else None
        if broke is None and not (top * 0.90 <= S.c[k] <= top):
            continue
        if broke is not None and (k - broke > 10 or S.c[k] < top * 0.97):
            continue
        cand = {"top": top, "tests": tests, "broke": broke}
        if best is None or (len(tests), tests[-1]) > (len(best["tests"]), best["tests"][-1]):
            best = cand
    return best


ER_GAP_PCT = 0.04       # an earnings-size gap: open >= 4% from the prior close on >= 2x the 50-day volume
ER_GAP_VOL = 2.0


def _er_gaps(S, look=60):
    """Earnings-size gaps of the last `look` sessions, either direction (no earnings calendar offline: size + volume stand
    in). Each gives the team's two lines: the gap-day OPEN (reclaim it / lose it) and the gap-day LOW (up) or HIGH (down)."""
    k = S.n - 1
    out = []
    for j in range(max(1, k - look), k + 1):
        av = S.av50[j - 1]
        g = S.o[j] / S.c[j - 1] - 1
        if av and abs(g) >= ER_GAP_PCT and S.v[j] >= ER_GAP_VOL * av:
            out.append({"k": j, "up": g > 0, "pct": 100 * g, "vm": S.v[j] / av, "open": S.o[j],
                        "edge": S.l[j] if g > 0 else S.h[j]})
    return out


def analyze_bars(bars, ticker="", bench=None, opts=None):
    o = dict(levels_per_side=4, level_range=0.20, show_common_gaps=False, extension_atr=CY.EXT, history="current", marks=4,
             recent=5, pivots=6, pivot_look=40,
             trendlines=3, tl_near_atr=1.5, sl_near_atr=3.0, flags=4,
             flat_tops=True, er_gaps=True, plan=True, risk_pct=PL.RISK_PCT, style="all")
    if (opts or {}).get("style") == "drendel" and "show_common_gaps" not in (opts or {}):
        o["show_common_gaps"] = True                  # the gap trader sees every open gap
    o.update(opts or {})
    if o["style"] not in SY.STYLES:
        o["style"] = "all"
    bars = SE.clean(bars)
    if len(bars) < 60:
        return {"error": "%s: not enough daily bars (%d)" % (ticker, len(bars))}
    S = SE.build(bars)
    k = S.n - 1
    piv = SW.all_scales(S)
    bases = SR.find(S, piv)
    for b in bases:
        if b.type == "Double bottom":
            lows = [p for p in piv[min(piv)] if b.k0 < p.k <= b.kend and p.kind == "L"]
            b.factors["undercut"] = len(lows) >= 2 and lows[-1].p < min(p.p for p in lows[:-1])
    gl = GP.find(S)
    evs = CY.events(S, ext=o["extension_atr"])
    cyc_state, cyc_why, cyc_k = CY.current(S, evs)
    downtrend = S.e10[k] < S.e20[k] and S.s50[k] is not None and S.c[k] < S.s50[k]
    cands = LV.score(S, LV.candidates(S, piv, bases, gl))
    if not o["show_common_gaps"]:
        cands = [c for c in cands if "common" not in c.tags or c.touches >= 2]
    lvls = LV.select(S, cands, downtrend, max(1, min(6, int(o["levels_per_side"]))), max(0.05, min(0.5, float(o["level_range"]))))
    small_lows = [p for p in piv[min(piv)] if p.kind == "L"]
    sets = ST.find(S, bases, [c for c in cands if c.score >= 3.0], gl, small_lows)
    for e in evs:
        if e.state in ("Wedge pop", "EMA crossback", "Reversal extension") and e.k >= k - 120:
            sets.append(ST.Setup(e.k, e.state, e.why, "10/20 EMA", round(S.l[e.k], 4)))
    sets.sort(key=lambda x: x.k)
    if downtrend:                       # no long setups in a downtrend, except the ones that start a turn
        sets = [x for x in sets if x.k < k - 20 or x.name in ("Reversal extension", "Wedge pop", "Oops reversal", "Episodic pivot",
                                                              "UnR", "UnR at 20EMA")]   # an undercut & rally starts a turn too

    # the current base: the latest base still forming, or broken out within the last 25 sessions and not failed
    cur = None
    for b in sorted(bases, key=lambda x: (x.kend, -x.k0 if x.factors.get("nested_in") else -10**6)):
        if (b.kend == k and b.breakout_k is None and actionable_base(S, b, downtrend)) or (
                b.breakout_k is not None and k - b.breakout_k <= 25 and b.status in ("actionable", "extended", "retest")):
            cur = b                       # the latest; a nested flag wins over its parent (it ends on the same bar, starts later)
    parent = None
    if cur is not None and cur.factors.get("nested_in"):
        parent = next((b for b in bases if b is not cur and b.k0 <= cur.k0 and cur.kend <= b.kend), None)
    gfs = GR.factors(S, cur, bench) if cur else []
    grade = {"letter": None, "checks": "%d of %d" % (sum(f["ok"] for f in gfs), len(gfs)), "factors": gfs} if cur else None

    recent = [x for x in sets if x.k >= k - o["recent"] and x.name not in NOT_DRAWN]
    recent.sort(key=lambda x: (PRIORITY.index(x.name) if x.name in PRIORITY else 99, -x.k))
    shown, seen = [], set()
    for x in recent:
        if x.name in seen:
            continue
        seen.add(x.name)
        shown.append(x)
        if len(shown) >= o["marks"]:
            break
    # pocket / mid-range pivots: their own budget (owner ask 2026-12-05: "more mid range pivots / pocket pivots drawn out"),
    # every one in the last `pivot_look` sessions, newest first, on top of the ranked marks above
    piv_marks = [x for x in sets if x.name in PIVOT_MARKS and x.k >= k - o["pivot_look"] and x not in shown]
    shown += sorted(piv_marks, key=lambda x: -x.k)[:max(0, int(o["pivots"]))]

    # ---- drawings, one budget ----
    clean = []
    in_view = [b for b in bases if b.kend >= k - 260]
    if o["history"] == "all":
        show_bases = in_view
    elif parent:
        show_bases = [cur, parent]
    else:
        show_bases = ([cur] if cur else []) + [b for b in in_view if b is not cur and b.breakout_k is not None and b.status != "failed"][-1:]   # a failed base is history, not context
    if o["flags"] and o["history"] != "all":    # the flags of the run (owner ask 2026-12-05): every one in view that did not fail
        flags = [b for b in in_view if b.type in ("Flag at highs", "High tight flag") and b.status != "failed" and b not in show_bases]
        show_bases = show_bases + flags[-max(0, int(o["flags"])):]
    for b in show_bases:
        if b is None:
            continue
        clean.append({"kind": "base", "ptype": _ptype_base(b) + (" · stage %s" % b.stage if b.stage else ""), "start": S.t(b.k0),
                      "end": S.t(b.kend), "line": round(b.pivot, 4), "buy_point": round(b.pivot, 4) if b is cur and not downtrend and b.status in ("forming", "actionable", "retest") else None, "low": round(b.low, 4),
                      "line_start": S.t(min(b.pivot_k, b.k0)), "state": b.status, "quality": int(100 * b.fit), "src": "v5",
                      "buy_zone": [round(b.pivot, 4), round(b.pivot * (1 + SR.BUY_ZONE), 4)] if b is cur and not downtrend else None})
    for lv in lvls:
        gap = lv.src == "gap"
        if gap:
            name = "Gap support" if lv.role == "support" else "Unfilled gap (resistance)"
            if lv.role == "support" and ("power" in lv.tags or "breakaway" in lv.tags) and k - lv.first_k <= 15:
                name = "Power gap %s (support)" % S.t(lv.first_k)[5:].replace("-", "/")
            clean.append({"kind": "zone", "ptype": name, "top": round(lv.hi, 4), "bot": round(lv.lo, 4),
                          "start": S.t(min(lv.first_k, k)), "src": "v5", "role": lv.role.title(), "why": lv.why})
        else:
            name = ("Base breakout (support)" if lv.src == "base" and lv.role == "support" else
                    "HVC level" if lv.src == "hvc" else
                    "Recent hold (%dx)" % lv.touches if lv.src == "swing" and lv.touches >= 2 and k - lv.last_k <= 30 and lv.role == "support" else
                    "Support" if lv.role == "support" else "Resistance")
            clean.append({"kind": "hline", "ptype": name, "price": round(lv.price, 4), "start": S.t(max(0, min(lv.first_k, k) - 1)),
                          "src": "v5", "role": lv.role.title(), "why": lv.why})
    clean += _trendlines(S, piv, bases, downtrend, o)
    ft = _flat_top(S) if o["flat_tops"] else None
    if ft:
        t0, n_t = ft["tests"][0], len(ft["tests"])
        clean.append({"kind": "hline", "ptype": ("Flat-top breakout (support) · %d tests" if ft["broke"] is not None else
                                                 "Buy point / pivot · flat top (%d tests)") % n_t,
                      "price": round(ft["top"], 4), "start": S.t(t0), "src": "v5", "role": "Support" if ft["broke"] is not None else "Resistance",
                      "why": "%d highs within 1.5%% of %.2f since %s" % (n_t, ft["top"], S.t(t0))})
        if ft["broke"] is not None and not any(x.k == ft["broke"] and x.name.startswith("Breakout") for x in shown):
            shown.append(ST.Setup(ft["broke"], "Breakout · flat top", "closed over the %.2f flat top (%d tests)" % (ft["top"], n_t),
                                  "flat top", round(ft["top"] * 0.97, 4)))
    for g in (_er_gaps(S) if o["er_gaps"] else []):
        tag = "Volume gap %s %s" % (S.t(g["k"])[5:].replace("-", "/"), "%+.0f%%" % g["pct"])   # not "ER gap": no earnings calendar offline
        above = g["open"] > S.c[k]
        clean.append({"kind": "hline", "ptype": "%s · open" % tag, "price": round(g["open"], 4), "start": S.t(g["k"]), "src": "v5",
                      "role": "Resistance" if above else "Support", "why": "gap-day open (%.1fx volume): reclaim it / hold it" % g["vm"]})
        clean.append({"kind": "hline", "ptype": "%s · %s" % (tag, "low" if g["up"] else "high"), "price": round(g["edge"], 4),
                      "start": S.t(g["k"]), "src": "v5", "role": "Resistance" if g["edge"] > S.c[k] else "Support",
                      "why": "the gap day's %s" % ("low: the gap holds while price stays over it" if g["up"] else "high: the gap-down's supply")})
    for x in shown:
        clean.append({"kind": "candle", "ptype": x.name, "pts": [{"d": S.t(x.k), "p": round(S.l[x.k], 4)}], "at": "low",
                      "src": "v5", "why": x.why, "anchor": x.anchor, "stop": x.stop})

    # ---- forward watch items: what would make this a trade from here ----
    watch = []
    a14 = S.atr[k]
    holds = [c for c in cands if c.src == "swing" and c.price < S.c[k] and k - c.last_k <= 20 and c.touches >= 3
             and S.c[k] - c.price <= 1.0 * a14 and S.s50[k] and S.c[k] > S.s50[k]]
    pulling_back = S.c[k] < S.e10[k] or S.c[k] < max(S.c[k - 5:k])
    if holds and not downtrend and pulling_back:
        h = max(holds, key=lambda c: c.price)
        watch.append({"kind": "UnR", "price": round(h.price, 4), "text": "buy an UnR of %.2f (recent hold, %dx)" % (h.price, h.touches)})
    if ft and ft["broke"] is None and not (cur and abs(cur.pivot / ft["top"] - 1) < 0.01):
        watch.append({"kind": "flat top", "price": round(ft["top"], 4), "text": "buy over the %.2f flat top (%d tests)" % (ft["top"], len(ft["tests"]))})
    if cur and cur.status in ("forming", "retest"):
        watch.append({"kind": "pivot", "price": round(cur.pivot, 4), "text": "buy over the %.2f pivot on volume" % cur.pivot})
    if S.h[k] <= S.h[k - 1] and S.l[k] >= S.l[k - 1] and not downtrend:
        watch.append({"kind": "inside day", "price": round(S.h[k], 4), "stop": round(S.l[k], 4),
                      "text": "inside day: buy over %.2f, stop under %.2f" % (S.h[k], S.l[k])})

    plan = PL.build(S, cur, watch, lvls, downtrend, float(o["risk_pct"]), today=shown) if o["plan"] else None
    if plan and plan["entry"] is not None:
        clean.append({"kind": "hline", "ptype": "Plan stop %.2f (-%.1f%%)" % (plan["stop"], plan["stop_pct"]), "price": plan["stop"],
                      "start": S.t(max(0, k - 10)), "src": "v5", "role": "Support", "why": plan["stop_why"]})
        clean.append({"kind": "hline", "ptype": "Plan target %.2f (%.1fR)" % (plan["target"], plan["rr"] or 0), "price": plan["target"],
                      "start": S.t(max(0, k - 10)), "src": "v5", "role": "Resistance", "why": plan["target_why"]})

    # ---- card + thesis, rendered from the read ----
    def pct(a, b):
        return 100.0 * (a / b - 1)

    status_txt = {"forming": "is still forming", "actionable": "has broken out and is inside the buy zone",
                  "extended": "has broken out and is past the buy zone",
                  "retest": "broke out and is back under the pivot (an 8% close under it fails the base)", "worked": "broke out and worked", "failed": "failed"}
    card = []
    if cur:
        card.append(["Pattern", "%s%s, %.0f%% deep, %d weeks, %s; pivot %.2f (buy zone to %.2f)%s" % (
            _ptype_base(cur), (" stage " + cur.stage) if cur.stage else "", 100 * cur.depth, max(1, round(cur.length / 5)),
            status_txt[cur.status], cur.pivot, cur.pivot * 1.05,
            ("; inside a %s%s" % (_ptype_base(parent), (" stage " + parent.stage) if parent.stage else "")) if parent else "")])
        card.append(["Checklist", "%s pass: %s" % (grade["checks"], ", ".join(f["name"] for f in gfs if f["ok"]) or "none")])
    else:
        card.append(["Pattern", "no base in progress"])
    card.append(["Cycle", "now: %s (%s)" % (cyc_state, cyc_why)])
    if shown or watch:
        card.append(["Setup", "; ".join(["%s %s at %s" % (x.name, S.t(x.k), x.anchor) for x in shown] +
                                        ["watch: " + w["text"] for w in watch])])
    if plan and plan["entry"] is not None:
        card.append(["Plan", "%s %.2f, stop %.2f (-%.1f%%), target %.2f (%.1fR); risk %.1f%% of the account = %.1f%% position; weekly %s%s" % (
            plan["trigger"], plan["entry"], plan["stop"], plan["stop_pct"], plan["target"], plan["rr"] or 0, plan["risk_pct"],
            plan["position_pct"], plan["weekly"]["state"], ("; " + "; ".join(plan["flags"])) if plan["flags"] else "")])
    elif plan:
        card.append(["Plan", "%s; weekly %s" % (plan["why"], plan["weekly"]["state"])])
    sup = sorted((lv for lv in lvls if lv.role == "support"), key=lambda lv: -lv.price)
    res = sorted((lv for lv in lvls if lv.role == "resistance"), key=lambda lv: lv.price)
    card.append(["Levels", "support %s; resistance %s" % (", ".join("%.2f" % lv.price for lv in sup) or "-",
                                                         ", ".join("%.2f" % lv.price for lv in res) or "-")])

    parts = []
    if cur:
        parts.append("%s is in a%s %s (%.0f%% deep, %d week%s)%s that %s; the pivot is %.2f, %+.1f%% from the close." % (
            ticker or "The stock", (" stage " + cur.stage) if cur.stage else "", _ptype_base(cur).lower(), 100 * cur.depth,
            max(1, round(cur.length / 5)), "" if max(1, round(cur.length / 5)) == 1 else "s",
            (" at the right edge of a %d-week %s" % (round(parent.length / 5), _ptype_base(parent).lower())) if parent else "",
            status_txt[cur.status], cur.pivot, pct(S.c[k], cur.pivot)))
        bad = [f["name"] for f in gfs if not f["ok"]]
        parts.append("Checklist %s%s." % (grade["checks"], (": short on " + ", ".join(bad)) if bad else ": every check passes"))
    else:
        parts.append("%s has no base in progress." % (ticker or "The stock"))
    parts.append("Cycle: %s (%s)." % (cyc_state, cyc_why))
    if downtrend:
        parts.append("The 10 EMA is under the 20 and price is under the 50-day: no long setups until that changes.")
    if shown:
        x = shown[0]
        parts.append("Latest setup: %s on %s at the %s, stop %.2f." % (x.name, S.t(x.k), x.anchor, x.stop))
    if sup or res:
        parts.append("Nearest support %s; resistance %s." % (", ".join("%.2f" % lv.price for lv in sup) or "none close",
                                                             ", ".join("%.2f" % lv.price for lv in res) or "none close"))
    if watch:
        parts.append("Watch: " + "; ".join(w["text"] for w in watch) + ".")
    if plan and plan["entry"] is not None:
        parts.append("Plan: enter at %.2f (%s), stop %.2f (%s, -%.1f%%), target %.2f (%s), %.1f to 1; risking %.1f%% of the account is a "
                     "%.1f%% position. The weekly trend %s (%s)." % (
                         plan["entry"], plan["trigger"], plan["stop"], plan["stop_why"], plan["stop_pct"], plan["target"],
                         plan["target_why"], plan["rr"] or 0, plan["risk_pct"], plan["position_pct"],
                         {"agrees": "agrees", "against": "is against it", "mixed": "is mixed", "unknown": "is unknown"}[plan["weekly"]["state"]],
                         plan["weekly"]["why"]))
    thesis = " ".join(parts)

    shown = [b for b in bases if b.kend >= k - 260]      # current_base indexes THIS list, the one the read carries
    read = {
        "version": VERSION, "ticker": ticker, "asof": S.t(k), "close": S.c[k],
        "bases": [dict(asdict(b), start=S.t(b.k0), end=S.t(b.kend), pivot_d=S.t(b.pivot_k),
                       breakout=S.t(b.breakout_k) if b.breakout_k is not None else None) for b in shown],
        "current_base": next((i for i, b in enumerate(shown) if b is cur), None) if cur else None,
        "grade": grade,
        "levels": [dict(asdict(lv), first=S.t(min(lv.first_k, k))) for lv in lvls],
        "gaps": [{"d": S.t(g.k), "up": g.up, "bot": round(g.bot, 4), "top": round(g.top, 4), "pct": round(g.pct, 1),
                  "vm": round(g.vm, 1), "cls": g.cls, "state": g.state} for g in gl if g.open and g.k >= k - 260],
        "cycle": {"state": cyc_state, "why": cyc_why, "since": S.t(cyc_k),
                  "events": [{"d": S.t(e.k), "state": e.state, "why": e.why} for e in evs if e.k >= k - 260]},
        "setups": [{"d": S.t(x.k), "name": x.name, "why": x.why, "anchor": x.anchor, "stop": x.stop} for x in sets if x.k >= k - 260],
        "downtrend": downtrend,
        "watch": watch,
        "plan": plan,
        "opts": o,
    }
    if o["style"] == "drendel":                       # every open gap in view, not only the ranked levels
        drawn = {(x.get("bot"), x.get("top")) for x in clean if x["kind"] == "zone"}
        for g in gl:
            if g.open and g.k >= k - 260 and (round(g.bot, 4), round(g.top, 4)) not in drawn and g.top - g.bot >= 0.05 * S.atr[k]:
                above = g.bot >= S.c[k]
                clean.append({"kind": "zone", "ptype": "%s gap %s %s (%s)" % (g.cls.title(), "up" if g.up else "down",
                              S.t(g.k)[5:].replace("-", "/"), "resistance" if above else "support"),
                              "top": round(g.top, 4), "bot": round(g.bot, 4), "start": S.t(g.k), "src": "v5",
                              "role": "Resistance" if above else "Support", "why": "%s gap, %.1f%%, %.1fx volume, %s" % (g.cls, g.pct, g.vm, g.state)})
    read["lenses"] = SY.lenses(S, read)
    read["style"] = o["style"]
    if o["style"] != "all":
        cur_start = S.t(cur.k0) if cur else None
        clean = [x for x in clean if SY.keep(o["style"], x, cur_start)]
        card.insert(0, ["Lens", "%s: %s" % (SY.STYLES[o["style"]], read["lenses"][o["style"]]["text"])])
        thesis = "Through the %s lens: %s %s" % (SY.STYLES[o["style"]], read["lenses"][o["style"]]["text"], thesis)
    else:
        for st in ("team", "kell", "minervini", "qullamaggie", "drendel", "swing"):
            card.append(["Lens: " + SY.STYLES[st], read["lenses"][st]["text"]])
    # each drawing's track record (lab outcome scoreboard; odds.py): shown, never used to hide anything
    plan_odds = OD.attach(clean, S.c[k], plan)
    for x in clean:
        r = x.get("odds")
        if r:
            x["why"] = ("%s · " % x["why"] if x.get("why") else "") + "record: %.0f%% vs %.0f%% random (%.2fx, n %d)" % (
                100 * r["rate"], 100 * r["baseline"], r["lift"] or 0, r["n"])
    if plan is not None:
        plan["odds"] = plan_odds
    rec = [(x["ptype"], x["odds"]) for x in clean if x.get("odds") and x["kind"] == "candle"]
    if rec or plan_odds:
        card.append(["Record", "; ".join(["%s %.0f%% vs %.0f%% (%s)" % (OD.setup_family(p), 100 * r["rate"], 100 * r["baseline"], r["both_halves"])
                                          for p, r in dict(rec).items()] +
                                         (["plan %.0f%% vs %.0f%% (%s)" % (100 * plan_odds["rate"], 100 * plan_odds["baseline"], plan_odds["both_halves"])]
                                          if plan_odds else []))])
    label = {
        "bases": [b.label(S) for b in bases if b.kend >= k - 260],
        "levels": [{"kind": "gap", "lo": lv.lo, "hi": lv.hi} if lv.src == "gap" else {"kind": "level", "p": lv.price} for lv in lvls],
        "cycle": cyc_state,
        "setups": [{"d": S.t(x.k), "name": LABEL_NAME.get(x.name, x.name)} for x in sets if x.k >= k - 260],
    }
    return {"read": read, "clean": clean, "card": card, "thesis": thesis, "label": label, "version": VERSION}
