"""H8 (2026-11-29) -- THE NIGHTLY RE-CHECK OF EVERY SAVED INDICATOR.

When an engine change or a data change moves a member's values, the member is told: which bars, the old and the
new value, and why. Plan: ``reports/indicator-ecosystem/FINAL-VISION-AND-PLAN-2026-11-28.md`` Part H, lane H8.

HOW IT WORKS (one definition, one night)
  1. THE REFERENCE. One symbol and timeframe per definition: the one its H5 marks name (``meta.expectations``, the
     most common pair), else ``SPY`` on ``D``. A saved document records no symbol of its own.
  2. THE SAME CLOSED BARS. The fingerprint stored last night names its window (first and last bar time). Tonight
     the SAME window is read again from the local store (``local_bars.read_bars``, no network) and computed again
     through the SERVER lane the alerts and scans use (``alert_user_series``: the formula evaluator's columns, the
     script lane's QuickJS prelude, the runtime lane's service). The window is pinned, never "the latest N": a
     series that moved forward a bar cannot move a value, because the input is byte-for-byte the bars it was.
  3. THE COMPARISON. Bars both computations hold, and only those (``compare``). A value that moved past the
     tolerance is a finding with its bar, old and new; a mark that passed and now fails is a finding too.
  4. THE REASON, decided from what the fingerprint recorded (``classify``):
        ``data-revised`` the window's bars are not the bars they were (a heal, a split fix, a vendor correction);
        ``data-late``    ... and last night those bars were LATE (the store's newest closed bar was behind the last
                         session; H10's rule for a feed that has not arrived), so they have since filled in;
        ``engine``       the bars are the same and the engine stamp moved (``engine_stamp``);
        ``unknown``      the bars and the engine are both the same, and still a value moved.
  5. THE NEW BASELINE: the latest closed window, fingerprinted for tomorrow.

WHAT IT NEVER DOES
  * ⛔ A FORMING BAR IS NEVER READ: every window ends at ``indicator_alert_evaluator.closed_bar_index``.
  * ⛔ A DEFINITION THE SERVER CANNOT COMPUTE IS NEVER "UNCHANGED". It is recorded as ``not-rechecked`` with the
    lane's own sentence (a data read alerts refuse, a2 a758007c2a; a script on a host without QuickJS; a version
    the engine withholds; another symbol whose window cannot be pinned). Its previous fingerprint is kept, so the
    compare resumes the night it becomes computable again.
  * ⛔ NO EMAIL. The member is told in the app: the served row carries ``recheck`` (the Builder's list and editor
    show it) and the bell gets one private alert per change row (``alerts.add_alert``, which never posts a private
    alert to Discord).

COST (measured, ``tests/test_definition_recheck.py::test_the_cost_per_definition_is_measured``): a formula
column over 300 daily bars is ~1 ms on this box; a whole re-check (two windows, fingerprints, store writes) a few
ms. The cap (``NIGHTLY_CAP``), the batches (``BATCH``, a pause between each so the web pod's request threads get
the interpreter) and the wall-clock budget (``TIME_BUDGET_S``) bound the night whatever the population becomes.
A runtime-lane definition costs one request to the runtime service, which runs off this pod.

FLAG: ``INDICATOR_RECHECK_ENABLED``, default ON (owner rule: live when ready). ``0`` stops the job; the stored
fingerprints and change rows stay (a kill switch is never a delete).
"""
from __future__ import annotations

import contextlib
import functools
import hashlib
import json
import math
import os
import pathlib
import time
from collections import Counter
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

FLAG = "INDICATOR_RECHECK_ENABLED"

#: The reference when a definition's marks name none.
DEFAULT_SYMBOL = "SPY"
DEFAULT_TF = "D"
#: Closed bars per fingerprint window, and the most a window is stretched to reach a member's oldest mark.
WINDOW_BARS = 300
MAX_WINDOW_BARS = 1500
#: The newest values kept per output (the bars a change row can quote old and new for).
LAST_K = 30
#: Bars per block hash (a change older than the kept tail is located to its block's span).
BLOCK = 50
#: Two values agree within this relative tolerance (the cross-lane contract's, `alert_user_series` D-A2).
REL_TOL = 1e-9
ABS_TOL = 1e-12
#: The night's bounds. Measured cost is a few ms per definition; the cap keeps a large population a bounded job.
NIGHTLY_CAP = 2000
BATCH = 25
BATCH_PAUSE_S = 0.25
TIME_BUDGET_S = 240.0
#: The most findings one change row quotes.
MAX_FINDINGS = 12

STATUS_CHECKED = "checked"
STATUS_NOT_RECHECKED = "not-rechecked"

REASON_ENGINE = "engine"
REASON_DATA_REVISED = "data-revised"
REASON_DATA_LATE = "data-late"
REASON_UNKNOWN = "unknown"
REASONS = (REASON_ENGINE, REASON_DATA_REVISED, REASON_DATA_LATE, REASON_UNKNOWN)

REASON_WORDS = {
    REASON_ENGINE: "UCT's indicator engine changed since the last check (same bars, new maths)",
    REASON_DATA_REVISED: "the price bars themselves were revised since the last check",
    REASON_DATA_LATE: "the price data was late at the last check and has since filled in",
    REASON_UNKNOWN: "the bars and the engine are the same as at the last check, so the cause is not known",
}

ALERT_TYPE = "indicator_recheck"


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip().lower() not in ("0", "false", "off", "no")


# ─── the engine stamp ────────────────────────────────────────────────────────
#
# ⭐ ADDED BY H8: the server lanes carried no version of their own. The stamp is the BYTES of the code and tables
# that compute a lane's values, hashed, plus the grammar's table version and the script engine's declared number.
# Any change to how a value is computed moves it; nothing else does. A stamp that moved while the values did not
# is not news and makes no row.

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_LANE_FILES = {
    "ast": ("api/services/ast_interpret.py", "api/services/ast_table.py", "api/services/indicator_compute.py",
            "api/services/pine_compare.py", "api/services/ast_bar_index_shift.py", "api/services/ast_bind.py",
            "api/services/block_runs.py", "api/services/alert_user_series.py",
            "app/src/components/chart/engine/ast/closedTable.json"),
    "script": ("api/services/script_server_lane.py", "api/services/alert_user_series.py",
               "app/src/components/chart/engine/jsLane/prelude.js"),
    "runtime": ("api/services/runtime_server_lane.py", "api/services/pine_runtime_client.py",
                "api/services/alert_user_series.py"),
}


