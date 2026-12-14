"""⭐⭐ E106 Unit 3 (2026-11-28) -- UCT's options log (daily ATM IV) served through the financial door's dated points, so a
formula reads it point in time (`EV-FIV-D0`). The server half: `pine_financial.options_points_of` / `options_field`."""
from api.services import pine_financial as pf

BLOCK = {"id": "UCT_ATM_IV", "period": "D", "series": "atm_iv", "unit": "percent"}


def test_the_field_is_mapped_from_the_options_log():
    assert pf.field_map()["UCT_ATM_IV:D"]["store"] == "iv_history"


def test_each_reading_is_public_at_its_sessions_close_an_implausible_one_is_a_gap_and_it_goes_stale():
    doc = {"points": [{"date": "2026-01-05", "atm_iv": 0.31, "implausible_iv": False},
                      {"date": "2026-01-06", "atm_iv": 9.9, "implausible_iv": True},
                      {"date": "2026-01-10", "atm_iv": 0.30, "implausible_iv": False},      # a Saturday: not a session
                      {"date": "2026-01-07", "atm_iv": None, "implausible_iv": False}]}
    r = pf.options_field(BLOCK, doc)
    assert r["state"] == "ok" and r["knownFrom"] == "2026-01-05"
    got = [(p["knownFrom"], p["v"], p["method"], p["staleFrom"]) for p in r["points"]]
    assert got == [("2026-01-05", 0.31, "direct", "2026-01-10"), ("2026-01-06", None, "gap", None),
                   ("2026-01-07", None, "gap", None)]
    # publicAt is the session's close, never earlier (no reading lands before it was recorded)
    assert all(p["publicAt"] > 0 for p in r["points"])


def test_a_log_with_nothing_for_the_symbol_says_so_by_name():
    for doc in (None, {"points": []}, {"points": [{"date": "2026-01-05", "atm_iv": None}]}):
        r = pf.options_field(BLOCK, doc)
        assert r["state"] == "none" and r["points"] == [] and "options log" in r["why"]


def test_build_fields_reads_the_options_log_beside_the_filings_and_a_missing_log_takes_nothing_down():
    store = {"company": None, "metrics": {}, "iv": {"points": [{"date": "2026-01-05", "atm_iv": 0.31}]}}
    f = pf.build_fields(store)
    assert f["UCT_ATM_IV:D"]["state"] == "ok"
    assert f["TOTAL_REVENUE:FQ"]["state"] == "none"                 # the filings' own answer, unchanged
    assert pf.build_fields({**store, "iv": None})["UCT_ATM_IV:D"]["state"] == "none"


def test_the_atm_iv_is_served_in_percent_as_its_unit_says_and_the_straddle_is_not_scaled():
    """⭐ (2026-12-13, set d volatility_regime-D006) the log keeps the vendor's fraction (0.31 is 31%); the field's unit is
    percent, so a formula comparing it with a realised volatility in percent reads 31, never 0.31."""
    store = {"company": None, "metrics": {}, "iv": {"points": [{"date": "2026-01-05", "atm_iv": 0.31}]},
             "straddle": {"points": [{"date": "2026-01-05", "straddle_pct": 4.2}]}}
    f = pf.build_fields(store)
    assert f["UCT_ATM_IV:D"]["unit"] == "percent"
    assert [p["v"] for p in f["UCT_ATM_IV:D"]["points"]] == [31.0]
    straddle = [v for k, v in f.items() if v.get("points") and k != "UCT_ATM_IV:D"]
    assert all(p["v"] == 4.2 for b in straddle for p in b["points"] if p["v"] is not None)


# ── ⭐⭐ E106 Unit 4: FINRA short interest, days to cover, short volume ratio ──────────────────────────────────────

SHORT = {"interest": {"state": "ok", "reports": [
             {"settlement_date": "2026-01-15", "short_interest": 1000, "days_to_cover": 2.5},
             {"settlement_date": "2025-12-31", "short_interest": 900, "days_to_cover": None}]},
         "volume": {"state": "ok", "days": [{"date": "2026-01-09", "short_volume_ratio": 41.2},
                                            {"date": "2026-01-08", "short_volume_ratio": 39.0}]}}


