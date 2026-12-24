"""(2026-12-22) WHAT THE INDICATOR WRITER READS IS TRUE OF THE ENGINE IT WRITES FOR, after two engine changes:

* the drawing limit: a JavaScript chart KEEPS the newest `maxDrawings` drawings of each kind and drops the older ones, where
  it used to stop the whole run (`prelude.js::__oadd`). The contract, the build rule and the registry still said "at most N
  drawings alive at once ... refused by name", so the writer deleted drawings it had been asked to keep.
* half days: `bar.trade.enter(side, { flat: 'session' })` closes ON the bar that reaches the 13:00 close, where the helper
  row still said it was "told on the bar after it".

Each sentence is held to the engine's own answer, not only to its words. And the reply says how many drawings the chart
does not keep, from the check's run on the chart's longer history only (`door_dropped_drawings`)."""
from __future__ import annotations

import datetime as dt
import json
import pathlib
import zoneinfo

import pytest

from api.services import capability_registry
from api.services import door_build_rules as rules
from api.services import door_dropped_drawings as ddd
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_door_self_verify import _bars
from tests.test_door_verify_drawing_cap import CHART, PER_EVENT, RECYCLED, _store

ROOT = pathlib.Path(__file__).resolve().parents[1]
quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CAPS = ssl.drawing_caps()
MAX = CAPS["maxDrawings"]
#: the old behaviour's words: none of them is left in what the writer reads about the drawing limit
OLD_WORDS = ("alive at once", "drawings alive", "Past a limit", "refuses a script that keeps more", "holds at most")


def _on_last(body: str) -> str:
    return "indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) { %s } return { c: 1 } } })" % body


# ---------------------------------------------------------------------------------------------- the drawing limit

def test_the_contract_says_the_newest_of_each_kind_are_kept_and_names_the_two_limits_still_refused():
    text = sjs.contract()
    assert f"the newest {MAX} drawings of each kind are kept; older ones are dropped and the chart says how" in " ".join(text.split())
    assert f"At most {CAPS['maxTableCells']} table cells in all, texts of at most {CAPS['maxTextChars']} characters: past either the indicator is refused by name" in " ".join(text.split())
    assert "reuse an id for a drawing that moves" in text          # kept, as a reason of speed and clarity
    assert "{{" not in text and not [w for w in OLD_WORDS if w in text]


@quickjs
def test_THE_ENGINE_one_drawing_more_than_the_contracts_number_is_dropped_by_kind_not_refused():
    out = ssl.run(_on_last("bar.box('b', 0, 2, bar.index, 1); for (let i = 0; i <= %d; i++) bar.line('g' + i, 0, 1, bar.index, 2)" % MAX),
                  _bars(60), raw_drawings=True)
    assert out["dropped"] == {"line": 1}                            # ...and no error: the run answered
    kinds = [d["kind"] for d in out["drawings_raw"]]
    assert kinds.count("line") == MAX and kinds.count("box") == 1   # "of each kind": the box is not the lines' to take
    assert ssl.run(_on_last("for (let i = 0; i < %d; i++) bar.line('g' + i, 0, 1, bar.index, 2)" % MAX), _bars(60))["dropped"] == {}


@quickjs
@pytest.mark.parametrize("body, guard", [
    ("const r = []; for (let i = 0; i <= %d; i++) r.push(['a']); bar.table('t', 'top_right', r)" % CAPS["maxTableCells"],
     "script:table-cells-cap"),
    ("bar.label('l', bar.index, 1, 'x'.repeat(%d))" % (CAPS["maxTextChars"] + 1), "script:object"),
])
def test_THE_ENGINE_table_cells_and_text_length_are_still_refused_by_name(body, guard):
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(_on_last(body), _bars(60))
    assert e.value.guard == guard


