"""(2026-12-22, rig sets x, d and m on master afe6e4a8) WHAT THE CHECK SAYS OF THE NEWEST BARS IS TRUE AT THE CHART'S DEPTH.

The check ran a JavaScript build on 260 daily bars, or 1,500 to count a signal; the member's chart runs every bar it
loads (12,500 daily). A build whose answer rests on where the history starts gave the reply a day the chart does not
mark. `door_chart_depth` makes one more run on the store's history at the chart's depth:

* it reads the newest bars as the short run did: nothing changes (the facts, the line, the record);
* it reads them differently: the facts are the deep run's, the line names that span, and a signal a long-ago state
  silences is said in one plain sentence. It is never a repair;
* it stops with an error only there: the finding the shorter runs raise (`runtime-error`), which the lanes repair.

And for a Pine script that runs bar by bar from the symbol's first day: a store holding a full deepest page says the
chart does not start there (`page_is_full`), where no first-trade answer is held.

Synthetic scripts and bars; the JavaScript runs in the real sandbox, no network."""
from __future__ import annotations

import datetime as dt
import math
import pathlib
import re

import pytest

from api.services import door_chart_depth as depth
from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import listing_history as lh
from api.services import local_bars
from api.services import script_server_lane as ssl
from api.services import ticker_ipo
from tests.test_member_words_are_plain import not_plain

pytestmark = pytest.mark.skipif(not ssl.available(), reason="the JavaScript sandbox is not installed")

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHART = {"sym": "OLD", "tf": "D"}
N = 4000                                                # the store's depth here: deeper than both of the check's runs


def _days(n):
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            out.append(int(day.strftime("%Y%m%d")))
        day -= dt.timedelta(days=1)
    return out[::-1]


def _bars(closes, opens=None):
    days = _days(len(closes))
    rows = []
    for i, c in enumerate(closes):
        o = (opens or {}).get(i, closes[i - 1] if i else c)
        rows.append({"t": days[i], "o": round(o, 4), "h": round(max(o, c) * 1.004, 4), "l": round(min(o, c) * 0.996, 4),
                     "c": round(c, 4), "v": 1000 + (i * 37) % 400})
    return rows


def _path(points, n=N):
    """Closes through ``points`` ([(bar, price), ...]) in straight runs, with a small wobble so nothing is flat."""
    out = []
    for (a, pa), (b, pb) in zip(points, points[1:]):
        for i in range(a, b):
            out.append(pa + (pb - pa) * (i - a) / (b - a))
    out.append(points[-1][1])
    return [p * (1 + 0.006 * math.sin(i * 0.7) + 0.004 * math.sin(i * 0.13)) for i, p in enumerate(out)][:n]


