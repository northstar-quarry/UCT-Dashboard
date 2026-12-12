"""(2026-12-12, lane U) The save door admits a palette entry that names a declared colour input, and nothing looser."""
from api.services.presentation_schema import definition_colour_errors


def _doc(pal, where="plots", kind="color"):
    return {"inputs": [{"key": "colorState1", "type": kind, "default": "#F23645" if kind == "color" else 3}],
            where: [{"key": "r", "colorMode": "column:r_cs", "colorPalette": pal}]}


def test_THE_CASE_a_declared_colour_input_is_admitted():
    assert definition_colour_errors(_doc(["$colorState1", "#787B86"])) == []


def test_CONTROLS_an_undeclared_name_a_number_input_and_a_paint_are_refused():
    for doc in (_doc(["$nope", "#787B86"]), _doc(["$colorState1", "#787B86"], kind="int"),
                _doc(["$colorState1", "#787B86"], where="paints")):
        assert [e["code"] for e in definition_colour_errors(doc)] == ["presentation-colour"]


def test_a_two_colour_rule_names_its_settings_too():
    doc = {"inputs": [{"key": "colorState1", "type": "color", "default": "#089981"}],
           "plots": [{"key": "r", "colorMode": "sign", "colorUp": "$colorState1", "colorDown": "#F23645"}]}
    assert definition_colour_errors(doc) == []
    doc["plots"][0]["colorUp"] = "$nope"
    assert [e["path"] for e in definition_colour_errors(doc)] == ["plots[0].colorUp"]
    doc["plots"][0].update(colorUp="#089981", fillColor="$colorState1")
    assert [e["path"] for e in definition_colour_errors(doc)] == ["plots[0].fillColor"]        # CONTROL: not a rule colour
