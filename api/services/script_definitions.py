"""⭐⭐ THE SCRIPT LANE'S DOCUMENTS (2026-11-29, owner ruling: a JavaScript lane beside the formula and Pine lanes).

A ``compute.kind == "script"`` document is a member's JavaScript indicator, run in the browser's QuickJS sandbox
(``app/src/components/chart/engine/jsLane/``). This module is the store's view of one: what it is, whether it is
well formed, its handle, its repaint stamp.

* ⛔ ITS DATA IS THE FORMULA VOCABULARY ONLY (``compute.data``: ids of ``definition_conversation.formula_data_reads``),
  read point in time through the formula lane in the browser; any other id is refused here, before it is stored.
* ⭐⭐ ALERTS (2026-11-29) AND SCANS (2026-11-30) RUN IT on the server, in QuickJS, with the chart's own prelude
  (``script_server_lane``; a scan's door is ``screener/scan_script.script_scan_spec``). A host without the binding refuses
  it by name; ``SERVER_LANE_REFUSAL`` is the older sentence of that refusal.
"""
from __future__ import annotations

import hashlib
import re
from typing import Any

SCRIPT_KIND = "script"
#: (2026-12-12, plan V1) the panes one output may name (`engine/paneParts.js::PANE_PARTS`)
PLOT_PANES = ("price", "own", "own2", "own3", "own4", "under")
HASH_PREFIX = "script:sha256:"
MAX_SOURCE_CHARS = 60000
MAX_DEFINITION_BYTES = 128 * 1024
SERVER_LANE_REFUSAL = ("a JavaScript indicator draws on the chart; alerts and scans do not run JavaScript yet, so this "
                       "indicator cannot be alerted on or scanned with")
#: A script that reads the chart's length or its newest bar can compute differently there than on history.
_LIVE_RX = re.compile(r"\bbar\s*\.\s*(isLast|count)\b")


def is_script(definition: Any) -> bool:
    compute = definition.get("compute") if isinstance(definition, dict) else None
    return isinstance(compute, dict) and compute.get("kind") == SCRIPT_KIND


def source_of(definition: dict) -> str:
    return str((definition.get("compute") or {}).get("source") or "")


def handle(definition: dict) -> str:
    """The ``ast_hash`` column's value for a script document.

    (2026-12-29) What a program COMPUTES is its source and the saved indicators it copies (``compute.uses``), so each
    copy's hash is part of the handle: an updated copy is a new handle with the same source. A program that uses none
    hashes its source alone, byte for byte as before."""
    from api.services import definition_uses
    text = source_of(definition)
    pins = [f"{u.get('alias')}={definition_uses.mark_of(u)}" for u in definition_uses.script_uses_of(definition)]
    if pins:
        text += "\n//uses:" + ";".join(pins)
    return HASH_PREFIX + hashlib.sha256(text.encode("utf-8")).hexdigest()


def repaint_mode(definition: dict) -> str:
    return "repaints" if _LIVE_RX.search(source_of(definition)) else "non-repainting"


def repaint_stamp(definition: dict) -> dict:
    """``{plotKey: mode}``, the shape the store keeps for every lane."""
    mode = repaint_mode(definition)
    return {p.get("key"): mode for p in definition.get("plots") or [] if isinstance(p, dict) and p.get("key")}


def validate(definition: dict) -> None:
    """Raise ValueError, by name, for a script document the store does not take."""
    compute = definition.get("compute") or {}
    src = compute.get("source")
    if not isinstance(src, str) or not src.strip():
        raise ValueError("compute.source: a JavaScript indicator needs its source")
    if len(src) > MAX_SOURCE_CHARS:
        raise ValueError(f"compute.source: a JavaScript indicator is at most {MAX_SOURCE_CHARS} characters")
    if "indicator(" not in src:
        raise ValueError("compute.source: a JavaScript indicator registers itself with indicator({...})")
    data = compute.get("data", [])
    if not isinstance(data, list) or not all(isinstance(d, str) for d in data):
        raise ValueError("compute.data: a list of UCT data read ids")
    from api.services import definition_conversation as dc
    unknown = [d for d in data if not dc.script_data_read_known(d)]
    if unknown:
        raise ValueError(f"compute.data: {', '.join(unknown[:5])} is not a UCT data read")
    # ⭐⭐ (2026-11-30, gap #1) the other symbols / higher timeframes it declares: SHAPE only (`defSchema.js`'s twin);
    # which ones can be read is refused by name where it is computed (`script_server_lane.read_refusal`)
    for key in ("symbols", "timeframes"):
        names = compute.get(key)
        if names is None:
            continue
        if (not isinstance(names, list) or len(names) > 64
                or not all(isinstance(n, str) and n.strip() and len(n) <= 16 for n in names)):
            raise ValueError(f"compute.{key}: a list of names (at most 64, each at most 16 characters)")
    # ⭐⭐ (2026-12-29) the saved indicators it uses, each a pinned copy (`definition_uses.check_script_uses`)
    from api.services import definition_uses
    definition_uses.check_script_uses(definition)
    plots = definition.get("plots")
    if not isinstance(plots, list) or not plots or not all(isinstance(p, dict) and p.get("key") for p in plots):
        raise ValueError("plots: a JavaScript indicator declares at least one plot, each with its output key")
    # ⭐⭐ (2026-12-12, plan V1) the pane an output draws in (`defSchema.js::validatePlotPanes`'s twin, shape only)
    bad = [p.get("key") for p in plots if "pane" in p and p.get("pane") not in PLOT_PANES]
    if bad:
        raise ValueError(f"plots: {bad[0]}'s pane is one of {', '.join(PLOT_PANES)}")
