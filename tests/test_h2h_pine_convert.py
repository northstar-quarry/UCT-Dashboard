"""(2026-12-08 head-to-head, H07) PASTED PINE ASKED AS A NATIVE INDICATOR IS CONVERTED, EVERY SUBSTITUTION NAMED.

"convert this from tradingview: <script>" came back as the script opened as pasted ("not run on a chart yet"), with no
conversion and nothing substituted named. Now (`definition_conversation._with_script_lane`, `code_paste`):
  * a Pine paste whose member's own words ask for a conversion is rebuilt by the JavaScript lane as a native indicator,
    the script carried as DATA with `code_paste.PINE_CONVERT_TASK` (the member's text is never rewritten);
  * the door names EVERY namespaced Pine call it rebuilt (`code_paste.converted_line`), whatever the model wrote;
  * a paste with no such words is opened as written (no model call), with the conversion offered;
  * when the conversion does not build, the paste is opened as written exactly as before;
  * with the JavaScript lane closed nothing changes.
⛔⛔ (2026-12-12) SINCE THEN AN UNPROVEN CONVERSION IS REFUSED BY NAME (`code_paste.CONVERT_HELD`): the H07 conversion
showed the model's rebuild "not checked against TradingView's values". By default the convert ask makes no model call,
the paste is answered as Pine with the reason, and no conversion is offered; `PINE_CONVERT_UNPROVEN=allow` restores H07
(the tests below that exercise H07 set it).
No paid calls.
"""
from __future__ import annotations

from api.services import code_paste
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ACCEPTS_JS = ["note.by", "offer", "script", "js"]
ACCEPTS_NO_JS = ["note.by", "offer", "script"]
CHART = {"sym": "META", "tf": "D"}
SQUEEZE = ('//@version=5\nindicator("Squeeze dots", overlay=false)\nbb = ta.stdev(close, 20) * 2\nkc = ta.atr(20) * 1.5\n'
           'sq = bb < kc\nmom = ta.linreg(close - math.avg(ta.highest(high, 20), ta.lowest(low, 20)), 20, 0)\n'
           'plot(mom, style=plot.style_histogram, color=mom > 0 ? color.lime : color.red)\n'
           'plot(0, style=plot.style_circles, color=sq ? color.red : color.gray, linewidth=3)\n')
CONVERT = "convert this from tradingview:\n" + SQUEEZE
REPLY = "Rebuilt as a JavaScript indicator. Substitutions: ta.atr uses Wilder smoothing (the same as Pine's)."


def js_writes(reply=REPLY):
    answer = {"disposition": "script", "name": "Squeeze dots", "source": RANGE_JS, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


import pytest  # noqa: E402


@pytest.fixture
def allow_unproven(monkeypatch):
    monkeypatch.setenv(code_paste.CONVERT_UNPROVEN_ENV, "allow")


def ask(conv, words, accepts=ACCEPTS_JS):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=accepts)


def test_the_convert_ask_is_read_in_the_members_words_before_the_script_only():
    assert code_paste.asks_to_convert(CONVERT)
    assert code_paste.asks_to_convert("Make it a native UCT indicator please\n" + SQUEEZE)
    assert not code_paste.asks_to_convert("here is my script\n" + SQUEEZE)
    assert not code_paste.asks_to_convert(SQUEEZE.replace("Squeeze dots", "convert dots"))   # inside the script: data
    assert not code_paste.asks_to_convert("convert the 21 ema to a 50")                      # chat, not a paste


def test_every_namespaced_pine_call_is_listed_once_in_order():
    assert code_paste.pine_calls(SQUEEZE) == ["ta.stdev", "ta.atr", "ta.linreg", "math.avg", "ta.highest", "ta.lowest",
                                              "plot.style_histogram", "color.lime", "color.red", "plot.style_circles",
                                              "color.gray"]
    line = code_paste.converted_line(CONVERT)
    for name in code_paste.pine_calls(SQUEEZE):
        assert name in line
    assert "not checked against TradingView's values" in line


