"""The Earnings Pack: what is published, what is refused, and that packing changes nothing."""
from __future__ import annotations

import gzip
import json
from datetime import date

import pytest

from api.services import data_sync, earnings_pack as ep
from api.services import earnings_intel as ei
from api.services import fundamentals_snapshot_store as store

METHOD = "Surprise is measured against the consensus on the same basis as the actual, or not shown."


def rec(sym="AAA", *, quarters=None, estimates=None, **kw):
    return {"ticker": sym, "quarters": quarters if quarters is not None else [
                q(2026, 3, 2.05, 114e9), q(2026, 2, 2.02, 109e9)],
            "estimates": estimates if estimates is not None else [
                {"fiscal_year": 2026, "fiscal_quarter": 4, "label": "FY2026 Q4", "eps_estimate": 2.9}],
            "annual": {"reported": [], "estimates": []}, "summary": {"eps_beats": 12},
            "meta": {"surprise_method": METHOD, "age_seconds": 40, "stale": True}, **kw}


def q(fy, fq, eps, rev, **kw):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "label": f"FY{fy} Q{fq}", "eps_actual": eps,
            "revenue_actual": rev, "eps_yoy_pct": 12.3456789012, "note": None, **kw}


@pytest.fixture
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


@pytest.fixture
def r2(monkeypatch):
    box, order = {}, []

    def put(key, data, ctype):
        box[key] = data
        order.append(key)
        return True
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", put)
    monkeypatch.setattr(data_sync, "get_bytes", box.get)
    monkeypatch.setattr(ep, "_prune", lambda keep: None)
    monkeypatch.setattr(ep, "MIN_COMPANIES", 2)
    box["_order"] = order
    return box


# ── packing changes nothing ─────────────────────────────────────────────────
def _read(built, sym):
    gz = built["shards"][f"earningspack/{built['manifest']['version']}/{ep.shard_of(sym):03d}.json.gz"]
    shard = json.loads(gzip.decompress(gz))
    return ep.decode(json.loads(shard["t"][sym]), shard["strings"])


def test_a_packed_record_unpacks_to_the_record():
    r = rec(quarters=[q(2026, 3, 2.05, 114477000000.0, reason="no estimate"), q(2026, 2, -0.12, 109e9)])
    got = _read(ep.build([("AAA", r)]), "AAA")
    want = json.loads(json.dumps(r))
    want["meta"] = {"surprise_method": METHOD}               # how old one answer was is not the record
    want["quarters"][1]["reason"] = None                      # every row of a table has every column
    for row in want["quarters"]:
        row["eps_yoy_pct"] = 12.34568                        # shortened, at seven figures
    assert got == want


def test_a_sentence_every_company_shares_is_stored_once():
    built = ep.build([(f"A{i}", rec(f"A{i}")) for i in range(60)])
    for key, gz in built["shards"].items():
        assert gzip.decompress(gz).decode().count("Surprise is measured") <= 1


def test_the_version_moves_only_when_the_numbers_do():
    v = lambda **kw: ep.build([("AAA", rec(**kw))])["manifest"]["version"]
    assert v() == v()
    assert ep.build([("AAA", {**rec(), "meta": {"surprise_method": METHOD, "age_seconds": 999}})]
                    )["manifest"]["version"] == v()
    assert v(quarters=[q(2026, 3, 2.06, 114e9)]) != v()


# ── what may be shown ───────────────────────────────────────────────────────
def test_a_good_record_has_no_defects():
    assert ep.defects(rec()) == []


@pytest.mark.parametrize("bad,says", [
    (dict(quarters=[], estimates=[]), "no quarters"),
    (dict(quarters=[q(2026, 3, 1, 5e9), q(2026, 3, 1, 6e9)]), "twice"),
    (dict(quarters=[q(2026, 2, 1, 5e9), q(2026, 3, 1, 6e9)]), "out of order"),
    (dict(quarters=[q(2026, 3, None, None)]), "no figures"),
    (dict(quarters=[q(2026, 3, 1.9, 6863e6), q(2026, 2, 2.63, 6863e6)]), "repeats"),     # MMC
    (dict(quarters=[q(2026, 3, -0.03, 29e6), q(2026, 2, -0.03, 29e6)]), "repeats"),      # a quarter copied
    (dict(estimates=[{"fiscal_year": 2027, "fiscal_quarter": 1}] * 2), "estimate twice"),  # MU
    (dict(estimates=[{"fiscal_year": 2026, "fiscal_quarter": 3}]), "already reported"),
])
def test_each_fault_is_named(bad, says):
    assert any(says in d for d in ep.defects(rec(**bad)))


