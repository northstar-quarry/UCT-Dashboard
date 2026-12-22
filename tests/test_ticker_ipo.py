"""Tests for api/services/ticker_ipo.get_ipo_date — the chart IPO-badge date source."""
import importlib

import pytest


@pytest.fixture
def ipo_mod(tmp_path, monkeypatch):
    """Fresh ticker_ipo module with an isolated (temp) cache dir + empty mem cache."""
    import api.services.ticker_ipo as mod
    importlib.reload(mod)
    monkeypatch.setattr(mod, "_CACHE_DIR", str(tmp_path / "ipo_cache"))
    mod._mem.clear() if hasattr(mod._mem, "clear") else None
    # No test may reach the network: the background resolve is captured, never run,
    # unless a test installs its own seam and its own stubbed sources.
    mod._submitted = []
    monkeypatch.setattr(mod, "_submit_resolve", lambda fn: mod._submitted.append(fn))
    monkeypatch.setattr(mod, "_deep_daily_earliest", lambda s: (_ for _ in ()).throw(AssertionError("unstubbed deep read")))
    monkeypatch.setattr(mod, "_fmp_earliest", lambda s, ld, e=None: None)
    return mod


def _patch_details(monkeypatch, mod, result):
    from api.services import massive
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: result)


def test_returns_valid_list_date(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "2019-03-14", "name": "X"})
    out = ipo_mod.get_ipo_date("ABC")
    # list_date keeps its meaning; a cache miss answers NON-final at once.
    assert out == {"symbol": "ABC", "list_date": "2019-03-14",
                   "first_trade_date": "2019-03-14", "first_trade_final": False}


def test_missing_list_date_is_null(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"name": "X"})  # no list_date
    out = ipo_mod.get_ipo_date("NODATE")
    assert out["list_date"] is None


def test_malformed_list_date_rejected(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "not-a-date"})
    assert ipo_mod.get_ipo_date("BADFMT")["list_date"] is None


def test_provider_error_returns_null_uncached(ipo_mod, monkeypatch):
    from api.services import massive
    def boom(_t):
        raise RuntimeError("provider down")
    monkeypatch.setattr(massive, "get_ticker_details", boom)
    assert ipo_mod.get_ipo_date("ERR")["list_date"] is None
    # A null miss must NOT be cached — a later good call resolves it.
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {"list_date": "2020-06-01"})
    assert ipo_mod.get_ipo_date("ERR")["list_date"] == "2020-06-01"


def test_blank_symbol(ipo_mod):
    assert ipo_mod.get_ipo_date("")["list_date"] is None


def test_valid_date_is_cached(ipo_mod, monkeypatch):
    calls = {"n": 0}
    def details(_t):
        calls["n"] += 1
        return {"list_date": "2021-01-04"}
    from api.services import massive
    monkeypatch.setattr(massive, "get_ticker_details", details)
    assert ipo_mod.get_ipo_date("CACHE")["list_date"] == "2021-01-04"
    assert ipo_mod.get_ipo_date("CACHE")["list_date"] == "2021-01-04"
    assert calls["n"] == 1  # second call served from mem cache


# ─── first_trade_date: the listing statement's reference date ─────────────────
# Measured production values (2026-10-04): SPY list_date 1993-01-22, deep daily
# history 8477 bars from 1993-01-29; QQQ list_date 1999-03-10, history from
# 2006-08-07; AAPL list_date == first bar == 1980-12-12.

DEEP = 12500


