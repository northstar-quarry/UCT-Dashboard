"""Updates on a trade that is still on (owner request 2026-12-30): a trader says how it is going, whenever they like.

What these hold down: nothing is posted until the trader sends the form; the card tells the truth about a trade that
is still on; followers are pinged for a new stop and for nothing else; Undo leaves the trade exactly as it was.
"""
from __future__ import annotations

import json
from fractions import Fraction

import pytest

from api.services import trade_alert_chart as chart
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_adds import press
from tests.test_trade_alert_adds import trade as share
from tests.test_trade_alert_members import MAIN, main, say  # noqa: F401
from tests.test_trade_alert_options import card, row, vendor  # noqa: F401
from tests.test_trade_alert_watch import at, dm_press, in_dm, live, messages  # noqa: F401
from tests.test_trade_alerts import CONTRIBUTOR, VIP, base, buttons, desk, is_private, undo_button  # noqa: F401

CALL = "O:NVDA270115C00145000"


@pytest.fixture()
def d(desk, monkeypatch):                                                                          # noqa: F811
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321")
    return desk


def enter(d, **opts):
    """An entry at $100, and then the stock is at $110."""
    alert = d.entry(**{"stop": "95", "size": "5%", **opts})["data"]
    d.prices["NVDA"] = 110.0
    d.discord.calls.clear()
    ta._warm.clear()
    return alert


def update(d, alert, stop="", note="", uid="1", **over):
    return press(d, buttons(alert)["Update"], {"stop": stop, "note": note}, uid, **over)


def held():
    return store.open_trades(UT_GUILD)[0]


def receipt(d):
    return [c for c in d.discord.of("POST") if c["json"].get("components")][-1]["json"]


def pictures(d):
    return [c["json"]["embeds"][0] for c in d.discord.of("PATCH", image=True)]


# ── the card ─────────────────────────────────────────────────────────────────

def test_a_note_posts_how_the_trade_is_doing_and_pings_nobody(d):
    said = update(d, enter(d), note="holding for 150")
    assert said["type"] == 4 and "flags" not in said["data"], "it is a new public card"
    now = card(said)
    assert now["title"] == "Update · Long $NVDA" and now["author"]["name"] == "TSDR TRADING"
    lines = now["description"].split("\n")
    assert lines[0] == "Now @ $110.00 · +10.0% · +2.0R" and lines[1] == "Entry @ $100.00"
    assert lines[2:] == ["Stop $95.00 (-5.0%)", "holding for 150", f"[See the entry]({ta.message_link(held())})"]
    assert said["data"]["allowed_mentions"] == {"parse": []} and not said["data"]["content"]
    assert held().stop == 95 and held().remaining == 1 and "components" not in said["data"]
    assert [e["title"] for e in pictures(d)] == ["Update · Long $NVDA"], "with its chart, and the entry is left alone"


def test_a_new_stop_pings_and_moves_the_stop_everywhere(d):
    said = update(d, enter(d), stop="105")
    assert "**New stop** $105.00 (+5.0%)" in card(said)["description"]
    assert said["data"]["content"] == "<@&4321> Update · Long $NVDA: stop moved to $105.00"
    assert said["data"]["allowed_mentions"] == {"parse": [], "roles": ["4321"]}
    assert (held().stop, held().first_stop) == (105, 95), "and what was risked stays what it was"
    assert "Stop $105.00" in next(e for e in pictures(d) if e["title"] == "Long $NVDA")["description"]


@pytest.mark.parametrize("typed", ["breakeven", "Break even", "b/e", "BE", "my entry"])
def test_breakeven_is_what_it_cost(d, typed):
    assert "**New stop** $100.00 (break even)" in card(update(d, enter(d), stop=typed))["description"] and held().stop == 100