def test_a_company_with_no_sales_is_not_a_repeat():
    """A pre-revenue biotech reports the same zero, or the same token figure, every quarter."""
    assert ep.defects(rec(quarters=[q(2026, 3, -1.1, 0), q(2026, 2, -1.2, 0)])) == []
    assert ep.defects(rec(quarters=[q(2026, 3, -1.1, 1000), q(2026, 2, -1.2, 1000)])) == []


def test_a_bad_record_is_replaced_by_the_last_good_one(disk):
    store.put(ei._KIND, "AAA", rec(), 1e6)
    store.put(ei._KIND, "BBB", rec("BBB", quarters=[q(2026, 3, None, None)]), 1e6)
    bad = {}
    assert [s for s, _ in ep.collect(["BBB", "AAA", "CCC"], bad)] == ["AAA"]   # never good, never held
    assert set(bad) == {"BBB"}
    store.put(ei._KIND, "AAA", rec(quarters=[q(2026, 3, None, None)]), 1e6)
    got = dict(ep.collect(["AAA"], bad))
    assert got["AAA"]["quarters"][0]["eps_actual"] == 2.05 and "AAA" in bad


# ── publishing ──────────────────────────────────────────────────────────────
def _pack(n, eps=2.0):
    return ep.build([(f"A{i}", rec(f"A{i}", quarters=[q(2026, 3, eps, 5e9)])) for i in range(n)])


def test_the_manifest_is_written_after_every_shard(r2):
    ep.publish(_pack(10))
    assert r2["_order"][-1] == "earningspack/latest.json" and len(r2["_order"]) == ep.NUM_SHARDS + 1


def test_a_pack_that_lost_companies_is_refused_and_the_live_one_stays(r2):
    live = ep.publish(_pack(100))
    with pytest.raises(ep.EarningsPackError):
        ep.publish(_pack(89, eps=3.0))
    assert json.loads(r2["earningspack/latest.json"])["version"] == live["version"]
    assert ep.publish(_pack(91, eps=3.0))["previous"] == live["version"]      # control


def test_a_tiny_pack_and_a_failed_upload_are_refused(r2, monkeypatch):
    with pytest.raises(ep.EarningsPackError):
        ep.publish(_pack(1))
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a: False)
    with pytest.raises(ep.EarningsPackError):
        ep.publish(_pack(10))
    assert "earningspack/latest.json" not in r2


def test_an_unchanged_night_uploads_nothing(r2):
    ep.publish(_pack(10))
    n = len(r2["_order"])
    ep.publish(_pack(10))
    assert len(r2["_order"]) == n


# ── the night's work ────────────────────────────────────────────────────────
TODAY = date(2026, 12, 10)


def _age(sym, days, **kw):
    import time
    store.put(ei._KIND, sym, rec(sym, **kw), 1e6, now=time.time() - days * 86400)


def test_what_is_due_and_in_what_order(disk, monkeypatch):
    _age("FRESH", 1)
    _age("OLD", 8)
    _age("OLDER", 20)
    _age("REPORTS", 1, next_report_date="2026-12-11")
    _age("REPORTED", 1, quarters=[q(2026, 3, 1, 5e9, report_date="2026-12-09")])
    built = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: built.append(s) or {"ok": 1})
    r = ep.refresh_records(["FRESH", "OLD", "OLDER", "REPORTS", "REPORTED", "NEW"], today=TODAY,
                           sleep=lambda s: None)
    assert built == ["NEW", "REPORTED", "REPORTS", "OLDER", "OLD"] and r["due"] == 5


