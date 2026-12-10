"""⭐ THE COOKBOOK (2026-12-07): pre-tested building blocks the Create Indicator door hands a request, by its words.

`api/data/cookbook_blocks.json` holds one entry per block (divergence, session ranges, anchored VWAP, pivots, ATR bands
and stops, relative strength, volume profile slices, multi-timeframe reads, N-stage state machines, "last N events"
drawings, gap detection, confirmed crossovers; and since 2026-12-09 the trend template, RS line new highs, contracting
pullbacks (VCP), fair value gaps, the market state (rally attempt / follow-through day / distribution days), forward
returns after a signal, pocket pivots and the opening range breakout). Each carries the words a member uses for it (`asks`), a short contract,
a parameter schema, and the block in each lane's own terms:

  * formula: the call expansions (`call_expansions.py`, value-tested in `tests/test_call_expansions_parity.py`) and the
    closed table's own functions, or `formula_why` when a formula cannot hold it;
  * pine: an `assistantRecipes` id (a whole script value-checked there) and/or a snippet;
  * js: a snippet for the script lane's `compute(bar)`.

The model COMPOSES these instead of writing the logic from scratch. As with `pine_authoring.recipes_for`, a turn is
handed only the blocks its own words name (whole words, longest phrase first, at most `BLOCKS_MAX`), in the REQUEST,
never the cached system block, so the cache holds and a zigzag request does not pay for a volume profile.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional

PATH = Path(__file__).resolve().parents[1] / "data" / "cookbook_blocks.json"
#: How many blocks one request may carry.
BLOCKS_MAX = 3
LANES = ("formula", "pine", "js")
_NOT_A_WORD = re.compile(r"[^a-z0-9%&]+")


@lru_cache(maxsize=1)
def _doc() -> Dict[str, Any]:
    try:
        doc = json.loads(PATH.read_text(encoding="utf-8"))
    except Exception:                              # noqa: BLE001 -- no file, no blocks (the turn still runs)
        return {}
    return doc if isinstance(doc, dict) and doc.get("version") == 1 else {}


def blocks(doc: Optional[Mapping[str, Any]] = None) -> List[Dict[str, Any]]:
    doc = _doc() if doc is None else doc
    return [b for b in doc.get("blocks") or [] if isinstance(b, Mapping) and b.get("asks")]


def _spoken(text: Any) -> str:
    return " " + _NOT_A_WORD.sub(" ", str(text or "").lower()).strip() + " "


def blocks_for(message: Any, limit: int = BLOCKS_MAX, doc: Optional[Mapping[str, Any]] = None) -> List[Dict[str, Any]]:
    """The blocks a request names, best first: by the longest phrase matched (whole words), then how many, then the
    file's order. [] when it names none."""
    words = _spoken(message)
    scored = []
    for order, b in enumerate(blocks(doc)):
        hits = [a for a in b["asks"] if _spoken(a) in words]
        if hits:
            scored.append((-max(len(a) for a in hits), -len(hits), order, b))
    return [b for *_rank, b in sorted(scored, key=lambda t: t[:3])][:max(0, int(limit))]


def _params(b: Mapping[str, Any]) -> str:
    out = []
    for key, spec in (b.get("params") or {}).items():
        d = spec.get("default")
        out.append(f"{key}" + (f"={d}" if d is not None else ""))
    return ", ".join(out)


def text(found: List[Mapping[str, Any]], lane: str) -> str:
    """The blocks as one data paragraph in `lane`'s terms ("" for none)."""
    if lane not in LANES:
        raise ValueError(lane)
    if not found:
        return ""
    out = ["COOKBOOK BLOCKS (checked building blocks this request names: compose them, keep their rules, change only "
           "what the request asks):"]
    for b in found:
        out.append(f"- {b['title']} [{_params(b)}]: {b['contract']}")
        if lane == "formula":
            out.append(f"  formula: {b['formula']}" if b.get("formula") else
                       f"  no chart formula holds this ({b.get('formula_why', '')}): say a script builds it")
        elif lane == "pine":
            if b.get("pine_recipe"):
                out.append(f"  checked recipe: {b['pine_recipe']}")
            if b.get("pine"):
                out.append("  pine:\n" + "\n".join("    " + line for line in b["pine"].split("\n")))
        else:
            out.append("  js:\n" + "\n".join("    " + line for line in b["js"].split("\n")))
    return "\n".join(out)


def facts(message: Any, lane: str) -> str:
    """What a lane appends to a request: " " + the blocks' text, or ""."""
    said = text(blocks_for(message), lane)
    return f"\n\n{said}" if said else ""
