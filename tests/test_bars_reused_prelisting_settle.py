"""A go-to-date window before a REUSED symbol's current company settles at once (2026-12-26, bars_symbol_since).

The cloud A/A rig's date windows on APP (AppLovin, listed 2021-04-15; American Apparel's symbol to 2015-10-05) at
2020-08-01 and RKT (Rocket, 2020-08-05; Rock-Tenn's to 2015-07-01) at 2017-04-17 answered the warming 503 for 20 s and
more and failed on every visit (C:/uct-runs/builders/rig-503-1226.md): the vendor holds the EARLIER company's bars, so
the run-start probe said "has" and the window took the slow gap path. CRWD / PLTR / KDP (no earlier holder) settled
at once with 0 rows. Now a reused symbol whose earlier holder was gone EARLIER_HOLDER_GAP_DAYS before the current
company gets that same answer, and never the earlier holder's bars. META (stitched to FB, its earlier holder 132 days
before it), a symbol whose current company's first day is unknown, and a date on or after it keep today's path.
The REAL shipped tables (APP, RKT, META); a synthetic store and a fake vendor; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as bars_router
from api.services import bars_fetch, bars_series_start, bars_sqlite, bars_symbol_since
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse
from tests.test_bars_to_window_short import ASK, _body, store  # noqa: F401

ET = ZoneInfo("America/New_York")
INTRADAY = ("1", "5", "15", "30", "60")


def _key(y, m, d, hh=0, mm=0):
    return int(_dt.datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


APP_START, RKT_START = _key(2021, 4, 15), _key(2020, 8, 5)
APP_GONE = _key(2015, 10, 5, 15, 59)            # American Apparel's last bar under APP (prior_holders.json asof)
RKT_GONE = _key(2015, 7, 1, 15, 59)             # Rock-Tenn's under RKT
META_GONE = _key(2022, 1, 28, 15, 59)           # Roundhill's under META (bars_identity), 132 days before 2022-06-09


def _rows(day_key, n=26, step=900):
    return [{"t": day_key + 9 * 3600 + 1800 + k * step, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1}
            for k in range(n)]


@pytest.fixture
def since(store, monkeypatch):
    """The real tables; the slow path recorded (the warming 503 it answers first); the vendor faked per test."""
    bars_symbol_since._reset_for_tests()
    bars_series_start._reset_for_tests()
    monkeypatch.delenv(bars_series_start.ENV, raising=False)          # the rule as production runs it: dry
    slow = []

    def slow_path(ticker, tf, bars, to, warm=False):
        slow.append((ticker, tf, to))
        return bars_fetch._replay_warming_response(ticker.upper(), tf)
    monkeypatch.setattr(bars_router, "_get_bars_to_response", slow_path)
    yield slow
    bars_symbol_since._reset_for_tests()
    bars_series_start._reset_for_tests()


def _vendor(monkeypatch, last_by_sym):
    """The vendor's newest bar before the asked key, per symbol: a unix second, None (nothing: the affirmative empty)."""
    probes = []

    def probe(sym, tf, key):
        probes.append((sym, tf, key))
        last = last_by_sym[sym]
        return (False, None) if last is None else (True, last)
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", probe)
    return probes


def _settled_empty(r):
    b = _body(r)
    assert r.status_code == 200, (r.status_code, b)
    assert b["no_data"] is True and b["reason"] == "no_intraday_history" and b["bars"] == [], b
    return b


def test_the_shipped_tables_hold_the_measured_symbols():
    bars_series_start._reset_for_tests()
    assert bars_series_start.start_of("APP")[0] == "2021-04-15"
    assert bars_series_start.start_of("RKT")[0] == "2020-08-05"
    assert bars_symbol_since.reused_start("APP") == ("2021-04-15", APP_START)
    assert bars_symbol_since.reused_start("RKT") == ("2020-08-05", RKT_START)
    assert bars_symbol_since.reused_start("META") is None              # stitched (FB) and a curated identity window
    assert bars_symbol_since.EARLIER_HOLDER_GAP_DAYS == 150


