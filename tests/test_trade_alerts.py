"""Discord trade alerts: /entry, /exit, /trades (owner request 2026-12-29).

What these hold down, in the order it matters to a trader:
the words go out without waiting for the picture; the numbers are right (shorts, inverse
funds, partial exits); only the trader who posted a trade can touch it; nothing a trader
types can ping the server.

Driven through the signed route wherever the answer is decided there. Discord itself is
faked under httpx, so the real request code runs.
"""
from __future__ import annotations

import asyncio
import dataclasses
import json
import threading
import time
from fractions import Fraction

import httpx
import pytest

from api.services import discord_interactions as di
from api.services import trade_alert_chart as chart
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD, _app_client, _keypair, _post

CONTRIBUTOR, VIP = "1112808703389872188", "1001324657804325046"
DEV_GUILD = "1524909611054792786"
MIN5 = 300
#: A Tuesday, 12:00 ET: a regular session, so every fixture bar is a real one.
NOON = 1798563600


def bars(n=80, last=100.0, end=NOON, step=MIN5):
    return [{"t": end - (n - 1 - i) * step, "o": last - 1, "h": last + 1, "l": last - 2, "c": last, "v": 1000}
            for i in range(n)]


class FakeDiscord:
    """Records every request. `script` maps "METHOD" to statuses to answer first, in order."""

    def __init__(self):
        self.calls, self.script = [], {}

    def __call__(self, _transport, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "discord.com", f"unexpected request to {request.url.host}"
        request.read()
        body, image = {}, False
        if request.headers.get("content-type", "").startswith("multipart/"):
            raw = request.content
            image = b"\x89PNG" in raw
            body = json.loads(raw.split(b'name="payload_json"\r\n\r\n', 1)[1].split(b"\r\n--", 1)[0])
        elif request.content:
            body = json.loads(request.content)
        status = self.script[request.method].pop(0) if self.script.get(request.method) else 200
        self.calls.append({"method": request.method, "path": request.url.path, "json": body, "image": image,
                           "status": status, "auth": request.headers.get("authorization")})
        return httpx.Response(status, json={"id": "777"} if status < 400 else {"code": 10008}, request=request)

    def of(self, method, image=None):
        return [c for c in self.calls if c["method"] == method and (image is None or c["image"] == image)]


@pytest.fixture()
def desk(tmp_path, monkeypatch):
    """The signed route with a private log, a fake Discord and a scripted market."""
    for var in ("TRADE_ALERT_ROLE_IDS", "TRADE_ALERT_VIEW_ROLE_IDS", "TRADE_ALERT_CHANNEL_IDS", "TRADE_ALERT_PINGS",
                "DISCORD_RENDER_V2_ENABLED"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("TRADE_ALERTS_DB_PATH", str(tmp_path / "trade_alerts.db"))
    store.reset_for_tests()
    ta._warm.clear()
    sk, pub = _keypair()
    monkeypatch.setenv("DISCORD_CHART_PUBLIC_KEY", pub)
    monkeypatch.setattr(ta, "EDIT_RETRY_S", (0, 0, 0))
    discord = FakeDiscord()
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", lambda self, req: discord(self, req))
    client, router = _app_client()

    class Desk:
        prices, bar_calls, quote_calls = {"NVDA": 100.0, "ANTD": 3.74}, [], []

        def send(self, payload):
            return _post(client, sk, payload).json()

        def entry(self, ticker="NVDA", uid="1", **opts):
            return self.send(command("entry", uid=uid, ticker=ticker, **opts))

        def exit(self, trade="NVDA", uid="1", **opts):
            return self.send(command("exit", uid=uid, trade=trade, **opts))

        def press(self, button, uid="1"):
            return self.send({**base(uid), "type": 3, "data": {"custom_id": button["custom_id"]}})

    d = Desk()
    d.discord = discord

    def fetch_bars(symbol, tf, n):
        d.bar_calls.append((symbol, tf))
        return bars(last=d.prices[symbol]) if d.prices.get(symbol) else None

    def fetch_price(symbol):
        d.quote_calls.append(symbol)
        return d.prices.get(symbol)
    d.fetch_bars = fetch_bars
    monkeypatch.setattr(router, "fetch_bars", lambda *a: d.fetch_bars(*a))
    monkeypatch.setattr(ta, "fetch_price", lambda s: fetch_price(s))
    d.days = {}                         # symbol -> (low, high) of today's session
    monkeypatch.setattr(ta, "fetch_day", lambda s: d.days.get(s))
    d.faces = []
    monkeypatch.setattr(ta, "fetch_face", lambda url: d.faces.append(url) or face_png())
    monkeypatch.setattr(ta, "fetch_logo", lambda symbol: logo_png())
    yield d
    store.reset_for_tests()


def face_png(color=(90, 120, 250), size=128):
    import io
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (size, size), color).save(out, "PNG")
    return out.getvalue()


def logo_png(color=(200, 60, 160, 255), size=128):
    import io
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGBA", (size, size), color).save(out, "PNG")
    return out.getvalue()


def base(uid="1", roles=(CONTRIBUTOR,), guild=UT_GUILD, channel="555"):
    return {"application_id": "123", "token": "tok", "guild_id": guild, "channel_id": channel,
            "member": {"user": {"id": uid, "username": f"user{uid}", "global_name": f"Trader {uid}"},
                       "nick": "TSDR TRADING" if uid == "1" else None, "roles": list(roles), "permissions": "0"}}


def command(name, uid="1", roles=(CONTRIBUTOR,), guild=UT_GUILD, channel="555", **opts):
    return {**base(uid, roles, guild, channel), "type": 2,
            "data": {"name": name, "options": [{"name": k, "type": 3, "value": v} for k, v in opts.items()]}}


def buttons(message):
    return {b["label"]: b for row in message["components"] for b in row["components"] if b["type"] == 2}


def undo_button(desk):
    return buttons([c for c in desk.discord.of("POST") if c["json"].get("components")][-1]["json"])["Undo"]


def is_private(reply):
    return reply["type"] == 4 and reply["data"].get("flags") == 64


# ── an entry ─────────────────────────────────────────────────────────────────

def test_an_entry_answers_with_the_alert_itself_then_adds_the_chart(desk):
    reply = desk.entry("nvda")
    assert reply["type"] == 4 and "flags" not in reply["data"], "the first answer must be the public alert"
    card = reply["data"]["embeds"][0]
    assert card["title"] == "Long $NVDA" and card["description"] == "Entry @ $100.00"
    assert card["author"]["name"] == "TSDR TRADING", "the alert must say who posted it"
    assert set(buttons(reply["data"])) == {"Trim", "Exit", "Add", "Edit", "Update"}
    edit, = desk.discord.of("PATCH")
    assert edit["image"] and edit["path"].endswith("/webhooks/123/tok/messages/@original")
    assert edit["json"]["embeds"][0] == {**card, "image": {"url": "attachment://NVDA_entry.png"}}
    assert "components" not in edit["json"], "an edit that names components would replace the buttons"
    assert store.open_trades(UT_GUILD, "1")[0].message_id == "777"


def test_the_reference_alert_a_short_through_an_inverse_fund(desk):
    card = desk.entry("ANT", side="short", via="ANTD", price="$3.74", size="<0.1")["data"]["embeds"][0]
    assert card["title"] == "Short $ANT via $ANTD"
    assert card["description"] == "Entry @ $3.74\nPosition size <0.1%"
    assert card["color"] == ta.RED
    trade, = store.open_trades(UT_GUILD)
    assert trade.sign == 1 and trade.pct(3.74 * 1.1) == pytest.approx(10), "ANTD rising makes this short money"
    assert {s for s, _ in desk.bar_calls} == {"ANTD"}, "the chart is of what was bought"


def test_the_words_do_not_wait_for_the_chart(desk):
    release = threading.Event()

    def slow_bars(symbol, tf, n):
        assert release.wait(20)
        return bars()

    async def run():
        t0 = time.monotonic()
        response, follow_up = await ta.handle(command("entry", ticker="NVDA"), slow_bars)
        took = time.monotonic() - t0
        assert not desk.discord.calls
        release.set()
        await follow_up()
        return response, took
    response, took = asyncio.run(run())
    assert response["type"] == 4 and response["data"]["embeds"][0]["title"] == "Long $NVDA"
    assert took < ta.ANSWER_BUDGET_S / 2, f"the answer took {took:.2f}s with the candles stuck"
    assert desk.discord.of("PATCH", image=True)


def test_a_slow_price_defers_instead_of_missing_discords_deadline(desk, monkeypatch):
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.05)
    monkeypatch.setattr(ta, "fetch_price", lambda s: time.sleep(0.4) or 100.0)
    assert desk.entry() == {"type": 5}
    words, picture = desk.discord.of("PATCH")
    assert words["json"]["embeds"][0]["title"] == "Long $NVDA" and words["json"]["components"]
    assert picture["image"]


