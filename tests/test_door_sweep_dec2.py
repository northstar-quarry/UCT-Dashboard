"""THE CREATE INDICATOR DOOR, CAPABILITY SWEEP OF 2026-12-02 (first 20 items, prod bbd5335929).

Each rail fails on the door the sweep measured and passes now. No paid call is made (the scripted stub of
``test_p2_truth_server``) and no prod reply is stored: every tree and sentence below is hand-written in the shape the
sweep recorded.

  * T052 / T078: "UCT RS rating line and mark when it crosses above 90" and "alert when uct rs rating crosses above 80"
    were refused at $0 by the built-in's name; a request that USES the built-in's value is built over its formula read
    (EV-FRR-D0), and a request for the built-in itself is still offered it.
  * T148: an earnings label went to the Pine lane (request.earnings, not admitted); the formula lane reads it first.
  * T114: a `self` outside an accum's update is told what `self` is; an opening range over budget is handed the
    once-a-session shape, which every gate accepts and which fires once a session.
  * T072 / T237: "rs rating" no longer opens the benchmark question (UCT's RS Rating compares with nothing), the
    benchmark note and flips ride only on a formula that compares, the turn is told what the door filled in, and a
    read-back that says the member named a symbol they did not is refused.
  * T015: the Stochastic Momentum Index is a checked entry; its signal is ONE EMA of the SMI.
  * T198: an assumption that says "taken on the weekly timeframe" needs a weekly read in its formula.
  * T062: "RS new high before price" fills SPY itself and hands the column's own meaning (no question).
  * T014: "inverse fisher transform" is not the Fisher Transform.
"""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import ast_interpret
from api.services import definition_conversation as dc
from api.services import named_indicators as ni
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


DAILY = {"sym": "AAPL", "tf": "D"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def sym(value, of=None):
    return {"type": "sym", "value": value, "args": [of or S("close")]}


def offset(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, **extra):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": extra.pop("reply", "Built it."), **extra}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def door_notes(r):
    return [a["text"] for a in (r.get("envelope") or {}).get("assumptions") or [] if a.get("by") == "uct"]


# ═══ T052 / T078: a built-in's VALUE is its formula read ═══════════════════════════════════════════════════════════

T052 = "UCT RS rating line and mark when it crosses above 90"
T078 = "alert when uct rs rating crosses above 80"


@pytest.mark.parametrize("words", [T052, T078, "table bottom right: RS rating, last q eps growth, days to cover",
                                   "minervini trend template, use uct's rs rating >= 70 for the rs rule"])
def test_THE_FINDING_T052_T078_a_rule_on_the_rs_rating_goes_on_over_its_read(words):
    got = dc.understand_turn(words, DAILY)
    assert got["refusal"] is None, got["refusal"]
    assert [e["id"] for e in got["built_in_reads"]] == ["rs_rating"] and got["own_words"] == []
    term = next(t for t in got["notes"]["matched_terms"] if t.get("entry") == "rs_rating")
    assert "EV-FRR-D0" in term["rule"] and term["rule"] == dc.BUILT_IN_READ_RULE.format(read="EV-FRR-D0")


@pytest.mark.parametrize("words", ["add the uct rs rating", "UCT RS rating line", "Plot the RS Rating under the chart",
                                   "show the rs rating over 252 bars"])
def test_CONTROL_the_built_in_itself_is_still_offered_by_name(words):
    got = dc.understand_turn(words, DAILY)
    assert got["refusal"] is not None and got["refusal"]["gate"] == dc.NAMED_BUILT_IN_GATE, words
    assert got["built_in"]["id"] == "rs_rating"


def test_CONTROL_another_publishers_number_and_the_members_own_rule_are_unchanged():
    ibd = dc.understand_turn("alert when IBD rs rating crosses 90", DAILY)
    assert ibd["refusal"]["reason"].startswith("IBD's RS Rating is IBD's own")
    own = dc.understand_turn("rs rating: the close divided by SPY over 252 bars", DAILY)
    assert own["refusal"] is None and [e["id"] for e in own["own_words"]] == ["rs_rating"]


def test_the_read_is_the_vocabularys_and_a_read_it_stops_serving_falls_back_closed(monkeypatch):
    rs = ni.entry("rs_rating")
    assert ni.formula_read(rs) == "EV-FRR-D0" and "EV-FRR-D0" in dc.formula_data_reads()
    monkeypatch.setattr(dc, "formula_data_reads", lambda: {})
    assert ni.formula_read(rs) is None
    assert dc.understand_turn(T078, DAILY)["refusal"]["gate"] == dc.NAMED_BUILT_IN_GATE


CROSS_90 = patch(create([{"key": "rating", "label": "UCT RS Rating", "tree": sym("EV-FRR-D0")},
                         {"key": "up", "label": "Crosses above 90", "tree": call("crossOver", sym("EV-FRR-D0"), N(90))}],
                        placement="pane"),
                 assumptions=[{"text": "UCT's RS Rating history begins 2026-11-29; earlier bars are blank."}])
STAND_IN = patch(create([{"key": "rating", "label": "RS", "tree": op("/", S("close"), sym("SPY"))}], placement="pane"))


def test_AT_THE_DOOR_T052_builds_over_the_read_in_one_call_and_says_so(conv, clean_env, model):
    client = model([emits(CROSS_90)])
    r = conv.converse(T052, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert any("(EV-FRR-D0)" in n for n in door_notes(r))
    assert "flips" not in r and "standard" not in r              # T237: no benchmark rides on a read of the rating


def test_THE_GATE_a_stand_in_for_the_rating_is_refused_with_the_read_as_its_repair():
    reads = [ni.entry("rs_rating")]
    got = refused_by(dc.check_built_in_reads, STAND_IN, reads)
    assert got is not None and got.gate == dc.BUILT_IN_READ_GATE and "sym('EV-FRR-D0', close)" in got.detail
    assert refused_by(dc.check_built_in_reads, CROSS_90, reads) is None
    assert dc.BUILT_IN_READ_GATE in dc.REFUSALS


# ═══ T148: an earnings event goes to the formula lane first ════════════════════════════════════════════════════════

def lane(monkeypatch, order):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: True)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or {
        "ok": True, "turn": "script", "disposition": "answer", "reply": "A script."})
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or {"ok": False, "gate": "js:unsupported"})


