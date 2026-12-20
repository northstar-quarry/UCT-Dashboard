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
_REAL_NEVER_TRADED = bars_fetch.delisted_never_traded_after
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


#: tonight's whole reference (ticker_search_index.fresh_reference): COMP is an index name AND a listed stock, OLDIDX a
#: delisted security's name
REF = {"indices": [("IDXA", {}), ("IDXB", {}), ("COMP", {}), ("OLDIDX", {})], "active": {"COMP", "AAA"},
       "inactive": {"OLDIDX"}}


@pytest.fixture(autouse=True)
def _never_traded(monkeypatch):
    """The worker store's witness for a dead name (bars_fetch.delisted_never_traded_after), held fixed per test."""
    monkeypatch.setattr(bars_fetch, "delisted_never_traded_after", lambda s: True)


def _build(**kw):
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
             for s in ("AAA", "BBB")}
    table[("AAA", "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    kw.setdefault("absent", lambda asof, syms: ["GONE"])
    kw.setdefault("delisted", lambda active: ["DEADCO"])
    kw.setdefault("reference", lambda: REF)
    return ffseed.build(tfs=["60", "D"], symbols=["AAA", "BBB", "GONE"], asof=ASOF, read=_fake_read(table),
                        now=NOW, min_symbols=1, complete=_ALL, **kw)["manifest"]


# ---- the producer (ffseed.build) ---------------------------------------------------------------------------------

def test_the_absent_list_names_the_no_provider_data_symbols_apart_under_the_servers_own_reason():
    asked = []
    m = _build(ext_symbols=["EXTA"], no_provider_data=lambda taken: asked.append(set(taken)) or ["IDXA", "idxb"])
    assert m["absent"] == {"asof": "2026-11-18", "tfs": ["5", "15", "30", "60", "1"], "symbols": ["GONE"],
                           "reasons": {"delisted": ["DEADCO"], "no_provider_data": ["IDXA", "IDXB"]},
                           "allSession": {"delisted": ["DEADCO"], "no_provider_data": ["IDXA", "IDXB"]}}
    assert bars_fetch.NO_PROVIDER_DATA_REASON == "no_provider_data"
    # asked once, with every symbol it must never name: the universe, the ext universe, the plain list, the delisted
    # list, and every name tonight's reference lists in ANY other market, active or delisted
    assert asked == [{"AAA", "BBB", "GONE", "EXTA", "DEADCO", "COMP", "OLDIDX"}]


def test_a_symbol_of_the_universe_a_pack_the_plain_list_or_another_reason_is_never_listed():
    m = _build(ext_symbols=["EXTA"], no_provider_data=lambda taken: ["AAA", "BBB", "EXTA", "GONE", "DEADCO", "IDXA",
                                                                       "COMP", "OLDIDX"])
    assert m["absent"]["reasons"] == {"delisted": ["DEADCO"], "no_provider_data": ["IDXA"]}
    m = _build(ext_symbols=["EXTA"], delisted=lambda a: [], no_provider_data=lambda taken: ["AAA", "EXTA"])
    assert "reasons" not in m["absent"] and "allSession" not in m["absent"], "nothing left to name: no field"


def test_by_default_nothing_is_listed_without_the_active_universe(monkeypatch):
    called = []
    monkeypatch.setattr(ffseed, "_default_npd", lambda asof, ref: (lambda taken: called.append((asof, ref)) or ["IDXA"]))
    m = _build(delisted=lambda a: [])                   # no ext universe: an index name may be a listed security
    assert "reasons" not in m["absent"] and called == []
    m = _build(ext_symbols=["EXTA"], delisted=lambda a: [])   # CONTROL: with it, the default asks (seeded by the as-of)
    assert m["absent"]["reasons"] == {"no_provider_data": ["IDXA"]} and called == [(ASOF, REF)]


def test_no_whole_reference_no_index_list_and_no_all_session_claim():
    """FIX 1 (fail closed): a reference not read whole tonight gives no index list at all, and no delisted name is held
    past the plain bound; the delisted list itself (the server's own answer) still stands, at the plain bound."""
    for ref in (lambda: None, lambda: (_ for _ in ()).throw(RuntimeError("reference down"))):
        m = _build(ext_symbols=["EXTA"], no_provider_data=lambda t: ["IDXA"], reference=ref)
        assert m["absent"]["reasons"] == {"delisted": ["DEADCO"]} and "allSession" not in m["absent"]


def test_a_delisted_name_holds_all_session_only_on_both_witnesses(monkeypatch):
    """FIX 2: the web pods answer from their own store (the worker's snapshot merged in + their own fetches), so the
    worker store alone is no proof. All session only when tonight's whole reference lists no ACTIVE security of the name
    AND the worker store holds no trade after its record's last date; otherwise the plain bound."""
    m = _build(ext_symbols=["EXTA"], delisted=lambda a: ["DEADCO", "COMP"], no_provider_data=lambda t: [])
    assert m["absent"]["reasons"] == {"delisted": ["COMP", "DEADCO"]}
    assert m["absent"]["allSession"] == {"delisted": ["DEADCO"]}, "COMP is an active listing tonight (a reused name)"
    for witness in (False, None):
        monkeypatch.setattr(bars_fetch, "delisted_never_traded_after", lambda s, w=witness: w)
        m = _build(ext_symbols=["EXTA"], no_provider_data=lambda t: [])
        assert m["absent"]["reasons"] == {"delisted": ["DEADCO"]} and "allSession" not in m["absent"], witness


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
    # FIX 4: the switch off publishes the list EMPTY (a device replaces what it holds), never just leaves it out
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "0")
    m = _build(ext_symbols=["EXTA"], no_provider_data=lambda t: ["IDXA"])
    assert m["absent"]["reasons"] == {"delisted": ["DEADCO"], "no_provider_data": []}
    assert m["absent"]["allSession"] == {"delisted": ["DEADCO"]}
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "1")
    assert _build(ext_symbols=["EXTA"], no_provider_data=lambda t: ["IDXA"])["absent"]["reasons"]["no_provider_data"] == ["IDXA"]


