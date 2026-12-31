"""Adding to a trade (owner request 2026-12-29): one trade, one average price, however it was bought.

What these hold down: the average is the one a broker shows; an add never rewrites a result already
posted; a stop that follows a trade into profit does not change the R it is measured in.
"""
from __future__ import annotations

import datetime as dt
from fractions import Fraction

import pytest

from api.services import trade_alert_chart as chart
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_options import card, row, vendor  # noqa: F401
from tests.test_trade_alerts import base, buttons, desk, is_private, undo_button  # noqa: F401


def press(desk, button, values=None, uid="1", **over):                                             # noqa: F811
    """A form opened from a button and sent with `values`."""
    form = desk.press(button, uid)
    if form["type"] != 9:
        return form
    return desk.send({**base(uid), "type": 5, **over, "data": {"custom_id": form["data"]["custom_id"], "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": k, "value": v}]} for k, v in (values or {}).items()]}})


def trade(**kw):
    t0 = 1_798_560_000.0
    return store.Trade(**{**dict(id="t1", guild_id="1", channel_id="2", user_id="1", user_name="T", avatar_url="",
                                 ticker="NVDA", instrument="NVDA", side="long", sign=1, entry=100.0, stop=95.0, size="5%",
                                 note="", opened_at=t0), **kw})


def more(price, size="", at=1.0):
    return store.Add(f"a{at}", "t1", price, size, "", 1_798_560_000.0 + at)


def sold(price, fraction, at=2.0):
    return store.Fill(f"f{at}", "t1", price, Fraction(fraction), "", 1_798_560_000.0 + at)


# ── the average, and the results measured from it ────────────────────────────

@pytest.mark.parametrize("first,adds,average", [
    ("5%", [(110, "5%")], 104.7619),            # equal money buys fewer shares at the higher price
    ("5%", [(110, "2.5%")], 103.1250),
    ("5%", [(110, "5%"), (90, "5%")], 99.3311),
    ("", [(110, "")], 105.0),                    # no sizes: the same number of shares each time
    ("5%", [(110, "half")], 105.0), ("<5%", [(110, "5%")], 105.0)])
def test_the_average_price(first, adds, average):
    t = trade(size=first, adds=tuple(more(p, s, i + 1.0) for i, (p, s) in enumerate(adds)))
    assert t.average == pytest.approx(average, abs=1e-3)


def test_a_result_already_posted_is_not_changed_by_a_later_add():
    half = trade(fills=(sold(120, "1/2", 1.0),))
    assert half.realized_pct() == pytest.approx(20)
    then = trade(fills=(sold(120, "1/2", 1.0),), adds=(more(130, "5%", 2.0),))
    assert then.realized_pct() == pytest.approx(20), "that half was sold before the add"
    assert then.average == pytest.approx((100 * .5 + 130 * 100 / 130) / (.5 + 100 / 130), abs=1e-6)


def test_the_whole_trade_is_weighed_by_what_the_shares_cost():
    t = trade(size="", adds=(more(200, "", 1.0),), fills=(sold(150, "1/2", 2.0), sold(300, "1/2", 3.0)))
    assert t.average == 150 and not t.remaining
    assert t.realized_pct() == pytest.approx(50)
    t = trade(size="", fills=(sold(110, "1/2", 1.0), sold(300, "1", 3.0)), adds=(more(200, "", 2.0),))
    # half a share-lot that cost 100 made 10%; then 1.5 lots that cost 166.67 each made 80%
    assert t.realized_pct() == pytest.approx((50 * 10 + 250 * 80) / 300)


def test_a_third_is_a_third_of_everything_bought():
    t = trade(size="", adds=(more(110, "", 1.0),), fills=tuple(sold(120, "1/3", i) for i in (2.0, 3.0, 4.0)))
    assert t.remaining == 0
    assert trade(size="", adds=(more(110, "", 1.0),), fills=(sold(120, "1/3"),)).remaining == Fraction(2, 3)


