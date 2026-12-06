"""`present`: the MEMBER answer for a study (design §2.2). Never model-facing: the envelope that carries it is
model-isolated (the gateway stamps it), and the model gets only `policy.project_for_model` / `policy.note_for_model`.

* Templates live in `templates.json` (DRAFT, UNSIGNED: AUDIT + owner sign them before arming, Q-A5). A placeholder is
  `{<op>.<name>}`: a count of the first step with that operator, then its argument, then (for `tickers`) the symbols
  of a tickerList. A line with an unresolved placeholder is dropped, never printed with a gap.
* Tables: at most 50 rows shown per table (60 for events), with `page: {rows, of}`; the rest stays in the store.
* The header names the sources the member already knows (no vendor) and each result's as-of where it has one.
"""
from __future__ import annotations

import functools
import json
import re
from pathlib import Path
from typing import Optional

from api.services.uct_agent.study import display as D  # noqa: F401 — member display (labels, formats)

TEMPLATES_PATH = Path(__file__).resolve().parent / "templates.json"
DEFAULT_TEMPLATE = "tables.v1"
SHOWN_ROWS = {"events": 60}
DEFAULT_SHOWN = 50
#: {op.name} = the first step with that operator; {op.K.name} = its K-th step (1-9)
_PH = re.compile(r"\{([a-z_]+)(?:\.([1-9]))?\.([a-z_]+)\}")


@functools.lru_cache(maxsize=1)
def templates() -> dict:
    return json.loads(TEMPLATES_PATH.read_text(encoding="utf-8"))["templates"]


def check_template(tid, ops: list) -> Optional[str]:
    t = templates().get(tid) if isinstance(tid, str) else None
    if t is None:
        return f"unknown summary template; {fitting_templates(ops)}"
    missing = [o for o in t["requires"] if o not in ops]
    return (f"summary {tid} needs a step of {', '.join(missing)}; {fitting_templates(ops)}") if missing else None


def fitting_templates(ops: list) -> str:
    """The summary templates whose steps this plan HAS (most specific first; tables.v1 fits every plan), in words."""
    fit = sorted((k for k, t in templates().items() if t["requires"] and all(o in ops for o in t["requires"])),
                 key=lambda k: -len(templates()[k]["requires"]))
    return f"these steps fit {', '.join(fit + ['tables.v1'])}" if fit else "these steps fit tables.v1"


def _value(op: str, k: int, name: str, nodes: list, tables: dict):
    same = [n for n in nodes if n["op"].replace(".", "_") == op]       # {scan_run.total} names op `scan.run`
    node = same[k - 1] if len(same) >= k else None
    if node is None or node["status"] != "ok":
        return None
    if name in (node.get("counts") or {}):
        return node["counts"][name]
    if name == "tickers":
        t = tables.get(node["id"])
        return ", ".join(r["symbol"] for r in t.rows) if t is not None and t.type == "tickerList" and t.rows else None
    v = (node.get("args") or {}).get(name)
    return v if isinstance(v, (str, int)) and not isinstance(v, bool) else None


def summary(tid: str, nodes: list, tables: dict) -> list:
    out = []
    for line in templates()[tid]["lines"]:
        missing = False

        def fill(m):
            nonlocal missing
            v = _value(m.group(1), int(m.group(2) or 1), m.group(3), nodes, tables)
            if v is None:
                missing = True
                return ""
            return str(v)
        text = _PH.sub(fill, line)
        if not missing:
            out.append(text)
    return out


def page(table, node_id: str, ref: str) -> dict:
    """One shown table: its columns (with the member LABEL and display kind, display.py), its raw rows and the same
    rows as formatted CELLS (what the member reads: rounded by measure type, dates in words)."""
    from api.services.uct_agent.study import display as D
    cap = SHOWN_ROWS.get(table.type, DEFAULT_SHOWN)
    rows = table.rows[:cap]
    return {"id": node_id, "ref": ref, "type": table.type,
            "columns": [{**{k: c[k] for k in ("key", "type", "unit") if c.get(k) is not None},
                         "label": D.label(c), "fmt": D.fmt_kind(c)} for c in table.columns],
            "rows": [{c["key"]: r.get(c["key"]) for c in table.columns} for r in rows],
            "cells": D.cells(table, table.columns, rows),
            "page": {"rows": len(rows), "of": len(table.rows)}}