def test_the_switch_withdraws_the_list_devices_already_hold(monkeypatch):
    """FIX 4: a manifest published BEFORE the switch went off is republished, its packs untouched, with the list
    EMPTY and no all-session entry for it, on the builder's next tick; on again: nothing is touched."""
    import json
    from api.services import data_sync
    held = {"kind": "x", "build": "20261118T000000Z", "tfs": {"60": {"key": "k"}},
            "absent": {"asof": "2026-11-18", "tfs": ["5"], "symbols": ["GONE"],
                       "reasons": {"delisted": ["DEADCO"], "no_provider_data": ["IDXA"]},
                       "allSession": {"no_provider_data": ["IDXA"]}}}
    puts = []
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: json.loads(json.dumps(held)))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append((k, json.loads(b))) or True)
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "1")
    assert ffseed.withdraw_npd_if_off() is None and puts == [], "CONTROL: switch on, nothing touched"
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "0")
    m = ffseed.withdraw_npd_if_off()
    assert puts == [(f"{ffseed.PREFIX}/latest.json", m)]
    assert m["absent"] == {"asof": "2026-11-18", "tfs": ["5"], "symbols": ["GONE"],
                           "reasons": {"delisted": ["DEADCO"], "no_provider_data": []}}
    assert m["tfs"] == held["tfs"] and m["build"] == held["build"]
    # the device side: the republished manifest drops the claim at its next read
    from api.services.ffseed import _publish_manifest  # noqa: F401 - the same body encoding
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: m)
    assert ffseed.withdraw_npd_if_off() is None and len(puts) == 1, "already withdrawn: nothing republished"


def test_every_builder_tick_withdraws_first(monkeypatch):
    """FIX 4 wired: the builder loop's tick runs the withdrawal before anything else, build or no build."""
    from api.services import data_sync, ffseed_onemin
    calls = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "withdraw_npd_if_off", lambda: calls.append("withdraw"))
    monkeypatch.setattr(ffseed, "forced_rebuild_due", lambda now: None)
    monkeypatch.setattr(ffseed, "should_build", lambda now: False)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now: None)
    monkeypatch.setattr(ffseed_onemin, "pass_due", lambda now: None)
    monkeypatch.setattr(ffseed_onemin, "catchup_due", lambda now=None: None)
    assert ffseed.tick(NOW) is None and calls == ["withdraw"]


