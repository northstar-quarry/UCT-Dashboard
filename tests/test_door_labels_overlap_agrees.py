"""(2026-12-21) THE DOOR'S OVERLAP ADVICE SAYS ONLY AN OVERLAP THE CHART STILL SHOWS.

Rig ask capability N535, two gradings: "the self-check found the overlapping result labels but offered the fix to the
member as a choice". The chart now writes the text of one output's marks a row apart where two would overlap
(`app/src/components/chart/engine/markerTextRows.js`), so `check_labels_overlap` no longer counts those. It still counts
what the chart does not set apart: the chart library's own four shapes, a label bubble, the texts of two different
outputs, and a run too dense for the rows there are.
"""
import re
from pathlib import Path

from api.services import door_self_verify as v

ENGINE = Path(__file__).resolve().parents[1] / "app" / "src" / "components" / "chart" / "engine"


def _meta(**outputs):
    return {"pane": "price", "outputs": outputs}


def _mark(shape=None, text=None, position="aboveBar", **more):
    spec = {"type": "marker", "label": "Loss", "position": position, **more}
    if shape is not None:
        spec["shape"] = shape
    if text is not None:
        spec["text"] = text
    return spec


def _col(*bars, n=200):
    col = [0] * n
    for i in bars:
        col[i] = 1
    return col


def test_two_results_on_neighbouring_bars_are_set_apart_by_the_chart_and_no_longer_said():
    # the shape of the rig's build: a cross over each losing exit with its percent beside it (`textFrom`), two exits a bar apart
    loss = _mark("xcross", textFrom=True)
    assert v.check_labels_overlap(_meta(x=loss), {"x": _col(150, 151, 190)}) == []
    assert v.check_labels_overlap(_meta(x=_mark("triangleUp", "BUY", "belowBar")), {"x": _col(150, 152, 154)}) == []
    assert v.advice_line(v.Verdict(ran=True, advice=v.check_labels_overlap(_meta(x=loss), {"x": _col(150, 151)}))) is None


def test_CONTROL_the_librarys_own_shapes_a_bubble_and_an_untold_shape_are_said_as_before():
    for shape in ("circle", "square", "arrowUp", "arrowDown", "labelUp", "labelDown", None, ""):
        found = v.check_labels_overlap(_meta(x=_mark(shape, textFrom=True)), {"x": _col(150, 151, 190)})
        assert [f.code for f in found] == ["labels-overlap"], shape
        assert found[0].bars == [150, 151], shape


def test_CONTROL_the_texts_of_two_outputs_are_not_set_apart_from_each_other():
    meta = _meta(a=_mark("xcross", textFrom=True), b=_mark("diamond", textFrom=True))
    found = v.check_labels_overlap(meta, {"a": _col(150), "b": _col(151)})
    assert [f.code for f in found] == ["labels-overlap"] and found[0].bars == [150, 151]
    # ... and on two sides of the bars they never met
    meta["outputs"]["b"]["position"] = "belowBar"
    assert v.check_labels_overlap(meta, {"a": _col(150), "b": _col(151)}) == []


def test_CONTROL_a_run_too_dense_for_the_rows_there_are_is_still_said():
    # a 5-character number is 6.5 bars wide at the default zoom: four texts fit in the four rows, the fifth lies on the first
    found = v.check_labels_overlap(_meta(x=_mark("xcross", textFrom=True)), {"x": _col(150, 151, 152, 153, 154)})
    assert [f.code for f in found] == ["labels-overlap"]
    assert found[0].bars == [150, 154]
    assert "2 of the 5 labelled bars" in found[0].sentence
    assert v.check_labels_overlap(_meta(x=_mark("xcross", textFrom=True)), {"x": _col(150, 151, 152, 153)}) == []


def test_CONTROL_marks_far_enough_apart_are_quiet_with_any_shape():
    for shape in ("xcross", "circle", None):
        assert v.check_labels_overlap(_meta(x=_mark(shape, textFrom=True)), {"x": _col(150, 160, 170)}) == []


def test_the_rows_as_the_chart_fills_them():
    assert v.marks_the_chart_cannot_set_apart([], 3.0) == set()
    assert v.marks_the_chart_cannot_set_apart([10, 13, 16], 3.0) == set()                # side by side in the first row
    assert v.marks_the_chart_cannot_set_apart([10, 11, 12, 13], 3.0) == set()            # rows 0, 1, 2 and 0 again
    assert v.marks_the_chart_cannot_set_apart([10, 11, 12, 13, 14, 15, 16, 17, 18], 9.0) == {10, 14, 15, 16, 17, 18}


def test_THE_CHARTS_OWN_NUMBERS_the_door_restates_nothing_it_could_drift_from():
    rows = (ENGINE / "markerTextRows.js").read_text(encoding="utf-8")
    assert int(re.search(r"export const MAX_ROWS_OUT = (\d+)", rows).group(1)) == v.MARK_TEXT_ROWS_OUT
    painter = (ENGINE / "markerPrimitive.js").read_text(encoding="utf-8")
    library = re.search(r"LWC_MARKER_SHAPES = Object\.freeze\(\[([^\]]+)\]\)", painter).group(1)
    assert set(re.findall(r"'(\w+)'", library)) == set(v.LIBRARY_MARK_SHAPES)
    # a bubble's words are written inside it (`paintTextLabel`), never through the rows; every other text is
    assert re.search(r"glyph === 'labelup' \|\| glyph === 'labeldown'\) && mk\.text", painter)
    calls = re.findall(r"if \(mk\.text\) glyphText\([^\n]*", painter)
    assert len(calls) == 2 and all(c.rstrip().endswith(", rows)") for c in calls)
    # ... and the door is told the shape of a labelled mark
    entry = (ENGINE / "doorVerify" / "doorVerifyEntry.js").read_text(encoding="utf-8")
    assert "out.shape = mk.shape" in entry


def test_a_mark_declared_small_is_the_charts_own_glyph_and_its_count_is_as_wide_as_the_number():
    # (2027-01-02, a blind ask) a small dot on each day of a run with the run's count beside it: one or two digits, set apart by
    # the chart. The advice counted the name of the output the number comes from, and said 23 of 25 overlapped
    dot = _mark("circle", text="runlength", position="below", size=0.5)
    meta = _meta(dot=dot, runlength={"type": "value", "label": "Days", "decimals": 0})
    days = list(range(160, 172))
    count = [None] * 200
    for n, i in enumerate(days):
        count[i] = float(n + 1)
    cols = {"dot": _col(*days), "runlength": count}
    assert v.check_labels_overlap(meta, cols) == []
    # a full-size dot is the chart library's, whose words nothing sets apart; and a long number is as wide as it is written
    assert v.check_labels_overlap({**meta, "outputs": {**meta["outputs"], "dot": {**dot, "size": 1}}}, cols)
    assert v.check_labels_overlap(meta, {**cols, "runlength": [None if x is None else x * 1e6 for x in count]})


def test_the_chart_draws_a_small_library_shape_itself():
    js = (ENGINE / "markerPrimitive.js").read_text(encoding="utf-8")
    assert "sizedSide(m) === null && LWC_MARKER_SHAPES.includes(m.shape)" in js and "!(mk.size < 1)" in js
