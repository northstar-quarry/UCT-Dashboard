"""A reused symbol's intraday series starts at its current company (2026-12-22, bars_series_start).

MMA 15m held Municipal Mortgage & Equity's 2003-2008 bars in front of Mixed Martial Arts Group's (listed 2024-03-28):
a chart sent to 2006, or to a date in the empty years between, drew them as MMA's. The table
(api/data/bars_series_start.json) names the first day of the current company; under BARS_SERIES_START=1 the store's
read door reads no intraday row before it, a dated window before it settles empty with the listing's first rows,
and a window fill stops at it. "dry" (the default) changes nothing and counts; a symbol outside the table, D / W / M
and a `raw_reads()` caller are never touched.
Synthetic store and fake vendor only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
import json
import logging
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as bars_router
from api.services import bars_corrections, bars_fetch, bars_series_start, bars_sqlite, bars_symbol_since
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse
from tests.test_bars_to_window_short import _body, _rth, _sessions, store  # noqa: F401

ET = ZoneInfo("America/New_York")
START = "2016-01-04"                                     # the current company's first day under the symbol
START_KEY = int(_dt.datetime(2016, 1, 4, tzinfo=ET).timestamp())
OLD = _sessions(_dt.date(2008, 2, 5), 12)                # the earlier holder: 12 sessions ending 2008-02-05
NEW = _sessions(_dt.date(2016, 1, 29), 19)               # the current company: 2016-01-04 .. 2016-01-29
assert NEW[0].isoformat() == START
ROWS_A_DAY = 26
ASK = 300


def _put(sym, days, tf="15"):
    bars_sqlite.put_bars(sym, tf, [b for d in days for b in _rth(d)])


@pytest.fixture
def reused(store, monkeypatch):
    """REUSED holds an earlier company's 2008 rows and its own from 2016-01-04; PLAIN holds the same rows and is in
    no table (the hole proves nothing by itself)."""
    bars_series_start._reset_for_tests()
    monkeypatch.setattr(bars_series_start, "_table", lambda: {"REUSED": (START, START_KEY)})
    for sym in ("REUSED", "PLAIN"):
        _put(sym, OLD)
        _put(sym, NEW)
    bars_sqlite.put_bars("REUSED", "D", [{"t": d.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}
                                         for d in OLD + NEW], date_tf=True)
    calls = []

    def fetch(ticker, tf, lo, hi, raise_errors=False):
        calls.append((ticker, tf, lo, hi))
        return []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fetch)
    yield calls
    bars_series_start._reset_for_tests()


_REAL_HW = (bars_series_start.high_water, bars_series_start._raise_hw, bars_series_start.floor)


@pytest.fixture(autouse=True)
def _no_high_water(monkeypatch, tmp_path):
    """Most rails here switch the mode back and forth to read each mode alone: the high-water, which forbids exactly
    that on a real service, is off for them and railed by the tests that ask for it (`hw`). Never the real volume."""
    monkeypatch.setenv(bars_series_start.HW_ENV, str(tmp_path / "hw.json"))
    monkeypatch.setattr(bars_series_start, "high_water", lambda: 0)
    monkeypatch.setattr(bars_series_start, "_raise_hw", lambda t: None)
    monkeypatch.setattr(bars_series_start, "floor", lambda: 0)        # (the table's floor too: r2, F2)


@pytest.fixture
def hw(monkeypatch, tmp_path):
    monkeypatch.setattr(bars_series_start, "high_water", _REAL_HW[0])
    monkeypatch.setattr(bars_series_start, "_raise_hw", _REAL_HW[1])
    monkeypatch.setattr(bars_series_start, "floor", _REAL_HW[2])
    bars_series_start._reset_for_tests()
    return tmp_path / "hw.json"


def _on(monkeypatch, value="1"):
    monkeypatch.setenv(bars_series_start.ENV, value)


def _all(sym, tf="15"):
    return bars_sqlite.get_bars(sym, tf, 100000)


def test_the_read_door_starts_a_reused_symbol_at_its_current_company(reused, monkeypatch):
    _on(monkeypatch)
    whole = len(OLD + NEW) * ROWS_A_DAY
    for read in (lambda: _all("REUSED"),
                 lambda: bars_sqlite.get_bars_before("REUSED", "15", 100000, START_KEY + 40 * 86400),
                 lambda: bars_sqlite.get_bars_since("REUSED", "15", 0),
                 lambda: bars_sqlite.get_bars_fast("REUSED", "15", 100000)):
        rows = read()
        assert len(rows) == len(NEW) * ROWS_A_DAY and rows[0][0] >= START_KEY, (len(rows), rows[0][0])
    # the OLDEST rows are the listing's first, never the earlier holder's (a bound in the read, not a cut after it)
    first = bars_sqlite.get_bars_first("REUSED", "15", 5)
    assert [r[0] for r in first] == [r[0] for r in _all("REUSED")[:5]] and first[0][0] >= START_KEY
    # a window that ends inside the earlier holder's years reads nothing
    assert bars_sqlite.get_bars_before("REUSED", "15", 100, START_KEY - 86400) == []
    # ... and nothing else moves: a symbol outside the table (the same hole), the daily series, a raw read
    assert len(_all("PLAIN")) == whole
    assert len(bars_sqlite.get_bars("REUSED", "D", 1000)) == len(OLD + NEW)
    stored = [(START_KEY - 86400, 1.0, 1.0, 1.0, 1.0, 1), (START_KEY + 86400, 1.0, 1.0, 1.0, 1.0, 1)]
    for tf in ("D", "W", "M", "240"):                    # the rule's own guard, asked directly: intraday series only
        assert bars_series_start.clip("REUSED", tf, stored) is stored, tf
    assert bars_series_start.clip("REUSED", "15", stored) == stored[1:]
    with bars_corrections.raw_reads():
        assert len(_all("REUSED")) == whole
        assert bars_sqlite.get_bars_first("REUSED", "15", 1)[0][0] < START_KEY
    # the stored first key is the store's own bookkeeping: as stored
    assert bars_sqlite.get_first_ts("REUSED", "15") < START_KEY


def test_dry_is_the_default_changes_nothing_and_names_the_symbol(reused, monkeypatch, caplog):
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    monkeypatch.setattr(bars_series_start, "LOG_EVERY_S", 0.0)      # every count is said at once
    assert bars_series_start.mode() == "dry"
    whole = len(OLD + NEW) * ROWS_A_DAY
    with caplog.at_level(logging.WARNING, logger=bars_series_start.log.name):
        assert len(_all("REUSED")) == whole
        assert bars_sqlite.get_bars_first("REUSED", "15", 1)[0][0] < START_KEY
        assert len(_all("PLAIN")) == whole
    said = [r.getMessage() for r in caplog.records if "[series-start] (dry)" in r.getMessage()]
    assert said and f"REUSED:1/{len(OLD) * ROWS_A_DAY}" in said[0] and "PLAIN" not in said[0], said
    assert bars_series_start.cut_key("REUSED", "15") is None and bars_series_start.cut_day("REUSED", "15") is None
    # off: the same rows, and nothing is counted or said
    _on(monkeypatch, "0")
    bars_series_start._reset_for_tests()
    monkeypatch.setattr(bars_series_start, "_table", lambda: {"REUSED": (START, START_KEY)})
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger=bars_series_start.log.name):
        assert len(_all("REUSED")) == whole
    assert bars_series_start._dry == {} and not caplog.records


def test_a_dated_window_before_the_current_company_settles_empty_with_the_listings_first_rows(reused, monkeypatch):
    _on(monkeypatch)
    for to in ("2008-02-05",          # inside the earlier holder's bars
               "2010-03-02"):         # in the empty years between the two companies
        r = bars_fetch._get_bars_to_response("REUSED", "15", ASK, to)
        b = _body(r)
        assert r.status_code == 200 and b["bars"] == [] and b["no_data"] is True, (to, r.status_code, b.keys())
        assert b["reason"] == "no_intraday_history" and b["window_complete"] is True
        assert b["series_first_t"] >= START_KEY
        early = b["earliest"]["bars"]
        assert early and min(x["t"] for x in early) >= START_KEY and len(early) == ASK
    assert reused == []               # the vendor was never asked for the earlier holder's days


def test_without_the_rule_the_earlier_holders_rows_are_still_served(reused, monkeypatch):
    """The control: the same ask with the switch dry answers the earlier holder's rows (what members saw)."""
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    b = _body(bars_fetch._get_bars_to_response("REUSED", "15", 200, "2008-02-05"))
    assert len(b["bars"]) == 200 and max(x["t"] for x in b["bars"]) < START_KEY


