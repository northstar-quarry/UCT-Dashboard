"""A trade on one line: `/entry nvda 145c 1/15 stop 138 5% launchpad`, `/exit nvda half 3.10`, and the taps
that finish a quick one. What the picker reads back must be what gets posted, and a number that belongs to
nothing must stop the alert, never slip into it."""
import itertools
import re
import threading

import pytest

import api.crypto_bars  # noqa: F401 — loaded before any test stops the clock
from api.services import trade_alert_line as ln
from api.services import trade_alert_options as opt
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_options import row, vendor  # noqa: F401 — a fixture
from tests.test_trade_alerts import DEV_GUILD, NOON, base, buttons, command, desk, is_private  # noqa: F401 — a fixture

CALL = "O:NVDA270115C00145000"
WEEKLY = "O:NVDA261231C00145000"


def read(text, setups=ta.SETUPS):
    out = ln.read_entry(text, NOON, setups)
    return out.problem or out.fields


@pytest.fixture()
def noon(monkeypatch):
    monkeypatch.setattr(ta.time, "time", lambda: float(NOON))


@pytest.fixture()
def nvda(desk, vendor, noon):                                                                   # noqa: F811
    desk.prices["NVDA"] = 140.0
    desk.days["NVDA"] = (137.42, 141.9)
    desk.prices.update(ON=72.5, ANT=30.0, ANTD=3.74)
    vendor.rows = [row(CALL), row(WEEKLY, 0.90, 1.00), row("O:NVDA270115P00145000", 6.00, 6.20)]
    return desk


def picks(d, text, name="entry", option="trade"):
    data = {"name": name, "options": [{"name": option, "type": 3, "value": text, "focused": True}]}
    return d.send({**base(), "type": 4, "data": data})["data"]["choices"]


def latest(uid="1"):
    return store.open_trades(UT_GUILD, uid)[0]


