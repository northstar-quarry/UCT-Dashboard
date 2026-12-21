"""Which sessions after Massive's newest daily bar the tail fill may lay, and from what (api/services/daily_tail_proof.py,
`bars_fetch._fill_daily_tail_with_yf`).

The defect (replay, read only, 338 audit symbols + FJET over 34 published sessions): the Yahoo tail fill would add 393
rows on sessions Massive's grouped daily LACKS the ticker (no trade bar), and found no session where Massive's per-ticker
daily lagged its grouped daily. Pinned:
  * published and holding the ticker: Massive's GROUPED bar, never Yahoo's; published and lacking it: no row;
  * not known: the newest session alone from Yahoo (a flat no-trade row refused), older ones no row; beyond WINDOW none;
  * the grouped answer is read off the request thread, once per session per process (single flight, LRU, retry
    after a failure), an R2 copy read on a later day than its session used first;
  * the fill: on by default; dry and off keep the old fill (dry counts what it would refuse); no Massive answer at all
    keeps the old whole-history path.
"""
from __future__ import annotations

import gzip
import json
from datetime import date

import pytest

from api.services import bars_fetch as bf, daily_tail_proof as tp

_REAL_READ = tp._read                                       # (tests/conftest.py refuses it for every other test)
_REAL_IDENTITY = tp.read_identity                           # (the same)


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(tp.ENV, raising=False)
    tp._cache.clear()
    tp._failed.clear()
    tp._inflight.clear()
    tp._counts.clear()
    yield
    tp._cache.clear()
    tp._failed.clear()
    tp._inflight.clear()


def weekday(d: date) -> bool:
    return d.weekday() < 5


G = {20261216: {"ZZZ": (1.0, 2.0, 0.5, 1.5, 300)}, 20261217: {}, 20261218: None}     # 12-18: not published
GONE = {"state": "inactive", "delisted": 20261216, "heirs": []}      # delisted, no successor: Yahoo's rows refused
LIVE = {"state": "active", "delisted": None, "heirs": []}             # AES-like: a live name the grouped daily lacks a day of


def look(d):
    return {**G[d], "OTHER": (1, 1, 1, 1, 1)} if G.get(d) is not None else None


def test_the_verdicts_of_each_session_after_massives_newest_bar():
    v = tp.verdicts("zzz", 20261215, 20261218, is_session=weekday, look=look)
    assert {d: why for d, (why, _b) in v.items()} == {20261216: "lag", 20261217: "none", 20261218: "open"}
    assert v[20261216][1] == {"t": "2026-12-16", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 300}
    old = tp.verdicts("ZZZ", 20261201, 20261218, is_session=weekday, look=lambda d: None)
    assert [why for why, _b in old.values()].count("far") == len(old) - tp.WINDOW
    assert old[20261217][0] == "unknown" and old[20261218][0] == "open"


def test_the_tail_takes_the_grouped_bar_and_yahoo_only_for_the_open_newest_session():
    yahoo = [{"t": "2026-12-16", "o": 9, "h": 9, "l": 9, "c": 9, "v": 5},          # a lag day: the grouped bar wins
             {"t": "2026-12-17", "o": 3, "h": 4, "l": 2, "c": 3, "v": 7},          # no trade bar: refused
             {"t": "2026-12-18", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9}]          # open: Yahoo's
    out, counts = tp.tail("ZZZ", 20261215, 20261218, lambda: yahoo, bf._no_trade, is_session=weekday, look=look,
                          ident=lambda s: GONE)
    assert sorted(out) == ["2026-12-16", "2026-12-18"]
    assert out["2026-12-16"]["c"] == 1.5 and out["2026-12-18"]["c"] == 5
    assert counts == {"lag": 1, "none": 1, "open": 1, "gone": 1}
    flat = [{"t": "2026-12-18", "o": 5, "h": 5, "l": 5, "c": 5, "v": 0}]
    out, _c = tp.tail("ZZZ", 20261215, 20261218, lambda: flat, bf._no_trade, is_session=weekday, look=look,
                      ident=lambda s: GONE)
    assert "2026-12-18" not in out