def test_a_late_refusal_is_never_public(desk, monkeypatch):
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.05)
    monkeypatch.setattr(ta, "fetch_price", lambda s: time.sleep(0.4))
    desk.prices.clear()
    assert desk.entry("NVDA") == {"type": 5}
    assert [c["method"] for c in desk.discord.calls] == ["DELETE", "POST"]
    assert desk.discord.calls[1]["json"]["flags"] == 64 and not store.open_trades(UT_GUILD)


def test_an_edit_that_overtakes_the_message_is_tried_again(desk):
    desk.discord.script = {"PATCH": [404, 404]}
    desk.entry()
    assert [c["status"] for c in desk.discord.of("PATCH")] == [404, 404, 200]
    assert store.open_trades(UT_GUILD)[0].message_id == "777"


def test_the_alert_stands_when_there_is_no_chart(desk):
    desk.fetch_bars = lambda *a: None
    assert desk.entry(price="12")["data"]["embeds"][0]["description"] == "Entry @ $12.00"
    assert not desk.discord.of("PATCH")
    assert "no chart for $NVDA" in desk.discord.of("POST")[0]["json"]["content"]
    assert store.open_trades(UT_GUILD)[0].message_id == "777", "the id is still learned, for Undo and links"


def test_a_ticker_with_no_live_quote_uses_its_last_candle(desk, monkeypatch):
    monkeypatch.setattr(ta, "fetch_price", lambda s: None)
    assert desk.entry()["data"]["embeds"][0]["description"] == "Entry @ $100.00"


def test_no_price_anywhere_posts_nothing(desk):
    reply = desk.entry("ZZZZ")
    assert is_private(reply) and "price:12.34" in reply["data"]["content"]
    assert not store.open_trades(UT_GUILD) and not desk.discord.calls


def test_the_ticker_typed_in_the_picker_has_its_data_waiting(desk, monkeypatch):
    monkeypatch.setattr(ta, "ticker_choices", lambda q: [{"name": "NVDA - Nvidia Corp", "value": "NVDA"}])
    typing = command("entry")
    typing["type"] = 4
    typing["data"]["options"] = [{"name": "ticker", "type": 3, "value": "nvda", "focused": True}]
    assert desk.send(typing)["data"]["choices"][0]["value"] == "NVDA"
    for _, future in list(ta._warm.values()):
        future.result(timeout=10)
    assert desk.quote_calls == ["NVDA"] and desk.bar_calls == [("NVDA", "D")], "typing the ticker must start the reads"
    desk.entry("NVDA")
    assert desk.quote_calls == ["NVDA"] and desk.bar_calls == [("NVDA", "D")], "the command must reuse the head start"


@pytest.mark.parametrize("side,stop,ok", [("long", "95", True), ("long", "105", False), ("short", "105", True),
                                          ("short", "95", False), ("long", "100", False)])
def test_a_stop_on_the_wrong_side_posts_nothing(desk, side, stop, ok):
    reply = desk.entry(side=side, stop=stop)
    assert is_private(reply) is not ok and bool(store.open_trades(UT_GUILD)) is ok
    if ok:
        assert reply["data"]["embeds"][0]["description"].endswith(f"Stop ${stop}.00 (-5.0%)")


@pytest.mark.parametrize("typed,warned", [("126", True), ("74", True), ("124", False), ("76", False)])
def test_a_price_far_from_the_market_is_questioned_privately(desk, typed, warned):
    assert not is_private(desk.entry(price=typed))
    note, = desk.discord.of("POST")
    assert note["json"]["flags"] == 64
    assert ("Check the price" in note["json"]["content"]) is warned


# ── exits ────────────────────────────────────────────────────────────────────

def test_an_exit_reports_the_result_and_closes_the_trade(desk):
    desk.entry(stop="95")
    desk.prices["NVDA"] = 110.0
    ta._warm.clear()
    card = desk.exit("nvda")["data"]["embeds"][0]
    assert card["title"] == "Exit · Long $NVDA" and card["color"] == ta.GREEN
    assert card["description"].startswith("Exit @ $110.00 · +10.0% · +2.0R\nEntry @ $100.00")
    assert "Held" not in card["description"]
    assert f"https://discord.com/channels/{UT_GUILD}/555/777" in card["description"]
    assert not store.open_trades(UT_GUILD)
    assert desk.discord.of("PATCH", image=False)[-1]["json"] == {"components": []}, "a closed trade has no buttons"
    again = desk.exit()
    assert is_private(again) and "no open trades" in again["data"]["content"]


@pytest.mark.parametrize("side,exit_at,result", [("long", 90, "-10.0%"), ("short", 90, "+10.0%"),
                                                 ("short", 110, "-10.0%")])
def test_the_sign_of_the_result(desk, side, exit_at, result):
    desk.entry(side=side)
    card = desk.exit(price=str(exit_at))["data"]["embeds"][0]
    assert f"· {result}" in card["description"]
    assert card["color"] == (ta.GREEN if result[0] == "+" else ta.RED)


def test_thirds_add_up_to_flat_and_the_whole_trade_is_weighed(desk):
    desk.entry()
    first = desk.exit(price="103", amount="1/3")["data"]["embeds"][0]
    assert first["title"] == "Trim 1/3 · Long $NVDA" and "2/3 still on" in first["description"]
    assert "1/3 still on" in desk.exit(price="106", amount="1/3")["data"]["embeds"][0]["description"]
    last = desk.exit(price="112", amount="1/3")["data"]["embeds"][0]
    assert last["title"] == "Exit · Long $NVDA"
    assert "Whole trade +7.0% over 3 exits" in last["description"]
    assert not store.open_trades(UT_GUILD), "three thirds must leave nothing open"


