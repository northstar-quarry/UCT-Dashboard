"""THE DOOR'S SELF-CHECK OF A BUILD THAT READS A DATA SERIES: RUN WHEN THE FIGURES ARRIVE, SAID WHEN IT COULD NOT RUN.

(2026-12-21, rig set d: alerts-D005 "alert me when the put/call ratio goes above 1.2", and the same shape on other
options and earnings reads.) A JavaScript build whose outputs all come from a data series (`data: ['EV-FOR-D0']`) got no
self-check and no word of that:

1. The figures come from the symbol's financial document, which a server answers from a held copy. The first read of a
   symbol nobody has charted yet answers "pending" and starts gathering it (`pine_financial.read`: "ask again in a few
   seconds"). The check asked once, was skipped (`supply-missing`), and the reply went out saying what the build draws
   with nothing under it. `gathered` asks again for a few seconds, only while the document is on its way.
2. When the check still cannot hold a read the build declares (the skip above, a read no server lane answers, or a read
   that came back with no value on the check's bars), the reply said nothing at all, where a check that ran out of time
   says "I couldn't test this one". `unchecked_line` says the same plain thing, and why.

A figure the document says the symbol does not have is neither of these: that is a real, empty run, and it is said as one
(`door_chart_reads.HeldNone`).
"""
from __future__ import annotations

import time
from typing import Any, Callable, Mapping, Optional

#: how long a check waits for a document that is being gathered (the check's own ceiling is 15 s), and how often it asks
DATA_WAIT_S = 4.0
DATA_WAIT_STEP_S = 0.25
#: the skips of a check that could not hold a read the build declares (`door_self_verify._verify_js`)
NOT_HELD_SKIPS = ("supply-missing", "declares-reads")
#: opens as `door_self_verify.SELF_CHECK_UNFINISHED_LINE` does, so `reply_claims.DOOR_LINE` knows it as the door's own
UNCHECKED_LINE = ("I couldn't test this one on your chart's bars, because the data it reads was not ready for the test, "
                  "so check that it draws.")


def _on_its_way(sym: str) -> bool:
    """Is the symbol's financial document still being gathered (`pending`)? Never raises."""
    try:
        from api.services import ast_data_supply as ads
        doc = ads.financial_document(sym)
        return isinstance(doc, Mapping) and doc.get("state") == "pending"
    except Exception:                                  # noqa: BLE001 -- unreadable: not waited for
        return False


def gathered(supply: Callable[[Any], Any], rows: Any, sym: str, wait_s: Optional[float] = None,
             sleep: Optional[Callable[[float], None]] = None) -> Any:
    """``supply(rows)``. When it raises ``NotSupplied`` and ``sym``'s document is on its way, it is asked again every
    ``DATA_WAIT_STEP_S`` for at most ``wait_s`` (`DATA_WAIT_S`); a read that is not coming (refused, another symbol's, a
    field the document lacks) is raised at once, and so is one still not in hand when the wait ends."""
    from api.services import door_chart_reads as der
    ends = time.monotonic() + (DATA_WAIT_S if wait_s is None else wait_s)
    waited = False
    while True:
        try:
            return supply(rows)
        except der.NotSupplied:
            if time.monotonic() >= ends:
                raise
            if not _on_its_way(sym):
                if waited:                             # it landed between that ask and this look: asked once more
                    return supply(rows)
                raise
            waited = True
            (sleep or time.sleep)(DATA_WAIT_STEP_S)


def reads_data(source: Any) -> bool:
    """Does this JavaScript program declare a UCT data read (`data: [...]`, or a list built in code)? Never raises."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import script_js_conversation as sjs
        if not isinstance(source, str):
            return False
        return bool(sjs.declared_data(source)) or bool(dsv.BUILT_READ_LIST.search(source))
    except Exception:                                  # noqa: BLE001
        return False


def unchecked_line(verdict: Any, source: Any) -> Optional[str]:
    """`UNCHECKED_LINE` for a program that reads a data series when its check could not hold that read: skipped for it
    (`NOT_HELD_SKIPS`), or run with a declared read empty on every bar and nothing found (`door_self_verify.unread`).
    None for every other verdict: a check that ran says its own line, and a build that reads no data series is not
    this module's. Never raises."""
    try:
        if not reads_data(source):
            return None
        if not getattr(verdict, "ran", False):
            held = getattr(verdict, "skipped", "") not in NOT_HELD_SKIPS
        else:
            facts = getattr(verdict, "facts", None) or {}
            held = not facts.get("unread") or bool(getattr(verdict, "findings", None))
        if held:
            return None
        from api.services import door_breadth_reads   # (2026-12-23) market breadth not in hand: named, in plain words
        from api.services import door_selfcheck_samples   # (2026-12-31) a list as it stands now: run on made entries
        return door_selfcheck_samples.said(verdict) or door_breadth_reads.unchecked_said(verdict, source) or UNCHECKED_LINE
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None
