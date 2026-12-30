"""One person's page: /trades who:@Sam, a trader or a member, with what their closed trades did.

What is held here: a record cannot be made to look better than it was (a typed price, an undo, a loser left
open), its numbers are the ones a trader would work out by hand, and only who may see the trades sees it.
"""
import json
import time
from fractions import Fraction

import pytest

from api.services import trade_alert_record as record
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from api.services.trade_alert_store import Add, Fill, Trade
from tests.test_trade_alert_timeframes import READS, UT_GUILD, VIP, WRITES, choose
from tests.test_trade_alerts import base, command, desk, is_private, undo_button  # noqa: F401


@pytest.fixture()
def d(desk, monkeypatch):                                                                          # noqa: F811
    """555 is where members post, 556 where the traders do."""
    monkeypatch.setenv("TRADE_ALERT_MEMBER_CHANNEL_IDS", "555")
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "556")
    desk.prices.update(AMD=50.0, TSLA=200.0)
    return desk


def member(d, name, line, uid="9"):
    return d.send(command(name, uid=uid, roles=(VIP,), trade=line))


def look(d, who, uid="9", roles=(VIP,), perms=READS, channel="555", **resolved):
    said = command("trades", uid=uid, roles=roles, channel=channel, who=who)
    said["member"]["permissions"] = perms
    said["data"]["resolved"] = resolved
    return d.send(said)


def words(reply):
    return reply["data"]["embeds"][0]["description"]


def closed(entry=100.0, out=110.0, stop=None, sign=1, contract="", at=0.0, **more):
    t = Trade(id="t", guild_id="g", channel_id="c", user_id="9", user_name="Sam", avatar_url="", ticker="NVDA", instrument="NVDA",
              side="long" if sign > 0 else "short", sign=sign, entry=entry, stop=stop, size="", note="", opened_at=at,
              closed_at=at + 60, contract=contract, **more)
    return t if t.fills else store.replace(t, fills=(Fill("f", "t", out, Fraction(1), "", at + 60),))


# ── the numbers ──────────────────────────────────────────────────────────────

def test_a_result_is_what_a_trader_works_out_by_hand():
    one = record.result(closed(100.0, 110.0, stop=95.0))
    assert one.pct == pytest.approx(10) and one.r == pytest.approx(2) and not one.moved
    short = record.result(closed(100.0, 90.0, stop=104.0, sign=-1))
    assert short.pct == pytest.approx(10) and short.r == pytest.approx(2.5)
    halves = (Fill("a", "t", 110.0, Fraction(1, 2), "", 10), Fill("b", "t", 95.0, Fraction(1, 2), "", 20))
    both = record.result(closed(100.0, stop=95.0, fills=halves))
    assert both.pct == pytest.approx(2.5) and both.r == pytest.approx(0.5), "half made 2R, half lost 1R"
    added = record.result(closed(100.0, stop=95.0, adds=(Add("x", "t", 120.0, "", "", 5),),
                                 fills=(Fill("a", "t", 121.0, Fraction(1), "", 10),)))
    assert added.pct == pytest.approx(10) and added.r == pytest.approx(11 / 5), "two shares at 110 on average"
    assert record.result(closed(100.0, 110.0)).r is None, "no stop, no R"
    assert record.result(closed(20.0, 30.0, stop=15.0, contract="NVDA270115C00145000")).r is None, "its stop is the stock's"


def test_the_summary_adds_them_up():
    some = [record.result(closed(100.0, out, stop=stop)) for out, stop in
            ((110.0, 95.0), (104.0, None), (97.0, 95.0), (100.0, 95.0))]
    s = record.summary(some)
    assert (s.closed, s.up, s.down, s.with_stop) == (4, 2, 1, 3), "nothing made is flat"
    assert s.win_rate == pytest.approx(50) and s.average == pytest.approx((10 + 4 - 3) / 4)
    assert s.average_up == pytest.approx(7) and s.average_down == pytest.approx(-3)
    assert s.r == pytest.approx((2 - 0.6) / 3), "a flat one is 0R, not left out"


@pytest.mark.parametrize("sign,entry,entry_market,out,out_market,pct", [
    (1, 90.0, 100.0, 110.0, 110.0, 10), (1, 100.0, 100.0, 120.0, 110.0, 10),        # a better price is the market's
    (1, 105.0, 100.0, 110.0, 120.0, 100 * 5 / 105),                                 # a worse one is theirs
    (1, 99.5, 100.0, 110.0, 109.5, 100 * 10.5 / 99.5),                              # and so is a fill close by
    (1, 90.0, None, 110.0, None, 100 * 20 / 90),                                    # nothing to measure it by
    (-1, 110.0, 100.0, 90.0, 90.0, 10), (-1, 100.0, 100.0, 80.0, 90.0, 10), (-1, 95.0, 100.0, 90.0, 80.0, 100 * 5 / 95)])
