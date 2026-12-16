"""Report night (api/services/earnings_live.py), and the guard that a worse build never replaces a better one."""
import time
from datetime import date, datetime, timedelta

import pytest

from api.services import earnings_intel as ei
from api.services import earnings_live as el
from api.services import fundamentals_snapshot_store as snap
from api.services.cache import cache

TODAY = date.today().isoformat()


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    el._list.update(at=0.0, map={})
    el._tries.clear()
    cache.invalidate(f"{ei._KIND}::AAA")
    yield
    el._list.update(at=0.0, map={})
    cache.invalidate(f"{ei._KIND}::AAA")


def q(fy, fq, rd, eps, **kw):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "report_date": rd, "eps_actual": eps,
            "revenue_actual": 100.0, "eps_basis": "consensus_comparable", **kw}


def record(*quarters, at=1000.0, **kw):
    return {"quarters": list(quarters), "estimates": [], "meta": {"retrieved_at": at}, **kw}


ROW = {"symbol": "AAA", "date": TODAY, "epsActual": 1.5, "revenueActual": 200.0}


# ── is our record behind the vendor ─────────────────────────────────────────
@pytest.mark.parametrize("quarters,expected", [
    ([], True),
    ([q(2026, 2, "2026-01-01", 1.0)], True),                                   # last quarter only
    ([q(2026, 3, TODAY, 1.5, revenue_actual=200.0)], False),
    ([q(2026, 3, TODAY, 1.4, revenue_actual=200.0)], True),
    ([q(2026, 3, TODAY, 1.5, revenue_actual=None)], True),                     # EPS landed first
    ([q(2026, 3, (date.today() - timedelta(days=3)).isoformat(), 1.5, revenue_actual=200.4)], False),
])
def test_behind(quarters, expected):
    assert el.behind(ROW, record(*quarters)) is expected


def test_last_quarter_s_report_is_not_this_one_s():
    old = (date.today() - timedelta(days=30)).isoformat()      # a late filer's, a month back
    assert el.behind(ROW, record(q(2026, 2, old, 1.5, revenue_actual=200.0))) is True


def test_a_row_with_no_actuals_is_not_a_report():
    assert el.behind({**ROW, "epsActual": None, "revenueActual": None}, None) is False


# ── a tick ──────────────────────────────────────────────────────────────────
@pytest.fixture
def night(monkeypatch):
    built = []
    state = {"rows": [dict(ROW)], "next": record(q(2026, 3, TODAY, 1.5, revenue_actual=200.0), at=2000.0)}
    monkeypatch.setattr(el, "_calendar", lambda day: state["rows"])
    monkeypatch.setattr(el, "_forget_vendor", lambda s: built.append(("forget", s)))
    from api.services import earnings_pack
    monkeypatch.setattr(earnings_pack, "universe", lambda: ["AAA", "BBB"])

    def refresh(sym):
        built.append(("build", sym))
        if state["next"] is not None:
            snap.put(ei._KIND, sym, state["next"], 900)
        return state["next"]
    monkeypatch.setattr(ei, "refresh_earnings", refresh)
    state["built"] = built
    return state


AT = datetime(2026, 12, 10, 16, 30, tzinfo=el._ET)


def test_a_result_rebuilds_the_company_once_past_the_vendor_caches_and_goes_on_the_list(night):
    snap.put(ei._KIND, "AAA", record(q(2026, 2, "2026-01-01", 1.0)), 900)
    assert el.tick(AT)["changed"] == ["AAA"]
    assert night["built"] == [("forget", "AAA"), ("build", "AAA")]
    assert el.changed(0) == {"AAA": 2000.0}
    assert el.changed(2000.0) == {}
    el.tick(AT)
    assert len(night["built"]) == 2                    # the record now agrees


def test_a_record_that_stays_behind_is_retried_on_a_schedule_not_every_minute(night):
    night["next"] = None
    for _ in range(5):
        el.tick(AT)
    assert night["built"].count(("build", "AAA")) == 1
    el._tries["AAA"]["next"] = 0
    el.tick(AT)
    assert night["built"].count(("build", "AAA")) == 2
    for _ in range(20):
        el._tries["AAA"]["next"] = 0
        el.tick(AT)
    assert night["built"].count(("build", "AAA")) == len(el.RETRY_S) + 1   # and then it gives up
    night["rows"][0]["revenueActual"] = 201.0          # until the vendor moves
    el.tick(AT)
    assert night["built"].count(("build", "AAA")) == len(el.RETRY_S) + 2


