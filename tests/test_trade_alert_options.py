"""Discord trade alerts: options as the vehicle, setup labels, and Edit (owner requests, 2026-12-29).

What these hold down: the contract posted is the one the trader typed, or nothing is posted; an
option's result is measured on the option while the picture stays on the stock; the words never
wait for anything but the contract's price; and Edit changes what a trader says about a trade,
never its prices.

The same signed route, fake Discord and scripted market as tests/test_trade_alerts.py. The option
vendor is faked at the one function that talks to it.
"""
from __future__ import annotations

import datetime as dt
import re
import sqlite3
import time
from pathlib import Path

import pytest

from api.services import polygon_options
from api.services import trade_alert_chart as chart
from api.services import trade_alert_options as opt
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alerts import base, bars, buttons, command, desk, is_private  # noqa: F401

#: A Tuesday, 12:00 ET, with New Year's Day on that week's Friday.
NOW = dt.datetime(2026, 12, 29, 12, tzinfo=opt.ET).timestamp()
D = dt.date


def row(occ, bid=2.30, ask=2.40, last=None, traded=NOW - 60):
    return {"details": {"ticker": occ}, "last_quote": {"bid": bid, "ask": ask},
            "last_trade": {"price": last, "sip_timestamp": int(traded * 1e9)} if last else {}}


@pytest.fixture()
def vendor(desk, monkeypatch):                                                                     # noqa: F811
    """The option vendor: `rows` is what is listed, `calls` what was asked. `down` = no answer."""
    class Vendor:
        rows, calls, down, wait = [], [], False, 0.0

        def get(self, url, params):
            self.calls.append((url.rsplit("/", 1)[1], params))
            time.sleep(self.wait)
            if self.down:
                raise RuntimeError("no answer")
            out = []
            for r in self.rows:
                root, expiry, cp, strike = opt.read_occ(r["details"]["ticker"]) or ("", D.max, "", 0)
                if "strike_price" in params and (strike, {"C": "call", "P": "put"}.get(cp)) != (
                        params["strike_price"], params["contract_type"]):
                    continue
                if not params.get("strike_price.gte", 0) <= strike <= params.get("strike_price.lte", 1e9):
                    continue
                if not params.get("expiration_date.gte", "") <= expiry.isoformat() <= params.get("expiration_date.lte", "9"):
                    continue
                out.append(r)
            return {"results": out}
    v = Vendor()
    v.rows = [row("O:NVDA261231C00145000", 0.20, 0.24), row("O:NVDA270108C00145000", 1.10, 1.20),
              row("O:NVDA270115C00145000"), row("O:NVDA270115P00140000", 4.00, 4.20), row("O:NVDA280121C00145000", 30, 31)]
    monkeypatch.setattr(polygon_options, "_safe_get", v.get)
    monkeypatch.setattr(ta.time, "time", lambda: NOW)
    desk.prices["NVDA"] = 140.0
    desk.v = v
    return v


def card(reply):
    assert not is_private(reply), reply["data"].get("content")
    return reply["data"]["embeds"][0]


def pick(desk, option, typed, **filled):                                                           # noqa: F811
    payload = command("entry", **filled)
    payload["type"] = 4
    payload["data"]["options"].append({"name": option, "type": 3, "value": typed, "focused": True})
    return desk.send(payload)["data"]["choices"]


# ── reading a contract ───────────────────────────────────────────────────────

@pytest.mark.parametrize("typed,strike,cp,target", [
    ("145c 1/15", 145, "C", D(2027, 1, 15)), ("Jan 15 145 calls", 145, "C", D(2027, 1, 15)),
    ("15 Jan 145c", 145, "C", D(2027, 1, 15)), ("NVDA 145c Jan 15", 145, "C", D(2027, 1, 15)),
    ("$145.50 puts for 1/15/27", 145.5, "P", D(2027, 1, 15)), ("145c 2027-01-15", 145, "C", D(2027, 1, 15)),
    ("80c for Dec 19", 80, "C", D(2027, 12, 19)), ("140c Jan 21 2028", 140, "C", D(2028, 1, 21)),
    ("435P WEEKLY", 435, "P", D(2027, 1, 1)), ("125c next week", 125, "C", D(2027, 1, 8)),
    ("500p Mar", 500, "P", D(2027, 3, 19)), ("500p monthly", 500, "P", D(2027, 1, 15)), ("145c jan 2028", 145, "C", D(2028, 1, 21)),
    ("7,400c 0dte", 7400, "C", D(2026, 12, 29)), ("O:NVDA270115C00145000", 145, "C", D(2027, 1, 15)),
    ("145c Jan 15 · $2.35", 145, "C", D(2027, 1, 15)),
])
def test_contracts_are_read_the_way_traders_type_them(typed, strike, cp, target):
    ask = opt.read(typed, "NVDA", NOW)
    assert (ask.strike, ask.cp, ask.target) == (strike, cp, target)
    assert ask.premium is None, "a price in the picker's own label has aged and is not the trader's fill"


