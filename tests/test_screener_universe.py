"""The screener's own (wider) universe — loader precedence, buyout exclusion,
and the Massive-reference generator. No network: massive + cap_universe are
monkeypatched."""
import json
import pytest

from api.services.screener import screener_universe as su

_RENEW = su.renew                   # (conftest stands in for it in every test)


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    # Point every path this module can resolve at the sandbox so a test never
    # reads the real /data volume or the committed fallback.
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("SCREENER_UNIVERSE_PATH", raising=False)
    monkeypatch.delenv("SCREENER_TYPES_PATH", raising=False)
    # Default the curated ETF list to empty so a build test that does not care
    # about ETFs is not polluted by the real ~100-name prebuilt_etfs.json (the
    # generator now UNIONS that list into the pool). Tests exercising ETFs
    # override it.
    monkeypatch.setattr("api.services.cap_universe.etf_symbols", lambda: frozenset())
    (tmp_path / "data").mkdir(parents=True, exist_ok=True)
    yield


def test_symbols_reads_the_override_file_first(tmp_path, monkeypatch):
    f = tmp_path / "u.json"
    f.write_text(json.dumps(["nvda", "AAPL", "aapl", "MSFT"]))
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(f))
    # upper-cased, de-duped, sorted
    assert su.symbols() == ["AAPL", "MSFT", "NVDA"]


def test_a_class_share_is_listed_under_one_spelling(tmp_path, monkeypatch):
    """The vendor writes BRK.B, the app writes BRK-B: a file holding both is the same
    stock twice (the live Screener carried eleven such pairs on 2026-11-15). The hyphen
    spelling stays. A dot name with no hyphen twin is the only spelling held: kept."""
    f = tmp_path / "u.json"
    f.write_text(json.dumps(["BRK.B", "BRK-B", "BRK-A", "BF.A", "BF-A", "LEN.B", "NVDA", "brk.b"]))
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(f))
    assert su.symbols() == ["BF-A", "BRK-A", "BRK-B", "LEN.B", "NVDA"]
    assert su.second_spelling_of("BRK.B", {"BRK-B"}) == "BRK-B"
    assert su.second_spelling_of("brk.b", {"BRK-B"}) == "BRK-B"
    assert su.second_spelling_of("LEN.B", {"LEN", "BRK-B"}) is None
    assert su.second_spelling_of("BRK-B", {"BRK-B", "BRK.B"}) is None    # the kept spelling
    assert su.second_spelling_of("NVDA", {"NVDA"}) is None
    assert su.second_spelling_of(None, {"NVDA"}) is None
    assert su.drop_second_spellings(["B.A", "B-A", "B.A"]) == ["B-A"]


def test_build_writes_one_spelling_when_both_sources_name_a_class_share(tmp_path, monkeypatch):
    """The reference list says BRK.B (and LEN.B), the curated universe says BRK-B: the
    file gets BRK-B once and keeps LEN.B, which has no hyphen twin."""
    out = tmp_path / "data" / "screener_universe.json"
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "BRK.B", "type": "CS"}, {"ticker": "LEN.B", "type": "CS"},
        {"ticker": "NVDA", "type": "CS"}]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda d: {"BRK.B": {"v": 5e6}, "LEN.B": {"v": 5e5}, "NVDA": {"v": 5e7}})
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"BRK-B"}))
    monkeypatch.setattr("api.services.cap_universe.etf_symbols", lambda: frozenset())
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset())
    res = su.build_and_save(write_path=str(out))
    assert json.loads(out.read_text()) == ["BRK-B", "LEN.B", "NVDA"]
    assert res.get("final") == 3


def test_symbols_falls_back_to_cap_universe_when_no_file(monkeypatch):
    # No screener file anywhere → the app-wide cap universe (== old behaviour).
    monkeypatch.setattr("api.services.cap_universe.symbols",
                        lambda: frozenset({"SPY", "QQQ", "IWM"}))
    assert su.symbols() == ["IWM", "QQQ", "SPY"]


def test_buyout_excludes_ships_seeded_and_nonempty():
    excl = su.buyout_excludes()
    assert "ACA" in excl and "OGN" in excl        # from the seed list
    assert len(excl) >= 10                          # a real list shipped, not empty


def _fake_ref(rows):
    def listing(market, active=True, **kw):
        assert (market, active) == ("stocks", True)
        return rows
    return listing


