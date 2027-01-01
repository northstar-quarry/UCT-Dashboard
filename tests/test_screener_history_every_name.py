"""A past day holds every name the Screener lists (12-29). Until then a rebuilt day held the 3,639 names of an old list: no
SpaceX, one small company in ten, 222 funds.

The whole rebuild (`asof_backfill.run`) runs here in one process over a small market of its own: what a day has stored stays,
the names it lacks are built, and what is ranked across the day is ranked again. api/services/screener/asof_backfill.py."""
import datetime
import json
import logging
import math
import multiprocessing
import os
import sqlite3
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor

import pytest

from api.services.screener import asof_archive as h
from api.services.screener import asof_backfill as B
from api.services.screener import asof_columns as AC
from api.services.screener import asof_dividends
from api.services.screener import asof_money
from api.services.screener import asof_scan
from api.services.screener import asof_supervisor as sup
from api.services.screener import asof_traded
from api.services.screener import earnings_history as EH
from tests.test_screener_history_durable import FakeR2

OLD, NEW, FUND, LATE = ("OLDA", "OLDB"), "NEWC", "FUND", "LATE"
ALL = {*OLD, NEW, FUND, LATE}


def _weekdays(n, start=datetime.date(2024, 1, 1)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(int(d.strftime("%Y%m%d")))
        d += datetime.timedelta(days=1)
    return out


DAYS = _weekdays(330)
S1, S2, S3, NIGHT = DAYS[-4:]
SLOPE = {"SPY": 1.0005, "RSP": 1.0004, "OLDA": 1.002, "OLDB": 0.9995, "NEWC": 1.003, "FUND": 1.0008, "LATE": 1.001}


def _series(t):
    out, p = [], 20.0 + len(t)
    for i, d in enumerate(DAYS):
        p *= SLOPE[t] * (1 + 0.01 * math.sin(i / (5 + len(t) + ord(t[-1]) % 7)))
        if t != "LATE" or i >= len(DAYS) - 90:
            out.append({"t": d, "o": p * 0.995, "h": p * 1.015, "l": p * 0.985, "c": p, "v": 1_000_000.0 + 1000 * (i % 17)})
    return out


BARS = {t: _series(t) for t in SLOPE}


class _Here:
    """The process pool, one task at a time in this process."""
    lock = threading.RLock()

    def __init__(self, *a, **k):
        pass

    def submit(self, fn, *a, **k):
        f = Future()
        with self.lock:
            try:
                f.set_result(fn(*a, **k))
            except Exception as e:                                     # noqa: BLE001
                f.set_exception(e)
        return f

    def map(self, fn, *its):
        return [fn(*a) for a in zip(*its)]

    def shutdown(self, **k):
        pass


@pytest.fixture
def market(tmp_path, monkeypatch):
    from api.services import bars_sqlite, cap_universe, massive
    from api.services.screener import asof_mcap, rs_history, screener_universe
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(tmp_path / "days"))
    monkeypatch.setenv("EARNINGS_HISTORY_DB", str(tmp_path / "earnings.db"))
    r2 = FakeR2()
    r2.install(monkeypatch)
    monkeypatch.setattr(h, "_r2_configured", lambda: True)
    monkeypatch.setattr(h, "_LOADED", {})
    con = sqlite3.connect(":memory:", check_same_thread=False)
    con.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, c REAL)")
    con.executemany("INSERT INTO ohlcv VALUES (?, 'D', ?, ?)", [(t, b["t"], b["c"]) for t, v in BARS.items() for b in v])
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: con)
    bars = {t: [dict(b) for b in v] for t, v in BARS.items()}
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: bars.get(t, []))
    monkeypatch.setattr(asof_scan, "_BLOCK", {})
    monkeypatch.setattr(asof_scan, "_vv_context", lambda: None)
    monkeypatch.setattr(AC, "_fund_symbols", lambda: [])
    monkeypatch.setattr(rs_history, "default_bars_reader", lambda t, n, to: [
        (b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars.get(t, []) if b["t"] <= to][-n:])
    monkeypatch.setattr(rs_history, "default_etf_tickers", lambda: {"SPY", "FUND"})
    monkeypatch.setattr(rs_history, "ranking_universe", lambda: set(bars) - {"SPY", "RSP"})
    monkeypatch.setattr(cap_universe, "symbols", lambda: set(OLD))
    monkeypatch.setattr(screener_universe, "symbols", lambda: list(OLD))
    monkeypatch.setattr(screener_universe, "types", lambda: {})
    monkeypatch.setattr(asof_mcap, "snapshot", lambda names: None)
    monkeypatch.setattr(B, "ProcessPoolExecutor", _Here)
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [] for t in names})
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {})
    monkeypatch.setattr(B, "_FACTS", {})
    asked, traded, filings = [], {}, {}
    monkeypatch.setattr(B, "_fmp_prefetch", asked.append)
    # that day's closes as they were traded: the chart's, but for the names in `traded` ({TICKER: how many times the chart's})
    monkeypatch.setattr(massive, "get_grouped_daily_closes", lambda day, adjusted=True: pytest.fail("adjusted") if adjusted else {
        t.replace("-", "."): b["c"] * traded.get(t, 1.0) for t, v in bars.items() for b in v if b["t"] == int(day.replace("-", ""))})
    monkeypatch.setattr(asof_traded, "filed_lists", lambda names, whose: filings)
    on_record = {}                                                     # {TICKER: [[ex-date, dollars, special]]}
    monkeypatch.setattr(asof_dividends, "fetch", lambda until: on_record)
    kinds = {"OLDA": "Stock", "OLDB": "Stock", "NEWC": "Stock", "FUND": "ETF", "LATE": "Stock"}
    h.publish(NIGHT, {t: {"price": 1.0, "security_type": k, "ipo_date": "2024-12-01" if t == "LATE" else "2001-01-02"}
                      for t, k in kinds.items()}, "nightly")
    h.write_index("nightly", {str(NIGHT): {"n": 5, "at": 1.0}})

    class M:
        store, series, statements, paid, filings_list, prices, dividends = r2, bars, asked, traded, filings, con, on_record

        @staticmethod
        def run(**kw):
            h._LOADED.clear()
            return B.run(S1, NIGHT, **{**dict(workers=1, block=0, max_sessions=None, force=False, dry_run=False, upload=True,
                                              rank_from_ibd=True, keep_local=False), **kw})

        @staticmethod
        def as_it_was(monkeypatch):
            """The days as the rebuild before this one left them: the old list's names, at version 3."""
            with monkeypatch.context() as m:
                m.setattr(AC, "ROW_VERSION", 3)
                m.setattr(B, "todays_names", lambda strict: {t: {"security_type": None, "is_etf": None} for t in OLD})
                assert M.run()["written"] == 3

        @staticmethod
        def day(s):
            return h.Session(r2.objs[h.session_key(s)])

        @staticmethod
        def change(s, how, source="backfill", version=3):
            rows = B.rows_of(M.day(s))
            how(rows)
            r2.objs[h.session_key(s)] = h.encode_session(s, rows, source, version)

        @staticmethod
        def index(src="backfill"):
            return json.loads(r2.objs[h.INDEX_KEYS[src]].decode())["sessions"]

        @staticmethod
        def set_index(which, s, **kw):
            entries = M.index(which)
            entries[str(s)] = {**entries.get(str(s), {}), **kw}
            r2.objs[h.INDEX_KEYS[which]] = json.dumps({"sessions": entries}).encode()
            import os
            for name in os.listdir(h.cache_dir()):
                if name.endswith(".json"):
                    os.remove(os.path.join(h.cache_dir(), name))
    return M


# ── what a day holds ────────────────────────────────────────────

def test_a_day_gets_every_name_and_keeps_what_it_had(market, monkeypatch):
    market.as_it_was(monkeypatch)
    assert market.day(S2).tickers == sorted(OLD) and market.index()[str(S2)]["v"] == 3
    market.change(S2, lambda rows: rows["OLDA"].update(rsi14=12.5))        # a mark no new build would make
    got = market.run()
    assert got["written"] == 3 and got["rows"] == 15
    for s in (S1, S2, S3):
        day = market.day(s)
        assert set(day.tickers) == ALL and day.source == "backfill" and day.version == AC.ROW_VERSION
        assert market.index()[str(s)]["v"] == AC.ROW_VERSION and market.index()[str(s)]["n"] == 5
    rows = B.rows_of(market.day(S2))
    assert rows["OLDA"]["rsi14"] == pytest.approx(12.5)
    assert rows["NEWC"]["price"] == pytest.approx(market.series["NEWC"][DAYS.index(S2)]["c"], rel=1e-5)
    # what the old rows lacked is on all of them
    assert all("pct_vs_10wk" in rows[t] for t in ALL)


def test_a_place_among_fewer_names_does_not_stay(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S1, lambda rows: rows["OLDA"].update(rating_eps=99.0, rs_rating_ibd=1.0, rs_rating_pos=1.0, rs_rating_pos_n=2.0))
    market.run()
    row = B.rows_of(market.day(S1))["OLDA"]
    assert "rating_eps" not in row                                           # it has no earnings: 99 came from the old day alone
    assert row["rs_rating_ibd"] > 1.0 and row.get("rs_rating_pos_n") != 2.0


def test_the_ratings_rank_the_curated_names_and_the_larger_companies_alone(market, monkeypatch):
    seen = {}
    monkeypatch.setattr(AC, "rated", lambda rows, curated: seen.update(curated=curated) or set(rows))
    market.run()
    assert seen["curated"] == set(OLD)


def test_a_ticker_used_again_is_rated_by_its_own_chart(market, monkeypatch):
    """GOLD was Barrick's ticker and is another company's now. The store has Barrick's prices under it, the chart its own: its row was
    made from the chart and its rating from the store (2027-01-01), in a run for all names and in one for some."""
    from api.services.screener import rs_history
    read, asked = rs_history.default_bars_reader, {}
    monkeypatch.setattr(rs_history, "default_bars_reader", lambda t, n, to: [
        (b[0], *(x * 1.01 ** i for x in b[1:5]), b[5]) for i, b in enumerate(read(t, n, to))] if t == "OLDB" else read(t, n, to))
    chart = asof_scan.served_daily
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: asked.update({t: asked.get(t, 0) + 1}) or chart(t))

    def told(s):
        return {t: r["rs_rating_score"] for t, r in B.rows_of(market.day(s)).items()}

    def right(s):
        return {t: pytest.approx(rs_history.ibd_score([b["c"] for b in market.series[t] if b["t"] <= s][-rs_history.READ_BARS:]), rel=1e-5)
                for t in ALL}
    market.run()
    assert all(told(s) == right(s) for s in (S1, S2, S3))
    assert max(n for t, n in asked.items() if t in ALL) == 1                 # from the store once, for the rows and the ratings together
    asked.clear()
    market.run(only={"OLDA"}, block=1)
    assert all(told(s) == right(s) for s in (S1, S2, S3))
    assert max(n for t, n in asked.items() if t in ALL) == 1


def test_a_name_outside_the_ranked_population_has_no_rating_and_moves_none(market, monkeypatch):
    from api.services.screener import rs_history
    monkeypatch.setattr(rs_history, "ranking_universe", lambda: {*OLD, LATE})
    market.run()
    got = {t: r.get("rs_rating_ibd") for t, r in B.rows_of(market.day(S3)).items()}
    assert got[NEW] is None and got["OLDA"] == 99 and got["OLDB"] == 33       # the best and the last of three


def test_before_its_chart_begins_a_ticker_is_rated_by_its_former_owners_prices(tmp_path, monkeypatch):
    """The row of the former owner stays on the days before the chart begins, and its rating with it. No window holds both."""
    from api.services.screener import rs_history
    chart = [dict(b) for b in BARS["OLDB"][200:]]
    store = [(d, *(3 * 1.01 ** i,) * 4, 1e6) for i, d in enumerate(DAYS)]
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: chart if t == "GOLD" else [])
    monkeypatch.setattr(rs_history, "default_bars_reader", lambda t, n, to: [b for b in store if b[0] <= to][-n:])
    series = B._w_rs_series(["GOLD", "GONE"], DAYS[-1], 320, str(tmp_path), 0)

    def rated(i):
        return {t: (r["bars"], r["score"]) for t, r in B.ratings_at(series, set(), DAYS[i]).items()}
    own, his = [b["c"] for b in chart], [b[4] for b in store]
    at = lambda closes: (len(closes), None if len(closes) < 64 else pytest.approx(rs_history.ibd_score(closes), abs=1e-5))
    assert rated(199) == {"GOLD": at(his[:200]), "GONE": at(his[10:200])}    # the store is read 320 bars deep
    assert rated(200)["GOLD"] == at(own[:1]) and rated(262)["GOLD"] == at(own[:63])
    assert rated(329) == {"GOLD": at(own), "GONE": at(his[60:])}


def test_a_fund_only_the_list_knows_is_not_ranked_among_the_stocks(market, monkeypatch):
    """The machine that builds the past has no Screener table: it knew 101 of the 5,798 funds and ranked the rest as stocks."""
    from api.services.screener import rs_history

    def ranks():
        return {t: (r.get("rs_rank"), r.get("rs_rating_ibd"), r.get("rs_rating_3m")) for t, r in B.rows_of(market.day(S3)).items()}
    market.run()
    known = ranks()
    assert all(known[t][0] is not None for t in ("OLDA", "OLDB", "NEWC"))
    monkeypatch.setattr(rs_history, "default_etf_tickers", lambda: {"SPY"})
    market.run(force=True)
    assert ranks() == known


def test_a_kept_day_says_what_a_day_built_from_nothing_says(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.run()
    kept = {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}
    market.run(force=True)
    for s in (S1, S2, S3):
        new = B.rows_of(market.day(s))
        assert set(new) == set(kept[s])
        for t in new:
            assert kept[s][t] == new[t], (s, t, {c for c in {**kept[s][t], **new[t]} if kept[s][t].get(c) != new[t].get(c)})
    assert {"rs_rating_ibd", "rs_rank", "price", "pct_vs_40wk", "rs_rating_chg_20"} <= set(kept[S3]["OLDA"])


def _some_names(market, monkeypatch):
    """The days as rebuilt, then: a mark on every row; sizes that a run over all names would change (OLDA by both numbers of shares, LATE as a
    note of OLDA's company, NEWC as too large for what is traded); and OLDB's and OLDA's charts at twice the price."""
    night = {"OLDA": {"price": 10.0, "market_cap": 1e10}, "OLDB": {"price": 10.0, "market_cap": 1e10}, "NEWC": {"price": 10.0}, "LATE": {"price": 25.0}}
    h.publish(NIGHT, {**{t: {"security_type": "Stock", **r} for t, r in night.items()}, "FUND": {"price": 1.0, "security_type": "ETF"}}, "nightly")

    def filed(tickers, filed_by=None):
        if filed_by is not None:
            filed_by.update({t: 7 for t in tickers if t in ("OLDA", "LATE")})
        return {}
    monkeypatch.setattr(B, "_w_fund_metrics", filed)
    market.run()
    marks = {"OLDA": {"market_cap": 1e9, "shares_outstanding": 1e9}, "LATE": {"market_cap": 7e9}, "NEWC": {"market_cap": 6e10, "dollar_vol_30d": 1e5}}
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(rsi14=12.5, **marks.get(t, {})) for t in ALL], version=AC.ROW_VERSION)
    for t in OLD:
        for b in market.series[t]:
            b.update({c: b[c] * 2 for c in "ohlc"})
    return {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}


def _own(row):
    """A row without what is worked out across the whole day: that moves for everyone when one of them does."""
    row = dict(row)
    AC.unrank(row)
    return row


def test_some_names_are_built_anew_and_the_others_rows_stay(market, monkeypatch):
    before = _some_names(market, monkeypatch)
    at = {s: market.index()[str(s)]["at"] for s in before}
    assert market.run(only={"OLDB"})["written"] == 3
    for s, was in before.items():
        day = market.day(s)
        rows = B.rows_of(day)
        assert set(rows) == ALL and day.version == AC.ROW_VERSION and market.index()[str(s)]["at"] > at[s]
        assert rows["OLDB"]["price"] == pytest.approx(2 * was["OLDB"]["price"], rel=1e-5) and rows["OLDB"]["rsi14"] != 12.5
        assert {t: _own(rows[t]) for t in ALL - {"OLDB"}} == {t: _own(was[t]) for t in ALL - {"OLDB"}}, s
        assert rows["OLDA"]["rs_rating_ibd"] > 0 and rows["OLDB"]["rs_rating_ibd"] > 0
    # whatever its row holds: the price may be the chart's still, and another number put right since
    for s in before:
        market.change(s, lambda rows: rows["OLDB"].update(rsi14=12.5), version=AC.ROW_VERSION)
    assert market.run(only={"OLDB"})["written"] == 3
    assert all(B.rows_of(market.day(s))["OLDB"]["rsi14"] != 12.5 for s in before)


def test_a_run_for_some_names_leaves_the_others_their_grade(market, monkeypatch):
    """⚰️ 2026-12-30: the Acc/Dis grade ranks a ratio no file keeps. A run for 459 names had it of those alone, and took the grade
    off the 3,400 other stocks of every day from 2025-11-05 on."""
    _some_names(market, monkeypatch)
    seen, ranked = {}, AC.session_pass

    def ranking(session, rows, *a):
        seen[session] = {t: r.get(AC.ACCDIS_RATIO) for t, r in rows.items()}
        ranked(session, rows, *a)
    monkeypatch.setattr(AC, "session_pass", ranking)
    asked, read = [], asof_scan.served_daily
    with monkeypatch.context() as m:
        m.setattr(asof_scan, "served_daily", lambda t: asked.append(t) or read(t))
        market.run(only={"OLDB"}, block=1)
    assert sorted(t for t in asked if t in ALL) == sorted(ALL), "three blocks, and every chart read once"
    by_some = dict(seen)
    assert set(by_some) == {S1, S2, S3} and all(set(of) == ALL and None not in of.values() for of in by_some.values())
    for s in by_some:
        grade = {t: r.get("accdis") for t, r in B.rows_of(market.day(s)).items()}
        assert grade.pop("FUND") is None and all(g in tuple("ABCDE") for g in grade.values()), (s, grade)
    # by the last 66 closes to that day, no later one
    bars = [b for b in market.series["OLDA"] if b["t"] <= S1]
    assert by_some[S1]["OLDA"] == pytest.approx(AC.ratio(bars[-66:])[AC.ACCDIS_RATIO])
    seen.clear()
    monkeypatch.setattr(AC, "ROW_VERSION", AC.ROW_VERSION + 1)                # every row a stored one: the run over all names
    market.run()
    assert seen == by_some


