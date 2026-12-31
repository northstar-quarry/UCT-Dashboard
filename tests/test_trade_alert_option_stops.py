"""An option's stop, said both ways: a price of the stock, or of the option itself.

Until 2026-12-30 only the first was taken, and "stop 1.50" on a call bought at 2.35 refused the whole alert."""
import re
import sqlite3
from fractions import Fraction

import pytest

from api.services import trade_alert_chart as chart
from api.services import trade_alert_line as line
from api.services import trade_alert_options as opt
from api.services import trade_alert_record as record
from api.services import trade_alert_store as store
from api.services import trade_alert_watch as watch
from api.services import trade_alerts as ta
from tests.discord_harness import UT_GUILD
from tests.test_trade_alert_options import NOW, card, edit_form, row, submit, trade, vendor  # noqa: F401
from tests.test_trade_alert_watch import live, messages  # noqa: F401
from tests.test_trade_alerts import buttons, desk, is_private  # noqa: F401

CALL, PUT = "O:NVDA270115C00145000", "O:NVDA270115P00140000"


def latest():
    return store.open_trades(UT_GUILD)[0]


def held():
    return latest().stop, latest().stop_on


# ── which one it is ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw,cp,stock,now,want", [
    ("138", "C", 140.0, 2.35, (138.0, "")), ("1.50", "C", 140.0, 2.35, (1.5, "option")),
    ("$1.50", "C", 140.0, 2.35, (1.5, "option")), ("50%", "C", 140.0, 2.40, (1.2, "option")),
    ("-50%", "C", 140.0, 2.40, (1.2, "option")), ("", "C", 140.0, 2.35, (None, "")),
    ("142", "P", 140.0, 4.10, (142.0, "")), ("3", "P", 140.0, 4.10, (3.0, "option")),
    ("2.8", "C", 5.0, 3.0, (2.8, "option")), ("4.5", "C", 5.0, 3.0, (4.5, "")),     # deep in the money, on a cheap stock
    ("4.6", "C", 5.0, 4.8, (4.6, "option")), ("4.9", "P", 5.0, 5.1, (4.9, "option")),       # a put's cannot be under its stock
    ("5.3", "P", 5.0, 7.1, (5.3, "")), ("6.8", "P", 5.0, 7.1, (6.8, "option")),     # between the two: the nearer one
    ("1.50", "C", None, 2.35, (1.5, "option")), ("138", "C", None, 2.35, (138.0, "")),     # no price for the stock
    ("138", "C", 140.0, None, (138.0, "")), ("7350", "C", 7400.0, 96.0, (7350.0, "")), ("60", "C", 7400.0, 96.0, (60.0, "option"))])
def test_the_number_says_which_price_it_is(raw, cp, stock, now, want):
    assert ta.option_stop(raw, "NVDA", cp, stock=stock, now=now, paid=now) == want


@pytest.mark.parametrize("raw,cp,now,says", [
    ("142", "C", 2.35, "A stop at $142.00 is on the wrong side for a call with NVDA at $140.00."),
    ("138", "P", 4.10, "A stop at $138.00 is on the wrong side for a put with NVDA at $140.00."),
    ("3", "C", 2.35, "A stop at $3.00 does not fit NVDA, at $140.00, nor the call, at $2.35."),
    ("3", "C", None, "and I have no price for the call right now"),
    ("100%", "C", 2.35, "`100%` is not a stop I can use"), ("0%", "C", 2.35, "not a stop"), ("soon", "C", 2.35, "not a stop I can read")])
def test_a_stop_that_is_neither_is_refused_and_told_why(raw, cp, now, says):
    with pytest.raises(store.TradeError, match=re.escape(says)):
        ta.option_stop(raw, "NVDA", cp, stock=140.0, now=now, paid=2.35)


def test_a_percent_is_of_what_was_paid_and_is_held_against_the_price_now():
    kw = {"stock": 140.0, "paid": 2.0, "done": "changed"}
    assert ta.option_stop("50%", "NVDA", "C", now=5.0, **kw) == (1.0, "option")
    with pytest.raises(store.TradeError, match=re.escape("The call is at $0.90, already past a stop at $1.00. Nothing was changed.")):
        ta.option_stop("50%", "NVDA", "C", now=0.9, **kw)


# ── posting one ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("words,stop", [("stop 1.50", 1.5), ("sl 1.50", 1.5), ("1.50 stop", 1.5), ("stop 50%", 1.18),
                                        ("50% stop", 1.18), ("stop -50%", 1.18), ("stop 1.50 size 1%", 1.5)])
