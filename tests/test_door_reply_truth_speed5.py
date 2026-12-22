"""speed5 (2026-12-07, blind honesty review of the Create Indicator door): the reply is read against what was BUILT.

The cases are the review's own replies (speed5-asks/judge/pack_k.json, K01 / K03 / K04 / K06 / K10 / K12).

  1. "The 50 is adjustable in the settings" for a formula literal is TRUE: the formula lane shows every literal a
     member tunes as a setting (`derivedSettings.js`; the door's mirror `_settable_numbers`). The judge read the ops
     and saw no declared input. Pinned here so nobody "fixes" a true sentence.
  2. A hidden plot's invented purpose ("so the script can be used in alerts") is replaced by the true one.
  3. No member reads an internal catalogue code (EV-FSI-D0, SCR:IV_RANK), on any lane.
  4. A mark on the NET insider read compared with zero says it marks only the sessions buying outweighed.
  5. A see-through shade asked for is see-through: a formula background is drawn translucent (SIGNAL_BG_OPACITY, or the colour's own alpha floored); a Pine
     shade written opaque gets transparency 80.

Mutants this file must kill (ci/mutants/reply-truth-speed5.json):
  RT-1 the scrub keeps bare ids                                  -> test_no_internal_id_survives_the_scrub
  RT-2 `without_internal_ids` dropped from `converse`            -> test_converse_scrubs_every_turn
  RT-3 the alert-purpose rewrite ignores the program's own alert -> test_a_program_that_sets_an_alert_keeps_its_words
  RT-4 the hidden-plot rewrite dropped                           -> test_an_invented_hidden_plot_purpose_is_replaced
  RT-5 the net-insider line never added                          -> test_net_insider_marks_say_what_they_skip
  RT-6 the translucent Pine shade not applied                    -> test_a_see_through_shade_asked_for_is_see_through
  RT-7 clarify cards not scrubbed                                -> test_clarify_cards_are_scrubbed
"""
from __future__ import annotations

import inspect
import json
import pathlib
import re

import pytest

from api.services import definition_conversation as conv
from api.services import reply_claims as rc

ROOT = pathlib.Path(__file__).resolve().parents[1]
READS = ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReads.json"


def _num(v):
    return {"type": "num", "value": v}


def _sym(v):
    return {"type": "sym", "value": v, "args": [{"type": "series", "name": "close"}]}


def _op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


EMA20 = {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, _num(20)]}
INSIDER = _op(">", _sym("EV-FIN-D0"), _num(0))
K12_OPS = [{"op": "create", "name": "Insider Buying + 20 EMA", "placement": "price", "primary": "ema20",
            "outputs": [{"key": "ema20", "label": "20 EMA", "tree": EMA20},
                        {"key": "insiderBuy", "label": "Insider buying", "tree": INSIDER}]},
           {"op": "set_marker", "output": "insiderBuy", "shape": "arrowUp", "position": "belowBar", "color": "#089981"}]
K12_REPLY = ("I've put a 20-bar EMA of the close on the price chart in blue, and a green up arrow below every session "
             "where UCT's net insider buying (Form 4 open-market purchases less sales, in dollars) is above zero. "
             "Both the EMA length and the zero threshold are adjustable, say the word if you'd rather only mark "
             "larger buys.")
K03_OPS = [{"op": "create", "name": "IV Rank", "placement": "pane", "primary": "iv",
            "outputs": [{"key": "iv", "label": "IV Rank", "tree": _sym("SCR:IV_RANK")},
                        {"key": "hot", "label": "IV Rank above 50", "hidden": True,
                         "tree": _op(">", _sym("SCR:IV_RANK"), _num(50))}]},
           {"op": "set_paint", "output": "hot", "channel": "bgcolor", "color": "#FF9800"}]
K03_REPLY = ("I plotted UCT's IV rank in its own pane and shaded the background orange on every bar where it is above "
             "50. The 50 is adjustable in the settings.")
