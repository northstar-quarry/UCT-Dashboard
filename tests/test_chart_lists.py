# -*- coding: utf-8 -*-
"""(2026-12-31) News headlines, dark-pool blocks, options-flow prints, 13F holders and the options chain, read by an indicator
(`chart_lists`, behind the door of `chart_pictures`)."""
from __future__ import annotations

import json
import sqlite3
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import alert_user_series as aus
from api.services import chart_lists as cl
from api.services import chart_pictures as cp
from api.services import data_catalogue, js_examples, level_asks, pine_financial
from api.services import pine_financial_uct as pu
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

IDS = {g: did for did, (g, _) in cp.READS.items() if g in cl.GROUPS}
FIELD = {g: f + ":D" for g, f in cp.READS.values() if g in cl.GROUPS}


@pytest.fixture(autouse=True)
def clean():
    cp.reset_for_tests(); level_asks._running.clear(); level_asks._quiet.clear()
    yield
    cp.reset_for_tests(); level_asks._running.clear(); level_asks._quiet.clear()


def _held(monkeypatch, group, answer, sym="AAPL"):
    def go(s):
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setitem(cl.BUILDERS, group, go)
    cp.build(group, sym)
    return cp.held(group, sym)


# ── held, asked for by name, and a failed read ────────────────────────────────────────────────────
def test_every_list_is_behind_the_one_door():
    assert set(IDS) == set(cl.GROUPS) == set(cl.BUILDERS) == set(cl.TTL_S) == set(cl.WHY) == set(cl.FAILED)
    assert set(cl.GROUPS) <= cp.ASKED_ONLY and set(cl.GROUPS) <= set(level_asks.GROUPS)


@pytest.mark.parametrize("group", cl.GROUPS)
def test_a_list_goes_only_to_a_reader_that_asked_for_it(group):
    held = {group: cl.probe(group, date(2026, 12, 18))}
    plain = pu.current_fields("AAPL", held=held)[FIELD[group]]
    asked = pu.current_fields("AAPL", held=held, asked={group})[FIELD[group]]
    assert plain["state"] == "ok" and "now" not in plain and plain["points"][0]["v"] is not None
    assert asked["now"]["items"] == held[group]["items"]


@pytest.mark.parametrize("group", cl.GROUPS)
def test_a_source_that_failed_is_said_and_never_read_as_none(monkeypatch, group):
    doc = _held(monkeypatch, group, RuntimeError("down"))
    f = pu.current_fields("AAPL", held={group: doc}, asked={group})[FIELD[group]]
    assert f["state"] == "none" and "could not be read just now" in f["why"] and "now" not in f
    assert cl._held[(group, "AAPL")][0] - doc["asOf"] < cl.MISS_TTL_S + 5                 # asked again soon
    empty = _held(monkeypatch, group, {"items": []})
    assert cl.why(group, empty) == cl.WHY[group] and cl.WHY[group].startswith("UCT holds no ")


def test_what_is_held_is_bounded(monkeypatch):
    monkeypatch.setattr(cl, "HELD_MAX", 3)
    for n in range(6):
        _held(monkeypatch, "blocks", {"items": [{"n": n}]}, f"S{n}")
    assert [k[1] for k in cl._held] == ["S3", "S4", "S5"]


# ── headlines ─────────────────────────────────────────────────────────────────────────────────────
def _news(tmp_path, monkeypatch, rows):
    from api.services.news import store
    path = str(tmp_path / "company_news.db")
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE news_items (id INTEGER PRIMARY KEY, provider TEXT, source_name TEXT, source_display TEXT, source_class TEXT, "
                  "headline TEXT, published_at TEXT, category TEXT, sentiment TEXT, is_primary INTEGER, reject_reason TEXT)")
        c.execute("CREATE TABLE news_tickers (news_id INTEGER, ticker TEXT, relevance TEXT)")
        for n, r in enumerate(rows, 1):
            r = {"provider": "fmp", "source_class": "wire", "sentiment": "", "is_primary": 1, "reject_reason": "", "relevance": "direct",
                 "ticker": "AAPL", "category": "other", "headline": f"Item {n}", **r}
            c.execute("INSERT INTO news_items VALUES (?,?,?,?,?,?,?,?,?,?,?)", (n, r["provider"], "wire", "Wire", r["source_class"], r["headline"],
                                                                            r["published_at"], r["category"], r["sentiment"], r["is_primary"], r["reject_reason"]))
            c.execute("INSERT INTO news_tickers VALUES (?,?,?)", (n, r["ticker"], r["relevance"]))
    monkeypatch.setattr(store, "db_path", lambda: path)


