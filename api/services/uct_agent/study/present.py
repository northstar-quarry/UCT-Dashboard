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
        return "unknown summary template"
    missing = [o for o in t["requires"] if o not in ops]
    return f"that summary needs {', '.join(missing)}" if missing else None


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
    from api.services.uct_agent.study import catalog
    out, seen = [], set()
    for n in (plan or {}).get("nodes") or []:
        for ref in ((n or {}).get("in") or {}).values():
            if not isinstance(ref, dict):
                continue
            p = catalog.proxy_of(ref.get("ds"), ref.get("key"))
            if p is not None and p["symbol"] not in seen:
                seen.add(p["symbol"])
                out.append(f"Using {p['symbol']} ({p['what']}) as the {p['stands_for']} stand-in.")
    return out


def research(plan: dict, nodes: list, tables: dict) -> Optional[dict]:
    """The research block at the top of the answer (owner live test 2026-12-03): the window, the proxies, a summary
    computed HERE (display.outcome_summary, never a model) of the FIRST shown table with outcome columns, the
    interpretation grounded in it, and the caveats. None when no table measures an outcome and no proxy is read."""
    from api.services.uct_agent.study import display as D
    proxies = proxy_lines(plan)
    order = [ref[1:] for ref in plan["show"]["tables"]] + [n["id"] for n in nodes]
    src = next((tables[i] for i in order if i in tables and D.outcome_columns(tables[i])), None)
    if src is None:
        return {"window": None, "proxies": proxies, "summary": None, "interpretation": [], "caveats": []} if proxies else None
    dates = [r["date"] for r in src.rows if isinstance(r.get("date"), str)]
    window = None
    if dates:
        window = {"events": len(dates), "first": dates[0], "last": dates[-1],
                  "text": (f"{len(dates):,d} qualifying day{'s' if len(dates) != 1 else ''}, "
                           f"{D.fmt_date(dates[0])} to {D.fmt_date(dates[-1])}")}
        # the window the plan was RUN over, when a step states it (a find's resolved window: research-dates)
        used = next((t.meta.get("window_used") for t in tables.values() if isinstance(t.meta.get("window_used"), dict)), None)
        if used and isinstance(used.get("from"), str) and isinstance(used.get("to"), str):
            window["searched"] = {"from": used["from"], "to": used["to"]}
            window["text"] += f" (searched {D.fmt_date(used['from'])} to {D.fmt_date(used['to'])})"
    summ = D.outcome_summary(src)
    # COVERAGE (research-dates contract, reconciled by the coordinator): the outcome step's own counts of events left
    # out or overlapping, by cause. Expected keys, in the node's counts or the table's meta["coverage"]:
    # too_recent, before_history, missing, overlapping (event_study's overlapping_events is read as overlapping)
    src_id = next(i for i in order if tables.get(i) is src)
    rec = next((n for n in nodes if n["id"] == src_id), {})
    cov = {**{k: v for k, v in (rec.get("counts") or {}).items() if k in D.COVERAGE_KEYS},
           **({"overlapping": rec["counts"]["overlapping_events"]} if "overlapping_events" in (rec.get("counts") or {}) else {}),
           **{k: v for k, v in (src.meta.get("coverage") or {}).items() if k in D.COVERAGE_KEYS}}
    rows = D.summary_rows(summ)
    allowed = [x for r in rows for x in r.values()] + ([window["text"]] if window else [])
    return {"window": window, "proxies": proxies,
            "summary": {"columns": [{"key": k, "label": lab} for k, lab in D.SUMMARY_COLUMNS], "rows": rows},
            "interpretation": D.grounded(D.interpret(summ, rows, window), allowed),
            "caveats": D.caveats(summ, window, cov)}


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
    rs = research(plan, nodes, tables)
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
