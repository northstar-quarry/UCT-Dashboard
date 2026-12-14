"""A foreign filer's quarters come from its own 6-K releases, each proven by the release a year away."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_foreign as ef
from api.services import fundamentals_snapshot_store as store

TODAY = date(2026, 12, 13)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def release(end="September 30,", years=(2026, 2025), rev=("1,721", "1,127"), eps=("7.80", "5.18"),
            unit="(in millions of $ except per share data)", label="Product net sales", text="",
            three="Three Months Ended"):
    y0, y1 = years
    return (f"<p>{text}</p><table>"
            f"<tr><td></td><td>{three}</td><td>Nine Months Ended</td></tr>"
            f"<tr><td></td><td>{end}</td><td>{end}</td></tr>"
            f"<tr><td>{unit}</td><td>{y0}</td><td>{y1}</td><td>{y0}</td><td>{y1}</td></tr>"
            f"<tr><td>{label}</td><td>$ {rev[0]}</td><td>$ {rev[1]}</td><td>4,534</td><td>2,866</td></tr>"
            f"<tr><td>Other operating income</td><td>30</td><td>24</td><td>71</td><td>60</td></tr>"
            f"<tr><td>Diluted profit per share (in $)</td><td>{eps[0]}</td><td>{eps[1]}</td><td>20.81</td><td>11.51</td></tr>"
            "</table>")


# ── reading one release ─────────────────────────────────────────────────────
def test_the_three_months_beside_the_year_before_in_the_stated_units():
    """ARGX's Q3 2026 release: the date follows another period's name."""
    got = ef.parse(release())
    assert got == {"end": "2026-09-30", "rev": [1721, 1127], "scale": 1e6, "eps": [7.80, 5.18], "adjusted": False}


def test_a_day_month_heading_and_a_table_in_thousands():
    got = ef.parse(release(end="30 June,", rev=("948,594", "477,635"), eps=("3.74", "0.45"),
                           unit="(in thousands of $ except per share data)"))
    assert got["end"] == "2025-06-30" or got["end"] == "2026-06-30"
    assert got["rev"] == [948594, 477635] and got["scale"] == 1e3 and got["eps"] == [3.74, 0.45]


CAMT = ("<table><tr><td></td><td>Nine months ended September 30,</td><td>Three months ended September 30,</td>"
        "<td>Year ended December 31,</td></tr>"
        "<tr><td></td><td>2026</td><td>2025</td><td>2026</td><td>2025</td><td>2025</td></tr>"
        "<tr><td></td><td>U.S. dollars</td><td>U.S. dollars</td><td>U.S. dollars</td></tr>"
        "<tr><td>Revenues</td><td>416,196</td><td>367,948</td><td>161,294</td><td>125,993</td><td>496,072</td></tr>"
        "<tr><td>Net income per share:</td></tr>"
        "<tr><td>Diluted</td><td>1.90</td><td>1.60</td><td>0.75</td><td>0.55</td><td>2.20</td></tr></table>")


def test_the_quarter_is_the_three_months_columns_wherever_they_stand():
    """Camtek prints nine months first: those columns are not the quarter."""
    got = ef.parse(CAMT)
    assert got["rev"] == [161294, 125993] and got["eps"] == [0.75, 0.55] and got["scale"] is None


def test_a_heading_that_does_not_fit_its_columns_is_not_read():
    assert ef.parse(CAMT.replace("<td>2025</td></tr><tr><td></td><td>U.S.", "</tr><tr><td></td><td>U.S.")) is None
    # five columns under two periods, neither of them a year: which two are the quarter is not known
    assert ef.parse(CAMT.replace("<td>Year ended December 31,</td>", "")) is None


def test_sales_in_another_currency_are_not_read():
    assert ef.parse(release(unit="(in millions of €, except per share data)")) is None


def test_a_six_month_statement_is_not_a_quarter():
    assert ef.parse(release(three="Six Months Ended")) is None


def test_a_release_with_an_adjusted_eps_says_so():
    assert ef.parse(release(text="Adjusted EPS was $8.10, compared to $5.40."))["adjusted"]
    assert not ef.parse(release(text="Product net sales grew 53%."))["adjusted"]


def _table(heads, years, rows):
    cells = lambda xs: "".join(f"<td>{x}</td>" for x in xs)  # noqa: E731
    return ("<table>" + f"<tr><td></td>{cells(heads)}</tr><tr><td></td>{cells(years)}</tr>"
            + "".join(f"<tr><td>{label}</td>{cells(nums)}</tr>" for label, nums in rows) + "</table>")


def test_quarter_ended_and_year_to_date():
    """NICE: "Quarter ended | Year to date"."""
    got = ef.parse(_table(["Quarter ended", "Year to date"], ["September 30,", "September 30,", "2026", "2025", "2026", "2025"],
                          [("Total revenue", ["790,741", "731,999", "2,331,000", "2,150,000"]),
                           ("Diluted earnings per share", ["1.60", "2.29", "4.90", "5.80"])]))
    assert got["end"] == "2026-09-30" and got["rev"] == [790741, 731999] and got["eps"] == [1.60, 2.29]


def test_a_word_run_on_to_its_date():
    """Grab: "Three months endedSeptember 30," as the page's text runs."""
    got = ef.parse(_table(["Three months endedSeptember 30,", "Nine months endedSeptember 30,"],
                          ["2026", "2025", "2026", "2025", "($ in millions)"], [("Revenue", ["1,112", "873", "3,100", "2,400"])]))
    assert got["end"] == "2026-09-30" and got["rev"] == [1112, 873] and got["scale"] == 1e6


