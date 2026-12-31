"""D3-C (2026-12-01) -- the daily record of UCT's current levels (GEX walls, zero gamma, the dark-pool zone, max pain),
kept from now on (``api/services/level_history.py``), read as a dated read through the financial door (store
``level_history``, ``UCT_*_RECORDED``).

Held here (mutation-proved by ci/mutants/level-history.json):
  * THE SAME LEVEL THE CHART SHOWS: each recorded value is ``current_value`` over the overlays' payloads;
  * APPEND ONLY: a recorded session is never rewritten, an earlier one is never backfilled, a level computed on
    another day is not this session's;
  * POINT IN TIME: each recorded value is placed exactly as the current field places it (never on an earlier bar,
    never carried onto the next session); history begins with the first recorded session, said by name;
  * the current fields and the current-only refusal for earlier dates stand; the catalog, vocabulary and the job.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import level_history as lh
from api.services import pine_financial as pf
from api.services import pine_financial_uct as pu

ET = ZoneInfo("America/New_York")
REPO = Path(__file__).resolve().parents[1]
CATALOG = REPO / "app" / "src" / "components" / "chart" / "engine" / "pineDataCatalog.json"
MON, TUE, WED = "2026-11-23", "2026-11-24", "2026-11-25"


def et(day, hh, mm=0) -> float:
    y, m, d = (int(x) for x in day.split("-"))
    return datetime(y, m, d, hh, mm, tzinfo=ET).timestamp()


def held(call, put, zero, dp, lo, hi, pain, at):
    return {"gxw": {"levels": [{"kind": "callWall", "price": call}, {"kind": "putWall", "price": put},
                               {"kind": "zeroGamma", "price": zero}], "asOf": at},
            "dpl": {"levels": [{"rank": 2, "price": 1.0, "lo": 0.5, "hi": 1.5},
                               {"rank": 1, "price": dp, "lo": lo, "hi": hi}], "asOf": at},
            "posn": {"levels": [{"id": "max_pain", "value": pain}],
                     "computed_at": datetime.fromtimestamp(at, tz=ET).isoformat()}}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("LEVEL_HISTORY_DB_PATH", str(tmp_path / "level_history.db"))
    return tmp_path


def test_a_recorded_value_is_the_level_the_chart_shows():
    h = held(110, 90, 100, 101, 100.5, 102, 105, et(MON, 16, 40))
    got = lh.levels_of(h)
    assert {k: v for k, (v, _t) in got.items()} == {
        "call_wall": 110.0, "put_wall": 90.0, "zero_gamma": 100.0, "dark_pool_level": 101.0,
        "dark_pool_zone_low": 100.5, "dark_pool_zone_high": 102.0, "max_pain": 105.0}
    for s, (v, t) in got.items():
        assert pu.current_value(s, h)[0] == v


def test_the_snapshot_appends_and_never_rewrites(store):
    one = lh.record_today(MON, ["SPY"], held_of=lambda s: held(110, 90, 100, 101, 100.5, 102, 105, et(MON, 16, 40)))
    assert one["recorded"] is True and one["rows"] == 7
    again = lh.record_today(MON, ["SPY"], held_of=lambda s: held(999, 1, 1, 1, 1, 1, 1, et(MON, 16, 45)))
    assert again["recorded"] is False and "never rewritten" in again["why"]
    direct = lh.append_session(MON, {"SPY": {"call_wall": (999.0, et(MON, 16, 45))}})
    assert direct["recorded"] is False
    assert [r for r in lh.read("SPY")["rows"] if r[1] == "call_wall"] == [[MON, "call_wall", 110.0, et(MON, 16, 40)]]


def test_an_earlier_session_is_never_backfilled(store):
    lh.append_session(TUE, {"SPY": {"call_wall": (111.0, et(TUE, 16, 40))}})
    got = lh.append_session(MON, {"SPY": {"call_wall": (110.0, et(MON, 16, 40))}})
    assert got["recorded"] is False and "nothing is backfilled" in got["why"]
    assert lh.recorded_sessions() == [TUE]


def test_a_level_computed_on_another_day_is_not_this_sessions(store):
    got = lh.record_today(TUE, ["SPY", "QQQ"], held_of=lambda s: held(
        110, 90, 100, 101, 100.5, 102, 105, et(MON, 15, 0) if s == "SPY" else et(TUE, 16, 41)))
    assert got["recorded"] is True and got["symbols"] == 1
    assert lh.read("SPY")["rows"] == [] and len(lh.read("QQQ")["rows"]) == 7


def test_a_day_that_is_not_a_session_is_not_recorded(store):
    got = lh.record_today("2026-11-28", ["SPY"], held_of=lambda s: held(1, 1, 1, 1, 1, 1, 1, et("2026-11-28", 16)))
    assert got["recorded"] is False and "not a market session" in got["why"] and lh.recorded_sessions() == []


def test_each_recorded_value_is_placed_as_the_current_field_places_it(store):
    lh.record_today(MON, ["SPY"], held_of=lambda s: held(110, 90, 100, 101, 100.5, 102, 105, et(MON, 16, 40)))
    lh.record_today(WED, ["SPY"], held_of=lambda s: held(120, 95, 104, 103, 102.5, 104, 106, et(WED, 11, 0)))
    doc = lh.read("SPY")
    pts = lh.points("call_wall", doc)
    assert [(p["knownFrom"], p["v"], p["staleFrom"]) for p in pts] == [
        (TUE, 110.0, WED),          # computed after Monday's close: in force on Tuesday, never on Monday's bar
        (WED, 120.0, "2026-11-27")]  # computed during Wednesday's session: Wednesday's; Thanksgiving skipped
    for p, cur in zip(pts, (pu.current_point(110.0, et(MON, 16, 40)), pu.current_point(120.0, et(WED, 11, 0)))):
        assert (p["knownFrom"], p["staleFrom"], p["publicAt"]) == (cur[0]["knownFrom"], cur[0]["staleFrom"],
                                                                   cur[0]["publicAt"])
        assert p["method"] == "recorded"


def test_the_door_serves_the_record_and_names_where_it_begins(store):
    lh.record_today(MON, ["SPY"], held_of=lambda s: held(110, 90, 100, 101, 100.5, 102, 105, et(MON, 16, 40)))
    out = pf.build_fields({"symbol": "SPY", "uct": {"levels": lh.read("SPY")}})
    f = out["UCT_GEX_CALL_WALL_RECORDED:D"]
    assert f["state"] == "ok" and f["historyBegins"] == TUE and f["points"][0]["v"] == 110.0
    assert out["UCT_MAX_PAIN_RECORDED:D"]["points"][0]["v"] == 105.0
    none = pf.build_fields({"symbol": "NVDA", "uct": {"levels": lh.read("NVDA")}})["UCT_GEX_PUT_WALL_RECORDED:D"]
    assert none["state"] == "none" and f"record of the levels began {MON}" in none["why"]
    empty = pf.build_fields({"symbol": "NVDA", "uct": {"levels": {"rows": [], "begins": None}}})
    assert "has not recorded this level on any session yet" in empty["UCT_GEX_PUT_WALL_RECORDED:D"]["why"]


def test_the_current_fields_and_the_current_only_refusal_stand():
    cat = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]
    for cur in ("UCT_GEX_CALL_WALL", "UCT_GEX_PUT_WALL", "UCT_GEX_ZERO_GAMMA", "UCT_DARK_POOL_LEVEL",
                "UCT_DARK_POOL_ZONE_LOW", "UCT_DARK_POOL_ZONE_HIGH", "UCT_MAX_PAIN"):
        assert cat["fields"][cur]["current"] is True and cat["fields"][cur]["store"] == "current_levels"
        rec = cat["fields"][cur + "_RECORDED"]
        assert rec["store"] == "level_history" and "current" not in rec and rec["licence"] == cat["fields"][cur]["licence"]
        assert list(rec["periods"].values())[0] in lh.SERIES
    from api.services import definition_conversation as dc
    refused = {r["what"]: r for r in dc.data_refused_notes("can I read the gex history of past walls")}
    assert "UCT_LEVEL_HISTORY" in refused and "before that record began was never kept" in refused["UCT_LEVEL_HISTORY"]["why"]
    reads = {r["field"]: r for r in json.loads((CATALOG.parent / "ast" / "formulaDataReads.json")
                                               .read_text(encoding="utf-8"))["reads"]}
    assert reads["UCT_GEX_CALL_WALL"]["current"] is True
    for s in ("UCT_GEX_CALL_WALL_RECORDED", "UCT_MAX_PAIN_RECORDED"):
        assert "current" not in reads[s] and "history begins with the first session UCT recorded it" in reads[s]["words"]


def test_the_series_are_the_catalogs_current_levels():
    cat = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]["fields"]
    current = {list(v["periods"].values())[0] for v in cat.values()
               if isinstance(v, dict) and v.get("store") == "current_levels"}
    # (2026-12-30) the options by strike are a list of now, `bar.options()`; its one number is not recorded a day
    assert current == set(lh.SERIES) | {"busiest_strike"}


def test_the_job_is_scheduled_after_the_close_and_can_be_stopped(store, monkeypatch):
    src = (REPO / "api" / "main.py").read_text(encoding="utf-8")
    assert 'CronTrigger(day_of_week="mon-fri", hour=16, minute=40, timezone=_ET),\n                      id="level_history_daily_record"' in src
    calls = []
    monkeypatch.setattr(lh, "record_today", lambda: calls.append(1) or {})
    monkeypatch.setenv("LEVEL_HISTORY_ENABLED", "0")
    lh.scheduled_run()
    assert calls == []
    monkeypatch.setenv("LEVEL_HISTORY_ENABLED", "1")
    lh.scheduled_run()
    assert calls == [1]


def test_the_door_reads_the_record_with_its_other_stores(monkeypatch):
    for name in ("read_rs_rating", "read_estimates", "read_insider", "read_news", "read_earnings"):
        monkeypatch.setattr(pu, name, lambda sym: None)
    for name in ("read_uct20", "read_exposure"):
        monkeypatch.setattr(pu, name, lambda: None)
    from api.services import pine_financial_econ as pe
    from api.services import pine_financial_more as pm
    monkeypatch.setattr(pe, "read_all", lambda: {})
    monkeypatch.setattr(pm, "read_all", lambda sym: {})
    monkeypatch.setattr(lh, "read", lambda sym: {"rows": [], "begins": MON, "sym": sym})
    assert pu.read_all("SPY")["levels"] == {"rows": [], "begins": MON, "sym": "SPY"}


def test_the_tracked_universe_is_the_funds_the_uct20_and_the_held(monkeypatch):
    monkeypatch.setattr(pu, "read_uct20", lambda: [{"date": "2026-11-20", "holdings": ["OLD"]},
                                                   {"date": "2026-11-23", "holdings": ["NVDA", "SPY"]}])
    assert lh.tracked_symbols(["amd", "NVDA"]) == ["SPY", "QQQ", "IWM", "DIA", "NVDA", "AMD"]
