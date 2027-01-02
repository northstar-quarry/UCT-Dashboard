"""WHAT WAS SILENT BEFORE A FOLLOW-UP IS NOT THE FOLLOW-UP'S FAULT (2027-01-01, a six-message conversation).

A member added a state for a stretch far above the average. It had never happened on their stock, and they were told so. Each
later follow-up (a taller strip, a count in the corner) was still checked as if it had broken that state: the line was said
again under every reply, and on the last one the repair it asked for lowered the member's own percentage "so it shows".

So on a follow-up, a finding that an output shows nothing (`door_self_verify.SHOWS_NOTHING_CODES`) is dropped when the version
before had the very same one. It stays when the member is asking about what shows, and when the follow-up moved a number
that a setting starts at (then whether it fires is news). One more run, only when there is such a finding.

``DOOR_SILENT_BEFORE=off`` switches it off. Nothing here raises, and nothing here calls a model.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any, Callable, Dict

logger = logging.getLogger(__name__)
ENV = "DOOR_SILENT_BEFORE"
#: words about what shows or works: the silence may be what the member is writing about
_ABOUT_SHOWING = re.compile(r"\b(?:never|nothing|none|no|not|isnt|doesnt|dont|didnt|cant|wont|empty|blank|missing|where|why|fix\w*|broken|"
                            r"show\w*|see|appear\w*|work\w*|fire[sd]?|trigger\w*)\b|n't\b", re.I)
_DEFAULT = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{[^{}]*?\bdefault\s*:\s*(-?[\d.]+)")
#: added to the repair of an output that shows nothing (`door_self_verify.repair_note`)
KEEP_NUMBERS = ("A number the member gave stays exactly as they gave it, even when nothing on this chart reaches it: then the build is right, "
                "so send it back with that number unchanged and say in `reply` how close the chart came. Fix only a condition that is written "
                "wrong.")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _starts(source: str) -> Dict[str, str]:
    return dict(_DEFAULT.findall(source))


def moved_a_number(source: str, prior: str) -> bool:
    """Did the follow-up change the number a setting of both versions starts at?"""
    now, was = _starts(source), _starts(prior)
    return any(was[k] != now[k] for k in was.keys() & now.keys())


def settled(verdict: Any, source: Any, prior_source: Any, message: Any, verify: Callable[[str], Any]) -> Any:
    """``verdict`` (the check of ``source``) less each silence the version before had too. ``verify(prior_source)`` is its check."""
    try:
        from api.services import door_self_verify as dsv
        quiet = [f for f in getattr(verdict, "findings", None) or [] if f.code in dsv.SHOWS_NOTHING_CODES]
        if (not on() or not quiet or not getattr(verdict, "ran", False) or not isinstance(prior_source, str) or not prior_source.strip()
                or not isinstance(source, str) or _ABOUT_SHOWING.search(str(message or "")) or moved_a_number(source, prior_source)):
            return verdict
        before = verify(prior_source)
        had = {(f.code, f.key) for f in before.findings} if getattr(before, "ran", False) else set()
        same = [f for f in quiet if (f.code, f.key) in had]
        if same:
            verdict.findings = [f for f in verdict.findings if f not in same]
            verdict.facts = {**verdict.facts, "silent_before": [f.key for f in same]}
    except Exception:                                  # noqa: BLE001 -- the verdict as the check made it
        logger.exception("[self-verify] the version before could not be read")
    return verdict