def route(message, formula):
    return dc._with_script_lane(formula, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=DAILY, cap_usd=1.0, calls=[], trace={}, admin=True, accepts=["script", "js"],
                                script_refusal=None, cancelled=None)


T148 = "label the session after each earnings report with the gap %"


def test_THE_FINDING_T148_an_earnings_label_goes_to_the_FORMULA_lane_first(monkeypatch):
    order = []
    lane(monkeypatch, order)
    assert sc.wants_script(T148) and dc.asks_an_event_read(T148, DAILY)       # ("label" sent it to Pine before)

    def formula():
        order.append("formula")
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Labelled EV-FRG-D0."}
    assert route(T148, formula)["turn"] == "patch" and order == ["formula"]


def test_CONTROL_a_label_with_no_event_still_goes_to_the_script_lane(monkeypatch):
    order = []
    lane(monkeypatch, order)
    assert not dc.asks_an_event_read("label each pivot high", DAILY)
    route("label each pivot high", lambda: order.append("formula") or {"ok": True, "disposition": "change"})
    assert order == ["pine"]


# ═══ T114: `self` and the opening range ════════════════════════════════════════════════════════════════════════════

ORH = call("openingRangeHigh", N(15))
RUN_MAX = call("accum", S("close"), op("?:", S("sessionfirst"), S("close"), call("max", S("self"), S("close"))), N(300))
FIRST_BREAK = op("&&", op(">", S("close"), ORH), op("||", S("sessionfirst"), op("<=", offset(1, RUN_MAX), ORH)))


