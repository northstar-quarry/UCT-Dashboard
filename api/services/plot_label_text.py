"""The label to SHOW for one output of a member's indicator (2026-12-12, fix lane U: "Ease of", "RSI with").

The twin of ``labelText.js::shownPlotLabel``, for the names the server writes: the alert picker and the screener's
indicator columns. The first output of a formula indicator is STORED with a 12-character cut of the indicator's name,
and that text is the sign it follows the name, so it is undone where it is read and never in the stored document.
``tests/fixtures/authoring/shown_plot_labels.json`` holds the two equal, case by case."""
from __future__ import annotations

import math
import re
from typing import Any, Mapping

CHIP_NAME_MAX = 12
_TRAILING_SEPARATORS = re.compile(r"[\s·•|/,;:\-–—]+$")


def _cuts(name: str) -> set:
    """Every cut of ``name`` a stored label may carry: today's, and the one before separators were trimmed."""
    head = name[:CHIP_NAME_MAX]
    space = head.rfind(" ")
    legacy = (head[:space] if space >= math.ceil(CHIP_NAME_MAX / 2) else head).strip()
    return {legacy, _TRAILING_SEPARATORS.sub("", legacy).strip() or legacy}


def _from_pine(meta: Mapping[str, Any]) -> bool:
    imported = meta.get("importedFrom")
    return meta.get("recurrenceOrigin") == "pine" or (
        isinstance(imported, Mapping) and str(imported.get("dialect") or "").lower() == "pine")


def shown_plot_label(definition: Any, plot: Any, stored: Any) -> Any:
    """``stored`` (the label this plot carries), or the indicator's name where it is only that name's cut."""
    if not isinstance(definition, Mapping) or not isinstance(plot, Mapping) or not isinstance(stored, str):
        return stored
    meta, compute = definition.get("meta"), definition.get("compute")
    if not isinstance(meta, Mapping) or not isinstance(compute, Mapping):
        return stored
    if compute.get("kind") != "ast" or compute.get("runtimeObjects") or _from_pine(meta):
        return stored
    plots = [p for p in definition.get("plots") or [] if isinstance(p, Mapping) and p.get("style") != "hlines"]
    name = str(meta.get("name") or "").strip()
    if not plots or plots[0].get("key") != plot.get("key") or len(name) <= CHIP_NAME_MAX or stored not in _cuts(name):
        return stored
    return name if len(plots) == 1 else name.split(" · ")[0].strip() or stored
