"""(2026-12-22) FOUR SENTENCES THE JAVASCRIPT WRITER READS, each held to what the engine does (never to its own words alone):

1. ``bar.tf('W' | 'M', 'time', k)`` is the Monday, or the 1st, of the week or month whose values the same read gives (the
   bases steer said it stopped the script, which it has not since the read was served).
2. A percent output holds percent numbers: 25 is written 25.00% (a build returned 0.25 for a 25% gap and it read 0.25%).
3. A level or line that broke is ended on that bar and kept, not removed (builds removed them and the chart stood empty).
4. The market-cycle helper is not bent to rules it has no option for: the member's own rules are written out.
"""
from __future__ import annotations

import datetime as dt
import json
import pathlib
import re
import shutil
import subprocess

import pytest

from api.services import alert_user_series as aus
from api.services import door_build_rules as rules
from api.services import script_server_lane as ssl

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONTRACT = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
TABLE = json.loads((ROOT / "app/src/components/chart/engine/jsLane/helperTable.json").read_text(encoding="utf-8"))
BASES_SAY = TABLE["gated"]["bases"]["say"]
CYCLE_SAY = TABLE["gated"]["marketCycle"]["say"]

_FIRST, _LAST = dt.date(2026, 6, 29), dt.date(2026, 12, 9)      # a Monday, a Wednesday
DAYS = [d.isoformat() for d in (_FIRST + dt.timedelta(days=i) for i in range((_LAST - _FIRST).days + 1))
        if d.weekday() < 5 and d.isoformat() not in ("2026-09-07", "2026-11-26")]
DAILY = [{"t": t, "o": 100 + j, "h": 103 + j, "l": 98 + j, "c": 101 + j * 1.25, "v": 5000 + j} for j, t in enumerate(DAYS)]


def _iso(ms):
    return None if ms is None else dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).date().isoformat()


def _run(source, bars=DAILY, timeframes=(), **kw):
    pytest.importorskip("quickjs")
    if not timeframes:
        return ssl.run(source, bars, {}, **kw)
    d = {"id": "u_fourlines", "compute": {"kind": "script", "source": source, "timeframes": list(timeframes)}}
    return ssl.run(source, bars, {}, aus._script_reads_supply(d, aus._script_read_fns(d["id"], d), bars, "D", "AAPL"), **kw)


# 1 ── the start of a finished week or month ──────────────────────────────────────────────────────────────────────────
WEEK_MONTH = """indicator({ timeframes: ['W', 'M'], outputs: { wt: {}, wc: {}, wt1: {}, wd: {}, mt: {}, mc: {}, far: {} }, compute(bar) {
  const d = bar.tf('W', 'day')
  return { wt: bar.tf('W', 'time', 0), wc: bar.tf('W', 'close', 0), wt1: bar.tf('W', 'time', 1),
    wd: d === null ? null : Number(d.replace(/-/g, '')), mt: bar.tf('M', 'time', 0), mc: bar.tf('M', 'close', 0),
    far: bar.tf('W', 'time', 150) } } })"""


def test_the_bases_steer_says_what_the_read_gives_and_no_longer_forbids_it():
    assert ("bar.tf('W', 'time', k) and bar.tf('M', 'time', k) are the start (Monday, or the 1st of the month, in ms) of the "
            "week or month whose values bar.tf('W', src, k) reads: the newest finished one, then k before it; 'day' gives "
            "the same date as text.") in BASES_SAY
    assert "never bar.tf" not in BASES_SAY and "is not served" not in BASES_SAY and "stops the script" not in BASES_SAY


