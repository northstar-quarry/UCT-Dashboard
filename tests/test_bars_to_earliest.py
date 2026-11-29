"""A past-date intraday window BEFORE the series' first bar answers its earliest bars beside the empty answer (2026-11-29).

Owner rule (cloud dated A/B 46209241352, COV-date-15-arrows): a 15m chart sent to 1/3/2006 showed "No 15m bars ... at
this date" while its series holds years of 15m bars. The chart must show the series' EARLIEST bars, labelled honestly.
⛔ The empty answer itself stays (`bars: []`, `no_data`): the chart's scroll-back asks `to=` its oldest bar's date and
reads an empty answer as "nothing older" (test_bars_to_window_short.test_a_scroll_back_before_the_listing_answers_no_data);
later rows there would be bars it already holds. So the earliest bars ride BESIDE it: `earliest: {bars, proven}`.
`proven` only on a live history_proof (#3053, history_complete.proven_first) whose first bar is the first row's ET date:
the store's oldest row is otherwise only the oldest one HELD, never claimed as the listing.
Synthetic store and fake providers only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import orjson
import pytest

from api.services import bars_fetch, bars_sqlite, history_complete, massive
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
ASK = 1000
TO = "2006-01-03"


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_fetch, "_get_bars_inner",
                        lambda *a, **k: pytest.fail("a past-date window fell to the RECENT bars"))
    # the provider: nothing intraday before the window, no daily either (the series lists long after 2006)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: [])
    monkeypatch.setattr(massive, "get_agg_bars", lambda *a, **k: [])
    bars_fetch.start_request_budget()
    yield
    bars_fetch.end_request_budget()
    for p in ("towin_", "towinfail_", "replayto"):
        cache.delete_prefix(p)
    bars_sqlite.bump_db_epoch()


def _et(d, hh, mm):
    return int(_dt.datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _sessions(start, n):
    out, d = [], start
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d += _dt.timedelta(days=1)
    return out


FIRST = _dt.date(2020, 9, 25)


def _put(sym, n_sessions=60):
    rows = [{"t": _et(d, 9, 30) + k * 900, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1}
            for d in _sessions(FIRST, n_sessions) for k in range(26)]
    bars_sqlite.put_bars(sym, "15", rows)
    return rows


def _body(r):
    return orjson.loads(r.body)


def test_a_window_before_the_first_bar_answers_empty_with_the_earliest_bars_beside_it_unproven(store):
    rows = _put("YOUNG")
    r = bars_fetch._get_bars_to_response("YOUNG", "15", ASK, TO)
    body = _body(r)
    assert r.status_code == 200
    # the empty answer stands (scroll-back's "nothing older")
    assert body["bars"] == [] and body.get("no_data") is True
    e = body.get("earliest")
    assert e, f"no earliest bars beside the empty answer: {sorted(body)}"
    assert len(e["bars"]) == ASK
    assert e["bars"][0]["t"] == rows[0]["t"], "not the series' first held bar"
    assert [b["t"] for b in e["bars"]] == [b["t"] for b in rows[:ASK]]
    assert e["proven"] is False, "no history proof: the oldest held row is never claimed as the listing"


def test_a_live_proof_of_the_first_bar_makes_it_proven(store):
    rows = _put("PROVED")
    history_complete.record("PROVED", "15", int(FIRST.strftime("%Y%m%d")), source="test")
    e = _body(bars_fetch._get_bars_to_response("PROVED", "15", ASK, TO))["earliest"]
    assert e["proven"] is True
    assert e["bars"][0]["t"] == rows[0]["t"]


def test_a_proof_naming_another_first_bar_or_an_expired_one_is_not_proof(store, monkeypatch):
    _put("OTHER")
    history_complete.record("OTHER", "15", 20190102, source="test")          # starts earlier than what is held
    assert _body(bars_fetch._get_bars_to_response("OTHER", "15", ASK, TO))["earliest"]["proven"] is False
    _put("STALE")
    history_complete.record("STALE", "15", int(FIRST.strftime("%Y%m%d")), source="test", now=0.0)   # long expired
    for p in ("towin_", "towinfail_", "replayto"):
        cache.delete_prefix(p)
    assert _body(bars_fetch._get_bars_to_response("STALE", "15", ASK, TO))["earliest"]["proven"] is False


def test_a_series_shorter_than_the_ask_answers_all_of_it(store):
    rows = _put("SHORT", n_sessions=5)
    e = _body(bars_fetch._get_bars_to_response("SHORT", "15", ASK, TO))["earliest"]
    assert len(e["bars"]) == len(rows) == 130


def test_a_symbol_with_no_bars_at_all_answers_plain_no_data(store):
    body = _body(bars_fetch._get_bars_to_response("NONE", "15", ASK, TO))
    assert body["bars"] == [] and body.get("no_data") is True
    assert "earliest" not in body