@functools.lru_cache(maxsize=8)
def engine_stamp(kind: str) -> str:
    """``<kind>:<12 hex>`` -- what this process computes lane ``kind`` with."""
    h = hashlib.sha256()
    for rel in _LANE_FILES.get(kind, ()):
        p = _ROOT / rel
        h.update(rel.encode())
        try:
            h.update(p.read_bytes())
        except OSError:
            h.update(b"<missing>")
    try:
        from api.services import user_definitions
        h.update(repr((user_definitions._current_table_version(), user_definitions.SCRIPT_ENGINE_VERSION)).encode())
    except Exception:  # noqa: BLE001
        h.update(b"<no-version>")
    return f"{kind}:{h.hexdigest()[:12]}"


def lane_kind(definition: Mapping[str, Any]) -> str:
    from api.services import alert_user_series as aus
    from api.services import script_definitions
    if aus.is_runtime_document(definition):
        return "runtime"
    if script_definitions.is_script(definition):
        return "script"
    return "ast"


# ─── computing a definition on the server lane ───────────────────────────────

class NotComputable(Exception):
    """The server cannot compute this definition; ``sentence`` says why, in the lane's own words."""

    def __init__(self, sentence: str):
        super().__init__(sentence)
        self.sentence = sentence


def compute_columns(row: Mapping[str, Any], bars: List[Mapping[str, Any]], sym: str, tf: str,
                    params: Optional[Mapping[str, Any]] = None,
                    outputs: Optional[Sequence[str]] = None, data_reads: bool = False,
                    other_reads: bool = False, name_blanks: bool = False, own_frames: bool = False) -> tuple:
    """``({output: column}, {output: why not computed})`` over ``bars`` on the server lane.
    RAISES ``NotComputable`` when no output can be computed.

    ``params`` (2026-12-12, plan item 4): the member's settings, as an alert row stores them (``params_json``), handed
    to every value function exactly as the alert lane hands them (``call_series``): the chart's settings, not the
    author's defaults. ``None`` is the defaults (what H8's re-check fingerprints). ``outputs``: compute only these
    (a scan or a column names the outputs it reads; the rest are not run).

    ``data_reads`` (2026-12-28): compute an output that reads UCT data (a script's ``bar.data``, a formula's data
    read). The value functions always could: the alert lane calls the same ones, and each read is placed point in time
    on these bars by the server's own supply. The NIGHTLY RE-CHECK leaves it off, for its own reason: a late feed fills
    in and a series revises, so a value that moved overnight is not a change it can attribute. A table column asks
    "what is it now" and turns it on (``indicator_columns.columns_for``).

    ``other_reads`` (2026-12-28): compute an output that reads ANOTHER SYMBOL or a HIGHER TIMEFRAME, for the same
    reason and by the same callers. The value functions are the alert lane's, which place another symbol's bars on
    these bars by exact time (``alert_user_series._symbol_bars``; a bar the other symbol lacks is no value, never a
    carried one) and a week or a month from the bars it is handed. An output left with no value on the newest bar
    because the other symbol has no bar there is NAMED (``_absent_read``), not handed back as a blank; a SCRIPT's
    output is named there whatever it answered (its arithmetic on the missing read is a number, not a blank). Off,
    both are named as before.

    ``name_blanks`` (2026-12-28, seen on production): an output with no value on ANY bar is named with the engine's
    own reason where it has one (``_blank_reason``: a timeframe below these bars, a daily read on daily bars, a history
    shorter than it reads), instead of handed back as a column of blanks a table can only call "no value". Off (the
    nightly re-check), the blank column is returned as before.

    ``own_frames`` (2026-12-29): compute a script's weekly and monthly reads of ITS OWN symbol on daily bars whatever
    the size of the table. They are built from the bars handed in (no other bar is read), as a formula's ``tf(…, 'W')``
    always was here. Off (the nightly re-check), a script that declares one is named as before."""
    from api.services import alert_user_series as aus
    from api.services import user_definitions
    definition = row.get("definition") or {}
    def_id = str(row.get("def_id"))
    why = user_definitions.engine_withheld_reason(row)
    if why:
        raise NotComputable(f"today's engine withholds this version ({why})")
    try:
        aus._gate_lane(row)
    except aus.AdmissionRefused as exc:
        raise NotComputable(str(exc)) from exc
    kind = lane_kind(definition)
    skipped: Dict[str, str] = {}
    fns: List[tuple] = []
    plot_keys = [str((p or {}).get("key")) for p in (definition.get("plots") or [])
                 if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]
    if kind == "script":
        # ⭐⭐ (2026-11-30, gap #1) a script that reads another symbol or a higher timeframe is named, as a formula plot
        # reading another symbol is: its other bars cannot be pinned to last night's window
        from api.services import script_server_lane as _ssl
        syms, tfs = _ssl.script_reads(definition)
        # ⭐⭐ (2026-12-01) and its UCT data reads (`bar.data`), each placed point in time from its own feed
        data = [str(d) for d in (definition.get("compute") or {}).get("data") or []]
        own = own_frames and tf == "D" and not any(isinstance(x, Mapping) and x.get("scriptRead")
                                                   for x in (definition.get("inputs") or []))
        named = ([] if other_reads else syms + [f"the {t} timeframe" for t in tfs if not (own and t in ("W", "M"))]) \
            + ([] if data_reads else data)
        if named:
            for k in plot_keys:
                skipped[k] = ("it reads " + ", ".join(named) + ", whose "
                              "values this check cannot pin to last night's window")
            plot_keys = []
        # (2026-12-29) a program that reads a timeframe below these bars is named in a table's words, before its value
        # functions are built (building them refuses the whole program in an alert's words)
        low = aus.script_lower_timeframe_why(definition, params, tf) if name_blanks and plot_keys else None
        if low:
            for k in plot_keys:
                skipped[k] = low[1]
            plot_keys = []
        try:
            fns = [(k, aus._make_script_value_fn(def_id, k, definition)) for k in plot_keys]
        except aus.AdmissionRefused as exc:       # a data family the server does not supply: named, never a 500
            raise NotComputable(str(exc)) from exc
    elif kind == "runtime":
        fns = [(k, aus._make_runtime_value_fn(row, def_id, k, definition))
               for k in aus.runtime_output_keys(definition) if k != aus.ALERT_CALLS_KEY]
    else:
        try:
            aus._gate_budget(definition, def_id)
            admissible, withheld = aus.plot_admissions(def_id, definition)
        except aus.AdmissionRefused as exc:
            raise NotComputable(str(exc)) from exc
        for address, exc in withheld.items():
            if exc.gate != "presentation":
                skipped[address.split(".", 1)[1]] = str(exc)
        for address, fn in admissible:
            key = address.split(".", 1)[1]
            reads = tuple(getattr(fn, "reads_symbols", ()) or ())
            if reads and not other_reads:
                skipped[key] = ("it reads another symbol (" + ", ".join(reads) + "), whose bars this check "
                                "cannot pin to last night's window")
                continue
            # ⭐⭐ E106 Unit 8 -- a UCT data read (breadth, Market Indicators, the options log, FINRA) is computed by
            # the server lane now, but its series is not the bar store's: a late feed fills in and a series revises,
            # so tonight's value moving is not a change this check can attribute. Named, never "unchanged".
            data = tuple(getattr(fn, "reads_data", ()) or ())
            if data and not data_reads:
                skipped[key] = ("it reads UCT data (" + ", ".join(data) + "), whose values this check cannot pin to "
                                "last night's window (a late feed fills in, a series revises)")
                continue
            fns.append((key, fn))
    if outputs is not None:
        wanted = {str(o) for o in outputs}
        fns = [(k, fn) for k, fn in fns if k in wanted]
        skipped = {k: v for k, v in skipped.items() if k in wanted}
    columns: Dict[str, list] = {}
    for key, fn in fns:
        try:
            col = aus.call_series(fn.column, list(bars), dict(params or {}), tf=tf, sym=sym)
        except Exception as exc:  # noqa: BLE001 -- a refusal or a failure is named, never read as "unchanged"
            skipped[key] = str(getattr(exc, "sentence", "") or exc)[:300] or type(exc).__name__
            continue
        if not isinstance(col, list) or len(col) != len(bars):
            skipped[key] = "the server lane answered a column of the wrong length"
            continue
        clean = [v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
                 for v in col]
        # a formula carries a missing bar through as no value; a script's arithmetic turns the same blank into a number
        # (JavaScript: null / x is 0), so a script is asked whether the bar was there whatever it answered
        if other_reads and clean and (clean[-1] is None or kind == "script"):
            absent = _absent_read(fn, bars, tf, sym)
            if absent:
                skipped[key] = absent
                continue
        # ⭐⭐ (2026-12-28, seen on production) and the same for a UCT data read the supply could not hand over (figures
        # still being gathered, a store with no rows): the lane answers no value on every bar and drops the reason
        if data_reads and clean and (clean[-1] is None or kind == "script"):
            unsupplied = _unsupplied_data(definition, kind, fn, bars, tf, sym)
            if unsupplied:
                skipped[key] = unsupplied
                continue
        if name_blanks and clean and not any(v is not None for v in clean):
            blank = _blank_reason(fn, bars, params, tf, sym)
            if blank:
                skipped[key] = blank
                continue
        columns[key] = clean
    if not columns:
        raise NotComputable("; ".join(f"{k}: {v}" for k, v in skipped.items())
                            or "it declares no output the server computes")
    return columns, skipped