def test_one_line_posts_it_and_the_picker_reads_it_back_the_same(desk, vendor, words, stop):      # noqa: F811
    typed = f"nvda 145c 1/15 {words}"
    said = ta.line_choices({"guild_id": UT_GUILD, "member": {"user": {"id": "1"}}}, typed, desk.fetch_bars, NOW)
    assert f"stop {stop:.2f} on the call" in said[0]["name"]
    card(desk.entry(typed))
    assert held() == (stop, "option") and latest().contract == CALL
    again = line.read_entry(said[0]["name"], NOW, ta.SETUPS)        # Discord can send the words instead of the value
    assert (again.problem, again.fields["stop"]) == ("", f"{stop:.2f}")


def test_the_alert_and_its_picture_say_whose_price_it_is(desk, vendor, monkeypatch):               # noqa: F811
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda spec, b: drawn.append(spec) or real(spec, b))
    c = card(desk.entry(contract="145c 1/15", stop="1.50", size="2%"))
    assert "Stop $1.50 on the call (-36.2%)" in c["description"]
    facts = {f.label: (f.value, f.hint) for f in drawn[-1].facts}
    assert facts["Stop"] == ("$1.50", "36.2% away") and facts["Risk"] == ("0.72%", ""), "2% of the account x 36.2%"
    assert [m.label for m in drawn[-1].marks] == ["NVDA"], "$1.50 is not a level on the stock's chart"
    desk.exit(price="3.20")
    assert drawn[-1].beside == "+1.0R", "0.85 made for 0.85 risked"


def test_a_stop_on_the_stock_is_as_it_was(desk, vendor, monkeypatch):                              # noqa: F811
    drawn, real = [], chart.render
    monkeypatch.setattr(chart, "render", lambda spec, b: drawn.append(spec) or real(spec, b))
    c = card(desk.entry(contract="145c 1/15", stop="138", size="2%"))
    assert "Stop NVDA at $138.00" in c["description"] and held() == (138.0, "")
    facts = {f.label: (f.value, f.hint) for f in drawn[-1].facts}
    assert facts["Stop"] == ("$138.00", "stock price")
    assert "Risk" not in facts, "a share price says nothing about the option's, and its size is there already"
    assert [(m.label, m.price) for m in drawn[-1].marks][1] == ("Stop", 138.0)
    desk.exit(price="3.20")
    assert drawn[-1].beside == "", "a stop on the stock is not a risk in dollars of the option"


def test_a_put_takes_both(desk, vendor):                                                           # noqa: F811
    card(desk.entry(contract="140p Jan 15", stop="2"))
    assert held() == (2.0, "option") and "Stop $2.00 on the put" in ta.entry_embed(latest())["description"]
    desk.exit()
    card(desk.entry(contract="140p Jan 15", stop="143"))
    assert held() == (143.0, "")


# ── changing it ──────────────────────────────────────────────────────────────

def test_every_form_takes_it(desk, vendor):                                                        # noqa: F811
    entry = desk.entry(contract="145c 1/15")
    t = latest()
    said = submit(desk, f"ta|tagstop|{t.id}|1", stop="1.50")["data"]["content"]
    assert said.startswith("On the alert: stop $1.50 on the call.") and held() == (1.5, "option")
    box = next(r["components"][0] for r in edit_form(desk, entry)["data"]["components"] if r["components"][0]["custom_id"] == "stop")
    assert box["value"] == "1.5" and "option" in box["label"] and len(box["label"]) <= 45
    submit(desk, f"ta|edit|{t.id}|1", stop="138", setup="", size="", note="")
    assert held() == (138.0, ""), "from the option to its stock"
    submit(desk, f"ta|stop|{t.id}|1", stop="1.20")
    assert held() == (1.2, "option")
    card(submit(desk, f"ta|add|{t.id}|1", price="2.50", stop="1.75"))
    assert held() == (1.75, "option") and latest().adds
    submit(desk, f"ta|edit|{t.id}|1", stop="", setup="", size="", note="")
    assert held() == (None, "")


def test_a_second_entry_moves_the_stop_of_the_one_that_is_on(desk, vendor):                        # noqa: F811
    desk.entry(contract="145c 1/15", stop="138")
    c = card(desk.entry(contract="145c 1/15", stop="1.50"))
    assert held() == (1.5, "option") and "Stop $1.50 on the call" in c["description"] and len(store.open_trades(UT_GUILD)) == 1


def test_a_stop_follows_the_option_into_profit(desk, vendor):                                      # noqa: F811
    desk.entry(contract="145c 1/15", stop="1.50")
    t = latest()
    vendor.rows = [row(CALL, 4.90, 5.10)]
    ta._warm.clear()
    submit(desk, f"ta|edit|{t.id}|1", stop="3.50", setup="", size="", note="")
    assert held() == (3.5, "option") and latest().first_stop == 1.5
    bad = submit(desk, f"ta|edit|{t.id}|1", stop="5.50", setup="", size="", note="")
    assert is_private(bad) and "nor the call, at $5.00" in bad["data"]["content"] and held() == (3.5, "option")