#: an early crash (the deepest fall of the whole history) and a shallow dip inside the newest year
CRASHED = _bars(_path([(0, 50), (500, 100), (700, 40), (3700, 300), (3900, 240), (N - 1, 290)]))
#: the label of the deepest fall from the running high: where it sits depends on where the history starts
DEEPEST = """indicator({ name: 'Deepest fall', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { fall: { type: 'line', label: 'Fall %', color: '#ef5350' } },
  compute(bar) {
    const s = bar.state
    s.top = Math.max(s.top ?? bar.close, bar.close)
    const fall = (bar.close / s.top - 1) * 100
    if (fall < 0 && (s.low == null || fall < s.low)) { s.low = fall; s.at = bar.index }
    if (s.low != null) bar.label('deep', s.at, s.low, 'Deepest ' + s.low.toFixed(1) + '%', { color: '#ef5350', textColor: '#ffffff', style: 'up', size: 'small' })
    return { fall }
  },
})"""
#: a mark and a short average that read a few bars back only: the same on any history
RECENT = """indicator({ name: 'Close over average', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { avg: { type: 'line', label: 'Average' }, up: { type: 'marker', label: 'Cross up', position: 'below', shape: 'triangleUp' } },
  compute(bar) {
    const a = bar.ta.sma('close', 10), was = bar.past('close', 1)
    bar.set('a', a)
    const before = bar.past('a', 1)
    return { avg: a, up: a !== null && before !== null && was !== null && was <= before && bar.close > a }
  },
})"""
#: jumps at the open: one near the start, at a price never seen again, and three inside the newest 1,500 bars
JUMPS = {100: 1.06, 3000: 1.06, 3400: 1.06, 3800: 1.06}
_RISING = _path([(0, 10), (99, 10), (100, 14), (N - 1, 400)])
JUMPED = _bars(_RISING, {i: _RISING[i - 1] * k for i, k in JUMPS.items()})
#: a level remembered from a jump day until a close below it; no new one starts while it holds
UNTIL_BROKEN = """indicator({ name: 'Jump day level', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { start: { type: 'marker', label: 'Jump day', position: 'below', shape: 'triangleUp' } },
  compute(bar) {
    const s = bar.state, prev = bar.past('close', 1)
    const jump = prev !== null && bar.open > prev * 1.04
    if (s.level != null && bar.close < s.level) s.level = null
    let start = false
    if (s.level == null && jump) { s.level = bar.high; start = true }
    return { start }
  },
})"""
#: a mistake that only old bars reach: a price under 12 is seen in the first hundred bars alone
THROWS_FAR_BACK = """indicator({ name: 'Scaled close', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { v: { type: 'line', label: 'Scaled' } },
  compute(bar) { const k = bar.close < 12 ? null : [2]; return { v: bar.close * k[0] } },
})"""


@pytest.fixture
def store(monkeypatch):
    """A store as deep as ``held['bars']``, read the way the check reads it; every ask's size is kept."""
    held = {"bars": CRASHED, "asked": []}

    def history(sym, tf, cap):
        held["asked"].append(cap)
        return list(held["bars"][-cap:])
    monkeypatch.setattr(dsv, "read_history", history)
    # (the first run of a process loads the sandbox, seconds on a busy machine: not a slow build, and not this file's subject)
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 60.0)
    monkeypatch.setattr(depth, "SPENT_MAX_S", 60.0)
    for env in (depth.DEPTH_ENV, depth.SAID_ENV, depth.REACH_ENV):
        monkeypatch.delenv(env, raising=False)
    dsv.SKIPS.clear()
    return held


def _year(said):
    return int(re.search(r"(\d{4})$", said).group(1))


# ── the deep run disagrees: the facts are its own ──────────────────────────────────────────────────────────────────

def test_THE_FINDING_a_running_extreme_is_located_on_the_charts_history(store):
    """BEFORE: the label was said to be at the newest year's dip; the chart, as deep as the store, labels the early crash."""
    v = dsv.verify_js(DEEPEST, "label the deepest fall from the running high", CHART)
    assert v.ran and not v.findings, (v.skipped, [f.code for f in v.findings])
    assert v.facts["bars"] == N and v.facts["depth"]["bars"] == N and v.facts["depth"]["was"] == 260
    crash = dsv.session_date(CRASHED, 700)
    assert abs(v.facts["drawn"]["back"] - (N - 1 - 700)) <= 12 and _year(v.facts["drawn"]["last"]) == crash.year
    line = dsv.line_for(v)
    assert line.startswith(f"On the last {N} daily bars, ") and str(crash.year) in line
    assert v.facts["last_values"][0]["value"] == pytest.approx((CRASHED[-1]["c"] / max(b["c"] for b in CRASHED) - 1) * 100, abs=1e-3)


def test_CONTROL_switched_off_the_short_run_stands(store, monkeypatch):
    monkeypatch.setenv(depth.DEPTH_ENV, "off")
    v = dsv.verify_js(DEEPEST, "label the deepest fall from the running high", CHART)
    assert v.ran and v.facts["bars"] == 260 and "depth" not in v.facts
    assert v.facts["drawn"]["back"] < 260 and max(store["asked"]) <= dsv.confirm_cap("D")


