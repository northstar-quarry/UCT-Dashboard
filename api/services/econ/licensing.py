"""Clearance rail: may this registry entry be ingested and served in production?

    production_eligible(entry) -> (bool, reason)

ONE question, answered from the entry's licensing + source fields only (the
registry's `validate_registry` layers status/verification rails on top). The
answer is conservative: anything this module does not positively recognise as
cleared is refused.

Rules (Phase 1 contract, owner rulings #9 and #10, Phase 0 licensing.md; rule 1 restated 2026-11-30):
  1. FRED / ALFRED / the St. Louis Fed API is never a REGISTRY source: the registry
     (`registry/series.json`) is the primary agencies' product, and a registry entry
     whose source is FRED is refused whatever the other fields say (REGRESSION RAIL).
     FRED is read BY SERIES ID through its own provider, `econ/fred.py`, and only while
     the owner ruling below stands (`fred_permitted`).
     ⚰️ SUPERSEDED 2026-11-30 (kept so the history shows what changed and why): "FRED /
     ALFRED / the St. Louis Fed API is NEVER a production source, whatever the other
     fields say. Its terms prohibit 'storing, caching, or archiving any portion of the
     FRED(R) Services or FRED(R) Content' (https://fred.stlouisfed.org/legal/)." That
     Phase 0 reading (2026-09-28) stood until the owner stated, 2026-11-30, that UCT holds
     approval for all data (`OWNER_RULINGS`; the licensing register's section of that date).
  2. status "excluded" is never eligible (RED / not cleared by definition).
  3. RED is never eligible.
  4. GREEN needs clearance "cleared" or "permission_granted".
  5. YELLOW needs clearance "permission_granted" AND a non-empty approval_ref.
  6. permission_granted always needs an approval_ref, whatever the class.

OWNER RULINGS (`OWNER_RULINGS`): the owner's own statements that move a source, each
quoted verbatim and dated, as the licensing register records them. They are the OWNER'S
statements: no contract text, order form or written consent from the St. Louis Fed or
ICE Data Indices was seen by the session recording them. Removing a ruling's row closes
every gate that reads it (`fred_permitted`; `api/services/fred_series.py`).
"""
from __future__ import annotations

import json
import re
from typing import Any, Mapping, Optional

from .model import Clearance, LicenseClass, SeriesStatus

#: ⭐⭐ THE OWNER'S RULINGS THAT MOVE A SOURCE, machine-read (the licensing register's section "FRED / ALFRED AND ICE
#: BofA: APPROVAL STATED BY THE OWNER, 2026-11-30" is the human copy). ``covers`` names the providers the statement
#: reaches; ``scope`` what it authorizes. A gate reads a row by its ``covers``, never by its wording.
OWNER_RULING_ALL_DATA = "OR-2026-11-30-ALL-DATA"
OWNER_RULINGS: dict[str, dict] = {
    OWNER_RULING_ALL_DATA: {
        "date": "2026-11-30",
        "verbatim": "we have approval for all data",
        "statement": ("The owner states that UCT holds approval to store and display to members data from every "
                      "source UCT pulls, including FRED / ALFRED (the Federal Reserve Bank of St. Louis) and the ICE "
                      "BofA indices."),
        "covers": ("fred", "alfred", "ice_bofa"),
        "scope": "storage and member display",
        "evidence": ("the owner's statement in chat, 2026-11-30; no contract, order form or written consent from the "
                     "St. Louis Fed or ICE Data Indices was seen by the session recording it"),
        "supersedes": ("rule 1 as written 2026-09-28 (FRED / ALFRED never a production source, RED) and the ICE BofA "
                       "high-yield spread's RED / excluded reading"),
        "register": "licensing-register.md, FRED / ALFRED AND ICE BofA: APPROVAL STATED BY THE OWNER, 2026-11-30 (T-107)",
    },
}

#: The FRED API Terms' notice, shown with every FRED value (https://fred.stlouisfed.org/docs/api/terms_of_use.html).
FRED_NOTICE = "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis."


def ruling_for(provider: str) -> Optional[dict]:
    """The owner ruling whose ``covers`` names ``provider``, or None."""
    p = (provider or "").strip().lower()
    for rid, row in OWNER_RULINGS.items():
        if p in (row.get("covers") or ()):
            return {"id": rid, **row}
    return None


def is_ice_bofa(series_id: str) -> bool:
    """An ICE BofA index on FRED (every one is published under a ``BAML`` id)."""
    return str(series_id or "").strip().upper().startswith("BAML")


