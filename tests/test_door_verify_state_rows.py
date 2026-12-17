"""⭐⭐ (2026-12-16, dev asks J027 and L016) THE CHECK'S OWN LINE NEVER FAULTS A STATE SHOWN ON EVERY BAR, AND COUNTS A
SHADING BY ITS STRETCHES."""
from api.services import door_self_verify as dsv

N = 240
META = {"outputs": {"sqz": {"type": "marker", "label": "Squeeze dots", "barColor": True}}}
EVENTS = dsv.intent_of("squeeze shown as dots on a zero line with buy signals")
codes = lambda fs: [f.code for f in fs]


def test_THE_CASE_a_row_of_dots_in_two_colours_is_a_state_not_a_signal_on_every_bar():
    colours = [39167 if i % 7 < 3 else 7895942 for i in range(N)]
    assert dsv.check_events(META, {"sqz": [0.0001] * N, "sqz__color": colours}, EVENTS) == []


def test_a_marker_on_every_bar_in_one_colour_is_still_found():
    assert codes(dsv.check_events(META, {"sqz": [1] * N, "sqz__color": [39167] * N}, EVENTS)) == ["fires-every-bar"]
    assert codes(dsv.check_events(META, {"sqz": [1] * N}, EVENTS)) == ["fires-every-bar"]


def test_THE_CASE_a_shading_is_counted_by_its_stretches():
    bars = [{"t": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}"} for i in range(N)]
    meta = {"outputs": {"hour": {"type": "background", "label": "Last hour"}}}
    col = [1 if i % 20 >= 17 else 0 for i in range(N)]            # 12 stretches of 3 bars
    e = dsv._facts("AAPL", "D", bars, meta, {"hour": col}, True)["events"][0]
    assert (e["count"], e["on"]) == (12, 36)
    assert "`Last hour` fired 12 times" in (dsv.verified_line(dsv._facts("AAPL", "D", bars, meta, {"hour": col}, True)) or "")


def test_a_marker_is_still_counted_by_its_bars():
    bars = [{"t": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}"} for i in range(N)]
    meta = {"outputs": {"buy": {"type": "marker", "label": "Buy"}}}
    col = [1 if i % 20 >= 17 else 0 for i in range(N)]
    assert dsv._facts("AAPL", "D", bars, meta, {"buy": col}, True)["events"][0]["count"] == 36