def test_r_is_measured_in_the_risk_first_taken():
    t = trade(stop=95.0, first_stop=95.0)
    assert t.r_multiple(110) == pytest.approx(2)
    assert trade(stop=104.0, first_stop=95.0).r_multiple(110) == pytest.approx(2), "a raised stop is not less risk taken"
    assert trade(stop=100.0, first_stop=None).r_multiple(110) is None
    assert trade(stop=105.0, first_stop=105.0, side="short", sign=-1).r_multiple(90) == pytest.approx(2)


# ── adding from Discord ──────────────────────────────────────────────────────

def test_a_second_entry_in_the_same_stock_adds_to_the_trade(desk):                                 # noqa: F811
    desk.entry(size="5%", stop="95")
    said = card(desk.entry(price="110", size="2.5%"))
    assert said["title"] == "Add · Long $NVDA"
    assert said["description"].startswith("Added @ $110.00\nAverage $103.12, from $100.00\n"
                                          "Position size 7.5% (2.5% added)\nStop $95.00\n[See the entry](")
    held, = store.open_trades(UT_GUILD, "1")
    assert len(held.adds) == 1 and held.adds[0].message_id == "777"
    assert desk.discord.of("PATCH", image=True)[-1]["json"]["embeds"][0]["image"]["url"] == "attachment://NVDA_add.png"
    out = card(desk.exit(price="120"))
    assert "Exit @ $120.00 · +16.4%" in out["description"] and "Average @ $103.12" in out["description"]
    assert not store.open_trades(UT_GUILD)


@pytest.mark.parametrize("other", [{"side": "short"}, {"uid": "2"}, {"contract": "145c 1/15"}])
def test_anything_else_is_a_trade_of_its_own(desk, vendor, other):                                 # noqa: F811
    desk.entry(price="140")
    card(desk.entry(**other))
    assert len(store.open_trades(UT_GUILD)) == 2 and not any(t.adds for t in store.open_trades(UT_GUILD))


def test_a_form_opened_from_an_add_is_named_after_the_trade(desk):                                 # noqa: F811
    desk.entry()
    added = desk.entry(price="105")["data"]
    press = {**base(), "type": 3, "message": {"id": "9", "embeds": added["embeds"]},
             "data": {"custom_id": buttons(added)["Trim"]["custom_id"], "component_type": 2}}
    assert desk.send(press)["data"]["title"] == "Trim Long $NVDA"


def test_the_add_button_opens_a_form_and_posts_the_add(desk):                                      # noqa: F811
    first = desk.entry(size="4%", stop="95")["data"]
    form = desk.press(buttons(first)["Add"])["data"]
    boxes = {r["components"][0]["custom_id"]: r["components"][0] for r in form["components"]}
    assert form["title"] == "Add Long $NVDA" and list(boxes) == ["price", "size", "stop", "note"]
    assert boxes["stop"]["value"] == "95", "the stop is filled in, so leaving it alone leaves it there"
    desk.prices["NVDA"] = 110.0
    ta._warm.clear()
    said = card(press(desk, buttons(first)["Add"], {"price": "", "size": "4%", "stop": "101", "note": "Held the 9"}))
    assert "Added @ $110.00" in said["description"] and "Stop $101.00\nHeld the 9" in said["description"]
    held, = store.open_trades(UT_GUILD)
    assert held.stop == 101 and held.first_stop == 95


def test_only_the_trader_can_add(desk):                                                            # noqa: F811
    first = desk.entry()["data"]
    assert is_private(press(desk, buttons(first)["Add"], uid="2"))
    with pytest.raises(store.TradeError):
        store.add_to(store.open_trades(UT_GUILD)[0].id, "2", price=1.0)
    assert not store.open_trades(UT_GUILD)[0].adds