def test_a_record_with_retired_source_figures_is_rebuilt_early(disk, monkeypatch):
    _age("CLEAN", 1, estimates=[{"label": "Q4 2026", "source": "fmp/finnhub-consensus"}])
    _age("YEST", 1, estimates=[{"label": "Q4 2026", "source": "fmp/yfinance-consensus"}])
    _age("YQTR", 1, quarters=[q(2026, 2, 1, 5e9, report_date="2026-08-01", source="yfinance-statement")])
    _age("YMETA", 1, meta={"actuals_source": "yfinance-statement"})
    _age("JUST", 0.2, estimates=[{"label": "Q4 2026", "source": "fmp/yfinance-consensus"}])
    built = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: built.append(s) or {"ok": 1})
    r = ep.refresh_records(["CLEAN", "YEST", "YQTR", "YMETA", "JUST"], today=TODAY, sleep=lambda s: None)
    assert sorted(built) == ["YEST", "YMETA", "YQTR"] and r["due"] == 3


def test_the_companies_people_look_at_come_first(disk, monkeypatch):
    monkeypatch.setattr(ep, "_first", lambda: {"ZED"})
    built = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: built.append(s) or {"ok": 1})
    ep.refresh_records(["AAA", "ZED"], today=TODAY, sleep=lambda s: None)
    assert built == ["ZED", "AAA"]


def test_a_company_whose_vendor_call_was_refused_is_built_again(disk, monkeypatch):
    from api.services import finnhub_client as fh
    built, denied, slept = [], [0], []

    def build(s):
        built.append(s)
        denied[0] += len(built) == 1                          # the first build is refused a call
        return {"ok": len(built)}
    monkeypatch.setattr(fh, "fh_budget_denied_total", lambda: denied[0])
    monkeypatch.setattr(ei, "refresh_earnings", build)
    ep.refresh_records(["AAA", "BBB"], today=TODAY, sleep=slept.append)
    assert built == ["AAA", "AAA", "BBB"] and ep.SHED_WAIT_S in slept


def test_the_leaders_lists_are_read():
    assert {"NVDA", "AAPL"} <= ep._first() and len(ep._first()) > 450


