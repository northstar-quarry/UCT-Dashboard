"""2026-12-08 maint1 (4): a move to its own pane never adopts a replacement script; the bench is kept."""
import inspect

from api.services import definition_conversation as dc

BENCH = {"empty": False, "definition": {"primary": "value", "outputs": [{"key": "value"}, {"key": "ema10"}]}}
EMPTY = {"empty": True}


def _js(**extra):
    return {"ok": True, "turn": "js", "reply": "Moved it.",
            "script": {"lane": "js", "source": "export default {}", "name": "EMA", **extra}}


def test_a_move_answered_with_a_new_script_is_kept_beside_the_bench():
    got = dc.move_keeps_the_bench(_js(), "move the ema to its own pane", BENCH)
    assert got["script"]["companion"] is True
    assert dc.MOVE_BESIDE_LINE in got["reply"]


def test_a_move_never_replaces_the_bench():
    got = dc.move_keeps_the_bench(_js(replaces_bench=True), "move the ema to its own pane", BENCH)
    assert "replaces_bench" not in got["script"] and got["script"]["companion"] is True


def test_control_not_a_move_or_no_bench_is_left():
    assert dc.move_keeps_the_bench(_js(), "make the ema orange", BENCH)["script"].get("companion") is None
    assert dc.move_keeps_the_bench(_js(), "move it to its own pane", EMPTY)["script"].get("companion") is None


def test_the_guard_runs_on_the_script_lane_result():
    src = inspect.getsource(dc.converse)
    assert "result = move_keeps_the_bench(result, message, view)" in src
