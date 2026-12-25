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
STOPPED = (EVENTS
           .replace("v.b == null ? 'n/a' : v.b.toFixed(2)",
                    "bar.size({ account: 100000, riskPct: 1, stop: bar.close + 5 }) === null ? 'n/a' : 'x1'")
           .replace("v.a == null ? 'n/a' : v.a.toFixed(2)",
                    "bar.size({ account: 100000, riskPct: 1, stop: bar.close + 5 }) === null ? 'n/a' : 'x2'"))


def _record(source, bars=BARS, inputs=None):
    run = ssl.run(source, bars, **({"inputs": inputs} if inputs else {}))
    return run, sv.run_record(run["meta"], run["columns"], run["drawings"])


def _tally(run):
    """The run's table read: its table, values and blanks (other fields a read may carry are not this test's)."""
    read = run["drawings"]["blank"]
    return {k: read[k] for k in ("table", "values", "blank") if k in read}


def _rerun(source, bars=BARS):
    return lambda on: ssl.run(source, bars, inputs=on)


def test_THE_CASE_rows_dated_before_the_bars_are_not_a_mostly_blank_table():
    run, record = _record(EVENTS)
    assert _tally(run) == {"table": "ev", "values": 2, "blank": 8}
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


# ── (2026-12-25) a position-size table whose share and size cells read n/a is sent back, dates or no dates ───────────
#: a sizing table of our own: the risk levels and the entry and stop in the first columns, the shares and the position
#: size read from a stop above the close (a long with no valid stop), so those cells read n/a at the defaults
SIZING = """indicator({ name: 'Sizing', pane: 'price',
  inputs: { off: { type: 'float', default: 3, label: 'Stop offset' }__DATE__ },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    const st = bar.state
    if (__ENTRY_DAY__) st.px = bar.close
    if (bar.isLast) {
      const rows = [['Risk %', 'Risk $', 'Entry', 'Stop', 'Shares', 'Position']]
      for (const r of [0.25, 0.5, 1]) {
        const e = __ENTRY__, stop = e == null ? null : bar.close + bar.input.off
        const n = e == null ? null : bar.size({ account: 100000, riskPct: r, stop })
        rows.push([r.toFixed(2), String(1000 * r), e == null ? 'n/a' : e.toFixed(2), stop == null ? 'n/a' : stop.toFixed(2),
                   n === null ? 'n/a' : String(n), n === null ? 'n/a' : '$' + (n * e).toFixed(0)])
      }
      bar.table('size', null, rows)
    }
    return { v: bar.close }
  } })"""
#: the entry is the last close: no date setting at all (and no risk-dollar column: as many numbers as n/a cells)
UNDATED_SIZING = (SIZING.replace("__DATE__", "").replace("__ENTRY_DAY__", "false").replace("__ENTRY__", "bar.close")
                  .replace("'Risk $', ", "").replace("String(1000 * r), ", ""))
#: the entry is the close on a dated setting before the check's bars: moving the date fills the entry and stop cells,
#: and the shares and position still read n/a for the stop
DATED_SIZING = (SIZING.replace("__DATE__", ", entry: { type: 'date', default: '2019-03-01', label: 'Entry date' }")
                .replace("__ENTRY_DAY__", "bar.session.day === bar.input.entry").replace("__ENTRY__", "st.px"))


def test_SIZING_a_dated_table_whose_size_cells_stay_na_with_the_date_moved_is_still_sent_back():
    run, record = _record(DATED_SIZING)
    assert _tally(run) == {"table": "size", "values": 3, "blank": 12}
    moved = _tally(_rerun(DATED_SIZING)({"entry": "2023-03-01"}))
    assert moved == {"table": "size", "values": 9, "blank": 6}       # the move filled 6 cells; every size cell is n/a
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", _rerun(DATED_SIZING), reach=lambda: "2000-01-03")
    assert (out, fact) == (record, None)
    assert [f.code for f in tb.mostly_blank(out)] == ["table-blank"]


def test_SIZING_the_check_sends_back_a_sizing_table_read_na_dated_or_not_as_master_does(monkeypatch):
    monkeypatch.setattr(td, "chart_first_day", lambda sym, tf: "2000-01-03")    # the dated path is live
    assert _tally(_record(UNDATED_SIZING)[0]) == {"table": "size", "values": 6, "blank": 6}
    for source in (UNDATED_SIZING, DATED_SIZING):
        v = sv._verify_js(source, "position size table for a long with the stop", {"sym": "AAPL", "tf": "D"},
                          bars=list(BARS))
        assert v.ran, v.skipped
        assert td.FACT not in v.facts
        assert [f.code for f in tb.mostly_blank(v.record)] == ["table-blank"]


def test_SIZING_CONTROL_the_same_dated_table_with_a_valid_stop_is_marked_once_its_date_is_moved():
    valid = DATED_SIZING.replace("bar.close + bar.input.off", "bar.close - bar.input.off")
    run, record = _record(valid)
    assert [f.code for f in tb.mostly_blank(record)] == ["table-blank"]   # n/a only for the date
    out, fact = td.marked(record, run["meta"], BARS, "X", "D", _rerun(valid), reach=lambda: "2000-01-03")
    assert fact and fact["blank_moved"] == 0 and tb.mostly_blank(out) == []