def test_a_run_for_some_names_soon_after_a_day_leaves_the_others_their_grade(market, monkeypatch):
    """⚰️ 2026-12-31: a day built within `SETTLED_S` of its session is built again as a whole by a run over all names. A run for some
    took it for such a day too, asked nobody for the others' ratio, and from 2026-09-22 on 380 of 3,700 stocks had a grade."""
    _some_names(market, monkeypatch)
    was = {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}
    for s in was:
        market.set_index("backfill", s, at=B._noon(s) + AC.SETTLED_S / 2)
    market.run(only={"OLDB"})
    for s in was:
        now = B.rows_of(market.day(s))
        assert set(now) == ALL and all(now[t]["accdis"] in tuple("ABCDE") for t in ALL - {"FUND"}), (s, {t: r.get("accdis") for t, r in now.items()})
        assert all(_own(now[t]) == _own(was[s][t]) for t in ALL - {"OLDB"}), "their rows stay"
        assert now["OLDB"]["price"] == pytest.approx(2 * was[s]["OLDB"]["price"])


def test_the_others_are_asked_for_on_the_days_that_have_them(market, monkeypatch):
    """A name whose chart cannot be read, or has no such day, costs nobody else the grade."""
    _some_names(market, monkeypatch)
    market.change(S1, lambda rows: rows.pop("LATE"), version=AC.ROW_VERSION)
    market.series["OLDA"][:] = [b for b in market.series["OLDA"] if b["t"] != S2]
    read = asof_scan.served_daily
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: 1 / 0 if t == "NEWC" else read(t))
    market.run(only={"OLDB"})
    got = {s: {t: r.get("accdis") for t, r in B.rows_of(market.day(s)).items()} for s in (S1, S2, S3)}
    assert "LATE" not in got[S1] and all(got[s]["LATE"] for s in (S2, S3))
    assert got[S1]["OLDA"] and got[S2]["OLDA"] is None and got[S3]["OLDA"] and all(got[s]["NEWC"] is None and got[s]["OLDB"] for s in got)


#: What the table of reports gives a row.
TOLD = ("next_earnings_date", "days_to_earnings", "earnings_session", "report_reaction_pct", "post_earn_drift_5d")


def test_a_run_for_some_names_tells_the_others_of_their_reports(market, monkeypatch):
    """⚰️ 2026-12-31: the reaction to the last report is a column younger than the rows a day held. On June 16, 2025 the 1,040 names
    added had one and none of the 2,500 larger ones; and ACV Auctions, a name of the old list, had no next report at all."""
    _some_names(market, monkeypatch)
    iso, at = lambda d: f"{str(d)[:4]}-{str(d)[4:6]}-{str(d)[6:]}", len(DAYS) - 20          # noqa: E731
    # OLDA: a report a month ago, up an eighth on the session after it, and one on S2. Its rows know of neither, one has the drift of a third.
    # NEWC: one six weeks ago, its next only in the night's calendar, and four days of its chart at 26 times the price
    EH.write({"OLDA": [(iso(DAYS[at]), "amc"), (iso(S2), "bmo")], "NEWC": [(iso(DAYS[-30]), "amc")]}, EH.db_path())
    for b in market.series["OLDA"][at + 1:]:
        b.update({c: b[c] * 1.125 for c in "ohlc"})
    for b in market.series["NEWC"][-14:-10]:
        b.update({c: b[c] * 26 for c in "ohlc"})
    night = B.rows_of(market.day(NIGHT))
    night["NEWC"].update(next_earnings_date="2025-05-01", earnings_session="bmo")
    h.publish(NIGHT, night, "nightly")
    for s in (S1, S2, S3):
        market.change(s, lambda rows: (rows["LATE"].update(days_to_earnings=44.0, post_earn_drift_5d=3.5), rows["OLDA"].update(post_earn_drift_5d=9.9)), version=AC.ROW_VERSION)
    market.run(only={"OLDB"})
    got = {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}
    told = lambda s, t: {c: got[s][t].get(c) for c in TOLD}                  # noqa: E731
    close = {b["t"]: b["c"] for b in market.series["OLDA"]}
    took, went = (close[DAYS[b]] / close[DAYS[a]] - 1 for a, b in ((at, at + 1), (at + 1, at + 6)))
    assert told(S1, "OLDA") == {"next_earnings_date": iso(S2), "days_to_earnings": 1.0, "earnings_session": "bmo",
                                "report_reaction_pct": pytest.approx(100 * took, abs=.01), "post_earn_drift_5d": pytest.approx(100 * went, abs=.01)}
    assert told(S2, "OLDA") == {"next_earnings_date": iso(S2), "days_to_earnings": 0.0, "earnings_session": "bmo",
                                "report_reaction_pct": None, "post_earn_drift_5d": None}, "how it takes this one is not known that day"
    assert got[S3]["OLDA"].get("post_earn_drift_5d") is None
    # nothing is read across the seam of a chart that contradicts itself; the calendar is another matter
    day = datetime.date(S3 // 10000, S3 // 100 % 100, S3 % 100)
    assert told(S3, "NEWC") == {"next_earnings_date": "2025-05-01", "days_to_earnings": float((datetime.date(2025, 5, 1) - day).days), "earnings_session": "bmo",
                                "report_reaction_pct": None, "post_earn_drift_5d": None}
    assert all(got[s]["LATE"]["days_to_earnings"] == 44.0 and got[s]["LATE"]["post_earn_drift_5d"] == 3.5 for s in got), "no reports in the table: its row's stay"
    # and a row built anew says the same
    market.run(only={"OLDA", "NEWC"})
    assert {(s, t): {c: B.rows_of(market.day(s))[t].get(c) for c in TOLD} for s in got for t in ("OLDA", "NEWC")} == {(s, t): told(s, t) for s in got for t in ("OLDA", "NEWC")}


def test_a_seam_before_the_report_takes_nothing_from_it(monkeypatch):
    """A chart may have contradicted itself years before: `asof_columns.reported` withholds only what is read across the newest seam."""
    from api.services.screener import technicals
    bars = _series("OLDA")
    reports, last = [(DAYS[-20], "amc")], DAYS[-1]
    whole = AC.reported(bars, reports, last)
    assert whole["report_reaction_pct"] and whole["post_earn_drift_5d"]
    for since, given in ((300, True), (22, True), (15, False)):
        monkeypatch.setattr(technicals, "series_contradicts_itself", lambda b, s=since: (True, s))
        assert AC.reported(bars, reports, last, torn=True) == (whole if given else {"report_reaction_pct": None, "post_earn_drift_5d": None}), since
    monkeypatch.setattr(technicals, "series_contradicts_itself", lambda b: (False, None))           # it had not yet, that day
    assert AC.reported(bars, reports, last, torn=True) == whole
    ahead = AC.reported(bars, [(20250602, "bmo")], last)                     # no report yet: nothing is said of one, so a row keeps what it has
    assert ahead["next_earnings_date"] == "2025-06-02" and not set(ahead) & {"report_reaction_pct", "post_earn_drift_5d"}


def test_some_names_only_on_the_days_that_are_rebuilt(market, monkeypatch):
    """The full run builds the others with every name; a night is nobody's to change; and an index entry alone is no day."""
    _some_names(market, monkeypatch)
    market.set_index("backfill", S1, v=AC.ROW_VERSION - 1)
    market.set_index("backfill", S2, src="nightly")
    files = {s: market.store.objs[h.session_key(s)] for s in (S1, S2, NIGHT)}
    assert market.run(only={"OLDB"})["written"] == 1
    assert {s: market.store.objs[h.session_key(s)] for s in files} == files
    del market.store.objs[h.session_key(S3)]
    assert market.run(only={"OLDB"})["todo"] == 0


def test_a_day_finished_before_it_was_indexed_is_not_built_again(market, monkeypatch):
    """A run that is stopped has written days its index does not name yet. S1's entry is the rebuild's before this one, S2 has none."""
    market.as_it_was(monkeypatch)
    market.run()
    for s in (S1, S2):
        market.change(s, lambda rows: rows["OLDA"].update(rsi14=12.5), version=AC.ROW_VERSION)
    market.set_index("backfill", S1, v=AC.ROW_VERSION - 1, n=2, cols=1)
    entries = market.index()
    del entries[str(S2)]
    market.store.objs[h.INDEX_KEYS["backfill"]] = json.dumps({"sessions": entries}).encode()
    for name in os.listdir(h.cache_dir()):
        if name.endswith(".json"):
            os.remove(os.path.join(h.cache_dir(), name))
    files = {s: market.store.objs[h.session_key(s)] for s in (S1, S2, S3)}
    got = market.run()
    assert got["todo"] == 2 and got["written"] == 2 and got["rows"] == 10
    assert {s: market.store.objs[h.session_key(s)] for s in files} == files
    for s in (S1, S2):
        e = market.index()[str(s)]
        assert (e["v"], e["n"], e["cols"]) == (AC.ROW_VERSION, 5, len(market.day(s).columns)) and e["at"] > time.time() - 60
    assert market.run()["todo"] == 0
    # and beside a day of the same block that is still to be built
    market.change(S3, lambda rows: None, version=AC.ROW_VERSION - 1)
    for s in (S2, S3):
        market.set_index("backfill", s, v=AC.ROW_VERSION - 1)
    assert market.run()["written"] == 2 and {market.index()[str(s)]["v"] for s in (S1, S2, S3)} == {AC.ROW_VERSION}
    # asked for, every day is built anew
    assert market.run(force=True)["written"] == 3 and B.rows_of(market.day(S2))["OLDA"]["rsi14"] != 12.5


def test_CONTROL_a_day_of_the_build_before_is_not_finished(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S2, lambda rows: None, version=AC.ROW_VERSION - 1)
    assert market.run()["rows"] == 15 and set(market.day(S2).tickers) == ALL


def test_an_older_block_that_ends_first_leaves_what_the_newer_one_reads(market, monkeypatch):
    """12-30: twenty days of ratings went with the older block while the days of the newest were still to be put together, and the
    run ended there. Here the days of S3 wait until the block of S2 has said that it is done."""
    ended = threading.Event()

    class Heard(logging.Handler):
        def emit(self, record):
            if f"block {S2}..{S2}" in record.getMessage():
                ended.set()

    class Waits(B._Paced):
        def submit(self, fn, *args):
            if fn is B._w_day and args[0] == S3:
                assert ended.wait(30), "the older block did not end"
            return super().submit(fn, *args)
    heard = Heard(level=logging.INFO)
    B.log.addHandler(heard)
    monkeypatch.setattr(B.log, "level", logging.INFO)
    monkeypatch.setattr(B, "_Paced", Waits)
    left = []
    real = B.shutil.rmtree
    monkeypatch.setattr(B.shutil, "rmtree", lambda path, **k: left.extend(n for n in os.listdir(path) if n.startswith("rs-") and n != "rs-")
                        if os.path.basename(path).startswith("screener_history_") and os.path.isdir(path) else None or real(path, **k))
    try:
        got = market.run(block=1)
    finally:
        B.log.removeHandler(heard)
    assert ended.is_set() and got["written"] == 3
    whole = {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}
    monkeypatch.undo()
    assert all(whole[s]["OLDA"]["rs_rating_chg_20"] is not None for s in whole)
    # nothing newer than the oldest block's first day stays behind; the twenty before it go with the folder
    assert left and all(int(n[3:]) < S1 for n in left)


def test_the_names_of_the_command_line(monkeypatch):
    asked = []
    monkeypatch.setattr(B, "run", lambda *a, **k: asked.append(k["only"]) or {})
    B.main(["--since", "2006-01-03", "--names", "ul, bhp,"])
    B.main(["--since", "2006-01-03"])
    assert asked == [{"UL", "BHP"}, set()]


def test_a_row_whose_price_is_no_longer_the_charts_is_built_anew(market, monkeypatch):
    market.as_it_was(monkeypatch)

    def other_basis(rows):
        rows["OLDB"].update(rsi14=12.5, price=rows["OLDB"]["price"] / 2)                 # a split since
        rows["OLDA"].update(rsi14=12.5, price=rows["OLDA"]["price"] * 1.002)             # a cent of another print
    market.change(S1, other_basis)
    market.run()
    rows = B.rows_of(market.day(S1))
    assert rows["OLDB"]["price"] == pytest.approx(market.series["OLDB"][DAYS.index(S1)]["c"], rel=1e-5)
    assert rows["OLDB"]["rsi14"] != pytest.approx(12.5) and rows["OLDA"]["rsi14"] == pytest.approx(12.5)


def test_a_stored_price_is_as_traded_and_judged_so(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S1, lambda rows: rows["OLDA"].update(rsi14=12.5, price=rows["OLDA"]["price"] * 10))
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [("2030-01-02", 10.0)] if t == "OLDA" else [] for t in names})
    market.paid["OLDA"] = 10.0
    market.run()
    row = B.rows_of(market.day(S1))["OLDA"]
    assert row["rsi14"] == pytest.approx(12.5)                              # ten for one since: the same price
    assert row["price"] == pytest.approx(10 * market.series["OLDA"][DAYS.index(S1)]["c"], rel=1e-5)


def test_whose_splits_an_old_number_holds_is_told_by_both_lists(market, monkeypatch):
    """`asof_traded.filed` gets the declared list and what the price paid was of the chart's: for a stock. A receipt's filings
    count the shares at home, and OLDA's, whose lists and prices agree, is not asked about."""
    kinds = {"OLDA": "Stock", "OLDB": "Stock", "NEWC": "ADR", "FUND": "ETF", "LATE": "Stock"}
    h.publish(NIGHT, {t: {"price": 1.0, "security_type": k, "ipo_date": "2001-01-02"} for t, k in kinds.items()}, "nightly")
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [("2030-01-02", 4.0)] if t in ("LATE", "NEWC") else [] for t in names})
    market.paid.update(LATE=6.0, NEWC=4.0)
    market.filings_list.update(OLDB=[("2030-01-02", 2.0)], LATE=[("2030-01-02", 4.0)])
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: {"who": x} for x in t})
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {})
    asked = {}
    monkeypatch.setattr(asof_traded, "filed", lambda metrics, s, filings, declared="none given", k=None: asked.setdefault(
        (metrics or {}).get("who"), (filings, declared, k)) and {})
    market.run()
    assert asked.pop("LATE") == ([("2030-01-02", 4.0)], [("2030-01-02", 4.0)], pytest.approx(1.5))
    assert asked == {"OLDB": ([("2030-01-02", 2.0)], [], 1.0), "NEWC": (None, None, 1.0)}