# ── reading ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,want", [
    ("nvda", {"ticker": "NVDA"}),
    ("nvda 145c 1/15 stop 138 5% launchpad",
     {"ticker": "NVDA", "contract": "145c 1/15", "stop": "138", "size": "5%", "setup": "Launchpad"}),
    ("5% launchpad stop 138 nvda 1/15 145c",                    # any order
     None),
    ("nvda 2.35 145c weekly", {"ticker": "NVDA", "contract": "145c weekly", "price": "2.35"}),
    ("NVDA 1/15 145c 2.35", {"ticker": "NVDA", "contract": "145c 1/15", "price": "2.35"}),
    ("bought 10% smh $245.30 with LOD stop", {"ticker": "SMH", "price": "245.30", "stop": "LOD", "size": "10%"}),
    ("back in smh 245.30, my stop is the low of the day", {"ticker": "SMH", "price": "245.30", "stop": "LOD"}),
    ("added smh 245.30 stop LOD at 243.10", {"ticker": "SMH", "price": "245.30", "stop": "243.10"}),
    ("smh 245.30 stop LOD 243.10 risk 1%", {"ticker": "SMH", "price": "245.30", "stop": "243.10", "note": "risk 1%"}),
    ("smh 245.30, 243.10 stop", {"ticker": "SMH", "price": "245.30", "stop": "243.10"}),
    ("smh 240 stop", {"ticker": "SMH", "stop": "240"}),
    ("smh 245.30 3% stop", {"ticker": "SMH", "price": "245.30", "stop": "3%"}),
    ("smh 9.5% stop 240", {"ticker": "SMH", "size": "9.5%", "stop": "240"}),
    ("smh 245.30 lod stop $2 risk", {"ticker": "SMH", "price": "245.30", "stop": "LOD", "note": "$2 risk"}),
    ("nvda 138 stop 145c 1/15", {"ticker": "NVDA", "stop": "138", "contract": "145c 1/15"}),
    ("short ant via antd 3.74 half size", {"ticker": "ANT", "side": "short", "via": "ANTD", "price": "3.74", "size": "Half"}),
    ("nvda 1,045.50 stop 1,020", {"ticker": "NVDA", "price": "1045.50", "stop": "1020"}),
    ("nvda 145 stop 138 target 160, 170", {"ticker": "NVDA", "price": "145", "stop": "138", "note": "target 160, 170"}),
    ("nvda target 160 stop 138", {"ticker": "NVDA", "stop": "138", "note": "target 160"}),
    ("nvda 145.20 above the 50 sma", {"ticker": "NVDA", "price": "145.20", "note": "above the 50 sma"}),
    ("bull flag nvda 145", {"ticker": "NVDA", "setup": "Bull Flag", "price": "145"}),
    ("peg 80 stop 78", {"ticker": "PEG", "price": "80", "stop": "78"}),
    ("nvda peg 145", {"ticker": "NVDA", "setup": "Power Earnings Gap", "price": "145"}),
    ("nvda 20 ema pullback stop 138", {"ticker": "NVDA", "setup": "20 EMA Pullback", "stop": "138"}),
    ("nvda u&r 145 half", {"ticker": "NVDA", "setup": "U&R (Undercut & Rally)", "price": "145", "size": "Half"}),
    ("nvda 145c jan 1/2 size", {"ticker": "NVDA", "contract": "145c jan", "size": "Half"}),     # not January 2
    ("nvda 145c 1/15 x5", {"ticker": "NVDA", "contract": "145c 1/15", "size": "5 contracts"}),
    ("added 750 shares nvda 145", {"ticker": "NVDA", "size": "750 shares", "price": "145"}),
    ("nvda march 160c, will look again tomorrow",
     {"ticker": "NVDA", "contract": "160c march", "note": "will look again tomorrow"}),
    ("nvda 145c half size for next week", {"ticker": "NVDA", "contract": "145c next week", "size": "Half"}),
    ("nvda 145 calls expiring today", {"ticker": "NVDA", "contract": "145 calls today"}),
    ("next week nvda 145c", {"ticker": "NVDA", "contract": "145c next week"}),       # not this week's
    ("march nvda 145c", {"ticker": "NVDA", "contract": "145c march"}),
    ("jan 15 nvda 145c", {"ticker": "NVDA", "contract": "145c jan 15"}),
    ("mar 240c 1/15 strong", {"ticker": "MAR", "contract": "240c 1/15", "note": "strong"}),
    ("nvda 145c may", {"ticker": "NVDA", "contract": "145c may"}),
    ("nvda april opex 160c", {"ticker": "NVDA", "contract": "160c april"}),
    ("1/15 $145 nvda calls", {"ticker": "NVDA", "contract": "145c 1/15"}),
    ("nvda 145 note adding over 148 stop 1", {"ticker": "NVDA", "price": "145", "note": "adding over 148 stop 1"}),
    ('nvda 145 "will add over 148"', {"ticker": "NVDA", "price": "145", "note": "will add over 148"}),
])
def test_a_line_is_read_the_way_a_trader_means_it(text, want):
    assert read(text) == (want or read("nvda 145c 1/15 stop 138 5% launchpad"))


@pytest.mark.parametrize("text,ticker", [
    ("on 72.50 stop 70", "ON"), ("bought on 72.50 stop 70", "ON"), ("a 130 stop 125", "A"), ("it 450c 1/15", "IT"),
    ("on @72.50 stop 70", "ON"), ("now 127 stop lod", "NOW"), ("open 8 stop 7.50", "OPEN"), ("low 240 stop 235", "LOW"),
    ("be 280", "BE"), ("on nvda 145 stop 138", "NVDA"), ("for 30 stop 28", "FOR"), ("now nvda", "NOW"),
    ("brk.b 480 stop 470", "BRK.B"), ("bought some more of the $ON 72.50", "ON"), ("a 5% position in nvda 145", "NVDA"),
    ("took a few shares of nvda 145", "NVDA")])
def test_stocks_that_are_also_words(text, ticker):
    assert read(text)["ticker"] == ticker