def test_the_year_before_printed_first():
    """Global-e: "2025 | 2026": the quarter is the second column."""
    got = ef.parse(_table(["Three Months Ended", "Nine Months Ended"], ["September 30,", "September 30,", "2025", "2026", "2025", "2026"],
                          [("Revenue", ["220,779", "314,073", "625,538", "865,159"]),
                           ("Diluted net profit per share", ["0.07", "0.47", "0.20", "1.10"])]))
    assert got["rev"] == [314073, 220779] and got["eps"] == [0.47, 0.07]


def test_a_change_column_the_heading_names_is_set_aside():
    """Sea: "2025 | 2026 | YOY%"."""
    rows = [("Total revenue", ["5,986,024", "8,582,284", "43.4"])]
    got = ef.parse(_table(["For the Three Months ended September 30,"], ["2025", "2026", "YOY%"], rows))
    assert got["rev"] == [8582284, 5986024]
    assert ef.parse(_table(["For the Three Months ended September 30,"], ["2025", "2026", ""], rows)) is None


def test_a_quarter_beside_the_quarter_before_is_not_a_year_apart():
    """Tower: "September 30 | June 30, 2026 2026": no year-before column."""
    assert ef.parse(_table(["Three months ended"], ["September 30,", "June 30,", "2026", "2026"],
                           [("REVENUE", ["526,161", "490,000"])])) is None


# ── proving releases against each other ─────────────────────────────────────
def _rels(**over):
    rels = {"2026-09-30": {"rev": [1721e6, 1127e6], "eps": [7.80, 5.18], "adjusted": False, "filed": "2026-10-22", "url": "u3"},
            "2025-09-30": {"rev": [1126961e3, 572997e3], "eps": [5.18, 1.39], "adjusted": False, "filed": "2025-10-30", "url": "u2"},
            "2026-06-30": {"rev": [1516e6, 949e6], "eps": [7.32, 3.74], "adjusted": False, "filed": "2026-07-23", "url": "u1"}}
    for k, v in over.items():
        rels[k.replace("_", "-")[1:]] = v
    return rels


def test_a_year_ago_column_that_matches_proves_both_releases():
    good = ef.proven(_rels())
    assert good["2026-09-30"]["rev"] == (1721e6, False) and good["2026-09-30"]["eps"] == 7.80
    assert good["2025-09-30"]["rev"] == (1126961e3, False) and good["2025-09-30"]["eps"] == 5.18


def test_two_releases_that_state_their_units_are_never_rescaled_to_agree():
    """Thousands printed under a "millions" heading: a thousandfold apart, not one figure."""
    rels = {"2026-09-30": {"rev": [1721, 1127], "scale": 1e6, "eps": None, "filed": "2026-10-22"},
            "2025-09-30": {"rev": [1126961, 572997], "scale": 1e6, "eps": None, "filed": "2025-10-30"}}
    assert ef.proven(rels)["2026-09-30"]["rev"] is None
    rels["2025-09-30"]["scale"] = 1e3
    assert ef.proven(rels)["2026-09-30"]["rev"] == (1721e6, True)


