"""The house starter gallery: UCT's own example indicators, offered on the library page.

An entry is a plain-English ASK, not a stored definition: pressing "Open in Create
Indicator" puts its `prompt` in the Create Indicator box (never sent), and the member
builds and remixes it by talking. Nothing is installed and nothing is saved.

OWNER RULE: no house entry reaches a member until the owner approves THAT entry.
`api/data/house_gallery.json` holds every draft with `approved: false`; the owner flips one
at a time. `approved_entries` is the only reader the library route uses, and it returns
an entry only when `approved` is literally `True` (a string "true", a 1 or a missing key is
NOT approval). A file that fails the schema answers NO entries rather than a partial list,
so a typo can never publish something by accident.
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any, Optional

_log = logging.getLogger(__name__)

GALLERY_PATH = Path(__file__).resolve().parents[1] / "data" / "house_gallery.json"

#: Every key an entry carries, and nothing else.
ENTRY_KEYS = frozenset({"id", "title", "summary", "category", "prompt", "approved"})
#: ⭐ (2026-12-11) keys an entry MAY carry: `chart`, the chart the entry is shown and checked on ({"sym": "AAPL", "tf":
#: "D"}): an earnings anchor on a fund, or a daily rule on a 5-minute chart, tests nothing the member will see
OPTIONAL_KEYS = frozenset({"chart"})
CHART_TFS = frozenset({"1", "5", "15", "30", "60", "D", "W", "M"})
_SYM = re.compile(r"^[A-Z][A-Z0-9.]{0,9}$")
CATEGORIES = frozenset({"trend", "relative strength", "volume", "volatility", "pattern",
                        "levels", "momentum", "market", "intraday"})
#: The Create Indicator box keeps at most this many characters of a placed request
#: (`SEED_MAX`, app/src/components/chart/builder/agentSeams.js); a longer prompt would be cut.
PROMPT_MAX = 600
TITLE_MAX = 80
SUMMARY_MAX = 240
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")


def schema_problems(doc: Any) -> list[str]:
    """Every way `doc` breaks the gallery schema, as sentences. Empty means valid."""
    if not isinstance(doc, dict) or not isinstance(doc.get("entries"), list):
        return ["the file must be an object with an `entries` list"]
    problems: list[str] = []
    seen: set[str] = set()
    for n, e in enumerate(doc["entries"]):
        where = f"entry {n}"
        if not isinstance(e, dict):
            problems.append(f"{where}: not an object")
            continue
        if not (ENTRY_KEYS <= set(e) <= ENTRY_KEYS | OPTIONAL_KEYS):
            problems.append(f"{where}: keys must be exactly {sorted(ENTRY_KEYS)} (and optionally "
                            f"{sorted(OPTIONAL_KEYS)}), got {sorted(e)}")
            continue
        where = f"entry {e['id']!r}"
        if not isinstance(e["id"], str) or not _ID.match(e["id"]):
            problems.append(f"{where}: id must be a lowercase slug")
        elif e["id"] in seen:
            problems.append(f"{where}: duplicate id")
        else:
            seen.add(e["id"])
        for key, cap in (("title", TITLE_MAX), ("summary", SUMMARY_MAX), ("prompt", PROMPT_MAX)):
            v = e[key]
            if not isinstance(v, str) or not v.strip():
                problems.append(f"{where}: {key} must be non-empty text")
            elif len(v) > cap:
                problems.append(f"{where}: {key} is {len(v)} characters, the cap is {cap}")
        if e["category"] not in CATEGORIES:
            problems.append(f"{where}: category {e['category']!r} is not one of {sorted(CATEGORIES)}")
        if not isinstance(e["approved"], bool):
            problems.append(f"{where}: approved must be true or false")
        if "chart" in e:
            c = e["chart"]
            if (not isinstance(c, dict) or set(c) != {"sym", "tf"} or not isinstance(c.get("sym"), str)
                    or not _SYM.match(c["sym"]) or c.get("tf") not in CHART_TFS):
                problems.append(f"{where}: chart must be {{sym: an upper-case ticker, tf: one of {sorted(CHART_TFS)}}}")
    return problems


def load(path: Optional[Path] = None) -> dict:
    """The gallery file, parsed. Raises on a missing or unreadable file."""
    with open(path or GALLERY_PATH, encoding="utf-8") as fh:
        return json.load(fh)


def approved_entries(path: Optional[Path] = None) -> list[dict]:
    """The entries the owner approved, marked `house: true`, in file order.

    Fails CLOSED: an unreadable file or any schema problem answers `[]` (and logs why),
    never a partial list."""
    try:
        doc = load(path)
    except (OSError, ValueError) as exc:
        _log.warning("[house_gallery] unreadable, offering nothing: %s", exc)
        return []
    problems = schema_problems(doc)
    if problems:
        _log.warning("[house_gallery] schema problems, offering nothing: %s", problems[:3])
        return []
    return [{"id": e["id"], "title": e["title"], "summary": e["summary"],
             "category": e["category"], "prompt": e["prompt"], "house": True,
             **({"chart": dict(e["chart"])} if "chart" in e else {})}
            for e in doc["entries"] if e["approved"] is True]


def with_house(page: dict, after: Any = None, path: Optional[Path] = None) -> dict:
    """The library page with the approved house entries alongside the members' entries.

    House entries ride on the FIRST page only (`after` is None) and in their own `house`
    list: member entries are keyed and paged by share token, and a house entry has none."""
    return {**page, "house": approved_entries(path) if after is None else []}