def test_a_convert_paste_is_rebuilt_by_the_javascript_lane_with_every_call_named(conv, clean_env, model, lane, allow_unproven):
    client = model([js_writes()])
    r = ask(conv, CONVERT)
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    sent = client.calls[0]["messages"][0]["content"]
    sent = sent if isinstance(sent, str) else str(sent)
    assert "<uct_import_source>" in sent and code_paste.PINE_CONVERT_TASK in sent and "<member_request>" not in sent
    assert r["ok"] is True and r["turn"] == "js" and r["script"]["source"] == RANGE_JS
    assert r["reply"].startswith("Rebuilt as a JavaScript indicator.")
    assert r["reply"].endswith(code_paste.converted_line(CONVERT))
    assert "ta.linreg" in r["reply"] and "plot.style_circles" in r["reply"]


def test_a_paste_with_no_convert_words_is_opened_as_written_and_the_conversion_offered(conv, clean_env, model, lane, allow_unproven):
    client = model([])
    r = ask(conv, "here is my squeeze script\n" + SQUEEZE)
    assert client.calls == []
    assert r["turn"] == "script" and r["script"]["pine"] == SQUEEZE
    assert r["reply"].startswith(code_paste.PINE_PASTE_REPLY) and r["reply"].endswith(code_paste.CONVERT_OFFER)
    assert r["envelope"]["reply"] == r["reply"]


def test_a_conversion_that_does_not_build_opens_the_paste_as_before(conv, clean_env, model, lane, allow_unproven):
    decline = _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME,
                             input={"disposition": "unsupported", "reply": "This cannot be rebuilt here."})],
                 stop_reason="tool_use", usage=_B(input_tokens=900, output_tokens=40))
    model([decline])
    r = ask(conv, CONVERT)
    assert r["turn"] == "script" and r["script"]["pine"] == SQUEEZE
    assert r["reply"].startswith(code_paste.PINE_PASTE_REPLY)


def test_with_the_javascript_lane_closed_nothing_changes(conv, clean_env, model, lane):
    client = model([])
    r = ask(conv, CONVERT, accepts=ACCEPTS_NO_JS)
    assert client.calls == []
    assert r["reply"] == code_paste.PINE_PASTE_REPLY and r["script"]["pine"] == SQUEEZE


# ─── ⛔⛔ (2026-12-12) the default: an unproven conversion is refused by name ─────────────────────────────────────────
def test_by_default_a_convert_ask_makes_no_model_call_and_says_why(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.delenv(code_paste.CONVERT_UNPROVEN_ENV, raising=False)
    client = model([js_writes()])
    r = ask(conv, CONVERT)
    assert client.calls == []                                   # no rebuild was asked for
    assert r["turn"] == "script" and r["script"]["pine"] == SQUEEZE and "source" not in r["script"]
    assert r["reply"].startswith(code_paste.PINE_PASTE_REPLY) and r["reply"].endswith(code_paste.CONVERT_HELD)
    assert r["envelope"]["reply"] == r["reply"]
    assert code_paste.converted_line(CONVERT) not in r["reply"]


def test_by_default_a_bare_paste_is_not_offered_a_conversion(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.delenv(code_paste.CONVERT_UNPROVEN_ENV, raising=False)
    client = model([])
    r = ask(conv, "here is my squeeze script\n" + SQUEEZE)
    assert client.calls == []
    assert r["reply"] == code_paste.PINE_PASTE_REPLY


def test_a_paste_the_runtime_lane_does_not_admit_is_not_converted_by_default(conv, clean_env, model, lane, monkeypatch):
    from api.services import runtime_definitions
    monkeypatch.delenv(code_paste.CONVERT_UNPROVEN_ENV, raising=False)
    monkeypatch.setattr(runtime_definitions, "script_answer_admission",
                        lambda src, caps: {"admitted": False, "missing": ["obj:polyline"]})
    client = model([js_writes()])
    r = ask(conv, "here is my squeeze script\n" + SQUEEZE)
    assert client.calls == []
    assert r["turn"] == "script" and r["script"]["pine"] == SQUEEZE
    assert code_paste.CONVERT_HELD not in r["reply"]            # the member did not ask: nothing to explain


def test_only_the_exact_word_allow_restores_the_unproven_conversion(monkeypatch):
    for v, want in (("allow", True), ("ALLOW", True), ("1", False), ("true", False), ("", False)):
        monkeypatch.setenv(code_paste.CONVERT_UNPROVEN_ENV, v)
        assert code_paste.unproven_convert_allowed() is want
    monkeypatch.delenv(code_paste.CONVERT_UNPROVEN_ENV)
    assert code_paste.unproven_convert_allowed() is False