def test_an_unfinished_night_goes_straight_on_and_a_finished_one_is_marked(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    # Already done today, of the old kind of record: not finished.
    (tmp_path / ".earnings_pack_day").write_text(f"{ep.datetime.now(ep._ET).date().isoformat()} old")
    left, waits = [1, 1, 0], []
    monkeypatch.setattr(ep, "_check_sources", lambda: None)

    def night():
        ep._status["left"] = left.pop(0)
        if len(left) == 1:
            raise ep.EarningsPackError("too small")       # refused part-way through a rebuild: goes on
        return {}
    monkeypatch.setattr(ep, "run_night", night)

    def sleep(s):
        waits.append(s)
        if len(waits) == 5:
            raise SystemExit
    monkeypatch.setattr(ep.time, "sleep", sleep)
    with pytest.raises(SystemExit):
        ep._loop()                                        # the fifth: marked, so not run again
    assert waits[1:] == [5, 5, ep._POLL_S, ep._POLL_S]
    assert (tmp_path / ".earnings_pack_day").read_text().endswith(ei._KIND)


def _clock(monkeypatch, *moments):
    """ep.datetime.now() answering each moment in turn (ET), the last one after."""
    times = [ep.datetime(*m, tzinfo=ep._ET) for m in moments]

    class Clock(ep.datetime):
        @classmethod
        def now(cls, tz=None):
            return times.pop(0) if len(times) > 1 else times[0]
    monkeypatch.setattr(ep, "datetime", Clock)


def _nights(monkeypatch, tmp_path, marker, *moments, passes=None):
    """Run the loop over `moments`; the nights it ran a pass for."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    if marker is not None:
        (tmp_path / ".earnings_pack_day").write_text(marker)
    ran = []
    monkeypatch.setattr(ep, "_check_sources", lambda: None)
    monkeypatch.setattr(ep, "foreign_reading", lambda: False)

    def night():
        ran.append(ep.datetime.now(ep._ET).isoformat()[:16])
        ep._status["left"] = 0
        return {}
    monkeypatch.setattr(ep, "run_night", night)
    _clock(monkeypatch, *moments)
    n = [0]

    def sleep(s):
        n[0] += 1
        if n[0] > len(moments):
            raise SystemExit
    monkeypatch.setattr(ep.time, "sleep", sleep)
    with pytest.raises(SystemExit):
        ep._loop()
    return ran


def test_a_night_that_ends_after_midnight_is_marked_by_its_evening(tmp_path, monkeypatch):
    """2026-12-15: Monday's night, finished at 01:00 Tuesday, was marked Tuesday; Tuesday's 18:00 never ran."""
    ran = _nights(monkeypatch, tmp_path, f"2026-12-13 night {ei._KIND}",
                  (2026, 12, 14, 12, 0), (2026, 12, 14, 12, 0), (2026, 12, 15, 1, 0),
                  (2026, 12, 15, 1, 0), (2026, 12, 15, 12, 0), (2026, 12, 15, 18, 5), (2026, 12, 15, 18, 5))
    assert ran == ["2026-12-15T01:00", "2026-12-15T18:05"]
    assert (tmp_path / ".earnings_pack_day").read_text() == f"2026-12-15 night {ei._KIND}"


def test_a_night_marked_the_old_way_runs_once_overnight(tmp_path, monkeypatch):
    """Tuesday's skipped night, marked "2026-12-15 <kind>" at 01:00: the deploy runs it that night."""
    ran = _nights(monkeypatch, tmp_path, f"2026-12-15 {ei._KIND}",
                  (2026, 12, 15, 23, 40), (2026, 12, 15, 23, 40), (2026, 12, 16, 0, 30), (2026, 12, 16, 0, 30))
    assert ran == ["2026-12-15T23:40"]


def test_no_pass_runs_in_the_day(tmp_path, monkeypatch):
    ran = _nights(monkeypatch, tmp_path, f"2026-12-14 {ei._KIND}", (2026, 12, 15, 12, 0), (2026, 12, 15, 12, 0))
    assert ran == []


def test_the_foreign_read_runs_beside_the_passes_once_at_a_time(disk, monkeypatch):
    """2026-12-13: 20 minutes inside the pass reached ~60 of several hundred foreign filers."""
    import threading
    from api.services import earnings_foreign as ef
    go, calls = threading.Event(), []

    def slow(symbols, budget_s, **kw):
        calls.append(budget_s)
        go.wait(5)
        return {"skipped": True}
    monkeypatch.setattr(ef, "refresh", slow)
    assert ep._foreign_in_background() is True
    assert ep.foreign_reading() is True
    assert ep._foreign_in_background() is False              # running: not a second one
    go.set()
    for _ in range(100):
        if not ep.foreign_reading():
            break
        threading.Event().wait(0.02)
    assert not ep.foreign_reading() and calls == [ep._FOREIGN_BUDGET_S]
    assert ep._FOREIGN_BUDGET_S >= 3600


def test_the_night_is_not_marked_done_while_the_foreign_read_goes_on(disk, tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(ep, "_check_sources", lambda: None)
    monkeypatch.setattr(ep, "run_night", lambda: {})
    monkeypatch.setattr(ep, "foreign_reading", lambda: True)
    waits = []

    def sleep(s):
        waits.append(s)
        if len(waits) == 3:
            raise SystemExit
    monkeypatch.setattr(ep.time, "sleep", sleep)
    with pytest.raises(SystemExit):
        ep._loop()
    assert not (tmp_path / ".earnings_pack_day").exists()     # passes go on, every _POLL_S
    assert waits[1:] == [ep._POLL_S, ep._POLL_S]


def test_a_pass_stops_when_its_time_is_up(disk, monkeypatch):
    clock = iter(range(0, 9000, 200))
    monkeypatch.setattr(ep.time, "monotonic", lambda: next(clock))
    built = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: built.append(s) or {"ok": 1})
    r = ep.refresh_records([f"N{i}" for i in range(9)], today=TODAY, sleep=lambda s: None)
    assert len(built) == ep.PASS_S // 200 and r["left"] == 9 - len(built)


def test_a_pass_stops_at_its_limit(disk, monkeypatch):
    monkeypatch.setattr(ep, "PASS_MAX", 3)
    built = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: built.append(s) or {"ok": 1})
    r = ep.refresh_records([f"N{i}" for i in range(9)], today=TODAY, sleep=lambda s: None)
    assert len(built) == 3 and r["due"] == 9 and r["left"] == 6


def test_a_company_with_nothing_is_asked_again_tomorrow_then_less_often(disk, monkeypatch):
    import time
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: None)
    ep.refresh_records(["NIL"], today=TODAY, sleep=lambda s: None)
    assert ep._due("NIL", TODAY) is None
    assert store.get(ep._NONE, "NIL")[2] == 86400
    real = time.time()
    monkeypatch.setattr(store.time, "time", lambda: real + 90000)
    assert ep._due("NIL", TODAY) == 0
    ep.refresh_records(["NIL"], today=TODAY, sleep=lambda s: None)
    assert store.get(ep._NONE, "NIL")[2] == 2 * 86400


