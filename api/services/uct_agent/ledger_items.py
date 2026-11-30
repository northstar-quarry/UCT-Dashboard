"""M1 PR2b -- the model's STEP ITEMS (design §1.3 "The model's items"; AUDIT S5 / S9).

Only when the request's effective ledger mode is `on` (UNREACHABLE in PR2b: ledger_stats.ACCEPTED is ('shadow',)), the
envelope schema gains a required `items` array and the system text one ITEMS rule. With the ledger off (or shadow) the
schema and the prompt are byte for byte master's: nothing here is called (tests/test_uct_agent_ledger_pr2b.py pins it).

  items: [{ id, quote, kind, ops, targets: [{ quote, ref }], depends_on }]
    quote   the member's own words for this step, verbatim (<= 120 chars)
    ops     indexes into ops[]; every op in exactly one item
    targets the words inside the quote that name a chart, and the context ref the model reads them as (or null)

ledger_check(items, n_ops, message, valid_refs) REPORTS and never edits or drops an op: usage.items_report = {ok, codes}.
The browser (app/src/agent/ledger/items.js) runs the same checks over the same vectors
(app/src/agent/contract/ledger.contract.json) and treats ok:false as "no items" (its derived steps, source 5).
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

MAX_ITEMS = 16
MAX_QUOTE = 120
KINDS = ("new", "correction", "undo", "question", "unsupported")

ITEMS_RULE = (
    "ITEMS. With every plan, return `items`: one item per step of the member's request, in the order they asked. "
    "Each item: `id` (\"s1\", \"s2\" ...), `quote` (the member's OWN words for that step, copied verbatim, at most 120 "
    "characters), `kind` (new | correction | undo | question | unsupported), `ops` (the indexes into `ops` that do that "
    "step; every op belongs to exactly one item), `targets` (for each chart the quote names: the words that name it, "
    "copied verbatim, and the context ref you read them as, or null), `depends_on` (ids of EARLIER items this one needs). "
    "UCT checks every item against the member's words; never invent a quote."
)


def items_schema() -> dict:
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
