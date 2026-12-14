"""⭐⭐ (2026-12-14, set d impossible_refuse-D003) A MOVING PRICE-PANE LINE FAR FROM THE BARS IN VIEW IS A FINDING
(`door_self_verify.check_line_view`): an oil ETF rebased on XLE's first bar of 2007 ended at 9.8 beside candles near 90."""
from api.services import door_self_verify as sv


def _bars(n=400, at=90.0):
    return [{"o": at, "h": at + 1 + (i % 3), "l": at - 1 - (i % 2), "c": at} for i in range(n)]


def _meta(**spec):
    return {"pane": "price", "outputs": {"oil": {"type": "line", "title": "Oil ETF", **spec}}}


def test_the_d003_overlay_drawn_near_ten_beside_bars_near_ninety_is_found():
    col = [9.0 + (i % 7) * 0.2 for i in range(400)]
    f = sv.check_line_view(_meta(), {"oil": col}, _bars())
    assert [x.code for x in f] == ["line-off-view"] and "rebase it on a bar in view" in f[0].sentence


def test_it_is_a_finding_the_run_checks_hold_and_a_member_fact():
    col = [9.0 + (i % 7) * 0.2 for i in range(400)]
    found = sv.run_checks(_meta(), {"oil": col}, _bars(), sv.Intent())
    assert "line-off-view" in [x.code for x in found] and "line-off-view" in sv.MEMBER_FACTS


def test_CONTROL_a_slow_average_lagging_a_strong_run_is_not():
    bars = [{"o": 60 + i * 0.1, "h": 61 + i * 0.1, "l": 59 + i * 0.1, "c": 60 + i * 0.1} for i in range(400)]
    sma = [55 + i * 0.07 for i in range(400)]          # ~73-83 in view against price ~84-100: under, not half
    assert sv.check_line_view(_meta(), {"oil": sma}, bars) == []


def test_CONTROL_a_level_and_an_own_pane_line_are_not_this_check():
    assert sv.check_line_view(_meta(), {"oil": [9.0] * 400}, _bars()) == []          # a level: `level-off-view`
    own = {"pane": "own", "outputs": {"oil": {"type": "line"}}}
    assert sv.check_line_view(own, {"oil": [9.0 + i % 3 for i in range(400)]}, _bars()) == []


def test_CONTROL_a_line_only_partly_far_is_not():
    col = [9.0 + (i % 7) * 0.2 if i < 340 else 88.0 + (i % 3) for i in range(400)]  # in view: 90 of 150 far
    assert sv.check_line_view(_meta(), {"oil": col}, _bars()) == []