def test_a_window_fill_never_asks_for_days_before_the_listing_and_ends_there(reused, monkeypatch):
    _on(monkeypatch)
    to_key = START_KEY + 30 * 86400
    why, n = bars_fetch._fill_to_window(bars_fetch._fetch_intraday_range, "REUSED", "15", 5000, to_key,
                                        "2015-06-01", "2016-01-29")
    assert (why, n) == ("listing", len(NEW) * ROWS_A_DAY)
    assert reused == [("REUSED", "15", START, "2016-01-29")]
    # a symbol outside the table walks back as before (four rounds, older each time)
    reused.clear()
    why, _n = bars_fetch._fill_to_window(bars_fetch._fetch_intraday_range, "PLAIN", "15", 5000, to_key,
                                         "2015-06-01", "2016-01-29")
    assert why != "listing" or len(reused) > 1
    assert reused[0][2] == "2015-06-01" and min(c[2] for c in reused) < "2015-06-01"


def test_the_whole_window_answer_is_the_listings_rows_and_says_complete(reused, monkeypatch):
    _on(monkeypatch)
    r = bars_fetch._get_bars_to_response("REUSED", "15", 5000, "2016-01-29")
    deadline = _dt.datetime.now() + _dt.timedelta(seconds=10)
    while _body(r).get("filling") and _dt.datetime.now() < deadline:      # the fill is a background job
        r = bars_fetch._get_bars_to_response("REUSED", "15", 5000, "2016-01-29")
    b = _body(r)
    assert r.status_code == 200 and len(b["bars"]) == len(NEW) * ROWS_A_DAY
    assert min(x["t"] for x in b["bars"]) >= START_KEY and b["window_complete"] is True
    assert all(lo >= START for _t, _tf, lo, _hi in reused)


def test_the_run_start_probe_is_not_asked_about_a_window_the_listing_settles(reused, monkeypatch):
    _on(monkeypatch)
    bars_symbol_since._reset_for_tests()
    monkeypatch.setattr(bars_symbol_since, "_table", lambda: {"REUSED": START})
    asked = []                        # (the probe runs on its own thread: a raise there would be swallowed)
    # (the run-start probe reads the vendor's newest bar too, bars_symbol_since: a time it cannot read proves no gap)
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", lambda *a, **k: asked.append(a) or (True, None))
    r = bars_router.serve_bars_http("REUSED", "15", ASK, to="2010-03-02")
    assert r.status_code == 200 and _body(r)["reason"] == "no_intraday_history"
    assert asked == [], "the vendor was asked about another company's bars"
    # the control: with the rule dry, a window before every stored row reaches the probe (so the list above can fill)
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    bars_symbol_since._reset_for_tests()
    monkeypatch.setattr(bars_symbol_since, "_table", lambda: {"REUSED": START})
    monkeypatch.setattr(bars_router, "_get_bars_to_response",
                        lambda t, tf, n, to, warm=False: bars_fetch._replay_warming_response(t.upper(), tf))
    bars_router.serve_bars_http("REUSED", "15", ASK, to="2005-03-02")
    assert len(asked) == 1
    bars_symbol_since._reset_for_tests()


def test_the_rule_never_deletes_a_stored_row(reused, monkeypatch):
    """The 60m grid rebuild REPLACES a whole series with what it read: it reads the rows as stored, so the earlier
    holder's rows are still in the store after it (kept under the old identity, never served as this one)."""
    _on(monkeypatch)
    hourly = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 4} for d in OLD + NEW for b in _rth(d)[::4]]
    bars_sqlite.put_bars("REUSED", "60", hourly)
    with bars_corrections.raw_reads():
        before = len(bars_sqlite.get_bars_since("REUSED", "60", 0))
        old_before = sum(1 for r in bars_sqlite.get_bars_since("REUSED", "60", 0) if r[0] < START_KEY)
    assert old_before > 0
    out = bars_fetch.rebuild_sixty_min_grid("REUSED")
    assert out["days"] == len(OLD + NEW) and out["dropped_days"] == 0
    with bars_corrections.raw_reads():
        after = bars_sqlite.get_bars_since("REUSED", "60", 0)
    assert sum(1 for r in after if r[0] < START_KEY) == old_before and len(after) == before
    assert all(r[0] >= START_KEY for r in bars_sqlite.get_bars_since("REUSED", "60", 0))     # and still not served


