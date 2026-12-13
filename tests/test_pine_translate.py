"""The proven Pine -> JavaScript translation's server side (`api/services/pine_translate.py`): the trigger, one model
call, the proof's record, the cache, and the door's answer. The proof itself is the bundle's
(`app/src/components/chart/builder/pineTranslate/pineTranslateProof.test.js`); here the bundle is a stand-in runner, so
every rule is exercised with no node, no network and no model."""
from __future__ import annotations

import json
import types

import pytest

from api.services import pine_translate as pt

PINE = '//@version=5\nindicator("Smoke", overlay=false)\nlen = input.int(14, "Length")\nplot(ta.rsi(close, len), "RSI")\n'


class _Live:
    def __init__(self, msg):
        self.msg = msg

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get_final_message(self):
        return self.msg


class FakeClient:
    """Stands in for the door's client: counts calls, answers one tool call."""

    def __init__(self, answer):
        self.calls = 0
        self.answer = answer
        self.messages = self

    def with_options(self, **_):
        return self

    def stream(self, **request):
        self.calls += 1
        assert request["tool_choice"] == {"type": "tool", "name": pt.TOOL_NAME}
        assert PINE.split("\n")[2] in request["messages"][0]["content"]       # the source is sent, numbered
        block = types.SimpleNamespace(type="tool_use", name=pt.TOOL_NAME, input=self.answer, id="t1")
        usage = types.SimpleNamespace(input_tokens=1000, output_tokens=500, cache_read_input_tokens=0,
                                      cache_creation_input_tokens=0)
        return _Live(types.SimpleNamespace(content=[block], usage=usage))


ANSWER = {"disposition": "program", "source": "indicator({...})", "output_map": [{"key": "rsi", "pine_line": 4}]}


def runner_for(serves=False, proof=None):
    asked = []

    def run(request, timeout):
        asked.append(request["op"])
        if request["op"] == "engine":
            return {"ok": True, "serves": serves, "guard": None if serves else "pine:request"}
        if request["op"] == "facts":
            return {"ok": True, "inputs": [], "outputs": [{"line": 4, "kind": "plot", "title": "RSI"}]}
        assert request["sets"] and all(s["bars"] for s in request["sets"])     # the reference bars are sent
        return proof
    run.asked = asked
    return run


SERVED = {"ok": True, "served": True, "outputs": {"rsi": {"key": "rsi", "title": "RSI", "proof": "engine"}},
          "refused": [{"key": "htf", "title": "HTF close", "why": "it reads a statement the engine refused"}],
          "settings": {"ok": True, "problems": [], "fixed": []}, "servedSource": "// served\nindicator({...})"}


