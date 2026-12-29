"""A class share is written BRK-B in the lists and BRK.B in the market's day.

2026-12-29: the monthly refresh looked for the first alone, so Berkshire Hathaway, Brown-Forman, Moog, Greif, Crawford and
Biglari were "delisted" every month: the S&P 500 had 501 names, the S&P 100 no Berkshire, and a scan for S&P 500 stocks left
both out.

And the same day: the index lists were read on the first of a month alone, so what joined the S&P 500 on December 2, 4 and 21
was no member here, and what left still was.
"""
import json
import time
from datetime import date

import pytest

from api.services import index_constituents as ic
from api.services import watchlist_prebuilt as wp
from api.services import watchlist_prebuilt_refresh as wr

DAY = {"AAPL": 900.0, "BRK.B": 500.0, "MSFT": 700.0, "BF.B": 20.0, "SPY": 990.0, "KO": 100.0}


@pytest.fixture
def lists(monkeypatch, tmp_path):
    committed = [{"name": "S&P 500", "desc": "", "category": "UCT Index Components",
                  "tickers": ["AAPL", "BRK-B", "MSFT", "BF-B", "KO", "GONE", "OLD-A"]},
                 {"name": "Insurers", "desc": "", "category": "x", "tickers": ["BRK-B", "GONE", "OLD-A"]}]
    monkeypatch.setattr(wp, "_load_committed", lambda: committed)
    monkeypatch.setattr(wp, "_OVERLAY_PATH", str(tmp_path / "overlay.json"))
    monkeypatch.setattr(wp, "served_delisted", lambda sym: False)
    monkeypatch.setattr(wr, "_key", lambda: "k")
    monkeypatch.setattr(wr, "_MIN_LIQUID", 1)
    monkeypatch.setattr(wr, "_MIN_ALIVE", 1)
    monkeypatch.setattr(wr, "_grouped_recent_days", lambda key, days: [("2026-12-28", DAY), ("2026-12-24", {"KO": 1.0})])
    monkeypatch.setattr(wr, "_paginate", lambda url, key, cap=400: [{"ticker": "SPY", "name": "SPDR S&P 500"}])
    monkeypatch.setattr(ic, "fetch_index_lists", lambda: {})
    return lambda: {row["name"]: row["tickers"] for row in wp._load_lists()}


def test_a_class_share_that_trades_is_not_delisted_and_one_that_does_not_is(lists):
    assert wr.refresh_prebuilt_lists(apply=False)["delisted"] == ["GONE", "OLD-A"]
    assert lists() == {"S&P 500": ["AAPL", "BRK-B", "MSFT", "BF-B", "KO"], "Insurers": ["BRK-B"]}


def test_an_index_lists_class_shares_stand_where_their_trading_puts_them(lists, monkeypatch):
    monkeypatch.setattr(ic, "fetch_index_lists", lambda: {"S&P 500": ["BF-B", "KO", "BRK-B", "AAPL", "MSFT", "OLD-A"]})
    wr.refresh_prebuilt_lists(apply=False)
    assert json.load(open(wp._OVERLAY_PATH, encoding="utf-8"))["index_constituents"] == {"s&p 500": ["AAPL", "MSFT", "BRK-B", "KO", "BF-B"]}
    assert lists()["S&P 500"] == ["AAPL", "MSFT", "BRK-B", "KO", "BF-B"]


def test_a_file_from_before_the_refresh_knew_says_nothing_about_class_shares(lists):
    """The refresh runs on the first of a month: the lists are right again when the server starts."""
    json.dump({"delisted": ["BRK-B", "BF-B", "GONE"]}, open(wp._OVERLAY_PATH, "w", encoding="utf-8"))
    assert lists() == {"S&P 500": ["AAPL", "BRK-B", "MSFT", "BF-B", "KO", "OLD-A"], "Insurers": ["BRK-B", "OLD-A"]}
    json.dump({"delisted": ["BRK-B", "GONE"], "class_shares_looked_up": True}, open(wp._OVERLAY_PATH, "w", encoding="utf-8"))
    assert lists()["Insurers"] == ["OLD-A"], "a refresh that looked both ways is believed"


def overlay(**kept):
    if kept:
        json.dump(kept, open(wp._OVERLAY_PATH, "w", encoding="utf-8"))
    return json.load(open(wp._OVERLAY_PATH, encoding="utf-8"))