def test_the_default_takes_its_candidates_from_tonights_whole_reference(monkeypatch):
    from api.services import ticker_search_index as tsi
    listings = {("indices", True): [{"ticker": "I:IDXA", "name": "An Index"}, {"ticker": "I:BRK.X"}, {"ticker": ""},
                                    {"ticker": "IDXB"}, {"ticker": "I:COMP"}],
                ("stocks", True): [{"ticker": "COMP"}, {"ticker": "AAA"}], ("otc", True): [{"ticker": "OTCA"}],
                ("crypto", True): [{"ticker": "X:BTCUSD"}], ("fx", True): [], ("stocks", False): [{"ticker": "OLD.A"}],
                ("otc", False): []}
    ref = tsi.fresh_reference(lambda market, active: listings[(market, active)])
    assert [s for s, _r in ref["indices"]] == ["IDXA", "BRK-X", "IDXB", "COMP"]
    assert ref["active"] == {"COMP", "AAA", "OTCA", "BTCUSD"} and ref["inactive"] == {"OLD-A"}
    # any listing not read whole, or an empty stock / OTC listing: no reference at all
    for broken in [("indices", True), ("stocks", True), ("otc", True), ("crypto", True), ("fx", True),
                   ("stocks", False), ("otc", False)]:
        assert tsi.fresh_reference(lambda m, a: None if (m, a) == broken else listings[(m, a)]) is None, broken
    for empty in [("indices", True), ("stocks", True), ("otc", True)]:
        assert tsi.fresh_reference(lambda m, a: [] if (m, a) == empty else listings[(m, a)]) is None, empty
    seen = {}

    def npd(candidates, exclude=(), **kw):
        seen.update(c=list(candidates), ex=set(exclude), kw=kw)
        return ["IDXA"]
    monkeypatch.setattr(bars, "no_provider_data_intraday_symbols", npd)
    assert ffseed._default_npd(ASOF, ref)({"AAA"}) == ["IDXA"]
    assert seen == {"c": ["IDXA", "BRK-X", "IDXB", "COMP"], "ex": {"AAA"}, "kw": {"seed": "2026-11-18"}}


def test_the_whole_listing_is_every_page_now_or_none(monkeypatch):
    """FIX 1: `list_reference_tickers` keeps a part on a failed page (and caches it a day); the complete read answers
    every page or None, and never caches."""
    from api.services import massive

    class Cli:
        _api_key = "k"

        def __init__(self, pages):
            self.pages, self.urls = list(pages), []

        def _get(self, url, timeout=None):
            self.urls.append(url)
            p = self.pages.pop(0)
            if isinstance(p, Exception):
                raise p
            return p
    pg = lambda rows, nxt=None: {"status": "OK", "results": rows, **({"next_url": nxt} if nxt else {})}  # noqa: E731
    cli = Cli([pg([{"ticker": "A"}], "https://n/2?c=1"), pg([{"ticker": "B"}])])
    monkeypatch.setattr(massive, "_get_client", lambda: cli)
    assert massive.list_reference_tickers_complete("otc", False) == [{"ticker": "A"}, {"ticker": "B"}]
    assert "market=otc" in cli.urls[0] and "active=false" in cli.urls[0] and cli.urls[1].startswith("https://n/2?c=1")
    for pages in ([pg([{"ticker": "A"}], "https://n/2"), RuntimeError("page 2 failed")],
                  [pg([{"ticker": "A"}], "https://n/2"), {"status": "ERROR", "results": []}],
                  [pg([], "https://n/2"), pg([], "https://n/3")]):
        monkeypatch.setattr(massive, "_get_client", lambda c=Cli(pages): c)
        assert massive.list_reference_tickers_complete("stocks", True, max_pages=2) is None, pages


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


