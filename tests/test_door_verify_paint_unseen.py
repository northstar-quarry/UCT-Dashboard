"""⭐⭐ (2026-12-12, fix lane G) a build that shows only what hidden outputs colour is NOT CHECKED, and says nothing.

Canary A1 session_seasonal-023: two hidden flags painting the background. The run carries no values for a hidden output,
so the check saw nothing and still called the build clean."""
import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve

BARS = [{"t": 20240100 + i, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 10.0} for i in range(60)]
PATCH = {"ops": [{"op": "create", "outputs": [{"key": "h", "label": "Half day"}]},
                 {"op": "set_paint", "output": "h", "channel": "bgcolor", "color": "#FF9800"}]}


def _verdict(monkeypatch, outputs, columns, drawings=None, words="shade the half days"):
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", lambda req, **kw: {"ok": True, "meta": {"pane": "price", "outputs": outputs},
                                                        "columns": columns, "drawings": drawings})
    return dsv.verify_formula(PATCH, words, {"sym": "SPY", "tf": "D"}, bars=BARS)


HIDDEN = {"h": {"type": "line", "label": "Half day", "hidden": True}}


@pytest.mark.parametrize("columns", [{}, {"h": [None] * 60}])
def test_A_BUILD_SEEN_ONLY_THROUGH_HIDDEN_OUTPUTS_is_not_checked(monkeypatch, columns):
    v = _verdict(monkeypatch, HIDDEN, columns)
    assert not v.ran and v.skipped == "paint-unseen" and dsv.line_for(v) is None


def test_CONTROLS_a_drawn_line_a_carried_column_and_a_live_drawing_are_checked(monkeypatch):
    line = {"c": {"type": "line", "label": "Close", "hidden": False}}
    closes = [float(i) for i in range(60)]
    assert _verdict(monkeypatch, {**HIDDEN, **line}, {"c": closes}).ran
    assert _verdict(monkeypatch, HIDDEN, {"h": closes}).ran                       # once the run carries hidden outputs
    assert _verdict(monkeypatch, HIDDEN, {}, {"live": {"label": 1}}).ran


def test_WHAT_THE_BUILD_ITSELF_LACKS_is_still_found(monkeypatch):
    v = _verdict(monkeypatch, HIDDEN, {}, words="a table of half days")
    assert [f.code for f in v.findings] == ["table-missing"]