def test_a_record_the_pack_cannot_show_is_rebuilt(disk):
    """Built before the repeat repair, USB's record stayed held out until its next scheduled rebuild."""
    rep = [q(2026, 3, 1.9, 6863e6), q(2026, 2, 2.63, 6863e6)]
    _age("JUST", 0.2, quarters=rep)
    _age("USB", 1, quarters=rep)
    _age("OK", 1)
    assert ep._due("JUST", TODAY) is None                    # just built: not again at once
    assert ep._due("USB", TODAY) == 1.5
    assert ep._due("OK", TODAY) is None                      # control: a sound record of the same age is not


# ── the companies ───────────────────────────────────────────────────────────
def _listing(n, extra=()):
    return [{"ticker": f"C{i}", "type": "CS"} for i in range(n)] + list(extra)


def test_the_universe_is_companies_only(disk):
    got = ep._listing(lambda m: _listing(3, [{"ticker": "SPY", "type": "ETF"}, {"ticker": "WRBpF", "type": "PFD"},
                                             {"ticker": "TSM", "type": "ADRC"}]))
    assert got == ["C0", "C1", "C2", "TSM"]


def test_a_companys_notes_preferreds_and_warrants_are_not_companies():
    """NewtekOne, 2026-12-15: NEWTG, NEWTH, NEWTI (notes) and NEWTO (a preferred) each showed a table."""
    syms = {"NEWT", "NEWTG", "NEWTO", "GOOG", "GOOGL", "GOOGN", "ABCDW", "ZZZZP", "MSFT"}
    ciks = {"NEWT": 1, "NEWTG": 1, "NEWTO": 1, "GOOG": 2, "GOOGL": 2, "GOOGN": 2, "ABCDW": 3, "ZZZZP": 4, "ZZZZ": 5}
    got = ep._without_securities(syms | {"ABCD", "ZZZZ"}, ciks)
    assert {"NEWTG", "NEWTO", "GOOGN"}.isdisjoint(got)
    assert {"NEWT", "GOOG", "GOOGL", "MSFT"} <= got          # a share class stays
    assert {"ABCDW", "ZZZZP"} <= got                          # not filed by the same company: kept
    assert ep._without_securities({"NEWT", "NEWTG"}, {}) == {"NEWT", "NEWTG"}   # the SEC unread: nothing decided


def test_the_universe_leaves_a_companys_securities_out(disk, monkeypatch):
    monkeypatch.setattr(ep, "_named", lambda: set())
    monkeypatch.setattr(ep, "_ciks", lambda: {"NEWT": 1, "NEWTG": 1})
    got = ep.universe(lambda m: [{"ticker": t, "type": "CS"} for t in ("NEWT", "NEWTG", "MSFT")])
    assert got == ["MSFT", "NEWT"]


def test_a_securitys_page_says_whose_it_is():
    ciks = {"NEWT": 1, "NEWTG": 1, "NEWTO": 1, "GOOG": 2, "GOOGL": 2, "ABCDW": 3}
    assert ep.security_of("NEWTG", ciks) == ("NEWT", "a note")
    assert ep.security_of("newto", ciks) == ("NEWT", "a preferred share")
    assert ep.security_of("GOOGL", ciks) is None and ep.security_of("ABCDW", ciks) is None
    assert ep.security_of("NEWT", ciks) is None


def test_a_share_class_is_listed_by_the_symbol_the_table_asks_for(disk):
    """2026-12-11: BRK.B, BF.B, AKO.A were packed under the vendor's dot; the table asks for BRK-B."""
    assert ep._listing(lambda m: [{"ticker": "BRK.B", "type": "CS"}, {"ticker": "BF.A", "type": "CS"}]) == ["BF-A", "BRK-B"]


def test_the_universe_adds_the_companies_the_app_names(disk, monkeypatch):
    """2026-12-11: AES, AVB, EQR were in no night's list, so every open of them waited on the server."""
    monkeypatch.setattr(ep, "_named", lambda: {"AES", "C1"})
    assert ep.universe(lambda m: _listing(2)) == ["AES", "C0", "C1"]