def test_a_company_we_do_not_cover_is_left_alone(night):
    night["rows"] = [{**ROW, "symbol": "7203.T"}]
    assert el.tick(AT)["reported"] == 0 and not night["built"]


def test_a_vendor_failure_never_raises_and_off_means_off(night, monkeypatch):
    monkeypatch.setattr(el, "_calendar", lambda d: (_ for _ in ()).throw(RuntimeError("429")))
    assert el.tick(AT)["rebuilt"] == 0
    monkeypatch.undo()
    monkeypatch.setenv("EARNINGS_LIVE_ENABLED", "0")
    monkeypatch.setattr(el, "_calendar", lambda d: pytest.fail("asked"))
    assert el.tick(AT)["rebuilt"] == 0


def test_one_tick_is_bounded(night, monkeypatch):
    from api.services import earnings_pack
    syms = [f"S{i}" for i in range(50)]
    monkeypatch.setattr(earnings_pack, "universe", lambda: syms)
    night["rows"] = [{**ROW, "symbol": s} for s in syms]
    assert el.tick(AT)["rebuilt"] == el.MAX_PER_TICK


def test_a_changed_company_outlives_the_process_and_then_ages_out():
    el._mark("AAA", time.time())
    el._list.update(at=0.0, map={})                    # another process
    assert el.changed_at("AAA") > 0
    el._mark("OLD", time.time() - el._KEEP_S - 60)
    el._mark("BBB", time.time())
    assert set(el.changed(0)) == {"AAA", "BBB"}


@pytest.mark.parametrize("when,expected", [
    ((2026, 12, 10, 16, 31), True), ((2026, 12, 10, 12, 31), False), ((2026, 12, 10, 12, 30), True),
    ((2026, 12, 10, 2, 0), False), ((2026, 12, 12, 16, 31), False),
])
def test_when_it_looks(when, expected):
    assert el._due_now(datetime(*when, tzinfo=el._ET)) is expected


def test_the_morning_also_looks_back_past_the_weekend():
    monday = datetime(2026, 12, 7, 7, 10, tzinfo=el._ET)
    assert el._days(monday) == [date(2026, 12, 7), date(2026, 12, 4)]


# ── a copy another process superseded ───────────────────────────────────────
def test_a_memory_copy_older_than_the_report_is_not_served():
    cache.set(f"{ei._KIND}::AAA", record(q(2026, 2, "2026-01-01", 1.0), at=1000.0), 900)
    snap.put(ei._KIND, "AAA", record(q(2026, 3, TODAY, 1.5), at=2000.0), 900)
    assert ei.get_earnings("AAA")["meta"]["retrieved_at"] == 1000.0
    el._mark("AAA", time.time())
    assert ei.get_earnings("AAA")["meta"]["retrieved_at"] == 2000.0


# ── a worse build never replaces a better one ───────────────────────────────
COST = q(2026, 4, "2026-09-24", 6.6, revenue_actual=95723e6, eps_estimate=6.4, revenue_estimate=95e9,
         eps_yoy_pct=12.0)


def held_after(new):
    tier1 = {} if new is None else {(2026, 4): dict(new)}
    n = ei._hold_quarters(tier1, record(COST))
    return n, tier1.get((2026, 4))


@pytest.mark.parametrize("new", [
    None,
    {"fiscal_year": 2026, "fiscal_quarter": 4, "eps_actual": 6.75, "revenue_actual": 93873e6,
     "eps_basis": "gaap", "_rank": 2, "report_date": None},
    {"fiscal_year": 2026, "fiscal_quarter": 4, "eps_actual": 6.61, "revenue_actual": None,
     "eps_basis": "consensus_comparable", "_rank": 1, "report_date": None},
], ids=["lost", "statement", "finnhub"])
def test_a_lesser_leg_does_not_displace_what_we_hold(new):
    n, row = held_after(new)
    assert n == 1
    assert row["report_date"] == "2026-09-24"
    assert (row["eps_actual"], row["revenue_actual"], row["eps_basis"]) == (6.6, 95723e6, "consensus_comparable")
    assert row["eps_estimate"] == 6.4
    assert "eps_yoy_pct" not in row                    # what is computed is computed again