@pytest.mark.parametrize("typed,premium", [("6/18 200c 8.5", 8.5), ("12c 8/15 1.0", 1.0), ("2.5c weekly @.35", 0.35),
                                           ("145c 1/15 @ 2", 2.0)])
def test_a_fill_typed_after_the_contract_is_its_price(typed, premium):
    assert opt.read(typed, "NVDA", NOW).premium == premium


@pytest.mark.parametrize("typed,says", [("80c", "Which expiration"), ("145 1/15", "Which contract"), ("lotto", "Which contract"),
                                        ("145c 1/15 lotto", "`lotto`"), ("145c 1/15 27", "`27`"), ("145c 13/45", "not a date"),
                                        ("145c 1/15/25", "already expired"), ("145/150c 1/15", "`145/`")])
def test_what_cannot_be_read_is_refused_not_guessed(typed, says):
    with pytest.raises(store.TradeError, match=re.escape(says)):
        opt.read(typed, "NVDA", NOW)


def test_after_the_close_weekly_means_the_week_still_to_come():
    friday = dt.datetime(2027, 1, 8, 15, 59, tzinfo=opt.ET).timestamp()
    assert opt.read("145c weekly", "NVDA", friday).target == D(2027, 1, 8)
    assert opt.read("145c weekly", "NVDA", friday + 120).target == D(2027, 1, 15)
    assert opt.read("145c monthly", "NVDA", dt.datetime(2026, 12, 21, 12, tzinfo=opt.ET).timestamp()).target == D(2027, 1, 15)


# ── posting one ──────────────────────────────────────────────────────────────

def test_an_option_entry_posts_the_option_and_draws_the_stock(desk, vendor, monkeypatch):         # noqa: F811
    drawn = []
    real = chart.render
    monkeypatch.setattr(chart, "render", lambda spec, b: drawn.append(spec) or real(spec, b))
    c = card(desk.entry(contract="145c 1/15", size="1%"))
    assert c["title"] == "$NVDA $145 calls · Jan 15" and c["color"] == ta.GREEN
    assert c["description"] == "Entry @ $2.35\nNVDA at $140.00\nPosition size 1%", "the middle of 2.30 and 2.40"
    trade, = store.open_trades(UT_GUILD)
    assert (trade.contract, trade.entry, trade.under_entry) == ("O:NVDA270115C00145000", 2.35, 140.0)
    spec, = drawn
    assert spec.symbol == "NVDA" and spec.headline == "$145 call · Jan 15"
    assert [(m.label, m.price) for m in spec.marks] == [("NVDA", 140.0)], "the level on the stock's chart is the stock's, and says so"
    assert [(f.label, f.value) for f in spec.facts] == [("Stop", ""), ("Size", "1%")]
    assert spec.number == "$2.35", "the big number is what was paid for the option"
    assert desk.discord.of("PATCH", image=True) and {s for s, _ in desk.bar_calls} == {"NVDA"}


def test_a_put_is_a_bet_down_that_makes_money_when_the_put_rises(desk, vendor):                    # noqa: F811
    c = card(desk.entry(contract="140p Jan 15"))
    assert c["title"] == "$NVDA $140 puts · Jan 15" and c["color"] == ta.RED
    trade, = store.open_trades(UT_GUILD)
    assert trade.side == "short" and trade.pct(8.2) == pytest.approx(100)


def test_the_weekly_of_a_holiday_week_is_the_thursday(desk, vendor):                               # noqa: F811
    assert card(desk.entry(contract="145c weekly"))["title"] == "$NVDA $145 calls · Dec 31"