#: a state that is entered a few hundred bars in and has no way out: a fifth of six years, nearly all of the chart's history
NEVER_LEAVES = """indicator({ name: 'Trade states', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { bg: { type: 'background', label: 'State' } },
  compute(bar) {
    const s = bar.state; s.n = (s.n ?? 0) + 1
    if (s.n > %s) s.st = 2
    return { bg: { value: true, color: s.st === 2 ? '#a78bfa33' : '#2962ff33' } }
  },
})"""
STATES_ASK = "track a trade through its states: Waiting, Triggered, Extended, Stopped, with the background coloured by state"


def test_THE_FINDING_a_state_with_no_way_out_is_seen_on_the_charts_history(store):
    """(2027-01-01, state_machine-004) BEFORE: six years held enough of the first state to pass, and the chart was one colour"""
    v = dsv.verify_js(NEVER_LEAVES % 300, STATES_ASK, CHART)
    assert v.ran and [f.code for f in v.findings] == ["state-stuck"], (v.skipped, [f.code for f in v.findings])
    from api.services import door_build_rules
    assert door_build_rules.STAGE_ENDS_RULE in dsv.repair_note(v.facts, v.findings)


def test_CONTROL_a_state_machine_that_moves_on_is_clean_at_any_depth(store):
    moves = NEVER_LEAVES.replace("if (s.n > %s) s.st = 2", "s.st = s.n %% 100 < %s ? 2 : 1")
    v = dsv.verify_js(moves % 40, STATES_ASK, CHART)
    assert v.ran and "state-stuck" not in [f.code for f in v.findings]


def test_CONTROL_the_same_build_is_clean_on_the_shorter_history_alone(store, monkeypatch):
    monkeypatch.setenv(depth.DEPTH_ENV, "off")
    v = dsv.verify_js(NEVER_LEAVES % 300, STATES_ASK, CHART)
    assert v.ran and "state-stuck" not in [f.code for f in v.findings]


def test_THE_FINDING_a_level_never_broken_silences_the_signal_and_it_is_said(store):
    """BEFORE: "`Jump day` fired once" on a day inside the newest 1,500 bars; on the chart's history the level of the first
    jump is never closed below, so that day is not marked at all."""
    store["bars"] = JUMPED
    v = dsv.verify_js(UNTIL_BROKEN, "mark the jump day and hold its level until price closes below it", CHART)
    assert v.ran and not v.findings, (v.skipped, [f.code for f in v.findings])
    ev = v.facts["events"][0]
    assert (ev["count"], ev["back"]) == (1, N - 1 - 100) and v.facts["bars"] == N
    held = v.facts["depth"]["held"]
    assert held == {"label": "Jump day", "last": ev["last"], "back": N - 1 - 100}
    line = dsv.line_for(v)
    assert f"`Jump day` fired once, on {ev['last']}" in line
    assert depth.HELD_SAID.format(last=ev["last"], label="Jump day") in line
    assert not v.findings and not v.advice                # said, never sent to a repair


def test_CONTROL_the_same_build_on_the_short_history_alone_fires_later(store, monkeypatch):
    """The disagreement is real: on the newest 1,500 bars alone the signal fires where the deep run is silent."""
    store["bars"] = JUMPED
    monkeypatch.setenv(depth.DEPTH_ENV, "off")
    v = dsv.verify_js(UNTIL_BROKEN, "mark the jump day and hold its level until price closes below it", CHART)
    ev = v.facts["events"][0]
    assert v.facts["bars"] == 1500 and ev["count"] >= 1 and ev["back"] < 1500
    assert "UCT's check: since" not in (dsv.line_for(v) or "")


def test_CONTROL_the_sentence_has_its_own_switch(store, monkeypatch):
    store["bars"] = JUMPED
    monkeypatch.setenv(depth.SAID_ENV, "off")
    v = dsv.verify_js(UNTIL_BROKEN, "mark the jump day and hold its level until price closes below it", CHART)
    assert v.facts["bars"] == N and "held" in v.facts["depth"]
    assert "UCT's check: since" not in dsv.line_for(v) and "`Jump day` fired once" in dsv.line_for(v)