@pytest.mark.parametrize("text,says", [
    ("nvda stpo 138", "`stpo 138`"),                            # a typo must not become the price
    ("nvda 145 stpo 138", "`stpo 138`"),
    ("nvda 145.80 stop at yesterday's low", "Where is the stop?"),
    ("nvda 145.80 stop 15 min low", "Where is the stop?"),
    ("nvda 145 stop below the 200 sma", "Where is the stop?"),
    ("nvda 145 stop 138 stop 137", "two stops"),
    ("nvda 145 146", "`146`"),
    ("nvda pt 160 170", "comma"),
    ("nvda 145c 1/15 150c 1/15", "more than one contract"),
    ("nvda 140 and 145c 1/15", "more than one contract"),
    ("nvda selling 145c 1/15", "Only options you bought"),
    ("nvda 145c", "Which expiration for the 145c?"),
    ("nvda calls", "Which calls?"),
    ("nvda 145c looking strong today", "Which expiration"),     # a comment, not a contract that expires tonight
    ("nvda 145c, may add next week", "Which expiration"),
    ("nvda 145c 2/30", "not a date"),
    ("nvda 145c 12/1/26", "already expired"),
    ("sold half nvda 145", "`/exit`"),
    ("took profits on nvda 145", "`/exit`"),
    ("short stop 138", "Which stock?")])
def test_what_cannot_be_read_is_said_not_guessed(text, says):
    assert says in read(text)


def test_a_line_and_its_read_back_are_the_same_trade():
    """Every mix of pieces, written out by `write_entry` and read again."""
    own = ["Gap fill", *ta.SETUPS]
    mixes = itertools.product(
        [{"ticker": "NVDA"}, {"ticker": "ON"}, {"ticker": "A", "side": "short"},
         {"ticker": "ANT", "side": "short", "via": "ANTD"}],
        ["", "145c 1/15/27", "7.5p 1/2/27", "1000c 12/31/26"], ["", "2.35", ".16", "1045.5"], ["", "138", "LOD", "3%"],
        ["", "5%", "Half", "1/4", "750 shares", "5 contracts"], ["", "Gap fill", "20 EMA Pullback", "2B Reversal"],
        ["", "target 160, stop 5 later"])
    seen = 0
    for who, contract, price, stop, size, setup, note in mixes:
        f = {k: v for k, v in {**who, "contract": contract, "price": price, "stop": stop, "size": size, "setup": setup,
                               "note": note}.items() if v}
        got = ln.read_entry(ln.write_entry(f), NOON, own)
        assert (got.problem, got.fields) == ("", f), ln.write_entry(f)
        seen += 1
    assert seen == 4 * 4 * 4 * 4 * 6 * 4 * 2


def test_shorthand_names_real_setups():
    assert set(ln.SHORTHAND.values()) <= set(ta.SETUPS)
    for name in ta.SETUPS:
        side = {"side": "short"} if name == "Parabolic Short" else {}       # the trader did say short
        assert read(f"nvda {name} stop 138") == {"ticker": "NVDA", "setup": name, "stop": "138", **side}
    assert "side" not in read("nvda 145p 1/15 parabolic short"), "a put is already down: it is bought, not shorted"


# ── posting a line ───────────────────────────────────────────────────────────

def test_one_line_posts_the_whole_trade(nvda):
    reply = nvda.entry("nvda 145c 1/15 stop 138 5% launchpad note into strength")
    assert reply["type"] == 4 and not is_private(reply)
    t = latest()
    assert (t.ticker, t.contract, t.entry, t.stop, t.size, t.setup, t.note) == (
        "NVDA", CALL, 2.35, 138.0, "5%", "Launchpad", "into strength")


def test_a_filled_box_wins_over_the_line(nvda):
    nvda.entry("nvda stop 138 5%", stop="136", size="10%", note="plan")
    assert (latest().stop, latest().size, latest().note) == (136.0, "10%", "plan")


def test_the_contract_box_finishes_a_line_without_one(nvda):
    nvda.entry("nvda 145c stop 138", contract=CALL)
    assert latest().contract == CALL and latest().stop == 138.0


def test_a_line_with_a_mistake_posts_nothing(nvda):
    reply = nvda.entry("nvda stpo 138")
    assert is_private(reply) and "`stpo 138`" in reply["data"]["content"] and "Nothing was posted" in reply["data"]["content"]
    assert not store.open_trades(UT_GUILD)


