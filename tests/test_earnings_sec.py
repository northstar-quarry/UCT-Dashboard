"""The second source: sales as filed with the SEC confirm a quarter, and never change one."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_sec as es
from api.services import fundamentals_snapshot_store as store

TODAY = date(2026, 12, 10)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def f(cik, start, end, val):
    return {"cik": cik, "start": start, "end": end, "val": val}


YEAR = [f(1, "2025-01-01", "2025-03-31", 10), f(1, "2025-04-01", "2025-06-30", 20),
        f(1, "2025-07-01", "2025-09-30", 30), f(1, "2025-01-01", "2025-12-31", 100)]


def test_the_fourth_quarter_is_the_year_less_the_other_three():
    assert es.quarters_of(YEAR)[1]["2025-12-31"] == 40


def test_no_fourth_quarter_from_a_year_with_a_quarter_missing():
    assert "2025-12-31" not in es.quarters_of(YEAR[1:])[1]


def test_a_filed_fourth_quarter_is_not_replaced():
    assert es.quarters_of([*YEAR, f(1, "2025-10-01", "2025-12-31", 41)])[1]["2025-12-31"] == 41


def test_the_periods_asked_for_are_finished_ones():
    q, y = es._periods(TODAY, 5)
    assert q == ["CY2026Q3", "CY2026Q2", "CY2026Q1", "CY2025Q4", "CY2025Q3"] and y == ["CY2026", "CY2025"]


def market(tag, period, n=1200):
    if tag != es.TAGS[0] or period != "CY2026Q3":
        return []
    return [f(i, "2026-07-01", "2026-09-30", 1000.0 + i) for i in range(1, n + 1)]


def test_a_read_is_kept_and_not_repeated_the_same_day():
    assert es.refresh(TODAY, market, {"AAA": 5})["kept"]
    assert store.get(es._KIND, "AAA")[0] == {"2026-09-30": [1005.0]}
    assert es.refresh(TODAY, market, {"AAA": 5}) == {"skipped": True}


def test_last_nights_late_read_does_not_skip_tonights():
    """Friday's read ran at 22:30 ET; Saturday's pass at 18:00 is 19.5 hours on, and a new day."""
    store.put(es._DONE, "*", {"whole": TODAY.isoformat(), "day": "2026-12-09", "eps": True}, 9e6)
    assert es.refresh(TODAY, market, {"AAA": 5}).get("kept")


def test_a_store_read_before_the_eps_were_kept_reads_the_whole_three_years():
    store.put(es._DONE, "*", {"whole": TODAY.isoformat()}, 9e6)
    asked = []
    r = es.refresh(TODAY, lambda t, p, *a: asked.append(p) or market(t, p), {"AAA": 5})
    assert r["whole"] and len(set(asked)) > 10
    assert store.get(es._DONE, "*")[0] == {"whole": TODAY.isoformat(), "day": TODAY.isoformat(), "eps": True, "q4": True}


def test_a_read_before_the_fourth_quarters_were_kept_reads_once_more_that_day():
    """#5279 went live after Tuesday's 18:00 read: GENC's fourth quarter would have waited a day."""
    store.put(es._DONE, "*", {"whole": TODAY.isoformat(), "day": TODAY.isoformat(), "eps": True}, 9e6)
    asked = []
    r = es.refresh(TODAY, lambda t, p, *a: asked.append(p) or market(t, p), {"AAA": 5})
    assert r.get("kept") and not r["whole"] and len(set(asked)) < 10
    assert es.refresh(TODAY, market, {"AAA": 5}) == {"skipped": True}


def test_an_answer_from_hardly_anyone_changes_nothing():
    assert not es.refresh(TODAY, lambda t, p: market(t, p, 50), {"AAA": 5})["kept"]
    assert store.get(es._KIND, "AAA") is None and store.get(es._DONE, "*") is None


def test_the_nightly_read_is_short_and_keeps_the_older_quarters():
    store.put(es._KIND, "AAA", {"2024-09-30": [7.0]}, 9e6)
    store.put(es._DONE, "*", {"whole": TODAY.isoformat(), "day": "2026-12-09", "eps": True}, 9e6, now=0)
    asked = []
    es.refresh(TODAY, lambda t, p: asked.append(p) or market(t, p), {"AAA": 5})
    assert len(set(asked)) < 10
    assert store.get(es._KIND, "AAA")[0] == {"2024-09-30": [7.0], "2026-09-30": [1005.0]}


@pytest.mark.parametrize("rev,end,ok", [(100.0, "2026-09-30", True), (100.9, "2026-09-26", True),
                                        (102.0, "2026-09-30", False), (100.0, "2026-06-30", False)])
