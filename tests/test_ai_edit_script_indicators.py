"""⭐⭐ (2026-12-02) A FOLLOW-UP CHANGES THE WORKING SCRIPT: the server half of "a member can adjust ANY indicator by asking".

THE GAP (audit at 36ca97db57): after a script answer the next turn reached the writer as its own words only, so "change
it to 8%" after a zigzag script wrote a new indicator from those words; and a saved script indicator could not be changed
by asking at all. The browser now sends the WORKING SCRIPT (`script: {lane, source, name}`) and the door sends the turn
to that script's lane as an EDIT, with the recent turns. Held here:

  * a follow-up keeps the unchanged parts and changes the asked part (the writer is given the script and the edit task,
    and the reply says how much was kept); one that rewrote most of it is sent back once;
  * an edit that changed nothing is an ANSWER (never offered as a new script), and a vague follow-up lands there;
  * "undo that" is answered by the door with no call; nothing changes;
  * the hard bounds: a carried script over its lane's cap is refused by name with no call; where the script lane is
    not open, a follow-up about a script is refused by name, never answered by a formula from its words alone;
  * a formula on the bench wins (the carried script is not the artifact); a malformed carrier is ignored;
  * the JavaScript lane edits the same way, and both lanes' repairs keep the edit context.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    _B, FakeClient, call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
ACCEPTS = ["note.by", "offer", "script"]
ACCEPTS_JS = ["note.by", "offer", "script", "js"]

ZIGZAG = """//@version=5
indicator("ZigZag 5%", overlay=true)
dev = input.float(5.0, "Deviation %")
var float pivot = na
var int dir = 0
up = close > nz(pivot) * (1 + dev / 100)
dn = close < nz(pivot) * (1 - dev / 100)
if na(pivot) or (dir <= 0 and up) or (dir >= 0 and dn)
    pivot := close
