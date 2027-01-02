"""(2027-01-02) What the member asked before the recent turns reaches every lane that builds, as background."""
import json

import pytest

from api.services import conversation_memory as memory
from api.services import definition_conversation as dconv
from api.services import script_conversation as sc


@pytest.fixture(autouse=True)
def clean():
    memory.take(None)
    yield
    memory.take(None)


def user_turn():
    return dconv.user_turn("now like the first one", {}, {"contract": "x"}, {}, [{"role": "member", "text": "recent"}])


def test_the_formula_writer_reads_them_beside_the_recent_turns():
    bare = user_turn()
    assert memory.BLOCK not in bare
    memory.take(["a 50 day average", "  and a   dot  "])
    said = user_turn()
    assert said.startswith(bare) and memory.BLOCK in said[len(bare):]
    assert "a 50 day average" in said and "and a dot" in said and "never build one of these again" in said.lower()


def test_the_script_writers_read_them_with_or_without_recent_turns():
    assert sc.recent_turns_text([]) == ""
    memory.take(["a 50 day average"])
    assert "a 50 day average" in sc.recent_turns_text([])
    both = sc.recent_turns_text([{"role": "member", "text": "recent"}])
    assert both.index("a 50 day average") < both.index("recent")


def test_what_the_browser_sends_is_bounded_and_never_trusted():
    memory.take(["x" * 5000, 7, None, {"a": 1}, "", "<b>"] + [f"ask {i}" for i in range(50)])
    assert len(memory.asks()) == memory.MAX_ASKS and memory.asks()[-1] == "ask 49"
    memory.take(["x" * 5000, "<b>"])
    assert len(memory.asks()[0]) == memory.MAX_CHARS and "<b>" not in memory.text()
    for bad in (None, "words", 3, {"a": "b"}):
        memory.take(bad)
        assert memory.asks() == [] and memory.notes() == {} and memory.text() == ""


def test_a_turn_holds_its_own_and_a_separate_indicator_starts_clean(monkeypatch):
    seen = []
    monkeypatch.setattr(dconv, "_with_script_lane", lambda *a, **k: seen.append(memory.asks()) or {"ok": False, "gate": "x", "reason": "y"}, raising=True)
    for more in ({"earlier": ["one"]}, {}, {"earlier": ["two"], "as_new": True}):
        dconv.converse("hello", user_id="u", view={"contract": dconv.VIEW_CONTRACT, "revision": 0}, **more)
    assert seen == [["one"], [], []]


def test_the_browsers_limits_are_the_servers():
    from pathlib import Path
    text = (Path(__file__).parents[1] / "app/src/components/chart/builder/authoring/converseClient.js").read_text(encoding="utf-8")
    assert f"EARLIER_LIMITS = Object.freeze({{ maxAsks: {memory.MAX_ASKS}, maxChars: {memory.MAX_CHARS} }})" in text
    assert json.dumps(memory.BLOCK)[1:-1] in dconv.DATA_BLOCKS