def test_THE_FINDING_T114_self_outside_an_accum_is_told_what_self_is():
    five_args = call("accum", N(0), S("sessionfirst"), N(0),
                     op("?:", op(">", S("close"), ORH), op("+", S("self"), N(1)), S("self")), N(300))
    got = refused_by(dc._check_tree, "longBreak", op("==", five_args, N(0)))
    assert got is not None and got.gate == "schema:name" and dc.SELF_REPAIR in got.detail
    # CONTROL: any other unknown name keeps the vocabulary's own sentence
    other = refused_by(dc._check_tree, "x", op(">", S("closez"), N(1)))
    assert other.gate == "schema:name" and dc.SELF_REPAIR not in other.detail


def test_THE_FINDING_T114_an_opening_range_over_budget_is_handed_the_once_a_session_shape():
    # E1b (2026-12-02): beside a running value (the recurrence class) an opening range spends the whole
    # lookback budget; without one (the reach class) the same wrap fits, so the case carries one
    wrapped = op("&&", op("<=", call("barssince", S("sessionfirst"), N(500)),
                         call("barssince", op(">", offset(1, S("close")), offset(1, ORH)), N(500))),
                 op(">=", call("accum", S("close"), S("self"), N(1)), N(0)))
    got = refused_by(dc._check_tree, "longBreak", wrapped)
    assert got.gate == "budget:lookback" and dc.OPENING_RANGE_ONCE_RULE in got.detail
    # CONTROL: a lookback refusal with no opening range in it is not handed the shape
    plain = refused_by(dc._check_tree, "x", call("sma", S("close"), N(5000)))
    assert plain.gate == "budget:lookback" and dc.OPENING_RANGE_ONCE_RULE not in plain.detail
    assert dc.OPENING_RANGE_ONCE_RULE in dc.system_prompt()


def _sessions(n_days, last):
    bars, day, done = [], dt.datetime(2026, 10, 1, 13, 30, tzinfo=dt.timezone.utc), 0
    while done < n_days:
        if day.weekday() < 5:
            for i in range(78):
                c = (last[i] if i < len(last) else 10.0) if done == n_days - 1 else 10 + (i % 7) * 0.1
                t = int((day + dt.timedelta(minutes=5 * i)).timestamp())
                bars.append({"t": t, "o": c, "h": c + (0.1 if i < 3 else 0), "l": c - 0.1, "c": c, "v": 100})
            done += 1
        day += dt.timedelta(days=1)
    return bars


def test_the_once_a_session_shape_passes_every_gate_and_fires_once_a_session():
    dc._check_tree("first", FIRST_BREAK)                                   # schema, budget, running value, repaint
    bars = _sessions(8, [10, 10.5, 10.2, 10.8, 11, 10.9, 11.2, 10.4, 11.5])
    got = ast_interpret.interpret(FIRST_BREAK, bars, {}, None, None, {"tf": "5"})
    fires = [i for i, v in enumerate(got) if v]
    assert len(bars) == 8 * 78 and [i - 7 * 78 for i in fires if i >= 7 * 78] == [3]   # the 10.8 close, and only it
    sessions = [sum(1 for v in got[s * 78:(s + 1) * 78] if v) for s in range(4, 8)]     # (after the 300-bar warm-up)
    assert sessions == [1, 1, 1, 1]


def _extended_sessions(n_days, spike_day):
    """5-minute bars from 04:00 to 15:55 New York (66 premarket bars, then 78 regular ones), October (UTC-4). On
    ``spike_day`` a premarket close (12) sits above that session's opening range, and the 10:00 bar breaks it (11)."""
    bars, day, done = [], dt.datetime(2026, 10, 1, 8, 0, tzinfo=dt.timezone.utc), 0
    while done < n_days:
        if day.weekday() < 5:
            for i in range(144):
                c = 10.0
                if done == spike_day and i == 30:
                    c = 12.0                                         # 06:30 premarket
                if done == spike_day and i == 72:
                    c = 11.0                                         # 10:00, after the 15-minute range
                t = int((day + dt.timedelta(minutes=5 * i)).timestamp())
                bars.append({"t": t, "o": c, "h": c + 0.05, "l": c - 0.05, "c": c, "v": 100})
            done += 1
        day += dt.timedelta(days=1)
    return bars