@pytest.mark.parametrize("why,args,want", [
    ("SPY: exhausted, after, within 14 days -> the first session",
     ("1993-01-22", "1993-01-29", 8477, DEEP, None), "1993-01-29"),
    ("QQQ: a 7-year gap is missing history, not a first week -> unchanged",
     ("1999-03-10", "2006-08-07", 5071, DEEP, None), "1999-03-10"),
    ("AAPL: first bar already equals list_date -> unchanged",
     ("1980-12-12", "1980-12-12", 11544, DEEP, None), "1980-12-12"),
    ("not exhausted: a full read could be truncated -> unchanged",
     ("1993-01-22", "1993-01-29", DEEP, DEEP, None), "1993-01-22"),
    ("gap of 15 days (> 14) -> unchanged",
     ("2000-05-01", "2000-05-16", 6000, DEEP, None), "2000-05-01"),
    ("gap of exactly 14 days -> accepted",
     ("2000-05-01", "2000-05-15", 6000, DEEP, None), "2000-05-15"),
    ("FMP disagrees -> refused",
     ("1993-01-22", "1993-01-29", 8477, DEEP, "1993-01-28"), "1993-01-22"),
    ("FMP agrees -> accepted",
     ("1993-01-22", "1993-01-29", 8477, DEEP, "1993-01-29"), "1993-01-29"),
    # (2026-12-22) the vendor's date can be late: both of these are TradingView's first bar, read there
    ("PYPL: the tape starts two weeks before the vendor's date -> the tape's first day",
     ("2015-07-20", "2015-07-06", 2884, DEEP, None), "2015-07-06"),
    ("ADBE: exactly 14 days before too -> the tape's first day",
     ("1986-08-27", "1986-08-13", 10166, DEEP, None), "1986-08-13"),
    ("15 days before: another company or an older listing -> unchanged",
     ("2015-07-21", "2015-07-06", 2884, DEEP, None), "2015-07-21"),
    ("before, but the read was not exhausted -> unchanged",
     ("2015-07-20", "2015-07-06", DEEP, DEEP, None), "2015-07-20"),
    ("before, and FMP holds an OLDER bar: ours is not the first -> refused",
     ("2015-07-20", "2015-07-06", 2884, DEEP, "2015-07-02"), "2015-07-20"),
    ("before, and FMP starts at the official listing: says nothing about ours -> accepted",
     ("2015-07-20", "2015-07-06", 2884, DEEP, "2015-07-20"), "2015-07-06"),
])
def test_first_trade_decision(ipo_mod, why, args, want):
    assert ipo_mod.first_trade_decision(*args) == want, why


def test_spy_resolves_to_its_first_session_and_is_cached_final(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1993-01-22"})
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("1993-01-29", 8477))
    first = ipo_mod.get_ipo_date("SPY")
    assert first["first_trade_final"] is False and first["first_trade_date"] == "1993-01-22"
    assert len(ipo_mod._submitted) == 1
    ipo_mod._submitted.pop()()                      # run the background resolve here
    again = ipo_mod.get_ipo_date("SPY")
    assert again == {"symbol": "SPY", "list_date": "1993-01-22",
                     "first_trade_date": "1993-01-29", "first_trade_final": True, "first_trade_rule": 2,
                     "history_from_first_trade": True}
    assert ipo_mod._disk_get("SPY") == again        # durable
    assert ipo_mod._submitted == []                 # a final answer kicks nothing


def test_qqq_is_refused_and_final(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1999-03-10"})
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("2006-08-07", 5071))
    ipo_mod.get_ipo_date("QQQ")
    ipo_mod._submitted.pop()()
    out = ipo_mod.get_ipo_date("QQQ")
    assert out["first_trade_final"] is True and out["first_trade_date"] == "1999-03-10"


def test_fmp_disagreement_refuses_through_the_resolve(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1993-01-22"})
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("1993-01-29", 8477))
    monkeypatch.setattr(ipo_mod, "_fmp_earliest", lambda s, ld, e: "1993-01-25")
    ipo_mod.get_ipo_date("SPY")
    ipo_mod._submitted.pop()()
    assert ipo_mod.get_ipo_date("SPY")["first_trade_date"] == "1993-01-22"


