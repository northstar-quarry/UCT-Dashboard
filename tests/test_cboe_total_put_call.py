"""Cboe's TOTAL put/call ratio as a series of its own (`CBOE:PCC`): what a script's `USI:PCC` reads."""
import csv
import datetime as dt
import os

import pytest

from api.services.market_indicators import cboe_store as cs
from api.services.market_indicators import registry as reg
from api.services.market_indicators import series

SEED = os.path.join(os.path.dirname(__file__), "..", "api", "data", "cboe_total_put_call.csv")


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("CBOE_INDICES_DB", str(tmp_path / "c.db"))
    monkeypatch.setattr(cs, "_INIT_DONE", False)
    yield cs
    monkeypatch.setattr(cs, "_INIT_DONE", False)


def _seed():
    with open(SEED, encoding="utf-8") as fh:
        return {r["date"]: float(r["value"]) for r in csv.DictReader(fh)}


def test_the_bundled_history_is_cboes_own_total():
    s = _seed()
    assert min(s) == "1995-09-27" and len(s) > 7800
    # one reading of each source: the archive, the 2003 file, the 2006 file, the session files
    assert (s["1995-09-27"], s["2003-10-17"], s["2006-11-01"], s["2019-10-04"], s["2026-12-23"]) == (0.79, 0.64, 0.91, 1.05, 0.72)
    assert all(0.1 <= v <= 5 for v in s.values())
    days = sorted(s)
    assert all(dt.date.fromisoformat(d).weekday() < 5 for d in days)
    gap = max((dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days for a, b in zip(days, days[1:]))
    assert gap <= 7                                   # 2001-09-10 to 2001-09-17


def test_the_first_run_holds_the_history_and_asks_only_for_what_follows(store):
    last = max(_seed())
    day = dt.date.fromisoformat(last)
    asked = []
    r = cs.fill_put_call(fetch=lambda d: asked.append(d) or 0.8, today=day + dt.timedelta(days=9))
    assert r["seeded"] == len(_seed())
    assert asked and min(asked) > last                # a held session is never asked for again
    assert r["filled"] == asked and all(dt.date.fromisoformat(d).weekday() < 5 for d in asked)
    again = cs.fill_put_call(fetch=lambda d: pytest.fail(f"asked again for {d}"), today=day + dt.timedelta(days=9))
    assert again["seeded"] == 0


def test_a_session_cboe_has_not_published_is_left_out_and_asked_again(store):
    day = dt.date.fromisoformat(max(_seed()))
    end = day + dt.timedelta(days=9)
    asked = []
    cs.fill_put_call(fetch=lambda d: asked.append(d), today=end)
    late = asked[0]
    # the first one stays unpublished while the next arrives: it is not passed over for good
    cs.fill_put_call(fetch=lambda d: None if d == late else 0.9, today=end)
    held = {b["t"]: b["c"] for b in cs.bars(cs.PUT_CALL)}
    assert late not in held and held[asked[1]] == 0.9
    cs.fill_put_call(fetch=lambda d: 0.7, today=end)
    assert {b["t"]: b["c"] for b in cs.bars(cs.PUT_CALL)}[late] == 0.7


def test_a_bad_print_and_a_failed_ask_are_not_readings(store):
    day = dt.date.fromisoformat(max(_seed()))

    def fetch(d):
        if d == first[0]:
            raise TimeoutError
        return 41.0
    first = []
    cs.fill_put_call(fetch=lambda d: first.append(d), today=day + dt.timedelta(days=9))
    r = cs.fill_put_call(fetch=fetch, today=day + dt.timedelta(days=9))
    assert r["errors"] == {first[0]: "TimeoutError"} and r["filled"] == [] and r["unpublished"] == first[1:]


def test_the_series_reads_the_total_and_draws_as_a_line(store):
    cs.fill_put_call(fetch=lambda d: None)
    row = reg.get("CBOE:PCC")
    assert row.status == reg.ST_PUBLISHED and not row.ohlc_capable
    daily = series.daily_bars("CBOE:PCC")
    assert daily[0]["t"] == "1995-09-27" and daily[0]["c"] == 0.79
    # ⛔ never the stock-options ratio: 2003-10-17 was 0.46 in stock options, 0.64 in all
    assert {b["t"]: b["c"] for b in daily}["2003-10-17"] == 0.64


def test_the_session_file_is_read_for_the_total_not_the_stock_options(monkeypatch):
    class R:
        status_code = 200

        @staticmethod
        def json():
            return {"ratios": [{"name": "EQUITY PUT/CALL RATIO", "value": "0.53"}, {"name": "TOTAL PUT/CALL RATIO", "value": "0.72"}]}
    import requests
    monkeypatch.setattr(requests, "get", lambda *a, **k: R)
    assert cs._put_call_of("2026-12-23") == 0.72


def test_the_fill_runs_with_the_evening_put_call_job():
    import inspect
    import api.main as main
    src = inspect.getsource(main)
    i = src.index("def _breadth_putcall_fill")
    assert "cboe_store.fill_put_call()" in src[i:i + 1200]
