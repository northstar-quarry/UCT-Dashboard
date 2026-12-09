"""THE JAVASCRIPT LANE AVERAGES A RELEASE READ OVER ITS RELEASES (2026-12-04, capability matrix value oracle, A0202/A0584).

"colour the background orange when latest trailing twelve months gross margin is above its 10-bar average": the
formula lane declines an average of more than RELEASE_TERMS_MAX releases and hands it to the JavaScript lane so that
the releases are averaged. That lane was told how to count monthly and weekly releases only, and never that an N-bar
window of a release read is a window over its releases: it averaged 10 chart bars (the value oracle: background wrong on
130 of 600 bars). No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs

ASK = "colour the background orange when latest trailing twelve months gross margin is above its 10-bar average"


def test_THE_CASE_a_quarterly_read_is_told_its_window_is_over_releases():
    rule = dc.script_release_rule(["EV-FGM-T0"])
    assert rule and "N CHART BARS" in rule and "last N RELEASES" in rule and "each quarter's" in rule


def test_THE_CASE_the_script_turn_carries_it_for_a_company_filing_read():
    text = sjs._request_text(ASK, {"sym": "AMD", "tf": "W"})
    assert "RELEASES WITH NO CHART PERIOD" in text and "last N RELEASES" in text


def test_CONTROL_monthly_counting_is_unchanged_and_a_plain_read_gets_nothing():
    monthly = dc.script_release_rule(["EV-FUR-D0"])
    assert "cannot be told from one that repeated the figure before" in monthly and "last N RELEASES" in monthly
    assert "NO CHART PERIOD" not in monthly
    assert dc.script_release_rule(["SPY", "EV-FRR-D0"]) is None