def _blank_reason(fn: Any, bars: Sequence[Mapping[str, Any]], params: Optional[Mapping[str, Any]], tf: str,
                  sym: str) -> Optional[str]:
    """Why an output has no value on any bar, in a TABLE's words, where its value function can say
    (``alert_user_series``'s ``blank_why``); None where it cannot (a blank stays a plain "no value")."""
    from api.services import alert_user_series as aus
    ask = getattr(fn, "blank_why", None)
    if not callable(ask):
        return None
    try:
        why = ask(list(bars), dict(params or {}), tf, sym)
    except Exception:  # noqa: BLE001 -- the reason is a courtesy: without it the cell says "no value"
        return None
    if not why:
        return None
    code, sentence = str(why[0]), str(why[1])
    if code == aus.DAILY_READ_ON_DAYS:
        return ("it reads the last finished day the way a chart below a day shows it (`tf` of 'D'), and this is "
                "computed on bars of a day or longer, where that is not drawn. Read the value itself here (`close` is "
                "the day's own close)")
    if code == aus.BLANK_SHORT_HISTORY:
        return "%s (UCT holds %d closed bars of %s on this timeframe)" % (sentence, len(bars), sym)
    return sentence


def short_history(why: Any) -> bool:
    """Is this reason a history shorter than the output reads (``_blank_reason``)? That is one symbol with no value
    yet, which a table and a scan show as "no value" (with this sentence), never as an output they cannot compute."""
    from api.services import alert_user_series as aus
    return isinstance(why, str) and aus.BLANK_SHORT_WORDS in why


def passing(skipped: Mapping[str, str]) -> bool:
    """Does any of these reasons say the answer is on its way (figures still being gathered,
    ``ast_data_supply.is_gathering``)? Such an answer is for now only: a cache must not hold it
    (``indicator_scan.columns_on``)."""
    from api.services import ast_data_supply as fds
    return any(fds.is_gathering(why) for why in (skipped or {}).values())


def _unsupplied_data(definition: Mapping[str, Any], kind: str, fn: Any, bars: Sequence[Mapping[str, Any]], tf: str,
                     sym: str) -> Optional[str]:
    """Why an output that reads UCT data has nothing to show, when the reason is that the server's supply could not
    hand a read over: the supply's own sentence (``ast_data_supply.supply``), else None. Asked of the supply the lane
    just asked, so the answer is the one the output was computed on."""
    from api.services import ast_data_supply as fds
    if kind == "script":
        ids = [str(d) for d in (definition.get("compute") or {}).get("data") or []]
    else:
        ids = [str(d) for d in (getattr(fn, "reads_data", ()) or ())]
    if not ids:
        return None
    try:
        _got, refused = fds.supply(ids, list(bars), tf=tf, symbol=sym)
    except Exception:  # noqa: BLE001 -- the reason is a courtesy: without it the cell says "no value"
        return None
    for did in ids:
        why = refused.get(did.strip().upper())
        if why:
            return str(why[1])
    return None