def test_breakeven_after_an_add_is_the_average(d):
    alert = enter(d)
    d.entry(price="120")
    d.prices["NVDA"] = 130.0
    ta._warm.clear()
    now = card(update(d, alert, stop="breakeven"))["description"]
    assert held().stop == pytest.approx(held().average, abs=0.01) == 110
    assert "Average @ $110.00" in now and "**New stop** $110.00 (break even)" in now


def test_a_blank_form_says_how_it_is_going(d):
    said = update(d, enter(d))
    assert "Now @ $110.00" in card(said)["description"] and not said["data"]["content"] and held().stop == 95


def test_the_same_stop_again_is_not_a_new_one(d):
    said = update(d, enter(d), stop="95")
    assert "\nStop $95.00" in card(said)["description"] and not said["data"]["content"]
    assert not store.updates_of(held().id)[0].moved


def test_after_a_trim_it_says_what_is_left(d):
    alert = enter(d)
    d.exit(amount="1/3")
    assert "2/3 still on" in card(update(d, alert))["description"]


def test_a_losing_trade_is_red_and_says_so(d):
    alert = enter(d)
    d.prices["NVDA"] = 97.0
    now = card(update(d, alert))
    assert now["color"] == ta.RED and now["description"].startswith("Now @ $97.00 · -3.0% · -0.6R")


def test_the_picture():
    t = share(stop=105.0, first_stop=95.0)
    news = store.Update("u", "t1", 110.0, "", 105.0, "", "[]", t.opened_at + 3 * 86400)
    spec = ta.update_chart(t, news, "D")
    assert (spec.headline, spec.number, spec.number_tone, spec.beside) == ("Update long", "+10.0%", chart.UP, "+2.0R")
    assert spec.joined and spec.tone == chart.MUTED
    assert [(f.label, f.value, f.hint) for f in spec.facts] == [
        ("Stop", "$105.00", "locks in 5.0%"), ("Size", "5%", "of account")]
    assert [(m.label, m.price) for m in spec.marks] == [("Entry", 100.0), ("Now", 110.0), ("Stop", 105.0)]
    risk = ta.update_chart(share(stop=99.0, first_stop=95.0), news, "D").facts[0]
    assert risk.hint == "10.0% away", "how far the price now is from it, not the price paid"
    assert ta.update_chart(share(stop=None), news, "D").facts[0].value == ""
    trimmed = share(fills=(store.Fill("f", "t1", 105.0, Fraction(1, 3), "", t.opened_at + 60),))
    assert [(f.label, f.value) for f in ta.update_chart(trimmed, news, "D").facts][-1] == ("Still on", "2/3")


# ── what is refused ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("stop,says", [("111", "already past a stop"), ("soon", "")])
def test_a_stop_that_cannot_be_posts_nothing(d, stop, says):
    said = update(d, enter(d), stop=stop)
    assert is_private(said) and says in said["data"]["content"] and "changed" not in said["data"]["content"]
    assert held().stop == 95 and not store.updates_of(held().id) and not d.discord.calls


def test_without_a_price_nothing_is_posted(d):
    alert = enter(d)
    d.prices["NVDA"] = None
    said = update(d, alert, note="still in")
    assert is_private(said) and "Nothing was posted" in said["data"]["content"] and not store.updates_of(held().id)


def test_it_is_the_traders_own_and_only_while_the_trade_is_on(d):
    alert = enter(d)
    assert "Only the trader who posted this" in d.press(buttons(alert)["Update"], uid="2")["data"]["content"]
    form = d.press(buttons(alert)["Update"])
    assert form["type"] == 9 and "Long $NVDA" in form["data"]["title"]
    no_role = d.send({**base(roles=(VIP,)), "type": 3, "data": {"custom_id": buttons(alert)["Update"]["custom_id"]}})
    assert is_private(no_role) and "posted by UCT traders" in no_role["data"]["content"]
    d.exit()
    assert "already closed" in update(d, alert)["data"]["content"]
    late = d.send({**base(), "type": 5, "data": {"custom_id": form["data"]["custom_id"], "components": []}})
    assert is_private(late) and "closed" in late["data"]["content"]