def test_THE_CASE_the_date_is_the_monday_or_the_first_of_the_period_the_close_is_of():
    cols = _run(WEEK_MONTH, timeframes=("W", "M"))["columns"]
    last_of = {}                                                # by hand: each week's and month's last close
    for row in DAILY:
        d = dt.date.fromisoformat(row["t"])
        last_of[("W", (d - dt.timedelta(days=d.weekday())).isoformat())] = row["c"]
        last_of[("M", row["t"][:8] + "01")] = row["c"]
    weeks = months = 0
    for i, day in enumerate(DAYS):
        d = dt.date.fromisoformat(day)
        if cols["wt"][i] is not None:
            start = dt.date.fromisoformat(_iso(cols["wt"][i]))
            assert start.weekday() == 0 and start < d - dt.timedelta(days=d.weekday()), day       # a Monday, of a finished week
            assert cols["wc"][i] == last_of[("W", start.isoformat())], day                        # ... the close's own week
            assert cols["wd"][i] == int(start.isoformat().replace("-", "")), day                  # 'day': the same date as text
            if cols["wt1"][i] is not None:
                assert _iso(cols["wt1"][i]) == (start - dt.timedelta(days=7)).isoformat(), day    # k: one before it
            weeks += 1
        else:
            assert cols["wc"][i] is None, day
        if cols["mt"][i] is not None:
            start = dt.date.fromisoformat(_iso(cols["mt"][i]))
            assert start.day == 1 and start < d.replace(day=1), day
            assert cols["mc"][i] == last_of[("M", start.isoformat())], day
            months += 1
        assert cols["far"][i] is None                           # beyond the history there is no value
    assert weeks > 100 and months > 80
    at = DAYS.index                                             # a holiday Monday stays that Monday, a weekend 1st the 1st
    assert _iso(cols["wt"][at("2026-09-14")]) == "2026-09-07" and "2026-09-07" not in DAYS
    assert _iso(cols["mt"][at("2026-12-01")]) == "2026-11-01" and dt.date(2026, 11, 1).weekday() == 6


# 2 ── a percent output holds percent numbers ─────────────────────────────────────────────────────────────────────────
PERCENT = """indicator({ name: 'Gap', pane: 'price', outputs: {
    gap: { type: 'value', label: 'Gap', format: 'percent', legend: true },
    up: { type: 'marker', position: 'above', shape: 'circle', text: 'gap' } },
  compute(bar) { return { gap: 25, up: bar.index % 5 === 0 } } })"""


