"""The SEC's live feed: a company's earnings release, the moment it is accepted."""
import time
from datetime import datetime

import pytest

from api.services import earnings_filed as fd
from api.services import earnings_live as live


def entry(form="8-K", cik="0000006207", items=("Item 2.02: Results of Operations and Financial Condition",
                                              "Item 9.01: Financial Statements and Exhibits"),
          acc="0001104659-26-136577", updated="2026-12-11T16:36:26-05:00", name="AMREP CORP"):
    summary = "&lt;b&gt;Filed:&lt;/b&gt; 2026-12-11 " + "".join(f"\n&lt;br&gt;{i}" for i in items)
    num = acc.replace("-", "")
    return (f'<entry>\n<title>{form} - {name} ({cik}) (Filer)</title>\n'
            f'<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/{int(cik)}/{num}/{acc}-index.htm"/>\n'
            f'<summary type="html">\n {summary}\n</summary>\n<updated>{updated}</updated>\n'
            f'<category scheme="https://www.sec.gov/" label="form type" term="{form}"/>\n'
            f'<id>urn:tag:sec.gov,2008:accession-number={acc}</id>\n</entry>')


def feed(*entries):
    return '<?xml version="1.0"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n' + "".join(entries) + "</feed>"


INDEX = ('<tr><td scope="row">1</td><td scope="row">FORM 8-K</td><td scope="row"><a href="/ix?doc=/Archives/edgar/data/6207/'
         '000110465926136577/tm_8k.htm">tm_8k.htm</a></td><td scope="row">8-K</td></tr>'
         '<tr class="evenRow"><td scope="row">2</td><td scope="row">EXHIBIT 99.1</td><td scope="row">'
         '<a href="/Archives/edgar/data/6207/000110465926136577/tm_ex99-1.htm">tm_ex99-1.htm</a></td>'
         '<td scope="row">EX-99.1</td><td scope="row">16080</td></tr>')
RELEASE = "https://www.sec.gov/Archives/edgar/data/6207/000110465926136577/tm_ex99-1.htm"


def test_an_earnings_release_is_read_with_its_moment_of_acceptance():
    rows = fd.parse_feed(feed(entry()))
    assert rows == [{"cik": "0000006207", "acc": "0001104659-26-136577",
                     "at": datetime.fromisoformat("2026-12-11T16:36:26-05:00").timestamp(),
                     "index": "https://www.sec.gov/Archives/edgar/data/6207/000110465926136577/0001104659-26-136577-index.htm"}]


@pytest.mark.parametrize("kw", [
    {"form": "8-K/A"},                                                   # an amendment is not the report
    {"items": ("Item 7.01: Regulation FD Disclosure", "Item 9.01: Financial Statements and Exhibits")},
    {"items": ("Item 2.03: Creation of a Direct Financial Obligation",)},  # 2.03 is not 2.02
])
def test_only_an_original_earnings_filing_counts(kw):
    assert fd.parse_feed(feed(entry(**kw))) == []


def test_the_release_is_the_exhibit_not_the_form():
    assert fd.release_url(INDEX) == RELEASE
    assert fd.release_url("<tr><td>8-K</td></tr>") is None


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    monkeypatch.setattr(fd, "_held", {"at": 0.0, "map": {}})
    monkeypatch.setattr(fd, "_read", {"newest": 0.0})
    monkeypatch.setattr(live, "_list", {"at": 0.0, "map": {}})
    now = time.time()
    upd = datetime.fromtimestamp(now - 60).astimezone().isoformat(timespec="seconds")
    pages = {fd.FEED.format(start=0): feed(entry(updated=upd), entry(cik="0000999999", acc="0000000000-26-000001", updated=upd))}
    calls = []

    def fetch(url):
        calls.append(url)
        if url in pages:
            return pages[url]
        if url.endswith("-index.htm"):
            return INDEX
        raise AssertionError(url)
    return {"fetch": fetch, "calls": calls, "pages": pages, "at": datetime.fromisoformat(upd).timestamp()}


def test_a_company_we_carry_is_marked_with_its_release(store):
    out = fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    assert out["new"] == ["AXR"]
    assert fd.current() == {"AXR": {"at": store["at"], "url": RELEASE, "acc": "0001104659-26-136577"}}


