"""Chart IQ v6 contract: the ONE mark shape and the ONE payload shape the overlay renders (BUILD-PLAN 1.3), and validate().

The engine owns WHAT is drawn (selection, rank, label words, hover words, yields_to); the client owns HOW (colour, dash,
width, placement, applying `budget`). Vocabulary, budget and style live in common.py; this file imports them and
restates nothing. Tests assert against this file.
"""
from __future__ import annotations

import json
import re
from typing import Optional

from . import common as C

TYPES = ("level", "band", "line", "channel", "box", "bowl", "w", "pivot", "marker")
ROLES = ("support", "resistance", "pivot", "bull", "bear", "neutral")
STATUSES = ("active", "forming", "broken", "partial", "confirmed", "pending")
TONES = ("up", "down", "sideways")
CYCLE_TONES = ("bull", "bear", "neutral")

# which mark types each area may emit
AREA_TYPES = {
    "sr": ("level", "band"),
    "trend": ("line", "channel"),
    "pattern": ("box", "bowl", "w", "pivot", "marker", "line"),    # v7 additive: "line" = a past base's outline
    "candle": ("marker",),
    "cycle": ("marker",),
    "gap": ("band",),
    "ref": ("line", "level"),      # r19 B3: an AVWAP curve (pts, one per session) and a weekly level
    "concepts": ("marker",),       # r19 B7: the traders' named setups + IBD / Market School signals (v6/concepts.py)
}
TAG_TYPES = {("sr", "level"), ("sr", "band"), ("pattern", "pivot"),      # C7: the tag column is S/R + pivot ...
             ("ref", "level")}                                           # ... and (r19 B3) the weekly levels, tagged W

READ_LINE_MAX = 90
HOVER_TITLE_MAX = 48
HOVER_TEXT_MAX = 160
MARK_KEYS = ("id", "area", "type", "role", "label", "tag", "priority", "status", "yields_to", "price", "lo", "hi", "d0",
             "d_fill", "d1", "pts", "pts2", "dash", "ext_to", "at", "hover", "detail",
             "sens")          # v6.13: the lowest sensitivity level (1-5) the mark shows at; compose stamps every mark
PAYLOAD_KEYS = ("engine", "version", "ui_version", "ticker", "asof", "window", "bars", "read_line", "trend_state",
                "cycle_now", "candle_now", "notes", "card", "budget", "series", "areas", "validated")
OPTIONAL_PAYLOAD_KEYS = ("requested", "built_s", "debug", "notice", "context",   # context: v6/context.py (pipeline)
                         "plan",                                                 # plan: v6/plan.py (compose, after the areas)
                         "facts")                                                # facts: v6/facts.py (r19 B1 fact row)

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def mark(area: str, type: str, role: str, label: str, *, id: Optional[str] = None, anchors: tuple = (), priority: int = 50,
         status: str = "active", tag: Optional[bool] = None, yields_to=None, hover_title: str = "", hover_text: str = "",
         detail: Optional[dict] = None, **geom) -> dict:
    """Build one Mark. Geometry goes in **geom (price, lo, hi, d0, d_fill, d1, pts, pts2, dash, ext_to, at); prices are
    rounded with common.rp and pts given as [(date, price), ...] or [{"d","p"}, ...]. `id` defaults to
    common.mark_id(area, *anchors). `tag` defaults to True for S/R and the pivot, False otherwise."""
    if id is None:
        if not anchors:
            raise ValueError("mark(): give id= or anchors=")
        id = C.mark_id(area, *anchors)
    m = {"id": id, "area": area, "type": type, "role": role, "label": label,
         "tag": ((area, type) in TAG_TYPES) if tag is None else bool(tag),
         "priority": int(priority), "status": status, "yields_to": list(yields_to or []),
         "hover": {"title": hover_title or label, "text": hover_text}, "detail": dict(detail or {})}
    for key in ("price", "lo", "hi"):
        if geom.get(key) is not None:
            m[key] = C.rp(geom[key])
    for key in ("d0", "d_fill", "d1", "ext_to", "at"):
        if key in geom:
            m[key] = geom[key]
    if geom.get("dash") is not None:
        m["dash"] = bool(geom["dash"])
    for key in ("pts", "pts2"):
        if geom.get(key) is not None:
            m[key] = [p if isinstance(p, dict) else {"d": p[0], "p": C.rp(p[1])} for p in geom[key]]
    unknown = set(geom) - {"price", "lo", "hi", "d0", "d_fill", "d1", "ext_to", "at", "dash", "pts", "pts2"}
    if unknown:
        raise ValueError("mark(): unknown geometry %s" % sorted(unknown))
    return m


