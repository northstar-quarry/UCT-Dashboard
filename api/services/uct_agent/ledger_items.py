"""M1 PR2b -- the model's STEP ITEMS (design §1.3 "The model's items"; AUDIT S5 / S9).

Only when the request's effective ledger mode is `on` (UNREACHABLE in PR2b: ledger_stats.ACCEPTED is ('shadow',)), the
envelope schema gains a required `items` array and the system text one ITEMS rule. With the ledger off (or shadow) the
schema and the prompt are byte for byte master's: nothing here is called (tests/test_uct_agent_ledger_pr2b.py pins it).

  items: [{ id, quote, kind, change, ops, targets: [{ quote, ref }], depends_on }]
    quote   the member's own words for this step, verbatim (<= 120 chars)
    change  true when the member asked for a CHANGE (2026-12-05, fulfilment accounting): a change carried out only by
            read ops is not done, and the browser says so (app/src/agent/fulfilment.js)
    ops     indexes into ops[]; every op in exactly one item
    targets the words inside the quote that name a chart, and the context ref the model reads them as (or null)

ledger_check(items, n_ops, message, valid_refs) REPORTS and never edits or drops an op: usage.items_report = {ok, codes}.
The browser (app/src/agent/ledger/items.js) runs the same checks over the same vectors
(app/src/agent/contract/ledger.contract.json) and treats ok:false as "no items" (its derived steps, source 5).
"""
from __future__ import annotations

import re
import unicodedata
import logging
import os
from typing import Any

MAX_ITEMS = 16
MAX_QUOTE = 120
KINDS = ("new", "correction", "undo", "question", "unsupported")

#: FULFILMENT ACCOUNTING, REPORT-ONLY (2026-12-05; AGENT-COMMON-ARCHITECTURE.md §3.5): with this on, EVERY model turn asks
#: the model for `items` (the prompt, the schema and the output tokens of every production turn change: an owner decision,
#: measured in the benchmark first), and the browser reports each declared change that did not happen. No enforcement
#: (dependency stops, step-target asks) comes with it. Default OFF: unset, the turn is byte for byte master's.
ITEMS_REPORT_ENV = "UCT_AGENT_ITEMS_REPORT"


def items_report_on() -> bool:
    """UCT_AGENT_ITEMS_REPORT is '1' / 'on' / 'true' (read on every call, never at import)."""
    return str(os.environ.get(ITEMS_REPORT_ENV) or "").strip().lower() in ("1", "on", "true")


CLAUSE_REPORT_ENV = "UCT_AGENT_CLAUSE_REPORT"


#: AUDIT GO condition (A7). The sealed clause corpus, 2026-12-05, found split errors in 76 of 100 turns, so the member-visible
#: "show" mode is REFUSED until an AUDIT re-measure passes. This constant names that record (AUDIT's own words, committed by
#: the PL); None = no pass recorded. Never set by a worker.
A7_PASS_RECORD: "str | None" = None
_SHOW_REFUSED_WARNED = False


def clause_report_mode() -> str:
    """UCT_AGENT_CLAUSE_REPORT: 'off' (default) | 'log' | 'show'.

    ONLY 'log' IS PERMITTED until an AUDIT re-measure of the clause split passes (A7_PASS_RECORD). 'log' means the browser
    counts the request clauses a turn never acted on, with a reason code, and says nothing. 'show' would say them; without a
    recorded pass it falls back to 'log', with a one-time warning. Anything else, or unset, is 'off'.
    (Owner directive 2026-12-05: verification compares the REQUEST with what was done.)"""
    global _SHOW_REFUSED_WARNED
    v = str(os.environ.get(CLAUSE_REPORT_ENV) or "").strip().lower()
    if v == "show" and not (isinstance(A7_PASS_RECORD, str) and A7_PASS_RECORD.strip()):
        if not _SHOW_REFUSED_WARNED:
            _SHOW_REFUSED_WARNED = True
            logging.getLogger("uct_agent.ledger_items").warning(
                "UCT_AGENT_CLAUSE_REPORT=show refused: no recorded AUDIT A7 pass for the clause split; running as 'log'")
        return "log"
    return v if v in ("log", "show") else "off"

# AUDIT F1 (#3979): `change` is asked for ONLY with UCT_AGENT_ITEMS_REPORT on. With it off, the ledger=on admin path asks for
# master's items, byte for byte (ITEMS_RULE and the schema below are master's; tests pin their sha).
_CHANGE_RULE = ("`change` (true when the member asked you to CHANGE something in UCT: a chart, an indicator, a list, a "
                "layout, an alert, a setting; false when they asked a question or to see or list something), ")
ITEMS_RULE = (
    "ITEMS. With every plan, return `items`: one item per step of the member's request, in the order they asked. "
    "Each item: `id` (\"s1\", \"s2\" ...), `quote` (the member's OWN words for that step, copied verbatim, at most 120 "
    "characters), `kind` (new | correction | undo | question | unsupported), `ops` (the indexes into `ops` that do that "
    "step; every op belongs to exactly one item), `targets` (for each chart the quote names: the words that name it, "
    "copied verbatim, and the context ref you read them as, or null), `depends_on` (ids of EARLIER items this one needs). "
    "UCT checks every item against the member's words; never invent a quote."
)