def test_the_best_feed_is_always_believed():
    n, row = held_after({**COST, "eps_actual": 6.7, "_rank": 0})
    assert n == 0 and row["eps_actual"] == 6.7


def test_a_fresh_report_takes_the_lesser_leg_s_figure_and_keeps_the_estimate():
    live = record({**COST, "report_date": TODAY, "eps_actual": None})
    tier1 = {(2026, 4): {"fiscal_year": 2026, "fiscal_quarter": 4, "eps_actual": 6.9, "revenue_actual": None,
                         "eps_basis": "consensus_comparable", "_rank": 1, "report_date": None}}
    ei._hold_quarters(tier1, live)
    assert tier1[(2026, 4)]["eps_actual"] == 6.9 and tier1[(2026, 4)]["eps_estimate"] == 6.4


def test_a_statement_never_displaces_a_result_however_fresh():
    tier1 = {(2026, 4): {"fiscal_year": 2026, "fiscal_quarter": 4, "eps_actual": 6.75, "revenue_actual": 1.0,
                         "eps_basis": "gaap", "_rank": 2, "report_date": None}}
    ei._hold_quarters(tier1, record({**COST, "report_date": TODAY}))
    assert (tier1[(2026, 4)]["eps_actual"], tier1[(2026, 4)]["eps_basis"]) == (6.6, "consensus_comparable")


def test_a_report_now_placed_in_another_quarter_leaves_no_ghost():
    tier1 = {(2026, 3): {**COST, "fiscal_quarter": 3, "_rank": 0}}
    assert ei._hold_quarters(tier1, record(COST)) == 0
    assert set(tier1) == {(2026, 3)}


def test_a_lost_feed_changes_nothing_in_the_record_itself(monkeypatch):
    """Through `_build`: the statements answer, the earnings feed does not."""
    from api.services import annual_financials, earnings_reaction, earnings_table, financial_statements
    filed = [{"period": p, "values": {"revenue": r, "eps_diluted": e, "net_income": 10.0}} for p, r, e in
             (("2026-09-30", 93873e6, 6.75), ("2026-06-30", 90e9, 5.0), ("2025-09-30", 80e9, 4.0))]
    monkeypatch.setattr(financial_statements, "get_statements", lambda s: {
        "income": {"annual": [{"period": "2025-12-31", "values": {}}], "quarterly": filed},
        "meta": {"source": "FMP"}})
    monkeypatch.setattr(ei, "_quarters_from_estimates", lambda s, c: {})
    monkeypatch.setattr(ei, "_forward_quarters", lambda *a: [])
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: "USD")
    monkeypatch.setattr(annual_financials, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(earnings_reaction, "reaction_for", lambda *a: None)
    monkeypatch.setattr(earnings_table, "_next_report_date", lambda s: None)
    good = {**COST, "fiscal_quarter": 3, "report_date": "2026-10-24", "period_end": "2026-09-30"}
    snap.put(ei._KIND, "AAA", record(good, annual={"reported": [{"fiscal_year": 2025}], "estimates": []}), 900)
    out = ei._build("AAA")
    top = out["quarters"][0]
    assert (top["fiscal_year"], top["fiscal_quarter"]) == (2026, 3)
    assert (top["eps_actual"], top["revenue_actual"], top["eps_basis"]) == (6.6, 95723e6, "consensus_comparable")
    assert [r["fiscal_year"] for r in out["annual"]["reported"]] == [2025]
    assert out["meta"]["quarters_held"] == 1


def test_a_statement_quarter_is_never_held():
    assert ei._hold_quarters({}, record({**COST, "eps_basis": "gaap_diluted"})) == 0


def est(fy, fq, **kw):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "eps_estimate": 1.0, **kw}


def test_an_estimate_this_read_lost_is_kept_for_a_week():
    now = time.time()
    held = {"estimates": [est(2027, 1), est(2027, 2)], "meta": {"retrieved_at": now - 60}}
    got = ei._hold_estimates([est(2027, 1)], held, {(2026, 4): {}})
    assert [(e["fiscal_year"], e["fiscal_quarter"]) for e in got] == [(2027, 1), (2027, 2)]
    again = {"estimates": got, "meta": {"retrieved_at": now}}          # its age is its own, not the rebuild's
    assert ei._hold_estimates([], again, {})[1]["as_of"] == pytest.approx(now - 60)
    held["meta"]["retrieved_at"] = now - 8 * 86400
    assert len(ei._hold_estimates([est(2027, 1)], held, {})) == 1


