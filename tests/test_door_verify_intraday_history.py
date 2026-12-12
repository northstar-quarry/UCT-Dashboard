"""⭐⭐ (2026-12-12, fix lane G) WHAT THE SELF-CHECK SAYS OF AN INTRADAY LINE IS TRUE OF THE SESSIONS IT CHECKED.

On 1,500 five-minute bars (about 8 sessions with extended hours) a working hour-by-hour table over 20 sessions was said to
have "no value on any bar", and an average's minimum was cut from 5 earlier sessions to 2 so that something showed. The
check now runs on the deepest bars this server holds (up to the JavaScript sandbox's 5,000), and an absence it finds there
is said of those sessions only while the member's chart may load more. Synthetic bars."""
import datetime as dt
import re
from pathlib import Path

from api.services import door_self_verify as dsv
from api.services import script_server_lane

ROOT = Path(__file__).resolve().parents[1]
ET = dsv._ET


def _intraday(sessions, per=78):
    out, day = [], dt.date(2026, 11, 30)
    while len(out) < sessions * per:
        if day.weekday() < 5:
            start = dt.datetime.combine(day, dt.time(9, 30), tzinfo=ET).timestamp()
            for i in range(per - 1, -1, -1):
                c = 100 + (len(out) % 17) / 10
                out.append({"t": int(start + i * 300), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
        day -= dt.timedelta(days=1)
    return out[::-1]


BARS = _intraday(40)
CHART = {"sym": "SPY", "tf": "5"}


def _after(n_sessions):
    """A line with a value only once `n_sessions` sessions have begun."""
    return ("indicator({ name: 'x', pane: 'own', inputs: {}, outputs: { v: { type: 'line', label: 'Average' } }, "
            "compute: function(bar) { var n = bar.state.n || 0; var d = bar.state.d; "
            "var day = Math.floor((bar.time - 18000000) / 86400000); if (day !== d) { n = n + 1; bar.state.d = day } "
            f"bar.state.n = n; return {{ v: n > {n_sessions} ? bar.close : null }} }} }})")


def _check(monkeypatch, sessions_needed, held=BARS):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: held[-cap:])
    return dsv.verify_js(_after(sessions_needed), "plot it", CHART)


def test_A_LINE_WITH_VALUES_DEEPER_IN_THE_HELD_BARS_is_not_called_empty(monkeypatch):
    short = [f.code for f in dsv.verify_js(_after(30), "plot it", CHART, BARS[-1500:]).findings]
    assert short == ["plots-empty"]                      # the depth that was used
    v = _check(monkeypatch, 30)                          # past 1,500 bars (19 sessions), within the 3,120 held
    assert v.ran and v.findings == [], [f.sentence for f in v.findings]


def test_AN_ABSENCE_is_said_of_the_sessions_checked_and_no_further(monkeypatch):
    v = _check(monkeypatch, 60)
    assert [f.code for f in v.findings] == ["plots-empty"]
    said = dsv.line_for(v)
    assert "`Average` has no value in the newest 40 sessions, and older sessions were not checked" in said
    assert "on any bar" not in said and "3120 SPY 5-minute bars" in said
    note = dsv.repair_note(v.facts, v.findings)
    assert "Only 40 sessions were checked" in note and "send the same build unchanged" in note


def test_CONTROL_a_daily_chart_and_a_whole_intraday_history_keep_the_plain_sentence():
    f = [dsv.Finding("plots-empty", "v", "`A` has no value on any bar")]
    assert dsv.within_held(f, BARS, "D") == f
    assert dsv.within_held(f, BARS * 7, "5") == f        # as many bars as the chart loads
    assert "Only" not in dsv.repair_note({}, f)


def test_EVERY_ABSENCE_reads_as_a_sentence_and_no_other_finding_changes():
    fs = [dsv.Finding("never-fires", "e", "`Buy` never fired"),
          dsv.Finding("drawings-none", "", "its boxes draw nothing on any of these bars"),
          dsv.Finding("plots-flat", "v", "`A` is 0 on every bar")]
    got = [f.sentence for f in dsv.within_held(fs, BARS[-78:], "5")]
    assert got == ["`Buy` did not fire in the newest 1 session, and older sessions were not checked",
                   "its boxes draw nothing in the newest 1 session, and older sessions were not checked",
                   "`A` is 0 on every bar"]
    line = dsv.off_line({"sym": "SPY", "tf": "5", "bars": 78}, dsv.within_held(fs[1:2], BARS[-78:], "5"))
    assert "not shown on the chart" not in line          # only these sessions were looked at


def test_the_sentences_are_the_ones_the_checks_write():
    src = (ROOT / "api/services/door_self_verify.py").read_text(encoding="utf-8")
    for whole, _part in dsv.ABSENT_SAYS.values():
        assert re.search(re.escape(whole) + r'"\)', src), whole


def test_SESSIONS_are_new_york_days():
    evening = dt.datetime(2026, 11, 30, 19, 55, tzinfo=ET).timestamp()       # 00:55 the next day in UTC
    morning = dt.datetime(2026, 11, 30, 9, 30, tzinfo=ET).timestamp()
    assert dsv.sessions_in([{"t": morning}, {"t": evening}, {"t": evening * 1000}]) == 1


def test_the_depths_are_the_chart_s_and_the_sandbox_s():
    js = (ROOT / "app/src/utils/historyPrepend.js").read_text(encoding="utf-8")
    assert int(re.search(r"LAKE_PREFETCH_TARGET_BARS = (\d+)", js).group(1)) == dsv.CHART_INTRADAY_BARS
    assert dsv.CONFIRM_INTRADAY_CAP == script_server_lane.MAX_BARS


def test_A_LEVEL_NOT_REACHED_IN_THE_FEW_SESSIONS_HELD_is_no_fault():
    f = [dsv.Finding("level-off-range", "g", "the level `full` at 100 is outside the series' range 1 to 59")]
    assert dsv.within_held(f, BARS, "5") == []
    assert dsv.within_held(f, BARS, "D") == f            # CONTROL: a daily chart's whole history


def _flat(pane, value):
    meta = {"pane": pane, "outputs": {"v": {"type": "line", "label": "Opening range high"}}}
    return [f.code for f in dsv.run_checks(meta, {"v": [value] * len(BARS)}, BARS, dsv.intent_of("plot the opening range high"))]


def test_A_PRICE_LEVEL_HELD_FOR_EVER_is_not_called_flat():
    assert _flat("price", 101.0) == []                   # the bars run 99 to 102.6
    assert "plots-flat" in _flat("pane", 101.0)          # CONTROL: a study of its own stuck on one value
    assert "plots-flat" in _flat("price", 0.0)           # CONTROL: not a price
