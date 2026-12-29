"""The Focus list's per-row price line: /api/screener/sparks and its service."""
import contextlib
import inspect
import json
import sqlite3
from datetime import date, timedelta

import pytest

from api.services import bars_corrections, bars_sqlite
from api.services.screener import chart_prices, sparks

DAYS = [int((date(2026, 8, 3) + timedelta(days=i)).strftime("%Y%m%d")) for i in range(150) if (i % 7) < 5]


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    """A volume of its own with an empty bars.db; `store.asked` holds every statement that reads it."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    db = sqlite3.connect(tmp_path / "bars.db", check_same_thread=False)
    db.execute(bars_sqlite.ohlcv_ddl())
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    db_asked = []
    db.set_trace_callback(lambda sql: db_asked.append(sql) if sql.startswith("SELECT") else None)
    sparks._CACHE.clear()
    sparks._DOOR.clear()

    class Store:
        asked = db_asked
        db = None

        def put(self, ticker, rows, tf="D"):
            """(day, close)"""
            db.executemany("INSERT INTO ohlcv VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [(ticker, tf, d, c, c, c, c, 5) for d, c in rows])
            db_asked.clear()
    Store.db = db
    yield Store()
    sparks._CACHE.clear()
    db.close()


def test_a_series_is_the_newest_sessions_oldest_first_with_its_date(store):
    store.put("AAA", [(d, 10.0 + i) for i, d in enumerate(DAYS[:70])])
    store.put("AAA", [(d, 99.0) for d in DAYS], tf="W")
    store.put("AAB", [(DAYS[80], 5.0)])
    assert sparks.closes_for(["AAA"]) == {"AAA": {"c": [10.0 + i for i in range(7, 70)], "asof": DAYS[69]}}
    assert sparks.SESSIONS == 63


def test_a_whole_page_is_read_in_one_step(store, monkeypatch):
    """A read a symbol, a row at a time, took 1.4 to 3.3 s for a page on the busy server (2026-12-29)."""
    names = [f"T{i}" for i in range(sparks.MAX_TICKERS)]
    for i, t in enumerate(names):
        store.put(t, [(d, 10.0 + i) for d in DAYS[:70]])
    chart_prices._write().close()
    kept, read = [], chart_prices._read
    monkeypatch.setattr(chart_prices, "_read", lambda *a: kept.append(a) or read(*a))
    got = sparks.closes_for(names)
    assert len(store.asked) == len(kept) == 1 and "LIMIT 63)" in store.asked[0] and list(got) == names
    assert all(got[t] == {"c": [10.0 + i] * 63, "asof": DAYS[69]} for i, t in enumerate(names))


def test_what_is_kept_is_read_only_where_a_line_can_show_it():
    """A stock whose whole history differs has five thousand days there."""
    bar = [9.0, 1.0, 2.0, 0.5, 1.5, 7.0]
    with contextlib.closing(chart_prices._write()) as c:
        for t in ("AAA", "BBB", "CCC"):
            chart_prices._keep(c, t, 20261229, chart_prices.Kept(days=tuple((d, *bar) for d in DAYS[:5])))
    assert chart_prices.kept_days({"AAA": DAYS[3], "CCC": 0, "ZZZ": 0}) == {"AAA": dict.fromkeys(DAYS[3:5], bar), "CCC": dict.fromkeys(DAYS[:5], bar)}
    assert chart_prices.kept_days({}) == {}


def test_a_close_has_four_decimals(store):
    store.put("AAA", [(1, 10.123456), (2, 0.00012345)])
    assert sparks.closes_for(["AAA"])["AAA"]["c"] == [10.1235, 0.0001]


def test_unusable_closes_are_dropped_and_a_missing_symbol_is_empty(store):
    store.put("AAA", [(1, None), (2, float("inf")), (3, -1.0), (4, 7.0), (5, 0.0)])
    got = sparks.closes_for(["AAA", "ZZZ"])
    assert got["AAA"] == {"c": [7.0], "asof": 4}
    assert got["ZZZ"] == {"c": [], "asof": None}


def test_one_unreadable_symbol_never_fails_the_batch(store, monkeypatch):
    store.put("BAD", [(1, 5.0)])
    store.put("OK", [(1, 5.0), (2, 6.0)])
    real = chart_prices.on_chart

    def on_chart(ticker, *a):
        if ticker == "BAD":
            raise RuntimeError("odd")
        return real(ticker, *a)
    monkeypatch.setattr(chart_prices, "on_chart", on_chart)
    got = sparks.closes_for(["BAD", "OK"])
    assert got["BAD"] == {"c": [], "asof": None} and got["OK"]["c"] == [5.0, 6.0]


def test_a_store_that_cannot_be_read_is_asked_again_the_next_time(store, monkeypatch):
    store.put("AAA", [(1, 5.0)])
    store.put("OLD", [(1, 3.0)])
    sparks.closes_for(["OLD"])
    with monkeypatch.context() as m:
        m.setattr(bars_sqlite, "_conn", lambda: (_ for _ in ()).throw(sqlite3.OperationalError("database is locked")))
        assert sparks.closes_for(["AAA", "OLD"]) == {"AAA": {"c": [], "asof": None}, "OLD": {"c": [3.0], "asof": 1}}
    assert sparks.closes_for(["AAA"])["AAA"]["c"] == [5.0]


def test_a_second_ask_within_the_ttl_reads_nothing_and_a_new_name_only_itself(store):
    for t, c in (("AAA", 5.0), ("BBB", 6.0)):
        store.put(t, [(1, c)])
    sparks.closes_for(["AAA"])
    store.asked.clear()
    assert sparks.closes_for(["AAA"])["AAA"]["c"] == [5.0] and store.asked == []
    assert sparks.closes_for(["AAA", "BBB"])["BBB"]["c"] == [6.0]
    assert len(store.asked) == 1 and '"AAA"' not in store.asked[0]


def test_CONTROL_an_expired_entry_is_read_again(store):
    store.put("AAA", [(1, 5.0)])
    sparks.closes_for(["AAA"])
    store.asked.clear()
    sparks._CACHE["AAA"] = (0.0, sparks._CACHE["AAA"][1])
    sparks.closes_for(["AAA"])
    assert len(store.asked) == 1


@pytest.fixture
def ledger(tmp_path, monkeypatch):
    """The corrections as published, on this volume; `ledger.unpacked` names every stock whose entries were unpacked."""
    unpacked, real = [], bars_corrections.decode_payload
    monkeypatch.setenv(bars_corrections.ENV_SERVE, "1")
    monkeypatch.setattr(bars_corrections, "decode_payload", lambda body: (lambda doc: unpacked.append(doc["sym"]) or doc)(real(body)))
    monkeypatch.setattr(bars_corrections, "_state", dict(bars_corrections._state))
    monkeypatch.setattr(bars_corrections, "_cache", {})
    monkeypatch.setattr(bars_corrections, "_CACHE_MAX", 1)                 # the page is larger than what the ledger keeps

    def publish(version, by):
        for sym, entries in by.items():
            path = bars_corrections.local_dir() / f"v{version}" / f"{sym}.json.gz"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(bars_corrections.encode_payload(sym, version, entries))
        (bars_corrections.local_dir() / "manifest.json").write_text(json.dumps({"version": version, "symbols": list(by)}))
        assert bars_corrections.load_local()
    publish.unpacked = unpacked
    return publish


def _wrong(day, stored, right):
    return {"tf": "D", "src": "store", "d": f"{str(day)[:4]}-{str(day)[4:6]}-{str(day)[6:]}", "op": "set", "f": {k: [stored, right] for k in "ohlc"}}


def test_what_the_ledger_changes_of_a_line_is_unpacked_once(store, ledger):
    """Up to 10,000 entries a stock, and the ledger keeps a few dozen stocks: a page of 60 always began anew."""
    days = DAYS[:70]
    for t in ("AAA", "BBB", "CCC"):
        store.put(t, [(d, 10.0 + i) for i, d in enumerate(days)])
    drop = {"tf": "D", "src": "store", "d": _wrong(days[-4], 0, 0)["d"], "op": "drop", "old": [76.0, 76.0, 76.0, 76.0, 5]}
    ledger(3, {"AAA": [_wrong(days[-2], 78.0, 7.8), drop, _wrong(days[0], 10.0, 1.0)], "BBB": [_wrong(days[-9], 71.0, 7.1)]})

    def ask():
        sparks._CACHE.clear()
        got = sparks.closes_for(["AAA", "BBB", "CCC", "NONE"])
        for t, line in got.items():                                        # the store's own answer, each time
            assert line["c"] == [b[4] for b in bars_sqlite.get_bars(t, "D", 63)], t
        return got
    first = ask()
    assert first["AAA"]["c"][-4:] == [75.0, 77.0, 7.8, 79.0] and len(first["AAA"]["c"]) == 62 and first["BBB"]["c"][-9] == 7.1
    ledger.unpacked.clear()
    sparks._CACHE.clear()
    assert sparks.closes_for(["AAA", "BBB", "CCC", "NONE"]) == first and ledger.unpacked == []
    # today's price goes on moving: no reason to unpack anything
    store.db.execute("UPDATE ohlcv SET c = 80.5, h = 80.5 WHERE ts = ?", (days[-1],))
    sparks._CACHE.clear()
    assert sparks.closes_for(["AAA"])["AAA"]["c"][-2:] == [7.8, 80.5] and ledger.unpacked == []


def test_a_bar_the_ledger_drops_leaves_its_day_to_the_charts(store, ledger):
    store.put("AAA", [(d, 10.0 + i) for i, d in enumerate(DAYS[:70])])
    ledger(3, {"AAA": [{"tf": "D", "src": "store", "d": _wrong(DAYS[66], 0, 0)["d"], "op": "drop", "old": [76.0, 76.0, 76.0, 76.0, 5]}]})
    with contextlib.closing(chart_prices._write()) as c:
        chart_prices._keep(c, "AAA", 20261229, chart_prices.Kept(days=((DAYS[66], chart_prices.LACKS, 1.0, 2.0, 0.5, 7.6, 7.0),)))
    assert sparks.closes_for(["AAA"])["AAA"]["c"][-4:] == [7.6, 77.0, 78.0, 79.0]


@pytest.mark.parametrize("why, day, close", [
    ("the day was written anew", 68, 7.9), ("a bad value came back", 50, 60.0), ("a new ledger", 68, 7.9), ("a new session", 70, 8.0),
    ("an old split's scale", 68, 0.78)])
def test_and_again_when_it_may_say_another_thing(store, ledger, monkeypatch, why, day, close):
    store.put("AAA", [(d, 10.0 + i) for i, d in enumerate(DAYS[:70])])
    wrong = [_wrong(DAYS[68], 78.0, 7.8), _wrong(DAYS[50], 6.6, 60.0), _wrong(DAYS[70], 80.0, 8.0)]
    ledger(3, {"AAA": wrong})
    assert sparks.closes_for(["AAA"])["AAA"]["c"][-2] == 7.8
    ledger.unpacked.clear()
    bars_corrections._cache.clear()                                        # other stocks have been asked for since

    def write(i, c):
        store.db.execute("UPDATE ohlcv SET o = ?1, h = ?1, l = ?1, c = ?1 WHERE ts = ?2", (c, DAYS[i]))
    if why == "the day was written anew":
        write(68, 7.9)
    elif why == "a bad value came back":
        write(50, 6.6)
    elif why == "a new ledger":
        ledger(4, {"AAA": [_wrong(DAYS[68], 78.0, 7.9)]})
    elif why == "a new session":
        store.put("AAA", [(DAYS[70], 80.0)])
    else:
        monkeypatch.setattr(bars_corrections, "split_scales", lambda: {"AAA": ((DAYS[0], DAYS[69], 10.0, 79.0),)})
    sparks._CACHE.clear()
    line, bars = sparks.closes_for(["AAA"])["AAA"]["c"], bars_sqlite.get_bars("AAA", "D", 63)
    assert line == [b[4] for b in bars] and {b[0]: b[4] for b in bars}[DAYS[day]] == close and ledger.unpacked
    # and is remembered then too; the newest bar, once the door has changed it, only while it stands as it was
    for c in (None, 81.0) if why == "a new session" else (None,):
        ledger.unpacked.clear()
        for cache in (sparks._CACHE, bars_corrections._cache):
            cache.clear()
        c and write(70, c)
        assert sparks.closes_for(["AAA"])["AAA"]["c"] == [*line[:-1], c or line[-1]] and ledger.unpacked == ["AAA"] * bool(c)


def test_every_line_is_what_reading_the_stock_on_its_own_says(store, monkeypatch):
    """The same bars through the same corrections, with the chart's bar on the same days: days that differ, days the store
    lacks between its own and before them all, a chart that begins with another company in the line, before it, in its last
    week, and a stock with a handful of bars."""
    def bar(c):
        return c, c, c, c, 5.0
    LACKS, BEGINS = chart_prices.LACKS, chart_prices.BEGINS
    full, few = DAYS[:90], DAYS[60:70]
    keep = {"PLAIN": [], "DIFFERS": [(full[3], 13.0, *bar(1.5)), (full[-60], 40.0, *bar(4.5)), (full[-1], 99.0, *bar(9.9)), (full[-2], 7.0, *bar(0.7))],
            "GAPS": [(DAYS[95], LACKS, *bar(3.0)), (full[2], LACKS, *bar(2.0))], "BEGINS": [(full[-20], BEGINS, *bar(8.0))],
            "BEGAN": [(full[1], BEGINS, *bar(8.0))], "WEEK": [(full[-2], BEGINS, *bar(8.0))],
            "FEW": [(d, LACKS, *bar(2.0 + i)) for i, d in enumerate(DAYS[5:60])], "NONE": [(d, LACKS, *bar(3.0)) for d in DAYS[:70]]}
    with contextlib.closing(chart_prices._write()) as c:
        for t, days in keep.items():
            chart_prices._keep(c, t, 20261229, chart_prices.Kept(days=tuple(days)))
    for t in keep:
        if t != "NONE":
            store.put(t, [(d, 10.0 + i) for i, d in enumerate(few if t == "FEW" else full)])
    monkeypatch.setattr(bars_corrections, "apply_rows", lambda t, tf, rows, src="store": [
        (r[0], *(x and x * 1.5 for x in r[1:5]), r[5]) if t == "PLAIN" and tf == "D" and r[0] == full[-5] else r for r in rows])
    alone = {t: chart_prices.on_chart(t, [dict(zip("tohlcv", r)) for r in bars_sqlite.get_bars(t, "D", 63)])[-63:] for t in keep}
    got = sparks.closes_for(list(keep))
    assert got == {t: {"c": [round(b["c"], 4) for b in bars], "asof": bars[-1]["t"]} for t, bars in alone.items()}
    assert {t: len(x["c"]) for t, x in got.items()} == {**dict.fromkeys(keep, 63), "BEGINS": 20, "WEEK": 2}
    assert got["PLAIN"]["c"][-5] == (10.0 + 85) * 1.5 and got["DIFFERS"]["c"][-2:] == [98.0, 9.9] and got["FEW"]["asof"] == few[-1]


def test_the_lines_do_not_wait_for_the_kept_prices(store):
    """That store cannot be read: the lines are drawn at the stored closes, as the build works then."""
    (chart_prices._path()).write_bytes(b"not a database" * 100)
    store.put("AAA", [(1, 5.0), (2, 6.0)])
    assert sparks.closes_for(["AAA"])["AAA"] == {"c": [5.0, 6.0], "asof": 2}


def test_the_ticker_list_is_cleaned_deduped_and_capped():
    raw = " aapl,AAPL,,msft ," + ",".join(f"T{i}" for i in range(100))
    got = sparks.parse_tickers(raw)
    assert got[:2] == ["AAPL", "MSFT"] and len(got) == sparks.MAX_TICKERS
    assert sparks.parse_tickers("") == []
    assert sparks.parse_tickers("X" * 13) == []
    assert sparks.parse_tickers("brk.b,BRK-B,<script>") == ["BRK-B"]           # the bar store's spelling, junk refused


def test_a_class_share_is_answered_under_the_name_it_was_asked_by(store):
    store.put("BRK-B", [(1, 5.0), (2, 6.0)])
    store.put("AAA", [(1, 3.0)])
    got = sparks.answer("BRK.B, AAA,<script>")
    assert got["BRK.B"]["c"] == [5.0, 6.0]                                     # what the list looks the row up by
    assert got["BRK.B"] is got["BRK-B"] and got["AAA"]["c"] == [3.0]
    assert "<script>" not in got and len(store.asked) == 1                     # junk is not echoed


def test_the_route_answers_that_way(store):
    from api.routers import screener as r
    store.put("BRK-B", [(1, 5.0)])
    assert r.screener_sparks(tickers="BRK.B", user={})["sparks"]["BRK.B"]["c"] == [5.0]


def test_the_route_carries_the_paid_gate():
    from api.routers import screener as r
    sig = inspect.signature(r.screener_sparks)
    dep = sig.parameters["user"].default
    assert getattr(dep, "dependency", None) is r.require_paid