def test_a_cutoff_before_the_vendors_floor_never_asks_for_an_inverted_range(reused, monkeypatch):
    """Review of #5858, D1. A 15m chart sent to 2001 (a daily chart anchored there, switched to 15m): the first round
    is the window asked for, never 2003-09-01..2001-01-05 (the vendor answers an inverted range HTTP 400: a raise, a
    fail key, a warming 503 for good). For a symbol OUTSIDE the table, dry and armed alike."""
    to_key = int(_dt.datetime(2001, 1, 5, 23, 59, 59, tzinfo=ET).timestamp())
    for value in (None, "1"):
        if value is None:
            monkeypatch.delenv(bars_series_start.ENV, raising=False)
        else:
            _on(monkeypatch, value)
        reused.clear()
        why, n = bars_fetch._fill_to_window(bars_fetch._fetch_intraday_range, "PLAIN", "15", ASK, to_key,
                                            "2000-12-01", "2001-01-05")
        assert (why, n) == ("floor", 0), (value, why, n)
        assert reused == [("PLAIN", "15", "2000-12-01", "2001-01-05")], (value, reused)
        assert all(lo <= hi for _t, _tf, lo, hi in reused)
    # a table symbol asked for a window that ends before its listing: nothing is asked for at all
    _on(monkeypatch)
    reused.clear()
    assert bars_fetch._fill_to_window(bars_fetch._fetch_intraday_range, "REUSED", "15", ASK, to_key,
                                      "2000-12-01", "2001-01-05") == ("listing", 0)
    assert reused == []


def test_the_server_states_the_first_row_it_serves_never_the_earlier_holders(reused, monkeypatch):
    """Review of #5858, A1. A client proves "nothing older" only when its first row is at or before `held_from` /
    `series_from`: stated as the earlier holder's first stored row, no served row could ever reach it."""
    stored_first = bars_sqlite.get_first_ts("REUSED", "15")
    listing_first = _rth(NEW[0])[0]["t"]
    assert stored_first == _rth(OLD[0])[0]["t"] < START_KEY <= listing_first
    # a full fetch 5,000 rows deep is recorded, with the store's first row as it stood (`series_from`'s own proof)
    from api.services import histfull_marker
    from api.services.cache import cache
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "1")
    cache.set("histfull_REUSED_15", 5000, ttl=600)
    histfull_marker.record("REUSED", "15", 5000)
    assert histfull_marker.recorded_first("REUSED", "15") == stored_first

    def stamps():
        payload = {"bars": [{"t": listing_first}]}
        bars_router._stamp_held_from(payload, "REUSED", "15", None)
        return payload.get("held_from"), bars_fetch.series_from("REUSED", "15", 5000)
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    assert bars_sqlite.get_first_served_ts("REUSED", "15") == stored_first
    assert stamps() == (stored_first, stored_first)                   # dry: as before
    _on(monkeypatch)
    assert bars_sqlite.get_first_served_ts("REUSED", "15") == listing_first
    assert stamps() == (listing_first, listing_first)
    assert bars_sqlite.get_first_served_ts("PLAIN", "15") == stored_first      # outside the table: as stored
    with bars_corrections.raw_reads():
        assert bars_sqlite.get_first_served_ts("REUSED", "15") == stored_first
    # A4: where the lake STITCHES a predecessor in, the device holds the company's bars from the stitch on: the server
    # states the day that series begins, so its own first row (the rename day) is never read as the series' start
    stitch_key = int(_dt.datetime(2005, 5, 18, tzinfo=ET).timestamp())      # (before every stored row of the symbol)
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {"REUSED": ("2005-05-18", stitch_key)})
    assert stamps() == (stitch_key, stitch_key)
    assert bars_series_start.contract_fields("REUSED", "15") == {"series_start": {"own": START_KEY, "from": stitch_key},
                                                                  "series_start_term": 2 * bars_series_start._version()}
    assert bars_sqlite.get_bars_first("REUSED", "15", 1)[0][0] == listing_first     # the rows still start at the rename
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    assert stamps() == (stored_first, stored_first)                   # the stitch day is stated only under the rule


def test_the_contract_carries_the_series_start_and_its_own_history_term_only_under_the_rule(reused, monkeypatch):
    """Review of #5858, A2 (the server's half): a device can tell a copy taken before the rule from one after."""
    from api.services import bar_contract
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 3})
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]

    def contract(sym, tf="15"):
        return bar_contract.compute(sym, tf, None, rows)
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    dry = contract("REUSED")
    dry_plain = contract("PLAIN")
    assert "series_start" not in dry and bars_series_start.history_epoch("REUSED", "15") == 0
    _on(monkeypatch)
    on = contract("REUSED")
    assert on["series_start"] == {"own": START_KEY, "from": START_KEY}
    assert bars_series_start.history_epoch("REUSED", "15") == 2 * 3 * bars_series_start.EPOCH_STEP
    assert on["history_rev"] - dry["history_rev"] == 6 * bars_series_start.EPOCH_STEP == on["history_epoch"] - dry["history_epoch"]
    # nothing else moves: a symbol outside the table (its term), and the daily series of a table symbol
    plain = contract("PLAIN")
    assert plain["series_start"] is None and plain["history_epoch"] == dry_plain["history_epoch"]
    assert bars_series_start.history_epoch("PLAIN", "15") == 0
    assert bars_series_start.history_epoch("REUSED", "D") == 0 and bars_series_start.contract_fields("REUSED", "D") == {}
    assert "series_start" not in bar_contract.compute("REUSED", "D", None, [])
    from api.services import serve_epoch
    assert bars_series_start.EPOCH_STEP * 99 < serve_epoch.STEP       # the two intraday terms can never cancel


def test_a_series_that_reaches_its_proven_start_is_whole(reused, monkeypatch):
    """Review of #5858, A5. Fewer rows than asked is all there is once the provider answered a stretch from the listing
    day on: judged partial, a deep fetch re-pulled the earlier holder's rows on every expiry of the depth marker."""
    import inspect
    listing_first = _rth(NEW[0])[0]["t"]
    # (two symbols no other rail has asked the provider about: the span proofs live for the process)
    monkeypatch.setattr(bars_series_start, "_table", lambda: {"WHOLE1": (START, START_KEY)})
    for sym in ("WHOLE1", "OUTSIDE1"):
        _put(sym, OLD)
        _put(sym, NEW)
    _on(monkeypatch)
    assert bars_fetch._whole_from_listing("WHOLE1", "15") is False              # no proof yet: fetched as any series
    bars_fetch.note_provider_span("WHOLE1", "15", listing_first + 86400, listing_first + 30 * 86400)
    assert bars_fetch._whole_from_listing("WHOLE1", "15") is False              # a stretch that starts after the listing
    bars_fetch.note_provider_span("WHOLE1", "15", START_KEY - 400 * 86400, listing_first + 30 * 86400)
    assert bars_fetch._whole_from_listing("WHOLE1", "15") is True
    bars_fetch.note_provider_span("OUTSIDE1", "15", START_KEY - 400 * 86400, listing_first + 30 * 86400)
    assert bars_fetch._whole_from_listing("OUTSIDE1", "15") is False            # outside the table
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    assert bars_fetch._whole_from_listing("WHOLE1", "15") is False              # dry: the depth judgement is as it was
    # the judgement itself reads it (a source rail: the non-dated path needs a live provider to run end to end)
    src = inspect.getsource(bars_fetch).replace("\r\n", "\n")
    assert ("is_partial = (_depth_n < bars * 0.9 and not _history_complete(ticker_up, tf, bars)\n"
            "                      and not _whole_from_listing(ticker_up, tf))") in src