@pytest.fixture(autouse=True)
def _db(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_TRANSLATE_DB", str(tmp_path / "t.db"))
    monkeypatch.setattr(pt, "_bundle_sha", lambda: "sha-a")


def test_hash_is_the_same_script_pasted_twice():
    assert pt.script_hash(PINE) == pt.script_hash(PINE.replace("\n", "\r\n") + "   \n\n")
    assert pt.script_hash(PINE) != pt.script_hash(PINE.replace("14", "15"))


def test_a_script_the_engine_serves_is_never_translated():
    client = FakeClient(ANSWER)
    run = runner_for(serves=True)
    rec = pt.translate(PINE, client=client, runner=run)
    assert rec["status"] == pt.STATUS_ENGINE
    assert client.calls == 0
    assert run.asked == ["engine"]
    assert pt.cached(pt.script_hash(PINE)) is None                       # and nothing is cached as a translation


def test_one_model_call_then_the_proof_then_the_record_is_cached():
    client = FakeClient(ANSWER)
    rec = pt.translate(PINE, client=client, model="claude-opus-5", runner=runner_for(proof=SERVED))
    assert client.calls == 1
    assert rec["status"] == pt.STATUS_SERVED
    assert rec["outputs"]["rsi"]["proof"] == "engine"
    assert rec["tokens"] == {"input": 1000, "output": 500, "cache_read": 0, "cache_write": 0}
    assert rec["cost_usd"] > 0
    again = pt.translate(PINE, client=client, runner=runner_for(proof=SERVED))
    assert again["cached"] is True and client.calls == 1                 # the model runs once per script, not per view


def test_a_record_proven_by_another_bundle_is_proven_again(monkeypatch):
    pt.translate(PINE, client=FakeClient(ANSWER), runner=runner_for(proof=SERVED))
    assert pt.cached(pt.script_hash(PINE)) is not None
    monkeypatch.setattr(pt, "_bundle_sha", lambda: "sha-b")
    assert pt.cached(pt.script_hash(PINE)) is None


def test_a_declined_translation_is_recorded_as_refused_with_no_proof():
    run = runner_for(proof=SERVED)
    rec = pt.translate(PINE, client=FakeClient({"disposition": "cannot", "output_map": [],
                                                "not_translated": ["reads a library"]}), runner=run)
    assert rec["status"] == pt.STATUS_REFUSED and rec["why"] == "model-declined"
    assert "prove" not in run.asked


def test_a_proof_that_serves_nothing_is_refused():
    rec = pt.translate(PINE, client=FakeClient(ANSWER), runner=runner_for(
        proof={"ok": True, "served": False, "outputs": {}, "refused": [{"key": "rsi", "why": "differs", "mismatch": True}]}))
    assert rec["status"] == pt.STATUS_REFUSED
    assert rec.get("served_source") is None


def test_no_proof_bundle_is_a_failure_and_no_model_call():
    client = FakeClient(ANSWER)
    rec = pt.translate(PINE, client=client, runner=lambda request, timeout: None)
    assert rec["status"] == pt.STATUS_FAILED and client.calls == 0


def test_the_public_record_never_carries_the_raw_translation():
    rec = pt.translate(PINE, client=FakeClient(ANSWER), runner=runner_for(proof=SERVED))
    pub = pt.public(rec)
    assert "translation" not in pub and "output_map" not in pub
    assert pub["served_source"].startswith("// served")


def test_the_reply_names_each_proof_and_each_refusal():
    line = pt.reply_line({"outputs": SERVED["outputs"], "refused": SERVED["refused"]})
    assert "equal to UCT's Pine engine on every bar: RSI" in line
    assert "Not shown, because it could not be proven equal: HTF close" in line


@pytest.mark.parametrize("off", ["0", "off", "false", "no"])
def test_the_kill_switch_means_no_model_no_record(monkeypatch, off):
    monkeypatch.setenv(pt.FLAG, off)
    assert pt.record_for(PINE) == {"status": "disabled"}
    assert pt.door_answer(PINE, revision=0, contract="c") is None


def test_on_by_default_everything_live_prelaunch(monkeypatch):
    """(2026-12-13, owner: every indicator feature live for everyone, with a kill switch)"""
    monkeypatch.delenv(pt.FLAG, raising=False)
    assert pt.enabled() is True
    monkeypatch.setenv(pt.FLAG, "1")
    assert pt.enabled() is True


def test_the_door_answers_with_the_served_program(monkeypatch):
    monkeypatch.setenv(pt.FLAG, "1")
    monkeypatch.setattr(pt, "available", lambda: True)
    pt.store(pt.script_hash(PINE), {**SERVED, "status": pt.STATUS_SERVED, "served_source": SERVED["servedSource"],
                                    "translation": "raw"})
    ans = pt.door_answer(PINE, revision=3, contract="c")
    assert ans["turn"] == "js" and ans["script"]["source"] == SERVED["servedSource"]
    assert ans["script"]["name"] == "Smoke"
    assert "HTF close" in ans["reply"]


def test_the_door_starts_a_translation_once_and_says_so(monkeypatch):
    monkeypatch.setenv(pt.FLAG, "1")
    monkeypatch.setattr(pt, "available", lambda: True)
    started = []
    monkeypatch.setattr(pt, "translate", lambda pine, **kw: started.append(pine))
    ans = pt.door_answer(PINE, revision=0, contract="c")
    assert ans["reply"] == pt.PENDING_REPLY and "script" not in ans
    for t in list(pt.threading.enumerate()):
        if t.name.startswith("pine-translate-"):
            t.join(5)
    assert started == [PINE]


def test_the_bundle_is_refused_when_its_wasm_is_not_the_pinned_one(tmp_path, monkeypatch):
    from api.services import door_verify_engine as dve
    bundle = tmp_path / "pine-translate-proof.mjs"
    bundle.write_text("x")
    (tmp_path / "pine-translate-proof.quickjs.wasm").write_bytes(b"wasm")
    dve.manifest_path(bundle).write_text(json.dumps({"wasmSha256": "0" * 64}))
    monkeypatch.setattr(dve, "pin_problem", lambda b, root: None)
    assert "wasm" in pt.pin_problem(bundle)
    import hashlib
    dve.manifest_path(bundle).write_text(json.dumps({"wasmSha256": hashlib.sha256(b"wasm").hexdigest()}))
    assert pt.pin_problem(bundle) is None


def test_reference_sets_are_three_charts_within_the_lane():
    sets = pt.reference_sets()
    assert [s["name"] for s in sets] == ["RDDT 1D", "SPY 1D", "SPY 60"]
    assert all(0 < len(s["bars"]) <= pt.JS_MAX_BARS for s in sets)
    assert sets[0]["tf"] == "D" and isinstance(sets[0]["bars"][0]["t"], str)
    assert sets[2]["tf"] != "D" and isinstance(sets[2]["bars"][0]["t"], int)


# ─── the door's hook: the engine refused the member's OWN paste (2026-12-13) ────────────────────────────────────────
#: a paste the door detects as Pine (the paste door's own sample, `tests/test_code_paste_door.py`)
PASTED = "//@version=5\nindicator(\"My Two EMAs\", overlay=true)\nfast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nplot(fast)\nplot(slow)\n"


def _served_state(monkeypatch, status="served"):
    asked = []
    state = ({"status": "served", "hash": "h", "outputs": SERVED["outputs"], "refused": SERVED["refused"],
              "served_source": "// served\nindicator({ name: 'Smoke' })"} if status == "served" else {"status": status})
    monkeypatch.setattr(pt, "record_for", lambda pine: asked.append(pine) or dict(state))
    return asked


def _refusal(pine=PASTED, rnd=1):
    return {"pine": pine, "errors": ["the engine does not run this script: x"], "round": rnd}


def test_THE_HOOK_a_refused_paste_is_answered_with_its_proven_translation(monkeypatch):
    from api.services import definition_conversation as dconv
    asked = _served_state(monkeypatch)
    r = dconv.pasted_translation("Add this to my chart: " + PASTED, _refusal(), revision=3, trace={})
    assert asked == [PASTED] and r["ok"] is True and r["turn"] == "js" and r["model"] is None
    assert r["script"]["source"].startswith("// served") and r["script"]["proven"]["outputs"] == SERVED["outputs"]


def test_THE_HOOK_while_it_is_translated_the_member_is_told(monkeypatch):
    from api.services import definition_conversation as dconv
    _served_state(monkeypatch, "pending")
    r = dconv.pasted_translation(PASTED, _refusal(), revision=3, trace={})
    assert r["reply"] == pt.PENDING_REPLY and "script" not in r


@pytest.mark.parametrize("words, refused", [
    ("make me an RSI", _refusal()),                                          # not a paste
    (PASTED, _refusal(PASTED.replace("21", "34"))),                             # a script this door rewrote, not the paste
    (PASTED, _refusal(rnd=2)),                                                 # a later round: the repair goes on as before
])
def test_CONTROL_the_hook_answers_only_the_first_refusal_of_the_paste_as_written(monkeypatch, words, refused):
    from api.services import definition_conversation as dconv
    asked = _served_state(monkeypatch)
    assert dconv.pasted_translation(words, refused, revision=3, trace={}) is None and asked == []


def test_CONTROL_a_translation_that_proved_nothing_leaves_the_door_as_it_was(monkeypatch):
    from api.services import definition_conversation as dconv
    _served_state(monkeypatch, "refused")
    assert dconv.pasted_translation(PASTED, _refusal(), revision=3, trace={}) is None


def test_THE_ROUTE_the_door_asks_the_hook_before_any_model_rewrite(monkeypatch):
    """Through the door's own routing (`_with_script_lane`, an empty bench): the refused paste never reaches the script
    turn's rewrite when its translation is served; with the hook answering None, the rewrite runs as before."""
    from tests.test_door_frontier_routing_gates import _bench, _answer
    from tests.test_p2_truth_server import empty_view
    _served_state(monkeypatch)
    got, order = _bench(monkeypatch, _answer("unsupported", None), script_refusal=_refusal(), view_=empty_view(0),
                        words=PASTED)
    assert got["turn"] == "js" and got["script"]["source"].startswith("// served") and order == []
    _served_state(monkeypatch, "refused")
    got, order = _bench(monkeypatch, _answer("unsupported", None), script_refusal=_refusal(), view_=empty_view(0),
                        words=PASTED)
    assert [o[0] for o in order] == ["pine"]
