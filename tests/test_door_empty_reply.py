"""Empty-reply class (2026-12-07 exam, 4 of 5 failures): a script that BUILT with an EMPTY reply.

1. ONE cheap reply-only call (`script_reply.model_reply`), only when the turn has room; else the template.
2. `key_rule` never names bookkeeping (barstate.*, bar-count, na-init) and prefers the condition that draws.
3. The template carries fixed repaint / look-ahead sentences (`script_reply.behaviour_notes`).
4. At the source: `reply` is generated BEFORE the code (first property after `disposition`), required, minLength 1.
Each rail has its mutant: the old behaviour must turn it red.
"""
from __future__ import annotations

import re
from types import SimpleNamespace as _B

import pytest

from api.services import definition_conversation as dconv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import script_reply as sr
from tests.test_p2_truth_server import conv, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

GUARDED = ('//@version=6\nindicator("Cross marks", overlay=true)\nvar float ext = na\nif na(ext)\n    ext := high\n'
           'if barstate.islast\n    label.new(bar_index, high, "now")\n'
           'bull = ta.crossover(close, ta.ema(close, 20))\nplotshape(barstate.isconfirmed and bull, "Up", shape.triangleup)\n')
LAST_ONLY = ('//@version=6\nindicator("Last", overlay=true)\nif barstate.islast and bar_index > 10\n'
             '    label.new(bar_index, high, "x")\nbgcolor(close > open ? color.new(color.green, 80) : na)\n')
QUIET_FIRST = ('//@version=6\nindicator("Fill", overlay=true)\nvar int n = 0\nif close > open\n    n += 1\n'
               'a = plot(ta.ema(close, 9))\nb = plot(ta.ema(close, 21))\n'
               'fill(a, b, color = ta.ema(close, 9) > ta.ema(close, 21) ? color.green : color.red)\n')
HTF = '//@version=6\nindicator("W")\nw = request.security(syminfo.tickerid, "W", close)\nplot(w)\n'
HTF_ON = HTF.replace('close)', 'close, lookahead = barmerge.lookahead_on)')
HTF_ON_OFFSET = HTF.replace('close)', 'close[1], lookahead = barmerge.lookahead_on)')
HTF_OFFSET = HTF.replace('close)', 'close[1])')
PLAIN = '//@version=6\nindicator("RSI")\nplot(ta.rsi(close, 14), "RSI")\n'


# ── 2. key_rule ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_key_rule_skips_bar_state_and_init_guards_and_names_the_marking_condition():
    rule = sc.key_rule(GUARDED)
    assert "crossover(close, ema(close, 20))" in rule, rule
    assert "barstate" not in rule and "na(" not in rule


@pytest.mark.parametrize("src,want", [(LAST_ONLY, "close > open"),
                                      (QUIET_FIRST, "ema(close, 9) > ema(close, 21)")])
def test_key_rule_prefers_what_draws_over_bookkeeping(src, want):
    rule = sc.key_rule(src)
    assert want in rule and "barstate" not in rule and "bar_index" not in rule, rule


def test_key_rule_MUTANT_without_the_bookkeeping_filter_it_says_barstate(monkeypatch):
    monkeypatch.setattr(sc, "_BOOKKEEPING", re.compile(r"(?!x)x"))
    monkeypatch.setattr(sc, "_without_bookkeeping", lambda c: c)
    assert "barstate" in sc.key_rule(GUARDED)


def test_key_rule_MUTANT_the_old_site_order_names_a_quiet_if(monkeypatch):
    def old(text):
        for i, rx in enumerate(sc._RULE_SITES):
            yield from rx.finditer(text)
    monkeypatch.setattr(sc, "_rule_candidates", old)
    assert "ema(close, 9) > ema(close, 21)" not in sc.key_rule(QUIET_FIRST)


# ── 3. behaviour notes ──────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("src,note", [(HTF, sr.HTF_FORMING_NOTE), (HTF_ON, sr.LOOKAHEAD_ON_NOTE),
                                      (HTF_ON_OFFSET, sr.LOOKAHEAD_OFFSET_NOTE), (LAST_ONLY, sr.LAST_BAR_NOTE)])
