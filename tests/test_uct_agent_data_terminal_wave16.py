"""MD-1 kinds of terminal data wave 16 (`options.volatility`, `filings.search`, `filings.blackline`, `fundamentals.history`)
— MD-1 §4.25.

No network and no real store: every held answer is put where its service keeps it BY the service, through its own member
path over invented vendor, SEC or storage answers (the vol caches through `vol.realized`, `vol_surface.get_surface` and
`vol_skew.rr_bf` over an invented chain; the filing index through `filing_search.index_document` over a recorded public
filing; the blackline entry through `filing_blackline._refresh` over an invented comparison; the fundamentals cache through
`serving.series_response` over invented local artifacts). Pinned per kind: an ok read, `unavailable` (never "none") when
nothing is held, the route's switch respected, a malformed request refused before any read, THE BUDGET RULE (no read reads
bars or a chain, queues an SEC read or an index run, downloads, opens a store for writing or starts a thread) with the member
path's own reader shown doing that work in the same state, nothing created on disk by a read, the register rows the isolation
cites, and MD-1 §4.25 quoting every note.
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from api.services import filing_blackline as FB, filing_blackline_held, filing_search as FS, filing_search_held
from api.services import polygon_options as PO, vol_surface as VS
from api.services.fundamentals_pit import serving as SV, serving_held
from api.services.options_analytics import vol as VOL, vol_held, vol_skew as SKEW
from api.services.uct_agent import turn as agent_turn
from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import filing_blackline_read as fbr
from api.services.uct_agent.marketdata import filing_search_read as fsr
from api.services.uct_agent.marketdata import fundamentals_history_read as fhr
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.marketdata import options_volatility_read as ovr

REPO = Path(__file__).resolve().parents[1]
NEW = (ovr, fsr, fbr, fhr)
KINDS = tuple(m.KIND for m in NEW)
ACTIONS = {"stock.optionsVolatility", "stock.edgarSearch", "stock.edgarChanges", "stock.fundamentalsHistory"}
DOC = REPO / "docs/agent/program/contracts/MD-1-market-data.md"
REGISTER = REPO / "docs/terminal-research/09-security-licensing-cost/licensing-register.md"
TEN_K = REPO / "tests/fixtures/filing_blackline/10k_aapl_0000320193-25-000079.htm"
PARAMS = {"options.volatility": {"symbol": "QZVL"}, "filings.search": {"query": "competition", "symbol": "QZFS"},
          "filings.blackline": {"symbol": "QZBL"}, "fundamentals.history": {"symbol": "QZFU"}}
VOL_SWITCHES = ("OPTIONS_VOL_ENDPOINTS_ENABLED", "OPTIONS_VOL_RR_BF_ENABLED", "OPTIONS_CHAIN_ENABLED", "OPTIONS_VOL_SURFACE_ENABLED")


def _forget():
    VOL.clear_cache()
    VS._CACHE.clear()
    SKEW.clear_cache()
    SV.clear_cache()
    for s in ("QZBL", "QZNO"):
        for f in FB.FORMS:
            FB.cache.invalidate(FB._key(s, f))


@pytest.fixture(autouse=True)
def world(monkeypatch, tmp_path):
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(KINDS))
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, ",".join(sorted(KINDS)))
    for n in VOL_SWITCHES:
        monkeypatch.setenv(n, "1")
    monkeypatch.setenv(FS.ENABLED_ENV, "1")
    monkeypatch.setenv("FILING_SEARCH_DB_PATH", str(tmp_path / "fs" / "fs.db"))
    monkeypatch.setenv(FB.ENABLED_ENV, "1")
    monkeypatch.setenv(fhr.ENABLED_ENV, "1")
    monkeypatch.setenv("FUNDAMENTALS_PIT_SOURCE", "local")
    monkeypatch.setenv("FUNDAMENTALS_PIT_ARTIFACT_DIR", str(tmp_path / "pit"))
    monkeypatch.delenv("FUNDAMENTALS_PIT_SERVE", raising=False)
    _forget()
    gw._reset_for_test(None)
    yield tmp_path
    _forget()
    gw._reset_for_test(None)


_turn = iter(range(100_000))


def _read(kind, params=None, purpose="answer"):
    p = dict(PARAMS.get(kind, {})) if params is None else dict(params)
    return gw.read(kind, p, user_id=1, turn_id=f"w16-{next(_turn)}", purpose=purpose)


def _conforms(out, kind):
    assert env.validate_envelope(out) == [], out
    assert out["kind"] == kind and out["provider_calls"] == 0
    if out["status"] in ("ok", "partial"):
        if out["as_of"] is None:
            assert "`as_of` is null" in " ".join(out["notes"])
        assert out["isolated"] is True and out["data"]["isolated"] is True
    else:
        assert out["data"] is None and out["notes"]


def _unavailable(out, kind, note):
    _conforms(out, kind)
    assert out["status"] == "unavailable" and out["notes"] == [note], out["notes"]


# ── invented worlds, each held by its own service ─────────────────────────────────────────────────────────────────
EXPS: list = []                                                                 # filled per test from the clock (`_exps` fixture)


@pytest.fixture(autouse=True)
def _exps():
    """The three listed expirations, from the clock read INSIDE the test (never at import)."""
    today = datetime.now(VOL._ET).date()
    EXPS[:] = [(today + timedelta(days=d)).isoformat() for d in (10, 40, 75)]
    yield
    EXPS.clear()


def _chain(exp, spot=100.0):
    strikes = [80 + 2.5 * i for i in range(17)]                                  # 80 .. 120
    calls = [{"strike": k, "bid": 1.0, "ask": 1.2, "iv": 0.30 + 0.001 * i, "quote_time": "2031-06-03T19:59:00Z",
              "delta": round(0.95 - 0.055 * i, 3)} for i, k in enumerate(strikes)]
    puts = [{"strike": k, "bid": 1.0, "ask": 1.2, "iv": 0.34 - 0.001 * i, "quote_time": "2031-06-03T19:59:00Z",
             "delta": round(-0.05 - 0.055 * i, 3)} for i, k in enumerate(strikes)]
    return {"ticker": "QZVL", "spot": spot, "expiration": exp, "calls": calls, "puts": puts}


def _bars():
    start = datetime(2031, 3, 3, 21, 0, tzinfo=timezone.utc)
    return [{"t": int((start + timedelta(days=i)).timestamp() * 1000), "c": 100 + (i % 5) - 2} for i in range(50)]


def _hold_vol(monkeypatch, sym="QZVL"):
    """Fill the three caches through the services' own functions over an invented chain and invented bars."""
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(PO, "list_expirations", lambda s: {"expirations": list(EXPS)})
        mp.setattr(PO, "get_chain", lambda s, x="", n=10, **k: _chain(x))
        mp.setattr(VOL, "_bars", lambda s: _bars())
        assert VOL.realized(sym)["available"] is True
        assert VOL.interpolated_iv(sym)["iv"] is not None                      # the VOL route builds the surface
        assert SKEW.rr_bf(sym)["tenors"]


