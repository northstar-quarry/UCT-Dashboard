"""⭐⭐ E106 Units 5-7 (2026-11-29) -- more UCT data through the financial door's dated points, POINT IN TIME, on
hand-built fixtures (no store, vendor or network is reached):

  * Unit 5 snapshots: the RS Rating as the NIGHT recorded it (`screener.rs_rating_pit`, first write wins, never
    backfilled), UCT 20 membership from the published ledger, the Exposure Rating as the wire PUBLISHED it (never the
    rebuilt model's values);
  * Unit 6 events, each on the session it was public: estimate snapshots and their 30-day revision, Form 4 net insider
    dollars, company news counts (a silent store is a gap, never 0);
  * Unit 7 current levels: one point, in force for the session it was computed in only; past values refused by name;
  * what has no supply is refused by name with what would unblock it.

Each family has a point-in-time rail: a value never appears on a session before the one it became public.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_financial as pf
from api.services import pine_financial_uct as pu

ET = ZoneInfo("America/New_York")


def et(y, m, d, hh, mm=0) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


def blk(series, id_="X"):
    return {"id": id_, "period": "D", "series": series, "unit": "u"}


def kv(r):
    return [(p["knownFrom"], p["v"]) for p in r["points"]]


# ── the map ─────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_catalogue_maps_every_new_field_to_its_store_with_a_servable_licence():
    m = pf.field_map()
    want = {"UCT_RS_RATING:D": "rs_rating_pit", "UCT_UCT20_MEMBER:D": "uct20_ledger",
            "UCT_EXPOSURE:D": "uct_exposure_published", "UCT_EPS_ESTIMATE_NEXT_Q:D": "estimate_history",
            "UCT_EPS_REVISION_30D:D": "estimate_history", "UCT_INSIDER_NET:D": "insider_form4", "UCT_INSIDER_BUYS:D": "insider_form4", "UCT_INSIDER_SALES:D": "insider_form4",
            "UCT_NEWS_COUNT:D": "company_news", "UCT_GEX_CALL_WALL:D": "current_levels",
            "UCT_GEX_PUT_WALL:D": "current_levels", "UCT_GEX_ZERO_GAMMA:D": "current_levels",
            "UCT_DARK_POOL_LEVEL:D": "current_levels", "UCT_DARK_POOL_ZONE_LOW:D": "current_levels",
            "UCT_DARK_POOL_ZONE_HIGH:D": "current_levels", "UCT_MAX_PAIN:D": "current_levels"}
    assert {k: m[k]["store"] for k in want} == want
    for k in want:                                    # the live licensing table clears every one for member display
        assert pu.field_licence_refusal(m[k]) is None, k


# ── Unit 5: the RS Rating as the night recorded it ──────────────────────────────────────────────────────────────
RS_ROWS = [("2026-01-05", 80, et(2026, 1, 6, 4, 15)),      # the nightly at 04:15 ET the next morning
           ("2026-01-06", None, et(2026, 1, 7, 4, 15)),    # rated short that night: a gap
           ("2026-01-07", 85, et(2026, 1, 7, 15, 0)),      # "recorded" before its own session closed: impossible, dropped
           ("2026-01-08", 90, et(2026, 1, 12, 5, 0))]      # a late run (the following Monday): known only then


def test_an_rs_rating_is_known_from_the_session_after_the_night_recorded_it_never_its_own_session():
    r = pu.finish(blk("rs_rating"), pu.rs_rating_points(RS_ROWS), "none")
    assert r["state"] == "ok" and r["historyBegins"] == "2026-01-06"
    assert kv(r) == [("2026-01-06", 80.0), ("2026-01-07", None), ("2026-01-12", 90.0)]
    for p in r["points"]:                               # ⭐ point in time: never on (or before) the rated session
        assert p["knownFrom"] > p["periodEnd"]


def test_the_ledger_records_once_first_write_wins_and_is_never_backfilled(tmp_path, monkeypatch):
    from api.services.screener import rs_rating_pit as pit
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    assert pit.series("NVDA") == []                     # no table: nothing is created by a read
    assert not (tmp_path / "screener.db").exists() or sqlite3.connect(tmp_path / "screener.db").execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE name='rs_rating_pit'").fetchone()[0] == 0
    assert pit.record("2026-01-05", {"NVDA": {"ibd": 80, "bars": 253}, "XYZ": {"ibd": None, "bars": 0}}, now=1000.0) == 1
    # a rerun or restate of the same session never replaces what the night wrote first
    assert pit.record("2026-01-05", {"NVDA": {"ibd": 12, "bars": 253}}, now=2000.0) == 0
    assert pit.series("NVDA") == [("2026-01-05", 80, 1000.0)]
    assert pit.series("XYZ") == []                      # no row that night, no row ever


def test_the_nightly_job_writes_the_ledger_and_the_backfill_does_not(tmp_path, monkeypatch):
    from api.services.screener import rs_history, rs_rating_pit as pit
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    seen = []
    monkeypatch.setattr(pit, "record", lambda key, ratings, **kw: seen.append(key) or 7)
    monkeypatch.setattr(rs_history, "compute_ratings", lambda closes, etfs, suspects=None: {"NVDA": {"ibd": 70, "bars": 253}})
    monkeypatch.setattr(rs_history, "store_rows", lambda *a, **k: 1)
    out = rs_history._nightly("2026-01-05", universe={"NVDA"}, data_dir=str(tmp_path), bars_reader=lambda *a: [],
                              fast_map={}, etf_tickers=set(), now=None, session_fn=None, splits_reader=None)
    assert seen == ["2026-01-05"] and out["note"]["pit_recorded"] == 7
    import inspect
    assert "rs_rating_pit" not in inspect.getsource(rs_history.backfill)
    assert "rs_rating_pit" not in inspect.getsource(rs_history._backfill_sessions)


# ── Unit 5: UCT 20 membership ───────────────────────────────────────────────────────────────────────────────────
COMPS = [{"date": "2026-01-05", "holdings": ["NVDA", "AAPL"]}, {"date": "2026-01-06", "holdings": ["AAPL"]},
         {"date": "2026-01-10", "holdings": ["nvda"]}]          # a Saturday entry: in force from Monday


def test_uct20_membership_is_1_on_the_list_0_off_it_from_each_published_session():
    r = pu.finish(blk("uct20_member"), pu.uct20_points("NVDA", COMPS), "none")
    assert kv(r) == [("2026-01-05", 1.0), ("2026-01-06", 0.0), ("2026-01-12", 1.0)]
    assert r["historyBegins"] == "2026-01-05"
    assert kv(pu.finish(blk("uct20_member"), pu.uct20_points("MSFT", COMPS), "none"))[0] == ("2026-01-05", 0.0)
    for p in r["points"]:                               # ⭐ point in time: never before the list's own date
        assert p["knownFrom"] >= p["periodEnd"]


def test_no_ledger_is_none_by_name():
    r = pu.field(blk("uct20_member"), {"store": "uct20_ledger"}, {"uct": {"uct20": []}}, "NVDA")
    assert r["state"] == "none" and "UCT 20 ledger" in r["why"]


# ── Unit 5: the Exposure Rating as published ────────────────────────────────────────────────────────────────────
EXPOSURE = [{"date": "2026-08-21", "uct_exposure": 50},                              # before CUTOVER
            {"date": "2026-08-24", "uct_exposure": 70, "uct_exposure_model": True},  # the rebuilt model's value
            {"date": "2026-08-25", "uct_exposure": 80},
            {"date": "2026-08-26", "uct_exposure": 90, "_reconstructed": True},
            {"date": "2026-08-27", "uct_exposure": None}]


def test_the_exposure_rating_is_the_published_one_only_never_a_rebuilt_value():
    r = pu.finish(blk("uct_exposure"), pu.exposure_points(EXPOSURE), "none")
    assert kv(r) == [("2026-08-25", 80.0)] and r["historyBegins"] == "2026-08-25"


# ── Unit 6: estimates and their revision ────────────────────────────────────────────────────────────────────────
EST = [("2026-01-05", "2026-03-31", 1.00, et(2026, 1, 5, 18, 25)), ("2026-01-05", "2026-06-30", 1.20, et(2026, 1, 5, 18, 25)),
       ("2026-02-04", "2026-03-31", 1.10, et(2026, 2, 4, 18, 25)), ("2026-02-05", "2026-03-31", 1.21, et(2026, 2, 5, 18, 25))]


def test_an_evening_estimate_snapshot_is_known_from_the_next_session_for_the_next_quarter():
    r = pu.finish(blk("eps_est_next_q"), pu.estimate_points("eps_est_next_q", EST), "none")
    assert kv(r) == [("2026-01-06", 1.0), ("2026-02-05", 1.1), ("2026-02-06", 1.21)]
    for p in r["points"]:                               # ⭐ point in time: never on the evening it was taken
        assert p["knownFrom"] > p["periodEnd"]


def test_the_30_day_revision_compares_the_same_quarter_within_the_slack_and_is_a_gap_without_one():
    pts = pu.estimate_points("eps_revision_30d", EST)
    assert [(p["knownFrom"], p["v"]) for p in pts] == [("2026-01-06", None), ("2026-02-05", 10.0), ("2026-02-06", 21.0)]
    r = pu.finish(blk("eps_revision_30d"), pts, "none")
    assert r["knownFrom"] == "2026-02-05"
    far = [EST[0], ("2026-02-20", "2026-03-31", 1.5, et(2026, 2, 20, 18, 25))]   # 46 days: outside the slack
    assert [p["v"] for p in pu.estimate_points("eps_revision_30d", far)] == [None, None]


def test_estimates_switched_off_on_this_server_are_none_by_name(monkeypatch):
    monkeypatch.delenv("ESTIMATE_HISTORY_ENABLED", raising=False)
    assert pu.read_estimates("NVDA") is None
    r = pu.field(blk("eps_est_next_q"), {"store": "estimate_history"}, {"uct": {"estimates": None}}, "NVDA")
    assert r["state"] == "none" and "snapshot" in r["why"]


# ── Unit 6: Form 4 insider net dollars ──────────────────────────────────────────────────────────────────────────
FORM4 = {"state": "ok", "since": "2026-01-05", "fetched_at": et(2026, 1, 9, 12, 0), "rows": [
    {"filing_date": "2026-01-05", "type": "buy", "amount": 1000.0},
    {"filing_date": "2026-01-05", "type": "sell", "amount": 300.0},
    {"filing_date": "2026-01-07", "type": "buy", "amount": None},       # price not reported: that session unknown
    {"filing_date": "2026-01-09", "type": "buy", "amount": 5.0},        # the read's own day is not whole: not counted
    {"filing_date": "2026-01-02", "type": "buy", "amount": 9.0}]}       # before the window


def test_insider_dollars_land_on_the_session_after_the_filing_day_every_session_a_point():
    r = pu.finish(blk("insider_net"), pu.insider_points(FORM4), "none")
    assert kv(r) == [("2026-01-06", 700.0), ("2026-01-07", 0.0), ("2026-01-08", None), ("2026-01-09", 0.0)]
    # ⭐ point in time: the 01-05 filings are never on the 01-05 bar
    assert all(p["knownFrom"] != "2026-01-05" for p in r["points"])


def test_insider_buys_and_sells_are_each_read_alone():
    """(2027-01-01) a session with both hid its buying in the net; a sale with no price says nothing of the buying"""
    doc = {**FORM4, "rows": FORM4["rows"] + [{"filing_date": "2026-01-06", "type": "sell", "amount": None},
                                             {"filing_date": "2026-01-06", "type": "buy", "amount": 40.0}]}
    assert kv(pu.finish(blk("insider_buys"), pu.insider_points(doc, "insider_buys"), "none")) == [
        ("2026-01-06", 1000.0), ("2026-01-07", 40.0), ("2026-01-08", None), ("2026-01-09", 0.0)]
    assert kv(pu.finish(blk("insider_sales"), pu.insider_points(doc, "insider_sales"), "none")) == [
        ("2026-01-06", 300.0), ("2026-01-07", None), ("2026-01-08", 0.0), ("2026-01-09", 0.0)]
    got = pu.field(blk("insider_buys"), {"store": "insider_form4"}, {"uct": {"insider": doc}}, "NVDA")   # the door's own way in
    assert kv(got)[0] == ("2026-01-06", 1000.0)


def test_an_incomplete_form4_read_is_no_series():
    for doc in (None, {**FORM4, "state": "partial"}, {**FORM4, "state": "pending"}):
        assert pu.insider_points(doc) == []
    r = pu.field(blk("insider_net"), {"store": "insider_form4"}, {"uct": {"insider": {"state": "pending"}}}, "NVDA")
    assert r["state"] == "none" and "Form 4" in r["why"]


# ── Unit 6: company news counts ─────────────────────────────────────────────────────────────────────────────────
def test_news_is_counted_on_the_session_it_became_public_and_a_silent_store_is_a_gap():
    pub = [et(2026, 1, 5, 10), et(2026, 1, 5, 15), et(2026, 1, 5, 17), et(2026, 1, 8, 9)]
    days = {"2026-01-05", "2026-01-06", "2026-01-08"}            # the whole store held nothing on 01-07
    r = pu.finish(blk("news_count"), pu.news_points(pub, days, now=et(2026, 1, 9, 12)), "none")
    assert kv(r) == [("2026-01-05", 2.0), ("2026-01-06", 1.0), ("2026-01-07", None), ("2026-01-08", 1.0)]
    # ⭐ point in time: the 17:00 item is on the NEXT session; the developing session (01-09) is not counted yet
    assert r["points"][-1]["knownFrom"] == "2026-01-08"


def test_news_from_the_store_counts_only_direct_primary_licensed_items(tmp_path, monkeypatch):
    from api.services.news import store
    db = tmp_path / "company_news.db"
    monkeypatch.setattr(store, "db_path", lambda: str(db))
    c = sqlite3.connect(db)
    c.executescript("CREATE TABLE news_items (id INTEGER PRIMARY KEY, provider TEXT, source_class TEXT, published_at TEXT, "
                    "reject_reason TEXT, is_primary INTEGER); CREATE TABLE news_tickers (news_id INTEGER, ticker TEXT, "
                    "relevance TEXT); ALTER TABLE news_items ADD COLUMN sentiment TEXT NOT NULL DEFAULT '';")
    rows = [(1, "fmp", "wire", "2026-01-05T15:00:00+00:00", "", 1, "direct"),
            (2, "x", "social", "2026-01-05T15:00:00+00:00", "", 1, "direct"),      # not a licensed provider
            (3, "fmp", "wire", "2026-01-05T15:00:00+00:00", "", 1, "mention"),     # not about the symbol
            (4, "fmp", "wire", "2026-01-05T15:00:00+00:00", "dup", 1, "direct"),   # rejected
            (5, "sec", "primary", "2026-01-06T15:00:00+00:00", "", 1, "direct")]
    for nid, prov, cls, at, rej, prim, rel in rows:
        c.execute("INSERT INTO news_items (id, provider, source_class, published_at, reject_reason, is_primary) "
                  "VALUES (?,?,?,?,?,?)", (nid, prov, cls, at, rej, prim))
        c.execute("INSERT INTO news_tickers VALUES (?,?,?)", (nid, "NVDA", rel))
    c.commit()
    c.close()
    got = pu.read_news("NVDA", now=et(2026, 1, 7, 18))
    assert len(got["published"]) == 2 and got["storeDays"] == {"2026-01-05", "2026-01-06"}
    r = pu.field(blk("news_count"), {"store": "company_news"}, {"uct": {"news": got}}, "NVDA", now=et(2026, 1, 7, 18))
    assert kv(r) == [("2026-01-05", 1.0), ("2026-01-06", 1.0), ("2026-01-07", None)]


# ── a field whose source is not cleared is refused by name ──────────────────────────────────────────────────────
def test_a_field_whose_licence_is_not_servable_is_refused_by_name(monkeypatch):
    from api.services import provider_licensing_class as plc
    monkeypatch.setattr(plc, "licensing_class_for", lambda vendor, dc: "U")
    spec = {"store": "estimate_history", "licence": {"vendor": "fmp", "dataClass": "estimates"}}
    r = pu.field(blk("eps_est_next_q"), spec, {"uct": {"estimates": EST}}, "NVDA")
    assert r["state"] == "refused" and r["points"] == [] and "licensing class U" in r["why"]


def test_build_fields_reads_the_uct_stores_beside_the_filings_and_one_missing_takes_nothing_down():
    store = {"company": None, "metrics": {}, "symbol": "NVDA",
             "uct": {"rs_rating": RS_ROWS, "uct20": COMPS, "exposure": EXPOSURE, "estimates": None}}
    f = pf.build_fields(store)
    assert f["UCT_RS_RATING:D"]["state"] == "ok" and f["UCT_UCT20_MEMBER:D"]["state"] == "ok"
    assert f["UCT_EXPOSURE:D"]["state"] == "ok"
    assert f["UCT_EPS_ESTIMATE_NEXT_Q:D"]["state"] == "none"
    assert f["TOTAL_REVENUE:FQ"]["state"] == "none"            # the filings' own answer, unchanged
    assert "UCT_GEX_CALL_WALL:D" not in f                        # a current level is never stored with the figures


def test_one_failing_store_read_is_none_and_the_others_are_read(monkeypatch):
    monkeypatch.setattr(pu, "read_rs_rating", lambda sym: 1 / 0)
    monkeypatch.setattr(pu, "read_uct20", lambda: COMPS)
    monkeypatch.setattr(pu, "read_exposure", lambda: None)
    monkeypatch.setattr(pu, "read_estimates", lambda sym: None)
    monkeypatch.setattr(pu, "read_insider", lambda sym: None)
    monkeypatch.setattr(pu, "read_news", lambda sym: None)
    from api.services import pine_financial_more as pm               # E108: no options log, store or vendor here
    monkeypatch.setattr(pm, "read_all", lambda sym: {})
    got = pu.read_all("NVDA")
    assert got["rs_rating"] is None and got["uct20"] == COMPS


# ── Unit 7: current levels only ─────────────────────────────────────────────────────────────────────────────────
HELD = {"gxw": {"levels": [{"kind": "callWall", "price": 200.0}, {"kind": "zeroGamma", "price": 190.0}],
                "asOf": et(2026, 1, 6, 11)},
        "dpl": {"levels": [{"rank": 2, "price": 170.0, "lo": 169.0, "hi": 171.0},
                           {"rank": 1, "price": 185.0, "lo": 184.0, "hi": 186.0}], "asOf": et(2026, 1, 6, 11)},
        "posn": {"levels": [{"id": "max_pain", "value": 195.0}], "computed_at": "2026-01-06T16:00:00+00:00"}}


def test_a_current_level_is_one_point_in_force_for_the_session_it_was_computed_in_only():
    f = pu.current_fields("NVDA", held=HELD)
    cw = f["UCT_GEX_CALL_WALL:D"]
    assert cw["state"] == "ok" and cw["current"] is True
    assert [(p["knownFrom"], p["v"], p["staleFrom"], p["method"]) for p in cw["points"]] == [
        ("2026-01-06", 200.0, "2026-01-07", "current")]
    assert f["UCT_DARK_POOL_LEVEL:D"]["points"][0]["v"] == 185.0          # the strongest zone (rank 1), not the first
    assert f["UCT_DARK_POOL_ZONE_LOW:D"]["points"][0]["v"] == 184.0
    assert f["UCT_DARK_POOL_ZONE_HIGH:D"]["points"][0]["v"] == 186.0
    assert f["UCT_MAX_PAIN:D"]["points"][0]["v"] == 195.0
    assert f["UCT_GEX_PUT_WALL:D"]["state"] == "none" and "GEX" in f["UCT_GEX_PUT_WALL:D"]["why"]


def test_a_friday_level_is_stale_from_monday_and_an_after_close_one_is_the_next_sessions():
    assert pu.current_point(1.0, et(2026, 1, 9, 11))[0]["staleFrom"] == "2026-01-12"
    after = pu.current_point(1.0, et(2026, 1, 6, 18))[0]
    assert (after["knownFrom"], after["staleFrom"]) == ("2026-01-07", "2026-01-08")


def test_nothing_held_is_none_by_name_and_nothing_is_computed():
    f = pu.current_fields("NVDA", held={"gxw": None, "dpl": None, "posn": None})
    assert {v["state"] for v in f.values()} == {"none"}
    assert "no current dark-pool zone" in f["UCT_DARK_POOL_LEVEL:D"]["why"]
    # (2026-12-30) a level is worked out because it is read (`level_asks`): no sentence sends a member to open an overlay
    assert not any("overlay" in v["why"] or "panel" in v["why"] for v in f.values())
    err = pu.current_fields("NVDA", held={"gxw": {"error": "vendor down", "levels": []}, "dpl": None, "posn": None})
    assert err["UCT_GEX_CALL_WALL:D"]["state"] == "none"


def test_read_lays_the_current_levels_over_the_copy_without_storing_them(monkeypatch, tmp_path):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pf"))
    pf._MEM.clear()
    doc = {"schema": pf.SCHEMA, "symbol": "NVDA", "familyState": "none", "refreshedAt": 1e12, "fields": {"A:FQ": {}},
           "fieldsKey": pf.fields_key()}         # a copy of today's field map (another one is gathered again)
    pf._remember("NVDA", doc)
    monkeypatch.setattr(pf, "_current_fields", lambda sym: pu.current_fields(sym, held=HELD))
    out = pf.read("NVDA", now=1e12)
    assert out["fields"]["UCT_GEX_CALL_WALL:D"]["state"] == "ok" and "A:FQ" in out["fields"]
    assert set(pf._MEM["NVDA"]["fields"]) == {"A:FQ"}           # the copy is untouched
    pf._MEM.clear()


# ── the door: a current level's past values, and what has no supply, refused by name ────────────────────────────
def _sym(t):
    return {"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]}


def test_the_door_refuses_a_current_levels_past_values_by_name_and_admits_it_against_this_bar():
    from api.services import definition_conversation as dc
    close = {"type": "series", "name": "close"}
    ok = {"type": "op", "name": ">", "args": [close, _sym("EV-FGC-D0")]}
    assert dc.current_read_past_use(ok) is None
    assert dc.current_read_past_use({"type": "call", "name": "abs", "args": [_sym("EV-FGC-D0")]}) is None
    back = {"type": "offset", "value": 1, "args": [_sym("EV-FGC-D0")]}
    assert dc.current_read_past_use(back) == ("EV-FGC-D0", "it is read 1 bar back")
    win = {"type": "call", "name": "sma", "args": [_sym("EV-FDK-D0"), {"type": "num", "value": 5}]}
    assert dc.current_read_past_use(win)[1] == "`sma` reads it over earlier bars"
    # a snapshot series may be looked back over (its past values were recorded on those nights)
    assert dc.current_read_past_use({"type": "offset", "value": 1, "args": [_sym("EV-FRR-D0")]}) is None
    env = {"disposition": "change", "ops": [{"op": "create", "outputs": [{"key": "o", "tree": back}]}]}
    with pytest.raises(dc._Refused) as e:
        dc.check_current_reads(env)
    assert e.value.gate == "envelope:data-read-current" and "current level only" in str(e.value.detail)


def test_the_turn_is_told_by_name_what_a_formula_cannot_read_and_what_would_unblock_it():
    from api.services import definition_conversation as dc
    got = {r["what"]: r for r in dc.data_refused_notes("Plot a line when a senator bought NVDA, and model book names")}
    assert set(got) == {"UCT_CONGRESS_TRADES", "UCT_MODEL_BOOK"}
    assert "licensing" in got["UCT_CONGRESS_TRADES"]["why"] and got["UCT_CONGRESS_TRADES"]["unblock"]
    assert "after the fact" in got["UCT_MODEL_BOOK"]["why"]
    assert dc.data_refused_notes("plot the 20 EMA") == []
    notes = dc.data_turn_notes({"sym": "NVDA", "tf": "D"}, "show where the GEX history walls were")
    assert [r["what"] for r in notes["data_reads_refused"]] == ["UCT_LEVEL_HISTORY"]