def _first_break(first):
    run = call("accum", S("close"), op("?:", S(first), S("close"), call("max", S("self"), S("close"))), N(300))
    brk = op("&&", op(">", S("close"), ORH), op("||", S(first), op("<=", offset(1, run), ORH)))
    return op("&&", S("regularhours"), brk) if first == "regularfirst" else brk


@pytest.mark.parametrize("lane,spelled,never", [
    ("formula", "`regularfirst`", "`sessionfirst`"),
    ("script", "`session.isfirstbar_regular`", "`ta.change(time(\"D\"))`"),
    ("js", "`bar.session.regular`", "`bar.session.isNew`"),
])
def test_THE_RULE_ORB_every_lane_starts_the_session_at_0930_unless_premarket_is_asked(lane, spelled, never):
    """(2026-12-10, local rig) opening-range and first-hour builds counted from 04:00 on bars with premarket."""
    from api.services import door_build_rules as rules
    said = rules.regular_session_rule(lane)
    assert "09:30" in said and "premarket" in said and spelled in said and never in said
    assert said in rules.text(lane)
    prompt = {"formula": lambda: dc.system_prompt(), "script": lambda: sc.system_blocks()[0]["text"],
              "js": lambda: sjs.system_blocks()[0]["text"]}[lane]()
    assert said in prompt


def test_THE_FINDING_ORB_the_once_a_session_shape_counts_from_the_0930_bar_on_extended_hours():
    """(2026-12-10, local rig) On bars with premarket, `sessionfirst` is the 04:00 bar: a premarket close above the
    opening range hid the session's first break. The shape the door hands over starts at `regularfirst` (09:30)."""
    rule = dc.OPENING_RANGE_ONCE_RULE
    assert "regularhours && close > openingRangeHigh(N) && (regularfirst ||" in rule and "sessionfirst" not in rule
    bars = _extended_sessions(6, spike_day=5)
    last = range(5 * 144, 6 * 144)
    dc._check_tree("first", _first_break("regularfirst"))
    good = ast_interpret.interpret(_first_break("regularfirst"), bars, {}, None, None, {"tf": "5"})
    assert [i - 5 * 144 for i in last if good[i]] == [72]                # the 10:00 break, and only it
    # CONTROL: counted from the calendar day's first bar (04:00), the arrow lands on the premarket spike and the
    # session's own 10:00 break is hidden
    old = ast_interpret.interpret(_first_break("sessionfirst"), bars, {}, None, None, {"tf": "5"})
    assert [i - 5 * 144 for i in last if old[i]] == [30]


# ═══ T072 / T237 / T062: the benchmark the door fills ══════════════════════════════════════════════════════════════

T072 = "table bottom right: RS rating, last q eps growth, days to earnings, days to cover"
T072_ENV = patch(create([{"key": "rsRating", "label": "UCT RS Rating", "tree": sym("EV-FRR-D0")},
                         {"key": "daysToCover", "label": "Days to cover", "tree": sym("EV-FDC-D0")}]),
                 assumptions=[{"text": "Every figure is read on SPY, not the charted symbol, because you named SPY."}])


@pytest.mark.parametrize("words", [T072, "minervini trend template, use uct's rs rating >= 70 for the rs rule"])
def test_THE_FINDING_T072_T237_the_rs_rating_opens_no_benchmark(words):
    understood = dc.understand_turn(words, DAILY)
    assert "benchmark" not in dc.open_questions(understood)
    assert dc.standard_defaults(words, understood, empty_view(0), DAILY)[2] == []


def test_THE_FINDING_T072_a_read_back_that_says_the_member_named_SPY_is_refused():
    got = refused_by(dc.check_named_not_said, T072_ENV, T072, empty_view(0))
    assert got is not None and got.gate == "envelope:named-not-said" and "SPY" in got.detail
    assert dc.named_claims("the IWM you named") == ["IWM"] and dc.named_claims("You asked for QQQ.") == ["QQQ"]
    assert dc.named_claims("you named it") == [] and dc.named_claims("Comparing with QQQ, as you chose before.") == []
    # CONTROL: a member who did name it may be told so
    assert refused_by(dc.check_named_not_said, T072_ENV, T072 + " for SPY", empty_view(0)) is None


