"""(2026-12-21, shortfall triage theme #9) the check line under a reply that promised marks, or quoted numbers, the member's
chart does not show.

* A mark the build declares that fired on no bar of the run was left out when it was third or later in the list, under a
  reply describing it ("yellow flags mark follow-through days", "a red X a stop-out", "exit crosses").
* A results table's numbers were quoted from an intraday run of the bars the store holds (4,019 five-minute bars) under a
  stats panel the member's chart calculates on its own bars (capability-N535: "Trades 80" over a panel reading 19).
"""
from api.services import door_self_verify as dsv
from api.services import reply_claims, reply_voice


def _ev(label, count, last=None, back=0, **kw):
    return {"key": label.lower().replace(" ", "_"), "label": label, "count": count, "on": count, "last": last,
            "back": back, **kw}


N118 = [_ev("Distribution day", 8, "11 Dec", 191), _ev("Accumulation day", 1, "1 Dec", 1727), _ev("Follow-through day", 0)]
DAILY = {"sym": "AMD", "tf": "D", "bars": 1500, "to": "2026-12-11"}
INTRADAY = {"sym": "SPY", "tf": "5", "bars": 4019, "to": "2026-12-12"}
ROWS = [["Trades", "80"], ["Win rate", "36.25%"], ["Profit factor", "0.97"]]


# ---- a mark that never fired is said, wherever it sits ----

def test_a_third_mark_that_never_fired_is_said():
    line = dsv.verified_line({**INTRADAY, "events": N118})
    assert "`Follow-through day` has not fired" in line, line
    # after the scroll-back clause: there is nothing of it to scroll back for
    assert line.endswith("scroll back on the chart to see them; `Follow-through day` has not fired."), line
    assert all(reply_claims.DOOR_LINE.search(x.strip()) for x in reply_voice.sentences(line))


def test_beside_a_results_table_the_silent_mark_is_said_with_the_newest_ones():
    ev = [_ev("Entry", 17, "2 Jan", 237), _ev("Exit: close under EMA", 12, "6 Jan", 235), _ev("Exit: stop hit", 0)]
    line = dsv.verified_line({**DAILY, "events": ev, "results": ROWS})
    assert line.endswith("the newest `Entry` is on 2 Jan; the newest `Exit: close under EMA` is on 6 Jan; "
                         "`Exit: stop hit` has not fired."), line


def test_at_most_two_silent_marks_are_added():
    ev = N118[:2] + [_ev(f"Quiet {i}", 0) for i in range(4)]
    line = dsv.verified_line({**INTRADAY, "events": ev})
    assert "`Quiet 0` has not fired" in line and "`Quiet 1` has not fired" in line and "Quiet 2" not in line, line


def test_CONTROL_a_third_mark_that_fired_is_still_left_out():
    ev = N118[:2] + [_ev("Follow-through day", 3, "5 Dec", 300)]
    line = dsv.verified_line({**INTRADAY, "events": ev})
    assert "Follow-through day" not in line, line


def test_CONTROL_an_alert_that_never_fired_is_not_a_mark():
    ev = N118[:2] + [_ev("Alert", 0, unmarked=True)]
    assert "Alert" not in dsv.verified_line({**INTRADAY, "events": ev})


def test_CONTROL_a_mark_the_states_line_names_is_left_to_it():
    line = dsv.verified_line({**INTRADAY, "events": N118, "unseen": ["Follow-through day"], "seen_states": 2})
    assert "`Follow-through day` never showed; the other two did." in line and "has not fired" not in line, line


def test_CONTROL_the_first_two_marks_are_said_as_before():
    line = dsv.verified_line({**INTRADAY, "events": N118[:2]})
    assert line == ("On the last 4019 5-minute bars, ending 12 Dec, `Distribution day` fired 8 times, most recently 11 Dec; "
                    "`Accumulation day` fired once, on 1 Dec; scroll back on the chart to see them.")


# ---- an intraday run's table numbers are never quoted ----

def test_an_intraday_runs_table_numbers_are_not_quoted():
    for tf in ("1", "5", "15", "60"):
        line = dsv.verified_line({**INTRADAY, "tf": tf, "events": N118[:1], "results": ROWS})
        assert line.startswith("On the chart: the table gives Trades, Win rate and Profit factor, counted over every bar"), line
        assert "80" not in line and "36.25" not in line and "0.97" not in line, line
        assert "the newest `Distribution day` is on 11 Dec" in line, line


def test_CONTROL_a_short_daily_run_still_quotes_its_numbers():
    line = dsv.verified_line({**DAILY, "bars": 700, "events": [], "results": ROWS})
    assert line == "On the last 700 daily bars, ending 11 Dec, the table reads Trades 80, Win rate 36.25% and Profit factor 0.97."
