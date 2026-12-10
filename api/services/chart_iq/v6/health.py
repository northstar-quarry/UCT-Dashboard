"""Chart IQ v6 health marks (r19 B2, v6.19): the dated facts a swing trader checks while HOLDING a stock.

    Largest down day 12/2 · 50-day break 11/28 · Climax run 11/20 · 10-week break · Far over 200-day · Late-stage base

Facts with a date, never advice: no "sell", no "exit", no odds. Each family is a cycle-area marker (role bear, over the
bar) with `detail.kind = "health"`; the client draws them as their own glyph and never paints the cycle ribbon with them.

  50-day break      the first close under the 50-day after RUN_50+ closes over it, on the heaviest down-day volume of
                    that run (and at least the 50-day average): the classic damage day.
  10-week break     a COMPLETED week's close under the 10-week line (10-week average of weekly closes) after RUN_10W+
                    weeks over it. The running week is never judged (a Friday bar completes it), so a mark never comes
                    and goes inside a week.
  Climax run        the largest up day since the advance's low, on a day that closed at a 52-week high with the stock
                    CLIMAX_RUN+ up in CLIMAX_BARS sessions after a CLIMAX_ADV+ advance. Its opening gap is said as a
                    number; the gap-type word "exhaustion" stays OFF (pattern.EXHAUSTION_ON, owner).
  Largest down day  the largest close-to-close drop since the latest breakout on the chart (pattern area's
                    detail.breakout_d: one authority for "the breakout"), when it is at least DOWN_MIN and the day's
                    ADR%; DOWN_AFTER+ sessions after the breakout.
  Far over 200-day  the first close of the current run FAR_200+ over the 200-day (the run ends under FAR_RESET), with the
                    peak since. 70% is where the research's 70-100% band starts.
  Late-stage base   the pattern area's base count (one authority: pattern._stage, which resets when a base undercuts the
                    prior base's low and, from v6.19, after a BEAR_DD market drop) at 3+, on the latest base.

Every family emits at most one mark (its latest event inside LOOK sessions), and every event is causal (read only from
the bars up to it), so a mark never flickers: it stays until a newer event of its family replaces it or it ages out.
A bar that is a split artefact (sr's split rule: a one-bar move over 40% at a split ratio, or with the prior close
outside the bar) and the bars whose averages reach over one are never an event.

Sensitivity: each family has a home level (HOME: the 50-day break 2, the rest 3). Level 3 never clutters: only the
strongest LIVE mark (SEVERITY order, then the latest) shows at its home level; the next live ones at 4, the rest at 5,
always within the cycle area's ladder (BUDGET["sens"]["cycle"]): a level with no room drops the weaker mark.
"""
from __future__ import annotations

from typing import Optional

from . import common as C
from . import contract as K

# ---- knobs ---------------------------------------------------------------------------------------------------------------
LOOK = 126                 # events older than this (sessions) are not marked (the default frame is ~126 sessions)
LIVE = 20                  # an event this recent is live (a state that still holds is live whatever its age; a down
                           # day or a 50-day break only while no close since has taken back the close before it)
RUN_50 = 20                # closes over the 50-day before the break
VOL_50 = 1.0               # ... and the break's volume at least this x the 50-day average
RUN_10W = 6                # completed weeks over the 10-week line before the break
MA_WEEKS = 10
CLIMAX_BARS = 15           # Climax run: up CLIMAX_RUN+ in CLIMAX_BARS sessions ...
CLIMAX_RUN = 0.25
CLIMAX_ADV = 0.50          # ... after a CLIMAX_ADV+ advance from the low of the prior year ...
CLIMAX_PRIOR = 0.15        # ... with the run already underway: 15%+ in the sessions BEFORE the day (one earnings gap out of
                           # a quiet base is a catalyst, not a climax), and never on a PEG / ER Gapper / HVE day
CLIMAX_GAP = 0.02          # an opening gap this big is said in the hover
DOWN_MIN = 0.03            # Largest down day: at least -3% ...
DOWN_AFTER = 5             # ... and DOWN_AFTER+ sessions after the breakout ...
DOWN_VOL = 1.5             # ... on at least 1.5x the 50-day average volume (r19 B4, owner 12/09; was 1.0)
DOWN_VS_MKT = 2.0          # ... and (r19 B4) at least 2x the market's drop that day (SPY's held closes, ctx.opts["market"]):
                           #     a market-wide selloff day is no damage day of the stock's own
