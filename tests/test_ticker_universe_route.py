"""`/api/ticker-universe`: the cap universe the chart's symbol search knows at the keystroke (2026-11-27).

The list `/api/ticker-search` scans, open to every caller like that route, never UCT's breadth rows, and versioned so a
client cache of an older list is replaced.
"""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import ticker_search


def _client():
    app = FastAPI()
    app.include_router(ticker_search.router)
    return TestClient(app)


def test_the_universe_is_the_list_ticker_search_scans_sorted_and_versioned():
    r = _client().get("/api/ticker-universe")
    assert r.status_code == 200
    body = r.json()
    assert body["symbols"] == ticker_search._UNIVERSE
    assert body["symbols"] == sorted(body["symbols"])
    assert len(body["symbols"]) > 1000
    assert isinstance(body["v"], str) and len(body["v"]) == 12
    assert "public" in r.headers.get("cache-control", "")


def test_no_breadth_measures_in_the_universe():
    syms = _client().get("/api/ticker-universe").json()["symbols"]
    assert not [s for s in syms if s.startswith("UCTA")], "UCT breadth rows must never reach the open list"


def test_the_version_names_the_list():
    a = ticker_search._universe_version()
    saved = ticker_search._UNIVERSE_VERSION
    try:
        ticker_search._UNIVERSE_VERSION = None
        ticker_search._UNIVERSE.append("ZZZZTEST")
        assert ticker_search._universe_version() != a, "a changed list kept its version: a client would keep the old one"
    finally:
        ticker_search._UNIVERSE.remove("ZZZZTEST")
        ticker_search._UNIVERSE_VERSION = saved


def test_every_search_names_the_universe_version_so_a_browser_copy_can_refresh():
    c = _client()
    v = c.get("/api/ticker-universe").json()["v"]
    r = c.get("/api/ticker-search?q=AAPL&limit=3")
    assert r.status_code == 200
    assert r.headers.get("x-ticker-universe") == v


def test_an_in_process_call_still_works_without_a_response():
    out = ticker_search.ticker_search(q="AAPL", limit=3, type="", uct_session=None)
    assert "results" in out



def test_pop_ranks_each_symbol_by_the_search_index_dollar_volume(monkeypatch):
    """(2026-11-28, zero-network plan 1.4) `pop` is aligned with `symbols`: 1 = the busiest, 0 = no number. The browser
    ranks the typed text's completions by it (lib/tickerUniverse rankedCompletions) to warm the likeliest before Enter."""
    from api.services import ticker_search_index as tsi
    syms = ticker_search._UNIVERSE
    a, b, c = syms[0], syms[1], syms[2]
    monkeypatch.setattr(tsi, "_LIQ", {a: 5.0e6, b: 9.0e9, c: 1.0e8})
    body = _client().get("/api/ticker-universe").json()
    pop = body["pop"]
    assert len(pop) == len(body["symbols"])
    assert dict(zip(body["symbols"], pop))[b] == 1
    assert dict(zip(body["symbols"], pop))[c] == 2
    assert dict(zip(body["symbols"], pop))[a] == 3
    assert sum(1 for r in pop if r) == 3, "a symbol with no dollar volume ranks 0 (unknown), never a made-up rank"


def test_pop_is_additive_without_a_liquidity_map(monkeypatch):
    from api.services import ticker_search_index as tsi
    monkeypatch.setattr(tsi, "_LIQ", {})
    body = _client().get("/api/ticker-universe").json()
    assert body["pop"] == [0] * len(body["symbols"])
    assert body["symbols"] == ticker_search._UNIVERSE


# (2026-11-28) the common shares of the search index, by Massive's RAW type: the speed rig's ticker pool
def test_common_stocks_are_the_raw_cs_and_adrc_rows_and_wait_for_the_new_layout(monkeypatch):
    from api.services import ticker_search_index as tsi
    rows = [{"sym": s, "name": "", "name_lc": "", "type": "stock", "exch": e, "mt": mt}
            for s, e, mt in (("AAA", "NYSE", "CS"), ("BBB", "NASDAQ", "ADRC"), ("CCCW", "NASDAQ", "WARRANT"),
                             ("DDD-U", "NYSE", "UNIT"), ("EEE-PA", "NYSE", "PFD"), ("FFF", "NASDAQ", "RIGHT"),
                             ("GGG", "", None), ("HHH", "NYSE Arca", "ETF"))]
    monkeypatch.setattr(tsi, "_INDEX", rows)
    monkeypatch.setattr(tsi, "_BUILT_AT", 123.0)
    monkeypatch.setattr(tsi, "_SNAP_V", tsi.SNAPSHOT_V)
    monkeypatch.setattr(tsi, "_COMMON_CACHE", {"key": None, "body": None, "ready": False})
    body = _client().get("/api/ticker-universe/common-stocks").json()
    assert body["ready"] is True and body["rows"] == [["AAA", "NYSE"], ["BBB", "NASDAQ"]], body
    assert body["other"] == ["CCCW", "DDD-U", "EEE-PA", "FFF", "HHH"], "an untyped row (GGG) is not POSITIVELY another type"
    # a unit, a warrant, a right, a preferred, an untyped fallback row and a fund are each left out (above); an index
    # loaded from an older snapshot (no raw types) answers not ready, never its "stock" rows
    r = _client().get("/api/ticker-universe/common-stocks")
    assert "s-maxage=3600" in r.headers["cache-control"]
    monkeypatch.setattr(tsi, "_SNAP_V", 1)
    r = _client().get("/api/ticker-universe/common-stocks")
    assert r.json() == {"ready": False, "built_at": 123.0, "count": 0, "rows": [], "other": []}, r.json()
    assert r.headers["cache-control"] == "no-store", "a not-ready answer was made cacheable"


