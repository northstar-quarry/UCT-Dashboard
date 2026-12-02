"""⭐ FUNDAMENTALS DEPTH (2026-11-30): deeper filing reads for a formula or a script, held on REAL filings.

The fixture is three issuers' EDGAR company facts + submissions (`tests/fundamentals_pit/fixtures/depth_*.json`,
trimmed, values untouched), run through the store's own derivation and served by the financial door
(`tests/fundamentals_pit/_depth.py`: nothing re-implemented). Each value below is the figure the company filed, checked
by hand against the filing named beside it (10-K / 10-Q, the accession on EDGAR).

Held here:
  1. every new field equals the filing (NET_INCOME, TOTAL_ASSETS, TOTAL_LIABILITIES, GROSS / OPERATING / NET margin and
     RETURN_ON_EQUITY over trailing twelve months, and the FY period of revenue, diluted EPS and net income);
  2. PLACEMENT: each value is known from the first session whose close follows its FILING's public instant, never its
     period end (an after-close 10-K lands on the next session);
  3. FY IS NEVER A QUARTER: the FY read steps only on 10-Ks, at fiscal year ends, with the year's reported figure;
     a newer fiscal year whose annual figure the filing did not yield is UNKNOWN, never the older year carried;
  4. A RESTATEMENT NEVER REWRITES WHAT WAS SHOWN: an amended 10-K is one more point, from its own filing on;
  5. refusals BY NAME for what is still not held (a one-quarter margin, debt to equity, FY of a balance sheet line);
  6. the licence: every new field is the SEC EDGAR family's (register T-83, class A), cleared.
The JS half (the lag reads QB1..QB8 / YB1..YB3 on these same points, placed on chart bars) reads the served points this
file writes (`app/src/components/chart/engine/fundamentalsDepth.served.json`, FUNDAMENTALS_DEPTH_WRITE=1) and is held by
`app/src/components/chart/engine/fundamentalsDepth.test.js`.
"""
from __future__ import annotations

import json
import os
from datetime import date
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_data_catalog as cat
from api.services import pine_financial as pf
from tests.fundamentals_pit import _depth as D

ET = ZoneInfo("America/New_York")
ROOT = Path(__file__).resolve().parents[1]
SERVED_FILE = ROOT / "app" / "src" / "components" / "chart" / "engine" / "fundamentalsDepth.served.json"
#: the fields the JS half reads (kept small: the lag reads need only these)
JS_FIELDS = ("EARNINGS_PER_SHARE_DILUTED:FQ", "EARNINGS_PER_SHARE_DILUTED:FY", "TOTAL_REVENUE:FQ", "GROSS_MARGIN:TTM")


def at(sym: str, key: str, period_end: str, last: bool = True):
    """The value the door serves for `period_end` (the LAST point for that period: an amendment supersedes)."""
    pts = [p for p in D.served(sym)[key]["points"] if p["periodEnd"] == period_end]
    assert pts, (sym, key, period_end)
    return pts[-1 if last else 0]