FAR_200 = 0.70             # Far over 200-day: 70%+ over the 200-day ...
FAR_RESET = 0.40           # ... a close under 40% over ends the run
FAR_LIVE = 0.50            # ... still live while the close is 50%+ over
LATE_BASE = 3              # Late-stage base: the 3rd base or later
YEAR = 252
SPLIT_LOOK = 200           # an average (50-day / 200-day / 10-week) whose bars reach over a split artefact is not read

SEVERITY = ("fifty", "tenweek", "climax", "down", "late", "far")       # strongest first
LABEL = {"fifty": "50-day break", "tenweek": "10-week break", "climax": "Climax run", "down": "Largest down day",
         "late": "Late-stage base", "far": "Far over 200-day"}
HOME = {"fifty": 2, "tenweek": 3, "climax": 3, "down": 3, "late": 3, "far": 3}
PRIORITY = {"fifty": 78, "tenweek": 74, "climax": 72, "down": 70, "late": 66, "far": 64}


# ---- split artefacts --------------------------------------------------------------------------------------------------------

def artefacts(S) -> list:
    """Bars that look like an unadjusted split (sr's rule, one authority): sorted indexes."""
    from . import sr as _sr
    out = []
    for j in range(1, S.n):
        pc, c = S.c[j - 1], S.c[j]
        if pc <= 0 or c <= 0:
            continue
        mv = abs(c / pc - 1)
        if mv <= _sr.SPLIT_MOVE:
            continue
        r = max(c, pc) / min(c, pc)
        if _sr._split_ratio(r) or not (S.l[j] <= pc <= S.h[j]):
            out.append(j)
    return out


def _clean_at(arts: list, j: int, reach: int) -> bool:
    """No artefact in (j - reach, j]."""
    return not any(j - reach < a <= j for a in arts)


# ---- the families (each returns one event dict or None; pure, causal) -------------------------------------------------------

def fifty_break(S, arts: list) -> Optional[dict]:
    k = S.n - 1
    best = None
    for j in range(max(RUN_50 + 50, k - LOOK + 1), k + 1):
        s = S.s50[j]
        if s is None or S.c[j] >= s or S.c[j] >= S.c[j - 1] or not _clean_at(arts, j, SPLIT_LOOK):
            continue
        r = 0
        while j - 1 - r >= 0 and S.s50[j - 1 - r] is not None and S.c[j - 1 - r] > S.s50[j - 1 - r]:
            r += 1
        if r < RUN_50:
            continue
        a = j - r
        downs = [S.v[i] for i in range(max(1, a), j) if S.c[i] < S.c[i - 1]]
        av = C.avg_volume(S, j)
        if not av or S.v[j] < VOL_50 * av or (downs and S.v[j] < max(downs)):
            continue
        best = {"fam": "fifty", "k": j, "run": r, "vol_x": round(S.v[j] / av, 1), "since": S.t(a)}
    return best


def week_ends(S) -> list:
    """Indexes of each ISO week's last session, completed weeks only (the running week counts once its bar is a Friday)."""
    import datetime as _dt
    ends, wk = [], None
    for k in range(S.n):
        w = _dt.date.fromisoformat(S.t(k)).isocalendar()[:2]
        if w != wk:
            ends.append(k)
            wk = w
        else:
            ends[-1] = k
    if ends and _dt.date.fromisoformat(S.t(ends[-1])).weekday() != 4:
        ends = ends[:-1]
    return ends


def ten_week_break(S, arts: list) -> Optional[dict]:
    k = S.n - 1
    ends = week_ends(S)
    closes = [S.c[e] for e in ends]
    ma = C.sma(closes, MA_WEEKS)
    best = None
    for w in range(MA_WEEKS + RUN_10W, len(ends)):
        e = ends[w]
        if e < k - LOOK + 1 or ma[w] is None or closes[w] >= ma[w] or not _clean_at(arts, e, 5 * (MA_WEEKS + RUN_10W)):
            continue
        r = 0
        while w - 1 - r >= 0 and ma[w - 1 - r] is not None and closes[w - 1 - r] > ma[w - 1 - r]:
            r += 1
        if r < RUN_10W:
            continue
        best = {"fam": "tenweek", "k": e, "weeks": r, "ma": C.rp(ma[w])}
    return best


def catalyst_days(areas: dict) -> set:
    """The pattern area's catalyst marker days (PEG / ER Gapper / ER gap down / HVE), any level."""
    from .compose import CATALYSTS
    return {m.get("d0") for m in (areas or {}).get("pattern") or [] if m.get("type") == "marker" and
            m.get("label") in CATALYSTS}