def _index_filing(sym="QZFS"):
    FS.index_document(sym, "10-K", {"accession": "0000000000-31-000001", "filing_date": "2031-02-01",
                                    "url": "https://www.sec.gov/made-up"}, TEN_K.read_bytes())


BL_SNAP = {"sym": "QZBL", "cik": "0000000001", "form": "10-K", "state": "ok",
           "newer": {"form": "10-K", "accession": "0000000001-31-000002", "filing_date": "2031-02-01", "report_date": "2030-12-31",
                     "url": "https://www.sec.gov/made-up-new", "index_url": "x"},
           "older": {"form": "10-K", "accession": "0000000001-30-000002", "filing_date": "2030-02-01", "report_date": "2029-12-31",
                     "url": "https://www.sec.gov/made-up-old", "index_url": "y"},
           "sections": [{"key": "risk_factors", "label": "Item 1A. Risk Factors", "state": "ok",
                         "counts": {"added": 4, "removed": 1, "changed": 3, "boilerplate_changed": 1, "moved": 0, "unchanged": 40,
                                    "older_paragraphs": 44, "newer_paragraphs": 47},
                         "paragraphs": [{"kind": "added", "newer_index": i, "text": f"A made-up new risk number {i}."} for i in range(4)]
                         + [{"kind": "removed", "older_index": 9, "text": "A made-up retired risk."}]},
                        {"key": "mdna", "label": "Item 7. MD&A", "state": "not_found", "reason": "newer filing: no heading matched",
                         "counts": None, "paragraphs": None}],
           "vendor": "sec_edgar", "licensing_class": "A"}


