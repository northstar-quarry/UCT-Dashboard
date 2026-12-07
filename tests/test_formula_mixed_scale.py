"""(2026-12-06, Deepvue h2h fault "mixed-scale series in one pane"; coordinator ruling) The formula lane's twin of the
JS lane's check: a new pane whose visible lines sit on scales ten or more times apart on UCT's probe bars is sent back
for a repair, and on the last attempt ships with `MIXED_SCALE_NOTE` (`definition_conversation.check_mixed_scale`)."""
from api.services import definition_conversation as dc
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def S(n):
    return {"type": "series", "name": n}


def num(v):
    return {"type": "num", "value": v}


RSI = {"type": "call", "name": "rsi", "args": [S("close"), num(14)]}
RSI_MA = {"type": "call", "name": "sma", "args": [RSI, num(9)]}


def create(*outs, placement="pane"):
    return {"op": "create", "name": "Mixed", "placement": placement,
            "outputs": [{"key": k, "label": k, "tree": t} for k, t in outs]}


def test_rsi_beside_volume_is_mixed_and_rsi_beside_its_average_is_not():
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("vol", S("volume")))]})[0::2] == ("vol", "rsi")
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("ma", RSI_MA))]}) is None


def test_price_placement_a_hidden_line_or_another_reads_tree_are_not_checked():
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("vol", S("volume")), placement="price")]}) is None
    hidden = create(("rsi", RSI), ("vol", S("volume")))
    hidden["outputs"][1]["hidden"] = True
    assert dc.mixed_scale({"ops": [hidden]}) is None
    other = {"type": "sym", "value": "SPY", "args": [S("volume")]}
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("spy", other))]}) is None


def test_the_ratio_is_the_rule():
    times = lambda k: {"type": "op", "name": "*", "args": [RSI, num(k)]}       # noqa: E731
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("x", times(dc.MIXED_SCALE_RATIO * 0.9)))]}) is None
    assert dc.mixed_scale({"ops": [create(("rsi", RSI), ("x", times(dc.MIXED_SCALE_RATIO * 1.1)))]}) is not None


def test_THE_WIRE_it_is_sent_back_then_ships_with_the_note(conv, clean_env, model):
    mixed = env(0, [create(("rsi", RSI), ("vol", S("volume")))], reply="Added RSI and volume in a pane.")
    client = model([emits(mixed)] * 4)
    r = conv.converse("plot rsi and volume in one pane", user_id="u1", view=empty_view(0))
    assert len(client.calls) >= 2, (r.get("gate"), r.get("reason"))
    assert "flat line" in str(client.calls[1]["messages"])
    assert r["ok"] is True and dc.MIXED_SCALE_NOTE in str(r["envelope"])


# ── (2026-12-07) only LINES are sized: a marker source or a yes/no condition is no line on the pane's scale ──────────
DD = {"type": "op", "name": "&&", "args": [
    {"type": "op", "name": "<=", "args": [S("close"), {"type": "offset", "value": 1, "args": [S("close")]}]},
    {"type": "op", "name": ">", "args": [S("volume"), {"type": "offset", "value": 1, "args": [S("volume")]}]}]}
COUNT = {"type": "call", "name": "sum", "args": [{"type": "op", "name": "?:", "args": [DD, num(1), num(0)]}, num(25)]}
ONE_OR_ZERO = {"type": "op", "name": "?:", "args": [DD, num(1), num(0)]}


def test_a_marker_source_is_not_a_line():
    # house-distribution-day-count: the 0..25 count beside the 0/1 output its markers read
    marked = {"ops": [create(("count", COUNT), ("flag", ONE_OR_ZERO)),
                      {"op": "set_marker", "output": "flag", "shape": "circle"}]}
    assert dc.mixed_scale(marked) is None


def test_a_yes_no_condition_is_not_a_line():
    assert dc.mixed_scale({"ops": [create(("count", COUNT), ("isDD", DD))]}) is None


def test_CONTROL_the_same_numeric_pair_drawn_as_lines_is_mixed():
    # the exclusions can say no: the same 0/1 series drawn as a LINE (no marker) beside volume is still mixed, and
    # marking it is what takes it out
    assert dc.mixed_scale({"ops": [create(("vol", S("volume")), ("flag", ONE_OR_ZERO))]}) is not None
    assert dc.mixed_scale({"ops": [create(("vol", S("volume")), ("flag", ONE_OR_ZERO)),
                                   {"op": "set_marker", "output": "flag", "shape": "circle"}]}) is None