def test_a_price_better_than_the_market_is_not_counted(sign, entry, entry_market, out, out_market, pct):
    t = closed(entry, sign=sign, market=entry_market, fills=(Fill("f", "t", out, Fraction(1), "", 60, market=out_market),))
    assert record.result(t).pct == pytest.approx(pct)
    assert record.result(t).moved == (pct == 10)


def test_an_add_is_measured_too_and_an_option_has_a_wider_spread():
    t = closed(100.0, adds=(Add("x", "t", 50.0, "", "", 5, market=100.0),), fills=(Fill("a", "t", 110.0, Fraction(1), "", 10),))
    assert record.result(t).pct == pytest.approx(10) and record.result(t).moved
    option = dict(contract="NVDA270115C00145000", fills=(Fill("f", "t", 3.0, Fraction(1), "", 60),))
    assert record.result(closed(1.90, market=2.0, **option)).pct == pytest.approx(100 * 1.1 / 1.9)
    assert record.result(closed(1.50, market=2.0, **option)).pct == pytest.approx(50)


# ── what the log keeps for it ────────────────────────────────────────────────

def test_the_market_is_kept_with_every_alert(d):
    member(d, "entry", "nvda 90 5%")
    d.prices["NVDA"] = 102.0
    ta._warm.clear()
    member(d, "entry", "nvda 80 5%")
    d.prices["NVDA"] = 104.0
    ta._warm.clear()
    member(d, "exit", "nvda 200")
    t, = store.trades_of(UT_GUILD, "9")
    assert (t.market, t.adds[0].market, t.fills[0].market) == (100.0, 102.0, 104.0)
    assert (t.entry, t.adds[0].price, t.fills[0].price) == (90.0, 80.0, 200.0), "the alerts say what was typed"


def test_no_market_price_is_no_reason_to_lose_the_alert(d, monkeypatch):
    monkeypatch.setattr(ta, "quote", lambda s: ta._IO.submit(lambda: 1 / 0))
    assert not is_private(member(d, "entry", "nvda 90"))
    assert store.trades_of(UT_GUILD, "9")[0].market is None and store.trades_of(UT_GUILD, "9")[0].message_id


@pytest.mark.parametrize("line,name", [("nvda", "entry"), ("nvda half", "exit"), ("nvda 5%", "entry")])
def test_a_member_cannot_undo_a_loss(d, monkeypatch, line, name):
    if line != "nvda":
        member(d, "entry", "nvda")
    member(d, name, line)
    before, button, now = store.trades_of(UT_GUILD, "9"), undo_button(d), time.time()
    monkeypatch.setattr(store.time, "time", lambda: now + store.CORRECTION_S + 5)
    refused = d.send({**base("9", (VIP,)), "type": 3, "data": {"custom_id": button["custom_id"]}})
    assert "stays in your record" in json.dumps(refused) and store.trades_of(UT_GUILD, "9") == before
    monkeypatch.setattr(store.time, "time", lambda: now + store.CORRECTION_S - 60)
    d.send({**base("9", (VIP,)), "type": 3, "data": {"custom_id": button["custom_id"]}})
    assert store.trades_of(UT_GUILD, "9") != before, "a slip is taken back"


def test_a_trader_can_still_take_an_alert_down(d, monkeypatch):
    d.send(command("entry", trade="nvda", channel="556"))
    now = time.time()
    monkeypatch.setattr(store.time, "time", lambda: now + 24 * 3600)
    d.press(undo_button(d))
    assert not store.trades_of(UT_GUILD, "1")


# ── the page ─────────────────────────────────────────────────────────────────

def test_a_members_page(d):
    member(d, "entry", "nvda stop 95")
    d.prices["NVDA"] = 110.0
    ta._warm.clear()
    member(d, "exit", "nvda")
    member(d, "entry", "amd")
    page = look(d, "9", uid="7")
    text = words(page)
    assert is_private(page), "this one may not write here"
    assert text.startswith("**Trader 9** · Member · 1 open\n") and "Long $AMD" in text.split("**Record**")[0]
    assert "Shares: 1 closed, 1 up, 0 down" in text and "Win rate and averages show from 5" in text and "Win rate **" not in text
    last = text.split("**Last closed**\n")[1]
    assert last.startswith("[Long $NVDA](https://discord.com/channels/") and "**+10.0% · +2.0R**" in last
    assert page["data"]["embeds"][0]["thumbnail"]["url"].startswith("https://cdn.discordapp.com/")
    assert "Prices at" in page["data"]["embeds"][0]["footer"]["text"] and page["data"]["allowed_mentions"] == {"parse": []}


