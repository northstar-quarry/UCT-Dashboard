"""(2026-12-22, rig grades "follow-up rewrite changed untouched logic", "a follow-up that only asked to show results in a
table rewrote a running stat's logic") A FOLLOW-UP THAT ONLY ADDS OR SHOWS SOMETHING LEAVES THE PARTS THAT WERE THERE
GIVING THE SAME RESULTS.

`door_followup_kept.kept_changes` reads the two runs `door_selfcheck_followup` already makes on the same bars; `unasked`
keeps a finding only for a message that plainly only adds or shows something and names none of the parts that moved;
the turn then sends ONE repair naming the part, and whatever ships still carrying one says so in one sentence."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import door_followup_kept as kept
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_followup as fu
from api.services import script_server_lane as ssl
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
N = 200
SHOW_ONLY = "show the tally in a table in the corner"


def _run(outputs, columns, tables=(), kinds=(), alerts=None):
    """A sandbox run as `door_selfcheck_followup._run` returns it, written by hand."""
    return {"meta": {"outputs": outputs}, "columns": columns, "alerts": alerts or {},
            "drawings": {"count": len(kinds) + len(tables), "kinds": list(kinds) + (["table"] if tables else []),
                         "tables": [list(t) for t in tables]}}


def _marks(*bars):
    return [1 if i in bars else 0 for i in range(N)]


ENTRY = {"buy": {"type": "marker", "label": "Entry"}}
BEST = {"best": {"type": "value", "label": "Best open gain"}}
RISING = [None] * 20 + [float(i) for i in range(N - 20)]
#: the working script: an entry marker and a running stat in the legend
BEFORE = _run({**ENTRY, **BEST}, {"buy": _marks(30, 90, 150), "best": [12.2029] * N})


# ------------------------------------------------------------------------------------------- reading the two runs
def test_THE_CASE_a_stat_moved_into_a_table_with_another_number_is_a_changed_part():
    after = _run(ENTRY, {"buy": _marks(30, 90, 150)}, tables=[[["Tally", "Value"], ["Best open gain", "11.46%"]]])
    assert kept.kept_changes(after, BEFORE, N) == [
        {"key": "best", "label": "Best open gain", "kind": "value", "status": "changed", "was": "12.2", "now": "11.46%"}]


def test_CONTROL_a_stat_moved_into_a_table_with_its_own_number_is_not():
    for cell in ("12.20%", "12.2", "12", "12.203"):
        after = _run(ENTRY, {"buy": _marks(30, 90, 150)}, tables=[[["Best open gain", cell]]])
        assert kept.kept_changes(after, BEFORE, N) == [], cell
    # a fraction shown as a percent is the same number; a stat that left the legend for a table under other words is
    # moved, and nothing is said of it
    fraction = _run(BEST, {"best": [0.122] * N})
    assert kept.kept_changes(_run({}, {}, tables=[[["Best open gain", "12.2%"]]]), fraction, N) == []
    assert kept.kept_changes(_run(ENTRY, {"buy": _marks(30, 90, 150)}, tables=[[["Top gain", "9%"]]]), BEFORE, N) == []


def test_a_stat_whose_table_cell_now_holds_no_number_is_a_changed_part():
    after = _run(ENTRY, {"buy": _marks(30, 90, 150)}, tables=[[["Best open gain", "n/a"]]])
    assert [(c["label"], c["status"], c["now"]) for c in kept.kept_changes(after, BEFORE, N)] == [
        ("Best open gain", "changed", "n/a")]


def test_a_marker_on_other_bars_is_a_changed_part_with_its_counts():
    after = _run({**ENTRY, **BEST}, {"buy": _marks(30, 90), "best": [12.2029] * N})
    assert kept.kept_changes(after, BEFORE, N) == [
        {"key": "buy", "label": "Entry", "kind": "event", "status": "changed", "was": 3, "now": 2, "bars": 1}]


def test_CONTROL_a_restyle_a_rename_and_an_added_part_move_nothing():
    # the marker now sits at a price (another number on the same bars), under a new key and a new label
    moved_up = [205.5 if v else 0 for v in _marks(30, 90, 150)]
    renamed = _run({"go": {"type": "marker", "label": "Long entry"}, **BEST,
                    "slow": {"type": "line", "label": "Slow average"}},
                   {"go": moved_up, "best": [12.2029] * N, "slow": RISING})
    assert kept.kept_changes(renamed, BEFORE, N) == []
    # a bar colour is its colour as a number: another colour on the same bars is a restyle
    was = _run({"tint": {"type": "barcolor", "label": "Trend"}}, {"tint": [255 if i % 2 else None for i in range(N)]})
    now = _run({"tint": {"type": "barcolor", "label": "Trend"}}, {"tint": [65280 if i % 2 else None for i in range(N)]})
    assert kept.kept_changes(now, was, N) == []


def test_a_line_is_changed_by_its_numbers_and_not_by_one_warm_up_bar():
    was = _run({"ma": {"type": "line", "label": "Average"}}, {"ma": RISING})
    one_bar = RISING[:20] + [RISING[20] + 1] + RISING[21:]
    assert kept.kept_changes(_run({"ma": {"type": "line", "label": "Average"}}, {"ma": one_bar}), was, N) == []
    shifted = [None if v is None else v * 1.5 for v in RISING]
    found = kept.kept_changes(_run({"ma": {"type": "line", "label": "Average"}}, {"ma": shifted}), was, N)
    assert [(c["label"], c["kind"], c["status"], c["bars"]) for c in found] == [("Average", "line", "changed", N - 21)]


def test_a_part_with_no_counterpart_a_drawing_no_longer_drawn_and_the_alert_are_read():
    was = _run({**ENTRY, "ma": {"type": "line", "label": "Average"}}, {"buy": _marks(30, 90), "ma": RISING},
               kinds=["box"], alerts={30: "x", 90: "x"})
    now = _run(ENTRY, {"buy": _marks(30, 90)}, kinds=["label"], alerts={30: "x"})
    assert [(c["key"], c["label"], c["status"]) for c in kept.kept_changes(now, was, N)] == [
        ("ma", "Average", "gone"), ("__drawing", "boxes", "gone"), ("__alert", "Alert", "changed")]
    # CONTROL: a level is a declared number (`edit_keeps_rest` reads it), and a hidden output is not a part
    quiet = _run({"mid": {"type": "hline", "price": 50}, "raw": {"type": "line", "hidden": True}}, {"raw": RISING})
    assert kept.kept_changes(_run({}, {}), quiet, N) == []


def test_what_cannot_be_compared_is_nothing():
    assert kept.kept_changes(None, BEFORE, N) == [] and kept.kept_changes(BEFORE, {"meta": 3}, N) == []
    assert kept.kept_changes(BEFORE, BEFORE, 0) == [] and kept.kept_changes(BEFORE, BEFORE, N) == []


# --------------------------------------------------------------------------------------------- what the words ask
@pytest.mark.parametrize("words", [
    SHOW_ONLY, "add an alert when it crosses back over the lower level", "make the 4% a setting for each side",
    "count how many bars each squeeze lasted in a label", "please also shade the area between them light grey",
    "put a small note on the newest bar", "now add a 55 day average", "let me set the levels in the settings"])
def test_a_message_that_only_adds_or_shows_something_is_judged(words):
    assert kept.only_adds_or_shows(words) is True


@pytest.mark.parametrize("words", [
    "make it 40 days", "only show the first signal after each reclaim", "flip it so it runs 0 to 100",
    "use 50 for the slow one", "add a volume filter to the signal", "add a stop at 5% under the entry price",
    "show the last 3 weeks instead of one", "undo that", "change the dots to arrows", "make the dots orange",
    "it flickers. A class must hold 5 days", "add a setting to hide any of them", "round the shares down to 10",
    "show it on the weekly timeframe", "", None, 7])
def test_CONTROL_a_message_that_may_change_a_rule_is_never_judged(words):
    assert kept.only_adds_or_shows(words) is False


MOVED = [{"key": "buy", "label": "Entry", "kind": "event", "status": "changed", "was": 3, "now": 2, "bars": 1},
         {"key": "best", "label": "Best open gain", "kind": "value", "status": "changed", "was": "12.2", "now": "11.46%"}]


def test_THE_RULE_a_show_only_message_that_names_none_of_the_moved_parts_did_not_ask_for_them():
    assert kept.unasked(MOVED, SHOW_ONLY) == MOVED
    assert kept.unasked(MOVED, "make it 40 days") == []                           # CONTROL: it may change a rule
    assert kept.unasked(MOVED, "show the best open gain in a table") == []        # CONTROL: the words name one of them
    assert kept.unasked(MOVED, "add a label on each entry") == []                 # CONTROL: ...the other one
    assert kept.unasked([], SHOW_ONLY) == [] and kept.unasked(None, SHOW_ONLY) == []


def test_the_switch_off_finds_and_says_nothing(monkeypatch):
    monkeypatch.setenv(kept.ENV, "off")
    assert kept.unasked(MOVED, SHOW_ONLY) == []
    assert kept.said_line({kept.FACT: MOVED}) is None


# ---------------------------------------------------------------------------------------------------- what is said
def test_the_repair_names_each_part_with_what_it_gave_and_gives():
    gone = {"key": "vw", "label": "Session VWAP", "kind": "value", "status": "gone"}
    note = kept.repair_note(MOVED + [gone])
    assert note.startswith("[js:edit-kept-values] ")
    assert "`Entry` was on 3 bars and is now on 2" in note
    assert "`Best open gain` last read 12.2 and now reads 11.46%" in note and "`Session VWAP` is gone" in note
    assert "make only the asked change" in note and "<current_script>" in note
    assert kept.repair_note([]) is None and kept.repair_note(None) is None


def test_the_members_sentence_names_the_parts_and_holds_no_count():
    assert kept.said_line({kept.FACT: MOVED}) == (
        "This change also altered `Entry` and `Best open gain`, which your message did not ask to change.")
    one_gone = [{"key": "vw", "label": "Session VWAP", "kind": "value", "status": "gone"}]
    assert kept.said_line({kept.FACT: one_gone}) == (
        "This change also took out `Session VWAP`, which your message did not ask to change.")
    assert kept.said_line({kept.FACT: MOVED[:1] + one_gone}) == (
        "This change also altered `Entry` and took out `Session VWAP`, which your message did not ask to change.")
    # a name the member would not say (a raw variable) is counted, never spelled; three parts are two and "1 more"
    raw = [{"key": "x_1", "label": "x_1", "kind": "line", "status": "changed"}]
    assert kept.said_line({kept.FACT: raw}) == (
        "This change also altered 1 part that was already there, which your message did not ask to change.")
    third = [{"key": "out", "label": "Exit", "kind": "event", "status": "changed", "was": 3, "now": 1}]
    assert kept.said_line({kept.FACT: MOVED + third}) == (
        "This change also altered `Entry`, `Best open gain` and 1 more, which your message did not ask to change.")
    assert not any(ch.isdigit() for ch in kept.said_line({kept.FACT: MOVED}))
    assert kept.said_line({}) is None and kept.said_line({kept.FACT: []}) is None and kept.said_line(None) is None


# ------------------------------------------------------------------------------------- on real runs, and in the turn
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}


def _program(returns, extra=""):
    return ("indicator({ name: 'Averages', pane: 'price', inputs: { len: { type: 'int', default: 20, label: 'Length' } }, "
            "outputs: { ma: { type: 'line', label: 'Average', color: '#2962ff' }, "
            "up: { type: 'marker', label: 'Breakout', color: '#26a69a' } }, "
            "compute(bar) { " + extra + " return { ma: bar.ta.sma('close', bar.input.len), " + returns + " } } })")


NOTE = "if (bar.isLast) bar.label('tag', bar.index, bar.high, 'now');"
PRIOR = _program("up: bar.index % 40 === 5")
#: the asked note alone...
ASKED = _program("up: bar.index % 40 === 5", extra=NOTE)
#: ...and the same with the marker's rule rewritten, which nobody asked for
# (2026-12-22) the two asks for this rule change name no number: "every 30 bars" over a bare 30 in the code is also
# `hardcoded-asked` (#5755), a finding and a repair call, which is not what the asked-change controls are about
DRIFTED = _program("up: bar.index % 30 === 5", extra=NOTE)
WORDS = "put a small note on the newest bar"
#: the tool's name is the program's own, as the working program's is (`door_one_name` leaves one name alone)
NAME = "Averages"
CARRIED = {"lane": "js", "source": PRIOR, "name": NAME}
SAID = "This change also altered `Breakout`, which your message did not ask to change."


@pytest.fixture
def bars(monkeypatch):
    rows = [{"t": T0 + i * DAY, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + (i % 7) * 0.1, "v": 100 + i} for i in range(400)]
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: rows[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: rows[-cap:])
    return rows


def _checked(source, words):
    return kept.mark(fu.with_changed_parts(dsv.verify_js(source, words, CHART), source, PRIOR), words)


@sandbox
def test_ON_REAL_RUNS_the_rewritten_marker_rides_on_the_facts_and_the_asked_note_alone_does_not(bars):
    v = _checked(DRIFTED, WORDS)
    assert v.ran and not v.findings
    assert [(p["label"], p["kind"], p["status"]) for p in v.facts[kept.RAW_FACT]] == [("Breakout", "event", "changed")]
    assert kept.findings(v) == v.facts[kept.FACT] == v.facts[kept.RAW_FACT]
    assert kept.said_line(v.facts) == SAID
    clean = _checked(ASKED, WORDS)                                            # CONTROL: only the note was added
    assert clean.ran and kept.RAW_FACT not in clean.facts and kept.findings(clean) == []
    asked = _checked(DRIFTED, "make the breakout fire more often")         # CONTROL: the member asked for it
    assert asked.facts[kept.RAW_FACT] and kept.findings(asked) == [] and kept.said_line(asked.facts) is None


@sandbox
def test_THE_TURN_the_rewritten_part_is_sent_back_once_and_the_repaired_program_says_nothing(
        conv, clean_env, model, lane, bars):
    client = model([writes_js(DRIFTED, reply="A note now sits on the newest bar.", name=NAME),
                    writes_js(ASKED, reply="A note now sits on the newest bar.", name=NAME)])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:edit-kept-values]") and "`Breakout` was on" in repair
    assert r["ok"] is True and r["script"]["source"] == ASKED and "This change also" not in r["reply"]


@sandbox
def test_THE_TURN_a_writer_that_keeps_the_rewrite_ships_with_the_one_sentence(conv, clean_env, model, lane, bars):
    client = model([writes_js(DRIFTED, reply="A note now sits on the newest bar.", name=NAME),
                    writes_js(DRIFTED, reply="A note now sits on the newest bar.", name=NAME)])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == DRIFTED
    assert r["reply"].count(SAID.replace("`", "")) == 1     # (2026-12-23) the door's one line, plain (`door_reply_lines`)
    assert [p["label"] for p in r["verified"][kept.FACT]] == ["Breakout"]


@sandbox
def test_THE_TURN_CONTROL_the_asked_change_alone_and_an_asked_rule_change_are_one_call_and_no_sentence(
        conv, clean_env, model, lane, bars):
    client = model([writes_js(ASKED, reply="A note now sits on the newest bar.", name=NAME)])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["script"]["source"] == ASKED and "This change also" not in r["reply"]
    client = model([writes_js(_program("up: bar.index % 30 === 5"), reply="The breakout now fires more often.", name=NAME)])
    r = ask(conv, "change the breakout to fire more often", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["ok"] is True and "This change also" not in r["reply"]


@sandbox
def test_THE_TURN_the_switch_off_is_the_turn_as_it_was(conv, clean_env, model, lane, bars, monkeypatch):
    monkeypatch.setenv(kept.ENV, "off")
    client = model([writes_js(DRIFTED, reply="A note now sits on the newest bar.", name=NAME)])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["script"]["source"] == DRIFTED and "This change also" not in r["reply"]