def test_headlines_are_the_companys_own_from_cleared_providers_and_never_a_post(tmp_path, monkeypatch):
    at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=3)
    iso = at.isoformat()
    _news(tmp_path, monkeypatch, [
        {"headline": "Company\u2019s  guidance raised", "published_at": iso, "sentiment": "bullish", "category": "earnings"},
        {"headline": "a post", "provider": "x", "source_class": "social", "published_at": iso}, {"headline": "other stock", "ticker": "MSFT", "published_at": iso},
        {"headline": "a mention", "relevance": "mentioned", "published_at": iso}, {"headline": "a copy", "is_primary": 0, "published_at": iso},
        {"headline": "thrown out", "reject_reason": "spam", "published_at": iso}, {"headline": "too old", "published_at": "2010-01-04T15:00:00+00:00"}])
    items = cl._headlines("AAPL")["items"]
    assert [i["title"] for i in items] == ["Company's guidance raised"]
    assert (items[0]["mood"], items[0]["kind"], items[0]["source"], items[0]["at"]) == ("bullish", "earnings", "Wire", at.timestamp())


def test_a_headline_after_the_close_is_known_the_next_session(tmp_path, monkeypatch):
    monkeypatch.setattr(cl.time, "time", lambda: datetime(2026, 12, 18, 23, 0, tzinfo=timezone.utc).timestamp())
    _news(tmp_path, monkeypatch, [{"published_at": "2026-12-17T21:30:00+00:00"}, {"published_at": "2026-12-17T15:00:00+00:00"}])
    late, early = cl._headlines("AAPL")["items"]
    assert (late["day"], late["time"], late["known"]) == ("2026-12-17", "16:30", "2026-12-18")
    assert (early["day"], early["time"], early["known"]) == ("2026-12-17", "10:00", "2026-12-17")


def test_with_no_store_the_headlines_failed(monkeypatch):
    from api.services.news import store
    monkeypatch.setattr(store, "db_path", lambda: "Z:/no/such.db")
    cp.build("headlines", "AAPL")
    assert cp.held("headlines", "AAPL")["failed"] is True


# ── dark-pool blocks ──────────────────────────────────────────────────────────────────────────────
def test_blocks_keep_the_largest_and_say_how_many_there_were(tmp_path, monkeypatch):
    from api import darkpool_db
    path = str(tmp_path / "dp.db")
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE darkpool_trades (date TEXT, timestamp TEXT, ticker TEXT, volume REAL, price REAL, notional REAL)")
        c.executemany("INSERT INTO darkpool_trades VALUES (?,?,?,?,?,?)", [
            ("12/16/2026", "2:05:09 PM", "AAPL", 50000, 100.0, 5e6), ("12/17/2026", "9:31:00 AM", "AAPL", 90000, 101.0, 9e6),
            ("12/3/2026", "6:10:00 PM", "AAPL", 70000, 99.0, 7e6), ("12/17/2026", "9:31:00 AM", "AAPL", 1, 1.0, None), ("12/17/2026", "9:31:00 AM", "MSFT", 1, 1.0, 9e9)])
    monkeypatch.setattr(darkpool_db, "get_conn", lambda: sqlite3.connect(path))
    monkeypatch.setattr(cl, "BLOCKS_MAX", 2)
    got = cl._blocks("AAPL")
    assert [(b["day"], b["time"], b["price"]) for b in got["items"]] == [("2026-12-17", "09:31", 101.0), ("2026-12-03", "18:10", 99.0)]
    assert (got["of"], got["since"], got["total"]) == (3, "2026-12-03", 21e6)
    assert datetime.fromtimestamp(got["items"][0]["at"], tz=timezone.utc).isoformat() == "2026-12-17T14:31:00+00:00"
    assert cl.value("blocks", got) == 101.0


# ── options-flow prints ───────────────────────────────────────────────────────────────────────────
HEAD = ",".join(cl.PRINT_COLS)


def _line(day="12/17/2026", kind="SWEEP", side="AA", cp_="CALL", money="100000", strike="105", size="100", exp="1/16/2027"):
    return ",".join([day, "10:15:00 AM", kind, size, "10", side, cp_, strike, "100", money, exp, "500"])


