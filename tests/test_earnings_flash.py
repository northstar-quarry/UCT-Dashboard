"""The newswire's quarter (api/services/earnings_flash.py). Headlines here are made up, in the wire's shapes."""
import sqlite3
import time
from datetime import date, datetime

import pytest

from api.services import earnings_flash as ef
from api.services import earnings_intel as ei
from api.services import fundamentals_snapshot_store as snap

NOW = datetime(2026, 12, 10, 16, 10, tzinfo=ef._ET).timestamp()
DAY = date(2026, 12, 10)
REV, EST = 5.50e8, 5.40e8


def record(**kw):
    return {"quarters": [{"fiscal_year": 2026, "fiscal_quarter": 3, "eps_actual": 2.0, "revenue_actual": 5e8,
                          "eps_basis": "consensus_comparable"}],
            "estimates": [{"fiscal_year": 2027, "fiscal_quarter": 4, "eps_estimate": 9.0, "revenue_estimate": 9e9},
                          {"fiscal_year": 2027, "fiscal_quarter": 3, "label": "FY2027 Q3", "period_end": "2026-10-31",
                           "report_date": "2026-12-10", "eps_estimate": 2.36, "revenue_estimate": EST}], **kw}


@pytest.mark.parametrize("text,expected", [
    ("ZZQAreported Q3 2027 Adj EPS of $2.70, beating the $2.36 estimate by 14.4%. Revenue of $550.0M beat the $540.0M estimate by 3.5%.",
     {"eps": (2.70, 2.36), "rev": (REV, EST)}),
    ("(ZZQA) – Q3 2026 EarningsAdjusted EPS: $2.70 vs. $2.36 Est. — Beat by $0.34Revenue: $550M vs. $540M Est. — Beat",
     {"eps": (2.70, 2.36), "rev": (REV, EST)}),
    ("ZZQAQ3 REVENUE $550M BEATS • Revenue: $550.0M vs $540M est, beat • EPS: -$0.10 • Adj EPS: $2.70 vs $2.36 est",
     {"eps": (2.70, 2.36), "rev": (REV, EST)}),
    ("ZED CORP Q3 EARNINGS - REV: $0.55B (EST $0.54B) - ADJ EPS: 87C (EST 73C) - EPS: 61C (EST 70C)",
     {"eps": (.87, .73), "rev": (REV, EST)}),
    ("ZZQA EPS of -$0.61 Missed by $0.08, Revenue of $550M", {"eps": (-.61, -.53)}),
    # not a result against an estimate
    ("ZZQA Q3 EPS $2.12 vs. $2.87 y/y", {}),
    ("ZED SEES Q4 ADJ EPS: $4.40 (EST $4.46), Q4 REVENUE $15B (EST $17B)", {}),
    ("ZZQA GAAP EPS of $1.10 vs $2.36 est", {}),
    ("ZZQA Cloud revenue $550M vs $540M est", {}),
    ("ZZQA to report Thursday; EPS expected at $2.36", {}),
])
def test_reading_a_headline(text, expected):
    got = ef.read(text)
    assert set(got) == set(expected)
    for k, v in expected.items():
        assert got[k] == pytest.approx(v)


BOTH = {"eps": (2.70, 2.36), "rev": (REV, EST)}


@pytest.mark.parametrize("found,rec,within,expected", [
    (BOTH, record(), 5, {"eps_actual": 2.70, "revenue_actual": REV}),
    # an estimate that is not ours: another company's, quarter's, basis' or currency's
    ({"eps": (2.70, 1.10)}, record(), 5, {}),
    ({"eps": (2.70, 2.36), "rev": (REV, 8.1e8)}, record(), 5, {"eps_actual": 2.70}),
    # garbled
    ({"eps": (0.0, 2.36)}, record(), 5, {}),
    ({"eps": (44.75, 2.36)}, record(), 5, {}),
    ({"eps": (2.70, 2.36), "rev": (5.5e9, EST)}, record(), 5, {"eps_actual": 2.70}),
    # a foreign filer's figures are converted here and not on the wire
    (BOTH, record(quarters_currency="EUR"), 5, {}),
    (BOTH, record(estimates=[]), 5, {}),
    (BOTH, None, 5, {}),
])
def test_only_a_proven_figure_is_accepted(found, rec, within, expected):
    assert ef.accept(found, rec, DAY, within)[1] == expected


