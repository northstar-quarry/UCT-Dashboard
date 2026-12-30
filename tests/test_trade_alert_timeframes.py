"""The chart's timeframe: said in the line, tapped on the receipt, or simply the one this trader used last.
And the board, once many people have trades on."""
import datetime as dt
import json

import pytest

import api.crypto_bars  # noqa: F401 — loaded before any test stops the clock
from api.services import trade_alert_chart as chart
from api.services import trade_alert_line as ln
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_options import vendor  # noqa: F401 — a fixture
from tests.test_trade_alerts import CONTRIBUTOR, DEV_GUILD, NOON, VIP, base, buttons, command, desk, is_private  # noqa: F401

DAY = 86400


def read(text):
    return ln.read_entry(text, NOON, ta.SETUPS)


# ── said in the line ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,tf,rest", [
    ("nvda stop 138 5% launchpad daily", "D", {"stop": "138", "size": "5%", "setup": "Launchpad"}),
    ("daily nvda 138.5", "D", {"price": "138.5"}),
    ("nvda daily 138.50 stop 130", "D", {"price": "138.50", "stop": "130"}),
    ("nvda 1h stop 138", "60", {"stop": "138"}), ("nvda hourly", "60", {}), ("nvda 60 min", "60", {}),
    ("nvda 30m", "30", {}), ("nvda 30 min chart 5%", "30", {"size": "5%"}), ("nvda 5m", "5", {}),
    ("nvda 145c 1/15 daily", "D", {"contract": "145c 1/15"}), ("nvda 435p weekly 30 min", "30", {"contract": "435p weekly"}),
    ("nvda 30m pivot 1h", "60", {"setup": "30-Minute Pivot"}), ("nvda bull flag on the daily", "D", {"setup": "Bull Flag"}),
    ("nvda reclaim on the 5 min chart stop 138", "5", {"stop": "138", "note": "reclaim on the 5 min chart"})])
def test_a_timeframe_can_be_said_anywhere_in_the_line(text, tf, rest):
    said = read(text)
    assert not said.problem and said.fields == {"ticker": "NVDA", "chart": tf, **rest}
    assert read(ln.write_entry(said.fields)).fields == said.fields, "the picker hands back the same trade"


@pytest.mark.parametrize("text,note", [
    ("nvda held the daily 20ema stop 138", "held the daily 20ema"), ("nvda strong daily close", "strong daily close"),
    ("nvda weekly chart looks great", "weekly chart looks great"),
    ("nvda stop 138 above the daily 9ema", "above the daily 9ema")])
def test_a_sentence_about_a_timeframe_stays_a_note(text, note):
    said = read(text)
    assert not said.problem and said.fields["note"] == note and "chart" not in said.fields


@pytest.mark.parametrize("text,tf,note", [
    ("30m into strength", "30", "into strength"), ("daily into strength", "D", "into strength"),
    ("30m, into strength", "30", "into strength"), ("into strength 30m", "30", "into strength"),
    ("into strength, daily", "D", "into strength"), ("reclaim of the 9ema 5m", "5", "reclaim of the 9ema")])
def test_a_timeframe_next_to_a_comment_is_the_charts(text, tf, note):
    assert read(f"nvda stop 138 {text}").fields == {"ticker": "NVDA", "stop": "138", "chart": tf, "note": note}
    assert not read(f"nvda stop 138 {text}").problem
    assert ln.read_exit(f"half {text}").fields == {"amount": "half", "chart": tf, "note": note}
    assert not ln.read_exit(f"half {text}").problem


@pytest.mark.parametrize("text", [
    "held it 30m into the close", "sold it all after 30m", "nice reclaim on the 5m", "looks strong daily",
    "clean 30m range break"])
def test_a_length_of_time_or_a_sentence_is_not_the_chart(text):
    assert "chart" not in ln.read_exit(text).fields and "chart" not in read(f"nvda {text}").fields


def test_a_setup_that_names_a_timeframe_is_the_setup():
    assert read("nvda 30 minute pivot").fields == {"ticker": "NVDA", "setup": "30-Minute Pivot"}


@pytest.mark.parametrize("text", ["nvda 4h chart", "nvda weekly chart 5%"])
def test_a_chart_we_cannot_draw_is_said_not_ignored(text):
    assert "I cannot draw a" in read(text).problem


# ── what is drawn ────────────────────────────────────────────────────────────

