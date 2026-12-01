"""⭐⭐ FRED / ALFRED BY SERIES ID, POINT IN TIME (2026-11-30, owner ruling OR-2026-11-30-ALL-DATA).

Rails, on the committed ALFRED slice (`tests/fixtures/econ/fred/alfred_BAMLH0A0HYM2_slice.json`, CONSTRUCTED from FRED's
documented response shape: no FRED key exists anywhere UCT runs, so nothing could be recorded) and a fake HTTP client
(no network, no R2):

  * VINTAGE PLACEMENT: a value is drawn from the first session AFTER the day ALFRED shows it published; a revised value
    never appears on a date before its own vintage day; a revision of an OLDER period never stands for the series; a
    value ALFRED published as missing is a hole, never the older value carried;
  * the store is append-only and an incremental read (ALFRED clips older vintages to the asked ``realtime_start``)
    appends nothing it already holds;
  * REFUSED BY NAME: no key ("FRED key not configured"), an unknown series ("FRED holds no series <ID>"), an id not
    FRED's shape, no owner ruling (the licensing gate reads the ruling row);
  * a series with no ALFRED history begins the day UCT first recorded it, and says so;
  * the footprint is bounded (new series per day, series per pass, the web tier's asks) and the key never reaches an
    acquisition row or an artifact.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import fred_series as FS
from api.services.econ import fred as F
from api.services.econ import licensing as L
from api.services.econ import serving
from api.services.econ import store as S
from api.services.econ.http import Response

FIX = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "econ" / "fred" /
                  "alfred_BAMLH0A0HYM2_slice.json").read_text(encoding="utf-8"))
ET = ZoneInfo("America/New_York")
KEY = "fixture-fred-key-0123456789abcdef"
SID = "BAMLH0A0HYM2"
NOW = int(datetime(2026, 11, 12, 20, 0, tzinfo=ET).timestamp())


def _resp(status, doc):
    return Response(status=status, headers={}, content=json.dumps(doc).encode(), url_redacted="redacted")


class FakeHttp:
    """Answers FRED's two endpoints from the fixture; records every request (to prove the bounds and the redaction)."""

    def __init__(self, observations=None, mode="ok"):
        self.calls = []
        self.observations = observations if observations is not None else FIX["observations"]
        self.mode = mode

    def get(self, url, params=None, **_kw):
        self.calls.append((url, dict(params or {})))
        p = params or {}
        if self.mode == "unknown":
            return _resp(400, FIX["errors"]["unknown"])
        if url.endswith("/series"):
            return _resp(200, FIX["series"])
        if self.mode == "no_alfred" and "realtime_start" in p:
            return _resp(400, FIX["errors"]["no_alfred"])
        obs = self.observations
        if "realtime_start" not in p:
            # FRED's CURRENT values: one row per date, the vintage in force today
            rows = [o for o in obs["observations"] if o["realtime_end"] == F.REALTIME_END]
            return _resp(200, {**obs, "observations": rows, "count": len(rows)})
        if "realtime_start" in p and p["realtime_start"] != F.REALTIME_START:
            # ALFRED's incremental answer: rows whose vintage started earlier are CLIPPED to the asked start
            lo = p["realtime_start"]
            rows = [{**o, "realtime_start": max(o["realtime_start"], lo)} for o in obs["observations"]
                    if o["realtime_end"] >= lo]
            obs = {**obs, "observations": rows, "count": len(rows)}
        return _resp(200, obs)


@pytest.fixture
def env(tmp_path, monkeypatch):
    art = tmp_path / "artifacts"
    art.mkdir()
    monkeypatch.setenv("ECON_SERVING_SOURCE", "local")
    monkeypatch.setenv("ECON_ARTIFACT_DIR", str(art))
    monkeypatch.setenv("ECON_PUBLISH_R2", "0")
    monkeypatch.setenv("FRED_API_KEY", KEY)
    monkeypatch.setattr(F, "SERIES", {SID: F.SERIES[SID]})      # one series: the fake answers every id the same
    serving.clear_cache()
    FS._demand.update({"day": None, "n": 0, "at": {}})
    st = S.connect(str(tmp_path / "econ.db"))
    yield {"store": st, "root": str(art), "tmp": tmp_path}
    st.close()
    serving.clear_cache()


def _run(e, http, now=NOW, **kw):
    out = F.run(e["store"], http, now, publish=True, local_root=e["root"], r2=False, extra=[SID], **kw)
    serving.clear_cache()
    return out


def _bars(now=NOW, ticker=f"FRED:{SID}"):
    return FS.build_bars(ticker, "D", 5000, now=now)


def _session_after(day: str) -> str:
    from api.services import data_freshness as df
    return df.next_session(date.fromisoformat(day)).isoformat()