def test_build_keeps_stock_adr_and_ETF_drops_preferred_and_warrant(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(tmp_path / "out.json"))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "AAA", "type": "CS"},        # common → keep, type Stock
        {"ticker": "BBB", "type": "ADRC"},      # ADR → keep, type ADR
        {"ticker": "CCC", "type": "ETF"},       # ETF → NOW KEPT (Global Universe), type ETF
        {"ticker": "FFF", "type": "FUND"},      # closed-end fund → kept, type ETF
        {"ticker": "DDD", "type": "PFD"},       # preferred → drop
        {"ticker": "EEE", "type": "WARRANT"},   # warrant → drop
    ]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda day, adjusted=False: {t: {"v": 1e6} for t in
                                                     ("AAA", "BBB", "CCC", "FFF", "DDD", "EEE")})
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset())
    monkeypatch.setattr("api.services.cap_universe.etf_symbols", lambda: frozenset())
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset())

    out = su.build_and_save(min_shares=1000, sessions=1)
    assert out["ok"] is True
    assert su.symbols() == ["AAA", "BBB", "CCC", "FFF"]   # PFD/WARRANT gone; ETF+FUND kept
    assert su.types() == {"AAA": "Stock", "BBB": "ADR", "CCC": "ETF", "FFF": "ETF"}
    assert out["by_type"] == {"Stock": 1, "ADR": 1, "ETF": 2}


def test_build_keeps_curated_core_names_the_reference_ENUMERATION_MISSED(tmp_path, monkeypatch):
    # Regression: `list_reference_tickers` is incomplete (real names like AL/AMWD
    # are absent from it), so a cap_universe common stock the reference omits must
    # still be kept — the reference alone is NOT the universe.
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(tmp_path / "out.json"))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "NEWADR", "type": "ADRC"},   # in ref → keep (traded)
    ]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda day, adjusted=False: {"NEWADR": {"v": 1e6}})
    # AL is NOT in the reference at all, but IS a curated core equity.
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"AL"}))
    monkeypatch.setattr("api.services.cap_universe.etf_symbols", lambda: frozenset())
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset())

    out = su.build_and_save(min_shares=1000, sessions=1)
    assert out["core_added"] == 1
    assert su.symbols() == ["AL", "NEWADR"]      # the reference-missing core name survived


def test_build_INCLUDES_etfs_typed_ETF_even_from_the_curated_etf_list(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(tmp_path / "out.json"))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "REALCS", "type": "CS"},
        {"ticker": "ARKK", "type": "ETF"},      # reference ETF → kept, type ETF
    ]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda day, adjusted=False: {"REALCS": {"v": 1e6}, "ARKK": {"v": 1e6}})
    # SPY comes ONLY from the prebuilt-ETF list (not the reference) → still kept + typed ETF.
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"REALCS"}))
    monkeypatch.setattr("api.services.cap_universe.etf_symbols", lambda: frozenset({"SPY"}))
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset())

    su.build_and_save(min_shares=1000, sessions=1)
    assert su.symbols() == ["ARKK", "REALCS", "SPY"]     # ETFs now IN the pool
    assert su.types()["ARKK"] == "ETF" and su.types()["SPY"] == "ETF"
    assert su.types()["REALCS"] == "Stock"


def test_build_drops_dead_shells_but_keeps_curated_core(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(tmp_path / "out.json"))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "LIVE", "type": "CS"},      # trades → keep
        {"ticker": "DEAD", "type": "CS"},      # never trades → drop
        {"ticker": "CORE", "type": "CS"},      # never trades BUT in cap universe → keep
    ]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda day, adjusted=False: {"LIVE": {"v": 500_000}, "DEAD": {"v": 0}})
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"CORE"}))
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset())

    su.build_and_save(min_shares=1000, sessions=1)
    assert su.symbols() == ["CORE", "LIVE"]     # DEAD dropped, CORE survived on the core rule


def test_build_subtracts_buyouts(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(tmp_path / "out.json"))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([
        {"ticker": "KEEP", "type": "CS"},
        {"ticker": "BOUGHT", "type": "CS"},
    ]))
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv",
                        lambda day, adjusted=False: {"KEEP": {"v": 1e6}, "BOUGHT": {"v": 1e6}})
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset())
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset({"BOUGHT"}))

    out = su.build_and_save(min_shares=1000, sessions=1)
    assert out["excluded_buyouts"] == 1
    assert su.symbols() == ["KEEP"]


def test_build_writes_nothing_when_reference_is_empty(tmp_path, monkeypatch):
    dest = tmp_path / "out.json"
    monkeypatch.setenv("SCREENER_UNIVERSE_PATH", str(dest))
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", _fake_ref([]))
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"SPY"}))

    out = su.build_and_save(sessions=1)
    assert out["ok"] is False and out["final"] == 0
    assert not dest.exists()                     # a provider miss must not blank the file
    # loader still answers from the cap-universe fallback
    assert su.symbols() == ["SPY"]


