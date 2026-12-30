"""The bot's own messages to a trader: a stop was reached, and what is still on after the close.

What these hold down: told once, and only when it happened after the stop was set; private; nothing
is ever posted for a trader until they press a button; and a press in a private message can do
nothing but act on that trader's own trade.
"""
from __future__ import annotations

import datetime as dt
import pathlib
from types import SimpleNamespace

import pytest

from api.services import massive
from api.services import trade_alert_options as opt
from api.services import trade_alert_store as store
from api.services import trade_alert_watch as watch
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_options import card, row, vendor  # noqa: F401
from tests.test_trade_alerts import base, buttons, command, desk, is_private  # noqa: F401


def at(hour, minute=0, day=29, second=0):
    return dt.datetime(2026, 12, day, hour, minute, second, tzinfo=opt.ET).timestamp()


NOW = at(12)


def snap(price=None, low=None, high=None, began=NOW - 20, day_low=None, day_high=None, bid=None, ask=None, quoted=NOW):
    c = price
    return {"lastQuote": {"p": bid, "P": ask, "t": quoted * 1e9},
            "min": {"t": began * 1000, "c": c, "l": low or c, "h": high or c, "o": c},
            "day": {"l": day_low or 0, "h": day_high or 0},
            "lastTrade": {"p": 1.0, "t": NOW * 1e9}}            # a print no candle agrees with


@pytest.fixture()
def live(desk, monkeypatch):                                                                       # noqa: F811
    """A bot that may write, a clock at noon ET, and the vendor's snapshots in `snaps`."""
    monkeypatch.setenv("DISCORD_BOT_TOKEN", "bot-token")
    monkeypatch.delenv("TRADE_ALERT_WATCH", raising=False)
    desk.now, desk.snaps, desk.asked = NOW, {}, []
    monkeypatch.setattr(ta.time, "time", lambda: desk.now)
    monkeypatch.setattr(massive, "_get_client", lambda: SimpleNamespace(
        get_batch_quotes=lambda syms: desk.asked.append(list(syms)) or SimpleNamespace(
            value={s: desk.snaps[s] for s in syms if s in desk.snaps})))
    watch._retry.clear()

    def look(now=None, **kw):
        desk.now = now or desk.now + 10
        if kw:
            desk.snaps["NVDA"] = snap(**{"began": desk.now - 5, **kw})
        seen = len(desk.discord.calls)
        watch.tick(desk.now)
        return desk.discord.calls[seen:]
    desk.look = look
    return desk


def messages(calls):
    return [c for c in calls if c["path"].endswith("/messages")]


def in_dm(uid="1", **over):
    """What Discord sends for a press in the bot's direct messages: no server, no roles."""
    return {"application_id": "123", "token": "tok", "channel_id": "777", "context": 1,
            "authorizing_integration_owners": {"0": UT_GUILD},
            "user": {"id": uid, "username": f"user{uid}", "global_name": f"Trader {uid}"}, **over}


def dm_press(desk, sent, label, uid="1", **over):                                                  # noqa: F811
    return desk.send(in_dm(uid, type=3, data={"custom_id": buttons(sent)[label]["custom_id"]},
                           message={"id": "900", "components": sent["components"]}, **over))


# ── is it reached ────────────────────────────────────────────────────────────

OPEN, CLOSE = at(9, 30), at(16)


@pytest.mark.parametrize("kw,hit", [
    (dict(price=98), False), (dict(price=95), True), (dict(price=94.5), True),
    (dict(price=97, low=94.9), True),                                       # touched and bounced
    (dict(price=97, low=94.9, began=NOW - 60 * 60), False),                 # that minute began before the stop was set
    (dict(price=94.5, began=NOW - 31 * 60), False),                         # and so was its last price
    (dict(price=94.5, began=at(8)), False),                                 # a price from before the open
    (dict(price=94.5, began=at(16, 1)), False)])                            # and one from after the close
def test_a_long_stop(kw, hit):
    t = SimpleNamespace(contract="", sign=1, stop=95.0, stop_at=NOW - 30 * 60, opened_at=NOW - 30 * 60, stop_clear_at=None)
    price, _ = watch.look(t, snap(**kw), OPEN, CLOSE)
    assert (price is not None) is hit