@pytest.mark.parametrize("sym,to,gone,start", [("APP", "2020-08-01", APP_GONE, APP_START),
                                              ("RKT", "2017-04-17", RKT_GONE, RKT_START)])
@pytest.mark.parametrize("tf", INTRADAY)
def test_a_window_before_a_reused_symbols_current_company_settles_at_once_with_0_rows(since, monkeypatch, sym, to,
                                                                                       gone, start, tf):
    probes = _vendor(monkeypatch, {sym: gone})
    r = bars_router.serve_bars_http(sym, tf, ASK, to=to)
    _settled_empty(r)
    assert since == [], "the slow path (its 20 s of warming 503s) was taken"
    assert probes == [(sym, tf, start - 1)]                     # asked once, before the CURRENT company's first day
    r2 = bars_router.serve_bars_http(sym, tf, ASK, to="2012-03-01")   # (inside the earlier holder's own years too)
    _settled_empty(r2)
    assert len(probes) == 1 and since == []


def test_the_earlier_holders_rows_are_never_sent(since, monkeypatch):
    """American Apparel's stored 1m rows are neither the window nor `earliest`: those start at AppLovin's first day."""
    _vendor(monkeypatch, {"APP": APP_GONE})
    bars_sqlite.put_bars("APP", "1", _rows(_key(2015, 10, 5), step=60))         # the earlier holder's, as stored
    bars_sqlite.put_bars("APP", "1", _rows(_key(2021, 4, 15), step=60))         # AppLovin's own
    b = _settled_empty(bars_router.serve_bars_http("APP", "1", ASK, to="2020-08-01"))
    assert since == []
    early = (b.get("earliest") or {}).get("bars") or []
    assert early and min(x["t"] for x in early) >= APP_START, early[:1]


def test_meta_keeps_its_current_answer(since, monkeypatch):
    """META: stitched to FB's 2012 bars and its earlier holder (Roundhill) 132 days before 2022-06-09: the slow path."""
    probes = _vendor(monkeypatch, {"META": META_GONE})
    r = bars_router.serve_bars_http("META", "15", ASK, to="2021-09-01")
    assert r.status_code == 503 and _body(r)["error"] == "warming"
    assert [s[0] for s in since] == ["META"]
    assert probes == [("META", "15", _key(2022, 6, 9) - 1)]       # (today's run-start probe, its "has" unchanged)


def _reused(monkeypatch, sym, start_day, stitched=False):
    start = (start_day, _key(*(int(x) for x in start_day.split("-"))))
    table = dict(bars_series_start._table())
    table[sym] = start
    monkeypatch.setattr(bars_series_start, "_table", lambda: table)
    if stitched:
        st = dict(bars_series_start._stitched())
        st[sym] = ("2012-05-18", _key(2012, 5, 18))
        monkeypatch.setattr(bars_series_start, "_stitched", lambda: st)
    return start[1]


def test_a_gap_shorter_than_150_days_keeps_the_slow_path(since, monkeypatch):
    """META's shape without its stitch: an earlier holder 132 days before the current company is a handoff."""
    start = _reused(monkeypatch, "HANDOFF", "2022-06-09")
    probes = _vendor(monkeypatch, {"HANDOFF": META_GONE})
    r = bars_router.serve_bars_http("HANDOFF", "15", ASK, to="2021-09-01")
    assert r.status_code == 503 and len(since) == 1 and probes == [("HANDOFF", "15", start - 1)]


def test_a_stitched_symbol_keeps_the_slow_path_whatever_the_gap(since, monkeypatch):
    _reused(monkeypatch, "STITCHD", "2022-06-09", stitched=True)
    _vendor(monkeypatch, {"STITCHD": APP_GONE})
    r = bars_router.serve_bars_http("STITCHD", "15", ASK, to="2021-09-01")
    assert r.status_code == 503 and len(since) == 1