def _absent_read(fn: Any, bars: Sequence[Mapping[str, Any]], tf: str, sym: str) -> Optional[str]:
    """Why an output that reads another symbol has no value on the newest bar, when the reason is that the other
    symbol has no bar there: its sentence, else None (a warm-up, a script's own blank). Asks the store the lane just
    asked (``alert_user_series._symbol_bars``, the same count, so the answer is the one the lane computed on)."""
    from api.services import alert_user_series as aus
    names = [str(s).strip().upper() for s in (getattr(fn, "reads_symbols", ()) or ()) if str(s or "").strip()]
    if not names or not bars:
        return None
    newest = bars[-1].get("t")
    missing = []
    for name in dict.fromkeys(names):
        if name == str(sym or "").strip().upper():
            continue
        held = aus._symbol_bars(name, tf, len(bars))
        if not any(b.get("t") == newest for b in held or []):
            missing.append(name)
    if not missing:
        return None
    day = str(newest)
    if len(day) == 8 and day.isdigit():
        day = f"{day[:4]}-{day[4:6]}-{day[6:]}"
    return ("it reads " + ", ".join(missing) + ", and this server holds no bar of " + ", ".join(missing)
            + f" on the newest closed bar ({day})")


# ─── the reference, the window and the marks ─────────────────────────────────

_DATE_TFS = ("D", "W", "M")


def store_t(t: Any, tf: str) -> Any:
    """A mark's ``t`` (the chart's: an ISO date, or unix seconds/ms) as the store keys that bar."""
    if str(tf).upper() in _DATE_TFS:
        if isinstance(t, str) and len(t) >= 10 and t[4] == "-":
            try:
                return int(t[:4] + t[5:7] + t[8:10])
            except ValueError:
                return None
        if isinstance(t, int) and 19000101 <= t <= 99991231:
            return t
        return None
    if isinstance(t, bool) or not isinstance(t, (int, float)):
        try:
            t = float(t)
        except (TypeError, ValueError):
            return None
    return int(t / 1000) if t > 1e12 else int(t)


def marks_of(definition: Mapping[str, Any]) -> list:
    meta = definition.get("meta") if isinstance(definition, Mapping) else None
    marks = meta.get("expectations") if isinstance(meta, Mapping) else None
    return [m for m in marks if isinstance(m, Mapping)] if isinstance(marks, list) else []


def reference(definition: Mapping[str, Any]) -> tuple:
    """``(symbol, timeframe)`` this definition is re-checked on."""
    pairs = Counter((str(m.get("symbol") or "").upper(), str(m.get("tf") or ""))
                    for m in marks_of(definition) if m.get("symbol") and m.get("tf"))
    if pairs:
        return pairs.most_common(1)[0][0]
    return DEFAULT_SYMBOL, DEFAULT_TF


def closed_only(bars: Sequence[Mapping[str, Any]], tf: str, now: float, sym: Any = None) -> list:
    """``bars`` up to the newest CLOSED one (a forming bar is never read)."""
    from api.services import indicator_alert_evaluator as ev
    rows = list(bars or [])
    k = ev.closed_bar_index(rows, str(tf), now, sym)
    return rows[:k + 1]


def store_is_late(closed: Sequence[Mapping[str, Any]], tf: str, now: float) -> bool:
    """H10's question for a price series: is the newest closed bar behind the last session that has closed?
    Daily only (the other timeframes answer False: not judged)."""
    if str(tf).upper() != "D" or not closed:
        return False
    from datetime import date, datetime, timedelta
    from zoneinfo import ZoneInfo
    from api.services import indicator_alert_evaluator as ev
    try:
        from api.services import session_calendar
        is_session = session_calendar.is_trading_day
    except Exception:  # noqa: BLE001
        def is_session(d: date) -> bool:
            return d.weekday() < 5
    d = datetime.fromtimestamp(now, ZoneInfo("America/New_York")).date()
    for _ in range(12):
        key = int(d.strftime("%Y%m%d"))
        close_at = ev.bar_close_epoch(key, "D")
        if is_session(d) and close_at is not None and close_at <= now:
            newest = closed[-1].get("t")
            return isinstance(newest, int) and newest < key
        d -= timedelta(days=1)
    return False


def fired_at(column: Sequence[Optional[float]], i: int) -> Optional[bool]:
    """H5's ``firedAt`` (``expectations.js``): a value fires when non-zero; a yes/no column (one that holds a 0)
    does not know a bar it has no value for; a marker column did not fire there."""
    v = column[i]
    if v is not None:
        return v != 0
    return None if any(x == 0 for x in column) else False


def check_marks(definition: Mapping[str, Any], columns: Mapping[str, list], times: Sequence[Any],
                sym: str, tf: str) -> list:
    """Each mark: ``{t, output, expect, status, why}``; status ``pass`` / ``fail`` / ``not-checked``."""
    index = {t: i for i, t in enumerate(times)}
    out = []
    for m in marks_of(definition):
        rec = {"t": m.get("t"), "output": str(m.get("output") or ""), "expect": bool(m.get("expect"))}
        if (str(m.get("symbol") or "").upper(), str(m.get("tf") or "")) != (sym.upper(), tf):
            out.append(dict(rec, status="not-checked", why="another symbol or timeframe"))
            continue
        i = index.get(store_t(m.get("t"), tf))
        col = columns.get(rec["output"])
        if i is None:
            out.append(dict(rec, status="not-checked", why="the bar is outside the re-checked window"))
        elif col is None:
            out.append(dict(rec, status="not-checked", why="the server did not compute this output"))
        else:
            got = fired_at(col, i)
            if got is None:
                out.append(dict(rec, status="not-checked", why="no value on that bar"))
            else:
                out.append(dict(rec, status="pass" if got == rec["expect"] else "fail", why=None))
    return out


# ─── the fingerprint ─────────────────────────────────────────────────────────

def _q(v: Any) -> Optional[str]:
    if v is None or isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return "%.10g" % v


def _h(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, separators=(",", ":")).encode()).hexdigest()[:16]


def _bar_key(b: Mapping[str, Any]) -> list:
    return [b.get("t"), _q(b.get("o")), _q(b.get("h")), _q(b.get("l")), _q(b.get("c")), _q(b.get("v"))]