def test_the_named_companies_use_app_symbols(monkeypatch):
    monkeypatch.setattr(ep, "_first", lambda: {"BRK.B"})
    named = ep._named()
    assert {"AAPL", "BRK-B"} <= named and not any("." in s for s in named)


def test_a_cut_listing_never_drops_companies(disk, monkeypatch):
    ep._listing(lambda m: _listing(100))
    monkeypatch.setattr(ep, "_UNIVERSE_DAYS", -1)              # the held list has aged out
    assert len(ep._listing(lambda m: _listing(40))) == 100
    assert len(ep._listing(lambda m: None)) == 100
    assert len(ep._listing(lambda m: _listing(98))) == 98      # control: real delistings do land


# ── serving ─────────────────────────────────────────────────────────────────
@pytest.fixture
def client(r2):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.bars_auth import require_bars_access
    from api.routers import earningspack_router as er
    er._reset()
    app = FastAPI()
    app.include_router(er.router)
    app.dependency_overrides[require_bars_access] = lambda: {}
    yield TestClient(app)
    er._reset()


def test_absent_then_served(client, r2):
    r = client.get("/api/earningspack/manifest")
    assert r.json() == {"available": False} and "no-store" in r.headers["cache-control"]
    m = ep.publish(_pack(10))
    assert client.get("/api/earningspack/manifest").json()["version"] == m["version"]
    r = client.get(f"/api/earningspack/{m['version']}/{ep.shard_of('A1')}")
    assert "A1" in r.json()["t"] and "immutable" in r.headers["cache-control"]


@pytest.mark.parametrize("path", ["e1/99", "e1/x", "..%2Fbarspack/1", "e-1/1", "e1/1"])
def test_only_a_shard_can_be_named(client, path):
    assert client.get(f"/api/earningspack/{path}").status_code == 404


def test_the_pack_is_gated():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import earningspack_router as er
    app = FastAPI()
    app.include_router(er.router)
    c = TestClient(app)
    for path in ("manifest", "e1/1"):
        assert c.get(f"/api/earningspack/{path}").status_code in (401, 403)


def test_the_browsers_fixture_is_what_this_code_packs():
    """app/src/lib/earningsPack.test.js unpacks this file; this is what keeps it the real thing."""
    import pathlib
    p = pathlib.Path(__file__).parents[1] / "app/src/lib/__fixtures__/earningsPackShard.json"
    fx = json.loads(p.read_text(encoding="utf-8"))
    r = rec(quarters=[q(2026, 3, 2.05, 114477000000.0, eps_basis="consensus_comparable"),
                      q(2026, 2, -0.12, 109e9)])
    built = ep.build([("AAA", r)])
    gz = built["shards"][f"earningspack/{built['manifest']['version']}/{ep.shard_of('AAA'):03d}.json.gz"]
    assert fx["shard"] == json.loads(gzip.decompress(gz))
    assert fx["decoded"] == _read(built, "AAA")


def test_two_real_quarters_can_round_to_the_same_million():
    """AGO, 2026-12-10: $199M in two quarters with different EPS held the whole company out of the pack."""
    assert ep.defects(rec(quarters=[q(2025, 3, 2.42, 199e6), q(2025, 2, 1.01, 199e6)])) == []


# ── the coverage report ─────────────────────────────────────────────────────
def test_the_night_reports_coverage_of_what_it_published(disk, monkeypatch):
    from api.services import earnings_coverage as ec
    store.put(ei._KIND, "AAA", rec(), 1e6)
    store.put(ei._KIND, "BBB", rec("BBB", quarters=[q(2026, 3, None, None)]), 1e6)
    store.put(ei._KIND, "ADDED", rec("ADDED"), 1e6)
    # ADDED and FUND are named by the app, not the vendor: ADDED has a record and counts; FUND has none and is no gap.
    monkeypatch.setattr(ep, "universe", lambda: ["AAA", "ADDED", "BBB", "CCC", "FUND"])
    monkeypatch.setattr(ep, "_listing", lambda: ["AAA", "BBB", "CCC"])
    monkeypatch.setattr(ep, "refresh_records", lambda syms: {"built": 0, "left": 0})
    monkeypatch.setattr(ep, "publish", lambda b: {"companies": b["companies"] if "companies" in b else 1, "version": "v"})
    seen = {}
    monkeypatch.setattr(ec, "report", lambda syms, shown, bad: seen.update(syms=syms, shown=set(shown), bad=set(bad)) or {})
    ep.run_night()
    assert seen == {"syms": ["AAA", "ADDED", "BBB", "CCC"], "shown": {"AAA", "ADDED"}, "bad": {"BBB"}}