def proxy_lines(plan: dict) -> list:
    """One disclosure per DECLARED proxy (catalog.PROXIES) among the plan's series references, in plan order."""
    from api.services.uct_agent.study import anchors as A
    from api.services.uct_agent.study import catalog
    out, seen = [], set()
    refs = [ref for n in (plan or {}).get("nodes") or [] for ref in ((n or {}).get("in") or {}).values()]
    refs += [A.series_ref(a) for _side, a in A.anchors_of((plan or {}).get("dates"))]   # an anchor's series (default SPY)
    for ref in refs:
        if not isinstance(ref, dict):
            continue
        p = catalog.proxy_of(ref.get("ds"), ref.get("key"))
        if p is not None and p["symbol"] not in seen:
            seen.add(p["symbol"])
            out.append(f"Using {p['symbol']} ({p['what']}) as the {p['stands_for']} stand-in.")
    return out


def window_view(plan: dict, nodes: list, tables: dict, window: Optional[dict], src=None) -> Optional[dict]:
    """The window line (research-dates, #3820): the member's own dates in their terms ("Since 2015"), the events (or
    rows / periods) the study actually reported, and the sessions searched. Dates in words, never ISO keys.
    `window` is exec's {asked, used}; `used` falls back to the outcome table's own dated rows."""
    from api.services.uct_agent.study import display as D
    used = (window or {}).get("used")
    if not (isinstance(used, dict) and used.get("n") and used.get("first")):
        ds = [r["date"] for r in (src.rows if src is not None else []) if isinstance(r.get("date"), str)]
        used = {"kind": "events", "first": ds[0], "last": ds[-1], "n": len(ds)} if ds else None
    asked = D.asked_words(plan.get("dates"), (window or {}).get("anchors"))
    if used is None and not asked:
        return None
    order = ([n["id"] for n in nodes if tables.get(n["id"]) is not None and tables[n["id"]].type == "events"]
             + ([src] if src is not None else []))
    searched = None
    for x in order:
        t = x if not isinstance(x, str) else tables[x]
        w = t.meta.get("window_used")
        if isinstance(w, dict) and isinstance(w.get("from"), str) and isinstance(w.get("to"), str):
            searched = {"from": w["from"], "to": w["to"]}
            break
    noun = {"events": ("events", "event"), "periods": ("periods ending", "period"),
            "rows": ("rows dated", "row"), "analogs": ("similar sessions", "similar session")}.get(
        (used or {}).get("kind"), ("events", "event"))
    if used:
        n = used["n"]
        body = (f"{noun[0]} from {D.fmt_date(used['first'])} to {D.fmt_date(used['last'])}, "
                f"{n:,d} {noun[1]}{'s' if n != 1 else ''}")
    else:
        body = f"no {noun[1]}s in the dates studied"
    if searched:
        body += f" (searched {D.fmt_date(searched['from'])} to {D.fmt_date(searched['to'])})"
    text = (f"{asked}: {body}." if asked else f"{body[:1].upper()}{body[1:]}.")
    asked_to = ((window or {}).get("asked") or {}).get("to")
    if asked_to:
        text += (f" Each event inside the dates is measured over its full horizon, even where that runs past "
                 f"{D.fmt_date(asked_to)}.")
    out = {"text": text, "events": (used or {}).get("n") or 0}
    if used:
        out.update(first=used["first"], last=used["last"], kind=used.get("kind"))
    if searched:
        out["searched"] = searched
    return out


#: ALIGNMENT (multi-dataset research, JAN1 12-14): UCT's fixed words for how datasets were lined up, stated whenever a
#: plan reads two or more datasets. Rules only, never a value.
ALIGN_SESSION = ("Daily series are matched session by session on the NYSE trading calendar; a session where any of "
                 "them has no stored value is unknown, never filled, and is never an event.")
#: KNOWABILITY (2026-12-05): appended to ALIGN_SESSION (never a line of its own, so the card bound holds) when an
#: outcome step entered at the next close because its events come from data published after the close
ALIGN_AFTER_CLOSE = (" {src} is published after the close, so an outcome measured after one of its events starts at "
                     "the next session's close, never the event session's own.")
#: KNOWABILITY (K1 / K3, 2026-12-05): appended to ALIGN_SESSION like ALIGN_AFTER_CLOSE when a values_at / backward step
#: read a source published after the close at events known at the close (series_ops.read_before_close)
ALIGN_READ_BY_CLOSE = (" A {src} value read at an event is the one published by that event's close, the session before "
                       "it, never the event session's own.")
