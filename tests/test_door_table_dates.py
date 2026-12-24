"""⭐⭐ (2026-12-23, rig set n capability-N288) A TABLE'S n/a ON ROWS DATED BEFORE THE CHECK'S FIRST BAR IS NOT SENT BACK.

An event table whose `date` settings start years before the check's bars reads n/a on those rows in the check and has
values on the member's chart, which holds that history. `door_table_dates` runs the build once more with those dates
moved into the bars read: when the table then has its values, the blanks were the dates', and `door_table_blanks`
makes no finding. Controls: a date the member's chart does not reach either, a table that stays n/a with its dates
inside the bars, the kill switch, an intraday chart.
"""
import datetime as dt

from api.services import door_self_verify as sv
from api.services import door_table_blanks as tb
from api.services import door_table_dates as td
from api.services import script_server_lane as ssl


def _weekdays(start, n):
    out, d = [], dt.date.fromisoformat(start)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(int(d.strftime("%Y%m%d")))
        d += dt.timedelta(days=1)
    return out


#: 520 sessions from 2 Jan 2023: the check's window starts there
BARS = [{"t": t, "o": 100 + i * 0.1, "h": 101 + i * 0.1, "l": 99 + i * 0.1, "c": 100.5 + i * 0.1, "v": 1000}
        for i, t in enumerate(_weekdays("2023-01-02", 520))]
FIRST = "2023-01-02"

#: four dated rows before the window and one inside it; each row shows the close at its start and its end
EVENTS = """const D = [['2017-05-01', '2017-05-05'], ['2018-05-07', '2018-05-11'], ['2019-05-06', '2019-05-10'],
  ['2020-05-04', '2020-05-08'], ['2023-05-01', '2023-05-05']]
const inp = {}
D.forEach((p, i) => { inp['s' + i] = { type: 'date', default: p[0], label: 'Start ' + (i + 1) };
                      inp['e' + i] = { type: 'date', default: p[1], label: 'End ' + (i + 1) } })
indicator({ name: 'Dated rows', pane: 'price', inputs: inp, outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    const st = bar.state, d = bar.session.day
    if (!st.ev) st.ev = D.map(() => ({}))
    for (let i = 0; i < D.length; i++) {
      const s = bar.input['s' + i], e = bar.input['e' + i], v = st.ev[i]
      if (d >= s && d <= e) { if (v.a == null) v.a = bar.close; v.b = bar.close }
    }
    if (bar.isLast) {
      const rows = [['Row', 'Start close', 'End close']]
      for (let i = 0; i < D.length; i++) {
        const v = st.ev[i]
        rows.push(['Row ' + (i + 1), v.a == null ? 'n/a' : v.a.toFixed(2), v.b == null ? 'n/a' : v.b.toFixed(2)])
      }
      bar.table('ev', null, rows)
    }
    return { v: bar.close }
  } })"""

#: the same dated rows, but a column read from a stop above every close: n/a wherever the dates are
STOPPED = EVENTS.replace("v.b == null ? 'n/a' : v.b.toFixed(2)",
                         "bar.size({ account: 100000, riskPct: 1, stop: bar.close + 5 }) === null ? 'n/a' : 'x1'")
STOPPED = STOPPED.replace("v.a == null ? 'n/a' : v.a.toFixed(2)",
                          "bar.size({ account: 100000, riskPct: 1, stop: bar.close + 5 }) === null ? 'n/a' : 'x2'")


def _record(source, bars=BARS, inputs=None):
    run = ssl.run(source, bars, **({"inputs": inputs} if inputs else {}))
    return run, sv.run_record(run["meta"], run["columns"], run["drawings"])


def _rerun(source, bars=BARS):
    return lambda on: ssl.run(source, bars, inputs=on)


def test_THE_CASE_rows_dated_before_the_bars_are_not_a_mostly_blank_table():
    run, record = _record(EVENTS)
    assert run["drawings"]["blank"] == {"table": "ev", "values": 2, "blank": 8}
    assert [f.code for f in tb.mostly_blank(record)] == ["table-blank"]          # what the door sent back before
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", _rerun(EVENTS), reach=lambda: "2000-01-03")
    assert fact == {"first": FIRST, "moved": 8, "blank": 8, "blank_moved": 0, "values_moved": 10}
    assert tb.mostly_blank(out) == []
    assert tb.said_with("Done.", out) == "Done."                              # and nothing is said of it
    assert tb.mostly_blank(record), "the record handed in is not changed"