@pytest.mark.parametrize("contract,sign,price,hit", [
    ("", 1, 99, True), ("", 1, 101, False), ("", -1, 101, True), ("", -1, 99, False),
    ("O:NVDA270115C00145000", 1, 99, True), ("O:NVDA270115C00145000", 1, 101, False),
    ("O:NVDA270115P00140000", 1, 101, True), ("O:NVDA270115P00140000", 1, 99, False)])
def test_which_way_a_stop_is_reached(contract, sign, price, hit):
    t = SimpleNamespace(contract=contract, sign=sign, stop=100.0, stop_at=0, opened_at=0, stop_clear_at=None)
    assert (watch.look(t, snap(price=price), OPEN, CLOSE)[0] is not None) is hit


def test_a_low_from_just_before_the_stop_is_not_a_hit():
    """The vendor's minute and day run behind: a stop at the low of the day must not be told of that low."""
    t = SimpleNamespace(contract="", sign=1, stop=95.0, stop_at=NOW, opened_at=NOW, stop_clear_at=None)
    late = snap(price=95.4, day_low=95.2, began=NOW - 70)
    assert watch.look(t, late, OPEN, CLOSE) == (None, False), "the day's low has not caught up with the stop yet"
    assert watch.look(t, snap(price=95, day_low=95, began=NOW - 10), OPEN, CLOSE) == (None, False)
    assert watch.look(t, snap(price=95, day_low=95, began=NOW), OPEN, CLOSE)[0] == 95


def test_the_days_range_counts_only_once_it_was_seen_clear():
    t = SimpleNamespace(contract="", sign=1, stop=95.0, stop_at=NOW - 600, opened_at=NOW - 600, stop_clear_at=None)
    before = snap(price=98, day_low=94)                 # this morning's low, from before the trade
    assert watch.look(t, before, OPEN, CLOSE) == (None, False)
    assert watch.look(t, snap(price=98, day_low=96), OPEN, CLOSE) == (None, True)
    t.stop_clear_at = NOW - 60
    assert watch.look(t, before, OPEN, CLOSE)[0] == 98, "it went through and came back between two looks"
    t.stop_clear_at = NOW - 86400
    assert watch.look(t, before, OPEN, CLOSE)[0] is None, "yesterday's look says nothing about today's range"


@pytest.mark.parametrize("sign,kw,hit", [
    (1, dict(bid=94.9, ask=94.95), True), (1, dict(bid=94.95, ask=95.0), True),
    (1, dict(bid=94.95, ask=95.05), False),                                 # somebody still asks more than the stop
    (-1, dict(bid=95.0, ask=95.05), True), (-1, dict(bid=94.95, ask=95.05), False),
    (1, dict(bid=90, ask=94.9), False),                                     # too far apart to be a price
    (1, dict(bid=94.95, ask=94.9), False), (1, dict(bid=0, ask=94.9), False), (1, dict(bid=94.9, ask=None), False),
    (1, dict(bid=94.9, ask=94.95, quoted=at(9, 29)), False),                # from before the open
    (1, dict(bid=94.9, ask=94.95, quoted=at(16)), False),                   # from after the close
    (1, dict(bid=94.9, ask=94.95, quoted=NOW - 31 * 60), False)])           # from before the stop was set
def test_the_bid_and_ask_tell_it_before_the_candle_does(sign, kw, hit):
    t = SimpleNamespace(contract="", sign=sign, stop=95.0, stop_at=NOW - 30 * 60, opened_at=NOW - 40 * 60, stop_clear_at=None)
    price, _ = watch.look(t, snap(price=96 if sign > 0 else 94, **kw), OPEN, CLOSE)
    assert price == (round((kw["bid"] + kw["ask"]) / 2, 4) if hit else None)


def test_no_price_is_not_a_hit():
    t = SimpleNamespace(contract="", sign=1, stop=95.0, stop_at=0, opened_at=0, stop_clear_at=OPEN)
    for nothing in ({}, {"min": {}, "day": {}}, snap(price=0), {"min": None, "day": None}):
        assert watch.look(t, nothing, OPEN, CLOSE)[0] is None


# ── telling the trader ───────────────────────────────────────────────────────