def test_an_unknown_current_company_start_is_unchanged(since, monkeypatch):
    """A symbol the since table knows but the series-start table does not: the vendor's "has" is the slow path, as
    before, however old its newest bar."""
    monkeypatch.setattr(bars_symbol_since, "_table", lambda: {"RENAMD": "2021-04-15"})
    probes = _vendor(monkeypatch, {"RENAMD": APP_GONE})
    r = bars_router.serve_bars_http("RENAMD", "15", ASK, to="2020-08-01")
    assert r.status_code == 503 and len(since) == 1 and len(probes) == 1
    bars_router.serve_bars_http("NOTABLE", "15", ASK, to="2020-08-01")       # in neither table: never probed
    assert len(since) == 2 and len(probes) == 1


@pytest.mark.parametrize("sym,to", [("APP", "2021-04-15"), ("APP", "2021-06-01"), ("RKT", "2020-09-01")])
def test_a_date_on_or_after_the_current_companys_first_day_is_unchanged(since, monkeypatch, sym, to):
    probes = _vendor(monkeypatch, {"APP": APP_GONE, "RKT": RKT_GONE})
    r = bars_router.serve_bars_http(sym, "60", ASK, to=to)
    assert r.status_code == 503 and since == [(sym, "60", to)] and probes == []


def test_a_stored_row_newer_than_the_vendors_proves_nothing(since, monkeypatch):
    _vendor(monkeypatch, {"RKT": RKT_GONE})
    bars_sqlite.put_bars("RKT", "60", _rows(_key(2017, 1, 3), n=7, step=3600))   # newer than the vendor's newest
    r = bars_router.serve_bars_http("RKT", "60", ASK, to="2017-04-17")
    assert r.status_code == 503 and len(since) == 1


# ── D / W / M: the store's own rows are the evidence (no vendor read) ──────────────────────────────────────────────

def _day_rows(days):
    return [{"t": d.isoformat(), "o": 20.0, "h": 21.0, "l": 19.0, "c": 20.0, "v": 1} for d in days]


def _weekdays(lo, hi):
    out, d = [], lo
    while d <= hi:
        if d.weekday() < 5:
            out.append(d)
        d += _dt.timedelta(days=1)
    return out


def _fridays(lo, hi):
    return [d for d in _weekdays(lo, hi) if d.weekday() == 4]


def _firsts(lo, hi):
    out, (y, m) = [], (lo.year, lo.month)
    while _dt.date(y, m, 1) <= hi:
        out.append(_dt.date(y, m, 1))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


DATE_SERIES = {
    "D": lambda lo, hi: _weekdays(lo, hi),
    "W": lambda lo, hi: _fridays(lo, hi),
    "M": lambda lo, hi: _firsts(lo, hi),
}


@pytest.fixture
def dated(store, monkeypatch):
    bars_symbol_since._reset_for_tests()
    bars_series_start._reset_for_tests()
    monkeypatch.delenv(bars_series_start.ENV, raising=False)
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before",
                        lambda *a, **k: pytest.fail("a D / W / M window asked the intraday vendor"))
    for sym in ("RKT", "OLDCO"):      # OLDCO: the same rows, in no table
        for tf, days in DATE_SERIES.items():
            old = days(_dt.date(2014, 1, 2), _dt.date(2015, 7, 1))                 # Rock-Tenn's, as stored
            new = days(_dt.date(2020, 8, 5), _dt.date(2020, 12, 31))               # Rocket's
            if tf == "M":
                new = [_dt.date(2020, 8, 1)] + new                                  # (its first month, keyed the 1st)
            bars_sqlite.put_bars(sym, tf, _day_rows(old + new), date_tf=True)
    yield
    bars_series_start._reset_for_tests()