def test_yahoo_is_not_asked_when_no_session_is_open():
    asked = []
    out, _c = tp.tail("ZZZ", 20261215, 20261216, lambda: asked.append(1) or [], bf._no_trade, is_session=weekday,
                      look=look)
    assert asked == [] and sorted(out) == ["2026-12-16"]


# ---- the grouped answer ----------------------------------------------------------------------------------------

def test_one_background_read_per_session_then_the_cache():
    jobs, reads = [], []

    def read(d):
        reads.append(d)
        return {"A": (1, 1, 1, 1, 1)}
    assert tp.grouped(20261216, read=read, spawn=jobs.append) is None
    assert tp.grouped(20261216, read=read, spawn=jobs.append) is None          # single flight
    assert len(jobs) == 1
    jobs[0]()
    assert tp.grouped(20261216, read=read, spawn=jobs.append) == {"A": (1, 1, 1, 1, 1)} and reads == [20261216]


def test_a_failed_read_is_retried_only_after_retry_s(monkeypatch):
    jobs = []
    clock = {"t": 1000.0}
    monkeypatch.setattr(tp.time, "monotonic", lambda: clock["t"])

    def fail(d):
        raise ValueError("not published")
    tp.grouped(20261218, read=fail, spawn=jobs.append)
    jobs.pop()()
    assert tp.grouped(20261218, read=fail, spawn=jobs.append) is None and jobs == []
    clock["t"] += tp.RETRY_S + 1
    tp.grouped(20261218, read=fail, spawn=jobs.append)
    assert len(jobs) == 1


def test_the_cache_keeps_the_newest_used_sessions():
    for d in range(20261101, 20261101 + tp.KEEP + 2):
        tp._store(d, {})
    assert len(tp._cache) == tp.KEEP and 20261101 not in tp._cache


def test_an_r2_copy_counts_only_when_read_after_its_session(monkeypatch):
    from api.services import bars_daily_holes as dh, data_sync
    monkeypatch.setattr(dh, "MARKET", 1)
    store = {}
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: store.get(k))
    key = "daily-holes/session-20261216.json.gz"
    store[key] = gzip.compress(json.dumps({"read": "2026-12-16", "bars": {"A": [1, 1, 1, 1, 1]}}).encode())
    assert tp._kept_copy(20261216) is None
    store[key] = gzip.compress(json.dumps({"read": "2026-12-17", "bars": {"A": [1, 1, 1, 1, 1]}}).encode())
    assert tp._kept_copy(20261216) == {"A": (1, 1, 1, 1, 1)}


# ---- the fill ----------------------------------------------------------------------------------------------------