def test_a_reached_stop_is_told_once_and_privately(live):
    live.entry(stop="95", size="5%")
    assert not live.look(price=97)
    opened, sent = live.look(price=94.5)
    assert opened["path"].endswith("/users/@me/channels") and opened["json"] == {"recipient_id": "1"}
    assert sent["path"].endswith("/channels/777/messages") and sent["auth"] == "Bot bot-token"
    embed = sent["json"]["embeds"][0]
    assert embed["title"] == "NVDA reached your $95.00 stop"
    assert "NVDA is at $94.50, -5.5% · -1.1R on the trade." in embed["description"]
    assert list(buttons(sent["json"])) == ["Exit now", "Exit at my price", "Move my stop", "Still in"]
    assert store.open_trades(UT_GUILD)[0].closed_at is None, "nobody is taken out of a trade by a price"
    assert not live.look(price=94.0) and not live.look(price=90.0)
    store.reset_for_tests()                                 # a restart
    assert not live.look(price=90.0)


def test_two_watchers_tell_a_trader_once(live):
    live.entry(stop="95")
    t, = store.watched()
    assert [store.claim_stop_hit(t, 94.0, NOW), store.claim_stop_hit(t, 94.0, NOW)] == [True, False]
    store.release_stop_hit(t, NOW)
    store.move_stop(t.id, "1", 90.0, NOW)
    assert not store.claim_stop_hit(t, 94.0, NOW), "the stop moved since this look began"


def test_a_moved_stop_is_watched_afresh(live):
    live.entry(stop="95")
    assert live.look(price=94.5)
    store.move_stop(store.open_trades(UT_GUILD)[0].id, "1", 90.0, live.now)
    assert not live.look(price=91) and live.look(price=89.9)


def test_nothing_is_asked_when_there_is_nothing_to_watch(live):
    live.entry()                                            # no stop
    live.look(price=1)
    assert not live.asked
    live.entry("ANTD", stop="3")
    for closed in (at(9, 29), at(16, 2), at(12, day=26), at(12, day=25)):
        live.look(closed, price=1)
    assert not live.asked
    live.look(at(9, 30, second=5, day=30))
    assert live.asked == [["ANTD"]], "one call, for the stocks that have a stop"


def test_the_last_minute_of_the_day_counts(live):
    live.entry(stop="95")
    live.now = at(15, 59, second=30)
    assert live.look(at(16, second=30), price=94, began=at(15, 59))


def test_the_entry_says_what_is_watched(live, monkeypatch):
    live.entry(stop="95")
    assert "I will message you if NVDA reaches $95.00 while the market is open." in live.discord.of("POST")[-1]["json"]["content"]
    monkeypatch.setenv("TRADE_ALERT_WATCH", "off")
    live.entry("ANTD", stop="3")
    assert "I will message" not in live.discord.of("POST")[-1]["json"]["content"]


def test_a_trader_without_direct_messages_is_told_in_the_channel(live):
    live.entry(stop="95")
    live.discord.script = {"POST": [200, 403]}
    note = live.look(price=94.5)[-1]
    assert note["path"].endswith("/channels/555/messages")
    assert note["json"]["content"] == "<@1> check your $NVDA stop." and "embeds" not in note["json"]
    assert note["json"]["allowed_mentions"] == {"parse": [], "users": ["1"]}
    said = live.send({**base(), "type": 3, "data": {"custom_id": buttons(note["json"])["Still in"]["custom_id"]},
                      "message": {"id": "901", "components": note["json"]["components"]}})
    assert is_private(said) and "still in" in said["data"]["content"]
    assert live.discord.of("DELETE")[-1]["path"].endswith("/channels/555/messages/901")


def test_a_message_discord_did_not_take_is_sent_again(live):
    live.entry(stop="95")
    live.discord.script = {"POST": [500]}
    assert len(live.look(price=94.5)) == 1, "a fault at Discord is not a refusal: nothing goes to the channel"
    assert not live.look(price=94.5), "not every ten seconds"
    assert messages(live.look(live.now + watch.RETRY_S + 1, price=94.5))


@pytest.mark.parametrize("off", [("TRADE_ALERT_WATCH", "off"), ("DISCORD_BOT_TOKEN", "")])
def test_it_can_be_silenced(live, monkeypatch, off):
    live.entry(stop="95")
    monkeypatch.setenv(*off)
    assert not live.look(price=90) and not live.asked and not live.look(at(16, 6))


def test_a_vendor_fault_does_not_end_the_watch(live, monkeypatch):
    live.entry(stop="95")
    with monkeypatch.context() as m:
        m.setattr(massive, "_get_client", lambda: 1 / 0)
        assert watch.tick(live.now) == watch.TICK_S
    assert live.look(price=94)