def test_an_exit_takes_no_more_than_is_left(desk):
    desk.entry()
    desk.exit(price="110", amount="3/4")
    desk.exit(price="100", amount="1/2")
    trade = store.get(_only_trade_id())
    assert [f.fraction for f in trade.fills] == [Fraction(3, 4), Fraction(1, 4)]
    assert trade.closed_at and trade.realized_pct() == pytest.approx(7.5)


def _only_trade_id():
    row, = store._connect().execute("SELECT id FROM trade_alerts").fetchall()
    return row["id"]


def test_two_exits_at_once_close_a_trade_once(desk):
    desk.entry()
    trade_id, barrier, results = _only_trade_id(), threading.Barrier(8), []

    def close():
        barrier.wait()
        try:
            results.append(store.exit_trade(trade_id, "1", price=101, fraction=None)[0].closed_at is not None)
        except store.TradeError:
            results.append(False)
    threads = [threading.Thread(target=close) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results) == [False] * 7 + [True] and len(store.get(trade_id).fills) == 1


def test_two_open_trades_in_one_ticker_must_be_picked_from_the_list(desk):
    desk.entry()
    desk.entry(price="90", side="short")
    assert "2 open $NVDA trades" in desk.exit()["data"]["content"]
    older = store.open_trades(UT_GUILD)[-1]
    assert not is_private(desk.exit(older.id))
    assert [t.entry for t in store.open_trades(UT_GUILD)] == [90.0]


def test_the_exit_list_holds_only_your_own_trades(desk):
    desk.entry()
    desk.entry("ANT", uid="2", side="short", via="ANTD")
    typing = command("exit", uid="2")
    typing["type"] = 4
    typing["data"]["options"] = [{"name": "trade", "type": 3, "value": "", "focused": True}]
    choice, = desk.send(typing)["data"]["choices"]
    assert choice["name"].startswith("Short ANT via ANTD @ 3.74")
    assert is_private(desk.exit("NVDA", uid="2")) and len(store.open_trades(UT_GUILD)) == 2


# ── buttons ──────────────────────────────────────────────────────────────────

def test_the_buttons_open_a_form_and_the_form_posts_the_trim(desk):
    entry = desk.entry()["data"]
    form = desk.send({**base(), "type": 3, "data": {"custom_id": buttons(entry)["Trim"]["custom_id"]},
                      "message": {"embeds": entry["embeds"]}})
    assert form["type"] == 9 and form["data"]["title"] == "Trim Long $NVDA"
    fields = [row["components"][0]["custom_id"] for row in form["data"]["components"]]
    assert fields == ["amount", "price", "note"]
    submit = {**base(), "type": 5, "data": {"custom_id": form["data"]["custom_id"], "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": k, "value": v}]}
        for k, v in (("amount", ""), ("price", "105"), ("note", "Into strength"))]}}
    card = desk.send(submit)["data"]["embeds"][0]
    assert card["title"] == "Trim 1/2 · Long $NVDA", "a blank trim is half, never the whole position"
    assert "+5.0%" in card["description"] and "Into strength" in card["description"]


@pytest.mark.parametrize("label", ["Trim", "Exit"])
def test_nobody_else_can_use_a_traders_buttons(desk, label):
    entry = desk.entry()["data"]
    reply = desk.press(buttons(entry)[label], uid="2")
    assert is_private(reply) and "Only the trader who posted this" in reply["data"]["content"]
    forged = {**base("2"), "type": 5, "data": {"components": [], "custom_id":
              buttons(entry)["Exit"]["custom_id"].replace("|1", "|2")}}
    assert is_private(desk.send(forged)) and len(store.open_trades(UT_GUILD)) == 1


def test_the_log_itself_refuses_another_trader(desk):
    """The last guard, below the buttons and the lists: nothing changes a trade but its owner."""
    desk.entry()
    trade_id = _only_trade_id()
    with pytest.raises(store.TradeError, match="Only TSDR TRADING"):
        store.exit_trade(trade_id, "2", price=1, fraction=None)
    with pytest.raises(store.TradeError):
        store.undo_entry(trade_id, "2")
    _, fill = store.exit_trade(trade_id, "1", price=101, fraction=Fraction(1, 2))
    with pytest.raises(store.TradeError):
        store.undo_exit(fill.id, "2")
    assert store.get(trade_id).remaining == Fraction(1, 2)


def test_undo_takes_the_entry_down(desk):
    desk.entry()
    reply = desk.press(undo_button(desk))
    assert reply["type"] == 7 and reply["data"]["content"].startswith("Undone.") and reply["data"]["components"] == []
    gone, = desk.discord.of("DELETE")
    assert gone["path"].endswith("/webhooks/123/tok/messages/@original")
    assert not store.open_trades(UT_GUILD)


def test_undo_puts_an_exit_back_on(desk):
    desk.entry()
    desk.exit()
    reply = desk.press(undo_button(desk))
    assert "All of your $NVDA position is on again" in reply["data"]["content"]
    trade, = store.open_trades(UT_GUILD)
    assert trade.remaining == 1 and trade.closed_at is None
    assert set(buttons(desk.discord.of("PATCH", image=False)[-1]["json"])) == {"Trim", "Exit", "Add", "Edit", "Update"}


def test_an_old_alert_is_taken_down_as_the_bot(desk, monkeypatch):
    desk.entry()
    monkeypatch.setenv("DISCORD_BOT_TOKEN", "bot-token")
    later = time.time() + 15 * 60       # Discord's own limit on a reply token, not our constant
    monkeypatch.setattr(ta.time, "time", lambda: later)
    desk.press(undo_button(desk))
    gone, = desk.discord.of("DELETE")
    assert gone["path"].endswith("/channels/555/messages/777") and gone["auth"] == "Bot bot-token"


# ── who, where, and pings ────────────────────────────────────────────────────

@pytest.mark.parametrize("roles,guild,ok", [((CONTRIBUTOR,), UT_GUILD, True), ((VIP,), UT_GUILD, False),
                                            ((), UT_GUILD, False), ((), DEV_GUILD, True)])
def test_only_uct_traders_post_alerts(desk, roles, guild, ok):
    reply = desk.send(command("entry", roles=roles, guild=guild, ticker="NVDA"))
    assert is_private(reply) is not ok and bool(store.open_trades(guild)) is ok


def test_the_trader_roles_can_be_changed_without_a_deploy(desk, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_ROLE_IDS", "42")
    assert is_private(desk.entry())
    assert not is_private(desk.send(command("entry", roles=("42",), ticker="NVDA")))


def test_the_board_is_for_paying_members_and_traders(desk, monkeypatch):
    desk.entry()
    desk.entry("ANT", uid="2", side="short", via="ANTD")
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {"NVDA": 110.0})
    refused = desk.send(command("trades", uid="9", roles=()))
    assert is_private(refused) and "NVDA" not in json.dumps(refused)
    board = desk.send(command("trades", uid="9", roles=(VIP,)))
    assert is_private(board)
    text = board["data"]["embeds"][0]["description"]
    assert "**TSDR TRADING** · 1 open\n[Long $NVDA]" in text and "→ $110.00 · **+10.0%**" in text
    assert "**Trader 2** · 1 open\n[Short $ANT via $ANTD]" in text


