"""(2026-12-12, canary BASE, both reps) UCT's own two lines said what the member did not see: a table-only build was told
as "0 lines plot with values", and a two-line script with its asked lines changed as "I had to rewrite most of it"."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv, reply_claims, script_conversation as sc

FACTS = {"bars": 260, "sym": "AAPL", "tf": "D", "events": [], "lines": 0, "lookahead_checked": True}
WEEK = ('//@version=5\nindicator("Week high line", overlay=true)\nwh = request.security(syminfo.tickerid, "W", high)\n'
        'plot(wh, "Weekly high", color=color.orange)')
LAST_WEEK = WEEK.replace('"W", high', '"W", high[1], lookahead = barmerge.lookahead_on').replace("Weekly high", "Last week")
LONG = "//@version=5\nindicator('x')\n" + "\n".join(f"v{i} = ta.sma(close, {i + 2})" for i in range(6))


@pytest.mark.parametrize("drawings,said", [
    ({"live": {"label": 0, "line": 0, "box": 0, "table": 1, "other": 0}, "ops": 3}, "it draws 1 table, with"),
    ({"live": {"label": 12, "line": 1, "box": 2}}, "it draws 12 labels, 1 line and 2 boxes, with"),
    ({"live": None}, "it runs with no error and"), ({"count": 0, "kinds": []}, "it runs with no error and"),
    ({"count": 12, "kinds": ["label"]}, "it draws 12 labels, with"),                       # the JavaScript lane's facts
    ({"count": 14, "kinds": ["box", "label"]}, "it draws labels and boxes, with"), (None, "it runs with no error and"),
])
def test_THE_FINDING_a_build_with_no_line_is_told_by_what_it_draws(drawings, said):
    line = dsv.line_for(dsv.Verdict(ran=True, facts=FACTS, record={"drawings": drawings}))
    assert line == f"Checked on 260 AAPL daily bars: {said} no look-ahead."
    assert reply_claims.DOOR_LINE.search(line)                                          # still UCT's own line


def test_CONTROL_a_build_with_lines_is_told_as_before():
    table = {"drawings": {"live": {"table": 1}}}
    assert dsv.line_for(dsv.Verdict(ran=True, facts={**FACTS, "lines": 2}, record=table)) == (
        "Checked on 260 AAPL daily bars: 2 lines plot with values and no look-ahead.")


def test_THE_FINDING_two_changed_lines_of_a_two_line_script_are_no_rewrite():
    assert sc.kept_lines(WEEK, LAST_WEEK) == (0, 2)
    assert sc.with_kept_line("Done.", {"source": WEEK}, LAST_WEEK) == "Done."


def test_CONTROL_most_of_a_longer_script_rewritten_is_still_said():
    assert sc.REWROTE_LINE in sc.with_kept_line("Done.", {"source": LONG}, LONG.replace("sma", "ema"))