def _hold_blackline(snap=None, sym="QZBL"):
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(FB, "fetch_blackline", lambda s, f="10-K": dict(snap or BL_SNAP))
        assert FB._refresh(sym)["state"] == (snap or BL_SNAP)["state"]


def _pit_files(world, sym="QZFU", cik=9999):
    root = world / "pit"
    from api.services.fundamentals_pit import publish as P
    t0 = int(datetime(2030, 2, 1, 21, tzinfo=timezone.utc).timestamp())
    pts = lambda vals: [[t0 + i * 7776000, v, f"2030-{3 * i + 3:02d}-28", "reported"] for i, v in enumerate(vals)]   # noqa: E731
    art = {"v": 1, "cik": cik, "tickers": [sym], "name": "Made-up Fundamentals Inc", "derivation_version": 4, "input_hash": "x",
           "built_at": "2031-05-01T00:00:00Z", "split_status": "verified", "withheld_split_sensitive": False,
           "metrics": {"revenue_ttm": pts([100.0, 110.0, 121.0, 133.0, 146.0]), "net_margin_ttm": pts([10.0, None, 12.5])}}
    for key, body in ((P.index_key(), {"tickers": {sym: cik}}), (P.key_for(cik), art)):
        p = root.joinpath(*key.split("/"))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(body), encoding="utf-8")


# ── registration, dark by default, isolation ──────────────────────────────────────────────────────────────────────
def test_the_four_kinds_are_registered_once_by_their_modules_and_all_four_are_isolated():
    r = gw.registry()
    fns = {ovr: ovr.read_volatility, fsr: fsr.read_filing_search, fbr: fbr.read_blackline, fhr: fhr.read_fundamentals}
    for m, fn in fns.items():
        k = r.get(m.KIND)
        assert k is not None and k.owner == "terminal-data" and k.fn is fn and k.validate is m.validate, m.KIND
        assert k.model_isolated is True and k.freshness == "periodic" and k.max_symbols == 1, m.KIND
        assert "Shown to the member only" in k.description and "never the time of the read" in k.description, m.KIND
        assert "already" in k.description and "hold" in k.description, m.KIND
    assert ACTIONS <= set(agent_turn.LOCAL_ONLY_ACTIONS) and not ACTIONS & set(agent_turn.DATA_READ_ACTIONS)


def test_dark_unless_the_gateway_is_on_and_the_kind_is_named_and_dormant_until_armed_by_name(monkeypatch):
    ran = []
    for m in NEW:
        monkeypatch.setattr(m, "held_answer", lambda *a, _m=m: ran.append(_m) or None)
    monkeypatch.setenv(gw.KINDS_ENV, "quote,options.positioning,filings.feed")
    for kind in KINDS:
        out = _read(kind)
        assert out["status"] == "refused" and gw.KINDS_ENV in out["notes"][0], kind
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(KINDS))
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, "")
    for kind in KINDS:
        assert _read(kind)["status"] == "refused", kind
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, ",".join(KINDS))
    for kind in KINDS:
        for purpose in ("research", "scan"):
            assert _read(kind, purpose=purpose)["status"] == "refused", (kind, purpose)
    assert ran == []