def oracle(day: str):
    """INDEPENDENT of the code under test: the value UCT knew on session ``day`` from the raw ALFRED rows alone: every
    vintage whose day is before ``day`` (a vintage is known from the session after its day), the newest observation
    date among them, and that date's latest such vintage. None = a hole (ALFRED's '.')."""
    known = [o for o in FIX["observations"]["observations"] if _session_after(o["realtime_start"]) <= day]
    if not known:
        return "before"
    newest = max(o["date"] for o in known)
    v = max((o for o in known if o["date"] == newest), key=lambda o: o["realtime_start"])["value"]
    return None if v == "." else float(v)


# ── vintage placement ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_vintage_is_placed_at_the_end_of_its_day_new_york_time():
    rows = F.alfred_vintages(FIX["observations"]["observations"], "D")
    first = rows[0]
    assert first["ps"] == "2026-11-02" and first["v"] == 91.01
    assert datetime.fromtimestamp(first["t"], ET) == datetime(2026, 11, 3, 23, 59, 59, tzinfo=ET)
    assert [r["v"] for r in rows if r["ps"] == "2026-11-06"] == [None, 95.01]      # '.' is a gap, never 0


def test_every_bar_is_what_alfred_shows_was_known_and_no_revision_is_early(env):
    out = _run(env, FakeHttp())
    assert out["status"] == "ok" and [r["id"] for r in out["refreshed"]] == [SID]
    b = _bars()
    got = {x["t"]: x["c"] for x in b["bars"]}
    assert got, b
    assert got == {"2026-11-04": 91.01, "2026-11-05": 92.01, "2026-11-06": 93.01, "2026-11-11": 96.01,
                   "2026-11-12": 96.01}
    for day, v in got.items():                                   # each bar is the independent oracle's value
        assert oracle(day) == v, day
    # ⛔ the newest period's revision (93.02, ALFRED day 2026-11-06) is never on a date before the session after it,
    # and the OLDER period's revision (91.02) is never the series' value at all
    assert 91.02 not in got.values()
    for day, v in got.items():
        if v == 93.02:
            assert day > "2026-11-06"
    # ALFRED published 2026-11-06 as missing: the session it became known is a HOLE, never 94.01 carried
    assert "2026-11-09" not in got and "2026-11-10" not in got
    assert min(got) == "2026-11-04"                              # nothing before the first vintage's next session
    assert b["freshness"]["historyBasis"] == "published" and "ALFRED" in b["freshness"]["historyFrom"]
    assert b["notice"] == L.FRED_NOTICE


def test_the_store_is_append_only_and_an_incremental_read_appends_nothing_it_holds(env):
    _run(env, FakeHttp())
    n = len(env["store"].vintages(F.store_id(SID)))
    assert n == 9                                                # every vintage, '.' included (a gap)...
    later = NOW + F.REFRESH_EVERY_S + 60
    http = FakeHttp()
    out = _run(env, http, now=later)
    assert out["refreshed"][0]["written"] == 0                   # ...and clipped re-reads add nothing
    obs_calls = [p for u, p in http.calls if u.endswith("/series/observations")]
    assert obs_calls and obs_calls[0]["realtime_start"] == "2026-11-07"   # last vintage day less the overlap
    with pytest.raises(Exception):
        env["store"].conn.execute("DELETE FROM observation")


def test_a_series_without_alfred_history_begins_the_day_uct_recorded_it(env):
    _run(env, FakeHttp(mode="no_alfred"))
    b = _bars(now=NOW + 86400)
    rec = datetime.fromtimestamp(NOW, ET).date().isoformat()
    # everything was learned at NOW (after the 11-12 close): drawn from the NEXT session on, never before it
    assert [x["t"] for x in b["bars"]] == ["2026-11-13"] and b["bars"][0]["c"] == 96.01
    assert "first recorded" in b["history"] and rec in b["history"]
    rows = env["store"].vintages(F.store_id(SID))
    assert {r.available_at for r in rows} == {NOW} and {r.available_method for r in rows} == {"detected"}


# ── refused by name ───────────────────────────────────────────────────────────────────────────────────────────────────
def test_no_key_refuses_by_name_and_makes_no_request(env, monkeypatch):
    monkeypatch.delenv("FRED_API_KEY")
    http = FakeHttp()
    out = _run(env, http)
    assert out["status"] == "refused" and out["why"] == F.REFUSE_KEY == "FRED key not configured"
    assert http.calls == []
    b = _bars(ticker="FRED:DGS10")
    assert b["bars"] == [] and "FRED key not configured" in b["note"]


def test_an_unknown_series_is_refused_by_name(env):
    _run(env, FakeHttp(mode="unknown"))
    b = _bars()
    assert b["bars"] == [] and b["note"] == f"Not served: FRED holds no series {SID}."


@pytest.mark.parametrize("ticker", ["FRED:", "FRED:bad-id", "FRED:" + "X" * 31, "FRED:DGS10;DROP"])
def test_an_id_not_freds_shape_is_refused_by_name(env, ticker):
    b = _bars(ticker=ticker)
    assert b["bars"] == [] and "is not a FRED series id" in b["note"]