def test_a_failed_report_never_stops_the_pack(disk, monkeypatch):
    from api.services import earnings_coverage as ec
    monkeypatch.setattr(ep, "universe", lambda: [])
    monkeypatch.setattr(ep, "_listing", lambda: [])
    monkeypatch.setattr(ep, "refresh_records", lambda syms: {"built": 0, "left": 0})
    monkeypatch.setattr(ep, "publish", lambda b: {"companies": 0, "version": "v"})
    monkeypatch.setattr(ec, "report", lambda *a: 1 / 0)
    assert ep.run_night()["version"] == "v"


def test_the_coverage_report_is_for_admins(client):
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import require_admin
    app = client.app
    assert client.get("/api/earningspack/coverage").status_code in (401, 403)
    app.dependency_overrides[require_admin] = lambda: {"role": "admin"}
    r = TestClient(app).get("/api/earningspack/coverage")
    assert r.status_code == 200 and r.json() == {"report": None, "history": []}


def test_the_report_night_board_is_for_admins_and_reads_a_day(client):
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import require_admin
    app = client.app
    assert client.get("/api/earningspack/tonight").status_code in (401, 403)
    app.dependency_overrides[require_admin] = lambda: {"role": "admin"}
    c = TestClient(app)
    assert c.get("/api/earningspack/tonight?day=2026-12-10").json()["day"] == "2026-12-10"
    assert c.get("/api/earningspack/tonight?day=soon").status_code == 400
    assert c.get("/api/earningspack/tonight").json()["reports"] == 0


def _sky(filed, before):
    import time
    from api.services import earnings_sec as es
    qs = [q(2027, 2, 0.95, 727e6, reported=True, period_end="2026-09-26", eps_gaap=None),
          q(2027, 1, 0.88, 710e6, reported=True, period_end="2026-06-27", eps_gaap=before)]
    store.put(es._EPS_KIND, "SKY", {"2026-09-26": filed}, 1e6, now=time.time() - 3 * 86400)   # before the record
    _age("SKY", 1, quarters=qs, estimates=[{"fiscal_year": 2027, "fiscal_quarter": 3, "eps_estimate": 1.1}])


@pytest.mark.parametrize("filed, before, due", [
    ([0.97], 0.89, 1.25),     # SKY, 2026-12-13: the fill shipped, no source moved; rebuilt tonight
    ([9.80], 0.40, None),     # a figure the fill refuses: not rebuilt every night for nothing
    ([0.97, 0.98], 0.89, None),
])
def test_a_record_its_filing_would_give_the_newest_gaap_eps_is_rebuilt_tonight(disk, filed, before, due):
    _sky(filed, before)
    assert ep._due("SKY", TODAY) == due


@pytest.mark.parametrize("q4_gaap, due", [
    (-0.65, 1.26),            # GENC, 2026-12-15: another figure; rebuilt tonight
    (0.31, None),             # agrees: only a mark, which waits for the record's own rebuild
])
def test_a_record_whose_fourth_quarter_is_another_figure_is_rebuilt_tonight(disk, q4_gaap, due):
    from api.services import earnings_sec as es
    qs = [q(2026, 4, q4_gaap, 30e6, reported=True, period_end="2026-09-30", eps_gaap=q4_gaap),
          q(2026, 3, 0.39, 30e6, reported=True, period_end="2026-06-30", eps_gaap=0.39),
          q(2026, 2, 0.26, 30e6, reported=True, period_end="2026-03-31", eps_gaap=0.26),
          q(2026, 1, 0.23, 30e6, reported=True, period_end="2025-12-31", eps_gaap=0.23)]
    store.put(es._Q4_KIND, "GENC", {"2026-09-30": 0.32}, 9e6)
    store.put(es._EPS_KIND, "GENC", {"2025-12-31": [0.23], "2026-03-31": [0.26], "2026-06-30": [0.39]}, 9e6,
              now=__import__("time").time() - 5 * 86400)
    _age("GENC", 1, quarters=qs, estimates=[{"fiscal_year": 2027, "fiscal_quarter": 1, "eps_estimate": 0.3}])
    assert ep._due("GENC", TODAY) == due