def test_a_dash_after_the_ticker_does_not_lose_the_stop(nvda, monkeypatch):
    monkeypatch.setattr(ta, "ticker_choices", lambda q: [{"name": "NVDA - Nvidia Corp", "value": "NVDA"}])
    nvda.entry("NVDA - stop 138")
    assert latest().stop == 138.0
    store.undo_entry(latest().id, "1")
    nvda.entry("NVDA - Nvidia Corp")                            # the picker's own label is only a ticker
    assert (latest().ticker, latest().note) == ("NVDA", "")


def test_the_old_name_of_the_box_still_works(nvda):
    from tests.test_trade_alerts import command
    nvda.send(command("entry", ticker="nvda stop 138"))
    assert latest().stop == 138.0


# ── the read-back ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,name", [
    ("nvda 145c 1/15 stop 138 5% launchpad", "NVDA $145 call Jan 15 @ 2.35 now · stop 138.00 · size 5% · Launchpad · Daily chart"),
    ("nvda 145c weekly 1.05", "NVDA $145 call Dec 31 @ 1.05 · Daily chart"),
    ("nvda stop lod half", "NVDA @ 140.00 now · stop 137.42 · size Half · Daily chart"),
    ("nvda 3% stop", "NVDA @ 140.00 now · stop 135.80 · Daily chart"),
    ("short nvda stop hod", "Short NVDA @ 140.00 now · stop 141.90 · Daily chart"),
    ("nvda @139.5 bull flag", "NVDA @ 139.50 · Bull Flag · Daily chart"),
    ("on stop 70 bull flag", "$ON @ 72.50 now · stop 70.00 · Bull Flag · Daily chart"),
    ("short ant via antd half", "Short ANT via ANTD @ 3.74 now · size Half · Daily chart"),
    ("nvda 145p 1/15 stop 150 target 130, 120", "NVDA $145 put Jan 15 @ 6.10 now · stop 150.00 · Daily chart · "
                                               "note target 130, 120")])
def test_the_picker_reads_the_line_back_and_posts_exactly_that(nvda, text, name):
    choice, = picks(nvda, text)
    assert choice["name"] == name
    nvda.entry(choice["value"])
    first = latest()
    assert first.ticker == name.replace("Short ", "").replace("$", "").split()[0]
    store.undo_entry(first.id, "1")
    nvda.entry(choice["name"])          # clicking back into the field sends the words, not the value
    again = latest()
    keep = ("ticker", "contract", "side", "sign", "entry", "stop", "size", "setup", "note", "chart")
    assert [getattr(first, k) for k in keep] == [getattr(again, k) for k in keep]
    said = name.split(" @ ")[1].split(" ")[0]
    assert first.entry == float(said) and (first.stop is None or f"stop {first.stop:.2f}" in name)


def test_now_in_the_words_is_the_price_when_it_posts(nvda):
    choice, = picks(nvda, "nvda half")
    nvda.prices["NVDA"] = 141.0
    ta._warm.clear()
    nvda.entry(choice["name"])
    assert choice["name"].startswith("NVDA @ 140.00 now") and latest().entry == 141.0


def test_a_line_without_a_date_offers_the_real_contracts(nvda):
    got = picks(nvda, "nvda 145c stop 138 5%")
    assert [c["name"] for c in got] == ["NVDA $145 call Dec 31 @ 0.95 now · stop 138.00 · size 5% · Daily chart",
                                        "NVDA $145 call Jan 15 @ 2.35 now · stop 138.00 · size 5% · Daily chart"]
    nvda.entry(got[1]["value"])
    assert (latest().contract, latest().stop, latest().size) == (CALL, 138.0, "5%")


@pytest.mark.parametrize("text,says", [
    ("nvda stpo 138", "I could not read stpo 138"), ("nvda stop 150", "wrong side"), ("nvda 145c 1/15 stop 150", "wrong side"),
    ("nvda 146c 1/15", "has no $146 call"), ("zzzz stop 5", "no live price for ZZZZ")])
def test_the_picker_says_what_is_wrong_before_enter(nvda, text, says):
    choice, = picks(nvda, text)
    assert says in choice["name"] and "`" not in choice["name"]
    assert is_private(nvda.entry(choice["value"])), "picking the warning posts nothing"


