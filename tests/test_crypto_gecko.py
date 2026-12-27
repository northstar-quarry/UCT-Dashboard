"""The coins FMP does not carry, from CoinGecko (api/services/crypto_gecko.py). Every price here is invented."""
from __future__ import annotations

import json

import pytest

from api import crypto_bars as cb
from api.services import coingecko as cg
from api.services import crypto_board as board
from api.services import crypto_days as days
from api.services import crypto_fmp_live as live
from api.services import crypto_gecko as gk
from api.services import crypto_live as cl
from api.services import crypto_markets as cm
from api.services import crypto_mirror as mirror
from api.services import crypto_recorder as rec
from api.services import crypto_standin as standin
from api.services import fmp_client

DAY = 86400
MIDNIGHT = 1_798_329_600                          # 2026-12-27 00:00 UTC
AT = MIDNIGHT + 5 * 3600 + 1800
STAR, TWIN = "QZSTARUSD", "QZTWINUSD"             # one FMP has no pair of; one FMP uses for a tiny coin


class Clock:
    now = float(AT)

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch, tmp_path):
    c = Clock()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setenv("COINGECKO_API_KEY", "test-key")
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "coins"))
    monkeypatch.setattr(cb, "_is_site_ticker", lambda s: False)
    for m in (cb, live, gk, days, rec, cm, cl, cg, board, mirror):
        monkeypatch.setattr(m, "_now", c)
    for m in (cb, live, gk, days, rec, cm, cl, cg, board, standin):
        m._reset_for_tests()
    monkeypatch.setattr(cb, "_refresh_list", lambda: False)

    def never(*a, **k):
        raise AssertionError("an FMP read for a coin FMP does not carry")
    for name in ("get_crypto_quote", "get_crypto_history_eod_full", "get_crypto_intraday"):
        monkeypatch.setattr(fmp_client, name, never)
    yield c
    for m in (cb, live, gk, days, rec, cm, cl, cg, board, standin):
        m._reset_for_tests()


def fmp_list(*pairs):
    cb._list_state.update(saved_at=AT, loaded=True)
    cb._listed.update({p: {"name": n, "base": p[:-3], "quote": "USD"} for p, n in pairs})


def add(pair=STAR, cid="qz-star", name="Star", over=False):
    gk._state["loaded"] = True
    gk._coins[pair] = {"id": cid, "name": name, "base": pair[:-3], "over": over}
    cb._list_state.update(saved_at=AT, loaded=True)
    cb.relist()


class Vendor:
    """CoinGecko's answers; `calls` = the paths asked."""

    def __init__(self, monkeypatch, clock):
        self.calls, self.clock, self.price, self.fails = [], clock, 2.0, False
        self.days, self.hours, self.points = [], [], []
        monkeypatch.setattr(cg, "_get_raw", self)

    def __call__(self, path, params, timeout=None):
        self.calls.append(path)
        if self.fails:
            raise cg.CoinGeckoTransient("down")
        if path == "/simple/price":
            return {i: {"usd": self.price, "last_updated_at": int(self.clock.now) - 5} for i in params["ids"].split(",")}
        if path.endswith("/ohlc"):
            return self.days if params.get("interval") == "daily" else self.hours
        return {"prices": self.points}


@pytest.fixture
def vendor(monkeypatch, clock):
    return Vendor(monkeypatch, clock)


def candle(end, o, h, l, c):                      # noqa: E741
    return [int(end) * 1000, o, h, l, c]


# ── which coins ─────────────────────────────────────────────────────────────────────────

def top(cid, sym, price=2.0, vol=5e6, rank=50, name=None):
    return {"rank": rank, "id": cid, "symbol": sym, "name": name or sym.title(), "image": None, "market_cap": 1e9, "volume_24h": vol,
            "change_24h_pct": 1.0, "price": price}


def test_a_coin_with_no_pair_is_added_and_what_is_no_coin_is_not(clock):
    rows = [top("qz-star", "QZSTAR"), top("a-dollar", "QZDOL"), top("sleepy", "QZSLP", vol=1000.0), top("sonic-3", "S"),
            top("cjk", "币安人生"), top("known", "QZKNOWN")]
    why = {r["id"]: "no_fmp_pair" for r in rows if r["id"] != "known"}
    assert gk.pick(rows, why, {"a-dollar"}, {}) == {STAR: {"id": "qz-star", "name": "Qzstar", "base": "QZSTAR", "over": False}}