def test_common_stocks_bytes_are_built_once_per_index_build(monkeypatch):
    from api.services import ticker_search_index as tsi
    calls = []
    real = tsi.common_stocks
    monkeypatch.setattr(tsi, "common_stocks", lambda: (calls.append(1), real())[1])
    monkeypatch.setattr(tsi, "_INDEX", [{"sym": "AAA", "name": "", "name_lc": "", "type": "stock", "exch": "NYSE", "mt": "CS"}])
    monkeypatch.setattr(tsi, "_SNAP_V", tsi.SNAPSHOT_V)
    monkeypatch.setattr(tsi, "_BUILT_AT", 1.0)
    monkeypatch.setattr(tsi, "_COMMON_CACHE", {"key": None, "body": None, "ready": False})
    a = tsi.common_stocks_encoded()
    b = tsi.common_stocks_encoded()
    assert a == b and len(calls) == 1, "the answer was rebuilt for a second hit of the same build"
    monkeypatch.setattr(tsi, "_BUILT_AT", 2.0)   # a new build
    tsi.common_stocks_encoded()
    assert len(calls) == 2, "a new build kept the old answer"


def test_a_snapshot_round_trip_keeps_the_raw_type(monkeypatch, tmp_path):
    from api.services import ticker_search_index as tsi
    monkeypatch.setattr(tsi, "_SNAP_PATH", str(tmp_path / "idx.json"))
    monkeypatch.setattr(tsi, "_collect_rows", lambda: [{"sym": "AAA", "name": "A", "type": "stock", "exch": "NYSE", "mt": "CS"},
                                                       {"sym": "BBB", "name": "B", "type": "stock", "exch": "NYSE", "mt": "WARRANT"}])
    monkeypatch.setattr(tsi, "_INDEX", [])
    monkeypatch.setattr(tsi, "_BY_SYM", {})
    assert tsi.build_index() == 2
    monkeypatch.setattr(tsi, "_INDEX", [])
    monkeypatch.setattr(tsi, "_SNAP_V", 0)
    assert tsi._load_snapshot() is True
    assert tsi._SNAP_V == tsi.SNAPSHOT_V
    assert tsi.common_stocks()["rows"] == [["AAA", "NYSE"]]


# (2026-11-29) the ETFs of the search index: the chart search completes ETF text locally (GLD before GLDD)
def test_etfs_are_the_index_rows_typed_etf_sorted_and_not_cached_until_ready(monkeypatch):
    from api.services import ticker_search_index as tsi
    rows = [{"sym": s, "name": "", "name_lc": "", "type": t, "exch": e}
            for s, t, e in (("SLV", "etf", "NYSE Arca"), ("GLDD", "stock", "NASDAQ"), ("GLD", "etf", "NYSE Arca"), ("SPX", "index", ""))]
    monkeypatch.setattr(tsi, "_INDEX", rows)
    monkeypatch.setattr(tsi, "_BUILT_AT", 7.0)
    monkeypatch.setattr(tsi, "_SNAP_V", tsi.SNAPSHOT_V)
    monkeypatch.setattr(tsi, "_ETF_CACHE", {"key": None, "body": None, "ready": False})
    r = _client().get("/api/ticker-universe/etfs")
    assert r.json() == {"ready": True, "built_at": 7.0, "count": 2, "rows": [["GLD", "NYSE Arca"], ["SLV", "NYSE Arca"]]}, r.json()
    assert "s-maxage=3600" in r.headers["cache-control"]
    monkeypatch.setattr(tsi, "_INDEX", [])
    monkeypatch.setattr(tsi, "_ETF_CACHE", {"key": None, "body": None, "ready": False})
    r = _client().get("/api/ticker-universe/etfs")
    assert r.json()["ready"] is False and r.headers["cache-control"] == "no-store", "an empty index answer was made cacheable"
    # (review of #3159) an older snapshot layout, and an index holding no ETF row, are NOT ready (never cached)
    for snap, idx in ((1, rows), (tsi.SNAPSHOT_V, [r for r in rows if r["type"] != "etf"])):
        monkeypatch.setattr(tsi, "_SNAP_V", snap)
        monkeypatch.setattr(tsi, "_INDEX", idx)
        monkeypatch.setattr(tsi, "_ETF_CACHE", {"key": None, "body": None, "ready": False})
        r = _client().get("/api/ticker-universe/etfs")
        assert r.json()["ready"] is False and r.json()["count"] == 0 and r.headers["cache-control"] == "no-store", (snap, r.json())