# ── 1. every new field equals the filing ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("sym,key,period_end,want", [
    # Apple 10-K FY2025 (0000320193-25-000079): net sales 416,161M, net income 112,010M, diluted EPS 7.46
    ("AAPL", "TOTAL_REVENUE:FY", "2025-09-27", 416_161e6),
    ("AAPL", "NET_INCOME:FY", "2025-09-27", 112_010e6),
    ("AAPL", "EARNINGS_PER_SHARE_DILUTED:FY", "2025-09-27", 7.46),
    # Apple 10-K FY2024 (0000320193-24-000123): net sales 391,035M, diluted EPS 6.08; FY2023: 383,285M, 6.13
    ("AAPL", "TOTAL_REVENUE:FY", "2024-09-28", 391_035e6),
    ("AAPL", "EARNINGS_PER_SHARE_DILUTED:FY", "2024-09-28", 6.08),
    ("AAPL", "EARNINGS_PER_SHARE_DILUTED:FY", "2023-09-30", 6.13),
    # Apple balance sheet at 2025-09-27 (the FY2025 10-K): total assets 359,241M, total liabilities 285,508M
    ("AAPL", "TOTAL_ASSETS:FQ", "2025-09-27", 359_241e6),
    ("AAPL", "TOTAL_LIABILITIES:FQ", "2025-09-27", 285_508e6),
    # Apple Q1 FY2025 10-Q (quarter ended 2024-12-28): net income 36,330M
    ("AAPL", "NET_INCOME:FQ", "2024-12-28", 36_330e6),
    # Microsoft 10-K FY2025 (0000950170-25-100235): revenue 281,724M, net income 101,832M, diluted EPS 13.64
    ("MSFT", "TOTAL_REVENUE:FY", "2025-06-30", 281_724e6),
    ("MSFT", "NET_INCOME:FY", "2025-06-30", 101_832e6),
    ("MSFT", "EARNINGS_PER_SHARE_DILUTED:FY", "2025-06-30", 13.64),
    # Microsoft Q1 FY2026 10-Q (quarter ended 2025-09-30): net income 27,747M, liabilities 273,275M
    ("MSFT", "NET_INCOME:FQ", "2025-09-30", 27_747e6),
    ("MSFT", "TOTAL_LIABILITIES:FQ", "2025-09-30", 273_275e6),
    # NVIDIA 10-K FY2025 (year ended 2025-01-26): revenue 130,497M, net income 72,880M, diluted EPS 2.94
    ("NVDA", "TOTAL_REVENUE:FY", "2025-01-26", 130_497e6),
    ("NVDA", "NET_INCOME:FY", "2025-01-26", 72_880e6),
    ("NVDA", "EARNINGS_PER_SHARE_DILUTED:FY", "2025-01-26", 2.94),
    # NVIDIA 10-K FY2023 (year ended 2023-01-29): diluted EPS 1.74 as filed, 0.174 on today's basis (10:1 split 2024)
    ("NVDA", "EARNINGS_PER_SHARE_DILUTED:FY", "2023-01-29", 0.174),
    # NVIDIA Q3 FY2026 10-Q (quarter ended 2025-10-26): revenue 57,006M, net income 31,910M, diluted EPS 1.30
    ("NVDA", "TOTAL_REVENUE:FQ", "2025-10-26", 57_006e6),
    ("NVDA", "NET_INCOME:FQ", "2025-10-26", 31_910e6),
    ("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-10-26", 1.30),
    ("NVDA", "TOTAL_ASSETS:FQ", "2025-10-26", 161_148e6),
])
def test_every_new_field_equals_the_filing(sym, key, period_end, want):
    assert at(sym, key, period_end)["v"] == pytest.approx(want, rel=1e-9, abs=1e-9)


@pytest.mark.parametrize("sym,period_end,gross,operating,net_income,revenue", [
    # Apple FY2025 10-K: gross margin 195,201M, operating income 133,050M, net income 112,010M on net sales 416,161M
    ("AAPL", "2025-09-27", 195_201e6, 133_050e6, 112_010e6, 416_161e6),
    # Microsoft FY2025 10-K: gross margin 193,893M, operating income 128,528M, net income 101,832M on 281,724M
    ("MSFT", "2025-06-30", 193_893e6, 128_528e6, 101_832e6, 281_724e6),
    # NVIDIA FY2025 10-K: gross profit 97,858M, operating income 81,453M, net income 72,880M on 130,497M
    ("NVDA", "2025-01-26", 97_858e6, 81_453e6, 72_880e6, 130_497e6),
])
def test_trailing_margins_at_a_fiscal_year_end_are_the_10k_lines_over_revenue(sym, period_end, gross, operating,
                                                                             net_income, revenue):
    """The margins are percent numbers (46.9 = 46.9%), the store's own ratio over the same four quarters."""
    assert at(sym, "GROSS_MARGIN:TTM", period_end)["v"] == pytest.approx(100 * gross / revenue, rel=1e-9)
    assert at(sym, "OPERATING_MARGIN:TTM", period_end)["v"] == pytest.approx(100 * operating / revenue, rel=1e-9)
    assert at(sym, "NET_MARGIN:TTM", period_end)["v"] == pytest.approx(100 * net_income / revenue, rel=1e-9)


def test_return_on_equity_is_net_income_over_the_average_of_two_year_ends():
    # Microsoft FY2025: net income 101,832M; stockholders' equity 343,479M (2025-06-30) and 268,477M (2024-06-30)
    roe = at("MSFT", "RETURN_ON_EQUITY:TTM", "2025-06-30")["v"]
    assert roe == pytest.approx(100 * 101_832e6 / ((343_479e6 + 268_477e6) / 2), rel=1e-9)
    assert at("MSFT", "TOTAL_EQUITY:FQ", "2025-06-30")["v"] == 343_479e6