@pytest.mark.parametrize("theirs,vol,taken", [
    ({"price": 0.0004, "volume": 900.0}, 5e6, True),               # tiny, and another price
    ({"price": 0.0004, "volume": 900_000.0}, 5e6, False),          # people trade FMP's under this ticker
    ({"price": 2.02, "volume": 900.0}, 5e6, False),                # the same coin under another name
    ({"price": 0.0004, "volume": 900.0}, 5e5, False),              # not well known itself
])
def test_a_ticker_goes_to_the_well_known_coin_only(clock, theirs, vol, taken):
    got = gk.pick([top("qz-twin", "QZTWIN", vol=vol)], {"qz-twin": "name_differs"}, set(), {TWIN: theirs})
    assert (TWIN in got) is taken and (not taken or got[TWIN]["over"])


def test_a_ticker_a_bigger_coin_has_is_nobody_elses(clock):
    assert gk.pick([top("qz-twin", "QZTWIN")], {"qz-twin": "pair_taken"}, set(), {TWIN: {"price": 0.0004, "volume": 9.0}}) == {}


def ready_to_choose(monkeypatch, saved=()):
    fmp_list((TWIN, "Tiny Twin"))
    cm._top.update(rows=[top("qz-star", "QZSTAR"), top("qz-twin", "QZTWIN", name="The Real One")], saved_at=AT, loaded=True)
    cm._act.update(rows={TWIN: {"price": 0.0004, "volume": 900.0}}, saved_at=AT, loaded=True)
    monkeypatch.setattr(gk, "_saved_by_members", lambda pairs: set(saved) & set(pairs))
    monkeypatch.setattr(cg, "get_category", lambda cat: [{"id": "a-dollar"}])


def test_a_ticker_a_member_saved_stays_the_coin_it_was(clock, monkeypatch):
    ready_to_choose(monkeypatch, saved=[TWIN])
    assert gk.choose() is True
    assert cb.gecko_id(TWIN) is None and cb.gecko_id(STAR) == "qz-star"
    assert gk.status()["kept_for_saved"] == [TWIN]


def test_taking_a_ticker_over_drops_every_copy_of_the_other_coin(clock, monkeypatch):
    ready_to_choose(monkeypatch)
    cb._save_disk(TWIN, {"saved_at": AT, "full_at": AT, "series": [{"t": MIDNIGHT, "o": 1, "h": 1, "l": 1, "c": 1, "v": 0}]})
    cb._quotes[TWIN] = {"price": 0.0004}
    live.record(TWIN, 0.0004, AT, None, AT)
    assert gk.choose() is True
    assert cb.gecko_id(TWIN) == "qz-twin" and cb.pair_info(TWIN)["name"] == "The Real One"
    assert cb._entry(TWIN) is None and TWIN not in cb._quotes and live.ticks(TWIN, 0) == []


def test_no_category_answer_adds_nothing_and_is_asked_again_later(clock, monkeypatch):
    ready_to_choose(monkeypatch)
    monkeypatch.setattr(cg, "get_category", lambda cat: (_ for _ in ()).throw(cg.CoinGeckoTransient("x")))
    assert gk.choose() is False and cb.gecko_id(STAR) is None
    assert gk._choose_due(clock.now) is False
    clock.now += gk.CHOOSE_RETRY_S
    assert gk._choose_due(clock.now) is True