def test_a_quarter_is_marked_only_where_the_two_agree(rev, end, ok):
    store.put(es._KIND, "AAA", {"2026-09-30": [55.0, 100.0]}, 9e6)
    q = {"revenue_actual": rev, "period_end": end}
    es.mark("AAA", [q])
    assert (q.get("sales_checked") == "sec") is ok and q["revenue_actual"] == rev


def _pair(a_end="2025-03-31", b_end="2024-12-31", rev=81058e6):
    return [{"revenue_actual": rev, "period_end": a_end}, {"revenue_actual": rev, "period_end": b_end}]


def test_the_copy_of_a_neighbours_sales_takes_the_figure_filed():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6, 2e6], "2024-12-31": [81058e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 83130e6 and qs[0]["revenue_source"] == "sec"
    assert qs[1]["revenue_actual"] == 81058e6 and "revenue_source" not in qs[1]


def test_of_two_filed_revenue_lines_the_nearer_is_taken():
    store.put(es._KIND, "XOM", {"2025-03-31": [99000e6, 83130e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 83130e6


def test_the_copy_is_found_when_the_other_quarter_has_no_filing():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert [q["revenue_actual"] for q in qs] == [83130e6, 81058e6]


@pytest.mark.parametrize("held", [
    {"2025-03-31": [83130e6], "2024-12-31": [79000e6]},     # both disagree: which is the copy is unknown
    {"2025-03-31": [81058e6], "2024-12-31": [81058e6]},     # both agree: two real quarters
    {"2025-03-31": [300000e6]},                              # nothing filed near the repeat's size
    {"2025-06-30": [83130e6]},                               # a filing for another quarter
])
def test_no_repair_unless_the_filing_names_the_copy(held):
    store.put(es._KIND, "XOM", held, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert [q["revenue_actual"] for q in qs] == [81058e6, 81058e6]


def test_sales_that_differ_are_never_touched():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6]}, 9e6)
    qs = [{"revenue_actual": 81058e6, "period_end": "2025-03-31"},
          {"revenue_actual": 81059e6, "period_end": "2024-12-31"}]
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 81058e6


def test_a_quarter_with_no_figure_or_no_date_is_passed_over():
    store.put(es._KIND, "AAA", {"2026-09-30": [100.0]}, 9e6)
    qs = [{"revenue_actual": None, "period_end": "2026-09-30"}, {"revenue_actual": 100.0, "period_end": None}]
    es.mark("AAA", qs)
    assert not any("sales_checked" in q for q in qs)


def test_converted_estimates_convert_every_money_figure():
    from api.services import earnings_intel as ei
    e = {"revenue_estimate": 3000.0, "revenue_low": 2900.0, "ebitda_estimate": 900.0, "net_income_estimate": 300.0,
         "eps_estimate": None}
    assert ei._rescale_estimates([e], {"rev": 30.0, "eps": 30.0}, {(2026, 3): {"revenue_actual": 95.0}})
    assert (e["revenue_estimate"], e["ebitda_estimate"], e["net_income_estimate"]) == (100.0, 30.0, 10.0)


def test_a_short_stub_period_is_not_a_quarter():
    assert es.quarters_of([f(1, "2026-07-01", "2026-08-15", 9)]) == {}


# ── a quarter tenfold off both neighbours: a unit slip in the feed ──────────
def _three(mid, lo=1.26e6, hi=1.29e6):
    return [{"revenue_actual": lo, "period_end": "2026-09-30"},
            {"revenue_actual": mid, "period_end": "2026-06-30"},
            {"revenue_actual": hi, "period_end": "2026-03-31"}]


def test_a_slip_takes_the_figure_filed_when_it_sits_with_the_neighbours():
    store.put(es._KIND, "MTRI", {"2026-06-30": [1.31e6, 1.1e6]}, 9e6)
    qs = _three(2.0578e9)
    es.slips("MTRI", qs)
    assert qs[1]["revenue_actual"] == 1.31e6 and qs[1]["revenue_source"] == "sec"
    assert [q["revenue_actual"] for q in (qs[0], qs[2])] == [1.26e6, 1.29e6]


def test_a_slip_downward_takes_the_figure_filed_too():
    store.put(es._KIND, "VICR", {"2026-06-30": [90e6]}, 9e6)
    qs = _three(85854, 93e6, 84e6)
    es.slips("VICR", qs)
    assert qs[1]["revenue_actual"] == 90e6


def test_a_filing_that_agrees_with_the_feed_keeps_the_feeds_figure():
    # BBIO's milestone quarter: the filing says the jump was real.
    store.put(es._KIND, "BBIO", {"2026-06-30": [211e6]}, 9e6)
    qs = _three(211e6, 2.1e6, 1.7e6)
    es.slips("BBIO", qs)
    assert qs[1]["revenue_actual"] == 211e6 and "revenue_source" not in qs[1]


def test_an_unfiled_jump_of_a_hundredfold_to_a_billion_is_blanked():
    qs = _three(81.965e9, 101e6, 94e6)
    es.slips("HASI", qs)
    assert qs[1]["revenue_actual"] is None and qs[1]["revenue_note"] == "feed_unit_slip"


@pytest.mark.parametrize("mid, lo, hi", [
    (211e6, 2.1e6, 1.7e6),          # a milestone quarter: under a billion
    (0.9e9, 8e6, 9e6),              # under a hundredfold
    (55e9, 27e6, 2e6),              # the neighbours disagree with each other
    (1.1e9, 1.27e12, 1.2e12),       # a drop: the neighbours may be the slip
    (55e9, 0, 2e6),                 # a neighbour with no sales
])
def test_no_blank_unless_the_jump_is_unreadable(mid, lo, hi):
    qs = _three(mid, lo, hi)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == mid


# ── sales repeated to the dollar, with no filing to settle it ──────────────
def _rep(r1=6863e6, r2=6863e6, e1=1.9, e2=2.63):
    return [{"label": "FY2026 Q3", "fiscal_year": 2026, "fiscal_quarter": 3, "revenue_actual": r1, "eps_actual": e1, "period_end": "2026-09-30"},
            {"label": "FY2026 Q2", "fiscal_year": 2026, "fiscal_quarter": 2, "revenue_actual": r2, "eps_actual": e2, "period_end": "2026-06-30"}]


def test_an_unsettled_repeat_blanks_the_later_quarter():
    """USB, GEV, BHP and ~90 more (2026-12-11) were left out of the pack whole for one repeated quarter."""
    qs = _rep()
    es.repeats("NOFILE", qs)
    assert qs[0]["revenue_actual"] is None and qs[0]["revenue_note"] == "feed_repeat"
    assert qs[1]["revenue_actual"] == 6863e6 and "revenue_note" not in qs[1]


def test_a_filing_that_agrees_with_the_later_quarter_blanks_the_earlier():
    store.put(es._KIND, "AGREE", {"2026-09-30": [6863e6]}, 9e6)
    qs = _rep()
    es.repeats("AGREE", qs)
    assert qs[0]["revenue_actual"] == 6863e6 and qs[1]["revenue_actual"] is None
    assert qs[1]["revenue_note"] == "feed_repeat"


@pytest.mark.parametrize("pair", [
    _rep(199e6, 199e6, 2.42, 1.01),     # AGO: rounded to millions, different EPS: two real quarters
    _rep(6863e6, 6864e6),               # not the same figure
    _rep(0.5e6, 0.5e6, 0.1, 0.1),       # too small to judge
])
def test_no_blank_where_the_quarters_are_real(pair):
    before = [q["revenue_actual"] for q in pair]
    es.repeats("X", pair)
    assert [q["revenue_actual"] for q in pair] == before


def test_a_record_with_a_blanked_repeat_passes_the_packs_check():
    from api.services import earnings_pack as ep
    qs = _rep()
    assert ep.defects({"quarters": qs})
    es.repeats("NOFILE", qs)
    assert ep.defects({"quarters": qs}) == []


def test_a_filing_out_of_line_with_the_neighbours_changes_nothing():
    store.put(es._KIND, "X", {"2026-06-30": [40e6]}, 9e6)
    qs = _three(2.0578e9)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == 2.0578e9


def test_converted_figures_read_no_filing():
    store.put(es._KIND, "X", {"2026-06-30": [1.31e6]}, 9e6)
    qs = _three(50e6)
    es.slips("X", qs, filed=False)
    assert qs[1]["revenue_actual"] == 50e6


def test_a_jump_under_tenfold_of_the_larger_neighbour_is_not_a_slip():
    store.put(es._KIND, "X", {"2026-06-30": [1.5e6]}, 9e6)
    qs = _three(15e6, 1e6, 2.5e6)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == 15e6


def test_a_filing_with_one_line_agreeing_with_the_feed_changes_nothing():
    store.put(es._KIND, "X", {"2026-06-30": [1.31e6, 2.0578e9]}, 9e6)
    qs = _three(2.0578e9)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == 2.0578e9


def test_negative_sales_are_left_to_others():
    store.put(es._KIND, "X", {"2026-06-30": [1.31e6]}, 9e6)
    qs = _three(-50e3)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == -50e3


def test_a_negative_filed_line_is_not_read():
    store.put(es._KIND, "X", {"2026-06-30": [-4e6, 1.31e6]}, 9e6)
    qs = _three(2.0578e9)
    es.slips("X", qs)
    assert qs[1]["revenue_actual"] == 1.31e6


# ── GAAP diluted EPS against the filing ─────────────────────────────────────
def _eq(**kw):
    q = {"period_end": "2026-06-30", "reported": True, "eps_gaap": 1.20, "eps_actual": 1.21,
         "eps_basis": "consensus_comparable"}
    q.update(kw)
    return q


@pytest.mark.parametrize("filed, shown_after, checked, source", [
    ([1.20], 1.20, "sec", None),          # equal to the cent: checked
    ([1.21], 1.21, "sec", "sec"),         # BAC: a cent off: the filed figure, from the filing
    ([1.26], 1.20, None, None),           # six cents: another figure, left alone
    ([1.22], 1.22, "sec", "sec"),         # two cents: the filed figure
    ([1.21, 1.19], 1.20, None, None),     # two filed figures that disagree: nothing settled
    ([15500.0], 1.20, None, None),        # another share class (BRK-A's): never taken
])
def test_gaap_eps_against_the_filing(filed, shown_after, checked, source):
    store.put(es._EPS_KIND, "BAC", {"2026-06-30": filed}, 9e6)
    qs = [_eq()]
    es.mark_eps("BAC", qs)
    assert qs[0]["eps_gaap"] == shown_after
    assert qs[0].get("eps_filed_checked") == checked
    assert qs[0].get("eps_gaap_source") == source
    assert qs[0]["eps_actual"] == 1.21                     # the comparable EPS is never touched


def test_a_gaap_record_compares_its_eps_actual():
    store.put(es._EPS_KIND, "ABC", {"2026-06-30": [0.50]}, 9e6)
    qs = [_eq(eps_gaap=None, eps_actual=0.49, eps_basis="gaap_diluted")]
    es.mark_eps("ABC", qs)
    assert qs[0]["eps_actual"] == 0.50 and qs[0]["eps_source"] == "sec"


def test_a_consensus_eps_alone_is_never_compared_with_the_filing():
    store.put(es._EPS_KIND, "ABC", {"2026-06-30": [0.50]}, 9e6)
    qs = [_eq(eps_gaap=None, eps_actual=0.49)]
    es.mark_eps("ABC", qs)
    assert qs[0]["eps_actual"] == 0.49 and "eps_filed_checked" not in qs[0]


def _sky_gaap(filed, before=1.03):
    store.put(es._EPS_KIND, "SKY", {"2026-09-26": filed}, 9e6)
    return [_eq(period_end="2026-09-26", eps_gaap=None, eps_actual=0.95), _eq(period_end="2026-06-27", eps_gaap=before)]


@pytest.mark.parametrize("filed, before, gaap", [
    ([0.97], 1.03, 0.97),        # SKY: the release's GAAP figure, ahead of the vendor's statements
    ([0.97, 0.98], 1.03, None),  # two filed figures that disagree: nothing settled
    ([15500.0], 1.03, None),     # another share class
    ([0.97], None, None),        # no GAAP line for the company in the feed
    ([-0.60], 0.05, -0.60),      # a GAAP loss beside a small profit, 12x but within a dollar: the filing
    ([9.80], 0.40, None),        # 24x and $9 off: another basis, left alone
])
def test_the_newest_quarter_takes_its_gaap_eps_from_the_filing(filed, before, gaap):
    qs = _sky_gaap(filed, before)
    es.mark_eps("SKY", qs)
    assert qs[0]["eps_gaap"] == gaap and qs[0]["eps_actual"] == 0.95
    assert (qs[0].get("eps_gaap_source") == "sec") is (gaap is not None)


def test_only_the_newest_quarter_is_filled():
    store.put(es._EPS_KIND, "SKY", {"2026-06-27": [0.89]}, 9e6)
    qs = [_eq(period_end="2026-09-26", eps_gaap=None), _eq(period_end="2026-06-27", eps_gaap=None),
          _eq(period_end="2026-03-28", eps_gaap=0.53)]
    es.mark_eps("SKY", qs)
    assert qs[1]["eps_gaap"] is None


def test_the_eps_frames_keep_quarters_and_never_subtract_a_year():
    def frame(tag, period, url=es._URL):
        if url != es._EPS_URL or tag != "EarningsPerShareDiluted":
            return []
        return [{"cik": 1, "start": "2026-04-01", "end": "2026-06-30", "val": 1.21},
                {"cik": 1, "start": "2025-07-01", "end": "2026-06-30", "val": 4.80}]
    assert es._eps_frames(["CY2026Q2"], frame) == {1: {"2026-06-30": [1.21]}}


def test_a_sub_dime_eps_a_fraction_of_a_cent_off_takes_the_filed_figure():
    store.put(es._EPS_KIND, "NHTC", {"2026-06-30": [-0.05]}, 9e6)
    qs = [_eq(eps_gaap=-0.0448)]
    es.mark_eps("NHTC", qs)
    assert qs[0]["eps_gaap"] == -0.05


def test_a_split_since_is_left_alone():
    store.put(es._EPS_KIND, "JSPR", {"2026-06-30": [-0.10]}, 9e6)
    qs = [_eq(eps_gaap=-3.0)]
    es.mark_eps("JSPR", qs)
    assert qs[0]["eps_gaap"] == -3.0 and "eps_filed_checked" not in qs[0]
# ── the hand-checked set, 2026-12-11 ─────────────────────────────────────────
def _intu(q4=4354e6):
    qs = [{"label": "FY2027 Q1", "fiscal_year": 2027, "fiscal_quarter": 1, "revenue_actual": 4354e6, "eps_actual": 2.91, "period_end": "2026-10-31"},
          {"label": "FY2026 Q4", "fiscal_year": 2026, "fiscal_quarter": 4, "revenue_actual": q4, "eps_actual": 4.03, "period_end": "2026-07-31"},
          {"label": "FY2026 Q3", "fiscal_year": 2026, "fiscal_quarter": 3, "revenue_actual": 8558e6, "eps_actual": 12.8, "period_end": "2026-04-30"},
          {"label": "FY2026 Q2", "fiscal_year": 2026, "fiscal_quarter": 2, "revenue_actual": 4650e6, "eps_actual": 3.7, "period_end": "2026-01-31"},
          {"label": "FY2026 Q1", "fiscal_year": 2026, "fiscal_quarter": 1, "revenue_actual": 3886e6, "eps_actual": 3.3, "period_end": "2025-10-31"}]
    return qs, [{"fiscal_year": 2026, "revenue": 21448e6}]


def test_two_real_quarters_with_the_same_sales_are_both_kept():
    """INTU: Q4 FY2026 ($21,448M less nine months) and Q1 FY2027 (filed) are both $4,354M."""
    store.put(es._KIND, "INTU", {"2026-10-31": [4354e6]}, 9e6)
    qs, annual = _intu()
    es.repeats("INTU", qs, annual=annual)
    assert qs[1]["revenue_actual"] == 4354e6 and "revenue_note" not in qs[1]


def test_a_copy_the_year_does_not_confirm_is_still_blanked():
    store.put(es._KIND, "INTU", {"2026-10-31": [4354e6]}, 9e6)
    qs, annual = _intu()
    annual[0]["revenue"] = 22500e6            # the year says Q4 was another figure: the repeat is a copy
    es.repeats("INTU", qs, annual=annual)
    assert qs[1]["revenue_actual"] is None and qs[1]["revenue_note"] == "feed_repeat"


def test_without_the_year_the_repeat_is_a_copy():
    store.put(es._KIND, "INTU", {"2026-10-31": [4354e6]}, 9e6)
    qs, _ = _intu()
    es.repeats("INTU", qs)
    assert qs[1]["revenue_note"] == "feed_repeat"


@pytest.mark.parametrize("shown, filed, taken", [
    (18500e6, 18517e6, 18517e6),     # CSCO: the feed's $18.5B is the filed $18,517M rounded
    (30000e6, 29958e6, 29958e6),     # BAC
    (12874180e3, 12874176e3, 12874176e3),   # NFLX, to ten thousand
    (18510e6, 18517e6, 18510e6),     # not a rounding of it (18,517 rounds to 18,520): kept, still checked
    (18517e6, 18517e6, 18517e6),
])
def test_a_figure_printed_rounded_takes_the_filed_figure(shown, filed, taken):
    store.put(es._KIND, "CSCO", {"2026-10-24": [filed]}, 9e6)
    qs = [{"revenue_actual": shown, "period_end": "2026-10-24"}]
    es.mark("CSCO", qs)
    assert qs[0]["revenue_actual"] == taken and qs[0]["sales_checked"] == "sec"


def test_two_filed_figures_that_both_round_to_it_leave_the_shown_one():
    store.put(es._KIND, "CSCO", {"2026-10-24": [18517e6, 18482e6]}, 9e6)
    qs = [{"revenue_actual": 18500e6, "period_end": "2026-10-24"}]
    es.mark("CSCO", qs)
    assert qs[0]["revenue_actual"] == 18500e6


def _fdx(q4=25000e6):
    return [{"fiscal_year": 2026, "fiscal_quarter": 4, "revenue_actual": q4},
            {"fiscal_year": 2026, "fiscal_quarter": 3, "revenue_actual": 22175e6},
            {"fiscal_year": 2026, "fiscal_quarter": 2, "revenue_actual": 22235e6},
            {"fiscal_year": 2026, "fiscal_quarter": 1, "revenue_actual": 22244e6}]


@pytest.mark.parametrize("q4, year, taken", [
    (25000e6, 91661e6, 25007e6),     # FDX: the year less its three other quarters, which $25,000M rounds
    (25000e6, 92661e6, 25000e6),     # the year says another figure: not a rounding, left alone
    (25007e6, 91661e6, 25007e6),     # already whole
])
def test_a_fourth_quarter_printed_rounded_takes_its_years_figure(q4, year, taken):
    qs = _fdx(q4)
    es.rounded_from_year(qs, [{"fiscal_year": 2026, "revenue": year}])
    assert qs[0]["revenue_actual"] == taken


def test_a_year_missing_a_quarter_says_nothing():
    qs = _fdx()[:3]
    es.rounded_from_year(qs, [{"fiscal_year": 2026, "revenue": 91661e6}])
    assert qs[0]["revenue_actual"] == 25000e6


@pytest.mark.parametrize("filed, flag", [
    ([23192e6], 23192e6),            # PGR: revenues beside the feed's premiums: flagged with the filed figure
    ([22301e6], None),               # agrees: checked, no flag
    ([99e12], None),                 # far off (units): nothing to flag beside
])
def test_sales_no_filed_line_agrees_with_are_flagged_never_replaced(filed, flag):
    store.put(es._KIND, "PGR", {"2026-09-30": filed}, 9e6)
    qs = [{"revenue_actual": 22301e6, "period_end": "2026-09-30"}]
    es.mark("PGR", qs)
    assert qs[0]["revenue_actual"] == 22301e6
    assert qs[0].get("sales_filed") == flag


# ── a quarter the feed left without sales takes the filed figure (SKY FY2027 Q2, 2026-12-12) ──
def _sky(**over):
    blank = {"reported": True, "period_end": "2026-09-30", "revenue_actual": None, **over}
    return [blank, {"reported": True, "period_end": "2026-06-30", "revenue_actual": 710.2e6}]


def test_a_quarter_with_no_sales_takes_the_figure_filed():
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6]}, 9e6)
    qs = _sky()
    es.fill("SKY", qs)
    assert qs[0]["revenue_actual"] == 727.0e6 and qs[0]["revenue_source"] == "sec"
    assert "revenue_source" not in qs[1]