def climax_run(S, arts: list, skip: Optional[set] = None) -> Optional[dict]:
    k = S.n - 1
    best = None
    skip = skip or set()
    for j in range(max(CLIMAX_BARS + 1, k - LOOK + 1), k + 1):
        if S.c[j] <= S.c[j - 1] or S.c[j - CLIMAX_BARS] <= 0 or not _clean_at(arts, j, YEAR) or S.t(j) in skip:
            continue
        run = S.c[j] / S.c[j - CLIMAX_BARS] - 1
        if run < CLIMAX_RUN or S.c[j - 1] / S.c[j - CLIMAX_BARS] - 1 < CLIMAX_PRIOR:
            continue
        a = max(0, j - YEAR + 1)
        if S.c[j] < max(S.c[a:j + 1]):
            continue
        lo_k = min(range(a, j + 1), key=lambda i: S.c[i])
        if S.c[lo_k] <= 0 or S.c[j] / S.c[lo_k] - 1 < CLIMAX_ADV:
            continue
        up = S.c[j] / S.c[j - 1] - 1
        if any(S.c[i] / S.c[i - 1] - 1 > up for i in range(max(1, lo_k + 1), j)):
            continue
        gap = S.o[j] / S.c[j - 1] - 1
        best = {"fam": "climax", "k": j, "run_pct": round(100 * run, 1), "up_pct": round(100 * up, 1),
                "adv_pct": round(100 * (S.c[j] / S.c[lo_k] - 1), 1), "low_d": S.t(lo_k),
                "gap_pct": round(100 * gap, 1) if gap >= CLIMAX_GAP else None}
    return best


def latest_breakout(areas: dict, idx: dict) -> Optional[int]:
    """The latest bull breakout on the chart: the pattern area's breakout_d (current pattern or a past base), any level."""
    ks = []
    for m in (areas or {}).get("pattern") or []:
        det = m.get("detail") or {}
        if m.get("type") in ("box", "bowl", "w", "line") and det.get("breakout_d") in idx and m.get("role") != "bear":
            ks.append(idx[det["breakout_d"]])
    return max(ks) if ks else None


def largest_down(S, arts: list, bk: Optional[int], mkt: Optional[dict] = None) -> Optional[dict]:
    k = S.n - 1
    if bk is None or k - bk < DOWN_AFTER or bk < k - LOOK + 1:
        return None
    best = None
    for j in range(bk + 1, k + 1):
        if S.c[j - 1] <= 0 or j in arts:
            continue
        chg = S.c[j] / S.c[j - 1] - 1
        if best is None or chg < best[1]:
            best = (j, chg)
    if best is None:
        return None
    j, chg = best
    adr = C.adr_pct_at(S.h, S.l, j - 1) if j >= 1 else None
    if -chg < DOWN_MIN or (adr is not None and -100 * chg < adr):
        return None
    vm = C.vol_mult(S, j)
    if vm is None or vm < DOWN_VOL:
        return None
    if mkt:                                                 # r19 B4: not on a market-wide selloff day
        m1, m0 = mkt.get(S.t(j)), mkt.get(S.t(j - 1))
        if m1 and m0:
            mchg = m1 / m0 - 1
            if mchg < 0 and chg > DOWN_VS_MKT * mchg:
                return None
    return {"fam": "down", "k": j, "chg_pct": round(100 * chg, 1), "vol_x": round(vm, 1) if vm else None,
            "breakout_d": S.t(bk)}


def far_over_200(S, arts: list) -> Optional[dict]:
    k = S.n - 1
    r = [None if S.s200[j] is None or S.s200[j] <= 0 or not _clean_at(arts, j, SPLIT_LOOK) else S.c[j] / S.s200[j] - 1
         for j in range(S.n)]
    best = None
    for j in range(max(1, k - LOOK + 1), k + 1):
        if r[j] is None or r[j] < FAR_200:
            continue
        i = j - 1
        while i >= 0 and r[i] is not None and r[i] >= FAR_RESET:
            if r[i] >= FAR_200:
                break
            i -= 1
        if i >= 0 and r[i] is not None and r[i] >= FAR_200:
            continue                                # not the first close of its run
        best = {"fam": "far", "k": j, "pct": int(round(100 * r[j]))}
    if best is None:
        return None
    j = best["k"]
    if any(r[i] is not None and r[i] < FAR_RESET for i in range(j, k + 1)):
        return None                                 # that run ended (a later one would have been found)
    pk = max(range(j, k + 1), key=lambda i: r[i] if r[i] is not None else -1)
    best.update({"peak_pct": int(round(100 * r[pk])), "peak_d": S.t(pk), "now_pct": int(round(100 * (r[k] or 0)))})
    return best


