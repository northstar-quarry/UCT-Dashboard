"""(2026-12-06, Deepvue h2h fault "mixed-scale series in one pane") An own-pane JS program whose visible series sit on
scales ten or more times apart is sent back once with a hint (`script_js_conversation.mixed_scale_hint`). Deepvue IM177
drew a trade count beside a profit factor of about 1."""
import pytest

from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

META = {"outputs": {"pf": {"type": "line"}, "trades": {"type": "line"}}}
PF = [1.0 + 0.02 * i for i in range(30)]


def test_a_count_beside_a_ratio_is_mixed_scale():
    hint = sjs.mixed_scale_hint(META, {"pf": PF, "trades": [float(i) for i in range(30)]})
    assert hint and "`trades`" in hint and "`pf`" in hint and "flat line" in hint


def test_two_series_on_one_scale_or_a_hidden_one_are_not():
    assert sjs.mixed_scale_hint(META, {"pf": PF, "trades": [x * 1.5 for x in PF]}) is None
    hidden = {"outputs": {"pf": {"type": "line"}, "trades": {"type": "line", "hidden": True}}}
    assert sjs.mixed_scale_hint(hidden, {"pf": PF, "trades": [float(i) for i in range(30)]}) is None


def test_the_ratio_is_the_rule():
    nine = [x * (sjs.MIXED_SCALE_RATIO - 1) for x in PF]
    eleven = [x * (sjs.MIXED_SCALE_RATIO + 1) for x in PF]
    assert sjs.mixed_scale_hint(META, {"pf": PF, "trades": nine}) is None
    assert sjs.mixed_scale_hint(META, {"pf": PF, "trades": eleven}) is not None


PROGRAM = """indicator({
  name: 'PF and trades',
  pane: 'own',
  inputs: {},
  outputs: { pf: { type: 'line' }, trades: { type: 'line' } },
  compute(bar) { return { pf: 1 + (bar.index % 5) * 0.1, trades: bar.index } },
})"""


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_WIRE_the_programs_own_run_gives_the_hint():
    problem, hint = sjs.program_check(PROGRAM)
    assert problem is None and hint and "`trades`" in hint
