"""⭐⭐ (2026-12-19, dev asks M008, M017, M026, M029, L012, L016) UCT's own lines read plainly. The graders' notes were
about sentences the door adds to a reply, not the assistant's words: a label pasted after "The newest", an axis-format
offer for a format already set, a "Not included" item worded as an instruction, a "scroll back" for a shade that
returns every session. Fixtures are the facts and texts of the saved turns. (The dock's half: `ownLinesReadPlainly.test.js`.)"""
from __future__ import annotations

import datetime as dt
import re

import pytest

from api.services import data_catalogue as cat, door_self_verify as v, reply_claims

DAILY = {"sym": "AAPL", "tf": "D", "bars": 1499, "from": "2020-12-15", "to": "2026-12-03", "lines": 3,
         "lookahead_checked": True}
TABLE = [["Trades", "26"], ["Win rate", "30.77%"], ["Total return", "+14.67%"]]
#: K001's own line, as sent on 2026-12-19 (its window wording as of 2026-12-20)
K001 = ("On the chart: the table gives Trades, Win rate and Total return, counted over every bar the indicator is "
        "calculated on. On the last 1499 daily bars, ending 3 Dec, the newest `Entry` is on 31 Aug; the newest `Exit` is on 11 Aug.")
#: M008's and L016's own lines, as sent
M008 = ("On the last 1499 daily bars, ending 3 Dec, `New 6-month low` fired 18 times, most recently 8 Apr 2025; scroll "
        "back on the chart to see them.")
L016_SENT = ("On the last 2999 5-minute bars, ending 4 Dec, `Last hour` fired 15 times, most recently 3 Dec; scroll back "
             "on the chart to see them.")
L016 = {"sym": "SPY", "tf": "5", "bars": 2999, "from": "2026-11-11", "to": "2026-12-04", "lines": 0,
        "lookahead_checked": True,
        "events": [{"key": "bg", "label": "Last hour", "count": 15, "on": 180, "last": "3 Dec", "back": 180}]}


def _event(label, last, back, count=18):
    return {"key": "e", "label": label, "count": count, "on": count, "last": last, "back": back}


# ── (1) M008: the newest-signal sentence ────────────────────────────────────────────────────────────────────────────

def test_M008_a_label_that_opens_with_new_is_not_pasted_after_the_newest():
    facts = {**DAILY, "results": TABLE, "events": [_event("New 6-month low", "8 Apr 2025", 416), _event("Exit", "11 Aug", 80)]}
    line = v.verified_line(facts)
    assert "the latest `New 6-month low` signal is on 8 Apr 2025; the newest `Exit` is on 11 Aug." in line
    assert "newest `New" not in line and reply_claims.DOOR_LINE.search(line)


@pytest.mark.parametrize("label", ["Last hour", "First green day", "Latest pivot", "Newest swing high", "new high"])
def test_M008_the_same_form_for_each_such_opening(label):
    line = v.verified_line({**DAILY, "results": TABLE, "events": [_event(label, "31 Aug", 66)]})
    assert f"the latest `{label}` signal is on 31 Aug." in line


def test_CONTROL_every_other_label_keeps_its_line_byte_for_byte():
    facts = {**DAILY, "results": TABLE, "events": [_event("Entry", "31 Aug", 66, 27), _event("Exit", "11 Aug", 80, 26)]}
    assert v.verified_line(facts) == K001
    # ...and a word that only starts with those letters is no such opening
    line = v.verified_line({**DAILY, "results": TABLE, "events": [_event("Newton cross", "31 Aug", 66)]})
    assert "the newest `Newton cross` is on 31 Aug." in line
    # the count sentence (no results table) is untouched: the dock rewords it (`dockText.withoutCountLine`)
    assert v.verified_line({**DAILY, "events": [_event("New 6-month low", "8 Apr 2025", 416)]}) == M008


# ── (2) M026 / M017: the axis-format offer ──────────────────────────────────────────────────────────────────────────

VOLUME = [6.56e7] * 160                                            # about 65,600,000, as M026's "Up day volume"


def _own_pane(**spec):
    return {"pane": "own", "outputs": {"up": {"type": "histogram", "label": "Up day volume", **spec}}}


@pytest.mark.parametrize("fmt", ["volume", "Volume"])
def test_M026_no_format_is_offered_to_an_output_that_already_declares_it(fmt):
    meta = _own_pane(format=fmt)
    assert v.check_raw_digits(meta, {"up": VOLUME}) == []
    assert v.run_advice(meta, {"up": VOLUME}, v.Intent()) == []
    assert v.advice_line(v.Verdict(ran=True, advice=v.run_advice(meta, {"up": VOLUME}, v.Intent()))) is None


@pytest.mark.parametrize("spec", [{}, {"format": "percent"}, {"format": None}])
def test_CONTROL_an_output_with_no_volume_format_is_still_offered_it(spec):
    advice = v.check_raw_digits(_own_pane(**spec), {"up": VOLUME})
    assert [f.code for f in advice] == ["raw-digits"]
    assert advice[0].sentence == ("`Up day volume` runs to about 6.56e+07; its axis can read in K / M / B "
                                  "(the output's Format setting: Volume)")


def test_M026_a_later_output_without_the_format_is_the_one_named():
    meta = {"pane": "own", "outputs": {"up": {"type": "histogram", "label": "Up day volume", "format": "volume"},
                                       "avg": {"type": "line", "label": "Average volume"}}}
    advice = v.check_raw_digits(meta, {"up": VOLUME, "avg": VOLUME})
    assert [f.key for f in advice] == ["avg"]


