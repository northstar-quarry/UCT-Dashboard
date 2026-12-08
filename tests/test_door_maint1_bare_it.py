"""2026-12-08 maint1 (2): a bare "it" style edit goes to the PRIMARY output, unless the member names another."""
from api.services import definition_conversation as dc

VIEW = {"definition": {"primary": "value", "outputs": [
    {"key": "value", "label": {"untrusted_text": "Relative strength"}, "primary": True},
    {"key": "ema10", "label": {"untrusted_text": "10-bar EMA"}, "primary": False}]}}


def _answer(out="ema10"):
    return {"disposition": "change", "reply": "Made the 10-bar EMA orange.",
            "ops": [{"op": "set_style", "output": out, "color": "#ff9800"}]}


def test_a_bare_it_recolour_goes_to_the_primary_output():
    got, mended = dc.mend_bare_it_to_primary(_answer(), "make it orange", VIEW)
    assert mended is True
    assert got["ops"][0]["output"] == "value"
    assert "Relative strength" in got["reply"]


def test_control_a_named_output_is_left_as_it_came():
    got, mended = dc.mend_bare_it_to_primary(_answer(), "make the 10-bar EMA orange, it is hard to see", VIEW)
    assert mended is False and got["ops"][0]["output"] == "ema10"
    got, mended = dc.mend_bare_it_to_primary(_answer(), "make the ema10 line orange so it pops", VIEW)
    assert mended is False


def test_control_both_or_a_new_output_or_one_output_is_left_alone():
    assert dc.mend_bare_it_to_primary(_answer(), "make them all orange, it is fine", VIEW)[1] is False
    added = {**_answer(), "ops": [{"op": "add_output", "key": "x"}, *_answer()["ops"]]}
    assert dc.mend_bare_it_to_primary(added, "add it and make it orange", VIEW)[1] is False
    one = {"definition": {"primary": "value", "outputs": [{"key": "value"}]}}
    assert dc.mend_bare_it_to_primary(_answer("value"), "make it orange", one)[1] is False


def test_the_mend_runs_in_the_turn():
    import inspect
    assert "mend_bare_it_to_primary(candidate, message, view)" in inspect.getsource(dc._converse_turn)