def test_an_option_is_watched_on_its_stock(live, vendor):                                          # noqa: F811
    live.v.rows = [row("O:NVDA270115C00145000")]
    card(live.entry(contract="145c 1/15", stop="135"))
    live.now = NOW
    note = messages(live.look(NOW + 60, price=134.9))[-1]["json"]
    assert note["embeds"][0]["title"] == "NVDA reached your $135.00 stop"
    assert "NVDA is at $134.90.\n" in note["embeds"][0]["description"], "no result: that price is the stock's, not the option's"


def test_an_index_is_watched_on_its_candles(live, vendor, monkeypatch):                            # noqa: F811
    from api.routers import discord_interactions as router
    live.prices["SPX"] = 7400.0
    live.v.rows = [row("O:SPXW270115C07400000", 95, 97)]
    card(live.entry("SPX", contract="7400c 1/15", stop="7350"))
    monkeypatch.setattr(router, "fetch_bars", lambda s, tf, n: [{"t": NOW, "o": 7360, "h": 7361, "l": 7349, "c": 7349.5}])
    assert messages(live.look(NOW + 60)) and not live.asked


@pytest.mark.parametrize("began,close,low,hit", [
    (NOW - 120, 7349.5, 7349, True),                        # drawn since before the entry, and there now
    (NOW - 120, 7360, 7349, False),                         # its low can be from before the entry
    (NOW - 400, 7349.5, 7349, False)])                      # over before the entry, and nothing since
def test_an_index_candle_from_before_the_entry(live, vendor, monkeypatch, began, close, low, hit):  # noqa: F811
    from api.routers import discord_interactions as router
    live.prices["SPX"] = 7400.0
    live.v.rows = [row("O:SPXW270115C07400000", 95, 97)]
    card(live.entry("SPX", contract="7400c 1/15", stop="7350"))
    monkeypatch.setattr(router, "fetch_bars", lambda s, tf, n: [{"t": began, "o": 7360, "h": 7361, "l": low, "c": close}])
    assert bool(messages(live.look(NOW + 60))) is hit


# ── answering it ─────────────────────────────────────────────────────────────

@pytest.fixture()
def hit(live):
    live.entry(stop="95", size="5%")
    live.prices["NVDA"] = 94.0
    ta._warm.clear()
    live.note = messages(live.look(price=94.5))[-1]["json"]
    live.discord.calls.clear()
    return live


def test_exit_now_posts_the_exit_in_the_trades_channel(hit):
    said = dm_press(hit, hit.note, "Exit now")
    assert said["type"] == 7 and said["data"]["embeds"] == [], "the note becomes the answer"
    assert said["data"]["content"] == "Exit · Long $NVDA @ $94.00, -6.0%. Posting it in <#555>."
    posted, = messages(hit.discord.of("POST"))
    assert posted["path"].endswith("/channels/555/messages") and posted["auth"] == "Bot bot-token"
    embed = posted["json"]["embeds"][0]
    assert embed["title"] == "Exit · Long $NVDA" and embed["author"]["name"] == "TSDR TRADING"
    drawn = hit.discord.of("PATCH", image=True)[-1]
    assert drawn["path"].endswith("/channels/555/messages/777") and drawn["json"]["allowed_mentions"] == {"parse": []}
    assert not store.open_trades(UT_GUILD)
    back = hit.send(in_dm(type=3, data={"custom_id": buttons(said["data"])["Undo"]["custom_id"]}))
    assert "position is on again" in back["data"]["content"] and store.open_trades(UT_GUILD)
    assert hit.discord.of("DELETE")[-1]["path"].endswith("/channels/555/messages/777")


def test_exit_at_my_price_opens_the_form(hit):
    form = dm_press(hit, hit.note, "Exit at my price")
    assert form["type"] == 9 and form["data"]["title"] == "Exit Long $NVDA"
    said = hit.send(in_dm(type=5, message={"id": "900", "components": hit.note["components"]}, data={
        "custom_id": form["data"]["custom_id"],
        "components": [{"type": 1, "components": [{"type": 4, "custom_id": "price", "value": "94.75"}]}]}))
    assert said["type"] == 7 and "@ $94.75" in said["data"]["content"]
    assert store.get(store._connect().execute("SELECT id FROM trade_alerts").fetchone()["id"]).fills[0].price == 94.75


