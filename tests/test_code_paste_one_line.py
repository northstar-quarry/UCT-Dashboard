"""ONE-LINE CODE IS CODE, AND A JAVASCRIPT PASTE MAY BE AS LONG AS THE JAVASCRIPT ENGINE RUNS (2026-12-22).

Two gaps in the code-paste door (`api/services/code_paste.py`, the browser's `authoring/codePaste.js`):

  1. A minified indicator is ONE LINE, and the five-line rule read it as chat (then it met the 2,000-character chat
     limit). A WHOLE JavaScript indicator is now code on any number of lines: its registration, a `compute`, and
     `MIN_CODE_STATEMENTS` statements. A sentence that quotes the registration stays chat.
  2. The paste limit was the Pine script limit (24,000) for every kind, while the JavaScript engine runs 60,000. A
     JavaScript paste the door OPENS AS WRITTEN (no model call) may now be as long as the engine runs; Pine, and any paste
     a writer is handed, keep the script limit. ⛔ A paste between the two limits never reaches a model call.

Held here, with no paid call: the two detectors answer alike (the browser's is run by node on the shared cases and on
every case folded onto one line); the detector is linear in the message; every copy of the JavaScript engine's limit is
equal; and each limit, by its own boundary.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from api.services import code_paste, door_spec, paste_open, pine_authoring, script_definitions
from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_one_js_lane import lanes, route  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, empty_view, model, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_paste_open import no_model  # noqa: F401 -- fixture by name
from tests.test_script_conversation import CHART, ask, lane  # noqa: F401 -- fixtures by name

ROOT = Path(__file__).resolve().parents[1]
CHART_SRC = ROOT / "app" / "src" / "components" / "chart"
CASES = json.loads((ROOT / "tests" / "fixtures" / "authoring" / "code_paste_cases.json").read_text(encoding="utf-8"))["cases"]
JS_WINDOW = ["note.by", "offer", "script", "js"]
WRITER_CAP = 24_000
JS_CAP = 60_000


def one_line(text: str) -> str:
    return " ".join(part.strip() for part in text.splitlines() if part.strip())


def uct_program(chars: int, *, minified: bool = False) -> str:
    """A UCT JavaScript program of exactly ``chars`` characters (written for this test)."""
    if minified:
        head = "indicator({name:'Long Sum',pane:'own',inputs:{},outputs:{s:{type:'line'}},compute(bar){let s=0;"
        pad, tail = "s+=bar.close-bar.open;", "return{s:s}}})"
        fill = "/*{}*/"
    else:
        head = ("indicator({\n  name: 'Long Sum',\n  pane: 'own',\n  inputs: {},\n  outputs: { s: { type: 'line' } },\n"
                "  compute(bar) {\n    let s = 0\n")
        pad, tail = "    s += bar.close - bar.open\n", "    return { s }\n  },\n})"
        fill = "    // {}\n"
    body = pad * max(0, (chars - len(head) - len(tail) - len(fill)) // len(pad))
    short = chars - len(head) - len(body) - len(tail) - len(fill.format(""))
    assert short >= 0, chars
    text = head + body + fill.format("x" * short) + tail
    assert len(text) == chars and text == text.strip()
    return text


def deepvue_program(chars: int, *, minified: bool = False) -> str:
    """A program in the other JavaScript indicator format, of exactly ``chars`` characters (written for this test)."""
    if minified:
        head = "globalThis.indicator={name:'Long Sum',panel:'pane',params:{},outputs:{s:{type:'line'}},compute(bar){let s=0;"
        pad, tail, fill = "s+=bar.close-bar.open;", "return{s:s}}};", "/*{}*/"
    else:
        head = ("globalThis.indicator = {\n  name: 'Long Sum',\n  panel: 'pane',\n  params: {},\n"
                "  outputs: { s: { type: 'line' } },\n  compute(bar) {\n    let s = 0;\n")
        pad, tail, fill = "    s += bar.close - bar.open;\n", "    return { s };\n  },\n};", "    // {}\n"
    body = pad * max(0, (chars - len(head) - len(tail) - len(fill)) // len(pad))
    short = chars - len(head) - len(body) - len(tail) - len(fill.format(""))
    assert short >= 0, chars
    text = head + body + fill.format("x" * short) + tail
    assert len(text) == chars and text == text.strip()
    return text


def pine_script(chars: int) -> str:
    head = "//@version=5\nindicator(\"Long\", overlay=true)\n"
    line, tail = "a = close - open\n", "plot(close)"
    body = line * ((chars - len(head) - len(tail) - 4) // len(line))
    short = chars - len(head) - len(body) - len(tail) - len("// \n")
    text = head + body + "// " + "x" * short + "\n" + tail
    assert len(text) == chars
    return text


# ═══ 1. detection ══════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['kind']}:{c['text'][:24]}")
def test_the_server_reads_every_shared_case(case):
    assert code_paste.kind_of(case["text"]) == case["kind"], case.get("why")


def test_CONTROL_the_cases_hold_one_line_code_of_both_kinds_and_the_sentences_that_quote_it():
    single = [c for c in CASES if "\n" not in c["text"]]
    assert {c["kind"] for c in single} >= {code_paste.DEEPVUE, code_paste.UCT_JS, None}
    quoting = [c for c in single if c["kind"] is None and "globalThis.indicator" in c["text"]]
    assert len(quoting) >= 3
    # one of them is held as chat by the statement count ALONE: it has the registration and a compute
    assert any(code_paste._COMPUTE_PART.search(c["text"]) and code_paste._statements(c["text"]) < code_paste.MIN_CODE_STATEMENTS
               for c in quoting)
    # ...one by the compute ALONE (statements enough, registration there)...
    assert any(not code_paste._COMPUTE_PART.search(c["text"]) and code_paste._statements(c["text"]) >= code_paste.MIN_CODE_STATEMENTS
               for c in quoting)
    # ...and one-line code with a compute and statements but NO registration is chat
    assert any(c["kind"] is None and "globalThis" not in c["text"] and code_paste._COMPUTE_PART.search(c["text"])
               and code_paste._statements(c["text"]) >= code_paste.MIN_CODE_STATEMENTS for c in single)


def test_the_example_that_was_read_as_chat_is_code():
    assert code_paste.kind_of('globalThis.indicator = {"name":"X"}; function compute(bar){ return {v: bar.close}; }') \
        == code_paste.DEEPVUE


def test_a_whole_program_is_code_on_one_line_at_any_length():
    for chars in (200, 2_001, 17_000, JS_CAP):
        assert code_paste.kind_of(uct_program(chars, minified=True)) == code_paste.UCT_JS
        assert code_paste.kind_of(deepvue_program(chars, minified=True)) == code_paste.DEEPVUE


def test_the_weaker_marks_keep_the_five_line_rule():
    weak = "const v = bar.ta.sma('close', 20); const w = bar.ta.ema('close', 9); if (v > w) { plot(v); } else { plot(w); }"
    assert code_paste._statements(weak) >= code_paste.MIN_CODE_STATEMENTS and code_paste.kind_of(weak) is None
    pine = one_line("//@version=5\nindicator(\"x\")\na = close\nb = open\nplot(a)\nplot(b)")
    assert code_paste.kind_of(pine) is None


def test_a_one_line_paste_with_the_members_words_is_a_paste_with_an_instruction():
    text = "Make the line red: " + deepvue_program(400, minified=True)
    assert code_paste.kind_of(text) == code_paste.DEEPVUE
    assert code_paste.instruction_of(text) == "Make the line red:" and code_paste.instructed(text)
    assert not code_paste.instructed(deepvue_program(400, minified=True))


def _browser_answers(texts):
    script = (
        "import { codeKindOf } from './app/src/components/chart/builder/authoring/codePaste.js'\n"
        "import { readFileSync } from 'node:fs'\n"
        "const texts = JSON.parse(readFileSync(0, 'utf8'))\n"
        "const out = texts.map((t) => { const a = performance.now(); const k = codeKindOf(t); return [k, performance.now() - a] })\n"
        "process.stdout.write(JSON.stringify(out))\n")
    done = subprocess.run([shutil.which("node"), "--input-type=module", "-e", script], input=json.dumps(texts),
                          capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT), timeout=120)
    assert done.returncode == 0, done.stderr[-2000:]
    return json.loads(done.stdout)


def _parity_texts():
    texts = [c["text"] for c in CASES]
    texts += [one_line(t) for t in texts]                                   # every case folded onto one line
    texts += [t.replace("\n", "\n\n") for t in texts if "\n" in t]            # ...and with blank lines between
    texts += [t.replace("\n", "\r\n") for t in texts if "\n" in t]
    texts += [uct_program(JS_CAP, minified=True), uct_program(30_000), deepvue_program(30_000),
              deepvue_program(17_000, minified=True), pine_script(9_000)]
    return texts


@pytest.mark.skipif(shutil.which("node") is None, reason="node not on PATH")
def test_the_two_detectors_answer_alike_on_every_shared_case_and_on_each_folded_onto_one_line():
    texts = _parity_texts()
    browser = [k for k, _ms in _browser_answers(texts)]
    server = [code_paste.kind_of(t) for t in texts]
    differ = [(t[:60], s, b) for t, s, b in zip(texts, server, browser) if s != b]
    assert differ == []
    assert browser[:len(CASES)] == [c["kind"] for c in CASES]
    assert {None, "pine", "deepvue", "uct-js", "foreign"} == set(server)                # CONTROL: every answer is exercised


# ═══ 2. the detector is linear in the message ═════════════════════════════════════════════════════════════════════

def _hard_inputs():
    return {
        "one-line program": uct_program(JS_CAP, minified=True),
        "one-line program, other format": deepvue_program(JS_CAP, minified=True),
        "one-line chat": ("plot a moving average; " * 3000)[:JS_CAP],
        "blanks after compute:": "indicator({a:1};};};}; compute:" + " " * JS_CAP + "x",
        "five lines then blanks after compute:": "indicator({\na=1;\nb=2;\nc=3;\nd=4;\n compute:" + " " * JS_CAP + "x",
        "five lines then blank lines": "a=1;\nb=2;\nc=3;\nd=4;\ne=5;" + "\n" * JS_CAP + "x=1;",
        "statements then blank lines": ";};};};} compute(" + "\n" * JS_CAP + "x",
        "a script then tabs": "//@version=5\nindicator('x')\na=1\nb=2\nc=3\n" + "\t" * JS_CAP + "x",
    }


def _best_ms(fn, text, runs=5):
    best = None
    for _ in range(runs):
        started = time.perf_counter()
        fn(text)
        took = (time.perf_counter() - started) * 1000
        best = took if best is None else min(best, took)
    return best


def test_a_60000_character_one_line_message_is_read_in_under_50_ms():
    for name in ("one-line program", "one-line program, other format", "one-line chat"):
        text = _hard_inputs()[name]
        assert len(text) == JS_CAP and "\n" not in text
        assert _best_ms(code_paste.kind_of, text) < 50, name


@pytest.mark.parametrize("name", list(_hard_inputs()))
def test_no_shape_of_message_costs_more_than_its_length(name):
    """Each of these took 5 to 29 SECONDS under a `^\\s*` line start or two `\\s*` side by side (measured 2026-12-22)."""
    text = _hard_inputs()[name]
    assert _best_ms(code_paste.kind_of, text, runs=3) < 500
    assert _best_ms(code_paste.instructed, text, runs=3) < 500
    assert _best_ms(code_paste.pine_of, text, runs=3) < 500 and _best_ms(code_paste.js_of, text, runs=3) < 500


@pytest.mark.skipif(shutil.which("node") is None, reason="node not on PATH")
def test_the_browsers_detector_is_as_quick():
    hard = _hard_inputs()
    took = _browser_answers(list(hard.values()) * 2)[len(hard):]             # the second pass, compiled
    slow = [(name, round(ms, 1)) for name, (_k, ms) in zip(hard, took) if ms >= 50]
    assert slow == []


#: the patterns as they were before 2026-12-22, to hold the linear ones to the same answers
_OLD = {
    "_PINE_MARK": r"(?m)^\s*//\s*@version\s*=\s*\d|^\s*(?:indicator|study|strategy)\s*\(",
    "_UCT_JS_MARK": r"(?m)^\s*indicator\s*\(\s*\{",
    "_UCT_JS_COMPUTE": r"\bcompute\s*(?:\(\s*bar\s*\)\s*\{|:\s*(?:function\s*)?\(?\s*bar\s*\)?\s*(?:=>|\{))",
}
_COMPUTE_FORMS = ["compute(bar) {", "compute (bar){", "compute: (bar) => {", "compute:(bar)=>(", "compute: bar => 1",
                  "compute: function (bar) {", "compute: function(bar){", "compute:function bar {", "compute: bar {",
                  "compute : ( bar ) {", "compute: (bar {", "compute: bar) =>", "compute(bar)", "compute: (baz) =>",
                  "compute: function (b) {", "recompute(bar) {", "compute:\n  (bar)\n  =>", "compute: function\n(\nbar\n)\n{"]


@pytest.mark.parametrize("name", list(_OLD))
def test_the_linear_patterns_match_exactly_what_the_old_ones_did(name):
    old, new = re.compile(_OLD[name]), getattr(code_paste, name)
    texts = [t for t in _parity_texts() if len(t) < 5_000] + _COMPUTE_FORMS
    texts += ["\n\n  indicator({", " \t indicator (  {", "x indicator({", "\n \n//@version=5", "x //@version=5",
              "\r\n\tstrategy(", "a\n\n\n   study (", "\n\n\n", "", "  // @version = 4", "\n\x0b\x0c indicator({"]
    assert [bool(old.search(t)) for t in texts] == [bool(new.search(t)) for t in texts]
    assert any(old.search(t) for t in texts) and not all(old.search(t) for t in texts)      # CONTROL
    # where a paste starts is unchanged too (what `pine_of`, `js_of` and `instruction_of` cut at, blanks aside)
    for t in texts:
        a, b = old.search(t), new.search(t)
        if a:
            assert t[a.start():].strip() == t[b.start():].strip() and t[:a.start()].strip() == t[:b.start()].strip()


# ═══ 3. the limits: each derived from its own constant, every copy equal ════════════════════════════════════════════

def _js_number(path: Path, pattern: str) -> int:
    m = re.search(pattern, path.read_text(encoding="utf-8"))
    assert m, f"{path.name}: {pattern} is no longer a plain number there; this rail must be re-pointed"
    return int(m.group(1).replace("_", ""))


def test_every_copy_of_the_javascript_engines_limit_is_the_same_number():
    limits = CHART_SRC / "engine" / "jsLane" / "scriptLimits.js"
    assert script_definitions.MAX_SOURCE_CHARS == sjs.MAX_SOURCE_CHARS == JS_CAP
    assert _js_number(limits, r"(?m)^export const SCRIPT_MAX_SOURCE_CHARS\s*=\s*(\d[\d_]*)\s*$") == JS_CAP
    assert _js_number(CHART_SRC / "engine" / "defSchema.js", r"compute\.source\.length > (\d[\d_]*)\)") == JS_CAP
    # the sandbox and the composer hold no number of their own: they read that one constant
    run = (CHART_SRC / "engine" / "jsLane" / "jsRun.js").read_text(encoding="utf-8")
    assert re.search(r"(?m)^export const MAX_SOURCE_CHARS = SCRIPT_MAX_SOURCE_CHARS\s*$", run)
    paste = (CHART_SRC / "builder" / "authoring" / "codePaste.js").read_text(encoding="utf-8")
    assert re.search(r"(?m)^export const JS_PASTE_MAX_CHARS = Math\.max\(SCRIPT_MAX_SOURCE_CHARS, IMPORT_MAX_CHARS\)\s*$", paste)
    assert "60000" not in paste and "60_000" not in paste


def test_each_cap_is_derived_and_moves_with_its_own_constant(monkeypatch):
    assert code_paste.import_max_chars() == pine_authoring.SCRIPT_MAX_CHARS == WRITER_CAP
    assert code_paste.js_max_chars() == script_definitions.MAX_SOURCE_CHARS == JS_CAP
    assert [code_paste.paste_max_chars(k) for k in (code_paste.PINE, code_paste.DEEPVUE, code_paste.UCT_JS, None)] \
        == [WRITER_CAP, JS_CAP, JS_CAP, WRITER_CAP]
    monkeypatch.setattr(script_definitions, "MAX_SOURCE_CHARS", 41_000)
    assert code_paste.js_max_chars() == 41_000 and code_paste.import_max_chars() == WRITER_CAP
    monkeypatch.setattr(pine_authoring, "SCRIPT_MAX_CHARS", 9_000)
    assert code_paste.import_max_chars() == 9_000 and code_paste.paste_max_chars(code_paste.PINE) == 9_000
    monkeypatch.setattr(script_definitions, "MAX_SOURCE_CHARS", 100)             # never under the writer's cap
    assert code_paste.js_max_chars() == 9_000


def test_a_saved_javascript_indicator_of_the_engines_limit_fits_the_store():
    """a paste opened as written is then saved like any JavaScript indicator: its row has room for the longest one"""
    worst = json.dumps({"compute": {"kind": "script", "source": "\n" * script_definitions.MAX_SOURCE_CHARS}})
    assert len(worst.encode("utf-8")) < script_definitions.MAX_DEFINITION_BYTES


# ═══ 4. the limits, each by its own boundary ══════════════════════════════════════════════════════════════════════

@pytest.fixture
def runs(monkeypatch):
    """the lane's own run of a pasted program is not under test here (it needs the server's JavaScript engine)"""
    monkeypatch.setattr(sjs, "program_check", lambda source: (None, None))


@pytest.mark.parametrize("chars", [WRITER_CAP, WRITER_CAP + 1, 32_410, 42_632, JS_CAP - 1, JS_CAP])
@pytest.mark.parametrize("minified", [False, True])
def test_a_javascript_paste_up_to_the_engines_limit_opens_as_written_with_no_model_call(
        conv, clean_env, model, lane, runs, no_model, chars, minified):
    client = model([])
    paste = uct_program(chars, minified=minified)
    r = ask(conv, paste, accepts=JS_WINDOW)
    assert client.calls == [] and no_model == []
    assert r["ok"] is True and r["turn"] == "js" and r["attempts"] == 0 and r["cost_usd"] == 0.0 and r["model"] is None
    assert r["script"]["source"].strip() == paste and r["reply"] == code_paste.JS_PASTE_REPLY


def test_a_javascript_paste_over_the_engines_limit_is_refused_in_plain_words(conv, clean_env, model, lane, runs, no_model):
    client = model([])
    r = ask(conv, uct_program(JS_CAP + 1), accepts=JS_WINDOW)
    assert r["ok"] is False and r["gate"] == "converse:too-large" and client.calls == [] and no_model == []
    assert "your pasted code is 60,001 characters; the limit for pasted code is 60,000" in r["reason"]


def test_a_pine_paste_keeps_the_script_limit(conv, clean_env, model, lane, no_model):
    client = model([])
    held = ask(conv, pine_script(WRITER_CAP - 1), accepts=JS_WINDOW)   # (`pine_of` closes it with a newline)
    assert held["ok"] is True and held["turn"] == "script" and held["reply"].startswith(code_paste.PINE_PASTE_REPLY)
    r = ask(conv, pine_script(WRITER_CAP + 1), accepts=JS_WINDOW)
    assert r["ok"] is False and r["gate"] == "converse:too-large" and client.calls == [] and no_model == []
    assert "your pasted code is 24,001 characters; the limit for pasted code is 24,000" in r["reason"]
    assert paste_open.open_paste(pine_script(WRITER_CAP + 1), view={}, accepts=JS_WINDOW) is None


def test_the_no_call_route_opens_a_long_javascript_paste_and_no_longer_one(runs, no_model):
    opened = paste_open.open_paste(uct_program(JS_CAP - 1), view={"revision": 3}, accepts=JS_WINDOW)
    assert opened["ok"] is True and opened["turn"] == "js" and opened["envelope"]["baseRevision"] == 3
    assert paste_open.open_paste(uct_program(JS_CAP + 1), view={}, accepts=JS_WINDOW) is None
    assert no_model == []


# ═══ 5. ⛔ a paste between the two limits never reaches a model call ═══════════════════════════════════════════════

def _first_look_refuses(monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: ("the program does not compile: x", None))


LEAD = "Make the line thicker please:\n"


#: every way a JavaScript paste goes on to a WRITER under the script limit: (name, the message, what else the turn has)
def _writer_bound(chars):
    js, dv = uct_program(chars), deepvue_program(chars)
    return [
        ("a UCT program with an instruction", LEAD + uct_program(chars - len(LEAD)), {}),
        ("the other format with an instruction", LEAD + deepvue_program(chars - len(LEAD)), {}),
        ("a bare UCT program the first look refuses", js, {"refuse": True}),
        ("a bare program in the other format that the layer cannot run", dv, {"refuse": True}),
        ("a bare UCT program in a window that runs no JavaScript", js, {"accepts": ("script",)}),
        ("a bare program while a refused script waits for a repair", js,
         {"refuse": True, "script_refusal": {"lane": "js", "round": 1, "source": "indicator({})", "errors": ["x"]}}),
        ("a bare program while a working script is carried", js,
         {"refuse": True, "carried": {"lane": "js", "source": "indicator({ compute(bar) { return {} } })", "name": "Mine"}}),
    ]


@pytest.mark.parametrize("chars", [WRITER_CAP + 1, 40_000, JS_CAP])
@pytest.mark.parametrize("which", range(7))
def test_a_paste_between_the_limits_that_would_need_a_writer_is_refused_and_no_lane_is_called(
        lanes, monkeypatch, no_model, chars, which):
    name, message, has = _writer_bound(chars)[which]
    assert len(message) == chars, name
    if has.get("refuse"):
        _first_look_refuses(monkeypatch)
    trace = {}
    r = dc._with_script_lane(lambda: lanes.append("formula") or {"ok": True}, message, user_id="u1", view=empty_view(0),
                             authoring=None, snippets=None, chart=CHART, cap_usd=1.0, calls=[], trace=trace, admin=True,
                             accepts=list(has.get("accepts", ("script", "js"))),
                             script_refusal=has.get("script_refusal"), cancelled=None, carried=has.get("carried"))
    assert lanes == [] and no_model == [], name
    assert r == {"ok": False, "gate": "converse:too-large", "reason": code_paste.too_long_to_rewrite(len(message))}
    assert trace["long_paste"] == len(message)


@pytest.mark.parametrize("which", range(7))
def test_CONTROL_the_same_pastes_under_the_script_limit_do_reach_a_writer(lanes, monkeypatch, which):
    """so the test above is refusing writer-bound pastes, not pastes no lane would have taken anyway"""
    name, message, has = _writer_bound(3_000)[which]
    assert len(message) <= WRITER_CAP
    if has.get("refuse"):
        _first_look_refuses(monkeypatch)
        monkeypatch.setattr(sjs, "pasted_deepvue_turn", lambda *a, **k: None)
    r = dc._with_script_lane(lambda: lanes.append("formula") or {"ok": True}, message, user_id="u1", view=empty_view(0),
                             authoring=None, snippets=None, chart=CHART, cap_usd=1.0, calls=[], trace={}, admin=True,
                             accepts=list(has.get("accepts", ("script", "js"))),
                             script_refusal=has.get("script_refusal"), cancelled=None, carried=has.get("carried"))
    assert lanes and set(lanes) <= {"js", "pine"}, (name, lanes, r)


def test_the_refusal_says_both_limits_in_plain_words():
    said = code_paste.too_long_to_rewrite(30_500)
    assert said == ("Your pasted code is 30,500 characters. That is too long to rewrite or change: the limit for that is "
                    "24,000. Pasted on its own, with no other words, code that runs as it is opens exactly as written up to "
                    "60,000 characters.")
    assert "deepvue" not in said.lower()


@pytest.mark.parametrize("chars", [WRITER_CAP + 1, 40_000, JS_CAP])
def test_the_whole_door_makes_no_model_call_for_a_paste_between_the_limits(conv, clean_env, model, lane, no_model,
                                                                         monkeypatch, chars):
    """the whole of `converse`, with every model client and network send made to raise: an instruction, a formula on
    the bench, a carried script, a refused script, a picture's worth of nothing; and no spec call is started"""
    client = model([])
    started = []
    real_start = door_spec.start_for_turn
    monkeypatch.setattr(door_spec, "start_for_turn", lambda *a, **k: started.append(1) or real_start(*a, **k))
    _first_look_refuses(monkeypatch)
    bench = view(2, [{"key": "a", "expr": "sma(close, 20)"}])
    js, told = uct_program(chars), LEAD + uct_program(chars - len(LEAD))
    for message, kw in [
        (told, {}),
        (js, {}),
        (js, {"view_": bench, "chat_limit": True}),               # a formula on the bench: the formula turn's answer
        (told, {"view_": bench, "chat_limit": True}),
        (js, {"script": {"lane": "js", "source": "indicator({ compute(bar) { return {} } })", "name": "Mine"}}),
        (js, {"script_refusal": {"lane": "js", "round": 1, "source": "indicator({})", "errors": ["x"]}}),
        (js, {"authoring": {"openQuestions": [{"id": "q1", "text": "Which average?"}]}}),
        (js, {"as_new": True}),
    ]:
        assert len(message.strip()) == chars
        chat_limit = kw.pop("chat_limit", False)
        r = ask(conv, message, accepts=JS_WINDOW, **kw)
        assert client.calls == [] and no_model == [], kw
        assert r["ok"] is False and r["gate"] == "converse:too-large" and r.get("cost_usd", 0) in (0, 0.0), (kw, r.get("gate"))
        assert ("the limit is 2,000" in r["reason"]) is chat_limit
        assert (code_paste.too_long_to_rewrite(chars) in r["reason"]) is not chat_limit
    assert started == []
    ask(conv, "plot the 20 day average", accepts=JS_WINDOW)                  # CONTROL: an ordinary turn starts one
    assert started == [1]