def test_who_is_in_an_index_is_read_every_day_and_the_ranking_made_on_the_first(lists, monkeypatch):
    seeded, ranked = [], []
    monkeypatch.setattr(wp, "seed_prebuilt_watchlists", lambda: seeded.append(lists()["S&P 500"]))
    monkeypatch.setattr(wr, "_paginate", lambda url, key, cap=400: ranked.append(url) or [{"ticker": "SPY", "name": "SPDR S&P 500"}])
    monkeypatch.setattr(ic, "fetch_index_lists", lambda: {"S&P 500": ["KO", "MSFT", "AAPL"]})
    long_ago = time.time() - 20 * 86400
    before = overlay(liquid_ranking=["QQQ", "GLD"], delisted=["MSFT"], updated_at=long_ago, members_at=long_ago,
                     index_constituents={"s&p 500": ["AAPL", "OLD-A"], "dow 30": ["KO"]})
    wr.run_scheduled_refresh(today=date(2026, 12, 29))
    now = overlay()
    assert now["index_constituents"] == {"s&p 500": ["AAPL", "MSFT", "KO"], "dow 30": ["KO"]} and now["delisted"] == ["GONE", "OLD-A"]
    assert seeded == [["AAPL", "MSFT", "KO"]] and time.time() - now["members_at"] < 60
    assert ranked == [] and now["liquid_ranking"] == before["liquid_ranking"] and now["updated_at"] == long_ago
    assert wr.overlay_age_days() == pytest.approx(20, abs=0.01) and wr.overlay_age_days("members_at") < 0.01

    wr.run_scheduled_refresh(today=date(2027, 1, 1))
    assert len(ranked) == 1 and overlay()["liquid_ranking"] == ["SPY"] and wr.overlay_age_days() < 0.01


def test_a_day_that_brought_no_lists_keeps_the_ones_we_have(lists, monkeypatch):
    kept = {"liquid_ranking": ["QQQ"], "updated_at": 5.0, "members_at": 7.0, "index_constituents": {"s&p 500": ["AAPL"]}}

    def refused():
        raise OSError("no answer")
    for nothing in (dict, refused):
        overlay(**kept)
        monkeypatch.setattr(ic, "fetch_index_lists", nothing)
        assert wr.refresh_prebuilt_lists(apply=False, rank=False)["ok"]
        assert {k: overlay()[k] for k in kept} == kept, "and the next start asks again"
    monkeypatch.setattr(ic, "fetch_index_lists", lambda: {"S&P 500": ["KO"]})
    overlay(delisted=[])                                       # no ranking yet: the members do not wait for it, and it stays due
    assert wr.refresh_prebuilt_lists(apply=False, rank=False)["ok"] and wr.overlay_age_days() is None and wr.overlay_age_days("members_at") < 0.01
    overlay(**kept)
    monkeypatch.setattr(wr, "_MIN_ALIVE", 1000)                # a market day with six names in it is no market day
    assert not wr.refresh_prebuilt_lists(apply=False, rank=False)["ok"] and overlay()["index_constituents"] == kept["index_constituents"]


@pytest.mark.parametrize("ranked, read, asks", [(None, None, True), (31, 0.1, True), (31, 31, True), (12, 0.9, None), (12, 1.1, False), (12, None, False)])
def test_a_server_that_was_starting_at_six_reads_the_members_when_it_is_up(lists, monkeypatch, ranked, read, asks):
    """`asks`: True the whole refresh, False the members alone, None nothing."""
    asked, now = [], time.time()
    monkeypatch.setattr(wr, "refresh_prebuilt_lists", lambda apply=True, rank=True: asked.append((apply, rank)))
    overlay(**{mark: now - days * 86400 for mark, days in (("updated_at", ranked), ("members_at", read)) if days is not None}, delisted=[])
    wr.maybe_startup_catchup()
    assert asked == ([] if asks is None else [(True, asks)])


def test_a_scan_for_the_index_finds_them(lists):
    from api.services.screener.context_joins import read_index_flags
    json.dump({"delisted": ["BRK-B", "BF-B", "GONE"]}, open(wp._OVERLAY_PATH, "w", encoding="utf-8"))
    flags = read_index_flags(["BRK-B", "BF.B", "aapl", "GONE", "BF"])          # (some of our rows write the class with a dot)
    assert {t: f["index_sp500"] for t, f in flags.items()} == {"BRK-B": True, "BF.B": True, "AAPL": True, "GONE": False, "BF": False}


def test_a_share_class_gets_its_figures_under_either_spelling():
    """Lennar B, McCormick's voting shares and six more stand with a dot in our list, and had no short interest, no ownership
    and no report date."""
    from api.services.screener.snapshot_builder import _read_market_source as read
    asked, held = [], {"LEN-B": {"short_ratio": 4.0, "beta": 1.4}, "LEN.B": {"short_ratio": None, "beta": 1.5, "inst_pct": 30.0},
                       "MKC-V": {"beta": 0.7}, "AAPL": {"beta": 1.1}, "GEF.B": {"beta": 0.9}}

    def reader(targets, failures=None):
        asked.append(targets)
        return {t: held[t] for t in targets if t in held}
    ours = ["AAPL", "LEN.B", "MKC.V", "GEF.B", "BRK-B"]
    got = read("x", reader, ours)
    assert {t: got.get(t) for t in ours} == {"AAPL": {"beta": 1.1}, "LEN.B": {"short_ratio": 4.0, "beta": 1.5, "inst_pct": 30.0},
                                            "MKC.V": {"beta": 0.7}, "GEF.B": {"beta": 0.9}, "BRK-B": None}
    assert asked == [[*ours, "LEN-B", "MKC-V", "GEF-B"]] and held["LEN.B"]["short_ratio"] is None      # a source's own copy is not written to
    plain = ["AAPL", "BRK-B"]
    assert read("x", reader, plain) == {"AAPL": {"beta": 1.1}} and asked[-1] is plain
