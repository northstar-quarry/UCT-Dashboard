"""(2026-12-27) An old price says when it is from, and a renamed coin opens under its name of today.

Read on production that day, all 1,992 coins: 249 had not traded for hours, days or months, and the ones FMP still answers
for (CLOUDUSD, 38 days) read `fresh`, with the move of the day they stopped on as today's. RENDERUSD found nothing while
RNDRUSD was charted. Every price here is invented.
"""
import pytest

from api import crypto_bars as cb
from api.services import crypto_board, crypto_days, crypto_fmp_live as fl, crypto_live, crypto_rows, crypto_standin
from api.services import crypto_markets as cm
from api.services import price_alert_evaluator as ev
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_live import keyed, live_reset  # noqa: F401
from tests.test_crypto_pairs_all import LIST, clock, fmp, fresh  # noqa: F401
from tests.test_crypto_quality import coin, markets, quality_reset  # noqa: F401

RNDR = {"symbol": "RNDRUSD", "name": "Render Token USD", "exchange": "CCC"}
TON = {"symbol": "TONUSD", "name": "Toncoin USD", "exchange": "CCC"}
DAY_FIELDS = ("change", "change_pct", "open", "prev_close", "day_high", "day_low", "volume")


@pytest.fixture
def renamed(fmp, monkeypatch):
    fmp.list_value = list(LIST) + [RNDR, TON]
    assert cb._refresh_list() is True
    crypto_days._reset_for_tests()
    monkeypatch.setattr(crypto_days, "_now", cb._now)
    monkeypatch.setattr(fl, "_now", cb._now)
    return fmp


def priced(clock, pair, ago, px=2.0, read_ago=0.0):
    read = clock.now - read_ago
    assert cb.accept_quote(pair, {"price": px, "change": 0.1, "changePercentage": 5.0, "open": 1.9, "dayHigh": 2.2,
                                  "dayLow": 1.8, "previousClose": 1.9, "volume": 9.0, "timestamp": read - ago}, read)


# ── an old price ────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("ask", [cb.quote, cb.list_quote, lambda s: cb.alert_quote(s, ask=False)])
def test_a_price_nobody_traded_at_for_an_hour_says_so_and_has_no_move(renamed, clock, ask):
    priced(clock, "DOGEUSD", 38 * 86400)
    q = ask("DOGEUSD")
    assert (q["price"], q["old"], q["state"], q["as_of"]) == (2.0, True, "stale", clock.now - 38 * 86400)
    assert [q[k] for k in DAY_FIELDS] == [None] * len(DAY_FIELDS)


@pytest.mark.parametrize("ago", [2, 900, cb.OLD_PRICE_S])
def test_CONTROL_a_price_of_the_last_hour_keeps_its_day(renamed, clock, ago):
    priced(clock, "DOGEUSD", ago)
    q = cb.list_quote("DOGEUSD")
    assert "old" not in q and q["state"] == "fresh" and q["change_pct"] == 5.0 and q["day_high"] == 2.2


def test_a_quote_this_server_has_not_read_for_hours_is_not_called_the_coins_age(renamed, clock, monkeypatch):
    monkeypatch.setattr(cb, "_kick_quote", lambda pair: __import__("threading").Event())
    priced(clock, "DOGEUSD", 3, read_ago=5 * 3600)
    q = cb.list_quote("DOGEUSD")
    assert "old" not in q and q["state"] == "stale"


def test_a_price_with_no_time_is_not_judged(renamed, clock):
    assert cb.accept_quote("DOGEUSD", {"price": 2.0, "changePercentage": 5.0}, clock.now)
    q = cb.list_quote("DOGEUSD")
    assert "old" not in q and q["change_pct"] == 5.0


def test_the_list_row_carries_it_with_the_time_of_the_last_trade(renamed, clock):
    priced(clock, "DOGEUSD", 5 * 3600)
    priced(clock, "ETHUSD", 5)
    rows = crypto_rows.pair_rows(["DOGEUSD", "ETHUSD"])
    old, now = rows["DOGEUSD"], rows["ETHUSD"]
    assert old["old"] is True and old["observed_at"] == int(clock.now) - 5 * 3600
    assert (old["price"], old["change_pct"], old["change"], old["prev_close"], old["day_open"]) == (2.0, None, None, None, None)
    assert "old" not in now and now["change_pct"] == 5.0