plot(pivot, "ZigZag", color=color.orange)
"""
ZIGZAG_8 = ZIGZAG.replace('"ZigZag 5%"', '"ZigZag 8%"').replace("input.float(5.0", "input.float(8.0")
REWRITTEN = """//@version=5
indicator("Swing pivots", overlay=true)
len = input.int(8, "Length")
ph = ta.pivothigh(high, len, len)
pl = ta.pivotlow(low, len, len)
plotshape(ph, "High", shape.triangledown, location.abovebar)
plotshape(pl, "Low", shape.triangleup, location.belowbar)
"""
CARRIED = {"lane": "pine", "source": ZIGZAG, "name": "ZigZag 5%"}
SNIPPETS = [{"role": "member", "text": "draw a 5% zigzag"},
            {"role": "assistant", "text": "This draws a zigzag that turns on a 5% move from the last pivot."}]

RANGE_JS = """indicator({
  name: 'Range %',
  pane: 'pane',
  inputs: { len: { type: 'int', default: 14, label: 'Length' } },
  outputs: { r: {} },
  compute(bar, input) {
    return { r: (bar.high - bar.low) / bar.close * 100 }
  },
})
"""
RANGE_JS_20 = RANGE_JS.replace("default: 14", "default: 20")
CARRIED_JS = {"lane": "js", "source": RANGE_JS, "name": "Range %"}


def writes(pine, *, reply="Changed the deviation to 8%.", name="ZigZag 8%", disposition="script"):
    answer = {"disposition": disposition, "reply": reply}
    if disposition == "script":
        answer.update(name=name, pine=pine)
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def writes_js(source, *, reply="Changed the length to 20.", name="Range %"):
    answer = {"disposition": "script", "name": name, "source": source, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")


def ask(conv, words, *, admin=True, accepts=ACCEPTS, view_=None, **kw):
    return conv.converse(words, user_id="u1", view=view_ or empty_view(0), chart=CHART, admin=admin, accepts=accepts, **kw)


def first_request(client):
    return client.calls[0]["messages"][0]["content"]


# ═══ 1. a follow-up EDITS the working script ══════════════════════════════

def test_a_follow_up_keeps_the_unchanged_parts_and_changes_the_asked_part(conv, clean_env, model, lane):
    client = model([writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script=CARRIED, snippets=SNIPPETS)
    # one call, on the script lane: no formula turn was asked to build "change it to 8%" from those words alone
    assert len(client.calls) == 1 and client.calls[0]["tools"][0]["name"] == sc.TOOL_NAME
    sent = first_request(client)
    assert "<current_script>" in sent and "input.float(5.0" in sent and sc.EDIT_TASK in sent
    assert "<recent_turns>" in sent and "draw a 5% zigzag" in sent and "change it to 8%" in sent
    assert r["ok"] is True and r["turn"] == "script" and r["script"]["pine"] == ZIGZAG_8
    # UCT's own count of what was kept: 8 of the 10 lines (the title and the deviation changed)
    assert sc.KEPT_LINE.format(kept=8, total=10) in r["reply"] and r["reply"].startswith("Changed the deviation to 8%.")
    assert r["envelope"]["ops"] == []


def test_an_edit_that_rewrote_most_of_the_script_is_sent_back_once(conv, clean_env, model, lane):
    client = model([writes(REWRITTEN, reply="New pivots."), writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[script:edit]") and "of the 10 lines" in repair
    assert r["ok"] is True and r["script"]["pine"] == ZIGZAG_8


def test_a_rewrite_the_writer_insists_on_is_kept_and_says_how_little_was_kept(conv, clean_env, model, lane):
    client = model([writes(REWRITTEN, reply="Pivots."), writes(REWRITTEN, reply="It needs a rewrite: pivots.")])
    r = ask(conv, "make it mark swing pivots instead", script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["pine"] == REWRITTEN
    kept, total = sc.kept_lines(ZIGZAG, REWRITTEN)
    assert sc.KEPT_LINE.format(kept=kept, total=total) in r["reply"] and kept < total / 3


def test_an_edit_that_changed_nothing_is_an_answer_never_a_new_script(conv, clean_env, model, lane):
    client = model([writes(ZIGZAG, reply="What would you like changed: the deviation, the colour or the line?")])
    r = ask(conv, "make it better", script=CARRIED)
    assert len(client.calls) == 1
    assert r["ok"] is True and r["disposition"] == "answer" and "script" not in r and r.get("turn") != "script"
    assert r["reply"].startswith("What would you like changed") and sc.UNCHANGED_LINE in r["reply"]
    assert r["envelope"]["ops"] == [] and conv.check_envelope(r["envelope"], 0, empty_view(0))


def test_an_unchanged_edit_with_no_words_asks_what_to_change(conv, clean_env, model, lane):
    model([writes(ZIGZAG, reply="")])
    r = ask(conv, "hmm", script=CARRIED)
    assert r["disposition"] == "answer" and r["reply"] == f"{sc.UNCHANGED_LINE} {sc.UNCHANGED_ASK}"


# ═══ 2. "undo" is answered honestly, with no call ═════════════════════════

@pytest.mark.parametrize("words", ["undo", "undo that", "Undo the last change.", "go back to the previous version",
                                   "revert it please", "put it back"])
def test_undo_about_a_script_is_the_doors_own_answer_and_nothing_changes(conv, clean_env, model, lane, words):
    client = model([])                        # an unarmed call fails the test
    r = ask(conv, words, script=CARRIED)
    assert client.calls == [] and r["ok"] is True and r["disposition"] == "answer"
    assert r["reply"] == conv.UNDO_REPLY and "script" not in r and r["envelope"]["ops"] == [] and r["attempts"] == 0


def test_a_request_that_merely_starts_with_undo_is_an_edit(conv, clean_env, model, lane):
    client = model([writes(ZIGZAG_8)])
    r = ask(conv, "undo the 5% and use 8% instead", script=CARRIED)
    assert len(client.calls) == 1 and r["turn"] == "script"


# ═══ 3. the hard bounds, and what the carried script never overrides ══════

def test_a_carried_script_over_its_lanes_cap_is_refused_by_name_with_no_call(conv, clean_env, model, lane):
    from api.services import pine_authoring
    client = model([])
    big = {"lane": "pine", "source": ZIGZAG + "// x\n" * (pine_authoring.SCRIPT_MAX_CHARS // 5)}
    r = ask(conv, "change it to 8%", script=big)
    assert client.calls == [] and r["ok"] is False and r["gate"] == conv.CARRIED_TOO_LARGE_GATE
    assert f"{pine_authoring.SCRIPT_MAX_CHARS:,}" in r["reason"]


def test_where_the_script_lane_is_closed_a_follow_up_about_a_script_is_refused_not_rebuilt(conv, clean_env, model, monkeypatch):
    monkeypatch.delenv(sc.SCRIPT_ENABLED_ENV, raising=False)
    client = model([])
    r = ask(conv, "change it to 8%", script=CARRIED)
    assert client.calls == [] and r["ok"] is False and r["gate"] == conv.CARRIED_CLOSED_GATE


def test_a_formula_on_the_bench_wins_over_a_carried_script(conv, clean_env, model, lane):
    client = model([emits(env(3, [], disposition="answer", reply="It compares the close to its 50 day average."))])
    existing = view(3, [out("above", op(">", {"type": "series", "name": "close"},
                                         call("sma", {"type": "series", "name": "close"}, num(50))))])
    r = ask(conv, "what does it do?", view_=existing, script=CARRIED)
    assert len(client.calls) == 1 and client.calls[0]["tools"][0]["name"] == conv.TOOL_NAME
    assert "<current_script>" not in str(client.calls[0]["messages"]) and "script" not in r and r["disposition"] == "answer"


@pytest.mark.parametrize("junk", [None, "ZigZag", {"lane": "python", "source": "x"}, {"lane": "pine", "source": "  "},
                                  {"lane": "pine", "source": 7}])
def test_a_malformed_carrier_is_ignored(conv, junk):
    assert conv.carried_script(junk) == (None, None)


def test_a_carried_script_the_first_look_refuses_is_edited_and_told_its_problem(conv, clean_env, model, lane):
    old = ZIGZAG.replace("version=5", "version=4").replace("indicator(", "study(")
    client = model([writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script={"lane": "pine", "source": old})
    sent = first_request(client)
    assert "must not keep: the first line must be `//@version=5`" in sent and r["turn"] == "script"


def test_the_pine_repair_of_an_edit_keeps_the_edit_context(conv, clean_env, model, lane):
    client = model([writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script=CARRIED,
            script_refusal={"pine": ZIGZAG.replace("5.0", "8.0"), "errors": ["line 6: something"], "round": 1})
    sent = client.calls[0]["messages"]
    assert "<current_script>" in sent[0]["content"] and "[engine:refused]" in sent[-1]["content"][0]["content"]
    assert r["ok"] is True and r["script"]["round"] == 1


def test_recent_turns_reach_a_new_script_too(conv, clean_env, model, lane):
    client = model([writes(ZIGZAG, reply="A zigzag.", name="ZigZag 5%")])
    ask(conv, "draw a zigzag", snippets=SNIPPETS)
    sent = first_request(client)
    assert "<recent_turns>" in sent and "<current_script>" not in sent


# ═══ 4. the JavaScript lane edits the same way ════════════════════════════

def test_a_javascript_follow_up_edits_the_working_program(conv, clean_env, model, lane):
    client = model([writes_js(RANGE_JS_20)])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS, script=CARRIED_JS, snippets=SNIPPETS)
    assert len(client.calls) == 1 and client.calls[0]["tools"][0]["name"] == sjs.TOOL_NAME
    sent = first_request(client)
    assert "<current_script>" in sent and "default: 14" in sent and "<recent_turns>" in sent
    assert r["ok"] is True and r["turn"] == "js" and r["script"]["source"] == RANGE_JS_20
    assert sc.KEPT_LINE.format(kept=8, total=9) in r["reply"]


def test_an_unchanged_javascript_edit_is_an_answer(conv, clean_env, model, lane):
    model([writes_js(RANGE_JS, reply="Which part should change?")])
    r = ask(conv, "tweak it", accepts=ACCEPTS_JS, script=CARRIED_JS)
    assert r["disposition"] == "answer" and "script" not in r and sc.UNCHANGED_LINE in r["reply"]


def test_a_javascript_carrier_for_a_browser_that_does_not_run_one_is_refused_by_name(conv, clean_env, model, lane):
    client = model([])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS, script=CARRIED_JS)
    assert client.calls == [] and r["gate"] == conv.CARRIED_CLOSED_GATE


def test_the_sandbox_repair_of_an_edit_keeps_the_edit_context(conv, clean_env, model, lane):
    client = model([writes_js(RANGE_JS_20)])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS, script=CARRIED_JS,
            script_refusal={"lane": "js", "round": 1, "source": RANGE_JS_20.replace("bar.close", "bar.clse"),
                            "errors": ["TypeError: bar.clse is undefined"]})
    sent = client.calls[0]["messages"]
    assert "<current_script>" in sent[0]["content"] and "[sandbox:refused]" in sent[-1]["content"][0]["content"]
    assert r["ok"] is True and r["script"]["round"] == 1


# ═══ 5. the route carries it ══════════════════════════════════════════════

def test_the_route_hands_the_working_script_to_the_door(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as router_mod
    from api.services import definition_conversation
    seen = {}

    def fake(message, **kw):
        seen.update(kw)
        return {"ok": False, "gate": "x", "reason": "x"}
    monkeypatch.setattr(definition_conversation, "converse", fake)
    monkeypatch.setattr(router_mod, "_charge_propose", lambda uid: None)
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[router_mod.require_paid] = lambda: {"id": "u1", "role": "admin", "plan": "premium"}
    app.dependency_overrides[router_mod.require_admin_dark_rollout] = lambda: {"id": "u1", "role": "admin"}
    r = TestClient(app).post("/api/user-definitions/converse",
                             json={"message": "change it to 8%", "view": empty_view(0), "script": CARRIED})
    assert r.status_code == 200 and seen.get("script") == CARRIED


# ═══ 6. the dev-set cases (2026-12-02, paraphrased): each follow-up edits the SAME script ═══

ANCHORED_JS = """indicator({
  name: 'Session VWAP',
  pane: 'price',
  inputs: {},
  outputs: { vwap: { type: 'line', label: 'VWAP', color: '#2962ff' } },
  compute(bar) {
    if (bar.session.isNew) { bar.state.pv = 0; bar.state.v = 0 }
    bar.state.pv = (bar.state.pv || 0) + bar.close * bar.volume
    bar.state.v = (bar.state.v || 0) + bar.volume
    return { vwap: bar.state.v ? bar.state.pv / bar.state.v : null }
  },
})
"""
ANCHORED_JS_BAND = ANCHORED_JS.replace(
    "outputs: { vwap: { type: 'line', label: 'VWAP', color: '#2962ff' } },",
    "outputs: { vwap: { type: 'line', label: 'VWAP', color: '#2962ff' }, up: { type: 'line', label: 'Upper' } },").replace(
    "return { vwap: bar.state.v ? bar.state.pv / bar.state.v : null }",
    "const w = bar.state.v ? bar.state.pv / bar.state.v : null\n    return { vwap: w, up: w === null ? null : w * 1.01 }")


def test_after_a_pine_zigzag_a_percent_follow_up_edits_that_script_even_where_javascript_is_accepted(
        conv, clean_env, model, lane):
    # (dev case: the follow-up built a JavaScript percent-change marker from its own words instead)
    client = model([writes(ZIGZAG_8)])
    r = ask(conv, "make it 8 percent", accepts=ACCEPTS_JS, script=CARRIED, snippets=SNIPPETS)
    assert [c["tools"][0]["name"] for c in client.calls] == [sc.TOOL_NAME]          # the Pine lane, never the JS one
    assert "<current_script>" in first_request(client) and "ZigZag" in first_request(client)
    assert r["ok"] is True and r["turn"] == "script" and r["script"]["pine"] == ZIGZAG_8


def test_after_a_javascript_answer_a_band_follow_up_edits_that_program_not_a_new_formula(conv, clean_env, model, lane):
    # (dev case: the follow-up about a band around the VWAP came back as a different, formula-built band)
    client = model([writes_js(ANCHORED_JS_BAND, reply="Added an upper band 1% over the VWAP.", name="Session VWAP")])
    r = ask(conv, "add a band around the vwap", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": ANCHORED_JS, "name": "Session VWAP"})
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME]
    sent = first_request(client)
    assert "<current_script>" in sent and "bar.state.pv" in sent
    assert r["ok"] is True and r["turn"] == "js" and r["script"]["source"] == ANCHORED_JS_BAND
    assert "Kept " in r["reply"]


# ═══ 7. honest words: a pasted strategy, and a program in its own pane ═══

STRATEGY = ("//@version=5\nstrategy(\"Cross\", overlay=true)\nfast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\n"
            "if ta.crossover(fast, slow)\n    strategy.entry(\"L\", strategy.long)\nif ta.crossunder(fast, slow)\n"
            "    strategy.close(\"L\")\nplot(fast)\n")


def test_a_pasted_strategy_says_it_is_one_and_that_its_orders_are_checked_as_a_backtest():
    r = sc.pasted_pine_turn("Here is my strategy:\n" + STRATEGY, revision=0, contract="c")
    assert r is not None and r["script"]["pine"] == STRATEGY
    assert r["reply"].endswith(sc.PASTED_STRATEGY_NOTE) and r["envelope"]["reply"] == r["reply"]
    # CONTROL: a pasted indicator keeps the paste line alone
    plain = sc.pasted_pine_turn(ZIGZAG, revision=0, contract="c")
    assert plain is not None and sc.PASTED_STRATEGY_NOTE not in plain["reply"]


def test_a_program_in_its_own_pane_never_says_its_drawings_are_over_the_candles(conv, clean_env, model, lane):
    own = RANGE_JS.replace("pane: 'pane'", "pane: 'own'")
    own_20 = own.replace("default: 14", "default: 20")
    client = model([writes_js(own_20, reply="Uses 20 bars, with its levels on the price pane.", name="Range %")])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS, script={"lane": "js", "source": own, "name": "Range %"})
    assert len(client.calls) == 1 and r["ok"] is True and r["turn"] == "js"
    assert sjs.PANE_OWN_NOTE in r["reply"]
    # CONTROLS: a price-pane program, or a reply that places nothing on the candles, is left as it was
    assert sjs.with_pane_note("Levels on the price pane.", RANGE_JS.replace("pane: 'pane'", "pane: 'price'")) \
        == "Levels on the price pane."
    assert sjs.with_pane_note("Draws the range in its own pane.", own) == "Draws the range in its own pane."
    assert "One pane per indicator" in sjs.contract()
