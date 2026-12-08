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
from api.services import delisted_registry, ffseed
from tests.test_ffseed import _ALL, _fake_read, _sixty_session_grid_day, _trading_days

ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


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
    assert m["absent"] == {"asof": "2026-11-18", "tfs": ["5", "15", "30", "60"], "symbols": ["GONE"],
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


def test_every_listed_symbol_of_the_SHIPPED_registry_gets_the_delisted_answer_from_the_real_handler(monkeypatch):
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


def test_a_live_reused_symbol_of_the_shipped_registry_is_never_listed():
    # the bare symbols live listings reuse (bare_live): the registry aliases none of them, so none is listed
    from tests.test_bars_delisted_registry_live_reuse import REUSED_LIVE, SAME_COMPANY_REMOVED
    delisted_registry.reload()
    listed = set(bars.delisted_intraday_symbols())
    assert listed & (set(REUSED_LIVE) | SAME_COMPANY_REMOVED) == set()
    assert {k for k, _d, _l in REUSED_LIVE.values()} <= listed, "NON-VACUITY: their dead entities are listed by key"