ALIGN_AS_OF = ("{src} values count from the first session on or after their release, never before, and become unknown "
               "once older than their staleness limit.")
ALIGN_FILING = ("Company results are placed in time by the day their SEC filing became public, never by the period end; "
                "each event is the first session after that filing day (a filing can land after the close), and a "
                "restated figure counts only from the filing that restated it.")
ALIGN_VALUES_AT = ("A value shown for an event is from that session, or the nearest earlier session with data, never a "
                   "later one.")
ALIGN_SPLIT = "Each event is grouped by the split condition as it stood on its own session, never by later data."
#: the card's bound on disclosure facts (window + proxies + alignment rules + an analog study's criteria) and on each
#: one's length; the browser's present.js STUDY_MAX_FACTS / STUDY_MAX_FACT_CHARS are the same numbers (pinned), and the
#: most a plan can produce fits under them (pinned), so no disclosure is ever cut
STUDY_MAX_FACTS = 20
STUDY_MAX_FACT_CHARS = 600


def alignment_lines(plan: dict, nodes: Optional[list] = None) -> list:
    """The alignment rules a plan's joins follow, in UCT's fixed words; [] when it reads fewer than two datasets.
    `nodes` (the run's step records): a rule bound to a step (filing dates, values_at, a split) is stated only when
    that step RAN (AUDIT-2 on #3864: a refused split grouped nothing, so its rule is never claimed)."""
    from api.services.uct_agent.study import catalog
    from api.services.uct_agent.study import plan as P
    steps = (plan or {}).get("nodes") or []
    ds = list(dict.fromkeys(d for n in steps for d in P.datasets_of(n)))
    if len(ds) < 2:
        return []
    specs = [s for s in (catalog.resolve(d) for d in ds) if s is not None]
    ran = None if nodes is None else {n.get("id") for n in nodes if n.get("status") == "ok"}
    steps_ran = [n for n in steps if ran is None or n.get("id") in ran]
    ops = {n.get("op") for n in steps_ran}
    out = []
    if any(s.alignment == "session" and s.grain in ("series", "panel") for s in specs):
        out.append(ALIGN_SESSION)
    for s in specs:
        if s.alignment == "as_of" and s.grain in ("series", "panel"):
            out.append(ALIGN_AS_OF.format(src=s.member_source_name))
    if "period_events" in ops:
        out.append(ALIGN_FILING)
    if "values_at" in ops:
        out.append(ALIGN_VALUES_AT)
    if any(n.get("op") == "stats" and "split" in (n.get("args") or {}) for n in steps_ran):
        out.append(ALIGN_SPLIT)
    return out


#: BREADTH THRUST (P3, 2026-12-04): the rule a thrust step used, in UCT's fixed words, stated with every answer. At most
#: TH_MAX_LINES (the first thrust leaf: its rule, and its EMA warm-up when it reads one), so the card bound holds.
TH_RULE = ("{what} as defined here: {rule}; the event is the session it reaches {b}, read from that session and "
           "earlier ones only.{floor}")
TH_GENERIC = "{label} ({universe}) rising from {a} or less to {b} or more within {n} session(s)"
TH_FLOOR = (" This {universe} measure starts on {first}; the dates asked start earlier, and no other universe stands "
            "in for it.")
TH_WARM = ("The {n}-session EMA starts after {n} stored sessions in a row: {w} session(s), at the start of the history "
           "and after any gap, are its warm-up and are never events.{seed}")
TH_SEED = (" Events from {start} on use an EMA seeded from stored sessions before {start}, all known on each event "
           "day.")
TH_TOO_FEW = "Only {n} thrust(s) had a complete window: too few to summarize. Each one is listed in the table."
THRUST_TOO_FEW = 5
TH_MAX_LINES = 2
UNIVERSE_WORDS = {"us": "US", "nyse": "NYSE", "nasdaq": "Nasdaq"}


def _num_words(v) -> str:
    """A threshold as the rule writes it: a whole number bare (80), a fraction to at least two places (0.40, 0.615)."""
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return str(v)
    if float(v).is_integer():
        return str(int(v))
    whole, frac = f"{v:.6f}".rstrip("0").split(".")
    return f"{whole}.{frac.ljust(2, '0')}"