def _market(monkeypatch, ref, traded, held=None, held_types=None):
    """The vendor's answers, and the list and types in hand."""
    for path, what in ((su.writable_path(), held), (su.writable_types_path(), held_types)):
        if what is not None:
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(what, fh)
    asked = []
    monkeypatch.setattr("api.services.massive.list_reference_tickers_complete", lambda market: asked.append(market) or ref)
    monkeypatch.setattr("api.services.massive.get_grouped_daily_ohlcv", lambda day, adjusted=False: {t: {"v": 1e6} for t in traded})
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset())
    monkeypatch.setattr(su, "buyout_excludes", lambda: frozenset({"BOUGHT"}))
    return asked


CS = [{"ticker": t, "type": "CS"} for t in ("AAPL", "ANT", "BOUGHT", "HALTED")]


def test_a_name_in_hand_stays_while_it_trades_and_keeps_its_type(monkeypatch):
    """EchoStar is a "PFD" in the reference, and in no KEEP type. It went on trading, and must stay a stock."""
    _market(monkeypatch, CS + [{"ticker": "SATS", "type": "PFD"}], ["AAPL", "ANT", "SATS", "ODD"],
            held=["AAPL", "BOUGHT", "GONE", "SATS"], held_types={"AAPL": "ADR", "BOUGHT": "Stock", "GONE": "ETF", "SATS": "Stock"})
    out = su.build_and_save(sessions=1)
    assert su.symbols() == ["AAPL", "ANT", "SATS"]             # ODD trades, but nobody ever listed it; HALTED did not trade
    assert (out["new"], out["gone"], out["untyped"], out["by_type"]) == (1, 2, 0, {"Stock": 3})
    # what the reference types it types; who left keeps the type it had, for the row it has and for its chart
    assert su.types() == {"AAPL": "Stock", "ANT": "Stock", "SATS": "Stock", "BOUGHT": "Stock", "GONE": "ETF"}


def test_who_is_listed_is_kept_beside_the_list(monkeypatch):
    """The universe keeps curated names for good and drops who did not trade: it does not say who left."""
    _market(monkeypatch, CS + [{"ticker": "SATS", "type": "PFD"}, {"ticker": "BRK.B", "type": "CS"}], ["AAPL", "ANT"])
    monkeypatch.setattr("api.services.cap_universe.symbols", lambda: frozenset({"BOLD"}))
    assert su.left(["BOLD", "AAPL"]) == []                                # no listing yet
    assert su.build_and_save(sessions=1)["ok"] and "BOLD" in su.symbols()
    assert su.left(["BOLD", "AAPL", "HALTED", "BOUGHT", "SATS", "BRK-B", "BRK.B", "aapl", "GEF.B"]) == ["BOLD", "GEF.B"]


def test_a_list_that_was_not_read_whole_is_no_list(monkeypatch):
    asked = _market(monkeypatch, None, ["AAPL"], held=["AAPL", "MSFT"])
    assert su.build_and_save(sessions=1)["ok"] is False and asked == ["stocks"]
    assert su.symbols() == ["AAPL", "MSFT"]


def test_the_list_is_renewed_once_a_night(monkeypatch):
    import os
    import time
    asked = _market(monkeypatch, CS, ["AAPL", "ANT"], held=["AAPL"])
    assert _RENEW() == {"ok": True, "renewed": False} and asked == [] and su.symbols() == ["AAPL"]     # written just now
    for hours, renewed in ((11.9, False), (12.1, True)):
        then = time.time() - hours * 3600
        os.utime(su.writable_path(), (then, then))
        assert _RENEW()["renewed"] is renewed and len(asked) == renewed, hours
    assert su.symbols() == ["AAPL", "ANT"]
    assert _RENEW()["renewed"] is False and len(asked) == 1                                            # the build, after the chart's prices
    os.remove(su.writable_path())
    assert _RENEW()["renewed"] is True and su.symbols() == ["AAPL", "ANT"]                             # none on the volume yet


@pytest.mark.parametrize("why", ["no answer", "an error"])
def test_a_night_without_the_vendor_keeps_the_list_in_hand(monkeypatch, caplog, why):
    import os
    _market(monkeypatch, None, [], held=["AAPL", "MSFT"])
    os.utime(su.writable_path(), (0, 0))
    if why == "an error":
        monkeypatch.setattr(su, "build_and_save", lambda: 1 / 0)
    got = _RENEW()
    assert got["renewed"] is got["ok"] is False and su.symbols() == ["AAPL", "MSFT"]
    assert got["reason"] == ("reference_empty" if why == "no answer" else "ZeroDivisionError: division by zero")
    assert "the list in hand stays" in caplog.text
