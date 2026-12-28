"""Live crypto chart prices from CoinGecko's stream (2026-12-04, `api/services/crypto_live.py`).

Owner: "We need prices and a source that will update our charts properly and quickly and want them to
do exactly what the stock charts do perfectly." No test opens a socket or reaches a vendor: the stream
is a fake connection, every price is INVENTED, and the key is the stand-in "placeholder".

Pinned:
  * the stream: subscribe -> confirm -> set_tokens for the viewed coins only; an idle coin is
    unset; nobody viewing closes the session; reconnect with doubling back-off (long after a key
    rejection); no key or the switch off = nothing starts;
  * the budget: the two daily ceilings fit the 100k plan; the stream stops at its cap; the counts
    survive a restart; the strip answers from a fresh stream price without a REST call;
  * the key: never in the URL, never in a log line (DEBUG included), the websockets logger is mute;
  * the chart: the forming bar's close / high / low move with each price, a new bar opens on the
    boundary, FMP's real bar replaces the provisional one (and a delta re-sends it), volume stays
    the last known, a price far from FMP's close is never folded, `live_poll_ms` only while live;
  * stocks: a stock symbol never reaches this module, through the bars routes or any import.
"""
import ast
import json
import logging
import os

import pytest

from api import crypto_bars
from api.services import coingecko as cg
from api.services import crypto_live as cl
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    MEMBER, _get, app, as_caller, no_live_vendor, stock_path,
)
from tests.test_crypto_pairs_all import (  # noqa: F401 - fixtures used by name
    SAT, clock, fmp, fresh, inline, listed, ny_rows,
)

KEY = "placeholder"   # a stand-in, never a real key
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(autouse=True)
def live_reset(monkeypatch, clock):
    cl._reset_for_tests()
    cg._reset_for_tests()
    monkeypatch.setattr(cl, "_now", clock)
    monkeypatch.setattr(cg, "_now", clock)
    spawned = []
    monkeypatch.setattr(cl, "_spawn", lambda fn, name: spawned.append(name))
    cl._spawned = spawned
    yield
    cl._reset_for_tests()
    cg._reset_for_tests()


@pytest.fixture
def keyed(monkeypatch):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)


class FakeConn:
    """A stream connection: `script` items are frames (str / dict) or callables run at that recv.
    Every recv advances the clock by `step_s`; an empty script waits (TimeoutError)."""

    def __init__(self, clock, script=(), step_s=1.0):
        self.clock = clock
        self.script = list(script)
        self.step_s = step_s
        self.sent = []
        self.closed = False

    def send(self, text):
        self.sent.append(json.loads(text))

    def recv(self, timeout=None):
        self.clock.now += self.step_s
        if not self.script:
            raise TimeoutError()
        item = self.script.pop(0)
        if callable(item):
            item = item()
            if item is None:
                raise TimeoutError()
        return item if isinstance(item, str) else json.dumps(item)

    def close(self):
        self.closed = True

    def token_msgs(self):
        out = []
        for m in self.sent:
            if m.get("command") == "message":
                d = json.loads(m["data"])
                out.append((d["action"], d["coin_id"]))
        return out


CONFIRM = {"type": "confirm_subscription", "identifier": json.dumps({"channel": "CGSimplePrice"})}


def upd(coin, p, t):
    return {"c": "C1", "i": coin, "vs": "usd", "p": p, "pp": 1.5, "t": t}


# ── the stream ─────────────────────────────────────────────────────────────────────────────

def test_no_key_nothing_starts_and_no_coin_is_watched(fmp):
    listed(fmp)
    assert cl.watch("BTCUSD") is None
    assert cl._spawned == [] and cl._viewed == {}


def test_the_switch_off_nothing_starts(monkeypatch, keyed):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    assert cl.watch("BTCUSD") is None and cl._spawned == []


def test_a_view_starts_one_worker_and_names_the_coin(keyed):
    assert cl.watch("BTCUSD") == "bitcoin"
    assert cl.watch("ETHUSD") == "ethereum"
    assert cl._spawned == ["crypto-live"]                 # one worker, however many views


