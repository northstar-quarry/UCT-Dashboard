"""⭐⭐⭐ (2026-12-31) `bar.intrabars('5', src)` on the server: the minutes inside each bar, by the browser's rule (one table of cases,
``jsLaneMinuteIntrabars.test.js`` holds the same), supplied to the door's own check; the rules a request is written by; and a
quoted name that no longer breaks a reply in two. ⚰️ Each of these had failed in use."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import data_catalogue as cat
from api.services import data_registry, js_examples
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

T = json.loads((Path(__file__).parent / "fixtures" / "js_minute_intrabars.json").read_text(encoding="utf-8"))
SRC = """indicator({ name: 'c', timeframes: ['5'], outputs: { n: { type: 'line' }, first: { type: 'line' } },
  compute(bar) { const v = bar.intrabars('5', 'volume'), m = bar.intrabars('5', 'minute'); let s = 0
    for (let i = 0; i < v.length; i++) if (m[i] < 630) s += v[i]
    return { n: v.length, first: v.length ? s : null } } })"""


@pytest.mark.parametrize("c", T["cases"], ids=lambda c: f"{c['chart']}-{c['code']}-{c['field']}-{c['extended']}")
def test_THE_TABLE_BOTH_SIDES_HOLD(c):
    got = ssl.minute_intrabar_column(T["charts"][c["chart"]], T["rows"], c["chart"].rstrip("x"), c["code"], c["field"], c["extended"])
    assert got == c["want"]


def test_THE_KEYS_ARE_THE_BROWSERS():
    assert ssl.parse_read_key("|5|minute[]") == {"base": "|5|close", "sym": "", "tf": "5", "field": "minute", "back": 0, "intrabars": True}
    assert ssl.parse_read_key("|5|high[x]")["extended"] is True
    for k in ("SPY|5|close[]", "|D|close[x]", "|D|minute[]", "|10|close[]", "|5|hl2[]", "|5|close[]|1"):
        assert ssl.parse_read_key(k) is None, k
    assert data_registry.check_timeframe("1").code is None and data_registry.check_timeframe("3").code is not None


def held(sym, tf, cap):
    return list(T["rows"])[-cap:] if tf == "5" else []


@pytest.fixture(autouse=True)
def few_days_are_enough(monkeypatch, request):
    """The shared table holds three sessions; how many days a check needs has its own test."""
    if "HISTORY" not in request.node.name:
        monkeypatch.setattr(dsv, "MINUTE_DAYS_NEEDED", {})


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_CHECK_RUNS_A_DAILY_BUILD_ON_ITS_MINUTES(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", held)
    out = ssl.run(SRC, T["charts"]["D"], **dsv.js_supply(SRC, "XOM", "D")(T["charts"]["D"]))["columns"]
    want = next(c["want"] for c in T["cases"] if (c["chart"], c["code"], c["field"], c["extended"]) == ("D", "5", "minute", False))
    assert out["n"] == [len(x) for x in want]
    assert out["first"][0] is None and out["first"][3] == sum(r["v"] for r in T["rows"][-9:-4])      # 09:30, 09:35, 09:50, 09:55, 10:00
    # none held: the check says it did not run, it never answers "no value on any bar"
    monkeypatch.setattr(dsv, "read_history", lambda *a: [])
    assert dsv.js_supply(SRC, "XOM", "D") is None


def test_ON_TOO_LITTLE_HISTORY_THE_CHECK_SAYS_NOTHING(monkeypatch):
    """⚰️ A right 20-day average "has no value on any bar", said from a store that held 15 days of minutes."""
    day = lambda n: [{"t": 1_790_000_000 + i * 86400, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(n + 1)]
    for tf, need in dsv.MINUTE_DAYS_NEEDED.items():
        monkeypatch.setattr(dsv, "read_history", lambda *a, n=need: day(n - 1))
        assert dsv.minutes_held("XOM", tf, ["5"]) is None and dsv.js_supply(SRC, "XOM", tf) is None, tf
        monkeypatch.setattr(dsv, "read_history", lambda *a, n=need: day(n))
        assert len(dsv.minutes_held("XOM", tf, ["15", "30"])["15"]) == need + 1, tf


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_ONE_MINUTE_BARS_INSIDE_A_CHART_IN_MINUTES_ARE_NOT_TAKEN_FOR_A_HIGHER_TIMEFRAME(monkeypatch):
    ones = [{**r, "t": r["t"] + 60 * i} for r in T["rows"] for i in range(5)]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: ones if tf == "1" else [])
    source, rows = SRC.replace("'5'", "'1'"), [dict(r) for r in T["rows"] if r["v"] in (1016, 1017)]      # 11-30, 09:30 and 09:35
    out = ssl.run(source, rows, **dsv.js_supply(source, "XOM", "5")(rows))["columns"]
    assert out["n"] == [5, 5]


def test_THE_REPLY_NEVER_DENIES_THE_PREMARKET_IT_DREW():
    from api.services import definition_conversation as dc
    ask = "show the premarket high for every day on the daily chart"
    built = lambda src: {"ok": True, "turn": "js", "reply": "Drawn.", "script": {"source": src}}
    inside = built("const h = bar.intrabars('5', 'high', { extended: true })")
    assert dc.with_served_where_said(inside, ask)["reply"] == "Drawn."
    for other in ("bar.session.minute < 570", "bar.intrabars('5', 'high')"):
        assert "Not included: pre-market" in dc.with_served_where_said(built(other), ask)["reply"], other


def test_A_BUILD_THAT_READS_INSIDE_ITS_BARS_IS_NOT_SENT_BACK():
    daily = {"sym": "XOM", "tf": "D"}
    assert sjs.timeframe_problem(SRC, daily) is None
    assert sjs.timeframe_problem("indicator({ timeframes: ['5'], compute(bar) { return { a: bar.intrabars(bar.input.tf, 'close') } } })", daily) is None
    for body in ("bar.tf('5', 'close')", "bar.tfTa('5', 'atr', 14) + bar.intrabars('5', 'close').length"):
        said = sjs.timeframe_problem("indicator({ timeframes: ['5'], compute(bar) { return { a: %s } } })" % body, daily)
        assert said and "below this chart" in said, body


@pytest.mark.parametrize("ask", ["an estimated footprint of the last few days", "volume delta for each day",
                                 "mark the first hour's volume on my daily chart", "premarket high of each day on the daily chart",
                                 "opening range breakout on the daily", "cumulative delta from the 5 minute bars"])
def test_THE_WORDS_THAT_HAND_THE_TOOL_OVER(ask):
    assert "intrabars" in sjs.gated_tools(ask)


@pytest.mark.parametrize("ask", ["20 day moving average", "option gamma and delta for a call expiring next month", "rsi 14 below it", "weekly pivots"])
def test_AND_THE_WORDS_THAT_DO_NOT(ask):
    assert "intrabars" not in sjs.gated_tools(ask)


def test_THE_WRITER_IS_TOLD_THE_MEMBERS_OWN_WAY_COMES_FIRST():
    note = cat.impossible_notes("estimate the buying and selling delta from whether a bar closes up or down")[0]
    assert note["family"] == "order_flow" and "THEIR way" in note["stand_in"] and "bar.intrabars" in note["stand_in"]
    for ask in ("how big will the earnings gap be next time", "forecast the size of the next earnings gap",
                "guess how far it gaps on the next earnings report", "predict the upcoming earnings move"):
        assert ["past reports" in n["stand_in"] for n in cat.impossible_notes(ask) if n["family"] == "future"] == [True], ask
    for ask in ("how big was the last earnings gap", "days until the next earnings date", "the options implied move for next earnings",
                "average of the past earnings gaps", "estimated eps for the next earnings report", "mark every gap over 4%"):
        assert not cat.impossible_notes(ask), ask
    assert "UNLESS the member names how" in cat.STAND_IN_RULE
    contract = sjs.contract() if callable(getattr(sjs, "contract", None)) else (js_examples.EXEMPLARS.parent / "script_lane_contract.md").read_text(encoding="utf-8")
    assert "bar.intrabars('5'" in contract


@pytest.mark.parametrize("code", ssl.intrabar_minutes())
def test_AN_ALERT_AND_A_SCAN_REFUSE_IT_UP_FRONT_EVERY_CODE(code):
    """⚰️ The 1-minute code was let through: an alert on it would have been saved and never fired."""
    from api.services import alert_user_series as aus
    from api.services import scan_definition
    from api.services.screener import scan_script
    source = f"indicator({{ name: 'c', timeframes: ['{code}'], outputs: {{ n: {{}} }}, compute(bar) {{ return {{ n: bar.intrabars('{code}').length > 2 }} }} }})"
    doc = {"id": "u_a0a0a0a0a0a0", "name": "c", "version": 1, "outputs": [{"key": "n", "type": "signal"}],
           "plots": [{"key": "n", "style": "signal"}], "compute": {"kind": "script", "fn": "script:u_a0a0a0a0a0a0", "rev": 1, "source": source, "timeframes": [code]}}
    for asked in (lambda: aus._gate_script_reads(doc, doc["id"]), lambda: aus._script_read_fns(doc["id"], doc)):
        with pytest.raises(aus.AdmissionRefused) as no:
            asked()
        assert no.value.gate == "withheld" and f"bar.intrabars('{code}'" in str(no.value)
    with pytest.raises(scan_definition.ScanRefused) as no:
        scan_script.script_scan_spec(doc)
    assert no.value.gate == "cadence" and f"'{code}'" in str(no.value)


def test_A_NAME_WITH_A_FULL_STOP_NEVER_CUTS_THE_LINE():
    line = "On the last 1499 daily bars, `Heavy volume, est. buying` fired 16 times, most recently 31 Jul."
    got = dsv.whole_names(line)
    assert got == "On the last 1499 daily bars, `Heavy volume, est buying` fired 16 times, most recently 31 Jul."
    assert len(re.split(r"(?<=[.!?])\s+", got)) == 1 and len(re.split(r"(?<=[.!?])\s+", line)) == 2
    assert dsv.whole_names("`v1.5 band` has not fired. Look at it.") == "`v1.5 band` has not fired. Look at it."
    assert dsv.whole_names(None) is None
    facts = {"bars": 1499, "tf": "D", "events": [{"label": "Vol. spike", "count": 2, "on": 2, "last": "31 Jul"}]}
    verdict = dsv.Verdict(ran=True, findings=[], facts=facts) if hasattr(dsv, "Verdict") else None
    assert "`Vol spike`" in (dsv.line_for(verdict) or "")


def test_the_check_reads_only_the_minutes_the_setting_is_on():
    """(2027-01-01) "use 1 minute" is a setting over three: the check waited for bars of all three, and ran for none."""
    from api.services import door_self_verify as dsv
    src = ("indicator({ inputs: { inner: { type: 'choice', options: ['1', '5', '15'], default: '5', label: 'Inside bars' } }, "
           "compute(bar) { return { n: bar.intrabars(bar.input.inner, 'close').length } } })")
    assert dsv.minutes_chosen(src, ["1", "5", "15"]) == ["5"]
    assert dsv.minutes_chosen(src + " // bar.intrabars('15', 'open')", ["1", "5", "15"]) == ["5", "15"]
    # CONTROL: a call that does not say reads every one declared, as before
    assert dsv.minutes_chosen(src.replace("bar.input.inner", "pick(bar)"), ["1", "5", "15"]) == ["1", "5", "15"]
