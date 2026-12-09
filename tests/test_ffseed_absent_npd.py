"""The device seed names the index names every intraday ask of answers `no_provider_data`, so a typed index name is
answered on the device, as the server answers it, all session.

MEASURED 2026-12-08 (fair A/B, owner-board-trace typed stage): of 22 typed tickers that missed 60 ms, 4 were index names
of the search universe (IXFTR DJIEU NQHKN KIXTR, Massive market=indices) that the server answered
`{"bars": [], "no_data": true, "reason": "no_provider_data"}` at 5m and 60m, after a round trip.

WHAT THE SERVER DOES (routers/bars `_serve_bars_impl`, bars_fetch `_do_cold_fetch`): the live stock path finds nothing
stored, asks the stock providers (Massive, FMP, yfinance) for the bare name, and a clean empty answer is negative-cached
and answered `no_provider_data`. For most symbols that is a fact about one fetch (WRBPF answered it at 60m with 5m rows
held: a thin name whose 15m bars were stale), so only index names are candidates: the stock providers are asked for a
bare index name, and no session's trading changes that.

⛔ FAIL CLOSED (routers/bars.no_provider_data_intraday_symbols): a name the active universe holds (COMP, BFLY, DJT are
index names AND listed securities), one another branch answers (an alias, a routed cash index, a dead record), one the
store holds ANY row of (any timeframe, D included), is never listed; and the night's proof, the server's own cold-fetch
verdict (`bars_fetch.cold_fetch_finds_none`) on a sample at 5 / 15 / 30 / 60, withholds the whole list on one
counterexample and gives no list without enough clean proofs.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars
from api.services import bars_fetch, ffseed
from tests.test_bars_cold_negative_cache import env  # noqa: F401 - the real request path, the network edge stubbed
from tests.test_ffseed import _ALL, _fake_read, _sixty_session_grid_day, _trading_days

ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


def _build(**kw):
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
             for s in ("AAA", "BBB")}
    table[("AAA", "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    kw.setdefault("absent", lambda asof, syms: ["GONE"])
    kw.setdefault("delisted", lambda active: ["DEADCO"])
    return ffseed.build(tfs=["60", "D"], symbols=["AAA", "BBB", "GONE"], asof=ASOF, read=_fake_read(table),
                        now=NOW, min_symbols=1, complete=_ALL, **kw)["manifest"]


# ---- the producer (ffseed.build) ---------------------------------------------------------------------------------

def test_the_absent_list_names_the_no_provider_data_symbols_apart_under_the_servers_own_reason():
    asked = []
    m = _build(ext_symbols=["EXTA"], no_provider_data=lambda taken: asked.append(set(taken)) or ["IDXA", "idxb"])
    assert m["absent"] == {"asof": "2026-11-18", "tfs": ["5", "15", "30", "60"], "symbols": ["GONE"],
                           "reasons": {"delisted": ["DEADCO"], "no_provider_data": ["IDXA", "IDXB"]}}
    assert bars_fetch.NO_PROVIDER_DATA_REASON == "no_provider_data"
    # asked once, with every symbol it must never name: the universe, the ext universe, the plain list, the delisted list
    assert asked == [{"AAA", "BBB", "GONE", "EXTA", "DEADCO"}]


def test_a_symbol_of_the_universe_a_pack_the_plain_list_or_another_reason_is_never_listed():
    m = _build(ext_symbols=["EXTA"], no_provider_data=lambda taken: ["AAA", "BBB", "EXTA", "GONE", "DEADCO", "IDXA"])
    assert m["absent"]["reasons"] == {"delisted": ["DEADCO"], "no_provider_data": ["IDXA"]}
    m = _build(ext_symbols=["EXTA"], delisted=lambda a: [], no_provider_data=lambda taken: ["AAA", "EXTA"])
    assert "reasons" not in m["absent"], "nothing left to name: no field, never an empty one"


def test_by_default_nothing_is_listed_without_the_active_universe(monkeypatch):
    called = []
    monkeypatch.setattr(ffseed, "_default_npd", lambda asof: (lambda taken: called.append(asof) or ["IDXA"]))
    m = _build(delisted=lambda a: [])                   # no ext universe: an index name may be a listed security
    assert "reasons" not in m["absent"] and called == []
    m = _build(ext_symbols=["EXTA"], delisted=lambda a: [])   # CONTROL: with it, the default asks (seeded by the as-of)
    assert m["absent"]["reasons"] == {"no_provider_data": ["IDXA"]} and called == [ASOF]


def test_no_field_on_any_doubt_and_the_rest_is_published_without_it(monkeypatch):
    def boom(taken):
        raise RuntimeError("reference feed down")
    for npd in (boom, lambda t: None, lambda t: []):
        m = _build(ext_symbols=["EXTA"], no_provider_data=npd)
        assert m["absent"]["symbols"] == ["GONE"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    # a delisted list that fails leaves the no_provider_data list standing (one reason's error is its own)
    m = _build(ext_symbols=["EXTA"], delisted=boom, no_provider_data=lambda t: ["IDXA"])
    assert m["absent"]["reasons"] == {"no_provider_data": ["IDXA"]}
    assert "absent" not in _build(ext_symbols=["EXTA"], absent=lambda asof, syms: None, no_provider_data=lambda t: ["IDXA"])
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "0")
    assert _build(ext_symbols=["EXTA"], no_provider_data=lambda t: ["IDXA"])["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "1")
    assert _build(ext_symbols=["EXTA"], no_provider_data=lambda t: ["IDXA"])["absent"]["reasons"]["no_provider_data"] == ["IDXA"]


def test_the_default_takes_its_candidates_from_the_search_universes_index_rows(monkeypatch):
    from api.services import massive, ticker_search_index as tsi
    monkeypatch.setattr(massive, "list_reference_tickers", lambda active=True, market="stocks", **k: (
        [{"ticker": "I:IDXA", "name": "An Index"}, {"ticker": "I:BRK.X"}, {"ticker": ""}, {"ticker": "IDXB"}]
        if market == "indices" else []))
    assert [s for s, _r in tsi.reference_index_rows()] == ["IDXA", "BRK-X", "IDXB"]
    seen = {}

    def npd(candidates, exclude=(), **kw):
        seen.update(c=list(candidates), ex=set(exclude), kw=kw)
        return ["IDXA"]
    monkeypatch.setattr(bars, "no_provider_data_intraday_symbols", npd)
    assert ffseed._default_npd(ASOF)({"AAA"}) == ["IDXA"]
    assert seen == {"c": ["IDXA", "BRK-X", "IDXB"], "ex": {"AAA"}, "kw": {"seed": "2026-11-18"}}


# ---- the one decision (routers/bars.no_provider_data_intraday_symbols) ------------------------------------------------

@pytest.fixture
def store(tmp_path, monkeypatch):
    """A REAL throwaway bars store (the worker's, where the nightly pass runs)."""
    from api.services import bars_sqlite, delisted_registry
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: None)
    yield bars_sqlite
    bars_sqlite.bump_db_epoch()