def test_a_stop_typed_in_the_note_is_asked_about(d):
    alert = enter(d)
    assert "public" not in str(update(d, alert, note="stop to breakeven")) and held().stop == 95
    assert receipt(d)["content"].startswith("**Check the stop:**") and "it is still $95.00" in receipt(d)["content"]
    for note, stop in (("stop to breakeven", "breakeven"), ("nonstop buyers", "")):
        update(d, alert, stop, note)
        assert receipt(d)["content"].startswith("Posted."), note


# ── undo, and another timeframe ──────────────────────────────────────────────

def test_undo_takes_it_down_and_puts_the_stop_back(d):
    alert = enter(d)
    before = held()
    update(d, alert, stop="105", note="up we go")
    undo = undo_button(d)
    d.discord.calls.clear()
    said = d.press(undo)["data"]["content"]
    assert said == "Undone. The update on your $NVDA trade is down. Its stop is $95.00."
    assert held() == before and not store.updates_of(before.id) and d.discord.of("DELETE")
    assert "Stop $95.00" in pictures(d)[-1]["description"], "the entry's card goes back too"
    assert "already gone" in d.press(undo)["data"]["content"]


def test_undo_keeps_a_stop_that_has_moved_since(d):
    alert = enter(d)
    update(d, alert, stop="102")
    undo = undo_button(d)
    store.move_stop(held().id, "1", 105.0)
    assert "Its stop is $105.00." in d.press(undo)["data"]["content"] and held().stop == 105


def test_undoing_a_note_leaves_the_stop_out_of_it(d):
    update(d, enter(d), note="hm")
    undo = undo_button(d)
    d.discord.calls.clear()
    assert d.press(undo)["data"]["content"] == "Undone. The update on your $NVDA trade is down."
    assert d.discord.of("DELETE") and not d.discord.of("PATCH", image=True)


def test_a_stop_that_was_reached_stays_told_after_an_undo(desk):                                   # noqa: F811
    desk.entry(stop="95")
    t = held()
    assert store.claim_stop_hit(t, 94.0, t.opened_at + 60)
    _, news = store.post_update(t.id, "1", price=94.0, stop=(90.0, ""))
    assert held().stop_hit_at is None, "a new stop is watched afresh"
    store.undo_update(news.id, "1")
    assert held().stop_hit_at == t.opened_at + 60


def test_undoing_the_entry_takes_its_updates_along(d):
    d.discord.calls.clear()
    alert = d.entry(stop="95")["data"]
    gone, undo = held(), undo_button(d)
    update(d, alert, note="a")
    update(d, alert, note="b")
    d.discord.calls.clear()
    assert "Undone" in d.press(undo)["data"]["content"]
    assert not store.updates_of(gone.id) and store.get(gone.id) is None and len(d.discord.of("DELETE")) == 3


def test_another_timeframe_still_tells_that_update(d):
    alert = enter(d)
    update(d, alert, stop="105", note="first")
    note, stop = receipt(d), held().stop
    assert list(buttons(note)) == ["Daily", "1 hour", "30 min", "5 min", "Undo"] and stop == 105
    d.prices["NVDA"] = 150.0
    ta._warm.clear()
    store.move_stop(held().id, "1", 140.0)
    d.exit(amount="1/2", price="150")
    d.discord.calls.clear()
    done = d.send({**base(), "type": 3, "message": {"id": "9", **note},
                   "data": {"custom_id": buttons(note)["30 min"]["custom_id"], "component_type": 2}})
    again, = d.discord.calls
    text = again["json"]["embeds"][0]["description"]
    assert done["type"] == 7 and again["image"] and "Now @ $110.00" in text and "$105.00 (+5.0%)" in text
    assert "still on" not in text and "4321" not in json.dumps(again["json"]), "as it was then, and nobody is pinged again"