def test_the_build_rule_says_kept_not_refused_and_keeps_its_advice():
    r = rules.DRAWING_LIFECYCLE_RULE
    assert f"A JavaScript chart keeps the newest {MAX} drawings of each kind and drops the older ones" in r
    assert "reused under the same id" in r and "bar.remove(id)" in r
    assert not [w for w in OLD_WORDS if w in r] and "refuse" not in r
    assert r in rules.text("js") and r in rules.text("script")


def test_the_registry_states_no_drawing_limit_as_drawings_alive_and_is_current():
    doc = json.loads((ROOT / "api" / "data" / "capabilities.json").read_text(encoding="utf-8"))
    cells = {t["id"]: t["js"]["detail"] for t in doc["drawing"]}
    for topic, noun in (("text_labels", "labels"), ("boxes", "boxes"), ("drawn_lines", "lines")):
        assert f"the newest {MAX} {noun} are kept" in cells[topic], cells[topic]
    assert doc["bounds"]["js"]["max_drawings"] == MAX if "bounds" in doc else True
    said = json.dumps(doc["drawing"]) + capability_registry.prompt_text("js")
    assert not [w for w in OLD_WORDS if w in said]
    from tools.capability_registry import build
    assert build.main(["--check"]) == 0


# ------------------------------------------------------------------------------------------------------ half days

_ET = zoneinfo.ZoneInfo("America/New_York")


def _five_minute(day: dt.date, first=(9, 30), last=(15, 55), price=100.0):
    at = dt.datetime(day.year, day.month, day.day, *first, tzinfo=_ET)
    end = dt.datetime(day.year, day.month, day.day, *last, tzinfo=_ET)
    out = []
    while at <= end:
        out.append({"t": int(at.timestamp()), "o": price, "h": price + 1, "l": price - 1, "c": price, "v": 1000})
        at += dt.timedelta(minutes=5)
    return out


#: enters at 12:30 New York on every day and reports, bar by bar, a session close told ON this bar and an open trade
HALF_DAY = """indicator({ name: 'Half day', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { told: { type: 'line' }, open: { type: 'line' } },
  compute(bar) {
    const s = bar.session
    if (s.regular && s.minute === 750 && !bar.trade.open) bar.trade.enter('long', { flat: 'session' })
    const last = bar.trade.last
    return { told: last && last.exitBar === bar.index && last.reason === 'session' ? 1 : 0, open: bar.trade.open ? 1 : 0 } } })"""


def test_the_helper_row_says_a_half_day_closes_at_1300_and_nothing_of_the_bar_after():
    row = next(r for r in sjs._helper_doc()["tools"] if str(r[0]).startswith("trade.enter("))
    text = " ".join(str(x) for x in row)
    assert "(reason 'session', last on that bar; a half day closes at 13:00)" in text
    assert "bar after it" not in text and "early close is told" not in text
    # ...and it is what the writer is handed when the member names a backtest
    assert "a half day closes at 13:00" in sjs.gated_tools_text("backtest an intraday strategy with trades")[0]


@quickjs
def test_THE_ENGINE_a_half_days_session_trade_closes_on_the_bar_that_reaches_1300_and_takes_no_entry_after():
    # Fri 27 Nov 2026 closes at 13:00; its 13:00 to 15:55 bars are still on the chart. Wed 25 Nov is a full day (control)
    full, half = _five_minute(dt.date(2026, 11, 25)), _five_minute(dt.date(2026, 11, 27))
    bars = full + half + _five_minute(dt.date(2026, 11, 30))
    out = ssl.run(HALF_DAY, bars)
    minute = lambda b: (dt.datetime.fromtimestamp(b["t"], _ET).hour * 60 + dt.datetime.fromtimestamp(b["t"], _ET).minute)  # noqa: E731
    told = [(dt.datetime.fromtimestamp(b["t"], _ET).day, minute(b)) for b, v in zip(bars, out["columns"]["told"]) if v == 1]
    assert told[:2] == [(25, 955), (27, 775)], told                 # 15:55 on the full day, 12:55 on the half day
    held_after = [minute(b) for b, v in zip(bars, out["columns"]["open"])
                  if v == 1 and dt.datetime.fromtimestamp(b["t"], _ET).day == 27 and minute(b) >= 780]
    assert held_after == []


