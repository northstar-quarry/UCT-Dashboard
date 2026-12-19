"""(2026-12-19, ten grader notes: "the build draws its own 200-day line exactly over the page's SMA 200") the door is
told what the member's chart already draws, by name."""
from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs


def test_the_names_are_bounded_plain_and_distinct():
    raw = ["SMA 50", "SMA  200", "SMA 50", "RSI (14)", "<script>", 7, "x" * 60, ""] + [f"EMA {i}" for i in range(30)]
    names = dc.on_chart_names(raw)
    assert names[:3] == ["SMA 50", "SMA 200", "RSI (14)"]
    assert len(names) == dc.ON_CHART_MAX and all(len(n) <= dc.ON_CHART_NAME_MAX for n in names)
    assert dc.on_chart_names(None) == [] and dc.on_chart_names("SMA 50") == [] and dc.on_chart_names({"a": 1}) == []


def test_the_script_writer_is_told_and_only_when_the_window_named_some(monkeypatch):
    chart = {"sym": "AAPL", "tf": "D", "on": ["SMA 50", "SMA 200"]}
    line = dc.on_chart_line(chart)
    assert line.startswith(" The member's chart already draws: SMA 50, SMA 200. ") and dc.ON_CHART_RULE in line
    assert dc.on_chart_line({"sym": "AAPL", "tf": "D"}) == "" and dc.on_chart_line(None) == ""
    said = sjs._request_text("buy when price closes above the 200-day average", chart)
    assert line in said
    bare = sjs._request_text("buy when price closes above the 200-day average", {"sym": "AAPL", "tf": "D"})
    assert "already draws" not in bare and said.replace(line, "") == bare        # nothing else moves
    monkeypatch.setenv("DOOR_ON_CHART", "off")
    assert dc.on_chart_line(chart) == "" and sjs._request_text("x above the 200-day average", chart) == sjs._request_text(
        "x above the 200-day average", {"sym": "AAPL", "tf": "D"})