def test_template_says_the_repaint_or_look_ahead_fact(src, note):
    assert note in sr.behaviour_notes(src)
    assert note in sr.with_notes(sc.described_script(src), src)


@pytest.mark.parametrize("src", [PLAIN, HTF_OFFSET])
def test_CONTROL_no_note_is_invented(src):
    assert sr.behaviour_notes(src) == []


def test_js_door_reply_carries_the_notes_too():
    js = 'indicator({title: "x"});\nif (bar.isLast) { bar.label({text: "x"}); }\n'
    assert sr.LAST_BAR_NOTE in sjs.door_reply(js)


# ── 1. the reply-only call ──────────────────────────────────────────────────────────────────────────────────────
class _Client:
    def __init__(self, text="It marks each close above the 20 EMA; it repaints until the bar closes."):
        self.text, self.calls, self.opts = text, [], []
        self.messages = self

    def with_options(self, **kw):
        self.opts.append(kw)
        return self

    def create(self, **kw):
        self.calls.append(kw)
        return _B(content=[_B(type="text", text=self.text)], stop_reason="end_turn",
                  usage=_B(input_tokens=500, output_tokens=40, cache_read_input_tokens=0,
                           cache_creation_input_tokens=0))


@pytest.fixture(autouse=True)
def caps_open(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda *a, **k: True)
    monkeypatch.setattr(dc, "spend_for", lambda *a, **k: 0.0)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)


@pytest.fixture
def client(monkeypatch):
    c = _Client()
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    return c


def _reply(**kw):
    calls = []
    got = sr.model_reply("mark closes above the 20 EMA", HTF, "pine", last_call_s=10.0, user_id="u1",
                         market_date="2026-12-07", cap_usd=100.0, calls=calls, **kw)
    return got, calls


def test_reply_call_is_cheap_toolless_and_low_effort(client, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    got, calls = _reply()
    assert got["reply"].startswith("It marks each close") and len(calls) == 1 and calls[0]["reply_call"]
    kw = client.calls[0]
    assert kw["max_tokens"] == sr.REPLY_CALL_MAX_TOKENS <= 4000 and "tools" not in kw
    assert kw.get("output_config", {"effort": "low"})["effort"] == "low"
    assert "request.security" in kw["messages"][0]["content"] and "20 EMA" in kw["messages"][0]["content"]


WHOLE = "It marks each close above the 20 EMA. It does not repaint."


@pytest.mark.parametrize("text,said", [(WHOLE + " You can change the len", WHOLE), (WHOLE, WHOLE),
                                       ("It marks each close above the", "")])
def test_THE_FINDING_a_reply_stopped_at_the_token_cap_ends_on_a_whole_sentence(client, monkeypatch, text, said):
    """(2026-12-12) 34 of 35 recorded reply calls ran past the old 200-token cap: the reply stopped mid-sentence"""
    import types
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    real = client.messages.create if hasattr(client, "messages") else client.create
    holder = client.messages if hasattr(client, "messages") else client
    client.text = text

    def capped(**kw):
        msg = real(**kw)
        msg.stop_reason = "max_tokens"
        return msg
    monkeypatch.setattr(holder, "create", types.MethodType(lambda self, **kw: capped(**kw), holder), raising=False)
    got, calls = _reply()
    # asked once more with room, then whatever is whole is said; both asks are charged on the one ledger row
    assert got["reply"] == said and [k["max_tokens"] for k in client.calls] == [sr.REPLY_CALL_MAX_TOKENS,
                                                                                sr.REPLY_CALL_MORE_TOKENS]
    assert calls[0]["output_tokens"] == 80


@pytest.mark.parametrize("left,bounds", [([60.0, 60.0, 30.0, 14.0], [20.0, 11.0]), ([60.0, 60.0, 9.0], [20.0])])
def test_the_second_ask_never_runs_past_the_turn(client, monkeypatch, left, bounds):
    """each ask is bounded by what the turn has left when it is made; with too little left there is no second one"""
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    clock = iter(left)
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: next(clock))
    seen = []
    real = client.create

    def with_options(**kw):
        seen.append(kw["timeout"])
        assert kw["max_retries"] == 0
        return client

    def capped(**kw):
        msg = real(**kw)
        msg.stop_reason = "max_tokens"
        return msg
    monkeypatch.setattr(client, "with_options", with_options, raising=False)
    monkeypatch.setattr(client, "create", capped, raising=False)
    _reply()
    assert seen == bounds