def thrust_lines(th: dict, asked: Optional[dict]) -> list:
    """The thrust rule lines (first thrust leaf): the rule with its universe, and the EMA warm-up when it has one."""
    from api.services.uct_agent.study import display as D
    from api.services.uct_agent.study.ops import series_ops as SO
    leaf = th["leaves"][0]
    named = SO.NAMED_THRUSTS.get(th.get("name") or "")
    uni = UNIVERSE_WORDS.get(str(leaf.get("universe") or "").lower(), leaf.get("universe") or "this")
    start = (asked or {}).get("from")
    first = leaf.get("first")
    floor = (TH_FLOOR.format(universe=uni, first=D.fmt_date(first))
             if isinstance(start, str) and isinstance(first, str) and start < first else "")
    a, b = _num_words(leaf["v"][0]), _num_words(leaf["v"][1])
    rule = (named["rule"].format(universe=uni) if named else
            TH_GENERIC.format(label=leaf["label"], universe=uni, a=a, b=b, n=leaf["within"]))
    out = [TH_RULE.format(what=named["words"] if named else "Breadth thrust", rule=rule, b=b, floor=floor)]
    w = leaf.get("warmup")
    if isinstance(w, dict) and isinstance(w.get("n"), int):
        seed = (TH_SEED.format(start=D.fmt_date(start))
                if isinstance(start, str) and isinstance(first, str) and start > first else "")
        out.append(TH_WARM.format(n=w["n"], w=f"{w.get('sessions') or 0:,d}", seed=seed))
    return out[:TH_MAX_LINES]


def _thrust(nodes: list, tables: dict) -> Optional[dict]:
    """meta["thrust"] of the plan's first find step that ran with a thrust leaf, or None."""
    for n in nodes:
        t = tables.get(n["id"])
        if n.get("op") == "find" and n.get("status") == "ok" and t is not None and t.meta.get("thrust"):
            return t.meta["thrust"]
    return None


#: CALENDAR STUDIES (P3 seasonality, 2026-12-04): the rule lines, stated with every calendar_events answer. How many
#: there are depends on the plan's ARGS alone (calendar_line_count), so the card bound is checked from the plan.
CAL_WINDOW = ("Calendar rule: {rule}, on the NYSE trading calendar (its holidays and half-days, never weekday "
              "arithmetic). Each window is measured close to close, from the last session before it to its last "
              "session. {overlap} A window still running or starting before the stored history is counted and left "
              "out, never filled.{cut}")
CAL_NO_OVERLAP = "No two windows share a session, so the windows' outcomes do not overlap."
CAL_OVERLAP = "{n} window(s) share sessions with an earlier one, so those outcomes overlap."
CAL_POINT = ("Calendar rule: {rule}, on the NYSE trading calendar (never weekday arithmetic); {closed} of them in "
             "these dates were market holidays, with no session, and are not events.{cut} Each event is one session: "
             "an outcome measured over more sessions than the spacing between events overlaps the next one's, and "
             "UCT counts the overlapping events below (non_overlapping skips them).")
CAL_CUT = " {n} window(s) only partly inside the dates asked are left out, never measured over part of their sessions."
CAL_HALF = ("Half-days: {k} of the {n} {what} include a 1 pm early close (a shorter session, such as the day after "
            "Thanksgiving); it counts as one of the sessions, as the NYSE calendar holds it.")
CAL_YEARS = {"election": "Election years: a fixed rule, every year divisible by 4 (the US presidential election years, "
                         "such as 2008, 2012 and 2016).",
             "midterm": "Midterm years: a fixed rule, every even year not divisible by 4 (the US midterm election "
                        "years, such as 2010, 2014 and 2018)."}
CAL_HOLIDAY = ("{name} as the NYSE calendar holds it: when it falls on a weekend the market closes on the weekday it "
               "observes instead.{missing}")
CAL_HOLIDAY_MISSING = " {k} year(s) in these dates have no {name} closure, so no window."
CAL_ANY_HOLIDAY = ("Market holidays: the NYSE's scheduled holidays as its calendar holds them (observed on a weekday when "
                   "they fall on a weekend); unscheduled closures, such as Hurricane Sandy, are not counted as holidays.")


