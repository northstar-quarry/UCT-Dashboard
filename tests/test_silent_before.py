"""(2027-01-01) On a follow-up, a silence the version before had too is not repaired, and a member's number is never loosened."""
import json

import pytest

from api.services import door_run_reading as rr
from api.services import door_self_verify as dsv
from api.services import door_silent_before as sb
from api.services import script_js_conversation as sj
from tests.test_answer_with_the_run import CHART, _bars, _turn

HOT = ("indicator({ inputs: { pct: { type: 'float', default: 30, label: 'Hot, % above' }, w: { type: 'int', default: 1, label: 'Width' }, n: { type: 'int', default: 20, label: 'Length' } }, "
       "outputs: { c: { type: 'line', label: 'Average', width: 1 }, hot: { type: 'marker', label: 'Hot', position: 'above' } }, compute(bar) { "
       "const a = bar.ta.sma('close', bar.input.n); return { c: a, hot: a !== null && (bar.close / a - 1) * 100 > bar.input.pct } } })")
WIDER = HOT.replace("width: 1", "width: 3")
LOOSER = HOT.replace("default: 30", "default: 29")


def _check(source, message="make the line thicker"):
    return dsv.verify_js(source, message, CHART, bars=_bars())


def _silent(v):
    return [f.code for f in v.findings if f.code in dsv.SHOWS_NOTHING_CODES]


def _settled(source, message, prior=HOT):
    return sb.settled(_check(source), source, prior, message, _check)


def test_what_the_version_before_left_silent_is_dropped_on_a_follow_up():
    assert _silent(_check(WIDER)) == ["never-fires"]
    got = _settled(WIDER, "make the line thicker")
    assert _silent(got) == [] and got.facts["silent_before"] == ["hot"]


@pytest.mark.parametrize("source, message, prior", [
    (WIDER, "why is there never a hot one?", HOT),                                  # they are asking about it
    (LOOSER, "try 29 instead", HOT),                                                # its own number moved: it is news
    (WIDER, "add a mark for hot days", HOT.replace("hot: { type: 'marker', label: 'Hot', position: 'above' }",
                                                   "h: { type: 'value', label: 'H' }").replace("hot: a", "h: a")),   # new in this change
    (WIDER, "make the line thicker", None),                                         # a first build
])
def test_it_stays_where_it_is_news(source, message, prior):
    assert _silent(_settled(source, message, prior)) == ["never-fires"]


def test_off_changes_nothing(monkeypatch):
    monkeypatch.setenv(sb.ENV, "off")
    assert _silent(_settled(WIDER, "make the line thicker")) == ["never-fires"]


def test_a_whole_follow_up_is_not_sent_back_for_it(monkeypatch):
    answer = {"disposition": "script", "name": "Hot", "source": WIDER, "reply": "The average is thicker now."}
    out, seen, _notes, _trace = _turn(monkeypatch, [answer], "make the line thicker", {"source": HOT, "name": "Hot"})
    assert out["ok"] and len(seen) == 1 and "never fired" not in out["reply"] and out["script"]["source"] == WIDER


def test_the_repair_of_a_first_build_keeps_the_members_number():
    v = _check(HOT, "mark when it is 30% above its average")
    assert sb.KEEP_NUMBERS in dsv.repair_note(v.facts, v.findings)
    assert sb.KEEP_NUMBERS not in dsv.repair_note(v.facts, [dsv.Finding("plots-flat", "c", "`Average` is flat")])


PANEL = ("indicator({ outputs: { c: { type: 'value', label: 'Close' } }, compute(bar) { if (bar.isLast) "
         "bar.table('t', null, [['Stat', 'Value'], ['ADR', '1.21%']]); return { c: bar.close } } })")


def test_a_question_that_might_be_an_edit_still_reads_the_run(monkeypatch):
    answer = {"disposition": "answer", "reply": "The ADR is 1.21%, under your 4% cutoff."}
    _out, seen, _notes, trace = _turn(monkeypatch, [answer], "what's the range today? is that under the limit", None,
                                      maybe={"source": PANEL, "name": "Panel"})
    assert trace.get("run_facts") is True and "ADR | 1.21%" in json.loads(seen[0])[0]["content"]


@pytest.mark.parametrize("ask, wants", [
    ("drop the tint. whats the mood of the last bar", True), ("whats the range now", True), ("tell me the latest range", True),
    ("move the table, and how often did it get over the line", True), ("make it blue and thicker", False),
    ("mark days when price is up and volume is over its average", False), ("shade only the bars that close high", False)])
def test_a_question_inside_a_change_is_heard(ask, wants):
    assert rr.asks(ask) is wants


def test_the_first_requests_reach_the_check(monkeypatch):
    heard = []
    real = sj.door_self_verify.verify_js
    answer = {"disposition": "script", "name": "Hot", "source": WIDER, "reply": "Thicker."}
    _turn(monkeypatch, [answer], "make the line thicker", {"source": HOT, "name": "Hot", "asked": ["mark it at 30% above"]})
    monkeypatch.setattr(sj.door_self_verify, "verify_js", lambda *a, **k: heard.append(k.get("earlier")) or real(*a, bars=_bars()))
    sj.js_turn("make the line thicker", user_id="u", chart=CHART, cap_usd=5.0, calls=[], revision=1, contract_id="c", trace={},
               prior={"source": HOT, "name": "Hot", "asked": ["mark it at 30% above"]})
    assert heard and "mark it at 30% above" in heard[0]