def test_no_fill_where_the_filed_revenue_lines_disagree():
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6, 690.0e6]}, 9e6)
    qs = _sky()
    es.fill("SKY", qs)
    assert qs[0]["revenue_actual"] is None


def test_no_fill_for_sales_blanked_on_purpose_an_estimate_or_a_unit_slip():
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6]}, 9e6)
    for over in ({"revenue_note": "feed_repeat"}, {"reported": False}):
        qs = _sky(**over)
        es.fill("SKY", qs)
        assert qs[0]["revenue_actual"] is None
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e9]}, 9e6)
    qs = _sky()
    es.fill("SKY", qs)
    assert qs[0]["revenue_actual"] is None


def test_no_fill_without_a_filing_for_that_quarter():
    store.put(es._KIND, "SKY", {"2026-03-31": [600e6]}, 9e6)
    qs = _sky()
    es.fill("SKY", qs)
    assert qs[0]["revenue_actual"] is None


def test_the_filed_sales_are_in_the_record_before_its_growth_is_worked_out(monkeypatch):
    """Wired into the build ahead of year-over-year, so the filled quarter carries its growth."""
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_intel as ei
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    q = [("2026-09-30", None, 0.95), ("2026-06-30", 710e6, 0.88), ("2026-03-31", 621e6, 0.68),
         ("2025-12-31", 656e6, 0.97), ("2025-09-30", 684e6, 0.95)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {"meta": {"source": "FMP"}, "income": {
        "quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in q],
        "annual": [{"period": "2025-12-31", "values": {"revenue": 2.6e9, "eps_diluted": 3.5}},
                   {"period": "2024-12-31", "values": {"revenue": 2.4e9, "eps_diluted": 3.0}}]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6]}, 9e6)
    out = ei._build("SKY")
    top = out["quarters"][0]
    assert top["period_end"].startswith("2026-09") and top["revenue_actual"] == 727.0e6
    assert top["rev_yoy_pct"] == pytest.approx((727.0 / 684 - 1) * 100, abs=0.1)


