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


@pytest.mark.parametrize("drawings", [{"live": {"table": 1, "label": 0}}, {"live": {"label": 12, "line": 1, "box": 2}}, {"live": None},
                                      {"count": 12, "kinds": ["label"]}, None])
@pytest.mark.parametrize("lines", [0, 2])
def test_THE_FINDING_a_build_that_works_is_not_reported_on(drawings, lines):
    """"0 lines plot with values" read as a fault over a table that works (canary BASE: 5 replies; the round: 102 of 229). What was
    drawn is the reply's to say, and is on the chart: UCT's line is kept for what the member would not know (`verified_line`)."""
    assert dsv.line_for(dsv.Verdict(ran=True, facts={**FACTS, "lines": lines}, record={"drawings": drawings})) is None


def test_CONTROL_what_a_member_would_not_know_is_still_said():
    line = dsv.line_for(dsv.Verdict(ran=True, facts={**FACTS, "blank": ["Win rate"]}))
    assert line == "On the newest bar, `Win rate` in the table is blank." and reply_claims.DOOR_LINE.search(line)


def test_THE_FINDING_two_changed_lines_of_a_two_line_script_are_no_rewrite():
    assert sc.kept_lines(WEEK, LAST_WEEK) == (0, 2)
    assert sc.with_kept_line("Done.", {"source": WEEK}, LAST_WEEK) == "Done."


def test_CONTROL_most_of_a_longer_script_rewritten_is_still_said():
    assert sc.REWROTE_LINE in sc.with_kept_line("Done.", {"source": LONG}, LONG.replace("sma", "ema"))
