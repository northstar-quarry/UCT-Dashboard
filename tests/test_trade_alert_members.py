"""Members posting their own trades in the main chat: allowed only where it was switched on, and never
to be mistaken for a UCT trader's alert."""
import dataclasses
import json

import pytest

from api.services import trade_alert_chart as chart
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.test_trade_alerts import (CONTRIBUTOR, UT_GUILD, VIP, bars, base, buttons, command, desk,  # noqa: F401
                                     is_private)

MAIN = "777"


@pytest.fixture()
def main(desk, monkeypatch):                                                                        # noqa: F811
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "555")
    monkeypatch.setenv("TRADE_ALERT_MEMBER_CHANNEL_IDS", MAIN)
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {})
    desk.prices.update(AMD=100.0, TSLA=100.0)
    return desk


def say(d, name="entry", uid="9", roles=(VIP,), channel=MAIN, **opts):
    return d.send(command(name, uid=uid, roles=roles, channel=channel, **opts))


def test_nothing_changes_until_it_is_switched_on(desk):                                             # noqa: F811
    assert is_private(say(desk, trade="NVDA")) and not store.open_trades(UT_GUILD)


def test_a_member_posts_in_the_main_chat_and_is_marked_as_one(main):
    reply = say(main, trade="nvda stop 95 5%")
    assert not is_private(reply)
    trade, = store.open_trades(UT_GUILD)
    assert trade.member == 1 and (trade.stop, trade.size) == (95.0, "5%")
    assert reply["data"]["embeds"][0]["author"]["name"] == f"{trade.user_name} · Member"
    fill = store.Fill("f", trade.id, 101.0, store.Fraction(1), "", 1.0)
    assert ta.entry_chart(trade).member and ta.exit_chart(trade, fill, "5").member
    say(main, "exit", trade="nvda half 101")
    exits = [c["json"]["embeds"][0]["author"]["name"] for c in main.discord.calls if c["json"].get("embeds")]
    assert exits and all(name.endswith("· Member") for name in exits)


def test_a_member_is_sent_to_the_main_chat_from_anywhere_else(main):
    reply = say(main, channel="555", trade="NVDA")
    assert is_private(reply) and f"<#{MAIN}>" in reply["data"]["content"] and not store.open_trades(UT_GUILD)


def test_a_trader_is_a_trader_in_the_main_chat_too(main):
    reply = say(main, roles=(CONTRIBUTOR,), trade="NVDA")
    assert not is_private(reply) and store.open_trades(UT_GUILD)[0].member == 0
    assert "Member" not in json.dumps(reply)
    elsewhere = say(main, roles=(CONTRIBUTOR,), channel="333", trade="AMD")
    assert is_private(elsewhere) and "<#555>" in elsewhere["data"]["content"]


def test_a_member_never_pings(main, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321,9:4321,*:5555")     # 9 was a trader once
    for name, line in (("entry", "nvda"), ("entry", "nvda"), ("exit", "nvda")):
        reply = say(main, name, trade=line, **({"note": "@everyone <@&4321>"} if name == "entry" else {}))["data"]
        assert reply["allowed_mentions"] == {"parse": []} and not reply["content"]


def test_a_test_on_the_dev_server_pings_nobody(main, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321,*:5555")
    from tests.test_trade_alerts import DEV_GUILD
    reply = main.send(command("entry", guild=DEV_GUILD, trade="NVDA"))["data"]
    assert reply["allowed_mentions"] == {"parse": []} and not reply["content"]


def test_the_traders_board_stays_the_traders(main):
    main.entry("NVDA")
    say(main, trade="AMD")
    say(main, uid="10", trade="TSLA")
    seen = json.dumps(say(main, "trades"))
    assert "NVDA" in seen and "AMD" in seen and "TSLA" not in seen, "the desk's, and their own"
    seen = json.dumps(say(main, "trades", uid="1", roles=(CONTRIBUTOR,)))
    assert "NVDA" in seen and "AMD" not in seen and "TSLA" not in seen
    seen = json.dumps(say(main, "trades", roles=()))
    assert "AMD" in seen and "NVDA" not in seen, "without VIP, only their own"


def test_a_member_has_a_daily_limit_and_a_trader_does_not(main, monkeypatch):
    monkeypatch.setattr(ta, "MEMBER_POSTS", 3)
    say(main, trade="NVDA")
    say(main, trade="NVDA")                             # an add counts too
    say(main, trade="AMD")
    refused = say(main, trade="TSLA")
    assert is_private(refused) and "3 entries in 24 hours" in refused["data"]["content"]
    assert not is_private(say(main, "exit", trade="AMD")), "getting out is never limited"
    assert is_private(say(main, trade="TSLA")), "nor does a closed trade give one back"
    for ticker in ("NVDA", "AMD", "TSLA"):
        assert not is_private(say(main, uid="10", trade=ticker)), "one member's limit is their own"
    assert not is_private(say(main, roles=(CONTRIBUTOR,), trade="TSLA")), "nor does it follow them once they are a trader"
    for ticker in ("NVDA", "AMD", "TSLA", "NVDA"):
        assert not is_private(say(main, uid="1", roles=(CONTRIBUTOR,), trade=ticker))


def test_the_limit_holds_for_the_add_form(main, monkeypatch):
    monkeypatch.setattr(ta, "MEMBER_POSTS", 1)
    say(main, trade="NVDA")
    trade, = store.open_trades(UT_GUILD)
    form = {**base("9", (VIP,), channel=MAIN), "type": 5, "data": {"custom_id": f"ta|add|{trade.id}|9", "components": []}}
    assert is_private(main.send(form)) and not store.open_trades(UT_GUILD)[0].adds


def test_the_picker_helps_a_member_only_where_they_can_post(main):
    def picks(channel):
        data = {"name": "entry", "options": [{"name": "trade", "type": 3, "value": "nvda stop 95", "focused": True}]}
        return main.send({**base("9", (VIP,), channel=channel), "type": 4, "data": data})["data"]["choices"]
    assert picks(MAIN) and not picks("555")


def test_the_picture_says_whose_trade_it_is():
    spec = chart.Spec(symbol="NVDA", headline="Long", signature="Sam")
    ours, theirs = (chart.render(dataclasses.replace(spec, member=m), bars(90)) for m in (False, True))
    assert ours != theirs


def test_the_dev_server_has_no_channel_list(main):
    from tests.test_trade_alerts import DEV_GUILD
    assert not is_private(main.send(command("entry", guild=DEV_GUILD, channel="1", roles=(), trade="NVDA")))