def items_rule() -> str:
    """Master's ITEMS rule; with UCT_AGENT_ITEMS_REPORT on, `change` is asked for too (right after `kind`)."""
    if not items_report_on():
        return ITEMS_RULE
    at = ITEMS_RULE.index("`ops` (")
    return ITEMS_RULE[:at] + _CHANGE_RULE + ITEMS_RULE[at:]


def _master_items_schema() -> dict:
    return {"type": "array", "items": {
        "type": "object",
        "properties": {
            "id": {"type": "string"},
            "quote": {"type": "string"},
            "kind": {"type": "string", "enum": list(KINDS)},
            "ops": {"type": "array", "items": {"type": "integer"}},
            "targets": {"type": "array", "items": {
                "type": "object", "properties": {"quote": {"type": "string"}, "ref": {"type": ["string", "null"]}},
                "required": ["quote", "ref"], "additionalProperties": False}},
            "depends_on": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["id", "quote", "kind", "ops", "targets", "depends_on"],
        "additionalProperties": False,
    }}


def items_schema() -> dict:
    """Master's items schema; with UCT_AGENT_ITEMS_REPORT on, each item also REQUIRES `change` (a boolean)."""
    s = _master_items_schema()
    if items_report_on():
        it = s["items"]
        it["properties"] = {**{k: v for k, v in it["properties"].items() if k != "ops"}, "change": {"type": "boolean"},
                            "ops": it["properties"]["ops"], **{k: v for k, v in it["properties"].items() if k in ("targets", "depends_on")}}
        it["required"] = ["id", "quote", "kind", "change", "ops", "targets", "depends_on"]
    return s


def with_items(schema: dict) -> dict:
    """The envelope schema with `items` (a copy; the input is untouched)."""
    out = {**schema, "properties": {**schema["properties"], "items": items_schema()}, "required": [*schema["required"], "items"]}
    return out


_QUOTES = {"‘": "'", "’": "'", "“": '"', "”": '"', " ": " "}


def normalize(text: Any) -> str:
    """The ONE normalisation both sides use: NFKC, curly quotes and nbsp made plain, lower case, whitespace collapsed."""
    s = unicodedata.normalize("NFKC", str(text or ""))
    s = "".join(_QUOTES.get(ch, ch) for ch in s)
    return re.sub(r"\s+", " ", s.lower()).strip()


def ledger_check(items: Any, n_ops: int, message: str, valid_refs: set[str] | None) -> dict:
    """{ok, codes}: (a) each quote is in the message (normalised), (b) the ops are partitioned, (c) depends_on names an
    EARLIER item, (d) a target ref is a context ref. Reports only."""
    codes: set[str] = set()
    if not isinstance(items, list) or not items:
        return {"ok": False, "codes": ["no-items"]}
    if len(items) > MAX_ITEMS:
        return {"ok": False, "codes": ["too-many"]}
    msg = normalize(message)
    refs = set(valid_refs or ())
    seen_ids: list[str] = []
    owner: dict[int, int] = {}
    for i, it in enumerate(items):
        if not isinstance(it, dict):
            codes.add("bad-shape")
            continue
        iid = it.get("id")
        if not isinstance(iid, str) or not iid:
            codes.add("bad-shape")
            continue
        if iid in seen_ids:
            codes.add("id-dup")
        q = it.get("quote")
        if not isinstance(q, str) or not q.strip() or len(q) > MAX_QUOTE:
            codes.add("bad-quote")
        elif normalize(q) not in msg:
            codes.add("quote-not-found")
        if it.get("kind") not in KINDS:
            codes.add("bad-shape")
        if "change" in it and not isinstance(it.get("change"), bool):
            codes.add("bad-shape")
        for k in it.get("ops") or []:
            if isinstance(k, bool) or not isinstance(k, int) or k < 0 or k >= n_ops:
                codes.add("op-out-of-range")
            elif k in owner:
                codes.add("op-twice")
            else:
                owner[k] = i
        for d in it.get("depends_on") or []:
            if d not in seen_ids:
                codes.add("dep-not-earlier")
        for t in it.get("targets") or []:
            if not isinstance(t, dict):
                codes.add("bad-shape")
                continue
            r = t.get("ref")
            if r is not None and r not in refs:
                codes.add("ref-unknown")
            tq = t.get("quote")
            if not isinstance(tq, str) or not tq.strip() or normalize(tq) not in msg:
                codes.add("target-quote-not-found")
        seen_ids.append(iid)
    if len(owner) != n_ops:
        codes.add("op-missing")
    return {"ok": not codes, "codes": sorted(codes)}


def finish_items(envelope: dict, raw: Any, message: str, valid_refs: set[str], usage: dict) -> dict:
    """After sanitize: the report in usage.items_report; the items pass to the browser only when the op list is still
    the one they index (a sanitize that dropped or expanded ops → ok:false, 'ops-rewritten'). Ops are never touched."""
    items = raw.get("items") if isinstance(raw, dict) else None
    raw_ops = raw.get("ops") if isinstance(raw, dict) else None
    n_raw = len(raw_ops) if isinstance(raw_ops, list) else 0
    n_out = len(envelope.get("ops") or [])
    report = ledger_check(items, n_raw, message, valid_refs)
    if report["ok"] and n_raw != n_out:
        report = {"ok": False, "codes": ["ops-rewritten"]}
    usage["items_report"] = report
    if report["ok"]:
        return {**envelope, "items": items}
    return envelope