def test_an_old_price_never_reaches_an_alert(renamed, clock):
    priced(clock, "DOGEUSD", cb.OLD_PRICE_S + 60)
    assert ev.coin_row("DOGEUSD", cb.alert_quote("DOGEUSD", ask=False), now=clock.now) is None
    priced(clock, "DOGEUSD", 60)
    assert ev.coin_row("DOGEUSD", cb.alert_quote("DOGEUSD", ask=False), now=clock.now)["price"] == 2.0


def test_the_alerts_hour_is_the_headers_hour():
    assert ev.COIN_TRADED_S == cb.OLD_PRICE_S


def test_the_coin_list_shows_no_move_for_a_coin_that_stopped(renamed, clock, monkeypatch):
    markets(monkeypatch, [coin(1, "bitcoin", "btc", "Bitcoin"), coin(9, "dogecoin", "doge", "Dogecoin")]
            + [coin(200 + i, f"f-{i}", f"f{i}", f"F{i}") for i in range(50)])
    assert cm.refresh_top() is True
    monkeypatch.setattr(crypto_board, "_now", clock)
    monkeypatch.setattr(crypto_board, "_kick", lambda now: None)
    crypto_board._held.update({"quotes": {"BTCUSD": {"price": 9.0, "change_pct": 1.0}, "DOGEUSD": {"price": 2.0, "change_pct": 5.0}},
                               "at": clock.now, "failed_at": None})
    fl.record("DOGEUSD", 2.0, clock.now - 9 * 86400, 5.0, clock.now)
    fl.record("BTCUSD", 9.0, clock.now - 1, 1.0, clock.now)
    try:
        rows = {r["pair"]: r for r in crypto_board.board()["rows"]}
    finally:
        crypto_board._reset_for_tests()
        fl._reset_for_tests()
    assert rows["DOGEUSD"]["price"] == 2.0 and rows["DOGEUSD"]["change_today_pct"] is None
    assert rows["DOGEUSD"]["last_trade_at"] == clock.now - 9 * 86400
    assert rows["BTCUSD"]["change_today_pct"] is not None and "last_trade_at" not in rows["BTCUSD"]


# ── a coin under its new name ───────────────────────────────────────────────────────────

def test_the_new_name_is_the_pair_and_the_old_one_still_is(renamed):
    assert cb.normalize(" renderusd ") == "RNDRUSD" and cb.normalize("GRAMUSD") == "TONUSD"
    assert cb.is_pair("RENDERUSD") and cb.is_pair("RNDRUSD")
    assert cb.pair_info("RENDERUSD")["name"] == "Render" and cb.pair_info("TONUSD")["name"] == "Gram (prev. Toncoin)"
    assert cb.normalize("SOLUSD") == "SOLUSD" and cb.asked("renderusd") == "RENDERUSD" and cb.asked("solusd") == "SOLUSD"


def test_every_answer_names_the_symbol_that_was_asked(renamed, clock, app, as_caller):
    """The page drops an answer that names another symbol (`cryptoPairs.js`)."""
    priced(clock, "RNDRUSD", 2)
    assert cb.quote("RENDERUSD")["symbol"] == "RENDERUSD" and cb.quote("RENDERUSD")["price"] == 2.0
    assert cb.quote("RNDRUSD")["symbol"] == "RNDRUSD"
    assert [r["symbol"] for r in cb.pairs_public("RENDERUSD")] == ["RENDERUSD"]
    assert list(crypto_rows.pair_rows(["RENDERUSD"])) == ["RENDERUSD"]
    assert cb.serve_bars("RENDERUSD", "D", 5)[1]["ticker"] == "RENDERUSD"
    assert cb.serve_bars("RENDERUSD", "60", 5)[1]["ticker"] == "RENDERUSD"
    assert cb.serve_bars("SOLUSD", "D", 5)[1]["ticker"] == "SOLUSD"