def test_the_benchmark_note_and_flips_ride_only_on_a_formula_that_compares():
    used = [("benchmark", "S&P 500 (SPY)"), ("average_kind", "Simple")]
    assert dc.choices_read(used, T072_ENV) == [("average_kind", "Simple")]
    ratio = patch(create([{"key": "rs", "tree": op("/", S("close"), sym("SPY"))}]))
    assert dc.choices_read(used, ratio) == used
    assert dc.choices_read(used, patch(create([{"key": "b", "tree": S("beta")}]))) == used
    assert dc.choices_read(used, {"disposition": "change", "ops": []}) == used          # nothing to judge by


T062 = "RS new high before price on the WEEKLY, show the dots on the daily"


def test_THE_FINDING_T062_the_rs_new_high_column_fills_SPY_and_hands_its_meaning():
    understood = dc.understand_turn(T062, DAILY)
    term = next(t for t in understood["notes"]["matched_terms"] if t.get("entry") == "rs_nh_before_price")
    assert "52-week high" in term["house_meaning"] and term["rule"] == dc.RS_LINE_MEANING_RULE
    message, again, used = dc.standard_defaults(T062, understood, empty_view(0), DAILY)
    assert [u[0] for u in used] == ["benchmark"] and dc.door_question(again, empty_view(0)) is None
    filled = dc.door_filled_notes([], used)
    assert filled and filled[0]["choice"] == "S&P 500 (SPY)" and filled[0]["rule"] == dc.DOOR_FILLED_RULE


def test_the_rs_line_meanings_are_the_screeners_own_with_the_benchmark_said():
    import json
    import pathlib
    book = json.loads((pathlib.Path(__file__).resolve().parents[1] / "api" / "data" / "canonical_address_book.json")
                      .read_text(encoding="utf-8"))["metrics"]
    for column, said in dc.RS_LINE_MEANINGS.items():
        theirs = book[column]["sentence"]
        assert "RS line" in theirs and "close over SPY's" in said, column
        for fact in ("52-week", "2 %", "0.5 %", "21-day EMA", "a tie counts", "leading price", "red day"):
            assert (fact in theirs) == (fact in said), (column, fact)