@pytest.mark.parametrize("cp_, side, kind, lean", [
    ("CALL", "AA", "SWEEP", "bullish"), ("PUT", "AA", "SWEEP", "bearish"), ("CALL", "BB", "BLOCK", "bearish"), ("PUT", "BB", "BLOCK", "bullish"),
    ("CALL", "A", "SWEEP", None), ("PUT", "B", "SWEEP", None), ("CALL", "MID", "SWEEP", None), ("CALL", "", "SWEEP", None), ("CALL", "AA", "ML/", None)])
def test_only_a_print_above_the_ask_or_below_the_bid_leans(cp_, side, kind, lean):
    p = cl.fold_prints([HEAD, _line(cp_=cp_, side=side, kind=kind)], "2026-12-01")["items"][0]
    assert p["lean"] == lean and p["how"] == {"SWEEP": "sweep", "BLOCK": "block", "ML/": "spread"}[kind]


def test_a_contracts_totals_count_every_print_and_the_list_keeps_the_largest(monkeypatch):
    monkeypatch.setattr(cl, "PRINTS_MAX", 2)
    got = cl.fold_prints([HEAD, _line(money="100"), _line(money="300"), _line(money="200", side="BB"), _line(money="50", strike="110"),
                          _line(day="10/1/2026", money="9999"), "a,broken,row", ""], "2026-12-01")
    assert [p["premium"] for p in got["items"]] == [300.0, 200.0] or [p["premium"] for p in got["items"]] == [200.0, 300.0]
    assert got["of"] == 4 and got["since"] == "2026-12-17"
    top = got["contracts"][0]
    assert (top["strike"], top["expiry"], top["prints"], top["premium"], top["bullish"], top["bearish"]) == (105.0, "2027-01-16", 3, 600.0, 400.0, 200.0)


def test_a_fund_is_asked_for_under_the_other_source_only_when_the_first_holds_none(monkeypatch):
    asked = []
    today = date.today() - timedelta(days=2)
    row = _line(day=f"{today.month}/{today.day}/{today.year}")
    for first, want in (([HEAD], ["stocks", "indexes"]), ([HEAD, row], ["stocks"]), ([HEAD, _line(day="1/2/2020")], ["stocks"])):
        asked.clear()
        monkeypatch.setattr(cl, "_print_lines", lambda s, source: (asked.append(source), first if source == "stocks" else [HEAD, row])[1])
        cl._prints("SPY")
        assert asked == want


def test_a_tape_in_another_shape_is_a_failed_read(monkeypatch):
    monkeypatch.setattr(cl, "_print_lines", lambda s, source: ["CreatedDate,Premium", "12/17/2026,5"])
    cp.build("prints", "AAPL")
    assert cp.held("prints", "AAPL")["failed"] is True


# ── holders ───────────────────────────────────────────────────────────────────────────────────────
def test_holders_are_the_13f_list_and_never_the_unlicensed_fallback(monkeypatch):
    from api.services import institutional_holdings as ih
    row = {"holder": "Fund A", "shares": 100, "pct_out": 5.5, "value": 1000, "change": "added", "change_shares": 10}
    monkeypatch.setattr(ih, "_ownership_result", lambda s: {"_source": "fmp", "as_of": "2026-09-30", "top_holders": [row, {**row, "holder": None}]})
    got = cl._holders("AAPL")
    assert got == {"quarter": "2026-09-30", "items": [{"name": "Fund A", "shares": 100.0, "percent": 5.5, "value": 1000.0, "change": 10.0, "did": "added"}]}
    assert cl.value("holders", got) == 5.5
    monkeypatch.setattr(ih, "_ownership_result", lambda s: {"_source": "yfinance", "top_holders": [row]})
    assert cl._holders("AAPL")["items"] == []


# ── the options chain ─────────────────────────────────────────────────────────────────────────────
def test_the_expirations_held_are_the_front_one_and_the_nearest_to_each_distance():
    today = date(2026, 12, 18)
    every = [(today + timedelta(days=n)).isoformat() for n in (-1, 0, 7, 28, 35, 63, 91, 400)]
    assert cl.expirations_held(every, today) == [(today + timedelta(days=n)).isoformat() for n in (0, 28, 63, 91)]
    assert cl.expirations_held(every[:3], today) == every[1:3] and cl.expirations_held([], today) == []


def _chain_stub(monkeypatch, chain, on=True):
    from api.services import polygon_options as po
    monkeypatch.setattr(po, "chain_enabled", lambda: on)
    monkeypatch.setattr(po, "list_expirations", lambda s: {"expirations": [(date.today() + timedelta(days=n)).isoformat() for n in (3, 31)]})
    monkeypatch.setattr(po, "get_chain", chain)


