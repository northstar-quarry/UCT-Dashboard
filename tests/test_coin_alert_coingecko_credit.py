"""A coin alert's phone notification names CoinGecko when the price it shows is theirs (2027-01-01).

CoinGecko's plan asks for the credit "Data provided by CoinGecko" beside every price they supply. The page and the
phone widgets show it by ONE rule: the price's own quote says `source` == `coingecko.SOURCE` (CoinGeckoCredit.jsx
`isCoinGeckoSource`, app_extensions `_row`). A price alert's notification showed the price with no credit:

    BTCUSD crossed above 50,000.00
    Now 50,010.50 · +2.31% today · 10:42 AM ET

Pinned here:
  * the words: a CoinGecko price ends the body with the credit, and nothing else about the words moves;
  * THE CONTROLS: a stock alert and a coin priced by another vendor read byte for byte as before. They pass on the
    code from before this change too: that is what "unchanged" means;
  * the carry: the quote's own `source` rides from the coin's quote to the words, on the plain delivery and on the
    receipt lane (TERM-048), and a price whose row names no source makes exactly the calls it always made;
  * the length: the credit is the last part, and no push door (iPhone, Android, web push) cuts it.

No network: the coin's quote is the one `crypto_bars` holds; the bell, the email and the push door are fakes.
"""
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api import crypto_bars as cb
from api.services import apns, coingecko, crypto_live, fcm, push_media as pm, web_push
from api.services import price_alert_evaluator as ev, watchlist_alert_service as wls
from tests.test_crypto_price_alerts import db, look, price, told  # noqa: F401 - fixtures and helpers used by name

REPO = Path(__file__).resolve().parents[1]
T = datetime(2026, 12, 22, 15, 42, tzinfo=timezone.utc)  # 10:42 AM ET
CREDIT = "Data provided by CoinGecko"

#: the words as they were before this change, and as every price that is not CoinGecko's still reads
STOCK_WORDS = ("NVDA crossed above 189.00", "Now 189.20 · +2.31% today · 10:42 AM ET")
COIN_WORDS = ("BTCUSD crossed above 50,000.00", "Now 50,010.50 · +2.31% today · 10:42 AM ET")
#: the same coin alert when the price shown is CoinGecko's
COIN_WORDS_CREDITED = (COIN_WORDS[0], COIN_WORDS[1] + " · " + CREDIT)

NOT_COINGECKO = (None, "", "FMP", "Massive", "coingecko", "COINGECKO", "CoinGecko ", CREDIT, 0, True)


@pytest.fixture
def at_1042(monkeypatch):
    """The words' clock, held at 10:42 AM ET: the one part of them that is not the alert's own."""
    monkeypatch.setattr(pm, "et_time", lambda now=None: "10:42 AM ET")


def _pushes(told):  # noqa: F811
    return [t[1:] for t in told if t[0] == "push"]


# ── the rule ────────────────────────────────────────────────────────────────

def test_the_credit_is_owed_for_coingeckos_price_and_for_no_other():
    assert pm.price_credit(coingecko.SOURCE) == coingecko.ATTRIBUTION == CREDIT
    assert cb.SOURCE != coingecko.SOURCE
    for other in (*NOT_COINGECKO, cb.SOURCE, ["CoinGecko"]):
        assert pm.price_credit(other) is None, other


def test_the_rule_and_the_words_are_the_pages_own():
    """One rule, one sentence: the page tests `source === COINGECKO_SOURCE` and writes COINGECKO_CREDIT."""
    page = (REPO / "app/src/components/attribution/CoinGeckoCredit.jsx").read_text(encoding="utf-8")
    assert f"export const COINGECKO_SOURCE = '{coingecko.SOURCE}'" in page
    assert f"export const COINGECKO_CREDIT = '{coingecko.ATTRIBUTION}'" in page
    assert "export const isCoinGeckoSource = (source) => source === COINGECKO_SOURCE" in page


# ── the words ───────────────────────────────────────────────────────────────

def test_a_coingecko_price_ends_the_body_with_the_credit():
    words = pm.price_alert_text("BTCUSD", direction="above", level=50000.0, price=50010.5, prev_close=48880.0,
                                now=T, source=coingecko.SOURCE)
    assert words == COIN_WORDS_CREDITED
    assert words[1] == "Now 50,010.50 · +2.31% today · 10:42 AM ET · Data provided by CoinGecko"


def test_the_credit_is_last_on_every_kind_of_price_alert():
    # no close of the day before: the move is left out, the credit is not
    _title, body = pm.price_alert_text("BTCUSD", direction="below", level=50000.0, price=49990.0, now=T,
                                       source=coingecko.SOURCE)
    assert body == "Now 49,990.00 · 10:42 AM ET · " + CREDIT
    # a move on the day
    title, body = pm.price_alert_text("BTCUSD", direction="below", level=5, price=47400.0, prev_close=50000.0,
                                      is_move=True, now=T, source=coingecko.SOURCE)
    assert title == "BTCUSD down 5% today"
    assert body == "Now 47,400.00 · -5.20% today · 10:42 AM ET · " + CREDIT


