"""THE DOOR'S SELF-CHECK OF A BUILD THAT READS MARKET BREADTH: THE SERIES THE CHART READS, AND, WHEN IT IS NOT IN HAND, WHICH.

(2026-12-23, rig set n capability-N083: "NYSE advancers minus decliners as a histogram", every sample of both arms.) A
JavaScript build reading UCT's own exchange counts (`data: ['ADD']`, `'ADVN.NY'`, `'DECL.NQ'`, ...) went out with "I
couldn't test this one on your chart's bars, because the data it reads was not ready for the test, so check that it
draws", while the chart drew it:

1. The chart reads these six ids (`formulaDataReads.json`, venue `USI`) as the formula `sym('ADD', close)` over the rows of
   the breadth door, `GET /api/pine/breadth/USI:ADD` (`pine_breadth.read`), filed under the chart's own key `USI~ADD`
   (`breadthSupply.js`). The check sent them to the alert lane, which answers no breadth (`data-read:not-on-server`), and
   to `door_self_verify.market_read`, which knows only the series `/api/bars` routes as breadth (`NYSE:ADV`): the bare
   `ADD` routes as a stock there. So the check never ran (`declares-reads`). `usi_columns` reads the same rows the breadth
   door answers, held only, and runs the same formula on the chart's own engine with them under the same key.
2. A ported program reads a breadth series' open, high and low too (`deepvueReads.json` `fields`, under `<id>|<field>`);
   the check supplied the close alone, so those read null on every bar. `port_fields` names every field such a read uses.
3. When the series is truly not in hand, the line names the reads in plain words (`unchecked_said`) instead of asking
   the member to check that it draws.

Kill switch: `DOOR_BREADTH_SELFCHECK=off` (every part above, the old behaviour exactly).
"""
from __future__ import annotations

import logging
import os
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

ENV = "DOOR_BREADTH_SELFCHECK"
#: the chart's key for a breadth door's rows (`breadthSupply.js`: the secondary key `USI~<SPELLING>`)
CHART_KEY = "USI~{read}"
#: opens as `door_selfcheck_data.UNCHECKED_LINE` does, so `reply_claims.DOOR_LINE` knows it as the door's own
NAMED_LINE = "I couldn't test this one on your chart's bars, because UCT had no {names} data in hand for the test."
NAMES_SAID = 3


def on() -> bool:
    return (os.environ.get(ENV) or "").strip().lower() not in ("0", "false", "off", "no")


def _vocabulary() -> Mapping[str, Mapping[str, Any]]:
    from api.services import data_registry
    return data_registry.vocabulary()


def usi_read(did: Any) -> Optional[str]:
    """The breadth door's spelling (`USI:ADD`) of a data read the chart reads off that door, or None. Never raises."""
    try:
        from api.services import pine_breadth
        t = str(did or "").strip().upper()
        rec = _vocabulary().get(t) or {}
        if rec.get("venue") != "USI" or rec.get("family") != "breadth":
            return None
        spelling = f"USI:{t}"
        return spelling if "refusal" not in pine_breadth.resolve(spelling) else None
    except Exception:                                  # noqa: BLE001 -- not known: the read is decided as before
        return None


def usi_reads(ids: Sequence[Any]) -> List[str]:
    """The ids of ``ids`` the chart reads off the breadth door, in order (none when switched off)."""
    return [str(d) for d in ids if usi_read(d)] if on() else []


def served() -> bool:
    """Is the breadth door open at all (`pine_breadth.stage`, its licence)? Closed, the chart is answered nothing either."""
    try:
        from api.services import pine_breadth
        return pine_breadth.stage() != "off" and not pine_breadth.licence_refusal()
    except Exception:                                  # noqa: BLE001
        return False


def held_rows(did: str, wait_s: float = 0.0, sleep: Optional[Callable[[float], None]] = None) -> List[Dict[str, Any]]:
    """The breadth door's rows of one read as the chart holds bars (`t` the session date; the close also as open, high and
    low, which `bar.data` never reads), oldest first. A door still gathering is asked again for at most ``wait_s``.
    [] when it is not in hand. Never raises."""
    from api.services import pine_breadth
    spelling = usi_read(did)
    if not spelling or not served():
        return []
    ends = time.monotonic() + max(0.0, wait_s)
    while True:
        try:
            doc = pine_breadth.read(spelling)
        except Exception:                              # noqa: BLE001 -- not read: not checked
            logger.warning("door_breadth_reads: %s could not be read", spelling, exc_info=True)
            return []
        if doc.get("state") != "pending" or time.monotonic() >= ends:
            break
        (sleep or time.sleep)(0.25)
    if doc.get("state") != "ready":
        return []
    out = []
    for r in doc.get("rows") or []:
        c, d = r.get("c"), r.get("d")
        if isinstance(c, (int, float)) and not isinstance(c, bool) and isinstance(d, str) and d:
            out.append({"t": d, "o": c, "h": c, "l": c, "c": c, "v": 0})
    return out