@pytest.mark.parametrize("stop", [478.4106, 21000.55, 0.0375])
def test_sending_a_form_back_unchanged_never_moves_the_stop(desk, vendor, monkeypatch, stop):      # noqa: F811
    """A low of the day has four decimals. The form showed six digits, so any Edit moved the stop and started its watch again."""
    desk.prices["NVDA"] = stop * 1.02
    entry = desk.entry(stop=str(stop))
    store.claim_stop_hit(latest(), stop, NOW)
    box = {r["components"][0]["custom_id"]: r["components"][0].get("value", "") for r in edit_form(desk, entry)["data"]["components"]}
    assert float(box["stop"]) == stop, "every digit"
    desk.prices["NVDA"] = stop * 0.98                   # past the stop by now: only the size is being changed
    ta._warm.clear()
    assert submit(desk, f"ta|edit|{latest().id}|1", **{**box, "size": "5%"}) == {"type": 6}
    assert (latest().stop, latest().size) == (stop, "5%") and latest().stop_hit_at


def test_an_unchanged_stop_the_option_is_past_does_not_block_an_edit(desk, vendor):                # noqa: F811
    entry = desk.entry(contract="145c 1/15", stop="1.50")
    box = {r["components"][0]["custom_id"]: r["components"][0].get("value", "") for r in edit_form(desk, entry)["data"]["components"]}
    vendor.rows = [row(CALL, 0.90, 1.00)]
    ta._warm.clear()
    assert submit(desk, f"ta|edit|{latest().id}|1", **{**box, "size": "1%"}) == {"type": 6}
    assert held() == (1.5, "option") and latest().size == "1%"


def test_the_same_number_can_become_a_price_of_the_other(desk):                                    # noqa: F811
    t = store.add(trade(contract=PUT, entry=7.1, stop=5.3))
    assert (moved := store.move_stop(t.id, "1", 5.3, NOW + 5, "option")).stop_on == "option" and moved.stop_at == NOW + 5


# ── what it was measured in ──────────────────────────────────────────────────

def test_r_is_in_the_first_stop_and_only_when_that_was_on_the_option():
    def r(**kw):
        return trade(contract=CALL, entry=2.0, **kw).r_multiple(4.0)
    assert r(stop=1.0, stop_on="option") == pytest.approx(2)
    assert r(stop=3.0, stop_on="option", first_stop=1.0, first_stop_on="option") == pytest.approx(2), "raised since"
    assert r(stop=1.9, stop_on="option", first_stop=138.0) is None, "the risk first taken was a price of the stock"
    assert r(stop=138.0) is None
    assert trade(contract=PUT, entry=7.1, stop=5.3).r_multiple(8.0) is None, "a stock can cost less than its put"


def test_a_later_stop_on_the_option_does_not_become_the_risk_first_taken(desk, vendor):            # noqa: F811
    desk.entry(contract="145c 1/15", stop="138")
    late = NOW + store.CORRECTION_S + 1
    store.move_stop(latest().id, "1", 2.30, late, "option")
    assert (latest().first_stop, latest().first_stop_on, latest().risk) == (138.0, "", None)
    desk.exit()
    desk.entry(contract="145c 1/15", stop="138")
    store.move_stop(latest().id, "1", 1.50, NOW + 60, "option")
    assert latest().risk == pytest.approx(0.85), "put right a minute later: that is the risk taken"


def test_the_record_counts_its_r():
    t = trade(contract=CALL, entry=2.0, stop=1.0, stop_on="option", first_stop=1.0, first_stop_on="option", closed_at=NOW + 60,
              fills=(store.Fill("f", "a", 3.5, Fraction(1), "", NOW + 60),))
    assert record.summary([record.result(t)]).r == pytest.approx(1.5)