MASSIVE = [{"t": "2026-12-14", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
           {"t": "2026-12-15", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]
YAHOO = [{"t": "2026-12-16", "o": 9, "h": 9, "l": 9, "c": 9, "v": 5},
         {"t": "2026-12-17", "o": 3, "h": 4, "l": 2, "c": 3, "v": 7},
         {"t": "2026-12-18", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9}]


@pytest.fixture
def fill(monkeypatch):
    monkeypatch.setattr(bf, "_expected_latest_session_yyyymmdd", lambda now=None: 20261218)
    monkeypatch.setattr(bf, "_fetch_daily_yf", lambda t, timeout=20.0: list(YAHOO))
    monkeypatch.setattr(bf, "_is_trading_day_ymd", weekday)
    monkeypatch.setattr(tp, "grouped", look)
    monkeypatch.setattr(tp, "identity", lambda s: GONE)


def test_on_by_default_the_fill_lays_only_proven_sessions(fill):
    out = bf._fill_daily_tail_with_yf("ZZZ", list(MASSIVE))
    assert [b["t"] for b in out] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-18"]
    assert out[2]["c"] == 1.5                                       # Massive's grouped bar, not Yahoo's 9


@pytest.mark.parametrize("how", ["dry", "0"])
def test_dry_and_off_keep_the_old_fill(fill, monkeypatch, how):
    monkeypatch.setenv(tp.ENV, how)
    out = bf._fill_daily_tail_with_yf("ZZZ", list(MASSIVE))
    assert [b["t"] for b in out] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    assert out[2]["c"] == 9
    if how == "dry":
        assert tp._counts.get("yahoo_rows_refused") == 2                 # 12-16 (Yahoo's) and 12-17
    else:
        assert tp._counts == {}


def test_no_massive_answer_keeps_the_whole_history_path(fill):
    out = bf._fill_daily_tail_with_yf("ZZZ", [])
    assert [b["t"] for b in out] == ["2026-12-16", "2026-12-17", "2026-12-18"]


def test_the_background_read_is_not_paced_by_the_settles_bucket(monkeypatch):
    """A request path's background read never waits on the settle's token bucket (`take=False`); the settle's own reads
    still do."""
    from datetime import datetime, timezone

    from api.services import bars_daily_holes as dh, bars_live_store as bls, data_sync
    took = []
    monkeypatch.setattr(bls, "_settle_take", lambda: took.append(1))
    monkeypatch.setattr(bf._roles, "leader_only", lambda what: None)
    monkeypatch.setattr(dh, "MARKET", 1)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: None)
    end = int(datetime(2026, 12, 17, 0, 30, tzinfo=timezone.utc).timestamp() * 1000)      # 12-16, 19:30 ET

    class Client:
        _api_key = "k"

        def _get(self, url):
            return {"status": "OK", "adjusted": True, "resultsCount": 1,
                    "results": [{"T": "ZZZ", "t": end, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 300}]}
    monkeypatch.setattr(bf, "_get_client", lambda: Client())
    assert _REAL_READ(20261216)["ZZZ"][3] == 1.5 and took == []
    dh.read_session(20261216)
    assert took == [1]


# ---- a live name is never cut (review of the 32 replay symbols, 2026-12-20) ---------------------------------------

YAHOO_TAIL = [{"t": "2026-12-16", "o": 9, "h": 9.5, "l": 8.5, "c": 9.2, "v": 5000},
              {"t": "2026-12-17", "o": 3, "h": 4, "l": 2, "c": 3, "v": 7000},
              {"t": "2026-12-18", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9000}]


def published(extra=None):
    """Every session published, the ticker in none of them; `extra` {session: {ticker: bar}} adds other tickers."""
    return lambda d: {"OTHER": (1, 1, 1, 1, 1), **((extra or {}).get(d) or {})}


def lay(ident, look=None, massive_max=20261215):
    out, counts = tp.tail("AES", massive_max, 20261218, lambda: list(YAHOO_TAIL), bf._no_trade, is_session=weekday,
                          look=look or published(), ident=lambda s: ident)
    return sorted(out), counts


def test_an_active_name_keeps_yahoos_rows_where_the_grouped_daily_lacks_it():
    assert lay(LIVE) == (["2026-12-16", "2026-12-17", "2026-12-18"], {"none": 3, "live": 1})
    assert lay(GONE)[0] == []


def test_no_reference_and_a_reference_not_read_yet_keep_them():
    assert lay({"state": "unknown", "delisted": None, "heirs": []})[0] == ["2026-12-16", "2026-12-17", "2026-12-18"]
    assert lay(None) == (["2026-12-16", "2026-12-17", "2026-12-18"], {"none": 3, "pending": 1})


def test_a_delisting_long_before_massives_newest_bar_is_another_listing_of_the_ticker():
    old = {"state": "inactive", "delisted": 20250101, "heirs": []}
    assert lay(old)[1].get("live") == 1


def test_a_renamed_ticker_whose_bars_the_vendor_carries_under_its_new_ticker_keeps_them(caplog):
    new = {d: {"MSGK": (y["o"], y["h"], y["l"], y["c"], y["v"])} for d, y in zip((20261216, 20261217, 20261218),
                                                                                   YAHOO_TAIL)}
    got, counts = lay(GONE, look=published(new))
    assert got == ["2026-12-16", "2026-12-17", "2026-12-18"] and counts.get("renamed") == 1
    assert "renamed AES -> MSGK" in caplog.text


def test_one_coincidence_is_no_successor_but_an_heir_of_the_issuer_is():
    y = YAHOO_TAIL[0]
    one = {20261216: {"CUBWU": (y["o"], y["h"], y["l"], y["c"], y["v"])}}
    out, counts = tp.tail("AES", 20261215, 20261216, lambda: [y], bf._no_trade, is_session=weekday, look=published(one),
                          ident=lambda s: GONE)
    assert out == {} and counts.get("gone") == 1
    heir = {**GONE, "heirs": ["CUBWU"]}
    out, counts = tp.tail("AES", 20261215, 20261216, lambda: [y], bf._no_trade, is_session=weekday, look=published(one),
                          ident=lambda s: heir)
    assert sorted(out) == ["2026-12-16"] and counts.get("renamed") == 1


def test_a_bar_off_by_more_than_the_match_is_not_the_successor():
    shifted = {d: {"MSGK": (y["o"], y["h"], y["l"], y["c"] * 1.02, y["v"])} for d, y in
               zip((20261216, 20261217, 20261218), YAHOO_TAIL)}
    assert lay(GONE, look=published(shifted))[0] == []


def test_the_reference_read_names_the_state_the_delisting_and_the_heirs():
    def get(path, **q):
        if path == "/v3/reference/tickers/AES":
            return {}
        if q.get("ticker") == "AES":
            return {"results": [{"delisted_utc": "2026-12-03T00:00:00Z", "cik": "0000874761"},
                                {"delisted_utc": "2019-01-02T00:00:00Z", "cik": "1"}]}
        if q.get("cik") == "0000874761":
            return {"results": [{"ticker": "AESN"}, {"ticker": "AES"}, {"ticker": "TXCPpB"}]}
        raise AssertionError(path)
    assert _REAL_IDENTITY("AES", get) == {"state": "inactive", "delisted": 20261203, "heirs": ["AESN"]}
    assert _REAL_IDENTITY("AES", lambda p, **q: {"results": {"active": True}}) == LIVE
    assert _REAL_IDENTITY("AES", lambda p, **q: {})["state"] == "unknown"


def test_one_background_reference_read_per_ticker_then_the_cache():
    jobs, reads = [], []
    assert tp.identity("aes", read=lambda s: reads.append(s) or LIVE, spawn=jobs.append) is None
    assert tp.identity("AES", read=lambda s: reads.append(s) or LIVE, spawn=jobs.append) is None
    jobs[0]()
    assert tp.identity("AES", spawn=jobs.append) == LIVE and len(jobs) == 1 and reads == ["AES"]


def test_two_tickers_equal_to_every_row_name_no_successor_and_cut_nothing():
    twin = {d: {"T1": (y["o"], y["h"], y["l"], y["c"], y["v"]), "T2": (y["o"], y["h"], y["l"], y["c"], y["v"])}
            for d, y in zip((20261216, 20261217, 20261218), YAHOO_TAIL)}
    got, counts = lay(GONE, look=published(twin))
    assert got == ["2026-12-16", "2026-12-17", "2026-12-18"] and counts.get("live") == 1 and "renamed" not in counts


def test_a_live_names_sessions_beyond_the_window_keep_yahoos_rows_too():
    far = [{"t": "2026-12-01", "o": 7, "h": 8, "l": 6, "c": 7, "v": 100}]
    out, counts = tp.tail("AES", 20261130, 20261218, lambda: far + list(YAHOO_TAIL), bf._no_trade, is_session=weekday,
                          look=published(), ident=lambda s: LIVE)
    assert "2026-12-01" in out and counts["far"] >= 1
    out, _c = tp.tail("AES", 20261130, 20261218, lambda: far + list(YAHOO_TAIL), bf._no_trade, is_session=weekday,
                      look=published(), ident=lambda s: GONE)
    assert out == {}


def test_a_reference_404_is_an_answer_and_any_other_failure_is_not(monkeypatch):
    class Resp:
        def __init__(self, code):
            self.status_code = code

    class Err(Exception):
        def __init__(self, code):
            self.response = Resp(code)

    class Client:
        code = 404

        def get_rest_json(self, path):
            raise Err(self.code)
    client = Client()
    monkeypatch.setattr(bf._roles, "leader_only", lambda what: None)
    monkeypatch.setattr(bf, "_get_client", lambda: client)
    assert tp._ref_get("/v3/reference/tickers/AES") == {}
    client.code = 503
    with pytest.raises(Err):
        tp._ref_get("/v3/reference/tickers/AES")


# ---- one row that differs does not hide the heir (2026-12-21, MGPI / SCVL / TCBI / VBNK marked gone) ----------------

def _rows(n):
    return [{"t": f"2026-11-{2 + i:02d}", "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i}
            for i in range(n)]


def _eq(y):
    return (y["o"], y["h"], y["l"], y["c"], y["v"])


DELISTED = {"state": "inactive", "delisted": 20261101}


def test_an_heir_equal_on_three_of_four_rows_is_the_successor():                # MGPI -> CASK
    ys = _rows(4)
    matches = [{"CASK"} if i else set() for i in range(4)]                         # day 1 differs (another open)
    assert all(tp.same_bar(_eq(y), y) for y in ys)
    assert tp.successor("MGPI", matches, ["CASK"]) == ("CASK", False)
    assert tp.decide("MGPI", 20261031, {**DELISTED, "heirs": ["CASK"]}, matches) == "renamed:CASK"


def test_a_ticker_equal_on_every_row_but_the_first_is_the_successor_without_an_heir():   # VBNK -> VRSA
    matches = [set(), set()] + [{"VRSA"}] * 5
    assert tp.decide("VBNK", 20261031, {**DELISTED, "heirs": []}, matches) == "renamed:VRSA"
    assert tp.decide("VBNK", 20261031, {**DELISTED, "heirs": []}, [set()] + [{"VRSA"}] * 2) == "gone"   # under 3 rows


def test_heirs_that_equal_no_row_keep_the_rows():
    assert tp.decide("SCVL", 20261031, {**DELISTED, "heirs": ["SHOE"]}, [set()] * 6) == "live"
    assert tp.decide("SCVL", 20261031, {**DELISTED, "heirs": ["SHOE"]}, []) == "live"


def test_a_true_delisted_repeat_is_still_gone():                                   # AES-like: Yahoo repeats the last bar
    assert tp.decide("AES", 20261031, {**DELISTED, "heirs": []}, [set()] * 5) == "gone"
    assert tp.decide("AES", 20261031, {**DELISTED, "heirs": []}, [{"X"}, {"Y"}, {"Z"}, set()]) == "gone"


def test_an_heir_beats_a_stranger_and_two_strangers_on_three_rows_are_ambiguous():
    assert tp.successor("T", [{"A", "H"}, {"A"}, {"A"}], ["H"]) == ("H", False)
    assert tp.successor("T", [{"A", "B"}] * 3, []) == (None, True)
    assert tp.decide("T", 20261031, {**DELISTED, "heirs": []}, [{"A", "B"}] * 3) == "live"


def test_the_tail_keeps_a_renamed_tickers_rows_when_its_first_day_differs():
    first, rest = YAHOO_TAIL[0], YAHOO_TAIL[1:]
    new = {20261216: {"MSGK": (first["o"] * 1.05, first["h"], first["l"], first["c"], first["v"])},
           **{d: {"MSGK": _eq(y)} for d, y in zip((20261217, 20261218), rest)}}
    got, counts = lay({**GONE, "heirs": ["MSGK"]}, look=published(new))
    assert got == ["2026-12-16", "2026-12-17", "2026-12-18"] and counts.get("renamed") == 1
    got, counts = lay({**GONE, "heirs": ["MSGK"]})                                 # heirs, none equal: kept
    assert got == ["2026-12-16", "2026-12-17", "2026-12-18"] and counts.get("live") == 1
