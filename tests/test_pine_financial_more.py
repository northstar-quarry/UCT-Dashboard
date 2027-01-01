"""⭐⭐ E108 (2026-11-30) -- four more data families a formula reads, under the owner's data ruling of 2026-11-30, through
the financial door's dated points, POINT IN TIME, on hand-built fixtures (no options log, vendor, R2 or network is
reached):

  * options open interest (call, put, put / call) from UCT's own options log, each session's known from that session;
  * analyst upgrades / downgrades per session, each action known from the session AFTER its date (time of day not held),
    0 on a read session with none, a gap on a session whose days the nightly pass had not read;
  * the consensus rating and price target as the nightly pass observed them, each known from the session after the
    fetch's instant;
  * 13F institutional ownership snapshots, never known before the quarter's filing deadline nor before UCT took them;
  * the news sentiment: the company news count's own items, each weighted +1 bullish / -1 bearish / 0.

Each family has a point-in-time rail: a value never appears on a session before the one it became public.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_financial as pf
from api.services import pine_financial_more as pm
from api.services import pine_financial_uct as pu
from api.services import provider_licensing_class as plc

ET = ZoneInfo("America/New_York")
REPO = Path(__file__).resolve().parents[1]
CATALOG = REPO / "app" / "src" / "components" / "chart" / "engine" / "pineDataCatalog.json"

FIELDS = {
    "UCT_CALL_OI:D": ("call_oi", "options_oi_log", ("massive", "open_interest")),
    "UCT_PUT_OI:D": ("put_oi", "options_oi_log", ("massive", "open_interest")),
    "UCT_PUT_CALL_OI_RATIO:D": ("put_call_oi", "options_oi_log", ("massive", "open_interest")),
    "UCT_ANALYST_UPGRADES:D": ("analyst_upgrades", "analyst_actions", ("fmp", "analyst_grades")),
    "UCT_ANALYST_DOWNGRADES:D": ("analyst_downgrades", "analyst_actions", ("fmp", "analyst_grades")),
    "UCT_ANALYST_RATING:D": ("analyst_rating", "analyst_timeline", ("fmp", "analyst_grades")),
    "UCT_PRICE_TARGET:D": ("price_target", "analyst_timeline", ("fmp", "estimates")),
    "UCT_13F_HOLDERS:D": ("holders_13f", "institutional_13f", ("fmp", "ownership")),
    "UCT_13F_SHARES:D": ("shares_13f", "institutional_13f", ("fmp", "ownership")),
    "UCT_13F_SHARES_CHANGE:D": ("shares_13f_change", "institutional_13f", ("fmp", "ownership")),
    "UCT_NEWS_SENTIMENT:D": ("news_sentiment", "company_news", ("fmp", "news")),
    "UCT_LAST_EARNINGS_SESSION:D": ("report_session", "earnings_timing", ("finnhub", "earnings")),
}


def et(y, m, d, hh, mm=0) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


def spec_of(key):
    return pf.field_map()[key]


def blk(key):
    s = spec_of(key)
    return {"id": s["id"], "period": s["period"], "series": s["series"], "unit": s["unit"]}


def field(key, more=None, news=None):
    return pu.field(blk(key), spec_of(key), {"uct": {"more": more, "news": news}}, "NVDA", now=et(2026, 1, 9, 12))


def kv(block):
    return [(p["knownFrom"], p["v"]) for p in block["points"]]


# ── the catalogue and the licence ────────────────────────────────────────────────────────────────────────────────
def test_the_catalog_maps_each_family_to_its_store_and_its_own_licence_row():
    every = pf.field_map()
    for key, (series, store, (vendor, dc)) in FIELDS.items():
        s = every[key]
        assert (s["series"], s["store"], s["licence"]) == (series, store, {"vendor": vendor, "dataClass": dc}), key
    assert set(pm.MORE_STORES) <= set(pu.UCT_STORES)


@pytest.mark.parametrize("pair", sorted({v[2] for v in FIELDS.values()}))
def test_every_family_is_cleared_by_a_licensing_row_for_member_display(pair):
    assert plc.licensing_class_for(*pair) in ("A", "LA"), pair


def test_a_family_whose_licensing_row_does_not_clear_it_is_refused_by_name(monkeypatch):
    monkeypatch.setitem(plc._TABLE, ("massive", "open_interest"), plc.LicensingClassEntry("U", "test", "T-TEST"))
    r = field("UCT_CALL_OI:D", {"oi": {"rows": [["2026-01-05", 10, 5]]}})
    assert r["state"] == "refused" and "licensing class U" in r["why"]


# ── options open interest ────────────────────────────────────────────────────────────────────────────────────────
OI = {"rows": [["2026-01-05", 1000, 500], ["2026-01-06", None, None], ["2026-01-07", 0, 300]]}


def test_open_interest_is_known_on_its_logged_session_and_an_unlogged_one_is_a_gap():
    assert kv(field("UCT_CALL_OI:D", {"oi": OI})) == [("2026-01-05", 1000.0), ("2026-01-06", None), ("2026-01-07", 0.0)]
    assert kv(field("UCT_PUT_OI:D", {"oi": OI})) == [("2026-01-05", 500.0), ("2026-01-06", None), ("2026-01-07", 300.0)]
    r = field("UCT_CALL_OI:D", {"oi": OI})
    # ⭐ point in time: public at its own session's close, never an earlier one; stale after the log's five days
    assert r["points"][0]["publicAt"] == et(2026, 1, 5, 16) and r["points"][0]["staleFrom"] == "2026-01-10"


def test_the_put_call_ratio_is_put_over_call_of_the_same_session_and_no_call_is_a_gap():
    assert kv(field("UCT_PUT_CALL_OI_RATIO:D", {"oi": OI})) == [
        ("2026-01-05", 0.5), ("2026-01-06", None), ("2026-01-07", None)]


def test_no_log_is_none_by_name():
    r = field("UCT_CALL_OI:D", {"oi": None})
    assert r["state"] == "none" and "options log" in r["why"]


# ── analyst actions ──────────────────────────────────────────────────────────────────────────────────────────────
ACTIONS = [["2026-01-05", "upgrade"], ["2026-01-05", "upgrade"], ["2026-01-07", "downgrade"], ["2026-01-06", "maintain"]]


def analyst(passes, actions=ACTIONS, began=et(2026, 1, 1, 3)):
    return {"actions": actions, "recordingBegan": began,
            "timeline": [["x", t, None, None] for t in passes]}


@pytest.fixture
def window3(monkeypatch):
    monkeypatch.setattr(pm, "ACTION_WINDOW_DAYS", 3)


def test_an_action_is_known_from_the_session_after_its_date_never_on_it(window3):
    doc = analyst([et(2026, 1, 8, 3)])                     # Thursday's pass reads Mon-Wed
    up = field("UCT_ANALYST_UPGRADES:D", {"analyst": doc})
    assert kv(up) == [("2026-01-06", 2.0), ("2026-01-07", 0.0), ("2026-01-08", 0.0)]
    assert "2026-01-05" not in [k for k, _ in kv(up)]       # ⛔ never on the action date's own session
    assert kv(field("UCT_ANALYST_DOWNGRADES:D", {"analyst": doc})) == [
        ("2026-01-06", 0.0), ("2026-01-07", 0.0), ("2026-01-08", 1.0)]
    # a count is one session's: never carried onto the next
    assert up["points"][0]["staleFrom"] == "2026-01-07"


def test_a_day_the_pass_did_not_read_is_a_gap_never_zero(window3):
    doc = analyst([et(2026, 1, 8, 3), et(2026, 1, 14, 3)])  # 01-08 .. 01-10 never read
    assert kv(field("UCT_ANALYST_UPGRADES:D", {"analyst": doc})) == [
        ("2026-01-06", 2.0), ("2026-01-07", 0.0), ("2026-01-08", 0.0), ("2026-01-09", None), ("2026-01-12", None),
        ("2026-01-13", 0.0), ("2026-01-14", 0.0)]


def test_a_first_session_that_also_counts_unread_days_is_a_gap(window3):
    doc = analyst([et(2026, 1, 13, 3)], actions=[["2026-01-09", "upgrade"], ["2026-01-12", "upgrade"]])
    # the pass read Sat 01-10 .. Mon 01-12; Monday's session also counts Friday 01-09, which was not read
    assert kv(field("UCT_ANALYST_UPGRADES:D", {"analyst": doc})) == [("2026-01-13", 1.0)]


def test_a_pass_before_the_store_began_recording_reads_nothing(window3):
    doc = analyst([et(2026, 1, 8, 3)], began=et(2026, 1, 9, 3))
    r = field("UCT_ANALYST_UPGRADES:D", {"analyst": doc})
    assert r["state"] == "none" and "began recording" in r["why"]


# ── the consensus as the nightly pass observed it ────────────────────────────────────────────────────────────────
TIMELINE = {"timeline": [["2026-01-06", et(2026, 1, 6, 3), "Buy", 150.0],
                         ["2026-01-06", et(2026, 1, 6, 20), "Strong Buy", 155.0],
                         ["2026-01-07", et(2026, 1, 7, 3), "Hold", 0],
                         ["2026-01-08", et(2026, 1, 8, 3), "Outperform", 160.0]]}


def test_the_consensus_is_known_from_the_first_close_after_it_was_fetched():
    assert kv(field("UCT_ANALYST_RATING:D", {"analyst": TIMELINE})) == [
        ("2026-01-06", 4.0), ("2026-01-07", 3.0), ("2026-01-08", None)]
    # the 20:00 observation is after 01-06's close: it is the NEXT session's (and the later 01-07 one stands for it)
    assert kv(field("UCT_PRICE_TARGET:D", {"analyst": TIMELINE})) == [
        ("2026-01-06", 150.0), ("2026-01-07", None), ("2026-01-08", 160.0)]


def test_the_rating_scores_run_five_strong_buy_to_one_strong_sell():
    assert pm.CONSENSUS_SCORE == {"strong buy": 5.0, "buy": 4.0, "hold": 3.0, "sell": 2.0, "strong sell": 1.0}


# ── 13F ──────────────────────────────────────────────────────────────────────────────────────────────────────────
F13 = [[et(2026, 1, 6, 12), 2025, 3, 100, 1000, 800],
       [et(2026, 1, 7, 12), None, None, None, None, None],          # a snapshot that held nothing is not a point
       [et(2026, 2, 10, 12), 2025, 4, 110, 1100, 1000]]


def test_a_13f_snapshot_is_never_known_before_its_filing_deadline_or_before_uct_took_it():
    r = field("UCT_13F_HOLDERS:D", {"13f": F13})
    # Q3 2025 (deadline 2025-11-14) taken 2026-01-06: known from the day it was taken, never its quarter end
    # Q4 2025 taken 2026-02-10, BEFORE its deadline (2026-02-14): known from the next session after the deadline
    assert kv(r) == [("2026-01-06", 100.0), ("2026-02-17", 110.0)]
    assert r["points"][0]["periodEnd"] == "2025-09-30"
    assert kv(field("UCT_13F_SHARES_CHANGE:D", {"13f": F13})) == [("2026-01-06", 25.0), ("2026-02-17", 10.0)]
    assert kv(field("UCT_13F_SHARES:D", {"13f": F13})) == [("2026-01-06", 1000.0), ("2026-02-17", 1100.0)]


def test_the_13f_ledger_is_fetched_at_most_once_a_day(tmp_path, monkeypatch):
    monkeypatch.setenv("THIRTEENF_PIT_DB_PATH", str(tmp_path / "t.db"))
    calls = []

    def fetch(sym):
        calls.append(sym)
        return (2025, 3, 100.0, 1000.0, 800.0) if len(calls) == 1 else None

    a = pm.read_13f("nvda", now=et(2026, 1, 6, 12), fetch=fetch)
    b = pm.read_13f("NVDA", now=et(2026, 1, 6, 18), fetch=fetch)
    assert calls == ["NVDA"] and a == b == [[et(2026, 1, 6, 12), 2025, 3, 100.0, 1000.0, 800.0]]
    c = pm.read_13f("NVDA", now=et(2026, 1, 7, 12), fetch=fetch)     # the next day: one more; nothing answered
    assert calls == ["NVDA", "NVDA"] and len(c) == 2 and c[1][1:] == [None, None, None, None, None]
    pm.read_13f("NVDA", now=et(2026, 1, 7, 15), fetch=fetch)         # recorded, so not retried that day
    assert len(calls) == 2


def test_no_13f_snapshot_is_none_by_name():
    r = field("UCT_13F_HOLDERS:D", {"13f": []})
    assert r["state"] == "none" and "nothing earlier is filled in" in r["why"]


# ── the news sentiment ───────────────────────────────────────────────────────────────────────────────────────────
NEWS = {"published": [et(2026, 1, 5, 10), et(2026, 1, 5, 11), et(2026, 1, 5, 12), et(2026, 1, 6, 10)],
        "storeDays": {"2026-01-05", "2026-01-06", "2026-01-08"}, "sentiment": [1, -1, 1, 0]}


def test_the_news_sentiment_weights_each_item_on_the_session_it_became_public():
    assert kv(field("UCT_NEWS_SENTIMENT:D", news=NEWS)) == [
        ("2026-01-05", 1.0), ("2026-01-06", 0.0), ("2026-01-07", None), ("2026-01-08", 0.0)]
    assert kv(field("UCT_NEWS_COUNT:D", news=NEWS)) == [
        ("2026-01-05", 3.0), ("2026-01-06", 1.0), ("2026-01-07", None), ("2026-01-08", 0.0)]


def test_a_news_read_without_its_sentiment_is_none_by_name():
    r = field("UCT_NEWS_SENTIMENT:D", news={k: v for k, v in NEWS.items() if k != "sentiment"})
    assert r["state"] == "none" and "sentiment" in r["why"]


def test_the_news_store_hands_each_items_sentiment_in_order(tmp_path, monkeypatch):
    from api.services.news import store
    db = tmp_path / "company_news.db"
    monkeypatch.setattr(store, "db_path", lambda: str(db))
    c = sqlite3.connect(db)
    c.executescript("CREATE TABLE news_items (id INTEGER PRIMARY KEY, provider TEXT, source_class TEXT, published_at TEXT, "
                    "reject_reason TEXT, is_primary INTEGER, sentiment TEXT); CREATE TABLE news_tickers (news_id INTEGER, "
                    "ticker TEXT, relevance TEXT);")
    for nid, at, sent in ((1, "2026-01-05T15:00:00+00:00", "bullish"), (2, "2026-01-05T16:00:00+00:00", "bearish"),
                          (3, "2026-01-06T15:00:00+00:00", "")):
        c.execute("INSERT INTO news_items VALUES (?,?,?,?,?,?,?)", (nid, "fmp", "wire", at, "", 1, sent))
        c.execute("INSERT INTO news_tickers VALUES (?,?,?)", (nid, "NVDA", "direct"))
    c.commit()
    c.close()
    got = pu.read_news("NVDA", now=et(2026, 1, 7, 18))
    assert sorted(zip(got["published"], got["sentiment"])) == [
        (et(2026, 1, 5, 10), 1), (et(2026, 1, 5, 11), -1), (et(2026, 1, 6, 10), 0)]


# ── one store read serves them all ───────────────────────────────────────────────────────────────────────────────
def test_read_all_rides_the_uct_stores(monkeypatch):
    for name in ("read_rs_rating", "read_estimates", "read_insider", "read_news"):
        monkeypatch.setattr(pu, name, lambda sym: None)
    for name in ("read_uct20", "read_exposure"):
        monkeypatch.setattr(pu, name, lambda: None)
    from api.services import pine_financial_econ as pe
    monkeypatch.setattr(pe, "read_all", lambda: {})
    monkeypatch.setattr(pm, "read_all", lambda sym: {"oi": OI, "sym": sym})
    assert pu.read_all("SPY")["more"] == {"oi": OI, "sym": "SPY"}


def test_one_failing_read_takes_no_other_down(monkeypatch):
    monkeypatch.setattr(pm, "read_oi", lambda sym: 1 / 0)
    monkeypatch.setattr(pm, "read_analyst", lambda sym: {"actions": []})
    monkeypatch.setattr(pm, "read_13f", lambda sym: [])
    monkeypatch.setattr(pm, "read_timing", lambda sym: None)
    monkeypatch.setattr(pm, "read_dp", lambda sym: {"rows": []})           # D3-B: the dark pool per session
    monkeypatch.setattr(pm, "read_filed", lambda sym: None)                 # (2026-12-11) each report's 8-K session
    assert pm.read_all("SPY") == {"oi": None, "analyst": {"actions": []}, "13f": [], "timing": None,
                                  "filed": None, "dp": {"rows": []}, "late": ["oi"]}


def test_build_fields_serves_the_families_from_one_store_read():
    out = pf.build_fields({"symbol": "SPY", "uct": {"more": {"oi": OI, "13f": F13}}})
    assert kv(out["UCT_PUT_OI:D"])[0] == ("2026-01-05", 500.0)
    assert kv(out["UCT_13F_HOLDERS:D"])[0] == ("2026-01-06", 100.0)
    assert out["UCT_ANALYST_RATING:D"]["state"] == "none"


def test_the_vocabulary_carries_every_new_read_with_its_history_named():
    reads = json.loads((CATALOG.parent / "ast" / "formulaDataReads.json").read_text(encoding="utf-8"))["reads"]
    by_field = {r["field"]: r for r in reads}
    for key in FIELDS:
        r = by_field[key.split(":")[0]]
        assert r["ticker"].startswith("EV-F") and "current" not in r, key
        assert "history begins" in r["words"] or "gap" in r["words"], key


# ── the earnings report session ──────────────────────────────────────────────────────────────────────────────────
TIMING = {"fetchedAt": et(2026, 1, 9, 12),
          "hours": {"2025-10-28": "amc", "2026-01-06": "bmo", "2026-01-07": "", "2026-01-09": "bmo",
                    "2026-02-03": "amc"}}


def test_a_past_report_session_is_known_from_the_session_after_its_date_and_a_missing_one_is_a_gap():
    r = field("UCT_LAST_EARNINGS_SESSION:D", {"timing": TIMING})
    # the report dated today (01-09) and the scheduled one (02-03) are not past reports yet
    assert kv(r) == [("2025-10-29", 2.0), ("2026-01-07", 1.0), ("2026-01-08", None)]
    assert all(p["staleFrom"] is None for p in r["points"])          # carried until the next report


def test_the_calendar_read_keeps_the_symbols_own_rows_and_is_held_for_the_next_session(monkeypatch):
    monkeypatch.setattr(pm, "_HOURS", {})
    seen = []

    def fetch(path, params, timeout=None):
        seen.append((path, params["symbol"], params["from"], params["to"]))
        return {"earningsCalendar": [{"symbol": "NVDA", "date": "2026-02-25", "hour": "AMC"},
                                     {"symbol": "NVDAX", "date": "2026-02-26", "hour": "bmo"}]}

    doc = pm.read_timing("nvda", now=et(2026, 1, 9, 12), fetch=fetch)
    assert doc["hours"] == {"2026-02-25": "amc"} and pm.held_hours("NVDA") is doc
    assert seen == [("/calendar/earnings", "NVDA", "2023-01-10", "2026-05-09")]
    assert pm.read_timing("NVDA", now=et(2026, 1, 9, 12), fetch=lambda *a, **k: None) is None


def test_no_calendar_read_is_none_by_name():
    r = field("UCT_LAST_EARNINGS_SESSION:D", {"timing": None})
    assert r["state"] == "none" and "earnings calendar" in r["why"]