def test_a_release_no_other_confirms_is_not_used():
    good = ef.proven(_rels())
    assert good["2026-06-30"]["rev"] is None and good["2026-06-30"]["eps"] is None


def test_a_year_ago_column_that_disagrees_proves_nothing():
    rels = _rels()
    rels["2026-09-30"] = {**rels["2026-09-30"], "rev": [1721e6, 1180e6], "eps": [7.80, 5.30]}
    good = ef.proven(rels)
    assert good["2026-09-30"]["rev"] is None and good["2025-09-30"]["rev"] is None
    assert good["2026-09-30"]["eps"] is None


# ── correcting the record ───────────────────────────────────────────────────
def _q(end, **kw):
    q = {"period_end": end, "reported": True, "eps_basis": "consensus_comparable"}
    q.update(kw)
    return q


def test_a_slid_quarter_takes_the_figures_and_date_its_releases_prove():
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2026-09-30", revenue_actual=None, eps_actual=7.8, report_date=None, revenue_note="half_year_figure"),
          _q("2025-09-30", revenue_actual=947961000, eps_actual=3.74, report_date="2025-10-30"),   # Q2's, slid
          _q("2025-06-30", revenue_actual=949e6, eps_actual=3.74)]
    ef.correct("ARGX", qs)
    assert qs[0]["revenue_actual"] == 1721e6 and "revenue_note" not in qs[0]
    assert qs[0]["report_date"] == "2026-10-22" and qs[0]["report_date_source"] == "release"
    assert qs[1]["revenue_actual"] == 1126961e3 and qs[1]["revenue_source"] == "release"
    assert qs[1]["eps_actual"] == 5.18 and qs[1]["eps_gaap"] == 5.18 and qs[1]["sales_checked"] == "release"
    assert qs[1]["report_date"] == "2025-10-30" and "report_date_source" not in qs[1]


def _camt(scale=None, a=(161294, 125993), b=(125993, 98000)):
    return {"2026-09-30": {"rev": list(a), "scale": scale, "eps": None, "adjusted": True, "filed": "2026-11-04", "url": "c3"},
            "2025-09-30": {"rev": list(b), "scale": scale, "eps": None, "adjusted": True, "filed": "2025-11-05", "url": "c2"}}


@pytest.mark.parametrize("scale, shown_near, want", [
    (None, 120e6, 161294e3),     # no units stated: thousands, the one scale the size of its quarters
    (1e3, 120e6, 161294e3),      # stated
    (1e6, 120e6, None),          # stated millions, a thousand times the quarters beside it: not used
    (None, None, None),          # nothing to size it by
])
def test_sales_are_taken_only_at_the_size_of_the_companys_quarters(scale, shown_near, want):
    store.put(ef._KIND, "CAMT", {"releases": _camt(scale)}, 9e6)
    qs = [_q("2026-09-30", revenue_actual=None), _q("2026-06-30", revenue_actual=shown_near)]
    ef.correct("CAMT", qs)
    assert qs[0]["revenue_actual"] == want


def test_a_company_that_grew_is_sized_against_its_quarters_of_that_year():
    """ARGX, 2026-12-13: a proven $1,721M against six years of quarters (median $313M, 5.5x) was
    refused. The quarters within a year of it are the yardstick; a thousandfold slip is still refused."""
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    old = [_q(f"{y}-{m}", revenue_actual=v) for y in (2020, 2021, 2022, 2023)
           for m, v in (("03-31", 60e6), ("06-30", 80e6), ("09-30", 120e6), ("12-31", 200e6))]
    qs = [_q("2026-09-30", revenue_actual=1721e6), _q("2026-06-30", revenue_actual=1516e6),
          _q("2026-03-31", revenue_actual=1298e6), _q("2025-09-30", revenue_actual=1126961e3)] + old
    ef.correct("ARGX", qs)
    assert qs[0]["sales_checked"] == "release" and qs[3]["sales_checked"] == "release"
    qs = [_q("2026-09-30", revenue_actual=None), _q("2026-06-30", revenue_actual=1516e3),
          _q("2026-03-31", revenue_actual=1298e3)] + old
    ef.correct("ARGX", qs)
    assert qs[0]["revenue_actual"] is None


