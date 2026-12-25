"""(2026-12-24) ONE STATE, ONE DATE; A MARK THAT FIRED IS SAID BEFORE ONE THAT DID NOT (`door_said_once`).

A staged setup (arm, then buy) that shows its armed state twice, as a shaded background and as a marker on the arming bar,
had both of the check line's two slots taken by that one state, with two different "most recently" dates, and its buy,
which fired, was never named: the reply read as if the buy never fires. Fixtures are this file's own."""
import datetime as dt

import pytest

from api.services import door_said_once as dso
from api.services import door_self_verify as dsv
from api.services import reply_claims, reply_voice

DAY = 86400
T0 = int(dt.datetime(2024, 1, 2, tzinfo=dt.timezone.utc).timestamp())
N = 300
BARS = [{"t": T0 + i * DAY, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(N)]
DAILY = {"sym": "COST", "tf": "D", "bars": 1500, "to": "2025-12-11"}


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.delenv(dso.ENV, raising=False)


def _ev(key, label, count, last=None, back=400, **kw):
    return {"key": key, "label": label, "count": count, "on": count, "last": last, "back": back, **kw}


def _col(at, n=N):
    return [1 if i in at else 0 for i in range(n)]


def _span(stretches, n=N):
    on = {i for a, b in stretches for i in range(a, b + 1)}
    return [1 if i in on else None for i in range(n)]


ARMED_BG = _ev("armed", "Armed", 3, "2 Dec 2025", same_as="arm")
ARM = _ev("arm", "Setup armed", 3, "21 Oct 2025")
BUY = _ev("buy", "Buy", 2, "14 Oct 2025")
CANCEL = _ev("cancel", "Cancelled", 0)


# ---------------------------------------------------------------------------------------------- the line
def test_one_state_shown_twice_is_said_once_and_the_buy_that_fired_is_named():
    line = dsv.verified_line({**DAILY, "events": [ARMED_BG, ARM, BUY]})
    assert line == ("On the last 1500 daily bars, ending 11 Dec, `Setup armed` fired 3 times, most recently 21 Oct 2025; "
                    "`Buy` fired 2 times, most recently 14 Oct 2025; scroll back on the chart to see them."), line
    assert "2 Dec" not in line                          # one event, one date
    assert all(reply_claims.DOOR_LINE.search(x.strip()) for x in reply_voice.sentences(line))


def test_a_mark_that_fired_takes_the_slot_before_one_that_did_not():
    line = dsv.verified_line({**DAILY, "events": [ARM, CANCEL, BUY]})
    assert "`Buy` fired 2 times" in line, line
    assert line.endswith("scroll back on the chart to see them; `Cancelled` has not fired."), line


def test_one_that_fired_and_one_that_did_not_read_in_that_order():
    line = dsv.verified_line({**DAILY, "events": [CANCEL, BUY]})
    assert line == ("On the last 1500 daily bars, ending 11 Dec, `Buy` fired 2 times, most recently 14 Oct 2025; scroll back "
                    "on the chart to see them; `Cancelled` has not fired."), line


def test_CONTROL_an_asked_alert_that_never_fired_keeps_its_slot():
    alert = _ev("__alert", "Alert", 0, unmarked=True)
    line = dsv.verified_line({**DAILY, "events": [alert, ARM, BUY]})
    assert line.startswith("On the last 1500 daily bars, ending 11 Dec, `Alert` has not fired; `Setup armed` fired 3 times"), line
    line = dsv.verified_line({**DAILY, "events": [ARM, BUY, alert]})      # not asked: last, and never said
    assert "Alert" not in line, line


def test_beside_a_results_table_the_state_is_said_once_too():
    line = dsv.verified_line({**DAILY, "bars": 1600, "events": [ARMED_BG, ARM, BUY], "results": [["Trades", "2"]]})
    assert "`Armed`" not in line and "the newest `Buy` is on 14 Oct 2025" in line, line


def test_CONTROL_a_background_whose_marker_is_not_said_stays():
    alone = _ev("armed", "Armed", 3, "2 Dec 2025", same_as="gone")
    line = dsv.verified_line({**DAILY, "events": [alone, BUY]})
    assert "`Armed` fired 3 times" in line and "`Buy` fired 2 times" in line, line


def test_CONTROL_two_marks_that_fired_are_said_as_before_and_a_third_is_left_out():
    third = _ev("exit", "Exit", 4, "1 Dec 2025")
    line = dsv.verified_line({**DAILY, "events": [ARM, BUY, third]})
    assert line == ("On the last 1500 daily bars, ending 11 Dec, `Setup armed` fired 3 times, most recently 21 Oct 2025; "
                    "`Buy` fired 2 times, most recently 14 Oct 2025; scroll back on the chart to see them."), line


def test_CONTROL_marks_that_never_fired_read_as_before():
    quiet = [_ev("a", "Armed", 0), _ev("b", "Buy", 0)]
    assert dsv.verified_line({**DAILY, "events": quiet}) == (
        "On the last 1500 daily bars, ending 11 Dec, `Armed` has not fired; `Buy` has not fired.")


def test_switched_off_the_line_is_as_it_was(monkeypatch):
    monkeypatch.setenv(dso.ENV, "off")
    line = dsv.verified_line({**DAILY, "events": [ARMED_BG, ARM, BUY]})
    assert "`Armed` fired 3 times, most recently 2 Dec 2025; `Setup armed` fired 3 times" in line and "Buy" not in line
    line = dsv.verified_line({**DAILY, "events": [ARM, CANCEL, BUY]})
    assert "`Cancelled` has not fired" in line and "Buy" not in line, line


# ------------------------------------------------------------------------------- the pairing, from the run
OUTS = {"armed": {"type": "background", "label": "Armed"}, "arm": {"type": "marker", "label": "Setup armed"},
        "buy": {"type": "marker", "label": "Buy"}}


def test_a_background_that_begins_where_a_marker_fires_is_that_marker_s_state():
    cols = {"armed": _span([(40, 70), (150, 180), (250, 280)]), "arm": _col({40, 150, 250}), "buy": _col({60, 170})}
    assert dso.same_state(OUTS, cols) == {"armed": "arm"}


def test_a_background_shown_from_the_bar_after_the_arming_bar_is_paired_too():
    cols = {"armed": _span([(41, 70), (151, 180)]), "arm": _col({40, 150}), "buy": _col({60})}
    assert dso.same_state(OUTS, cols) == {"armed": "arm"}


def test_CONTROL_a_background_that_begins_elsewhere_is_its_own_state():
    cols = {"armed": _span([(45, 70), (150, 180)]), "arm": _col({40, 150}), "buy": _col({60})}
    assert dso.same_state(OUTS, cols) == {}


def test_CONTROL_a_marker_that_fires_more_often_than_the_state_begins_is_not_it():
    cols = {"armed": _span([(40, 70)]), "arm": _col({40, 55}), "buy": _col({60})}
    assert dso.same_state(OUTS, cols) == {}


def test_CONTROL_switched_off_nothing_is_paired(monkeypatch):
    monkeypatch.setenv(dso.ENV, "off")
    cols = {"armed": _span([(40, 70)]), "arm": _col({40}), "buy": _col({60})}
    assert dso.same_state(OUTS, cols) == {}


def test_the_run_s_facts_carry_the_pairing_and_the_line_names_the_buy():
    cols = {"armed": _span([(40, 70), (150, 180), (250, 280)]), "arm": _col({40, 150, 250}), "buy": _col({60, 170})}
    facts = dsv._facts("COST", "D", BARS, {"outputs": OUTS}, cols, True)
    bg = next(e for e in facts["events"] if e["key"] == "armed")
    assert bg["same_as"] == "arm" and bg["count"] == 3
    line = dsv.verified_line(facts)
    assert "`Setup armed` fired 3 times" in line and "`Buy` fired 2 times" in line and "`Armed`" not in line, line