def test_the_table_reads_both_spellings_and_only_intraday(monkeypatch, tmp_path):
    p = tmp_path / "t.json"
    p.write_text(json.dumps({"start": {"2016-01-04": "BRK.B REUSED", "not-a-day": "BAD"}}), encoding="utf-8")
    bars_series_start._reset_for_tests()
    monkeypatch.setattr(bars_series_start, "TABLE", p)
    _on(monkeypatch)
    try:
        assert bars_series_start.start_of("brk-b") == bars_series_start.start_of("BRK.B") == (START, START_KEY)
        assert bars_series_start.start_of("BAD") is None and bars_series_start.start_of("AAPL") is None
        assert [bars_series_start.cut_key("REUSED", tf) for tf in ("1", "5", "15", "30", "60")] == [START_KEY] * 5
        assert [bars_series_start.cut_key("REUSED", tf) for tf in ("D", "W", "M")] == [None] * 3
        monkeypatch.setattr(bars_series_start, "TABLE", tmp_path / "missing.json")
        bars_series_start._reset_for_tests()
        assert bars_series_start.start_of("REUSED") is None       # no table: nothing is cut
    finally:
        bars_series_start._reset_for_tests()


def test_the_shipped_table_names_the_measured_cases_and_leaves_the_same_company_alone():
    """Real records, 2026-12-22. Cut: MMA (dark 16 years, and the vendor's record of 2008 has no id), S, B and AI (a
    prior-holder record names Sprint, Barnes Group, Arlington Asset), META (the events name the Roundhill ETF).
    Untouched: WEN, RL and GEVO (the vendor dates a rename or a reverse split of the SAME security), RGA and SPRB (a
    short dark stretch, the same company before it), HTZ, CBL, SFD, DAL and DG (the same company back under its
    symbol after 150+ days: review of #5858), AA (a same-day handover: these sources cannot tell it from a rename),
    AAPL."""
    doc = json.loads(bars_series_start.TABLE.read_text(encoding="utf-8"))
    by_sym = {}
    for day, syms in doc["start"].items():
        _dt.date.fromisoformat(day)
        for s in syms.split():
            assert s not in by_sym, s
            by_sym[s] = day
    assert sum(doc["counts"].values()) == len(by_sym) >= 900
    assert {s: by_sym[s] for s in ("MMA", "S", "B", "AI", "META")} == {
        "MMA": "2024-03-28", "S": "2021-06-29", "B": "2025-05-09", "AI": "2020-12-08", "META": "2022-06-09"}
    for same in ("WEN", "RL", "GEVO", "RGA", "SPRB", "HTZ", "CBL", "SFD", "DAL", "DG", "AA", "AAPL", "SPY"):
        assert same not in by_sym, same
    # the symbols the lake also stitches a predecessor into are table symbols, and their series begins EARLIER
    stitched = {s: day for day, syms in doc["stitched"].items() for s in syms.split()}
    assert stitched and all(s in by_sym and day < by_sym[s] for s, day in stitched.items())
    assert stitched["META"] == "2012-05-18"


def test_the_settled_window_says_where_the_series_starts_only_while_the_rule_is_on(reused, monkeypatch):
    """The client half of #5858 reads this answer alone as "a date before the series starts" (barStore network
    `_beforeStartRows`): the empty answer carries no bar contract, so it states `series_start` itself. Dry or off, or a
    symbol outside the table: the answer has no such key (the device changes nothing)."""
    _on(monkeypatch)
    b = _body(bars_fetch._get_bars_to_response("REUSED", "15", ASK, "2010-03-02"))
    assert b["no_data"] is True and b["series_start"] == {"own": START_KEY, "from": START_KEY}
    assert min(x["t"] for x in b["earliest"]["bars"]) >= b["series_start"]["own"]
    assert "series_start" not in _body(bars_fetch._no_intraday_response("PLAIN", "15", "PLAIN", ASK, "no_intraday_history"))
    for value in (None, "0"):
        if value is None:
            monkeypatch.delenv(bars_series_start.ENV, raising=False)
        else:
            _on(monkeypatch, value)
        b = _body(bars_fetch._no_intraday_response("REUSED", "15", "REUSED", ASK, "no_intraday_history"))
        assert b["no_data"] is True and "series_start" not in b, value


def test_the_armed_server_states_the_negative_and_absence_never_means_off(reused, monkeypatch):
    """Review of #5884, item 2. The device reads a missing field as NO WORD (a dry server, the store-less yfinance
    answer): only an explicit `series_start: null` clears what it holds. ON, every intraday contract outside the table
    states that negative; a store-less answer states nothing at all; dry states nothing."""
    from api.services import bar_contract
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    for sym in ("REUSED", "PLAIN"):
        assert "series_start" not in bar_contract.compute(sym, "15", None, rows)
    _on(monkeypatch)
    plain = bar_contract.compute("PLAIN", "15", None, rows)
    assert "series_start" in plain and plain["series_start"] is None and plain["history_rev"] is not None
    assert bar_contract.compute("REUSED", "15", None, rows)["series_start"] == {"own": START_KEY, "from": START_KEY}
    storeless = bar_contract.compute("REUSED", "15", None, rows, store_backed=False)
    assert "series_start" not in storeless and storeless["history_rev"] is None
    # the settled empty answer carries a statement only (no contract to clear on): never the negative
    assert "series_start" not in _body(bars_fetch._no_intraday_response("PLAIN", "15", "PLAIN", ASK, "no_intraday_history"))


