# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-22) ONE RUN ON THE CHART'S LONGER HISTORY, NOT TWO.

`door_self_verify._verify_js` can run a JavaScript build on the chart's longer history twice in one check: once to
catch a throw or a drawing cap met only further back (the "longer run"), and once more to confirm a silence or count a
signal there. When neither run carries a recorder, the two are the same program on the same bars with the same reads,
and the second took as long as the first (0.2 to 1.5 s on the measured run).

`same` hands the second caller the first run's result ONLY when the run is the same run BY CONSTRUCTION:
  * the program text is equal (a run carrying `door_run_probe`'s recorder has another text, and is run);
  * the bars are the SAME LIST OBJECT (the check reads its history once and keeps it), not merely equal bars;
  * the reads supplied compare equal by value. The supply is still asked for a second time, exactly as before, so
    whatever it notes is noted; a supply that holds a function (another symbol or timeframe, read as the run goes)
    never compares equal to another supply's, so those builds are run again as before;
  * the program reads neither the clock nor a random number, so two runs of it cannot differ.
The result handed over is a deep copy: nothing the second reader does can reach the first run's.

SWITCH: ``DOOR_VERIFY_REUSE=off`` runs it twice again (default on). No model call is involved either way.
"""
from __future__ import annotations

import copy
import logging
import os
import re
from typing import Any, List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)

ENV = "DOOR_VERIFY_REUSE"
#: a program whose two runs on the same bars may differ: it is always run again
UNREPEATABLE = re.compile(r"\bMath\s*\.\s*random\b|\bDate\b|\bperformance\b|\bcrypto\b")

Made = Tuple[str, List[Any], Mapping[str, Any], Any]


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def made(source: str, rows: List[Any], given: Mapping[str, Any], result: Any) -> Made:
    """A finished run, as `same` reads it: the program, the very list of bars, the reads it was given, its result."""
    return (source, rows, given, result)


def same(earlier: Optional[Made], source: Any, rows: Any, given: Any) -> Optional[Any]:
    """The result of ``earlier`` (a deep copy) when a run of ``source`` on ``rows`` with ``given`` is that run again;
    None for anything else, and the caller runs it. Never raises."""
    try:
        if earlier is None or not on():
            return None
        was_source, was_rows, was_given, result = earlier
        if not isinstance(source, str) or source != was_source or UNREPEATABLE.search(source):
            return None
        if rows is not was_rows or not isinstance(result, dict):
            return None
        if not _equal(given, was_given):
            return None
        return copy.deepcopy(result)
    except Exception:                                   # noqa: BLE001 -- unsure: it is run
        logger.debug("[verify-reuse] could not compare two runs", exc_info=True)
        return None


def _equal(a: Any, b: Any) -> bool:
    """Equal by VALUE, of plain data only: dicts, lists, tuples, text, numbers, booleans and None, with the same types
    all the way down. Anything else (a function, an object) is equal only to itself, and a NaN to nothing."""
    if a is b and not isinstance(a, float):
        return True
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_equal(v, b[k]) for k, v in a.items())
    if isinstance(a, (list, tuple)):
        return len(a) == len(b) and all(_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, (str, int, float, bool)) or a is None:
        return a == b
    return False