def test_THE_FINDING_a_mistake_only_old_bars_reach_is_found_and_goes_to_the_repair(store):
    store["bars"] = JUMPED
    v = dsv.verify_js(THROWS_FAR_BACK, "twice the close", CHART)
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"]
    assert f"on the chart's {N} bars" in v.findings[0].sentence
    assert f"on the chart's {N} bars" in dsv.repair_note(v.facts, v.findings)


def test_CONTROL_that_mistake_is_not_seen_without_the_deep_run(store, monkeypatch):
    store["bars"] = JUMPED
    monkeypatch.setenv(depth.DEPTH_ENV, "off")
    v = dsv.verify_js(THROWS_FAR_BACK, "twice the close", CHART)
    assert v.ran and not v.findings


# ── the deep run agrees: not a byte changes ────────────────────────────────────────────────────────────────────────

TALLY = """indicator({ name: 'Up days', pane: 'price', outputs: { c: { type: 'line', label: 'Close' } },
  compute(bar) {
    const p = bar.past('close', 1)
    if (p !== null && bar.close > p) bar.state.n = (bar.state.n || 0) + 1
    if (bar.isLast) bar.rows('t', null, [['Trades', bar.state.n || 0], ['Win rate', 50, 'pct']], { header: ['Backtest', 'Value'] })
    return { c: bar.close }
  } })"""


def test_THE_FINDING_a_table_of_totals_is_read_over_the_charts_history(store):
    """BEFORE (2027-01-01): a build whose only number is its table kept the shorter run's totals, and a question about it
    was answered with trades the member's own table does not show."""
    store["bars"] = JUMPED
    v = dsv.verify_js(TALLY, "count the up days in a table", CHART)
    assert v.ran and v.facts["bars"] == N and v.facts["depth"]["differs"] == ["results"]
    told = int(str(dict(v.facts["results"])["Trades"]).replace(",", ""))
    assert told == sum(1 for a, b in zip(JUMPED, JUMPED[1:]) if b["c"] > a["c"])


def test_THE_RULE_a_results_table_is_compared_as_it_is_shown():
    a = depth.located({"results": [["Trades", "7"]]}, {}, 100)
    assert depth.differs(a, depth.located({"results": [["Trades", "7"]]}, {}, 100)) == []
    assert depth.differs(a, depth.located({"results": [["Trades", "58"]]}, {}, 100)) == ["results"]


def test_CONTROL_a_build_that_reads_a_few_bars_back_keeps_every_fact_and_its_line(store, monkeypatch):
    store["bars"] = JUMPED
    runs = []
    real = ssl.run
    monkeypatch.setattr(ssl, "run", lambda source, bars, **k: (runs.append(len(bars)), real(source, bars, **k))[1])
    on = dsv.verify_js(RECENT, "mark the close crossing above its 10 bar average", CHART)
    deep_runs = [n for n in runs if n == N]
    monkeypatch.setenv(depth.DEPTH_ENV, "off")
    runs.clear()
    off = dsv.verify_js(RECENT, "mark the close crossing above its 10 bar average", CHART)
    assert on.ran and off.ran and on.facts["events"][0]["count"] > 20
    assert on.facts == off.facts and dsv.line_for(on) == dsv.line_for(off) and on.record == off.record
    assert "depth" not in on.facts and on.facts["bars"] == 1500
    assert deep_runs == [N] and N not in runs             # one run more, and none when switched off