def _num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and abs(x) != float("inf")


def validate_mark(m, asof: Optional[str] = None, dates: Optional[set] = None) -> list:
    """Problems with one mark (empty list = valid). `asof` bounds every date; `dates` (the bar dates) when given
    requires every anchor date to be a real session."""
    if not isinstance(m, dict):
        return ["mark is not a dict: %r" % (m,)]
    p = []
    mid = m.get("id")
    who = "mark %r" % mid
    if not isinstance(mid, str) or ":" not in mid:
        p.append("%s: id must be 'area:anchor'" % who)
    area = m.get("area")
    if area not in C.AREAS:
        return p + ["%s: unknown area %r" % (who, area)]
    if isinstance(mid, str) and not mid.startswith(area + ":"):
        p.append("%s: id must start with %r" % (who, area + ":"))
    extra = set(m) - set(MARK_KEYS)
    if extra:
        p.append("%s: unknown keys %s" % (who, sorted(extra)))
    typ = m.get("type")
    if typ not in AREA_TYPES[area]:
        p.append("%s: type %r not allowed for %s %s" % (who, typ, area, AREA_TYPES[area]))
    if m.get("role") not in ROLES:
        p.append("%s: role %r" % (who, m.get("role")))
    if m.get("status") not in STATUSES:
        p.append("%s: status %r" % (who, m.get("status")))
    pr = m.get("priority")
    if not (isinstance(pr, int) and not isinstance(pr, bool) and 0 <= pr <= 100):
        p.append("%s: priority %r not an int 0-100" % (who, pr))
    if "sens" in m:
        sv = m["sens"]
        if not (isinstance(sv, int) and not isinstance(sv, bool) and 1 <= sv <= C.SENS_LEVELS):
            p.append("%s: sens %r not an int 1-%d" % (who, sv, C.SENS_LEVELS))
    tag = m.get("tag")
    if not isinstance(tag, bool):
        p.append("%s: tag must be bool" % who)
    elif tag and (area, typ) not in TAG_TYPES:
        p.append("%s: only S/R and the pivot go in the tag column (C7)" % who)
    y = m.get("yields_to")
    if not isinstance(y, list) or not all(isinstance(s, str) for s in y):
        p.append("%s: yields_to must be a list of ids" % who)
    p += ["%s: %s" % (who, s) for s in C.label_ok(area, m.get("label"))]
    hv = m.get("hover")
    if not isinstance(hv, dict) or not isinstance(hv.get("title"), str) or not hv.get("title"):
        p.append("%s: hover.title required" % who)
    else:
        if len(hv["title"]) > HOVER_TITLE_MAX:
            p.append("%s: hover.title over %d chars" % (who, HOVER_TITLE_MAX))
        txt = hv.get("text", "")
        if not isinstance(txt, str):
            p.append("%s: hover.text must be text" % who)
        elif len(txt) > HOVER_TEXT_MAX:
            p.append("%s: hover.text over %d chars" % (who, HOVER_TEXT_MAX))
        p += ["%s: hover: %s" % (who, s) for s in C.check(hv["title"]) + C.check(txt if isinstance(txt, str) else "")]
    if "detail" in m and not isinstance(m["detail"], dict):
        p.append("%s: detail must be a dict" % who)

    def date_ok(key, d):
        if d is None:
            return
        if not isinstance(d, str) or not _DATE.match(d):
            p.append("%s: %s %r is not YYYY-MM-DD" % (who, key, d))
        elif asof and d > asof:
            p.append("%s: %s %s is after the as-of %s (lookahead)" % (who, key, d, asof))
        elif dates is not None and d not in dates:
            p.append("%s: %s %s is not a session" % (who, key, d))

    for key in ("d0", "d_fill", "d1", "ext_to"):
        date_ok(key, m.get(key))
    for key in ("price", "lo", "hi"):
        if key in m and not (_num(m[key]) and m[key] > 0):
            p.append("%s: %s %r must be a positive number" % (who, key, m[key]))
    for key in ("pts", "pts2"):
        if key in m:
            pts = m[key]
            if not isinstance(pts, list) or not all(isinstance(q, dict) and _num(q.get("p")) for q in pts):
                p.append("%s: %s must be [{d, p}]" % (who, key))
            else:
                for q in pts:
                    date_ok(key, q.get("d"))
                if [q["d"] for q in pts if isinstance(q.get("d"), str)] != sorted(q["d"] for q in pts
                                                                                  if isinstance(q.get("d"), str)):
                    p.append("%s: %s dates must ascend" % (who, key))

    # geometry each type needs
    need = {"level": ("price", "d0"), "pivot": ("price", "d0"), "band": ("lo", "hi", "d0"), "line": ("pts",),
            "channel": ("pts", "pts2"), "box": ("pts",), "bowl": ("pts",), "w": ("pts",), "marker": ("d0", "at")}
    for key in need.get(typ, ()):
        if m.get(key) is None:
            p.append("%s: %s needs %s" % (who, typ, key))
    if typ == "band" and _num(m.get("lo")) and _num(m.get("hi")) and m["lo"] > m["hi"]:
        p.append("%s: band lo > hi" % who)
    if typ in ("line", "channel", "box") and isinstance(m.get("pts"), list) and len(m["pts"]) < 2:
        p.append("%s: %s needs at least 2 pts" % (who, typ))
    if typ == "channel" and isinstance(m.get("pts2"), list) and len(m["pts2"]) < 2:
        p.append("%s: channel needs at least 2 pts2" % who)
    if typ == "bowl" and isinstance(m.get("pts"), list) and len(m["pts"]) < 3:
        p.append("%s: bowl needs at least 3 pts" % who)
    if typ == "w" and isinstance(m.get("pts"), list) and len(m["pts"]) != 5:
        p.append("%s: w needs exactly 5 pts" % who)
    if typ == "marker" and m.get("at") not in ("low", "high"):
        p.append("%s: marker at must be low|high" % who)
    return p