@pytest.mark.parametrize("source", NOT_COINGECKO)
def test_any_other_source_reads_exactly_as_before(source):
    stock = pm.price_alert_text("NVDA", direction="above", level=189.0, price=189.2, prev_close=184.93, now=T,
                                source=source)
    coin = pm.price_alert_text("BTCUSD", direction="above", level=50000.0, price=50010.5, prev_close=48880.0, now=T,
                               source=source)
    assert stock == STOCK_WORDS and coin == COIN_WORDS


def test_CONTROL_the_words_with_no_source_said_are_the_words_they_were():
    """Green before this change and after it: the call every other caller makes."""
    assert pm.price_alert_text("NVDA", direction="above", level=189.0, price=189.2, prev_close=184.93,
                               now=T) == STOCK_WORDS
    assert pm.price_alert_text("BTCUSD", direction="above", level=50000.0, price=50010.5, prev_close=48880.0,
                               now=T) == COIN_WORDS


def test_no_push_door_cuts_the_credit():
    """The credit is the LAST part, so a door that shortens the body would cut it first. Every door sends 120
    characters of title and 400 of body; the longest words a price alert makes stay far inside both."""
    title, body = pm.price_alert_text("1000SATSUSD", direction="below", level=0.000003612, price=0.000003598,
                                      prev_close=0.000004123, now=datetime(2026, 12, 22, 17, 42, tzinfo=timezone.utc),
                                      source=coingecko.SOURCE)
    assert body.startswith("Now ") and body.endswith("12:42 PM ET · " + CREDIT)
    assert len(title) <= 60 and len(body) <= 100, (title, body)
    on_iphone = json.loads(apns.build_payload(title, body))["aps"]["alert"]
    assert on_iphone == {"title": title, "body": body}
    assert fcm.build_message("t" * 40, title, body)["notification"] == {"title": title, "body": body}
    on_the_web = json.loads(web_push.build_payload(title, body))
    assert (on_the_web["title"], on_the_web["body"]) == (title, body)


# ── a real alert, end to end ────────────────────────────────────────────────

def _coingecko_prices(monkeypatch, pair, px):
    """CoinGecko's live stream holds a fresh price for `pair`: `crypto_bars` lays it over FMP's quote and names
    CoinGecko as the price's source (`_with_live_price`)."""
    now = time.time()
    row = {"price": px, "as_of": now - 1.0, "received_at": now, "source": coingecko.SOURCE}
    monkeypatch.setattr(crypto_live, "latest", lambda p, max_age_s=None: dict(row) if p == pair else None)


def test_a_coin_alert_priced_by_coingecko_says_so_on_the_phone(db, told, at_1042, monkeypatch):  # noqa: F811
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    price("BTCUSD", 49990.0, prev=48880.0)                  # FMP's own quote: under the level
    _coingecko_prices(monkeypatch, "BTCUSD", 50010.5)       # CoinGecko's live price: over it
    assert cb.alert_quote("BTCUSD")["source"] == coingecko.SOURCE, "the fixture is not a CoinGecko price"
    assert look()["triggered"] == 1
    assert _pushes(told) == [COIN_WORDS_CREDITED]
    # the bell row and the email are what they were: this change is the notification's words
    assert [t[0] for t in told] == ["bell", "email", "push"]
    assert told[0][1:] == ("Alert: BTCUSD $50,010.50", "BTCUSD crossed above $50,000.00 (now $50,010.50)")
    assert CREDIT not in told[1][1] and CREDIT not in told[1][2]


def test_CONTROL_a_coin_alert_priced_by_fmp_reads_byte_for_byte_as_before(db, told, at_1042):  # noqa: F811
    """The SAME coin, priced by the other vendor: no credit is owed and not a character moves. Green before this
    change and after it."""
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    price("BTCUSD", 50010.5, prev=48880.0)
    assert cb.alert_quote("BTCUSD")["source"] == cb.SOURCE == "FMP", "the fixture is not an FMP price"
    assert look()["triggered"] == 1
    assert _pushes(told) == [COIN_WORDS]
    assert told[0][1:] == ("Alert: BTCUSD $50,010.50", "BTCUSD crossed above $50,000.00 (now $50,010.50)")


def test_CONTROL_a_stock_alert_reads_byte_for_byte_as_before(db, told, at_1042, monkeypatch):  # noqa: F811
    """A stock's alert through the stock cycle, as web's evaluator runs it. Green before this change and after it."""
    monkeypatch.setattr(ev, "_market_open_now", lambda: True)
    wls.create_alert("u1", "NVDA", 189.0, "above")
    report = ev.run_cycle(lambda syms: {s: {"price": 189.2, "prev_close": 184.93} for s in syms}, time.time())
    assert report["triggered"] == 1, report
    assert _pushes(told) == [STOCK_WORDS]
    assert told[0][1:] == ("Alert: NVDA $189.20", "NVDA crossed above $189.00 (now $189.20)")