def test_a_name_the_chart_has_lost_keeps_its_row(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.series.pop("OLDB")
    market.run()
    assert "OLDB" in market.day(S1).tickers and "price" in B.rows_of(market.day(S1))["OLDB"]


def test_a_row_of_a_day_the_chart_has_lost_takes_the_price_that_was_paid(market, monkeypatch):
    """Western Gas Partners, whose ticker is another company's now: the row it had stays, at that day's close and with what goes by
    the price; on a day nobody traded it, as it is. A run for some names looks only at theirs. One without a row gets none."""
    from api.services import massive
    market.as_it_was(monkeypatch)
    lost, others = {b["t"]: b["c"] for b in market.series.pop("OLDB")}, massive.get_grouped_daily_closes
    market.series.pop("LATE")
    for s in (S1, S2):
        market.change(s, lambda rows: rows["OLDB"].update(market_cap=rows["OLDB"]["price"] * 5e6, shares_outstanding=5e6, ps=2.0, eps_ttm=1.5, pe_ttm=20.0))
    was = {s: B.rows_of(market.day(s))["OLDB"] for s in (S1, S2)}
    iso = f"{S1 // 10000}-{S1 // 100 % 100:02d}-{S1 % 100:02d}"
    monkeypatch.setattr(massive, "get_grouped_daily_closes", lambda day, adjusted=True: {**others(day, adjusted), **({"OLDB": 0.9 * lost[S1], "LATE": 5.0} if day == iso else {})})
    money = ("price", "market_cap", "ps", "pe_ttm", "shares_outstanding", "eps_ttm")
    for run, times in (({}, 0.9), ({}, 0.9), ({"only": {"OLDB"}}, 0.9), (None, 1.0), ({"only": {"OLDA"}}, 1.0), ({"only": {"OLDB"}}, 0.9)):
        if run is None:
            market.change(S1, lambda rows: rows["OLDB"].update({c: was[S1][c] for c in money}), version=AC.ROW_VERSION)
        else:
            market.run(**run)
        now = {s: B.rows_of(market.day(s))["OLDB"] for s in (S1, S2)}
        assert [now[S1][c] / was[S1][c] for c in money] == pytest.approx([times] * 4 + [1.0] * 2), run
        assert [now[S2][c] for c in money] == [was[S2][c] for c in money] and was[S1]["price"] == pytest.approx(lost[S1]) and "LATE" not in market.day(S1).tickers


def test_a_day_built_soon_after_itself_is_built_anew(market, monkeypatch):
    market.as_it_was(monkeypatch)
    for s, days in ((S1, 99), (S2, 101)):
        market.change(s, lambda rows: rows["OLDA"].update(rsi14=12.5))
        market.set_index("backfill", s, at=B._noon(s) + days * 86400.0)
    market.run()
    assert B.rows_of(market.day(S1))["OLDA"]["rsi14"] != pytest.approx(12.5)
    assert B.rows_of(market.day(S2))["OLDA"]["rsi14"] == pytest.approx(12.5)


def test_a_company_that_left_the_lists_since_keeps_its_days(market, monkeypatch):
    market.as_it_was(monkeypatch)
    for s in (S1, S2):
        market.change(s, lambda rows: rows.update(GONE={**rows["OLDA"], "price": 7.0, "rating_eps": 99.0}))
    market.set_index("backfill", S1, at=B._noon(S1) + 5 * 86400.0)          # this day is built anew, the other one is not
    market.run()
    for s in (S1, S2):
        rows = B.rows_of(market.day(s))
        assert set(rows) == {*ALL, "GONE"} and rows["GONE"]["price"] == 7.0 and market.index()[str(s)]["n"] == 6
        assert "rating_eps" not in rows["GONE"]                              # a place among the names of that build


def test_a_day_of_an_older_build_is_built_anew(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S1, lambda rows: rows["OLDA"].update(rsi14=12.5))
    market.set_index("backfill", S1, v=AC.KEEPS - 1)
    market.run()
    assert B.rows_of(market.day(S1))["OLDA"]["rsi14"] != pytest.approx(12.5)


def test_a_column_the_stored_rows_lack_is_left_out(market, monkeypatch):
    market.as_it_was(monkeypatch)
    monkeypatch.setattr(B, "ENOUGH_ROWS", 2)
    market.change(S1, lambda rows: [r.pop("adr_pct") for r in rows.values()])
    market.run()
    assert "adr_pct" not in market.day(S1).columns                           # "ADR above 5" would find the added names alone
    assert "adr_pct" in market.day(S2).columns
    assert set(AC.ADDED) - {"base_pivot_dist_pct"} <= market.day(S1).columns


def test_a_rare_column_is_not_taken_for_a_later_one():
    stored = {f"S{i}": {"price": 1.0} for i in range(100)}
    new = {f"N{i}": {"price": 1.0, "later": 2.0, "sector": "Tech", AC.ACCDIS_RATIO: 1.2, **({"rare": 1.0} if i < 20 else {})} for i in range(100)}
    assert B._came_later(stored, new) == {"later"}
    assert B._came_later(dict(list(stored.items())[:99]), new) == set()


def test_no_static_fact_and_no_helper_is_kept_in_a_day(market):
    market.run()
    held = market.day(S1).columns
    assert not held & {*asof_scan.STATIC_COLUMNS, "ipo_age_days", AC.ACCDIS_RATIO}


def test_a_company_is_on_no_day_before_it_listed(market):
    market.series["LATE"][:] = [b for b in market.series["LATE"] if b["t"] >= S3]
    market.run()
    assert "LATE" not in market.day(S2).tickers and "LATE" in market.day(S3).tickers


def test_a_fund_is_not_asked_for_statements(market):
    market.run()
    assert market.statements == [sorted(ALL - {FUND})]


# ── the nights ─────────────────────────────────────────────────

def test_a_nights_own_rows_are_never_replaced(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S2, lambda rows: rows["OLDA"].update(rsi14=12.5), source="nightly", version=0)     # its index write was lost
    before = market.store.objs[h.session_key(S2)]
    market.run()
    assert market.store.objs[h.session_key(S2)] == before
    assert market.index()[str(S2)]["src"] == "nightly" and set(market.day(S1).tickers) == ALL
    assert market.run()["todo"] == 0


def test_a_night_a_rebuild_was_written_over_is_a_rebuilt_day(market, monkeypatch):
    """2026-12-03: 10,775 rows from the night, then a rebuild's 3,536 over them, and the nights' index still named it."""
    market.as_it_was(monkeypatch)
    market.set_index("nightly", S2, n=5, at=1.0)
    assert market.run()["written"] == 3
    assert set(market.day(S2).tickers) == ALL
    assert market.run()["todo"] == 0


def test_CONTROL_a_night_kept_after_the_rebuild_is_done(market, monkeypatch):
    market.as_it_was(monkeypatch)
    market.change(S2, lambda rows: None, source="nightly", version=0)
    market.set_index("nightly", S2, n=5, at=9e9)
    assert market.run()["todo"] == 2


@pytest.mark.parametrize("night,rebuilt,over", [
    ({"at": 5}, None, False), ({"at": 5}, {"at": 9, "v": 3}, True), ({"at": 9}, {"at": 5, "v": 3}, False),
    ({"at": 5}, {"at": 9, "v": 3, "src": "nightly"}, False), ({}, {"at": 9}, True)])
def test_who_wrote_a_day_last(night, rebuilt, over):
    assert B._written_over(night, rebuilt) is over


def test_names_come_from_the_nights_the_newest_last(market):
    h.publish(S3, {"GONE": {"price": 1.0, "security_type": "Stock"}, "NEWC": {"price": 1.0, "security_type": "ADR",
                                                                              "next_earnings_date": "2025-05-01", "earnings_session": "bmo"}},
              "nightly")
    h.write_index("nightly", {str(S3): {"n": 2, "at": 1.0}})
    h._LOADED.clear()
    names = B.todays_names(strict=True)
    assert set(names) == ALL | {"GONE"}
    price = names["NEWC"].pop("prices")
    assert list(price) == [S3, NIGHT] and price[S3] == 1.0                  # what each night had it at, for `one_share`
    assert names["NEWC"] == {"security_type": "Stock", "ipo_date": "2001-01-02", "is_etf": False, "coming": [(S3, "2025-05-01", "bmo")]}
    assert names["FUND"]["is_etf"] is True and names["GONE"]["is_etf"] is False


def test_a_nights_size_and_its_shares_are_the_newest_known(market):
    h.publish(S3, {"OLDA": {"price": 10.0, "market_cap": 5e9, "security_type": "Stock"}, "OLDB": {"price": 5.0, "market_cap": 1e9},
                   "FUND": {"price": 7.0}}, "nightly")
    h.publish(NIGHT, {"OLDA": {"price": 20.0, "market_cap": 8e9, "security_type": "Stock"}, "OLDB": {"price": 5.0, "market_cap": 0.0},
                      "FUND": {"price": 7.0, "security_type": "ETF"}, "NEWC": {"price": 0.0, "market_cap": 3e9}}, "nightly")
    h.write_index("nightly", {str(S3): {"n": 3, "at": 1.0}, str(NIGHT): {"n": 3, "at": 2.0}})
    h._LOADED.clear()
    names = B.todays_names(strict=True)
    assert (names["OLDA"]["size"], names["OLDA"]["count"]) == (pytest.approx(8e9), pytest.approx(4e8))
    assert names["OLDB"]["count"] == pytest.approx(2e8) and "count" not in names["FUND"] and "count" not in names["NEWC"]
    assert names["OLDA"]["prices"] == {S3: 10.0, NIGHT: 20.0} and names["FUND"]["prices"] == {S3: 7.0, NIGHT: 7.0} and "prices" not in names["NEWC"]


# ── what a company has listed beside its share ─────────────────

def _night(**names):
    """{ticker: (market value in billions or None, price)} as `todays_names` has it; a name in lower case is a fund."""
    return {t.upper().replace("_", "-").replace("0", "."): {"security_type": "ETF" if t.islower() else "Stock", "is_etf": t.islower(), **({} if cap is None else {"size": cap * 1e9, "count": cap * 1e9 / px})}
            for t, (cap, px) in names.items()}


def _of(*families):
    return {t: n for n, family in enumerate(families) for t in family.split()}


def test_a_note_or_a_preferred_share_is_told_from_a_second_class():
    """Measured on the nights' table of 2026-12-24: 77 names of 57 companies, and no class of a common share."""
    names = _night(GOOG=(3555.42, 289.2), GOOGL=(3601.04, 292.91), GOOGM=(None, 43.74), ACGL=(33.63, 103.32), ACGLN=(0.29, 14.36),
                   MSTR=(28.04, 65.9), STRC=(None, 98.76), OCCI=(0.04, 1.36), OCCIN=(0.035, 24.99), METC=(0.44, 6.88), METCB=(0.23, 3.66),
                   RDI=(0.04, 1.89), RDIB=(0.33, 14.3))
    out = B.beside_the_share(names, _of("GOOG GOOGL GOOGM", "ACGL ACGLN", "MSTR STRC", "OCCI OCCIN", "METC METCB"))
    assert out == {"GOOGM": None, "ACGLN": pytest.approx(0.29e9 / 14.36), "STRC": None, "OCCIN": pytest.approx(0.035e9 / 24.99)}


def test_a_symbol_written_with_its_class_is_the_companys_share():
    names = _night(BRK_A=(1249.22, 882000.0), BRK_B=(1248.88, 587.84), BH=(1.1, 330.0), BH0A=(3.2, 1650.0), GEF=(3.4, 70.0), GEF0B=(2.8, 75.6))
    assert B.beside_the_share(names, _of("BRK-A BRK-B", "BH BH.A", "GEF GEF.B")) == {}


def test_a_banks_note_among_the_funds_is_not_the_bank():
    names = _night(JPM=(900.0, 330.0), amjb=(None, 31.0), vyld=(0.2, 27.0), gld=(121.0, 400.0), vxx=(None, 51.0), vxz=(None, 60.0),
                   svix=(0.25, 20.0), uvix=(0.08, 30.0), dhc=(2.04, 8.41), DHCNI=(None, 18.41), DHCNL=(None, 19.87))
    assert B.beside_the_share(names, _of("JPM AMJB VYLD", "GLD")) == {"AMJB": None, "VYLD": None}
    assert B.beside_the_share(names, _of("VXX VXZ", "GLD")) == {"VXX": None, "VXZ": None}       # Barclays' own shares are not listed here
    assert B.beside_the_share(names, _of("SVIX UVIX")) == {"SVIX": None, "UVIX": None}          # one trust, two funds
    assert B.beside_the_share(names, _of("DHC DHCNI DHCNL")) == {"DHCNI": None, "DHCNL": None}  # a company typed as a fund, and its notes


def test_a_note_the_nights_took_for_the_company_has_no_count():
    """Qwest's, with Lumen's 1.02 billion shares in the nights of December 2026: alone under their own company, or beside Lumen."""
    names = _night(LUMN=(8.2, 8.0), CTHH=(18.6, 18.2), CTGG=(17.9, 17.5), KO=(300.0, 70.0))
    assert B.beside_the_share(names, _of("LUMN", "CTHH CTGG", "KO")) == {"CTHH": None, "CTGG": None} == B.beside_the_share(names, {})
    assert B.beside_the_share(names, _of("LUMN CTHH CTGG", "KO")) == {"CTHH": None, "CTGG": None}
    assert B.beside_the_share(_night(KO=(300.0, 70.0)), _of("KO")) == {}                        # not on the list: nothing to say


@pytest.mark.parametrize("why, old, new, note", [
    ("both are listed for a while, at one price", {3: 90.94, 4: 91.2, 8: 89.9}, {3: 90.94, 4: 91.2, 8: 89.9, 10: 88.1}, False),      # Texas Capital
    ("the one went the day before the other came", {10: 9.1, 11: 9.4}, {14: 25.9, 15: 26.4}, False),                               # Avere, NextCure before
    ("one of them has its split already", {22: 1.31, 23: 1.35, 24: 1.4}, {22: 1.31, 23: 1.35, 24: 11.2}, False),                   # MTXL, one for eight
    ("a price is rounded", {3: .3299, 4: .2819}, {3: .33, 4: .282}, False),
    ("a note at the share's price for a night", {3: 24.9, 4: 25.9, 8: 27.0}, {3: 24.9, 4: 25.0, 8: 25.1}, True),
    ("a second class as near as two are", {3: 58.1, 4: 57.0, 8: 59.0}, {3: 58.6, 4: 57.55, 8: 59.6}, True),                        # Zillow's: no count known
    ("a preferred share that happens to stand beside it", {3: 24.9, 4: 25.0, 8: 25.1}, {3: 25.0, 4: 25.1, 8: 25.2}, True),
    ("a note that had gone before the share came", {10: 9.1, 11: 9.4}, {3: 24.9, 4: 25.0}, True),
    ("no night says at what price", {}, {}, True), ("no night says the share's price", {}, {3: 24.9}, True)])
def test_a_company_under_its_new_ticker_is_not_taken_for_its_note(why, old, new, note):
    """🔴 Texas Capital, Treeline and Slate had no size, ratios or ratings on any past day: a size stands only by the old ticker in the nights."""
    names = _night(TCBI=(3.86, 90.94), TXCP=(None, 88.1), STRC=(None, 98.76))
    names["TCBI"]["prices"], names["TXCP"]["prices"], names["STRC"]["prices"] = old, new, dict.fromkeys([*old, *new], 98.76)
    assert B.beside_the_share(names, _of("TCBI TXCP STRC")) == {"STRC": None, **({"TXCP": None} if note else {})}
    names["TXCP"].update(size=0.03e9, count=0.4e6)                             # with a count of its own, too few by far
    assert B.beside_the_share(names, _of("TCBI TXCP STRC")) == {"STRC": None, **({"TXCP": 0.4e6} if note else {})}


def test_of_several_that_came_after_the_share_none_is_known_to_be_it():
    names = _night(NXTC=(0.04, 9.4), AVRX=(None, 25.9), AVRXL=(None, 24.8), AVRP=(None, 25.1))
    names["NXTC"]["prices"] = {10: 9.1, 11: 9.4}
    names["AVRX"]["prices"] = names["AVRXL"]["prices"] = names["AVRP"]["prices"] = {14: 25.0, 15: 25.2}
    assert B.beside_the_share(names, _of("NXTC AVRX")) == {}
    assert B.beside_the_share(names, _of("NXTC AVRXL")) == {"AVRXL": None}         # its fifth letter says what it is
    assert B.beside_the_share(names, _of("NXTC AVRX AVRP")) == {"AVRX": None, "AVRP": None}
    for without in ("NXTC", "AVRX"):                                              # no night has its price: nobody knows which came first
        prices = names[without].pop("prices")
        assert B.beside_the_share(names, _of("NXTC AVRX")) == {"AVRX": None}, without
        names[without]["prices"] = prices


def test_no_company_is_taken_for_a_note():
    names = _night(ONE=(None, 10.0), TWO=(5.0, 10.0), DHCNI=(None, 25.0), DHCNL=(None, 25.0), CO=(None, 9.0), COABZ=(None, 25.0),
                   ALONE=(None, 8.0), iauxx=(None, 40.0), RDI=(0.0401, 1.89), RDIB=(0.33, 14.3), LBRDA=(None, 48.2), LBRDK=(None, 48.0))
    assert B.beside_the_share(names, {"ONE": 1, "TWO": 2, "GONE": 2, "ALONE": 3, "IAUXX": 4}) == {}      # alone in its company, whatever it lacks
    assert B.beside_the_share(names, _of("RDI RDIB")) == {}                                     # 21.2 and 23.1 million: a quarter apart in time
    assert B.beside_the_share(names, _of("DHCNI DHCNL")) == {"DHCNI": None, "DHCNL": None}      # the share itself is not listed any more
    assert B.beside_the_share(names, _of("CO COABZ")) == {"COABZ": None}                        # no night has a size of either
    assert B.beside_the_share(names, _of("LBRDA LBRDK")) == {}                                  # nor here, and both are the company's
    for t in ("INDV", "METCZ"):                                                                 # gone, and no night says what they were
        names[t] = {"security_type": None, "is_etf": None}
    assert B.beside_the_share(names, _of("TWO INDV METCZ")) == {"METCZ": None}


COMPANY = {"market_cap": 9e11, "shares_outstanding": 4e10, "ps": 9.0, "pb": 8.0, "p_fcf": 30.0, "p_ocf": 20.0, "fcf_yield": 3.0,
           "pe_ttm": 15.0, "eps_ttm": 3.0, "earnings_yield": 6.0, "dividend_yield": 1.0, "book_value_ps": 4.0, "cash_ps": 1.0,
           "revenue_ps": 9.0, "fcf_ps": 2.0, "gross_margin": 44.0, "rev_growth_yoy": 12.0}
RESTS_ON_A_SHARE = set(COMPANY) - {"gross_margin", "rev_growth_yoy"}


def test_a_preferred_share_has_its_own_size_and_no_ratio_to_the_companys_shares(market, monkeypatch):
    """NEWC and LATE are a note and a preferred share of OLDA's company; OLDB's stored rows came from a build that did not know."""
    names = {"OLDA": {"price": 10.0, "market_cap": 4e11}, "NEWC": {"price": 25.0}, "LATE": {"price": 25.0, "market_cap": 5e8},
             "OLDB": {"price": 20.0, "market_cap": 2e8}, "FUND": {"price": 1.0, "security_type": "ETF"}}
    h.publish(NIGHT, {t: {"security_type": "Stock", **r} for t, r in names.items()}, "nightly")

    def filed(tickers, filed_by=None):
        if filed_by is not None:
            filed_by.update({t: 7 for t in tickers if t != "FUND"})
        return {t: {"revenue_ttm": []} for t in tickers if t != "FUND"}
    monkeypatch.setattr(B, "_w_fund_metrics", filed)
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: dict(COMPANY) if metrics else {})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(COMPANY) for t in OLD])
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert rows["OLDA"]["market_cap"] == pytest.approx(9e11) and RESTS_ON_A_SHARE <= rows["OLDA"].keys()
        assert not RESTS_ON_A_SHARE & rows["NEWC"].keys()
        for t, count in (("LATE", 2e7), ("OLDB", 1e7)):
            assert RESTS_ON_A_SHARE & rows[t].keys() == {"market_cap"}
            assert rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * count, rel=1e-5)
        assert all(rows[t]["gross_margin"] == 44.0 for t in ("NEWC", "LATE", "OLDB"))               # the company's own stay


def test_a_yield_is_what_was_paid_over_the_price_paid(market, monkeypatch):
    """By the record of payments, on a row built anew and on one that was there (its filings say another year's dividends), at the price
    traded that day; a note has its own payments and no earnings, and a fund none."""
    said = {"dividends_per_share_ttm": 9.0, "eps_diluted_ttm": 4.0}
    point = lambda value: [[datetime.datetime(2023, 1, 5, tzinfo=datetime.timezone.utc).timestamp(), value, "2022-12-31", "instant"],
                           [datetime.datetime.strptime(str(DAYS[-40]), "%Y%m%d").replace(tzinfo=datetime.timezone.utc).timestamp(), value, f"{str(DAYS[-40])[:4]}-{str(DAYS[-40])[4:6]}-{str(DAYS[-40])[6:]}", "instant"]]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: {c: point(v) for c, v in said.items()} for t in names if t != "FUND"})
    monkeypatch.setattr(B, "beside_the_share", lambda statics, whose: {"LATE": None, "NEWC": None})
    day = lambda back: DAYS[DAYS.index(S3) - back]
    market.dividends.update({t: [[day(30), 0.6, False], [day(10), 0.7, False]] for t in (*OLD, "NEWC", "FUND")})
    market.paid.update(OLDA=2.0)                                       # so its row is built anew; OLDB's stays
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(dividend_yield=0.09, payout_ratio=1.0, eps_ttm=4.0, rsi_14=77.0) for t in OLD])
    market.run()
    for s in (S1, S2, S3):
        rows, close = B.rows_of(market.day(s)), {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
        assert rows["OLDB"]["rsi_14"] == 77.0 != rows["OLDA"].get("rsi_14")
        for t, times in (("OLDA", 2.0), ("OLDB", 1.0)):
            assert rows[t]["price"] == pytest.approx(times * close[t][s])
            assert rows[t]["dividend_yield"] == pytest.approx(1.3 / rows[t]["price"] * 100, rel=1e-4)
            assert rows[t]["payout_ratio"] == pytest.approx(1.3 / rows[t]["eps_ttm"] * 100, rel=1e-4)
        assert rows["NEWC"]["dividend_yield"] == pytest.approx(1.3 / rows["NEWC"]["price"] * 100, rel=1e-4) and "payout_ratio" not in rows["NEWC"]
        assert not {"dividend_yield", "payout_ratio"} & rows["FUND"].keys() and not {"dividend_yield", "payout_ratio"} & rows.get("LATE", {}).keys()


@pytest.mark.parametrize("counted", [True, False])
def test_a_size_nobody_traded_is_not_stored_nor_kept(counted, market, monkeypatch):
    """Each trades 20 to 60 million dollars a day. OLDB's stored rows came from a build that did not look. OLDA has merged no
    shares since: its size stays while there is a number of today to go by (Black Hills had none, at $1.4 trillion)."""
    now = {"OLDA": {"price": 1.0, "market_cap": 2e11 if counted else None}, "FUND": {"price": 1.0, "security_type": "ETF"}}
    h.publish(NIGHT, {t: {"price": 1.0, "security_type": "Stock", **now.get(t, {})} for t in ("OLDA", "OLDB", "NEWC", "FUND", "LATE")}, "nightly")
    since = [("2030-01-02", 0.01)]
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since if t in ("OLDB", "NEWC", "LATE") else [] for t in names})
    market.paid.update(OLDB=0.01, NEWC=0.01, LATE=0.01)
    size = {"OLDA": 5e12, "OLDB": 9e11, "NEWC": 5e12, "LATE": 5e9}
    real = B._w_chunk
    who = []

    def chunk(tickers, *a, **k):
        who[:] = tickers
        return real(tickers, *a, **k)
    monkeypatch.setattr(B, "_w_chunk", chunk)
    monkeypatch.setattr(B, "NAMES_AT_ONCE", 1)
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {**COMPANY, "market_cap": size[who[0]]} if who[0] in size else {})
    market.as_it_was(monkeypatch)
    market.change(S2, lambda rows: rows["OLDB"].update(COMPANY))
    for s in (S1, S2, S3):
        market.change(s, lambda rows: rows["OLDA"].update({**COMPANY, "market_cap": 5e12}))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert {t: rows[t].get("market_cap") and pytest.approx(rows[t]["market_cap"]) for t in size} == {
            "OLDA": 5e12 if counted else None, "OLDB": None, "NEWC": None, "LATE": 5e9}
        assert RESTS_ON_A_SHARE & rows["NEWC"].keys() == {"dividend_yield"} and rows["NEWC"]["gross_margin"] == 44.0      # it is over the price alone