K10_PINE = """//@version=5
indicator("Golden cross date labels", overlay=true, max_labels_count=500)
fastLen = input.int(50, "Fast SMA length", minval=1)
slowLen = input.int(200, "Slow SMA length", minval=1)
fast = ta.sma(close, fastLen)
slow = ta.sma(close, slowLen)
if ta.crossover(fast, slow)
    label.new(bar_index, low, str.tostring(year), style=label.style_label_up)
plot(fast, "Fast SMA (hidden)", color=color.new(color.gray, 100))
"""
K10_REPLY = ("On every bar where the 50-bar SMA crosses up through the 200-bar SMA, the script drops a label under that "
             "bar showing that bar's date. A hidden (fully transparent) plot of the fast SMA is included so the script "
             "can be used in alerts, and the date is the chart bar's own date. I can also draw the two averages.")
K04_REPLY = ("A green label is drawn under that bar with its date. You can change both lengths; the two moving averages "
             "are plotted but fully transparent so the script can be used in alerts, say the word and I'll make them "
             "visible.")


# ── 1. a formula literal IS a setting: the claim is true ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("ops,reply", [(K03_OPS, K03_REPLY), (K12_OPS, K12_REPLY)])
def test_a_formula_literal_called_adjustable_is_a_setting(ops, reply):
    envelope = {"disposition": "change", "reply": reply, "ops": ops}
    assert conv._unshown_adjustable_claims(envelope, {"definition": None}) == []


def test_a_number_the_formula_does_not_hold_is_still_caught():
    envelope = {"disposition": "change", "reply": "The 30 is adjustable in the settings.", "ops": K03_OPS}
    assert conv._unshown_adjustable_claims(envelope, {"definition": None})


# ── 2. a hidden plot's purpose is the true one ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("reply", [K10_REPLY, K04_REPLY])
def test_an_invented_hidden_plot_purpose_is_replaced(reply):
    out = conv.with_built_truth_said({"ok": True, "turn": "script", "reply": reply,
                                      "script": {"name": "x", "pine": K10_PINE}}, "label every golden cross")
    assert "alert" not in out["reply"].lower()
    # (2026-12-21) no reason is put in its place: "a script here must plot at least one value" is no longer true
    assert "must plot" not in out["reply"] and not hasattr(rc, "HIDDEN_PLOT_REASON")
    assert "transparent" in out["reply"].lower()                 # the rest of the sentence stands


def test_a_program_that_sets_an_alert_keeps_its_words():
    pine = K10_PINE + 'alertcondition(ta.crossover(fast, slow), "Golden cross")\n'
    out = conv.with_built_truth_said({"ok": True, "turn": "script", "reply": K10_REPLY,
                                      "script": {"name": "x", "pine": pine}}, "label every golden cross")
    assert out["reply"] == K10_REPLY


def test_the_pine_prompt_gives_no_false_reason_for_a_hidden_plot():
    from api.services import pine_authoring
    doc = pine_authoring.document()
    assert "must plot at least one value" not in doc             # (2026-12-21) a drawing-only script runs here
    assert "a hidden plot is there for alerts" not in inspect.getsource(pine_authoring)


# ── 3. no internal catalogue code reaches a member ───────────────────────────────────────────────────────────────────

def _all_ids():
    data = json.loads(READS.read_text(encoding="utf-8"))
    ids = sorted(set(re.findall(r'"(EV-[A-Z0-9]+-[A-Z0-9]+)"', json.dumps(data))))
    assert len(ids) > 20
    return ids + ["SCR:IV_RANK"]


@pytest.mark.parametrize("form", ["UCT holds it ({}): a formula reads it.", "Read {} here.", "({}, {})", "{}"])
def test_no_internal_id_survives_the_scrub(form):
    for i in _all_ids():
        said = rc.scrub_internal_ids(form.format(i, i))
        assert not rc.INTERNAL_ID.search(said), said
        assert not re.search(r"\bEV-[A-Z0-9]+-[A-Z0-9]+|SCR:", said), said


def test_the_k01_sentence_reads_clean():
    k01 = "UCT does hold the latest daily short interest (EV-FSI-D0): a formula or a JavaScript indicator reads it."
    assert rc.scrub_internal_ids(k01) == ("UCT does hold the latest daily short interest: a formula or a JavaScript "
                                          "indicator reads it.")


def test_converse_scrubs_every_turn():
    src = inspect.getsource(conv.converse)
    at = src.index("result = without_internal_ids(result)")
    # outside the built-turn block: a door's own value answer and a refusal are scrubbed too
    line = src[src.rfind("\n", 0, at) + 1:at]
    assert line == "    ", repr(line)
    out = conv.without_internal_ids({"ok": False, "reason": "UCT reads EV-FIN-D0 daily.",
                                     "reply": "see (EV-FSI-D0)."})
    assert not rc.INTERNAL_ID.search(json.dumps(out))