def test_it_must_be_about_when_the_company_reports():
    rec = record()
    for day, within, ok in [(date(2026, 12, 13), 5, True), (date(2026, 12, 13), 2, False), (date(2026, 12, 18), 5, False)]:
        assert bool(ef.accept(BOTH, rec, day, within)[1]) is ok
    rec["estimates"][1]["report_date"] = None                 # no date held: both figures have to prove it
    assert len(ef.accept(BOTH, rec, DAY)[1]) == 2
    assert ef.accept({"eps": BOTH["eps"]}, rec, DAY)[1] == {}


# ── a pass ──────────────────────────────────────────────────────────────────
@pytest.fixture
def wire(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    path = str(tmp_path / "news.db")
    monkeypatch.setenv("TXN_DB_PATH", path)
    monkeypatch.setattr(ef, "_state", {"seq": None, "map": {}})
    monkeypatch.setattr(ef, "_seen", {"at": 0.0, "map": {}})
    snap.put(ei._KIND, "ZZQA", record(), 900)
    cn = sqlite3.connect(path)
    cn.execute("CREATE TABLE headlines (seq INTEGER PRIMARY KEY, source TEXT, content TEXT, received_at_ms INTEGER)")

    def say(text, source="TX-News1", at=NOW):
        cn.execute("INSERT INTO headlines(source, content, received_at_ms) VALUES (?,?,?)", (source, text, int(at * 1000)))
        cn.commit()

    def shown():
        ef._seen["at"] = 0.0
        return ef.current()
    yield say, shown
    cn.close()


EPS_LINE = "ZZQAreported Q3 2027 Adj EPS of $2.70, beating the $2.36 estimate by 14.4%."
FULL = EPS_LINE + " Revenue of $550.0M beat the $540.0M estimate by 1.9%."


def test_a_print_becomes_a_preliminary_quarter(wire):
    say, shown = wire
    say(FULL)
    assert ef.tick(NOW) is True
    q = shown()["ZZQA"]
    assert (q["label"], q["eps_actual"], q["revenue_actual"], q["preliminary"], q["report_date"]) == (
        "FY2027 Q3", 2.70, REV, True, "2026-12-10")
    assert q["eps_yoy_pct"] == pytest.approx(35) and q["rev_yoy_pct"] == pytest.approx(10)
    assert q["eps_surprise_pct"] == pytest.approx(14.4, abs=.1)
    assert ef.tick(NOW) is False                               # the same headline is read once


def test_it_never_enters_the_record(wire):
    say, _ = wire
    say(FULL)
    ef.tick(NOW)
    assert snap.get(ei._KIND, "ZZQA")[0] == record()


def test_it_goes_when_the_record_has_the_quarter(wire):
    say, shown = wire
    say(FULL)
    ef.tick(NOW)
    row = {"fiscal_year": 2027, "fiscal_quarter": 3, "eps_actual": 2.71, "revenue_actual": None}
    snap.put(ei._KIND, "ZZQA", record(quarters=[row]), 900)
    ef.tick(NOW + 60)
    assert "ZZQA" in shown()                                   # the record has half of it
    snap.put(ei._KIND, "ZZQA", record(quarters=[{**row, "revenue_actual": REV}]), 900)
    ef.tick(NOW + 120)
    assert shown() == {}


def test_its_time_and_figures_are_kept_after_the_record_answers_them(wire):
    """2026-12-14: the board read no newswire time for any of 21 reporters: each print left the list
    when the vendor's quarter arrived, and its time went with it."""
    say, shown = wire
    say(FULL)
    ef.tick(NOW)
    row = {"fiscal_year": 2027, "fiscal_quarter": 3, "eps_actual": 2.71, "revenue_actual": REV}
    snap.put(ei._KIND, "ZZQA", record(quarters=[row]), 900)
    ef.tick(NOW + 120)
    assert shown() == {}
    log = snap.get(ef._LOG_KIND, ef._KEY)[0]["ZZQA"]
    assert (log["at"], log["label"], log["eps"], log["rev"]) == (NOW, "FY2027 Q3", 2.70, REV)
    assert (log["answered"], log["record_eps"], log["record_rev"]) == (NOW + 120, 2.71, REV)
    assert ef.times() == {"ZZQA": NOW}


def test_it_never_outstays_its_welcome(wire):
    say, shown = wire
    say(FULL)
    ef.tick(NOW)
    ef.tick(NOW + ef.KEEP_S + 1)
    assert shown() == {}


def test_a_second_headline_fills_what_the_first_left_out(wire):
    say, shown = wire
    say(EPS_LINE)
    ef.tick(NOW)
    assert shown()["ZZQA"]["revenue_actual"] is None
    say("ZZQA Q3 EPS $2.70 vs $2.36 est, Revenue $550M vs $540M est", at=NOW + 30)
    ef.tick(NOW + 30)
    assert shown()["ZZQA"]["revenue_actual"] == REV


def test_headlines_that_disagree_cancel_out(wire):
    say, shown = wire
    say(FULL)
    say("ZZQA Q3 EPS $1.95 vs $2.36 est", at=NOW + 30)
    ef.tick(NOW + 30)
    assert shown()["ZZQA"]["eps_actual"] is None and shown()["ZZQA"]["revenue_actual"] == REV
    say(FULL, at=NOW + 60)
    ef.tick(NOW + 60)
    assert shown()["ZZQA"]["eps_actual"] is None               # and stay out


@pytest.mark.parametrize("source", ["TX-Filings", "TX-PressRelease"])
def test_only_the_desk_s_own_lines_are_read(wire, source):
    say, shown = wire
    say(FULL, source=source)
    ef.tick(NOW)
    assert shown() == {}


def test_a_restart_picks_up_where_it_was(wire, monkeypatch):
    say, shown = wire
    say(FULL)
    ef.tick(NOW)
    monkeypatch.setattr(ef, "_state", {"seq": None, "map": {}})
    ef.tick(NOW + 600)
    assert "ZZQA" in shown()


def test_off_means_off(wire, monkeypatch):
    say, shown = wire
    say(FULL)
    ef.tick(NOW)
    monkeypatch.setenv("EARNINGS_FLASH_ENABLED", "0")
    assert shown() == {} and ef.tick(NOW) is False


def test_no_news_service_is_no_error(wire, monkeypatch, tmp_path):
    monkeypatch.setenv("TXN_DB_PATH", str(tmp_path / "none.db"))
    ef.tick(NOW)
    assert not (tmp_path / "none.db").exists()


# ── the second wire: Wall St Engine's posts, from the tweet store ──────────
@pytest.fixture
def posts(wire, tmp_path, monkeypatch):
    say, shown = wire
    path = str(tmp_path / "tweets.db")
    monkeypatch.setenv("TWEET_DB_PATH", path)
    cn = sqlite3.connect(path)
    cn.execute("CREATE TABLE tweets (id TEXT PRIMARY KEY, author_handle TEXT, text TEXT, created_at INTEGER, "
               "is_retweet INTEGER DEFAULT 0)")
    n = [0]

    def post(text, handle="WallStEngine", at=NOW, retweet=0):
        n[0] += 1
        cn.execute("INSERT INTO tweets VALUES (?,?,?,?,?)", (str(n[0]), handle, text, int(at), retweet))
        cn.commit()
    yield say, post, shown
    cn.close()


WSE = ("ZZQA CORP $ZZQA Q3\u201927 EARNINGS HIGHLIGHTS\n\n\U0001f539 Revenue: $550.0M (Est. $540.0M) \U0001f7e2\n"
       "\U0001f539 Adj. EPS: $2.70 (Est. $2.36) \U0001f7e2")


def test_a_wall_st_engine_post_becomes_a_preliminary_quarter(posts):
    say, post, shown = posts
    post(WSE)
    assert ef.tick(NOW) is True
    q = shown()["ZZQA"]
    assert (q["label"], q["eps_actual"], q["revenue_actual"], q["preliminary"]) == ("FY2027 Q3", 2.70, REV, True)
    assert ef.tick(NOW) is False                               # a post is read once


def test_a_post_names_its_company_by_cashtag_only(posts):
    say, post, shown = posts
    post(WSE.replace("$ZZQA ", ""))                            # "ZZQA CORP" alone is not read as a symbol
    post(WSE, handle="SomeoneElse")                            # nor anyone else's post
    post(WSE, retweet=1)                                       # nor a repost
    ef.tick(NOW)
    assert "ZZQA" not in shown()


def test_the_two_wires_that_disagree_cancel_the_figure(posts):
    say, post, shown = posts
    say(FULL)
    post(WSE.replace("$2.70", "$2.90"))
    ef.tick(NOW)
    q = shown()["ZZQA"]
    assert q["eps_actual"] is None and q["revenue_actual"] == REV


def test_each_post_is_read_once_not_every_ten_seconds(posts, monkeypatch):
    say, post, shown = posts
    post(WSE)
    reads = []
    real = ef.read
    monkeypatch.setattr(ef, "read", lambda part: reads.append(part) or real(part))
    ef.tick(NOW)
    n = len(reads)
    ef.tick(NOW + 10)
    ef.tick(NOW + 20)
    assert n >= 1 and len(reads) == n
