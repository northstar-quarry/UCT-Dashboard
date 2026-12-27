"""Track 4, unit B1: `api/services/pine_breadth.py` and `GET /api/pine/breadth/{spelling}`.

Each must hold, with a test that goes red when it breaks:
  * a request never walks the breadth database: a cold spelling answers `pending` and queues ONE refresh;
  * every answer is labelled UCT breadth with its definition (never TradingView's series);
  * aliases stay `witness: pending`, volume spellings are refused as not held, anything else is refused;
  * ADD is advancing minus declining of the same session;
  * a failed refresh keeps the copy we have; the snapshot is written atomically;
  * the stage: admins only by default; members are served at `all` now that uct_breadth is servable (ESC-03 answered
    by the owner 2026-11-22), and refused by the catalog's licence sentence whenever it is not.
"""
from __future__ import annotations

import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import pine_breadth as route
from api.services import pine_breadth as pb

ADV = {"2026-01-05": {"o": 900, "h": 1900, "l": 800, "c": 1800}, "2026-01-06": {"o": 1000, "h": 1200, "l": 700, "c": 900}}
DEC = {"2026-01-05": {"o": 1500, "h": 1600, "l": 300, "c": 400}, "2026-01-06": {"o": 1400, "h": 1800, "l": 1000, "c": 1500}}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_BREADTH_DIR", str(tmp_path / "pine_breadth"))
    monkeypatch.delenv("PINE_BREADTH_SUPPLY_ENABLED", raising=False)
    pb._MEM.clear()
    with pb._INFLIGHT_LOCK:
        pb._INFLIGHT.clear()
    yield
    pb._MEM.clear()


@pytest.fixture
def history(monkeypatch):
    calls = []

    def fake(universe, metric):
        calls.append((universe, metric))
        return {"advancing": ADV, "declining": DEC, "unchanged": {}}[metric]
    monkeypatch.setattr(pb, "_history", fake)
    return calls


def test_a_cold_spelling_is_pending_and_never_walks_the_database_on_the_request(history, monkeypatch):
    queued = []
    monkeypatch.setattr(pb._POOL, "submit", lambda fn: queued.append(fn))
    assert pb.read("USI:ADVN.NY")["state"] == "pending"
    assert pb.read("usi:advn.ny")["state"] == "pending"
    assert len(queued) == 1 and history == []
    queued[0]()
    r = pb.read("USI:ADVN.NY")
    assert r["state"] == "ready" and [x["c"] for x in r["rows"]] == [1800, 900] and r["knownFrom"] == "2026-01-05"


def test_every_answer_is_labelled_uct_breadth(history):
    pb.refresh("nyse", "advancing")
    r = pb.read("USI:ADVN.NY")
    assert r["label"] == "UCT breadth" and "Not the exchange's official count" in r["definition"]
    assert "NYSE" in r["definition"]


def test_add_is_advancing_minus_declining_of_the_same_session(history):
    rows = pb.fetch_rows("nyse", "add")
    assert [(x["d"], x["c"]) for x in rows] == [("2026-01-05", 1400), ("2026-01-06", -600)]
    assert all(x["o"] == x["h"] == x["l"] == x["c"] for x in rows)


@pytest.mark.parametrize("spelling,want", [
    ("USI:ADVN.NY", ("nyse", "advancing", None)), ("USI:DECL.NQ", ("nasdaq", "declining", None)),
    ("USI:ADV", ("nyse", "advancing", "USI:ADVN.NY")), ("DECN", ("nyse", "declining", "USI:DECL.NY")),
    ("USI:ADDQ", ("nasdaq", "add", None))])
def test_the_spellings(spelling, want):
    r = pb.resolve(spelling)
    assert (r["universe"], r["metric"], r["aliasOf"]) == want and r["witness"].startswith("pending")


def test_volume_and_unknown_spellings_are_refused_by_name():
    assert "for no other exchange" in pb.resolve("USI:UPVOL.AM")["refusal"]
    assert "not a breadth spelling" in pb.resolve("USI:TICK")["refusal"]
    assert pb.read("USI:TICK")["state"] == "refused"


