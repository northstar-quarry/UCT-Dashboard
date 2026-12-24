"""⭐⭐ (2026-12-23, writer shortfalls 9c) A COLOUR SETTING'S OPACITY IS NO LONGER OVERWRITTEN IN CODE (`door_alpha_mend`).

``i.col.slice(0, 7) + '33'`` threw away the opacity the member sets in the panel. The alpha moves into a colour setting
(the setting's own default when it is read only that way, else a fill setting of its own), and the mend stands only
when the run looks the same. Positives for each written form; controls for every case left alone."""
from __future__ import annotations

import pytest

from api.services import door_alpha_mend as dam
from api.services import door_lints
from api.services import script_server_lane as ssl
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

needs_js = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

ZONE = """indicator({
  name: 'Above the average',
  pane: 'price',
  inputs: {
    len: { type: 'int', default: 20, min: 2, max: 500, label: 'Average length' },
    zoneCol: { type: 'color', default: '#a78bfa', label: 'Zone colour' },
  },
  outputs: { zone: { type: 'background', label: 'Above' } },
  compute(bar) {
    const i = bar.input
    const m = bar.ta.sma('close', i.len)
    return { zone: m !== null && bar.close > m ? i.zoneCol.slice(0, 7) + '33' : null }
  },
})
"""

TREND = """indicator({
  name: 'Two averages',
  pane: 'price',
  inputs: {
    upCol:   { type: 'color', default: '#26a69a', label: 'Up colour' },
    downCol: { type: 'color', default: '#ef5350', label: 'Down colour' },
  },
  outputs: {
    f: { type: 'line', label: 'Fast', color: '#facc15', barColor: true },
    s: { type: 'line', label: 'Slow', color: '#a78bfa' },
    band: { type: 'fill', label: 'Trend fill', between: ['f', 's'] },
  },
  compute(bar) {
    const f = bar.ta.ema('close', 9), s = bar.ta.ema('close', 21)
    if (f === null || s === null) return { f: null, s: null, band: null }
    const up = f >= s
    return { f: { value: f, color: up ? bar.input.upCol : bar.input.downCol }, s, band: (up ? bar.input.upCol : bar.input.downCol).slice(0, 7) + '40' }
  },
})
"""


def _decl(source: str, key: str) -> str:
    return next(m.group(0) for m in dam._DECL.finditer(door_lints._inputs_block(source)) if m.group("key") == key)


# ═══ the forms ════════════════════════════════════════════════════════════════════════════════════════════════════
def test_THE_MEND_a_setting_read_only_with_one_alpha_takes_it_in_its_default():
    out = dam.rewrite(ZONE)
    assert "default: '#a78bfa33'" in _decl(out, "zoneCol") and "label: 'Zone colour'" in _decl(out, "zoneCol")
    assert "? i.zoneCol : null" in out and "slice(0, 7)" not in out
    assert set(door_lints._JS_INPUT.findall(door_lints._inputs_block(out))) == {"len", "zoneCol"}


@pytest.mark.parametrize("cut", ["i.zoneCol.substring(0, 7) + \"33\"", "i.zoneCol.substr(0,7)+`33`",
                                 "bar.input.zoneCol.slice(0, 7) + '33'"])
def test_THE_MEND_each_written_form(cut):
    out = dam.rewrite(ZONE.replace("i.zoneCol.slice(0, 7) + '33'", cut))
    assert out is not None and "default: '#a78bfa33'" in out and ".zoneCol : null" in out
    assert "(0, 7)" not in out and "(0,7)" not in out


def test_THE_MEND_a_choice_of_two_settings_also_read_plain_gets_a_fill_setting_each():
    out = dam.rewrite(TREND)
    assert "default: '#26a69a'" in _decl(out, "upCol") and "default: '#ef5350'" in _decl(out, "downCol")
    assert _decl(out, "upColFill") == "upColFill: { type: 'color', default: '#26a69a40', label: 'Up colour fill' }"
    assert _decl(out, "downColFill") == "downColFill: { type: 'color', default: '#ef535040', label: 'Down colour fill' }"
    assert "band: (up ? bar.input.upColFill : bar.input.downColFill) }" in out
    assert "color: up ? bar.input.upCol : bar.input.downCol }" in out       # the line keeps its own settings


def test_THE_MEND_a_setting_read_plain_and_with_an_alpha_keeps_its_default_and_gains_a_fill():
    src = ZONE.replace("outputs: { zone: { type: 'background', label: 'Above' } },",
                       "outputs: { zone: { type: 'background', label: 'Above' }, dot: { type: 'marker', label: 'Cross', "
                       "position: 'below', barColor: true } },").replace(
        "return { zone:", "return { dot: { value: m !== null && bar.close > m, color: i.zoneCol }, zone:")
    out = dam.rewrite(src)
    assert "default: '#a78bfa'" in _decl(out, "zoneCol")
    assert _decl(out, "zoneColFill") == "zoneColFill: { type: 'color', default: '#a78bfa33', label: 'Zone colour fill' }"
    assert "color: i.zoneCol }" in out and "? i.zoneColFill : null" in out


def test_THE_MEND_two_alphas_on_one_setting_are_two_fill_settings():
    src = ZONE.replace("? i.zoneCol.slice(0, 7) + '33' : null", "? i.zoneCol.slice(0, 7) + '33' : i.zoneCol.slice(0, 7) + '11'")
    out = dam.rewrite(src)
    assert "default: '#a78bfa'" in _decl(out, "zoneCol")
    assert "default: '#a78bfa33'" in _decl(out, "zoneColFill") and "label: 'Zone colour fill 2'" in _decl(out, "zoneColFill2")
    assert "? i.zoneColFill : i.zoneColFill2 }" in out