def test_members_saved_tickers_are_read_from_lists_and_alerts(clock, monkeypatch):
    import sqlite3

    from api.services import auth_db
    from api.services import indicator_alert_service as ias

    def db(tables):
        c = sqlite3.connect(":memory:")
        for t, cols, rows in tables:
            c.execute(f"CREATE TABLE {t} ({cols})")
            for r in rows:
                c.execute(f"INSERT INTO {t} VALUES ({','.join('?' * len(r))})", r)
        return c
    monkeypatch.setattr(auth_db, "get_connection", lambda: db([
        ("watchlist_items", "sym", [("aausd",)]), ("ticker_tags", "sym", [("BBUSD",)]),
        ("watchlist_alerts", "sym, is_active", [("CCUSD", 1), ("DDUSD", 0)])]))
    monkeypatch.setattr(ias, "_conn", lambda: db([("indicator_alerts", "sym, active", [("EEUSD", 1), ("FFUSD", 0)])]))
    names = ["AAUSD", "BBUSD", "CCUSD", "DDUSD", "EEUSD", "FFUSD", "GGUSD"]
    assert gk._saved_by_members(names) == {"AAUSD", "BBUSD", "CCUSD", "EEUSD"}
    monkeypatch.setattr(auth_db, "get_connection", lambda: (_ for _ in ()).throw(RuntimeError("locked")))
    assert gk._saved_by_members(names) == set(names)              # not known to be free: all of them


def test_a_coin_FMP_begins_to_list_is_FMPs_again(clock):
    add(name="Star")
    rows = {STAR: {"name": "Star", "base": "QZSTAR", "quote": "USD"}}
    assert gk.with_coins(rows)[STAR].get("gecko") is None and STAR not in gk._coins
    add(name="Star")
    assert gk.with_coins({STAR: {**rows[STAR], "name": "Something Else"}})[STAR]["gecko"] == "qz-star"


def test_the_coins_outlive_a_restart_and_the_top_list(clock):
    add()
    gk._save()
    gk._reset_for_tests()
    assert gk.with_coins({})[STAR]["gecko"] == "qz-star"


def test_a_follower_sees_the_leaders_new_coins(clock, monkeypatch):
    fmp_list(("OLDUSD", "Old"), (STAR, "Tiny Star"))
    live.record(STAR, 0.0004, AT, None, AT)
    cb._quotes[STAR] = {"price": 0.0004}
    cb._save_list()
    cb._list_state["mtime"] = __import__("os").stat(cb._list_path()).st_mtime_ns
    monkeypatch.setattr(mirror, "on_follower", lambda: True)
    body = {"saved_at": AT, "pairs": {STAR: {"name": "Star", "base": "QZSTAR", "quote": "USD", "gecko": "qz-star"}}}
    clock.now += 60
    with open(cb._list_path(), "w", encoding="utf-8") as fh:
        json.dump(body, fh)
    __import__("os").utime(cb._list_path(), (AT + 60, AT + 60))
    assert cb.is_pair(STAR) and cb.source_of(STAR) == "CoinGecko"
    assert live.ticks(STAR, 0) == [] and STAR not in cb._quotes       # the tiny coin's price went with its name


# ── prices ──────────────────────────────────────────────────────────────────────────────

def test_one_call_prices_every_coin_and_says_whose_price_it_is(clock, vendor):
    add()
    add("QZTWOUSD", "qz-two", "Two")
    assert gk.read_prices() is True
    assert vendor.calls == ["/simple/price"]
    for p in (STAR, "QZTWOUSD"):
        q = cb.list_quote(p)
        assert (q["price"], q["source"], q["attribution"]) == (2.0, "CoinGecko", cg.ATTRIBUTION)
        assert q["volume"] is None


def test_the_day_is_measured_from_yesterdays_candle_not_from_24_hours_ago(clock, vendor):
    add()
    vendor.days = [candle(MIDNIGHT - DAY, 1, 1.2, 0.9, 1.1), candle(MIDNIGHT, 1.1, 1.7, 1.0, 1.6)]
    vendor.hours = [candle(MIDNIGHT + 3600 * (i + 1), 1.6, 2.4 if i == 1 else 1.8, 1.5, 1.7) for i in range(5)]
    cb._refresh(STAR)
    gk.read_prices()
    q = cb.quote(STAR)
    assert q["prev_close"] == 1.6 and q["change_pct"] == pytest.approx(25.0)
    assert q["day_high"] is None                                   # the hours since midnight are not here: not told
    cb._refresh_intraday(STAR, "60")
    live.record(STAR, 2.0, MIDNIGHT + 5 * 3600 + 60, None, MIDNIGHT + 5 * 3600 + 60)
    clock.now = MIDNIGHT + 5 * 3600 + 300
    live.forget(STAR)
    row = gk._day_row(STAR, 2.0, clock.now, clock.now)
    assert (row["dayHigh"], row["dayLow"]) == (2.4, 1.5)
    entry = cb._entry(STAR + "@60")
    series = [b for b in entry["series"] if b["t"] != MIDNIGHT + 3600]         # the hour of the high is missing
    cb._istore(STAR + "@60", {**entry, "series": series})
    assert gk._hours_today(STAR, clock.now) is None and "dayHigh" not in gk._day_row(STAR, 2.0, clock.now, clock.now)