def calendar_line_count(args: dict) -> int:
    """How many calendar lines a calendar_events step states: the rule and the half-days, plus ONE line holding the
    year rule and / or the holiday rule when either applies. From the args alone."""
    from api.services.uct_agent.study.ops import calendar as CA
    return 2 + int(args.get("years", "all") != "all" or args.get("rule") in CA.HOLIDAY_RULES)


def calendar_lines(args: dict, cal: dict) -> list:
    """The calendar rule lines of one calendar_events step, in UCT's fixed words, with its counts (`cal` = the step's
    meta["calendar"] plus its overlap count). Rules and counts only, never a value."""
    from api.services.uct_agent.study.ops import calendar as CA
    cut = CAL_CUT.format(n=f"{cal['cut_by_dates']:,d}") if cal.get("cut_by_dates") else ""
    if cal.get("point"):
        out = [CAL_POINT.format(rule=cal["rule"], closed=f"{cal.get('closed_weekdays', 0):,d}", cut=cut)]
        what = "events"
    else:
        ov = int(cal.get("overlapping") or 0)
        out = [CAL_WINDOW.format(rule=cal["rule"], cut=cut,
                                 overlap=CAL_OVERLAP.format(n=f"{ov:,d}") if ov else CAL_NO_OVERLAP)]
        what = "windows"
    out.append(CAL_HALF.format(k=f"{cal.get('half_day_windows', 0):,d}", n=f"{cal.get('n', 0):,d}", what=what))
    rules = []
    if args.get("years", "all") != "all":
        rules.append(CAL_YEARS[args["years"]])
    if args.get("rule") in CA.HOLIDAY_RULES:
        if args.get("holiday") == CA.ANY_HOLIDAY:
            rules.append(CAL_ANY_HOLIDAY)
        else:
            name = CA.HOLIDAYS[args["holiday"]][0]
            k = cal.get("no_closure_years") or 0
            rules.append(CAL_HOLIDAY.format(name=name, missing=CAL_HOLIDAY_MISSING.format(k=f"{k:,d}", name=name)
                                            if k else ""))
    if rules:
        out.append(" ".join(rules))
    return out


#: R3 (live 2026-12-05: a crossing was asked, every session below was studied, and nothing said which): the EVENT
#: DEFINITION of the plan's first find that ran with a level / crossing condition, in fixed words from its args
EV_LINE = "Events: {cond}{episodes}{cooldown}."
EV_OPS = {"lt": "below {v}", "lte": "at or below {v}", "gt": "above {v}", "gte": "at or above {v}", "eq": "equal to {v}",
          "cross_below": "crossed below {v} (the session it went from at or above {v} to below)",
          "cross_above": "crossed above {v} (the session it went from at or below {v} to above)"}
EV_FIRST = "; the first session of each stretch the condition held"
EV_ALL = "; every session the condition held"
EV_COOLDOWN = "; at least {n} sessions apart"


def _series_words(ref) -> str:
    """A series reference in words: its key (US, SPY) and its field's catalog label."""
    from api.services.uct_agent.study import catalog
    if not isinstance(ref, dict):
        return "the earlier step's value"
    spec = catalog.resolve(ref.get("ds"))
    field = ref.get("field")
    field = field[0] if isinstance(field, list) and field else field
    try:
        f = next((x for x in (catalog._fields(spec) if spec is not None else ()) if getattr(x, "key", None) == field), None)
    except Exception:                       # noqa: BLE001 -- a label never breaks the card: the field key stands
        f = None
    label = str(getattr(f, "label", None) or field or "value").strip()
    n = (ref.get("params") or {}).get("n") if isinstance(ref.get("params"), dict) else None
    label = label.replace("(N)", f"({n})").replace("N-day", f"{n}-day") if n is not None else label
    key = ref.get("key") if isinstance(ref.get("key"), dict) else {}
    who = [UNIVERSE_WORDS.get(str(v).lower(), str(v)) if k == "universe" else str(v) for k, v in key.items()]
    return f"{' '.join(who)} {label}".strip()


def _cond_words(c, ins: dict, depth: int = 0) -> Optional[str]:
    if not isinstance(c, dict) or depth > 3:
        return None
    for k, joiner in (("all", " and "), ("any", " or ")):
        if k in c and isinstance(c[k], list):
            parts = [_cond_words(x, ins, depth + 1) for x in c[k]]
            return joiner.join(parts) if parts and all(parts) else None
    if "not" in c:
        inner = _cond_words(c["not"], ins, depth + 1)
        return f"not ({inner})" if inner else None
    op = c.get("op")
    if op == "between" and isinstance(c.get("v"), list) and len(c["v"]) == 2:
        what = f"between {_num_words(c['v'][0])} and {_num_words(c['v'][1])}"
    elif op in EV_OPS:
        what = EV_OPS[op].format(v=_num_words(c.get("v")))
    else:
        return None
    return f"{_series_words(ins.get(c.get('s')))} {what}"