# ------------------------------------------------------------------------------------------------------ the reply

@quickjs
def test_THE_REPLY_says_how_many_the_chart_does_not_keep_from_the_run_on_the_longer_history(monkeypatch):
    _store(monkeypatch)                                              # the check reads 260 bars, the chart's history 1,500
    v = dsv.verify_js(PER_EVENT, "draw a line at each close", CHART)
    assert v.ran and v.facts[ddd.FACT] == {"bars": 1500, "kept": MAX, "dropped": {"line": 1499 - MAX}}, v.facts
    said = f"On the last 1500 daily bars, it draws more lines than the chart keeps: the newest {MAX} stay and {1499 - MAX} older ones are not drawn."
    assert ddd.said_line(v.facts) == said
    assert not v.findings and said in dsv.line_for(v)                # a clean run: the note rides the checked line
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(said)                       # UCT's own words: never judged as the assistant's


@quickjs
def test_CONTROL_a_shorter_run_that_drops_drawings_says_nothing(monkeypatch):
    # the check's own bars, handed in: no run on the chart's longer history, though this run dropped 99 lines
    assert ssl.run(PER_EVENT, _bars(600))["dropped"] == {"line": 599 - MAX}
    v = dsv.verify_js(PER_EVENT, "draw a line at each close", CHART, bars=_bars(600))
    assert v.ran and ddd.FACT not in v.facts and ddd.said_line(v.facts) is None
    assert "than the chart keeps" not in (dsv.line_for(v) or "")


@quickjs
def test_CONTROL_a_run_on_the_longer_history_that_drops_nothing_says_nothing(monkeypatch):
    asked = _store(monkeypatch)
    # (2026-12-24) 20 alive of 260 never asks for the longer run by the cap's projection; it is made only when the first
    # run is quick (`LONGER_RUN_MAX_S` scaled to 260 of 1,500 bars: 0.26 s, timed from the check's start). Pinned quick,
    # as `test_door_verify_reuse` pins it, so a slow runner cannot skip the run this control is about
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 1e9)
    v = dsv.verify_js(RECYCLED, "draw a line at each close", CHART)
    assert v.ran and asked and ddd.FACT not in v.facts
    line = dsv.line_for(v) or ""
    assert "than the chart keeps" not in line and "dropped" not in line and "nothing" not in line


def test_the_sentence_names_each_kind_in_plain_words_with_the_runs_numbers():
    facts = {"tf": "5", ddd.FACT: {"bars": 4019, "kept": 500, "dropped": {"line": 12, "label": 1, "linefill": 3}}}
    assert ddd.said_line(facts) == ("On the last 4019 5-minute bars, it draws more labels, lines and fills between lines than the "
                                   "chart keeps: the newest 500 of each stay and 1 older label, 12 older lines and 3 older "
                                   "fills between lines are not drawn.")
    one = {"tf": "D", ddd.FACT: {"bars": 1500, "kept": 500, "dropped": {"box": 1}}}
    assert ddd.said_line(one) == ("On the last 1500 daily bars, it draws more boxes than the chart keeps: the newest 500 stay "
                                  "and 1 older one is not drawn.")
    assert ddd.fact({"dropped": {}}, 1500) is None and ddd.fact({"dropped": {"line": 0}}, 1500) is None
    assert ddd.fact({}, 1500) is None and ddd.fact(None, 1500) is None and ddd.fact({"dropped": {"line": True}}, 1500) is None
    assert ddd.said_line({"tf": "D"}) is None and ddd.said_line({}) is None and ddd.said_line(None) is None
    # every kind the engine counts has the member's word (the chart's own six)
    assert set(ddd.KIND_WORDS) == {"label", "box", "line", "table", "linefill", "polyline"}