def test_the_rollback_is_a_newer_history_that_states_the_negative(reused, monkeypatch):
    """Review of #5884, item 3a: the term only ever goes up. dry (never armed) < ON (2 x version) < ROLLED BACK "0"
    (2 x version + 1) < ON under the next table version: an open page that took an armed answer takes the rolled-back
    one as newer (a lower term would be refused as an older history for the page's life) and clears the statement."""
    from api.services import bar_contract, serve_epoch
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]

    def at(value, version=1):
        monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": version})
        if value is None:
            monkeypatch.delenv(bars_series_start.ENV, raising=False)
        else:
            _on(monkeypatch, value)
        return bar_contract.compute("REUSED", "15", None, rows)
    dry, on, off, rearmed = at(None), at("1"), at("0"), at("1", version=2)
    assert dry["history_rev"] < on["history_rev"] < off["history_rev"] < rearmed["history_rev"]
    assert "series_start" not in dry
    assert on["series_start"] == {"own": START_KEY, "from": START_KEY} == rearmed["series_start"]
    assert "series_start" in off and off["series_start"] is None
    _on(monkeypatch, "0")
    assert bar_contract.compute("PLAIN", "15", None, rows)["series_start"] is None
    assert bars_series_start.history_epoch("PLAIN", "15") == 0 and bars_series_start.history_epoch("REUSED", "D") == 0
    # rolled back, the rows read as stored (nothing cut, nothing counted)
    assert bars_series_start.cut_key("REUSED", "15") is None
    assert len(_all("REUSED")) == len(OLD + NEW) * ROWS_A_DAY
    # the highest term the table may reach (version 49, rolled back) stays under serve_epoch's step
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 49})
    assert bars_series_start.history_epoch("REUSED", "15") == 99 * bars_series_start.EPOCH_STEP < serve_epoch.STEP


def test_every_word_carries_the_servers_term_and_the_term_only_goes_up(reused, monkeypatch):
    """Review of #5884, M1. A dated window is cached an hour (`public, max-age=3600`) and the settled empty answer five
    minutes: a device may take an ARMED answer after a rollback or a new table version. Every word therefore carries
    the server's term (`series_start_term`, 2 x version ON, + 1 rolled back), the statement and the negative alike, and
    the empty answer's statement too; the device keeps the highest and ignores a lower one (barStore seriesStart.js)."""
    from api.services import bar_contract
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]

    def at(value, version=1):
        monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": version})
        if value is None:
            monkeypatch.delenv(bars_series_start.ENV, raising=False)
        else:
            _on(monkeypatch, value)
        return {s: bar_contract.compute(s, "15", None, rows) for s in ("REUSED", "PLAIN")}
    dry, on, off, rearmed = at(None), at("1"), at("0"), at("1", version=2)
    assert all("series_start_term" not in c for c in dry.values()) and bars_series_start.term() is not None
    terms = [{s: c["series_start_term"] for s, c in d.items()} for d in (on, off, rearmed)]
    assert terms == [{"REUSED": 2, "PLAIN": 2}, {"REUSED": 3, "PLAIN": 3}, {"REUSED": 4, "PLAIN": 4}]
    # the term IS the history term's unit count: the two can never disagree about which answer is newer
    for d, t in ((on, 2), (off, 3), (rearmed, 4)):
        assert d["REUSED"]["history_epoch"] - dry["REUSED"]["history_epoch"] == t * bars_series_start.EPOCH_STEP
    # the settled empty answer's statement carries it too
    at("1", version=2)
    b = _body(bars_fetch._get_bars_to_response("REUSED", "15", ASK, "2010-03-02"))
    assert b["series_start"] == {"own": START_KEY, "from": START_KEY} and b["series_start_term"] == 4
    # D / W / M and dry: no word, no term
    assert bars_series_start.contract_fields("REUSED", "D") == {}
    at(None)
    assert bars_series_start.term() is None and bars_series_start.contract_fields("REUSED", "15") == {}


def test_a_rolled_back_version_is_never_armed_again(reused, monkeypatch, caplog):
    """Review of #5884, M2: the rollback rules in code. A version the table lists as rolled back serves "1" as "0" (the
    negative, the rolled-back term, nothing cut), with a log line; the next version arms."""
    from api.services import bar_contract
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]
    _on(monkeypatch, "1")
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 1, "rolled_back": [1]})
    with caplog.at_level(logging.WARNING, logger=bars_series_start.log.name):
        assert bars_series_start.mode() == "0"
        c = bar_contract.compute("REUSED", "15", None, rows)
        bars_series_start.mode()
    assert c["series_start"] is None and c["series_start_term"] == 3
    assert bars_series_start.cut_key("REUSED", "15") is None
    assert len(_all("REUSED")) == len(OLD + NEW) * ROWS_A_DAY             # nothing cut
    said = [r for r in caplog.records if "rolled back" in r.getMessage()]
    assert len(said) == 1 and "version 1" in said[0].getMessage()          # said, and once per LOG_EVERY_S
    # an unreadable entry is ignored; the next version arms
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 2, "rolled_back": [1, "x", None]})
    assert bars_series_start.mode() == "1" and bars_series_start.rolled_back_versions() == frozenset({1})
    c = bar_contract.compute("REUSED", "15", None, rows)
    assert c["series_start"] == {"own": START_KEY, "from": START_KEY} and c["series_start_term"] == 4
    # "0" and dry are as they were
    for value, want in (("0", "0"), (None, "dry")):
        if value is None:
            monkeypatch.delenv(bars_series_start.ENV, raising=False)
        else:
            _on(monkeypatch, value)
        assert bars_series_start.mode() == want


def test_the_real_tables_version_stays_where_the_history_term_can_carry_it():
    """Review of #5884, M2. The rails above monkeypatch the version; this one reads the SHIPPED table: its version, and
    every version it lists as rolled back, is 1..MAX_VERSION (49: 2 x 49 + 1 = 99 units stay under serve_epoch's STEP),
    and the version is never below a rolled-back one (review of #5949, H1: the documented order ships the
    `rolled-back` record AT the live version, then `--next-version`; the live version may be listed meanwhile)."""
    from api.services import serve_epoch
    bars_series_start._reset_for_tests()
    doc = json.loads(bars_series_start.TABLE.read_text(encoding="utf-8"))
    assert isinstance(doc["version"], int) and 1 <= doc["version"] <= bars_series_start.MAX_VERSION
    assert isinstance(doc.get("rolled_back"), list)
    assert all(isinstance(v, int) and 1 <= v <= bars_series_start.MAX_VERSION for v in doc["rolled_back"])
    assert doc["version"] >= max(doc["rolled_back"], default=0), "a version below a rolled-back one re-arms an old term"
    assert bars_series_start._version() == doc["version"]
    assert (2 * bars_series_start.MAX_VERSION + 1) * bars_series_start.EPOCH_STEP < serve_epoch.STEP
    assert (2 * (bars_series_start.MAX_VERSION + 1)) * bars_series_start.EPOCH_STEP >= serve_epoch.STEP   # (the bound is tight)