# ── 2. placement: on the filing's session, never the period end ──────────────────────────────────────────────────────

def _filing_of(sym: str, period_end: str, forms: tuple) -> object:
    f = [f for f in D.filings(sym).values() if f.form in forms and f.report_date == date.fromisoformat(period_end)]
    assert len(f) == 1, (sym, period_end, f)
    return f[0]


@pytest.mark.parametrize("sym,key,period_end,forms,known_from", [
    # NVIDIA's FY2026 10-K was accepted 2026-02-25 16:42:19 ET, after the close: known from the NEXT session
    ("NVDA", "EARNINGS_PER_SHARE_DILUTED:FY", "2026-01-25", ("10-K",), "2026-02-26"),
    ("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2026-01-25", ("10-K",), "2026-02-26"),
    # Microsoft's FY2025 10-K: accepted 2025-07-30 16:11:40 ET (after the close) -> 2025-07-31
    ("MSFT", "TOTAL_REVENUE:FY", "2025-06-30", ("10-K",), "2025-07-31"),
    # Apple's FY2025 10-K: accepted 2025-10-31 06:01:26 ET, before the open -> that same session
    ("AAPL", "NET_INCOME:FY", "2025-09-27", ("10-K",), "2025-10-31"),
    ("AAPL", "TOTAL_ASSETS:FQ", "2025-09-27", ("10-K",), "2025-10-31"),
    # Apple's Q1 FY2026 10-Q: accepted 2026-01-30 06:01:32 ET -> 2026-01-30
    ("AAPL", "GROSS_MARGIN:TTM", "2025-12-27", ("10-Q",), "2026-01-30"),
])
def test_each_value_lands_on_the_session_its_filing_became_public(sym, key, period_end, forms, known_from):
    p = at(sym, key, period_end, last=False)
    f = _filing_of(sym, period_end, forms)
    assert p["publicAt"] == int(f.public_at.timestamp())
    assert p["knownFrom"] == known_from == pf.known_from(f.public_at.timestamp())
    assert p["knownFrom"] > p["periodEnd"]          # never the period end


def test_every_served_point_is_placed_on_a_filing_public_instant():
    for sym in D.ISSUERS:
        public = {int(f.public_at.timestamp()) for f in D.filings(sym).values()}
        for key, block in D.served(sym).items():
            for p in block["points"]:
                assert p["publicAt"] in public, (sym, key, p)
                assert p["knownFrom"] == pf.known_from(p["publicAt"])


# ── 3. FY is never a quarter ─────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("sym", D.ISSUERS)
@pytest.mark.parametrize("field", ["TOTAL_REVENUE", "EARNINGS_PER_SHARE_DILUTED", "NET_INCOME"])
def test_fy_steps_only_on_10ks_at_fiscal_year_ends(sym, field):
    fy = D.served(sym)[f"{field}:FY"]
    assert fy["state"] == "ok" and len(fy["points"]) >= 5
    tenk = {int(f.public_at.timestamp()): f for f in D.filings(sym).values() if f.form.startswith("10-K")}
    for p in fy["points"]:
        assert p["method"] == "fiscal_year", p
        assert p["publicAt"] in tenk, ("an FY value stepped on a filing that is not a 10-K", p)
        assert tenk[p["publicAt"]].report_date == date.fromisoformat(p["periodEnd"])
    ends = [date.fromisoformat(p["periodEnd"]) for p in fy["points"]]
    assert all(357 <= (b - a).days <= 371 for a, b in zip(ends, ends[1:])), ends
    # the quarterly read of the same field at the same period end is the fourth quarter, never the year
    q = {p["periodEnd"]: p["v"] for p in D.served(sym)[f"{field}:FQ"]["points"]}
    for p in fy["points"]:
        if p["periodEnd"] in q:
            assert q[p["periodEnd"]] < p["v"] or q[p["periodEnd"]] <= 0, (p, q[p["periodEnd"]])


def test_fy_is_in_force_until_its_next_10k_and_goes_stale_a_year_after_the_quarterly_cap():
    p = at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FY", "2025-01-26")
    assert p["staleFrom"] == "2026-08-15"       # 2025-01-26 + 200 + 365 + 1 days
    q = at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-01-26")
    assert q["staleFrom"] == "2025-08-15"       # the quarterly cap


def _pt(t, pe, v, method):
    return {"publicAt": t, "knownFrom": f"2030-01-{t:02d}", "v": v, "periodEnd": pe, "method": method,
            "staleFrom": "2031-01-01"}