def test_the_size_is_what_is_on_now():
    half_off = trade(size="4%", fills=(sold(120, "1/2", 1.0),), adds=(more(130, "4%", 2.0),))
    assert ta.size_now(half_off) == "6%" and ta.full_size(half_off) == "8%"
    assert ta.size_now(trade(size="half", adds=(more(110, "4%"),))) == ""


def test_adding_needs_the_trader_role_like_an_entry_does(desk):                                    # noqa: F811
    first = desk.entry()["data"]
    said = desk.send({**base(roles=()), "type": 3, "data": {"custom_id": buttons(first)["Add"]["custom_id"]}})
    assert is_private(said) and "posted by UCT traders" in said["data"]["content"]
    assert desk.send({**base(roles=()), "type": 3, "data": {"custom_id": buttons(first)["Exit"]["custom_id"]}})["type"] == 9


def test_the_trader_is_told_which_trade_it_joined(desk):                                           # noqa: F811
    desk.entry()
    store._connect().execute("UPDATE trade_alerts SET opened_at = 1796137200")      # Dec 1
    desk.entry(price="110")
    note = desk.discord.of("POST")[-1]["json"]["content"]
    assert "Added to the $NVDA trade you opened Dec 1 at $100.00." in note and "exit that one first" in note


def test_undoing_the_last_exit_brings_every_button_back(desk):                                     # noqa: F811
    desk.entry()
    desk.entry(price="110")
    desk.exit()
    desk.press(undo_button(desk))
    alerts = [c["json"] for c in desk.discord.of("PATCH", image=False) if "content" not in c["json"]]  # not a late "Undone."
    back = [list(buttons(m)) for m in alerts[-2:]]
    assert back == [["Trim", "Exit", "Add", "Edit", "Update"], ["Trim", "Exit", "Add"]]


def test_undo_takes_the_add_off_again(desk):                                                       # noqa: F811
    desk.entry(size="5%")
    desk.entry(price="110", size="5%", stop="104")
    said = desk.press(undo_button(desk))["data"]["content"]
    assert said == "Undone. Your $NVDA trade is back to $100.00, with its stop at $104.00."
    held, = store.open_trades(UT_GUILD)
    assert not held.adds and held.average == 100
    assert desk.discord.of("DELETE")


def test_what_rests_on_an_add_is_undone_first(desk):                                               # noqa: F811
    desk.entry()
    desk.entry(price="110")
    undo_add, held = undo_button(desk), store.open_trades(UT_GUILD)[0]
    with pytest.raises(store.TradeError, match="adds"):
        store.undo_entry(held.id, "1")
    desk.exit(amount="1/2")
    assert "exits after that add" in desk.press(undo_add)["data"]["content"]
    assert len(store.get(held.id).adds) == 1


def test_a_closed_trade_leaves_no_buttons_behind(desk):                                            # noqa: F811
    desk.entry()
    desk.entry(price="110")
    desk.exit()
    assert [c["json"] for c in desk.discord.of("PATCH", image=False)[-2:]] == [{"components": []}] * 2


def test_adding_to_an_option(desk, vendor):                                                        # noqa: F811
    card(desk.entry(contract="145c 1/15", size="2%"))
    vendor.rows = [row("O:NVDA270115C00145000", 3.10, 3.20)]
    ta._warm.clear()
    said = card(desk.entry(contract="145c 1/15", size="2%"))
    assert "Added @ $3.15\nAverage $2.69, from $2.35\nPosition size 4%" in said["description"]
    held, = store.open_trades(UT_GUILD)
    assert held.adds[0].under == 140


# ── moving a stop ────────────────────────────────────────────────────────────