def test_a_log_from_before_reads_its_stops_as_the_stocks(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    monkeypatch.setenv("TRADE_ALERTS_DB_PATH", str(path))
    store.reset_for_tests()
    old = sqlite3.connect(path)
    monkeypatch.setattr(store, "_ADDED", (kept := store._ADDED)[:0])
    old.executescript(store._SCHEMA)
    for table, column, kind in kept:
        if not column.endswith("stop_on"):
            old.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
    old.execute("INSERT INTO trade_alerts (id, guild_id, channel_id, user_id, user_name, avatar_url, ticker, instrument, side, sign, "
                "entry, stop, size, note, opened_at, contract, first_stop) VALUES ('a','1','2','1','T','','NVDA','NVDA','long',1,2.35,"
                f"138,'','',1,'{CALL}',138)")
    old.commit()
    old.close()
    monkeypatch.setattr(store, "_ADDED", kept)
    t, = store.open_trades("1")
    assert (t.stop, t.stop_on, t.first_stop_on, t.risk) == (138.0, "", "", None)
    store.reset_for_tests()


# ── watching it ──────────────────────────────────────────────────────────────

OPEN = NOW - 2.5 * 3600


@pytest.mark.parametrize("bid,ask,quoted,told", [
    (1.44, 1.50, NOW, 1.47), (1.48, 1.52, NOW, 1.5), (1.52, 1.58, NOW, None),
    (0.90, 1.60, NOW, None), (1.00, 1.50, NOW, 1.25),               # a wide market: only once nobody asks more
    (0.0, 0.05, NOW, 0.05), (0.0, 0.0, NOW, None),                  # worth nothing; nobody quoting it
    (1.00, 1.10, OPEN - 60, None), (1.00, 1.10, OPEN + 1, 1.05)])   # yesterday's quote says nothing about today
def test_when_a_stop_on_the_option_is_reached(bid, ask, quoted, told):
    c = opt.Contract(CALL, 145, "C", opt.read_occ(CALL)[1], bid, ask, quoted=quoted)
    assert watch.look_option(trade(contract=CALL, entry=2.35, stop=1.5, stop_on="option"), c, OPEN) == told


def test_a_contract_the_vendor_does_not_answer_for_is_not_a_hit():
    assert watch.look_option(trade(contract=CALL, stop=1.5, stop_on="option"), None, OPEN) is None


def quoted_row(bid, ask, at, occ=CALL):
    r = row(occ, bid, ask)
    r["last_quote"]["last_updated"] = int(at * 1e9)
    return r


def test_the_option_is_watched_and_the_trader_told_once(live, vendor):                             # noqa: F811
    live.v.rows = [quoted_row(2.30, 2.40, NOW)]
    entry = live.entry(contract="145c 1/15", stop="1.50")
    card(entry)
    live.now = NOW
    live.snaps["NVDA"] = {}
    assert not messages(live.look(NOW + 10)) and not live.asked, "the stock is not asked for: its price says nothing here"
    live.v.rows = [quoted_row(1.40, 1.46, NOW + 15)]
    ta._warm.clear()
    note = messages(live.look(NOW + 20))[-1]["json"]
    assert note["embeds"][0]["title"] == "NVDA $145 call reached your $1.50 stop"
    assert "The call is at $1.43, -39.1% · -1.1R on the trade." in note["embeds"][0]["description"]
    assert "Move my stop" in str(note["components"]) and latest().stop_hit_price == 1.43
    ta._warm.clear()
    assert not messages(live.look(NOW + 30)), "once"


def test_both_kinds_are_watched_in_one_look(live, vendor):                                         # noqa: F811
    live.v.rows = [quoted_row(2.30, 2.40, NOW), quoted_row(4.00, 4.20, NOW, PUT)]
    card(live.entry(contract="145c 1/15", stop="1.50"))
    card(live.entry(contract="140p Jan 15", stop="143"))
    live.v.rows = [quoted_row(1.40, 1.46, NOW + 5), quoted_row(4.00, 4.20, NOW, PUT)]
    ta._warm.clear()
    titles = [m["json"]["embeds"][0]["title"] for m in messages(live.look(NOW + 60, price=143.2))]
    assert sorted(titles) == ["NVDA $145 call reached your $1.50 stop", "NVDA reached your $143.00 stop"]


def test_the_receipt_says_what_will_be_watched(live, vendor):                                      # noqa: F811
    card(live.entry(contract="145c 1/15", stop="1.50"))
    said = " ".join(str(c["json"].get("content")) for c in live.discord.calls if c.get("json"))
    assert "I will message you if the call reaches $1.50 while the market is open." in said


# ── a date is not a stop ─────────────────────────────────────────────────────

@pytest.mark.parametrize("text", ["nvda 145c 1/15 stop breakeven", "nvda 145c Jan 15 stop breakeven", "nvda 145c 1/15 stop if it loses the 9 ema",
                                  "nvda 140 1/2 stop breakeven"])
def test_the_date_in_front_of_the_word_is_not_the_stop(text):
    said = line.read_entry(text, NOW, ta.SETUPS)
    assert "stop" not in said.fields and said.problem.startswith("Where is the stop?")


@pytest.mark.parametrize("text", ["nvda 145c 1/15 138 stop", "nvda 145c Jan 15 138 stop", "138 stop nvda 145c 1/15"])
def test_a_price_in_front_of_the_word_still_is(text):
    f = line.read_entry(text, NOW, ta.SETUPS).fields
    assert f["stop"] == "138" and "15" in f["contract"]


def test_a_refusal_is_in_the_log(desk, vendor, caplog):                                            # noqa: F811
    with caplog.at_level("INFO"):
        desk.entry(contract="145c 1/15", stop="142")
    assert "refused: A stop at $142.00 is on the wrong side" in caplog.text
