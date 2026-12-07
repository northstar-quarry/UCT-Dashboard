"""2026-12-07 tool-choice lines (app/src/agent/qa/toolChoiceLint.test.js): a capability's manifest `choose` ("Use it for: …
Not for: …") reaches the model on its catalog line, for planner v1 (turn._catalog_lines) and planner v2 (turn_v2._description,
built from the same line). Bounded by MAX_CHOOSE; absent → every line is exactly as before; never anything but a string."""
from api.services.uct_agent import turn, turn_v2

ARGS = {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"], "additionalProperties": False}
CHOOSE = "Use it for: a question over history. Not for: one stock's ready-made record: those are the stock.* answers."


def _cap(**extra):
    return {"name": "study.run", "summary": "Run a study.", "hints": "target = the stockData ref.", "target": "market", "args": ARGS, **extra}


def test_choose_is_kept_bounded_and_printed_on_the_catalog_line_v1():
    [c] = turn.validate_manifest([_cap(choose=CHOOSE)])
    assert c["choose"] == CHOOSE
    line = turn._catalog_lines([c])[0]
    assert line.endswith(f"target = the stockData ref. {CHOOSE}")
    [long] = turn.validate_manifest([_cap(choose="x" * (turn.MAX_CHOOSE + 50))])
    assert len(long["choose"]) == turn.MAX_CHOOSE


def test_choose_reaches_the_v2_tool_description():
    [c] = turn.validate_manifest([_cap(choose=CHOOSE)])
    assert CHOOSE in turn_v2._description(c)


def test_no_choose_leaves_the_entry_and_line_as_before():
    [c] = turn.validate_manifest([_cap()])
    assert "choose" not in c
    assert turn._catalog_lines([c])[0].endswith("target = the stockData ref.")
    for bad in (None, "", "   ", 5, ["x"], {"when": "x"}):
        [c] = turn.validate_manifest([_cap(choose=bad)])
        assert "choose" not in c