def _has_cross(c) -> bool:
    if not isinstance(c, dict):
        return False
    subs = c.get("all") or c.get("any") or ([c["not"]] if "not" in c else [])
    return c.get("op") in ("cross_below", "cross_above") or any(_has_cross(x) for x in subs or [])


def event_line(nodes: list, plan: Optional[dict] = None) -> Optional[str]:
    """The first find step that RAN with a level or crossing condition (a named or thrust find states its own rule), as
    one fixed-words line: what an event is, which sessions of a stretch count, and the spacing. None otherwise."""
    for n in nodes:
        a = n.get("args") or {}
        if n.get("op") != "find" or n.get("status") != "ok" or "name" in a:
            continue
        pn = next((x for x in (plan or {}).get("nodes") or [] if x.get("id") == n.get("id")), {})
        cond = _cond_words(a.get("cond"), n.get("in") or pn.get("in") or {})
        if not cond:
            continue
        cross_only = _has_cross(a.get("cond")) and not ("all" in a["cond"] or "any" in a["cond"])
        eps = "" if cross_only else (EV_ALL if a.get("episodes") == "all" else EV_FIRST)
        cd = a.get("cooldown")
        m = re.fullmatch(r"(\d+)S", cd) if isinstance(cd, str) else None
        return EV_LINE.format(cond=cond, episodes=eps, cooldown=EV_COOLDOWN.format(n=m.group(1)) if m else "")
    return None


def _calendar(nodes: list, tables: dict) -> Optional[tuple]:
    """(args, meta["calendar"] plus its overlap count) of the plan's first calendar_events step that ran, or None."""
    for n in nodes:
        t = tables.get(n["id"])
        if n.get("op") == "calendar_events" and n.get("status") == "ok" and t is not None:
            cal = dict(t.meta.get("calendar") or {})
            cal["overlapping"] = (t.meta.get("coverage") or {}).get("overlapping", 0)
            return (n.get("args") or {}), cal
    return None