@pytest.mark.parametrize("kind,bad", [
    ("options.volatility", {"symbol": "not a ticker"}), ("options.volatility", {}),
    ("filings.search", {"query": ""}), ("filings.search", {"query": "NOT apple"}), ("filings.search", {"query": "x" * 401}),
    ("filings.search", {"query": "margin", "form": "8-K"}), ("filings.search", {"query": "margin", "section": "notes"}),
    ("filings.search", {"query": "margin", "rows": 41}), ("filings.search", {"query": "margin", "symbol": "not a ticker"}),
    ("filings.blackline", {"symbol": "QZBL", "form": "8-K"}), ("filings.blackline", {"symbol": "QZBL", "rows": 11}),
    ("fundamentals.history", {"symbol": "QZFU", "series": ["made_up_metric"]}), ("fundamentals.history", {"symbol": "QZFU", "rows": 0}),
    ("fundamentals.history", {"symbol": "QZFU", "series": "revenue_ttm"}),
])
def test_a_malformed_request_is_refused_before_any_read(monkeypatch, kind, bad):
    m = {x.KIND: x for x in NEW}[kind]
    monkeypatch.setattr(m, "held_answer", lambda *a: (_ for _ in ()).throw(AssertionError("read")))
    out = _read(kind, bad)
    assert out["status"] == "refused" and out["data"] is None, out


def test_the_bounds_and_names_are_the_services_own():
    assert fsr.MAX_QUERY_CHARS == FS.MAX_QUERY_CHARS and fsr.FORMS == FS.FORMS and fsr.MAX_ROWS <= FS.MAX_LIMIT
    assert all(FS._SECTION_ALIASES[s] in FS.SECTION_LABELS for s in fsr.SECTIONS)
    assert fbr.FORMS == FB.FORMS and fbr.DEFAULT_FORM == FB.FORM
    assert set(fhr.DEFAULT_SERIES) <= fhr.stored_series() and fhr.MAX_SERIES <= 40
    assert ovr.SURFACE_SWITCHES == ("OPTIONS_CHAIN_ENABLED", "OPTIONS_VOL_SURFACE_ENABLED")
    from api.routers import options_chain
    assert (options_chain.ENABLED_ENV, options_chain.SURFACE_ENABLED_ENV) == ovr.SURFACE_SWITCHES
    from api.services.options_analytics import flags
    assert {ovr.STATS_SWITCH, ovr.SKEW_SWITCH} <= set(flags.OPTIONS_ANALYTICS_FLAGS)
    for fn in (vol_held.held_bars, vol_held.held_realized, vol_held.held_surface, vol_held.held_term, vol_held.held_skew,
               filing_search_held.held_search, filing_blackline_held.held_blackline, serving_held.held_source,
               serving_held.held_artifact, serving_held.held_series, *(m.held_answer for m in NEW)):
        assert "READ ONLY" in fn.__doc__, fn.__qualname__


