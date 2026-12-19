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


# ── (2026-12-19, dev asks J027 and J028 on master 1137c895c6) two more false lines of the check's own ──────────────
LINE = {"outputs": {"dots": {"type": "line", "label": "Squeeze dots", "style": "circles", "barColor": True}}}


def test_THE_FINDING_a_line_of_dots_at_zero_in_two_colours_is_a_state_not_a_signal_that_never_fired():
    colours = [39167 if i % 7 < 3 else 7895942 for i in range(N)]
    assert dsv.check_events(LINE, {"dots": [0] * N, "dots__color": colours}, EVENTS) == []


def test_CONTROL_a_line_at_zero_in_one_colour_or_none_is_still_a_signal_that_never_fired():
    assert codes(dsv.check_events(LINE, {"dots": [0] * N, "dots__color": [39167] * N}, EVENTS)) == ["never-fires"]
    assert codes(dsv.check_events(LINE, {"dots": [0] * N}, EVENTS)) == ["never-fires"]


TWO_PANES = {"pane": "price", "outputs": {"adr": {"type": "value", "label": "ADR"},
                                          "udr": {"type": "line", "label": "Up/down volume ratio", "pane": "own"}}}
COLS = {"adr": [1.5 + i * .01 for i in range(N)], "udr": [0.5 + (i % 9) * .1 for i in range(N)]}
BARS = [{"t": 1_700_000_000 + 86400 * i, "o": 10, "h": 11, "l": 9, "c": 10 + (i % 5) * .1, "v": 1} for i in range(N)]
PLAIN = dsv.intent_of("a stats table and a ratio line in a pane of its own")
SRC = "indicator({ compute(bar) { if (bar.isLast) bar.table('stats', 'top_right', [['ADR', '1.5']]); return {} } })"


def test_THE_FINDING_a_pane_that_holds_the_program_s_table_is_not_empty():
    drew = {"count": 1, "kinds": {"table": 1}}
    assert "pane-empty" not in codes(dsv.js_checks(SRC, TWO_PANES, COLS, BARS, PLAIN, None, drew))


def test_CONTROL_with_no_drawing_the_empty_pane_is_still_found_and_another_pane_s_is_never_excused():
    assert "pane-empty" in codes(dsv.js_checks("indicator({})", TWO_PANES, COLS, BARS, PLAIN, None, {"count": 0}))
    other = {"pane": "price", "outputs": {"ma": {"type": "line", "label": "Average"},
                                          "r": {"type": "value", "label": "Ratio", "pane": "own"}}}
    cols = {"ma": [10 + i * .01 for i in range(N)], "r": COLS["udr"]}
    assert "pane-empty" in codes(dsv.js_checks(SRC, other, cols, BARS, PLAIN, None, {"count": 1, "kinds": {"table": 1}}))