# ── the quarter the company filed and the feed has not carried yet (SKY, 2026-12-12) ──
def _cal():
    from api.services.fiscal_calendar import FiscalCalendar
    return FiscalCalendar(["2024-03-30", "2025-03-29", "2026-03-28"])


def _rec(top="2026-06-27"):
    return [{"fiscal_year": 2027, "fiscal_quarter": 1, "period_end": top, "revenue_actual": 710.2e6, "eps_actual": 0.88}]


def test_the_quarter_filed_after_the_newest_is_added_from_the_filing():
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6]}, 9e6)
    store.put(es._EPS_KIND, "SKY", {"2026-09-26": [0.97]}, 9e6)
    row = es.newest("SKY", _rec(), _cal(), today=TODAY)
    assert (row["fiscal_year"], row["fiscal_quarter"]) == (2027, 2)
    assert row["revenue_actual"] == 727.0e6 and row["eps_actual"] == 0.97 and row["eps_basis"] == "gaap"
    assert row["reported"] and row["source"] == "sec"


def test_no_quarter_is_added_past_a_gap_or_from_long_ago_or_twice():
    store.put(es._KIND, "SKY", {"2026-12-26": [727.0e6]}, 9e6)            # two quarters on: a gap
    assert es.newest("SKY", _rec(), _cal(), today=date(2027, 2, 1)) is None
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6]}, 9e6)
    assert es.newest("SKY", _rec(), _cal(), today=date(2027, 6, 1)) is None   # filed over 200 days ago
    already = [{**_rec()[0], "fiscal_quarter": 2}]                       # the record holds that quarter
    assert es.newest("SKY", already, _cal(), today=TODAY) is None