def sens_of(m) -> int:
    """A mark's sensitivity level; a mark without one (an area's raw output, an older payload) is the default level."""
    sv = m.get("sens") if isinstance(m, dict) else None
    return sv if isinstance(sv, int) and not isinstance(sv, bool) else C.SENS_DEFAULT


def area_cap(area: str, marks: list, budget: Optional[dict] = None) -> list:
    """Problems with one area's count against the desktop budget (trend v7: up to the cap, at most 2 channels).
    v6.13: the budget binds the marks shown at the default level (sens <= 3); the weaker sens 4-5 marks ride on top, at
    most the level-5 ladder (BUDGET['sens']) in all."""
    b = budget or C.BUDGET
    cap = b["desktop"][area]
    p = []
    total = len(marks)
    marks = [m for m in marks if sens_of(m) <= C.SENS_DEFAULT]
    if len(marks) > cap:
        p.append("%s: %d marks over the budget of %d" % (area, len(marks), cap))
    top = max(cap, (b.get("sens") or C.BUDGET["sens"])[area][-1])
    if total > top:
        p.append("%s: %d marks over the level-5 ceiling of %d" % (area, total, top))
    if area == "trend":
        ch = sum(1 for m in marks if isinstance(m, dict) and m.get("type") == "channel")
        ln = sum(1 for m in marks if isinstance(m, dict) and m.get("type") == "line")
        if ch > 2:
            p.append("trend: at most 2 channels (got %d channels, %d lines)" % (ch, ln))
    return p