# ── options.volatility ─────────────────────────────────────────────────────────────────────────────────────────────
def test_volatility_is_not_held_until_the_panels_built_it_then_reads_the_three_parts(world, monkeypatch):
    _unavailable(_read(ovr.KIND), ovr.KIND, ovr.NOTE_NOT_HELD.format(symbol="QZVL"))
    _hold_vol(monkeypatch)
    out = _read(ovr.KIND)
    _conforms(out, ovr.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["as_of"] is None
    assert d["stats"]["state"] == "held" and d["stats"]["realized"]["hv20"] is not None and d["stats"]["realized"]["through"]
    assert d["stats"]["realized"] == {**d["stats"]["realized"], **{k: VOL.realized("QZVL")["hv"][k] for k in ("hv10", "hv20", "hv30")}}
    assert d["stats"]["iv30"] == VOL.interpolated_iv("QZVL")["iv"]                # the route's own answer, read from the cache
    assert d["stats"]["vrp_points"] == VOL.vrp("QZVL")["vrp_points"]
    assert [p["expiration"] for p in d["term"]["points"]] == EXPS and d["term"]["built_at"]
    assert len(d["skew"]["tenors"]) == 3 and d["skew"]["tenors"][0]["rr_25d"] is not None
    VS._CACHE.clear()                                                             # the surface expired: stats keep the HV, IV is not held
    out = _read(ovr.KIND)
    assert out["status"] == "partial" and out["data"]["term"]["state"] == "not_held" and out["data"]["stats"]["iv30"] is None
    assert out["data"]["stats"]["iv30_state"] == "not_held"


def test_volatility_respects_each_routes_switch(world, monkeypatch):
    _hold_vol(monkeypatch)
    monkeypatch.setenv("OPTIONS_VOL_RR_BF_ENABLED", "0")
    out = _read(ovr.KIND)
    assert out["data"]["skew"]["state"] == "off" and out["status"] == "ok"
    monkeypatch.setenv("OPTIONS_VOL_ENDPOINTS_ENABLED", "0")
    out = _read(ovr.KIND)
    assert out["data"]["stats"]["state"] == "off" and out["data"]["term"]["state"] == "held"   # OVS's surface switch still on
    monkeypatch.setenv("OPTIONS_VOL_SURFACE_ENABLED", "0")
    _unavailable(_read(ovr.KIND), ovr.KIND, ovr.NOTE_ALL_OFF)


# ── filings.search ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_filing_search_reads_the_held_index_read_only_and_never_queues(world, monkeypatch):
    monkeypatch.setattr(FS, "schedule_index", lambda s: (_ for _ in ()).throw(AssertionError("queued")))
    _unavailable(_read(fsr.KIND), fsr.KIND, fsr.NOTE_NO_STORE)
    assert not Path(FS.db_path()).exists()                                        # the read created no store
    _index_filing()
    _unavailable(_read(fsr.KIND, {"query": "competition", "symbol": "QZZZ"}), fsr.KIND,
                 fsr.NOTE_NOT_INDEXED.format(symbol="QZZZ", why="nothing was indexed for it yet"))
    out = _read(fsr.KIND, {"query": "competition", "symbol": "QZFS", "rows": 2})
    _conforms(out, fsr.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["as_of"] == d["indexed_at"] and d["count"] == 2 and d["cut"] is True
    assert {h["symbol"] for h in d["hits"]} == {"QZFS"} and d["hits"][0]["filed"] == "2031-02-01" and d["hits"][0]["snippet"]
    assert FS.SNIP_OPEN not in d["hits"][0]["snippet"] and fsr.NOTE_CUT.format(shown=2) in out["notes"]
    none = _read(fsr.KIND, {"query": "=zzqqxxnotaword", "symbol": "QZFS"})
    assert none["status"] == "ok" and none["data"]["hits"] == [] and fsr.NOTE_NONE.format(docs=1) in none["notes"]
    monkeypatch.setenv(FS.ENABLED_ENV, "0")
    _unavailable(_read(fsr.KIND), fsr.KIND, fsr.NOTE_OFF)


def test_filing_search_held_gives_the_routes_own_hits(world):
    _index_filing()
    for q, sym in (("competition", "QZFS"), ("supply NEAR/8 chain", None), ('"net sales"', "QZFS"), ("tariff section:risk", None)):
        held, how = filing_search_held.held_search(q, sym, None, None, 10)
        route = FS.search(q, sym, None, None, 10)
        assert how == "held" and held == route, q


# ── filings.blackline ──────────────────────────────────────────────────────────────────────────────────────────────
def test_blackline_reads_the_held_comparison_only(world, monkeypatch):
    monkeypatch.setattr(FB, "_schedule", lambda *a: (_ for _ in ()).throw(AssertionError("queued")))
    _unavailable(_read(fbr.KIND), fbr.KIND, fbr.NOTE_NOT_HELD.format(symbol="QZBL", form="10-K"))
    _hold_blackline()
    out = _read(fbr.KIND, {"symbol": "QZBL", "rows": 2})
    _conforms(out, fbr.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["as_of"] == "2031-02-01T05:00:00Z" and d["newer"]["filing_date"] == "2031-02-01"
    risk, mdna = d["sections"]
    assert risk["counts"]["added"] == 4 and risk["added"] == ["A made-up new risk number 0.", "A made-up new risk number 1."]
    assert risk["removed"] == ["A made-up retired risk."] and mdna["counts"] is None and mdna["state"] == "not_found"
    assert fbr.NOTE_CUT.format(section="Item 1A. Risk Factors", added=4, removed=1, shown=2, chars=fbr.PARAGRAPH_CHARS) in out["notes"]
    assert fbr.NOTE_PARTIAL.format(sections="Item 7. MD&A") in out["notes"]
    _unavailable(_read(fbr.KIND, {"symbol": "QZBL", "form": "10-Q"}), fbr.KIND, fbr.NOTE_NOT_HELD.format(symbol="QZBL", form="10-Q"))
    monkeypatch.setenv(FB.ENABLED_ENV, "0")
    _unavailable(_read(fbr.KIND), fbr.KIND, fbr.NOTE_OFF)


def test_blackline_a_held_failure_is_said_never_none(world):
    _hold_blackline({"state": "not_found", "sym": "QZBL", "detail": "no SEC filer matched QZBL"})
    _unavailable(_read(fbr.KIND), fbr.KIND, fbr.NOTE_NOT_FOUND.format(symbol="QZBL", form="10-K", detail="no SEC filer matched QZBL"))


# ── fundamentals.history ───────────────────────────────────────────────────────────────────────────────────────────
def test_fundamentals_read_the_held_artifact_only_and_say_the_control_expiry(world, monkeypatch):
    _pit_files(world)
    _unavailable(_read(fhr.KIND), fhr.KIND, fhr.NOTE_NOT_HELD.format(symbol="QZFU"))
    status, body, _ = SV.series_response("QZFU", ["revenue_ttm"])                 # the FUND route reads it (fills the cache)
    assert status == 200
    monkeypatch.setattr(SV, "_read_key", lambda k: (_ for _ in ()).throw(AssertionError(f"downloaded {k}")))
    out = _read(fhr.KIND, {"symbol": "QZFU", "series": ["revenue_ttm", "net_margin_ttm", "fcf_ttm"], "rows": 3})
    _conforms(out, fhr.KIND)
    d = out["data"]
    rev, nm = d["metrics"]
    assert out["status"] == "ok" and rev["id"] == "revenue_ttm" and [p["value"] for p in rev["points"]] == [121.0, 133.0, 146.0]
    assert rev["cut"] is True and rev["total"] == 5 and out["as_of"] == rev["points"][-1]["effective"]
    assert [p["value"] for p in nm["points"]] == [10.0, None, 12.5]               # a gap is null, never 0
    assert d["missing"] == ["fcf_ttm"] and d["name"] == "Made-up Fundamentals Inc" and d["store_version"] == "v4"
    with SV._lock:                                                                # the control object's own 30 s expiry passes
        k = next(k for k in SV._cache if k.startswith("ctl:"))
        SV._cache[k] = (time.time() - SV.CONTROL_TTL - 1, SV._cache[k][1])
    _unavailable(_read(fhr.KIND), fhr.KIND, fhr.NOTE_NOT_HELD.format(symbol="QZFU"))
    monkeypatch.setenv("FUNDAMENTALS_PIT_SERVE", "v4")                           # the service's own override needs no control object
    assert _read(fhr.KIND)["status"] == "ok"
    _unavailable(_read(fhr.KIND, {"symbol": "QZNO"}), fhr.KIND, fhr.NOTE_NO_DATA.format(symbol="QZNO"))  # held index, no such ticker
    monkeypatch.setenv(fhr.ENABLED_ENV, "0")
    _unavailable(_read(fhr.KIND), fhr.KIND, fhr.NOTE_OFF)


def test_fundamentals_held_series_is_the_routes_own_body(world):
    _pit_files(world)
    ids = ["revenue_ttm", "net_margin_ttm", "fcf_ttm"]
    status, body, _ = SV.series_response("QZFU", ids)
    held, how = serving_held.held_series("QZFU", ids)
    assert status == 200 and how == "held"
    assert {k: held[k] for k in body} == body


# ── THE BUDGET RULE ────────────────────────────────────────────────────────────────────────────────────────────────
def test_no_read_of_this_wave_reads_a_chain_or_bars_queues_the_sec_downloads_or_starts_a_thread(world, monkeypatch):
    _hold_vol(monkeypatch)
    _index_filing()
    _hold_blackline()
    _pit_files(world)
    SV.series_response("QZFU", list(fhr.DEFAULT_SERIES))
    from api.services import data_sync
    reached, started = [], []
    real_start = threading.Thread.start
    forbid = {PO: ("get_chain", "list_expirations"), VOL: ("_bars", "realized", "term_structure", "interpolated_iv", "vrp"),
              VS: ("get_surface", "fetch_chains"), SKEW: ("rr_bf", "surface_mesh"),
              FS: ("schedule_index", "index_symbol", "_sec_get", "_conn", "search"),
              FB: ("_schedule", "_refresh", "fetch_blackline", "_sec_get", "blackline_snapshot"),
              SV: ("_read_key", "_db_conn", "_cached", "_cached_ttl", "series_response", "current_source"),
              data_sync: ("get_bytes",)}
    with pytest.MonkeyPatch.context() as mp:
        for owner, names in forbid.items():
            for name in names:
                label = f"{owner.__name__}.{name}"
                mp.setattr(owner, name, lambda *a, _n=label, **k: reached.append(_n) or (_ for _ in ()).throw(AssertionError(_n)))
        mp.setattr(threading.Thread, "start", lambda self: started.append(self.name) or real_start(self))
        for kind in KINDS:
            out = _read(kind)
            _conforms(out, kind)
            assert out["status"] in ("ok", "partial"), (kind, out["notes"])
        for kind, p in (("filings.search", {"query": "competition", "symbol": "QZZZ"}), ("filings.blackline", {"symbol": "QZNO"}),
                        ("fundamentals.history", {"symbol": "QZNO"}), ("options.volatility", {"symbol": "QZNO"})):
            assert _read(kind, p)["status"] == "unavailable", kind
    assert reached == [] and started == []


def test_the_member_paths_own_readers_do_that_work_in_the_same_state_so_the_rail_can_fail(world, monkeypatch):
    queued = []
    monkeypatch.setattr(FS, "schedule_index", lambda s: queued.append(("fs", s)) or True)
    monkeypatch.setattr(FB, "_schedule", lambda s, f="10-K": queued.append(("fb", s)) or True)
    _index_filing()
    assert FS.search("competition", "QZZZ")["index_state"] == "pending"           # the FSRC route queues the SEC read
    assert FB.blackline_snapshot("QZNO")["state"] == "pending"                    # the FIL route queues the SEC read
    assert queued == [("fs", "QZZZ"), ("fb", "QZNO")]
    fetched = []
    monkeypatch.setattr(PO, "list_expirations", lambda s: fetched.append("list") or {"expirations": list(EXPS)})
    monkeypatch.setattr(PO, "get_chain", lambda s, x="", n=10, **k: fetched.append(x) or _chain(x))
    VOL.term_structure("QZNO")                                                    # the VOL route reads the chain
    assert fetched[0] == "list" and len(fetched) == 4
    _pit_files(world)
    loaded = []
    real = SV._read_key
    monkeypatch.setattr(SV, "_read_key", lambda k: loaded.append(k) or real(k))
    SV.series_response("QZFU", ["revenue_ttm"])                                   # the FUND route downloads on a miss
    assert len(loaded) >= 2


# ── the licensing record the isolation rests on ───────────────────────────────────────────────────────────────────
def test_the_licensing_register_rows_the_isolation_cites_say_what_the_adapters_say_they_say():
    register = REGISTER.read_text(encoding="utf-8")
    row = lambda r: next(ln for ln in register.splitlines() if ln.startswith(f"| {r} |"))      # noqa: E731
    assert row("T-14").startswith("| T-14 | AI processing — Massive numbers into Claude") and "| **LA** (was **R**; owner-authorized 2026-11-29, Option 2) |" in row("T-14")
    assert row("T-28").startswith("| T-28 | Member display — options chain + Greeks + IV") and "| **R** |" in row("T-28")
    assert row("T-83").startswith("| T-83 | All seven uses — SEC EDGAR filings") and "| **A** |" in row("T-83")
    cites = {ovr: ("T-28", "T-14"), fsr: ("T-83",), fbr: ("T-83",), fhr: ("T-83",)}
    for m, cited in cites.items():
        doc = " ".join(m.__doc__.split())
        assert "licensing-register.md" in doc and "MODEL-ISOLATED (ADR-005; when in doubt, isolate)" in doc, m.__name__
        # licensing Option 2 (owner, 2026-11-29): a cited AI row says it is owner-authorized, and the kind stays isolated
        assert not re.search(r"\bT-(?:14|44|54)\b", doc) or "owner-authorized LA (2026-11-29); this kind stays isolated until its own per-source PR under ADR-005's amendment." in doc, m.__name__
        assert set(re.findall(r"[TN]-\d+", doc)) == set(cited), m.__name__
        assert "for a model provider" in doc and "Shown to the member only; the capabilit" in doc, m.__name__


# ── the contract (MD-1 v1.22 §4.25) ───────────────────────────────────────────────────────────────────────────────
def test_the_contract_doc_states_section_4_25_and_every_note_the_adapters_emit():
    doc = DOC.read_text(encoding="utf-8").replace("\r\n", "\n")
    head = ("### 4.25 Terminal data wave 16: `options.volatility`, `filings.search`, `filings.blackline`, `fundamentals.history` "
            "(v1.22, terminal-data)")
    assert head in doc
    section = doc[doc.index(head):doc.index("## 8. Changing this contract")]
    for m in NEW:
        notes = {k: v for k, v in vars(m).items() if k.startswith("NOTE_")}
        assert notes, m.__name__
        for name, text in notes.items():
            assert text in section, f"{m.__name__} {name}"
        assert f"| `{m.KIND}` |" in section and f"`{m.SOURCE}`" in section, m.KIND
    prose = " ".join(section.split())
    for s in ("UCT_AGENT_DATA_KINDS", "UCT_AGENT_ISOLATED_KINDS", "turn.LOCAL_ONLY_ACTIONS", "**Status: dark, not armed.**",
              "**No read of this section starts a build or a request.**", "`vol_held`", "`filing_search_held.held_search`",
              "`filing_blackline_held.held_blackline`", "`serving_held.held_series`", "STRS", "OBT", "OMON",
              "the builder's default", "CONTROL_TTL"):
        assert s in prose, s
    assert doc.index("### 4.24 Terminal data wave 15") < doc.index(head)
    title = re.match(r"# MD-1 — UCT market-data contract \(v1\.(\d+)\)", doc)
    assert title and int(title.group(1)) >= 22
    entry = next(line for line in doc.splitlines() if line.startswith("- **v1.22 addition (2026-11-28, terminal-data, data wave 16):**"))
    assert "owed by a person" in entry and "has not been sent" in entry and "not acknowledged by anyone" in entry
    assert "**Not armed:**" in entry and "Nothing in this entry or in §4.25 records an owner decision." in entry
    status = next(line for line in doc.splitlines() if line.startswith("- **Status:** v1."))
    owed = re.search(r"the §8\.1 notices for ([^;)]*?) are owed by a person and are not acknowledged", status)
    assert owed and "v1.22" in owed.group(1)