def late_stage(S, areas: dict, idx: dict) -> Optional[dict]:
    k = S.n - 1
    best = None
    for m in (areas or {}).get("pattern") or []:
        det = m.get("detail") or {}
        n = det.get("base_count")
        if m.get("type") not in ("box", "bowl", "w", "line") or not isinstance(n, int) or n < LATE_BASE:
            continue
        if m.get("role") == "bear":
            continue
        d = det.get("breakout_d") or det.get("start")
        if d not in idx or idx[d] < k - LOOK + 1:
            continue
        if best is None or idx[d] > best["k"]:
            best = {"fam": "late", "k": idx[d], "count": n, "name": det.get("full_name") or det.get("name"),
                    "label": m.get("label"), "broke": det.get("breakout_d"), "current": bool(det.get("current"))}
    return best


# ---- words ---------------------------------------------------------------------------------------------------------------

def _ordinal(n: int) -> str:
    suf = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return "%d%s" % (n, suf)


def _fit(head: str, bits: list, cap: int = K.HOVER_TEXT_MAX) -> str:
    out = head
    for b in bits:
        if len(out) + 1 + len(b) <= cap:
            out = out + " " + b
    return out[:cap]


def words(e: dict, S, ref: Optional[str]) -> tuple:
    """(hover title, hover text, fact-row text) for one event."""
    d = C.md(S.t(e["k"]), ref=ref)
    f = e["fam"]
    if f == "fifty":
        text = _fit("First close under the 50-day in %d sessions, on %.1fx the 50-day volume:" % (e["run"], e["vol_x"]),
                    ["the heaviest down-day volume since %s." % C.md(e["since"], ref=ref)])
        fact = "50-day break %s on the heaviest volume of the run" % d
    elif f == "tenweek":
        text = "Weekly close under the 10-week line (%s) after %d weeks over it." % (C.px(e["ma"]), e["weeks"])
        fact = "10-week line break, week of %s" % d
    elif f == "climax":
        bits = ["%s was the largest up day since the %s low (%+.1f%%)." % (d, C.md(e["low_d"], ref=ref), e["up_pct"])]
        if e.get("gap_pct") is not None:
            bits.append("It opened %+.1f%% over the prior close." % e["gap_pct"])
        text = _fit("Up %d%% in %d sessions to a new high, %d%% off the low." % (
            round(e["run_pct"]), CLIMAX_BARS, round(e["adv_pct"])), bits)
        fact = "Climax run: +%d%% in %d sessions to %s" % (round(e["run_pct"]), CLIMAX_BARS, d)
    elif f == "down":
        vol = " on %.1fx the 50-day volume" % e["vol_x"] if e.get("vol_x") else ""
        text = "Largest down day since the %s breakout: %.1f%%%s." % (C.md(e["breakout_d"], ref=ref), e["chg_pct"], vol)
        fact = "Largest down day since the %s breakout: %.1f%% on %s" % (C.md(e["breakout_d"], ref=ref), e["chg_pct"], d)
    elif f == "far":
        text = "Closed %d%% over the 200-day on %s." % (e["pct"], d)
        if e["peak_d"] != S.t(e["k"]):
            text += " Peak %d%% on %s." % (e["peak_pct"], C.md(e["peak_d"], ref=ref))
        text += " Now %d%% over." % e["now_pct"]
        fact = "%d%% over the 200-day" % e["now_pct"]
    else:
        where = ", broke out %s" % C.md(e["broke"], ref=ref) if e.get("broke") else ", forming"
        text = _fit("%s base of the advance (%s%s)." % (_ordinal(e["count"]), e.get("label") or e.get("name") or "base",
                                                        where),
                    ["The count restarts when a base undercuts the prior base's low or after a 15%+ market drop."])
        fact = "Late-stage base: the %s since the count began" % _ordinal(e["count"])
    title = ("%s %s" % (LABEL[f], d))[:K.HOVER_TITLE_MAX]
    return title, text[:K.HOVER_TEXT_MAX], fact


# ---- the block -----------------------------------------------------------------------------------------------------------