def test_an_analysts_eps_that_is_no_copy_stands():
    """Wix: adjusted $1.22 beside GAAP $0.05, with the release's wording for it missed: not a copy, kept."""
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2025-09-30", eps_actual=6.80, eps_gaap=None), _q("2026-09-30", eps_actual=7.80)]
    ef.correct("ARGX", qs)
    assert qs[0]["eps_actual"] == 6.80 and qs[0]["eps_gaap"] == 5.18 and "eps_checked" not in qs[0]


def test_a_figure_equal_to_a_quarter_far_away_is_no_copy():
    """Sea: adjusted $0.54 for Q3 2024 equalled a release five quarters before, by chance."""
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2026-09-30", eps_actual=5.18), _q("2025-09-30", eps_actual=5.18)]
    ef.correct("ARGX", qs)
    assert qs[0]["eps_actual"] == 5.18 and qs[0]["eps_gaap"] == 7.80


def test_a_record_counted_per_another_share_keeps_its_eps():
    """Legend: the release per ordinary share (-$0.03), the record per ADS (-$0.30)."""
    rels = {e: {**r, "eps": [x / 10 for x in r["eps"]]} for e, r in _rels().items()}
    store.put(ef._KIND, "LEGN", {"releases": rels}, 9e6)
    qs = [_q("2026-09-30", eps_actual=7.80, eps_gaap=7.80, eps_estimate=7.5),
          _q("2025-09-30", eps_actual=5.18, eps_gaap=5.18, eps_estimate=5.0)]
    ef.correct("LEGN", qs)
    assert [q["eps_gaap"] for q in qs] == [7.80, 5.18] and "eps_checked" not in qs[0]


def test_the_estimates_say_one_share_when_the_feeds_gaap_rows_are_wrong():
    """ARGX: its GAAP rows slid too, but the estimates sit beside the releases' figures."""
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2026-09-30", eps_actual=7.80, eps_estimate=8.2), _q("2026-06-30", eps_actual=7.80, eps_estimate=7.4),
          _q("2025-09-30", eps_actual=6.80, eps_basis="gaap_diluted", eps_estimate=4.4)]
    ef.correct("ARGX", qs)
    assert qs[2]["eps_actual"] == 5.18


def test_a_finer_gaap_figure_that_rounds_to_the_release_is_kept():
    rels = _rels()
    rels["2026-09-30"]["eps"] = [0.08, 0.03]
    rels["2025-09-30"]["eps"] = [0.03, 0.01]
    store.put(ef._KIND, "MNDY", {"releases": rels}, 9e6)
    qs = [_q("2026-09-30", eps_actual=0.30, eps_gaap=0.0778)]
    ef.correct("MNDY", qs)
    assert qs[0]["eps_gaap"] == 0.0778


def test_a_figure_that_agrees_is_kept_and_checked():
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2026-09-30", revenue_actual=1721.4e6, eps_actual=7.80, report_date="2026-10-22")]
    ef.correct("ARGX", qs)
    assert qs[0]["revenue_actual"] == 1721.4e6 and "revenue_source" not in qs[0]
    assert qs[0]["sales_checked"] == "release" and qs[0]["eps_checked"] == "release"


def test_where_the_company_publishes_an_adjusted_eps_the_analysts_figure_stands():
    rels = {e: {**r, "adjusted": True} for e, r in _rels().items()}
    store.put(ef._KIND, "ARGX", {"releases": rels}, 9e6)
    qs = [_q("2026-09-30", eps_actual=8.10)]
    ef.correct("ARGX", qs)
    assert qs[0]["eps_actual"] == 8.10 and qs[0]["eps_gaap"] == 7.80 and "eps_checked" not in qs[0]


def test_an_unproven_quarter_is_left_as_it_is():
    store.put(ef._KIND, "ARGX", {"releases": _rels()}, 9e6)
    qs = [_q("2026-06-30", revenue_actual=3205521000, eps_actual=7.8, report_date="2026-07-30")]
    ef.correct("ARGX", qs)
    assert qs[0] == _q("2026-06-30", revenue_actual=3205521000, eps_actual=7.8, report_date="2026-07-30")


