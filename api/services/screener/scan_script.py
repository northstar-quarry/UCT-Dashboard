"""⭐⭐ (2026-11-30) A JAVASCRIPT INDICATOR AS A SCAN: the scan DOORS' side of a stored script document.

Light on purpose, as ``scan_runtime`` is for runtime documents: the list stamp (``assert_scannable``), My Scans, the
on-demand door and the sweep all ask the same question, "is this script document scannable, and what are its results
filed under" (``script_scan_spec``), and none of them may import the evaluator. The evaluation itself is
``scan_evaluator._evaluate_script``: each symbol's column is the ALERT LANE'S OWN
(``alert_user_series._make_script_value_fn``: the chart's prelude in QuickJS, ``script_server_lane.run``), so a scan
reads exactly what an alert on the same script reads.

* ⛔ ONE PLOT. A scan reads one 0/1 column; a script with several plots names none of them as its scan, so it is
  refused by name (gate ``tree``), as a runtime document is.
* ⛔ WHAT THE SERVER LANE REFUSES, THE DOOR REFUSES, BY NAME: no QuickJS on this host (``withheld``), UCT data reads
  (``cadence``: alerts and scans do not compute them yet), a declaration the server cannot supply (``symbol``).
* ⛔ ANOTHER SYMBOL IS NOT SWEPT YET (gate ``symbol``): a declared ``compute.symbols`` would be read from the store once
  per universe symbol; the formula lane sweeps only its declared benchmarks, loaded once. Higher timeframes ARE swept
  (each the formula lane's read on the symbol's own bars, as in alerts).
* ⭐ THE HANDLE (``def_hash``) is ``script-scan:sha256:`` over the source, the plot, the declared inputs and the
  declared timeframes: what the column depends on, and a prefix no tree (``sha256:``) or runtime handle can collide with.
"""
from __future__ import annotations

import hashlib
import json
import os
from typing import Any, Mapping, Optional

from api.services import scan_definition, script_definitions

HANDLE_PREFIX = "script-scan:sha256:"
#: the version of what a handle covers; bumping it files every script scan's results under new handles
HANDLE_LANE = "script-scan/1"

#: ⛔⛔ THE WALL BUDGET OF ONE NIGHT'S SCRIPT DOCUMENTS (all of them together), and the guard a symbol it did not reach
#: is withheld under, BY NAME, in the scan's own envelope and the sweep's receipt. A script costs ~25 us per bar
#: (measured 2026-11-30, a three-indicator script: 11 ms on 400 bars, 27 ms on 1,000, 127 ms on 5,000), so a document
#: over the ~3,700-symbol universe on its full history is minutes, not the seconds a tree costs. A document the budget
#: stops part-way files NO receipt (a receipt describing part of the universe as all of it is the reading the sweep
#: exists to keep impossible) and leads the next night (`_resume_order`).
SWEEP_BUDGET_GUARD = "script:sweep-budget"
SWEEP_BUDGET_ENV = "SCAN_SCRIPT_SWEEP_BUDGET_S"
SWEEP_BUDGET_DEFAULT_S = 1200.0
#: one on-demand run's budget: under `scan_run.MAX_RUN_SECONDS` (60), so the run answers, naming what it did not reach
ON_DEMAND_BUDGET_S = 45.0


def sweep_budget_s() -> float:
    """The nightly budget, ``SCAN_SCRIPT_SWEEP_BUDGET_S`` (seconds) or the default; read per sweep. Never negative."""
    raw = os.environ.get(SWEEP_BUDGET_ENV, "").strip()
    try:
        return max(0.0, float(raw)) if raw else SWEEP_BUDGET_DEFAULT_S
    except ValueError:
        return SWEEP_BUDGET_DEFAULT_S


def is_script(definition: Any) -> bool:
    return script_definitions.is_script(definition)


def scan_plots(definition: Mapping[str, Any]) -> list:
    """The plots that hold a column (an ``hlines`` guide holds none)."""
    return [str(p.get("key")) for p in (definition.get("plots") or [])
            if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]


def handle(definition: Mapping[str, Any], plot: str) -> str:
    compute = definition.get("compute") or {}
    body = {"lane": HANDLE_LANE, "source": str(compute.get("source") or ""), "plot": plot,
            "inputs": definition.get("inputs") or [],
            "timeframes": [str(t).strip().upper() for t in (compute.get("timeframes") or []) if str(t).strip()]}
    text = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return HANDLE_PREFIX + hashlib.sha256(text.encode("utf-8")).hexdigest()


def script_scan_spec(definition: Any) -> dict:
    """``{"def_hash", "plot", "yields", "scalars"}`` for a scannable script document, or ``ScanRefused`` by gate.
    Pure: it runs no script (the list stamp asks it of every row)."""
    if not is_script(definition):
        raise scan_definition.ScanRefused("kind", "this is not a stored JavaScript indicator")
    from api.services import script_server_lane as ssl
    plots = scan_plots(definition)
    if len(plots) != 1:
        raise scan_definition.ScanRefused(
            "tree",
            f"a scan reads ONE plot and this JavaScript indicator returns {len(plots)} "
            f"({', '.join(plots) or 'none'}); only an indicator returning exactly one output (a true / false "
            "condition) is scannable")
    why: Optional[Any] = ssl.refusal_of(definition)
    if why is not None:
        gate = {ssl.GUARD_UNAVAILABLE: "withheld", ssl.GUARD_DATA: "cadence"}.get(why.guard, "symbol")
        raise scan_definition.ScanRefused(gate, f"{why.guard}: {why.sentence}")
    symbols, _timeframes = ssl.script_reads(definition)
    if symbols:
        raise scan_definition.ScanRefused(
            "symbol",
            "this JavaScript indicator reads %s. A saved scan runs over the whole universe and does not read another "
            "symbol from a JavaScript indicator yet; the indicator still draws on a chart and alerts on it work."
            % ", ".join(symbols))
    return {"def_hash": handle(definition, plots[0]), "plot": plots[0], "yields": "bool", "scalars": []}