def test_the_search_offers_the_name_of_today_for_either(renamed):
    for text in ("render", "RNDR", "RENDERUSD", "rndrusd"):
        tier, row = cb.search_pairs(text)[0]
        assert (tier, row["ticker"], row["name"]) == (0, "RENDERUSD", "Render"), text
    assert cb.search_pairs("gram")[0][1]["ticker"] == "GRAMUSD"


def test_once_FMP_lists_the_new_symbol_that_listing_is_the_pair(renamed):
    renamed.list_value = list(LIST) + [RNDR, {"symbol": "RENDERUSD", "name": "Render USD", "exchange": "CCC"}]
    assert cb._refresh_list() is True
    assert cb.normalize("RENDERUSD") == "RENDERUSD" and cb.pair_info("RENDERUSD")["name"] == "Render"
    assert {r["ticker"] for _t, r in cb.search_pairs("render")} == {"RENDERUSD", "RNDRUSD"}


# ── rank and market cap ─────────────────────────────────────────────────────────────────

FILL = [coin(200 + i, f"f-{i}", f"f{i}", f"F{i}") for i in range(50)]


def test_a_renamed_coin_has_its_rank_by_its_coin_id(renamed, clock, monkeypatch, keyed):
    markets(monkeypatch, [coin(1, "bitcoin", "btc", "Bitcoin"), coin(70, "render-token", "render", "Render"),
                          coin(20, "the-open-network", "gram", "Gram (prev. Toncoin)"), coin(400, "tokamak", "ton", "Tokamak")] + FILL)
    assert cm.refresh_top() is True
    ranks = cm.ranks()
    assert (ranks["RNDRUSD"], ranks["TONUSD"]) == (70, 20)
    assert cm.held_row("RENDERUSD")["id"] == cm.info("RENDERUSD")["id"] == "render-token"
    assert [u["why"] for u in cm.mapping()["unmatched"] if u["id"] == "tokamak"] == ["pair_taken"]
    assert crypto_live.coin_for("RNDRUSD") == "render-token"


def test_a_coin_known_by_id_is_still_refused_at_another_price(renamed, clock, monkeypatch, keyed):
    render = {**coin(70, "render-token", "render", "Render"), "current_price": 9.0, "total_volume": 5e6}
    markets(monkeypatch, [coin(1, "bitcoin", "btc", "Bitcoin"), render] + FILL)
    assert cm.refresh_top() is True
    cm._act.update({"rows": {"RNDRUSD": {"price": 9.1, "volume": 1e6}}, "saved_at": clock.now + 5})
    assert "RNDRUSD" in cm.mapping()["by_pair"]
    cm._act.update({"rows": {"RNDRUSD": {"price": 2.0, "volume": 1e6}}, "saved_at": clock.now + 6})
    assert [u["why"] for u in cm.mapping()["unmatched"] if u["id"] == "render-token"] == ["price_differs"]


# ── while web restarts ──────────────────────────────────────────────────────────────────

def test_the_standin_measures_the_move_from_webs_price_and_keeps_the_open(monkeypatch):
    monkeypatch.setattr(crypto_standin, "open_of", lambda pair, now=None: 100.0)
    q = crypto_standin.with_web_open("BTCUSD", {"price": 103.0, "open": 100.2, "prev_close": 100.2, "change": 2.8, "change_pct": 2.79})
    assert (q["open"], q["prev_close"], q["change"], q["change_pct"]) == (100.2, 100.0, 3.0, 3.0)
    q = crypto_standin.with_web_open("BTCUSD", {"price": 103.0, "open": 90.0, "prev_close": 90.0})
    assert (q["open"], q["prev_close"]) == (100.0, 100.0)


# ── the chart of a coin that stopped trading ─────────────────────────────────────────────

DAYS = 86400


