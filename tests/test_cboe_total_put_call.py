"""Cboe's put/call ratios as series of their own: every option (`CBOE:PCC`), stock and fund options (`CBOE:PCCE`), index
options (`CBOE:PCCI`): what a script's `USI:PCC`, `USI:PCCE`, `USI:PCCI` read."""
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


def _seed(column="value"):
    with open(SEED, encoding="utf-8") as fh:
        return {r["date"]: float(r[column]) for r in csv.DictReader(fh) if r[column]}


def _all(x):
    return {sid: x for sid in cs.PUT_CALLS}


def test_the_two_kinds_are_held_for_every_session_since_2006():
    total, both, index = _seed(), _seed("stock_fund"), _seed("index")
    since = {d for d in total if d >= "2006-11-01"}
    assert set(both) == set(index) == since and len(since) > 5000
    # 2019-10-04, the archive: (598,296 + 511,372) / (916,877 + 474,302) and 1,180,047 / 783,827
    assert (both["2019-10-04"], index["2019-10-04"]) == (0.7976, 1.5055)
    assert (both["2026-12-23"], index["2026-12-23"]) == (0.6967, 0.7387)         # its session file
    assert all(0.1 <= v <= 5 for x in (both, index) for v in x.values())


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
    r = cs.fill_put_call(fetch=lambda d: asked.append(d) or _all(0.8), today=day + dt.timedelta(days=9))
    assert r["seeded"] == len(_seed()) + len(_seed("stock_fund")) + len(_seed("index"))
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
    cs.fill_put_call(fetch=lambda d: None if d == late else _all(0.9), today=end)
    held = {b["t"]: b["c"] for b in cs.bars(cs.PUT_CALL)}
    assert late not in held and held[asked[1]] == 0.9
    # a file with the total alone: the total is held, and the day is asked for again for the other two
    cs.fill_put_call(fetch=lambda d: {**_all(None), cs.PUT_CALL: 0.7}, today=end)
    cs.fill_put_call(fetch=lambda d: _all(0.6), today=end)
    assert [{b["t"]: b["c"] for b in cs.bars(sid)}[late] for sid in cs.PUT_CALLS] == [0.7, 0.6, 0.6]


def test_a_bad_print_and_a_failed_ask_are_not_readings(store):
    day = dt.date.fromisoformat(max(_seed()))

    def fetch(d):
        if d == first[0]:
            raise TimeoutError
        return _all(41.0)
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
            kind = lambda c, p: [{"name": "OPEN INTEREST", "call": 1, "put": 9}, {"name": "VOLUME", "call": c, "put": p}]
            return {"ratios": [{"name": "EQUITY PUT/CALL RATIO", "value": "0.53"}, {"name": "TOTAL PUT/CALL RATIO", "value": "0.72"}],
                    "INDEX OPTIONS": kind(3559105, 2629099), "EXCHANGE TRADED PRODUCTS": kind(1464982, 1398956),
                    "EQUITY OPTIONS": kind(2310681, 1231662)}
    import requests
    monkeypatch.setattr(requests, "get", lambda *a, **k: R)
    assert cs._put_call_of("2026-12-23") == {"CBOE:PCC": 0.72, "CBOE:PCCE": 0.6967, "CBOE:PCCI": 0.7387}


def test_a_ratio_missing_one_of_its_kinds_is_not_a_reading():
    """Stock options alone are never given for stock and fund options."""
    doc = {"EQUITY OPTIONS": [{"name": "VOLUME", "call": 10, "put": 5}]}
    assert cs._kind_ratio(doc, ("EQUITY OPTIONS", "EXCHANGE TRADED PRODUCTS")) is None
    assert cs._kind_ratio(doc, ("EQUITY OPTIONS",)) == 0.5


def test_the_two_kinds_are_listed_and_read(store):
    cs.fill_put_call(fetch=lambda d: None)
    for sid, first in (("CBOE:PCCE", 0.8163), ("CBOE:PCCI", 1.246)):
        assert reg.get(sid).status == reg.ST_PUBLISHED and not reg.get(sid).ohlc_capable
        daily = series.daily_bars(sid)
        assert (daily[0]["t"], daily[0]["c"]) == ("2006-11-01", first), sid


def test_the_fill_runs_with_the_evening_put_call_job():
    import inspect
    import api.main as main
    src = inspect.getsource(main)
    i = src.index("def _breadth_putcall_fill")
    assert "cboe_store.fill_put_call()" in src[i:i + 1200]
