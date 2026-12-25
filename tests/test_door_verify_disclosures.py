"""(2026-12-10) THE DOOR SAYS WHAT THE ENGINE COULD NOT REPRODUCE.

`doorVerifyEntry.answer()` now hands back the document's own `meta.disclosures` (`{name, note}`: a colour, a line style,
a fold the chart does not reproduce as written; `doorVerifyDisclosures.test.js` holds the JS half). `door_self_verify`
keeps them on the verdict, and the Pine turn adds ONE line naming them (`dropped_line`), in the engine's own sentences.
Before, the answer carried `{meta, columns}` only and the member was told nothing about what their chart would not show.
"""
from __future__ import annotations

from api.services import door_self_verify as dsv
from tests.test_door_verify_lanes import (  # noqa: F401  (pytest fixtures, imported by name)
    engine, pine_model, _ok, _pine_turn, FIRES_PINE, SOMETIMES, N, CHART)

NOTE = "`Area` is drawn with a solid line: its `linestyle` (dashed) is not reproduced on an area plot here."


def _answer_with(disclosures):
    def answer(req):
        return _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                    "columns": {"buy": SOMETIMES}, "disclosures": disclosures})
    return answer


def test_the_verdict_keeps_the_engines_disclosures_and_the_line_names_them(engine):
    engine["answer"] = _answer_with([{"name": "Area", "note": NOTE}, {"name": "Area", "note": NOTE}, {"note": 7}])
    v = dsv.verify_pine(FIRES_PINE, "buy signal", CHART)
    assert v.ran and v.disclosures == [{"name": "Area", "note": NOTE}, {"name": "Area", "note": NOTE}]
    line = dsv.dropped_line(v)
    assert line == "Not reproduced on this chart: " + NOTE.rstrip(".") + "."        # deduplicated, said once


def test_CONTROL_nothing_disclosed_or_not_run_says_nothing(engine):
    engine["answer"] = _answer_with([])
    assert dsv.dropped_line(dsv.verify_pine(FIRES_PINE, "buy signal", CHART)) is None
    assert dsv.dropped_line(dsv.Verdict()) is None
    assert dsv.dropped_line(None) is None


def test_the_line_is_bounded():
    v = dsv.Verdict(ran=True, disclosures=[{"name": str(i), "note": f"note {i} " + "x" * 300} for i in range(5)])
    line = dsv.dropped_line(v)
    assert line.endswith("; and 2 more.") and line.count("…") == 3 and len(line) < 3 * dsv.DROPPED_NOTE_CHARS + 80


def test_THE_PINE_TURN_ships_with_the_line_naming_what_is_not_reproduced(pine_model, engine):
    engine["answer"] = _answer_with([{"name": "Area", "note": NOTE}])
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."})
    r = _pine_turn()
    assert r["ok"] and "Not reproduced on this chart:" in r["reply"] and "not reproduced on an area plot" in r["reply"]
    # (2026-12-23) the check's own count rides on the answer; the must-say line is the reply's one (`door_reply_lines`)
    assert "fired 6 times" in r["verified"]["line"] and "fired 6 times" not in r["reply"]


def test_THE_PINE_TURN_CONTROL_a_script_reproduced_whole_gets_no_such_line(pine_model):
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."})
    r = _pine_turn()
    assert r["ok"] and "Not reproduced on this chart" not in r["reply"]


# ⭐ (2026-12-20, headline HL1220 pine_edit-D001) an alertcondition draws nothing on TradingView either: it is said once, as
# where it lives, never as something "not reproduced"; the engine's sentence comes from its one author (closedTable.json)
def _alert_note(name):
    from api.services import ast_table
    spec = ast_table.alert_notes()
    return spec["memberNote"].replace(spec["namePlaceholder"], name)


def test_alert_conditions_are_said_where_they_live_never_as_not_reproduced():
    v = dsv.Verdict(ran=True, disclosures=[{"name": "a", "note": _alert_note("VI+ crosses above VI-")},
                                           {"name": "b", "note": _alert_note("VI- crosses above VI+")}])
    line = dsv.dropped_line(v)
    assert line == ("The alert conditions 'VI+ crosses above VI-' and 'VI- crosses above VI+' are listed under Alerts, "
                    "as on TradingView.")
    assert "Not reproduced" not in line and "not drawn" not in line


def test_a_real_drop_beside_an_alert_condition_keeps_both_sentences():
    v = dsv.Verdict(ran=True, disclosures=[{"name": "Area", "note": NOTE}, {"name": "a", "note": _alert_note("Buy")}])
    assert dsv.dropped_line(v) == ("Not reproduced on this chart: " + NOTE.rstrip(".") + ". "
                                   "The alert condition 'Buy' is listed under Alerts, as on TradingView.")