def validate(payload) -> list:
    """Every problem with a payload (empty list = valid). The composer sets `validated` from this; the contract test
    calls it on every fixture payload."""
    if not isinstance(payload, dict):
        return ["payload is not a dict"]
    p = []
    if "error" in payload:
        return ["payload is an error: %r" % payload.get("error")]
    missing = [k for k in PAYLOAD_KEYS if k not in payload]
    if missing:
        p.append("missing keys %s" % missing)
    extra = set(payload) - set(PAYLOAD_KEYS) - set(OPTIONAL_PAYLOAD_KEYS)
    if extra:
        p.append("unknown keys %s" % sorted(extra))
    if payload.get("engine") != "v6":
        p.append("engine must be 'v6'")
    asof = payload.get("asof")
    if not (isinstance(asof, str) and _DATE.match(asof)):
        p.append("asof %r" % asof)
        asof = None
    bars = payload.get("bars") or []
    dates = {b["t"] for b in bars if isinstance(b, dict) and "t" in b} or None
    if bars and asof and bars[-1].get("t") != asof:
        p.append("asof %s is not the last bar %s" % (asof, bars[-1].get("t")))
    w = payload.get("window")
    if not (isinstance(w, list) and len(w) == 2 and all(isinstance(x, str) for x in w) and w[0] <= w[1]):
        p.append("window must be [first, last] dates")
    rl = payload.get("read_line")
    if not isinstance(rl, str):
        p.append("read_line must be text")
    else:
        if len(rl) > READ_LINE_MAX:
            p.append("read_line over %d chars: %r" % (READ_LINE_MAX, rl))
        p += ["read_line: %s" % s for s in C.check(rl)]
    ts = payload.get("trend_state")
    if not (isinstance(ts, dict) and ts.get("tone") in TONES and ts.get("label") == C.TREND_LABEL.get(ts.get("tone"))):
        p.append("trend_state %r" % (ts,))
    cn = payload.get("cycle_now")
    if cn is not None:
        if not (isinstance(cn, dict) and isinstance(cn.get("phase"), str) and isinstance(cn.get("line", ""), str)
                and cn.get("tone") in CYCLE_TONES):
            p.append("cycle_now %r" % (cn,))
        else:
            p += ["cycle_now: %s" % s for s in C.check(cn.get("phase")) + C.check(cn.get("line"))]
            if cn.get("state") is not None:
                if not isinstance(cn["state"], str):
                    p.append("cycle_now.state %r" % (cn["state"],))
                else:
                    p += ["cycle_now.state: %s" % s for s in C.check(cn["state"])]
    kn = payload.get("candle_now")
    if kn is not None:
        if not (isinstance(kn, dict) and isinstance(kn.get("text"), str)):
            p.append("candle_now %r" % (kn,))
        else:
            p += ["candle_now: %s" % s for s in C.check(kn["text"])]
    notes = payload.get("notes")
    if not isinstance(notes, list):
        p.append("notes must be a list")
    else:
        for s in notes:
            p += ["notes: %s" % x for x in C.check(s)]
    card = payload.get("card")
    if not isinstance(card, dict):
        p.append("card must be a dict")
    else:
        for k, v in card.items():
            for s in (v if isinstance(v, list) else [v]):
                if isinstance(s, str):
                    p += ["card.%s: %s" % (k, x) for x in C.check(s)]
    if payload.get("plan") is not None:
        p += ["plan: %s" % x for x in validate_plan(payload["plan"])]
    fa = payload.get("facts")
    if fa is not None:                            # r19 B1: the fact row's words pass the same guard as every member text
        items = fa.get("items") if isinstance(fa, dict) else None
        if not isinstance(items, list):
            p.append("facts.items must be a list")
        else:
            for it in items:
                if not (isinstance(it, dict) and isinstance(it.get("key"), str) and isinstance(it.get("text"), str)):
                    p.append("facts item %r" % (it,))
                else:
                    p += ["facts.%s: %s" % (it["key"], x) for x in C.check(it["text"])]
    try:                                          # the router returns this dict through a JSON encoder
        json.dumps(payload, allow_nan=False)
    except (TypeError, ValueError) as e:
        p.append("payload is not JSON-safe: %s" % e)
    budget = payload.get("budget")
    if budget != C.BUDGET:
        p.append("budget must be common.BUDGET")
        budget = C.BUDGET
    ser = payload.get("series")
    if not isinstance(ser, dict):
        p.append("series must be a dict")
    areas = payload.get("areas")
    if not (isinstance(areas, dict) and set(areas) == set(C.AREAS)):
        p.append("areas must have exactly %s" % (C.AREAS,))
        return p
    seen = {}
    for area in C.AREAS:
        marks = areas[area]
        if not isinstance(marks, list):
            p.append("areas.%s must be a list" % area)
            continue
        p += area_cap(area, marks, budget)
        for m in marks:
            p += validate_mark(m, asof, dates)
            if isinstance(m, dict):
                if m.get("area") != area:
                    p.append("mark %r sits under areas.%s but says area %r" % (m.get("id"), area, m.get("area")))
                if m.get("id") in seen:
                    p.append("duplicate id %r" % m.get("id"))
                seen[m.get("id")] = m
    for m in seen.values():
        for t in m.get("yields_to") or []:
            if isinstance(t, str) and t == m.get("id"):
                p.append("mark %r yields to itself" % t)
    if payload.get("validated") is not (not p):
        if p:
            if payload.get("validated") is True:
                p.append("validated is true on an invalid payload")
        else:
            p.append("validated must be true on a valid payload")
    return p