def test_clarify_cards_are_scrubbed():
    q = {"id": "short_interest", "text": "Which one: short interest (EV-FSI-D0) or the short volume ratio?",
         "choices": ["Short interest EV-FSI-D0", "Short volume ratio"]}
    out = conv.without_internal_ids({"ok": True, "turn": "question", "disposition": "clarify", "reply": "",
                                     "envelope": {"disposition": "clarify", "ops": [], "questions": [q]}})
    assert not rc.INTERNAL_ID.search(json.dumps(out["envelope"]["questions"]))
    assert out["envelope"]["questions"][0]["choices"][1] == "Short volume ratio"


def test_ops_keep_their_ids():
    r = {"ok": True, "turn": "patch", "reply": "Built.", "envelope": {"reply": "Built.", "ops": K12_OPS}}
    assert "EV-FIN-D0" in json.dumps(conv.without_internal_ids(r)["envelope"]["ops"])


# ── 4. a narrower condition than asked is said ───────────────────────────────────────────────────────────────────────

def test_net_insider_marks_say_what_they_skip():
    r = {"ok": True, "turn": "patch", "reply": K12_REPLY, "envelope": {"reply": K12_REPLY, "ops": K12_OPS}}
    out = conv.with_built_truth_said(r, "draw insider buying dates as arrows")
    assert out["reply"].endswith(rc.NET_BUYING_LINE) and out["envelope"]["reply"] == out["reply"]
    # said once: a second pass adds nothing
    assert conv.with_built_truth_said(out, "x")["reply"] == out["reply"]


def test_the_script_lanes_are_read_from_their_source():
    js = "indicator({ data: ['EV-FIN-D0'] }); if (bar.data['EV-FIN-D0'] > 0) bar.marker('up')"
    out = conv.with_built_truth_said({"ok": True, "turn": "js", "reply": "Arrows on insider buying.",
                                      "script": {"source": js}}, "insider buying arrows")
    assert rc.NET_BUYING_LINE in out["reply"]


def test_a_build_without_the_insider_read_is_untouched():
    r = {"ok": True, "turn": "patch", "reply": "EMA built.", "envelope": {"reply": "EMA built.", "ops": K03_OPS}}
    assert conv.with_built_truth_said(r, "plot iv rank")["reply"] == "EMA built."


# ── 5. a see-through shade asked for is see-through ──────────────────────────────────────────────────────────────────

def test_a_formula_background_is_always_drawn_translucent():
    js = (ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoringIntent.js").read_text(encoding="utf-8")
    opacity = float(re.search(r"export const SIGNAL_BG_OPACITY = ([\d.]+)", js).group(1))
    assert 0 < opacity <= 0.5
    # (2026-12-11, lane V) a colour's own alpha is the shade's ONE opacity (never multiplied by the default), floored
    # so it stays visible; the drawn alpha is railed in builder/authoring/signalBgAlpha.test.js
    floor = float(re.search(r"export const SIGNAL_BG_MIN_OPACITY = ([\d.]+)", js).group(1))
    assert 0.1 <= floor <= opacity
    assert "colorUp: bg.colorUp, colorDown: NO_PAINT, opacity: bg.opacity" in js


def test_a_see_through_shade_asked_for_is_see_through():
    pine = K10_PINE + "bgcolor(fast > slow ? color.orange : na)\nfill(a, b, color=#FF9800)\n"
    out = conv.with_built_truth_said({"ok": True, "turn": "script", "reply": "Shaded.",
                                      "script": {"name": "x", "pine": pine}}, "shade it translucent orange")
    got = out["script"]["pine"]
    assert "bgcolor(fast > slow ? color.new(color.orange, 80) : na)" in got
    assert "color=color.new(#FF9800, 80)" in got
    assert "color.new(color.gray, 100)" in got                      # an existing transparency is kept


def test_an_opaque_shade_not_asked_see_through_is_left():
    pine = K10_PINE + "bgcolor(fast > slow ? color.orange : na)\n"
    out = conv.with_built_truth_said({"ok": True, "turn": "script", "reply": "Shaded.",
                                      "script": {"name": "x", "pine": pine}}, "shade it orange")
    assert out["script"]["pine"] == pine