def _none(calls=None):
    def v(sym, tf, n):
        if calls is not None:
            calls.append((sym, tf))
        return True
    return v


def test_only_names_the_live_stock_path_answers_and_the_store_holds_nothing_of_are_listed(store, monkeypatch):
    from api.services import delisted_registry
    row = {"t": "2026-11-17", "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0, "v": 100}
    store.put_bars("DONLY", "D", [row], date_tf=True)                       # D rows only: the providers carry it
    store.put_bars("FIVE", "5", [{"t": 1763485200, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])   # WRBPF's shape
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: {"ticker": s, "provider_symbol": s, "delisted_date": "2020-01-02",
                                                                 "last_date": "2020-01-02"} if s == "DEADIDX" else None)
    cands = ["IDXA", "idxb", "SPX", "^VIX", "UCTA5", "DEADIDX", "DONLY", "FIVE", "TAKEN", "IDXC"]
    calls = []
    got = bars.no_provider_data_intraday_symbols(cands, ["taken"], sample=3, min_clean=3, verdict=_none(calls))
    # SPX: a routed cash index; ^VIX: renamed by the index alias; UCTA5: a breadth series; DEADIDX: a dead record (the
    # delisted branch answers it); DONLY / FIVE: the store holds rows; TAKEN: the caller's universe
    assert got == ["IDXA", "IDXB", "IDXC"]
    assert sorted({s for s, _ in calls}) == ["IDXA", "IDXB", "IDXC"], "the sample is drawn from the listed names"
    assert sorted({tf for _, tf in calls}) == ["15", "30", "5", "60"], "proved at every timeframe the claim covers"


def test_a_store_that_cannot_be_read_lists_nothing(store, monkeypatch):
    def boom(t, tf):
        raise RuntimeError("store unreadable")
    monkeypatch.setattr(bars_fetch._sqlite, "get_last_ts", boom)
    assert bars.no_provider_data_intraday_symbols(["IDXA"], sample=1, min_clean=1, verdict=_none()) == []


def test_one_counterexample_withholds_the_whole_list_and_too_few_proofs_give_no_list(store):
    names = [f"IDX{c}" for c in "ABCDEFGH"]
    ok = bars.no_provider_data_intraday_symbols(names, sample=8, min_clean=8, verdict=_none())
    assert ok == names, "CONTROL: every sampled name proved, the list stands"
    rows_at_60 = lambda s, tf, n: False if (s, tf) == ("IDXE", "60") else True        # noqa: E731
    assert bars.no_provider_data_intraday_symbols(names, sample=8, min_clean=1, verdict=rows_at_60) is None
    faults = lambda s, tf, n: None if s in ("IDXA", "IDXB") else True                  # noqa: E731
    assert bars.no_provider_data_intraday_symbols(names, sample=8, min_clean=6, verdict=faults) == names
    assert bars.no_provider_data_intraday_symbols(names, sample=8, min_clean=7, verdict=faults) is None
    boom = lambda s, tf, n: (_ for _ in ()).throw(RuntimeError("x"))                    # noqa: E731
    assert bars.no_provider_data_intraday_symbols(names, sample=8, min_clean=1, verdict=boom) is None
    # the sample moves with the seed (a new one each night), and is the same for the same seed
    def pick(seed):
        c = []
        bars.no_provider_data_intraday_symbols(names, seed=seed, sample=2, min_clean=2, verdict=_none(c))
        return sorted({s for s, _ in c})
    assert pick("2026-11-18") == pick("2026-11-18") and len(pick("2026-11-18")) == 2
    assert len({tuple(pick(d)) for d in ("2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20")}) > 1


# ---- the mirror: the verdict the list is proved with IS the condition the handler answers by -------------------------

def test_the_verdict_agrees_with_the_real_handler_at_every_timeframe_the_claim_covers(env):  # noqa: F811
    """Through the real request path (`serve_bars` -> the cold branch -> `_do_cold_fetch` -> the real provider functions,
    the network edge stubbed): where `cold_fetch_finds_none` says True, the handler's answer once its fetch has landed is
    the no-data the device paints, `reason: "no_provider_data"`."""
    import json
    for tf in ffseed.GATED_TFS:
        assert bars_fetch.cold_fetch_finds_none("IDXNAME", tf) is True, tf
        r = bars.serve_bars("IDXNAME", tf=tf, bars=600, since="", to="")
        env.pool.drain()
        r = bars.serve_bars("IDXNAME", tf=tf, bars=600, since="", to="")
        body = json.loads(r.body)
        assert (r.status_code, body.get("bars"), body.get("no_data"), body.get("reason")) == \
            (200, [], True, bars_fetch.NO_PROVIDER_DATA_REASON), (tf, r.status_code, body)


def test_the_verdict_is_no_proof_on_a_fault_and_false_on_rows(env, monkeypatch):  # noqa: F811
    import httpx
    req = httpx.Request("GET", "https://api.massive.com/v2/aggs/ticker/X")
    env.set_massive(httpx.HTTPStatusError("500", request=req, response=httpx.Response(500, request=req)))
    assert bars_fetch.cold_fetch_finds_none("IDXNAME", "5") is None, "an outage is no proof of 'none'"
    env.set_massive({"results": []})
    assert bars_fetch.cold_fetch_finds_none("IDXNAME", "5") is True, "CONTROL"
    # the chain answered rows (whatever their age): no proof of "none"
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", lambda t, tf, n: [{"t": 1763485200, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    assert bars_fetch.cold_fetch_finds_none("IDXNAME", "5") is False
    assert env.writes == [], "the verdict stores nothing"
    assert not bars_fetch.cold_negative("IDXNAME", "5"), "...and caches nothing"
