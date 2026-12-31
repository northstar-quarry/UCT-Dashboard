"""⭐⭐ (2026-12-11, 600 set A drawing_set-023, fix lane G) EVERY EVENT, NOT THE LATEST.

"Draw a vertical line at each earnings date and a shaded box over the 5 days after" was built on the LATEST-only
earnings read (EV-FRL-D0) in every graded run: the JavaScript walk of 902e6c and the formula patch of 518f57 alike. That
read is empty before the newest report, so one report was marked in 1,499 bars while the reply said "each earnings
session". The every-report read (EV-FRD-D0) holds the whole history. A build for an each / every event ask that reads
only the latest-only read is the lint `each-reads-latest`, repaired with `EACH_EVENT_REPAIR` (and every lint's repair
now comes from ONE table, `door_lints.REPAIRS`)."""
import json

from api.services import door_lints
from api.services import door_self_verify as dsv

ASK = "Draw a vertical line at each earnings date and a shaded box over the 5 days after"


def _sym(read):
    return {"type": "sym", "value": read, "args": [{"type": "series", "name": "close"}]}


def _envelope(read):
    """the shape of the 518f57 formula build: a report session where the days-since read falls"""
    ev = {"type": "op", "name": "<", "args": [_sym(read), {"type": "offset", "value": 1, "args": [_sym(read)]}]}
    return {"ops": [{"op": "create", "name": "Earnings", "placement": "price", "outputs": [{"key": "ev", "tree": ev}]},
                    {"op": "set_marker", "output": "ev", "shape": "flag", "position": "belowBar"}]}


JS_LATEST = """indicator({ name: 'Earnings', pane: 'price', data: ['EV-FRL-D0'], outputs: {},
  compute(bar) { const d = bar.data('EV-FRL-D0'); return {} } })"""


def codes(lane, built, words):
    return [x.code for x in door_lints.lints(lane, built, words)]


def test_THE_LINT_finds_each_earnings_built_on_the_latest_only_read_on_every_lane():
    assert "each-reads-latest" in codes("formula", _envelope("EV-FRL-D0"), ASK)
    assert "each-reads-latest" in codes("js", JS_LATEST, ASK)
    assert "each-reads-latest" in codes("pine", "x = request.security('EV-FRL-D0', 'D', close)", ASK)
    assert "each-reads-latest" in codes("formula", _envelope("EV-FRL-D0"), "shade earnings days in blue")


def test_CONTROLS_the_every_report_read_the_latest_ask_and_an_ask_with_no_events():
    assert "each-reads-latest" not in codes("formula", _envelope("EV-FRD-D0"), ASK)
    assert "each-reads-latest" not in codes("js", JS_LATEST.replace("EV-FRL-D0", "EV-FRD-D0"), ASK)
    for words in ("an anchored VWAP from the most recent earnings report",
                  "shade the 5 days after the last earnings report",
                  "mark the latest earnings dates"):
        assert "each-reads-latest" not in codes("formula", _envelope("EV-FRL-D0"), words), words
    assert "each-reads-latest" not in codes("formula", _envelope("EV-FRL-D0"), "plot the 20 EMA")


def test_THE_REPAIR_names_the_every_report_read():
    note = dsv.repair_note({}, [dsv.Finding("each-reads-latest", "", "it reads the latest-only read")])
    assert door_lints.EACH_EVENT_REPAIR in note and "EV-FRD-D0" in note


def test_EVERY_LINT_carries_its_own_repair_once():
    """(mutant EL-2) the repair note reads ONE table: each lint code the module can raise has a repair there, and a
    repair two codes share is said once"""
    import inspect
    import re
    raised = set(re.findall(r'Lint\("([a-z-]+)"', inspect.getsource(door_lints.lints)))
    assert raised and raised <= set(door_lints.REPAIRS), raised - set(door_lints.REPAIRS)
    for code in raised:
        assert door_lints.REPAIRS[code] in dsv.repair_note({}, [dsv.Finding(code, "", "x")]), code
    both = dsv.repair_note({}, [dsv.Finding("anchor-moves", "", "a"), dsv.Finding("fallback-early", "", "b")])
    assert both.count(door_lints.ANCHOR_LATEST_REPAIR) == 1


def test_THE_VERDICT_carries_the_lint_on_a_build_whose_reads_are_not_run_here():
    v = dsv.with_lints(dsv.Verdict(skipped="declares-reads"), "formula", _envelope("EV-FRL-D0"), ASK)
    assert "each-reads-latest" in [f.code for f in v.findings]
    assert json.dumps(_envelope("EV-FRL-D0"))                                  # fixture is plain JSON


# ── (2026-12-31) the newest report that MEETS a condition ─────────────────────────────────────────
GAP_UP = "anchored vwap from the last earnings day that gapped higher"
JS_EVERY = """indicator({ name: 'Earnings', pane: 'price', data: ['EV-FRD-D0'], outputs: {},
  compute(bar) { const e = bar.earnings(); if (e && e.gap > 0) bar.state.at = bar.index; return {} } })"""


def test_THE_LATEST_THAT_a_condition_on_the_newest_report_is_tested_on_every_report():
    for words in (GAP_UP, "vwap from the last earnings report that beat", "vwap from the last quarter that missed"):
        assert "latest-that" in codes("js", JS_LATEST, words), words
        got = codes("js", JS_EVERY, words)
        assert "latest-that" not in got and "anchor-moves" not in got, (words, got)
    assert "latest-that" in codes("formula", _envelope("EV-FRL-D0"), GAP_UP)


def test_a_reports_gap_is_the_reports_own_on_every_chart():
    """On a weekly chart the bar's open against the bar before is the WEEK's gap; `bar.earnings().gap` is blank there and
    says so (2026-12-31: a drawn weekly chart anchored on a report that had gapped down)."""
    from api.services import door_build_rules as rules, door_lints as lints
    for said in (rules.ANCHOR_LATEST_RULE, lints.LATEST_THAT_REPAIR):
        assert "bar.earnings().gap" in said and "weekly chart" in said


def test_THE_LATEST_THAT_controls_the_plain_latest_report_is_as_before():
    for words in ("an anchored VWAP from the most recent earnings report", "vwap from the last earnings, alert me when price misses it",
                  "a line at the high of the last earnings day, colour gaps up"):
        assert "latest-that" not in codes("js", JS_LATEST, words), words
    assert "anchor-moves" in codes("js", JS_EVERY, "an anchored VWAP from the most recent earnings report")
