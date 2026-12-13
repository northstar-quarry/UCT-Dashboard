"""⭐ (2026-12-13, live check LC11) The owner's ATR table on a 5-minute chart was "refused for good" twice.

Call 1 came back with ``bar.rows(..., { label: 'Metric', value: 'Value' })`` (the two columns' titles), which the sandbox
refused as "not a colour". Its repair came back table-only with ``outputs: {}``, which the chart refuses, and that problem
had no code of its own. Now: the words are a title row (``jsLanePivotsRows.test.js``), a no-output program is mended
without a model call when that is plain and it then runs clean, and the problem is logged by name."""
import pytest

from api.services import door_repair_log
from api.services import script_js_conversation as sjs

TABLE_ONLY = ("indicator({ name: 'ATR table', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {}, "
              "compute(bar) { const a = bar.ta.atr(14); if (!bar.isLast) return {}; "
              "bar.rows('dash', 'top_right', [['ATR', a, 'price']], { label: 'Metric', value: 'Value' }); return {} } })")


def test_the_no_output_problem_has_its_own_code():
    assert door_repair_log.problem_code(sjs.NO_OUTPUT_PROBLEM) == "no-output"
    assert door_repair_log.problem_code("an output breaks when UCT runs it: x") == "output-breaks"


def test_a_table_only_program_is_mended_to_one_value_output():
    mended = sjs.mend_no_output(TABLE_ONLY)
    assert "outputs: { v: { type: 'value', label: 'Close' } }" in mended
    assert mended.count("return { v: bar.close }") == 2 and "return {}" not in mended
    assert sjs.mend_no_output(mended) is None                          # nothing left to mend
    assert sjs.mend_no_output("indicator({ outputs: {}, compute: (b) => ({}) })") is None    # not plain: left to the repair


def test_the_mended_program_runs_clean_and_the_original_is_the_no_output_problem():
    pytest.importorskip("quickjs")
    problem, _ = sjs.program_check(TABLE_ONLY)
    assert problem and problem.startswith(sjs.NO_OUTPUT_PROBLEM)   # (its title row no longer breaks it)
    assert sjs.program_check(sjs.mend_no_output(TABLE_ONLY))[0] is None


LINE_TF_ONLY = ("indicator({ name: 'Prior day high', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: ['D'], "
                "outputs: {}, compute(bar) { const h = bar.tf('D', 'high'); "
                "if (h !== null) bar.line('pdh', bar.index, h, bar.index, h, { color: '#26a69a', extend: 'right' }); return {} } })")


def test_a_drawing_only_program_reading_a_timeframe_is_said_and_mended_too():
    """(2026-12-13, eval multi_timeframe-D004) a ``bar.tf`` program is only compiled by the check, so ``outputs: {}`` went
    unsaid and the chart refused the build; now it is the no-output problem, and the mend clears it."""
    pytest.importorskip("quickjs")
    problem, _ = sjs.program_check(LINE_TF_ONLY)
    assert problem == sjs.NO_OUTPUT_PROBLEM
    mended = sjs.mend_no_output(LINE_TF_ONLY)
    assert "outputs: { v: { type: 'value', label: 'Close' } }" in mended
    assert sjs.program_check(mended)[0] is None