def test_an_estimate_for_a_quarter_now_reported_is_not_brought_back():
    held = {"estimates": [est(2026, 4)], "meta": {"retrieved_at": time.time()}}
    assert ei._hold_estimates([], held, {(2026, 4): {}}) == []


def test_the_background_rebuild_never_saves_a_half_build(monkeypatch):
    snap.put(ei._KIND, "AAA", record(q(2026, 3, TODAY, 1.5)), 900)
    monkeypatch.setattr(ei, "_build", lambda s: {"quarters": [], "estimates": [],
                                                "annual": {"reported": [{"fiscal_year": 2025}]}})
    monkeypatch.setattr(ei._REFRESH_LANE, "kick", lambda k, fn: fn() or True)
    ei._schedule_refresh("AAA")
    assert snap.get(ei._KIND, "AAA")[0]["quarters"]


# ── the vendor cache ────────────────────────────────────────────────────────
def test_dropping_one_company_s_stored_answers_leaves_the_others(monkeypatch, tmp_path):
    from api.services import fmp_response_cache as frc
    monkeypatch.setenv("FMP_RESPONSE_CACHE", "1")
    monkeypatch.setenv("FMP_RESPONSE_CACHE_PATH", str(tmp_path / "c.db"))
    for s in ("AAA", "AAAB"):
        frc.put("/stable/earnings", {"symbol": s, "limit": 5}, [{"s": s}])
    frc.put("/stable/earnings-calendar", {"from": TODAY, "to": TODAY}, [{"symbol": "AAA"}])
    frc.drop("/stable/earnings", symbol="aaa")
    assert frc.get("/stable/earnings", {"symbol": "AAA", "limit": 5}) is None
    assert frc.get("/stable/earnings", {"symbol": "AAAB", "limit": 5})
    assert frc.get("/stable/earnings-calendar", {"from": TODAY, "to": TODAY})
    frc.drop("/stable/earnings-calendar", {"from": TODAY, "to": TODAY})
    assert frc.get("/stable/earnings-calendar", {"from": TODAY, "to": TODAY}) is None


def test_the_pack_keeps_the_time_a_record_was_built_to_the_second():
    from api.services import earnings_pack as ep
    b = ep.build([("AAA", record(q(2026, 3, TODAY, 1.5), at=1765400123.456))])
    import gzip, json
    for gz in b["shards"].values():
        body = json.loads(gzip.decompress(gz))
        if "AAA" in body["t"]:
            assert ep.decode(json.loads(body["t"]["AAA"]), body["strings"])["meta"]["retrieved_at"] == 1765400123
            return
    raise AssertionError("not packed")


def test_the_route_answers_only_what_is_newer():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.bars_auth import require_bars_access
    from api.routers import earningspack_router as r
    app = FastAPI()
    app.include_router(r.router)
    app.dependency_overrides[require_bars_access] = lambda: {}
    at = time.time()
    el._mark("AAA", at)
    c = TestClient(app)
    assert c.get("/api/earningspack/changed").json() == {"changed": {"AAA": at}, "flash": {}, "filed": {}}
    assert c.get(f"/api/earningspack/changed?since={at!r}").json() == {"changed": {}, "flash": {}, "filed": {}}


# ── how fresh ───────────────────────────────────────────────────────────────
def _fresh_day():
    return el._days(AT)[0].isoformat()