@pytest.mark.parametrize("tf", ("D", "W", "M"))
def test_a_dated_d_w_m_window_before_a_reused_symbols_company_settles_at_once_with_0_rows(dated, tf):
    r = bars_fetch._get_bars_to_response("RKT", tf, 500, "2017-04-17")
    b = _body(r)
    assert r.status_code == 200 and b["no_data"] is True and b["bars"] == [], (r.status_code, b.get("bars", [])[:2])


@pytest.mark.parametrize("tf", ("D", "W", "M"))
def test_a_dated_d_w_m_window_after_the_company_or_of_an_unknown_start_is_unchanged(dated, tf):
    after = _body(bars_fetch._get_bars_to_response("RKT", tf, 500, "2020-12-31"))
    assert after["bars"] and not after.get("no_data")
    unknown = _body(bars_fetch._get_bars_to_response("OLDCO", tf, 500, "2017-04-17"))
    assert unknown["bars"] and not unknown.get("no_data")           # (as before: the rule names no such symbol)


def test_a_short_daily_gap_is_unchanged(dated, monkeypatch):
    _reused(monkeypatch, "HANDOFF", "2015-10-01")                    # 92 days after its earlier holder's last day
    bars_sqlite.put_bars("HANDOFF", "D", _day_rows(_weekdays(_dt.date(2015, 1, 2), _dt.date(2015, 7, 1))),
                         date_tf=True)
    b = _body(bars_fetch._get_bars_to_response("HANDOFF", "D", 500, "2015-08-03"))
    assert b["bars"] and not b.get("no_data")


# ── Round 2 (review of #6524): the fail-safe paths, the probe's real parse, the rule's own switch ─────────────────────

