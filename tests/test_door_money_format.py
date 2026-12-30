"""(2026-12-25, engine 155) AN AMOUNT OF MONEY IS WRITTEN AS MONEY, AND A SESSION VWAP IS THE ANCHOR 'RTH'.

The chart's JavaScript lane gained a format 'money' for `bar.rows` and `bar.fmt` ($32,010, $12.50, -$1,250) and an anchor
'RTH' for `bar.ta.vwap` / `bar.ta.vwapBands` (the regular session from the 09:30 open, no value outside it). The writer
reads both in its helper table, and its number-format rule stopped putting "dollars" with K / M / B in that lane only:
the other lanes have no 'money' format and read the rule as before. `DOOR_MONEY_FORMAT=off` puts the old rule back.

Every example the writer is told is checked here against the server's own run of the chart's prelude, so a note can
never promise a string the engine does not print. The fixtures are this file's own."""
from __future__ import annotations

import datetime as dt
import json
import re
from zoneinfo import ZoneInfo

import pytest

from api.services import door_build_rules as rules
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
NY = ZoneInfo("America/New_York")
TABLE = ssl.PRELUDE_PATH.parent / "helperTable.json"
DAILY = [{"t": f"2026-03-{i + 2:02d}", "o": 10, "h": 11, "l": 9, "c": 10 + i, "v": 100} for i in range(12)]


def _note(group: str, start: str) -> str:
    doc = json.loads(TABLE.read_text(encoding="utf-8"))
    return next(note for sig, _ret, note in doc[group] if sig.startswith(start))


def _extended_5m(days=(21, 22)):
    """Two New York days of five-minute bars from 04:00 to 20:00 (premarket and after hours included)."""
    out, p = [], 100.0
    for day in days:
        t = dt.datetime(2026, 12, day, 4, 0, tzinfo=NY)
        while t.hour < 20:
            p += 0.1 if (t.minute // 5) % 2 else -0.05
            out.append({"t": int(t.timestamp()), "o": p, "h": p + 0.2, "l": p - 0.2, "c": p + 0.05, "v": 1000 + t.minute})
            t += dt.timedelta(minutes=5)
    return out


def _minute(b):
    t = dt.datetime.fromtimestamp(b["t"], NY)
    return t.hour * 60 + t.minute


# ------------------------------------------------------------------------------------------------ the writer's rule
def test_the_javascript_lane_writes_an_amount_of_money_with_format_money_and_keeps_k_m_b_for_volume(monkeypatch):
    monkeypatch.delenv(rules.MONEY_FORMAT_ENV, raising=False)
    core = rules.js_core_text()
    assert rules.MONEY_FORMAT_RULE in core and rules.NUMBER_FORMAT_RULE not in core
    assert "shares and dollars with K / M / B" not in core
    for piece in ("an amount of money (an account, a profit or loss, a risk, a position's cost or value) with format "
                  "'money' ($32,010, $12.50, -$1,250), never 'big' or '$' added by hand",
                  "a dollar volume and a market cap with K / M / B"):
        assert piece in core, piece
    assert rules.MONEY_FORMAT_RULE in rules.text("js")


def test_CONTROL_the_other_lanes_have_no_money_format_and_read_the_rule_as_before(monkeypatch):
    monkeypatch.delenv(rules.MONEY_FORMAT_ENV, raising=False)
    for lane in ("formula", "script"):
        text = rules.text(lane)
        assert rules.NUMBER_FORMAT_RULE in text and rules.MONEY_FORMAT_RULE not in text and "'money'" not in text


@pytest.mark.parametrize("off", ["off", "0", "false", "no", "OFF"])
def test_KILL_SWITCH_off_the_javascript_lane_reads_the_old_rule(monkeypatch, off):
    monkeypatch.setenv(rules.MONEY_FORMAT_ENV, off)
    core = rules.js_core_text()
    assert rules.NUMBER_FORMAT_RULE in core and rules.MONEY_FORMAT_RULE not in core
    assert rules.text("js").count(rules.NUMBER_FORMAT_RULE) == 1


# ------------------------------------------------------------------------------------------- the helper table's facts
def test_the_helper_table_names_money_for_rows_and_fmt_and_rth_for_both_vwaps():
    assert "'big', 'money' ($32,010, -$1,250)" in _note("bar", "rows(")
    assert "'big', 'money' ($32,010, $12.50)" in _note("bar", "fmt(")
    assert "'RTH' (from the 09:30 open; null outside the regular session)" in _note("ta", "vwap(")
    assert "anchor as in vwap, 'RTH' included" in _note("ta", "vwapBands(")
    # every request reads the rows and vwap notes (they are not gated)
    table = js.helper_table()
    assert "'money' ($32,010, -$1,250)" in table and "'RTH' (from the 09:30 open" in table


@sandbox
def test_the_money_examples_the_writer_reads_are_what_the_engine_prints():
    src = ("indicator({ outputs: { v: { type: 'value' } }, compute(bar) { if (bar.isLast) { "
           "bar.table('f', null, [32010.4, 12.5, -1250].map((v) => [bar.fmt(v, 'money')])); "
           "bar.rows('r', null, [['Account', 32010.4, 'money'], ['Risk', 12.5, 'money'], ['Loss', -1250, 'money'], "
           "['Volume', 1234567, 'big']]) } return { v: 1 } } })")
    out = ssl.run(src, DAILY, raw_drawings=True)
    by_id = {d.get("id"): d for d in out["drawings_raw"]}
    texts = lambda d: [c["props"]["text"] for c in sorted(d["cells"], key=lambda c: (c["row"], c["col"]))]   # noqa: E731
    assert texts(by_id["f"]) == ["$32,010", "$12.50", "-$1,250"]
    assert texts(by_id["r"]) == ["Account", "$32,010", "Risk", "$12.50", "Loss", "-$1,250", "Volume", "1.23M"]
    said = rules.MONEY_FORMAT_RULE + _note("bar", "rows(") + _note("bar", "fmt(")
    for example in re.findall(r"-?\$\d+(?:,\d{3})*(?:\.\d+)?", said):
        assert example in ("$32,010", "$12.50", "-$1,250"), example


@sandbox
def test_the_rth_anchor_the_writer_reads_starts_at_the_open_and_has_no_value_outside_the_session():
    bars = _extended_5m()
    src = ("indicator({ outputs: { r: { type: 'line' }, u: { type: 'line' }, d: { type: 'line' } }, compute(bar) { "
           "return { r: bar.ta.vwap('hlc3', 'RTH'), u: bar.ta.vwapBands('hlc3', 'RTH', 2).upper, d: bar.ta.vwap('hlc3', 'D') } } })")
    cols = ssl.run(src, bars)["columns"]
    regular = [570 <= _minute(b) < 960 for b in bars]
    assert all((v is not None) == r for v, r in zip(cols["r"], regular))
    assert all((v is not None) == r for v, r in zip(cols["u"], regular))
    opens = [i for i, b in enumerate(bars) if _minute(b) == 570]
    for i in opens:                                    # the sum restarts on the bar of the open
        b = bars[i]
        assert cols["r"][i] == pytest.approx((b["h"] + b["l"] + b["c"]) / 3)
    # CONTROL: 'D' still starts at 04:00, premarket included
    assert cols["d"][0] is not None and cols["d"][opens[0]] != pytest.approx(cols["r"][opens[0]])