@pytest.fixture()
def d(desk, monkeypatch):                                                                           # noqa: F811
    monkeypatch.setattr(ta, "fetch_prices", lambda symbols: {})
    desk.prices.update(AMD=100.0, TSLA=100.0)
    return desk


def drawn(d):
    """The timeframes asked for since the last look."""
    out = [tf for _, tf in d.bar_calls]
    d.bar_calls.clear()
    ta._warm.clear()
    return out


def receipt(d):
    return [c for c in d.discord.of("POST") if c["json"].get("components")][-1]["json"]


def lit(message):
    return [label for label, b in buttons(message).items() if b["style"] == 1]


def tap(d, message, label, uid="1"):
    return d.send({**base(uid), "type": 3, "message": {"id": "9", **message},
                   "data": {"custom_id": buttons(message)[label]["custom_id"], "component_type": 2}})


def test_it_starts_daily_and_then_follows_what_each_trader_used_last(d):
    d.entry("nvda")
    assert drawn(d) == ["D"] and lit(receipt(d)) == ["Daily"]
    d.entry("amd 1h")
    assert drawn(d) == ["60"] and lit(receipt(d)) == ["1 hour"]
    d.entry("tsla")
    assert drawn(d) == ["60"], "no need to say it again"
    d.entry("nvda", uid="2")
    assert drawn(d) == ["D"], "one trader's choice is their own"
    d.send(command("entry", guild=DEV_GUILD, trade="tsla"))
    assert drawn(d) == ["60"], "and it goes with them to another server"
    d.entry("nvda daily")
    d.entry("amd 30m")
    drawn(d)
    d.entry("tsla", uid="1", side="short")
    assert drawn(d) == ["30"], "the last one, not the first"