@pytest.mark.parametrize("why, change", [
    ("the store holds no more than the check read", lambda held, mp: held.update(bars=JUMPED[-1500:])),
    ("an intraday chart: the store's depth is not the chart's", lambda held, mp: None),
    ("a slow first run: the check's own rule for any longer run", lambda held, mp: mp.setattr(dsv, "LONGER_RUN_MAX_S", 0.0)),
    ("a check that already held the turn", lambda held, mp: mp.setattr(depth, "SPENT_MAX_S", 0.0)),
])
def test_CONTROL_no_deep_run_is_made(store, monkeypatch, why, change):
    store["bars"] = JUMPED
    change(store, monkeypatch)
    chart = {"sym": "OLD", "tf": "5"} if "intraday" in why else CHART
    if "intraday" in why:
        store["bars"] = [dict(b, t=1_790_000_000 + 300 * i) for i, b in enumerate(JUMPED)]
    runs = []
    real = ssl.run
    monkeypatch.setattr(ssl, "run", lambda source, bars, **k: (runs.append((len(bars), k.get("max_bars"))), real(source, bars, **k))[1])
    v = dsv.verify_js(UNTIL_BROKEN, "mark the jump day and hold its level until price closes below it", chart)
    assert v.ran and "depth" not in v.facts, why
    assert all(cap is None for _, cap in runs), why


@pytest.mark.parametrize("reuse", ["on", "off"])
def test_THE_RULE_the_deep_run_is_made_at_the_charts_depth_whatever_the_longer_run_reused(store, monkeypatch, reuse):
    """(2026-12-22) `door_verify_reuse` hands the check's second 1,500-bar run the first one's result. The run at the
    chart's depth is another run on other bars: it is always made, on every bar the store holds, and its facts are its own."""
    from api.services import door_verify_reuse
    monkeypatch.setenv(door_verify_reuse.ENV, reuse)
    store["bars"] = JUMPED
    runs, handed = [], []
    real, same = ssl.run, door_verify_reuse.same
    monkeypatch.setattr(ssl, "run", lambda source, bars, **k: (runs.append((len(bars), k.get("max_bars"))), real(source, bars, **k))[1])
    monkeypatch.setattr(door_verify_reuse, "same",
                        lambda earlier, source, rows, given: (handed.append((len(rows), got := same(earlier, source, rows, given)))
                                                              , got)[1])
    v = dsv.verify_js(UNTIL_BROKEN, "mark the jump day and hold its level until price closes below it", CHART)
    longer = dsv.confirm_cap("D")
    assert v.ran and not v.findings
    # the reuse was in play on the longer history, and only there: it is never asked about the chart's depth
    assert handed and all(n == longer for n, _ in handed)
    assert any(got is not None for _, got in handed) is (reuse == "on")
    assert sum(1 for n, cap in runs if n == longer and cap is None) == (1 if reuse == "on" else 2)
    # ...and the deep run is really run, once, on every bar held, with the depth asked for
    assert [r for r in runs if r[0] > longer] == [(N, N)]
    assert v.facts["bars"] == N and v.facts["depth"]["bars"] == N and v.facts["depth"]["was"] == longer
    assert v.facts["depth"]["held"]["back"] >= longer


def test_CONTROL_a_store_that_ran_out_before_the_longer_ask_is_not_read_again(store):
    store["bars"] = CRASHED[-900:]
    v = dsv.verify_js(DEEPEST, "label the deepest fall from the running high", CHART)
    assert v.ran and max(store["asked"]) <= dsv.confirm_cap("D")          # nothing deeper is asked for
    assert v.facts["bars"] == 900 and v.facts["depth"]["was"] == 260      # ...and what is held was still run


def test_CONTROL_given_bars_are_the_whole_question(store):
    v = dsv.verify_js(DEEPEST, "label the deepest fall from the running high", CHART, list(CRASHED[-260:]))
    assert v.ran and v.facts["bars"] == 260 and "depth" not in v.facts and store["asked"] == []