def test_move_my_stop(hit):
    form = dm_press(hit, hit.note, "Move my stop")
    assert [r["components"][0]["custom_id"] for r in form["data"]["components"]] == ["stop"]

    def move(to):
        return hit.send(in_dm(type=5, message={"id": "900", "components": hit.note["components"]}, data={
            "custom_id": form["data"]["custom_id"],
            "components": [{"type": 1, "components": [{"type": 4, "custom_id": "stop", "value": to}]}]}))
    refused = move("94.5")
    assert is_private(refused) and "already past a stop at $94.50" in refused["data"]["content"]
    said = move("92")
    assert said["type"] == 7 and "stop is now $92.00" in said["data"]["content"]
    held, = store.open_trades(UT_GUILD)
    assert held.stop == 92 and held.stop_hit_at is None and hit.discord.of("PATCH", image=True)


def test_still_in_keeps_the_trade_and_stays_quiet(hit):
    said = dm_press(hit, hit.note, "Still in")
    assert said["type"] == 7 and not said["data"]["components"]
    assert store.open_trades(UT_GUILD) and not hit.look(price=90)
    board = hit.send(command("trades"))["data"]["embeds"][0]["description"]
    assert "stop reached" in board


def test_the_exit_is_logged_even_when_the_channel_refuses_it(hit):
    hit.discord.script = {"POST": [403]}
    dm_press(hit, hit.note, "Exit now")
    told = hit.discord.of("POST")[-1]
    assert told["path"].endswith("/webhooks/123/tok") and "would not let me post it" in told["json"]["content"]
    assert not store.open_trades(UT_GUILD)


# ── what a direct message cannot do ──────────────────────────────────────────

def test_only_our_buttons_and_only_your_own_trade(hit):
    held, = store.open_trades(UT_GUILD)
    assert is_private(dm_press(hit, hit.note, "Exit now", uid="2"))
    forged = hit.send(in_dm("2", type=3, data={"custom_id": f"ta|exitnow|{held.id}|2"}))
    assert store.get(held.id).closed_at is None and "Only TSDR TRADING" in forged["data"]["content"]
    for refused in (
            in_dm(type=2, data={"name": "entry", "options": [{"name": "ticker", "type": 3, "value": "NVDA"}]}),
            in_dm(type=2, data={"name": "trades"}),
            in_dm(type=3, data={"custom_id": "chart|whatever"}),
            in_dm(type=3, context=2, data={"custom_id": f"ta|exitnow|{held.id}|1"}),
            in_dm(type=3, guild_id="999", context=0, data={"custom_id": f"ta|exitnow|{held.id}|1"})):
        hit.discord.calls.clear()
        hit.send(refused)
        assert store.get(held.id).closed_at is None and not messages(hit.discord.calls), refused
    assert len(store.open_trades(UT_GUILD)) == 1


# ── after the close ──────────────────────────────────────────────────────────

def test_after_the_close_each_trader_hears_about_their_own(live, monkeypatch):
    live.entry(stop="90")
    live.entry("ANT", uid="2", side="short", via="ANTD")
    live.entry("ANTD", uid="3")
    live.exit("ANTD", uid="3")
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {"NVDA": 110.0})
    assert not live.look(at(16, 4)) and not live.look(at(15))
    calls = live.look(at(16, 6))
    assert [c["json"]["recipient_id"] for c in calls if "recipient_id" in c["json"]] == ["2", "1"]
    mine = messages(calls)[1]["json"]
    assert mine["embeds"][0]["title"] == "You have 1 open trade"
    assert mine["embeds"][0]["description"].startswith("[Long $NVDA](https://discord.com/channels/")
    assert "→ $110.00 · **+10.0% · +1.0R**" in mine["embeds"][0]["description"]
    assert not live.look(at(16, 7)), "once a day"
    assert messages(live.look(at(16, 6, day=30))), "and again the next day"


@pytest.mark.parametrize("when,sent", [(at(13, 6, day=24), True), (at(13, 6), False), (at(16, 6, day=25), False),
                                       (at(16, 6, day=27), False), (at(19, 59), True), (at(20, 1), False)])
def test_when_the_note_goes_out(live, when, sent):
    live.now = at(10, day=24)
    live.entry()
    assert bool(live.look(when)) is sent