def test_subscribe_confirm_then_tokens_for_the_viewed_coins_only(keyed, clock):
    cl.watch("BTCUSD")
    conn = FakeConn(clock, [CONFIRM, upd("bitcoin", 50000.0, clock.now), upd("dogecoin", 1.0, clock.now)])
    # after the scripted frames, time passes with nobody viewing: the session ends "idle"
    conn.script.append(lambda: (setattr(conn, "step_s", 60.0), None)[1])
    assert cl._session(conn) == "idle"
    assert conn.sent[0] == {"command": "subscribe", "identifier": json.dumps({"channel": "CGSimplePrice"})}
    # no token message before the confirmation; then exactly the viewed coin, in dollars
    assert conn.token_msgs() == [("set_tokens", ["bitcoin"])]
    assert json.loads(conn.sent[1]["data"])["vs_currencies"] == ["usd"]
    assert cl.latest_coin("bitcoin", max_age_s=10_000)["price"] == 50000.0
    assert cl.latest_coin("dogecoin", max_age_s=10_000) is None        # never asked for: not kept
    assert cg.budget()["stream_updates"] == 2                          # ...but billed, so counted


def test_an_idle_coin_is_unsubscribed_while_a_viewed_one_stays(keyed, clock):
    cl.watch("BTCUSD")
    cl.watch("SOLUSD")
    script = [CONFIRM]
    for _ in range(8):                                    # 8 x 30 s: SOL is never asked again
        script.append(lambda: (cl.watch("BTCUSD"), None)[1])
    conn = FakeConn(clock, script, step_s=30.0)
    conn.script.append(lambda: (setattr(conn, "step_s", 600.0), None)[1])
    assert cl._session(conn) == "idle"
    msgs = conn.token_msgs()
    assert msgs[0] == ("set_tokens", ["bitcoin", "solana"])
    assert ("unset_tokens", ["solana"]) in msgs
    assert all(a != "unset_tokens" or c == ["solana"] for a, c in msgs)


def test_no_confirmation_reopens_the_socket(keyed, clock):
    cl.watch("BTCUSD")
    conn = FakeConn(clock, [], step_s=5.0)
    with pytest.raises(TimeoutError):
        cl._session(conn)
    assert conn.token_msgs() == []


def test_the_daily_cap_closes_the_stream(monkeypatch, keyed, clock):
    monkeypatch.setattr(cg, "STREAM_DAILY_CREDIT_CAP", 0.3)          # 3 updates
    cl.watch("BTCUSD")
    conn = FakeConn(clock, [CONFIRM] + [upd("bitcoin", 50000.0 + i, clock.now + i) for i in range(6)])
    assert cl._session(conn) == "cap"
    assert cg.budget()["stream_updates"] == 3
    assert cg.stream_allowance() == 0
    assert cl._should_run(clock.now) is False                         # nothing reopens today
    clock.now += 86400                                                # the next UTC day
    cl.watch("BTCUSD")
    assert cg.stream_allowance() == 3


def test_reconnect_backs_off_doubling_then_resets(monkeypatch, keyed, clock):
    cl.watch("BTCUSD")
    opens = []
    waits = []
    good = FakeConn(clock, [CONFIRM, lambda: (setattr(good, "step_s", 600.0), None)[1]])

    def open_stream(timeout=None):
        opens.append(clock.now)
        if len(opens) <= 3:
            raise cg._ERR.transient("CoinGecko stream connect failed (OSError)")
        return good
    monkeypatch.setattr(cg, "open_price_stream", open_stream)
    monkeypatch.setattr(cl._wake, "wait", lambda s: waits.append(s))
    cl._run(max_sessions=4)
    assert waits == [2.0, 4.0, 8.0]
    assert good.closed and cl._worker["thread"] is None