@pytest.fixture
def quiet(renamed, clock, monkeypatch):
    """DOGEUSD with candles up to `stopped` days ago, and FMP's quote of its last trade `traded` days ago."""
    import datetime as dt
    from types import SimpleNamespace
    from api.services import fmp_client as fc
    from tests.test_crypto_pairs_all import Inline, ny_rows
    s = SimpleNamespace(stopped=38, traded=38, quotes=0, intraday=[])
    today = dt.datetime.fromtimestamp(clock.now, dt.timezone.utc).date()

    def days(symbol, frm, to, *, timeout=None):
        last = today - dt.timedelta(days=s.stopped)
        out = [last - dt.timedelta(days=i) for i in range(60)]
        return SimpleNamespace(value=[{"date": d.isoformat(), "open": 2.0, "high": 2.2, "low": 1.8, "close": 2.1, "volume": 5.0}
                                      for d in out if frm <= d.isoformat() <= to])

    def minutes(symbol, interval, frm=None, to=None, *, timeout=None):
        s.intraday.append((frm, to))
        if frm is None:
            return SimpleNamespace(value=[])
        end = int(clock.now - s.stopped * DAYS) // 300 * 300
        return SimpleNamespace(value=ny_rows(end - 40 * 300, end, 300))

    def quote(symbol, *, timeout=None):
        s.quotes += 1
        return SimpleNamespace(value=[{"symbol": symbol, "price": 2.1}],
                               provenance=SimpleNamespace(source_observed_at=clock.now - s.traded * DAYS))

    monkeypatch.setattr(fc, "get_crypto_history_eod_full", days)
    monkeypatch.setattr(fc, "get_crypto_intraday", minutes)
    monkeypatch.setattr(fc, "get_crypto_quote", quote)
    monkeypatch.setattr(cb, "_pool", Inline())
    s.last = (today - dt.timedelta(days=s.stopped)).isoformat()
    return s


def test_a_coin_that_stopped_trading_keeps_its_chart_up_to_that_day(quiet):
    status, body = cb.serve_bars("DOGEUSD", "D", 200)
    assert status == 200 and "no_data" not in body
    assert body["bars"][-1]["t"] == quiet.last and len(body["bars"]) == 60 and body["newest_bar_is_forming"] is False
    assert cb.serve_bars("DOGEUSD", "W", 200)[1]["bars"]


def test_CONTROL_a_coin_that_still_trades_is_not_shown_the_vendors_old_candles(quiet):
    quiet.traded = 0.01
    assert cb.serve_bars("DOGEUSD", "D", 200)[1]["no_data"] is True
    assert cb.serve_bars("DOGEUSD", "5", 200)[1]["no_data"] is True
    assert quiet.quotes == 2


def test_candles_that_end_long_before_its_last_trade_are_not_its_chart(quiet):
    quiet.traded = 10
    assert cb.serve_bars("DOGEUSD", "D", 200)[1]["no_data"] is True


def test_its_five_minute_chart_is_the_days_before_its_last_trade(quiet, clock):
    status, body = cb.serve_bars("DOGEUSD", "5", 200)
    assert status == 200 and len(body["bars"]) == 40
    assert body["bars"][-1]["t"] == int(clock.now - 38 * DAYS) // 300 * 300 - 300
    assert quiet.intraday[0] == (None, None) and quiet.intraday[1][1] is not None and len(quiet.intraday) == 2


def test_a_coin_that_trades_costs_no_extra_quote(quiet):
    quiet.stopped = quiet.traded = 0
    assert cb.serve_bars("DOGEUSD", "D", 200)[1]["bars"] and quiet.quotes == 0


def test_a_server_job_is_handed_no_days_of_a_coin_that_stopped(quiet):
    assert cb.serve_bars("DOGEUSD", "D", 200)[1]["bars"]
    assert cb.held_candles("DOGEUSD", "D", 200) == [] and cb.held_candles("DOGEUSD", "W", 9) == []


def test_CONTROL_a_server_job_is_handed_the_days_of_a_coin_that_trades(quiet):
    quiet.stopped = quiet.traded = 0
    cb.serve_bars("DOGEUSD", "D", 200)
    assert len(cb.held_candles("DOGEUSD", "D", 200)) == 60