def test_a_newer_year_without_its_reported_annual_figure_is_unknown_never_the_older_year():
    pts = [_pt(1, "2024-12-31", 100.0, "fiscal_year"), _pt(2, "2025-03-31", 104.0, "ytd_roll"),
           _pt(3, "2025-12-31", 120.0, "sum_of_4"),      # the 10-K's annual fact was not usable
           _pt(4, "2026-03-31", 125.0, "ytd_roll"),
           _pt(5, "2026-12-31", 130.0, "fiscal_year")]
    fy = pf.fiscal_year_points(pts)
    assert [(p["publicAt"], p["v"], p["periodEnd"], p["method"]) for p in fy] == [
        (1, 100.0, "2024-12-31", "fiscal_year"), (3, None, "2025-12-31", "gap"), (5, 130.0, "2026-12-31", "fiscal_year")]
    # a gap in the trailing series itself at a newer year end is the same unknown
    gap = pf.fiscal_year_points([_pt(1, "2024-12-31", 100.0, "fiscal_year"), _pt(2, "2025-12-31", None, "gap")])
    assert gap[-1]["v"] is None and gap[-1]["periodEnd"] == "2025-12-31"
    # nothing before the first reported year
    assert pf.fiscal_year_points([_pt(1, "2025-03-31", 50.0, "ytd_roll")]) == []


# ── 4. a restatement never rewrites what was shown ──────────────────────────────────────────────────────────────────

def test_an_amended_10k_is_one_more_point_from_its_own_filing_only():
    pts = [_pt(1, "2024-12-31", 100.0, "fiscal_year"), _pt(2, "2025-03-31", 104.0, "ytd_roll"),
           _pt(3, "2024-12-31", 97.0, "fiscal_year")]       # the 10-K/A, published later, restates the year
    fy = pf.fiscal_year_points(pts)
    assert [(p["publicAt"], p["v"]) for p in fy] == [(1, 100.0), (3, 97.0)]
    assert fy[0]["knownFrom"] < fy[1]["knownFrom"]          # the bars between read 100 and keep it


def test_on_real_filings_a_served_point_never_changes_when_later_filings_arrive():
    """Serve the fixture as of an earlier day (only the filings public by then) and compare: every point already served
    is served again, identical; later filings only ADD points."""
    from api.services.fundamentals_pit import facts as F, knowledge as K, splits as SP
    from api.services.fundamentals_pit.catalog import PERCENT_SERIES
    from api.services.fundamentals_pit.series import GAP, build_series
    cut = date(2025, 6, 1)
    for sym in D.ISSUERS:
        d = D.fixture(sym)
        early = {a: f for a, f in D.filings(sym).items() if f.public_at.astimezone(ET).date() < cut}
        facts = [f for f in F.parse_companyfacts(d["companyfacts"]) if f.accn in early]
        kb = K.build(facts, early)
        metrics = {}
        for m, pts in build_series(kb, list(D.SERIES), SP.Ledger(D.SPLITS[sym])).items():
            metrics[m] = [[int(p.t_eff.timestamp()), None if p.method == GAP else (p.v * 100 if m in PERCENT_SERIES else p.v),
                           p.period_end.isoformat(), p.method] for p in pts]
        then = pf.build_fields({**D.store(sym), "metrics": metrics})
        now = D.served(sym)
        for key, block in then.items():
            if block.get("series") not in D.SERIES or block["state"] != "ok":
                continue
            later = [p for p in now[key]["points"] if p["knownFrom"] < cut.isoformat()]
            assert block["points"] == later, (sym, key)


# ── 5. refusals by name ─────────────────────────────────────────────────────────────────────────────────────────────

def _fin():
    return cat.families()["financial"]