def test_a_day_no_number_of_shares_is_known_for_goes_by_the_nearest(market, monkeypatch):
    """OLDA is large today and filed its shares almost two years before; OLDB is small, and in the dataset until half a year
    before, like LATE, a receipt that was not listed yet; NEWC has a filing in force. A fund gets none."""
    from api.services.screener import asof_mcap
    before, once = DAYS[-180], 20230601
    night = {"OLDA": (3e10, "Stock"), "OLDB": (1e9, "Stock"), "NEWC": (3e10, "Stock"), "LATE": (1e9, "ADR"), "FUND": (1e9, "ETF")}
    h.publish(NIGHT, {t: {"price": 10.0, "market_cap": c, "security_type": k} for t, (c, k) in night.items()}, "nightly")

    def point(session, value):
        end = datetime.datetime.strptime(str(session), "%Y%m%d")
        return [end.replace(tzinfo=datetime.timezone.utc).timestamp(), value, end.date().isoformat(), "instant"]
    filed = {"OLDA": {"shares_outstanding": [point(once, 1e9)], "revenue_ttm": [point(DAYS[-40], 5e9)]},
             "NEWC": {"shares_outstanding": [point(DAYS[-40], 5e8)]}, "OLDB": {"revenue_ttm": [point(DAYS[-40], 5e8)]}}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: filed[t] for t in names if t in filed})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    n = {"OLDB": 8e7, "LATE": 9e7, "FUND": 9e7}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((before,), (n[t] * close[t].get(before, 1.0),)) for t in names if t in n})
    market.as_it_was(monkeypatch)
    market.change(S2, lambda rows: rows["OLDB"].update(market_cap=7e9))                       # what a day has stays
    market.run()
    ago = lambda s: datetime.datetime.strptime(str(s), "%Y%m%d").toordinal()
    for s in (S1, S2, S3):
        rows, part = B.rows_of(market.day(s)), lambda first: (ago(s) - ago(first)) / (ago(NIGHT) - ago(first))
        a, b = 1e9 * 3.0 ** part(once), 8e7 * 1.25 ** part(before)
        assert rows["OLDA"]["market_cap"] == pytest.approx(rows["OLDA"]["price"] * a, rel=1e-5)
        assert rows["OLDA"]["ps"] == pytest.approx(rows["OLDA"]["market_cap"] / 5e9, rel=1e-3)
        assert rows["OLDB"]["market_cap"] == (7e9 if s == S2 else pytest.approx(rows["OLDB"]["price"] * b, rel=1e-5))
        assert rows["NEWC"]["market_cap"] == pytest.approx(rows["NEWC"]["price"] * 5e8, rel=1e-5)
        assert rows["FUND"].get("market_cap") is None
        assert "shares_outstanding" not in rows["OLDA"]                                       # nobody counted them that day
    # the receipt was listed after that day: its own number of today is a day or two away
    assert rows["LATE"]["market_cap"] == pytest.approx(rows["LATE"]["price"] * 1e8, rel=1e-5)


def test_a_slip_in_a_filing_is_on_no_day_built_or_kept(market, monkeypatch):
    """OLDA and NEWC file 40,000 dollars a share as their profit, OLDB and LATE one share as their number; a dividend is filed in cents.
    The dataset has OLDB's size and not LATE's, which is known by its number half a year before. The rows of OLDA and OLDB came
    from the build before."""
    from api.services.screener import asof_mcap
    before = DAYS[-60]

    def point(session, value):
        end = datetime.datetime.strptime(str(session), "%Y%m%d")
        return [end.replace(tzinfo=datetime.timezone.utc).timestamp(), value, end.date().isoformat(), "instant"]
    is_said = lambda **v: {c: [point(DAYS[-40], x)] for c, x in {"revenue_ttm": 5e9, "net_income_ttm": 4e8, **v}.items()}
    monkeypatch.setattr(B, "NAMES_AT_ONCE", 1)                                                    # each in a part of its own
    big = is_said(eps_diluted_ttm=-4e4, shares_outstanding=1e8, dividends_per_share_ttm=900.0)
    one = is_said(eps_diluted_ttm=4.0, shares_outstanding=1.0, equity=2e9)
    filed = {"OLDA": big, "NEWC": big, "OLDB": one, "LATE": one}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: filed[t] for t in names if t in filed})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    sizes = {"OLDB": [(s, 1e8 * close["OLDB"][s]) for s in (S1, S2, S3)], "LATE": [(before, 9e7 * close["LATE"].get(before, 1.0))]}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: tuple(zip(*sizes[t])) for t in names if t in sizes})
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    old = {"eps_ttm": -4e4, "pe_ttm": -0.001, "earnings_yield": -1e5, "payout_ratio": -2.0, "dividend_yield": 1500.0, "ps": 2.0}
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: (rows["OLDA"].update(old), rows["OLDB"].update(shares_outstanding=1.0, revenue_ps=5e9, book_value_ps=2e9, eps_ttm=4.0)))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t in ("OLDA", "NEWC"):
            assert not {"eps_ttm", "pe_ttm", "earnings_yield"} & rows[t].keys()
            assert rows[t]["dividend_yield"] == rows[t]["payout_ratio"] == 0.0                    # nothing was paid, whatever the slip says
            assert rows[t]["ps"] > 0                                                              # what the slip does not touch stays
        assert rows["NEWC"]["revenue_ps"] == pytest.approx(50.0, rel=1e-3)
        assert not {"shares_outstanding", "revenue_ps", "book_value_ps"} & rows["OLDB"].keys() and rows["OLDB"]["eps_ttm"] == pytest.approx(4.0)
    late = rows["LATE"]
    assert not {"shares_outstanding", "revenue_ps", "book_value_ps"} & late.keys() and late["eps_ttm"] == pytest.approx(4.0)
    assert late["market_cap"] == pytest.approx(late["price"] * 9e7, rel=0.05)                     # not one share times its price


def test_a_day_whose_size_is_known_goes_by_no_nearest_number():
    """The dataset's value in force that day, or a filing's number of shares; an old value says nothing."""
    facts, day = {"size": 3e10, "count": 3e9, "counted": NIGHT, "security_type": "Stock"}, 20240614

    def told(caps=None, metrics=None, **more):
        others = B._others("X", [day], {day: 10.0}, lambda t: [{"t": d, "c": 10.0, "v": 1e6} for d in (20230103, 20240603, day)], caps, metrics, {**facts, **more})
        return B._uncounted(day, 10.0, metrics, {**facts, **more}, others.get(day), False)
    filed = datetime.datetime(2024, 5, 10, tzinfo=datetime.timezone.utc).timestamp()
    assert told()["market_cap"] == pytest.approx(3e10) and told(((20230103,), (9e9,)))["market_cap"] > 9e9
    assert told(((20240612,), (9e9,))) == {} == told(None, {"shares_outstanding": [[filed, 1e9, "2024-03-31", "instant"]]}) == told(is_etf=True)


def test_between_two_reports_a_number_the_company_filed_stands():
    """A small company that reports once a year: from 200 days after it on, by that number and not by today's; as many of the chart's
    shares as it was, by the lists of splits. No other day asks for it: not one with a number in force, nor one the others tell of."""
    day, facts = 20240614, {"size": 1e10 / 3, "count": 2e8, "counted": 20260614, "security_type": "Stock"}

    def said(end, number, splits=None, filings=None, volume=1e6, today=9.0, later=(), **more):
        points = [(end, number), *((e, n) for e, n, _c in later)]
        metrics = {"shares_outstanding": [[datetime.datetime(2023, 12, 1 + i, tzinfo=datetime.timezone.utc).timestamp() + (i and 4e7), n, e, "instant"]
                                          for i, (e, n) in enumerate(points)]}
        after = [(int(e.replace("-", "")), c, 0.0) for e, _n, c in later]
        chart = [{"t": t, "c": c, "v": v} for t, c, v in ((20231102, 40.0, 0.0), (day, 10.0, volume), *after, ({**facts, **more}["counted"], today, 0.0))]
        got = B._others("X", [day], {day: 10.0}, lambda t: chart, None, metrics, {**facts, **more}, splits, filings).get(day)
        return got and (round(got[0]), got[1], B._uncounted(day, 10.0, metrics, {**facts, **more}, got, False)["market_cap"])
    assert said("2023-10-31", 3e6) == (3_000_000, math.inf, 3e7) and said("2023-12-31", 3e6) is None       # 227 days, 166
    assert said("2023-10-31", 3e6, [("2025-01-02", 0.1)], [("2025-01-02", 0.1)])[0] == 3_000_000           # both lists have it
    assert said("2023-10-31", 3e6, [("2025-01-02", 0.1)], [])[0] == 300_000                                # the filings' lacks it
    assert said("2023-10-31", 3e6, [("2023-11-02", 0.1)], [])[0] == 300_000 and said("2023-10-31", 3e6, [("2023-10-02", 0.1)], [])[0] == 3_000_000
    assert said("2023-10-31", 3e6, counted=20240701)[0] == 200_000_000                                      # today is two weeks away
    assert said("2023-10-31", 5e8) is None                                                                  # more than there are today
    assert said("2023-10-31", 3e6, volume=89e6) and said("2023-10-31", 3e6, volume=91e6) is None            # a day of the month's 30: all of it
    # today is 170 days away, nearer than the filed one: by it, but where the share cost ten times as much as today
    now = lambda counted, today=9.0, volume=30 * 2.1e5: said("2023-10-31", 3e6, volume=volume, counted=counted, today=today)[0]
    assert now(20241201) == 200_000_000 == now(20241201, 1.01) and now(20241201, 1.0) == 3_000_000 == now(20250301)
    assert now(20241201, volume=30 * 1.9e5) == 3_000_000                                                    # $2 billion, of which a thousandth has to be traded
    # and by its own next one in the same way
    later = lambda *point: said("2023-10-31", 3e6, volume=30 * 2.1e5, later=[point])[0]
    assert later("2024-12-31", 9e7, 1.01) == 90_000_000 and later("2024-12-31", 9e7, 1.0) == 3_000_000 == later("2025-02-28", 9e7, 9.0)


def test_what_the_other_numbers_say_of_a_day():
    """The dataset's a week before and after are eleven times the filed one, which today's sides with, unless shares were merged since.
    Traded is a month's average, 30 days: 20 million dollars a day, after ten days of half as much."""
    day, days = 20240614, [20240501 + i for i in range(10)] + [20240515 + i for i in range(17)] + [20240601 + i for i in range(14)] + [20240621]
    bars = [{"t": d, "c": 10.0, "v": 1e6 if i < 11 else 2e6} for i, d in enumerate(days)]
    filed = datetime.datetime(2024, 5, 10, tzinfo=datetime.timezone.utc).timestamp()
    metrics = {"shares_outstanding": [[filed, 9e6, "2024-03-31", "instant"]]}

    def said(splits=None, facts=None, caps=((20240607, 20240621), (1e9, 1e9))):
        return B._others("X", [day], {day: 10.0}, lambda t: bars, caps, metrics, facts or {"size": 9.5e7, "count": 9.5e6, "counted": NIGHT}, splits)[day]
    assert days.index(day) == 40 and said() == (pytest.approx(1e8), math.inf, pytest.approx(2e7))
    assert said([("2024-08-01", 0.5)])[1] == asof_money.SLIPPED and said([("2024-08-01", 0.75)])[1] == math.inf == said([("2024-06-01", 0.5)])[1]
    assert said(facts={"size": 1e9, "count": 1e8, "counted": NIGHT})[1] == asof_money.SLIPPED


def test_a_large_companys_number_that_is_none_goes_by_the_nearest():
    """Carnival in March 2021, its number filed as 932 billion and more: no company's, whatever else is known of that day."""
    facts, metrics = {"size": 3e10, "count": 1e9, "counted": NIGHT, "security_type": "Stock"}, {"shares_outstanding": [[
        datetime.datetime(2024, 5, 10, tzinfo=datetime.timezone.utc).timestamp(), 2e10, "2024-03-31", "instant"]]}
    told = lambda facts: B._uncounted(20240614, 10.0, metrics, facts, (1e9, math.inf, 1e8), False)
    assert told(facts)["market_cap"] == pytest.approx(1e10) and told({**facts, "size": 9e9}) == {}


@pytest.mark.parametrize("profit, eps, slipped, stays", [
    (300_081.0, 0.498, False, True), (300_081.0, 0.498, True, False),       # as filed; a slip all the same
    (3e6, 0.498, False, False), (300_081.0, None, False, False), (-300_081.0, 0.498, False, False),
])
def test_a_large_company_that_was_a_small_one_by_its_profit(profit, eps, slipped, stays):
    """QXO in June 2019: 562,594 of today's shares, where it has 1.04 billion now."""
    at = datetime.datetime(2024, 5, 10, tzinfo=datetime.timezone.utc).timestamp()
    metrics = {c: [[at, v, "2024-03-31", "instant"]] for c, v in (("shares_outstanding", 562_594.0), ("net_income_ttm", profit), ("eps_diluted_ttm", eps)) if v}
    facts = {"size": 1.118e10, "count": 1.04e9, "counted": NIGHT, "security_type": "Stock"}
    got = B._uncounted(20240614, 21.28, metrics, facts, (1.04e9, math.inf, 5e4), slipped)
    assert got == {} if stays else got["market_cap"] == pytest.approx(1.04e9 * 21.28)


def test_a_number_of_shares_its_neighbours_contradict_is_on_no_day(market, monkeypatch):
    """The dataset has them all a month before, the newest night has them, and nothing in between. OLDA and NEWC filed a tenth of
    their shares, and OLDB three in five, as it had. LATE filed 250,000, of which a million a day were traded: it had sold more."""
    from api.services.screener import asof_mcap
    before = DAYS[-30]
    n = {"OLDA": 1e8, "NEWC": 1e8, "OLDB": 1e8, "LATE": 7.5e5}
    h.publish(NIGHT, {t: {"price": 10.0, "market_cap": 10.0 * x, "security_type": "Stock"} for t, x in n.items()}, "nightly")

    def point(session, value):
        end = datetime.datetime.strptime(str(session), "%Y%m%d")
        return [end.replace(tzinfo=datetime.timezone.utc).timestamp(), value, end.date().isoformat(), "instant"]
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    some = {"OLDA": 1e7, "NEWC": 1e7, "OLDB": 6e7, "LATE": 2.5e5}
    filed = {t: {"shares_outstanding": [point(DAYS[-40], n)], "revenue_ttm": [point(DAYS[-40], 5e9)]} for t, n in some.items()}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: filed[t] for t in names if t in filed})
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((before,), (n[t] * close[t].get(before, 1.0),)) for t in names if t in n})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: rows["OLDA"].update(shares_outstanding=1e7, revenue_ps=500.0, market_cap=1e7 * rows["OLDA"]["price"], ps=0.1))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t in ("OLDA", "NEWC"):
            assert not {"shares_outstanding", "revenue_ps"} & rows[t].keys() and rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * 1e8, rel=1e-4)
            assert rows[t]["ps"] == pytest.approx(rows[t]["market_cap"] / 5e9, rel=1e-3)
        assert rows["OLDB"]["market_cap"] == pytest.approx(rows["OLDB"]["price"] * 6e7, rel=1e-4) and rows["OLDB"]["shares_outstanding"] == pytest.approx(6e7)
    assert rows["LATE"]["market_cap"] == pytest.approx(rows["LATE"]["price"] * 7.5e5, rel=1e-4) and "shares_outstanding" not in rows["LATE"]


def _quarter(session, value, how="fmp"):
    end = datetime.datetime.strptime(str(session), "%Y%m%d")
    return [end.replace(tzinfo=datetime.timezone.utc).timestamp(), value, end.date().isoformat(), how]