def test_the_picker_says_when_a_line_adds_to_a_trade(nvda):
    nvda.entry("nvda 145c 1/15")
    assert picks(nvda, "nvda 145c 1/15 2.10")[0]["name"].startswith("Add to NVDA $145 call Jan 15 @ 2.10")
    assert picks(nvda, "nvda 6.10 145p 1/15")[0]["name"].startswith("NVDA $145 put"), "a put is another trade"


def test_a_ticker_or_a_company_name_still_gets_the_ticker_list(nvda, monkeypatch):
    asked = []
    monkeypatch.setattr(ta, "ticker_choices", lambda q: asked.append(q) or [{"name": "AMD - Advanced Micro", "value": "AMD"}])
    assert picks(nvda, "am")[0]["value"] == "AMD" and picks(nvda, "advanced mic")[0]["value"] == "AMD"
    assert asked == ["am", "advanced mic"]


def test_every_choice_fits_what_discord_takes(nvda):
    long = "nvda stop 138 5% note " + "a longer thought about it " * 8
    for text in (long, long[:95], "nvda 145c " + long[5:90]):
        for c in picks(nvda, text):
            assert len(c["name"]) <= 100 and len(c["value"]) <= 100
    nvda.entry(long)                    # too long to be a choice: Discord sends what was typed
    assert latest().stop == 138.0 and latest().note == long.split("note ")[1].strip()


def test_a_long_line_is_never_posted_cut_short(nvda):
    ramble = "strong group and it is leading the whole market today on real volume, all morning so far, "
    for text in (f"nvda 145 {ramble} stop 138 stop 137", f"nvda 145c {ramble} stop 138"):
        assert len(text) > 100
        choice, = picks(nvda, text)
        assert is_private(nvda.entry(choice["value"])) and not store.open_trades(UT_GUILD)
    nvda.entry("nvda 5%")
    typed = f"nvda half 141 {ramble}"
    assert not picks(nvda, typed, "exit"), "Discord then sends what was typed"
    nvda.exit(typed)
    assert latest().remaining == store.Fraction(1, 2) and latest().fills[0].note == ramble.strip(" ,")


# ── a stop that is a place ───────────────────────────────────────────────────

def test_lod_works_in_every_place_a_stop_is_typed(nvda):
    nvda.entry("nvda", stop="LOD")
    assert latest().stop == 137.42
    trade = latest()
    nvda.days["NVDA"] = (138.05, 141.9)
    ta._warm.clear()
    form = {"custom_id": f"ta|edit|{trade.id}|1", "components": [{"type": 1, "components": [
        {"type": 4, "custom_id": "stop", "value": "low of the day"}]}]}
    nvda.send({**base(), "type": 5, "data": form})
    assert latest().stop == 138.05


def test_no_low_of_the_day_yet_is_said(nvda):
    nvda.days.clear()
    reply = nvda.entry("nvda stop lod")
    assert is_private(reply) and "no low of the day" in reply["data"]["content"] and not store.open_trades(UT_GUILD)


@pytest.mark.parametrize("day,want", [({"l": 137.42, "h": 141.9}, (137.42, 141.9)), ({"l": 0, "h": 0}, None), ({}, None)])
def test_the_day_range_comes_from_the_vendors_day(monkeypatch, day, want):
    from api.services import massive

    class Client:
        def get_quote(self, _s):
            return type("R", (), {"value": {"day": day}})()
    monkeypatch.setattr(massive, "_get_client", lambda: Client())
    assert ta.fetch_day("NVDA") == want and ta.fetch_day("SPX") is None