def _percent_text(values):
    """The chart's own marker-percent writer (`markerPrimitive.js::percentText`), run by node on its source as written."""
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed here")
    src = (ROOT / "app/src/components/chart/engine/markerPrimitive.js").read_text(encoding="utf-8")
    body = re.search(r"export (function percentText\(v, signed = false\) \{.*?\n\})", src, re.S)
    assert body, "markerPrimitive.js no longer holds percentText as this test reads it"
    out = subprocess.run([node, "-e", body.group(1) + f"\nconsole.log(JSON.stringify({json.dumps(values)}.map((v) => percentText(v))))"],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def test_the_contract_says_a_percent_output_holds_the_percent_number():
    line = next(x for x in CONTRACT.splitlines() if x.startswith("- How an output's number is shown in the legend"))
    assert line.endswith("With none it shows two decimals. A percent output holds 25 for 25%, never 0.25.")


def test_THE_CASE_25_is_written_25_percent_and_a_fraction_reads_as_a_quarter_of_one_percent():
    run = _run(PERCENT)
    assert set(run["columns"]["gap"]) == {25}                   # the value is carried as returned, never scaled
    assert run["meta"]["outputs"]["gap"]["format"] == "percent"
    assert run["meta"]["outputs"]["up"]["text"] == "gap"        # the marker writes that output's value
    assert _percent_text([25, 0.25, 3.2]) == ["25.00%", "0.25%", "3.20%"]


# 3 ── a broken line is ended and kept ────────────────────────────────────────────────────────────────────────────────
#: one level from bar 10; it "breaks" on bar 40. KEEP ends it there, as the contract says; REMOVE is the measured build.
LEVEL = """indicator({ name: 'Level', pane: 'price', outputs: { on: { type: 'value' } }, compute(bar) {
  const s = bar.state
  if (bar.index === 10) s.y = bar.high
  if (s.y !== undefined && !s.broke) {
    if (bar.index < 40) bar.line('lvl', 10, s.y, bar.index, s.y, { color: '#2962ff', extend: 'right' })
    else { s.broke = true; BREAK }
  }
  return { on: s.broke ? 0 : 1 } } })"""
KEEP = "bar.line('lvl', 10, s.y, bar.index, s.y, { color: '#2962ff55', style: 'dashed', extend: 'none' })"


def test_the_contract_says_a_broken_line_is_kept_and_what_remove_is_for():
    assert ("- `bar.remove(id)`: deletes a drawing (one the member asked to disappear, or one that is replaced). A level or "
            "line that broke or was retired is kept: end it at the bar where it broke (`x2` there, `extend: 'none'`), dimmed "
            "unless the ask says otherwise.") in CONTRACT
    assert "a level that broke)" not in CONTRACT
    # the lane's own rule no longer lists a broken level among the drawings to free (a filled gap and an expired zone stay)
    assert "broken level" not in rules.DRAWING_LIFECYCLE_RULE and "a filled gap's or expired zone's line" in rules.DRAWING_LIFECYCLE_RULE


def test_THE_CASE_a_line_ended_on_its_break_bar_is_still_drawn_with_its_second_point_there():
    drawn = _run(LEVEL.replace("BREAK", KEEP), raw_drawings=True)["drawings_raw"]
    lines = [d for d in drawn if d.get("kind") == "line"]
    assert len(lines) == 1
    props = lines[0]["props"]
    assert (props["x1"], props["x2"]) == (10, 40) and props["y1"] == props["y2"] == DAILY[10]["h"]   # ends on the bar it broke
    assert props["extend"] == "none" and props["color"].lower() == "#2962ff55"                     # not carried on; dimmed


def test_CONTROL_the_measured_build_removed_it_and_nothing_is_left():
    run = _run(LEVEL.replace("BREAK", "bar.remove('lvl')"), raw_drawings=True)
    assert run["drawings_raw"] == [] and run["drawings"]["count"] == 0
    live = _run(LEVEL.replace("bar.index < 40", "bar.index < 9999"), raw_drawings=True)["drawings_raw"]
    assert [d["props"]["extend"] for d in live] == ["right"]    # an unbroken one is still carried to the right


# 4 ── the member's own cycle rules are written out ───────────────────────────────────────────────────────────────────
OWN_RULES = ("The one exception to the single call: when the member spells out their own correction, attempt, follow-through "
             "or reset rules and any of them is not one of these options, write the state machine in the script from bar "
             "values (every state with an exit) instead of calling the helper.")


def _cycle_options():
    sig = next(r[0] for r in TABLE["ta"] if isinstance(r, list) and r[0].startswith("marketCycle("))
    return [p.split("=")[0].strip() for p in sig[sig.index("{") + 1:sig.rindex("}")].split(",")]


def test_the_cycle_steer_sends_rules_it_has_no_option_for_to_the_script():
    assert OWN_RULES in CYCLE_SAY
    # after the options are named and the member's rule is said to win, before anything else
    assert CYCLE_SAY.index("each number a setting") < CYCLE_SAY.index("What the member states wins") < CYCLE_SAY.index(OWN_RULES) \
        < CYCLE_SAY.index("WHOSE BARS")


def test_every_option_the_steer_names_is_one_the_helper_takes():
    opts = _cycle_options()
    mapped = re.findall(r"-> (\w+)(?: and (\w+))?", CYCLE_SAY[:CYCLE_SAY.index("each number a setting")])
    named = {n for pair in mapped for n in pair if n} | set(re.findall(r"\b(exit|waive|symbol): ", CYCLE_SAY))
    assert {"pct", "highLen", "minDay", "maxDay", "gain", "volume", "distMax", "exit", "waive", "symbol"} <= named
    assert named <= set(opts), sorted(named - set(opts))
    # ... and the engine takes each (a call with all of them runs), and names the ones it has when handed one it has not
    call = ("indicator({ outputs: { s: {} }, compute(bar) { const m = bar.ta.marketCycle(OPTS); return { s: m.state === 'correction' ? 1 : 0 } } })")
    took = "{ pct: 8, highLen: 60, minDay: 4, maxDay: 15, gain: 1.5, volume: false, distMax: 5, exit: 'rallyLow', waive: 'halfDay' }"
    assert len(_run(call.replace("OPTS", took))["columns"]["s"]) == len(DAILY)
    with pytest.raises(ssl.ScriptRefused) as why:
        _run(call.replace("OPTS", "{ reset: 'newLow' }"))
    assert "has no option 'reset'" in why.value.sentence
    assert all(o in why.value.sentence for o in opts)