@pytest.mark.parametrize("opts,says", [
    ({"contract": "145c 1/16"}, "The closest: Dec 31, Jan 8, Jan 15."), ({"contract": "146c 1/15"}, "no $146 call"),
    ({"contract": "145c 1/15", "side": "short"}, "Leave `side` out"), ({"contract": "145c 1/15", "via": "NVDL"}, "not both"),
    ({"contract": "145c 1/15", "price": "140"}, "looks like the stock's price"),
    ({"contract": "145c 1/15", "stop": "3"}, "does not fit NVDA"), ({"contract": "145c 1/15", "stop": "142"}, "wrong side"),
    ({"contract": "140p 1/15", "stop": "138"}, "wrong side")])
def test_a_contract_that_does_not_add_up_posts_nothing(desk, vendor, opts, says):                  # noqa: F811
    reply = desk.entry(**opts)
    assert is_private(reply) and says in reply["data"]["content"]
    assert not store.open_trades(UT_GUILD) and not desk.discord.calls


def test_yes_no_and_adjusted_contracts_are_never_picked(desk, vendor):                             # noqa: F811
    vendor.rows = [row("O:B1VDA270115C00145000", 0.30, 0.60), row("O:NVDA1270115C00145000", 9, 10)]
    assert is_private(desk.entry(contract="145c 1/15")) and not store.open_trades(UT_GUILD)


def test_spx_uses_the_contract_that_trades_to_the_close(desk, vendor):                             # noqa: F811
    desk.prices["SPX"] = 7400.0
    for rows in ([row("O:SPX270115C07400000", 90, 92), row("O:SPXW270115C07400000", 95, 97)],) * 2:
        vendor.rows = rows[::-1] if vendor.calls else rows
        ta._warm.clear()
        desk.entry("SPXW", contract="7,400c 1/15")
        assert vendor.calls[-1][0] == "SPX"
    held, = store.open_trades(UT_GUILD)
    assert held.contract == "O:SPXW270115C07400000" and len(held.adds) == 1, "the same contract both times"


@pytest.mark.parametrize("bid,ask,last,traded,price", [(0, 0, 13.4, NOW - 60, 13.4), (0, 0, 13.4, NOW - 86400, None),
                                                       (0, 0.05, 0.04, NOW - 60, None), (2.3, 2.4, 9.0, NOW - 60, 2.35)])
def test_what_an_option_is_worth(bid, ask, last, traded, price):
    c, = opt._contracts([row("O:NVDA270115C00145000", bid, ask, last, traded)], NOW)
    assert c.mark == price


def test_without_a_price_anywhere_it_asks(desk, vendor):                                           # noqa: F811
    vendor.rows = [row("O:NVDA270115C00145000", 0, 0)]
    reply = desk.entry(contract="145c 1/15")
    assert is_private(reply) and "Add what you paid" in reply["data"]["content"]
    assert card(desk.entry(contract="145c 1/15", price="2.10"))["description"].startswith("Entry @ $2.10")


def test_with_the_vendor_down_a_full_entry_still_posts_and_says_it_was_not_checked(desk, vendor):  # noqa: F811
    vendor.down = True
    assert is_private(desk.entry(contract="145c 1/15"))
    assert card(desk.entry(contract="145c 1/15", price="2.35"))["title"] == "$NVDA $145 calls · Jan 15"
    assert store.open_trades(UT_GUILD)[0].contract == "O:NVDA270115C00145000"
    assert "Check the contract" in desk.discord.of("POST")[-1]["json"]["content"]


def test_a_typed_price_does_not_wait_for_a_vendor_that_hangs(desk, vendor, monkeypatch):            # noqa: F811
    monkeypatch.setattr(ta, "CHECK_WAIT_S", 0.05)
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.6)
    vendor.wait = 1.5
    assert card(desk.entry(contract="145c 1/15", price="2.35"))["title"] == "$NVDA $145 calls · Jan 15"
    ta._warm.clear()
    assert "Exit @ $3.00" in card(desk.exit(price="3"))["description"]