def test_the_newest_seconds_are_in_the_low_and_high(monkeypatch):
    """The vendor's day runs up to two minutes behind: a stop at the low of the day must not miss the low just made."""
    import datetime as dt

    from api.services import massive
    clock, asked = {}, []
    day, seconds = {"l": 137.42, "h": 141.9}, [{"l": 137.3, "h": 138.0}, {"l": 137.8, "h": 142.2}]

    class Client:
        def get_quote(self, _s):
            return type("R", (), {"value": {"day": day}})()

        def get_rest_json(self, path, timeout):
            asked.append([int(x) / 1000 for x in path.split("?")[0].split("/")[-2:]])
            if clock.get("down"):
                raise OSError("no answer")
            return {"results": seconds}
    monkeypatch.setattr(massive, "_get_client", lambda: Client())
    monkeypatch.setattr(ta.time, "time", lambda: clock["now"])

    def at(hour, minute, second=0):
        return dt.datetime(2026, 12, 29, hour, minute, second, tzinfo=ta.chart.ET).timestamp()

    def look(*when):
        clock["now"] = at(*when)
        return ta.fetch_day("NVDA")
    assert look(12, 0) == (137.3, 142.2) and asked[-1][0] == at(11, 56) and asked[-1][1] < at(12, 0)
    assert look(9, 31) == (137.3, 142.2) and asked[-1][0] == at(9, 30), "nothing from before the open"
    assert look(16, 1) == (137.3, 142.2) and asked[-1][1] < at(16, 0), "nor from after the close"
    asked.clear()
    assert look(9, 0) == look(17, 0) == (137.42, 141.9) and not asked
    clock["down"] = True
    assert look(12, 0) == (137.42, 141.9), "they only help"
    clock["down"] = False
    day.update(l=0, h=0)
    assert look(9, 30, 40) == (137.3, 142.2), "the first minute has no candle yet"
    assert look(12, 0) is None and look(9, 0) is None, "four minutes are not a day"


def test_a_percent_stop_is_from_the_price_paid(nvda):
    nvda.entry("nvda stop 5%")
    assert latest().stop == 133.0
    nvda.exit()
    nvda.entry("nvda 145c 1/15 stop 50%")
    assert (latest().stop, latest().stop_on) == (1.18, "option")


# ── post first, finish after ─────────────────────────────────────────────────

def receipt(d):
    return [c for c in d.discord.of("POST") if c["json"].get("components")][-1]["json"]


def menus(message):
    return {b["custom_id"].split("|")[1]: b for r in message["components"] for b in r["components"] if b["type"] == 3}


def pick(d, message, menu, value):
    return d.send({**base(), "type": 3, "message": message, "data": {"custom_id": menus(message)[menu]["custom_id"],
                                                                    "component_type": 3, "values": [value]}})


CHARTS = ["Daily", "1 hour", "30 min", "5 min"]


def test_a_quick_entry_offers_only_what_is_missing(nvda):
    nvda.entry("nvda")
    assert list(menus(receipt(nvda))) == ["tagsetup", "tagsize"] and list(buttons(receipt(nvda))) == [*CHARTS, "Set a stop", "Undo"]
    store.undo_entry(latest().id, "1")
    nvda.entry("nvda 5% launchpad")
    assert not menus(receipt(nvda)) and list(buttons(receipt(nvda))) == [*CHARTS, "Set a stop", "Undo"]
    store.undo_entry(latest().id, "1")
    nvda.entry("nvda 5% launchpad stop 138")
    assert not menus(receipt(nvda)) and list(buttons(receipt(nvda))) == [*CHARTS, "Undo"]


def test_picking_a_setup_and_a_size_puts_both_on_the_alert(nvda):
    nvda.entry("nvda")
    note = receipt(nvda)
    done = pick(nvda, note, "tagsetup", "Launchpad")
    assert done["type"] == 7 and done["data"]["content"].startswith("On the alert: Launchpad.")
    done = pick(nvda, {**note, **done["data"]}, "tagsize", "10%")
    assert "Launchpad, size 10%" in done["data"]["content"]
    chosen = [o["value"] for m in menus(done["data"]).values() for o in m["options"] if o.get("default")]
    assert chosen == ["Launchpad", "10%"], "what was picked stays on show"
    assert (latest().setup, latest().size) == ("Launchpad", "10%")
    drawn = nvda.discord.of("PATCH", image=True)[-1]
    assert "Launchpad" in str(drawn["json"]) and "10%" in str(drawn["json"])