def test_expired_options_come_first_and_the_list_posts_an_exit(live, vendor):                      # noqa: F811
    live.v.rows = [row("O:NVDA261231C00145000", 0.20, 0.24)]
    card(live.entry(contract="145c 12/31"))
    card(live.entry("ANTD"))
    live.now = at(15, day=31)
    note = messages(live.look(at(16, 6, day=31)))[-1]["json"]
    text = note["embeds"][0]["description"]
    assert text.startswith("**Expired. Post what you got, or 0 if it expired worthless**\n[$NVDA $145 calls")
    assert "\n\n**Still on**\n[Long $ANTD]" in text
    menu = note["components"][0]["components"][0]
    assert menu["type"] == 3 and len(menu["options"]) == 2
    live.now = at(17, day=31)
    form = live.send(in_dm(type=3, data={"custom_id": menu["custom_id"], "values": [menu["options"][0]["value"]]}))
    assert form["type"] == 9 and "$145 calls" in form["data"]["title"]
    said = live.send(in_dm(type=5, data={"custom_id": form["data"]["custom_id"], "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": "price", "value": "0"}]}]}))
    assert is_private(said) and "-100.0%" in said["data"]["content"]
    assert [t.instrument for t in store.open_trades(UT_GUILD)] == ["ANTD"]
    again = live.send(in_dm(type=3, data={"custom_id": menu["custom_id"], "values": [menu["options"][0]["value"]]}))
    assert is_private(again) and "already closed" in again["data"]["content"]


def test_a_long_list_fits_discord(live):
    for i in range(60):
        store.add(store.Trade(store.new_id(), UT_GUILD, "555", "1", "T", "", "NVDA", "NVDA", "long", 1, 100.0 + i, None,
                              "", "", NOW - 60, message_id="1546563720702853280"))
    note = messages(live.look(at(16, 6)))[-1]["json"]
    assert note["embeds"][0]["title"] == "You have 60 open trades" and len(note["embeds"][0]["description"]) <= 4096
    assert "more. /trades has them all." in note["embeds"][0]["description"]
    options = note["components"][0]["components"][0]["options"]
    assert len(options) == 25 and all(0 < len(o["label"]) <= 100 for o in options)


def test_the_note_is_tried_again_after_a_fault_and_dropped_after_a_refusal(live):
    live.entry()
    live.discord.script = {"POST": [503]}
    assert len(live.look(at(16, 6))) == 1 and not live.look(at(16, 7))
    live.discord.script = {"POST": [200, 403]}
    calls = live.look(at(16, 12))
    assert len(calls) == 2 and not any("/channels/555/" in c["path"] for c in calls), "their trades stay private"
    assert not live.look(at(16, 30))


# ── where it runs ────────────────────────────────────────────────────────────

def test_the_clock():
    assert watch.session(at(12, day=25)) is None and watch.session(at(12, day=27)) is None
    assert watch.session(at(12, day=24)) == (at(9, 30, day=24), at(13, day=24))
    assert watch.session(NOW) == (at(9, 30), at(16))


def test_the_look_is_quick_in_the_session_and_idle_outside_it(live):
    assert watch.tick(NOW) == watch.TICK_S and watch.tick(at(3)) == watch.IDLE_S and watch.tick(at(17)) == watch.IDLE_S
    assert watch.tick(at(9, 29, second=45)) == 15, "the first look is at the open, not up to a minute later"


def test_it_runs_in_the_jobs_process_or_on_the_leader_never_both():
    from api.services import jobs_split
    assert jobs_split.starter(watch.JOB_NAME) is watch.start_in_jobs and watch.JOB_NAME in jobs_split.MOVED_BY_DEFAULT
    main = (pathlib.Path(watch.__file__).parents[1] / "main.py").read_text(encoding="utf-8")
    assert "if _js_ta.leader_runs(_trade_alert_watch.JOB_NAME):" in main
    assert "_js.on_handback(_js_taw.JOB_NAME, _js_taw.start_loop)" in main


def test_one_clock_per_process(monkeypatch):
    started = []
    monkeypatch.setattr(watch, "_started", False)
    monkeypatch.setattr(watch.threading, "Thread", lambda **kw: SimpleNamespace(start=lambda: started.append(kw["name"])))
    assert [watch.start_loop(), watch.start_loop()] == [True, False] and started == ["trade-alert-watch"]