def test_a_volume_or_average_name_reads_the_series_uct_holds(monkeypatch):
    """(owner 2026-12-26) The breadth creation engine's series where it makes one, the breadth library's where it is
    stored; a net is up less down on the sessions both hold; every name resolves to a series that exists."""
    from api.services import breadth_house as bh, breadth_symbols as bs
    held = {"NYSE:UVOL": [("2026-12-22", 5.0), ("2026-12-23", 9.0)], "NYSE:DVOL": [("2026-12-23", 4.0)],
            "SP500:A50": [("2026-12-23", 61.5)]}
    monkeypatch.setattr(bh, "daily", lambda sid: tuple(zip(*held[sid])) if sid in held else ([], []))
    assert [r["c"] for r in pb.fetch_rows("nyse", "up_volume")] == [5.0, 9.0]
    assert [(r["d"], r["c"]) for r in pb.fetch_rows("nyse", "net_volume")] == [("2026-12-23", 5.0)]
    # `INDEX:NVLU` is quoted in millions of shares
    held["NYSE:UVOL"] = [("2026-12-23", 1_266_354_321.0)]
    assert pb.fetch_rows(*pb.SPELLINGS["USI:NVLU"]) == [{"d": "2026-12-23", "o": None, "h": None, "l": None, "c": 1266.35}]
    assert pb.definition("nyse", "up_volume_m").endswith("In millions of shares.")
    assert pb.fetch_rows("sp500", "above_50") == [{"d": "2026-12-23", "o": None, "h": None, "l": None, "c": 61.5}]
    asked = []
    bars = [{"t": "2026-12-22", "o": 1, "h": 3, "l": 1, "c": 2, "ohlc": 1}, {"t": "2026-12-23", "o": 2, "h": 2, "l": 2, "c": 2},
            {"t": "2999-01-01", "o": 2, "h": 2, "l": 2, "c": 2}]                                   # not finished
    monkeypatch.setattr(bs, "build_breadth_bars", lambda sid, tf, n: asked.append(sid) or {"bars": bars})
    assert pb.fetch_rows("us", "above_200") == [{"d": "2026-12-22", "o": 1, "h": 3, "l": 1, "c": 2},
                                                {"d": "2026-12-23", "o": None, "h": None, "l": None, "c": 2}]
    assert asked == ["US:A200"]
    library = {r["symbol"] for r in bs.library_rows(["us", "nasdaq"])}
    for uni, metric in pb.SPELLINGS.values():
        if metric.startswith("above_") or metric.endswith("_volume") and metric != "net_volume" or uni == "us":
            assert pb.series_of(uni, metric) in set(bh.SERIES) | library, (uni, metric)
        assert pb.definition(uni, metric).startswith({"cboe": "The put/call ratio Cboe", "fred": "FRED:"}.get(uni, "UCT breadth"))


def test_a_put_call_name_reads_cboes_ratio_for_those_options(monkeypatch):
    """`USI:PCC` is every option, `USI:PCCE` stock and fund options, `USI:PCCI` index options: never one for another."""
    from api.services.market_indicators import registry, series
    held = {"CBOE:PCC": .72, "CBOE:PCCE": .6967, "CBOE:PCCI": .7387}
    monkeypatch.setattr(series, "daily_bars", lambda sid, last_out=None: [{"t": "2026-12-23", "o": held[sid], "h": held[sid], "l": held[sid], "c": held[sid]}])
    assert [r["c"] for r in pb.fetch_rows(*pb.SPELLINGS["USI:PCC"])] == [.72]
    assert [r["c"] for r in pb.fetch_rows(*pb.SPELLINGS["USI:PCCE"])] == [.6967]
    assert [r["c"] for r in pb.fetch_rows(*pb.SPELLINGS["USI:PCCI"])] == [.7387]
    assert all(registry.get(s) is not None for s in held)


def test_an_economic_series_reads_whole_dollars_and_persons_as_published(monkeypatch):
    """(2026-12-27) FRED states M2 in billions and payrolls in thousands; TradingView draws both in full, a rate as it is."""
    from api.services import fred_series
    units = {"M2SL": "Billions of Dollars", "WALCL": "Millions of U.S. Dollars", "PAYEMS": "Thousands of Persons", "JTSJOL": "Level in Thousands", "DGS10": "Percent"}
    held = {"M2SL": 23623.4, "WALCL": 6749679.0, "PAYEMS": 159209.0, "JTSJOL": 7739.0, "DGS10": 5.02}
    monkeypatch.setattr(fred_series, "read_doc", lambda sid: {"meta": {"units": units[sid]}, "rows": []})
    monkeypatch.setattr(fred_series, "build_bars", lambda t, tf, n: {"bars": [{"t": "2026-12-23", "o": 1, "h": 1, "l": 1, "c": held[t[5:]]},
                                                                              {"t": "2999-01-01", "o": 1, "h": 1, "l": 1, "c": 1}]})
    got = {k: pb.fetch_rows(*pb.SPELLINGS[f"USI:FRED.{k}"]) for k in held}
    assert {k: r[0]["c"] for k, r in got.items()} == {"M2SL": 23_623_400_000_000, "WALCL": 6_749_679_000_000, "PAYEMS": 159_209_000,
                                                      "JTSJOL": 7_739_000, "DGS10": 5.02}
    assert all(len(r) == 1 and r[0]["o"] is None for r in got.values())           # no unfinished session, and no invented open
    # refused by its licence or not fetched yet: said so and asked again, never an empty history kept as one
    monkeypatch.setattr(fred_series, "build_bars", lambda t, tf, n: {"bars": [], "note": "UCT does not hold FRED:M2 yet."})
    doc = pb.refresh("fred", "M2", now=1_000)
    assert (doc["state"], doc["rows"]) == ("unavailable", [])


