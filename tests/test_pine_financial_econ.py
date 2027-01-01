"""⭐⭐ E106 Part I2 (2026-11-30) -- UCT-side connectors: the macro series UCT already pulls, readable by a formula through
the financial door's dated points, POINT IN TIME, on hand-built fixtures (no store, agency, R2 or network is reached):

  * the US Treasury's daily par yields (10-year, 2-year and the 10-year less 2-year spread): a business day's curve is
    posted that evening, so it is known from the NEXT session, never its own date;
  * the agencies' releases through UCT's economic data service (fed funds, CPI year over year, the unemployment rate,
    initial claims): each value on the session its RELEASE became known (the vintage's ``available_at``), never its
    observation period; only vintages captured as published or declared unrevised (``V`` / ``U``) are read, a value
    backfilled from the latest revised history (``L``) never, and a later revision of an older period never stands in
    for the newer period already out;
  * ⚰️ (until 2026-11-30) FRED itself and the high-yield credit spread were refused by name here; since the owner ruling
    of that date they are read by series id on the bars path (`fred_series`, `tests/test_fred_series.py`).

Each family has a point-in-time rail: a value never appears on a session before the one it became public.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import data_freshness as df
from api.services import pine_financial as pf
from api.services import pine_financial_econ as pe
from api.services import pine_financial_uct as pu
from api.services import provider_licensing_class as plc

ET = ZoneInfo("America/New_York")
REPO = Path(__file__).resolve().parents[1]
CATALOG = REPO / "app" / "src" / "components" / "chart" / "engine" / "pineDataCatalog.json"

FIELDS = {
    "UCT_US10Y_YIELD:D": ("us10y", "treasury_par_yields", ("us_treasury", "par_yields")),
    "UCT_US2Y_YIELD:D": ("us2y", "treasury_par_yields", ("us_treasury", "par_yields")),
    "UCT_US10Y2Y_SPREAD:D": ("us10y2y", "treasury_par_yields", ("us_treasury", "par_yields")),
    "UCT_FED_FUNDS_RATE:D": ("fed_funds", "econ_release", ("nyfed", "reference_rates")),
    "UCT_CPI_YOY:D": ("cpi_yoy", "econ_release", ("bls", "economic")),
    "UCT_UNEMPLOYMENT_RATE:D": ("unemployment_rate", "econ_release", ("bls", "economic")),
    "UCT_INITIAL_CLAIMS:D": ("initial_claims", "econ_release", ("dol", "economic")),
}


def et(y, m, d, hh, mm=0) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


def spec_of(key):
    return pf.field_map()[key]


def blk(key):
    s = spec_of(key)
    return {"id": s["id"], "period": s["period"], "series": s["series"], "unit": s["unit"]}


def field(key, econ):
    return pu.field(blk(key), spec_of(key), {"uct": {"econ": econ}}, "SPY")


def kv(r):
    return [(p["knownFrom"], p["v"]) for p in r["points"]]


# ── the map ─────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_catalog_maps_each_family_to_its_store_and_its_own_licence_row():
    every = pf.field_map()
    got = {k: (v["series"], v["store"], (v["licence"]["vendor"], v["licence"]["dataClass"]))
           for k, v in every.items() if v.get("store") in pe.ECON_STORES}
    assert got == FIELDS
    assert set(pe.ECON_STORES) <= set(pu.UCT_STORES)
    raw = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]["fields"]
    for key in FIELDS:
        spec = raw[key.split(":")[0]]
        assert spec["formulaOnly"] is True and "history begins" in spec["disclosure"], key
        assert "—" not in spec["disclosure"], key            # no em dash in a member's words


@pytest.mark.parametrize("pair", sorted({v[2] for v in FIELDS.values()}))
def test_every_family_is_cleared_by_a_licensing_row_for_member_display(pair):
    from api.services import pine_data_catalog as cat
    e = plc.entry_for(*pair)
    assert e.licensing_class in cat.servable_classes(), pair
    assert e.register_row in ("T-95", "T-106"), pair
    assert "member display" in e.note, pair


def test_a_family_whose_licensing_row_does_not_clear_it_is_refused_by_name(monkeypatch):
    monkeypatch.setitem(plc._TABLE, ("bls", "economic"), plc.LicensingClassEntry("U", "test", "T-TEST"))
    rows = [["2026-10-01", "2026-10-31", et(2026, 11, 12, 8, 30), 3.1, "V", 7]]
    r = field("UCT_CPI_YOY:D", {"cpi_yoy": rows})
    assert r["state"] == "refused" and r["points"] == []
    assert "licensing class U" in r["why"]


# ── the Treasury's par yields: known from the session after their date ───────────────────────────────────────────
TSY = {
    "2026-11-12": {"10y": 4.10, "2y": 3.60},
    "2026-11-13": {"10y": 4.15, "2y": 3.62},        # a Friday: known the Monday
    "2026-11-16": {"10y": 4.20, "2y": None},        # the 2-year absent that day: the spread is a GAP, never 4.20
}


def test_treasury_yields_are_known_from_the_next_session_never_their_own_date():
    r = field("UCT_US10Y_YIELD:D", {"treasury": TSY})
    assert r["state"] == "ok"
    assert kv(r) == [("2026-11-13", 4.10), ("2026-11-16", 4.15), ("2026-11-17", 4.20)]
    for p in r["points"]:
        assert p["knownFrom"] > p["periodEnd"], p           # ⛔ the PIT rail: never on the curve's own date
    assert r["historyBegins"] == "2026-11-13"


def test_the_spread_is_the_10_year_less_the_2_year_of_the_same_day_and_a_missing_leg_is_a_gap():
    r = field("UCT_US10Y2Y_SPREAD:D", {"treasury": TSY})
    assert kv(r) == [("2026-11-13", 0.5), ("2026-11-16", 0.53), ("2026-11-17", None)]
    assert r["points"][-1]["method"] == "gap" and r["points"][-1]["staleFrom"] is None
    two = field("UCT_US2Y_YIELD:D", {"treasury": TSY})
    assert kv(two) == [("2026-11-13", 3.60), ("2026-11-16", 3.62), ("2026-11-17", None)]


def test_a_treasury_value_goes_stale_by_the_daily_rule():
    r = field("UCT_US10Y_YIELD:D", {"treasury": TSY})
    for p in r["points"]:
        assert p["staleFrom"] == df.due_of(df.RULE_DAILY, p["knownFrom"])["lateFrom"]


def test_no_treasury_curve_held_is_none_by_name():
    r = field("UCT_US10Y_YIELD:D", {"treasury": None})
    assert r["state"] == "none" and "Treasury" in r["why"]


# ── the agencies' releases: placed on the RELEASE, never the observation period ──────────────────────────────────
CPI = [
    # [period_start, period_end, available_at, value, pit, release_id]
    ["2026-08-01", "2026-08-31", et(2026, 9, 11, 8, 30), 2.9, "L", 1],    # ⛔ backfilled latest value: never read
    ["2026-09-01", "2026-09-30", et(2026, 10, 15, 8, 30), 3.0, "V", 2],   # captured live
    ["2026-10-01", "2026-10-31", et(2026, 11, 13, 8, 30), 3.2, "V", 3],   # captured live (a Friday)
    ["2026-09-01", "2026-09-30", et(2026, 11, 16, 10, 0), 3.05, "V", 4],  # a later revision of September: not the series' value then
]


def test_a_release_is_known_on_the_session_it_was_published_never_its_period():
    r = field("UCT_CPI_YOY:D", {"cpi_yoy": CPI})
    assert kv(r) == [("2026-10-15", 3.0), ("2026-11-13", 3.2)]
    for p in r["points"]:
        assert p["knownFrom"] > p["periodEnd"], p           # ⛔ the PIT rail: never on (or before) its period
        assert pf.known_from(p["publicAt"]) == p["knownFrom"]
    assert r["historyBegins"] == "2026-10-15"


def test_a_value_published_after_the_close_is_known_the_next_session():
    rows = [["2026-11-05", "2026-11-05", et(2026, 11, 6, 16, 30), 3.88, "V", 1]]
    r = field("UCT_FED_FUNDS_RATE:D", {"fed_funds": rows})
    assert kv(r) == [("2026-11-09", 3.88)]


def test_a_backfilled_latest_value_is_never_read_and_the_history_says_so_by_name():
    rows = [["2026-09-01", "2026-09-30", et(2026, 10, 2, 8, 30), 4.1, "L", 1],
            ["2026-10-01", "2026-10-31", et(2026, 11, 6, 8, 30), 4.2, "X", 2]]
    r = field("UCT_UNEMPLOYMENT_RATE:D", {"unemployment_rate": rows})
    assert r["state"] == "none" and r["points"] == []
    assert "captured" in r["why"] and "never read" in r["why"]


def test_an_unrevised_history_is_read_on_its_release_rule():
    rows = [["2026-09-01", "2026-09-30", et(2026, 10, 25, 8, 30), 3.0, "U", 1]]   # a Sunday: known the Monday
    r = field("UCT_CPI_YOY:D", {"cpi_yoy": rows})
    assert kv(r) == [("2026-10-26", 3.0)]


def test_a_release_that_revises_the_prior_week_and_adds_a_new_one_reads_the_new_week():
    t = et(2026, 11, 12, 8, 30)
    rows = [["2026-10-25", "2026-10-31", et(2026, 11, 5, 8, 30), 228000.0, "V", 1],
            ["2026-11-01", "2026-11-07", t, 224000.0, "V", 2],
            ["2026-10-25", "2026-10-31", t, 229000.0, "V", 2]]       # same instant: the revised prior week
    r = field("UCT_INITIAL_CLAIMS:D", {"initial_claims": rows})
    assert r["points"][-1]["v"] == 224000.0 and r["points"][-1]["knownFrom"] == "2026-11-12"
    assert [p["v"] for p in r["points"] if p["knownFrom"] == "2026-11-12"][-1] == 224000.0


def test_a_release_with_no_value_is_a_gap_never_the_older_value():
    rows = [["2026-09-01", "2026-09-30", et(2026, 10, 15, 8, 30), 3.0, "V", 1],
            ["2026-10-01", "2026-10-31", et(2026, 11, 13, 8, 30), None, "V", 2]]
    r = field("UCT_CPI_YOY:D", {"cpi_yoy": rows})
    assert kv(r) == [("2026-10-15", 3.0), ("2026-11-13", None)]


def test_a_gap_is_read_whatever_its_class_so_a_never_published_month_is_said_by_name():
    """2026-11-30: Oct-2026 CPI YoY needs Oct-2025 CPI, which BLS never published (2025 lapse). A NULL carries no
    value a revision could have baked in, so even an L gap is read: the field withholds that release by name
    instead of silently carrying September until it goes stale. An L VALUE is still never read."""
    rows = [["2026-09-01", "2026-09-30", et(2026, 10, 15, 8, 30), 3.0, "V", 1],
            ["2026-10-01", "2026-10-31", et(2026, 11, 13, 8, 30), None, "L", 2],
            ["2026-11-01", "2026-11-30", et(2026, 12, 10, 8, 30), 2.8, "L", 3]]
    r = field("UCT_CPI_YOY:D", {"cpi_yoy": rows})
    assert kv(r) == [("2026-10-15", 3.0), ("2026-11-13", None)]


def test_a_class_correction_at_the_same_instant_is_the_vintage_in_force():
    """A re-class (`econ.ingest.reclassify_backfill`, `econ.derive`) appends the same value at the same instant
    under a HIGHER release with a corrected class: that row decides, in both directions."""
    t = et(2026, 10, 24, 8, 30)
    up = [["2026-09-01", "2026-09-30", t, 3.74, "L", 1], ["2026-09-01", "2026-09-30", t, 3.74, "U", 7]]
    assert kv(field("UCT_CPI_YOY:D", {"cpi_yoy": up})) == [("2026-10-26", 3.74)]
    down = [["2026-09-01", "2026-09-30", t, 3.74, "U", 1], ["2026-09-01", "2026-09-30", t, 3.74, "L", 7]]
    assert field("UCT_CPI_YOY:D", {"cpi_yoy": down})["points"] == []


def _yoy_rows_of(store):
    return [[o.period_start, o.period_end, int(o.available_at), o.value, o.pit_class, int(o.release_id)]
            for o in store.vintages("USCPIYOY")]


def test_production_shaped_cpi_yoy_before_and_after_the_reclass(tmp_path):
    """2026-11-30, end to end on production-shaped rows (tests/econ/test_reclass_and_rebase.py): before the fix the
    formula's CPI YoY stops at Aug-2026 (Sep-2026 is L, the weakest of its inputs); after the append-only re-class
    it reads Sep-2026 and withholds Oct-2026 BY NAME (Oct-2025 CPI was never published)."""
    from api.services.econ import ingest, store as st
    from tests.econ.test_reclass_and_rebase import NOW as RNOW, entries, seed_production_shape
    s = st.connect(str(tmp_path / "econ.db"))
    try:
        seed_production_shape(s)
        before = field("UCT_CPI_YOY:D", {"cpi_yoy": _yoy_rows_of(s)})["points"]
        assert [p["periodEnd"] for p in before if p["v"] is not None][-1] == "2026-08-31"
        ingest.reclassify_backfill(s, RNOW, entries=entries(), publish=False)
        after = field("UCT_CPI_YOY:D", {"cpi_yoy": _yoy_rows_of(s)})["points"]
        assert (after[-2]["periodEnd"], after[-2]["v"]) == ("2026-09-30", pytest.approx((336.94 / 313.0 - 1) * 100))
        assert (after[-1]["periodEnd"], after[-1]["v"], after[-1]["method"]) == ("2026-10-31", None, "gap")
    finally:
        s.close()


@pytest.mark.parametrize("key,series,rule", [
    ("UCT_FED_FUNDS_RATE:D", "fed_funds", df.RULE_DAILY),
    ("UCT_CPI_YOY:D", "cpi_yoy", df.RULE_RELEASE_MONTHLY),
    ("UCT_UNEMPLOYMENT_RATE:D", "unemployment_rate", df.RULE_RELEASE_MONTHLY),
    ("UCT_INITIAL_CLAIMS:D", "initial_claims", df.RULE_RELEASE_WEEKLY),
])
def test_each_release_goes_stale_by_its_cadence(key, series, rule):
    rows = [["2026-10-01", "2026-10-31", et(2026, 11, 12, 8, 30), 1.0, "V", 1]]
    r = field(key, {series: rows})
    assert r["points"][0]["staleFrom"] == df.due_of(rule, "2026-11-12")["lateFrom"]


def test_the_release_cadence_rules():
    assert df.due_of(df.RULE_RELEASE_WEEKLY, "2026-11-12") == {"nextDue": "2026-11-19", "lateFrom": "2026-11-21"}
    assert df.due_of(df.RULE_RELEASE_MONTHLY, "2026-11-13") == {"nextDue": "2026-12-18", "lateFrom": "2026-12-23"}


def test_nothing_held_is_none_by_name():
    r = field("UCT_FED_FUNDS_RATE:D", {"fed_funds": None})
    assert r["state"] == "none" and r["why"]


# ── the readers: what the server already holds, never an agency call ─────────────────────────────────────────────
def test_read_all_reads_the_held_curve_and_each_series_vintages(monkeypatch):
    from api.services import treasury_yields as ty
    from api.services.econ import serving
    seen = []
    monkeypatch.setattr(ty, "held_rows", lambda days=None: dict(TSY))
    monkeypatch.setattr(serving, "vintage_rows", lambda sym: seen.append(sym) or [])
    got = pe.read_all()
    assert got["treasury"] == TSY
    assert sorted(seen) == ["USCPIYOY", "USEFFR", "USICSA", "USUNRATE"]
    assert set(got) == {"treasury", *pe.ECON}


def test_one_failing_read_takes_no_other_down(monkeypatch):
    from api.services import treasury_yields as ty
    from api.services.econ import serving

    def boom(*a, **k):
        raise RuntimeError("down")
    monkeypatch.setattr(ty, "held_rows", boom)
    monkeypatch.setattr(serving, "vintage_rows", lambda sym: [["2026-10-01", "2026-10-31", 1, 1.0, "V", 1]])
    got = pe.read_all()
    assert got["treasury"] is None and got["cpi_yoy"] == [["2026-10-01", "2026-10-31", 1, 1.0, "V", 1]]


def test_the_econ_door_serves_no_vintages_for_a_series_a_member_may_not_read(monkeypatch):
    from api.services.econ import serving
    monkeypatch.setenv("ECON_SERVING_SOURCE", "r2")
    row = ["2026-10-01", "2026-10-31", 1, 1.0, "V", 1]
    # every published object answers (as if R2 held one for any symbol): only the door's own check refuses
    monkeypatch.setattr(serving, "_artifact", lambda key: {"symbol": key.rsplit("/", 1)[-1].split(".")[0], "rows": [row]})
    assert serving.vintage_rows("USCPIYOY") == [row]
    assert serving.vintage_rows("USHYOAS") is None          # excluded, RED
    assert serving.vintage_rows("NOT_A_SERIES") is None


def test_read_all_rides_the_uct_stores(monkeypatch):
    monkeypatch.setattr(pe, "read_all", lambda: {"treasury": TSY})
    from api.services import pine_financial_more as pm               # E108: no options log, store or vendor here
    monkeypatch.setattr(pm, "read_all", lambda sym: {})
    for name in ("read_rs_rating", "read_estimates", "read_insider", "read_news"):
        monkeypatch.setattr(pu, name, lambda sym: None)
    for name in ("read_uct20", "read_exposure"):
        monkeypatch.setattr(pu, name, lambda: None)
    assert pu.read_all("SPY")["econ"] == {"treasury": TSY}


def test_build_fields_serves_the_families_from_one_store_read():
    store = {"symbol": "SPY", "uct": {"econ": {"treasury": TSY, "cpi_yoy": CPI}}}
    out = pf.build_fields(store)
    assert kv(out["UCT_US10Y_YIELD:D"])[0] == ("2026-11-13", 4.10)
    assert kv(out["UCT_CPI_YOY:D"]) == [("2026-10-15", 3.0), ("2026-11-13", 3.2)]
    assert out["UCT_INITIAL_CLAIMS:D"]["state"] == "none"


# ── ⭐ (2026-11-30) FRED and the high-yield spread: no longer refused here, read by id ───────────────────────────────
def test_fred_and_the_high_yield_spread_are_no_longer_refused_fields_they_are_fred_reads():
    refused = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]["fieldsRefused"]
    assert "UCT_FRED_SERIES" not in refused and "UCT_HY_CREDIT_SPREAD" not in refused
    from api.services import definition_conversation as dc
    assert dc.data_refused_notes("plot the high yield spread against SPY") == []
    assert dc.data_refused_notes("use the FRED series for the 10 year") == []
    notes = dc.data_turn_notes({"tf": "D"}, "plot the high yield credit spread")
    assert "FRED:BAMLH0A0HYM2" in {r["ticker"] for r in notes["data_reads_fred"]}
    assert "FRED:BAMLH0A0HYM2" in {r["ticker"] for r in notes.get("data_reads_inside") or []}


# ── each release as first published, before UCT's own capture ─────────────────────────────────────
OWN = [["2026-08-01", "2026-08-31", et(2026, 9, 28, 9), 4.9, "L", 1],          # a later history: never read
       ["2026-09-01", "2026-09-30", et(2026, 10, 2, 8, 31), 4.2, "V", 2]]
EARLIER = [["2026-06-01", "2026-06-30", et(2026, 7, 2, 23, 59), 4.0, "V", 10],
           ["2026-07-01", "2026-07-31", et(2026, 8, 7, 23, 59), 4.1, "V", 11],
           ["2026-06-01", "2026-06-30", et(2026, 8, 7, 23, 59), 4.05, "V", 12],   # that release's revision of June
           ["2026-08-01", "2026-08-31", et(2026, 9, 4, 23, 59), 4.3, "L", 13],    # not as published: never read
           ["2026-09-01", "2026-09-30", et(2026, 10, 2, 23, 59), 4.25, "V", 14]]  # UCT captured this one itself


def test_the_earlier_releases_come_first_and_ucts_own_stand():
    pts = pe.econ_points("unemployment_rate", pe.with_earlier_releases(OWN, EARLIER))
    assert [(p["knownFrom"], p["v"]) for p in pts] == [("2026-07-06", 4.0), ("2026-08-10", 4.1), ("2026-10-02", 4.2)]
    assert pe.with_earlier_releases(OWN, None) == OWN and pe.with_earlier_releases(None, None) is None


def test_a_release_uct_missed_or_captured_late_is_the_agencys_copy_on_its_own_day():
    own = [["2026-09-20", "2026-09-26", et(2026, 10, 1, 8, 31), 210.0, "V", 1],
           ["2026-09-27", "2026-10-03", et(2026, 10, 20, 13), 205.0, "V", 2],       # captured twelve days late
           ["2026-10-11", "2026-10-17", et(2026, 10, 22, 8, 31), 207.0, "V", 3]]
    fred = [["2026-09-20", "2026-09-26", et(2026, 10, 1, 23, 59), 210.0, "V", 9],
            ["2026-09-27", "2026-10-03", et(2026, 10, 8, 23, 59), 205.0, "V", 9],
            ["2026-10-04", "2026-10-10", et(2026, 10, 15, 23, 59), 206.0, "V", 9],  # missed in between
            ["2026-10-11", "2026-10-17", et(2026, 10, 22, 23, 59), 207.0, "V", 9],
            ["2026-10-11", "2026-10-17", et(2026, 10, 29, 23, 59), 208.0, "V", 9],  # the revision beside the next release
            ["2026-10-18", "2026-10-24", et(2026, 10, 29, 23, 59), 209.0, "V", 9]]  # missed at the end
    pts = pe.econ_points("initial_claims", pe.with_earlier_releases(own, fred))
    assert [(p["knownFrom"], p["v"]) for p in pts] == [("2026-10-01", 210.0), ("2026-10-09", 205.0), ("2026-10-16", 206.0),
                                                       ("2026-10-22", 207.0), ("2026-10-30", 209.0)]


def test_a_weekend_rate_is_not_a_release():
    fri, sat = ["2026-10-02", "2026-10-02", et(2026, 10, 5, 23, 59), 4.1, "V", 1], ["2026-10-03", "2026-10-03", et(2026, 10, 5, 23, 59), 4.1, "V", 1]
    assert pe.with_earlier_releases([], [fri, sat]) == [fri]


def test_the_reader_joins_the_two_and_a_record_it_lacks_costs_nothing(monkeypatch):
    from api.services import fred_series as fs
    monkeypatch.setattr(pe, "read_release", lambda sym: OWN)
    asked = []
    monkeypatch.setattr(fs, "ask", lambda sid: asked.append(sid) or True)
    monkeypatch.setattr(fs, "read_doc", lambda sid: {"rows": EARLIER} if sid == "UNRATE" else None)
    assert len(pe.read_series("unemployment_rate", "USUNRATE")) == 4
    assert pe.read_series("initial_claims", "USICSA") == OWN and asked == ["ICSA"]
    assert pe.read_series("cpi_yoy", "USCPIYOY") == OWN and asked == ["ICSA"], "CPI's own history is unrevised"
    monkeypatch.setattr(fs, "licence_refusal", lambda sid: "not cleared")
    assert pe.read_series("unemployment_rate", "USUNRATE") == OWN