def test_the_time_from_the_vendor_to_the_record_is_kept(night, monkeypatch):
    clock = {"t": 1000.0}
    monkeypatch.setattr(el.time, "time", lambda: clock["t"])
    night["next"] = None                                    # the first rebuild does not catch it
    snap.put(ei._KIND, "AAA", record(q(2026, 2, "2026-01-01", 1.0)), 900)
    el.tick(AT)
    f = el.freshness(_fresh_day())
    assert (f["reports"], f["not_caught"], f["over_5m"]) == (1, 1, 0) and "median_s" not in f
    clock["t"] = 1420.0                                     # seven minutes on, the vendor's feed lands
    night["next"] = record(q(2026, 3, TODAY, 1.5, revenue_actual=200.0), at=1420.0)
    el._tries["AAA"]["next"] = 0
    el.tick(AT)
    f = el.freshness(_fresh_day())
    assert (f["reports"], f["not_caught"], f["over_5m"], f["median_s"], f["max_s"]) == (1, 0, 1, 420, 420)
    clock["t"] = 9999.0                                     # a later tick moves neither time
    el.tick(AT)
    assert el.freshness(_fresh_day())["max_s"] == 420


def test_a_report_the_record_already_shows_counts_as_caught_at_once(night):
    snap.put(ei._KIND, "AAA", record(q(2026, 3, TODAY, 1.5, revenue_actual=200.0)), 900)
    el.tick(AT)
    f = el.freshness(_fresh_day())
    assert (f["reports"], f["not_caught"], f["median_s"]) == (1, 0, 0) and not night["built"]


def test_a_company_we_do_not_cover_is_not_counted(night):
    night["rows"] = [{**ROW, "symbol": "7203.T"}]
    el.tick(AT)
    assert el.freshness(_fresh_day())["reports"] == 0


def test_past_the_tick_bound_the_rest_are_still_counted(night, monkeypatch):
    from api.services import earnings_pack
    syms = [f"S{i}" for i in range(30)]
    monkeypatch.setattr(earnings_pack, "universe", lambda: syms)
    night["rows"] = [{**ROW, "symbol": s} for s in syms]
    night["next"] = None                                    # the rebuilt stay behind
    for s in syms[25:]:                                     # the last five already show the report
        snap.put(ei._KIND, s, record(q(2026, 3, TODAY, 1.5, revenue_actual=200.0)), 900)
    el.tick(AT)
    f = el.freshness(_fresh_day())
    assert (f["reports"], f["not_caught"]) == (30, 25)
# ── the report-night board ──────────────────────────────────────────────────
def test_the_board_joins_the_newswire_the_vendor_and_the_table():
    from api.services import earnings_flash as ef
    day = "2026-12-10"
    t0 = datetime(2026, 12, 10, 16, 5, tzinfo=el._ET).timestamp()
    snap.put(el._FRESH, day, {"AAA": [t0, t0 + 60], "BBB": [t0 + 120, t0 + 520], "CCC": [t0 + 30, None]}, 900)
    snap.put(ef._KIND, ef._KEY, {"AAA": {"at": t0 - 600, "q": {}}, "DDD": {"at": t0 - 60, "q": {}},
                                 "OLD": {"at": t0 - 86400, "q": {}}}, 900)
    b = el.board(day)
    assert b["reports"] == 4 and set(b["late"]) == {"BBB", "CCC"}
    rows = {r["symbol"]: r for r in b["rows"]}
    assert rows["AAA"] == {"symbol": "AAA", "sec": None, "newswire": "15:55:00", "vendor": "16:05:00", "table": "16:06:00",
                           "lag_s": 60, "late": False}
    assert rows["BBB"]["lag_s"] == 400 and rows["CCC"]["table"] is None
    assert rows["DDD"] == {"symbol": "DDD", "sec": None, "newswire": "16:04:00", "vendor": None, "table": None, "lag_s": None, "late": False}
    assert [r["symbol"] for r in b["rows"]][:2] == ["BBB", "CCC"]          # latest vendor time first


def test_the_board_keeps_the_newswire_time_of_a_print_the_vendor_has_answered():
    from api.services import earnings_flash as ef
    day = "2026-12-14"
    t0 = datetime(2026, 12, 14, 16, 5, tzinfo=el._ET).timestamp()
    snap.put(el._FRESH, day, {"ORCL": [t0, t0]}, 900)
    snap.put(ef._LOG_KIND, ef._KEY, {"ORCL": {"at": t0 - 120, "label": "FY2027 Q2", "answered": t0}}, 900)
    rows = {r["symbol"]: r for r in el.board(day)["rows"]}
    assert rows["ORCL"]["newswire"] == "16:03:00"


def test_an_empty_night_is_an_empty_board():
    assert el.board("2026-12-10") == {"day": "2026-12-10", "reports": 0, "late": [], "rows": []}