def _served(monkeypatch, value, version, rolled=()):
    """(effective mode, term, the REUSED contract's word) at switch `value` (None: unset) and table `version`."""
    from api.services import bar_contract
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": version, "rolled_back": list(rolled)})
    if value is None:
        monkeypatch.delenv(bars_series_start.ENV, raising=False)
    else:
        _on(monkeypatch, value)
    rows = [{"t": b["t"], "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for b in _rth(NEW[-1])]
    c = bar_contract.compute("REUSED", "15", None, rows)
    assert bars_series_start.history_epoch("REUSED", "15") == (bars_series_start.term() or 0) * bars_series_start.EPOCH_STEP
    return bars_series_start.mode(), bars_series_start.term(), c.get("series_start", "absent")


def test_the_documented_rollback_then_rearm_order_arms_again(reused, monkeypatch, hw):
    """Review of #5949, H1. (1) "0"; (2) ship the `rolled-back` record; (3) "1" (still served as "0": listed);
    (4) ship `table --next-version`. Every step serves a term no lower than the one before, and step 4 arms."""
    steps = [("1", 2, ()), ("0", 2, ()), ("0", 2, (2,)), ("1", 2, (2,)), ("1", 3, (2,))]
    got = [_served(monkeypatch, *s) for s in steps]
    assert [g[1] for g in got] == [4, 5, 5, 5, 6]
    assert [g[0] for g in got] == ["1", "0", "0", "0", "1"]
    assert got[-1][2] == {"own": START_KEY, "from": START_KEY} and got[1][2] is None
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 6


def test_a_wrong_order_is_served_rolled_back_never_below_what_devices_hold(reused, monkeypatch, hw, caplog):
    """Review of #5949, H1 / M2: a bumped version shipped while "0" (2(v+1)+1 above the re-armed 2(v+1)), an env-only
    "0" flipped back to "1", "dry" after arming. Each would serve a term BELOW one already served (devices would ignore
    every word and refuse every intraday answer as an older history): each is served as "0" at the next odd term at
    or above the high-water, with an ERROR line; nothing is cut. The high-water outlives the process (the volume)."""
    with caplog.at_level(logging.ERROR, logger=bars_series_start.log.name):
        assert _served(monkeypatch, "1", 2)[:2] == ("1", 4)
        assert _served(monkeypatch, "0", 2)[:2] == ("0", 5)
        assert _served(monkeypatch, "0", 3)[:2] == ("0", 7)          # the bump shipped while "0"
        assert _served(monkeypatch, "1", 3) == ("0", 7, None)          # 6 < 7: rolled back, not a lower term
    said = [r for r in caplog.records if "below" in r.getMessage()]
    assert len(said) == 1 and "2v > 7" in said[0].getMessage()
    assert bars_series_start.cut_key("REUSED", "15") is None and len(_all("REUSED")) == len(OLD + NEW) * ROWS_A_DAY
    # a new process (the same volume) still holds it; the next version arms
    bars_series_start._reset_for_tests()
    assert _served(monkeypatch, "1", 3)[:2] == ("0", 7)
    assert _served(monkeypatch, "1", 4) == ("1", 8, {"own": START_KEY, "from": START_KEY})
    # an env-only "0" flipped back to "1" at the same version; "dry" after arming (an even high-water: one more)
    assert _served(monkeypatch, "0", 4)[:2] == ("0", 9)
    assert _served(monkeypatch, "1", 4) == ("0", 9, None)
    assert _served(monkeypatch, "1", 5)[:2] == ("1", 10)
    assert _served(monkeypatch, None, 5) == ("0", 11, None)
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 11


def test_a_never_armed_server_writes_no_high_water_and_changes_nothing(reused, monkeypatch, hw):
    assert _served(monkeypatch, None, 2) == ("dry", None, "absent")
    assert not hw.exists() and bars_series_start.high_water() == 0


# ---- review of #5949, round 2 ------------------------------------------------------------------------------------


def test_a_present_but_unreadable_high_water_fails_closed_and_is_repaired(reused, monkeypatch, hw, caplog):
    """F1 / F7: a torn write, a foreign file, a term out of range: never read as 0 (that served below what devices
    hold). Served as "0" at 2 x version + 1 with an ERROR line, the file rewritten, and the next version arms."""
    for bad in ('{"term": 5', '{"term": true}', '{"term": 500}', "[]", '{"term": -3}'):
        hw.write_text(bad, encoding="utf-8")
        bars_series_start._reset_for_tests()
        with caplog.at_level(logging.ERROR, logger=bars_series_start.log.name):
            caplog.clear()
            assert _served(monkeypatch, None, 2) == ("0", 5, None), bad          # dry: no term of its own, still closed
        assert any("present but unreadable: FAIL CLOSED" in r.getMessage() for r in caplog.records), bad
        assert _served(monkeypatch, "1", 2) == ("0", 5, None), bad
        assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 5, bad       # repaired
        assert _served(monkeypatch, "1", 3)[:2] == ("1", 6), bad
    # a missing file is no high-water (never armed), not a corrupt one
    hw.unlink()
    bars_series_start._reset_for_tests()
    assert _served(monkeypatch, None, 2) == ("dry", None, "absent") and not hw.exists()


def test_the_high_water_is_written_under_an_os_lock_from_a_tmp_file_of_its_own(monkeypatch, hw):
    """F1: bars-api runs 14 processes and web 4; their first writes after a deploy race. Each writes its own tmp file
    (pid and thread in the name), fsync'd, under an OS lock across processes (fcntl on the pod)."""
    import os as _os
    import threading as _th
    moved = []
    real_replace = _os.replace
    monkeypatch.setattr(_os, "replace", lambda a, b: (moved.append(str(a)), real_replace(a, b))[1])
    locked = []
    try:
        import fcntl
        real_flock = fcntl.flock
        monkeypatch.setattr(fcntl, "flock", lambda fd, op: (locked.append(op), real_flock(fd, op))[1])
    except ImportError:
        fcntl = None
    synced = []
    real_fsync = _os.fsync
    monkeypatch.setattr(_os, "fsync", lambda fd: (synced.append(fd), real_fsync(fd))[1])
    bars_series_start._raise_hw(4)
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 4
    assert any(m.endswith(f".{_os.getpid()}.{_th.get_ident()}.tmp") for m in moved), moved
    assert len(synced) >= (2 if hasattr(_os, "fork") else 1), "the file and (on the pod) its folder are fsync'd"
    if fcntl is not None:
        assert fcntl.LOCK_EX in locked and fcntl.LOCK_UN in locked


def _race(path, terms):
    import os as _os
    _os.environ[bars_series_start.HW_ENV] = path
    bars_series_start._reset_for_tests()
    for t in terms:
        bars_series_start._raise_hw(t)


@pytest.mark.skipif(not hasattr(__import__("os"), "fork"), reason="the pod is Linux: fork + fcntl")
def test_processes_racing_on_the_first_write_leave_one_readable_highest_term(hw):
    import multiprocessing as mp
    ctx = mp.get_context("fork")
    procs = [ctx.Process(target=_race, args=(str(hw), list(range(1 + i % 2, 98, 2)))) for i in range(8)]
    for p in procs:
        p.start()
    for p in procs:
        p.join(60)
    assert all(p.exitcode == 0 for p in procs)
    assert bars_series_start._read_hw(hw) == 97


def test_a_floor_no_volume_can_lose(reused, monkeypatch, hw):
    """F2: 2r + 1 for every version the table lists as rolled back (git's record), and the recovery knob, are never
    served below, whatever the volume holds (here: nothing, a lost volume)."""
    assert _served(monkeypatch, "0", 2, rolled=(3,))[:2] == ("0", 7)
    hw.unlink(missing_ok=True)
    bars_series_start._reset_for_tests()
    monkeypatch.setenv(bars_series_start.HW_MIN_ENV, "7")
    assert _served(monkeypatch, "1", 3) == ("0", 7, None)                # 6 below the knob's 7: rolled back at 7
    assert _served(monkeypatch, "1", 5) == ("1", 10, {"own": START_KEY, "from": START_KEY})
    monkeypatch.setenv(bars_series_start.HW_MIN_ENV, "100000")          # (held at 2 x version + 1: review of #6020, R4)
    assert bars_series_start.floor() == 11


def test_every_service_reports_its_mode_term_and_high_water(reused, monkeypatch, hw):
    """F3: bars-api, worker and web must agree (a device keeps one term for all of them): each one's health answer
    carries `status()`, and a high-water off a mounted volume is said."""
    st = bars_series_start.status()
    assert st["mode"] == "dry" and st["term"] is None and st["high_water"] == 0 and not hw.exists()
    _served(monkeypatch, "1", 2)
    st = bars_series_start.status()
    assert {k: st[k] for k in ("switch", "mode", "term", "high_water", "version")} == \
        {"switch": "1", "mode": "1", "term": 4, "high_water": 4, "version": 2}
    assert st["hw_path"] == str(hw) and isinstance(st["hw_on_volume"], bool)
    import os as _os
    assert st["hw_state"] == "ok" and st["pid"] == _os.getpid()          # (r3: each answer is ONE process's view)
    assert st["hw_file"] == 4                                            # (#6020 R3: the FILE's own term)
    monkeypatch.setattr(bars_series_start.os.path, "ismount", lambda d: str(d) == str(hw.parent.resolve()))
    assert bars_series_start._on_volume(hw) is True
    monkeypatch.setattr(bars_series_start.os.path, "ismount", lambda d: False)
    assert bars_series_start._on_volume(hw) is False
    from pathlib import Path as _P
    from tests.test_desktop_contract import health_response_keys
    root = _P(__file__).resolve().parents[1]
    assert "series_start" in health_response_keys((root / "api" / "main.py").read_text(encoding="utf-8"))
    for f in ("api/bars_api_main.py", "api/worker_main.py"):
        assert '"series_start": _series_start_status()' in (root / f).read_text(encoding="utf-8"), f


def test_a_high_water_off_a_volume_is_said(reused, monkeypatch, hw, caplog):
    monkeypatch.setattr(bars_series_start.os.path, "ismount", lambda d: False)
    with caplog.at_level(logging.ERROR, logger=bars_series_start.log.name):
        _served(monkeypatch, "1", 2)
    assert any("NOT on a mounted volume" in r.getMessage() for r in caplog.records)


def test_a_symbol_that_leaves_the_table_keeps_its_history_term(reused, monkeypatch):
    """F4: a symbol the table retired keeps term x STEP (it never falls to 0: open pages would refuse its answers as
    an older history); its contract states the negative; a symbol never listed stays at 0."""
    monkeypatch.setattr(bars_series_start, "_table", lambda: {})
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 3, "retired": "REUSED"})
    _on(monkeypatch, "1")
    assert bars_series_start.history_epoch("REUSED", "15") == 6 * bars_series_start.EPOCH_STEP
    assert bars_series_start.history_epoch("reused", "5") == 6 * bars_series_start.EPOCH_STEP
    assert bars_series_start.history_epoch("REUSED", "D") == 0 and bars_series_start.history_epoch("PLAIN", "15") == 0
    assert bars_series_start.contract_fields("REUSED", "15") == {"series_start": None, "series_start_term": 6}


