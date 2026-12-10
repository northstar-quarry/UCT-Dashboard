"""THE MINUTE PATH OF A PUBLISHED LIVE-ERA SESSION — a tap on the tool that computed it (owner 2026-12-10).

argv: TAP_DB UNIVERSES(csv) TARGET_SCRIPT [target args...]
Run under an engine overlay (`tools/breadth_exch/run_overlay.py` or `tools/breadth_v2/run_overlay.py`), the same
one the target is run under in production:

    run_overlay.py path_tap.py TAP_DB uct,us  tools/breadth_v2/produce_sessions.py  INPUTS GROUPED DATES ...
    run_overlay.py path_tap.py TAP_DB nyse,nasdaq  tools/breadth_exch/live_session_worker.py  SPEC.json

The target runs UNCHANGED (`runpy`, as `__main__`, its own argv). Every `breadth_corrected_pass.run` it makes is
wrapped, at call time, so that `path_capture.Capture` records the minute path each `session_ohlc` replays (the
path the daily candle was folded from — `path_capture`'s docstring) and is told each session's populations by the
target's own `resolve_universes` (whatever it has installed by then). The target's output is untouched; the tap
only adds rows to TAP_DB:

    tap_path(run, universe, date, blob, ok, mismatch, rejected)   one per pass × universe-session

`run` numbers the target's `cp.run` calls (both producers run twice, for determinism): the caller keeps a path
only if every run recorded the identical blob, and only after it has checked the target's rows against the
published rows. Nothing is published from here. Counts only, never a market value.
"""
import os
import runpy
import sqlite3
import sys

TAP_DB, UNIS, TARGET = sys.argv[1], frozenset(u for u in sys.argv[2].split(",") if u), sys.argv[3]
TARGET_ARGV = [TARGET] + sys.argv[4:]

from api.services import breadth_calendar as bcal           # noqa: E402  (overlaid)
from api.services import breadth_corrected_pass as cp      # noqa: E402
from api.services import breadth_live as bl                # noqa: E402
from api.services import breadth_session as bsess          # noqa: E402
from api.services import breadth_wick_recon as wr          # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import path_capture as pc                                  # noqa: E402

_db = sqlite3.connect(TAP_DB, timeout=60)
_db.execute("CREATE TABLE IF NOT EXISTS tap_path (run INTEGER NOT NULL, universe TEXT NOT NULL, date TEXT NOT NULL, "
            "blob BLOB NOT NULL, ok INTEGER NOT NULL, mismatch INTEGER NOT NULL, rejected INTEGER NOT NULL, "
            "PRIMARY KEY (run, universe, date))")
_db.commit()
_run = {"n": 0}


def sink(D, universe, rec, out):
    """One universe-session's path, filtered to the metrics the pass stores for that universe (as path_grind)."""
    if universe not in UNIS:
        return
    keep = {m for m in rec["series"] if cp.applies(m, universe)}
    if not keep:
        return
    r = {"date": rec["date"], "t": rec["t"], "series": {m: rec["series"][m] for m in keep},
         "close": {m: rec["close"][m] for m in keep}, "quality": {m: rec["quality"][m] for m in keep}}
    q = list(r["quality"].values())
    _db.execute("INSERT OR REPLACE INTO tap_path VALUES(?,?,?,?,?,?,?)",
                (_run["n"], universe, D, pc.encode(r), q.count("ok"), q.count("rollup-mismatch"),
                 sum(1 for x in q if x.startswith("rejected:"))))
    _db.commit()


capture = pc.Capture(wr, bl, bcal, bsess, sink)
_real_run = cp.run


def tapped_run(*a, **kw):
    """`cp.run` with the recorder on for exactly its duration, the target's own resolve_universes noted."""
    _run["n"] += 1
    target_resolve = cp.resolve_universes

    def noted(D, traded, inp, ref_map, universes):
        base = target_resolve(D, traded, inp, ref_map, universes)
        capture.note_universes(D, base)
        return base

    cp.resolve_universes = noted
    capture.install()
    try:
        return _real_run(*a, **kw)
    finally:
        capture.uninstall()
        cp.resolve_universes = target_resolve


cp.run = tapped_run
sys.argv = TARGET_ARGV
sys.path.insert(0, os.path.dirname(os.path.abspath(TARGET)))
code = 0
try:
    runpy.run_path(TARGET, run_name="__main__")
except SystemExit as e:
    code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
finally:
    _db.close()
    print("TAP runs=%d %s" % (_run["n"], dict(capture.stats)), flush=True)
sys.exit(code)