def _blk(series):
    return {"id": "X", "period": "D", "series": series, "unit": "u"}


def test_a_short_interest_report_is_known_from_the_session_after_finras_publication_never_its_settlement():
    r = pf.short_field(_blk("short_interest"), SHORT)
    # settlement 12-31 is published after the close of the 7th business day (01-12, New Year's Day skipped): 01-13;
    # settlement 01-15 is published 01-27 (Martin Luther King Jr. Day skipped): 01-28
    assert [(p["periodEnd"], p["knownFrom"], p["v"]) for p in r["points"]] == [
        ("2025-12-31", "2026-01-13", 900.0), ("2026-01-15", "2026-01-28", 1000.0)]


def test_days_to_cover_keeps_a_missing_figure_as_a_gap_and_starts_at_its_first_value():
    r = pf.short_field(_blk("days_to_cover"), SHORT)
    assert r["knownFrom"] == "2026-01-28" and [p["v"] for p in r["points"]] == [2.5]


def test_a_days_short_volume_ratio_is_known_from_the_next_session():
    r = pf.short_field(_blk("short_volume_ratio"), SHORT)
    assert [(p["periodEnd"], p["knownFrom"]) for p in r["points"]] == [("2026-01-08", "2026-01-09"), ("2026-01-09", "2026-01-12")]


def test_no_short_data_held_is_none_by_name():
    for doc in (None, {"interest": {"state": "unavailable"}, "volume": {"state": "failed"}}):
        for s in ("short_interest", "days_to_cover", "short_volume_ratio"):
            r = pf.short_field(_blk(s), doc)
            assert r["state"] == "none" and "FINRA" in r["why"]


# ── ⭐⭐ E106 Unit 3b: the market tide ────────────────────────────────────────────────────────────────────────

def test_a_tide_session_is_known_from_when_it_was_stored_never_its_own_session():
    from datetime import datetime, timezone
    stored = datetime(2026, 1, 8, 22, 5, tzinfo=timezone.utc).timestamp()      # 17:05 ET, after the close of 01-08
    doc = {"sessions": [{"session": "2026-01-08", "net_premium": 1.5e9, "net_call_premium": 2e9, "net_put_premium": 5e8,
                         "stored_at": stored},
                        {"session": "2026-01-07", "net_premium": None, "net_call_premium": None, "net_put_premium": None,
                         "stored_at": stored - 86400}]}
    r = pf.tide_field({"id": "X", "period": "D", "series": "net_premium", "unit": "usd"}, doc)
    assert r["state"] == "ok" and [(p["periodEnd"], p["knownFrom"], p["v"]) for p in r["points"]] == [
        ("2026-01-08", "2026-01-09", 1.5e9)]
    assert pf.tide_field({"id": "X", "period": "D", "series": "net_premium", "unit": "usd"}, None)["state"] == "none"


# ── ⭐⭐ E106 Unit 3c: the front ATM straddle as a percent of price ────────────────────────────────────────────

def test_the_straddle_is_placed_like_the_iv_and_a_session_without_one_is_a_gap():
    doc = {"points": [{"date": "2026-01-08", "straddle_pct": 4.2}, {"date": "2026-01-06", "straddle_pct": 3.9}],
           "sessions_without_straddle": ["2026-01-07"]}
    r = pf.straddle_field({"id": "X", "period": "D", "series": "straddle_pct", "unit": "percent"}, doc)
    assert r["state"] == "ok" and [(p["periodEnd"], p["v"]) for p in r["points"]] == [
        ("2026-01-06", 3.9), ("2026-01-07", None), ("2026-01-08", 4.2)]
    none = pf.straddle_field({"id": "X", "period": "D", "series": "straddle_pct", "unit": "percent"}, None)
    assert none["state"] == "none" and "straddle" in none["why"]