# ---- review of #5949, round 3 ------------------------------------------------------------------------------------


@pytest.fixture
def clock(monkeypatch):
    """The module's clock, stepped by hand (re-reads every HW_REREAD_S, retries every HW_RETRY_S)."""
    import time as _time
    from types import SimpleNamespace
    now = [1000.0]
    monkeypatch.setattr(bars_series_start, "time",
                        SimpleNamespace(monotonic=lambda: now[0], sleep=lambda s: None, time=_time.time))
    return now


@pytest.fixture
def flaky(monkeypatch, hw):
    """`fails["n"]` reads of the high-water file raise `fails["err"]` (EIO by default), then reads work again."""
    import errno
    real = bars_series_start.Path.read_text
    fails = {"n": 0, "err": OSError(errno.EIO, "EIO")}

    def read_text(self, *a, **k):
        if str(self) == str(hw) and fails["n"] > 0:
            fails["n"] -= 1
            raise fails["err"]
        return real(self, *a, **k)
    monkeypatch.setattr(bars_series_start.Path, "read_text", read_text)
    return fails


ARMED_WORD = {"own": START_KEY, "from": START_KEY}


def test_every_process_re_reads_the_high_water_and_converges_upward(reused, monkeypatch, hw, clock):
    """N1: a process read the file once and never again, so one process's term could differ from its siblings' for
    good. Now each re-reads it every HW_REREAD_S and keeps the highest term it knew."""
    assert _served(monkeypatch, "1", 2) == ("1", 4, ARMED_WORD)
    hw.write_text('{"term": 5}', encoding="utf-8")                     # a sibling process rolled back
    clock[0] += bars_series_start.HW_REREAD_S / 2
    assert _served(monkeypatch, "1", 2)[:2] == ("1", 4)                # (a minute at most)
    clock[0] += bars_series_start.HW_REREAD_S
    assert _served(monkeypatch, "1", 2) == ("0", 5, None)              # converged upward
    hw.unlink()                                                         # a file lost under a running process
    clock[0] += bars_series_start.HW_REREAD_S
    assert _served(monkeypatch, "1", 2)[:2] == ("0", 5)                # never forgets a term it knew