def test_what_was_tried_on_the_dev_server_is_not_offered_on_the_real_one(nvda):
    nvda.send(command("entry", guild=DEV_GUILD, trade="nvda", setup="Zebra test", size="69%"))
    nvda.entry("nvda")
    offered = [o["value"] for m in menus(receipt(nvda)).values() for o in m["options"]]
    assert "Zebra test" not in offered and "69%" not in offered


def test_the_menus_start_with_the_traders_own_and_fit(nvda):
    nvda.entry("nvda", setup="Gap fill", size="7%")
    nvda.entry("nvda 145c 1/15")
    m = menus(receipt(nvda))
    assert m["tagsetup"]["options"][0]["value"] == "Gap fill" and m["tagsize"]["options"][0]["value"] == "7%"
    for menu in m.values():
        values = [o["value"] for o in menu["options"]]
        assert len(values) <= 25 and len(set(values)) == len(values) and values[-1] == ta.OTHER
        assert len(menu["custom_id"]) <= 100


def test_typing_another_setup_and_setting_a_stop(nvda):
    nvda.entry("nvda")
    note = receipt(nvda)
    form = pick(nvda, note, "tagsetup", ta.OTHER)
    assert form["type"] == 9 and len(form["data"]["title"]) <= 45
    assert [b["custom_id"] for r in form["data"]["components"] for b in r["components"]] == ["setup"]

    def submit(what, value):
        return nvda.send({**base(), "type": 5, "message": note, "data": {
            "custom_id": f"ta|tag{what}|{latest().id}|1",
            "components": [{"type": 1, "components": [{"type": 4, "custom_id": what, "value": value}]}]}})
    submit("setup", "Gap fill")
    assert latest().setup == "Gap fill"
    form = nvda.press(buttons(note)["Set a stop"])
    assert form["type"] == 9 and form["data"]["components"][0]["components"][0]["custom_id"] == "stop"
    done = submit("stop", "lod")
    assert latest().stop == 137.42 and "Move the stop" in buttons(done["data"])
    refused = submit("stop", "150")
    assert is_private(refused) and latest().stop == 137.42


def test_only_the_trader_can_finish_their_alert(nvda):
    nvda.entry("nvda")
    menu = menus(receipt(nvda))["tagsetup"]
    reply = nvda.send({**base("2"), "type": 3, "message": receipt(nvda),
                       "data": {"custom_id": menu["custom_id"], "values": ["Launchpad"]}})
    assert is_private(reply) and latest().setup == ""


def test_a_double_check_stays_on_the_receipt(nvda):
    nvda.entry("nvda @60")
    note = receipt(nvda)
    assert note["content"].startswith("**Check the price:**")
    assert "**Check the price:**" in pick(nvda, note, "tagsize", "5%")["data"]["content"]


def test_two_quick_picks_leave_both_on_the_picture(nvda, monkeypatch):
    """The first redraw is slow. It must not land last with only its own pick on it."""
    nvda.entry("nvda")
    trade, drawn, slow, started = latest(), [], threading.Event(), threading.Event()

    def picture(spec, *_):
        words = str(spec)
        if not started.is_set():
            started.set()
            slow.wait(5)
        return words.encode()
    monkeypatch.setattr(ta, "_picture", picture)
    monkeypatch.setattr(ta, "_on_message", lambda *a, **kw: drawn.append(str(kw)))
    store.edit_entry(trade.id, "1", setup="Launchpad")
    first = threading.Thread(target=ta._redraw, args=(trade.id, nvda.fetch_bars))
    first.start()
    assert started.wait(5)
    store.edit_entry(trade.id, "1", size="10%")
    second = threading.Thread(target=ta._redraw, args=(trade.id, nvda.fetch_bars))
    second.start()
    second.join(0.3)
    slow.set()
    first.join(5), second.join(5)
    assert len(drawn) == 2 and "Launchpad" in drawn[-1] and "10%" in drawn[-1]


def test_an_edit_writes_only_what_it_was_given(nvda):
    nvda.entry("nvda 5% launchpad stop 138 note plan")
    t = store.edit_entry(latest().id, "1", size="10%")
    assert (t.size, t.setup, t.stop, t.note) == ("10%", "Launchpad", 138.0, "plan")