def usi_columns(ids: Sequence[str], sym: str, tf: str) -> Callable[[Sequence[Mapping[str, Any]]], Dict[str, list]]:
    """``rows -> {id: one value or None per bar}``: each read as the chart computes it, `sym(<id>, close)` on the chart's
    own engine (`door_self_verify.engine_columns`) with the breadth door's rows under the chart's key. Raises
    ``door_chart_reads.NotSupplied`` naming the reads not in hand (the check is then skipped, `supply-missing`)."""
    from api.services import door_chart_reads as der
    from api.services import door_selfcheck_data
    from api.services import door_self_verify as dsv
    from api.services import door_verify_engine as dve
    held: Dict[str, list] = {}
    done: Dict[tuple, Dict[str, list]] = {}

    def columns(rows: Sequence[Mapping[str, Any]]) -> Dict[str, list]:
        if not rows:
            return {did: [] for did in ids}
        key = (len(rows), rows[0].get("t"), rows[-1].get("t"))
        if key in done:
            return done[key]
        if not dve.available():
            raise der.NotSupplied("no engine for a breadth read")
        if not held:
            missing = []
            ends = time.monotonic() + door_selfcheck_data.DATA_WAIT_S   # one wait for all of them, never one each
            for did in ids:
                got = held_rows(did, ends - time.monotonic())
                if len(got) < 30:
                    missing.append(did)
                held[did] = got
            if missing:
                held.clear()
                raise der.NotSupplied(f"{','.join(missing)} not held")
        trees = [{"type": "sym", "value": did, "args": [{"type": "series", "name": "close"}]} for did in ids]
        got = dsv.engine_columns(trees, rows, sym, tf, {CHART_KEY.format(read=did): held[did] for did in ids})
        if got is None:
            raise der.NotSupplied(f"{','.join(ids)[:80]}: the engine did not answer")
        out = dict(zip(ids, got))
        done[key] = out
        return out
    return columns


def port_fields(source: Any, ids: Sequence[str]) -> Dict[str, List[str]]:
    """``{id: fields}`` for each of ``ids`` a ported program reads whole (`deepvueReads.json` `fields`, close first), as the
    chart supplies it (`scriptColumns.js::dataColumns`); {} for any other program, or when switched off."""
    try:
        if not on() or not isinstance(source, str):
            return {}
        from api.services import data_registry
        from api.services import script_server_lane as ssl
        reads = set(ssl.port_reads({"compute": {"source": source}}).values())
        fields = [str(f) for f in data_registry.deepvue_reads().get("fields") or []]
        return {did: fields for did in ids if did in reads and fields}
    except Exception:                                  # noqa: BLE001 -- the close alone, as before
        return {}


def breadth_read(did: Any) -> bool:
    """Is this data read market breadth (a breadth door read, or a market series `/api/bars` serves as breadth)?"""
    t = str(did or "").split("|")[0]
    if usi_read(t):
        return True
    try:
        rec = _vocabulary().get(t.strip().upper()) or {}
        if "breadth" not in str(rec.get("family") or ""):
            return False
        from api.services import door_self_verify as dsv
        return dsv.market_read(t)
    except Exception:                                  # noqa: BLE001
        return False


def read_name(did: str) -> str:
    """A read's short name in the member's words (`scriptColumns.js::readName`'s rule), else its id."""
    words = str((_vocabulary().get(did.strip().upper()) or {}).get("words") or "")
    short = words.split(" (")[0].split(", ")[0].strip()
    return short or did


def unchecked_said(verdict: Any, source: Any) -> Optional[str]:
    """`NAMED_LINE` when the reads the check could not hold are all market breadth: those named in the check's own facts
    (`unread`), or, for a check that could not start, every data read the program declares. None otherwise (the caller
    keeps its own line). Never raises."""
    try:
        if not on() or not isinstance(source, str):
            return None
        from api.services import script_js_conversation as sjs
        facts = getattr(verdict, "facts", None) or {}
        reads = facts.get("unread") if getattr(verdict, "ran", False) else sjs.declared_data(source)
        ids = list(dict.fromkeys(str(r).split("|")[0] for r in reads or [] if str(r).strip()))
        if not ids or not all(breadth_read(d) for d in ids):
            return None
        names = list(dict.fromkeys(read_name(d) for d in ids))
        if len(names) > NAMES_SAID:
            names = names[:NAMES_SAID] + [f"{len(names) - NAMES_SAID} more breadth reads"]
        said = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " or " + names[-1]
        return NAMED_LINE.format(names=said)
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None