def fingerprint(columns: Mapping[str, list], bars: Sequence[Mapping[str, Any]], *, sym: str, tf: str,
                engine: str, late: bool, marks: list, skipped: Mapping[str, str]) -> dict:
    """The compact fingerprint of one computation: per output a hash, block hashes and the last ``LAST_K``
    values; the window's bar hash; the engine stamp; whether the bars were late; the marks' answers."""
    times = [b.get("t") for b in bars]
    keys = [_bar_key(b) for b in bars]
    head = max(0, len(times) - LAST_K)          # the blocks cover the bars BEFORE the kept tail, never the tail
    outputs = {}
    for name, col in columns.items():
        qs = [_q(v) for v in col]
        outputs[name] = {
            "hash": _h(qs),
            "blocks": [_h(qs[i:min(i + BLOCK, head)]) for i in range(0, head, BLOCK)],
            "tail": [[times[i], col[i]] for i in range(max(0, len(col) - LAST_K), len(col))],
        }
    return {
        "v": 1, "sym": sym, "tf": tf, "engine": engine, "late": bool(late),
        "first_t": times[0] if times else None, "last_t": times[-1] if times else None, "count": len(times),
        "times_hash": _h(times), "bars_hash": _h(keys),
        "bars_blocks": [_h(keys[i:i + BLOCK]) for i in range(0, len(keys), BLOCK)],
        "bar_spans": [[times[i], times[min(i + BLOCK, len(times)) - 1]] for i in range(0, len(times), BLOCK)],
        "block_spans": [[times[i], times[min(i + BLOCK, head) - 1]] for i in range(0, head, BLOCK)],
        "outputs": outputs, "marks": marks, "skipped": dict(skipped),
    }


def same_value(a: Optional[float], b: Optional[float]) -> bool:
    """Two values agree: both absent, or both present within ``REL_TOL``."""
    if a is None or b is None:
        return a is None and b is None
    return abs(a - b) <= max(ABS_TOL, REL_TOL * max(abs(a), abs(b)))


def compare(old: Mapping[str, Any], new: Mapping[str, Any]) -> list:
    """The findings between two fingerprints of the SAME window, on the bars both hold, and only those.

    ``{"kind": "value", output, t, old, new}`` -- a bar whose value moved (in the kept tail: old and new known);
    ``{"kind": "span", output, from, to}`` -- values moved inside a block older than the tail (old not kept);
    ``{"kind": "mark", output, t, expect}`` -- a mark that passed and now fails."""
    found: list = []
    same_bars = old.get("times_hash") == new.get("times_hash")
    for name, o in (old.get("outputs") or {}).items():
        n = (new.get("outputs") or {}).get(name)
        if n is None:
            continue                          # not computed tonight: named in `skipped`, never a change
        if same_bars and o.get("hash") == n.get("hash"):
            continue
        new_tail = {t: v for t, v in n.get("tail") or []}
        for t, v in o.get("tail") or []:
            if t not in new_tail:
                continue                      # a bar the new computation does not hold: not compared
            if not same_value(v, new_tail[t]):
                found.append({"kind": "value", "output": name, "t": t, "old": v, "new": new_tail[t]})
        if same_bars:                         # the older bars: located to their block (old values are not kept)
            spans = old.get("block_spans") or []
            for i, (ob, nb) in enumerate(zip(o.get("blocks") or [], n.get("blocks") or [])):
                if ob != nb and i < len(spans):
                    found.append({"kind": "span", "output": name, "from": spans[i][0], "to": spans[i][1]})
    new_marks = {(m.get("t"), m.get("output")): m for m in new.get("marks") or []}
    for m in old.get("marks") or []:
        now = new_marks.get((m.get("t"), m.get("output")))
        if m.get("status") == "pass" and now is not None and now.get("status") == "fail":
            found.append({"kind": "mark", "output": m.get("output"), "t": m.get("t"), "expect": m.get("expect")})
    return found


def classify(old: Mapping[str, Any], new: Mapping[str, Any]) -> tuple:
    """``(reason, detail)`` for findings between two fingerprints of one window."""
    if old.get("times_hash") != new.get("times_hash") or old.get("bars_hash") != new.get("bars_hash"):
        spans = old.get("bar_spans") or []
        revised = [spans[i] for i, (a, b) in enumerate(zip(old.get("bars_blocks") or [], new.get("bars_blocks") or []))
                   if a != b and i < len(spans)] if old.get("times_hash") == new.get("times_hash") else []
        detail = ("bars revised between " + ", ".join(f"{a} and {b}" for a, b in revised[:3])) if revised \
            else "the window's bars are not the same set of bars"
        return (REASON_DATA_LATE if old.get("late") else REASON_DATA_REVISED), detail
    if old.get("engine") != new.get("engine"):
        return REASON_ENGINE, f"engine {old.get('engine')} -> {new.get('engine')}"
    return REASON_UNKNOWN, "same bars, same engine"


# ─── the store (in `user_definitions.db`, beside the rows it keys on; erased with the member) ───

def _conn():
    from api.services import user_definitions as svc
    c = svc._connect()
    svc._ensure(c)
    return c


def load_print(user_id: Any, def_id: str) -> Optional[dict]:
    with contextlib.closing(_conn()) as c:
        r = c.execute("SELECT * FROM definition_recheck_prints WHERE user_id=? AND def_id=?",
                      (str(user_id), def_id)).fetchone()
    if r is None:
        return None
    out = dict(r)
    out["print"] = json.loads(out.pop("print_json")) if out.get("print_json") else None
    return out


def save_print(user_id: Any, def_id: str, version: Any, *, status: str, reason: Optional[str],
               fp: Optional[dict], now: float, keep_print: bool = False) -> None:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        if keep_print:
            cur = c.execute("UPDATE definition_recheck_prints SET status=?, reason=?, checked_at=?"
                            " WHERE user_id=? AND def_id=? AND version=?",
                            (status, reason, now, str(user_id), def_id, int(version)))
            if cur.rowcount:
                c.commit()
                return
        c.execute("INSERT OR REPLACE INTO definition_recheck_prints (user_id, def_id, version, status, reason,"
                  " print_json, checked_at) VALUES (?,?,?,?,?,?,?)",
                  (str(user_id), def_id, int(version), status, reason,
                   json.dumps(fp, separators=(",", ":")) if fp is not None else None, now))
        c.commit()
    _invalidate(user_id)