def test_one_tap_draws_the_same_alert_in_another_timeframe(d, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_PINGS", "1:4321")
    d.entry("nvda stop 95 5% launchpad")
    note = receipt(d)
    drawn(d)
    d.discord.calls.clear()
    done = tap(d, note, "30 min")
    assert done["type"] == 7 and lit(done["data"]) == ["30 min"] and done["data"]["content"] == note["content"]
    assert list(buttons(done["data"])) == list(buttons(note)), "nothing else on the receipt moves"
    again, = d.discord.calls
    assert drawn(d) == ["30"] and again["method"] == "PATCH" and again["image"]
    assert "Launchpad" in str(again["json"]["embeds"]) and "4321" not in json.dumps(again["json"]), "and nobody is pinged again"
    d.entry("amd")
    assert drawn(d) == ["30"], "a tap is remembered too"


def test_a_pick_on_the_receipt_keeps_the_timeframe_row(d):
    d.entry("nvda 1h")
    menu = next(b for r in receipt(d)["components"] for b in r["components"] if b["type"] == 3 and "tagsize" in b["custom_id"])
    drawn(d)
    done = d.send({**base(), "type": 3, "message": receipt(d),
                   "data": {"custom_id": menu["custom_id"], "component_type": 3, "values": ["10%"]}})
    assert lit(done["data"]) == ["1 hour"] and drawn(d) == ["60"]


def test_only_the_trader_can_and_only_while_the_alert_is_up(d):
    d.entry("nvda")
    note = receipt(d)
    assert is_private(tap(d, note, "30 min", uid="2")) and not store.last_chart("1") and not store.last_chart("2")
    store.undo_entry(store.open_trades(UT_GUILD)[0].id, "1")
    assert "taken down" in json.dumps(tap(d, note, "30 min"))


def test_an_exits_chart_changes_and_still_tells_that_exit(d):
    d.entry("nvda stop 95")
    d.send(command("exit", trade="nvda half 110 daily"))
    trim = receipt(d)
    assert lit(trim) == ["Daily"] and list(buttons(trim)) == ["Daily", "1 hour", "30 min", "5 min", "Undo"]
    d.send(command("exit", trade="nvda 120"))
    drawn(d)
    d.discord.calls.clear()
    assert lit(tap(d, trim, "1 hour")["data"]) == ["1 hour"]
    again, = d.discord.calls
    assert drawn(d) == ["60"] and again["image"] and again["json"]["embeds"][0]["title"] == "Trim 1/2 · Long $NVDA"
    assert "@ $110.00" in again["json"]["embeds"][0]["description"], "not the exit that came after it"


def test_an_adds_chart_changes_too(d):
    d.entry("nvda 5%")
    d.entry("nvda 2% 1h")
    assert lit(receipt(d)) == ["1 hour"]
    note = receipt(d)
    drawn(d)
    d.discord.calls.clear()
    tap(d, note, "5 min")
    again, = d.discord.calls
    assert drawn(d) == ["5"] and again["image"] and again["json"]["embeds"][0]["title"].startswith("Add")


def test_a_later_picture_widens_until_it_shows_the_whole_trade(d):
    d.entry("nvda 30m")
    trade, = store.open_trades(UT_GUILD)
    store._connect().execute("UPDATE trade_alerts SET opened_at = opened_at - ?", (5 * DAY,))
    drawn(d)
    d.send(command("exit", trade="nvda half 110"))
    assert drawn(d) == ["60"], "five days do not fit on 30-minute candles"
    d.send(command("exit", trade="nvda 1/4 110 30m"))
    assert drawn(d) == ["30"], "asked for by name, it is drawn all the same"


def test_edit_can_change_the_chart(d, vendor):                                                      # noqa: F811
    form = d.send({**base(), "type": 3, "data": {"custom_id": buttons(d.entry("nvda")["data"])["Edit"]["custom_id"]}})["data"]
    boxes = {r["components"][0]["custom_id"]: r["components"][0].get("value") for r in form["components"]}
    assert boxes["chart"] == "Daily" and len(boxes) == 5

    def submit(**values):
        rows = [{"type": 1, "components": [{"type": 4, "custom_id": k, "value": v}]} for k, v in values.items()]
        return d.send({**base(), "type": 5, "data": {"custom_id": form["custom_id"], "components": rows}})
    drawn(d)
    submit(chart="Daily", size="5%")
    assert "D" in drawn(d) and not store.last_chart("1"), "left as it was, it is no choice"
    submit(chart="1 hour", size="5%")
    assert "60" in drawn(d) and store.last_chart("1") == "60"
    refused = submit(chart="4h", size="9%")
    assert "not a chart I can draw" in json.dumps(refused) and store.open_trades(UT_GUILD)[0].size == "5%"


def test_before_the_open_a_daily_chart_has_todays_candle(d, monkeypatch):
    early = dt.datetime(2026, 12, 30, 8, 15, tzinfo=chart.ET).timestamp()
    old = [{"t": f"2026-12-{day}", "o": 99.0, "h": 101.0, "l": 98.0, "c": 100.0, "v": 5} for day in (24, 28, 29)]
    monkeypatch.setattr(ta, "quote", lambda s: ta._IO.submit(lambda: 120.0))
    assert ta._with_today(old, "NVDA", early)[-1] == {"t": "2026-12-30", "o": 120.0, "h": 120.0, "l": 120.0, "c": 120.0, "v": 0}
    today = [*old, {**old[-1], "t": "2026-12-30"}]
    assert ta._with_today(today, "NVDA", early) == today, "there already"
    assert ta._with_today(old, "NVDA", early + 4 * DAY) == old, "a Sunday has no candle"
    seen = []
    monkeypatch.setattr(chart, "render", lambda spec, bars: seen.append(bars[-1]["t"]) or b"")
    monkeypatch.setattr(ta.time, "time", lambda: early)
    ta._picture(chart.Spec("NVDA", "Long", "Sam", tf="D"), lambda s, tf, n: old, "")
    ta._picture(chart.Spec("NVDA", "Long", "Sam", tf="60"), lambda s, tf, n: old, "")
    assert seen == ["2026-12-30", "2026-12-29"]


def test_a_trade_from_before_the_open_is_on_that_days_candle():
    days = [{"t": f"2026-12-{day:02}", "o": 99.0, "h": 101.0, "l": 98.0, "c": 100.0, "v": 5} for day in range(1, 31)]
    at = lambda h: dt.datetime(2026, 12, 29, h, tzinfo=chart.ET).timestamp()                        # noqa: E731
    draw = lambda t: chart.render(                                                                  # noqa: E731
        chart.Spec("NVDA", "Long", "Sam", tf="D", marks=(chart.Mark("Entry", 100.0, t),)), days)
    assert draw(at(8)) == draw(at(11)) != draw(at(8) - DAY)


# ── the board ────────────────────────────────────────────────────────────────

def board(d, uid="1", roles=(CONTRIBUTOR,)):
    return d.send(command("trades", uid=uid, roles=roles))["data"]


def choose(d, message, who, uid="1", roles=(CONTRIBUTOR,)):
    menu = next(b for r in message["components"] for b in r["components"] if who in [o["value"] for o in b["options"]])
    return d.send({**base(uid, roles), "type": 3, "message": message,
                   "data": {"custom_id": menu["custom_id"], "component_type": 3, "values": [who]}})


def blocks(message):
    parts = message["embeds"][0]["description"].split("\n\n")
    return {p.split("**")[1]: p for p in parts if p.startswith("**") and not p.startswith(("**Record**", "**Last closed**"))}


def test_everyones_trades_are_their_own(d):
    for uid in ("1", "2", "3"):
        d.entry("nvda", uid=uid)
    d.entry("amd", uid="2")
    d.send(command("exit", uid="2", trade="nvda half 110"))
    d.entry("nvda", uid="3")                                    # an add
    d.send(command("exit", uid="1", trade="nvda"))
    assert {(t.user_id, t.ticker, float(t.remaining), len(t.adds)) for t in store.open_trades(UT_GUILD)} == {
        ("2", "NVDA", 0.5, 0), ("2", "AMD", 1.0, 0), ("3", "NVDA", 1.0, 1)}
    seen = blocks(board(d, uid="3"))
    assert list(seen) == ["Trader 3", "Trader 2"], "your own first, and nobody who is out"
    assert "2 open" in seen["Trader 2"] and "1/2 left" in seen["Trader 2"] and "1 open" in seen["Trader 3"]
    assert is_private(d.send(command("exit", uid="1", trade="nvda"))), "another trader's NVDA is not theirs to exit"


def test_a_name_under_the_board_shows_that_persons_trades(d):
    d.entry("nvda")
    d.entry("amd", uid="2")
    first = board(d, uid="9", roles=(VIP,))
    one = choose(d, first, "2", uid="9", roles=(VIP,))
    assert one["type"] == 7 and list(blocks(one["data"])) == ["Trader 2"] and "**Record**" in json.dumps(one)
    everyone = choose(d, one["data"], "all", uid="9", roles=(VIP,))
    assert everyone["data"]["embeds"][0]["description"] == first["embeds"][0]["description"]
    assert "NVDA" not in json.dumps(choose(d, first, "2", uid="9", roles=())), "VIP ended since"


# ── the board for the whole channel ──────────────────────────────────────────

WRITES, READS = str(1 << 11), str(1 << 10)


def ask(d, uid="9", roles=(VIP,), channel="555", perms=WRITES, guild=UT_GUILD, **over):
    said = command("trades", uid=uid, roles=roles, channel=channel, guild=guild)
    said["member"]["permissions"] = perms
    return d.send({**said, **over})


def test_trades_answers_the_whole_channel_where_alerts_are_posted(d, monkeypatch):
    d.entry("nvda")
    assert is_private(ask(d)), "no channels are set, so nobody knows who can read here"
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "555:1,556,")
    monkeypatch.setenv("TRADE_ALERT_MEMBER_CHANNEL_IDS", "557")
    for channel in ("555", "556", "557"):
        shared = ask(d, channel=channel)
        assert shared["type"] == 4 and not shared["data"].get("flags") and "NVDA" in json.dumps(shared)
        assert shared["data"]["allowed_mentions"] == {"parse": []}
        assert is_private(ask(d, channel=channel, perms=READS)), "who may not write here does not fill it with boards"
        assert "VIP" in json.dumps(ask(d, channel=channel, roles=())) or channel == "557"
        assert "NVDA" not in json.dumps(ask(d, channel=channel, roles=()))
    assert not is_private(ask(d, perms="8")), "an administrator may write anywhere"
    assert is_private(ask(d, channel="700")), "open trades are paid: a channel we do not know may be a free one"
    assert is_private(ask(d, channel="")) and "Prices at" in shared["data"]["embeds"][0]["footer"]["text"]