def test_the_licensing_gate_reads_the_ruling_row(env, monkeypatch):
    _run(env, FakeHttp())
    assert _bars()["bars"]
    monkeypatch.delitem(L.OWNER_RULINGS, L.OWNER_RULING_ALL_DATA)
    b = _bars()
    assert b["bars"] == [] and "no owner ruling" in b["note"]
    http = FakeHttp()
    assert _run(env, http)["status"] == "refused" and http.calls == []


def test_an_ice_index_needs_the_ruling_to_cover_ice(env, monkeypatch):
    _run(env, FakeHttp())
    row = dict(L.OWNER_RULINGS[L.OWNER_RULING_ALL_DATA])
    row["covers"] = ("fred", "alfred")
    monkeypatch.setitem(L.OWNER_RULINGS, L.OWNER_RULING_ALL_DATA, row)
    assert L.fred_permitted("DGS10")[0] is True
    b = _bars()
    assert b["bars"] == [] and "ICE" in b["note"]


def test_the_licence_table_rows_cite_the_ruling():
    from api.services.provider_licensing_class import entry_for
    for pair in (("fred", "economic"), ("ice_bofa", "indices")):
        e = entry_for(*pair)
        assert e.licensing_class == "LA" and e.register_row == "T-107" and L.OWNER_RULING_ALL_DATA in e.note


# ── footprint ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_series_uct_does_not_hold_is_asked_for_once_and_the_asks_are_bounded(env, monkeypatch):
    b = _bars(ticker="FRED:DGS10")
    assert "has been asked for" in b["note"]
    marker = Path(env["root"], *F.demand_key("DGS10").split("/"))
    assert marker.exists()
    assert FS.ask("DGS10", NOW) is False                         # once per id per window
    monkeypatch.setattr(FS, "DEMAND_PER_DAY", 2)
    FS._demand.update({"day": None, "n": 0, "at": {}})
    assert FS.ask("AAA", NOW) and FS.ask("BBB", NOW) and FS.ask("CCC", NOW) is False
    asked = F.demanded(env["root"], False, NOW)
    assert {"DGS10", "AAA", "BBB"} <= set(asked) and "CCC" not in asked


def test_a_pass_is_bounded(env, monkeypatch):
    state = F.State(None)
    wanted = {f"S{i:03d}": NOW for i in range(100)}
    picked = F.due(state, wanted, NOW)
    assert len(picked) == F.SERIES_PER_TICK
    state.doc["new"] = {"day": datetime.fromtimestamp(NOW, ET).date().isoformat(), "n": F.MAX_NEW_PER_DAY}
    assert F.due(state, wanted, NOW) == []                       # no new series past the day's bound
    state.doc["series"]["OLD"] = {"lastRefresh": NOW - 60}
    assert F.due(state, {"OLD": NOW}, NOW) == []                 # refreshed once a day, never sooner


def test_the_key_never_reaches_a_row_or_an_artifact(env):
    http = FakeHttp()
    _run(env, http)
    assert all(p.get("api_key") == KEY for _u, p in http.calls)  # it travels to FRED...
    rows = env["store"].conn.execute("SELECT request_key, COALESCE(error,'') FROM acquisition").fetchall()
    assert rows and all(KEY not in r[0] and KEY not in r[1] for r in rows)
    for p in Path(env["root"]).rglob("*"):
        if p.is_file():
            data = p.read_bytes()
            import gzip
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            assert KEY.encode() not in data, p                   # ...and nowhere else


def test_the_bars_doors_serve_fred_on_this_pod_and_refuse_it_everywhere_else(env):
    from api.routers import bars
    _run(env, FakeHttp())
    assert bars.is_fred_symbol("FRED:DGS10") and bars.is_fred_symbol("fred:x") and not bars.is_fred_symbol("DGS10")
    ok = json.loads(bars._fred_response(f"FRED:{SID}", "D", 5000).body)
    assert ok["pit"] is True and ok["bars"]
    for resp in (bars.serve_bars(f"FRED:{SID}", "D", 200), bars.serve_bars_history(f"FRED:{SID}", "D", 200)):
        assert resp.status_code == 404 and json.loads(resp.body)["bars"] == []


def test_the_service_loop_runs_the_provider_dormant_without_a_key(env, monkeypatch):
    monkeypatch.delenv("FRED_API_KEY")
    from api.services.econ.service import EconService
    svc = EconService(env["store"], entries=[], http=FakeHttp(), publish=False, feeds=False,
                      registry_validator=lambda: [])
    svc.boot()
    svc._maybe_fred(NOW)
    assert svc.last_fred["status"] == "refused" and svc.last_fred["why"] == "FRED key not configured"
    assert svc._build_status(NOW)["fred"]["why"] == "FRED key not configured"
