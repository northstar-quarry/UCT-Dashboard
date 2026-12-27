"""(2026-12-27, rig set x: challenge-X036, 5 of 12 graded builds, 3 of them failed) A BACKTEST THAT SHOWS NO RESULTS.

A member describes a strategy (entries, a stop, a scale-out, sizing) without the word "table". Half the stored builds
traded it on the lane's trade tools (`bar.trade.enter` / `exit`) and never read the trade book's results
(`bar.trade.stats()`): no table of trades, win rate, return and drawdown, and the reply only offered one. A follow-up
about "the table" then drew a one-row table. Every build that read `stats()` drew the table; the helper is there.

`findings`: one `door_self_verify.Finding` for the JavaScript lane's one self-check repair round when the program
trades on `bar.trade`, reads neither `stats()` nor `trades()`, and the member's words name a trade test and never turn a
table away. Its repair is started whenever a repair call fits the turn (`whenever_fits`). Read off the program's text
alone, no model call. ``DOOR_RESULTS_TABLE=off``: no finding. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, List

ENV = "DOOR_RESULTS_TABLE"
CODE = "results-table-missing"

REPAIR = ("A BACKTEST SHOWS ITS RESULTS. On bar.isLast draw bar.rows from bar.trade.stats(): trades, win rate, total "
          "return, max drawdown, in the one table with any row it already has. Say so in `reply`, never as an offer. "
          "Change nothing else.")

#: the member's words name a trade test (any turn of the conversation)
_ASKED = re.compile(r"(?i)backtest|strateg|\btrades?\b|win.?rate|drawdown|total return|profit factor"
                    r"|\b(?:buy|long|short)\w*\b[^\n]{0,200}\b(?:sell|exit|cover|stop|target)")
#: ...and never turn a table or its numbers away
_REFUSED = re.compile(r"(?i)\b(?:no|without|remove|delete|drop|hide|skip|get rid of|take (?:out|off|away)"
                      r"|don'?t (?:want|need|show|add|draw))\b[^.!?\n]{0,30}\b(?:table|stats|statistics|results)\b")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def missing(source: Any, message: Any = "", asked_before: Any = ()) -> bool:
    """Does a program that trades on `bar.trade` read no results from it, on a conversation that asks a trade test?"""
    try:
        if not on() or not isinstance(source, str) or "enter" not in source:
            return False
        from api.services.door_trade_sizing import _compute, _plain   # one reading of a program's code
        compute = _compute(_plain(source))
        if not re.search(r"\bbar\s*\.\s*trade\b", compute) or not re.search(r"\.\s*enter\s*\(", compute):
            return False
        if re.search(r"\.\s*(?:stats|trades)\s*\(", compute):
            return False
        words = "\n".join(w for w in [message, *(asked_before or ())] if isinstance(w, str))
        return bool(_ASKED.search(words)) and not _REFUSED.search(words)
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return False


def findings(source: Any, message: Any = "", asked_before: Any = ()) -> List[Any]:
    """At most one `door_self_verify.Finding` (`CODE`); the repair alone is told. Never raises."""
    try:
        if not missing(source, message, asked_before):
            return []
        from api.services.door_self_verify import Finding
        return [Finding(CODE, "results", "it trades but shows no results table", detail=REPAIR)]
    except Exception:                                  # noqa: BLE001
        return []


def whenever_fits(found: Any) -> bool:
    """Is this module's finding among ``found``? Repaired whenever a repair call fits the turn. Never raises."""
    try:
        return any(getattr(f, "code", None) == CODE for f in found or ())
    except Exception:                                  # noqa: BLE001
        return False