# ── the parts ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_RULE_what_is_compared_is_what_a_line_can_say_of_the_newest_bars():
    short = {"events": [{"key": "e", "count": 2, "back": 40}], "drawn": {"word": "label", "back": 3},
             "last_values": [{"label": "A", "value": 10.0}]}
    cols = {"e": [None] * 59 + [1] + [None] * 30 + [1] + [None] * 9}     # 100 bars: fired 40 and 9 back
    same = depth.located(short, cols, 100)
    assert same["events"]["e"] == {"back": 40, "recent": [40, 9]} and depth.differs(same, same) == []
    longer = {"e": [1] + [None] * 199 + cols["e"]}                         # one more firing, far before the window
    assert depth.differs(same, depth.located({**short, "events": [{"key": "e", "count": 3, "back": 40}]}, longer, 100)) == []
    moved = depth.located({**short, "events": [{"key": "e", "count": 1, "back": 299}]}, {"e": [1] + [None] * 299}, 100)
    assert depth.differs(same, moved) == ["e"]
    assert depth.differs(same, depth.located({**short, "drawn": {"word": "label", "back": 250}}, cols, 100)) == ["drawn"]
    assert depth.differs(same, depth.located({**short, "last_values": [{"label": "A", "value": 10.0000001}]}, cols, 100)) == []
    assert depth.differs(same, depth.located({**short, "last_values": [{"label": "A", "value": 10.1}]}, cols, 100)) == ["A"]


def test_THE_RULE_a_build_that_places_by_the_charts_length_remembers_nothing():
    short = {"events": [{"key": "e", "label": "Split", "count": 1, "back": 400}]}
    deep = {"events": [{"key": "e", "label": "Split", "count": 1, "back": 2000, "last": "24 Dec 2018"}]}
    assert depth.held_over("compute(bar) { return { e: bar.index === 7 } }", short, deep, 1500) == {
        "label": "Split", "last": "24 Dec 2018", "back": 2000}
    assert depth.held_over("compute(bar) { return { e: bar.index === Math.floor(bar.count * 0.7) } }", short, deep, 1500) is None
    assert depth.held_over("x", short, {"events": [dict(deep["events"][0], back=1200)]}, 1500) is None   # still inside the window
    assert depth.held_over("x", {"events": [dict(short["events"][0], unmarked=True)]}, deep, 1500) is None   # an alert draws nothing


def test_THE_WORDS_are_plain_and_known_as_the_doors_own():
    from api.services import reply_claims
    said = depth.depth_line({"depth": {"held": {"label": "Jump day", "last": "10 Oct 1985", "back": 9000}}})
    assert said == depth.HELD_SAID.format(last="10 Oct 1985", label="Jump day")
    assert not_plain(said) == [] and dsv.member_safe(said) and reply_claims.DOOR_LINE.search(said)
    assert depth.depth_line({}) is None and depth.depth_line(None) is None and depth.depth_line({"depth": {"bars": 9}}) is None


def test_THE_RULE_the_charts_depth_is_the_charts_own_number():
    text = (ROOT / "app" / "src" / "utils" / "barsBackfill.js").read_text(encoding="utf-8")
    body = text[text.index("export function fullBarsFor"):]
    for tf, n in depth.CHART_BARS.items():
        assert int(re.search(rf"case '{tf}':\s*return\s+(\d+)", body).group(1)) == n
    assert depth.CHART_BARS["D"] == lh.CHART_DAILY_DEPTH and depth.chart_bars("5") is None


def test_THE_RULE_a_run_is_as_deep_as_asked_and_no_deeper_unasked():
    count = "indicator({ name: 'n', pane: 'own', inputs: {}, outputs: { n: { type: 'line', label: 'N' } }, compute(bar) { return { n: bar.count } } })"
    rows = _bars([100 + i % 9 for i in range(ssl.MAX_BARS + 300)])
    assert ssl.run(count, rows)["columns"]["n"][-1] == ssl.MAX_BARS                 # as before: the newest MAX_BARS
    assert ssl.run(count, rows, max_bars=len(rows))["columns"]["n"][-1] == len(rows)
    assert ssl.run(count, rows, max_bars=10)["columns"]["n"][-1] == ssl.MAX_BARS    # never shallower than unasked


# ── a Pine script that runs from the symbol's first day, on a chart whose deepest page is full ─────────────────────