def test_every_ticker_of_the_company_is_marked(store):
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR", "AXR.P"]})
    assert set(fd.current()) == {"AXR", "AXR.P"}


def test_a_filing_is_read_once(store):
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    n = len(store["calls"])
    assert fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})["new"] == []
    assert len(store["calls"]) == n + 1            # the feed only: the filing's page is not asked again


def test_without_the_exhibit_the_filing_itself_is_the_link(store):
    def fetch(url):
        if url.endswith("-index.htm"):
            raise OSError("sec slow")
        return store["fetch"](url)
    fd.tick(fetch=fetch, tickers=lambda: {"0000006207": ["AXR"]})
    assert fd.current()["AXR"]["url"].endswith("0001104659-26-136577-index.htm")


def test_a_feed_that_fails_is_no_error(store):
    def fetch(url):
        raise OSError("down")
    assert fd.tick(fetch=fetch, tickers=lambda: {})["new"] == []
    assert fd.current() == {}


def test_off_means_off(store, monkeypatch):
    monkeypatch.setenv("EARNINGS_FILED_ENABLED", "0")
    assert fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})["new"] == []
    assert store["calls"] == []


def test_old_releases_go(store, monkeypatch):
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    monkeypatch.setattr(fd.time, "time", lambda: store["at"] + fd.KEEP_S + 1)
    assert fd.current() == {}


def test_a_page_hears_of_it_until_the_table_has_caught_up(store):
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    assert fd.waiting(lambda s: 0) == {"AXR": {"at": store["at"], "url": RELEASE}}
    assert fd.waiting(lambda s: store["at"] + 5) == {}        # rebuilt on the report after the filing
    assert fd.waiting(lambda s: store["at"] - 5) != {}        # rebuilt before it: still waiting


def test_the_board_shows_when_the_sec_had_it(store):
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    day = datetime.fromtimestamp(store["at"], live._ET).date().isoformat()
    b = live.board(day)
    row = next(r for r in b["rows"] if r["symbol"] == "AXR")
    assert row["sec"] == datetime.fromtimestamp(store["at"], live._ET).strftime("%H:%M:%S")
    assert row["vendor"] is None and not row["late"]


def test_the_windows_match_the_report_night_checker():
    et = live._ET
    assert fd._due_now(datetime(2026, 12, 14, 16, 36, 30, tzinfo=et))
    assert fd._due_now(datetime(2026, 12, 14, 7, 0, 5, tzinfo=et))
    assert not fd._due_now(datetime(2026, 12, 12, 16, 36, tzinfo=et))      # Saturday
    assert not fd._due_now(datetime(2026, 12, 14, 23, 0, tzinfo=et))
    assert fd._due_now(datetime(2026, 12, 14, 12, 10, 5, tzinfo=et))
    assert not fd._due_now(datetime(2026, 12, 14, 12, 11, 5, tzinfo=et))


def test_a_busy_minute_is_read_past_the_first_page(store, monkeypatch):
    """More filings than a page between two reads: the reader pages back to the last one it saw."""
    monkeypatch.setattr(fd, "PAGE", 2)
    t0 = 1797024000.0
    iso = lambda t: datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds")
    other = lambda i, t: entry(cik="0000000001", acc=f"0000000001-26-{i:06d}", updated=iso(t),
                               items=("Item 8.01: Other Events",))
    store["pages"].clear()
    store["pages"][fd.FEED.format(start=0)] = feed(other(1, t0 + 10))
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})      # the last read: t0 + 10
    store["pages"][fd.FEED.format(start=0)] = feed(other(3, t0 + 40), other(2, t0 + 30))
    store["pages"][fd.FEED.format(start=2)] = feed(entry(updated=iso(t0 + 20)), other(1, t0 + 10))
    store["calls"].clear()
    assert fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})["new"] == ["AXR"]
    assert fd.FEED.format(start=4) not in store["calls"]                       # stops at the last read


def test_a_quiet_feed_is_one_page(store, monkeypatch):
    monkeypatch.setattr(fd, "_read", {"newest": 1.0})
    fd.tick(fetch=store["fetch"], tickers=lambda: {"0000006207": ["AXR"]})
    assert [c for c in store["calls"] if "getcurrent" in c] == [fd.FEED.format(start=0)]
