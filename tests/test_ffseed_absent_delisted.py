"""The device seed names the DELISTED symbols, so a typed dead ticker is answered on the device, as the server answers it.

MEASURED 2026-12-08 (packs-coverage builder, PR #4314): of 162 chart switches the device held nothing for, 40 (20
symbols) were registered dead entities. Every intraday ask of one is answered by the server with
`{"bars": [], "no_data": true, "reason": "delisted"}` (`bars_fetch._get_delisted_bars_response`), and the chart's note
for that reason is its own sentence ("X was delisted..."). The switch waited a round trip for it.

The nightly build lists them in `latest.json` as `absent.reasons = {"delisted": [...]}` (ffseed._absent_reasons), from
the ONE place that knows which symbols the server answers so (`routers/bars.delisted_intraday_symbols`: the registry's
resolvable symbols, through every door `get_bars` / `serve_bars` pass before the delisted branch, in their order).

⛔ FAIL CLOSED. A dead record for a symbol that trades again (the registry goes stale: an exchange reuses symbols all the
time, tests/test_bars_delisted_registry_live_reuse.py) must never be claimed: the build lists nothing of its own
universe (with the ext universe, the active reference feed) or of its packs, and by default nothing at all when it does
not know the active universe. Any error, the switch off, or no `absent` list: no field.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import orjson
import pytest

from api.routers import bars
from api.services import delisted_registry, ffseed, ffseed_format as fmt
from tests.test_ffseed import _ALL, _fake_read, _sixty_session_grid_day, _trading_days

ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


@pytest.fixture(autouse=True)
def _no_index_names(monkeypatch):
    """(2026-12-08) The build's other reason list (no_provider_data, tests/test_ffseed_absent_npd.py) reads the provider's
    reference feed by default: here no whole reference is read (no index list, no all-session claim: the delisted list
    stands at the plain bound), so these builds stay off the network."""
    monkeypatch.setattr(ffseed, "_fresh_reference", lambda: None)


def _build(**kw):
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
             for s in ("AAA", "BBB")}
    table[("AAA", "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    kw.setdefault("absent", lambda asof, syms: ["GONE"])
    return ffseed.build(tfs=["60", "D"], symbols=["AAA", "BBB", "GONE"], asof=ASOF, read=_fake_read(table),
                        now=NOW, min_symbols=1, complete=_ALL, **kw)["manifest"]


# ---- the producer (ffseed.build) ---------------------------------------------------------------------------------

def test_the_absent_list_names_the_delisted_symbols_apart_under_the_servers_own_reason():
    asked = []
    m = _build(ext_symbols=["EXTA"], delisted=lambda active: asked.append(set(active)) or ["DEADCO", "oldco"])
    assert m["absent"] == {"asof": "2026-11-18", "tfs": ["5", "15", "30", "60", "1"], "symbols": ["GONE"],
                           "reasons": {"delisted": ["DEADCO", "OLDCO"]}}
    # the key IS the server's spelling of the reason (one constant: the answer and the list)
    assert delisted_registry.NO_DATA_REASON == "delisted"
    assert asked == [{"AAA", "BBB", "GONE", "EXTA"}], "asked once, with every symbol of the build's universe"


def test_a_symbol_of_the_builds_universe_or_of_a_pack_is_never_listed_delisted():
    # a registry record for AAA (the 60m pack holds it), BBB (the universe), EXTA (the ext universe: the active
    # reference feed): a dead record for a symbol that trades again is the server's to answer, never the device's
    m = _build(ext_symbols=["EXTA"], delisted=lambda active: ["AAA", "BBB", "EXTA", "DEADCO"])
    assert m["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    m = _build(ext_symbols=["EXTA"], delisted=lambda active: ["AAA", "EXTA"])
    assert "reasons" not in m["absent"], "nothing left to name: no field, never an empty one"


def test_by_default_nothing_is_listed_without_the_active_universe(monkeypatch):
    called = []
    monkeypatch.setattr(bars, "delisted_intraday_symbols", lambda ex: called.append(set(ex)) or ["DEADCO"])
    m = _build()                                        # no ext universe: the build knows only the device universe
    assert "reasons" not in m["absent"] and called == []
    m = _build(ext_symbols=["EXTA"])                    # CONTROL: with it, the default asks the router
    assert m["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    assert called == [{"AAA", "BBB", "GONE", "EXTA"}]


def test_no_field_on_any_doubt_and_the_absent_list_is_published_without_it(monkeypatch):
    def boom(active):
        raise RuntimeError("registry down")
    for d in (boom, lambda active: None, lambda active: []):
        m = _build(ext_symbols=["EXTA"], delisted=d)
        assert m["absent"]["symbols"] == ["GONE"] and "reasons" not in m["absent"]
    # no proof of the plain list: no `absent` at all, so no delisted list either
    assert "absent" not in _build(ext_symbols=["EXTA"], absent=lambda asof, syms: None, delisted=lambda a: ["DEADCO"])
    monkeypatch.setenv("FFSEED_ABSENT_DELISTED", "0")
    assert "reasons" not in _build(ext_symbols=["EXTA"], delisted=lambda a: ["DEADCO"])["absent"]
    monkeypatch.setenv("FFSEED_ABSENT_DELISTED", "1")
    assert _build(ext_symbols=["EXTA"], delisted=lambda a: ["DEADCO"])["absent"]["reasons"] == {"delisted": ["DEADCO"]}


def test_a_symbol_the_server_answers_delisted_is_in_no_intraday_pack_and_is_named_delisted(monkeypatch):
    """(2026-12-09) The device never draws bars where the server answers "delisted": a universe symbol the server's own
    rule answers so (`routers/bars.delisted_intraday_among`) is in no intraday pack, whatever proof its stored rows
    have (here the 60m is proven complete), and is named under `absent.reasons.delisted` (the device says what the
    server says). Its daily pack is untouched. On any doubt (the read throws) the packs are built as before."""
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
             for s in ("AAA", "BBB")}
    for s in ("AAA", "BBB"):
        table[(s, "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    asked = []

    def run(served, **kw):
        out = ffseed.build(tfs=["60", "D"], symbols=["AAA", "BBB", "GONE"], asof=ASOF, read=_fake_read(table),
                           now=NOW, min_symbols=1, complete=_ALL, absent=lambda asof, syms: ["GONE"],
                           ext_symbols=["EXTA"], served_delisted=served, trades_after=kw.pop("trades_after", None)
                           or (lambda s: False),
                           delisted=lambda active: [s for s in ("AAA", "DEADCO") if s not in active], **kw)
        return out["manifest"], {tf: sorted(fmt.read_trailer(b)["symbols"]) for tf, b in out["packs"].items()}
    m, packs = run(lambda syms: asked.append(list(syms)) or ["aaa"])
    assert asked == [["AAA", "BBB", "EXTA", "GONE"]], "asked once, with the build's whole universe"
    assert packs["60"] == ["BBB"] and packs["D"] == ["AAA", "BBB"]
    assert m["absent"]["reasons"] == {"delisted": ["AAA", "DEADCO"]}
    # (review of #4345) this store holds an intraday trade after the record's last day: stays packed, never named
    m, packs = run(lambda syms: ["AAA"], trades_after=lambda s: s == "AAA")
    assert packs["60"] == ["AAA", "BBB"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}

    def doubt(s):
        raise RuntimeError("store down")
    m, packs = run(lambda syms: ["AAA"], trades_after=doubt)
    assert packs["60"] == ["AAA", "BBB"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    # CONTROL: the server answers it live -> packed, never named (the reviewed universe exclusion stands)
    m, packs = run(lambda syms: [])
    assert packs["60"] == ["AAA", "BBB"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}

    def boom(syms):
        raise RuntimeError("registry down")
    m, packs = run(boom)
    assert packs["60"] == ["AAA", "BBB"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}
    monkeypatch.setenv("FFSEED_UNPACK_DELISTED", "0")
    m, packs = run(lambda syms: ["AAA"])
    assert packs["60"] == ["AAA", "BBB"] and m["absent"]["reasons"] == {"delisted": ["DEADCO"]}


def test_delisted_intraday_among_is_the_listed_rule_over_the_given_symbols(monkeypatch):
    rec = {"ticker": "X", "provider_symbol": "X", "delisted_date": "2020-01-02", "last_date": "2020-01-02"}
    monkeypatch.setattr(delisted_registry, "resolvable", lambda: ["CPRX", "UCTA5", "LIVE", "OTHER"])
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: None if s == "LIVE" else dict(rec, ticker=s))
    # OTHER: delisted but not asked; UCTA5: a breadth series (another door); LIVE: no record; ZZZ: not in the registry
    assert bars.delisted_intraday_among(["cprx", "UCTA5", "LIVE", "ZZZ"]) == ["CPRX"]
    assert bars.delisted_intraday_among(["CPRX", "UCTA5", "LIVE", "OTHER"]) ==         [s for s in bars.delisted_intraday_symbols() if s in ("CPRX", "UCTA5", "LIVE", "OTHER")]


# ---- the one source (routers/bars.delisted_intraday_symbols) --------------------------------------------------------

def test_only_symbols_every_door_hands_to_the_delisted_branch_are_listed(monkeypatch):
    rec = {"ticker": "X", "provider_symbol": "X", "delisted_date": "2020-01-02", "last_date": "2020-01-02"}
    cands = ["CPRX", "UCTA5", "BTCUSD", "^VIX", "CBOE:VIX", "LIVE", "BOOM", "TAKEN"]
    monkeypatch.setattr(delisted_registry, "resolvable", lambda: list(cands))
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: None if s == "LIVE" else dict(rec, ticker=s))
    real_screener = bars.is_screener_symbol

    def screener(t):
        if t == "BOOM":
            raise RuntimeError("a door that throws")
        return real_screener(t)
    monkeypatch.setattr(bars, "is_screener_symbol", screener)
    # UCTA5: a breadth series (served first); BTCUSD: a currency pair; ^VIX / CBOE:VIX: renamed to VIX by the index
    # alias; LIVE: the registry resolves nothing; BOOM: a door threw (fail closed); TAKEN: the caller's universe
    assert bars.delisted_intraday_symbols(exclude=["taken"]) == ["CPRX"]


def test_every_listed_symbol_of_the_SHIPPED_registry_gets_the_delisted_answer_from_the_real_handler(monkeypatch, store):
    """The rail of the mirror: whatever the list names, `serve_bars` answers exactly the no-data the device paints, at
    every timeframe the claim covers. A provider call here would be a test talking to the network: it fails instead."""
    import api.services.massive as _massive

    def _no_network(*a, **k):
        raise AssertionError("the delisted intraday branch must not ask the provider")
    monkeypatch.setattr(_massive, "get_agg_bars", _no_network)
    delisted_registry.reload()
    listed = bars.delisted_intraday_symbols()
    assert len(listed) > 1000, f"NON-VACUITY: the shipped registry lists thousands, got {len(listed)}"
    bad = []
    for sym in listed:
        for tf in ffseed.GATED_TFS:
            r = bars.serve_bars(sym, tf=tf, bars=200, since="", to="")
            body = orjson.loads(r.body)
            if not (r.status_code == 200 and body.get("bars") == [] and body.get("no_data") is True
                    and body.get("reason") == delisted_registry.NO_DATA_REASON):
                bad.append((sym, tf, r.status_code, body))
    assert bad == [], f"{len(bad)} listed asks do not answer the delisted no-data: {bad[:5]}"


def test_a_live_reused_symbol_of_the_shipped_registry_is_never_listed(store):
    # the bare symbols live listings reuse (bare_live): the registry aliases none of them, so none is listed
    from tests.test_bars_delisted_registry_live_reuse import REUSED_LIVE, SAME_COMPANY_REMOVED
    delisted_registry.reload()
    listed = set(bars.delisted_intraday_symbols())
    assert listed & (set(REUSED_LIVE) | SAME_COMPANY_REMOVED) == set()
    assert {k for k, _d, _l in REUSED_LIVE.values()} <= listed, "NON-VACUITY: their dead entities are listed by key"


# ---- a dead record for a symbol that trades again (2026-12-08, bars_fetch.delisted_serve_record, #4323) -------------

@pytest.fixture
def store(tmp_path, monkeypatch):
    """A REAL throwaway bars store (the worker's, where the nightly pass runs)."""
    from api.services import bars_fetch, bars_sqlite
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    bars_fetch._trading_again.clear()
    yield bars_sqlite
    bars_fetch._trading_again.clear()
    bars_sqlite.bump_db_epoch()


def test_a_symbol_that_traded_in_the_store_within_the_recent_window_is_never_listed(store, monkeypatch):
    """AGII / MAPS / NLST / SBDS shapes: a bare dead record, the symbol trading again (MAPS and SBDS are not in the
    active reference feed either, so the universe exclusion does not catch them). The list asks the server's own rule
    (`_local_serve` -> `bars_fetch.delisted_serve_record`): a trade (v > 0) after the record's last date and within the
    recent window means the symbol is not dead, so it is never listed. A dead shape (no trade since: BK; only a
    zero-volume ghost row: ROKU) stays listed."""
    from datetime import timedelta
    from zoneinfo import ZoneInfo
    today = datetime.now(ZoneInfo("America/New_York")).date()
    ago = lambda n: (today - timedelta(days=n)).isoformat()                         # noqa: E731
    row = lambda iso, v: {"t": iso, "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0, "v": v}  # noqa: E731
    recs = {"AGII": "2018-05-07", "NLST": "2018-09-27", "MAPS": "2026-04-27", "SBDS": "2026-04-06",
            "BK": "2026-05-21", "ROKU": ago(40)}
    for sym in ("AGII", "NLST", "MAPS", "SBDS"):
        store.put_bars(sym, "D", [row(recs[sym], 1000), row(ago(4), 358064), row(ago(1), 143)], date_tf=True)
    store.put_bars("BK", "D", [row("2026-05-21", 5000), row(ago(30), 7000)], date_tf=True)   # trades stopped 30 days ago
    store.put_bars("ROKU", "D", [row(ago(40), 9000), row(ago(2), 0)], date_tf=True)        # a ghost print, no trade
    monkeypatch.setattr(delisted_registry, "resolvable", lambda: sorted(recs))
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: (
        {"ticker": s.upper(), "provider_symbol": s.upper(), "delisted_date": recs[s.upper()], "last_date": recs[s.upper()]}
        if (s or "").upper() in recs else None))
    assert bars.delisted_intraday_symbols() == ["BK", "ROKU"]
    # ...and through the build: none of the four is named, whatever the universe holds
    m = _build(ext_symbols=["EXTA"], delisted=bars.delisted_intraday_symbols)
    assert m["absent"]["reasons"] == {"delisted": ["BK", "ROKU"]}


# ---- review-4345 probe: the pack exclusion keeps every symbol the trading-again rule serves live -------------------

def test_review_4345_pack_exclusion_keeps_the_trading_again_names_packed(store, monkeypatch):
    """REAL store, REAL `delisted_intraday_among`: AGII / MAPS / NLST / SBDS (bare dead records, daily trades in the
    recent window) stay in the 60m pack and are never named; BK (no trade since 30 days) and ROKU (a ghost row) are
    unpacked and named."""
    from datetime import timedelta
    today = datetime.now(ZoneInfo("America/New_York")).date()
    ago = lambda n: (today - timedelta(days=n)).isoformat()                         # noqa: E731
    row = lambda iso, v: {"t": iso, "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0, "v": v}  # noqa: E731
    recs = {"AGII": "2018-05-07", "NLST": "2018-09-27", "MAPS": "2026-04-27", "SBDS": "2026-04-06",
            "BK": "2026-05-21", "ROKU": ago(40)}
    again = ["AGII", "MAPS", "NLST", "SBDS"]
    for sym in again:
        store.put_bars(sym, "D", [row(recs[sym], 1000), row(ago(4), 358064), row(ago(1), 143)], date_tf=True)
    store.put_bars("BK", "D", [row("2026-05-21", 5000), row(ago(30), 7000)], date_tf=True)
    store.put_bars("ROKU", "D", [row(ago(40), 9000), row(ago(2), 0)], date_tf=True)
    monkeypatch.setattr(delisted_registry, "resolvable", lambda: sorted(recs))
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: (
        {"ticker": s.upper(), "provider_symbol": s.upper(), "delisted_date": recs[s.upper()], "last_date": recs[s.upper()]}
        if (s or "").upper() in recs else None))
    syms = sorted(recs) + ["AAA"]
    assert bars.delisted_intraday_among([s.lower() for s in syms]) == ["BK", "ROKU"]
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {}
    for s in syms:
        table[(s, "D")] = [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
        table[(s, "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    out = ffseed.build(tfs=["60", "D"], symbols=syms, asof=ASOF, read=_fake_read(table), now=NOW, min_symbols=1,
                       complete=_ALL, absent=lambda asof, s: [], delisted=bars.delisted_intraday_symbols)
    packs = {tf: sorted(fmt.read_trailer(b)["symbols"]) for tf, b in out["packs"].items()}
    assert packs["60"] == sorted(again + ["AAA"]), packs["60"]
    assert packs["D"] == sorted(syms)
    assert out["manifest"]["absent"]["reasons"] == {"delisted": ["BK", "ROKU"]}


def test_a_symbol_whose_intraday_rows_trade_after_its_record_stays_packed_whatever_its_daily(store, monkeypatch):
    """(review of #4345) The server's trading-again check reads ITS store's daily bars; the build reads the worker's,
    which may not ingest a reused ticker's daily at all. INTRA (no daily row after its record) holds 5m rows WITH A
    TRADE after the record's last day: the rows the pack itself carries say it trades, so it stays packed and is never
    named. GHOST's only later intraday bar has no volume (a ghost print): unpacked and named, as the server answers.
    OLD's intraday rows all predate its record: unpacked and named. No record (any doubt): packed."""
    from datetime import timedelta
    today = datetime.now(ZoneInfo("America/New_York")).date()
    ago = lambda n: (today - timedelta(days=n)).isoformat()                         # noqa: E731
    recs = {"INTRA": ago(60), "GHOST": ago(60), "OLD": ago(60)}
    def at(n, v):                                    # 10:00 ET of the last weekday on or before `n` days ago
        d = today - timedelta(days=n)
        while d.weekday() >= 5:
            d -= timedelta(days=1)
        t = int(datetime(d.year, d.month, d.day, 10, tzinfo=ZoneInfo("America/New_York")).timestamp())
        return {"t": t, "o": 10.0, "h": 10.2, "l": 9.9, "c": 10.1, "v": v}
    for s in recs:
        store.put_bars(s, "D", [{"t": ago(61), "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0, "v": 900}], date_tf=True)
        store.put_bars(s, "5", [at(61, 500)])
    store.put_bars("INTRA", "5", [at(3, 120)])
    store.put_bars("GHOST", "15", [at(3, 0)])
    monkeypatch.setattr(delisted_registry, "resolvable", lambda: sorted(recs))
    monkeypatch.setattr(delisted_registry, "resolve", lambda s: (
        {"ticker": s.upper(), "provider_symbol": s.upper(), "delisted_date": recs[s.upper()], "last_date": recs[s.upper()]}
        if (s or "").upper() in recs else None))
    syms = sorted(recs) + ["AAA"]
    assert bars.delisted_intraday_among(syms) == ["GHOST", "INTRA", "OLD"]       # the server's rule: all three dead
    assert [ffseed._stored_intraday_trade_after_record(s) for s in syms] == [False, True, False, True]
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    table = {}
    for s in syms:
        table[(s, "D")] = [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
        table[(s, "60")] = [b for d in days[-160:] for b in _sixty_session_grid_day(d)]
    out = ffseed.build(tfs=["60", "D"], symbols=syms, asof=ASOF, read=_fake_read(table), now=NOW, min_symbols=1,
                       complete=_ALL, absent=lambda asof, s: [], delisted=bars.delisted_intraday_symbols)
    packs = {tf: sorted(fmt.read_trailer(b)["symbols"]) for tf, b in out["packs"].items()}
    assert packs["60"] == ["AAA", "INTRA"], packs["60"]
    assert out["manifest"]["absent"]["reasons"] == {"delisted": ["GHOST", "OLD"]}