def test_a_stop_can_be_raised_past_the_entry(desk):                                                # noqa: F811
    first = desk.entry(stop="95")["data"]
    desk.prices["NVDA"] = 120.0
    ta._warm.clear()
    late = store.open_trades(UT_GUILD)[0]
    store._connect().execute("UPDATE trade_alerts SET opened_at = opened_at - 3600 WHERE id = ?", (late.id,))
    press(desk, buttons(first)["Edit"], {"setup": "", "size": "", "stop": "110", "note": ""})
    held, = store.open_trades(UT_GUILD)
    assert (held.stop, held.first_stop) == (110, 95) and held.r_multiple(110) == pytest.approx(2)
    refused = press(desk, buttons(first)["Edit"], {"setup": "", "size": "", "stop": "121", "note": ""})
    assert "already past a stop at $121.00" in refused["data"]["content"]
    assert store.open_trades(UT_GUILD)[0].stop == 110


def test_a_stop_fixed_right_after_the_entry_is_the_risk_taken(desk):                               # noqa: F811
    desk.entry(stop="59")
    held, = store.open_trades(UT_GUILD)
    assert store.move_stop(held.id, "1", 95.0, held.opened_at + 60).first_stop == 95
    assert store.move_stop(held.id, "1", 97.0, held.opened_at + 3600).first_stop == 95
    assert store.move_stop(held.id, "1", None, held.opened_at + 3700).stop is None


@pytest.mark.parametrize("stop,hint,risk", [(95.0, "5.0% away", "0.25%"), (100.0, "break even", "0%"),
                                            (110.0, "locks in 10.0%", "0%")])
def test_the_card_says_where_the_stop_is(stop, hint, risk):
    facts = {f.label: f for f in ta.entry_facts(trade(stop=stop, first_stop=95.0))}
    assert facts["Stop"].hint == hint and facts["Risk"].value == risk


def test_the_add_card():
    bought = more(110, "5%")
    spec = ta.add_chart(trade(adds=(bought,), setup="VCP"), bought, "D")
    assert spec.headline == "Add long" and spec.number == "$110.00"
    assert [(f.label, f.value) for f in spec.facts] == [("Average", "$104.76"), ("Size", "10%"), ("Stop", "$95.00"),
                                                        ("Setup", "VCP")]
    assert spec.marks[0].at == bought.at, "the new shares have the dot"
    assert [(m.label, round(m.price, 2)) for m in spec.marks] == [("Added", 110), ("Average", 104.76), ("Stop", 95)]
    bars = [{"t": 1798563600 - (79 - i) * 86400, "o": 100, "h": 104, "l": 98, "c": 101, "v": 1000} for i in range(80)]
    assert chart.render(spec, bars).startswith(b"\x89PNG")
    unsized = more(110)
    assert ta.add_chart(trade(size="", adds=(unsized,)), unsized, "D").facts[0].hint == "if equal shares"


def test_a_log_from_before_adds_still_reads(tmp_path, monkeypatch):
    """The live log was made without these columns; its open trades keep their stop and their R."""
    import sqlite3
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript("""
        CREATE TABLE trade_alerts (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
          user_id TEXT NOT NULL, user_name TEXT NOT NULL, avatar_url TEXT NOT NULL, ticker TEXT NOT NULL,
          instrument TEXT NOT NULL, side TEXT NOT NULL, sign INTEGER NOT NULL, entry REAL NOT NULL, stop REAL,
          size TEXT NOT NULL, note TEXT NOT NULL, opened_at REAL NOT NULL, closed_at REAL,
          message_id TEXT, app_id TEXT, reply_token TEXT);
        INSERT INTO trade_alerts VALUES ('x','1','2','1','T','','NVDA','NVDA','long',1,100,95,'5%','',1000,NULL,NULL,NULL,NULL);
    """)
    old.commit()
    old.close()
    monkeypatch.setenv("TRADE_ALERTS_DB_PATH", str(path))
    store.reset_for_tests()
    t = store.get("x")
    assert t.r_multiple(110) == pytest.approx(2) and [w.id for w in store.watched()] == ["x"]
    assert store.move_stop("x", "1", 100.0, dt.datetime.now().timestamp()).first_stop == 95
    store.reset_for_tests()
