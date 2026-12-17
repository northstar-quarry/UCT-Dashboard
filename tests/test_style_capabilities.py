"""⭐⭐ (2026-12-07 visual P0) every lane's honesty list comes from ONE style table (`styleCapabilities.json`)."""
import inspect

from api.services import presentation_schema, script_conversation
from api.services import script_js_conversation as sjs
from api.services import style_capabilities as sc


def test_the_table_holds_the_schemas_shapes():
    assert sc.marker_shapes() == tuple(presentation_schema.MARKER_SHAPES)
    assert tuple(sc.table()["markerPositions"]) == tuple(presentation_schema.MARKER_POSITIONS)
    assert sjs.MARKER_SHAPES == sc.marker_shapes()


def test_every_row_has_every_lane():
    for r in sc.table()["rows"]:
        assert all(r[lane] in ("Y", "P", "N") for lane in sc.LANES), r["id"]


def test_js_lane_says_a_dotted_line_and_an_undrawn_shape():
    src = "outputs: { r: { type: 'line', style: 'wavy' }, up: { type: 'marker', shape: 'star' } }"
    said = sjs.undrawn_styles(src)
    assert said[0].startswith("The r line is drawn solid, not wavy")
    assert "The up markers are drawn as arrows, not star" in said[1]


def test_js_lane_CONTROL_drawn_styles_say_nothing():
    src = "outputs: { r: { type: 'line', style: 'solid' }, m: { type: 'marker', shape: 'circle' } }"
    assert sjs.undrawn_styles(src) == []
    # (step 3) the JS lane now draws a line dashed or dotted, so neither is said
    for style in ("dashed", "dotted"):
        assert sjs.undrawn_styles("outputs: { r: { type: 'line', style: '%s' } }" % style) == []


def test_pine_lane_draws_every_shape_and_says_a_pane_location():
    # (step 3c) a triangle is drawn as a triangle now; only the pane-relative location is said
    pine = 'plotshape(buy, title="Buy", style=shape.triangleup, location=location.top, color=color.green)'
    assert sc.undrawn_styles(pine, "pine") == [
        "The Buy markers sit above each bar, not at the top of the pane: the chart anchors a marker to its bar."]
    for tok in sc.table()["pineMarkerShapes"]:
        assert sc.undrawn_styles("plotshape(x, style=%s)" % tok, "pine") == [], tok


def test_every_shape_is_drawn_exactly_on_every_lane():
    row = next(r for r in sc.table()["rows"] if r["id"] == "marker.shape")
    assert (row["formula"], row["pine"], row["js"]) == ("Y", "Y", "Y")
    assert all(not v["approx"] for v in sc.table()["pineMarkerShapes"].values())
    assert {v["shape"] for v in sc.table()["pineMarkerShapes"].values()} == set(sc.marker_shapes())
    for s in sc.marker_shapes():
        assert sjs.undrawn_styles("outputs: { m: { type: 'marker', shape: '%s' } }" % s) == [], s


def test_pine_lane_CONTROL_exact_shapes_and_bar_locations_say_nothing():
    pine = ('plotshape(buy, style=shape.circle, location=location.belowbar)\n'
            'plotshape(sell, style = shape.arrowdown, location = location.abovebar)\nplot(close)')
    assert sc.undrawn_styles(pine, "pine") == []


def test_formula_lane_says_an_undrawn_marker_shape_and_not_a_drawn_one():
    d = {"plots": [{"title": "Star", "style": "markers", "marker": {"shape": "star"}},
                   {"title": "Dot", "style": "markers", "marker": {"shape": "circle"}}]}
    said = sc.undrawn_styles(d, "formula")
    assert len(said) == 1 and said[0].startswith("The Star markers are drawn as arrows, not star")


def test_the_pine_reply_is_wired_to_the_table():
    assert 'style_capabilities.undrawn_styles(pine, "pine")' in inspect.getsource(script_conversation)


def test_pine_lane_draws_a_fixed_price_gradient_and_says_a_moving_one():
    # (step 4) a gradient between two fixed prices is drawn; one whose prices move bar by bar is still flat, and said
    grad = 'fill(p1, p2, 70, 30, color.new(color.green, 0), color.new(color.red, 90), title="Zone")'
    named = 'fill(p1, p2, top_value=70, bottom_value=-30, top_color=color.green, bottom_color=color.red)'
    assert sc.undrawn_styles(grad, "pine") == []
    assert sc.undrawn_styles(named, "pine") == []
    moving = 'fill(p1, p2, hi, lo, color.green, color.red, title="Zone")'
    assert sc.undrawn_styles(moving, "pine") == [
        "The Zone fill is drawn in one colour, not as a gradient from top to bottom: a gradient fill is drawn here only "
        "between two fixed prices with fixed colours."]
    assert len(sc.undrawn_styles('fill(p1, p2, top_value=hi, bottom_value=0, top_color=color.green, '
                                 'bottom_color=color.red)', "pine")) == 1
    assert sc.undrawn_styles('fill(p1, p2, color=color.new(color.blue, 80), title="Band")', "pine") == []


def test_js_lane_area_and_step_draw_and_a_dash_on_a_step_is_drawn():
    assert sjs.undrawn_styles("outputs: { a: { type: 'area' }, s: { type: 'step', style: 'dotted' } }") == []
    assert sjs.undrawn_styles("outputs: { a: { type: 'area', style: 'dotted' } }")[0].startswith("The a line is drawn solid")


def test_a_line_drawn_as_circles_is_drawn_and_circles_on_a_step_is_still_said():
    """(2026-12-16, capability K025 / K026) The chart draws a `line` of `style: 'circles'` as a dot per bar, coloured bar by
    bar too; the reply said "drawn solid, not circles" of every one."""
    dots = "indicator({ outputs: { sar: { type: 'line', style: 'circles', barColor: true } }, compute(bar) { return {} } })"
    assert sc.undrawn_styles(dots, "js") == []
    step = "indicator({ outputs: { stop: { type: 'step', style: 'circles' } }, compute(bar) { return {} } })"
    assert any("not circles" in said for said in sc.undrawn_styles(step, "js"))