def events(S, areas: dict, mkt: Optional[dict] = None) -> list:
    """Every family's latest event, strongest first: [{fam, k, live, ...}]. Pure."""
    if S.n < 60:
        return []
    k = S.n - 1
    idx = S.idx()
    arts = artefacts(S)
    out = []
    for e in (fifty_break(S, arts), ten_week_break(S, arts), climax_run(S, arts, catalyst_days(areas)),
              largest_down(S, arts, latest_breakout(areas, idx), mkt), late_stage(S, areas, idx), far_over_200(S, arts)):
        if e is None:
            continue
        if e["fam"] == "far":
            e["live"] = e["now_pct"] >= int(100 * FAR_LIVE)
        elif e["fam"] == "late":
            e["live"] = e["current"] or k - e["k"] <= LIVE
        elif e["fam"] in ("down", "fifty"):
            # damage is live while price has not taken it back: no close since over the close before the drop
            j = e["k"]
            e["live"] = k - j <= LIVE and max(S.c[j:k + 1]) <= S.c[j - 1]
        else:
            e["live"] = k - e["k"] <= LIVE
        out.append(e)
    out.sort(key=lambda e: (not e["live"], SEVERITY.index(e["fam"]), -e["k"]))
    return out


def place(evs: list, cycle_marks: list, ladder: list) -> tuple:
    """(the sens level for each event, in order, None = no room; {cycle mark id: its new sens, or None = not shipped}).
    The first live event at its home level, the next live ones at 4, the rest at 5. The cycle ladder holds at every
    level: where a level is full, the OLDEST cycle mark that first shows at that level (level 4-5 history the declutter
    rule moved up) steps up one level to make room, and off level 5 it is not shipped. A mark at the default level or
    under is never moved, and nothing a level shows is hidden by a higher one."""
    top = C.SENS_LEVELS
    sens = {m["id"]: K.sens_of(m) for m in cycle_marks}
    order = {m["id"]: (m.get("d0") or "", m.get("priority", 0)) for m in cycle_marks}
    movable = {m["id"] for m in cycle_marks if (m.get("detail") or {}).get("kind") != "health"}
    changes: dict = {}

    def make_room(lv) -> bool:
        trial, ch = dict(sens), {}
        for x in range(lv, top + 1):
            n = sum(1 for v in trial.values() if v is not None and v <= x) + 1
            if n <= ladder[x - 1]:
                continue
            if x <= C.SENS_DEFAULT:
                return False
            cand = sorted((i for i, v in trial.items() if v == x and i in movable), key=lambda i: order[i])
            if not cand:
                return False
            trial[cand[0]] = x + 1 if x < top else None
            ch[cand[0]] = trial[cand[0]]
        sens.update(trial)
        changes.update(ch)
        return True

    out, first, n = [], True, 0
    for e in evs:
        want = (HOME[e["fam"]] if first else 4) if e["live"] else top
        if e["live"]:
            first = False
        got = None
        for lv in range(want, top + 1):
            if make_room(lv):
                got = lv
                break
        if got is not None:
            n += 1
            sens["health:%d" % n] = got
        out.append(got)
    return out, changes


def build(S, ctx, areas: dict) -> dict:
    """{"marks": [cycle marker], "events": [...], "item": fact-row text or None, "moved": {cycle mark id: new sens or
    None}}. Pure; compose appends the marks to the cycle area (applying `moved` to the level 4-5 history) and the item
    to the fact row."""
    mkt = ((getattr(ctx, "opts", None) or {}).get("market") or {}).get("closes")    # r19 B4: SPY's held closes
    evs = events(S, areas, mkt if isinstance(mkt, dict) else None)
    levels, moved = place(evs, (areas or {}).get("cycle") or [], C.BUDGET["sens"]["cycle"])
    marks, kept, item = [], [], None
    for e, lv in zip(evs, levels):
        title, text, fact = words(e, S, ctx.asof)
        e = dict(e, d=S.t(e["k"]), sens=lv)
        kept.append({x: y for x, y in e.items() if x != "k"})
        if lv is None:
            continue
        if item is None and e["live"] and lv <= C.SENS_DEFAULT and not C.check(fact):
            item = fact
        d = S.t(e["k"])
        det = {x: y for x, y in e.items() if x not in ("k", "sens")}
        det["kind"] = "health"
        m = K.mark("cycle", "marker", "bear", LABEL[e["fam"]], anchors=(d, "health", e["fam"]),
                   priority=PRIORITY[e["fam"]], status="confirmed", hover_title=title, hover_text=text,
                   detail=det, price=S.h[e["k"]], d0=d, at="high")
        m["sens"] = lv
        marks.append(m)
    return {"marks": marks, "events": kept, "item": item, "moved": moved}