@pytest.mark.parametrize("dataset", [True, False])
def test_a_quarter_another_vendor_has_wrong_is_on_no_day(dataset, market, monkeypatch):
    """Netflix's number of shares in the summer of 2015, seven times too many: the quarters on both sides are its own. The rows of
    OLDA and OLDB are of the build before; of OLDB's nothing is left, as that vendor had one number for all the years before, and its
    size goes with it unless the `dataset` has one. OLDA has made two shares of one since."""
    from api.services.screener import asof_mcap
    close = {b["t"]: b["c"] for b in market.series["OLDB"]}
    if dataset:
        monkeypatch.setattr(asof_mcap, "read", lambda path, names: {"OLDB": ((S1, S2, S3), tuple(close[s] * 1e8 for s in (S1, S2, S3)))} if "OLDB" in names else {})
    wrong = [_quarter(DAYS[2], 1.01e8), _quarter(DAYS[263], 1.0e8), _quarter(DAYS[-40], 7.0e8), _quarter(DAYS[-1], 1.02e8)]      # the second a year after the first
    filler = [_quarter(DAYS[i], 3.0e8) for i in range(-90, -42, 6)] + [_quarter(DAYS[-1], 1.0e8)]
    filed = {"OLDA": wrong, "NEWC": wrong, "OLDB": filler, "LATE": wrong[1:2]}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": filed[t], "equity": [_quarter(DAYS[-40], 5e9)]} for t in names if t in filed})
    since = {"OLDA": [("2030-01-02", 2.0)]}
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since.get(t, []) for t in names})
    market.filings_list.update(since)
    market.paid["OLDA"] = 2.0
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: (rows["OLDA"].update(shares_outstanding=3.5e8, market_cap=rows["OLDA"]["price"] * 5e7, book_value_ps=5e9 / 3.5e8, pb=0.3, shares_chg_1y=600.0),
                                       rows["OLDB"].update(shares_outstanding=3.0e8, market_cap=rows["OLDB"]["price"] * 1e8, book_value_ps=5e9 / 3e8, pb=0.3, shares_chg_1y=50.0)))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, n in (("OLDA", 5e7), ("NEWC", 1e8), ("LATE", 1e8)):
            assert rows[t]["shares_outstanding"] == pytest.approx(n) and rows[t]["book_value_ps"] == pytest.approx(5e9 / n), t
            assert rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * n, rel=1e-5), t
        assert rows["OLDA"]["pb"] == pytest.approx(0.3)                                      # its size was right, and what rests on it
        assert rows["OLDA"]["shares_chg_1y"] == rows["NEWC"]["shares_chg_1y"] == pytest.approx(-0.99) and "shares_chg_1y" not in rows["LATE"]
        assert not {"shares_outstanding", "book_value_ps", "shares_chg_1y"} & rows["OLDB"].keys()
        assert (rows["OLDB"].get("market_cap"), rows["OLDB"].get("pb")) == ((pytest.approx(rows["OLDB"]["price"] * 1e8, rel=1e-5), pytest.approx(0.3)) if dataset else (None, None))


THEIRS = ((20191231, 8e7), (20200930, 8e7), (20210331, 8e7), (20210930, 8.2e7), (20260930, 1e8), (20261215, 1e8))


def _told(filed=(), beside=THEIRS, spliced=(), splits=None, paid=None, caps=None, eps=None, filings=None, **facts):
    """What a company's other numbers say of its shares on June 15, 2021, at $10 on the chart."""
    from api.services.screener import fmp_history
    s, own = 20210615, [_quarter(d, n, "instant") for d, n in filed] + [_quarter(d, n) for d, n in spliced]
    metrics = {"shares_outstanding": sorted(own), fmp_history.BESIDE: [_quarter(d, n) for d, n in beside],
               "net_income_ttm": [_quarter(20210331, 1.6e8)], "eps_diluted_ttm": [_quarter(20210331, eps)] if eps else []}
    bars = [{"t": d, "c": 10.0, "v": 1e6} for d in (20210301, 20210614, s, 20211001)]
    got = B._others("WHO", [s], {s: 10.0}, lambda t: bars, caps, metrics, {"count": 1e8, "size": 1e9, "counted": 20261229, "security_type": "Stock", **facts}, splits, filings, paid)
    return got[s][:2] if s in got else None


def test_what_another_vendor_says_where_a_companys_filings_say_nothing(monkeypatch):
    assert _told() == (8e7, math.inf) and _told(beside=()) is None and _told(count=2e8) is None                    # today's number is another
    assert _told(paid={20210615: 25.0}) == (2e8, math.inf)                                  # the chart is off: the size is by the price paid
    assert _told(paid={20210615: 20.0}, splits=[("2024-01-02", 0.5)]) == (pytest.approx(3.2e8), math.inf) and _told(paid={20210615: 6.0}) == (8e7, math.inf)
    # a quarter's slip in between; and what the dataset says before and after is nearer than either
    assert _told(beside=[(d, 1.15e8 if d == 20210331 else n) for d, n in THEIRS]) == (8.2e7, math.inf)
    assert _told(caps=((20210301, 20211001), (9.4e8, 9.4e8))) == (pytest.approx(9.4e7), math.inf)
    # the filed ones are of one class: since the last split, whatever of theirs stands before the first of them
    one = {"filed": [(20200331, 2e7)]}
    assert _told(**one) == (8e7, math.inf) == _told(**one, splits=[("2020-01-02", 2.0)]) and _told(**one, splits=[("2022-01-03", 2.0)])[0] < 4.1e7
    assert _told(**one, splits=[("2022-01-03", 2.0)], spliced=[(20201001, 8e7)])[0] != 8e7
    # Brookfield Infrastructure's filings list a split of 1 for 100 there never was, and a filed number carries it; one that is theirs as it is stays so
    since = [("2022-06-13", 1.5)]
    assert _told(filed=[(20191231, 8e5)], splits=since, filings=[("2020-09-10", 0.01), *since]) == (8e7, math.inf)
    assert (8e7, math.inf) not in (_told(filed=[(20191231, 8e5)], splits=since, filings=since), _told(filed=[(20191231, 8e9)], splits=since, filings=[("2020-09-10", 0.01), *since]))
    assert _told(filed=[(20191231, 8e7)], splits=since, filings=[("2020-09-10", 0.01), *since]) == (8e7, math.inf)
    # one of them in force, too
    now = {"filed": [(20210331, 2e7)]}
    assert _told(**now, eps=2.0) == (8e7, asof_money.ONE_COUNT) and _told(**now, eps=2.0, paid={20210615: 11.0}) == (pytest.approx(8.8e7), asof_money.ONE_COUNT)
    assert _told(**now, eps=8.0) is None is _told(**now)                                   # it stands
    monkeypatch.setitem(asof_money.REPORTED, "WHO", [(20211231, 5e7)])
    assert _told() is None is _told(**now, eps=2.0)                                         # its own reports say it, on reading


def test_the_days_after_a_company_became_another_go_by_its_next_number(monkeypatch):
    """A shell's five million shares on record until June 10, 2021, five days before: 90 million by the first report of what it became."""
    monkeypatch.setitem(asof_money.REPORTED, "WHO", [(20201231, 5e6), (20210610, 5e6)])
    large, first = {"count": 1e9, "size": 1e10}, [(20210831, 9e7)]
    assert _told(filed=first, beside=()) == (9e7, math.inf) == _told(filed=first, beside=(), **large)
    assert _told() == (8e7, math.inf)                                                       # another vendor's, where nothing is nearer
    assert _told(beside=()) is None                                                         # today's is no witness of five years ago
    monkeypatch.setitem(asof_money.REPORTED, "WHO", [(20201231, 9e7), (20210610, 9e7)])
    assert _told(beside=(), caps=((20211001,), (9.5e8,)))[0] == pytest.approx(9e7 * (95 / 90) ** (5 / 113))          # the next one is as large: on from there


def test_a_receipts_number_by_another_vendor_goes_with_those_at_home():
    """ZKH's, which it counted at 1,200 shares each until the last ones: 4.7 million in March 2025 for 157."""
    units = [(20191231, 3e6), (20200930, 3e6), (20210331, 3e6), (20260331, 1e8), (20260930, 1e8), (20261215, 1e8)]
    home, ours = [(20191231, 5.65e9), (20260930, 5.64e9)], pytest.approx(1e8 * 5.65 / 5.64)
    of = lambda filed=home, kind="ADR", **more: _told(filed=filed, beside=units, security_type=kind, **more)
    assert of() == (ours, math.inf) and of(paid={20210615: 20.0}) == (pytest.approx(2e8 * 5.65 / 5.64), math.inf)
    assert of(filed=()) == (3e6, math.inf) == of(filed=(), spliced=home)                    # no number of its own at home
    assert of(home[:1]) == (3e6, math.inf)                                                  # none of today's
    assert of([home[0], (20210331, 0.0), home[1]]) == (ours, math.inf)                      # what was withheld is none
    assert _told(filed=home, security_type="ADR") == (8e7, math.inf)                        # near enough
    assert of([(20191231, 1e6), (20260930, 1e6)], "Stock") == (3e6, math.inf)               # a company's own are of one class, and it grew


def test_a_receipts_shares_at_home_are_none_of_its_receipts(monkeypatch):
    """Toyota's annual report has those at home, two to a receipt, as the dataset has of Honda: the number of receipts another vendor says of then stands."""
    of = lambda n=2e8, kind="ADR", **more: _told(filed=[(20210331, n)], security_type=kind, **more)
    ours = (8e7, asof_money.SLIPPED)
    assert of() == ours and of(paid={20210615: 20.0}) == (1.6e8, asof_money.SLIPPED)
    assert of(1.79e8) != ours and of(1.81e8) == ours                                        # over what there is today
    assert of(3.5e8, count=1.7e8, beside=[(20191231, 1.95e8), (20210331, 1.95e8), (20260930, 1.7e8)]) != (1.95e8, asof_money.SLIPPED)      # near enough to it
    assert of(kind="Stock") != ours
    home, right = ({"caps": ((20210301, 20210615, 20211001), (size,) * 3)} for size in (2e9, 8e8))
    assert _told(security_type="ADR", **home) == ours and _told(**home) is None and _told(security_type="ADR", **right) is None
    # not by a number that is of a class of it, or where its own reports say how many there were
    with monkeypatch.context() as m:
        m.setattr(asof_money, "MISCOUNTED", {"WHO"})
        assert of() != ours and _told(security_type="ADR") is None and _told(security_type="ADR", **home) is None
    with monkeypatch.context() as m:
        m.setitem(asof_money.PART, "WHO", 0.67)
        assert of() != ours and _told(security_type="ADR", **home) is None and _told(security_type="ADR") == (8e7, math.inf)
    monkeypatch.setitem(asof_money.REPORTED, "WHO", [(20211231, 5e7)])
    assert of() != ours and _told(security_type="ADR", **home) is None


def test_a_receipts_number_between_two_half_years():
    """Rentokil reports twice a year: from July 19 to its August report no number of the year before is in force any more."""
    half = [(20191231, 8e7), (20201001, 8e7), (20210930, 8.8e7), (20260930, 1e8), (20261215, 1e8)]
    assert _told(security_type="ADR", beside=half) == (pytest.approx(8e7 * 1.1 ** (257 / 364)), math.inf)
    assert _told(beside=half) is None                                                       # a company's own shares: as before
    assert _told(security_type="ADR", beside=half, count=2e8) is None                       # not the ones it has today


def test_a_day_the_dataset_counts_a_receipts_shares_at_home(market, monkeypatch):
    """Honda's size goes by the receipts there were, in a kept row (OLDA) as in a new one (NEWC); so does Toyota's, whose filings have those at
    home (LATE). OLDB is a company's own share."""
    from api.services.screener import asof_mcap, fmp_history
    who = ("OLDA", "OLDB", NEW, LATE)
    h.publish(NIGHT, {t: {"price": 10.0, "market_cap": 1e9, "security_type": "Stock" if t == "OLDB" else "ADR"} for t in who}, "nightly")
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((S1, S2, S3), tuple(close[t][s] * 4e8 for s in (S1, S2, S3))) for t in names if t in who and t != LATE})
    theirs = [_quarter(DAYS[-200], 9e7), _quarter(DAYS[-60], 9e7), _quarter(DAYS[-1], 1e8)]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": [_quarter(DAYS[-60], 3.6e8, "instant")] if t == LATE else [], fmp_history.BESIDE: theirs, "revenue_ttm": [_quarter(DAYS[-60], 4e9)]}
        for t in names if t in who})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(market_cap=rows[t]["price"] * 4e8, ps=rows[t]["price"] * 0.1) for t in ("OLDA", "OLDB")])
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t in who:
            size = rows[t]["price"] * (4e8 if t == "OLDB" else 9e7)
            assert rows[t]["market_cap"] == pytest.approx(size, rel=1e-4) and rows[t]["ps"] == pytest.approx(size / 4e9, rel=1e-3), (s, t)
            assert "shares_outstanding" not in rows[t], (s, t)


def test_a_cleaned_number_is_of_the_shares_the_price_was_paid_for(market, monkeypatch):
    """OLDA and NEWC made ten shares of one after those days, which the chart knows, and of the lists the filings' alone; OLDA two of one as
    well, which both have. A quarter another vendor has at five times their shares is put right on the shares of the day (Boqii in March 2025
    stood at 150 times its size). OLDB's price paid knows of no such split, and LATE's was a spin-off."""
    from api.services.screener import asof_mcap
    since = lambda r: [(datetime.datetime.strptime(str(NIGHT), "%Y%m%d").date().isoformat(), r)]
    who = ("OLDA", "OLDB", NEW, LATE)
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since(2.0) if t == "OLDA" else [] for t in names})
    market.filings_list.update({"OLDA": since(10.0) + since(2.0), "OLDB": since(10.0), NEW: since(10.0), LATE: since(1.281)})
    market.paid.update({"OLDA": 20.0, NEW: 10.0, LATE: 1.281})
    filed = [_quarter(DAYS[-220], 1e8), _quarter(DAYS[-130], 1.01e8), _quarter(DAYS[-60], 5e8), _quarter(NIGHT, 1.02e8)]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: {"shares_outstanding": filed} for t in names if t in who})
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(shares_outstanding=5e8 / f, market_cap=close[t][s] * 5e8) for t, f in (("OLDA", 2.0), ("OLDB", 1.0))])
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, k, n in (("OLDA", 20.0, 5.05e6), (NEW, 10.0, 1.01e7), ("OLDB", 1.0, 1.01e8), (LATE, 1.281, 1.01e8)):
            assert rows[t]["price"] == pytest.approx(close[t][s] * k, rel=1e-4) and rows[t]["shares_outstanding"] == pytest.approx(n), (s, t)
            assert rows[t]["market_cap"] == pytest.approx(close[t][s] * k * n, rel=1e-3), (s, t)


def test_a_company_whose_filings_say_nothing_or_count_one_class(market, monkeypatch):
    """Another vendor's number stands in for its size alone, where its newest one is today's: of OLDA the filings name no number in
    those days, of NEWC that of one class (its profit over its earnings per share says so), of LATE that of all, which stands. OLDB's
    other numbers end elsewhere. What rests on a count is filed or not there."""
    from api.services.screener import fmp_history
    n, night = {"OLDA": 1e8, "NEWC": 1e8, "OLDB": 1e8, "LATE": 1e8}, DAYS[-1]
    h.publish(NIGHT, {t: {"price": 10.0, "market_cap": 10.0 * x, "security_type": "Stock"} for t, x in n.items()}, "nightly")
    beside = {t: [_quarter(DAYS[-200], 7e7), _quarter(DAYS[-60], 8e7), _quarter(night, x)] for t, x in {"OLDA": 9e7, "NEWC": 9e7, "OLDB": 4e7, "LATE": 9e7}.items()}
    filed = {"OLDA": [], "NEWC": [_quarter(DAYS[-60], 2e7, "instant")], "OLDB": [], "LATE": [_quarter(DAYS[-60], 2e7, "instant")]}
    earned = {"NEWC": 2.0, "LATE": 8.0}                                                    # $160 million over it: 80 million, 20
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": filed[t], fmp_history.BESIDE: beside[t], "equity": [_quarter(DAYS[-60], 5e9)], "revenue_ttm": [_quarter(DAYS[-60], 4e9)],
            "net_income_ttm": [_quarter(DAYS[-60], 1.6e8)], "eps_diluted_ttm": [_quarter(DAYS[-60], earned.get(t, 2.0))]} for t in names if t in filed})
    monkeypatch.setattr(asof_money, "NEAR", 0)                                             # nor is today's number near enough
    market.as_it_was(monkeypatch)
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, m in (("OLDA", 8e7), ("NEWC", 8e7), ("LATE", 2e7)):
            assert rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * m, rel=1e-4) and rows[t]["ps"] == pytest.approx(rows[t]["market_cap"] / 4e9, rel=1e-3), t
        assert "shares_outstanding" not in rows["OLDA"] and not {"shares_outstanding", "book_value_ps", "revenue_ps"} & rows["NEWC"].keys()
        assert rows["LATE"]["shares_outstanding"] == pytest.approx(2e7) and rows["NEWC"]["eps_ttm"] == pytest.approx(2.0) and "market_cap" not in rows["OLDB"]


def test_a_year_after_such_a_quarter(market, monkeypatch):
    """What a company grew by in a year goes with the quarter of a year before; there is no other to tell it by."""
    said = [_quarter(20230901, 1.0e8), _quarter(DAYS[2], 7.0e8), _quarter(DAYS[62], 1.0e8), _quarter(DAYS[263], 1.01e8)]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: {"shares_outstanding": said} for t in names if t in ("OLDA", NEW)})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: rows["OLDA"].update(shares_outstanding=1.01e8, shares_chg_1y=-85.57))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert all(rows[t]["shares_outstanding"] == pytest.approx(1.01e8) and "shares_chg_1y" not in rows[t] for t in ("OLDA", NEW))


def test_a_market_value_from_before_a_later_split(market, monkeypatch):
    """New Fortress Energy, one share of fifty: the dataset has today's shares at the price of before that day. Of a name with no split
    since, a step like it is its own."""
    from api.services.screener import asof_mcap
    since = [(datetime.datetime.strptime(str(NIGHT), "%Y%m%d").date().isoformat(), 0.02)]
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since if t == NEW else [] for t in names})
    market.filings_list[NEW], market.paid[NEW] = since, 0.02
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": [_quarter(DAYS[-60], 1e8, "instant")]} for t in names if t in (NEW, "OLDA")})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {
        t: ((S1, S2, S3, NIGHT), tuple(close[t][s] * 1e8 * (1.0 if s == NIGHT else 0.02) for s in (S1, S2, S3, NIGHT))) for t in names if t in (NEW, "OLDA")})
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert rows[NEW]["price"] == pytest.approx(close[NEW][s] * 0.02, rel=1e-5) and rows[NEW]["market_cap"] == pytest.approx(close[NEW][s] * 1e8, rel=1e-5)
        assert rows["OLDA"]["market_cap"] == pytest.approx(close["OLDA"][s] * 0.02e8, rel=1e-5)


def test_a_slip_is_looked_for_by_both_lists_of_splits(market, monkeypatch):
    """... and a number of shares between two reports is put on the chart's shares by both."""
    seen, between, others = {}, {}, B._others
    monkeypatch.setattr(asof_traded, "cleaned", lambda metrics, *lists, fund=None: seen.update({id(metrics): (*lists, fund)}) or metrics)
    monkeypatch.setattr(B, "_others", lambda t, *a: between.update({t: a[-3:-1]}) or others(t, *a))
    held = {t: {"x": []} for t in OLD}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: held[t] for t in names if t in held})
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [("2030-01-02", 2.0)] if t == "OLDA" else [] for t in names})
    market.filings_list.update(OLDA=[("2030-01-02", 2.0), ("2031-01-02", 3.0)])
    names = B.todays_names
    monkeypatch.setattr(B, "todays_names", lambda *a, **k: {t: {**f, "is_etf": t == "OLDB"} for t, f in names(*a, **k).items()})
    market.run()
    assert sorted(map(str, seen.values())) == sorted(map(str, [([("2030-01-02", 2.0)], [("2030-01-02", 2.0), ("2031-01-02", 3.0)], False), ([], None, True)]))
    assert between["OLDA"] == ([("2030-01-02", 2.0)], [("2030-01-02", 2.0), ("2031-01-02", 3.0)]) and between["OLDB"] == ([], None)


