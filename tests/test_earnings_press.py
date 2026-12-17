"""The company's own results release confirms the figures the table shows (earnings_press)."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_press as ep
from api.services import fundamentals_snapshot_store as store


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


APPLE = ("Revenue was $114.5 billion, up 8 percent. Diluted earnings per share was $2.10, up 14 percent "
         "year over year, and included a favorable impact from tariff refunds. The board declared a cash "
         "dividend of $0.27 per share. Net sales $ 114,477 $ 102,466 Earnings per share: Basic $ 2.11 "
         "$ 1.85 Diluted $ 2.10 $ 1.85")


# ── reading a release ───────────────────────────────────────────────────────
def test_the_text_of_a_release_reads_tables_and_entities():
    assert ep.text_of("<p>Diluted&nbsp;EPS</p><td>$&#160;2.10</td><style>x{}</style>") == " Diluted EPS $ 2.10 "


@pytest.mark.parametrize("v, printed", [
    (2.10, True),          # beside "Diluted earnings per share"
    (2.1, True),
    (-2.10, True),         # a loss is printed without its sign, or in brackets
    (2.05, False),         # the vendor's own figure, which Apple does not print
    (1.85, True),          # last year's column is still a printed figure
    (0.27, False),         # the dividend per share, not earnings
    (2.105, False),        # past the cent: not how a release prints it
    (0.0, False),
    (None, False),
    (10, False),           # 10.00 is nowhere; "114" is not 10
])
def test_eps_is_confirmed_only_where_the_release_prints_it_as_earnings(v, printed):
    assert ep.eps_printed(APPLE, v) is printed


def test_a_figure_inside_a_longer_number_is_not_printed():
    assert not ep.eps_printed("Diluted earnings per share 12.10", 2.10)
    assert not ep.eps_printed("Diluted earnings per share 2.105", 2.10)


def test_a_figure_far_from_the_words_that_name_it_is_not_printed():
    assert not ep.eps_printed("Diluted earnings per share were strong. " + "x " * 200 + " 2.10", 2.10)


@pytest.mark.parametrize("v, printed", [
    (114_477_000_000, True),      # in millions, with the comma
    (114_500_000_000, True),      # "$114.5 billion"
    (102_466_000_000, True),
    (320_937_000, False),         # nowhere in this release
    (114_478_000_000, False),
    (0, False),
])
def test_sales_are_confirmed_as_the_release_prints_them(v, printed):
    assert ep.revenue_printed(APPLE, v) is printed


def test_sales_in_thousands_are_read_to_the_thousand():
    assert ep.revenue_printed("Total revenue 320,937 298,114", 320_937_000)
    assert not ep.revenue_printed("Total revenue 320,937", 320_936_000)
    assert not ep.revenue_printed("Shares outstanding 320,937", 320_937_000)   # not named as sales


# ── finding the release ─────────────────────────────────────────────────────
SUBS = {"filings": {"recent": {
    "form": ["8-K", "10-Q", "8-K", "8-K"],
    "items": ["7.01", "", "2.02,9.01", "2.02,9.01"],
    "filingDate": ["2026-11-20", "2026-11-01", "2026-10-30", "2026-07-30"],
    "accessionNumber": ["0001-26-4", "0001-26-3", "0001-26-2", "0001-26-1"],
}}}
INDEX = """<table><tr><td>1</td><td>8-K</td><td><a href="/ix?doc=/Archives/x/main.htm">main.htm</a></td><td>8-K</td></tr>
<tr><td>2</td><td>Press release</td><td><a href="/Archives/x/ex991.htm">ex991.htm</a></td><td>EX-99.1</td></tr>
<tr><td>3</td><td></td><td><a href="/Archives/x/logo.jpg">logo.jpg</a></td><td>GRAPHIC</td></tr></table>"""


def test_only_results_filings_are_releases():
    assert ep.releases(SUBS) == [("2026-10-30", "0001-26-2"), ("2026-07-30", "0001-26-1")]


def test_the_release_is_the_first_ex99_document():
    assert ep.exhibit(INDEX) == "/Archives/x/ex991.htm"
    assert ep.exhibit(INDEX.replace("EX-99.1", "EX-10.1")) is None


class Client:
    DATA, WWW = "https://data.sec.gov", "https://www.sec.gov"

    def __init__(self, body=APPLE, fail=()):
        self.body, self.fail, self.read = body, set(fail), []

    def company_tickers(self):
        return {"AAPL": 320193, "MSFT": 789019}

    def get_json(self, url):
        self.read.append(url)
        if any(f in url for f in self.fail):
            raise OSError("down")
        return SUBS

    def get_bytes(self, url):
        self.read.append(url)
        return (INDEX if url.endswith("-index.htm") else self.body).encode()


def rec(end="2026-09-26", rd="2026-10-30", **q):
    return {"quarters": [{"period_end": end, "report_date": rd, "reported": True, "eps_actual": 2.10,
                          "eps_gaap": 2.10, "revenue_actual": 114_477_000_000, **q}]}


def test_a_quarter_is_read_from_the_release_filed_on_its_report_day():
    c = Client()
    r = ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    assert r == {"due": 1, "read": 1, "releases": 1}
    held = store.get(ep._KIND, "AAPL")[0]["2026-09-26"]
    assert held == {"eps": 2.10, "eps_gaap": 2.10, "rev": 114_477_000_000, "url": "https://www.sec.gov/Archives/x/ex991.htm",
                    "filed": "2026-10-30"}


def test_a_release_filed_far_from_the_report_day_is_not_this_quarters():
    ep.refresh([("AAPL", rec(rd="2026-10-10"))], today=date(2026, 12, 11), client=Client())
    assert store.get(ep._KIND, "AAPL")[0]["2026-09-26"]["url"] is None


def test_a_figure_the_release_does_not_print_is_kept_as_none():
    ep.refresh([("AAPL", rec(eps_actual=2.05))], today=date(2026, 12, 11), client=Client())
    held = store.get(ep._KIND, "AAPL")[0]["2026-09-26"]
    assert held["eps"] is None and held["eps_gaap"] == 2.10


def test_once_a_day_and_once_a_quarter():
    c = Client()
    ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    n = len(c.read)
    assert ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c) == {"skipped": True}
    assert ep.refresh([("AAPL", rec())], today=date(2026, 12, 12), client=c)["due"] == 0
    assert len(c.read) == n


def test_a_read_cut_off_by_a_restart_is_read_again_that_day():
    """2026-12-15: the day was marked when a read began, so a deploy mid-read lost the rest of the night."""
    class Dies(Client):
        def get_bytes(self, url):
            raise SystemExit                                 # the process goes, mid-read
    with pytest.raises(SystemExit):
        ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=Dies())
    assert ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=Client())["read"] == 1


def test_newest_reports_first_and_one_failure_stops_nothing():
    c = Client(fail=("CIK0000789019",))
    r = ep.refresh([("MSFT", rec(rd="2026-10-29")), ("AAPL", rec(rd="2026-10-30"))],
                   today=date(2026, 12, 11), client=c)
    assert r["read"] == 1 and store.get(ep._KIND, "AAPL")
    assert "CIK0000320193" in c.read[0]


def test_an_estimate_or_a_newswire_quarter_is_never_read():
    r = ep.refresh([("AAPL", rec(reported=False)), ("MSFT", rec(preliminary=True))],
                   today=date(2026, 12, 11), client=Client())
    assert r["due"] == 0


def test_an_undated_quarter_is_dated_by_the_first_results_8k_after_its_end():
    """SKY's FY2027 Q2 (2026-12-13): figures shown, no report date. The release that prints them dates it."""
    ep.refresh([("AAPL", rec(rd=None))], today=date(2026, 12, 11), client=Client())
    held = store.get(ep._KIND, "AAPL")[0]["2026-09-26"]
    assert held["filed"] == "2026-10-30" and held["eps"] == 2.10
    qs = rec(rd=None)["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["report_date"] == "2026-10-30" and qs[0]["report_date_source"] == "press_release"


def test_an_undated_quarter_is_not_dated_by_a_release_that_prints_none_of_its_figures():
    ep.refresh([("AAPL", rec(rd=None, eps_actual=9.99, eps_gaap=9.99, revenue_actual=1))],
               today=date(2026, 12, 11), client=Client())
    qs = rec(rd=None, eps_actual=9.99, eps_gaap=9.99, revenue_actual=1)["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["report_date"] is None and "report_date_source" not in qs[0]


def test_a_dated_quarter_keeps_its_date():
    _held(filed="2026-10-01")
    qs = rec()["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["report_date"] == "2026-10-30" and "report_date_source" not in qs[0]


@pytest.mark.parametrize("held_day, moved", [
    ("2026-10-25", True),     # PLAY, 2026-12-14: the vendor's expected day, five days before the release
    ("2026-10-28", False),    # two days: an 8-K filed a day or two after the release, not a new date
    ("2026-10-30", False),
])
def test_a_report_date_the_release_came_well_after_is_the_releases(held_day, moved):
    ep.refresh([("AAPL", rec(rd=held_day))], today=date(2026, 12, 11), client=Client())
    qs = rec(rd=held_day)["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["report_date"] == ("2026-10-30" if moved else held_day)
    assert (qs[0].get("report_date_source") == "press_release") is moved


def test_a_recent_quarter_read_before_dates_were_kept_is_read_again_once():
    store.put(ep._KIND, "AAPL", {"2026-09-26": {"eps": 2.10, "eps_gaap": 2.10, "rev": None, "url": "u"}}, 9e6)
    assert ep.refresh([("AAPL", rec())], today=date(2026, 11, 20), client=Client())["read"] == 1
    assert store.get(ep._KIND, "AAPL")[0]["2026-09-26"]["filed"] == "2026-10-30"
    store.put(ep._KIND, "AAPL", {"2026-09-26": {"eps": 2.10, "eps_gaap": 2.10, "rev": None, "url": "u"}}, 9e6)
    assert ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=Client())["due"] == 0   # 42 days on


def test_the_time_budget_holds():
    r = ep.refresh([("AAPL", rec())], budget_s=-1, today=date(2026, 12, 11), client=Client())
    assert r["read"] == 0 and r["due"] == 1


# ── marking the record ──────────────────────────────────────────────────────
def _held(**got):
    store.put(ep._KIND, "AAPL", {"2026-09-26": {"eps": 2.10, "eps_gaap": 2.10, "rev": 114_477_000_000,
                                                "url": "https://www.sec.gov/x.htm", **got}}, 9e6)


def test_marks_the_figures_the_release_printed():
    _held()
    qs = rec()["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["eps_checked"] == qs[0]["eps_gaap_checked"] == qs[0]["sales_checked"] == "press_release"
    assert qs[0]["press_release_url"] == "https://www.sec.gov/x.htm"


def test_a_figure_revised_since_the_check_is_not_marked():
    _held()
    qs = rec(eps_actual=2.11, revenue_actual=114_000_000_000)["quarters"]
    ep.mark("AAPL", qs)
    assert "eps_checked" not in qs[0] and "sales_checked" not in qs[0]
    assert qs[0]["eps_gaap_checked"] == "press_release"


def test_the_filed_sales_check_stands():
    _held()
    qs = rec(sales_checked="sec")["quarters"]
    ep.mark("AAPL", qs)
    assert qs[0]["sales_checked"] == "sec"


def test_a_release_that_was_not_found_marks_nothing():
    _held(url=None)
    qs = rec()["quarters"]
    ep.mark("AAPL", qs)
    assert not any(k in qs[0] for k in ("eps_checked", "press_release_url", "sales_checked"))


def test_a_figure_too_short_to_be_sales_in_millions_is_not_read_as_them():
    assert not ep.revenue_printed("Total revenue grew 0.5 percent", 500_000)
    assert ep.revenue_printed("Total revenue of $12.5 million", 12_500_000)


# ── a foreign filer's 6-K ───────────────────────────────────────────────────
SUBS_6K = {"filings": {"recent": {
    "form": ["6-K", "6-K", "6-K", "20-F", "6-K"],
    "items": ["", "", "", "", ""],
    "filingDate": ["2026-11-20", "2026-10-31", "2026-10-30", "2026-04-01", "2026-10-29"],
    "accessionNumber": ["6k-late", "6k-next", "6k-day", "20f", "6k-before"],
}}}
INDEX_6K = """<table><tr><td>1</td><td>6-K</td><td><a href="/Archives/x/main6k.htm">main6k.htm</a></td><td>6-K</td></tr>
<tr><td>2</td><td></td><td><a href="/Archives/x/logo.jpg">logo.jpg</a></td><td>GRAPHIC</td></tr></table>"""


def test_a_foreign_filers_6ks_are_its_candidate_reports():
    assert ep.foreign_reports(SUBS_6K) == [("2026-11-20", "6k-late"), ("2026-10-31", "6k-next"),
                                           ("2026-10-30", "6k-day"), ("2026-10-29", "6k-before")]


def test_a_6k_with_no_exhibit_is_its_own_release():
    assert ep.exhibit(INDEX_6K) is None
    assert ep.exhibit(INDEX_6K, main="6-K") == "/Archives/x/main6k.htm"
    assert ep.exhibit(INDEX, main="6-K") == "/Archives/x/ex991.htm"          # an exhibit still wins


class Foreign(Client):
    """A 6-K filer: the report-day 6-K is a notice, the next day's is the release."""

    def __init__(self, bodies):
        super().__init__()
        self.bodies = bodies

    def get_json(self, url):
        self.read.append(url)
        return SUBS_6K

    def get_bytes(self, url):
        self.read.append(url)
        if url.endswith("-index.htm"):
            return INDEX_6K.replace("main6k", url.rsplit("/", 1)[1].replace("-index.htm", "")).encode()
        return self.bodies.get(url.rsplit("/", 1)[1].replace(".htm", ""), "").encode()


def test_the_6k_that_prints_the_quarters_figures_is_its_release():
    c = Foreign({"6k-day": "Notice of annual meeting", "6k-next": APPLE, "6k-late": APPLE})
    r = ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    held = store.get(ep._KIND, "AAPL")[0]["2026-09-26"]
    assert held["url"].endswith("/6k-next.htm") and held["eps"] == 2.10 and r["releases"] == 1
    assert not any("6k-late" in u or "6k-before" in u for u in c.read)       # outside the days read


def test_6ks_that_print_none_of_the_figures_link_nothing():
    c = Foreign({"6k-day": "Notice of annual meeting", "6k-next": "A change of auditor"})
    r = ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    assert store.get(ep._KIND, "AAPL")[0]["2026-09-26"]["url"] is None and r["releases"] == 0


def test_a_6k_is_read_only_where_no_results_8k_is():
    c = Client()
    ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    assert store.get(ep._KIND, "AAPL")[0]["2026-09-26"]["url"].endswith("/ex991.htm")


def test_at_most_two_6ks_are_read_for_a_report():
    subs = {"filings": {"recent": {"form": ["6-K"] * 4, "items": [""] * 4,
                                   "filingDate": ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"],
                                   "accessionNumber": ["a1", "a2", "a3", "a4"]}}}
    c = Foreign({"a3": APPLE})
    c.get_json = lambda url: subs
    ep.refresh([("AAPL", rec())], today=date(2026, 12, 11), client=c)
    assert store.get(ep._KIND, "AAPL")[0]["2026-09-26"]["url"] is None
    assert not any(u.endswith("/a3.htm") for u in c.read)


def test_of_two_6k_documents_the_filings_first_is_taken():
    two = INDEX_6K.replace("</table>", '<tr><td>3</td><td>6-K</td><td><a href="/Archives/x/second.htm">second.htm</a></td><td>6-K</td></tr></table>')
    assert ep.exhibit(two, main="6-K") == "/Archives/x/main6k.htm"
