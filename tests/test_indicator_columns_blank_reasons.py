"""(2026-12-28, seen on production) A BLANK COLUMN SAYS WHY, WHERE THE ENGINE KNOWS.

On the owner's own account 22 of 130 saved outputs showed "no value on the newest closed bar" in a daily table. For
three kinds of them the engine knew the reason and the table dropped it:

  * a read of a timeframe BELOW the table's bars (a `tf` read of '60'): shorter bars cannot be made out of longer ones;
  * a daily read (`tf` of 'D') on daily bars: the chart does not draw it there either;
  * a history shorter than the output reads (an all-time high over 960 bars).

Each is now named, in a table of any size and in a scan. A blank the engine has no reason for stays the plain
"no value". The nightly re-check does not ask (``name_blanks`` off) and returns the blank column as before.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_user_series as aus
from api.services import definition_recheck as dr
from api.services import indicator_columns as ic
from api.services import indicator_scan as isc

USER = "u-blank-cols"
ET = ZoneInfo("America/New_York")
CLOSE = {"type": "series", "name": "close"}


def _sessions(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _sessions(date(2026, 3, 2), 120)
LAST = DAYS[-1]
NIGHT = datetime.combine(LAST + timedelta(days=1), datetime.min.time(), ET).timestamp() + 3 * 3600
OWN = [{"t": int(d.strftime("%Y%m%d")), "o": 100.0 + i, "h": 101.0 + i, "l": 99.0 + i, "c": 100.0 + i, "v": 1000 + i}
       for i, d in enumerate(DAYS)]


def _num(v):
    return {"type": "num", "value": v}


def _tf(code, inner):
    return {"type": "tf", "value": code, "args": [inner]}


def _call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def _doc(name, trees):
    first = next(iter(trees.values()))
    return {"schemaVersion": 1, "version": 1, "meta": {"name": name, "semantics": 2},
            "compute": {"kind": "ast", "ast": first, "trees": trees}, "placement": {"target": "pane"},
            "plots": [{"key": k, "style": "line"} for k in trees], "inputs": []}


def _row(def_id, doc):
    return {"def_id": def_id, "user_id": USER, "version": 1, "definition": doc}


HOURLY = _tf("60", _call("ema", CLOSE, _num(50)))                         # the owner's "1 Hour 50 EMA"
TWO_LOWER = {"type": "op", "name": "-", "args": [_tf("240", CLOSE), _tf("60", CLOSE)]}
DAILY = {"type": "op", "name": ">", "args": [_tf("D", CLOSE), _tf("D", _call("ema", CLOSE, _num(20)))]}   # "Trend"
WEEKLY = _tf("W", CLOSE)
LONG = _call("sma", CLOSE, _num(400))                                     # reads further back than the store holds
WARM = _call("sma", CLOSE, _num(20))
#: a blank the engine has NO reason for: 0 / 0 on every bar
NO_REASON = {"type": "op", "name": "/", "args": [{"type": "op", "name": "-", "args": [CLOSE, CLOSE]},
                                                 {"type": "op", "name": "-", "args": [CLOSE, CLOSE]}]}

ROWS = {
    "u_ccccccccccc1": _row("u_ccccccccccc1", _doc("Hourly", {"value": HOURLY})),
    "u_ccccccccccc2": _row("u_ccccccccccc2", _doc("Trend", {"value": DAILY})),
    "u_ccccccccccc3": _row("u_ccccccccccc3", _doc("Long", {"value": LONG})),
    "u_ccccccccccc4": _row("u_ccccccccccc4", _doc("Mixed", {"hourly": HOURLY, "own": WARM})),
    "u_ccccccccccc5": _row("u_ccccccccccc5", _doc("Nothing", {"value": NO_REASON})),
    "u_ccccccccccc6": _row("u_ccccccccccc6", _doc("Weekly", {"value": WEEKLY})),
    "u_ccccccccccc7": _row("u_ccccccccccc7", _doc("Two lower", {"value": TWO_LOWER})),
}


def _key(n, output="value"):
    return f"ind:u_ccccccccccc{n}.{output}"


def _reader(sym, tf, want):
    return list(OWN[-int(want):])


@pytest.fixture(autouse=True)
def lane(monkeypatch):
    monkeypatch.setenv(ic.FLAG, "1")
    isc.cache_clear()
    yield
    isc.cache_clear()


def _cells(keys, syms=("AAPL",)):
    out = ic.columns_for(USER, list(keys), list(syms), now=NIGHT, reader=_reader, load=lambda _u, d: ROWS.get(d))
    return {k: out[k]["cells"] for k in keys}


def _cell(n, output="value", sym="AAPL"):
    return _cells([_key(n, output)], [sym])[_key(n, output)][sym]


# ─── a table ─────────────────────────────────────────────────────────────────

def test_a_read_of_a_timeframe_below_the_tables_bars_is_named():
    c = _cell(1)
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
    assert "the 60-minute timeframe" in c["why"] and "`tf` of '60'" in c["why"]
    assert "shorter bars cannot be made out of longer ones" in c["why"]
    assert "It draws on a chart below 60 minutes" in c["why"]
    assert "no value on the newest closed bar" not in c["why"]


def test_two_lower_timeframes_are_both_named_and_the_chart_it_draws_on_is_the_shortest():
    why = _cell(7)["why"]
    assert "the 60-minute timeframe and the 240-minute timeframe" in why and "'60', '240'" in why
    assert "It draws on a chart below 60 minutes" in why


def test_a_daily_read_on_daily_bars_is_named_in_a_tables_words():
    c = _cell(2)
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
    assert "`tf` of 'D'" in c["why"] and "bars of a day or longer" in c["why"]
    assert "`close` is the day's own close" in c["why"]
    assert "alert" not in c["why"]                       # the alert lane's sentence is not a table's


def test_a_history_shorter_than_the_output_reads_is_named_with_what_uct_holds():
    # still "no value" (one symbol with no value YET, not an output a table cannot compute), now with the reason
    c = _cell(3)
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NO_VALUE
    short = 400 - len(OWN)
    assert f"{short} more bars are needed" in c["why"]
    assert f"UCT holds {len(OWN)} closed bars of AAPL" in c["why"]


def test_the_output_beside_it_still_computes():
    cells = _cells([_key(4, "hourly"), _key(4, "own")])
    assert "the 60-minute timeframe" in cells[_key(4, "hourly")]["AAPL"]["why"]
    own = cells[_key(4, "own")]["AAPL"]
    assert own["state"] == ic.STATE_VALUE and own["value"] == pytest.approx(sum(b["c"] for b in OWN[-20:]) / 20)


def test_a_table_of_any_size_names_it():
    syms = ["S%03d" % i for i in range(ic.DATA_READ_SYMBOLS + 5)]
    cells = _cells([_key(1)], syms)[_key(1)]
    assert all("the 60-minute timeframe" in cells[s]["why"] for s in syms)


def test_CONTROL_a_blank_the_engine_has_no_reason_for_stays_the_plain_no_value():
    c = _cell(5)
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NO_VALUE
    assert c["why"] == f"no value on the newest closed bar ({LAST.isoformat()})"


def test_CONTROL_a_higher_timeframe_read_is_not_named_it_computes():
    c = _cell(6)
    assert c["state"] == ic.STATE_VALUE


def test_CONTROL_an_output_with_a_value_is_never_asked(monkeypatch):
    asked = []
    real = dr._blank_reason
    monkeypatch.setattr(dr, "_blank_reason", lambda *a, **k: asked.append(1) or real(*a, **k))
    assert _cell(4, "own")["state"] == ic.STATE_VALUE and asked == []
    assert _cell(1)["state"] == ic.STATE_REFUSED and asked == [1]


# ─── the nightly re-check is unchanged ──────────────────────────────────────────────────

def test_the_nightly_re_check_returns_the_blank_column_as_before():
    for n in (1, 3):
        cols, skipped = dr.compute_columns(ROWS[f"u_ccccccccccc{n}"], OWN, "AAPL", "D")
        assert skipped == {} and cols["value"] == [None] * len(OWN)
    with_names = dr.compute_columns(ROWS["u_ccccccccccc4"], OWN, "AAPL", "D", name_blanks=True)
    assert set(with_names[0]) == {"own"} and "the 60-minute timeframe" in with_names[1]["hourly"]


# ─── the value function's own answer ────────────────────────────────────────────────────

def _fn(n, output="value"):
    row = ROWS[f"u_ccccccccccc{n}"]
    return dict((a.split(".", 1)[1], f) for a, f in aus.plot_admissions(row["def_id"], row["definition"])[0])[output]


def test_the_value_function_answers_with_a_code_and_none_where_it_has_nothing_to_say():
    assert _fn(1).blank_why(OWN, {}, "D", "AAPL")[0] == aus.BLANK_LOWER_TIMEFRAME
    assert _fn(2).blank_why(OWN, {}, "D", "AAPL")[0] == aus.DAILY_READ_ON_DAYS
    assert _fn(3).blank_why(OWN, {}, "D", "AAPL")[0] == aus.BLANK_SHORT_HISTORY
    assert _fn(5).blank_why(OWN, {}, "D", "AAPL") is None
    assert _fn(6).blank_why(OWN, {}, "D", "AAPL") is None
    assert _fn(4, "own").blank_why(OWN, {}, "D", "AAPL") is None


def test_a_lower_timeframe_is_judged_against_the_bars_it_is_asked_on_not_assumed_daily():
    # on bars below a day the same read is not "below these bars" by this rule (the engine's own minutes rule decides)
    why = _fn(1).blank_why(OWN, {}, "5", "AAPL")
    assert why is None or why[0] != aus.BLANK_LOWER_TIMEFRAME
    assert _fn(1).blank_why(OWN, {}, "W", "AAPL")[0] == aus.BLANK_LOWER_TIMEFRAME


def test_the_column_itself_is_not_changed_by_the_question():
    for n in (1, 2, 3):
        assert aus.call_series(_fn(n).column, list(OWN), {}, tf="D", sym="AAPL") == [None] * len(OWN)


# ─── a scan ──────────────────────────────────────────────────────────────────

ABOVE = {"kind": "level", "condition": "above", "threshold": 1}


def _run(n, syms):
    return isc.run(ROWS[f"u_ccccccccccc{n}"], "value", ABOVE, syms, now=NIGHT, reader=_reader, pause=lambda _s: None)


def test_a_scan_names_it_for_every_symbol_whatever_the_size_of_the_run():
    for size in (2, ic.DATA_READ_SYMBOLS + 5):
        syms = ["S%03d" % i for i in range(size)]
        res = _run(1, syms)["results"]
        assert all(res[s]["state"] == isc.REFUSED and res[s]["reason"] == isc.R_NOT_COMPUTABLE
                   and "the 60-minute timeframe" in res[s]["why"] for s in syms)


def test_a_scan_says_no_value_for_a_short_history_with_the_reason():
    r = _run(3, ["AAPL"])["results"]["AAPL"]
    assert r["state"] == isc.REFUSED and r["reason"] == isc.R_NO_VALUE
    assert "more bars are needed" in r["why"] and f"UCT holds {len(OWN)} closed bars of AAPL" in r["why"]


def test_CONTROL_a_scan_on_a_blank_with_no_reason_says_no_value():
    r = _run(5, ["AAPL"])["results"]["AAPL"]
    assert r["state"] == isc.REFUSED and r["reason"] == isc.R_NO_VALUE

# ─── (2026-12-29) a JavaScript program that reads a timeframe below the table's bars ──────────────────────────────
def _program(tfs, expr, inputs=""):
    src = ("indicator({ timeframes: [%s], %soutputs: { v: {}, own: {} }, compute(bar) { return { v: %s, own: bar.close } } })"
           % (", ".join("'%s'" % t for t in tfs), inputs, expr))
    return {"schemaVersion": 1, "version": 1, "meta": {"name": "Program"},
            "compute": {"kind": "script", "source": src, "timeframes": list(tfs)},
            "plots": [{"key": "v", "style": "line"}, {"key": "own", "style": "line"}], "inputs": []}


PROGRAMS = {
    "u_ddddddddddd1": _row("u_ddddddddddd1", _program(["60"], "bar.tf('60', 'close')")),
    "u_ddddddddddd2": _row("u_ddddddddddd2", _program(["240", "60"], "bar.tf('240', 'close') - bar.tf('60', 'close')")),
    "u_ddddddddddd3": _row("u_ddddddddddd3", _program(["W"], "bar.tf('W', 'close')")),
}


def _program_cells(def_id, syms=("AAPL",)):
    keys = [f"ind:{def_id}.v", f"ind:{def_id}.own"]
    out = ic.columns_for(USER, keys, list(syms), now=NIGHT, reader=_reader, load=lambda _u, d: PROGRAMS.get(d))
    return [out[k]["cells"][syms[0]] for k in keys]


def test_a_program_reading_a_lower_timeframe_is_named_in_a_tables_words():
    for c in _program_cells("u_ddddddddddd1"):
        assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
        assert c["why"].startswith("it reads the 60-minute timeframe (`bar.tf('60', ...)`)")
        assert "shorter bars cannot be made out of longer ones" in c["why"]
        assert c["why"].endswith("It draws on a chart below 60 minutes")
        # never the alert lane's words, and never the indicator's internal id
        assert "alert" not in c["why"].lower() and "u_ddddddddddd1" not in c["why"] and "interpret:" not in c["why"]


def test_a_programs_two_lower_timeframes_are_both_named_shortest_first():
    why = _program_cells("u_ddddddddddd2")[0]["why"]
    assert "the 60-minute timeframe and the 240-minute timeframe" in why
    assert "`bar.tf('60', ...)`, `bar.tf('240', ...)`" in why and why.endswith("below 60 minutes")


def test_CONTROL_a_program_reading_a_higher_timeframe_computes():
    v, own = _program_cells("u_ddddddddddd3")
    assert v["state"] == ic.STATE_VALUE and own["state"] == ic.STATE_VALUE


def test_a_scan_names_a_programs_lower_timeframe_too():
    job = isc.run(PROGRAMS["u_ddddddddddd1"], "v", ABOVE, ["AAPL"], now=NIGHT, reader=_reader, pause=lambda _s: None)
    r = job["results"]["AAPL"]
    assert r["state"] == isc.REFUSED and r["reason"] == isc.R_NOT_COMPUTABLE
    assert "the 60-minute timeframe" in r["why"] and "alert" not in r["why"].lower()


def test_the_nightly_re_check_keeps_its_own_words_for_a_program():
    with pytest.raises(dr.NotComputable) as said:
        dr.compute_columns(PROGRAMS["u_ddddddddddd1"], list(OWN), "AAPL", "D")
    assert "cannot pin to last night's window" in said.value.sentence


def test_a_programs_lower_timeframe_is_judged_against_the_bars_asked_on():
    doc = PROGRAMS["u_ddddddddddd1"]["definition"]
    assert aus.script_lower_timeframe_why(doc, None, "D")[0] == aus.BLANK_LOWER_TIMEFRAME
    assert aus.script_lower_timeframe_why(doc, None, "W")[0] == aus.BLANK_LOWER_TIMEFRAME
    for below in ("5", "60"):
        assert aus.script_lower_timeframe_why(doc, None, below) is None           # a chart below a day: the lane's own answer
    assert aus.script_lower_timeframe_why(doc, None, None) is None
    assert aus.script_lower_timeframe_why(PROGRAMS["u_ddddddddddd3"]["definition"], None, "D") is None