def test_with_the_script_lane_closed_a_long_paste_keeps_the_chat_limit_and_makes_no_call(conv, clean_env, model, no_model):
    client = model([])
    r = ask(conv, uct_program(30_000), accepts=JS_WINDOW)                    # no `lane` fixture: the lane is closed
    assert r["ok"] is False and r["gate"] == "converse:too-large" and client.calls == [] and no_model == []
    assert "30,000 characters; the limit is 2,000" in r["reason"]


def test_every_model_call_of_the_script_lanes_stands_below_the_guard():
    """the guard is one line, and every writer call in `_with_script_lane` is below it in the source"""
    src = (ROOT / "api" / "services" / "definition_conversation.py").read_text(encoding="utf-8")
    body = src[src.index("\ndef _with_script_lane("):src.index("\ndef unheld_market_turn(")]
    guard = body.index("    if code_paste.over_writer_cap(words):\n")
    assert "return formula_turn() if on_bench else _long_paste_turn(" in body[guard:guard + 900]
    for call in ("sc.script_turn(", "sjs.js_turn(", "second_indicator_script(", "js_rewrite_of_bench(",
                 "bench_in_named_pine(", "with_second_indicator("):
        sites = [m.start() for m in re.finditer(re.escape(call), body)]
        assert sites, call
        # (before the guard the only such call is the closed lane's formula answer, which keeps the chat limit)
        early = [s for s in sites if s < guard]
        assert all("sc.lane_open(accepts, admin)" in body[max(0, s - 400):s] for s in early), call
