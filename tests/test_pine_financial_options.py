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