def test_a_failed_deep_read_stays_non_final_and_is_not_retried_at_once(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1993-01-22"})
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: (None, None))
    ipo_mod.get_ipo_date("SPY")
    ipo_mod._submitted.pop()()
    out = ipo_mod.get_ipo_date("SPY")
    assert out["first_trade_final"] is False and out["first_trade_date"] == "1993-01-22"
    assert ipo_mod._submitted == []                 # inside the retry cooldown


def test_a_cache_miss_returns_fast_without_touching_the_deep_path(ipo_mod, monkeypatch):
    # The fixture's deep-read stub RAISES; if the request thread reached it this fails.
    import time as _t
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1993-01-22"})
    t0 = _t.perf_counter()
    out = ipo_mod.get_ipo_date("SPY")
    assert _t.perf_counter() - t0 < 0.5
    assert out["first_trade_final"] is False
    assert len(ipo_mod._submitted) == 1             # deferred, not run


def test_two_concurrent_misses_start_one_resolve(ipo_mod, monkeypatch):
    import threading
    _patch_details(monkeypatch, ipo_mod, {"list_date": "1993-01-22"})
    gate = threading.Barrier(8)
    def call():
        gate.wait()
        ipo_mod.get_ipo_date("SPY")
    ts = [threading.Thread(target=call) for _ in range(8)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(ipo_mod._submitted) == 1


def test_a_legacy_cache_entry_without_the_final_flag_is_re_resolved(ipo_mod, monkeypatch):
    ipo_mod._disk_put("SPY", {"symbol": "SPY", "list_date": "1993-01-22"})
    _patch_details(monkeypatch, ipo_mod, {"list_date": "WRONG"})   # must not be consulted
    out = ipo_mod.get_ipo_date("SPY")
    assert out["list_date"] == "1993-01-22" and out["first_trade_final"] is False
    assert len(ipo_mod._submitted) == 1


# ── (2026-12-02, review of #3665) `first_trade_final` is not "the history starts here" ──────────────────
@pytest.mark.parametrize("why, ftd, earliest, served, want", [
    ("the deep history, exhausted, starts on the first trade", "2016-08-04", "2016-08-04", 2300, True),
    ("an ETF: first session after inception, accepted", "1993-01-29", "1993-01-29", 8477, True),
    ("the list_date fallback with OLDER bars (a reused ticker, a relisting)", "2021-05-20", "2020-12-01", 1300, False),
    ("the list_date fallback, history starting years later (QQQ)", "1999-03-10", "2006-08-07", 5071, False),
    ("the deep read was NOT exhausted: older bars may exist", "2016-08-04", "2016-08-04", DEEP, False),
    ("no decision", None, None, None, False),
])
def test_history_from_first_trade(ipo_mod, why, ftd, earliest, served, want):
    assert ipo_mod.history_from_first_trade(ftd, earliest, served, DEEP) is want, why


def test_a_reused_ticker_is_final_and_not_whole(ipo_mod, monkeypatch):
    _patch_details(monkeypatch, ipo_mod, {"list_date": "2021-05-20"})
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("2020-12-01", 1300))
    ipo_mod.get_ipo_date("OWL")
    ipo_mod._submitted.pop()()
    out = ipo_mod.get_ipo_date("OWL")
    assert out["first_trade_final"] is True and out["first_trade_date"] == "2021-05-20"
    assert out["history_from_first_trade"] is False


def test_a_final_answer_cached_before_the_fact_existed_is_served_and_resolved_once_more(ipo_mod, monkeypatch):
    old = {"symbol": "FHB", "list_date": "2016-08-04", "first_trade_date": "2016-08-04", "first_trade_final": True}
    ipo_mod._disk_put("FHB", old)
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("2016-08-04", 2300))
    assert ipo_mod.get_ipo_date("FHB") == old               # served as it is, at once
    assert len(ipo_mod._submitted) == 1
    ipo_mod._submitted.pop()()
    assert ipo_mod.get_ipo_date("FHB")["history_from_first_trade"] is True
    assert ipo_mod._submitted == []                         # and never again