def test_an_FMP_read_never_names_one_of_them(clock, vendor, monkeypatch):
    add()
    fmp_list(("OLDUSD", "Old"))
    asked = []

    class Res:
        value = []
    monkeypatch.setattr(fmp_client, "get_crypto_quotes", lambda pairs, **k: asked.append(list(pairs)) or Res())
    live._poll([STAR, "OLDUSD"], clock.now)
    rec.read_once([STAR, "OLDUSD"])
    live._poll([STAR], clock.now)
    assert asked == [["OLDUSD"], ["OLDUSD"]]
    cb.list_quote(STAR)
    cb.alert_quote(STAR)
    cb.held_candles(STAR, "5", 10)
    assert STAR not in live._list and STAR not in live._chart


def test_the_board_and_the_preload_ask_FMP_for_its_own_coins_only(clock, vendor, monkeypatch):
    add()
    fmp_list(("OLDUSD", "Old"))
    cm._top.update(rows=[top("qz-star", "QZSTAR"), top("old", "OLD", name="Old")], saved_at=AT, loaded=True)
    assert set(cm.mapping()["by_pair"]) == {STAR, "OLDUSD"}
    assert cm.top_pairs() == ["OLDUSD"] and board._board_pairs() == ["OLDUSD"]
    gk.read_prices()
    monkeypatch.setattr(board, "_kick", lambda now: None)
    monkeypatch.setattr(cm, "ensure", lambda: None)
    rows = {r["pair"]: r for r in board.board()["rows"]}
    assert (rows[STAR]["price"], rows[STAR]["price_source"]) == (2.0, "coingecko")


def test_an_FMP_answer_that_was_under_way_does_not_bring_the_other_coin_back(clock):
    add(TWIN, "qz-twin", "The Real One", over=True)
    assert live.accept_row({"symbol": TWIN, "price": 0.0004, "timestamp": AT}, AT) is None
    assert live.ticks(TWIN, 0) == []


# ── how often ───────────────────────────────────────────────────────────────────────────

def test_the_pace_follows_who_is_looking(clock, vendor):
    add()
    assert gk.pace(clock.now) == gk.QUIET_S
    gk.watch(STAR, "alert")
    assert gk.pace(clock.now) == gk.ALERT_S
    gk.watch(STAR, "list")
    assert gk.pace(clock.now) == gk.LIST_S
    gk.watch(STAR)
    assert gk.pace(clock.now) == gk.VIEW_S
    clock.now += gk.IDLE_S + 1
    assert gk.pace(clock.now) == gk.ALERT_S                         # the alert checks come by turns: theirs lasts longer
    clock.now += gk.ALERT_IDLE_S
    assert gk.pace(clock.now) == gk.QUIET_S


def watched(clock, vendor, start, end):
    """Somebody looks at a chart from `start` to `end` (seconds of the UTC day): the paces, one every ten seconds."""
    seen, clock.now = [], MIDNIGHT + start
    while clock.now < MIDNIGHT + end:
        gk.watch(STAR)
        gk.read_now(STAR)
        seen.append(gk.pace(clock.now))
        clock.now += 10
    return seen


def test_a_day_looked_at_all_day_is_never_slower_than_a_minute_nor_over_the_cap(clock, vendor):
    add()
    reads = []
    was = vendor.__call__
    cg._get_raw = lambda path, params, timeout=None: reads.append(clock.now) or was(path, params, timeout)
    seen = watched(clock, vendor, 1, DAY - 1)
    assert max(b - a for a, b in zip(reads, reads[1:])) <= gk.SLOW_S + 10 and reads[-1] > MIDNIGHT + DAY - 90
    assert seen[0] == gk.VIEW_S and max(seen) == gk.SLOW_S
    prices = vendor.calls.count("/simple/price")
    assert 1440 <= prices <= cg.COIN_DAILY_CALL_CAP