def test_an_index_is_never_priced_as_a_stock(monkeypatch):
    from api.services import massive
    asked = []
    monkeypatch.setattr(massive, "_get_client", lambda: asked.append(1))
    assert ta.fetch_price("SPX") is None and not asked


@pytest.mark.parametrize("opts,says", [({"price": "2.5"}, None), ({"price": "3.2"}, "Check the price"),
                                       ({"price": "1.6"}, "Check the price"), ({}, None)])
def test_a_premium_far_from_the_market_is_questioned_privately(desk, vendor, opts, says):          # noqa: F811
    desk.entry(contract="145c 1/15", **opts)
    note = desk.discord.of("POST")[-1]["json"]
    assert note["flags"] == 64 and (says in note["content"] if says else "Check" not in note["content"])


def test_a_wide_market_is_said_privately(desk, vendor):                                            # noqa: F811
    vendor.rows = [row("O:NVDA270115C00145000", 2.5, 3.4)]
    assert card(desk.entry(contract="145c 1/15"))["description"].startswith("Entry @ $2.95")
    assert "$2.50 bid, $3.40 ask" in desk.discord.of("POST")[-1]["json"]["content"]


def test_the_words_do_not_wait_for_the_stocks_price(desk, vendor, monkeypatch):                    # noqa: F811
    """An index has no quote at all: its level comes from the candles, after the words are out."""
    monkeypatch.setattr(ta, "STOCK_WAIT_S", 0.05)
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.6)
    monkeypatch.setattr(ta, "fetch_price", lambda s: time.sleep(1.0))
    assert card(desk.entry(contract="145c 1/15"))["description"] == "Entry @ $2.35"
    edit, = desk.discord.of("PATCH", image=True)
    assert edit["json"]["embeds"][0]["description"] == "Entry @ $2.35\nNVDA at $140.00"
    assert store.open_trades(UT_GUILD)[0].under_entry == 140.0, "kept, for the exit's chart"


# ── getting out ──────────────────────────────────────────────────────────────

def test_the_result_is_the_options_and_the_picture_the_stocks(desk, vendor, monkeypatch):          # noqa: F811
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda spec, b: drawn.append(spec) or real(spec, b))
    desk.entry(contract="145c 1/15", stop="138")
    vendor.rows[2] = row("O:NVDA270115C00145000", 3.85, 3.95)
    desk.prices["NVDA"] = 143.5
    ta._warm.clear()
    c = card(desk.exit("nvda"))
    assert c["title"] == "Exit · $NVDA $145 calls · Jan 15" and c["color"] == ta.GREEN
    assert c["description"].startswith("Exit @ $3.90 · +66.0%\nEntry @ $2.35\nNVDA $140.00 → $143.50")
    assert [(m.label, m.price) for m in drawn[-1].marks] == [("NVDA", 140.0), ("NVDA", 143.5)]
    assert drawn[-1].number == "+66.0%" and drawn[-1].beside == ""


def test_an_expired_option_can_be_closed_at_nothing(desk, vendor, monkeypatch):                    # noqa: F811
    desk.entry(contract="145c 1/15")
    later = dt.datetime(2027, 1, 16, 12, tzinfo=opt.ET).timestamp()
    monkeypatch.setattr(ta.time, "time", lambda: later)
    vendor.rows = []
    ta._warm.clear()
    assert "expired" in desk.send(command("trades"))["data"]["embeds"][0]["description"]
    asked = desk.exit()
    assert is_private(asked) and "`0` if it expired worthless" in asked["data"]["content"]
    assert "Exit @ $0.00 · -100.0%" in card(desk.exit(price="0"))["description"]
    assert not store.open_trades(UT_GUILD)


def test_a_sale_typed_far_from_the_market_is_questioned(desk, vendor):                             # noqa: F811
    desk.entry(contract="145c 1/15")
    desk.exit(price="23.5")
    assert "you posted $23.50 and the contract is $2.30 bid, $2.40 ask" in desk.discord.of("POST")[-1]["json"]["content"]


def test_shares_still_cannot_be_sold_for_nothing(desk, vendor):                                    # noqa: F811
    desk.entry()
    assert is_private(desk.exit(price="0")) and store.open_trades(UT_GUILD)