def test_one_spelling_on_both_sides_and_the_store_read_under_every_spelling(store):
    """FIX 3: a dot and a hyphen spelling of one name are one name: excluded under either, and a store row under either
    keeps it off the list (the store keys the hyphen, Massive the dot, a member types either)."""
    names = ["BRK.X", "idx-y", "IDXZ", "IDXW"]
    assert bars.no_provider_data_intraday_symbols(names, sample=4, min_clean=1, verdict=_none()) ==         ["BRK-X", "IDX-Y", "IDXW", "IDXZ"], "CONTROL"
    got = bars.no_provider_data_intraday_symbols(names, ["brk-x", "IDX.Y"], sample=4, min_clean=1, verdict=_none())
    assert got == ["IDXW", "IDXZ"]
    store.put_bars("IDXZ.A", "5", [{"t": 1763485200, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])
    store.put_bars("IDX-W", "D", [{"t": "2026-11-17", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}], date_tf=True)
    got = bars.no_provider_data_intraday_symbols(["IDXZ-A", "IDX.W", "IDXV"], sample=3, min_clean=1, verdict=_none())
    assert got == ["IDXV"]


def test_the_worker_store_witness_reads_every_spelling_and_fails_closed(store, monkeypatch):
    from api.services import delisted_registry
    rec = {"ticker": "DEAD.A", "last_date": "2026-03-02"}
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: dict(rec) if s.upper() in ("DEAD.A", "DEAD-A") else None)
    assert _REAL_NEVER_TRADED("DEAD.A") is True, "CONTROL: nothing stored after the record"
    store.put_bars("DEAD-A", "D", [{"t": "2026-03-02", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 5}], date_tf=True)
    assert _REAL_NEVER_TRADED("DEAD.A") is True, "the record's own last day is no trade AFTER it"
    store.put_bars("DEAD-A", "D", [{"t": "2026-11-17", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 0}], date_tf=True)
    assert _REAL_NEVER_TRADED("DEAD.A") is True, "a zero-volume ghost print is no trade"
    store.put_bars("DEAD-A", "D", [{"t": "2026-11-18", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 9}], date_tf=True)
    assert _REAL_NEVER_TRADED("DEAD.A") is False, "traded again under the hyphen spelling"
    assert _REAL_NEVER_TRADED("NOREC") is None
    rec["last_date"] = ""
    assert _REAL_NEVER_TRADED("DEAD.A") is None, "no date: doubt"


def test_a_chain_provider_without_a_key_is_no_verdict(monkeypatch, caplog):
    """FIX 5: a provider the chain would skip for want of a key leaves "none" unproved: no verdict, logged."""
    monkeypatch.setattr(bars_fetch, "_cold_fetch_raw", lambda t, tf, n, deep: ([], True))
    monkeypatch.setenv("MASSIVE_API_KEY", "m")
    monkeypatch.setenv("FMP_API_KEY", "f")
    assert bars_fetch.cold_fetch_finds_none("IDXA", "5") is True, "CONTROL: every provider configured"
    for var, name in (("FMP_API_KEY", "fmp"), ("MASSIVE_API_KEY", "massive")):
        monkeypatch.setenv(var, " ")
        caplog.clear()
        assert bars_fetch.cold_fetch_finds_none("IDXA", "5") is None, var
        assert name in caplog.text and "not configured" in caplog.text
        monkeypatch.setenv(var, "x")


# ---- the mirror: the verdict the list is proved with IS the condition the handler answers by -------------------------

def test_the_verdict_agrees_with_the_real_handler_at_every_timeframe_the_claim_covers(env, monkeypatch):  # noqa: F811
    """Through the real request path (`serve_bars` -> the cold branch -> `_do_cold_fetch` -> the real provider functions,
    the network edge stubbed): where `cold_fetch_finds_none` says True, the handler's answer once its fetch has landed is
    the no-data the device paints, `reason: "no_provider_data"`."""
    import json
    # the fixture runs with FMP unset (each provider's edge stubbed); the key check is FIX 5's own test
    monkeypatch.setattr(bars_fetch, "cold_chain_unconfigured", lambda: [])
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
    monkeypatch.setattr(bars_fetch, "cold_chain_unconfigured", lambda: [])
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