def test_an_os_error_reading_the_high_water_retries_and_never_rolls_back(reused, monkeypatch, hw, clock, flaky, caplog):
    """N1: one EIO at one process's first read failed it CLOSED: that process alone served 2v+1 and rewrote the file,
    a rollback nobody asked for. An OS error is not a corrupt file: the process keeps the term it knows, never writes
    over a file it cannot read, and tries again after HW_RETRY_S."""
    hw.write_text('{"term": 5}', encoding="utf-8")
    flaky["n"] = 10 ** 6
    with caplog.at_level(logging.ERROR, logger=bars_series_start.log.name):
        assert _served(monkeypatch, "1", 2) == ("1", 4, ARMED_WORD)    # no rollback served
    assert any("cannot be read" in r.getMessage() for r in caplog.records)
    assert bars_series_start.status()["hw_state"] == "unread"
    flaky["n"] = 0
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 5      # never written over (and never lowered)
    clock[0] += bars_series_start.HW_RETRY_S
    assert _served(monkeypatch, "1", 2) == ("0", 5, None)              # read again: the file's term stands
    assert bars_series_start.status()["hw_state"] == "ok"


def test_a_single_failed_read_is_retried_at_once(reused, monkeypatch, hw, clock, flaky):
    hw.write_text('{"term": 5}', encoding="utf-8")
    flaky["n"] = bars_series_start.HW_READ_TRIES - 1
    assert _served(monkeypatch, "1", 2) == ("0", 5, None)


def test_a_permission_error_never_fails_closed_while_the_switch_is_unset(reused, monkeypatch, hw, clock, flaky):
    """N4: EACCES (or ENOTDIR) on the path counted as a present but unreadable file: dry served "0" at 2v+1 and every
    table symbol's history_rev rose. Unset stays unset."""
    import errno
    hw.write_text('{"term": 4}', encoding="utf-8")
    flaky["n"], flaky["err"] = 10 ** 6, PermissionError(errno.EACCES, "EACCES")
    assert _served(monkeypatch, None, 2) == ("dry", None, "absent")
    flaky["n"] = 0
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 4


def test_a_term_served_from_the_floor_is_kept_on_the_volume(reused, monkeypatch, hw):
    """N2: a term served from BARS_SERIES_START_HW_MIN was never written: removing the knob before the next version
    served LOWER than devices held. It is written; the knob can go once every service shows it."""
    monkeypatch.setenv(bars_series_start.HW_MIN_ENV, "7")
    assert _served(monkeypatch, "1", 3) == ("0", 7, None)
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 7
    monkeypatch.delenv(bars_series_start.HW_MIN_ENV)
    bars_series_start._reset_for_tests()                                # (a restart without the knob)
    assert _served(monkeypatch, "1", 3) == ("0", 7, None)


@pytest.mark.skipif(not hasattr(__import__("os"), "fork"), reason="the pod is Linux: fcntl")
def test_a_failed_lock_closes_its_file(monkeypatch, hw):
    """N5: ENOLCK from flock left the lock file's handle open (once per process)."""
    import errno
    import fcntl

    def no_locks(fd, op):
        raise OSError(errno.ENOLCK, "ENOLCK")
    monkeypatch.setattr(fcntl, "flock", no_locks)
    lk = bars_series_start._FileLock(hw)
    with pytest.raises(OSError):
        lk.__enter__()
    assert lk.f is not None and lk.f.closed


def test_a_retired_dotted_symbol_keeps_its_term_under_the_apps_spelling(reused, monkeypatch):
    """N3: `_by_symbol` answers BRK.B as BRK-B too; `retired` does the same."""
    monkeypatch.setattr(bars_series_start, "_table", lambda: {})
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"version": 3, "retired": "BRK.B"})
    _on(monkeypatch, "1")
    for spelling in ("BRK.B", "BRK-B", "brk-b"):
        assert bars_series_start.history_epoch(spelling, "15") == 6 * bars_series_start.EPOCH_STEP, spelling


# ---- review of #6020 ---------------------------------------------------------------------------------------------


def test_a_file_left_behind_is_written_again_once_it_can_be(reused, monkeypatch, hw, clock, flaky):
    """R3: a read that failed at arming (or a write that failed) left the file below the term this process served,
    and nothing wrote it again. At the next re-read the process writes what it knows; health shows the file's own term
    (`hw_file`) beside the process's (`high_water`)."""
    flaky["n"] = 10 ** 6
    assert _served(monkeypatch, "1", 2) == ("1", 4, ARMED_WORD)
    assert not hw.exists()                                               # (never written while it cannot be read)
    st = bars_series_start.status()
    assert st["high_water"] == 4 and st["hw_file"] is None
    flaky["n"] = 0
    clock[0] += bars_series_start.HW_RETRY_S
    assert _served(monkeypatch, "1", 2) == ("1", 4, ARMED_WORD)
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 4
    assert bars_series_start.status()["hw_file"] == 4


def test_the_recovery_knob_is_held_at_what_this_table_can_have_served(reused, monkeypatch, hw, caplog):
    """R4: since N2 the knob's term is written to the volume for good, so a typo (49 for 9) would end arming. No
    device can hold more than 2 x version + 1: the knob is held there, with an ERROR line."""
    monkeypatch.setenv(bars_series_start.HW_MIN_ENV, "49")
    with caplog.at_level(logging.ERROR, logger=bars_series_start.log.name):
        assert _served(monkeypatch, "1", 2) == ("0", 5, None)
    assert any("never type it from memory" in r.getMessage() for r in caplog.records)
    assert json.loads(hw.read_text(encoding="utf-8"))["term"] == 5
    assert _served(monkeypatch, "1", 3) == ("0", 7, None)                # (held at 2v+1 while the knob stays set)
    monkeypatch.delenv(bars_series_start.HW_MIN_ENV)
    assert _served(monkeypatch, "1", 4)[:2] == ("1", 8)                   # knob removed: the next version arms