def test_the_board_prices_options_as_options(desk, vendor, monkeypatch):                           # noqa: F811
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {"NVDA": 154.0})
    desk.entry(contract="145c 1/15", price="2.00")
    desk.entry(uid="2")
    text = desk.send(command("trades"))["data"]["embeds"][0]["description"]
    assert "[$NVDA $145 calls · Jan 15]" in text and "@ $2.00 → $2.35 · **+17.5%**" in text
    assert "@ $140.00 → $154.00 · **+10.0%**" in text


def test_the_exit_lists_own_line_finds_the_trade_when_it_comes_back_as_text(desk, vendor):         # noqa: F811
    desk.entry(contract="145c 1/15")
    desk.entry()
    typing = {**command("exit"), "type": 4}
    typing["data"]["options"] = [{"name": "trade", "type": 3, "value": "", "focused": True}]
    names = [c["name"] for c in desk.send(typing)["data"]["choices"]]
    assert names == ["Long NVDA @ 140.00 · 0m", "NVDA $145 calls · Jan 15 @ 2.35 · 0m"]
    assert card(desk.exit(names[1]))["title"] == "Exit · $NVDA $145 calls · Jan 15"


# ── the picker ───────────────────────────────────────────────────────────────

def test_a_strike_lists_its_expirations_with_live_prices(desk, vendor):                            # noqa: F811
    choices = pick(desk, "contract", "145c", ticker="NVDA")
    assert choices[0] == {"name": "145c Dec 31 · $0.22", "value": "O:NVDA261231C00145000"}
    assert [c["name"] for c in choices][-1] == "145c Jan 21 2028 · $30.50"
    assert [c["name"] for c in pick(desk, "contract", "145c 1/15", ticker="NVDA")] == ["145c Jan 15 · $2.35"]
    asked = len(vendor.calls)
    assert card(desk.entry(contract=choices[2]["value"]))["title"] == "$NVDA $145 calls · Jan 15"
    assert len(vendor.calls) == asked, "the pick must reuse what the picker already fetched"


def test_before_anything_is_typed_it_offers_the_strikes_around_the_stock(desk, vendor):            # noqa: F811
    vendor.rows = [row(f"O:NVDA270108{cp}{k * 1000:08d}") for cp in "CP" for k in (130, 135, 140, 145, 150)]
    names = [c["name"].split(" · ")[0] for c in pick(desk, "contract", "", ticker="NVDA")]
    assert len(names) == 4 and {"140c Jan 8", "140p Jan 8"} < set(names), "two strikes a side, the nearest first in line"
    assert not {"130c Jan 8", "150c Jan 8", "130p Jan 8", "150p Jan 8"} & set(names)
    assert not pick(desk, "contract", ""), "without a ticker there is nothing to offer"


def test_a_vendor_that_hangs_leaves_an_empty_picker(desk, vendor, monkeypatch):                    # noqa: F811
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.1)
    vendor.wait = 0.5
    assert pick(desk, "contract", "145c", ticker="NVDA") == []


# ── setups and Edit ──────────────────────────────────────────────────────────

def test_the_setup_list_is_the_model_books():
    from api.services import concept_vocabulary as cv
    if not cv.SETUP_CATALOG_PATH.exists():
        pytest.skip("app/src is not in this checkout")
    text = Path(cv.SETUP_CATALOG_PATH).read_text(encoding="utf-8")
    block = re.search(r"export const SETUP_CATALOG\s*=\s*\[(.*?)\n\]", text, re.DOTALL)[1]
    assert list(ta.SETUPS) == re.findall(r"^    name: '([^']+)'", block, re.MULTILINE)


@pytest.mark.parametrize("typed,label", [("kicker", "Kicker Candle"), ("launch pad", "Launchpad"), ("oops", "Oops Reversal"),
                                         ("u&r", "U&R (Undercut & Rally)"), ("BULL FLAG", "Bull Flag"), ("Inside Day", "Inside Day"),
                                         ("gap", "gap"), ("wedge", "wedge"), ("support", "support"), ("long", "long"), (" ", "")])
def test_a_setup_takes_the_librarys_spelling_only_when_it_is_certain(typed, label):
    assert ta.parse_setup(typed) == label


