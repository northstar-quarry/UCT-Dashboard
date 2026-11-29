"""The ai_use policy and THE ONE DOOR to anything model-facing in the study layer (design §K.2, DR-9).

* `AI_USE` maps a source key, either `(vendor, data_class)` (the `provider_licensing_class` keys) or
  `("uct", family)`, to a level in `LEVELS`: none < shape < values. **Every entry is `none` today.** A missing
  entry is `none` (IC-7 / AUDIT Q-A2: DEFAULT-DENY). Changing one entry is the per-source switch, and it needs
  the new ADR (ADR-005 §Gates 3) plus a licensing-register row first. It is never a developer act.
* `project_for_model(subject, payload, ...)` is the ONLY function in `api/services/uct_agent/study/` that builds
  model-facing output (AUDIT D1; tests/test_uct_agent_study_catalog.py holds the AST census and its mutant).
  - `catalog.describe` (Q-A3): the registry's schema, filtered to `SCHEMA_KEYS` (unknown keys dropped:
    default-deny on shape as well as on level), with each field's `model` level stamped from `AI_USE`.
  - `handle` (S2a+): a result handle. It mirrors `ledger/types.js` `projectDescribeForModel`: at `none` it is
    `{type}` only, with no row count and no columns.
* The level names follow the design (`none`/`shape`/`values`). `GRANTS` maps them to the browser's frozen
  `MODEL_PROJECTIONS` words (`none`/`shape`/`full`).

No I/O and no value ever passes through here at `none`. It imports nothing that reads data.
"""
from __future__ import annotations

from typing import Any, Iterable, Optional

LEVELS = ("none", "shape", "values")
#: design level -> the browser's ModelProjection word (app/src/agent/ledger/types.js MODEL_PROJECTIONS)
GRANTS = {"none": "none", "shape": "shape", "values": "full"}

#: The per-source switch. ⛔ EVERY ENTRY `none` (beta, ADR-005). The register's 2026-11-28 owner answer on AI use
#: of vendor numbers (T-14 / N-16, indicator platform) does NOT move these: AUDIT's 11-28 verdict keeps every
#: study source at `none` until the new ADR and per-source register rows exist (design O-3).
AI_USE: dict = {
    ("massive", "bars"): "none",                 # T-14
    ("massive", "derived_analytics"): "none",    # T-11 display LA; AI T-14
    ("massive", "reference"): "none",            # T-14
    ("fmp", "earnings"): "none",                 # T-44 U
    ("fmp", "fundamentals"): "none",             # T-44 U
    ("fmp", "estimates"): "none",                # T-44 U
    ("fmp", "analyst_grades"): "none",           # T-44 U
    ("fmp", "ownership"): "none",                # T-44 U
    ("fmp", "insider"): "none",                  # T-44 U
    ("cftc", "cot"): "none",                     # T-82 A; AI not cleared (O-3)
    ("sec_edgar", "fundamentals"): "none",       # T-83 A; AI not cleared (O-3)
    ("uct", "screener"): "none",                 # UCT-derived snapshot fields
    ("uct", "card"): "none",                     # an existing gateway kind's card
}

#: AUDIT D6 / owner O-2: the ONE field "rank by relative strength" may use. UNSET until the owner rules, and while it
#: is unset every relative-strength field (screener category `relative_strength`) is refused with this sentence plus
#: the public alternative (scan.refine.ALT_STRENGTH). Setting it is an owner decision, never a developer edit.
RS_SORT_FIELD: Optional[str] = None
RS_REFUSAL = ("UCT Agent can't rank by relative strength yet; that is waiting on an owner decision. "
              "You can rank by the 3-month price change instead")
#: S5 (AUDIT Q-A1, D6): a SCREEN that selects or orders by a relative-strength field picks its list by RS, which is not
#: allowed until the owner rules on O-2. Refused before the scan is charged; the member can still run it on the page.
RS_SCREEN_REFUSAL = ("UCT Agent can't run a screen that selects or orders stocks by relative strength yet; that is "
                     "waiting on an owner decision. You can run it on the Screener page")

#: the keys a describe payload may carry to the model; anything else is dropped (default-deny on shape)
SCHEMA_KEYS = frozenset({
    "datasets", "dataset", "id", "family", "title", "grain", "keys", "name", "type", "enum", "fields", "key",
    "label", "unit", "domain", "group", "params", "display", "model", "live", "since_year", "since_year_by_key",
    "alignment", "cadence", "freshness", "md1", "basis", "available", "member_only", "member_source", "licensing",
    "ops", "truncated", "refusal", "nearest", "index",
})


def level_of(source: Any) -> str:
    """The ai_use level of one source key. DEFAULT-DENY: unknown, missing or malformed is `none`."""
    try:
        lv = AI_USE.get(tuple(source)) if source is not None else None
    except TypeError:
        lv = None
    return lv if lv in LEVELS else "none"