def test_the_admin_reads_what_each_check_holds_for_a_company(client, disk):
    from api.middleware.auth_middleware import require_admin
    from api.services import earnings_calendar_estimates as ece
    client.app.dependency_overrides[require_admin] = lambda: {}
    store.put(ece._KIND, "ARGX", {"date": "2027-02-25", "eps": 7.46}, 9e6)
    body = client.get("/api/earningspack/sources/argx").json()
    assert body["ticker"] == "ARGX"
    assert body["sources"]["earnings_calendar_estimates._KIND"]["value"] == {"date": "2027-02-25", "eps": 7.46}
    assert body["sources"]["earnings_sec._EPS_KIND"] is None
    assert client.get("/api/earningspack/sources/a%20b").status_code == 400


def test_the_admin_reads_what_finnhub_says_of_a_company(client, disk, monkeypatch):
    """ARGX, 2026-12-14: no calendar row kept two nights running; the view asks Finnhub as the read does."""
    from api.middleware.auth_middleware import require_admin
    from api.services import earnings_calendar_estimates as ece
    from api.services import finnhub_client
    client.app.dependency_overrides[require_admin] = lambda: {}
    asked = []

    def fh(path, params, timeout=None):
        asked.append(params)
        if params.get("symbol"):
            return {"earningsCalendar": [{"symbol": "ARGX", "date": "2027-02-25", "epsEstimate": 7.46}]}
        return {"earningsCalendar": [{"symbol": "X", "date": "2027-02-26"}, {"symbol": "ARGX", "date": "2027-02-25"}]}
    monkeypatch.setattr(finnhub_client, "fh_get", fh)
    monkeypatch.setattr(ece, "_fetch", lambda a, b: fh("/calendar/earnings", {"from": a, "to": b}))
    body = client.get("/api/earningspack/sources/ARGX?finnhub=1&week=2027-02-20").json()
    assert body["finnhub"]["own"][0]["epsEstimate"] == 7.46
    assert body["finnhub"]["week"]["rows"] == 2 and body["finnhub"]["week"]["has"][0]["date"] == "2027-02-25"
    assert "finnhub" not in client.get("/api/earningspack/sources/ARGX").json()


def test_a_record_older_than_its_filings_is_rebuilt_tonight(disk):
    """New SEC figures for a company used to wait up to six days for its record's next rebuild."""
    import time
    from api.services import earnings_sec as es
    _age("AAA", 1)
    _age("BBB", 1)
    _age("CCC", 0.2)
    store.put(es._KIND, "AAA", {"2026-09-30": [1.0]}, 1e6, now=time.time() - 3600)        # after the record
    store.put(es._KIND, "BBB", {"2026-09-30": [1.0]}, 1e6, now=time.time() - 3 * 86400)   # before it
    store.put(es._KIND, "CCC", {"2026-09-30": [1.0]}, 1e6, now=time.time() - 60)
    assert ep._due("AAA", TODAY) == 1.2
    assert ep._due("BBB", TODAY) is None
    assert ep._due("CCC", TODAY) is None                     # just built: not again at once


def test_the_admin_rebuild_route_is_admin_only_and_keeps_a_failed_build_out(monkeypatch):
    from fastapi.testclient import TestClient
    from fastapi import FastAPI
    from api.routers import earningspack_router as r
    from api.middleware.auth_middleware import require_admin
    app = FastAPI()
    app.include_router(r.router)
    calls = []
    monkeypatch.setattr(ei, "refresh_earnings", lambda s: calls.append(s) or None)
    c = TestClient(app)
    assert c.post("/api/earningspack/rebuild/AAPL").status_code in (401, 403)
    app.dependency_overrides[require_admin] = lambda: {"role": "admin"}
    body = c.post("/api/earningspack/rebuild/aapl").json()
    assert body == {"ticker": "AAPL", "rebuilt": False, "retrieved_at": None} and calls == ["AAPL"]
    assert c.post("/api/earningspack/rebuild/A$B").status_code == 400