def test_what_is_still_not_held_is_refused_by_name():
    fin = _fin()
    for fid in ("GROSS_MARGIN", "OPERATING_MARGIN"):
        spec = fin["fields"][fid]
        assert set(spec["periods"]) == {"TTM"}
        assert "trailing twelve months only" in spec["periodsWhy"]["FQ"]
    assert "total debt" in fin["fieldsRefused"]["DEBT_TO_EQUITY"]["why"]
    assert "TOTAL_DEBT" in fin["fieldsRefused"]
    # FY is served only where a 10-K reports the whole year's figure; the reason names them
    served_fy = {fid for fid, s in fin["fields"].items() if isinstance(s, dict) and "FY" in (s.get("periods") or {})}
    assert served_fy == {"TOTAL_REVENUE", "EARNINGS_PER_SHARE_DILUTED", "NET_INCOME", "FREE_CASH_FLOW"}
    assert "revenue, diluted EPS, net income, free cash flow" in fin["periods"]["FY"]["why"]
    assert fin["periods"]["FH"]["why"] and fin["periods"]["FY"]["select"] == "fiscal_year"
    # an FY read is always a trailing series' fiscal-year points: the same stored series as TTM
    for fid in served_fy:
        assert fin["fields"][fid]["periods"]["FY"] == fin["fields"][fid]["periods"]["TTM"]
    # the ids once refused for want of a matched definition are now served, and never both
    for fid in ("NET_INCOME", "TOTAL_ASSETS", "TOTAL_LIABILITIES", "GROSS_MARGIN"):
        assert fid in fin["fields"] and fid not in fin["fieldsRefused"]


def test_every_new_field_reads_a_stored_series_of_the_store_catalogue():
    from api.services.fundamentals_pit.catalog import stored_series_ids
    for key, spec in pf.field_map().items():
        if spec.get("store") is None:
            assert spec["series"] in stored_series_ids(), key


# ── 6. the licence ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_sec_register_row_clears_every_new_field():
    from api.services import provider_licensing_class as plc
    fin = _fin()
    assert fin["vendor"] == "sec_edgar" and fin["licence"]["registerRow"] == "T-83" and fin["licence"]["class"] == "A"
    assert cat.family_refusal("financial") is None
    row = plc.entry_for("sec_edgar", "fundamentals")
    assert (row.licensing_class, row.register_row) == ("A", "T-83")
    for fid in ("NET_INCOME", "TOTAL_ASSETS", "TOTAL_LIABILITIES", "GROSS_MARGIN", "OPERATING_MARGIN", "NET_MARGIN",
                "RETURN_ON_EQUITY"):
        assert "licence" not in fin["fields"][fid] and "store" not in fin["fields"][fid], fid


# ── the JS half's input ─────────────────────────────────────────────────────────────────────────────────────────────

def served_doc() -> dict:
    return {"_": "tests/test_fundamentals_depth.py (FUNDAMENTALS_DEPTH_WRITE=1): the financial door's served points for "
                 "the real-filings fixture, read by app/src/components/chart/engine/fundamentalsDepth.test.js",
            "fields": {sym: {k: D.served(sym)[k] for k in JS_FIELDS} for sym in D.ISSUERS}}


def test_the_js_half_reads_what_the_door_serves_today():
    doc = served_doc()
    if os.environ.get("FUNDAMENTALS_DEPTH_WRITE") == "1":
        SERVED_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SERVED_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
        os.replace(tmp, SERVED_FILE)
    assert json.loads(SERVED_FILE.read_text(encoding="utf-8")) == doc


# ── 7. the assistant's words: the measures a member names, derived from the vocabulary ─────────────────────────────

def test_every_recipe_reads_only_what_the_vocabulary_serves_on_a_daily_chart():
    from api.services import definition_conversation as dc
    from api.services import formula_data_recipes as fr
    reads = dc.formula_data_reads()
    for r in fr.RECIPES:
        ts = fr.tickers_of(r)
        assert ts, r["id"]
        for t in ts:
            assert t in reads and "D" in reads[t]["charts"], (r["id"], t)


@pytest.mark.parametrize("ask,want", [
    ("mark when a stock passes CANSLIM C and A", {"CANSLIM C (current quarterly earnings)",
                                                  "CANSLIM A (annual earnings increases)"}),
    ("highlight EPS accelerating three quarters in a row", {"EPS growth accelerating three quarters in a row"}),
    ("show gross margin expansion", {"gross margin expansion"}),
    ("plot ROE", {"return on equity"}),
    ("an ema of volume accelerating higher", set()),
    ("rsi below 30", set()),
])
def test_a_measure_the_member_names_reaches_the_turn_as_its_recipe(ask, want):
    from api.services import definition_conversation as dc
    got = dc._served_data_turn_notes({"tf": "D"}, ask).get("data_recipes") or []
    assert {r["name"] for r in got} == want
    for r in got:
        assert r["formula"].startswith(("(", "sym(")) and r["means"]