# ── an exit on one line ──────────────────────────────────────────────────────

@pytest.mark.parametrize("text,left,price,note", [
    ("nvda half 3.10", "1/2", 3.10, ""), ("nvda 1/3 @3.10 into strength", "2/3", 3.10, "into strength"),
    ("sold a quarter of nvda at 3.10", "3/4", 3.10, ""), ("nvda 3.10", "0", 3.10, ""), ("nvda", "0", 2.35, ""),
    ("nvda 145c jan 15 half 3.10", "1/2", 3.10, ""), ("trim nvda 25%", "3/4", 2.35, ""), ("nvda all 0", "0", 0.0, "")])
def test_an_exit_on_one_line(nvda, text, left, price, note):
    nvda.entry("nvda 145c 1/15")
    trade = latest()
    reply = nvda.exit(text)
    assert not is_private(reply), reply["data"].get("content")
    t = store.get(trade.id)
    assert (str(t.remaining), t.fills[-1].price, t.fills[-1].note) == (left, price, note)


def test_the_exit_picker_reads_the_line_back(nvda):
    nvda.entry("nvda 145c 1/15")
    nvda.entry("nvda")
    names = [c["name"] for c in picks(nvda, "nvda half 3.10", "exit")]
    assert len(names) == 2 and all(n.endswith("· sell 1/2 @ 3.10") for n in names)
    choice, = picks(nvda, "nvda 145c half 3.10", "exit")
    assert choice["name"] == "NVDA $145 calls · Jan 15 @ 2.35 · sell 1/2 @ 3.10"
    for sent in (choice["value"], choice["name"]):              # the words come back after a click into the field
        nvda.exit(sent)
        t = next(t for t in store.open_trades(UT_GUILD, "1") if t.contract)
        assert str(t.remaining) == "1/2" and t.fills[-1].price == 3.10
        store.undo_exit(t.fills[-1].id, "1")


def test_the_list_line_with_more_typed_after_it(nvda):
    nvda.entry("nvda 145c 1/15")
    nvda.exit("nvda half 3.10")
    listed = picks(nvda, "nvda", "exit")[0]["name"]
    assert "1/2 left" in listed
    nvda.exit(listed + " 1/4 3.50")
    assert (str(latest().remaining), latest().fills[-1].price) == ("1/4", 3.50)


@pytest.mark.parametrize("text,says", [("nvda hlaf 3.10", "hlaf 3.10"), ("amd half 3.10", "no open trade in"),
                                       ("nvda half 3.10 3.20", "3.20")])
def test_an_exit_line_with_a_mistake_sells_nothing(nvda, text, says):
    nvda.entry("nvda 145c 1/15")
    assert says in picks(nvda, text, "exit")[0]["name"].replace("`", "")
    assert is_private(nvda.exit(text)) and latest().remaining == 1


def test_expirations_said_in_words():
    def day(text, strike=""):
        at = text.index(strike)
        window, at = opt.find_expiry(text, NOON, (at, at + len(strike)) if strike else None)
        return window[1].isoformat() if window else None, text[at[0]:at[1]] if at else ""
    assert day("145c eom") == ("2026-12-31", "eom") and day("80c end of january") == ("2027-01-29", "end of january")
    assert day("30c 3/2027") == ("2027-03-19", "3/2027") and day("145c jan15") == ("2027-01-15", "jan15")
    assert day("145c june for tomorrow", "145c")[1] == "june" and day("june for tomorrow 145c", "145c")[1] == "tomorrow"
    assert day("weekly 145c 1/15", "145c")[1] == "1/15", "a full date beats a loose word, wherever it is"
    assert day("145c and i will add tomorrow", "145c") == (None, "")


def test_the_command_asks_for_one_thing():
    entry = next(c for c in ta.build_trade_commands() if c["name"] == "entry")
    first = entry["options"][0]
    assert first["name"] == "trade" and first["required"] and first["autocomplete"]
    assert all(len(o["description"]) <= 100 for c in ta.build_trade_commands() for o in c.get("options", []))
    assert not re.search(r"[—–]", str(ta.build_trade_commands()))