def test_a_full_board_never_cuts_a_line_in_half(desk, monkeypatch):
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {})
    for i in range(45):
        store.add(store.Trade(store.new_id(), UT_GUILD, "555", str(i), f"Trader {i}", "", "NVDA", "NVDA", "long", 1,
                              100.0, None, "", "", time.time(), message_id="1546563720702853280"))
    text = desk.send(command("trades"))["data"]["embeds"][0]["description"]
    assert len(text) <= 4096 and "Pick a name below" in text
    assert all(f"**Trader {i}** · 1 open" in text for i in range(45)), "nobody with a trade on is left out"
    assert all(line.count("[") == line.count("](") == line.count(")") for line in text.splitlines())


def test_alerts_can_be_kept_to_one_channel(desk, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "999,888")
    reply = desk.entry()
    assert is_private(reply) and "<#999>" in reply["data"]["content"] and not store.open_trades(UT_GUILD)
    assert not is_private(desk.send(command("entry", channel="888", ticker="NVDA")))


def test_a_traders_own_channel_is_theirs_alone(desk, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "999:1, 888:2, 777")
    said = lambda uid, channel: desk.send(command("entry", uid=uid, channel=channel, trade="NVDA"))   # noqa: E731
    for uid, channel in (("1", "888"), ("2", "999"), ("3", "999"), ("3", "888"), ("1", "555")):
        assert is_private(said(uid, channel)), (uid, channel)
    assert not store.open_trades(UT_GUILD)
    assert "<#999> or <#777>." in said("1", "888")["data"]["content"], "their own first, and never another trader's"
    assert said("3", "999")["data"]["content"].endswith("go in <#777>.")
    for uid, channel in (("1", "999"), ("2", "888"), ("3", "777"), ("1", "777")):
        assert not is_private(said(uid, channel)), (uid, channel)
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "999:1")
    assert "no channel set up for your" in said("3", "999")["data"]["content"]


def test_the_tag_follows_the_person_not_the_channel(desk, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "999:1,777")
    monkeypatch.setenv("TRADE_ALERT_PINGS", "*:5555,1:4321")
    def pinged(name, uid, channel):
        data = desk.send(command(name, uid=uid, channel=channel, trade="NVDA"))["data"]
        assert data["content"].startswith(f"<@&{data['allowed_mentions']['roles'][0]}> ")
        return data["allowed_mentions"]
    assert pinged("entry", "1", "999") == pinged("exit", "1", "777") == {"parse": [], "roles": ["4321"]}
    assert pinged("entry", "3", "777") == pinged("exit", "3", "777") == {"parse": [], "roles": ["5555"]}


def test_nothing_a_trader_types_can_ping(desk):
    reply = desk.entry(note="@everyone <@&1216780250286002297> look", size="@here")
    assert reply["data"]["allowed_mentions"] == {"parse": []} and not reply["data"]["content"]
    desk.exit(note="@everyone")
    sent = [c["json"] for c in desk.discord.calls if c["json"].get("content") or c["json"].get("embeds")]
    assert len(sent) == 4 and all(m["allowed_mentions"] == {"parse": []} for m in sent)