def test_a_setup_is_on_the_words_the_picture_and_the_exit(desk, vendor, monkeypatch):              # noqa: F811
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda spec, b: drawn.append(spec) or real(spec, b))
    assert "Setup: U&R (Undercut & Rally)" in card(desk.entry(setup="u&r"))["description"]
    desk.exit()
    assert [(s.facts[-1].label, s.facts[-1].value) for s in drawn] == [("Setup", "U&R")] * 2


def test_the_picker_offers_a_traders_own_setups_first(desk, vendor):                               # noqa: F811
    desk.entry(setup="Inside Day")
    assert [c["value"] for c in pick(desk, "setup", "")][:2] == ["Inside Day", ta.SETUPS[0]]
    assert [c["value"] for c in pick(desk, "setup", "flag")] == ["Bull Flag", "flag"]
    assert "Inside Day" not in [c["value"] for c in pick(desk, "setup", "", uid="2")]


def edit_form(desk, entry, uid="1"):                                                               # noqa: F811
    return desk.press(buttons(entry["data"])["Edit"], uid=uid)


def submit(desk, custom_id, uid="1", **values):                                                    # noqa: F811
    return desk.send({**base(uid), "type": 5, "data": {"custom_id": custom_id, "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": k, "value": v}]} for k, v in values.items()]}})


def test_edit_adds_what_was_left_out_and_draws_the_alert_again(desk, vendor, monkeypatch):         # noqa: F811
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321")
    entry = desk.entry(size="5%")
    form = edit_form(desk, entry)
    assert form["type"] == 9 and form["data"]["title"] == "Edit Long $NVDA"
    boxes = {r["components"][0]["custom_id"]: r["components"][0] for r in form["data"]["components"]}
    assert set(boxes) == {"setup", "size", "stop", "chart", "note"} and boxes["size"]["value"] == "5%"
    assert all(len(b["label"]) <= 45 for b in boxes.values())
    desk.discord.calls.clear()
    assert submit(desk, form["data"]["custom_id"], setup="kicker", size="5%", stop="133", note="") == {"type": 6}
    again, = desk.discord.calls
    assert again["method"] == "PATCH" and again["image"] and again["path"].endswith("/messages/@original")
    assert again["json"]["embeds"][0]["description"] == (
        "Entry @ $140.00\nPosition size 5%\nStop $133.00 (-5.0%)\nSetup: Kicker Candle")
    assert again["json"]["content"] == entry["data"]["content"], "the ping's words stay as they were"
    trade, = store.open_trades(UT_GUILD)
    assert (trade.setup, trade.stop, trade.entry) == ("Kicker Candle", 133.0, 140.0)


def test_edit_never_changes_a_price():
    with pytest.raises(TypeError):
        store.edit_entry("x", "1", setup="", size="", stop=None, note="", entry=1.0)


def test_edit_is_the_traders_own_and_only_while_the_trade_is_on(desk, vendor):                     # noqa: F811
    entry = desk.entry()
    assert is_private(edit_form(desk, entry, uid="2"))
    trade, = store.open_trades(UT_GUILD)
    with pytest.raises(store.TradeError):
        store.edit_entry(trade.id, "2", setup="x", size="", stop=None, note="")
    bad = submit(desk, f"ta|edit|{trade.id}|1", stop="150")
    assert is_private(bad) and "Nothing was changed" in bad["data"]["content"] and store.get(trade.id).stop is None
    desk.exit()
    assert is_private(edit_form(desk, entry))
    assert is_private(submit(desk, f"ta|edit|{trade.id}|1", setup="late"))
    assert store.get(trade.id).setup == ""


# ── the card's numbers, and the log ──────────────────────────────────────────

def trade(**kw):
    return store.Trade(**{**dict(id="a", guild_id="1", channel_id="2", user_id="1", user_name="T", avatar_url="", ticker="NVDA",
                                 instrument="NVDA", side="long", sign=1, entry=100.0, stop=None, size="", note="",
                                 opened_at=NOW), **kw})