def test_a_better_price_is_said_and_not_counted(d):
    member(d, "entry", "nvda 50")
    member(d, "exit", "nvda")
    text = words(look(d, "9"))
    assert "0 up, 0 down, 1 flat" in text and "**0.0%** \\*" in text and "\\* 1 is measured at the market's price" in text
    assert text.startswith("**Trader 9** · Member · nothing open")


def test_from_five_on_it_has_averages_and_options_are_apart(d):
    now = time.time()

    def log(name, out, **trade):
        store.add(store.replace(closed(out=out, **trade), id=name, guild_id=UT_GUILD, fills=(), closed_at=None))
        store.exit_trade(name, "9", price=out, fraction=None, at=trade["at"] + 60)
    for i, out in enumerate((110.0, 106.0, 98.0, 105.0, 95.0)):
        log(f"s{i}", out, stop=95.0 if i else None, at=now - 900 + i)
    text = words(look(d, "9"))
    assert "Shares: 5 closed, 3 up, 2 down\nWin rate **60%** · average **+2.8%** · **+0.2R** on the 4 with a stop" in text
    assert "Average win +7.0% · average loss -3.5%" in text and "show from" not in text and "Options" not in text
    last = text.split("**Last closed**")[1]
    assert last.index("-5.0%") < last.index("+5.0%") < last.index("+10.0%"), "the last one closed is first"
    log("o", 4.0, entry=2.0, contract="NVDA270115C00145000", at=now)
    text = words(look(d, "9"))
    assert "Options: 1 closed, 1 up, 0 down" in text and "average **+2.8%**" in text, "+100% is no part of the shares' average"
    assert text.split("**Last closed**\n")[1].count("\n") == ta.LAST_CLOSED - 1


# ── who sees it, and where ───────────────────────────────────────────────────

def test_only_who_may_see_the_trades_sees_a_page(d):
    member(d, "entry", "amd")
    refused = look(d, "9", uid="8", roles=())
    assert is_private(refused) and "VIP" in refused["data"]["content"] and "AMD" not in json.dumps(refused)
    assert "AMD" in words(look(d, "9", uid="9", roles=())), "your own is yours to see"
    for perms, channel, private_ in ((WRITES, "555", False), (READS, "555", True), (WRITES, "700", True), (WRITES, "556", False)):
        page = look(d, "9", uid="7", perms=perms, channel=channel)
        assert is_private(page) == private_ and "AMD" in words(page)


def test_somebody_without_a_trade_is_said_by_name(d):
    none = look(d, "77", perms=WRITES, members={"77": {"nick": "**Sam** @everyone"}}, users={"77": {"username": "sam"}})
    assert is_private(none) and none["data"]["content"] == "Sam everyone has not posted a trade here yet."
    assert "sam2 has not" in look(d, "77", users={"77": {"username": "sam2"}})["data"]["content"]
    assert "That person has not" in look(d, "77")["data"]["content"]


def test_the_menu_leads_to_a_page_and_back(d):
    d.send(command("entry", trade="nvda", channel="556"))
    member(d, "entry", "amd")
    page = look(d, "9", uid="7", perms=WRITES)
    menu = page["data"]["components"][0]["components"][0]
    assert [o["value"] for o in menu["options"]] == ["all", "1"], "members are looked up by name, not listed"
    trader = choose(d, {**page["data"], "flags": 0}, "1", uid="7", roles=(VIP,))
    assert trader["type"] == 7 and words(trader).startswith("**TSDR TRADING** · 1 open")
    assert "No closed trades yet" in words(trader)
    back = choose(d, {**trader["data"], "flags": 0}, "all", uid="7", roles=(VIP,))
    assert "AMD" not in json.dumps(back) and back["data"]["embeds"][0]["title"] == "Open trades · 1"


def test_the_box_is_a_person_and_optional():
    trades = next(c for c in ta.build_trade_commands() if c["name"] == "trades")
    who, = trades["options"]
    assert (who["name"], who["type"], who.get("required", False)) == ("who", 6, False)