def test_THE_MEND_one_line_inputs_take_the_new_setting_inline():
    src = TREND.replace("""  inputs: {
    upCol:   { type: 'color', default: '#26a69a', label: 'Up colour' },
    downCol: { type: 'color', default: '#ef5350', label: 'Down colour' },
  },""", "  inputs: { upCol: { type: 'color', default: '#26a69a', label: 'Up colour' }, downCol: { type: 'color', default: '#ef5350', label: 'Down colour' } },")
    out = dam.rewrite(src)
    assert ("{ upCol: { type: 'color', default: '#26a69a', label: 'Up colour' }, upColFill: { type: 'color', default: "
            "'#26a69a40', label: 'Up colour fill' }, downCol:") in out


# ═══ left alone ═══════════════════════════════════════════════════════════════════════════════════════════════════
@pytest.mark.parametrize("change", [
    ("default: '#a78bfa'", "default: '#a78bfa80'"),                        # an eight-digit default: its alpha is its own
    ("default: '#a78bfa'", "default: BASE"),                               # a default worked out in code
    ("i.zoneCol.slice(0, 7) + '33'", "col.slice(0, 7) + '33'"),            # a colour held in a local value
    ("const m = bar.ta.sma", "const k = i['zone' + 'Col']\n    const m = bar.ta.sma"),   # a key worked out in code
    ("const m = bar.ta.sma", "show(i)\n    const m = bar.ta.sma"),         # the settings handed on whole
    ("i.zoneCol.slice(0, 7) + '33'", "i.zoneCol"),                         # nothing cut
])
def test_CONTROL_what_cannot_be_rewritten_safely_is_left_as_written(change):
    src = ZONE.replace(*change).replace("const i = bar.input", "const i = bar.input, col = i.zoneCol")
    assert dam.rewrite(src) is None and dam.mended(src) == src


def test_CONTROL_a_cut_inside_a_comment_leaves_the_program_alone():
    src = ZONE.replace("const i = bar.input", "const i = bar.input   // was i.zoneCol.slice(0, 7) + '33'")
    assert dam.rewrite(src) is None


def test_CONTROL_an_edit_never_moves_a_setting_the_program_already_had():
    """A member's saved colour on that setting would stop reaching the shade."""
    assert dam.rewrite(ZONE, prior=ZONE) is None
    assert dam.rewrite(ZONE, prior=ZONE.replace("zoneCol", "otherCol")) is not None


# ═══ the look ═════════════════════════════════════════════════════════════════════════════════════════════════════
@needs_js
@pytest.mark.parametrize("src", [ZONE, TREND], ids=["only-alpha", "fill-settings"])
def test_THE_LOOK_every_column_and_drawing_is_the_same_at_defaults(src):
    out = dam.mended(src)
    assert out != src and dam.same_look(src, out)
    first, second = dam._record(src), dam._record(out)
    assert first[0] == second[0] and first[1] == second[1]
    colours = [k for k in first[0] if k.endswith("__color") or k == "zone"]       # a background's column is its colour
    assert colours and any(v is not None for k in colours for v in first[0][k])     # NON-VACUITY: a colour was drawn


@needs_js
def test_CONTROL_a_rewrite_that_changes_the_look_is_not_kept(monkeypatch):
    monkeypatch.setattr(dam, "rewrite", lambda s, p=None: s.replace("'#a78bfa'", "'#a78bfa33'").replace(
        "i.zoneCol.slice(0, 7) + '33'", "i.zoneCol.slice(0, 7) + '66'"))
    assert dam.mended(ZONE) == ZONE


@needs_js
def test_CONTROL_a_rewrite_that_does_not_run_is_not_kept(monkeypatch):
    monkeypatch.setattr(dam, "rewrite", lambda s, p=None: s.replace("compute(bar) {", "compute(bar) { nope();"))
    assert dam.mended(ZONE) == ZONE


def test_the_switch_off_leaves_every_program_as_written(monkeypatch):
    monkeypatch.setenv(dam.ENV, "off")
    assert dam.mended(ZONE) == ZONE and dam.mended(TREND) == TREND


# ═══ the turn ═════════════════════════════════════════════════════════════════════════════════════════════════════
@needs_js
def test_THE_TURN_a_build_that_overwrites_an_alpha_ships_mended_with_no_second_call(conv, clean_env, model, lane):
    client = model([writes_js(ZONE, reply="The background shades purple while the close is above its 20-bar average.")])
    r = ask(conv, "shade the background when price is above the 20 sma", accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and r["ok"] is True
    assert r["script"]["source"] == dam.mended(ZONE) != ZONE


@needs_js
def test_CONTROL_THE_TURN_with_the_switch_off_the_build_ships_as_written(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(dam.ENV, "off")
    client = model([writes_js(ZONE, reply="The background shades purple while the close is above its 20-bar average.")])
    r = ask(conv, "shade the background when price is above the 20 sma", accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and r["script"]["source"] == ZONE


def test_the_route_is_a_closed_js_step_name():
    from api.services import definition_conversation as dconv
    assert "alpha_mended" in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {"alpha_mended": True}}) == "js:alpha_mended"