def test_the_quarter_after_a_spin_off(market, monkeypatch):
    """eBay after PayPal: until its next filing the store has 2.376 times its shares, and the dataset that many times its size.
    OLDA's row is of the build before; NEWC's is new; OLDB's number is another vendor's and right; LATE's spin-off is longer ago."""
    from api.services.screener import asof_mcap
    monkeypatch.setattr(B, "NAMES_AT_ONCE", 1)
    gone = lambda ago: (datetime.datetime.strptime(str(S1), "%Y%m%d") - datetime.timedelta(days=ago)).date().isoformat()
    market.filings_list.update({t: [(gone(140 if t == "LATE" else 20), 2.376)] for t in ("OLDA", "NEWC", "OLDB", "LATE")})
    n = {"OLDA": 1e8 * 2.376, "NEWC": 1e8 * 2.376, "OLDB": 1e8 * 2.376, "LATE": 1e8}
    filed = {**{t: _quarter(DAYS[-60], n[t], "instant") for t in ("OLDA", "NEWC")}, "OLDB": _quarter(DAYS[-60], 1e8), "LATE": _quarter(DAYS[-40], 1e8, "instant")}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": [filed[t]], "equity": [_quarter(DAYS[-60], 5e9)]} for t in names if t in filed})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {
        t: ((S1, S2, S3), tuple(close[t][s] * n[t] * 1.01 for s in (S1, S2, S3))) for t in names if t in n})         # a size of its own
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: rows["OLDA"].update(shares_outstanding=n["OLDA"], book_value_ps=5e9 / n["OLDA"], market_cap=close["OLDA"][s] * n["OLDA"] * 1.01, pb=2.376,
                                                          shares_chg_1y=12.3))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert rows["OLDA"]["shares_chg_1y"] == pytest.approx(12.3)                          # no slip in its numbers: as it was worked out
        for t in ("OLDA", "NEWC", "OLDB", "LATE"):
            assert rows[t]["shares_outstanding"] == pytest.approx(1e8) and rows[t]["book_value_ps"] == pytest.approx(50.0, rel=1e-5), t
            assert rows[t]["market_cap"] == pytest.approx(close[t][s] * 1.01e8, rel=1e-5), t
        assert rows["OLDA"]["pb"] == pytest.approx(1.0)


def test_the_reports_numbers_are_on_todays_shares(monkeypatch):
    """What `asof_money.REPORTED` has of a company is asked for with its declared splits."""
    monkeypatch.setitem(asof_money.REPORTED, "X", [(20240101, 1e8), (20250331, 1e8)])
    others = lambda splits: B._others("X", [20240614], {20240614: 10.0}, lambda t: [{"t": 20240614, "c": 10.0, "v": 1e6}], None, None,
                                      {"size": 3e10, "count": 3e8, "counted": NIGHT, "security_type": "Stock"}, splits)[20240614][0]
    assert others([("2024-06-01", 3.0), ("2025-01-02", 2.0)]) == pytest.approx(6e8 * 6.0 ** (-165 / 455)) and others([]) == pytest.approx(1e8)


@pytest.mark.parametrize("paid", [2.0, 2.6])
def test_a_company_just_listed_has_the_size_of_its_shares_today(paid, market, monkeypatch):
    """LATE listed on 2024-12-03 and is looked at up to S2, OLDA long ago, NEWC a day before the year the rule looks at. By the
    chart's price, whatever was paid (2.6 times it: a spin-off since)."""
    monkeypatch.setattr(asof_money, "LISTED", 20241203)
    monkeypatch.setattr(asof_money, "FIRST_DAYS", (datetime.datetime.strptime(str(S2), "%Y%m%d") - datetime.datetime(2024, 12, 3)).days)
    night = {"LATE": ("2024-12-03", 1e9), "OLDA": ("2001-01-02", 1e9), "NEWC": ("2024-12-02", 1e9), "OLDB": (None, 1e9), "FUND": ("2024-12-03", 1e9)}
    h.publish(NIGHT, {t: {"price": 10.0, "market_cap": 10.0 * n, "ipo_date": d, "security_type": "ETF" if t == "FUND" else "Stock"}
                      for t, (d, n) in night.items()}, "nightly")
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: {"x": []} for x in t})
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [("2030-01-02", 2.0)] if t == "LATE" else [] for t in names})
    market.paid["LATE"] = paid
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {"market_cap": price * 4e8, "ps": 2.0, "pe_ttm": 15.0})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        n = 1e9 if s != S3 else 4e8                                     # S3 is past the window
        assert rows["LATE"]["market_cap"] == pytest.approx(rows["LATE"]["price"] / paid * n, rel=1e-5)
        assert (rows["LATE"]["ps"], rows["LATE"]["pe_ttm"]) == (pytest.approx(5.0 if s != S3 else 2.0), 15.0 * paid / 2.0)
        for t in ("OLDA", "NEWC", "OLDB", "FUND"):
            assert rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * 4e8, rel=1e-5) and rows[t]["ps"] == 2.0


def test_a_company_in_the_months_after_its_listing(market, monkeypatch):
    """Four companies that listed 88 days before S3, the day their first number of after it is known. OLDA stood at a fifth of its shares, and
    has made two of each since, NEWC at three times as many, both by its own count; OLDB's own first number counts one class. LATE is a receipt."""
    ago = lambda s, days: (datetime.datetime.strptime(str(s), "%Y%m%d") - datetime.timedelta(days=days)).strftime("%Y%m%d")
    listed = datetime.datetime.strptime(ago(S3, 88), "%Y%m%d").date().isoformat()
    h.publish(NIGHT, {t: {"price": 1.0, "ipo_date": listed, "security_type": k} for t, k in
                      {"OLDA": "Stock", "OLDB": "Stock", "NEWC": "Stock", "LATE": "ADR", "FUND": "ETF"}.items()}, "nightly")
    before, own = ago(S3, 100), "instant"
    filed = {"OLDA": [_quarter(before, 2e7), _quarter(S3, 1e8)], "OLDB": [_quarter(before, 9e7), _quarter(S3, 3e7, own)],
             "NEWC": [_quarter(before, 9e7, own), _quarter(S3, 3e7, own)], "LATE": [_quarter(before, 2e7), _quarter(S3, 1e8)]}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": filed[t], "revenue_ttm": [_quarter(before, 5e9)]} for t in names if t in filed})
    since = {"OLDA": [("2030-01-02", 2.0)]}
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since.get(t, []) for t in names})
    market.filings_list.update(since)
    market.paid["OLDA"] = 2.0
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, n in (("OLDA", 5e7), ("NEWC", 3e7), ("OLDB", 9e7 if s != S3 else 3e7), ("LATE", 2e7 if s != S3 else 1e8)):
            assert rows[t]["shares_outstanding"] == pytest.approx(n) and rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * n, rel=1e-5), (s, t)
            assert rows[t]["ps"] == pytest.approx(rows[t]["market_cap"] / 5e9, rel=1e-3) and rows[t]["revenue_ps"] == pytest.approx(5e9 / n, rel=1e-3)


def test_the_day_a_shell_became_the_company_is_as_good_as_a_listing(market, monkeypatch):
    """OLDA took its business over between S1 and S2 and says its shares on S3; NEWC did so before it said the number in force."""
    monkeypatch.setattr(asof_money, "shells", lambda: {"OLDA": [S2], NEW: [DAYS[-60]]})
    filed = {"OLDA": [_quarter(DAYS[-90], 2e7, "instant"), _quarter(S3, 1e8, "instant")], NEW: [_quarter(DAYS[-90], 2e7, "instant"), _quarter(DAYS[-50], 6e7, "instant")]}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: {"shares_outstanding": filed[t]} for t in names if t in filed})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, n in (("OLDA", 2e7 if s == S1 else 1e8), (NEW, 6e7)):
            assert rows[t]["shares_outstanding"] == pytest.approx(n) and rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * n, rel=1e-5), (s, t)


def test_no_first_number_before_the_listing_nor_of_a_company_new_this_year(monkeypatch):
    said = {"shares_outstanding": [_quarter(20201231, 1e7), _quarter(20210430, 5e7), _quarter(20210515, 9e7, "instant")]}
    other, point = said["shares_outstanding"][1:]
    asked = lambda day="2021-01-27", metrics=said, **more: B._first_said("X", metrics, {"ipo_date": day, "security_type": "Stock", **more})
    assert asked() == [(20210127, other)] and asked("2021-03-01") == [(20210301, point)] and asked(metrics=None) == [] == asked("2021-06-01")
    assert asked(None) == [] == asked("January 2021") and asked(is_etf=True) == [] == asked(security_type="ADR")
    late = {"shares_outstanding": [_quarter(20260201, 9e7, "instant")]}
    assert asked("2025-12-03", late)[0][0] == 20251203 and asked("2025-12-04", late) == []            # `_first_days` has it
    # a shell: another vendor may have the shares of the business it took over later, so for the days before only its own of before stands
    monkeypatch.setattr(asof_money, "shells", lambda: {"X": [20210110, 20210401]})
    assert asked() == [(20210110, other), (20210401, point)] and asked(security_type="ADR") == []
    monkeypatch.setattr(asof_money, "shells", lambda: {"X": [20210110, 20210516]})
    assert asked() == [(20210110, other), (20210127, point)]
    monkeypatch.setattr(asof_money, "shells", lambda: {"X": [20210515]})
    assert asked() == [(20210515, point)]
    monkeypatch.setattr(asof_money, "shells", lambda: {"X": [20210127]})
    assert asked() == [(20210127, other)] * 2 and asked(None) == [(20210127, other)]
    until = lambda s, first=point, metrics=said: B._until_said(metrics, s, 20210127, first)
    assert [until(s) for s in (20210126, 20210127, 20210514, 20210515)] == [None, False, False, None]
    ours = {"shares_outstanding": [_quarter(20201231, 1e7, "instant"), point]}
    assert until(20210127, metrics=ours) is True and until(20210127, [*point[:3], "fmp"], ours) is False


@pytest.mark.parametrize("stands, first, after, now, since, smaller", [
    (329e6, 49e6, 48e6, 45e6, (), True), (329e6, 49e6, 48e6, 120e6, (), True), (329e6, 49e6, 48e6, 135e6, (), False),       # Science Applications, and one nearer to the other
    (329e6, 49e6, 73e6, 45e6, (), True), (329e6, 49e6, 74e6, 45e6, (), False), (329e6, 49e6, 32e6, 45e6, (), False),         # the next report says as much
    (329e6, 49e6, None, 45e6, (), False), (None, 49e6, 48e6, 45e6, (), False), (329e6, 49e6, 48e6, None, (), False),
    # nobody knows today's: never put on fewer shares by the one of twenty it has made since; that one made up for it, or made more
    (100e6, 5e6, 5.1e6, None, [("2021-09-01", 0.05)], True), (100e6, 5e6, 5.1e6, None, [("2021-02-01", 0.05)], False), (100e6, 5e6, 5.1e6, None, [("2021-09-01", 0.1)], False),
    (100e6, 5e6, 5.1e6, None, [("2021-09-01", 1 / 15)], True), (19e6, 5e6, 5.1e6, None, [("2021-09-01", 0.2)], False), (21e6, 5e6, 5.1e6, None, [("2021-09-01", 0.2)], True),
    (100e6, 5e6, 5.1e6, 90e6, [("2021-09-01", 0.05)], True),
])
def test_a_companys_first_number_may_be_the_smaller_one_against_another_vendors(stands, first, after, now, since, smaller):
    said = {"shares_outstanding": [p for p in (_quarter(20201231, stands), _quarter(20210515, first, "instant"), _quarter(20210815, after, "instant")) if p[1]]}
    until = lambda s, p, **k: B._until_said(said, s, 20210127, p, since, since, now)
    own = _quarter(20210515, first, "instant")
    assert until(20210127, own) is smaller and until(20210126, own) is None is until(20210515, own)
    assert until(20210127, [*own[:3], "fmp"]) is False                                           # the other vendor's own first one: never


def test_a_size_on_the_charts_scale_where_no_number_is_in_force(market, monkeypatch):
    """The dataset's size of OLDA rests on the chart's price, a spin-off below the one paid, that of NEWC on the price paid. The number of
    shares both filed last is too old to be in force; the nearest is the one they filed next."""
    from api.services.screener import asof_mcap
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ("OLDA", NEW)}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {
        t: ((S1, S2, S3), tuple(close[t][s] * by * 1e8 for s in (S1, S2, S3))) for t, by in (("OLDA", 1.0), (NEW, 2.6)) if t in names})
    filed = [_quarter(DAYS[-250], 3e8), _quarter(DAYS[-1], 1e8)]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: {"shares_outstanding": filed} for t in names if t in close})
    market.paid.update({"OLDA": 2.6, NEW: 2.6})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t in close:
            assert rows[t]["price"] == pytest.approx(close[t][s] * 2.6, rel=1e-4) and "shares_outstanding" not in rows[t]
            assert rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * 1e8, rel=1e-4), t


def test_a_split_only_its_own_numbers_tell_of_is_on_every_day_before_the_next(market, monkeypatch):
    """OLDA (stored), NEWC (new) and LATE, a receipt, made one share of ten on S2. The filings' list lacks it, so the number counted before
    it stands until the next report, which comes after S3, and of NEWC is still to come: today's says it. The dataset goes by the same
    number. OLDB made no such share."""
    from api.services import massive
    from api.services.screener import asof_mcap
    since = [(f"{S2 // 10000}-{S2 // 100 % 100:02d}-{S2 % 100:02d}", 0.1)]
    who = ("OLDA", NEW, LATE)
    f = lambda t, s: 0.1 if t in who and s < S2 else 1.0
    chart = massive.get_grouped_daily_closes
    monkeypatch.setattr(massive, "get_grouped_daily_closes", lambda day, adjusted=True: {t: c * f(t, int(day.replace("-", ""))) for t, c in chart(day, adjusted).items()})
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: since if t in who else [] for t in names})
    h.publish(NIGHT, {t: {"price": 1.0, "security_type": k, **({"market_cap": 1.05e8} if t == NEW else {})} for t, k in
                      {"OLDA": "Stock", "OLDB": "Stock", NEW: "Stock", LATE: "ADR", "FUND": "ETF"}.items()}, "nightly")
    many = lambda t: 1e7 if t == LATE else 1e9
    filed = lambda t: {"shares_outstanding": [_quarter(DAYS[-60], many(t), "instant"), *([_quarter(NIGHT, 1.04e8, "instant")] if t != NEW else [])],
                       "eps_diluted_ttm": [_quarter(DAYS[-60], 0.2, "ttm")], "equity": [_quarter(DAYS[-60], 5 * many(t))]}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: filed(t) for t in names if t in (*who, "OLDB")})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((S1, S2, S3), tuple(close[t][s] * 1.02 * many(t) for s in (S1, S2, S3))) for t in names if t in (*who, "OLDB")})
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        x = f("OLDA", s)
        market.change(s, lambda rows: rows["OLDA"].update(shares_outstanding=1e9 / x, book_value_ps=5.0 * x, market_cap=close["OLDA"][s] * 1.02e9,
                                                          pb=close["OLDA"][s] * 1.02 / 5, eps_ttm=0.2 * x, pe_ttm=close["OLDA"][s] / 0.2))
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t in ("OLDA", NEW, LATE, "OLDB"):
            n, eps, x = (1e8, 2.0, f(t, s)) if t in ("OLDA", NEW) else (many(t), 0.2, 1.0)      # a receipt's are the shares at home
            assert rows[t]["price"] == pytest.approx(close[t][s] * f(t, s), rel=1e-4) and rows[t]["market_cap"] == pytest.approx(close[t][s] * n * 1.02, rel=1e-4), (s, t)
            assert rows[t]["shares_outstanding"] == pytest.approx(n / x) and rows[t]["book_value_ps"] == pytest.approx(5 * many(t) / n * x, rel=1e-4), (s, t)
            assert rows[t]["eps_ttm"] == pytest.approx(eps * x) and rows[t]["pe_ttm"] == pytest.approx(rows[t]["price"] / eps / x, rel=1e-4), (s, t)
            assert rows[t]["pb"] == pytest.approx(rows[t]["market_cap"] / 5 / many(t), rel=1e-3), (s, t)


@pytest.mark.parametrize("times", [5, 200])
def test_a_slip_the_dataset_repeats_goes_there_too(times, market, monkeypatch):
    """OLDA and NEWC in the quarter another vendor has at five times their shares (or two hundred, as Chesapeake before its split); the
    dataset is that number at the day's price for them. OLDB, with the same slip, has a size of its own there, and of LATE there is no
    other number for those days."""
    from api.services.screener import asof_mcap
    who = ("OLDA", "OLDB", NEW, LATE)
    slip = times * 1e8
    filed = [_quarter(DAYS[-220], 1e8), _quarter(DAYS[-130], 1.01e8), _quarter(DAYS[-60], slip), _quarter(NIGHT, 1.02e8)]
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": [p for p in filed if t != LATE or p is not filed[1]], "equity": [_quarter(DAYS[-60], 5e9)]} for t in names if t in who})
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ALL}
    by = {"OLDA": slip, NEW: 1.02 * slip, "OLDB": 3e8, LATE: slip}
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((S1, S2, S3), tuple(close[t][s] * by[t] for s in (S1, S2, S3))) for t in names if t in who})
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] for t in names for s in days if s in close[t]})
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(shares_outstanding=slip, book_value_ps=5e9 / slip, market_cap=close[t][s] * by[t], pb=close[t][s] * by[t] / 5e9) for t in OLD])
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert not any(rows[LATE].get(c) for c in ("shares_outstanding", "market_cap", "pb")), s
        for t, n in (("OLDA", 1.01e8), (NEW, 1.0302e8), ("OLDB", 3e8)):
            assert rows[t]["shares_outstanding"] == pytest.approx(1.01e8) and rows[t]["market_cap"] == pytest.approx(close[t][s] * n, rel=1e-3), (s, t)