def record_change(user_id: Any, def_id: str, version: Any, *, reason: str, detail: dict, now: float) -> int:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        cur = c.execute("INSERT INTO definition_recheck_changes (user_id, def_id, version, reason, detail_json,"
                        " found_at) VALUES (?,?,?,?,?,?)",
                        (str(user_id), def_id, int(version), reason, json.dumps(detail, separators=(",", ":")), now))
        c.commit()
        cid = int(cur.lastrowid)
    _invalidate(user_id)
    return cid


def changes_for(user_id: Any, def_id: Optional[str] = None, *, unseen_only: bool = False) -> list:
    sql = "SELECT * FROM definition_recheck_changes WHERE user_id=?"
    args: list = [str(user_id)]
    if def_id is not None:
        sql += " AND def_id=?"
        args.append(def_id)
    if unseen_only:
        sql += " AND seen_at IS NULL"
    with contextlib.closing(_conn()) as c:
        rows = c.execute(sql + " ORDER BY id DESC", args).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["detail"] = json.loads(d.pop("detail_json") or "{}")
        out.append(d)
    return out


def mark_seen(user_id: Any, def_id: str, now: Optional[float] = None) -> int:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        cur = c.execute("UPDATE definition_recheck_changes SET seen_at=? WHERE user_id=? AND def_id=?"
                        " AND seen_at IS NULL", (now or time.time(), str(user_id), def_id))
        c.commit()
        n = cur.rowcount
    _invalidate(user_id)
    return n


# ─── what the member reads ───────────────────────────────────────────────────

