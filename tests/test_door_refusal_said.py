"""(2026-12-11, set A g07 pine_edit-009 / drawing_set-014) a chart refusal is said to the member in plain words; the
engine's own reason ("TO UNBLOCK: ...") goes only to the repair call."""
import time

from api.services import door_self_verify as dsv

WHY = ("pine:state: TO UNBLOCK: an unbounded var series read before it is set on the first bar must be seeded; "
       "the host lane cannot translate a self-referencing var whose previous value is read ahead of its own assignment")


def _refusal():
    return dsv._refused(dsv.Verdict(), "pine:state", WHY, time.monotonic())


def test_THE_FINDING_the_member_never_reads_the_engines_refusal_text():
    v = _refusal()
    said = dsv.line_for(v)
    assert dsv.REFUSED_SAID in said
    assert "TO UNBLOCK" not in said and "pine:state" not in said and "unbounded" not in said


def test_CONTROL_the_repair_call_keeps_the_engines_own_words():
    v = _refusal()
    note = dsv.repair_note(v.facts, v.findings, lane="pine")
    assert "TO UNBLOCK" in note


def test_CONTROL_any_other_finding_is_said_as_found():
    f = dsv.Finding("plots-flat", "g", "`Distance` is the same value (3.5) on every bar")
    assert dsv.member_sentence(f) == f.sentence
    assert f.sentence in dsv.off_line({}, [f])
