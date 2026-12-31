"""⭐⭐ THE FRONTIER SET'S SCRIPT-LANE AND DATA-CATALOGUE CLASSES (2026-12-03).

Found by the frontier evaluation set's first run. Each is a bug class; the request ids are examples.

  * H1 (a pre-market request, F046). A JavaScript pre-market tracker was presented as working with no word of where it
    draws. UCT's intraday bars carry pre-market and after-hours prints only while the chart shows Extended Hours (never
    on a daily chart), so the build can be right and still draw nothing. The script lanes now get the data catalogue's
    facts in their request text (the same facts the formula turn gets), and a built reply always says where it does not
    draw: a disclosure, never a refusal.
  * G1 (a seasonality table, F022). Each month was measured from its first close to its last, dropping the first
    session's move. The JavaScript contract now says a period's return runs from the PRIOR period's last close, and
    the lane has a helper that measures it (`bar.ta.periodReturn`).
  * G2 (earnings reaction markers, F024). The formula answer was right; the app refused it (the marker check ran before
    the data read was vouched: `markerDataRead.test.js`), and the repair drifted to a script measuring open-to-close.
    A repair now keeps the refused answer's measured quantity, and a script answering after it is told that rule.
  * G3 (prior day lines on a 5 minute chart, F036). `request.security("D", high[1])` with look-ahead off reads two
    sessions back on history. The Pine contract teaches the prior-day idiom, and a script that misses it gets ONE soft
    repair (never a refusal).

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import inspect
import json
import re
import shutil
import subprocess

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dconv
from api.services import pine_authoring as pa
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_p2_truth_server import _B, conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


FIVE = {"sym": "AAPL", "tf": "5"}
DAILY = {"sym": "NVDA", "tf": "D"}
S = lambda n: {"type": "series", "name": n}  # noqa: E731
BACK = lambda x: {"type": "offset", "value": 1, "args": [x]}  # noqa: E731


@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")


# ═══ H1: data UCT serves only on some charts ═════════════════════════════════════════════════════════════════════════

PRE = "premarket high and low lines on my 5 min chart"
WHERE = cat.CONDITIONAL_DATA[0][3]


@pytest.mark.parametrize("words", [PRE, "pre-market volume over 100k flag", "draw the after hours range",
                                   "extended hours vwap", "Post-market close line",
                                   # (review of #3852) no dismissal words: UCT's line is a true conditional statement,
                                   # said whenever the session is named ("drop a ... line" is a request, not a dismissal)
                                   "drop a premarket high line", "opening range, ignore premarket",
                                   "don't use pre-market data"])
def test_a_request_naming_extended_hours_is_read_as_one(words):
    assert [f["id"] for f in cat.served_where_asked(words)] == ["extended_hours"]


@pytest.mark.parametrize("words", ["RSI 14 with a 70 line", "pm high", "overnight session high",
                                   "the regular session's opening range"])
def test_CONTROL_words_that_do_not_name_the_extended_session_ask_for_nothing(words):
    # overnight (20:00 to 04:00) is never served, so no chart setting makes it appear: it is not this conditional
    assert cat.served_where_asked(words) == []


def test_the_script_lanes_are_told_the_catalogues_own_facts():
    facts = cat.script_lane_facts(PRE)
    assert cat.CONDITIONAL_DATA[0][2] in facts and "Extended Hours" in facts
    assert "say in the reply" not in facts                  # UCT's own line says it: never two "Not included:" lines
    # (re-review of #3852, N2) a conditional: a request that dismisses the session is never told to build from it
    assert "When the request asks for those bars" in facts and "Build what is asked from those bars" not in facts
    for request_text in (sjs._request_text, sc._request_text):
        assert facts in request_text(PRE, FIVE)
        assert "UCT DATA FOR THIS REQUEST" not in request_text("RSI 14 with a 70 line", FIVE)       # CONTROL
    # the data nobody holds rides the same text (the formula turn's `impossible_data`, one construction)
    flow = cat.script_lane_facts("cumulative volume delta for the session")
    assert cat.IMPOSSIBLE_FAMILIES[0][2] in flow and cat.IMPOSSIBLE_FAMILIES[0][3] in flow
    assert cat.script_lane_facts("RSI 14 with a 70 line") == ""


def test_the_formula_turns_note_is_the_same_construction():
    words = "plot the order book imbalance and the cumulative delta"
    assert cat.impossible_notes(words) == [
        {"family": f["id"], "not_held": f["real"], "stand_in": f["stand_in"] or "none: build nothing, say so by name"}
        for f in cat.impossible_asked(words)]
    assert cat.served_where_notes(PRE) == [cat.CONDITIONAL_DATA[0][2]] and cat.served_where_notes("RSI 14") == []


@pytest.mark.parametrize("turn", ["js", "script"])
def test_a_built_script_says_where_it_does_not_draw(turn):
    r = dconv.with_served_where_said({"ok": True, "turn": turn, "reply": "It tracks the premarket range.",
                                      "envelope": {"reply": "It tracks the premarket range."}}, PRE)
    assert r["reply"] == f"It tracks the premarket range. Not included: {WHERE}."
    assert r["envelope"]["reply"] == r["reply"]


def test_the_line_is_never_twice_never_a_cut_and_never_on_an_answer_that_built_nothing():
    said = f"It tracks it. Not included: {WHERE}."
    assert dconv.with_served_where_said({"ok": True, "turn": "js", "reply": said}, PRE)["reply"] == said
    joined = dconv.with_served_where_said({"ok": True, "turn": "js", "reply": "It tracks it. Not included: x."}, PRE)
    assert joined["reply"] == f"It tracks it. Not included: x; {WHERE}."                  # one line, never two
    refused = {"ok": False, "gate": sjs.DECLINED_GATE, "reason": "no"}
    assert dconv.with_served_where_said(refused, PRE) == refused
    answer = {"ok": True, "turn": "patch", "disposition": "answer", "reply": "Pre-market is 04:00 to 09:30."}
    assert dconv.with_served_where_said(answer, PRE) == answer
    rsi = {"ok": True, "turn": "js", "reply": "RSI."}
    assert dconv.with_served_where_said(rsi, "RSI 14")["reply"] == "RSI."                  # CONTROL: not asked


def test_AT_THE_DOOR_a_built_formula_answer_says_it_and_its_turn_was_told(conv, clean_env, model):
    ops = [{"op": "create", "name": "Session high", "placement": "price",
            "outputs": [{"key": "hi", "label": "High so far", "tree": S("high")}]}]
    client = model([emits(env(0, ops, reply="The high is drawn."))])
    r = conv.converse(PRE, user_id="u1", view=empty_view(0), chart=FIVE)
    assert r["ok"] is True and r["disposition"] == "change"
    assert r["reply"].endswith(f"Not included: {WHERE}.")
    assert "served_only_where" in str(client.calls[0]["messages"][0]["content"])
    # CONTROL: the same build for words that ask nothing of the session says nothing of it
    client = model([emits(env(0, ops, reply="The high is drawn."))])
    r = conv.converse("the high of each bar as a line", user_id="u1", view=empty_view(0), chart=FIVE)
    assert r["ok"] is True and WHERE not in r["reply"]
    assert "served_only_where" not in str(client.calls[0]["messages"][0]["content"])


# ═══ G1: a period's return starts at the prior period's last close ═══════════════════════════════════════════════════

def test_the_js_contract_says_a_period_return_starts_at_the_prior_periods_last_close():
    c = sjs.contract()
    rule = next(line for line in c.splitlines() if line.startswith("14. "))
    for piece in ("PRIOR period's LAST close", "THIS period's LAST close", "first close", "periodReturn('M', k)", "timeframes: ['D']"):
        assert piece in rule, piece
    assert "`periodReturn(unit, k)`" in c


def test_every_helper_the_contract_names_is_the_preludes_and_no_other():
    """⭐⭐ (2026-12-12, change B) the contract's ONE table (``helper_table``, from ``jsLane/helperTable.json``) names
    exactly the functions the server's QuickJS run of the chart's own prelude puts on ``bar.ta``, and every one of them."""
    c = sjs.contract()
    block = c[c.index("## Helpers"):c.index("Each returns `null` until")]
    named = set(re.findall(r"\| `(\w+)\(", block))
    # (2026-12-16) and the rows handed over only when an ask names them (`gated_tools_text`): the runtime has those too
    # (2026-12-16) a `guide` entry (a ranked table over symbols) names no helper of its own: it is no helper to find
    gated = {k for k, g in sjs._helper_doc()["gated"].items() if "." not in k and not g.get("guide")}
    assert gated and not gated & named
    named |= {k for k in gated if k not in ("linefill", "polyline", "ticker", "fmt", "options", "congress", "segments", "calls",
                      "headlines", "blocks", "prints", "holders", "chain")}   # those are bar.*, not bar.ta.*
    src = ("indicator({ outputs: { x: { type: 'value' } }, compute(bar) { if (bar.isLast) bar.table('n', 'top_right', "
           "Object.getOwnPropertyNames(bar.ta).filter((k) => typeof bar.ta[k] === 'function').map((k) => [k])); "
           "return { x: 1 } } })")
    bars = [{"t": f"2026-03-0{i + 2}", "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for i in range(3)]
    out = ssl.run(src, bars, raw_drawings=True)
    defined = {cell["props"]["text"] for cell in out["drawings_raw"][0]["cells"]}
    assert {"periodReturn", "vwap", "avwap", "supertrend", "dmi", "pivotPoints", "zigzag", "support"} <= named
    assert named == defined
    assert "you write\nyourself" not in c and "VWAP, bands, pivots" not in c   # the old "write it yourself" line is gone
    assert "{{" not in c


_NODE_RUN = r"""
const vm = require('vm'); const fs = require('fs');
const [prelude, source, payload] = JSON.parse(fs.readFileSync(0, 'utf8'));
const ctx = vm.createContext({});
try {
  vm.runInContext(prelude, ctx); vm.runInContext(source, ctx);
  process.stdout.write(JSON.stringify({ ok: true, out: JSON.parse(vm.runInContext('__run(' + payload + ')', ctx)) }));
} catch (e) { process.stdout.write(JSON.stringify({ ok: false, message: String(e && e.message) })); }
"""
DAYS = ["2026-01-28", "2026-01-29", "2026-01-30", "2026-02-02", "2026-02-03", "2026-02-27", "2026-03-02"]
CLOSES = [100.0, 101.0, 102.0, 110.0, 111.0, 120.0, 108.0]


def run_prelude(source, closes=CLOSES):
    """The chart's own prelude (``prelude.js``, read verbatim: `script_server_lane.prelude`) run in node's vm, as the
    sandbox runs it, over daily bars stamped as the server lane stamps them (`script_server_lane._ms`)."""
    if shutil.which("node") is None:
        pytest.skip("node is not on this host")
    bars = [[c, None if c is None else c + 1, None if c is None else c - 1, c, 1, ssl._ms(d)]
            for d, c in zip(DAYS, closes)]
    payload = json.dumps({"bars": bars, "inputs": {}, "caps": ssl.drawing_caps(), "data": {}})
    done = subprocess.run(["node", "-e", _NODE_RUN], input=json.dumps([ssl.prelude(), source, payload]),
                          capture_output=True, text=True, encoding="utf-8", timeout=60)
    return json.loads(done.stdout)


def test_the_helper_measures_from_the_prior_periods_last_close():
    got = run_prelude("indicator({ outputs: { m: {}, w: {}, y: {} }, compute(bar) { return { m: bar.ta.periodReturn('M'), "
                      "w: bar.ta.periodReturn('W'), y: bar.ta.periodReturn('Y') } } })")
    assert got["ok"] is True, got
    cols = got["out"]["columns"]
    m, w = cols["m"], cols["w"]
    assert m[:3] == [None, None, None]                                  # the chart's first month: no close before it
    assert m[3] == pytest.approx((110 / 102 - 1) * 100) and m[4] == pytest.approx((111 / 102 - 1) * 100)
    assert m[5] == pytest.approx((120 / 102 - 1) * 100)                 # February's whole return, on its last bar
    assert m[6] == pytest.approx((108 / 120 - 1) * 100)
    # CONTROL: the rule F022 used (the month's first close to its last) gives another number for February
    assert abs((120 / 110 - 1) * 100 - m[5]) > 1
    assert w[3] == pytest.approx((110 / 102 - 1) * 100) and w[5] == pytest.approx((120 / 111 - 1) * 100)
    assert cols["y"] == [None] * len(DAYS)


def test_the_helper_answers_the_same_called_only_on_some_bars():
    got = run_prelude("indicator({ outputs: { m: {} }, compute(bar) { return { m: bar.isLast ? bar.ta.periodReturn('M') "
                      ": null } } })")
    assert got["ok"] is True and got["out"]["columns"]["m"][-1] == pytest.approx((108 / 120 - 1) * 100)


def test_a_prior_period_bar_with_no_close_is_walked_past_to_its_last_close():
    # (review of #3852) January's last bar has no close: February is measured from January's last bar that has one
    closes = [100.0, 101.0, None, 110.0, 111.0, 120.0, 108.0]
    got = run_prelude("indicator({ outputs: { m: {} }, compute(bar) { return { m: bar.ta.periodReturn('M') } } })", closes)
    assert got["ok"] is True, got
    m = got["out"]["columns"]["m"]
    assert m[3] == pytest.approx((110 / 101 - 1) * 100) and m[5] == pytest.approx((120 / 101 - 1) * 100)


def test_an_unknown_period_is_refused_by_name():
    got = run_prelude("indicator({ outputs: { m: {} }, compute(bar) { return { m: bar.ta.periodReturn('D') } } })")
    assert got["ok"] is False and "'W', 'M', 'Q' or 'Y'" in got["message"]


# ═══ G2: a repair keeps the measured quantity ════════════════════════════════════════════════════════════════════════

def test_every_repair_of_a_refused_patch_keeps_its_rule():
    told = dconv._browser_repair_turns([{"role": "user", "content": "x"}], {"ops": []}, "marker:refused: up: no")
    said = told[-1]["content"][0]["content"]
    assert dconv.REPAIR_KEEPS_RULE in said and "another way" not in said
    assert "close against the prior close" in dconv.REPAIR_KEEPS_RULE
    assert "REPAIR_KEEPS_RULE" in inspect.getsource(dconv._repair_turns)


RULE_REPLY = "An arrow on each report day where the close is above the prior close."
REACTION = [{"op": "create", "name": "Reaction", "placement": "price",
             "outputs": [{"key": "up", "label": "Close above prior close",
                          "tree": {"type": "op", "name": ">", "args": [S("close"), BACK(S("close"))]}}]}]
WORDS = "the close above the prior close on report days"
JS = ("indicator({ name: 'x', outputs: { up: { type: 'marker' } }, compute(bar) { const p = bar.past('close', 1); "
      "return { up: p !== null && bar.close > p } } })")


def _js_answer(source=JS):
    answer = {"disposition": "script", "name": "x", "source": source, "reply": "Arrows.", "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def test_what_the_refused_patch_measured_is_read_off_its_own_words():
    raw = {"envelope": env(0, REACTION, reply=RULE_REPLY), "errors": ["marker:refused: up: no"]}
    # (review of #3852) the refusal's own words ride along, so a script fixes a real defect rather than keep it
    assert dconv.refused_patch_rule(raw) == (f"{RULE_REPLY} (outputs: Close above prior close) The app refused it for: "
                                             "marker:refused: up: no")
    for bad in (None, "x", {"envelope": "x"}, {"envelope": {"ops": []}}):
        assert dconv.refused_patch_rule(bad) is None
    assert sc.kept_text(None) == "" and sc.kept_text("  ") == ""
    assert RULE_REPLY in sc.kept_text(RULE_REPLY) and "Never measure a different quantity" in sc.kept_text(RULE_REPLY)
    assert "fix that defect and only that" in sc.kept_text(RULE_REPLY)


def test_AT_THE_DOOR_a_script_answering_after_the_refused_patch_builds_its_rule(conv, clean_env, model, lane):
    accepts = ["note.by", "offer", "script", "js"]
    refusal = {"envelope": env(0, REACTION, reply=RULE_REPLY), "errors": ["marker:refused: up: not computed"]}
    client = model([emits(env(0, disposition="unsupported", reply="Not here.")), _js_answer()])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=accepts,
                      browser_refusal=refusal)
    assert r["ok"] is True and r["turn"] == "js" and len(client.calls) == 2
    sent = str(client.calls[1]["messages"][0]["content"])
    assert "UCT's first answer to this request was a formula the app could not apply" in sent and RULE_REPLY in sent
    # CONTROL: the same declined formula turn with no refusal from the app hands the script the member's words alone
    client = model([emits(env(0, disposition="unsupported", reply="Not here.")), _js_answer()])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=accepts)
    assert r["ok"] is True and r["turn"] == "js"
    assert "UCT's first answer to this request" not in str(client.calls[1]["messages"][0]["content"])


# ═══ G3: the prior day from request.security ═════════════════════════════════════════════════════════════════════════

HEAD = '//@version=5\nindicator("Prior day", overlay=true)\n'
OFF = HEAD + 'pdh = request.security(syminfo.tickerid, "D", high[1])\nplot(pdh, "Prior day high")\n'
ON = HEAD + ('pdh = request.security(syminfo.tickerid, "D", high[1], lookahead = barmerge.lookahead_on)\n'
             'plot(pdh, "Prior day high")\n')


def test_the_pine_contract_teaches_the_prior_day_idiom_before_the_recipes():
    c = pa.contract()
    assert "\n17. " + pa.PRIOR_PERIOD_RULE in c and c.count(pa.PRIOR_PERIOD_RULE) == 1
    for piece in ('"D", high[1], lookahead = barmerge.lookahead_on', "two sessions back", "WITHOUT the `[1]`",
                  "This comes before rule 8"):
        assert piece in pa.PRIOR_PERIOD_RULE, piece


@pytest.mark.parametrize("script, chart, found", [
    (OFF, FIVE, 1),
    (OFF, None, 1),                                                     # a chart that does not say its timeframe
    (OFF.replace('"D", high[1])', '"D", [high[1], low[1]])'), FIVE, 1),  # a tuple of past values
    (OFF.replace("high[1])", "high[1], barmerge.gaps_off, barmerge.lookahead_off)"), FIVE, 1),
    (HEAD + 'tf = input.timeframe("D", "TF")\npdh = request.security(syminfo.tickerid, tf, close[2])\nplot(pdh)\n', FIVE, 1),
    (ON, FIVE, 0),                                                      # CONTROL: the idiom
    (OFF.replace("high[1])", "high[1], lookahead = true)"), FIVE, 0),
    (OFF.replace("high[1]", "high"), FIVE, 0),                          # no past value: look-ahead off is the last day
    (OFF, DAILY, 0),                                                    # a daily chart: the request is the identity
    (OFF.replace('"D"', '"W"'), FIVE, 0),                               # weekly and monthly reads are left alone
    (OFF.replace('"D"', '"60"'), FIVE, 0),
    (HEAD + '// pdh = request.security(syminfo.tickerid, "D", high[1])\nplot(close)\n', FIVE, 0),   # a comment
    # (review of #3852, B1) an expression that also reads a bar's own value is never hinted: look-ahead on would read
    # today's forming bar for that part
    (OFF.replace("high[1]", "close - close[1]"), FIVE, 0),
    (OFF.replace("high[1]", "open - close[1]"), FIVE, 0),
    (OFF.replace("high[1]", "(close - close[1]) / close[1] * 100"), FIVE, 0),
    (OFF.replace("high[1]", "ta.sma(close, 3)"), FIVE, 0),
    (OFF.replace("high[1]", "ta.sma(close, 3)[1]"), FIVE, 1),           # a call taken [1] as a whole is a past value
    (OFF.replace("high[1]", "(high[1] + low[1]) / 2"), FIVE, 1),
    # (re-review of #3852, N1) a ta.* built-in that reads the bar unnamed is a bar's own value: never hinted beside a
    # past value; taken back as a whole it is a past value
    (OFF.replace("high[1]", "close[1] + ta.atr(14)"), FIVE, 0),
    (OFF.replace("high[1]", "close[1] - ta.vwap"), FIVE, 0),
    (OFF.replace("high[1]", "close[1] + ta.tr(true)"), FIVE, 0),
    (OFF.replace("high[1]", "ta.obv - close[1]"), FIVE, 0),
    (OFF.replace("high[1]", "ta.mfi(hlc3[1], 14)"), FIVE, 0),
    (OFF.replace("high[1]", "ta.atr(14)[1]"), FIVE, 1),
    (OFF.replace("high[1]", "close[1] + ta.atr(14)[1]"), FIVE, 1),
    # (review of #3852, 8) a look-ahead given through a plain name is read through it
    (HEAD + 'la = barmerge.lookahead_on\npdh = request.security(syminfo.tickerid, "D", high[1], lookahead = la)\nplot(pdh)\n',
     FIVE, 0),
    (HEAD + 'lk = barmerge.lookahead_off\npdh = request.security(syminfo.tickerid, "D", high[1], lookahead = lk)\nplot(pdh)\n',
     FIVE, 1),
    (HEAD + 'pdh = request.security(syminfo.tickerid, "D", high[1], barmerge.gaps_off, la)\nla = barmerge.lookahead_on\nplot(pdh)\n',
     FIVE, 0),                                                          # the positional look-ahead, through a name
])
def test_a_past_daily_value_read_with_look_ahead_off_is_found_by_its_shape(script, chart, found):
    assert len(pa.lookahead_problems(script, chart)) == found


def test_the_repair_names_the_read_and_the_idiom():
    said = pa.lookahead_repair(pa.lookahead_problems(OFF, FIVE))
    assert said.startswith("[script:lookahead] ") and 'request.security(syminfo.tickerid,"D",high[1])' in said
    for piece in ("`[1]` reads 2 days back, not 1", "lookahead = barmerge.lookahead_on", "each offset kept",
                  "return the script unchanged", "Change nothing else"):
        assert piece in said, piece
    # (review of #3852, 7) the offset as written, never a hard-coded one
    two = pa.lookahead_problems(OFF.replace("high[1]", "close[2]"), FIVE)
    assert two[0]["offsets"] == [2] and "`[2]` reads 3 days back, not 2" in pa.lookahead_repair(two)
    assert "reads 2 days back" not in pa.lookahead_repair(two)


def _writes(pine):
    answer = {"disposition": "script", "reply": "Prior day lines.", "name": "Prior day", "pine": pine}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def _turn(conv, chart):
    return sc.script_turn("prior day high line with a label", user_id="u1", chart=chart, cap_usd=5.0, calls=[],
                          revision=0, contract=conv.PATCH_CONTRACT)


def test_AT_THE_LANE_the_read_is_sent_back_once_and_the_idiom_is_the_answer(conv, clean_env, model, lane):
    client = model([_writes(OFF), _writes(ON)])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and len(client.calls) == 2 and r["script"]["pine"] == ON
    told = client.calls[1]["messages"][-1]["content"][0]
    assert told["is_error"] is True and told["content"].startswith("[script:lookahead] ")


def test_a_SOFT_hint_the_second_answer_is_kept_and_a_daily_chart_is_never_asked(conv, clean_env, model, lane):
    client = model([_writes(OFF), _writes(OFF)])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and len(client.calls) == 2 and r["script"]["pine"] == OFF       # kept, never refused
    client = model([_writes(ON)])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and len(client.calls) == 1                                      # CONTROL: the idiom


def test_a_repair_that_declines_ships_the_valid_first_script(conv, clean_env, model, lane):
    # (review of #3852, B2) the hint's repair failing never costs the member the script they were about to get
    declined = {"disposition": "unsupported", "reply": "I cannot do that."}
    client = model([_writes(OFF), _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=declined)],
                                     stop_reason="tool_use", usage=_B(input_tokens=900, output_tokens=400))])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and len(client.calls) == 2 and r["script"]["pine"] == OFF
    # and a broken second answer ships it too
    client = model([_writes(OFF), _writes(OFF.replace("version=5", "version=6"))])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and r["script"]["pine"] == OFF


def test_an_edit_never_hints_a_read_the_members_script_already_held(conv, clean_env, model, lane):
    # (review of #3852, 5) only a read the answer INTRODUCED is hinted
    prior = {"lane": "pine", "source": OFF, "name": "Prior day"}
    retitled = OFF.replace('"Prior day high"', '"PDH"')
    client = model([_writes(retitled)])
    r = sc.script_turn("call the line PDH", user_id="u1", chart=FIVE, cap_usd=5.0, calls=[], revision=0,
                       contract=conv.PATCH_CONTRACT, prior=prior)
    assert r["ok"] is True and len(client.calls) == 1 and r["script"]["pine"] == retitled
    # CONTROL: the same edit that ADDS such a read is hinted once
    added = retitled + 'pdl = request.security(syminfo.tickerid, "D", low[1])\nplot(pdl, "PDL")\n'
    client = model([_writes(added), _writes(added)])
    r = sc.script_turn("add the prior day low", user_id="u1", chart=FIVE, cap_usd=5.0, calls=[], revision=0,
                       contract=conv.PATCH_CONTRACT, prior=prior)
    assert r["ok"] is True and len(client.calls) == 2
    assert client.calls[1]["messages"][-1]["content"][0]["content"].startswith("[script:lookahead] ")


def test_the_hint_is_ONE_even_when_the_turn_could_afford_more(conv, clean_env, model, lane, monkeypatch):
    """With two calls a turn the call limit alone stops a second hint, so the one-hint guard needs a third call to be
    shown: a second answer that still reads two sessions back is KEPT, not sent back again."""
    monkeypatch.setattr(sc, "MAX_SCRIPT_CALLS", 3)
    client = model([_writes(OFF), _writes(OFF), _writes(ON)])
    r = _turn(conv, FIVE)
    assert r["ok"] is True and len(client.calls) == 2 and r["script"]["pine"] == OFF