def min_level(sources: Iterable[Any]) -> str:
    """The minimum level over every source that shaped a result (a ranking by a `none` field taints it: D3)."""
    lvls = [level_of(s) for s in sources]
    if not lvls:
        return "none"
    return min(lvls, key=LEVELS.index)


def grant_for(level: Any) -> str:
    """The browser projection word for a level. DEFAULT-DENY: anything not in LEVELS is `none`."""
    return GRANTS.get(level, "none") if isinstance(level, str) else "none"


def _schema_only(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _schema_only(x) for k, x in v.items() if isinstance(k, str) and k in SCHEMA_KEYS}
    if isinstance(v, (list, tuple)):
        return [_schema_only(x) for x in v]
    if v is None or isinstance(v, (str, bool, int)):
        return v
    return None                                           # floats and objects never pass


def _stamp_model(v: Any) -> Any:
    """Every field's `model` is recomputed here from AI_USE (never trusted from the builder)."""
    if isinstance(v, dict):
        out = {k: _stamp_model(x) for k, x in v.items() if k != "_source"}
        if "_source" in v and "key" in v:
            out["model"] = level_of(v.get("_source"))
        return out
    if isinstance(v, list):
        return [_stamp_model(x) for x in v]
    return v


MAX_EXPLAIN_LINES = 60
MAX_TEXT = 240


def _text(v: Any) -> Optional[str]:
    return v[:MAX_TEXT] if isinstance(v, str) else None


def _explain_only(p: dict) -> dict:
    """scan.explain (S5, AUDIT Q-A3): the member's own screen name, its criteria lines (the member's own thresholds in
    the screener's words) or the question with the member's own screen names. A closed shape: strings and a depth
    integer only, never a float, a count of matches or a row."""
    if isinstance(p.get("ask"), dict):
        a = p["ask"]
        return {"ask": {"text": _text(a.get("text")),
                        "candidates": [c[:MAX_TEXT] for c in (a.get("candidates") or [])[:12] if isinstance(c, str)]}}
    s = p.get("screen") if isinstance(p.get("screen"), dict) else {}
    kind = s.get("kind") if s.get("kind") in ("yours", "starter") else None
    lines = []
    for x in (p.get("lines") or [])[:MAX_EXPLAIN_LINES]:
        if isinstance(x, dict) and isinstance(x.get("line"), str):
            d = x.get("depth")
            lines.append({"text": x["line"][:MAX_TEXT],
                          "depth": d if isinstance(d, int) and not isinstance(d, bool) and 0 <= d <= 8 else 0})
    return {"screen": {"name": _text(s.get("name")), "kind": kind}, "lines": lines}


def project_for_model(subject: str, payload: Any, *, level: Optional[str] = None) -> dict:
    """THE door (AUDIT D1). `subject` is "catalog.describe" or "handle"; anything else projects to nothing.

    * "catalog.describe": payload is the catalog's describe dict, whose fields carry a private `_source`; the
      result is the schema only (SCHEMA_KEYS) with `model` stamped per field from AI_USE.
    * "scan.explain" (S5): the member's own screen name and criteria lines, or the question with their screen names
      (`_explain_only`, a closed shape).
    * "handle": payload is `{type, rowCount?, columns?}` and `level` is the handle's min_level. The result
      follows projectDescribeForModel: none -> `{type}`, shape -> + columns, values -> + rowCount.
    """
    if subject == "catalog.describe":
        return _schema_only(_stamp_model(payload if isinstance(payload, dict) else {}))
    if subject == "scan.explain":
        return _explain_only(payload if isinstance(payload, dict) else {})
    if subject == "handle":
        p = payload if isinstance(payload, dict) else {}
        g = grant_for(level)
        t = p.get("type") if isinstance(p.get("type"), str) else None
        if g == "none":
            return {"type": t}
        cols = [c for c in (p.get("columns") or []) if isinstance(c, str)]
        if g == "shape":
            return {"type": t, "columns": cols}
        rc = p.get("rowCount")
        return {"type": t, "columns": cols, "rowCount": rc if isinstance(rc, int) and not isinstance(rc, bool) else 0}
    return {}


def note_for_model(planner: str = "v1") -> str:
    """The model-facing note for an isolated study result at `none`: byte-identical to today's notes
    (turn_v2.ISOLATED_NOTE for v2, turn.LOCAL_RESULT_NOTE for v1). Imported lazily (heavy modules)."""
    if planner == "v2":
        from api.services.uct_agent import turn_v2
        return turn_v2.ISOLATED_NOTE
    from api.services.uct_agent import turn
    return turn.LOCAL_RESULT_NOTE
