"""The dailies the D pack would call stale, asked once before the packs are built (api/services/ffseed_daily_catchup.py).

The defect this pins (build 20261219T1041Z, as-of 2026-12-18, read only against /api/bars and the worker's
/api/bars-history): 106 searchable symbols traded on the as-of session (bars-api's daily and the worker's own proven 15m
end that day) and had no D pack copy, because the WORKER's stored daily still ended earlier (MSTY 12-17, IJAN 12-02):
nothing asks the worker for a long-tail daily after boot. Pinned:
  * a daily behind the as-of session, within the pass's reach, is asked once, newest-stored first; a current one, one
    with no daily, and one beyond the reach are never asked;
  * the counts say what each ask did (advanced, reached the as-of session, unchanged, failed) and what a bound left;
  * one failing ask never stops the rest; the hook never raises and is off with FFSEED_DAILY_CATCHUP=0;
  * the night asks them AFTER its passes and BEFORE the packs are built.
Synthetic store (a dict), no vendor.
"""
from __future__ import annotations

import contextlib
from datetime import date

import pytest

from api.services import ffseed
from api.services import ffseed_daily_catchup as dc

ASOF = date(2026, 12, 18)
REACH = 30


def _ts15(y, m, d, hh=15, mm=45):
    """A stored 15m row's `ts` (epoch seconds) at that ET wall time."""
    from datetime import datetime
    return int(datetime(y, m, d, hh, mm, tzinfo=ffseed.ET).timestamp())


def test_only_a_daily_behind_and_within_reach_is_a_candidate_newest_first():
    rows = {"CUR": 20261218, "LAG1": 20261217, "LAG16": 20261202, "OLD": 20261001, "NONE": None, "LAG5": 20261211,
            "NODAILY": None, "NODAILY_OLD": None}
    m15 = {"NODAILY": _ts15(2026, 12, 18), "NODAILY_OLD": _ts15(2026, 10, 1), "CUR": _ts15(2026, 12, 18)}

    def last_ts(sym, tf):
        return rows.get(sym) if tf == "D" else (m15.get(sym) if tf == dc.TRADES_TF else None)
    got, counts = dc.behind(list(rows) + ["MISSING"], ASOF, last_ts=last_ts, reach_days=REACH)
    # no stored daily but a 15m row of the as-of day: asked, ranked as a daily one session behind
    assert got == ["LAG1", "NODAILY", "LAG5", "LAG16"]
    assert counts == {"current": 1, "none": 3, "old": 1, "unreadable": 0}


def test_each_candidate_is_asked_once_and_the_counts_say_what_it_did():
    rows = {"CUR": 20261218, "MSTY": 20261217, "IJAN": 20261202, "QUIET": 20261210, "BOOM": 20261216}
    vendor = {"MSTY": 20261218, "IJAN": 20261218, "QUIET": 20261210, "BOOM": 20261218}
    asked = []

    def last_ts(sym, tf):
        return rows.get(sym) if tf == "D" else None

    def warm(sym):
        asked.append(sym)
        if sym == "BOOM":
            raise RuntimeError("vendor down")
        rows[sym] = vendor[sym]

    st = dc.run(ASOF, list(rows), last_ts=last_ts, warm=warm, reach_days=REACH, max_asks=100, deadline_s=60)
    assert asked == ["MSTY", "BOOM", "QUIET", "IJAN"]                  # newest stored first, each once
    assert (st["candidates"], st["asked"], st["advanced"], st["reached"], st["unchanged"], st["failed"],
            st["not_reached"]) == (4, 4, 2, 2, 1, 1, 0)
    assert st["reached_names"] == ["MSTY", "IJAN"]
    assert rows["CUR"] == 20261218 and "CUR" not in asked              # a current daily costs no read


def test_the_bounds_leave_the_rest_counted():
    rows = {f"S{i}": 20261217 - i for i in range(5)}
    asked = []
    st = dc.run(ASOF, list(rows), last_ts=lambda s, tf: rows.get(s), warm=asked.append, reach_days=REACH,
                max_asks=2, deadline_s=60)
    assert asked == ["S0", "S1"] and st["not_reached"] == 3
    t = {"now": 0.0}

    def clock():
        t["now"] += 10.0
        return t["now"]
    asked.clear()
    st = dc.run(ASOF, list(rows), last_ts=lambda s, tf: rows.get(s), warm=asked.append, reach_days=REACH,
                max_asks=100, deadline_s=15, clock=clock)
    assert asked == ["S0"] and st["not_reached"] == 4


def test_off_switch_and_never_raises(monkeypatch):
    asked = []
    monkeypatch.setenv(dc.ENV, "0")
    assert dc.before_build(ASOF, symbols=["A"], last_ts=lambda s, tf: 20261217, warm=asked.append) is None
    assert asked == []
    monkeypatch.setenv(dc.ENV, "1")
    st = dc.before_build(ASOF, symbols=["A"], last_ts=lambda s, tf: 20261217, warm=asked.append)
    assert asked == ["A"] and st["asked"] == 1

    def broken():
        raise RuntimeError("universe unreadable")
    monkeypatch.setattr(ffseed, "fill_universe", broken)
    assert dc.before_build(ASOF, last_ts=lambda s, tf: 20261217, warm=asked.append) is None


def test_the_night_asks_after_its_passes_and_before_the_packs(monkeypatch):
    from api.services import (bars_derive_backfill, bars_regrain, ffseed_intraday, ffseed_onemin, ffseed_parallel,
                              intraday_precision_heal, split_auto)
    seen = []
    monkeypatch.setattr(split_auto, "finish_first", lambda: None)
    monkeypatch.setattr(bars_regrain, "before_build", lambda asof: None)
    monkeypatch.setattr(intraday_precision_heal, "before_build", lambda asof: None)
    monkeypatch.setattr(bars_derive_backfill, "before_build", lambda asof: None)
    monkeypatch.setattr(ffseed_onemin, "backfill_enabled", lambda: True)
    monkeypatch.setattr(ffseed_onemin, "run_pass", lambda asof, **kw: seen.append("1m"))
    monkeypatch.setattr(ffseed_onemin, "retention", lambda asof: None)
    monkeypatch.setattr(ffseed_intraday, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_intraday, "run_pass", lambda asof: seen.append("intraday") or {})
    monkeypatch.setattr(dc, "before_build", lambda asof: seen.append(("daily", asof)))
    monkeypatch.setattr(ffseed_parallel, "nightly_packs", contextlib.nullcontext)
    monkeypatch.setattr(ffseed, "build_and_publish",
                        lambda asof: seen.append("build") or {"build": "B", "asof": asof.isoformat(), "tfs": {}})
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 0)
    monkeypatch.setattr(ffseed, "_write_marker", lambda v: None)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    ffseed.nightly(ASOF)
    assert seen == ["1m", "intraday", ("daily", ASOF), "build"]