@pytest.mark.parametrize("kw,facts", [
    ({}, [("Stop", "", "")]),
    ({"size": "5%"}, [("Stop", "", ""), ("Size", "5%", "of account")]),
    ({"stop": 96.0}, [("Stop", "$96.00", "4.0% away")]),
    ({"stop": 96.0, "size": "5%"}, [("Stop", "$96.00", "4.0% away"), ("Size", "5%", "of account"), ("Risk", "0.20%", "")]),
    ({"stop": 90.0, "size": "25%", "setup": "VCP"},
     [("Stop", "$90.00", "10.0% away"), ("Size", "25%", "of account"), ("Risk", "2.5%", ""), ("Setup", "VCP", "")]),
    ({"stop": 96.0, "size": "<0.1%"}, [("Stop", "$96.00", "4.0% away"), ("Size", "<0.1%", "of account"), ("Risk", "<0.01%", "")]),
    ({"stop": 96.0, "size": "<5%"}, [("Stop", "$96.00", "4.0% away"), ("Size", "<5%", "of account"), ("Risk", "<0.20%", "")]),
    ({"stop": 96.0, "size": "half size"}, [("Stop", "$96.00", "4.0% away"), ("Size", "half", "")]),
    ({"stop": 104.0, "size": "5%", "side": "short", "sign": -1},
     [("Stop", "$104.00", "4.0% away"), ("Size", "5%", "of account"), ("Risk", "0.20%", "")]),
    ({"contract": "O:NVDA270115C00145000", "size": "1%", "stop": 138.0},
     [("Stop", "$138.00", "stock price"), ("Size", "1%", "of account")]),
])
def test_the_facts_on_an_entrys_card(kw, facts):
    """What the trader gave and what follows from it. Only a missing stop is worth saying."""
    assert [(f.label, f.value, f.hint) for f in ta.entry_facts(trade(**kw))] == facts


@pytest.mark.parametrize("kw,tone,words", [
    ({}, chart.UP, "Long"),
    ({"side": "short", "sign": -1}, chart.DOWN, "Short"),
    ({"contract": "O:NVDA270115C00145000"}, chart.INK, "$145 call"),
    ({"contract": "O:NVDA270115P00145000", "side": "short", "sign": -1}, chart.INK, "$145 put"),
])
def test_an_option_is_named_in_black_and_its_name_says_which_way(kw, tone, words):
    spec = ta.entry_chart(trade(under_entry=140.0, **kw))
    assert spec.tone == tone and spec.headline.startswith(words)


def test_two_processes_can_upgrade_the_log_at_once(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript(store._SCHEMA)

    class Late(tuple):                          # between our look and our change, the other process makes it
        def __iter__(self):
            for table, column, kind in tuple.__iter__(self):
                yield table, Taken(column), kind

    class Taken(str):
        def __format__(self, spec):
            if str(self) not in {r[1] for r in old.execute("PRAGMA table_info(trade_alerts)")}:
                old.execute(f"ALTER TABLE trade_alerts ADD COLUMN {str(self)} REAL")
                old.commit()
            return str(self)
    monkeypatch.setattr(store, "_ADDED", Late(x for x in store._ADDED if x[0] == "trade_alerts"))
    monkeypatch.setenv("TRADE_ALERTS_DB_PATH", str(path))
    store.reset_for_tests()
    assert store.open_trades("1") == []
    old.close()
    store.reset_for_tests()


def test_a_log_from_the_first_release_gains_the_new_columns_and_keeps_its_trades(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript(store._SCHEMA)
    old.execute("INSERT INTO trade_alerts (id, guild_id, channel_id, user_id, user_name, avatar_url, ticker, instrument, side, "
                "sign, entry, size, note, opened_at) VALUES ('a','1','2','3','T','','NVDA','NVDA','long',1,100,'','',1)")
    old.execute("INSERT INTO trade_alert_exits (id, trade_id, price, fraction, note, at) VALUES ('b','a',110,'1/2','',2)")
    old.commit()
    old.close()
    monkeypatch.setenv("TRADE_ALERTS_DB_PATH", str(path))
    for _ in range(2):                          # the second start finds the columns already there
        store.reset_for_tests()
        t, = store.open_trades("1")
        assert (t.contract, t.setup, t.under_entry, t.fills[0].under) == ("", "", None, None)
        assert t.realized_pct() == pytest.approx(10)
    newer = sqlite3.connect(path)
    newer.execute("ALTER TABLE trade_alerts ADD COLUMN from_the_future TEXT")
    newer.commit()
    newer.close()
    assert store.open_trades("1"), "a log a newer version has added to can still be read"
    store.reset_for_tests()