READS_BACK = ('//@version=5\nindicator("Swing marks", overlay=true, max_labels_count=500)\n'
              'var marks = array.new_label()\nup = close > close[1] and close[1] < close[2]\nif up\n'
              '    array.push(marks, label.new(bar_index, low, "T", style=label.style_label_up))\n'
              'plot(array.size(marks) > 0 ? label.get_y(array.last(marks)) : na, "Newest mark")\n')
SHORT = CRASHED[-260:]
RAN = {"ok": True, "lane": "runtime", "fromListing": True,
       "meta": {"pane": "price", "outputs": {"value": {"type": "line", "label": "Newest mark", "hidden": False}}},
       "columns": {"value": [b["l"] for b in SHORT]}, "prefix": None, "ms": 5, "drawings": {"withheld": []}}
REFUSED = {"ok": False, "skip": "runtime:runtime:history-start", "why": "this chart's history is not known to start at the symbol's first bar"}


@pytest.fixture
def pod(monkeypatch):
    """A pod that holds NO first-trade answer for the symbol, and a daily store of ``held['page']`` bars."""
    held = {"page": lh.CHART_DAILY_DEPTH, "requests": [], "ipo": None}
    monkeypatch.setattr(ticker_ipo, "peek", lambda sym: held["ipo"])
    monkeypatch.setattr(ticker_ipo, "get_ipo_date", lambda *a, **k: pytest.fail("a provider path was asked"))
    monkeypatch.setattr(local_bars, "read_bars", lambda sym, tf, want: [SHORT[0]] * min(want, held["page"]) if tf == "D" else [])

    def run(request, **k):
        held["requests"].append(request)
        return dict(REFUSED) if request.get("chartFromListing") is False else dict(RAN)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(SHORT))
    monkeypatch.delenv(depth.REACH_ENV, raising=False)
    dsv.SKIPS.clear()
    return held


def test_THE_FINDING_a_full_deepest_page_is_a_chart_that_does_not_start_at_the_listing(pod):
    """BEFORE: with no first-trade answer held, the check passed the script on 260 bars and the chart refused it whole."""
    v = dsv.verify_pine(READS_BACK, "mark each turn up", CHART, runtime_permitted=True)
    assert [r.get("chartFromListing") for r in pod["requests"]] == [None, False]
    assert v.ran and [dsv.finding_tag(f) for f in v.findings] == [f"chart-refuses:{dsv.HISTORY_START}"]
    assert "first trading day" in dsv.line_for(v)


@pytest.mark.parametrize("why, change", [
    ("fewer bars than a full page: the chart may reach the first day", lambda held, mp: held.update(page=lh.CHART_DAILY_DEPTH - depth.FULL_PAGE_SLACK - 1)),
    ("switched off", lambda held, mp: mp.setenv(depth.REACH_ENV, "off")),
    ("a held answer that the chart starts at its listing is the answer",
     lambda held, mp: held.update(ipo={"symbol": "OLD", "first_trade_final": True, "history_from_first_trade": True})),
])
def test_CONTROL_one_request_and_the_pass_stands(pod, monkeypatch, why, change):
    change(pod, monkeypatch)
    v = dsv.verify_pine(READS_BACK, "mark each turn up", CHART, runtime_permitted=True)
    assert len(pod["requests"]) == 1 and v.ran and "chart-refuses" not in [f.code for f in v.findings], why


def test_THE_RULE_a_page_within_a_few_bars_of_full_is_full(pod):
    assert depth.page_is_full("OLD")
    pod["page"] = lh.CHART_DAILY_DEPTH - depth.FULL_PAGE_SLACK
    assert depth.page_is_full("old")
    pod["page"] = lh.CHART_DAILY_DEPTH - depth.FULL_PAGE_SLACK - 1
    assert not depth.page_is_full("OLD") and not depth.page_is_full("") and not depth.page_is_full(None)