def test_half_a_day_of_looking_leaves_the_candles_their_credits(clock, vendor):
    add()
    watched(clock, vendor, 1, DAY // 2)
    assert cg.coin_calls_left(clock.now) >= DAY / 2 / gk.SLOW_S + gk.KEPT_FOR_CANDLES / 2 - 2


def test_the_us_session_gets_its_ten_seconds_after_a_quiet_night(clock, vendor):
    add()
    seen = watched(clock, vendor, 14 * 3600 + 1800, 17 * 3600 + 1800)
    assert set(seen) == {gk.VIEW_S}


def test_the_three_spenders_together_stay_inside_the_day(clock, vendor):
    cg.charge_stream_update(cg.stream_updates_cap() - 10)
    while cg.coin_calls_left(clock.now) > 0:
        cg.get_coin_prices(["qz-star"])
    with pytest.raises(cg.CoinGeckoRateLimited):
        cg.get_coin_prices(["qz-star"])
    n = 0
    while cg._charge_rest_call(clock.now):
        n += 1
    assert n >= cg.KEPT_FOR_OTHERS - 2 and cg.budget()["day_credits_used"] <= cg.DAY_CREDITS
    assert cg.stream_allowance(clock.now) == 0


def test_a_failed_read_leaves_the_last_price_and_its_age(clock, vendor):
    add()
    gk.read_prices()
    vendor.fails = True
    clock.now += 2 * 3600
    assert gk.read_prices() is False
    q = cb.list_quote(STAR)
    assert q["price"] == 2.0 and q["state"] != "fresh"
    assert live.latest(STAR) is None


# ── candles ─────────────────────────────────────────────────────────────────────────────

def test_a_candle_stands_at_its_start_and_the_open_one_is_left_out():
    now = MIDNIGHT + 1800
    raw = [candle(MIDNIGHT, 1, 2, 0.5, 1.5), candle(now - 7, 1.5, 1.6, 1.4, 1.5), [1, 2], candle(MIDNIGHT - DAY, 1, 0.9, 0.5, 1)]
    assert gk._candles(raw, DAY, now) == {MIDNIGHT - DAY: {"t": MIDNIGHT - DAY, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 0.0}}


def test_the_daily_chart_is_CoinGeckos_and_today_is_the_live_price(clock, vendor):
    add()
    vendor.days = [candle(MIDNIGHT - DAY * i, 1, 2, 0.5, 1.5) for i in range(5)]
    cb._refresh(STAR)
    gk.read_prices()
    status, body = cb.serve_bars(STAR, "D", 10)
    assert status == 200 and body["source"] == "CoinGecko" and body["live_attribution"] == cg.ATTRIBUTION
    assert [b["t"] for b in body["bars"]][-2:] == ["2026-12-26", "2026-12-27"]
    assert (body["bars"][-1]["o"], body["bars"][-1]["c"]) == (1.5, 2.0)


def test_days_older_than_its_180_stay(clock, vendor):
    add()
    vendor.days = [candle(MIDNIGHT - DAY * i, 1, 2, 0.5, 1.5) for i in range(6)]
    cb._refresh(STAR)
    vendor.days = vendor.days[:2]
    cb._refresh(STAR)
    assert len(cb._entry(STAR)["series"]) == 6


def test_a_five_minute_candle_is_the_prices_in_it(clock, vendor):
    add()
    t0 = AT - 1800
    vendor.points = [[(t0 + 300 * i + 20) * 1000, 2.0 + 0.1 * i] for i in range(6)]
    live.record(STAR, 9.0, t0 + 300 * 2 + 100, None, t0 + 300 * 2 + 100)          # our own reading between two of them
    got = gk.read_candles(STAR, "5")
    assert got[t0 + 300] == {"t": t0 + 300, "o": 2.0, "h": 2.1, "l": 2.0, "c": 2.1, "v": 0.0}
    assert got[t0 + 600]["h"] == 9.0


def test_a_minute_nobody_recorded_is_not_drawn():
    t0 = MIDNIGHT
    seen = [(t0 + s, 2.0) for s in range(5, 125, 10)] + [(t0 + 400, 2.0), (t0 + 475, 2.1)]
    assert sorted(gk._from_prices(seen, 60, gk.MINUTE_HOLE_S)) == [t0, t0 + 420]      # (the second one's end was not heard)


def test_the_recorded_minutes_stay_and_a_candle_keeps_its_widest_range():
    old = [{"t": 0, "o": 1, "h": 5, "l": 1, "c": 2, "v": 0}, {"t": 300, "o": 2, "h": 9, "l": 1, "c": 3, "v": 0}]
    new = {300: {"t": 300, "o": 2, "h": 4, "l": 2, "c": 3, "v": 0}, 90000: {"t": 90000, "o": 3, "h": 3, "l": 3, "c": 3, "v": 0}}
    got = gk.merge(old, new, "5", 100)
    assert [b["t"] for b in got] == [0, 300, 90000] and (got[1]["h"], got[1]["l"]) == (9, 1)
    assert gk.merge(old, new, "60", 100)[1]["h"] == 4               # a real hourly candle is the vendor's


def test_a_first_minute_chart_begins_with_the_price_of_now(clock, vendor):
    add()
    assert cb._refresh_intraday(STAR, "1") is True
    status, body = cb.serve_bars(STAR, "1", 10)
    assert status == 200 and [b["c"] for b in body["bars"]] == [2.0]


def test_the_candles_are_read_again_only_when_a_new_one_can_be_there(clock):
    add()
    assert cb._refresh_due(STAR, None, clock.now)
    assert not cb._refresh_due(STAR, AT - 3600, clock.now)          # since the day that ended came out
    assert cb._refresh_due(STAR, MIDNIGHT + 60, clock.now)          # from before it did
    assert not cb._refresh_due(STAR + "@60", AT - 900, clock.now, 20)
    assert cb._refresh_due(STAR + "@60", AT - 1900, clock.now, 20)


def test_scrolling_back_asks_nothing(clock, vendor):
    add()
    cb._held[STAR + "@60"] = {"saved_at": AT, "series": [{"t": AT - 7200, "o": 1, "h": 1, "l": 1, "c": 1, "v": 0}]}
    assert cb._deep_intraday(STAR, "60", AT - 7200) is True
    assert vendor.calls == [] and cb._deep_floor[STAR + "@60"] == AT - 7200


# ── a restart, the followers, bars-api ──────────────────────────────────────────────────

def test_a_restart_reads_its_prices_back(clock, vendor):
    add()
    gk.read_prices()
    clock.now += 60
    gk.read_prices()
    live._reset_for_tests()
    assert gk.replay() == 2 and len(live.ticks(STAR, 0)) == 2


def test_a_follower_starts_no_thread(clock, monkeypatch):
    monkeypatch.setattr(mirror, "on_follower", lambda: True)
    assert gk.start() is False


def test_the_followers_get_the_prices(clock, vendor, monkeypatch):
    add()
    lines = []
    monkeypatch.setattr(mirror, "publish", lambda *a, **k: lines.append(a))
    gk.watch(STAR)
    gk.read_prices()
    (rcv, kept, quotes), = lines
    assert kept == [[STAR, AT - 5, 2.0, None]] and quotes == [STAR]


def test_bars_api_never_answers_one(clock, monkeypatch):
    fmp_list((TWIN, "Tiny Twin"), ("OLDUSD", "Old"))
    standin._held["pairs"] = {"at": AT, "body": {"pairs": [{"symbol": TWIN, "source": "CoinGecko"}, {"symbol": "OLDUSD"}]}}
    monkeypatch.setattr(standin, "arm", lambda: None)
    import asyncio
    assert standin._coin(TWIN) is None and standin._coin("OLDUSD") == "OLDUSD"
    for kind in ("pairs", "quote"):
        assert asyncio.run(standin.answer(kind, TWIN))[0] == 503     # never "that is no coin": the page would draw a stock
    from api.routers import crypto
    assert asyncio.run(crypto.standin_bars("bars", TWIN)).status_code == 503


def test_the_list_tells_bars_api_which_they_are(clock):
    add()
    assert cb.pairs_public(STAR) == [{"symbol": STAR, "name": "Star", "base": "QZSTAR", "quote": "USD", "source": "CoinGecko"}]