# ── (2026-12-22) an answer an older rule decided reaches the new one, once, without a stampede ──────────
def _old(sym, listed, whole, **more):
    return {"symbol": sym, "list_date": listed, "first_trade_date": listed, "first_trade_final": True,
            "history_from_first_trade": whole, **more}


def test_a_name_decided_by_the_old_rule_is_served_at_once_and_decided_once_more(ipo_mod, monkeypatch):
    old = _old("PYPL", "2015-07-20", False)
    ipo_mod._disk_put("PYPL", old)
    reads = []
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: reads.append(s) or ("2015-07-06", 2884))
    for _ in range(50):                                     # fifty charts of it at the same moment
        assert ipo_mod.get_ipo_date("PYPL") == old
    assert len(ipo_mod._submitted) == 1 and reads == []
    ipo_mod._submitted.pop()()
    new = ipo_mod.get_ipo_date("PYPL")
    assert (new["first_trade_date"], new["history_from_first_trade"]) == ("2015-07-06", True)
    assert new["list_date"] == "2015-07-20"                 # the badge's own date is untouched
    assert reads == ["PYPL"] and ipo_mod._submitted == []


def test_a_name_still_refused_is_asked_once_and_never_again(ipo_mod, monkeypatch):
    ipo_mod._disk_put("QQQ", _old("QQQ", "1999-03-10", False))
    monkeypatch.setattr(ipo_mod, "_deep_daily_earliest", lambda s: ("2006-08-07", 5071))
    ipo_mod.get_ipo_date("QQQ")
    ipo_mod._submitted.pop()()
    assert ipo_mod.get_ipo_date("QQQ")["history_from_first_trade"] is False
    assert ipo_mod._submitted == []


def test_an_answer_that_cannot_change_is_not_asked_again(ipo_mod):
    ipo_mod._disk_put("SPY", _old("SPY", "1993-01-29", True))
    ipo_mod.get_ipo_date("SPY")
    assert ipo_mod._submitted == []


def test_a_process_that_finds_it_already_decided_takes_that(ipo_mod, monkeypatch):
    # the fixture's deep read RAISES: a second one would fail here
    ipo_mod._disk_put("PYPL", _old("PYPL", "2015-07-20", False))
    ipo_mod.get_ipo_date("PYPL")
    done = _old("PYPL", "2015-07-20", True, first_trade_rule=2) | {"first_trade_date": "2015-07-06"}
    ipo_mod._disk_put("PYPL", done)                         # another process
    ipo_mod._submitted.pop()()
    assert ipo_mod.get_ipo_date("PYPL") == done
    assert "PYPL" not in ipo_mod._failed_at


def test_the_browser_holds_the_same_rule_number(ipo_mod):
    import pathlib
    import re
    src = (pathlib.Path(__file__).resolve().parents[1] / "app/src/hooks/useTickerIpo.js").read_text(encoding="utf-8")
    assert re.findall(r"^export const FIRST_TRADE_RULE = (\d+)$", src, re.M) == [str(ipo_mod.FIRST_TRADE_RULE)]


def test_fmp_is_read_from_before_our_first_bar(monkeypatch):
    import importlib
    import api.services.ticker_ipo as mod
    from api.services import fmp_client
    importlib.reload(mod)
    asked = []
    monkeypatch.setattr(fmp_client, "is_configured", lambda: True)
    monkeypatch.setattr(fmp_client, "get_historical_price_eod_light", lambda s, a, b, timeout: asked.append((a, b)))
    mod._fmp_earliest("PYPL", "2015-07-20", "2015-07-06")
    mod._fmp_earliest("SPY", "1993-01-22", "1993-01-29")
    assert asked == [("2015-06-16", "2015-08-09"), ("1993-01-22", "1993-02-11")]