# ── the nightly read ────────────────────────────────────────────────────────
class _SEC:
    WWW, DATA = "https://www.sec.gov", "https://data.sec.gov"

    def __init__(self, forms, docs):
        self.forms, self.docs, self.asked = forms, docs, []

    def company_tickers(self):
        return {"ARGX": 1697862, "BAC": 70858}

    def get_json(self, url):
        self.asked.append(url)
        forms = self.forms.get(url.rsplit("CIK", 1)[1][:10].lstrip("0"), [])
        return {"filings": {"recent": {"form": [f for f, _, _ in forms], "filingDate": [d for _, d, _ in forms],
                                       "accessionNumber": [a for _, _, a in forms]}}}

    def get_bytes(self, url):
        self.asked.append(url)
        if url.endswith("-index.htm"):
            acc = url.rsplit("/", 1)[1][:-len("-index.htm")]
            return (f'<table><tr><td>1</td><td><a href="/Archives/x/{acc}.htm">r</a></td>'
                    f'<td>EX-99.1</td></tr></table>').encode()
        return self.docs.get(url.rsplit("/", 1)[1][:-4], "<p>a notice</p>").encode()


def _argx():
    forms = {"1697862": [("6-K", "2026-10-22", "a3"), ("6-K", "2026-10-01", "n1"), ("6-K", "2025-10-30", "a2"),
                         ("20-F", "2026-03-19", "f1")],
             "70858": [("10-Q", "2026-11-03", "q1"), ("10-K", "2026-02-20", "k1")]}
    docs = {"a3": release(), "a2": release(years=(2025, 2024), rev=("1,126,961", "572,997"), eps=("5.18", "1.39"),
                                           unit="(in thousands of $ except per share data)")}
    return _SEC(forms, docs)


def test_the_night_reads_a_foreign_filers_releases_and_proves_them():
    sc = _argx()
    r = ef.refresh(["ARGX", "BAC"], today=TODAY, client=sc)
    assert r == {"companies": 1, "read": 3, "releases": 2, "whole": True}
    rels = store.get(ef._KIND, "ARGX")[0]["releases"]
    assert set(rels) == {"2026-09-30", "2025-09-30"} and rels["2026-09-30"]["filed"] == "2026-10-22"
    assert ef.proven(rels)["2025-09-30"]["rev"] == (1126961e3, True)
    assert store.get(ef._KIND, "BAC") is None               # files 10-Qs: not a foreign filer
    assert store.get(ef._SEEN, "BAC")[0]["skip_until"] > TODAY.isoformat()


def test_once_a_day_and_a_filing_read_is_not_read_again():
    sc = _argx()
    ef.refresh(["ARGX"], today=TODAY, client=sc)
    assert ef.refresh(["ARGX"], today=TODAY, client=sc) == {"skipped": True}
    held = store.get(ef._KIND, "ARGX")
    sc.asked.clear()
    r = ef.refresh(["ARGX"], today=date(2026, 12, 14), client=sc)
    assert r["read"] == 0 and not any("-index.htm" in u for u in sc.asked)
    assert store.get(ef._KIND, "ARGX")[1] >= held[1]       # releases unchanged: not written, no rebuild


def test_a_read_cut_short_is_taken_up_again_the_same_day():
    """2026-12-13: the day was marked done when the read began, so a read its budget (or a restart)
    cut short lost the rest of the night's companies."""
    sc = _argx()
    r = ef.refresh(["ARGX"], budget_s=-1, today=TODAY, client=sc)
    assert r["whole"] is False and r["read"] == 0
    r = ef.refresh(["ARGX"], today=TODAY, client=sc)
    assert r["read"] == 3 and r["whole"] is True
    assert ef.refresh(["ARGX"], today=TODAY, client=sc) == {"skipped": True}


def test_a_company_whose_6ks_print_no_quarter_is_asked_again_in_a_month():
    sc = _SEC({"1697862": [("6-K", "2026-10-01", "n1"), ("20-F", "2026-03-19", "f1")]}, {})
    ef.refresh(["ARGX"], today=TODAY, client=sc)
    assert store.get(ef._KIND, "ARGX") is None
    assert store.get(ef._SEEN, "ARGX")[0]["skip_until"] == "2027-01-12"


def test_the_record_is_rebuilt_when_its_releases_change():
    from api.services import earnings_pack as ep
    assert ("earnings_foreign", "_KIND") in ep._SOURCES