def _quote(kind, strike, bid, ask):
    return {"type": kind, "strike": strike, "bid": bid, "ask": ask, "last": 1.0, "day_volume": 5, "open_interest": 7, "iv": 0.31, "delta": 0.5,
            "gamma": 0.1, "theta": -0.1, "vega": 0.2}


def test_the_expected_move_is_the_straddle_nearest_the_price(monkeypatch):
    _chain_stub(monkeypatch, lambda s, expiration, strikes_around_spot: {
        "spot": 101.0, "calls": [_quote("call", 100.0, 3.0, 3.2), _quote("call", 105.0, 1.0, 1.2)],
        "puts": [_quote("put", 100.0, 1.9, 2.1), _quote("put", 105.0, None, 5.0)]})
    got = cl._chain("AAPL")
    assert [round(i["move"], 4) for i in got["items"]] == [round(5.1 / 101 * 100, 4)] * 2
    call, put = got["items"][0]["contracts"][0], got["items"][0]["contracts"][3]
    assert call["iv"] == 31.0 and call["mid"] == pytest.approx(3.1) and put["mid"] is None and put["ask"] == 5.0


def test_an_expiration_that_failed_leaves_the_rest_and_all_failing_is_a_failed_read(monkeypatch):
    calls = []
    good = {"spot": 100.0, "calls": [_quote("call", 100.0, 1, 2)], "puts": []}
    _chain_stub(monkeypatch, lambda s, expiration, strikes_around_spot: calls.append(1) or ({"error": "x"} if len(calls) == 1 else good))
    assert len(cl._chain("AAPL")["items"]) == 1
    _chain_stub(monkeypatch, lambda *a, **k: {"error": "x"})
    cp.build("chain", "AAPL")
    assert cp.held("chain", "AAPL")["failed"] is True


def test_the_chains_own_switch_closes_the_charts_too(monkeypatch):
    _chain_stub(monkeypatch, lambda *a, **k: pytest.fail("read while closed"), on=False)
    assert cl._chain("AAPL") == {"items": []}


# ── a program ─────────────────────────────────────────────────────────────────────────────────────
def _bars(n=40, end=date(2026, 12, 18)):
    days, d = [], end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d -= timedelta(days=1)
    return [{"t": x, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1000.0} for x in reversed(days)]


def _run(body, group, now):
    did, bars = IDS[group], _bars()
    src = ("indicator({ pane: 'own', data: ['%s'], outputs: { a: { type: 'line' }, b: { type: 'line' }, c: { type: 'line' } }, compute(bar) { %s } })" % (did, body))
    cols = ssl.run(src, bars, data_columns={did: [None] * len(bars), ssl.now_key(did): now}, ticker="AAPL")["columns"]
    assert all(v is None for k in "abc" for v in cols[k][:-1])                       # a list is read on the newest bar only
    return tuple(cols[k][-1] for k in "abc"), [b["t"] for b in bars]


NONE_YET = "if (!x) return { a: null, b: null, c: null };"


def test_a_program_finds_words_and_tells_the_day_out_from_the_day_known():
    now = {"asOf": 1, "items": [
        {"at": 1, "day": "2026-12-17", "time": "16:30", "title": "Buyback raised", "source": "Wire", "mood": None, "kind": "other", "known": "2026-12-18"},
        {"at": 1, "day": "2026-12-12", "time": "09:00", "title": "Buybacks, and a tariff", "source": "Wire", "mood": None, "kind": "other", "known": "2026-12-14"},
        {"at": 1, "day": "2026-12-10", "time": "09:00", "title": "Nothing", "source": "Wire", "mood": None, "kind": "other", "known": None}]}
    got, days = _run("const x = bar.headlines('buyback'); " + NONE_YET + " return { a: x[0].bar, b: x[0].knownBar, c: x.length * 100 + x[1].bar }", "headlines", now)
    assert days[int(got[0])] == "2026-12-17" and days[int(got[1])] == "2026-12-18"
    assert got[2] >= 200 and days[int(got[2]) - 200] == "2026-12-14"                 # a Saturday's is on Monday
    got, _ = _run("const x = bar.headlines(); " + NONE_YET + " return { a: x.length, b: x[2].knownBar === null ? 1 : 0, c: bar.headlines(['tariff', 'nothing']).length }", "headlines", now)
    assert got == (3, 1, 2)