def test_a_store_off_the_chart_where_no_number_is_in_force(market, monkeypatch):
    """Thomson Reuters in September 2018, before it bought a third of its shares back: the dataset's size was right, the price store's close
    twice the chart's, its filing's number a zero, and by today's number of shares half that size was nearer."""
    from api.services.screener import asof_mcap
    close = {t: {b["t"]: b["c"] for b in market.series[t]} for t in ("OLDA", NEW)}
    h.publish(NIGHT, {**{t: {"price": 1.0, "market_cap": 4.3e8, "security_type": "Stock"} for t in ("OLDA", "OLDB", NEW, LATE)}, "FUND": {"price": 1.0, "security_type": "ETF"}}, "nightly")
    monkeypatch.setattr(asof_mcap, "read", lambda path, names: {t: ((S1, S2, S3), tuple(close[t][s] * 7.1e8 for s in (S1, S2, S3))) for t in names if t in close})
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {
        t: {"shares_outstanding": [_quarter(DAYS[-180], 7.09e8), _quarter(DAYS[-20], 0.0, "inst")]} for t in names if t in close})
    monkeypatch.setattr(asof_scan, "_closes", lambda names, days: {(t, s): close[t][s] * 2.127 for t in names for s in days if t in close and s in close[t]})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        assert all(rows[t]["market_cap"] == pytest.approx(close[t][s] * 7.1e8, rel=1e-4) and not rows[t].get("shares_outstanding") for t in close), s


def test_a_first_number_that_is_the_smaller_one_on_the_days_before_it(market, monkeypatch):
    """OLDB listed 88 days before S3, held by another vendor at three times its shares until its own first count, as the next one and today's say too."""
    listed = (datetime.datetime.strptime(str(S3), "%Y%m%d") - datetime.timedelta(days=88)).date()
    h.publish(NIGHT, {t: {"price": 1.0, "market_cap": 3.2e7, "ipo_date": listed.isoformat(), "security_type": k} for t, k in
                      {"OLDA": "Stock", "OLDB": "Stock", "NEWC": "Stock", "LATE": "Stock", "FUND": "ETF"}.items()}, "nightly")
    before = (listed - datetime.timedelta(days=12)).strftime("%Y%m%d")
    said = lambda n: {"shares_outstanding": [_quarter(before, 9e7), _quarter(S3, 3e7, "instant"), _quarter(NIGHT, n, "instant")]}
    monkeypatch.setattr(B, "_w_fund_metrics", lambda names, filed_by=None: {t: said({"OLDB": 3.1e7, NEW: 5e7}[t]) for t in names if t in ("OLDB", NEW)})
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        for t, n in (("OLDB", 3e7), (NEW, 3e7 if s == S3 else 9e7)):
            assert rows[t]["shares_outstanding"] == pytest.approx(n) and rows[t]["market_cap"] == pytest.approx(rows[t]["price"] * n, rel=1e-5), (s, t)


def test_the_nearest_number_of_shares():
    said = {"shares_outstanding": [_quarter(20200630, 4e8), _quarter(20200930, None), _quarter(20210331, 1e8)]}
    since = [("2021-02-01", 2.0), ("2024-01-02", 5.0)]                                  # in both lists: a number is on today's shares
    assert B._nearest(said, 20210201, since, since) == pytest.approx(1e8 / 5.0) and B._nearest(said, 20210129, since, since) == pytest.approx(1e8 / 10.0)
    assert B._nearest(said, 20210129, [], since) == pytest.approx(1e8 / 5.0)            # the chart knows of no split: its list is the measure
    assert B._nearest(said, 20200915, [], []) is None                                   # one is in force
    assert B._nearest(said, 20201201, [], []) == 1e8                                    # the one withheld is nobody's
    assert B._nearest({}, 20210129, [], []) is None is B._nearest(None, 20210129, [], [])


def test_the_first_months_end():
    names = {"NEW": {"ipo_date": "2026-06-12", "count": 13.6e9}, "NOTE": {"ipo_date": "2026-06-12", "count": 1e6}, "FUND": {"ipo_date": "2026-06-12", "count": 1e6, "is_etf": True},
             "NONE": {"ipo_date": "2026-06-12"}, "ODD": {"ipo_date": "June 2026", "count": 1e6}, "OLD": {"ipo_date": "2025-06-05", "count": 1e6}}
    assert B._first_days(names, {"NOTE": 1e6}) == {"NEW": (20260612, 20261229, 13.6e9)}


def test_a_count_that_is_still_the_same_needs_no_trading():
    """Valhi, nine tenths in one hand: $4.5 billion in June 2012 with 600,000 dollars traded a day, and as many shares today."""
    row = {"market_cap": 4.48e9, "price": 13.22, "dollar_vol_30d": 6e5}
    told = lambda size, count, close=13.22 * 12: B._believable(row, {"size": size, "count": count}, close)
    assert told(0.52e9, 28.5e6) and not told(0.52e9, 20e6) and not told(0.2e9, 28.5e6) and not B._believable(row, {}, 13.22 * 12)
    assert told(12e9, 20e6)                                                             # large today
    assert B._believable(row, {}, 13.22) and B._believable(row, {}, None)               # no reverse split since, or no chart


def test_a_company_without_a_number_of_today():
    """Black Hills on 2012-06-15, merged in 2026: a number of shares filed a thousand times too high. PureTech in 2023 was right."""
    told = lambda worth, traded, **facts: B._believable({"market_cap": worth, "price": 32.56, "dollar_vol_30d": traded}, facts, 32.56)
    assert not told(1435.6e9, 7.6e6) and not told(60e9, None) and told(60e9, 60e9 * 36e-6) and told(49e9, 0.0)
    assert told(1435.6e9, 7.6e6, count=7e7, size=2.3e9) and (asof_money.UNHEARD_OF, asof_money.HARDLY) == (50e9, 0.00002)


ADP = {"price": 42.5, "shares_outstanding": 528.7e6, "market_cap": 2.793e9, "ps": 0.3, "pb": 0.5, "p_fcf": 1.7, "p_ocf": 1.5, "fcf_yield": 58.0,
       "eps_ttm": 2.2, "pe_ttm": 19.3}


def _both(row, close=42.5, held=None, **facts):
    row = dict(row)
    asof_money.as_both_say(row, close, held, {"count": 401.9e6, "security_type": "Stock", **facts})
    return row


def test_a_size_both_numbers_of_shares_contradict():
    """Automatic Data Processing on 2008-06-16: $22.5 billion by the filing, 17.1 by today's number, held at 2.8."""
    got, k = _both(ADP), 42.5 * 528.7e6 / 2.793e9
    assert got["market_cap"] == pytest.approx(42.5 * 528.7e6) and got["fcf_yield"] == pytest.approx(58.0 / k)
    assert all(got[c] == pytest.approx(ADP[c] * k) for c in ("ps", "pb", "p_fcf", "p_ocf")) and (got["eps_ttm"], got["pe_ttm"], got["shares_outstanding"]) == (2.2, 19.3, 528.7e6)
    assert _both({**ADP, "market_cap": 81e9})["market_cap"] == pytest.approx(42.5 * 528.7e6)        # as much too large (Qiagen)
    assert _both(ADP, close=42.5 * 1.49, count=401.9e6 / 1.49) == got and _both(ADP, close=4.25, count=4019e6) == got
    assert _both(got) == got


@pytest.mark.parametrize("row, facts", [
    ({**ADP, "market_cap": 7.6e9}, {}),                                # a third of the filed one: near enough
    ({**ADP, "market_cap": 55e9}, {}),                                 # under three times the filed one, if not today's
    ({**ADP, "market_cap": 6e9}, {}),                                  # near enough to today's, if not to the filed one
    (ADP, {"count": 1400e6}), (ADP, {"count": 200e6}),                 # the two numbers differ themselves
    (ADP, {"security_type": "ADR"}), (ADP, {"count": None}),
    (ADP, {"close": 42.5 * 1.5, "count": 401.9e6 / 1.5}),              # it has merged its shares since
    ({**ADP, "shares_outstanding": None}, {}), ({**ADP, "market_cap": None}, {}), ({**ADP, "price": None, "market_cap": 1e9}, {"held": 1e9})])
def test_a_size_that_stands(row, facts):
    assert _both(row, **facts) == row


def test_a_filed_number_that_went_with_the_charts_price():
    """Commerce Bancshares in June 2010: $37.58 paid, $17.22 on the chart for its stock dividends since; another vendor's number is
    on the chart's scale. Paid times that number is 2.9 times what today's number says."""
    row = {"price": 37.58, "shares_outstanding": 173.257e6, "market_cap": 18160.0, "ps": 1e-5}
    assert _both(row, close=17.2158, held=17.2158 * 173.257e6, count=148.63e6)["market_cap"] == pytest.approx(17.2158 * 173.257e6)
    assert _both(row, close=17.2158, count=130e6)["market_cap"] == 18160.0


def test_a_rebuilt_day_takes_the_size_both_say(market, monkeypatch):
    """All are held at a tenth: OLDA a company (which a part has left since: 1.3 times the chart's price was paid), NEWC a note, LATE
    a receipt, FUND a fund, whose shares grow by the day; and OLDB has made one share of a hundred since."""
    night = {t: {"price": 10.0, "market_cap": 10.0 * 9e8, "security_type": "ADR" if t == "LATE" else "Stock"} for t in ("OLDA", "OLDB", "NEWC", "LATE")}
    h.publish(NIGHT, {**night, "FUND": {"price": 10.0, "market_cap": 10.0 * 9e8, "security_type": "ETF"}}, "nightly")
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: {"x": []} for x in t})
    monkeypatch.setattr(B, "beside_the_share", lambda names, filed_by: {"NEWC": 9e8})
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: [("2030-01-02", 0.01)] if t == "OLDB" else [] for t in names})
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {
        "market_cap": price * 1e8, "shares_outstanding": 1e9, "ps": 2.0})
    market.paid.update(OLDB=0.01, OLDA=1.3)
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        by = {t: rows[t]["market_cap"] / rows[t]["price"] / 1e9 if rows[t].get("market_cap") else None for t in ("OLDA", "OLDB", "NEWC", "LATE", "FUND")}
        assert by == {"OLDA": pytest.approx(1.0), "OLDB": pytest.approx(10.0), "NEWC": pytest.approx(0.9), "LATE": pytest.approx(0.1), "FUND": pytest.approx(0.1)}, s
        assert rows["OLDA"]["ps"] == pytest.approx(2.0 * 13.0) and rows["LATE"]["ps"] == 2.0       # as many times as its size


def test_a_preferred_share_is_not_rated_for_its_companys_size(market, monkeypatch):
    names = {"OLDA": {"price": 10.0, "market_cap": 4e11}, "NEWC": {"price": 25.0}}
    h.publish(NIGHT, {t: {"security_type": "Stock", **r} for t, r in names.items()}, "nightly")
    seen = []
    real = AC.rated
    monkeypatch.setattr(AC, "rated", lambda rows, curated: seen.append(real(rows, curated)) or seen[-1])
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: (by if by is not None else {}).update(dict.fromkeys(t, 7)) or {x: {"x": []} for x in t})
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: dict(COMPANY))
    market.run()
    assert seen and all("OLDA" in day and "NEWC" not in day for day in seen)


def test_a_day_is_not_stored_with_a_short_list(market):
    del market.store.objs[h.session_key(NIGHT)]
    h._LOADED.clear()
    import os
    for name in os.listdir(h.cache_dir()):
        if name.endswith(".bin"):
            os.remove(os.path.join(h.cache_dir(), name))
    with pytest.raises(h.StoreUnavailable):
        market.run()
    assert h.session_key(S1) not in market.store.objs
    assert set(B.todays_names(strict=False)) == set(OLD)                    # a trial run goes on with what there is


# ── what is ranked across the day ───────────────────────────────

def _day_rows(n=300, seed=7):
    import random
    rnd = random.Random(seed)
    rows, ratings = {}, {}
    for i in range(n):
        t = f"S{i:03d}"
        rows[t] = {"price": 30.0, "dollar_vol_30d": 5e7, "security_type": "Stock", "market_cap": 1e9, "eps_growth": rnd.uniform(-50, 150),
                   "rev_growth": rnd.uniform(-20, 80), "op_margin": rnd.uniform(-10, 40), "roe": rnd.uniform(-10, 40),
                   "rs_return": rnd.uniform(-30, 60), AC.ACCDIS_RATIO: rnd.uniform(0.5, 2.0)}
        ratings[t] = {"bars": 260, "score": rnd.random()}
    return rows, ratings


RATINGS = ("rating_eps", "rating_growth", "rating_smr", "accdis", "uct_composite")


def test_a_fund_or_a_small_company_is_not_rated_and_moves_nobody():
    rows, ratings = _day_rows()
    AC.session_pass(20240105, rows, ratings, curated=set())
    want = {t: {c: r.get(c) for c in RATINGS} for t, r in rows.items()}
    more, ratings = _day_rows()
    for i in range(200):
        kind, size = (("ETF", 9e9), ("Stock", 50e6), ("Stock", None))[i % 3]
        more[f"X{i:03d}"] = {**more[f"S{i:03d}"], "security_type": kind, "market_cap": size}
        ratings[f"X{i:03d}"] = {"bars": 260, "score": 0.5}
    AC.session_pass(20240105, more, ratings, curated=set())
    assert {t: {c: more[t].get(c) for c in RATINGS} for t in want} == want
    for i in range(200):
        assert not {*RATINGS, AC.ACCDIS_RATIO} & set(more[f"X{i:03d}"])


def test_a_name_of_the_nights_own_list_is_rated_whatever_its_size():
    rows = {"SMALL": {"security_type": "Stock", "market_cap": 1e6}, "LISTED": {"security_type": "Stock", "market_cap": 1e6},
            "BIG": {"security_type": "ADR", "market_cap": 5e9}, "FUND": {"security_type": "ETF", "market_cap": 5e9}}
    assert AC.rated(rows, {"LISTED"}) == {"LISTED", "BIG"}


def test_what_was_ranked_among_fewer_names_goes():
    from api.services.screener import rs_post_pass as RP
    ranked = {*AC._RATING_KEEP, *B.RS_COLUMNS.values(), "rs_rating_chg_5", "rs_rating_chg_20", "rs_rank", "rs_rating_pos",
              "rs_rating_pos_n", "rs_rating_prev20", "rs_rating_session", *(c for c, _ in RP.PERIOD_PLACES)}
    row = {**{c: 1.0 for c in ranked}, "price": 5.0, "eps_growth": 3.0}
    AC.unrank(row)
    assert row == {"price": 5.0, "eps_growth": 3.0}


def test_a_stored_row_gets_the_builders_own_columns(market):
    from api.services.screener import snapshot_builder
    bars = market.series["NEWC"]
    row = snapshot_builder.build_row("NEWC", bars[-asof_scan.ROW_WINDOW:], None, {}, spy_bars=market.series["SPY"], rsp_bars=market.series["RSP"],
                                     spy_closes=[b["c"] for b in market.series["SPY"]])
    got = AC.added(bars[-asof_scan.ROW_WINDOW:])
    assert {c: got.get(c) for c in AC.ADDED if c != "base_pivot_dist_pct"} == {c: row.get(c) for c in AC.ADDED if c != "base_pivot_dist_pct"}
    assert got["rsi14_weekly"] is not None and AC.ACCDIS_RATIO in got
    old = {"price": 110.0, "base_pivot_px": 100.0}
    AC.pivot_distance(old)
    assert old["base_pivot_dist_pct"] == 10.0
    for lacks in ({"price": 110.0}, {"price": 110.0, "base_pivot_px": 0.0}, {"base_pivot_px": 100.0}):
        AC.pivot_distance(lacks)
        assert "base_pivot_dist_pct" not in lacks


def test_a_block_of_days_gives_each_day_the_row_it_gets_alone(market):
    """SPY's weekly bars are kept for a whole block (half of a rebuild's time was making them for every row), and for no other."""
    block = asof_scan._w_ticker_block(["NEWC", "OLDA"], [S2, S3], {})
    block.update(asof_scan._w_ticker_block(["NEWC", "OLDA"], [S1], {}))            # the same process, an older block
    for s in (S1, S2, S3):
        alone = asof_scan._build_chunk(s, ["NEWC", "OLDA"], {})
        for t, row in alone.items():
            assert row and {c: block[s][t].get(c) for c in row} == row, (s, t)


def test_the_all_time_high_of_a_past_day_is_the_whole_charts(market, monkeypatch):
    """A row is made of the newest 5,000 bars. By those alone Cisco stood at its all-time high in August 2021, 29% under March 2000."""
    chart = market.series["OLDA"]
    monkeypatch.setattr(asof_scan, "DEEP_BARS", 260)
    at = next(i for i, b in enumerate(chart) if b["t"] == S1)
    assert at > 260 + 20
    first, older, later = at - 260 - 15, [dict(b) for b in chart], dict(chart[-1])
    older[first].update(h=900.0)                                                  # before the bars the rows are made of
    later.update(t=20991231, h=5000.0)                                            # after the day: says nothing about it
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: [*older, later] if t == "OLDA" else market.series[t])
    block = asof_scan._w_ticker_block(["OLDA"], [S1, S2, S3], {})
    for s in (S1, S2, S3):
        alone, close = asof_scan._build_chunk(s, ["OLDA"], {})["OLDA"], next(b["c"] for b in older if b["t"] == s)
        for row in (block[s]["OLDA"], alone):
            assert row["dist_ath_pct"] == pytest.approx((close / 900.0 - 1) * 100, abs=0.01), s
            assert row["new_ath"] in (False, 0) and row["dist_52w_high_pct"] > -50                 # the year's high is the year's
    older[first].update(h=chart[first]["h"])
    peak = {**next(b for b in older if b["t"] == S2)}
    next(b for b in older if b["t"] == S2).update(h=800.0)
    block = asof_scan._w_ticker_block(["OLDA"], [S1, S2, S3], {})
    assert block[S1]["OLDA"]["dist_ath_pct"] > -50                                # the day before the high: not yet
    assert block[S2]["OLDA"]["new_ath"] in (True, 1)
    assert block[S3]["OLDA"]["dist_ath_pct"] == pytest.approx((next(b["c"] for b in older if b["t"] == S3) / 800.0 - 1) * 100, abs=0.01)
    assert peak["h"] < 800.0


def test_the_highest_price_of_a_chart_up_to_a_day():
    bars = [{"t": 20200101 + i, "o": 1.0, "h": h, "l": 1.0, "c": 1.0} for i, h in enumerate((5.0, 9.0, 7.0, float("nan"), 11.0))]
    tops = asof_scan._tops(bars)
    assert [asof_scan._top_at(tops, d) for d in (20191231, 20200101, 20200102, 20200103, 20200104, 20200105, 20300101)] == [None, 5.0, 9.0, 9.0, 9.0, 11.0, 11.0]
    assert asof_scan._top_at(asof_scan._tops([]), 20200101) is None


# ── how it runs ────────────────────────────────────────────────

def test_the_newest_days_come_first_and_in_small_blocks():
    todo = [20260105, 20210104, 20201231, 20130102, 20121231, 20060103]
    assert B._blocks(todo, 0) == [[20260105, 20210104, 20201231, 20130102, 20121231, 20060103]]          # fewer than one block
    many = [20260100 + i for i in range(45, 0, -1)] + [20200100 + i for i in range(85, 0, -1)] + [20100100 + i for i in range(170, 0, -1)]
    assert [len(b) for b in B._blocks(many, 0)] == [20, 20, 20, 40, 40, 80, 80]
    assert sum(B._blocks(many, 0), []) == many
    assert [len(b) for b in B._blocks(many, 100)] == [100, 100, 100]