def test_a_configured_trader_pings_their_own_role_and_only_that(desk, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321, 2:8765")
    data = desk.entry(note="@everyone")["data"]
    assert data["content"] == "<@&4321> Long $NVDA @ $100.00"
    assert data["allowed_mentions"] == {"parse": [], "roles": ["4321"]}
    assert not desk.entry(uid="3")["data"]["content"]


# ── reading what was typed ───────────────────────────────────────────────────

@pytest.mark.parametrize("typed,value", [("3.74", 3.74), ("$3.74", 3.74), (" 1,234.50 ", 1234.5), (".85", 0.85),
                                         ("0.0421", 0.0421), ("", None), (None, None)])
def test_prices_are_read_the_way_people_type_them(typed, value):
    assert ta.parse_price(typed) == value


@pytest.mark.parametrize("typed", ["0", "-5", "abc", "1.2.3", "1,23", "nan", "inf", "1e9", "$"])
def test_a_price_that_is_not_one_is_refused(typed):
    with pytest.raises(store.TradeError):
        ta.parse_price(typed)


@pytest.mark.parametrize("typed,value", [("half", Fraction(1, 2)), ("1/3", Fraction(1, 3)), ("25%", Fraction(1, 4)),
                                         ("50", Fraction(1, 2)), (".5", Fraction(1, 2)), ("100", 1), ("1%", Fraction(1, 100)),
                                         ("all", None), ("", None), ("Half", Fraction(1, 2))])
def test_amounts(typed, value):
    assert ta.parse_fraction(typed) == value


@pytest.mark.parametrize("typed", ["0", "150%", "3/2", "1/0", "-1/2", "lots", "1e-999999999", "nan"])
def test_an_amount_that_is_not_one_is_refused(typed):
    with pytest.raises(store.TradeError):
        ta.parse_fraction(typed)


def test_tickers():
    assert ta.parse_ticker("$nvda") == ta.parse_ticker("NVDA - Nvidia Corp") == "NVDA"
    assert ta.parse_ticker("brk.b") == "BRK.B" and ta.parse_ticker("") is None
    with pytest.raises(store.TradeError):
        ta.parse_ticker("not a ticker")


def test_the_newest_price_wins():
    frozen_trade = {"lastTrade": {"p": 600.0, "t": 1_000 * 10**9}, "min": {"c": 601.5, "t": 2_000 * 10**3}}
    fresh_trade = {"lastTrade": {"p": 3.7412, "t": 3_000 * 10**9}, "min": {"c": 3.70, "t": 2_940 * 10**3}}
    assert ta.latest_trade(frozen_trade) == 601.5 and ta.latest_trade(fresh_trade) == 3.7412
    assert ta.latest_trade({}) is None and ta.latest_trade({"lastTrade": {"p": 0}, "min": {}}) is None


# ── Discord's limits, and registration ───────────────────────────────────────

def test_custom_ids_fit_and_are_unique():
    trade = store.Trade(store.new_id(), "1", "2", "9" * 20, "n", "", "NVDA", "NVDA", "long", 1, 1.0, None, "", "", 0.0)
    ids = [b["custom_id"] for b in ta.entry_buttons(trade)[0]["components"]]
    ids += [ta.modal(a, trade.id, trade.user_id, "x" * 200)["data"]["custom_id"] for a in ("undoentry",)]
    assert len(set(ids)) == 6 and max(map(len, ids)) <= 100
    form = ta.modal("trim", trade.id, trade.user_id, "x" * 200)["data"]
    assert len(form["title"]) <= 45
    for row in form["components"]:
        box = row["components"][0]
        assert len(box["label"]) <= 45 and len(box["placeholder"]) <= 100


def test_the_commands_are_registered_for_our_servers_only():
    cmds = {c["name"]: c for c in di.build_commands() if c["name"] in ta.COMMANDS}
    assert set(cmds) == {"entry", "exit", "trades"}
    for c in cmds.values():
        assert c["integration_types"] == [0] and c["contexts"] == [0] and len(c["description"]) <= 100
        options = c.get("options", [])
        required = [o["required"] for o in options]
        assert required == sorted(required, reverse=True), "Discord refuses a required option after an optional one"
        assert all(len(o["description"]) <= 100 for o in options)
    assert [o["name"] for o in cmds["entry"]["options"] if o["required"]] == ["trade"]
    assert [o["name"] for o in cmds["exit"]["options"] if o["required"]] == ["trade"]


# ── the picture ──────────────────────────────────────────────────────────────

FACTS = (chart.Fact("Stop", "$95.00", "5.0% away"), chart.Fact("Size", "5%", "of account"), chart.Fact("Setup", "VCP"))
# The card's places, in card pixels.
FIRST = (0, 0, chart.W, chart.NAME_Y + 26)
SECOND = (0, chart.NAME_Y + 26, chart.W, chart.PLOT[1])
MIDDLE = (0, chart.PLOT[1], chart.W, chart.LINE_Y)
ROW = (0, chart.LINE_Y + 4, chart.W, chart.H)
NUMBER, OURS = (0, SECOND[1], 620, SECOND[3]), (620, SECOND[1], chart.W, SECOND[3])


def half(place, side):
    mid = chart.W // 2
    return (place[0], place[1], mid, place[3]) if side == "left" else (mid, place[1], place[2], place[3])


def spec(**kw):
    return chart.Spec(**{"symbol": "NVDA", "headline": "Long", "signature": "TSDR TRADING", "facts": FACTS,
                         "marks": (chart.Mark("Entry", 100.0),), **kw})


def pixels(png):
    import io
    from PIL import Image
    return Image.open(io.BytesIO(png)).convert("RGB")


def changed(a, b):
    """The box, in card pixels, that differs between two cards; None when they are the same."""
    from PIL import ImageChops
    return ImageChops.difference(pixels(chart.render(a, bars())), pixels(chart.render(b, bars()))).getbbox()


def within(box, place):
    return box is not None and box[0] >= place[0] and box[1] >= place[1] and box[2] <= place[2] and box[3] <= place[3]


@pytest.mark.parametrize("change,place", [
    ({"signature": "SOMEONE ELSE"}, half(FIRST, "right")),
    ({"face": face_png()}, (chart.W - chart.M - chart.FACE, 0, chart.W - chart.M, FIRST[3])),
    ({"symbol": "TSLA"}, half(FIRST, "left")),
    ({"logo": logo_png()}, half(FIRST, "left")),
    ({"headline": "$145 call · Jan 15"}, half(FIRST, "left")),
    ({"tone": chart.UP}, half(FIRST, "left")),
    ({"number": "$100.00"}, NUMBER),
    ({"number": "+9.9%", "beside": "+5.3R"}, NUMBER),
    ({"member": True}, OURS),
    ({"facts": FACTS[:1]}, ROW),
    ({"facts": (*FACTS[:2], chart.Fact("Setup", "Launchpad"))}, ROW),
    ({"marks": (chart.Mark("Entry", 100.0), chart.Mark("Stop", 95.0, color=chart.DOWN))}, MIDDLE),
])
def test_everything_has_its_own_place_on_the_card(change, place):
    """The owner's rule for the card: the stock, the trader, the number, the brand, the chart and the facts keep
    to their own spot, so changing one moves none of the others."""
    assert within(changed(spec(), spec(**change)), place)


def test_the_brand_is_across_from_the_number_and_no_time_is_on_the_card(monkeypatch):
    """The owner's rule: the message a card is in already has its time."""
    said, real = [], chart._write
    monkeypatch.setattr(chart, "_write", lambda d, xy, text, *rest: said.append(text) or real(d, xy, text, *rest))
    for member in (False, True):
        chart.render(spec(number="$100.00", member=member), bars())
    assert said == ["TSDR TRADING", "NVDA", "Long", "Uncharted Territory", "$100.00",
                    "TSDR TRADING", "NVDA", "Long", "Member trade", "$100.00"]


def test_with_nothing_to_say_under_it_the_chart_takes_the_room():
    full, bare = (pixels(chart.render(spec(facts=f), bars())) for f in (FACTS, ()))
    def lowest(img):
        volume = chart._blend(chart.BG, chart.UP, 0.33)
        return max(y for y in range(chart.H) for x in range(chart.M, chart.W // 2, 3) if img.getpixel((x, y)) == volume)
    assert lowest(full) <= chart.PLOT[3] < chart.FACTS_Y - 40 < lowest(bare) <= chart.H - chart.M
    assert chart.RULE in {full.getpixel((chart.M + 5, y)) for y in range(chart.PLOT[3], chart.H)}
    assert chart.RULE not in {bare.getpixel((chart.M + 5, y)) for y in range(chart.PLOT[3], chart.H)}, "no line over nothing"


class Words:
    """Stands in for the drawing: keeps each piece of text, where it starts and ends, its size and its colour."""

    def __init__(self, facts):
        from PIL import Image, ImageDraw
        self.d, self.said = ImageDraw.Draw(Image.new("RGB", (8, 8))), []
        chart._draw_facts(self, spec(facts=facts))

    def line(self, *_, **__):
        pass

    def textlength(self, text, font):
        return self.d.textlength(text, font=font)

    def text(self, xy, text, font, fill, anchor):
        self.said.append((text, xy[0], xy[0] + self.textlength(text, font), font.size, fill))

    @property
    def words(self):
        return " ".join(x[0] for x in self.said)


def test_the_facts_are_one_line_from_edge_to_edge():
    row = Words(FACTS)
    assert row.words == "Stop $95.00 5.0% away Size 5% of account Setup VCP"
    assert row.said[0][1] == chart.M and abs(row.said[-1][2] - (chart.W - chart.M)) < 2
    assert {t: c for t, *_, c in row.said if t in ("Stop", "$95.00", "5.0% away")} == {
        "Stop": chart.MUTED, "$95.00": chart.INK, "5.0% away": chart.MUTED}, "what the trader said stands out"
    gaps = [b[1] - a[2] for a, b in zip(row.said, row.said[1:])]
    assert min(gaps) > 8 and sorted(gaps)[-1] > 100, "words apart, and the facts far apart"


def test_a_stop_nobody_gave_says_so_quietly():
    (label, *_), (value, *_, tone) = Words((chart.Fact("Stop", ""),)).said
    assert (label, value, tone) == ("Stop", "not set", chart.MUTED)


@pytest.mark.parametrize("setup", [s.split(" (")[0] for s in ta.SETUPS])
def test_no_setup_on_the_list_is_ever_cut_short(setup):
    """An option's exit has the most to say: four facts with long prices beside the setup."""
    row = Words((chart.Fact("Entry", "$112.35"), chart.Fact("Exit", "$120.60"),
                 chart.Fact("Size", "12.5%", "of account"), chart.Fact("Setup", setup)))
    assert row.said[-1][0] == setup and row.said[-1][2] <= chart.W - chart.M + 1
    assert {x[3] for x in row.said} <= set(range(30, 41)), "never smaller than can be read in Discord's small box"


def test_a_line_that_is_too_long_loses_the_least_important_words_first():
    def row(setup):
        return Words((chart.Fact("Average", "$104.76", "if equal shares"), chart.Fact("Stop", "$95.00", "9.3% away"),
                      chart.Fact("Size", "10%", "of account"), chart.Fact("Setup", setup)))
    fits, long, silly = row("VCP"), row("W" * 14), row("W" * 60)
    assert fits.words == "Average $104.76 if equal shares Stop $95.00 Size 10% Setup VCP", "the small words go from the right"
    assert "if equal shares" not in long.words and "W" * 14 in long.words
    assert silly.words.endswith("W…") and silly.words.startswith("Average $104.76 Stop $95.00 Size 10% Setup W")
    for r in (fits, long, silly):
        assert r.said[-1][2] <= chart.W - chart.M + 1 and all(a[2] < b[1] for a, b in zip(r.said, r.said[1:])), "nothing touches"


def colors(card, place):
    """Every colour in one part of a card, and how many pixels of it."""
    return {c: n for n, c in pixels(chart.render(card, bars())).crop(tuple(map(int, place))).getcolors(1 << 20)}


@pytest.mark.parametrize("tone", [chart.UP, chart.DOWN], ids=["long", "short"])
def test_the_side_is_in_its_colour_and_a_contract_is_plain_black(tone):
    assert colors(spec(tone=tone), FIRST)[tone] > 300
    plain = colors(spec(headline="$145 call · Jan 15", tone=chart.INK), FIRST)
    assert not {chart.UP, chart.DOWN} & set(plain) and plain[chart.INK] > colors(spec(headline="", tone=chart.INK), FIRST)[chart.INK] + 300


def test_colour_is_only_where_it_means_something():
    """The style's own rule: whichever way the trade goes, the line of facts and the names are ink and grey."""
    b = bars()
    won, lost = (spec(number="9.9%", number_tone=c, joined=True, marks=(
        chart.Mark("Entry", 100.0, b[-20]["t"]), chart.Mark("Exit", 101.0, b[-3]["t"], c, line=False))) for c in (chart.UP, chart.DOWN))
    for place in (FIRST, ROW):
        assert colors(won, place) == colors(lost, place)
    assert colors(won, NUMBER)[chart.UP] > 1000 and chart.DOWN in colors(lost, NUMBER)


def test_every_word_on_the_card_is_easy_to_read():
    """4.5 to 1 at least, the style's own rule, for each colour of words on each ground it is drawn on."""
    def light(color):
        r, g, b = (v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in (c / 255 for c in color))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    def contrast(a, b):
        low, high = sorted((light(a), light(b)))
        return (high + 0.05) / (low + 0.05)
    tags = [(chart.INK, ground) for ground in (chart.TAG, chart._tint(chart.UP), chart._tint(chart.DOWN), chart.RULE)]
    page = [(c, chart.BG) for c in (chart.INK, chart.MUTED, chart.UP, chart.DOWN)]
    assert {pair: round(contrast(*pair), 2) for pair in tags + page if contrast(*pair) < 4.5} == {}


def test_the_entry_has_the_one_touch_of_gold():
    b = bars()
    entry = chart.Mark("Entry", 100.0, b[-1]["t"])
    done = (dataclasses.replace(entry, at=b[-20]["t"]), chart.Mark("Exit", 101.0, b[-3]["t"], chart.UP, line=False))
    for card in (spec(marks=(entry,)), spec(marks=done, joined=True)):
        assert 150 < colors(card, (0, 0, chart.W, chart.H))[chart.GOLD] < 400, "one dot"
    assert chart.GOLD not in colors(spec(), (0, 0, chart.W, chart.H)), "no candle of its own, no dot"


BLUE = (10, 20, 250)         # a colour nothing else on a card has


def middle(img, color):
    """The middle of everything drawn in one colour."""
    xs, ys = zip(*((x, y) for y in range(chart.PLOT[1], chart.PLOT[3]) for x in range(chart.W) if img.getpixel((x, y)) == color))
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2


def far_trade(n=20, until=3, **kw):
    """Bought and sold just above every candle, so what is drawn between the two is easy to see."""
    b = bars()
    return spec(marks=(chart.Mark("Entry", 102.0, b[-n]["t"], line=False), chart.Mark("Exit", 103.5, b[-until]["t"], BLUE, line=False)), **kw)


def test_a_dotted_line_leads_from_the_entry_to_the_exit():
    from PIL import ImageChops
    joined, apart = (pixels(chart.render(far_trade(joined=j), bars())) for j in (True, False))
    (x0, y0), (x1, y1) = middle(joined, chart.GOLD), middle(joined, BLUE)
    left, top, right, bottom = ImageChops.difference(joined, apart).getbbox()
    assert x1 - x0 > 300 and y0 - y1 > 20, "the sale is later and higher"
    assert x0 < left < x0 + 30 and abs(right - x1) < 5, "it starts at the entry and ends in the exit's column"
    assert abs(bottom - y0) < 5 and y1 < top < y1 + 25, "along the price paid, then up to the price sold at"
    line = [joined.getpixel((x, round(y0))) for x in range(left, right)]
    assert 0.1 < sum(p == chart.MUTED for p in line) / len(line) < 0.5, "dots, not a stroke"


def test_a_trade_older_than_its_chart_starts_at_the_edge_without_a_dot():
    b = bars()
    old = chart.Mark("Entry", 102.0, b[0]["t"] - 86400)
    card = spec(marks=(old, chart.Mark("Exit", 103.5, b[-3]["t"], BLUE, line=False)), joined=True)
    img = pixels(chart.render(card, b))
    assert chart.GOLD not in colors(card, MIDDLE)
    edge = [y for y in range(*chart.PLOT[1::2]) if img.getpixel((chart.M, y)) == chart.MUTED]
    assert edge and edge[0] > middle(img, BLUE)[1], "the line comes in at the price paid"


def test_the_stop_crosses_the_chart_in_pale_dots():
    img = pixels(chart.render(spec(marks=(chart.Mark("Stop", 85.0, color=chart.DOWN),)), bars()))
    pale = chart._blend(chart.BG, chart.DOWN, 0.7)
    rows = {y for y in range(*chart.PLOT[1::2]) for x in range(chart.M, chart.M + 12) if img.getpixel((x, y)) == pale}
    assert rows and max(rows) - min(rows) < 5
    line = [img.getpixel((x, min(rows) + 1)) for x in range(chart.M, chart.W // 2)]
    assert 0.1 < sum(p == pale for p in line) / len(line) < 0.5, "light enough to read the candles through"


# ── the company's logo ───────────────────────────────────────────────────────

def test_the_logo_is_a_circle_before_the_ticker():
    img = pixels(chart.render(spec(logo=logo_png()), bars()))
    left, top = chart.M, chart.NAME_Y - 22 - chart.LOGO // 2
    assert img.getpixel((left + chart.LOGO // 2, top + chart.LOGO // 2)) == (200, 60, 160)
    assert img.getpixel((left + 3, top + 3)) == chart.BG


@pytest.mark.parametrize("junk", [b"not a picture", logo_png()[:60], logo_png(size=1100), logo_png((255, 255, 255, 255)),
                                  logo_png((0, 0, 0, 0))], ids=["junk", "cut short", "huge", "blank", "see-through"])
def test_a_logo_that_cannot_be_used_leaves_the_ticker_alone(junk):
    assert changed(spec(logo=junk), spec()) is None


def test_a_wide_mark_with_no_background_is_whole_inside_the_circle():
    import io
    from PIL import Image
    mark = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
    mark.paste((20, 60, 200, 255), (0, 80, 200, 120))
    out = io.BytesIO()
    mark.save(out, "PNG")
    img = pixels(chart.render(spec(logo=out.getvalue()), bars()))
    y = chart.NAME_Y - 22
    blue = [x for x in range(chart.M, chart.M + chart.LOGO) if img.getpixel((x, y)) == (20, 60, 200)]
    assert blue and blue[0] > chart.M + 4 and blue[-1] < chart.M + chart.LOGO - 5
    assert blue[-1] - blue[0] > chart.LOGO * 0.8, "and as big as fits"


def test_a_mark_that_reaches_the_corners_of_its_own_background_is_not_cut():
    """A square logo with words out to its edges: the ground goes on to the circle's edge, the words stay inside."""
    import io
    from PIL import Image
    ground, words = (0, 40, 120), (250, 220, 40)
    mark = Image.new("RGB", (200, 200), ground)
    for corner in ((4, 4), (176, 4), (4, 176), (176, 176)):
        mark.paste(words, (*corner, corner[0] + 20, corner[1] + 20))
    out = io.BytesIO()
    mark.save(out, "PNG")
    logo = chart._logo(out.getvalue())
    solid = [(x, y) for x in range(chart.LOGO) for y in range(chart.LOGO)
             if logo.getpixel((x, y))[0] > 180 and logo.getpixel((x, y))[2] < 120]
    assert len(solid) > 40 and all(logo.getpixel(at)[3] == 255 for at in solid)
    parts = {(x < chart.LOGO / 2, y < chart.LOGO / 2) for x, y in solid}
    assert len(parts) == 4, "all four corners of the mark are there"
    edge = logo.getpixel((chart.LOGO // 2, 4))[:3]
    assert max(abs(a - b) for a, b in zip(edge, ground)) < 8, "no white ring between the ground and the edge"


def test_an_index_and_a_fund_that_shorts_a_stock_have_no_logo(monkeypatch):
    """The site's own file for SPX is another company's mark, and a fund's is its issuer's."""
    asked = []
    monkeypatch.setattr(ta, "fetch_logo", lambda symbol: asked.append(symbol) or b"png")
    ta._warm.clear()

    def one(ticker, instrument):
        return ta.logo(store.Trade(id="a", guild_id="1", channel_id="2", user_id="1", user_name="T", avatar_url="",
                                   ticker=ticker, instrument=instrument, side="long", sign=1, entry=1.0, stop=None,
                                   size="", note="", opened_at=0))
    assert one("SPX", "SPX") is None and one("ANT", "ANTD") is None and not asked
    assert one("NVDA", "NVDA").result(5) == b"png" and asked == ["NVDA"]


def test_the_logo_is_the_one_the_site_keeps(monkeypatch):
    from api.services import ticker_logos
    answer, asked = {"NVDA": ("hit", b"png")}, []
    monkeypatch.setattr(ticker_logos, "lookup", lambda s: answer.get(s, ("miss", None)))
    monkeypatch.setattr(ticker_logos, "schedule_resolve", asked.append)
    assert ta.fetch_logo("NVDA") == b"png" and not asked
    assert ta.fetch_logo("ZZZZ") is None and asked == ["ZZZZ"], "found for the next card"


def test_a_logo_that_is_slow_or_fails_never_costs_the_chart(desk, monkeypatch):
    here = threading.Event()
    monkeypatch.setattr(ta, "LOGO_WAIT_S", 0.05)
    monkeypatch.setattr(ta, "fetch_logo", lambda symbol: here.wait(20) or None)
    desk.entry()
    assert desk.discord.of("PATCH", image=True) and not here.is_set(), "the card went out while the logo was on its way"
    here.set()
    ta._warm.clear()
    monkeypatch.setattr(ta, "fetch_logo", lambda symbol: 1 / 0)
    desk.exit()
    assert len(desk.discord.of("PATCH", image=True)) == 2


def test_the_risk_multiple_is_drawn_beside_the_number():
    plain, both = spec(number="+9.9%"), spec(number="+9.9%", beside="+5.3R")
    number, multiple = changed(spec(), plain), changed(plain, both)
    assert number[2] < multiple[0] and multiple[2] < chart.W // 2, "beside the number, never over it"


def test_words_too_long_for_their_place_are_cut_short():
    """Forty wide capitals fit no size we would draw, so they end in "…" and stay out of their neighbours."""
    face = chart.W - chart.M - chart.FACE
    name = changed(spec(signature="W" * 32), spec(signature=""))
    assert 780 < name[0] and name[2] <= chart.W - chart.M
    trader = changed(spec(), spec(signature="T"))
    head = changed(spec(headline="W" * 60), spec(headline=""))
    assert head[2] < trader[0] < face, "what was done stops before the trader's name"
    crowded = changed(spec(signature="W" * 32, headline="W" * 60, logo=logo_png(), symbol="WWWWW"),
                      spec(signature="W" * 32, headline="", logo=logo_png(), symbol="WWWWW"))
    assert crowded[2] < name[0]
    brand = changed(spec(), spec(member=True))
    big = changed(spec(number="$" + "8" * 24, beside="-1234.5R"), spec())
    assert 700 < big[2] < brand[0], "nor the number into the brand"


@pytest.mark.parametrize("marks", [(), (chart.Mark("Exit", 100.0, NOON, chart.UP, line=False),)], ids=["none", "one"])
def test_an_exit_with_a_price_missing_still_gets_its_chart(marks):
    assert chart.render(spec(marks=marks, joined=True), bars())[:4] == b"\x89PNG"


def test_a_candle_is_red_when_it_closed_below_the_one_before():
    """The house rule: not whether it closed above its own open."""
    b = bars()
    b[-1] = {**b[-1], "o": 96.0, "h": 98.5, "l": 95.5, "c": 98.0}
    was, now = (sum(n for n, c in pixels(chart.render(spec(marks=()), x)).getcolors(1 << 20) if c == chart.DOWN) for x in (bars(), b))
    assert not was and now > 200


def test_volume_is_under_the_candles_and_the_card_copes_without_it():
    from PIL import ImageChops
    full = pixels(chart.render(spec(), bars()))
    without = pixels(chart.render(spec(), [{**b, "v": None} for b in bars()]))
    x0, y0, x1, y1 = chart.PLOT
    top = y1 - round((y1 - y0) * chart.VOLUME)
    assert within(ImageChops.difference(full, without).getbbox(), (x0, top, x1, y1 + 1))


@pytest.mark.parametrize("lo,hi", [(139.2, 140.4), (0.1226, 0.1238), (7354.0, 7412.0), (3.6, 3.9), (99.0, 260.0)])
def test_the_price_scale_uses_round_prices_inside_the_chart(lo, hi):
    levels = chart._scale(lo, hi)
    steps = {round((b - a) / (hi - lo), 6) for a, b in zip(levels, levels[1:])}
    assert 3 <= len(levels) <= 8 and lo <= levels[0] and levels[-1] <= hi + 1e-9 and len(steps) == 1
    digit = f"{levels[1] - levels[0]:.6e}"[:4]
    assert digit in ("1.00", "2.00", "2.50", "5.00"), digit


def test_the_chart_is_above_the_labels():
    """The owner's order: the names, the number, the chart, and the facts along the bottom with air under them."""
    assert 0 < chart.NAME_Y < chart.NUMBER_Y < chart.PLOT[1] < chart.PLOT[3] < chart.LINE_Y < chart.FACTS_Y < chart.H - 40
    assert chart.W / chart.H >= 4 / 3, "Discord's box is 400 x 300"


@pytest.mark.parametrize("junk", [b"", b"not a picture", face_png()[:60], face_png(size=1100)],
                         ids=["none", "junk", "cut short", "huge"])
def test_a_picture_that_cannot_be_used_leaves_the_traders_initial(junk):
    assert changed(spec(face=junk), spec()) is None
    other = changed(spec(face=junk), spec(signature="ZSDR TRADING"))
    assert other[2] > chart.W - chart.M - chart.FACE, "the initial is the trader's own"


def test_the_picture_is_cut_to_a_circle():
    img = pixels(chart.render(spec(face=face_png()), bars()))
    left, top = chart.W - chart.M - chart.FACE, chart.NAME_Y - 22 - chart.FACE // 2
    assert img.getpixel((left + chart.FACE // 2, top + chart.FACE // 2)) == (90, 120, 250)
    assert img.getpixel((left + 2, top + 2)) == chart.BG


def test_a_short_trade_is_drawn_close_up():
    """Three candles into a trade it must be easy to see, not a sliver at the edge of the chart."""
    def candle(n):
        img = pixels(chart.render(far_trade(n, 1, joined=True), bars()))
        return (middle(img, BLUE)[0] - middle(img, chart.GOLD)[0]) / (n - 1)
    assert candle(4) > candle(30) * 1.4


def test_the_traders_own_picture_is_on_the_entry_and_the_exit(desk, monkeypatch):
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda s, b: drawn.append(s) or real(s, b))
    desk.entry()
    desk.exit()
    assert [s.face for s in drawn] == [face_png(), face_png()]
    assert set(desk.faces) == {ta.trader(base())[2]}
    assert [s.joined for s in drawn] == [False, True], "an entry leads nowhere yet"


def test_the_card_says_the_side_and_the_number_and_nothing_twice(desk, monkeypatch):
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda s, b: drawn.append(s) or real(s, b))
    desk.entry(stop="95")
    desk.prices["NVDA"] = 90.0
    ta._warm.clear()
    desk.exit()
    inn, out = drawn
    assert (inn.number, inn.tone, out.number, out.tone) == ("$100.00", chart.UP, "-10.0%", chart.MUTED)
    assert out.number_tone == chart.DOWN and inn.number_tone == chart.INK
    assert [f.label for f in inn.facts] == ["Stop"], "the price is the big number, and what was not said is left out"
    assert out.facts == (), "both prices are on the chart"
    assert inn.marks[0].at and inn.logo == logo_png(), "a new entry has its dot, and the company its logo"
    assert (inn.beside, out.beside) == ("", "-2.0R"), "the result in units of risk, when there was a stop"


@pytest.mark.parametrize("seconds,words", [(20, "0m"), (3600, "1h"), (9900, "2h 45m"), (8 * 86400, "8d"), (8 * 86400 + 7200, "8d 2h")])
def test_how_long_it_was_held(seconds, words):
    assert ta.fmt_held(seconds) == words


def test_a_trim_is_labelled_a_trim_in_both_places(desk, monkeypatch):
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda s, b: drawn.append(s) or real(s, b))
    desk.entry()
    desk.exit(amount="1/2")
    desk.exit()
    assert [(s.headline, s.marks[1].label) for s in drawn[1:]] == [("Trim 1/2 long", "Trim"), ("Exit long", "Exit")]


def test_an_exit_uses_the_picture_the_trader_has_now(desk):
    desk.entry()
    later = command("exit", trade="NVDA")
    later["member"]["avatar"] = "newer"
    reply = desk.send(later)
    now = f"https://cdn.discordapp.com/guilds/{UT_GUILD}/users/1/avatars/newer.png?size=64"
    assert reply["data"]["embeds"][0]["author"]["icon_url"] == now and desk.faces[-1] == now


def test_a_picture_that_is_slow_or_fails_never_costs_the_chart(desk, monkeypatch):
    here = threading.Event()
    monkeypatch.setattr(ta, "FACE_WAIT_S", 0.05)
    monkeypatch.setattr(ta, "fetch_face", lambda url: here.wait(20) or None)
    desk.entry()
    drawn = desk.discord.of("PATCH", image=True)
    assert drawn and not here.is_set(), "the card went out while the picture was still on its way"
    here.set()
    ta._warm.clear()
    monkeypatch.setattr(ta, "fetch_face", lambda url: 1 / 0)
    desk.exit()
    assert len(desk.discord.of("PATCH", image=True)) == 2


def test_pictures_come_only_from_discords_own_host(monkeypatch):
    asked, answer = [], [httpx.Response(200, content=b"png")]
    monkeypatch.setattr(httpx, "get", lambda url, **kw: asked.append(url) or answer[0])
    for url in ("", "http://cdn.discordapp.com/a.png", "https://cdn.discordapp.com.evil.test/a.png", "http://127.0.0.1/a"):
        assert ta.fetch_face(url) is None
    assert not asked
    assert ta.fetch_face("https://cdn.discordapp.com/avatars/1/a.png?size=64") == b"png"
    assert asked == ["https://cdn.discordapp.com/avatars/1/a.png?size=128"], "sharp enough for the card"
    for answer[0] in (httpx.Response(404), httpx.Response(200, content=b"x" * (ta.FACE_MAX_BYTES + 1))):
        assert ta.fetch_face("https://cdn.discordapp.com/avatars/1/a.png?size=64") is None


def test_the_brand_is_on_every_card():
    """The compass: its green is brighter than anything else on a card."""
    def compass(card, place):
        return sum(n for (r, g, b), n in colors(card, place).items() if g > 190 and r < 140 and b < 120)
    for card in (spec(), spec(signature="", number="+9.9%")):
        assert compass(card, OURS) > 100
    assert not compass(spec(member=True), (0, 0, chart.W, chart.H)), "a member's trade is not ours"


def test_a_price_off_the_candles_is_still_on_the_chart():
    img = pixels(chart.render(spec(marks=(chart.Mark("Entry", 1400.0, bars()[-9]["t"], BLUE),)), bars()))
    x, y = middle(img, BLUE)
    assert chart.PLOT[0] < x < chart.PLOT[2] and chart.PLOT[1] - 2 <= y < chart.PLOT[1] + 40, "pinned to the top edge"


@pytest.mark.parametrize("tf,step", [("5", 300), ("15", 900), ("30", 1800), ("60", 3600), ("D", 86400)])
def test_every_timeframe_an_exit_can_need_draws(tf, step):
    old = chart.Mark("Entry", 98.0, NOON - 20 * step)
    assert chart.render(spec(tf=tf, marks=(old, chart.Mark("Exit", 100.0))), bars(step=step))[:4] == b"\x89PNG"


def test_too_few_candles_is_an_error_not_a_blank_picture():
    with pytest.raises(ValueError):
        chart.render(spec(), bars(n=2))


def test_the_window_reaches_back_to_the_entry():
    hours = {0.5: "5", 5: "15", 30: "30", 24 * 6: "60", 24 * 30: "D"}
    assert {h: chart.pick_tf(NOON - h * 3600, NOON, "5") for h in hours} == hours
    assert [chart.pick_tf(NOON - 5 * 3600, NOON, tf) for tf in ("30", "60", "D")] == ["30", "60", "D"], "never a smaller one"
    assert chart.VISIBLE * 5 / 60 > 3 and chart.VISIBLE * 15 / 60 > 9, "each window must hold the longest trade it is for"
    assert chart.VISIBLE / 13 > 3 and chart.VISIBLE / 7 > 5, "3 sessions of 30-minute candles, 5 of hourly ones"


def test_the_log_is_backed_up_and_never_swept():
    from api.services import store_backup, store_retention
    assert any(s.name == "trade_alerts" for s in store_backup.STORES)
    entry = next(r for r in store_retention.REGISTRY if r.name == "trade_alerts")
    assert entry.member_data and not entry.prunes