def test_the_dev_server_shares_it_too(d):
    d.send(command("entry", guild=DEV_GUILD, trade="nvda"))
    assert not is_private(ask(d, uid="1", guild=DEV_GUILD, channel="1", roles=()))


def test_a_shared_board_is_changed_by_who_asked_and_copied_for_the_rest(d, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "555")
    d.entry("nvda")
    d.entry("amd", uid="2")
    shared = {**ask(d)["data"], "flags": 0}
    mine = choose(d, shared, "2", uid="9", roles=(VIP,))
    assert mine["type"] == 7 and list(blocks(mine["data"])) == ["Trader 2"] and not mine["data"].get("flags")
    theirs = choose(d, shared, "2", uid="7", roles=(VIP,))
    assert is_private(theirs) and list(blocks(theirs["data"])) == ["Trader 2"], "nobody turns it over for the others"
    again = choose(d, theirs["data"], "1", uid="7", roles=(VIP,))
    assert again["type"] == 7 and list(blocks(again["data"])) == ["TSDR TRADING"], "their copy is theirs to change"
    free = choose(d, shared, "2", uid="8", roles=())
    assert is_private(free) and "AMD" not in json.dumps(free)


def test_a_members_own_trades_stay_off_the_shared_board(d, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "556")
    monkeypatch.setenv("TRADE_ALERT_MEMBER_CHANNEL_IDS", "555")
    d.send(command("entry", uid="9", roles=(VIP,), trade="amd"))
    alone = ask(d)
    assert is_private(alone) and list(blocks(alone["data"])) == ["Trader 9"], "with no trader's trade on, it is only their own"
    d.send(command("entry", uid="1", trade="nvda"))
    d.send(command("entry", uid="2", trade="tsla"))
    d.discord.calls.clear()
    shared = ask(d)
    assert not is_private(shared) and "AMD" not in json.dumps(shared) and "Trader 9" not in json.dumps(shared)
    note, = d.discord.of("POST")
    assert note["json"]["flags"] == 64 and list(blocks(note["json"])) == ["Trader 9"] and "AMD" in json.dumps(note["json"])
    d.discord.calls.clear()
    turned = choose(d, {**shared["data"], "flags": 0}, "1", uid="9", roles=(VIP,))
    assert "AMD" not in json.dumps(turned) and not d.discord.calls, "the note comes once"
    private = ask(d, perms=READS)["data"]
    assert list(blocks(private))[0] == "Trader 9", "on a board of their own they come first"
    assert list(blocks(choose(d, private, "9", uid="9", roles=(VIP,))["data"])) == ["Trader 9"], "and stay when it is turned"