# ── (2027-01-02, a fifth blind set of forty) every total and every "never" is the chart's own ──────────────────────────
#: fires on the jump of bar 100 alone: a pattern the newest 1,500 bars do not hold
RARE = """indicator({ name: 'Rare', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [%s],
  outputs: { hit: { type: 'marker', label: 'Low-priced jump', position: 'below', shape: 'triangleUp' } },
  compute(bar) { const p = bar.past('close', 1); return { hit: p !== null && p < 20 && bar.open > p * 1.04 } },
})"""


def test_THE_FINDING_a_rare_mark_is_looked_for_on_every_bar_the_chart_holds(store):
    """BEFORE: "never fired ... is not shown on the chart", of a mark the chart does show, years back"""
    store["bars"] = JUMPED
    v = dsv.verify_js(RARE % "", "mark a low-priced jump at the open", CHART)
    assert v.ran and not v.findings, [f.code for f in v.findings]
    assert v.facts["bars"] == N and (v.facts["events"][0]["count"], v.facts["events"][0]["back"]) == (1, N - 1 - 100)
    assert "never fired" not in (dsv.line_for(v) or "")


def test_a_mark_no_bar_of_the_chart_meets_is_still_a_finding_and_names_every_bar(store):
    v = dsv.verify_js((RARE % "").replace("p < 20", "p < 0"), "mark a low-priced jump at the open", CHART)
    assert "never-fires" in [f.code for f in v.findings] and v.facts["bars"] == N


TOTAL = """indicator({ name: 'Up days', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [%s],
  outputs: { n: { type: 'line', label: 'Up days so far' } },
  compute(bar) { const s = bar.state, p = bar.past('close', 1); %s s.n = (s.n ?? 0) + (p !== null && bar.close > p ? 1 : 0); return { n: s.n } },
})"""


def test_THE_FINDING_a_build_that_reads_a_longer_chart_is_counted_over_the_whole_history(store, monkeypatch):
    """BEFORE: a build with a weekly read was never run there, and its totals were quoted from the newest six years"""
    weekly = TOTAL % ("'W'", "bar.tf('W', 'close');")
    v = dsv.verify_js(weekly, "how many up days has it had?", CHART)
    assert v.ran and v.facts["bars"] == N, v.facts.get("short_of")
    monkeypatch.setattr(depth, "READS_MAX_S", 0.0)          # reads too slow for the whole history: said, never guessed at
    v = dsv.verify_js(weekly, "how many up days has it had?", CHART)
    assert v.facts["bars"] < N and v.facts["short_of"] == N
    said = dsv.run_facts_text(v.facts)
    assert f"{N:,} bars" in said and "NOT the number on the chart" in said


def test_THE_FINDING_a_run_the_clock_stops_falls_back_to_the_longer_history_and_says_what_the_chart_holds(store, monkeypatch):
    real = ssl.run

    def slow(source, bars, **kw):
        if len(bars) > dsv.confirm_cap("D"):
            raise ssl.ScriptRefused(ssl.GUARD_DEADLINE, "the script ran past 4 s and was stopped")
        return real(source, bars, **kw)
    monkeypatch.setattr(ssl, "run", slow)
    v = dsv.verify_js(TOTAL % ("", ""), "how many up days has it had?", CHART)
    assert v.ran and v.facts["bars"] == dsv.confirm_cap("D") and v.facts["short_of"] == N


def test_the_deep_run_has_the_time_a_long_backtest_takes_and_never_the_whole_checks():
    assert ssl.TIME_LIMIT_S < depth.DEPTH_RUN_MAX_S <= ssl.LONG_TIME_LIMIT_S
    assert depth.clock_for(0) == depth.DEPTH_RUN_MAX_S
    assert depth.clock_for(dsv.CHECK_CEILING_S - depth.DEPTH_LEAVES_S - 1) == pytest.approx(1.0, abs=0.2)


def test_a_total_over_every_bar_says_nothing_of_a_shorter_history(store):
    v = dsv.verify_js(TOTAL % ("", ""), "how many up days has it had?", CHART)
    assert v.facts["bars"] == N and "short_of" not in v.facts and "NOT the number on the chart" not in dsv.run_facts_text(v.facts)