def test_a_recipe_whose_read_is_not_served_is_not_handed_to_the_turn():
    from api.services import formula_data_recipes as fr
    reads = {"EV-FED-Q0": {"charts": ["D"]}}           # QB4 missing
    assert fr.recipes_for("canslim c", reads, "D") == []
    every = {t: {"charts": ["D"]} for r in fr.RECIPES for t in fr.tickers_of(r)}
    assert fr.recipes_for("canslim c", every, "W") == []
    assert [r["name"] for r in fr.recipes_for("roe", every, "D")] == ["return on equity"]


def test_the_acceleration_recipe_reads_eight_quarters_back_and_guards_every_base():
    from api.services import formula_data_recipes as fr
    r = next(x for x in fr.RECIPES if x["id"] == "eps_acceleration_3q")
    assert fr.tickers_of(r) == ["EV-FED-Q0", "EV-FED-QB4", "EV-FED-QB1", "EV-FED-QB5", "EV-FED-QB2", "EV-FED-QB6",
                                "EV-FED-QB3", "EV-FED-QB7"]
    for k in (4, 5, 6, 7):
        assert f'sym("EV-FED-QB{k}", close) > 0' in r["formula"]


def test_debt_to_equity_is_refused_by_name_when_asked():
    from api.services import definition_conversation as dc
    said = dc.data_refused_notes("plot debt to equity")
    assert [s["what"] for s in said] == ["DEBT_TO_EQUITY"] and "total debt" in said[0]["why"]
    assert dc.data_refused_notes("plot the 50 day average") == []


def test_the_door_instructions_say_how_to_read_the_new_offsets_and_recipes():
    from api.services import definition_conversation as dc
    rule = dc.DAY_LENGTH_CHOICE_RULE
    assert "`B1` to `B8`" in rule and "`YB1` to `YB3`" in rule and "data_recipes" in rule


def test_the_canslim_recipes_say_25_percent_and_three_years():
    from api.services import formula_data_recipes as fr
    by = {r["id"]: r for r in fr.RECIPES}
    assert by["canslim_c"]["formula"] == ('(sym("EV-FED-Q0", close) / sym("EV-FED-QB4", close) - 1) >= 0.25 && '
                                         'sym("EV-FED-QB4", close) > 0')
    assert fr.tickers_of(by["canslim_a"]) == ["EV-FED-Y0", "EV-FED-YB1", "EV-FED-YB2", "EV-FED-YB3"]
    assert by["canslim_a"]["formula"].count(">= 0.25") == 3


# ⭐⭐ (2026-12-02 final sweep, T208, lane L1) a steady payer's dividend yield draws: four times the latest dividend, never
# four dividends found by a change in the amount (which equal dividends never make)

def test_dividend_yield_is_the_latest_dividend_at_a_quarterly_rate_never_a_change_detector():
    from api.services import definition_conversation as conv_mod
    from api.services import formula_data_recipes as recipes
    reads = conv_mod.formula_data_reads()
    (got,) = [r for r in recipes.recipes_for("dividend yield using the last 4 dividends", reads, "D")
              if r["name"] == "dividend yield"]
    assert '100 * 4 * sym("EV-DG-00", close) / close' in got["formula"]
    assert "valuewhen" not in got["formula"] and "!=" not in got["formula"]
    assert "quarterly" in got["means"] and "equal dividends" in got["means"]


# ⭐⭐ (2026-12-02 sweep, T205, lane L1) "minervini code 33" was asked about ("no rule"): it is a recipe now, all three legs

def test_minervini_code_33_is_handed_with_all_three_legs():
    from api.services import definition_conversation as conv_mod
    from api.services import formula_data_recipes as recipes
    reads = conv_mod.formula_data_reads()
    (got,) = [r for r in recipes.recipes_for("minervini code 33", reads, "D") if r["name"] == "Minervini Code 33"]
    f = got["formula"]
    # EPS growth, revenue growth and the quarterly net margin, each higher three quarters in a row
    assert f.count(' > ') >= 9
    assert 'sym("EV-FED-Q0", close)' in f and 'sym("EV-FRV-QB7", close)' in f
    assert '(sym("EV-FNI-QB3", close) / sym("EV-FRV-QB3", close))' in f
    assert "net margin" in got["means"] and "revenue growth" in got["means"]
    # every read it names is served on a daily chart, and a word that only holds the number is not the name
    assert recipes.recipes_for("code 33", reads, "D") and not recipes.recipes_for("a 33 bar average", reads, "D")