def test_a_slow_board_keeps_its_place(d, monkeypatch):
    monkeypatch.setenv("TRADE_ALERT_CHANNEL_IDS", "555")
    d.entry("nvda")
    monkeypatch.setattr(ta, "ANSWER_BUDGET_S", 0.0)
    assert ask(d) == {"type": 5}
    assert ask(d, perms=READS) == {"type": 5, "data": {"flags": 64}}


def fill(people, each):
    for i in range(people):
        for n in range(each):
            store.add(store.Trade(store.new_id(), UT_GUILD, "555", str(100 + i), f"Trader {i}", "", f"T{i}X{n}"[:6], "NVDA",
                                  "long", 1, 100.0, 95.0, "5%", "", NOON - i * 60 - n, message_id="1234567890123456789"))


@pytest.mark.parametrize("people,each", [(6, 5), (13, 8), (45, 3), (60, 1), (1, 3)])
def test_a_busy_board_names_everyone_and_the_menu_has_the_rest(d, people, each):
    fill(people, each)
    said = board(d)
    text, menus = said["embeds"][0]["description"], [r["components"][0] for r in said["components"]]
    assert len(text) <= 4096 and all(f"**Trader {i}** · {each} open" in text for i in range(people))
    assert len(menus) <= 5 and all(len(m["options"]) <= 25 for m in menus) and len({m["custom_id"] for m in menus}) == len(menus)
    if people == 1:
        return
    last = choose(d, said, str(99 + people))["data"]["embeds"][0]["description"]
    assert last.count("[Long $") == each, "all of that person's, with a link to each"


def test_a_long_list_of_your_own_leaves_a_line_for_everyone_else(d):
    fill(45, 1)
    for n in range(45):
        store.add(store.Trade(store.new_id(), UT_GUILD, "555", "1", "Me", "", f"M{n}", f"M{n}", "long", 1, 100.0, 95.0,
                              "5%", "", NOON - n, message_id="1234567890123456789"))
    text = board(d)["embeds"][0]["description"]
    assert len(text) <= 4096 and text.startswith("**Me** · 45 open") and "older" in text.split("\n\n")[0]
    assert all(f"**Trader {i}** · 1 open" in text for i in range(45))


def test_one_persons_long_list_is_never_cut_in_half(d):
    fill(1, 45)
    text = board(d)["embeds"][0]["description"]
    shown = text.count("[Long $")
    assert len(text) <= 4096 and text.endswith(f"and {45 - shown} older") and "45 open" in text
    assert all(line.count("[") == line.count("](") for line in text.splitlines())