def _fmt_t(t: Any) -> str:
    if isinstance(t, int) and 19000101 <= t <= 99991231:
        return "%04d-%02d-%02d" % (t // 10000, (t // 100) % 100, t % 100)
    if isinstance(t, (int, float)):
        from datetime import datetime, timezone
        return datetime.fromtimestamp(float(t), timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return str(t)


def _fmt_v(v: Any) -> str:
    return "no value" if v is None else ("%.6g" % v)


def sentence(detail: Mapping[str, Any]) -> str:
    """The change row in a member's words: where, old vs new, and why."""
    findings = detail.get("findings") or []
    parts = []
    for f in findings[:3]:
        if f.get("kind") == "value":
            parts.append(f"{f['output']} on {_fmt_t(f['t'])} was {_fmt_v(f['old'])}, now {_fmt_v(f['new'])}")
        elif f.get("kind") == "span":
            parts.append(f"{f['output']} moved between {_fmt_t(f['from'])} and {_fmt_t(f['to'])}")
        elif f.get("kind") == "mark":
            words = "should fire" if f.get("expect") else "should not fire"
            parts.append(f"your mark on {_fmt_t(f['t'])} ({words}) passed before and fails now")
    more = len(findings) - len(parts) + int(detail.get("more") or 0)
    tail = f" (and {more} more)" if more > 0 else ""
    return (f"Values moved on {detail.get('sym')} {detail.get('tf')}: " + "; ".join(parts) + tail
            + ". Why: " + REASON_WORDS.get(detail.get("reason"), detail.get("reason") or "") + ".")


_NOTICES: Dict[str, dict] = {}


def _invalidate(user_id: Any) -> None:
    _NOTICES.pop(str(user_id), None)


def notices_for(user_id: Any) -> dict:
    """``{def_id: {status, reason, checked_at, changes: [...]}}`` for one member: the nightly answer each
    definition carries when served (``recheck``). Unseen changes on the CURRENT fingerprinted version only."""
    key = str(user_id)
    if key in _NOTICES:
        return _NOTICES[key]
    out: dict = {}
    try:
        with contextlib.closing(_conn()) as c:
            prints = c.execute("SELECT def_id, version, status, reason, checked_at, print_json FROM"
                               " definition_recheck_prints WHERE user_id=?", (key,)).fetchall()
            changes = c.execute("SELECT id, def_id, version, reason, detail_json, found_at FROM"
                                " definition_recheck_changes WHERE user_id=? AND seen_at IS NULL ORDER BY id DESC",
                                (key,)).fetchall()
    except Exception:  # noqa: BLE001 -- a list must never fail over its notices
        return {}
    for p in prints:
        out[p["def_id"]] = {"status": p["status"], "reason": p["reason"], "checked_at": p["checked_at"],
                            "version": p["version"], "changes": []}
        try:
            ep = engine_pin_of(json.loads(p["print_json"]) if p["print_json"] else None)
        except (TypeError, ValueError):
            ep = None
        if ep is not None:          # ⭐ H9: the engine this version was proved on, and each upgrade's before/after
            ep["upgrades"] = [dict(u, sentence=upgrade_sentence(u)) for u in ep["upgrades"]]
            out[p["def_id"]]["engine_pin"] = ep
    for ch in changes:
        entry = out.get(ch["def_id"])
        if entry is None or entry["version"] != ch["version"] or len(entry["changes"]) >= 3:
            continue
        detail = json.loads(ch["detail_json"] or "{}")
        entry["changes"].append({"id": ch["id"], "reason": ch["reason"], "found_at": ch["found_at"],
                                 "sentence": sentence(detail), "findings": (detail.get("findings") or [])[:6],
                                 "sym": detail.get("sym"), "tf": detail.get("tf")})
    _NOTICES[key] = out
    return out


def notice_for_row(notices: Mapping[str, Any], row: Any) -> Optional[dict]:
    """The notice a served row carries: only the one about the version being served (an edit starts afresh)."""
    if not isinstance(row, Mapping):
        return None
    n = notices.get(row.get("def_id"))
    return n if isinstance(n, dict) and n.get("version") == row.get("version") else None


def _tell(row: Mapping[str, Any], change_id: int, detail: dict) -> None:
    """One private, in-app alert (the bell). Never email; never Discord (a private alert's Discord leg is off)."""
    try:
        from api.services import alerts
        name = ((row.get("definition") or {}).get("meta") or {}).get("name") or row.get("def_id")
        alerts.add_alert(ALERT_TYPE, f"{name}: values moved", sentence(detail), severity="warning",
                         data={"source": ALERT_TYPE, "def_id": row.get("def_id"), "change_id": change_id},
                         user_id=str(row.get("user_id")))
    except Exception as exc:  # noqa: BLE001 -- the change row is the record; the bell is a courtesy
        print(f"[recheck] bell failed for {row.get('def_id')}: {type(exc).__name__}")


# ─── H9: the engine a version was proved on, and every upgrade's before/after ──
#
# ⭐ H9 (2026-11-29) READS THIS JOB, IT ADDS NONE. The first fingerprint a version gets names the engine stamp it was
# PROVED ON (``proved_on``), and every later night carries it. A night that finds the stamp moved has just computed
# the old window again on the new engine (``again``, in ``recheck_one``), so the before/after of the recent bars is
# already in hand: the old print's kept tail (before) against tonight's (after), per output, on the bars both hold.
# That is the upgrade record (``upgrades``, newest last, at most ``MAX_UPGRADES``).
#   * ``moved`` / ``unchanged``: the bars are the same bars, so a moved value IS the engine's change (H8's
#     ``engine`` reason class);
#   * ``not-attributable``: the bars were revised too, so a moved value cannot be read as the engine's (H8's
#     ``data-revised`` / ``data-late``), and no before/after is offered as if it were;
#   * ``not-compared``: last night's window is no longer on this server, so nothing was compared.

MAX_UPGRADES = 5
#: Recent bars per output an upgrade record quotes before and after.
UPGRADE_BARS = 5

UPGRADE_MOVED = "moved"
UPGRADE_UNCHANGED = "unchanged"
UPGRADE_NOT_ATTRIBUTABLE = "not-attributable"
UPGRADE_NOT_COMPARED = "not-compared"


def upgrade_record(old: Mapping[str, Any], again: Optional[Mapping[str, Any]], engine: str, now: float) -> dict:
    """What one engine upgrade did to this version's recent values (see the block above)."""
    rec: dict = {"from": old.get("engine"), "to": engine, "at": now, "rows": []}
    if again is None:
        return dict(rec, state=UPGRADE_NOT_COMPARED,
                    why="the bars it was last computed on are no longer on this server, so nothing was compared")
    if old.get("times_hash") != again.get("times_hash") or old.get("bars_hash") != again.get("bars_hash"):
        reason, _ = classify(old, again)
        return dict(rec, state=UPGRADE_NOT_ATTRIBUTABLE, reason=reason,
                    why="the price bars were also revised since the last check, so a moved value cannot be read "
                        "as the engine's change")
    moved = False
    for name, o in sorted((old.get("outputs") or {}).items()):
        n = (again.get("outputs") or {}).get(name)
        if n is None:
            continue
        after = {t: v for t, v in n.get("tail") or []}
        for t, v in (o.get("tail") or [])[-UPGRADE_BARS:]:
            if t not in after:
                continue
            same = same_value(v, after[t])
            moved = moved or not same
            rec["rows"].append({"output": name, "t": t, "before": v, "after": after[t], "moved": not same})
    return dict(rec, state=UPGRADE_MOVED if moved else UPGRADE_UNCHANGED, reason=REASON_ENGINE if moved else None)


def pin(fp: dict, old: Optional[Mapping[str, Any]], again: Optional[Mapping[str, Any]], engine: str,
        now: float) -> dict:
    """Stamp ``fp`` (tonight's baseline) with the engine its version was proved on and its upgrade records."""
    prior = old or {}
    fp["proved_on"] = prior.get("proved_on") or prior.get("engine") or engine
    upgrades = list(prior.get("upgrades") or [])
    if old and old.get("engine") and old.get("engine") != engine:
        upgrades.append(upgrade_record(old, again, engine, now))
    fp["upgrades"] = upgrades[-MAX_UPGRADES:]
    return fp


def engine_pin_of(fp: Optional[Mapping[str, Any]]) -> Optional[dict]:
    """What a served row carries about its engine: ``{proved_on, checked_on, upgrades}``."""
    if not isinstance(fp, Mapping) or not fp.get("engine"):
        return None
    return {"proved_on": fp.get("proved_on") or fp.get("engine"), "checked_on": fp.get("engine"),
            "upgrades": list(fp.get("upgrades") or [])}


def upgrade_sentence(rec: Mapping[str, Any]) -> str:
    """One upgrade in a member's words."""
    head = f"Engine upgrade {rec.get('from')} to {rec.get('to')}"
    state = rec.get("state")
    if state == UPGRADE_UNCHANGED:
        return f"{head}: re-proved on the same bars, and no recent value moved."
    if state == UPGRADE_MOVED:
        moved = [r for r in rec.get("rows") or [] if r.get("moved")]
        parts = [f"{r['output']} on {_fmt_t(r['t'])} was {_fmt_v(r['before'])}, now {_fmt_v(r['after'])}"
                 for r in moved[:3]]
        more = f" (and {len(moved) - 3} more)" if len(moved) > 3 else ""
        return f"{head}: on the same bars, " + "; ".join(parts) + more + "."
    return f"{head}: {rec.get('why')}."


# ─── one definition, one night ───────────────────────────────────────────────

BarsReader = Callable[[str, str, int], list]


def _read_bars(sym: str, tf: str, want: int) -> list:
    from api.services import alert_user_series as aus
    from api.services import local_bars
    return local_bars.read_bars(aus.store_ticker(sym), str(tf), int(want))


def recheck_one(row: Mapping[str, Any], *, now: Optional[float] = None, reader: Optional[BarsReader] = None,
                stamp: Optional[Callable[[str], str]] = None, notify: bool = True) -> dict:
    """Re-check one live definition. Returns ``{status, reason?, change_id?, findings}``."""
    now = time.time() if now is None else now
    reader = reader or _read_bars
    stamp = stamp or engine_stamp
    user_id, def_id, version = row.get("user_id"), str(row.get("def_id")), row.get("version")
    definition = row.get("definition") or {}
    sym, tf = reference(definition)
    prev = load_print(user_id, def_id)
    try:
        engine = stamp(lane_kind(definition))
        marks = marks_of(definition)
        want = (MAX_WINDOW_BARS if marks else WINDOW_BARS) + 40
        if prev and prev.get("print") and prev.get("version") == version:
            want = max(want, int(prev["print"].get("count") or 0) + 400)
        series = list(reader(sym, tf, want) or [])
        closed = closed_only(series, tf, now, sym)
        result: dict = {"status": STATUS_CHECKED, "findings": []}
        again = None
        old = prev.get("print") if prev and prev.get("version") == version else None
        if old and old.get("first_t") is not None:
            window = [b for b in closed if old["first_t"] <= b.get("t") <= old["last_t"]]
            if window:
                cols, skipped = compute_columns(row, window, sym, tf)
                again = fingerprint(cols, window, sym=sym, tf=tf, engine=engine,
                                    late=old.get("late", False), marks=check_marks(definition, cols,
                                                                                   [b.get("t") for b in window],
                                                                                   sym, tf), skipped=skipped)
                findings = compare(old, again)
                if findings:
                    reason, why = classify(old, again)
                    detail = {"sym": sym, "tf": tf, "reason": reason, "reason_detail": why,
                              "engine": {"old": old.get("engine"), "new": engine},
                              "findings": findings[:MAX_FINDINGS], "more": max(0, len(findings) - MAX_FINDINGS)}
                    cid = record_change(user_id, def_id, version, reason=reason, detail=detail, now=now)
                    result.update(change_id=cid, reason=reason, findings=findings)
                    if notify:
                        _tell(row, cid, detail)
        n = WINDOW_BARS
        if marks:
            ts = [b.get("t") for b in closed]
            idx = [ts.index(t) for t in (store_t(m.get("t"), tf) for m in marks
                                         if (str(m.get("symbol") or "").upper(), str(m.get("tf") or "")) == (sym, tf))
                   if t in ts]
            if idx:
                n = min(MAX_WINDOW_BARS, max(WINDOW_BARS, len(closed) - min(idx)))
        latest = closed[-n:]
        if not latest:
            raise NotComputable(f"this server holds no closed {sym} {tf} bars to compute it on")
        late = store_is_late(latest, tf, now)
        if again is not None and again["first_t"] == latest[0].get("t") and again["last_t"] == latest[-1].get("t") \
                and again["count"] == len(latest):
            fp = dict(again, late=late)
        else:
            cols, skipped = compute_columns(row, latest, sym, tf)
            fp = fingerprint(cols, latest, sym=sym, tf=tf, engine=engine, late=late,
                             marks=check_marks(definition, cols, [b.get("t") for b in latest], sym, tf),
                             skipped=skipped)
        pin(fp, old, again, engine, now)
        note = "; ".join(f"{k}: {v}" for k, v in (fp.get("skipped") or {}).items()) or None
        save_print(user_id, def_id, version, status=STATUS_CHECKED,
                   reason=(f"not re-checked on the server: {note}" if note else None), fp=fp, now=now)
        return result
    except NotComputable as exc:
        save_print(user_id, def_id, version, status=STATUS_NOT_RECHECKED,
                   reason=f"not re-checked on the server: {exc.sentence}", fp=None, now=now,
                   keep_print=bool(prev and prev.get("version") == version))
        return {"status": STATUS_NOT_RECHECKED, "reason": exc.sentence, "findings": []}
    except Exception as exc:  # noqa: BLE001 -- a failure is named, never read as "unchanged"
        why = f"the re-check failed on the server ({type(exc).__name__})"
        save_print(user_id, def_id, version, status=STATUS_NOT_RECHECKED, reason=f"not re-checked on the server: {why}",
                   fp=None, now=now, keep_print=bool(prev and prev.get("version") == version))
        return {"status": STATUS_NOT_RECHECKED, "reason": why, "findings": []}


# ─── the night ───────────────────────────────────────────────────────────────

def _key(item: Any) -> tuple:
    return (str(item.get("user_id")), item.get("def_id")) if isinstance(item, Mapping) else (str(item[0]), item[1])


def _order(rows: list) -> list:
    """Least recently checked first, so a capped night rotates through the whole population. ``rows`` are rows or
    ``(user_id, def_id)`` keys."""
    try:
        with contextlib.closing(_conn()) as c:
            seen = {(r["user_id"], r["def_id"]): r["checked_at"] for r in
                    c.execute("SELECT user_id, def_id, checked_at FROM definition_recheck_prints")}
    except Exception:  # noqa: BLE001
        seen = {}
    return sorted(rows, key=lambda r: seen.get(_key(r), 0.0))


def run_nightly(*, now: Optional[float] = None, rows: Optional[list] = None, reader: Optional[BarsReader] = None,
                cap: int = NIGHTLY_CAP, budget_s: float = TIME_BUDGET_S, pause_s: float = BATCH_PAUSE_S,
                notify: bool = True) -> dict:
    """The nightly job: every live definition (capped, batched, inside a wall-clock budget)."""
    if not enabled():
        return {"skipped": f"{FLAG} is off"}
    from api.services import user_definitions
    started = time.monotonic()
    # ⛔ KEYS, NOT DOCUMENTS: one row is loaded at a time (a document can be ~90 KB; the web pod's memory must not
    # scale with the population).
    population = _order(list(rows if rows is not None else user_definitions.live_definition_keys()))
    summary = {"population": len(population), "checked": 0, "not_rechecked": 0, "changes": 0,
               "stopped": None, "ms_per_definition": None}
    spent = 0.0
    done = 0
    for i, row in enumerate(population[:cap]):
        if time.monotonic() - started > budget_s:
            summary["stopped"] = f"time budget {budget_s:.0f} s reached after {done}"
            break
        if i and i % BATCH == 0 and pause_s:
            time.sleep(pause_s)
        t0 = time.perf_counter()
        if not isinstance(row, Mapping):
            row = user_definitions.get(row[0], row[1])
            if row is None:                    # deleted since the keys were read
                continue
        res = recheck_one(row, now=now, reader=reader, notify=notify)
        spent += time.perf_counter() - t0
        done += 1
        summary["checked" if res["status"] == STATUS_CHECKED else "not_rechecked"] += 1
        summary["changes"] += 1 if res.get("change_id") else 0
    if len(population) > cap and summary["stopped"] is None:
        summary["stopped"] = f"nightly cap {cap} reached"
    if done:
        summary["ms_per_definition"] = round(spent * 1000.0 / done, 2)
    return summary


def run_scheduled() -> dict:
    """APScheduler's entry point: never raises."""
    try:
        out = run_nightly()
    except Exception as exc:  # noqa: BLE001
        out = {"error": type(exc).__name__}
    print(f"[scheduler] indicator_recheck: {out}")
    return out