def research(plan: dict, nodes: list, tables: dict, window: Optional[dict] = None) -> Optional[dict]:
    """The research block at the top of the answer (owner live test 2026-12-03): the window, the proxies, a summary
    computed HERE (display.outcome_summary, never a model) of the FIRST shown table with outcome columns, the
    interpretation grounded in it, and the caveats. None when there is nothing of the sort to say."""
    from api.services.uct_agent.study import display as D
    proxies = proxy_lines(plan)
    order = [ref[1:] for ref in plan["show"]["tables"]] + [n["id"] for n in nodes]
    src = next((tables[i] for i in order if i in tables and D.outcome_columns(tables[i])), None)
    win = window_view(plan, nodes, tables, window, src)
    align = alignment_lines(plan, nodes)
    late = list(dict.fromkeys(x for n in nodes if n.get("status") == "ok"
                              for x in ((n.get("counts") or {}).get("entry_after_close") or ())))
    if late:
        add = ALIGN_AFTER_CLOSE.format(src=" and ".join(late))
        align = [x + add if x == ALIGN_SESSION else x for x in align] if ALIGN_SESSION in align else align + [add.strip()]
    read = list(dict.fromkeys(x for n in nodes if n.get("status") == "ok"
                              for x in ((n.get("counts") or {}).get("read_before_close") or ())))
    if read:
        add = ALIGN_READ_BY_CLOSE.format(src=" and ".join(read))
        align = ([x + add if x.startswith(ALIGN_SESSION) else x for x in align]
                 if any(x.startswith(ALIGN_SESSION) for x in align) else align + [add.strip()])
    th = _thrust(nodes, tables)
    if th is not None:
        align = align + thrust_lines(th, (window or {}).get("asked"))
    cal = _calendar(nodes, tables)
    if cal is not None:
        align = align + calendar_lines(*cal)
    # an ANALOG study states its similarity criteria (the first analog table shown or computed)
    analog = next((tables[i] for i in order if i in tables and isinstance(tables[i].meta.get("analogs"), dict)), None)
    # (never more than MAX_CRITERIA_LINES on the card; what moved goes to the card's Details, criteria_details)
    criteria, crit_more = D.criteria_parts(analog.meta["analogs"]) if analog is not None else ([], [])
    ev = event_line(nodes, plan)                # R3: what an event IS, stated with the criteria (never an alignment rule)
    if ev:
        criteria = [ev] + criteria
    if src is None:
        if proxies or align or criteria or (win and plan.get("dates")):
            return {"window": win, "proxies": proxies, "alignment": align, "criteria": criteria,
                    "criteria_details": crit_more, "summary": None, "interpretation": [], "caveats": []}
        return None
    summ = D.outcome_summary(src)
    # COVERAGE (research-dates, #3820): the outcome step's table meta["coverage"] = {too_recent, before_history,
    # missing, overlapping}, integers; an older step's node counts are the fallback (event_study's overlapping_events)
    src_id = next(i for i in order if tables.get(i) is src)
    rec = next((n for n in nodes if n["id"] == src_id), {})
    counts = rec.get("counts") or {}
    cov = src.meta.get("coverage")
    if not isinstance(cov, dict):
        cov = {k: v for k, v in counts.items() if k in D.COVERAGE_KEYS}
        if "overlapping_events" in counts:
            cov["overlapping"] = counts["overlapping_events"]
    cov = {k: v for k, v in cov.items() if k in D.COVERAGE_KEYS}
    if isinstance(src.meta.get("coverage"), dict) and isinstance(src.meta["coverage"].get("skipped_overlapping"), int):
        cov["skipped_overlapping"] = src.meta["coverage"]["skipped_overlapping"]
    elif isinstance(counts.get("skipped_overlapping"), int):
        cov["skipped_overlapping"] = counts["skipped_overlapping"]
    rows = D.summary_rows(summ)
    # a sample under 30 is called SMALL for a calendar study (about 20 years of Decembers) and a breadth thrust (rare
    # events); under THRUST_TOO_FEW completed thrusts it is not summarized at all
    small_below = D.MODEST_SAMPLE if (th is not None or cal is not None) else D.SMALL_SAMPLE
    # AUDIT-2 on #3864: a filter / exclude that RAN selected the events by an outcome column (stated once, here)
    sel = any(n.get("status") == "ok" and (n.get("counts") or {}).get("on_outcome") for n in nodes)
    caveats = D.caveats(summ, win, cov, small_below=small_below, selected_on_outcome=sel)
    ns = [x["stats"]["n"] for x in summ]
    if th is not None and ns and min(ns) < THRUST_TOO_FEW:
        return {"window": win, "proxies": proxies, "alignment": align, "criteria": criteria,
                "criteria_details": crit_more, "summary": None,
                "interpretation": [TH_TOO_FEW.format(n=f"{min(ns):,d}")], "caveats": caveats}
    # EVENTS vs ALL SESSIONS (2026-12-05): the baseline the outcome step kept, on its own row after each event row,
    # and at most one comparison line (both n's, comparative words only, both samples of 30 or more)
    base = D.baseline_summary(src, summ)
    # Q-1 (2026-12-06 fulfilment audit): events SELECTED by their own outcome are higher (or lower) than all sessions by
    # construction, so no comparison line is drawn for them; the "All sessions" row stays, and the selection caveat says why
    lines = (D.interpret(summ, rows, win, noun=cal[1].get("noun") if cal else None)
             + ([] if sel else D.baseline_lines(summ, rows, base)))
    return {"window": win, "proxies": proxies, "alignment": align, "criteria": criteria, "criteria_details": crit_more,
            "summary": {"columns": [{"key": k, "label": lab} for k, lab in D.SUMMARY_COLUMNS],
                        "rows": D.summary_with_baseline(summ, base)},
            # per-figure binding: each line keeps only if every number in it is one of ITS figures as displayed
            "interpretation": [x["text"] for x in lines if D.grounded_line(x["text"], x["figures"], x["names"])],
            "caveats": caveats}


