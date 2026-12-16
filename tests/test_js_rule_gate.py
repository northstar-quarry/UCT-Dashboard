"""(2026-12-16, prompt diet) The JavaScript lane's niche build rules reach only the asks that name them.

Every rule added to the writer's text cost quality on every idea, so the rules about one indicator or one kind of build
are gated by the conversation's own words (`door_build_rules.JS_GATES`). What these tests hold:
  * nothing is lost: every rule the lane read before is core, gated or (by name) retired;
  * a missed trigger cannot happen silently for a caller that names nothing: None opens every gate;
  * the gates read the member's words and the program, never UCT's own notes or the retrieved programs;
  * `DOOR_RULE_GATE=off` is the text as it was.
"""
import pytest

from api.services import door_build_rules as rules
from api.services import script_js_conversation as js


def _lines(text):
    return {ln[2:] for ln in text.split("\n") if ln.startswith("- ")}


def test_every_rule_is_core_gated_or_retired(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    before = _lines(rules.text("js"))
    core, gated = _lines(rules.js_core_text()), _lines(rules.js_gated_text(None))
    assert core | gated | set(rules.JS_RETIRED) == before
    assert not core & gated and not (core | gated) & set(rules.JS_RETIRED)
    assert len(gated) == len(rules.JS_GATES) >= 20


def test_the_gate_off_is_the_text_as_it_was(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "off")
    blocks = js.system_blocks("a parabolic sar with a trailing stop")
    assert len(blocks) == 1 and rules.text("js") in blocks[0]["text"]


def test_an_ask_that_names_nothing_reads_the_core_only(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks("plot a 20 ema")
    assert len(blocks) == 1 and blocks[0].get("cache_control")
    assert rules.PARABOLIC_SAR_RULE not in blocks[0]["text"] and rules.SEQUENCE_RULE not in blocks[0]["text"]
    assert rules.EDIT_SCOPE_RULE in blocks[0]["text"]


@pytest.mark.parametrize("named, rule", [
    ("Parabolic SAR that flips colour", "PARABOLIC_SAR_RULE"),
    ("mark the low of day on a 5 minute chart", "SESSION_SETTING_RULE"),
    ("first an oversold reading, then a reclaim of the 21 ema", "SEQUENCE_RULE"),
    ("a table of the win rate after each signal", "MARKS_AND_STATS_RULE"),
    ("draw supply and demand zones", "ZONE_BASE_RULE"),
    ("const k = bar.ta.sar(0.02, 0.02, 0.2)", "PARABOLIC_SAR_RULE"),          # an edit: the program names it
])
def test_a_named_rule_is_handed_over_uncached(monkeypatch, named, rule):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks(named)
    assert len(blocks) == 2 and "cache_control" not in blocks[1]
    assert getattr(rules, rule) in blocks[1]["text"] and getattr(rules, rule) not in blocks[0]["text"]
    assert blocks[0]["text"] == js.system_blocks("plot a 20 ema")[0]["text"]      # the cached block never moves


def test_nothing_named_opens_every_gate(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks(None)
    assert len(blocks) == 2 and all(r in blocks[1]["text"] for r, _ in rules.JS_GATES)


def test_the_gates_read_the_conversation_and_not_ucts_own_notes():
    named = js.named_text("plot a 20 ema", turns=[{"role": "member", "text": "make it an ichimoku cloud"}],
                          prior={"name": "Trail", "source": "bar.ta.sar(0.02, 0.02, 0.2)"},
                          refused={"errors": ["klinger is not defined"], "source": "x"})
    assert all(w in named for w in ("20 ema", "ichimoku", "bar.ta.sar", "klinger"))
    assert js.named_text("recreate this", picture={"data": "..."}) is None       # a picture can show anything
    js._messages("plot a 20 ema", None, None)
    assert js._NAMED.get() == js.named_text("plot a 20 ema")
    assert len(js.system_blocks(js._NAMED.get())) == 1                           # the examples' words open no gate