def test_a_rejected_key_waits_ten_minutes(monkeypatch, keyed):
    cl.watch("BTCUSD")
    waits = []
    monkeypatch.setattr(cg, "open_price_stream",
                        lambda timeout=None: (_ for _ in ()).throw(cg._ERR.auth_error("rejected (401)", status=401)))
    monkeypatch.setattr(cl._wake, "wait", lambda s: waits.append(s))
    cl._run(max_sessions=1)
    assert waits == [cl.AUTH_BACKOFF_S]


def test_a_dropped_socket_is_reopened(monkeypatch, keyed, clock):
    cl.watch("BTCUSD")
    waits = []

    class Broken(FakeConn):
        def recv(self, timeout=None):
            raise ConnectionError("socket closed")
    good = FakeConn(clock, [CONFIRM, lambda: (setattr(good, "step_s", 600.0), None)[1]])
    conns = [Broken(clock), good]
    monkeypatch.setattr(cg, "open_price_stream", lambda timeout=None: conns.pop(0) if conns else None)
    monkeypatch.setattr(cl._wake, "wait", lambda s: waits.append(s))
    cl._run(max_sessions=2)
    assert waits == [2.0] and conns == []


# ── the key ────────────────────────────────────────────────────────────────────────────────

def test_the_key_rides_a_header_never_the_url_and_never_a_log(monkeypatch, keyed, caplog):
    import websockets.sync.client as wsc
    seen = {}

    def fake_connect(uri, **kw):
        seen["uri"], seen["kw"] = uri, kw
        raise OSError(f"failed to reach {uri}?x_cg_pro_api_key={KEY} with header {KEY}")
    monkeypatch.setattr(wsc, "connect", fake_connect)
    caplog.set_level(logging.DEBUG)
    cl.watch("BTCUSD")
    monkeypatch.setattr(cl._wake, "wait", lambda s: None)
    cl._run(max_sessions=1)
    assert KEY not in seen["uri"] and seen["uri"] == cg.STREAM_URL
    assert seen["kw"]["additional_headers"] == {"x-cg-pro-api-key": KEY}
    assert seen["kw"]["logger"] is cg._quiet_ws_logger
    assert caplog.records, "the failure must still be logged (by type)"
    assert KEY not in caplog.text and "CoinGeckoTransient" in caplog.text


def test_the_websockets_handshake_logger_never_emits():
    lg = cg._quiet_ws_logger
    assert lg.propagate is False and not lg.isEnabledFor(logging.CRITICAL)


@pytest.mark.parametrize("status,cls", [(401, cg.CoinGeckoAuthError), (403, cg.CoinGeckoAuthError),
                                        (429, cg.CoinGeckoRateLimited), (500, cg.CoinGeckoTransient)])
def test_a_handshake_refusal_is_a_typed_error(monkeypatch, keyed, status, cls):
    import websockets.sync.client as wsc

    class Refused(Exception):
        def __init__(self):
            super().__init__(f"server rejected {KEY}")
            self.response = type("R", (), {"status_code": status})()
    monkeypatch.setattr(wsc, "connect", lambda uri, **kw: (_ for _ in ()).throw(Refused()))
    with pytest.raises(cls) as e:
        cg.open_price_stream()
    assert KEY not in str(e.value)


# ── the budget ─────────────────────────────────────────────────────────────────────────────

def test_the_two_daily_ceilings_fit_the_plan():
    b = cg.budget()
    assert b["worst_month_credits"] == 31 * (cg.DAILY_CALL_CAP + cg.STREAM_DAILY_CREDIT_CAP)
    assert b["worst_month_credits"] <= cg.PLAN_MONTHLY_CREDITS
    # the strip at its hold never reaches its own ceiling (one call a minute, plus the coin list)
    assert 86400 / cg.QUOTE_TTL_S + cl.MAP_PAGES <= cg.DAILY_CALL_CAP
    assert cg.stream_updates_cap() == 17_000