def test_a_program_reads_the_chain_nearest_its_days_and_a_wrong_number_is_said():
    now = cl.probe("chain", date(2026, 12, 18))
    got, _ = _run("const x = bar.chain({ days: 40 }); " + NONE_YET + " return { a: x.days, b: bar.chain().days, c: x.expiries.length }", "chain", now)
    assert got == (32, 4, 4)
    with pytest.raises(ssl.ScriptRefused) as e:
        _run("const x = bar.chain({ days: 'soon' }); return { a: null, b: null, c: null }", "chain", now)
    assert "takes a number of days" in e.value.sentence


@pytest.mark.parametrize("group", cl.GROUPS)
def test_a_symbol_with_none_reads_null_and_an_alert_reads_the_list(monkeypatch, group):
    got, _ = _run("return { a: bar.isLast && bar.%s() === null ? 1 : null, b: null, c: null }" % group, group, None)
    assert got[0] == 1
    held = {group: cl.probe(group, date(2026, 12, 18))}
    monkeypatch.setattr(pine_financial, "stage", lambda: "all")
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: False)
    monkeypatch.setattr(pine_financial, "read", lambda sym, asked=(): {"state": "ready", "fields": pu.current_fields(sym, held=held, asked=asked)})
    got = aus._script_data_supply({IDS[group]: None}, _bars(), "D", "AAPL")
    assert got[IDS[group]][-1] is not None and got[ssl.now_key(IDS[group])]["items"]


# ── the assistant ─────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("group, wants, kind", [("headlines", "Source A", "label"), ("blocks", "shares at", "line"), ("prints", "above ask", "label"),
                                                ("holders", "Fund A", "table"), ("chain", "Call delta", "line")])
def test_the_taught_program_draws_on_the_check(group, wants, kind):
    src = next(p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"] if p["id"] == "capability-" + group)
    bars = js._probe_bars()
    got = ssl.run(src, bars, data_columns=js._probe_data_columns([IDS[group]], len(bars)), ticker="AAPL", raw_drawings=True)
    newest = [v[-1] for v in got["columns"].values()]
    assert newest and all(v is not None for v in newest)
    assert kind in {d["kind"] for d in got["drawings_raw"]} and wants in json.dumps(got["drawings_raw"])
    assert "undefined" not in json.dumps(got["drawings_raw"]) and "NaN" not in json.dumps(got["drawings_raw"])


@pytest.mark.parametrize("group, ask", [
    ("headlines", "mark news headlines on my chart"), ("headlines", "show the latest news in a table"), ("headlines", "list headlines that mention tariffs"),
    ("blocks", "draw the biggest dark pool prints as levels"), ("blocks", "mark each dark pool block"), ("prints", "show big options flow on the chart"),
    ("prints", "mark every call sweep over $1M"), ("prints", "unusual options activity"), ("holders", "who owns this stock"),
    ("holders", "table of the biggest institutional holders"), ("holders", "did Vanguard buy or sell"), ("chain", "show the options chain"),
    ("chain", "draw the expected move"), ("chain", "table of delta and theta for each strike"), ("chain", "plot the iv skew by strike")])
def test_an_ask_is_handed_its_helper(group, ask):
    assert group in js.gated_tools(ask)


@pytest.mark.parametrize("ask", ["mark a liquidity sweep of the lows", "20 day moving average", "show cumulative delta", "buy when RSI crosses 30 and avoid the news",
                                 "news sentiment line", "dark pool volume line", "block the signal after 3pm", "show the call wall and put wall", "RSI with a hold above 50"])
def test_control_other_asks_are_not(ask):
    assert not set(cl.GROUPS) & set(js.gated_tools(ask))


def test_an_options_bid_and_ask_are_held_and_the_stocks_are_not():
    ids = lambda s: [f["id"] for f in data_catalogue.impossible_asked(s)]            # noqa: E731
    assert ids("table of the bid and ask for each strike") == [] and ids("bid/ask spread of the front month options") == []
    assert ids("cumulative delta from the bid and ask") == ["order_flow"] and ids("plot the bid ask spread") == ["quote_spread"]
    assert ids("show the bid and ask of the at the money call and put in the corner") == [] and ids("show the bid and ask") == ["order_flow"]
    assert ids("options panel. show the bid ask spread") == ["quote_spread"]


def test_the_writer_is_told_all_five_are_served_and_no_longer_that_they_are_missing():
    from api.services import capability_registry as cr
    reg = cr.registry()
    missing = {n["id"]: n["what"] for n in reg["data"]["not_served"]}
    assert all(i in cr.prompt_text("js") for i in IDS.values())
    assert not {"options_flow_by_trade", "dark_pool_by_trade"} & set(missing) and "headlines" not in missing["news_text"]
