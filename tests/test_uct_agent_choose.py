"""2026-12-07 tool-choice lines (app/src/agent/qa/toolChoiceLint.test.js): a capability's manifest `choose` ("Use it for: …
Not for: …") reaches the model on its catalog line, for planner v1 (turn._catalog_lines) and planner v2 (turn_v2._description,
built from the same line), ONLY while UCT_AGENT_CHOOSE_LINES is on (default OFF). Off: the validated entry and every catalog
line are master's, byte for byte, whatever the browser sent. Bounded by MAX_CHOOSE; never anything but a string."""
import pytest
from api.services.uct_agent import turn, turn_v2

ARGS = {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"], "additionalProperties": False}
CHOOSE = "Use it for: a question over history. Not for: one stock's ready-made record: those are the stock.* answers."


def _cap(**extra):
    return {"name": "study.run", "summary": "Run a study.", "hints": "target = the stockData ref.", "target": "market", "args": ARGS, **extra}


@pytest.fixture
def lines_on(monkeypatch):
    monkeypatch.setenv(turn.CHOOSE_LINES_ENV, "1")


def test_off_by_default_the_entry_and_every_line_are_masters(monkeypatch):
    monkeypatch.delenv(turn.CHOOSE_LINES_ENV, raising=False)
    assert turn.choose_lines_enabled() is False
    [sent] = turn.validate_manifest([_cap(choose=CHOOSE)])
    [plain] = turn.validate_manifest([_cap()])
    assert sent == plain and "choose" not in sent
    for lean in (False, True):
        assert turn._catalog_lines([sent], lean=lean) == turn._catalog_lines([plain], lean=lean)
        # even an entry that carries the key (never validated through here) prints nothing of it while off
        assert turn._catalog_lines([{**plain, "choose": CHOOSE}], lean=lean) == turn._catalog_lines([plain], lean=lean)
    assert turn_v2._description(sent) == turn_v2._description(plain)


def test_choose_is_kept_bounded_and_printed_on_the_catalog_line_v1(lines_on):
    [c] = turn.validate_manifest([_cap(choose=CHOOSE)])
    assert c["choose"] == CHOOSE
    line = turn._catalog_lines([c])[0]
    assert line.endswith(f"target = the stockData ref. {CHOOSE}")
    [long] = turn.validate_manifest([_cap(choose="x" * (turn.MAX_CHOOSE + 50))])
    assert len(long["choose"]) == turn.MAX_CHOOSE


def test_choose_reaches_the_v2_tool_description(lines_on):
    [c] = turn.validate_manifest([_cap(choose=CHOOSE)])
    assert CHOOSE in turn_v2._description(c)


def test_no_choose_leaves_the_entry_and_line_as_before(lines_on):
    [c] = turn.validate_manifest([_cap()])
    assert "choose" not in c
    assert turn._catalog_lines([c])[0].endswith("target = the stockData ref.")
    for bad in (None, "", "   ", 5, ["x"], {"when": "x"}):
        [c] = turn.validate_manifest([_cap(choose=bad)])
        assert "choose" not in c


# ── carry-over tools (UCT_AGENT_CARRYOVER, app/src/agent/carryover.js): OFF by default, and while off the config body is
# master's (the key is ABSENT), so the browser builds master's request byte for byte ──
def test_carryover_flag_is_off_by_default_and_absent_from_the_config(monkeypatch):
    from api.routers import uct_agent as router
    monkeypatch.delenv(router.CARRYOVER_ENV, raising=False)
    assert router.carryover_enabled() is False
    assert "carryover" not in router.agent_config(user={"id": 1})
    for off in ("", "0", "false", "off", "no", "maybe"):
        monkeypatch.setenv(router.CARRYOVER_ENV, off)
        assert router.carryover_enabled() is False
        assert "carryover" not in router.agent_config(user={"id": 1})


def test_carryover_flag_on_says_so_in_the_config(monkeypatch):
    from api.routers import uct_agent as router
    for on in ("1", "true", "on", "yes", " TRUE "):
        monkeypatch.setenv(router.CARRYOVER_ENV, on)
        assert router.agent_config(user={"id": 1})["carryover"] is True


def test_choose_lines_flag_is_off_by_default_and_absent_from_the_config(monkeypatch):
    from api.routers import uct_agent as router
    monkeypatch.delenv(turn.CHOOSE_LINES_ENV, raising=False)
    assert "choose_lines" not in router.agent_config(user={"id": 1})
    monkeypatch.setenv(turn.CHOOSE_LINES_ENV, "1")
    assert router.agent_config(user={"id": 1})["choose_lines"] is True