def test_the_counts_survive_a_restart(monkeypatch, tmp_path, clock):
    path = str(tmp_path / "coingecko_budget.json")
    monkeypatch.setattr(cg, "_ledger_path", lambda: path)
    for _ in range(30):
        cg.charge_stream_update(1, clock.now)
    assert cg._charge_rest_call(clock.now)
    cg.flush_ledger()
    cg._reset_for_tests()                                  # a deploy: memory gone, disk stays
    assert cg.stream_allowance(clock.now) == cg.stream_updates_cap() - 30
    assert cg.budget()["calls"] == 1


def test_the_rest_cap_also_bounds_the_coin_list(monkeypatch, keyed, clock):
    monkeypatch.setattr(cg, "DAILY_CALL_CAP", 0)
    with pytest.raises(cg.CoinGeckoRateLimited):
        cg.get_coins_markets(1)


def test_the_strip_reads_a_fresh_stream_price_without_a_rest_call(monkeypatch, keyed, clock):
    calls = []
    monkeypatch.setattr(cg._session, "get", lambda *a, **k: calls.append(a) or pytest.fail("REST"))
    cl.record("bitcoin", 61000.0, clock.now - 3, 2.5, received=clock.now)
    q = cg.quote("btc")
    assert q["price"] == 61000.0 and q["source"] == "CoinGecko" and q["change_pct"] == 2.5
    assert calls == [] and cg.budget()["calls"] == 0


# ── pair -> coin ───────────────────────────────────────────────────────────────────────────

def test_a_pair_is_matched_by_symbol_and_name(fmp, keyed, monkeypatch):
    listed(fmp)
    rows = [{"id": "bitcoin", "symbol": "btc", "name": "Bitcoin"},
            {"id": "dogecoin", "symbol": "doge", "name": "Dogecoin"},
            {"id": "big-other-1inch", "symbol": "1inch", "name": "Something Else"},
            {"id": "1inch", "symbol": "1inch", "name": "1inch"},
            {"id": "atm-other", "symbol": "atm", "name": "Some Other ATM"}]
    rows += [{"id": f"filler-{i}", "symbol": f"f{i}", "name": f"F{i}"} for i in range(60)]
    monkeypatch.setattr(cg, "get_coins_markets", lambda page: rows if page == 1 else [])
    monkeypatch.setattr(cl, "_spawn", lambda fn, name: fn())
    assert cl.coin_for("DOGEUSD") == "dogecoin"
    assert cl.coin_for("1INCHUSD") == "1inch"                    # the name wins over the bigger coin
    assert cl.coin_for("BTTUSD") is None                          # no coin with that symbol
    assert cl.coin_for("ATMUSD") is None                          # the symbol alone is not enough


# ── the chart ──────────────────────────────────────────────────────────────────────────────

STEP = 60


def rec(price, t):
    """A price CoinGecko stamped `t`, received at `t`."""
    assert cl.record("bitcoin", price, t, received=t)


def lagging_fmp(fmp, clock, lag_bars=2):
    """FMP's 1-minute answer ends `lag_bars` minutes before the current minute (its real lag)."""
    cur = int(clock.now) // STEP * STEP
    fmp.intraday_value = ny_rows(cur - 40 * STEP, cur - (lag_bars - 1) * STEP, STEP)
    return cur


def test_the_forming_bar_moves_with_each_live_price(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)                        # FMP's newest bar: cur - 2 min
    crypto_bars.serve_bars("BTCUSD", "1", 100)           # build + register the view
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    fmp_last = before["bars"][-1]
    ref = fmp_last["c"]
    rec(ref + 0.5, cur - 2)                              # the minute before (FMP has not sent it)
    rec(ref + 1.0, cur + 5)
    rec(ref + 3.0, cur + 15)
    rec(ref - 1.0, cur + 25)
    rec(ref + 0.25, cur + 35)
    clock.now = cur + 40
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    prev, last = body["bars"][-2], body["bars"][-1]
    assert prev["t"] == cur - STEP and prev["c"] == ref + 0.5 and prev["v"] == 0.0
    assert last == {"t": cur, "o": ref + 0.5, "h": ref + 3.0, "l": ref - 1.0, "c": ref + 0.25, "v": 0.0}
    assert body["newest_bar_is_forming"] is True
    assert body["developing"]["c"] == ref + 0.25
    assert body["live_poll_ms"] == cl.LIVE_POLL_MS and body["live_source"] == "CoinGecko"
    assert body["live_attribution"] == "Data provided by CoinGecko"
    assert body["provisional_from"] == cur - STEP and body["live_price"] == ref + 0.25