def fred_permitted(series_id: str = "") -> tuple[bool, str]:
    """May UCT store and show members this FRED series? ``(ok, reason)``. Reads ``OWNER_RULINGS`` only: FRED itself
    needs a ruling covering ``fred``; an ICE BofA index needs one covering ``ice_bofa`` as well."""
    r = ruling_for("fred")
    if r is None:
        return False, ("FRED is not cleared: no owner ruling covers it (its terms prohibit storing, caching or "
                       "archiving FRED content without the St. Louis Fed's consent, https://fred.stlouisfed.org/legal/)")
    if is_ice_bofa(series_id) and ruling_for("ice_bofa") is None:
        return False, "this ICE BofA index is not cleared: no owner ruling covers ICE Data Indices, whose copyright it carries"
    return True, f"ok (owner ruling {r['id']}, {r['date']})"

# "fred" / "alfred" as a WORD (so "Freddie Mac" -- a separate, YELLOW publisher --
# is not caught), plus the St. Louis Fed's hosts and name.
_FRED_WORD = re.compile(r"(?<![a-z0-9])(al)?fred(?![a-z0-9])", re.IGNORECASE)
_FRED_MARKERS = ("stlouisfed", "st. louis fed", "st louis fed", "federal reserve bank of st. louis",
                 "federal reserve bank of st louis", "research.stlouisfed.org", "api.stlouisfed.org")


def _get(entry: Any, key: str, default=None):
    if isinstance(entry, Mapping):
        return entry.get(key, default)
    return getattr(entry, key, default)


def _source_text(entry: Any) -> str:
    """Every source-identifying string on the entry, lower-cased, for the FRED scan."""
    src = _get(entry, "source") or {}
    if not isinstance(src, Mapping):
        src = {"agency": getattr(src, "agency", ""), "adapter": getattr(src, "adapter", ""),
               "dataset": getattr(src, "dataset", ""), "official_url": getattr(src, "official_url", ""),
               "provider_series_id": getattr(src, "provider_series_id", ""),
               "params": getattr(src, "params", {})}
    parts = [str(src.get(k) or "") for k in ("agency", "adapter", "dataset", "official_url", "provider_series_id")]
    try:
        parts.append(json.dumps(src.get("params") or {}, sort_keys=True, default=str))
    except Exception:  # noqa: BLE001 -- unserialisable params still get scanned by str()
        parts.append(str(src.get("params")))
    # an adapter attribute directly on a spec object (adapters.base.SeriesSpec)
    parts.append(str(_get(entry, "adapter", "") or ""))
    return " ".join(parts).lower()


def is_fred_source(entry: Any) -> bool:
    """True if the entry's source is FRED/ALFRED/St. Louis Fed in ANY source field."""
    text = _source_text(entry)
    if any(m in text for m in _FRED_MARKERS):
        return True
    return bool(_FRED_WORD.search(text))


def production_eligible(entry: Any) -> tuple[bool, str]:
    """(eligible, reason). Reason is a short human string; 'ok' when eligible."""
    if is_fred_source(entry):
        # rule 1 (restated 2026-11-30): a registry entry never names FRED; FRED is read by id (`econ/fred.py`)
        return False, ("FRED/ALFRED is never a registry source: the registry is the primary agencies' product, and "
                       "FRED is read by series id through api/services/econ/fred.py under owner ruling "
                       f"{OWNER_RULING_ALL_DATA} (was, 2026-09-28: its terms prohibit storing, caching or archiving "
                       "FRED content, https://fred.stlouisfed.org/legal/)")
    status = _get(entry, "status")
    if status == SeriesStatus.EXCLUDED.value:
        return False, "status excluded"
    lic = _get(entry, "licensing") or {}
    cls = lic.get("class") if isinstance(lic, Mapping) else getattr(lic, "class_", None)
    clearance = lic.get("clearance") if isinstance(lic, Mapping) else getattr(lic, "clearance", None)
    approval = lic.get("approval_ref") if isinstance(lic, Mapping) else getattr(lic, "approval_ref", None)
    approval = (approval or "").strip() if isinstance(approval, str) else approval
    valid_cls = {c.value for c in LicenseClass}
    valid_clr = {c.value for c in Clearance}
    if cls not in valid_cls:
        return False, f"unknown licensing class {cls!r}"
    if clearance not in valid_clr:
        return False, f"unknown clearance {clearance!r}"
    if clearance == Clearance.PERMISSION_GRANTED.value and not approval:
        return False, "permission_granted without an approval_ref"
    if cls == LicenseClass.RED.value:
        return False, "licensing class RED"
    if cls == LicenseClass.YELLOW.value:
        if clearance != Clearance.PERMISSION_GRANTED.value:
            return False, f"YELLOW requires permission_granted (is {clearance})"
        return True, "ok (YELLOW with written permission " + str(approval) + ")"
    # GREEN
    if clearance not in (Clearance.CLEARED.value, Clearance.PERMISSION_GRANTED.value):
        return False, f"GREEN but clearance is {clearance}"
    return True, "ok"