@pytest.mark.parametrize("cores,want", [(32, 26), (64, 26), (16, 10), (8, 9), (None, 9)])
def test_as_many_processes_as_cores_to_spare(monkeypatch, tmp_path, cores, want):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SCREENER_HISTORY_BACKFILL_WORKERS", raising=False)
    monkeypatch.setattr(sup.os, "cpu_count", lambda: cores)
    assert sup._workers() == want
    monkeypatch.setenv("SCREENER_HISTORY_BACKFILL_WORKERS", "5")
    assert sup._workers() == 5
    assert "--block" not in sup.command(5)
    assert sup.child_env()["OPENBLAS_NUM_THREADS"] == "1"


def test_bars_are_judged_as_before():
    from api.services.screener.technicals import usable_bars

    def as_before(bars):
        def ok(v):
            return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v
        return [b for b in (bars or []) if all(ok(b.get(k)) for k in ("o", "h", "l", "c"))]
    import itertools
    odd = [1.5, 2, None, float("nan"), float("inf"), True, "3", 0.0, -1.0]
    bars = [dict(zip("ohlc", v)) for v in itertools.product(odd, repeat=4)] + [{}, {"c": 1.0}, {"o": 1.0, "h": 1.0, "l": 1.0}]
    assert [id(b) for b in usable_bars(bars)] == [id(b) for b in as_before(bars)] and len(usable_bars(bars)) == 5 ** 4
    assert usable_bars(None) == [] == usable_bars([])


# ── what the readers keep in memory ──────────────────────────────

def test_the_days_in_memory_are_bounded_by_their_size(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(tmp_path))
    r2 = FakeR2()
    r2.install(monkeypatch)
    monkeypatch.setattr(h, "_LOADED", {})
    for d in range(1, 9):
        r2.objs[h.session_key(20240100 + d)] = h.encode_session(20240100 + d, {f"T{i}": {"price": i * 1.7 + d} for i in range(500)}, "backfill")
    size = len(r2.objs[h.session_key(20240101)])
    monkeypatch.setattr(h, "_LOADED_MAX_BYTES", int(size * 3.5))
    for d in range(1, 9):
        assert h.load(20240100 + d).size == len(r2.objs[h.session_key(20240100 + d)])
    assert sorted(h._LOADED) == [20240106, 20240107, 20240108]
    monkeypatch.setattr(h, "_LOADED_MAX_BYTES", 10)
    assert h.load(20240101) is not None and sorted(h._LOADED) == [20240101]        # the one being read stays


def test_a_day_says_which_build_made_it(tmp_path):
    rows = {"AAA": {"price": 1.0}}
    assert h.Session(h.encode_session(20240105, rows, "backfill", 4)).version == 4
    assert h.Session(h.encode_session(20240105, rows, "nightly")).version == 0


# ── past earnings dates ─────────────────────────────────────────

def test_a_companys_reports_are_found_by_either_number(tmp_path):
    """SEC's ticker list had no NWE and UTZ on 12-29, and gave Sysco's to a new parent company with no reports yet."""
    import zipfile

    def filings(*days):
        return json.dumps({"filings": {"recent": {"form": ["8-K"] * len(days), "items": ["2.02"] * len(days), "filingDate": list(days),
                                                  "acceptanceDateTime": [f"{d}T12:00:00.000Z" for d in days]}}})
    p = tmp_path / "submissions.zip"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("CIK0000000021.json", filings("2026-11-24"))
        z.writestr("CIK0000000022.json", filings("2015-05-01", "2026-08-04"))
        z.writestr("CIK0000000031.json", filings("2020-02-03"))
    got = EH.parse_zip(str(p), ["SYY", "NWE", "AAA", "NONE"], {"SYY": 21, "AAA": 31}, {"SYY": 22, "NWE": 31, "AAA": 31})
    assert {t: [d for d, _s in v] for t, v in got.items()} == {
        "SYY": ["2015-05-01", "2026-08-04", "2026-11-24"], "NWE": ["2020-02-03"], "AAA": ["2020-02-03"]}
    assert EH.parse_zip(str(p), ["SYY", "NWE"], {"SYY": 21}) == {"SYY": [("2026-11-24", got["SYY"][-1][1])]}


def test_a_table_made_for_the_old_list_is_made_again(tmp_path):
    db = str(tmp_path / "eh.db")
    EH.write({"AAA": [("2024-02-01", "amc")]}, db)
    assert not EH.stale(db)
    with sqlite3.connect(db) as c:
        c.execute("DELETE FROM meta WHERE key = 'holds'")
    assert EH.built_at(db) and EH.stale(db)


def test_reports_are_kept_for_every_company_and_no_fund(monkeypatch):
    monkeypatch.setattr(B, "todays_names", lambda strict: {"A": {"is_etf": False}, "F": {"is_etf": True}, "N": {"is_etf": None}})
    assert EH.names() == ["A", "N"]


def test_a_report_still_to_come_is_the_calendars():
    coming = [(20261204, "2027-02-11", "amc"), (20261210, "2027-02-12", "bmo")]
    filed = [(20260804, "bmo"), (20261104, "bmo")]
    assert EH.columns_at(filed, 20261120, coming)[0] == {"next_earnings_date": "2027-02-11", "days_to_earnings": 83, "earnings_session": "amc"}
    assert EH.columns_at(filed, 20261209, coming)[0]["next_earnings_date"] == "2027-02-12"          # as the next night had it
    assert EH.columns_at(filed, 20261020, coming)[0]["next_earnings_date"] == "2026-11-04"          # a filed one wins
    assert EH.columns_at(filed, 20261222, coming)[0] == {} == EH.columns_at(filed, 20261120, None)[0]
    # a company with no filed reports: one may have come in between, unless the nights on both sides agree
    assert EH.columns_at([], 20261120, coming) == ({}, None)
    same = [(20261204, "2027-02-11", "amc"), (20261208, "2027-02-11", None)]
    assert EH.columns_at([], 20261207, same)[0] == {"next_earnings_date": "2027-02-11", "days_to_earnings": 66, "earnings_session": "tbd"}
    assert EH.columns_at([], 20261207, coming)[0] == {}
    assert EH.columns_at(filed, 20270301, [(20270305, "2027-02-11", "amc")])[0] == {}                # a date gone by


def test_a_rebuilt_day_has_the_report_still_to_come(market):
    h.publish(NIGHT, {t: {"price": 1.0, "security_type": "Stock", "next_earnings_date": "2025-06-02"} for t in ("OLDA", "NEWC")}, "nightly")
    EH.write({"OLDA": [("2024-08-01", "amc")]})
    h._LOADED.clear()
    market.run()
    rows = B.rows_of(market.day(S3))
    assert rows["OLDA"]["next_earnings_date"] == "2025-06-02" and "next_earnings_date" not in rows["NEWC"]


def test_a_run_reads_each_chart_from_the_store_once(market, monkeypatch):
    asked, real = [], asof_scan.served_daily
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: asked.append(t) or real(t))
    monkeypatch.setattr(B, "ThreadPoolExecutor", lambda max_workers: ThreadPoolExecutor(1))      # Windows replaces no open file
    assert market.run(block=1)["written"] == 3                              # three blocks
    assert {t: asked.count(t) for t in (*OLD, NEW, FUND, LATE)} == dict.fromkeys((*OLD, NEW, FUND, LATE), 1)


def test_the_runs_own_copy_is_what_the_chart_serves(market, tmp_path):
    read = B._charts(["OLDA", "LATE", "NONE"], str(tmp_path), 0)
    for t in ("OLDA", "LATE"):
        assert read(t) == asof_scan.served_daily(t) and type(read(t)[0]["t"]) is int
    assert read("NONE") == []


def test_a_chart_that_could_not_be_read_is_asked_for_again(market, monkeypatch, tmp_path):
    real, fails = asof_scan.served_daily, ["OLDA"]

    def served(t):
        if t in fails:
            fails.remove(t)
            raise OSError("the store is busy")
        return real(t)
    monkeypatch.setattr(asof_scan, "served_daily", served)
    read = B._charts(["OLDA", "OLDB"], str(tmp_path), 0)
    assert read("OLDA") == real("OLDA") and read("OLDB") == real("OLDB")
    market.series["LATE"][:] = []                                           # empty now, and there for the next block
    read = B._charts(["LATE"], str(tmp_path), 1)
    market.series["LATE"][:] = [dict(b) for b in BARS["LATE"]]
    assert read("LATE") == real("LATE") != []


def test_dates_remembered_change_no_value(market, monkeypatch):
    import importlib
    before = asof_scan._w_ticker_block([*OLD, NEW, "LATE"], [S1, S2, S3], {})
    asked = {}
    for path, names in asof_scan.DATE_HELPERS.items():
        mod = importlib.import_module(path)
        for name in names:
            fn = getattr(mod, name)
            assert not hasattr(fn, "cache_info")
            monkeypatch.setattr(mod, name, fn)                               # put back when the test ends
            asked[path, name] = [(x, fn(x)) for x in ((20240229, 20241231, "2024-02-29") if name != "_iso_day_dt" else ("2024-02-29", "2024-12-31"))
                                 if name != "_iso_week_key" or type(x) is int]
    asof_scan._remember_dates()
    asof_scan._remember_dates()                                              # once is enough, twice is no harm
    asof_scan._BLOCK.clear()
    after = asof_scan._w_ticker_block([*OLD, NEW, "LATE"], [S1, S2, S3], {})
    assert after == before and set(before[S3]) == {*OLD, NEW, "LATE"}
    for (path, name), pairs in asked.items():
        fn = getattr(importlib.import_module(path), name)
        assert fn.cache_info().currsize and [fn(x) for x, _ in pairs] == [y for _, y in pairs]


# ── slower, or paused, without a deploy ──────────────────────────

@pytest.fixture
def pace_file(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    return tmp_path / "screener_history_pace.txt"


def _utc(text):
    return datetime.datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=datetime.timezone.utc).timestamp()


def test_the_pace_is_what_the_file_says(pace_file):
    assert sup.pace(26) == 26                                              # no file: full speed
    for text, n in (("", 26), ("6\n", 6), ("0", 0), ("99", 26), ("-1", 0), ("6\n\n9\n", 9)):
        pace_file.write_text(text)
        assert sup.pace(26) == n, text
    pace_file.write_text("2026-12-30T00:50Z 0\n2026-12-30T04:45Z 26\n2026-12-30T06:20Z 0\n2026-12-30T10:00Z 10\n")
    for at, n in (("2026-12-30 00:49", 26), ("2026-12-30 00:50", 0), ("2026-12-30 04:44", 0), ("2026-12-30 04:45", 26),
                  ("2026-12-30 06:20", 0), ("2026-12-30 09:59", 0), ("2026-12-30 10:00", 10), ("2027-01-05 00:00", 10)):
        assert sup.pace(26, _utc(at)) == n, at


def test_a_line_that_cannot_be_read_is_a_pause(pace_file):
    for text in ("pause", "2026-12-30 10:00 26", "tomorrow 26", "2026-12-30T10:00Z", "2099-01-01T00:00Z many", "26\n2099-01-01T00:00 5"):
        pace_file.write_text(text)
        assert sup.pace(26) == 0, text


def test_the_supervisor_starts_nothing_while_paused(pace_file, monkeypatch):
    monkeypatch.setattr(sup, "other_backfill_running", lambda own_pid=None: False)
    for name in ("_repair_and_coverage", "refresh_earnings", "run_child"):
        monkeypatch.setattr(sup, name, lambda *a, name=name, **k: pytest.fail(f"{name} during a pause"))
    pace_file.write_text("0")
    assert 0 < sup.tick() <= 300 and sup.read_status()["state"].startswith("paused")
    pace_file.unlink()
    with pytest.raises(pytest.fail.Exception):
        sup.tick()


class _Pool:
    """A process pool that finishes a piece when told to."""
    all = []

    def __init__(self, max_workers, **k):
        self.size, self.pieces, self.closed = max_workers, [], False
        _Pool.all.append(self)

    def submit(self, fn, *a):
        assert not self.closed
        self.pieces.append((Future(), fn, a))
        return self.pieces[-1][0]

    def finish(self, n=1):
        for f, fn, a in [p for p in self.pieces if not p[0].done()][:n]:
            try:
                f.set_result(fn(*a))
            except Exception as e:                                     # noqa: BLE001
                f.set_exception(e)

    def open(self):
        return sum(not f.done() for f, _, _ in self.pieces)

    def shutdown(self, **k):
        assert not self.open(), "closed with pieces in progress"
        self.closed = True


def _until(what):
    end = time.monotonic() + 10
    while not what():
        assert time.monotonic() < end, "waited in vain"
        time.sleep(0.005)


@pytest.fixture
def paced(monkeypatch):
    allowed = {"n": 3}
    _Pool.all = []
    monkeypatch.setattr(B, "ProcessPoolExecutor", _Pool)
    monkeypatch.setattr(B, "PACE_LOOK_S", 0.01)
    monkeypatch.setattr(sup, "pace", lambda most: min(most, allowed["n"]))
    pool = B._Paced(26)
    yield pool, allowed, _Pool.all
    allowed["n"] = 26
    for p in _Pool.all:
        p.finish(99)
    pool.close()


def test_no_more_pieces_at_once_than_the_pace_allows(paced):
    pool, _, opened = paced
    out = [pool.submit(lambda x: x * 2, i) for i in range(8)]
    _until(lambda: opened and opened[0].open() == 3)
    time.sleep(0.05)
    assert len(opened) == 1 and opened[0].size == 3 and opened[0].open() == 3
    for done in range(1, 9):
        _until(lambda: opened[0].open() > 0)
        opened[0].finish()
        assert opened[0].open() <= 3
    assert [f.result(10) for f in out] == [i * 2 for i in range(8)]       # each piece its own answer


def test_a_pause_ends_the_processes_and_loses_nothing(paced):
    pool, allowed, opened = paced
    out = [pool.submit(lambda x: x, i) for i in range(6)]
    _until(lambda: opened and opened[0].open() == 3)
    allowed["n"] = 0
    for left in (2, 1, 0):
        time.sleep(0.05)
        assert not opened[0].closed                                        # pieces in progress end first ...
        opened[0].finish()
        time.sleep(0.05)
        assert opened[0].open() == left                                    # ... and no other takes their place
    _until(lambda: opened[0].closed)
    time.sleep(0.05)
    assert len(opened) == 1 and not any(f.done() for f in out[3:])        # nothing runs, and no process is there
    allowed["n"] = 2
    _until(lambda: len(opened) == 2 and opened[1].open() == 2)
    assert opened[1].size == 2
    opened[1].finish(2)
    _until(lambda: opened[1].open() == 1)
    opened[1].finish(1)
    assert [f.result(10) for f in out] == list(range(6))


def test_a_piece_that_fails_says_so_to_the_one_who_asked(paced):
    pool, _, opened = paced
    bad = pool.submit(lambda: 1 / 0)
    _until(lambda: opened and opened[0].open() == 1)
    opened[0].finish()
    with pytest.raises(ZeroDivisionError):
        bad.result(10)
    opened[0].submit = lambda fn, *a: (_ for _ in ()).throw(RuntimeError("the pool is broken"))
    with pytest.raises(RuntimeError, match="broken"):
        pool.submit(int).result(10)


def test_a_long_pause_is_logged_so_it_is_not_taken_for_a_hang(paced, monkeypatch, caplog):
    pool, allowed, _ = paced
    allowed["n"] = 0
    monkeypatch.setattr(B, "PAUSE_SAID_S", 0.05)
    assert B.PAUSE_SAID_S < sup._hang_s()
    with caplog.at_level("INFO", logger=B.log.name):
        pool.submit(int)
        _until(lambda: sum("still paused" in r.getMessage() for r in caplog.records) >= 2)


def test_a_run_reads_the_charts_with_their_corrections_before_it_reads_one(market, monkeypatch, caplog):
    from api.services import bars_corrections
    order, read, there = [], asof_scan.served_daily, {"is": True}
    monkeypatch.setattr(bars_corrections, "load_local", lambda: order.append("corrections") or there["is"])
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: order.append(t) or read(t))
    with caplog.at_level("INFO", logger=B.log.name):
        market.run()
        assert order[0] == "corrections" and len(order) > 5 and "charts read with their published corrections" in caplog.text
        there["is"] = False
        market.run(force=True)
    assert "charts read WITHOUT their published corrections" in caplog.text


def test_real_processes_read_the_charts_with_their_corrections(tmp_path, monkeypatch):
    """⚰️ 2026-12-31: a process of its own had none of them, and every past day was built so."""
    from api.services import bars_corrections
    folder = tmp_path / "bars_corrections"
    (folder / "v7").mkdir(parents=True)
    (folder / "manifest.json").write_text(json.dumps({"version": 7, "symbols": ["CIG"], "revs": {"CIG": 7}}), encoding="utf-8")
    (folder / "v7" / "CIG.json.gz").write_bytes(bars_corrections.encode_payload("CIG", 7, [
        {"tf": "D", "src": "store", "d": "2008-06-16", "op": "set", "f": {"c": [0.0003, 23.55], "h": [0.0003, 23.9], "l": [0.0003, 23.4], "o": [0.0003, 23.6]}}]))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_CORRECTIONS_SERVE", "1")
    monkeypatch.setattr(sup, "pace", lambda most: 1)
    pool = B._Paced(1)
    try:
        assert pool.submit(bars_corrections.active, "CIG").result(60) and not pool.submit(bars_corrections.active, "AAPL").result(60)
        got = pool.submit(bars_corrections.apply_rows, "CIG", "D", [(20080616, 0.0003, 0.0003, 0.0003, 0.0003, 9.0)]).result(60)
        assert [float(x) for x in got[0][1:5]] == [23.6, 23.9, 23.4, 23.55]
    finally:
        pool.close()


def test_real_processes_go_with_a_pause_and_come_back(monkeypatch):
    allowed = {"n": 2}
    monkeypatch.setattr(sup, "pace", lambda most: min(most, allowed["n"]))
    monkeypatch.setattr(B, "PACE_LOOK_S", 0.05)
    before = {p.pid for p in multiprocessing.active_children()}
    pool = B._Paced(4)
    try:
        first = {f.result(60) for f in [pool.submit(os.getpid) for _ in range(6)]}
        assert 1 <= len(first) <= 2 and os.getpid() not in first
        allowed["n"] = 0
        waiting = pool.submit(os.getpid)
        _until(lambda: not {p.pid for p in multiprocessing.active_children()} - before)
        assert not waiting.done()
        allowed["n"] = 1
        assert waiting.result(60) not in first
    finally:
        pool.close()
    assert not {p.pid for p in multiprocessing.active_children()} - before