def test_figures_that_disagree_or_sit_five_times_off_are_left_out():
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e6, 690e6]}, 9e6)
    store.put(es._EPS_KIND, "SKY", {"2026-09-26": [0.97, 1.10]}, 9e6)
    assert es.newest("SKY", _rec(), _cal(), today=TODAY) is None
    store.put(es._KIND, "SKY", {"2026-09-26": [727.0e9]}, 9e6)
    store.put(es._EPS_KIND, "SKY", {}, 9e6)
    assert es.newest("SKY", _rec(), _cal(), today=TODAY) is None


def test_the_filed_quarter_heads_the_built_record(monkeypatch):
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_intel as ei
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    q = [("2026-06-30", 710e6, 0.88), ("2026-03-31", 621e6, 0.68), ("2025-12-31", 656e6, 0.97),
         ("2025-09-30", 684e6, 0.95), ("2025-06-30", 701e6, 1.19)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {"meta": {"source": "FMP"}, "income": {
        "quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in q],
        "annual": [{"period": "2026-03-31", "values": {"revenue": 2.6e9, "eps_diluted": 3.5}},
                   {"period": "2025-03-31", "values": {"revenue": 2.4e9, "eps_diluted": 3.0}}]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    from datetime import timedelta
    end = (date.today() - timedelta(days=60)).isoformat()
    monkeypatch.setattr(es, "_days", lambda a, b: (date.fromisoformat(b) - date.fromisoformat(a)).days)
    q[0] = ((date.fromisoformat(end) - timedelta(days=91)).isoformat(), 710e6, 0.88)
    store.put(es._KIND, "SKY", {end: [727.0e6]}, 9e6)
    store.put(es._EPS_KIND, "SKY", {end: [0.97]}, 9e6)
    out = ei._build("SKY")
    top = out["quarters"][0]
    assert top["period_end"] == end and top["revenue_actual"] == 727.0e6 and top["eps_actual"] == 0.97


# ── a fourth quarter, from the year less its three quarters ────────────────
def _genc(q4_gaap=-0.65, q4_actual=-0.65, q3=0.39):
    """GENC, 2026-12-15: the 10-K's year $1.20, its 10-Qs $0.23, $0.26, $0.39: about $0.32 for Q4."""
    store.put(es._Q4_KIND, "GENC", {"2026-09-30": 0.32}, 9e6)
    store.put(es._EPS_KIND, "GENC", {"2025-12-31": [0.23], "2026-03-31": [0.26], "2026-06-30": [0.39]}, 9e6)
    return [_eq(period_end="2026-09-30", eps_gaap=q4_gaap, eps_actual=q4_actual),
            _eq(period_end="2026-06-30", eps_gaap=q3), _eq(period_end="2026-03-31", eps_gaap=0.26),
            _eq(period_end="2025-12-31", eps_gaap=0.23)]


def test_the_fourth_quarters_frames_are_the_year_less_its_three_quarters():
    eps = {7: {"2025-12-31": [0.23], "2026-03-31": [0.26], "2026-06-30": [0.39]},
           8: {"2025-12-31": [0.1], "2026-03-31": [0.1]},                          # two quarters only
           9: {"2025-12-31": [0.1], "2026-03-31": [0.1], "2026-06-30": [0.1], "2026-09-30": [0.2]}}
    years = [{"cik": c, "start": "2025-10-01", "end": "2026-09-30", "val": 1.20} for c in (7, 8, 9)]
    got = es._eps_fourths(eps, ["CY2026"], frame=lambda tag, p, url=None: years if tag == es.EPS_TAGS[0] else [])
    assert got == {7: {"2026-09-30": 0.32}}       # 9 filed its fourth quarter itself


@pytest.mark.parametrize("gaap, actual, want_gaap, want_actual, checked", [
    (-0.65, -0.65, 0.32, 0.32, "sec-year"),    # GENC: the feed's wrong figure, for both: replaced
    (-0.65, 0.40, 0.32, 0.40, "sec-year"),     # an adjusted figure of its own stands
    (0.31, 0.40, 0.31, 0.40, "sec-year"),      # a cent off the approximation: checked, kept
    (0.27, 0.40, 0.27, 0.40, None),            # between: left alone, unmarked
])
def test_a_fourth_quarter_is_checked_against_the_year_less_its_quarters(gaap, actual, want_gaap, want_actual, checked):
    qs = _genc(gaap, actual)
    es.check_fourth("GENC", qs)
    assert (qs[0]["eps_gaap"], qs[0]["eps_actual"], qs[0].get("eps_filed_checked")) == (want_gaap, want_actual, checked)


def test_a_far_fourth_quarter_is_left_where_the_years_quarters_are_not_the_filed_ones():
    """A split or another share between them makes the year less the quarters meaningless."""
    qs = _genc(q3=3.90)
    es.check_fourth("GENC", qs)
    assert qs[0]["eps_gaap"] == -0.65 and "eps_filed_checked" not in qs[0]


def test_the_record_checks_its_fourth_quarters_when_it_marks_eps():
    qs = _genc()
    es.mark_eps("GENC", qs)
    assert qs[0]["eps_gaap"] == 0.32 and qs[0]["eps_gaap_source"] == "sec-year"


def test_a_fourth_quarter_with_no_figure_is_passed_over():
    qs = _genc()
    qs[0].update(eps_gaap=None, eps_actual=None, eps_basis="gaap")
    es.check_fourth("GENC", qs)
    assert qs[0]["eps_actual"] is None and "eps_filed_checked" not in qs[0]


@pytest.mark.parametrize("approx, three, replaced", [
    (0.32, (0.23, 0.26, 0.39), True),      # GENC: all one sign and its size; -0.65 is another figure
    (0.32, (0.50, -0.10, 0.50), False),    # quarters of both signs (DJT 2024): the subtraction means nothing
    (2.90, (0.23, 0.26, 0.39), False),     # not the size of its quarters: the shares moved
])
def test_a_fourth_quarter_is_replaced_only_where_per_share_figures_add_up(approx, three, replaced):
    store.put(es._Q4_KIND, "X", {"2026-09-30": approx}, 9e6)
    store.put(es._EPS_KIND, "X", {"2025-12-31": [three[0]], "2026-03-31": [three[1]], "2026-06-30": [three[2]]}, 9e6)
    qs = [_eq(period_end="2026-09-30", eps_gaap=-0.65, eps_actual=-0.65), _eq(period_end="2026-06-30", eps_gaap=three[2]),
          _eq(period_end="2026-03-31", eps_gaap=three[1]), _eq(period_end="2025-12-31", eps_gaap=three[0])]
    es.check_fourth("X", qs)
    assert (qs[0]["eps_gaap"] != -0.65) is replaced


def test_a_fourth_quarter_whose_check_field_is_held_empty_is_marked():
    """The pack's columns carry every key: `eps_filed_checked: None` stopped a `setdefault` (replay, 2026-12-15)."""
    qs = _genc(0.31, 0.40)
    qs[0]["eps_filed_checked"] = None
    es.check_fourth("GENC", qs)
    assert qs[0]["eps_filed_checked"] == "sec-year"



def test_a_corrected_fourth_quarter_takes_its_margin_from_the_corrected_eps():
    """GENC, 2026-12-15: -34.0% net margin from the feed's -$0.65; about +16.7% from $0.32."""
    qs = _genc()
    qs[0].update(shares_diluted=14.6e6, revenue_actual=28.03e6, net_margin_pct=-34.0, net_margin_delta_pp=-44.2)
    later = _eq(period_end="2027-09-30", eps_gaap=0.40, net_margin_pct=20.0, net_margin_delta_pp=54.0)
    qs.insert(0, later)
    es.check_fourth("GENC", qs)
    q4 = qs[1]
    assert q4["net_margin_pct"] == pytest.approx(16.67, abs=0.01)
    assert q4["net_margin_delta_pp"] == pytest.approx(-44.2 + 16.67 + 34.0, abs=0.01)
    assert later["net_margin_delta_pp"] == pytest.approx(20.0 - 16.67, abs=0.01)


def test_a_corrected_fourth_quarter_with_no_shares_shows_no_margin():
    qs = _genc()
    qs[0].update(revenue_actual=28.03e6, net_margin_pct=-34.0, net_margin_delta_pp=-44.2)
    es.check_fourth("GENC", qs)
    assert qs[0]["net_margin_pct"] is None and qs[0]["net_margin_delta_pp"] is None