# ── options ──────────────────────────────────────────────────────────────────

def option(d, v, now=(3.50, 3.60), **opts):
    """The $145 call bought at $2.35, with the stock at $140; then `now` is its market and the stock is at $144."""
    alert = d.entry(contract="145c 1/15", size="2%", **opts)["data"]
    v.rows, d.prices["NVDA"] = [row(CALL, *now)], 144.0
    d.discord.calls.clear()
    ta._warm.clear()
    return alert


def test_an_option_is_told_in_its_own_price(d, vendor, monkeypatch):                               # noqa: F811
    alert, specs, draw = option(d, vendor, stop="50%"), [], ta._picture
    monkeypatch.setattr(ta, "_picture", lambda spec, *rest: specs.append(spec) or draw(spec, *rest))
    said = update(d, alert, stop="breakeven", note="risk free")
    text = card(said)["description"]
    assert card(said)["title"] == "Update · $NVDA $145 calls · Jan 15"
    assert "Now @ $3.55 · +51.1% · +1.0R" in text and "**New stop** $2.35 on the call (break even)" in text
    assert (held().stop, held().stop_on) == (2.35, store.ON_OPTION)
    drawn, entry = pictures(d)
    assert "NVDA $140.00 → $144.00" in drawn["description"] and "Stop $2.35 on the call (break even)" in entry["description"]
    spec = specs[0]
    assert [(m.label, m.price) for m in spec.marks] == [("NVDA", 140.0), ("NVDA", 144.0)], "no option price on the stock's chart"
    assert spec.headline == "Update $145 call · Jan 15"
    assert [(f.label, f.value) for f in spec.facts][:2] == [("Entry", "$2.35"), ("Now", "$3.55")], "its own prices are nowhere else on the picture"


def test_an_options_stop_on_the_stock_says_so(d, vendor):                                          # noqa: F811
    text = card(update(d, option(d, vendor), stop="138"))["description"]
    assert "**New stop** NVDA at $138.00" in text and "%)" not in text.split("**New stop**")[1]
    assert (held().stop, held().stop_on) == (138.0, "")


def test_breakeven_on_an_option_that_is_under_water_is_refused(d, vendor):                         # noqa: F811
    said = update(d, option(d, vendor, now=(1.50, 1.60)), stop="breakeven")
    assert is_private(said) and "already past a stop at $2.35" in said["data"]["content"] and held().stop is None


def test_an_expired_option_asks_for_its_exit(d, vendor, monkeypatch):                              # noqa: F811
    alert = option(d, vendor)
    monkeypatch.setattr(ta.time, "time", lambda: at(12) + 30 * 86400)
    assert "has expired" in update(d, alert)["data"]["content"] and not store.updates_of(held().id)


# ── members ──────────────────────────────────────────────────────────────────

def test_a_member_never_pings_and_cannot_flood_the_chat(main, monkeypatch):                        # noqa: F811
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321,9:4321,*:5555")
    alert = say(main, trade="nvda stop 95")["data"]
    main.prices["NVDA"] = 110.0
    ta._warm.clear()
    over = dict(member=base("9", (VIP,))["member"], channel_id=MAIN)

    def post(**values):
        opened = main.send({**base("9", (VIP,), channel=MAIN), "type": 3,
                            "data": {"custom_id": buttons(alert)["Update"]["custom_id"]}})
        return main.send({**base("9", (VIP,), channel=MAIN), **over, "type": 5, "data": {
            "custom_id": opened["data"]["custom_id"], "components": [
                {"type": 1, "components": [{"type": 4, "custom_id": k, "value": v}]} for k, v in values.items()]}})
    first = post(stop="105")["data"]
    assert first["allowed_mentions"] == {"parse": []} and "<@&" not in first["content"] and held().stop == 105
    assert first["embeds"][0]["author"]["name"].endswith("· Member")
    for _ in range(ta.MEMBER_POSTS - 1):
        assert not is_private(post(note="still in"))
    assert is_private(refused := post(note="again")) and "24 hours" in refused["data"]["content"]
    assert len(store.updates_of(held().id)) == ta.MEMBER_POSTS


