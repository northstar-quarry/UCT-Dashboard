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


def is_internal_column(definition: Any, plot: Any) -> bool:
    """A hidden column UCT made to colour a line, a cloud or a paint (``labelText.js::isInternalColumn``): in no name,
    no alert list and no picker. A yes/no the member asked for is not one, even when it only colours."""
    if not isinstance(definition, Mapping) or not isinstance(plot, Mapping) or plot.get("hidden") is not True:
        return False
    key = plot.get("key")
    mode = f"column:{key}"
    for p in definition.get("plots") or []:
        if not isinstance(p, Mapping):
            continue
        if p.get("colorMode") == mode and key in (f"{p.get('key')}_cs", f"{p.get('key')}_c"):
            return True
        fill = p.get("fill")
        if isinstance(fill, Mapping) and fill.get("colorMode") == mode and key == f"{p.get('key')}_fc":
            return True
    return key in ("candles_cs", "background_cs") and any(
        isinstance(p, Mapping) and p.get("colorMode") == mode for p in definition.get("paints") or [])


def shown_indicator_name(definition: Any, name: Any) -> Any:
    """``name`` without the part an internal column left in it (``labelText.js::shownIndicatorName``)."""
    if not isinstance(name, str) or " · " not in name or not isinstance(definition, Mapping):
        return name
    more = re.search(r" \+\d+$", name)
    parts = (name[:more.start()] if more else name).split(" · ")
    internal = {p.get("label") for p in definition.get("plots") or [] if is_internal_column(definition, p)}
    kept = [t for i, t in enumerate(parts) if i == 0 or t not in internal]
    return name if len(kept) == len(parts) else " · ".join(kept) + (more.group(0) if more else "")


def shown_plot_label(definition: Any, plot: Any, stored: Any) -> Any:
    """``stored`` (the label this plot carries), or the indicator's name where it is only that name's cut."""
    if not isinstance(definition, Mapping) or not isinstance(plot, Mapping) or not isinstance(stored, str):
        return stored
    meta, compute = definition.get("meta"), definition.get("compute")
    if not isinstance(meta, Mapping) or not isinstance(compute, Mapping):
        return stored
    if compute.get("kind") != "ast" or compute.get("runtimeObjects") or _from_pine(meta):
        return stored
    plots = [p for p in definition.get("plots") or [] if isinstance(p, Mapping) and p.get("style") != "hlines"
             and not is_internal_column(definition, p)]
    name = str(meta.get("name") or "").strip()
    if not plots or plots[0].get("key") != plot.get("key") or len(name) <= CHIP_NAME_MAX or stored not in _cuts(name):
        return stored
    return shown_indicator_name(definition, name) if len(plots) == 1 else name.split(" · ")[0].strip() or stored