def test_the_cap_holds_every_recorded_reply():
    assert sr.REPLY_CALL_MAX_TOKENS >= 4 * 545           # the longest of the 35 recorded replies, and room to think


def test_reply_call_is_not_made_without_room(client, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    got, calls = _reply()
    assert got["reply"] == "" and client.calls == [] and calls == []


def test_reply_call_MUTANT_an_open_gate_would_call(client, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(sr, "call_fits", lambda s: True)
    _reply()
    assert len(client.calls) == 1


@pytest.mark.parametrize("text", ["", "```pine\nplot(close)\n```", "indicator(\"x\")"])
def test_reply_call_that_says_nothing_usable_is_empty(client, monkeypatch, text):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    client.text = text
    assert _reply()[0]["reply"] == ""


def test_reply_call_failure_never_raises(monkeypatch):
    def boom():
        raise RuntimeError("down")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", boom, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    assert _reply()[0]["reply"] == ""


def test_ship_paths_make_the_reply_call_before_the_template():
    import inspect
    for mod, code in ((sc, "pine"), (sjs, "source")):
        src = inspect.getsource(mod)
        assert "script_reply.model_reply(message, " in src, mod.__name__
        assert src.index("script_reply.model_reply(") < src.index("said = reply or "), mod.__name__


# ── end to end on the Pine lane ─────────────────────────────────────────────────────────────────────────────────
E2E = ('//@version=5\nindicator("Last", overlay=true)\nif barstate.islast\n    label.new(bar_index, high, "x")\n'
       'plot(close, "Close")\n')


def _script(reply):
    answer = {"disposition": "script", "reply": reply, "name": "Last", "pine": E2E, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400, cache_read_input_tokens=0, cache_creation_input_tokens=0))


class _Seq(_Client):
    def __init__(self, first):
        super().__init__()
        self.first = first

    def create(self, **kw):
        if not self.calls:
            self.calls.append(kw)
            return self.first
        return super().create(**kw)


def _turn(conv, monkeypatch, first):
    c = _Seq(first)
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr("api.services.door_self_verify.verify_pine",
                        lambda *a, **k: _B(findings=[], facts={}, seconds=0.0, ran=False, disclosures=[]))
    monkeypatch.setattr("api.services.door_self_verify.line_for", lambda v: "")
    monkeypatch.setattr("api.services.door_self_verify.public_facts", lambda v: None)
    r = sc.script_turn("label the last bar", user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=100.0,
                       calls=[], revision=0, contract="uct.authoring.patch/1")
    return c, r


def test_an_empty_reply_over_a_built_script_is_written_by_the_reply_call(clean_env, monkeypatch):
    c, r = _turn(None, monkeypatch, _script(""))
    assert r["ok"] and r["reply"].startswith("It marks each close"), r
    assert len(c.calls) == 2 and "tools" not in c.calls[1]


def test_CONTROL_a_reply_the_model_wrote_makes_no_second_call(clean_env, monkeypatch):
    c, r = _turn(None, monkeypatch, _script("Plots the weekly close."))
    assert len(c.calls) == 1 and r["reply"].startswith("Plots the weekly close"), r


def test_no_room_falls_back_to_the_template_with_its_repaint_note(clean_env, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    c, r = _turn(None, monkeypatch, _script(""))
    assert len(c.calls) == 1 and sr.LAST_BAR_NOTE in r.get("reply", ""), r


# ── 4. at the source ────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("mod", [sc, sjs])
def test_reply_is_required_nonempty_and_generated_before_the_code(mod):
    schema = mod.TOOL["input_schema"]
    props = list(schema["properties"])
    assert props[:2] == ["disposition", "reply"], props
    assert "reply" in schema["required"] and schema["properties"]["reply"]["minLength"] == 1