def test_CONTROL_a_date_the_chart_does_not_reach_either_is_a_blank_of_the_chart():
    run, record = _record(EVENTS)
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", _rerun(EVENTS), reach=lambda: "2022-03-01")
    assert fact is None and out is record and tb.mostly_blank(out)
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", _rerun(EVENTS), reach=lambda: None)   # not known
    assert fact is None and tb.mostly_blank(out)


def test_CONTROL_blanks_that_are_not_the_dates_are_still_sent_back():
    run, record = _record(STOPPED)
    assert tb.mostly_blank(record)
    calls = []

    def rerun(on):
        calls.append(on)
        return ssl.run(STOPPED, BARS, inputs=on)
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", rerun, reach=lambda: "2000-01-03")
    assert calls, "the moved run was made"
    assert fact is None and out is record and tb.mostly_blank(out)


def test_CONTROL_no_run_for_a_table_with_its_values_or_a_build_with_no_dates():
    calls = []

    def rerun(on):
        calls.append(on)
        return {}
    run, record = _record(EVENTS, inputs={f"s{i}": "2023-05-01" for i in range(4)} | {f"e{i}": "2023-05-05" for i in range(4)})
    assert not tb.mostly_blank(record)
    assert td.marked(record, run["meta"], BARS, "X", "D", rerun, reach=lambda: "2000-01-03") == (record, None)
    undated = {"pane": None, "outputs": {}, "drawings": {"blank": {"table": "t", "values": 0, "blank": 6}}}
    assert td.marked(undated, {"inputs": {"n": {"type": "int", "default": 3}}}, BARS, "X", "D", rerun,
                     reach=lambda: "2000-01-03") == (undated, None)
    assert calls == []


def test_CONTROL_the_kill_switch_and_an_intraday_chart_change_nothing(monkeypatch):
    run, record = _record(EVENTS)
    assert td.marked(record, run["meta"], BARS, "X", "5", _rerun(EVENTS), reach=lambda: "2000-01-03") == (record, None)
    monkeypatch.setenv(td.ENV, "off")
    assert td.marked(record, run["meta"], BARS, "X", "D", _rerun(EVENTS), reach=lambda: "2000-01-03") == (record, None)


def test_a_day_moves_forward_by_whole_years_onto_the_first_bar_or_after():
    assert td.moved("2019-05-06", FIRST) == "2023-05-06"
    assert td.moved("2022-12-30", FIRST) == "2023-12-30"
    assert td.moved("2020-02-29", FIRST) == "2023-02-28"
    assert td.moved("2022-01-02", FIRST) == "2023-01-02"
    assert td.moved("not a day", FIRST) is None
    assert td.early_dates({"s": {"type": "date", "default": "2019-05-06"}, "e": {"type": "date", "default": "2023-02-01"},
                           "n": {"type": "text", "default": "2019-05-06"}}, FIRST, "2000-01-03") == [("s", "2019-05-06")]


def test_the_check_marks_the_record_it_hands_on(monkeypatch):
    monkeypatch.setattr(td, "chart_first_day", lambda sym, tf: "2000-01-03")
    v = sv._verify_js(EVENTS, "a table of my dated rows", {"sym": "AAPL", "tf": "D"}, bars=list(BARS))
    assert v.ran, v.skipped
    assert v.facts.get(td.FACT, {}).get("moved") == 8
    assert tb.mostly_blank(v.record) == []


def test_CONTROL_the_check_with_no_known_reach_hands_on_the_table_as_it_read(monkeypatch):
    monkeypatch.setattr(td, "chart_first_day", lambda sym, tf: None)
    v = sv._verify_js(EVENTS, "a table of my dated rows", {"sym": "AAPL", "tf": "D"}, bars=list(BARS))
    assert v.ran, v.skipped
    assert td.FACT not in v.facts
    assert [f.code for f in tb.mostly_blank(v.record)] == ["table-blank"]
