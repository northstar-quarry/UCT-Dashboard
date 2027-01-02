"""A line on a scale of its own (`ownScale`) is never judged against the pane's other lines, or against price."""
from api.services import door_self_verify as dsv

BARS = [{"t": 1700000000 + i * 86400, "o": 100, "h": 101 + i % 5, "l": 99, "c": 100 + i % 5, "v": 1} for i in range(60)]
WIDE = {"pct": [60.0 + i % 7 for i in range(60)], "beta": [0.01 + (i % 9) / 1000 for i in range(60)]}


def _meta(pane, own):
    beta = {"type": "line", "label": "Beta", **({"ownScale": True} if own else {})}
    return {"pane": pane, "outputs": {"pct": {"type": "line", "label": "Percent"}, "beta": beta}}


def test_THE_CASE_a_small_line_with_its_own_scale_is_not_called_flat():
    assert [f.code for f in dsv.check_one_scale(_meta("own", False), WIDE)] == ["mixed-scale"]
    assert dsv.check_one_scale(_meta("own", True), WIDE) == []


def test_over_the_candles_it_is_not_off_the_price_scale():
    only = {"pct": [100.0 + i % 5 for i in range(60)], "beta": WIDE["beta"]}
    assert "off-price-scale" in [f.code for f in dsv.check_scale(_meta("price", False), only, BARS)]
    assert "line-off-view" in [f.code for f in dsv.check_line_view(_meta("price", False), only, BARS)]
    assert dsv.check_scale(_meta("price", True), only, BARS) == []
    assert dsv.check_line_view(_meta("price", True), only, BARS) == []


def test_a_steady_level_on_its_own_scale_is_not_called_off_the_chart():
    level = {"pct": [100.0 + i % 5 for i in range(60)], "beta": [140.0] * 60}
    assert [f.key for f in dsv.check_level_view(_meta("price", False), level, BARS)] == ["beta"]
    assert dsv.check_level_view(_meta("price", True), level, BARS) == []