def test_a_probe_that_raises_keeps_the_slow_path(since, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("vendor probe status ERROR")
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", boom)
    r = bars_router.serve_bars_http("APP", "1", ASK, to="2020-08-01")
    assert r.status_code == 503 and not _body(r).get("no_data") and len(since) == 1
    r = bars_router.serve_bars_http("APP", "1", ASK, to="2020-08-01")          # the fault verdict stands: still slow
    assert r.status_code == 503 and len(since) == 2


def test_a_has_whose_bar_time_cannot_be_read_is_not_gone(since, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", lambda *a, **k: (True, None))
    r = bars_router.serve_bars_http("APP", "1", ASK, to="2020-08-01")
    assert r.status_code == 503 and len(since) == 1
    assert bars_symbol_since._gone_before(None, APP_START) is False
    assert bars_symbol_since._gone_before(0, APP_START) is False


def test_a_symbol_with_only_an_identity_window_keeps_the_slow_path(since, monkeypatch):
    """ADPT: in the series-start table, NOT stitched, with a bars_identity window (the real tables)."""
    bars_series_start._reset_for_tests()
    hit = bars_series_start.start_of("ADPT")
    assert hit and "ADPT" not in bars_series_start._stitched()
    from api.services import bars_identity
    assert bars_identity.windows_for("ADPT")
    assert bars_symbol_since.reused_start("ADPT") is None
    monkeypatch.setattr(bars_fetch, "_vendor_intraday_before", lambda *a, **k: (True, hit[1] - 5 * 365 * 86400))
    cutoff = _dt.datetime.fromtimestamp(hit[1] - 2 * 365 * 86400, ET).date().isoformat()
    r = bars_router.serve_bars_http("ADPT", "15", ASK, to=cutoff)
    assert r.status_code == 503 and len(since) == 1


def test_a_store_row_between_the_cutoff_and_the_start_newer_than_the_vendors_proves_nothing(since, monkeypatch):
    _vendor(monkeypatch, {"RKT": RKT_GONE})
    bars_sqlite.put_bars("RKT", "60", _rows(_key(2019, 1, 2), n=7, step=3600))   # after the cutoff, before the start
    r = bars_router.serve_bars_http("RKT", "60", ASK, to="2017-04-17")
    assert r.status_code == 503 and len(since) == 1


class _Client:
    def __init__(self, answers):
        self.answers, self._api_key = list(answers), "k"

    def _get(self, url):
        return self.answers.pop(0)


@pytest.mark.parametrize("answers,want", [
    ([{"status": "OK", "results": [{"t": 1444075140000}]}], (True, 1444075140)),          # the vendor's ms -> s
    ([{"status": "DELAYED", "results": [{"t": 1000 * APP_GONE}]}], (True, APP_GONE)),
    ([{"status": "OK", "results": [{"t": 1000 * (APP_GONE - 86400)}, {"t": 1000 * APP_GONE}]}], (True, APP_GONE)),
    ([{"status": "OK", "results": [{"t": 1000 * APP_GONE}, {"t": 1000 * (APP_GONE - 86400)}]}], (True, APP_GONE)),
    ([{"status": "OK", "results": [{"o": 1.0}]}], (True, None)),                         # a bar with no time
    ([{"status": "OK", "results": [{"t": "x"}]}], (True, None)),
    ([{"status": "OK", "results": []}, {"status": "OK", "resultsCount": 0, "results": []}], (False, None)),
])
def test_the_probe_reads_the_newest_bars_time_from_the_vendors_own_payload(monkeypatch, answers, want):
    from api.services import massive
    monkeypatch.setattr(massive, "_get_client", lambda: _Client(answers))
    assert bars_fetch._vendor_intraday_before("APP", "1", APP_START - 1) == want
    from api.services import massive as _m                          # (its yes / no is the first element, unchanged)
    monkeypatch.setattr(_m, "_get_client", lambda: _Client(answers))
    assert bars_fetch._vendor_has_intraday_before("APP", "1", APP_START - 1) is want[0]


@pytest.mark.parametrize("sym,tf,to,last,settles", [
    ("APP", "1", "2020-08-01", APP_GONE, True),                 # American Apparel, 2,019 days before AppLovin
    ("RKT", "60", "2017-04-17", RKT_START - 132 * 86400, False),  # a handoff 132 days before Rocket
])
def test_the_real_parse_decides_end_to_end(since, monkeypatch, sym, tf, to, last, settles):
    """The vendor's ms payload through the REAL probe (no fake of `_vendor_intraday_before`): a wrong time unit would
    make every earlier holder look gone."""
    from api.services import massive
    monkeypatch.setattr(massive, "_get_client", lambda: _Client([{"status": "OK", "results": [{"t": last * 1000}]}]))
    r = bars_router.serve_bars_http(sym, tf, ASK, to=to)
    if settles:
        _settled_empty(r)
        assert since == []
    else:
        assert r.status_code == 503 and len(since) == 1


def test_the_rules_own_switch_off_gives_the_old_answers(since, monkeypatch):
    monkeypatch.setenv(bars_symbol_since.ENV, "0")
    probes = _vendor(monkeypatch, {"APP": APP_GONE})
    r = bars_router.serve_bars_http("APP", "1", ASK, to="2020-08-01")
    assert r.status_code == 503 and len(since) == 1
    assert probes == [("APP", "1", _key(2021, 4, 15) - 1)]        # today's run-start probe ('since'), its "has" kept
    assert bars_symbol_since.reused_start("APP") is None
    monkeypatch.setenv(bars_symbol_since.ENV, "1")
    assert bars_symbol_since.reused_start("APP") == ("2021-04-15", APP_START)
    monkeypatch.delenv(bars_symbol_since.ENV)
    assert bars_symbol_since.enabled() is True                     # (unset = on)


@pytest.mark.parametrize("tf", ("D", "W", "M"))
def test_the_rules_own_switch_off_serves_d_w_m_as_before(dated, monkeypatch, tf):
    monkeypatch.setenv(bars_symbol_since.ENV, "0")
    b = _body(bars_fetch._get_bars_to_response("RKT", tf, 500, "2017-04-17"))
    assert b["bars"] and not b.get("no_data")                      # (today's answer: the stored rows, as before)
