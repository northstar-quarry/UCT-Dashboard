"""(2026-12-11, house gallery rerun at #4800's head) Four things the check said of WORKING JavaScript builds:

* "`Band top` is the same value (0) on every bar": the fixed edge of a shaded band (`type: 'fill', between`);
* a distribution count "off the price scale": a `value` output (a number for the data window, not drawn);
* "`Under pressure` fires on 153 of 153 bars": a background is a regime, on for every bar of it by design;
* "look-ahead" on a run with supplied reads: a supplied read holds back its own newest period (the alert lane's rule).
Each is a rule of the check, with a CONTROL that the finding still stands where it is true."""
from api.services import door_self_verify as dsv

N = 200
BARS = [{"t": 20250102 + i, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0 + (i % 5), "v": 1e6} for i in range(N)]


def test_THE_RULE_a_fill_edge_and_a_value_are_not_flat_lines():
    meta = {"pane": "own", "outputs": {"pct": {"type": "line", "label": "pct"}, "top": {"type": "value", "label": "Band top"},
                                        "edge": {"type": "line", "label": "Edge"},
                                        "zone": {"type": "fill", "between": ["edge", "pct"]}}}
    cols = {"pct": [float(i % 9) for i in range(N)], "top": [0.0] * N, "edge": [0.0] * N}
    assert dsv.check_plots(meta, cols, dsv.Intent()) == []
    meta["outputs"]["zone"]["between"] = ["pct", "top"]                         # CONTROL: `edge` is a lone flat line
    assert [f.key for f in dsv.check_plots(meta, cols, dsv.Intent())] == ["edge"]


def test_THE_RULE_a_value_output_is_not_judged_on_the_price_scale():
    meta = {"pane": "price", "outputs": {"dist": {"type": "value", "label": "Distribution days"},
                                          "osc": {"type": "line", "label": "Osc"}}}
    cols = {"dist": [float(i % 6) for i in range(N)], "osc": [float(i % 6) for i in range(N)]}
    assert [f.key for f in dsv.check_scale(meta, cols, BARS)] == ["osc"]           # CONTROL: the drawn line is


def test_THE_RULE_a_background_regime_is_not_a_signal_on_every_bar():
    meta = {"pane": "price", "outputs": {"bear": {"type": "background", "label": "Under pressure"},
                                          "buy": {"type": "marker", "label": "Buy"}}}
    cols = {"bear": [1 if i < 153 else None for i in range(N)], "buy": [1] * N}
    assert [(f.code, f.key) for f in dsv.check_events(meta, cols, dsv.Intent(events=True))] == [("fires-every-bar", "buy")]
