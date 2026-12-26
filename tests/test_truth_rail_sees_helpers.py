"""(2026-12-25, rig P6475n capability-N086) THE REPLY-TRUTH RAIL SEES EVERY DRAWING HELPER, AND TRUSTS THE RUN.

A position sizer drew its table with `bar.rows` (the prelude's table helper). The reply check wrote "A table shows the
candle's date, entry, stop ..." and "If the count is limited by the account, the table says so."; the truth pass
(`reply_voice_truth.truthful`) cut both as claims of a table the build does not draw, because the build's static list
(`door_check.artifact_of`) knew `bar.table` and not `bar.rows`. The member read no word for the table on the chart.

Now:
* the static list knows the helpers that draw (`helperTable.json`): ``bar.rows`` is a table, ``bar.linefill`` the
  shading between two lines, ``bar.trade.enter`` / ``add`` / ``exit`` / ``move`` place trades;
* when the turn ran on the chart's bars, a kind of drawing the run made backs the claim, whatever helper drew it
  (`reply_claims.RUN_BACKS`, ``DOOR_TRUTH_TRUSTS_RUN=off``: the static list alone);
* a build that draws no table still loses its table claim.
The programs and replies are written for this test.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import reply_claims as rc
from api.services import reply_voice_truth as rvt
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(40)]

SIZER = """indicator({ name: 'Sizer', pane: 'price', outputs: { v: { type: 'value' } },
  compute(bar) {
    if (bar.isLast) {
      const en = bar.high + 0.01, st = bar.low
      bar.line('entry', bar.index - 1, en, bar.index, en, { color: '#facc15', extend: 'right' })
      bar.line('stop', bar.index - 1, st, bar.index, st, { color: '#ef4444', extend: 'right' })
      bar.rows('size', null, [['Entry', en, 'price'], ['Stop', st, 'price'], ['Risk / share', en - st, 'price'],
        ['Shares', bar.size({ account: 100000, riskPct: 1, stop: st, entry: en }), 'shares']], { header: ['Size', ''] })
    }
    return { v: bar.close }
  } })"""
#: the shape the reply check wrote on the rig (in this test's own words)
CHECKED = ("A yellow line marks the entry just over the high and a red line the stop at the low, both carried right. "
           "A table shows the entry, the stop, the risk per share and the share count. "
           "If the account caps the count, the table says so. Want the count as a label too?")
TABLE_SENTENCES = ("A table shows the entry, the stop, the risk per share and the share count.",
                   "If the account caps the count, the table says so.")


def _record(src):
    run = ssl.run(src, BARS)
    return dsv.run_record(run["meta"], run["columns"], run["drawings"])


def _truthful(src, reply, record):
    result = {"ok": True, "turn": "js", "reply": reply, "script": {"name": "x", "source": src}}
    return rvt.truthful(result, "size a position", view={"empty": True}, trace={"run_record": record, "js": {}})


# ── the live shape ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_LIVE_SHAPE_a_bar_rows_table_keeps_both_table_sentences():
    out = _truthful(SIZER, CHECKED, _record(SIZER))
    for s in TABLE_SENTENCES:
        assert s in out["reply"], out["reply"]


def test_THE_LIVE_SHAPE_with_no_run_the_static_list_knows_bar_rows():
    assert "table" in rc.build_visuals("js", SIZER)
    out = _truthful(SIZER, CHECKED, None)
    assert all(s in out["reply"] for s in TABLE_SENTENCES)


def test_CONTROL_a_build_that_draws_no_table_still_loses_its_table_claim():
    no_table = SIZER.replace("bar.rows(", "void (").replace("{ header: ['Size', ''] })", "0)")
    assert "table" not in (rc.build_visuals("js", no_table) or set())
    out = _truthful(no_table, CHECKED, _record(no_table))
    assert TABLE_SENTENCES[0] not in out["reply"] and "red line the stop" in out["reply"]


# ── each helper that draws, in the static list ─────────────────────────────────────────────────────────────────────
FILL = """indicator({ name: 'Band', pane: 'price', outputs: { v: { type: 'value' } },
  compute(bar) {
    if (bar.isLast) {
      const a = bar.line('hi', bar.index - 10, bar.high, bar.index, bar.high, { color: '#22c55e' })
      const b = bar.line('lo', bar.index - 10, bar.low, bar.index, bar.low, { color: '#22c55e' })
      bar.linefill('band', a, b, { color: 'rgba(34,197,94,0.2)' })
    }
    return { v: bar.close }
  } })"""
TRADES = """indicator({ name: 'Breakout', pane: 'price', outputs: { v: { type: 'value' } },
  compute(bar) {
    if (bar.close > bar.past('high', 1)) bar.trade.enter('long', { stop: bar.low })
    return { v: bar.close }
  } })"""


@pytest.mark.parametrize("src, kind, sentence", [
    (SIZER, "table", "A table shows the entry and the stop."),
    (FILL, "fill", "A green fill shades the space between the two lines."),
    (TRADES, "strategy", "It enters a long on each close over the prior high."),
])
def test_EACH_HELPER_is_in_the_static_list_and_its_claim_stands(src, kind, sentence):
    assert kind in rc.build_visuals("js", src)
    assert rc.drawn_claims(sentence, rc.build_visuals("js", src)) == []


@pytest.mark.parametrize("sentence", ["A green fill shades the space between the two lines.",
                                      "It enters a long on each close over the prior high."])
def test_CONTROL_without_the_helper_the_claim_is_cut(sentence):
    plain = "indicator({ name: 'x', pane: 'price', outputs: { v: {} }, compute(bar) { return { v: bar.close } } })"
    assert rc.drawn_claims(sentence, rc.build_visuals("js", plain))


# ── the run's own drawings back a claim ────────────────────────────────────────────────────────────────────────────
def test_THE_RUN_backs_a_kind_the_static_list_does_not_see(monkeypatch):
    claim = "A table lists the entry and the stop."
    static = frozenset({"line_drawing"})                # a helper the list does not know yet
    assert rc.run_kinds({"drawings": {"count": 3, "kinds": ["line", "table"]}}) == {"line", "table"}
    assert rc.drawn_claims(claim, static, {"table": 3}, frozenset({"line", "table"})) == []
    assert rc.drawn_claims(claim, static, {"table": 0}, frozenset({"line"}))       # CONTROL: the run drew none
    monkeypatch.setenv(rc.TRUST_RUN_ENV, "off")                                    # SWITCH OFF: the static list alone
    assert rc.drawn_claims(claim, static, {"table": 3}, frozenset({"line", "table"}))


def test_THE_RUN_pine_live_counts_are_read():
    assert rc.run_kinds({"drawings": {"live": {"label": 0, "table": 1, "line": 2}, "ops": 3}}) == {"table", "line"}
    assert rc.run_kinds({"drawings": {"count": 0, "kinds": ["table"]}}) == frozenset()
    assert rc.run_kinds(None) == frozenset()


def test_THE_RUN_backs_the_truth_pass_where_the_static_list_is_blind(monkeypatch):
    # a helper the static list does not know yet draws the table: the run's own record keeps the reply's sentences
    monkeypatch.setattr(rc, "build_visuals", lambda *a, **k: frozenset({"line_drawing"}))
    record = _record(SIZER)
    out = _truthful(SIZER, CHECKED, record)
    assert all(s in out["reply"] for s in TABLE_SENTENCES), out["reply"]
    monkeypatch.setenv(rc.TRUST_RUN_ENV, "off")                                    # SWITCH OFF: cut, as before
    out = _truthful(SIZER, CHECKED, record)
    assert not any(s in out["reply"] for s in TABLE_SENTENCES)


def test_THE_RUN_a_label_word_inside_a_table_the_run_drew_is_not_a_label_claim():
    said = "Each row of the table carries a green label for a long."
    assert rc.drawn_claims(said, frozenset({"line_drawing"}), {"table": 3, "label": 0},
                           frozenset({"line", "table"})) == []