# ── after the close ──────────────────────────────────────────────────────────

def test_the_evening_note_offers_an_update_and_posts_only_what_is_sent(live, vendor, monkeypatch):  # noqa: F811
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321")
    live.v.rows = [row("O:NVDA261231C00145000", 0.20, 0.24)]
    card(live.entry(contract="145c 12/31"))
    card(live.entry("ANTD", stop="3.50"))
    live.now = at(15, day=31)
    note = messages(live.look(at(16, 6, day=31)))[-1]["json"]
    close, say_it = [r["components"][0] for r in note["components"]]
    assert (close["placeholder"], say_it["placeholder"]) == ("Post an exit for one of these", "Post an update on one of these")
    assert len(close["options"]) == 2 and len(say_it["options"]) == 1, "an expired option has nothing to update"
    live.discord.calls.clear()
    live.prices["ANTD"] = 4.114
    ta._warm.clear()
    form = live.send(in_dm(type=3, data={"custom_id": say_it["custom_id"], "values": [say_it["options"][0]["value"]]}))
    assert form["type"] == 9 and "Update" in form["data"]["title"] and "$ANTD" in form["data"]["title"]
    assert not live.discord.calls, "nothing is posted by opening it"
    said = live.send(in_dm(type=5, data={"custom_id": form["data"]["custom_id"], "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": "stop", "value": "3.74"}]},
        {"type": 1, "components": [{"type": 4, "custom_id": "note", "value": "still like it"}]}]}))
    assert is_private(said) and "+10.0%" in said["data"]["content"] and "<#555>" in said["data"]["content"]
    posted, = [c["json"] for c in live.discord.of("POST") if c["path"].endswith("/channels/555/messages")]
    assert "still like it" in posted["embeds"][0]["description"] and posted["allowed_mentions"]["roles"] == ["4321"]
    antd = next(t for t in store.open_trades(UT_GUILD) if t.instrument == "ANTD")
    assert antd.stop == 3.74
    live.discord.calls.clear()
    undone = live.send(in_dm(type=3, message={"id": "900", **said["data"]},
                             data={"custom_id": buttons(said["data"])["Undo"]["custom_id"]}))
    assert "Undone" in undone["data"]["content"] and live.discord.of("DELETE")[0]["path"].endswith("/channels/555/messages/777")
    assert store.get(antd.id).stop == 3.5


def test_with_only_expired_options_there_is_nothing_to_update(live, vendor):                       # noqa: F811
    live.v.rows = [row("O:NVDA261231C00145000", 0.20, 0.24)]
    card(live.entry(contract="145c 12/31"))
    live.now = at(15, day=31)
    note = messages(live.look(at(16, 6, day=31)))[-1]["json"]
    assert [r["components"][0]["placeholder"] for r in note["components"]] == ["Post an exit for one of these"]


# ── the form ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("kw,label", [
    (dict(stop=95.0), "New stop (blank keeps $95.00)"), (dict(stop=None), "Stop"),
    (dict(stop=12345.67, stop_on="option", contract=CALL), None)])
def test_the_form_fits_discord_and_says_what_blank_means(kw, label):
    form = ta.modal("update", "t1", "9" * 20, "x" * 200, share(**kw))["data"]
    stop, note = [r["components"][0] for r in form["components"]]
    assert (stop["custom_id"], note["custom_id"]) == ("stop", "note") and not stop["required"] and not note["required"]
    assert all(len(b["label"]) <= 45 and len(b["placeholder"]) <= 100 for b in (stop, note)) and len(form["title"]) <= 45
    assert label is None or stop["label"] == label
    assert not stop.get("value"), "a stop filled in for them would be sent back as theirs"