def test_AT_THE_DOOR_T062_the_turn_is_told_what_the_door_filled_in(conv, clean_env, model):
    rs = op("/", S("close"), sym("SPY"))
    lead = op("&&", op(">", rs, offset(1, call("highest", rs, N(252)))),
              op("<", S("close"), op("*", N(0.98), offset(1, call("highest", S("high"), N(252))))))
    client = model([emits(patch(create([{"key": "lead", "label": "RS new high before price", "tree": lead}])))])
    r = conv.converse(T062, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    sent = client.calls[0]["messages"][0]["content"]
    text = sent if isinstance(sent, str) else " ".join(b.get("text", "") for b in sent if isinstance(b, dict))
    assert '"door_filled"' in text and r.get("standard") == ["benchmark"]
    assert any("SPY" in n for n in door_notes(r))


# ═══ T015: the Stochastic Momentum Index ═══════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T015_the_smi_is_a_checked_entry_and_its_signal_is_ONE_ema():
    e = ni.entry("stochastic_momentum_index")
    assert e is not None and ni.passes(e) and [p["default"] for p in e["params"]] == [10, 3, 3]
    smi, signal = (o["tree"] for o in e["outputs"])
    assert signal == call("ema", smi, N(3))                                  # never ema(ema(smi, 3), 3)
    got = dc.understand_turn("SMI stochastic momentum index 10 3 3", DAILY)
    assert [x["id"] for x in got["named"]] == ["stochastic_momentum_index"]
    # the turn is handed the checked trees, the single-EMA signal among them
    term = next(t for t in got["notes"]["matched_terms"] if t.get("entry") == "stochastic_momentum_index")
    assert [o["tree"] for o in term["outputs"]] == [smi, signal] and term["rule"] == dc.NAMED_RULE
    # CONTROL: a patch that holds neither line is refused with the checked formula as its repair
    stoch = patch(create([{"key": "k", "tree": call("stoch", S("high"), S("low"), S("close"), N(10))}], placement="pane"))
    assert refused_by(dc.check_named, stoch, empty_view(0), [e]).gate == dc.NAMED_GATE


# ═══ T198: an assumption's timeframe is one its formula reads ══════════════════════════════════════════════════════

CLAIMS = sym("EV-FIC-D0")
T198_SAID = ("The 4-week average is the average of the last 4 weekly claims releases, taken on the weekly timeframe "
             "(on a weekly chart each bar is one release).")


def test_THE_FINDING_T198_taken_on_the_weekly_timeframe_needs_a_weekly_read():
    swept = patch(create([{"key": "avg4", "tree": call("sma", CLAIMS, N(4))}], placement="pane"),
                  assumptions=[{"text": T198_SAID, "slot": "avg4#1"}])
    got = refused_by(dc.check_timeframe_claims, swept, DAILY)
    assert got is not None and got.gate == "envelope:timeframe-claim" and "RELEASES" in got.detail
    # the shape the instructions teach: the average of the last 4 RELEASES, which every gate accepts
    def last_4_releases(x):
        release = op("!=", x, offset(1, x))
        return op("/", op("+", op("+", call("valuewhenOccurrence", release, x, N(0)),
                                   call("valuewhenOccurrence", release, x, N(1))),
                          op("+", call("valuewhenOccurrence", release, x, N(2)),
                             call("valuewhenOccurrence", release, x, N(3)))), N(4))
    last4 = last_4_releases(CLAIMS)
    dc._check_tree("avg4", last4)
    # (the server's evaluator does not compute a data read; the same shape over a carried series shows the values)
    bars = [{"t": i, "o": 1, "h": 1, "l": 1, "c": 200.0 + 10 * (i // 5), "v": 1} for i in range(30)]   # weekly, carried
    got_avg = ast_interpret.interpret(last_4_releases(S("close")), bars, {}, None, None, {})
    assert got_avg[-1] == pytest.approx((250 + 240 + 230 + 220) / 4)         # 4 releases, not 4 sessions of one
    assert ast_interpret.interpret(call("sma", S("close"), N(4)), bars, {}, None, None, {})[-1] == 250   # the sweep's
    said = patch(create([{"key": "avg4", "tree": last4}], placement="pane"),
                 assumptions=[{"text": "The average of the last 4 weekly releases, each on its release session."}])
    assert refused_by(dc.check_timeframe_claims, said, DAILY) is None
    weekly_read = patch(create([{"key": "avg4", "tree": {"type": "tf", "value": "W", "args": [call("sma", S("close"), N(4))]}}]),
                        assumptions=[{"text": T198_SAID, "slot": "avg4#1"}])
    assert refused_by(dc.check_timeframe_claims, weekly_read, DAILY) is None  # a weekly read in its formula holds it
    # CONTROL: on a weekly chart the chart's own bars are weekly; "on a weekly chart" claims nothing of the formula
    assert refused_by(dc.check_timeframe_claims, swept, {"sym": "AAPL", "tf": "W"}) is None
    plain = patch(create([{"key": "a", "tree": CLAIMS}]), assumptions=[{"text": "Use it on a weekly chart."}])
    assert refused_by(dc.check_timeframe_claims, plain, DAILY) is None
    assert dc.RELEASE_AVERAGE_RULE in dc.system_prompt()


# ═══ T014: a modifier makes another indicator ══════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T014_inverse_fisher_is_not_the_fisher_transform():
    got = dc.understand_turn("inverse fisher transform of rsi (the vervoort one)", DAILY)
    assert got["named"] == [] and got["notes"]["modified_names"][0]["not"] == "Fisher Transform"
    assert got["notes"]["modified_names"][0]["rule"] == dc.MODIFIED_NAME_RULE


@pytest.mark.parametrize("words, entry", [("fisher transform 10", "fisher_transform"),
                                          ("add the kaufman adaptive moving average", "kaufman_adaptive_moving_average")])
def test_CONTROL_the_plain_name_and_a_name_that_holds_the_word_still_match(words, entry):
    assert [e["id"] for e in dc.understand_turn(words, DAILY)["named"]] == [entry]


# ═══ ITEM 7 (owner ruling 2026-12-02): VIX spot is a formula read, from the VIX chart's own bars ═══════════════════

from api import index_bars                                            # noqa: E402
from api.routers import bars as bars_router                           # noqa: E402
from api.services import conversation_preflight                       # noqa: E402
from api.services import data_catalogue                               # noqa: E402
from api.services import formula_data_reads_uct                       # noqa: E402
from tests.test_index_developing_bar import DAILY as IDX_DAILY, IN_SESSION, TODAY_5M, env as idx_env  # noqa: E402,F401


def test_VIX_the_formula_read_is_served_exactly_the_bars_of_the_vix_chart(idx_env, monkeypatch):
    import orjson
    from api.services.market_indicators import series as mi_series
    asked = []
    monkeypatch.setattr(bars_router, "fetch_index_bars",
                        lambda t, tf, n, s: asked.append(t) or {"ticker": t, "tf": tf, "bars": list(IDX_DAILY)})
    monkeypatch.setattr(mi_series, "build_bars", lambda *a, **k: (_ for _ in ()).throw(AssertionError("2nd producer")))
    idx_env.pin(IN_SESSION)
    idx_env.seed("VIX", "5", TODAY_5M, saved_at=IN_SESSION - 60)
    chart = orjson.loads(bars_router.serve_bars("VIX", tf="D", bars=600, since="", to="").body)
    for spelling in ("CBOE:VIX", "^VIX", "cboe:vix"):
        read = orjson.loads(bars_router.serve_bars(spelling, tf="D", bars=600, since="", to="").body)
        assert read["bars"] == chart["bars"] and read["bars"], spelling
    assert asked == ["VIX"] * 4                                     # one producer, the chart's own
    assert index_bars.index_alias("CBOE:VVIX") == "CBOE:VVIX"         # (only VIX spot is aliased)


def test_VIX_is_in_the_vocabulary_generated_from_its_own_source():
    reads = {r["ticker"]: r for r in formula_data_reads_uct.derive()}
    assert reads["CBOE:VIX"] == formula_data_reads_uct.VIX_SPOT_READ and reads["CBOE:VIX"]["venue"] == "bars"
    assert dc.formula_data_reads()["CBOE:VIX"]["charts"] == ["D", "M"]  # (lane D1: placed by session date; no W, see VIX_SPOT_READ)
    assert "CBOE:VIX" in data_catalogue.reads()


@pytest.mark.parametrize("words", ["mark when VIX closes above 30", "shade when the VIX is above 25"])
def test_VIX_a_bare_vix_in_a_request_resolves_to_the_spot_read(words):
    assert conversation_preflight.check(words, DAILY) is None
    got = dc.understand_turn(words, DAILY)
    assert got["refusal"] is None and got["other_sym"] is None
    assert got["notes"]["index_reads"][0]["read"] == "CBOE:VIX"
    # CONTROL: an index the vocabulary does not serve stays ambiguous; VIX futures stay unheld
    # (lane D1: SPX is a read now, INDEX:SPX; XSP is SPX scaled, no read)
    assert conversation_preflight.check("use XSP", DAILY)["gate"] == conversation_preflight.GATE_SYMBOL_AMBIGUOUS
    assert [m["what"] for m in data_catalogue.unheld_markets("vix futures term structure VX1 VX2")] == [
        "vix futures", "VX1", "VX2"]


def test_VIX_a_choice_offering_the_vix_index_itself_is_now_kept():
    ask = {"disposition": "clarify", "ops": [], "questions": [{"id": "q", "text": "Which line?", "choices": [
        "The VIX index itself", "Cboe's VIX 3-month (VIX3M)", "The XSP index itself"]}]}  # (lane D1: SPX is a read now)
    got, dropped = dc.mend_unbuildable_choices(ask)
    assert got["questions"][0]["choices"] == ["The VIX index itself", "Cboe's VIX 3-month (VIX3M)"]
    assert [d["what"] for d in dropped] == ["XSP"]
