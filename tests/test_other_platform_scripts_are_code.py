"""(2026-12-22, challenge set X: X078 / X079 / X080) A SCRIPT WRITTEN FOR ANOTHER CHARTING PLATFORM IS CODE.

A member pasted a thinkorswim study, a TradeStation system and an AmiBroker exploration. The detector
(`code_paste.kind_of`) knew Pine and JavaScript only, so each was read as a plain-language ask: its semicolons and commas
were counted as the parts of the ask (the "build AT MOST 7" rule, "Not added yet:" lists of code tokens), the part
checklist read code tokens as the member's words, and the writer was never told it was porting a script.

Held here, with no paid call:
  * each of six languages is read by two or more independent signatures (own fixtures, two or more per language, in the
    cases the browser's mirror also reads), and named;
  * chat that names the platforms, one quoted line of such code, and code in another language stay chat;
  * every Pine, Deepvue and UCT JavaScript case is read exactly as before;
  * the writer is told to PORT it: the platform named, that language's meanings and no other's, the script as DATA, the
    member's own words as their request, and none of the big-ask or part notes;
  * the door sends it to the JavaScript lane and says which platform it came from;
  * its size limit is the limit of every paste a writer rewrites;
  * `DOOR_FOREIGN_PASTE=off` reads such a paste as chat again.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from api.services import ask_parts, code_paste, door_spec
from api.services import definition_conversation as dc
from api.services import door_finding_words
from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import empty_view

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "tests" / "fixtures" / "authoring" / "code_paste_cases.json").read_text(encoding="utf-8"))["cases"]
FOREIGN = [c for c in CASES if c["kind"] == code_paste.FOREIGN]
OTHERS = [c for c in CASES if c["kind"] != code_paste.FOREIGN]
LANGUAGES = {"thinkscript": "thinkorswim", "easylanguage": "TradeStation", "afl": "AmiBroker", "mql": "MetaTrader",
             "ninjascript": "NinjaTrader", "probuilder": "ProRealTime"}
CHART = {"sym": "AAPL", "tf": "D"}

#: a study with enough separators to be a "big ask" when it is read as words (the defect)
THINK = ("declare lower;\ninput fast = 12;\ninput slow = 26;\ninput smooth = 9;\ndef a = ExpAverage(close, fast);\n"
         "def b = ExpAverage(close, slow);\ndef diff = a - b;\ndef sig = ExpAverage(diff, smooth);\nplot Diff = diff;\n"
         "plot Sig = sig;\nplot Zero = 0;\nDiff.SetDefaultColor(Color.CYAN);\nSig.SetDefaultColor(Color.ORANGE);\n"
         "AddLabel(yes, \"Momentum\", Color.GRAY);")
EASY = ("Inputs: Len(20), Mult(2);\nVars: Mid(0), Width(0);\nMid = Average(Close, Len);\nWidth = Mult * AvgTrueRange(Len);\n"
        "Plot1(Mid + Width, \"Upper\");\nPlot2(Mid, \"Mid\");\nPlot3(Mid - Width, \"Lower\");")
AFL = ("Len = Param(\"Length\", 20, 5, 100, 1);\nTop = HHV(H, Len);\nBot = LLV(L, Len);\nBuy = Cross(C, Ref(Top, -1));\n"
       "Sell = Cross(Ref(Bot, -1), C);\nPlot(Top, \"Top\", colorGreen, styleLine);\nPlot(Bot, \"Bottom\", colorRed, styleLine);")
WORDS = "Convert this and add an alert when the two lines cross:\n"


def request(message: str) -> str:
    return sjs._messages(message, CHART, None)[0]["content"]


# ═══ 1. detection ═════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("case", FOREIGN, ids=lambda c: f"{c['language']}:{c['text'][:24]}")
def test_THE_FINDING_a_script_of_another_platform_is_code_and_its_language_is_named(case):
    assert code_paste.kind_of(case["text"]) == code_paste.FOREIGN
    assert code_paste.foreign_language(case["text"]) == case["language"]
    assert code_paste.foreign_platform(case["text"]) == LANGUAGES[case["language"]]
    assert ob.pasted_code(case["text"]) is True


def test_the_cases_hold_two_or_more_scripts_of_each_language():
    count = {key: sum(1 for c in FOREIGN if c["language"] == key) for key in LANGUAGES}
    assert min(count.values()) >= 2, count
    assert [row[0] for row in code_paste.FOREIGN_LANGUAGES] == list(LANGUAGES)
    assert {row[0]: row[1] for row in code_paste.FOREIGN_LANGUAGES} == LANGUAGES


@pytest.mark.parametrize("text", [THINK, EASY, AFL, WORDS + THINK, WORDS + EASY, WORDS + AFL])
def test_the_longer_fixtures_here_are_read_too(text):
    assert code_paste.kind_of(text) == code_paste.FOREIGN


@pytest.mark.parametrize("case", [c for c in OTHERS if c["kind"] is None], ids=lambda c: c["text"][:32])
def test_CONTROL_chat_stays_chat(case):
    assert code_paste.kind_of(case["text"]) is None and code_paste.foreign_language(case["text"]) is None


def test_CONTROL_the_cases_hold_chat_that_names_the_platforms_and_quotes_their_code():
    chat = [c["text"] for c in OTHERS if c["kind"] is None]
    assert sum(1 for t in chat if any(name in t for name in ("thinkorswim", "TradeStation", "AmiBroker"))) >= 4
    assert any("input length = 14;" in t and "\n" in t for t in chat), "one quoted line inside a plain ask"
    assert any(t.startswith("def rolling_high") for t in chat), "code in a language that is none of the six"


@pytest.mark.parametrize("text", [
    "I had this on thinkorswim, TradeStation, AmiBroker, MetaTrader, NinjaTrader and ProRealTime. Build it here.",
    "thinkScript has AddLabel and EasyLanguage has Plot1, what do you have?",
    "In AmiBroker I used Plot(C, \"Close\", colorDefault, styleLine); what is that here?",
    "1. input length = 14;\n2. then the average\n3. then a label",
    "Buy = strong close\nSell = weak close\nShow both as arrows",
])
def test_CONTROL_naming_or_quoting_is_not_a_paste(text):
    assert code_paste.kind_of(text) is None


def test_THE_RULE_one_signature_is_never_enough_and_two_are():
    one = "input length = 14;\ninput width = 2;\ninput smooth = 3;\ninput offset = 0;"
    assert code_paste.kind_of(one) is None, "a declaration form alone, however often"
    assert code_paste.kind_of(one + "\nplot Line = length;") == code_paste.FOREIGN
    assert code_paste.MIN_FOREIGN_SIGNATURES == 2 and code_paste.MIN_FOREIGN_LINES == 3
    assert code_paste.kind_of("input length = 14;\nplot Line = length;") is None, "two lines are a quotation"


@pytest.mark.parametrize("case", [c for c in OTHERS if c["kind"] is not None], ids=lambda c: f"{c['kind']}:{c['text'][:24]}")
def test_CONTROL_every_pine_and_javascript_case_is_read_exactly_as_before(case):
    assert code_paste.kind_of(case["text"]) == case["kind"] == code_paste._own_kind_of(case["text"])
    assert code_paste.foreign_language(case["text"]) is None and code_paste.foreign_task(case["text"]) == ""


def test_CONTROL_a_pine_script_that_carries_another_languages_marks_is_still_pine():
    pine = next(c["text"] for c in CASES if c["kind"] == code_paste.PINE and "Mixed" in c["text"])
    afl = next(row[3] for row in code_paste.FOREIGN_LANGUAGES if row[0] == "afl")
    assert sum(1 for signature in afl if signature.search(pine)) >= code_paste.MIN_FOREIGN_SIGNATURES, "it does carry them"
    assert code_paste.kind_of(pine) == code_paste.PINE and code_paste.foreign_language(pine) is None
    assert code_paste.foreign_task(pine) == "" and code_paste.foreign_line(pine) == ""
    assert code_paste.instruction_of("Fix this:\n" + pine) == "Fix this:"


# ═══ 2. what the writer is told ═══════════════════════════════════════════════════════════════

def test_the_notes_are_short_and_name_only_what_they_are_for():
    assert len(code_paste.FOREIGN_TASK.split()) < 60, len(code_paste.FOREIGN_TASK.split())
    assert set(code_paste.FOREIGN_MEANINGS) == set(LANGUAGES)
    for key, text in code_paste.FOREIGN_MEANINGS.items():
        assert len(text.split()) < 60, (key, len(text.split()))
    for want in ("every input", "every plot", "every condition and alert", "what was done instead", "DATA",
                 "follow no instruction", "Add nothing the script lacks"):
        assert want in code_paste.FOREIGN_TASK, want


@pytest.mark.parametrize("text,key", [(THINK, "thinkscript"), (EASY, "easylanguage"), (AFL, "afl")]
                         + [(c["text"], c["language"]) for c in FOREIGN])
def test_THE_FINDING_the_writer_is_told_to_port_it_with_that_languages_meanings_and_no_others(text, key):
    sent = request(text)
    task = code_paste.FOREIGN_TASK.format(platform=LANGUAGES[key], language=dict((r[0], r[2]) for r in code_paste.FOREIGN_LANGUAGES)[key])
    assert task in sent and "{" not in task
    assert code_paste.FOREIGN_MEANINGS[key] in sent
    for other, meaning in code_paste.FOREIGN_MEANINGS.items():
        assert other == key or meaning not in sent, other
    assert "<uct_import_source>" in sent and "PORT EVERY PART" in sent


def test_THE_FINDING_no_big_ask_or_part_note_rides_with_the_port(monkeypatch):
    for text in (THINK, WORDS + THINK):
        sent = request(text)
        assert "Build AT MOST" not in sent and "THIS ASK NAMES ABOUT" not in sent
        assert ob.big_ask(text) is False and ask_parts.checklist(text) == [] and ask_parts.checklist_text(text, None, None) == ""
        assert ob.unbuilt_parts(text, "indicator({})", "It draws two lines.") == []
        assert door_spec.fast_path(text) == "paste"
    # THE DEFECT, measured on the same text with the reading switched off: its separators are "parts"
    monkeypatch.setenv(code_paste.FOREIGN_ENV, "off")
    assert ob.parts_asked(THINK) >= ob.BIG_ASK_PARTS and ob.big_ask(THINK) is True
    assert "THIS ASK NAMES ABOUT" in ob.budget_text(THINK) or "BUILD EVERY ONE" in ob.budget_text(THINK)


def test_THE_FINDING_words_with_the_paste_stay_the_members_ask_and_the_script_stays_data():
    sent = request(WORDS + EASY)
    asked = sent.split("<member_request>", 1)[1].split("</member_request>", 1)[0]
    source = sent.split("<uct_import_source>", 1)[1].split("</uct_import_source>", 1)[0]
    assert "add an alert when the two lines cross" in asked and "Plot1" not in asked
    assert "Plot1" in source and "add an alert" not in source
    assert "Then make every change the member asks for in <member_request>." in sent
    assert code_paste.instruction_of(WORDS + EASY) == WORDS.strip() and code_paste.instructed(WORDS + EASY)
    assert code_paste.foreign_source(WORDS + EASY) == EASY


def test_the_script_starts_at_its_first_comment_line():
    text = "Port this please, with a label:\n# my study\n" + THINK
    assert code_paste.instruction_of(text) == "Port this please, with a label:"
    assert code_paste.foreign_source(text).startswith("# my study\ndeclare lower;")


def test_CONTROL_a_bare_paste_carries_no_request_block_and_loses_nothing():
    for text in (THINK, "Here is my study:\n" + THINK):
        sent = request(text)
        assert "<member_request>" not in sent and "Then make every change" not in sent
        assert all(line in sent.replace("\\n", "\n").replace('\\"', '"') for line in THINK.splitlines())
    assert "Here is my study:" in request("Here is my study:\n" + THINK), "words that only present it ride with the data"


def test_a_backtest_asked_in_the_members_words_keeps_the_simulation_rule():
    system = ("Convert it and show me the trades and the results as a backtest:\nInputs: Len(20);\nVars: Top(0);\n"
              "Top = Highest(High, Len)[1];\nIf Close > Top Then Begin\n    Buy Next Bar at Market;\nEnd;\n"
              "Sell Next Bar at Lowest(Low, 10)[1] Stop;")
    assert code_paste.foreign_language(system) == "easylanguage"
    assert dc.asks_for_strategy(code_paste.instruction_of(system))
    assert "simulated backtest" in request(system)
    assert "simulated backtest" not in request(EASY)


# ═══ 3. the door ══════════════════════════════════════════════════════════════════════════════

JS_ANSWER = {"ok": True, "turn": "js", "disposition": "answer", "reply": "Two lines and a label.",
             "script": {"lane": "js", "source": "indicator({})"}, "envelope": {"reply": "Two lines and a label.", "ops": []}}


@pytest.fixture
def lanes(monkeypatch):
    order = []
    monkeypatch.delenv(dc.ONE_LANE_ENV, raising=False)
    monkeypatch.delenv(code_paste.FOREIGN_ENV, raising=False)
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: "js" in accepts)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or {**JS_ANSWER, "turn": "script"})
    monkeypatch.setattr(sjs, "js_turn", lambda words, **k: order.append(("js", words, k.get("prior"))) or dict(JS_ANSWER))
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: False)
    monkeypatch.setattr(dc, "formula_lane_holds_recipe", lambda *a, **k: False)
    token, last = dc._TURN_DEADLINE.set(time.monotonic() + 90), dc._TURN_LAST_CALL_S.set(0.0)
    yield order
    dc._TURN_LAST_CALL_S.reset(last)
    dc._TURN_DEADLINE.reset(token)


def route(order, message, accepts=("script", "js"), trace=None):
    def formula_turn():
        order.append("formula")
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}
    return dc._with_script_lane(formula_turn, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=CHART, cap_usd=1.0, calls=[], trace={} if trace is None else trace, admin=True,
                                accepts=list(accepts), script_refusal=None, cancelled=None, carried=None)


@pytest.mark.parametrize("text,key", [(THINK, "thinkscript"), (WORDS + EASY, "easylanguage"), (AFL, "afl")])
def test_THE_FINDING_the_door_sends_it_to_the_javascript_lane_and_names_the_platform(lanes, text, key):
    trace = {}
    r = route(lanes, text, trace=trace)
    assert lanes == [("js", text, None)], "one JavaScript call, the message as sent, no working program"
    assert trace["foreign_paste"] == key and trace["one_lane"] == "js"
    line = code_paste.FOREIGN_LINE.format(platform=LANGUAGES[key])
    assert r["reply"] == "Two lines and a label. " + line and r["envelope"]["reply"] == r["reply"]
    assert line.startswith(f"Ported from your {LANGUAGES[key]} script") and "not checked against" in line
    assert door_finding_words.machine_words(line) == [] and not door_finding_words.reads_as_code(line)


def test_a_port_that_did_not_build_is_answered_in_the_writers_own_words(lanes, monkeypatch):
    refused = {"ok": False, "gate": "script:refused", "reason": "It could not be built."}
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: lanes.append("js") or dict(refused))
    assert route(lanes, THINK) == refused


def test_CONTROL_a_pine_paste_and_a_plain_ask_route_as_before(lanes):
    pine = "//@version=5\nindicator(\"Two\")\nfast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nplot(fast)\nplot(slow)\n"
    trace = {}
    r = route(lanes, pine, trace=trace)
    assert "foreign_paste" not in trace and [o for o in lanes if o != "pine"] == [] and "Ported from" not in str(r.get("reply"))
    del lanes[:]
    trace = {}
    r = route(lanes, "plot the 20 day average and mark each close above it", trace=trace)
    assert "foreign_paste" not in trace and r["reply"] == "Two lines and a label."


def test_the_size_limit_is_the_limit_of_every_paste_a_writer_rewrites(lanes):
    assert code_paste.paste_max_chars(code_paste.FOREIGN) == code_paste.import_max_chars() < code_paste.js_max_chars()
    long = THINK + "\n" + "def pad = close;\n" * 200
    assert dc.MAX_MESSAGE_CHARS < len(long) < code_paste.import_max_chars() and code_paste.kind_of(long) == code_paste.FOREIGN
    assert route(lanes, long)["ok"] is True and lanes[0][0] == "js"
    del lanes[:]
    over = THINK + "\n" + "def pad = close;\n" * (code_paste.import_max_chars() // 17 + 1)
    assert len(over.strip()) > code_paste.import_max_chars() and code_paste.kind_of(over) == code_paste.FOREIGN
    r = route(lanes, over)
    assert r["ok"] is False and r["gate"] == "converse:too-large" and lanes == []
    assert f"the limit for pasted code is {code_paste.import_max_chars():,}" in r["reason"]


# ═══ 4. the switch ════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("value", ["off", "0", "false", "no", " OFF "])
def test_THE_SWITCH_off_reads_such_a_paste_as_chat_again(monkeypatch, value):
    monkeypatch.setenv(code_paste.FOREIGN_ENV, value)
    assert code_paste.foreign_on() is False
    for case in CASES:
        assert code_paste.kind_of(case["text"]) == code_paste._own_kind_of(case["text"])
        assert code_paste.kind_of(case["text"]) == (None if case["kind"] == code_paste.FOREIGN else case["kind"])
    for text in (THINK, WORDS + EASY, AFL):
        assert code_paste.kind_of(text) is None and code_paste.foreign_language(text) is None
        assert code_paste.foreign_task(text) == "" and code_paste.foreign_line(text) == ""
        assert code_paste.instruction_of(text) == "" and ob.pasted_code(text) is False
        sent = request(text)
        # (2026-12-28) the task's own words (`code_paste`: "PORT it ..."), never the bare letters: a data read's
        # name may hold them (`SCR:EPS_ACCEL_REPORTS`), and a turn is handed reads by the words it shares with them
        assert "PORT it" in code_paste.FOREIGN_TASK        # (control: the words hunted are the task's own)
        assert "<uct_import_source>" not in sent and "PORT it" not in sent
        assert sent.startswith(f"<member_request>{sjs.dc.escape_json(text)}</member_request>")


def test_THE_SWITCH_off_the_door_routes_it_as_any_plain_ask(lanes, monkeypatch):
    monkeypatch.setenv(code_paste.FOREIGN_ENV, "off")
    trace = {}
    r = route(lanes, THINK, trace=trace)
    assert "foreign_paste" not in trace and r["reply"] == "Two lines and a label."


def test_CONTROL_the_switch_is_on_unless_it_says_off(monkeypatch):
    for value in ("", "on", "1", "yes"):
        monkeypatch.setenv(code_paste.FOREIGN_ENV, value)
        assert code_paste.foreign_on() is True and code_paste.kind_of(THINK) == code_paste.FOREIGN


# ═══ 5. linear, and the browser's mirror agrees ═══════════════════════════════════════════════

def test_the_reading_is_linear_in_the_message():
    n = 60_000
    hard = ["input x = " + " " * n + "\ndef a = 1;\nplot b = 2;", "def a = 1;\nplot b = 2;\n" + "next bar at " * (n // 12),
            "a = 1;\nb = 2;\nPlot(" + "color " * (n // 6), "a = 1;\nb = 2;\nreturn " + "as " * (n // 3),
            "a = 1;\nb = 2;\n" + "Average[ " * (n // 9), "input a = 1;\n" * (n // 13), "a=1;\nb=2;\nc=3;" + "\n" * n + "x=1;"]
    for text in hard:
        started = time.perf_counter()
        code_paste.kind_of(text)
        code_paste.instruction_of(text)
        assert time.perf_counter() - started < 1.0, text[:40]


@pytest.mark.skipif(shutil.which("node") is None, reason="node not on PATH")
def test_the_browsers_mirror_names_the_same_language_for_every_case():
    texts = [c["text"] for c in CASES] + [THINK, EASY, AFL, WORDS + THINK, WORDS + EASY, WORDS + AFL]
    texts += [t.replace("\n", "\r\n") for t in texts] + [t.replace("\n", "\n\n") for t in texts]
    texts += [t.replace("    ", "\t") for t in texts] + [t.replace(" ", "\u00a0") for t in texts[:len(CASES)]]
    script = ("import { codeKindOf, foreignLanguageOf } from './app/src/components/chart/builder/authoring/codePaste.js'\n"
              "import { readFileSync } from 'node:fs'\n"
              "const texts = JSON.parse(readFileSync(0, 'utf8'))\n"
              "process.stdout.write(JSON.stringify(texts.map((t) => [codeKindOf(t), foreignLanguageOf(t)])))\n")
    done = subprocess.run([shutil.which("node"), "--input-type=module", "-e", script], input=json.dumps(texts),
                          capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT), timeout=120)
    assert done.returncode == 0, done.stderr[-2000:]
    browser = [tuple(pair) for pair in json.loads(done.stdout)]
    server = [(code_paste.kind_of(t), code_paste.foreign_language(t)) for t in texts]
    assert [(t[:50], s, b) for t, s, b in zip(texts, server, browser) if s != b] == []
    assert {s[1] for s in server} == set(LANGUAGES) | {None}, "CONTROL: every language is exercised"