# ------------------------------------------------------------------------------------------------------------- plan
# The plan card ("the chart's levels", owner ruling D1 12/08) is the ONE place stop / size / position / ATR words may
# appear: it is a separate card, never mark text. Odds, win rates, scores, targets, "EP" and persona names stay banned.
PLAN_ALLOWED = ("stop", "size", "position", "ATR", "R multiple")
PLAN_STATUSES = ("trigger", "no trigger")
PLAN_SOURCES = ("pivot", "day high", "setup", "trigger level", "candle", "pullback",   # pullback: r15 H3
                "avwap")                                                               # r19 B3: AVWAP reclaim
PLAN_STOP_KINDS = ("tight", "structure")
PLAN_RISK_MAX = 2.0           # UCT: never more than 2% of the account on one trade


def plan_text_ok(s) -> list:
    """The text guard for plan strings: common.check minus the words the plan card is allowed to say."""
    return [x for x in C.check(s) if not any("(%s)" % w in x for w in PLAN_ALLOWED)]


def validate_plan(plan) -> list:
    """Problems with payload["plan"] (v6/plan.py). Numbers are positive, a trigger has a tight stop under it, the risk
    stays at or under 2%, and every string passes plan_text_ok."""
    if not isinstance(plan, dict):
        return ["not a dict"]
    p = []
    if plan.get("status") not in PLAN_STATUSES:
        p.append("status %r" % plan.get("status"))
    if plan.get("side") != "long":
        p.append("side must be 'long'")
    r = plan.get("risk_pct")
    if not (_num(r) and 0 <= r <= PLAN_RISK_MAX) or plan.get("max_risk_pct") != PLAN_RISK_MAX:
        p.append("risk_pct %r / max_risk_pct %r (at most %s)" % (r, plan.get("max_risk_pct"), PLAN_RISK_MAX))
    t = plan.get("trigger")
    stops = plan.get("stops")
    if not isinstance(stops, list):
        p.append("stops must be a list")
        stops = []
    if plan.get("status") == "trigger":
        if not (isinstance(t, dict) and _num(t.get("price")) and t["price"] > 0 and t.get("source") in PLAN_SOURCES):
            p.append("trigger %r" % (t,))
        elif not any(isinstance(s, dict) and s.get("kind") == "tight" for s in stops) and not plan.get("stop_note"):
            p.append("a trigger needs its tight stop (or a stop_note saying why there is none)")
    elif t is not None or stops:
        p.append("no trigger: trigger and stops must be empty (never invent one)")
    for s in stops:
        if not (isinstance(s, dict) and s.get("kind") in PLAN_STOP_KINDS and _num(s.get("price")) and s["price"] > 0
                and _num(s.get("pct")) and s["pct"] >= 0 and _num(s.get("position_pct"))):
            p.append("stop %r" % (s,))
        elif isinstance(t, dict) and _num(t.get("price")) and s["price"] > t["price"]:
            p.append("stop %s over the trigger %s" % (s["price"], t["price"]))

    def walk(x, path):
        if isinstance(x, str):
            p.extend("%s: %s" % (path, e) for e in plan_text_ok(x))
        elif isinstance(x, dict):
            for k, v in x.items():
                walk(v, "%s.%s" % (path, k))
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, "%s[%d]" % (path, i))

    walk(plan, "plan")
    return p


def assert_valid(payload) -> None:
    probs = validate(payload)
    if probs:
        raise ValueError("invalid Chart IQ v6 payload:\n  " + "\n  ".join(probs[:40]))