# ── (4) M029 / L012: the "Not included" item ────────────────────────────────────────────────────────────────────────

#: a bare verb that opens an instruction, and a word a limit cannot end on
_INSTRUCTION = re.compile(r"(?:draw|plot|show|build|add|make|use|read|put|mark|give)\b", re.I)
_DANGLING = re.compile(r"\b(?:on|in|at|of|to|for|with|from|by|or|and|the|a|an)\W*$", re.I)


def test_M029_the_extended_hours_limit_is_a_sentence_and_no_instruction():
    r = cat.with_stand_in_line("It tracks the premarket range.", cat.served_where_asked("premarket high and low lines"))
    assert r == ("It tracks the premarket range. Not included: pre-market and after-hours levels on a daily or longer "
                 "chart, or on a chart set to Regular Hours only (UCT's intraday bars cover 04:00 to 20:00 New York "
                 "only while the chart shows Extended Hours).")
    assert "Not included: draw" not in r and "—" not in r


def test_RAIL_every_limit_of_conditional_data_names_a_thing_never_an_action():
    assert cat.CONDITIONAL_DATA
    for fid, _rx, _served, real in cat.CONDITIONAL_DATA:
        assert real and real == real.strip() and not real.endswith("."), fid
        assert not _INSTRUCTION.match(real), f"{fid}: opens with an instruction: {real[:40]}"
        assert not _DANGLING.search(real), f"{fid}: ends on a dangling word: {real[-40:]}"
    # the rail can fail: the wording the graders read
    assert _INSTRUCTION.match("draw pre-market or after-hours levels on a daily or longer chart")
    assert _DANGLING.search("levels on a daily chart, or on")


def test_CONTROL_what_every_lane_is_told_and_the_other_limits_are_unchanged():
    assert cat.CONDITIONAL_DATA[0][2].startswith("UCT's intraday bars carry pre-market prints from 04:00 and after-hours")
    line = cat.with_actions_line("Built the alert.", cat.actions_asked("text me when it crosses"))
    assert line.startswith("Built the alert. Not included: ") and "pre-market" not in line


# ── (6) L016: "scroll back" for a shade that returns every session ──────────────────────────────────────────────────

def _five_minute_days(days):
    """Extended-hours 5-minute bars (04:00 to 20:00 New York, 192 a day) for each date; the last day stops at 07:00."""
    ny = v._ET
    out = []
    for n, day in enumerate(days):
        start = dt.datetime(day.year, day.month, day.day, 4, 0, tzinfo=ny)
        count = 36 if n == len(days) - 1 else 192
        out += [{"t": int((start + dt.timedelta(minutes=5 * i)).timestamp()), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}
                for i in range(count)]
    return out


DAYS = [dt.date(2026, 11, 16) + dt.timedelta(days=i) for i in range(19) if (dt.date(2026, 11, 16) + dt.timedelta(days=i)).weekday() < 5]
BARS = _five_minute_days(DAYS)
SHADE = {"pane": "price", "outputs": {"bg": {"type": "background", "label": "Last hour"}}}


def _last_hour(bars, days):
    """True on the 15:00 to 16:00 New York bars of ``days``."""
    out = []
    for b in bars:
        at = dt.datetime.fromtimestamp(b["t"], tz=v._ET)
        out.append(bool(at.hour == 15 and at.date() in days))
    return out


def test_L016_a_shade_on_every_session_is_never_something_to_scroll_back_for():
    col = _last_hour(BARS, set(DAYS[:-1]))                       # every finished session; the newest day is still pre-market
    facts = v._facts("SPY", "5", BARS, SHADE, {"bg": col}, True)
    (e,) = facts["events"]
    assert e["back"] >= v.FIRST_VIEW_BARS["5"] and e["each_session"] is True and e["count"] == len(DAYS) - 1
    line = v.verified_line(facts)
    assert "scroll back" not in line and line.endswith(f"`Last hour` fired {e['count']} times, most recently {e['last']}.")
    # the saved turn's own facts, with what the run now records
    said = v.verified_line({**L016, "events": [{**L016["events"][0], "each_session": True}]})
    assert said == L016_SENT.replace("; scroll back on the chart to see them", "")


def test_CONTROL_a_signal_on_few_sessions_and_any_daily_signal_are_still_pointed_to():
    assert v.verified_line(L016) == L016_SENT                    # no `each_session` on the facts: byte for byte
    rare = _last_hour(BARS, set(DAYS[:3]))
    facts = v._facts("SPY", "5", BARS, SHADE, {"bg": rare}, True)
    assert "each_session" not in facts["events"][0] and "scroll back on the chart to see them." in v.verified_line(facts)
    daily = [{"t": int(dt.datetime(2026, 1, 5, 21, tzinfo=dt.timezone.utc).timestamp()) + 86400 * i, "c": 1} for i in range(300)]
    often = [i < 100 for i in range(300)]
    assert "each_session" not in v._facts("AAPL", "D", daily, SHADE, {"bg": often}, True)["events"][0]
    assert v.verified_line({**DAILY, "events": [_event("New 6-month low", "8 Apr 2025", 416)]}) == M008


def test_L016_one_signal_that_returns_daily_does_not_hide_one_that_is_far_back():
    events = [{**L016["events"][0], "each_session": True}, _event("Gap up", "12 Nov", 2800, 3)]
    assert "scroll back on the chart to see them." in v.verified_line({**L016, "events": events})