#: SO-1 (2026-12-06 fulfilment audit; the owner's "silent omission = failure"): a step that did not run is SAID, first on
#: the card, in the step's own member words (value-free: the refusal sentences name rules, datasets and columns, never a
#: value). A step that did not run only because an earlier one did not is folded into one count.
NOT_RUN = "Not run: {detail}."
NOT_RUN_EMPTY = "Not run: {n} step(s) had nothing to work on, because the step before them found no rows in these dates."
NOT_RUN_AFTER = "{n} later step(s) that needed it did not run either."
NOT_RUN_WORDS = {"deadline": "the study took too long, so it stopped before this step",
                 "scan_budget": "no scan is left for this turn"}
NOT_RUN_SAME = "one step could not run"


def not_run_lines(nodes: list) -> list:
    """The member's lines for every step that did not run (status other than ok / asked), in plan order."""
    out, deps, empty = [], 0, 0
    for n in nodes:
        if n.get("status") in ("ok", "asked"):
            continue
        code = n.get("code")
        if code in ("dependency", "anchor"):
            deps += 1
            continue
        if code == "empty":
            empty += 1
            continue
        d = str(n.get("detail") or "").strip().rstrip(".") or NOT_RUN_WORDS.get(code, NOT_RUN_SAME)
        line = NOT_RUN.format(detail=d)
        if line not in out:
            out.append(line)
    if empty:
        out.append(NOT_RUN_EMPTY.format(n=empty))
    if deps:
        out.append(NOT_RUN_AFTER.format(n=deps) if out else NOT_RUN.format(
            detail=f"{deps} step(s), because an earlier step did not run"))
    return out


def for_member(result: dict, plan: dict, tables: dict) -> dict:
    """The study envelope's data: every node's record plus the member answer. Isolated by its kind (study.run)."""
    nodes = result["nodes"]
    shown = []
    for ref in plan["show"]["tables"]:
        nid = ref[1:]
        node = next(n for n in nodes if n["id"] == nid)
        if node["status"] == "ok" and nid in tables:
            shown.append(page(tables[nid], nid, node["handle"]["ref"]))
    from api.services.uct_agent.study import today as T
    sources = sorted({s for t in tables.values() for s in (t.meta.get("member_sources") or ())})
    as_of = sorted({t.meta["as_of"] for t in tables.values() if t.meta.get("as_of")})
    datasets: dict = {}
    for t in tables.values():
        for ds, info in (t.meta.get("datasets") or {}).items():
            datasets.setdefault(ds, info)
    header = []
    if datasets:
        et = next(iter(datasets.values())).get("today_et")
        header.append(f"Dates: today is {et}." + "".join(
            f" {i['member_source']}: {T.label(i)}." for _ds, i in sorted(datasets.items())))
    if sources:
        header.append("Source: " + ", ".join(sources) + ".")
    if as_of:
        header.append("Data as of " + ", ".join(as_of) + ".")
    notes: list = []
    for n in nodes:
        for x in list((tables[n["id"]].meta.get("notes") or []) if n["id"] in tables else []) + list(n.get("notes") or []):
            if x not in notes:
                notes.append(x)
    answer = {"header": " ".join(header), "text": summary(plan["show"]["summary"], nodes, tables),
              "notes": notes, "tables": shown, "template": plan["show"]["summary"]}
    rs = research(plan, nodes, tables, result.get("window"))
    not_run = not_run_lines(nodes)
    if not_run:
        # SO-1: said first (the browser renders research.not_run above everything else on the card)
        answer["refused"] = not_run
        rs = rs if rs is not None else {"window": None, "proxies": [], "alignment": [], "criteria": [],
                                        "criteria_details": [], "summary": None, "interpretation": [], "caveats": []}
        rs["not_run"] = not_run
    if rs is not None:
        answer["research"] = rs
    # S5: a step that ASKS (scan.find: several close names, or none) puts its question to the member, with the names
    asked = next((n for n in nodes if n["status"] == "asked"), None)
    if asked is not None:
        answer["ask"] = {"step": asked["id"], "kind": asked["cause"], "text": asked.get("detail"),
                         "candidates": list((asked.get("ask") or {}).get("candidates") or [])}
    # S5 §3.5: each ticker list in order, for the browser's `from` chain (charts, watchlists). Member-facing only:
    # the envelope is model-isolated, and tickers move by reference (L7)
    outputs = {n["id"]: {"symbols": [r["symbol"] for r in tables[n["id"]].rows],
                         "ref": n["handle"]["ref"]}
               for n in nodes if n["status"] == "ok" and n["id"] in tables and tables[n["id"]].type == "tickerList"}
    return {"nodes": nodes, "answer": answer, "outputs": outputs}