def test_a_series_not_built_yet_is_asked_for_again_soon(monkeypatch):
    from api.services import breadth_house as bh
    monkeypatch.setattr(bh, "daily", lambda sid: ([], []))
    assert pb.refresh("sp500", "above_50", now=1_000)["state"] == "unavailable"
    kicked = []
    monkeypatch.setattr(pb, "kick", lambda u, m: kicked.append((u, m)) or True)
    assert pb.read("USI:S5FI", now=1_100)["rows"] == [] and not kicked
    pb.read("USI:S5FI", now=1_000 + pb.EMPTY_TTL_S + 1)
    assert kicked == [("sp500", "above_50")]


def test_a_failed_refresh_keeps_the_copy(history, monkeypatch):
    pb.refresh("nyse", "advancing", now=1_000)
    monkeypatch.setattr(pb, "_history", lambda u, m: (_ for _ in ()).throw(RuntimeError("authority off")))
    doc = pb.refresh("nyse", "advancing", now=2_000)
    assert doc["state"] == "unavailable" and doc["staleSince"] == 1_000 and doc["rows"]


def test_the_snapshot_is_written_atomically(history, monkeypatch):
    pb.refresh("nyse", "advancing", now=1_000)
    path = pb._path("nyse", "advancing")
    before = open(path, "rb").read()
    monkeypatch.setattr(pb.json, "dump", lambda *a, **k: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(OSError):
        pb.refresh("nyse", "advancing", now=2_000)
    assert open(path, "rb").read() == before
    assert [n for n in os.listdir(os.path.dirname(path)) if n.endswith(".tmp")] == []


def test_the_live_catalog_serves_uct_breadth_since_esc03_was_answered():
    """⚰️ Was `test_the_live_catalog_refuses_uct_breadth_today` (ESC-03 open, the pair read R). ESC-03 ANSWERED BY THE
    OWNER 2026-11-22: (massive, derived_analytics) reads LA for member display, so the catalog passes uct_breadth."""
    assert pb.licence_refusal() is None


def test_the_licence_refusal_is_still_the_catalogs_own_decision(monkeypatch):
    """The pass above is the LIVE table's, not a constant: put the pair back to R and the member is refused by name."""
    from api.services import provider_licensing_class as plc
    monkeypatch.setitem(plc._TABLE, ("massive", "derived_analytics"), plc.LicensingClassEntry("R", "test", "T-11"))
    r = pb.licence_refusal()
    assert r and r["guard"] == "pine-data:licence" and "`UCT:`" in r["sentence"]


# ── the route ───────────────────────────────────────────────────────────────────────────────────────────────────
def _client(user):
    app = FastAPI()
    app.include_router(route.router)
    app.dependency_overrides[route.require_paid] = lambda: user
    return TestClient(app)


MEMBER = {"id": "m", "role": "member", "plan": "pro"}
ADMIN = {"id": "a", "role": "admin", "plan": "pro"}


def test_dark_by_default_member_404_admin_reads(history):
    pb.refresh("nyse", "advancing")
    assert _client(MEMBER).get("/api/pine/breadth/USI:ADVN.NY").status_code == 404
    r = _client(ADMIN).get("/api/pine/breadth/USI:ADVN.NY")
    assert r.status_code == 200 and r.json()["rows"][0]["c"] == 1800


def test_at_all_a_member_is_served_and_refused_only_when_the_licence_refuses(history, monkeypatch):
    """⚰️ Was `test_at_all_a_member_is_refused_by_the_licence_not_served` (ESC-03 open). Since 2026-11-22 the live
    catalog passes uct_breadth, so a paid member at `all` reads the rows; a refusing licence still refuses by name."""
    pb.refresh("nyse", "advancing")
    monkeypatch.setenv("PINE_BREADTH_SUPPLY_ENABLED", "all")
    r = _client(MEMBER).get("/api/pine/breadth/USI:ADVN.NY")
    assert r.status_code == 200 and r.json()["state"] == "ready" and r.json()["rows"][0]["c"] == 1800
    assert r.json()["label"] == "UCT breadth"
    monkeypatch.setattr(pb, "licence_refusal", lambda: {"guard": "pine-data:licence", "sentence": "s"})
    r = _client(MEMBER).get("/api/pine/breadth/USI:ADVN.NY")
    assert r.status_code == 200 and r.json()["state"] == "refused" and "rows" not in r.json()


def test_off_and_a_typo_are_404_for_everyone(history, monkeypatch):
    for v in ("off", "admin"):
        monkeypatch.setenv("PINE_BREADTH_SUPPLY_ENABLED", v)
        assert _client(ADMIN).get("/api/pine/breadth/USI:ADVN.NY").status_code == 404


def test_pending_is_202(history, monkeypatch):
    monkeypatch.setattr(pb._POOL, "submit", lambda fn: None)
    r = _client(ADMIN).get("/api/pine/breadth/USI:DECL.NY")
    assert r.status_code == 202 and r.headers["retry-after"] == "5"