def test_a_new_bar_opens_on_the_timeframe_boundary(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "5", 100)
    _, b0 = crypto_bars.serve_bars("BTCUSD", "5", 100)
    ref = b0["bars"][-1]["c"]
    five = int(clock.now) // 300 * 300
    rec(ref + 1.0, five + 299)
    rec(ref + 2.0, five + 300)                           # the first price of the next 5-minute bar
    clock.now = five + 310
    _, body = crypto_bars.serve_bars("BTCUSD", "5", 100)
    assert body["bars"][-1]["t"] == five + 300
    assert body["bars"][-1]["o"] == body["bars"][-2]["c"] == ref + 1.0
    assert body["bars"][-1]["c"] == ref + 2.0


def test_fmps_real_bar_replaces_the_provisional_one_and_a_delta_resends_it(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, b0 = crypto_bars.serve_bars("BTCUSD", "1", 100)
    ref = b0["bars"][-1]["c"]
    rec(ref + 7.0, cur + 10)
    clock.now = cur + 20
    _, live = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert live["bars"][-1]["t"] == cur and live["bars"][-1]["v"] == 0.0
    # four minutes on, FMP has delivered (and settled) the minute `cur`: it ended 3 minutes ago,
    # inside the re-send window, so the chart's `since=` delta carries the real bar
    clock.now = cur + 4 * STEP
    assert clock.now - (cur + STEP) < crypto_bars.LIVE_RESEND_S
    fmp.intraday_value = ny_rows(cur - 40 * STEP, cur + STEP, STEP)
    crypto_bars.serve_bars("BTCUSD", "1", 100)           # the refresh (inline) lands
    since = cur + 2 * STEP - 1                            # the chart's tail is two minutes past `cur`
    _, d = crypto_bars.serve_bars("BTCUSD", "1", 100, since=since)
    real = next(b for b in d["bars"] if b["t"] == cur)
    assert real["v"] == 3.0 and real["c"] != ref + 7.0   # FMP's bar, with FMP's volume
    assert d["delta"] is True


def test_a_price_far_from_fmps_close_is_never_folded(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, b0 = crypto_bars.serve_bars("BTCUSD", "1", 100)
    rec(b0["bars"][-1]["c"] * 3, cur + 5)
    clock.now = cur + 10
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["bars"] == b0["bars"] and "provisional_from" not in body


def test_no_key_the_answer_is_exactly_what_it_was(fmp, inline, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    rec(before["bars"][-1]["c"] + 1, cur + 5)    # even with prices held
    _, after = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert after == before
    assert not any(k.startswith("live") for k in after) and cl._spawned == []


def test_a_stale_feed_directs_no_fast_poll(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    rec(100.5, cur + 1)
    clock.now = cur + 1 + cl.FRESH_S + 5
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert "live_poll_ms" not in body


def test_todays_daily_row_takes_the_live_prices():
    day = 86400
    today = int(SAT) // day * day
    series = [{"t": today - day, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 100},
              {"t": today, "o": 10.5, "h": 10.8, "l": 10.2, "c": 10.6, "v": 40}]
    cl.record("bitcoin", 11.2, today + 100, received=today + 100)
    cl.record("bitcoin", 10.0, today + 200, received=today + 200)
    out, prov = cl.overlay_daily("BTCUSD", series, today + 300)
    assert out[-1] == {"t": today, "o": 10.5, "h": 11.2, "l": 10.0, "c": 10.0, "v": 40}
    assert prov == today and series[-1]["c"] == 10.6                  # input untouched
    # FMP has not started today: a provisional row from yesterday's close
    out, prov = cl.overlay_daily("BTCUSD", series[:1], today + 300)
    assert out[-1] == {"t": today, "o": 10.5, "h": 11.2, "l": 10.0, "c": 10.0, "v": 0.0}


def test_the_quote_takes_the_live_price_with_its_credit(fmp, inline, keyed, clock, monkeypatch):
    monkeypatch.setattr(crypto_bars, "_fmp_quote", lambda p: {"symbol": p, "price": 100.0, "prev_close": 80.0,
                                                               "source": "FMP", "state": "stale"})
    cl.record("bitcoin", 101.0, clock.now - 2, received=clock.now)
    q = crypto_bars.quote("BTCUSD")
    assert q["price"] == 101.0 and q["source"] == "CoinGecko" and q["bars_source"] == "FMP"
    assert q["attribution"] == "Data provided by CoinGecko" and q["state"] == "fresh"
    assert q["change"] == pytest.approx(21.0) and q["change_pct"] == pytest.approx(26.25)
    cl.record("bitcoin", 500.0, clock.now - 1, received=clock.now)   # far from FMP: FMP's stays
    assert crypto_bars.quote("BTCUSD")["price"] == 100.0


# ── stocks ─────────────────────────────────────────────────────────────────────────────────

def test_a_stock_never_touches_the_crypto_live_path(app, as_caller, stock_path, keyed, monkeypatch, fmp):
    listed(fmp)
    for name in ("watch", "overlay_intraday", "overlay_daily", "latest", "ticks", "coin_for"):
        monkeypatch.setattr(cl, name, lambda *a, _n=name, **k: pytest.fail(f"a stock reached crypto_live.{_n}"))
    # (2026-12-05) nor the market lists, the preload or the price cross-check
    from api.services import crypto_markets as cm
    from api.services import crypto_preload as cp
    for mod, names in ((cm, ("ensure", "ranks", "hidden_pairs", "images", "mapping")),
                       (cp, ("run_job", "step")),
                       (crypto_bars, ("price_check", "preload_intraday", "preload_daily"))):
        for name in names:
            monkeypatch.setattr(mod, name, lambda *a, _n=name, **k: pytest.fail(f"a stock reached {_n}"))
    as_caller(MEMBER)
    for path in ("/api/bars/AAPL?tf=1&bars=50", "/api/bars/AAPL?tf=D&bars=50", "/api/bars/NVDA?tf=5",
                 "/api/bars-history/AAPL?tf=D&bars=50"):
        r = _get(app, path)
        assert r.status_code == 200 and r.json()["served_by"].startswith("stock"), path
    assert [b[0] for b in stock_path["bars"]] == ["AAPL", "AAPL", "NVDA"]


def test_only_the_pair_module_and_the_adapter_import_the_live_feed():
    importers = []
    for root, _dirs, files in os.walk(os.path.join(REPO, "api")):
        for f in files:
            if not f.endswith(".py"):
                continue
            path = os.path.join(root, f)
            tree = ast.parse(open(path, encoding="utf-8").read())
            for node in ast.walk(tree):
                names = []
                if isinstance(node, ast.ImportFrom):
                    names = [f"{node.module}.{a.name}" for a in node.names]
                elif isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                if any(n.endswith("crypto_live") for n in names):
                    importers.append(os.path.relpath(path, REPO).replace(os.sep, "/"))
    # crypto_markets (2026-12-05) borrows the live feed's name rule and its coin names list
    # crypto_days (2026-12-25) reads the recorded prices of the UTC day under way
    # crypto_gecko (2026-12-27) borrows the name rule for the coins FMP does not carry
    # crypto_push (2026-12-28) asks only how often live answers are asked for (`busy`)
    assert sorted(set(importers)) == ["api/crypto_bars.py", "api/services/coingecko.py",
                                      "api/services/crypto_days.py", "api/services/crypto_gecko.py",
                                      "api/services/crypto_markets.py", "api/services/crypto_push.py"]