# ── the carry ───────────────────────────────────────────────────────────────

def test_the_coins_row_says_whose_price_it_is():
    now = time.time()
    q = {"price": 0.1532, "prev_close": 0.15, "as_of": now - 2, "state": "fresh"}
    assert ev.coin_row("WLFIUSD", {**q, "source": coingecko.SOURCE}, now=now) == {
        "price": 0.1532, "prev_close": 0.15, "coin": True, "source": coingecko.SOURCE}
    assert ev.coin_row("BTCUSD", {**q, "source": cb.SOURCE}, now=now)["source"] == "FMP"


def test_CONTROL_a_quote_that_names_no_source_makes_the_row_it_always_made():
    now = time.time()
    q = {"price": 0.1532, "prev_close": 0.15, "as_of": now - 2, "state": "fresh"}
    assert ev.coin_row("WLFIUSD", q, now=now) == {"price": 0.1532, "prev_close": 0.15, "coin": True}


def _checks(monkeypatch):
    seen = []
    monkeypatch.setattr(wls, "check_alerts_against_prices", lambda prices, **kw: seen.append((dict(prices), kw)) or [])
    return seen


def test_the_coin_cycle_hands_the_sources_to_the_check(db, monkeypatch):  # noqa: F811
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    wls.create_alert("u1", "WLFIUSD", 1.0, "above")
    seen = _checks(monkeypatch)
    rows = {"BTCUSD": {"price": 49000.0, "prev_close": 48000.0, "coin": True, "source": "FMP"},
            "WLFIUSD": {"price": 0.15, "prev_close": 0.14, "coin": True, "source": coingecko.SOURCE}}
    ev.run_coin_cycle(lambda syms: {s: rows[s] for s in syms}, time.time())
    assert len(seen) == 1 and seen[0][0] == {"BTCUSD": 49000.0, "WLFIUSD": 0.15}
    assert seen[0][1]["sources"] == {"BTCUSD": "FMP", "WLFIUSD": coingecko.SOURCE}


def test_CONTROL_rows_that_name_no_source_make_the_check_call_they_always_made(db, monkeypatch):  # noqa: F811
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    seen = _checks(monkeypatch)
    ev.run_coin_cycle(lambda syms: {s: {"price": 49000.0, "prev_close": 48000.0, "coin": True} for s in syms},
                      time.time())
    assert len(seen) == 1 and set(seen[0][1]) == {"reports", "prev_closes"}


def test_a_symbol_the_sources_do_not_name_is_delivered_with_the_call_it_always_was(db, monkeypatch):  # noqa: F811
    wls.create_alert("u1", "NVDA", 189.0, "above")
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    calls = []
    monkeypatch.setattr(wls, "_deliver_alert", lambda alert, px, **kw: calls.append((alert["sym"], kw)) or {
        "claimed": True, "channels": {}, "channels_ok": 1, "channels_failed": 0, "errors": {}})
    wls.check_alerts_against_prices({"NVDA": 189.2, "BTCUSD": 50010.5}, prev_closes={"NVDA": 184.93, "BTCUSD": 48880.0},
                                    sources={"BTCUSD": coingecko.SOURCE})
    assert sorted(calls) == [("BTCUSD", {"prev_close": 48880.0, "source": coingecko.SOURCE}),
                             ("NVDA", {"prev_close": 184.93})]


@pytest.mark.parametrize("receipt", ["written", "unavailable"])
def test_the_receipt_lane_carries_the_source_too(db, told, at_1042, monkeypatch, receipt):  # noqa: F811
    """TERM-048 (dark): the same fire through S7's receipt, and through its fallback when the receipt store fails."""
    from api.services.alert_taxonomy import watchlist_price_alerts as wpa

    def open_fire(alert, px, level, now_sec):
        if receipt == "unavailable":
            raise RuntimeError("receipt store down")
        return "fire-1"
    monkeypatch.setattr(wls, "_s7_route_enabled", lambda: True)
    monkeypatch.setattr(wls, "_routing_rule_for", lambda user_id: None)
    monkeypatch.setattr(wpa, "open_fire", open_fire)
    monkeypatch.setattr(wpa, "close_fire", lambda fire_id, report: None)
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    fired = wls.check_alerts_against_prices({"BTCUSD": 50010.5}, prev_closes={"BTCUSD": 48880.0},
                                            sources={"BTCUSD": coingecko.SOURCE})
    assert len(fired) == 1
    assert _pushes(told) == [COIN_WORDS_CREDITED]
