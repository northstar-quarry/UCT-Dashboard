"""A SETTLED 15m / 30m / 60m BUCKET STOPS BEING SHORT (2026-12-24, CLEAN1222 class D; BARS_SETTLED_INTRADAY 0 | dry | 1;
api/services/bars_settled_intraday.py). bars-api held a 15m captured while it was forming (VCSH 15m 12-24 09:45 v 123,542
where its own 5m and the vendor hold 157,150) until the 20:30 ET settle. With the switch, once the stream proves the 5m
under a bucket complete, a short stored 15m (and the 30m / 60m ending with it) is rebuilt from its base, only ever
widened toward it. A real bars.db; prices synthetic."""
import json
import os

import pytest

from api.services import bars_derive_backfill as bdb, bars_fetch as bf, bars_live_store as bls
from api.services import bars_settled_intraday as si
from tests.test_bars_night_fill import D0, D1, env, five, seed, stored, ts  # noqa: F401 -- fixture

X = ts(11, 0)                      # the 15m captured while forming (11:00-11:15 ET of D1)
E15, E30 = X + 900, X + 1800       # its boundary; the boundary of its 30m (11:00) and 60m (10:30) parents
P30, P60 = X, ts(10, 30)


def made_of_5m(sym="AZO"):
    f5 = [{"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for t, r in sorted(stored(bs(), sym, "5").items())]
    f15 = bf._resample_derived("15", f5)
    return {"15": {b["t"]: b for b in f15}, "30": {b["t"]: b for b in bf._resample_derived("30", f15)},
            "60": {b["t"]: b for b in bf._resample_derived("60", f15)}}


def bs():
    from api.services import bars_sqlite
    return bars_sqlite


def row(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


def raw(sql, *args):
    bs()._conn().execute(sql, args)
    bs()._conn().commit()


def raw_put(sym, tf, t, o, h, l, c, v):
    """A stored row as an older writer left it: no hook, no revision."""
    raw("INSERT OR REPLACE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)", sym, tf, t, o, h, l, c, v)


def forming(sym="AZO", t=X, parts=1):
    """The defect: the 15m at `t` stored from its first `parts` 5m only (a read inside the bucket), the 15m series'
    tail stopping there, and the 30m / 60m above it made of that short 15m."""
    f5 = stored(bs(), sym, "5")
    first = [{"t": k, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(f5.items())
             if t <= k < t + 300 * parts]
    short = bf._resample_derived("15", first)[0]
    raw("DELETE FROM ohlcv WHERE ticker=? AND tf='15' AND ts>?", sym, t)
    raw_put(sym, "15", t, *row(short))
    kids = [{"t": k, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(stored(bs(), sym, "15").items())]
    for tf in ("30", "60"):
        p = bf._derived_bucket_start(tf, t)
        raw("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts>?", sym, tf, p)
        b = [x for x in bf._resample_derived(tf, kids) if x["t"] == p][0]
        raw_put(sym, tf, p, *row(b))
    return short


def everything():
    return bs()._conn().execute("SELECT * FROM ohlcv ORDER BY ticker, tf, ts").fetchall()


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    for k in (si.ENV, bf.DERIVE_ENV, "BARS_SETTLED_INTRADAY_MAX_PLAN", "BARS_DERIVE_HOOK_LOG_MAX_MB",
              "BARS_SETTLED_INTRADAY_LOG_MAX_MB", "BARS_SETTLED_INTRADAY_GRACE_S", "BARS_DERIVE_RTH_THIN_VOL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("BARS_DERIVE_WRITE_RATE", "0")
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_WRITE_RATE", "0")
    monkeypatch.setitem(bf._derive_read_state, "spike", None)
    reset()
    seed(s, "AZO", five(D0) + five(D1))
    bf._derive_batched_ok(s._conn())
    yield s
    reset()


def reset():
    si._state.update(done_end=None, passes=0, last=None, thread=None, rot=0, dry_seen=set(), day=None, held={})


def log():
    return si.log_path(E15)


def run(e, how, syms=("AZO",)):
    return si.run_boundary(e, syms=list(syms), how=how, sleep=lambda _s: None)


# ---- off: nothing at all -------------------------------------------------------------------------------------------

def test_off_by_default_nothing_is_started_read_or_written(sq, monkeypatch):
    forming()
    before = everything()
    assert si.mode() == "off"
    started = []
    monkeypatch.setattr("api.services.bars_cpu_pin.background_thread", lambda *a, **k: started.append(a) or None)
    assert si.start() is False and started == []
    monkeypatch.setattr(bf._sqlite, "_conn", lambda: (_ for _ in ()).throw(AssertionError("off reads the store")))
    assert si.step(now=E30 + 200) == []
    assert si.run_boundary(E15, syms=["AZO"])["planned"] == dict.fromkeys(si.TFS, 0)
    monkeypatch.undo()
    assert everything() == before and not os.path.exists(log())
    for v in ("0", "", "no", "off", "2"):
        monkeypatch.setenv(si.ENV, v)
        assert si.mode() == "off"


def test_the_off_differential_every_boundary_of_the_session_leaves_the_store_as_it_was(sq, monkeypatch):
    """Off vs on over the same short store: off changes no row and no revision; on changes exactly the short ones."""
    forming()
    before, revs = everything(), {tf: sq.series_meta("AZO", tf)["rev"] for tf in ("5", "15", "30", "60")}
    for e in range(ts(9, 45), ts(16, 0) + 1, 900):
        run(e, "off")
    assert everything() == before
    assert {tf: sq.series_meta("AZO", tf)["rev"] for tf in ("5", "15", "30", "60")} == revs
    for e in range(ts(9, 45), ts(16, 0) + 1, 900):
        run(e, "on")
    changed = {(r[0], r[1], r[2]) for r in set(everything()) - set(before)}
    assert changed == {("AZO", "15", X), ("AZO", "30", P30), ("AZO", "60", P60)}


def test_the_derive_logs_default_path_is_unchanged(sq, tmp_path):
    """`_apply_rederive` without `undo_path` logs to the rule's own log exactly as before (the one shared edit)."""
    short = forming()
    want = made_of_5m()["15"][X]
    bf._apply_rederive("AZO", {"15": [(X, row(short), dict(want))]})
    assert os.path.exists(bf.derive_hook_log_path()) and not os.path.exists(log())
    line = json.loads(open(bf.derive_hook_log_path()).read().splitlines()[0])
    assert line[:4] == ["AZO", "15", X, list(row(short))]


# ---- dry -------------------------------------------------------------------------------------------------------------

def test_dry_plans_the_short_rows_and_writes_nothing(sq):
    forming()
    before = everything()
    a = run(E15, "dry")
    b = run(E30, "dry")
    assert everything() == before and not os.path.exists(log())
    want = made_of_5m()
    assert a["planned"] == {"15": 1, "30": 0, "60": 0} and a["written"] == dict.fromkeys(si.TFS, 0)
    assert [x["new"] for x in a["top"]] == [list(row(want["15"][X]))] and a["again"] == 0
    # dry wrote nothing: the next boundary finds the short 15m again and builds the 30m / 60m from it as rebuilt
    assert b["planned"] == {"15": 1, "30": 1, "60": 1} and b["again"] == 1
    got = {x["tf"]: x["new"] for x in b["top"]}
    assert got == {"15": list(row(want["15"][X])), "30": list(row(want["30"][P30])), "60": list(row(want["60"][P60]))}
    assert b["skipped"]["15"]["absent"] == 1 and b["notes"]["from_5m"] == 1, "the tail after it is the read path's"


# ---- on --------------------------------------------------------------------------------------------------------------

def test_on_rebuilds_the_short_15m_and_its_parents_from_the_base_and_undo_puts_them_back(sq):
    short = forming()
    before = everything()
    assert short["v"] < made_of_5m()["15"][X]["v"]
    a = run(E15, "on")
    b = run(E30, "on")
    want = made_of_5m()
    assert a["written"] == {"15": 1, "30": 0, "60": 0} and b["written"] == {"15": 0, "30": 1, "60": 1}
    assert stored(sq, "AZO", "15")[X] == row(want["15"][X])
    assert stored(sq, "AZO", "30")[P30] == row(want["30"][P30])
    assert stored(sq, "AZO", "60")[P60] == row(want["60"][P60])
    assert X + 900 not in stored(sq, "AZO", "15"), "a 15m the store lacks is made of its 5m, never inserted"
    assert b["notes"]["from_5m"] == 1
    lines = [json.loads(x) for x in open(log())]
    assert [(x[0], x[1], x[2]) for x in lines] == [("AZO", "15", X), ("AZO", "30", P30), ("AZO", "60", P60)]
    assert not os.path.exists(bf.derive_hook_log_path()), "its own undo log, not the derive rule's"
    assert run(E15, "on")["written"] == dict.fromkeys(si.TFS, 0), "a second pass finds nothing"
    assert bdb.undo(log()) == 3
    assert everything() == before


def test_a_stored_row_that_is_already_its_base_is_not_a_candidate(sq):
    assert si.newest_short(sq._conn(), ["AZO"], E15) == {}
    forming()
    assert si.newest_short(sq._conn(), ["AZO", "NOPE"], E15) == {"AZO": {X}}, "a 30m / 60m not yet ended is not read"
    assert si.newest_short(sq._conn(), ["AZO"], E30) == {"AZO": {X, P60}}
    run(E30, "on")
    assert si.newest_short(sq._conn(), ["AZO"], E30) == {}
    assert run(E30 + 900, "on")["candidates"] == 0, "nothing short left"


# ---- what is never written -------------------------------------------------------------------------------------------

def _short_with(**px):
    short = forming()
    raw("UPDATE ohlcv SET " + ", ".join(f"{k}=?" for k in px) + " WHERE ticker='AZO' AND tf='15' AND ts=?",
        *px.values(), X)
    return short


def test_a_regular_session_extreme_is_never_narrowed(sq):
    _short_with(h=99.0)                                  # a stored high its base never reaches
    before = everything()
    line = run(E15, "on")
    assert line["skipped"]["15"] == {"narrow": 1} and everything() == before
    _short_with(l=1.0)
    assert run(E15, "on")["skipped"]["15"] == {"narrow": 1}


def test_a_row_its_base_adds_no_shares_to_is_not_written(sq):
    want = made_of_5m()["15"][X]
    raw("UPDATE ohlcv SET c=? WHERE ticker='AZO' AND tf='15' AND ts=?", want["c"] + 0.05, X)   # the close only
    before = everything()
    assert si.newest_short(sq._conn(), ["AZO"], E15) == {}
    got = si.plan("AZO", bf._derive_read(sq._conn(), "AZO", si.spans_for(E15)), E15)
    assert got[0]["15"] == [] and got[1]["15"]["same"] + got[1]["15"]["no_growth"] == 1
    raw("UPDATE ohlcv SET h=? WHERE ticker='AZO' AND tf='15' AND ts=?", want["h"] - 0.1, X)  # wider, no new shares
    assert run(E15, "on")["skipped"]["15"] == {"no_growth": 1}
    raw("UPDATE ohlcv SET h=? WHERE ticker='AZO' AND tf='15' AND ts=?", want["h"], X)
    assert everything() == before


def test_a_row_with_more_shares_than_its_base_is_not_written(sq):
    _short_with(v=999_999)
    assert run(E15, "on")["skipped"]["15"] == {"base_short": 1}


def test_another_open_is_not_written(sq):
    _short_with(o=70.0)
    assert run(E15, "on")["skipped"]["15"] == {"basis": 1}


def test_a_regular_session_spike_in_the_base_is_refused(sq):
    """EET 60m 2026-07-14 10:30: a rebuild would have taken the high 35.76 -> 107.06 from one stray print."""
    forming()
    raw("UPDATE ohlcv SET h=107.06 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 300)
    before = everything()
    assert run(E15, "on")["skipped"]["15"] == {"spike_rth": 1} and everything() == before


def test_a_regular_session_spike_in_the_stored_15m_does_not_reach_the_60m(sq):
    """The 60m above a 15m that holds the stray print (the EET shape on the 60m itself)."""
    forming()
    raw_put("AZO", "15", X + 900, *row(made_of_5m()["15"][X + 900]))
    raw("UPDATE ohlcv SET h=107.06 WHERE ticker='AZO' AND tf='15' AND ts=?", X + 900)
    raw("UPDATE ohlcv SET h=107.06 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 1200)
    line = run(E30, "on")
    assert line["skipped"]["30"].get("spike_rth") == 1 and line["skipped"]["60"].get("spike_rth") == 1
    assert stored(sq, "AZO", "60")[P60][1] < 100


def test_an_ordinary_new_high_is_written(sq):
    forming()
    raw("UPDATE ohlcv SET h=h+0.3 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 600)   # a real push higher
    assert run(E15, "on")["written"]["15"] == 1
    assert stored(sq, "AZO", "15")[X] == row(made_of_5m()["15"][X])


def _eth_thin(sq, v=100):
    t = ts(7, 0)
    for i, k in enumerate((t, t + 300, t + 600)):
        raw_put("AZO", "5", k, 78.0, 78.1 + i * 0.1, 77.9, 78.0, v)
    raw_put("AZO", "15", t, 78.0, 78.1, 77.9, 78.0, v)                     # captured from its first 5m
    return t


def test_a_thin_extended_hours_bucket_is_refused_whole_never_a_hybrid(sq):
    """The derive rule's guard keeps a thin extended-hours 15m's stored high where its base widens it (`thin_widen`):
    a hybrid of the base's shares and the partial capture's range would contradict its own 5m. Refused whole."""
    t = _eth_thin(sq)
    before = everything()
    line = run(t + 900, "on")
    assert line["skipped"]["15"] == {"thin_widen": 1} and line["written"]["15"] == 0
    assert stored(sq, "AZO", "15")[t] == (78.0, 78.1, 77.9, 78.0, 100) and everything() == before


def test_a_thick_extended_hours_bucket_is_written(sq):
    """The control: past DERIVE_THIN_VOL the guard keeps nothing and the 15m is its 5m."""
    t = _eth_thin(sq, v=bf.DERIVE_THIN_VOL)
    assert run(t + 900, "on")["written"]["15"] == 1
    assert stored(sq, "AZO", "15")[t] == (78.0, 78.3, 77.9, 78.0, 3 * bf.DERIVE_THIN_VOL)


def test_the_regular_hours_thin_guard_is_counted_not_applied(sq, monkeypatch):
    """By choice (module doc): a regular-hours row the derive rule's guard (c) would refuse is written, counted."""
    forming()
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", str(10 ** 12))
    line = run(E15, "on")
    assert line["written"]["15"] == 1 and line["notes"] == {"thin_rth": 1}
    assert stored(sq, "AZO", "15")[X] == row(made_of_5m()["15"][X])
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", "0")
    assert run(E15, "dry")["notes"] == {}


def test_a_bucket_the_store_lacks_is_never_inserted(sq):
    raw("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='15' AND ts=?", X)
    before = everything()
    run(E15, "on")
    assert everything() == before


def test_a_15m_the_spike_repair_changed_stays(sq, monkeypatch):
    forming()
    real = bf._derive_read

    def spiked(c, s, spans):
        return {**real(c, s, spans), "spiked": {X}}
    monkeypatch.setattr(bf, "_derive_read", spiked)
    assert run(E15, "on")["skipped"]["15"] == {"spike": 1}


# ---- the write ------------------------------------------------------------------------------------------------------

def _move_after_plan(monkeypatch, move, times=1):
    real, n = si.plan, [0]

    def plan_then_move(*a, **k):
        out = real(*a, **k)
        if n[0] < times:
            n[0] += 1
            move()
        return out
    monkeypatch.setattr(si, "plan", plan_then_move)
    return n


def _push_next_5m(sq):
    """A live push of the forming 5m after the boundary (its own series rev moves; not under the planned bucket)."""
    def push():
        b = {"t": E15, **dict(zip("ohlcv", stored(sq, "AZO", "5")[E15]))}
        sq.put_bars("AZO", "5", [{**b, "v": b["v"] + 7}])
    return push


def test_a_live_push_between_the_plan_and_the_write_is_re_planned_and_written(sq, monkeypatch):
    forming()
    n = _move_after_plan(monkeypatch, _push_next_5m(sq))
    line = run(E15, "on")
    assert n[0] == 1 and line["conflicts"] == 1 and line["lost"] == 0 and line["written"]["15"] == 1
    assert stored(sq, "AZO", "15")[X] == row(made_of_5m()["15"][X])


def test_a_base_that_keeps_moving_is_never_overwritten(sq, monkeypatch):
    forming()
    _move_after_plan(monkeypatch, _push_next_5m(sq), times=99)
    before15 = stored(sq, "AZO", "15")[X]
    line = run(E15, "on")
    assert line["conflicts"] == bf.DERIVE_CAS_TRIES and line["lost"] == 1 and line["written"]["15"] == 0
    assert stored(sq, "AZO", "15")[X] == before15
    monkeypatch.undo()
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_WRITE_RATE", "0")
    assert run(E15 + 900, "on")["written"]["15"] == 1, "the next boundary recovers it"


def test_a_30m_written_by_another_writer_after_the_plan_is_compare_and_set_too(sq, monkeypatch):
    forming()
    run(E15, "on")
    other = sorted(stored(sq, "AZO", "30"))[0]
    o = stored(sq, "AZO", "30")[other]
    n = _move_after_plan(monkeypatch, lambda: sq.put_bars("AZO", "30", [{"t": other, **dict(zip("ohlcv", o)),
                                                                         "v": o[4] + 1}]))
    line = run(E30, "on")
    assert n[0] == 1 and line["conflicts"] == 1 and line["written"] == {"15": 0, "30": 1, "60": 1}
    assert stored(sq, "AZO", "30")[P30] == row(made_of_5m()["30"][P30])


def test_dry_simulates_the_compare_and_set(sq, monkeypatch):
    forming()
    _move_after_plan(monkeypatch, _push_next_5m(sq))
    before = everything()
    line = run(E15, "dry")
    assert line["would_conflict"] == 1 and line["conflicts"] == 0
    assert line["planned"]["15"] == 1 and before != everything() and not os.path.exists(log())


def test_a_full_undo_log_writes_nothing_and_says_so(sq, monkeypatch, caplog):
    forming()
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_LOG_MAX_MB", "0")
    before = everything()
    with caplog.at_level("ERROR", logger=si.__name__):
        assert run(E15, "on")["log_full"] == 1 and everything() == before
    assert any(r.levelname == "ERROR" and "FULL" in r.getMessage() for r in caplog.records)


def test_its_log_cap_is_its_own(sq, monkeypatch):
    forming()
    monkeypatch.setenv("BARS_DERIVE_HOOK_LOG_MAX_MB", "0")             # the derive rule's log is full
    assert run(E15, "on")["written"]["15"] == 1


def test_the_plan_cap(sq, monkeypatch):
    seed(sq, "BZO", five(D1))
    forming("AZO")
    forming("BZO")
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_MAX_PLAN", "1")
    line = run(E15, "dry", syms=("AZO", "BZO"))
    assert line["candidates"] == 1 and line["capped"] == 1 and line["planned"]["15"] == 1
    again = run(E15 + 900, "dry", syms=("AZO", "BZO"))
    assert {line["top"][0]["sym"], again["top"][0]["sym"]} == {"AZO", "BZO"}, "the cap rotates"


# ---- when it runs ---------------------------------------------------------------------------------------------------

def test_due_boundaries_wait_for_the_grace_and_stay_in_the_session(sq, monkeypatch):
    assert si.due_boundaries(E15 + 60, None) == [E15 - 900]
    assert si.due_boundaries(E15 + 149, None) == [E15 - 900], "off the minute edge"
    assert si.due_boundaries(E15 + 150, None) == [E15]
    assert si.due_boundaries(E15 + 150, E15 - 1800) == [E15 - 900, E15]
    assert si.due_boundaries(E15 + 7200, E15) == [E15 + 5400, E15 + 6300], "older than LAG_MAX_S: the settle's"
    assert si.due_boundaries(ts(21, 0), None) == [], "after 20:00 ET"
    assert si.due_boundaries(ts(4, 0), None) == [], "the 03:45 bucket is outside the session"
    assert si.due_boundaries(ts(4, 18), None) == [ts(4, 15)]
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_GRACE_S", "600")
    assert si.due_boundaries(E15 + 300, None) == [E15 - 900]


def test_a_boundary_the_stream_has_not_proven_waits(sq, monkeypatch):
    forming()
    monkeypatch.setenv(si.ENV, "1")
    monkeypatch.setattr(si, "_proven", lambda e: None)
    assert si.step(now=E15 + 160) == [] and si._state["done_end"] is None
    monkeypatch.setattr(si, "_proven", lambda e: ["AZO"])
    lines = si.step(now=E15 + 160)
    assert [x["e"] for x in lines] == [E15] and si._state["done_end"] == E15
    assert stored(sq, "AZO", "15")[X] == row(made_of_5m()["15"][X])
    assert si.step(now=E15 + 180) == [], "once a boundary"


def test_the_proof_is_the_live_stores_read_once_a_boundary(sq, monkeypatch):
    monkeypatch.setattr(bls, "_covered5", {"BZO", "AZO"})
    asked = []

    def proof(at):
        return lambda s, tf="5": asked.append(s) or at
    monkeypatch.setattr(bls, "proven_through_s", proof(E15))
    assert si._proven(E15) == ["AZO", "BZO"] and len(asked) == 1
    monkeypatch.setattr(bls, "proven_through_s", proof(E15 - 300))
    assert si._proven(E15) is None
    monkeypatch.setattr(bls, "proven_through_s", proof(None))
    assert si._proven(E15) is None
    monkeypatch.setattr(bls, "_covered5", set())
    assert si._proven(E15) is None


def test_start_only_on_the_leader_and_only_when_not_off(sq, monkeypatch):
    made = []

    class T:
        def start(self):
            made.append("started")
    monkeypatch.setattr("api.services.bars_cpu_pin.background_thread", lambda target, name: made.append(name) or T())
    monkeypatch.setenv(si.ENV, "dry")
    monkeypatch.setattr(bls, "_view", object())
    assert si.start() is False and made == []
    monkeypatch.setattr(bls, "_view", None)
    assert si.start() is True and made == ["bars-settled-intraday", "started"]
    assert si.start() is False, "once a process"


def test_a_half_days_afternoon_and_a_base_that_starts_inside_the_bucket_are_left(sq, monkeypatch):
    forming()
    got = bf._derive_read(sq._conn(), "AZO", si.spans_for(E15))
    assert si.plan("AZO", got, E15)[0]["15"], "the control: planned"
    assert si.plan("AZO", {**got, "first5": X + 300}, E15)[1]["15"]["head"] == 1
    assert si.plan("AZO", {**got, "first5": X + 300}, E15)[0]["15"] == []
    monkeypatch.setattr(bf, "_derive_halfday", lambda b0, end: True)
    ch, k = si.plan("AZO", got, E15)
    assert ch["15"] == [] and k["15"]["halfday"] == 1


def test_a_boundary_run_is_not_run_again_when_a_later_one_waits(sq, monkeypatch):
    forming()
    monkeypatch.setenv(si.ENV, "dry")
    si._state["done_end"] = E15 - 900
    monkeypatch.setattr(si, "_proven", lambda e: ["AZO"] if e <= E15 else None)
    ran = []
    real = si.run_boundary
    monkeypatch.setattr(si, "run_boundary", lambda e, **k: ran.append(e) or real(e, **k))
    si.step(now=E30 + 160)
    assert ran == [E15, E30] and si._state["done_end"] == E15, "E30 waits for its proof"
    si.step(now=E30 + 180)
    assert ran == [E15, E30, E30], "E15 is never planned twice"


# ---- recovery and the family ----------------------------------------------------------------------------------------

def test_a_missed_boundary_is_recovered_at_the_next(sq):
    """E15 and E30 never ran (a restart, a conflict, the cap): at 11:45 the newest short 15m and 60m are found."""
    forming()
    line = run(E30 + 900, "on")
    want = made_of_5m()
    assert line["recovered"] == 1 and line["written"] == {"15": 1, "30": 1, "60": 1}
    assert stored(sq, "AZO", "15")[X] == row(want["15"][X])
    assert stored(sq, "AZO", "30")[P30] == row(want["30"][P30])
    assert stored(sq, "AZO", "60")[P60] == row(want["60"][P60])


def test_a_short_earlier_child_is_rebuilt_with_its_parents(sq):
    """The 15m at 11:00 is short, the newest (11:15) is full, the 30m / 60m were made of both: the parents are short of
    the 5m, and are built of the 15m as this plan rebuilds it (never of the short child)."""
    forming()
    want = made_of_5m()
    raw_put("AZO", "15", X + 900, *row(want["15"][X + 900]))
    kids = [{"t": k, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(stored(sq, "AZO", "15").items())]
    for tf, p in (("30", P30), ("60", P60)):
        raw_put("AZO", tf, p, *row([b for b in bf._resample_derived(tf, kids) if b["t"] == p][0]))
    line = run(E30, "on")
    assert line["written"] == {"15": 1, "30": 1, "60": 1}
    assert stored(sq, "AZO", "15")[X] == row(want["15"][X])
    assert stored(sq, "AZO", "30")[P30] == row(want["30"][P30])
    assert stored(sq, "AZO", "60")[P60] == row(want["60"][P60])


def test_the_revisions_are_read_before_the_rows(sq, monkeypatch):
    """A push landing between the rows' read and the revisions' read would otherwise be checked as the plan's own."""
    forming()
    real, push, n = bf._derive_read, _push_next_5m(sq), [0]

    def read_then_push(c, s, spans):
        out = real(c, s, spans)
        if not n[0]:
            n[0] = 1
            push()
        return out
    monkeypatch.setattr(bf, "_derive_read", read_then_push)
    line = run(E15, "on")
    assert line["conflicts"] == 1 and line["written"]["15"] == 1


def test_each_read_gives_way_to_a_live_push_first(sq, monkeypatch):
    from api.services import rth_write_budget as rth
    forming()
    seen = []
    real = bf._derive_read
    monkeypatch.setattr(rth, "give_way_to_push", lambda what=None, max_s=None: seen.append(("give_way", what)) or 0.0)
    monkeypatch.setattr(bf, "_derive_read", lambda c, s, spans: seen.append(("read", s)) or real(c, s, spans))
    run(E15, "on")
    assert seen[:2] == [("give_way", "settled"), ("read", "AZO")]


def test_a_full_undo_log_stops_the_boundary(sq, monkeypatch):
    seed(sq, "BZO", five(D1))
    forming("AZO")
    forming("BZO")
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_LOG_MAX_MB", "0")
    line = run(E15, "on", syms=("AZO", "BZO"))
    assert line["log_full"] == 1 and line["written"] == dict.fromkeys(si.TFS, 0), "nothing more that boundary"


def test_yesterdays_short_row_is_left_to_the_settle(sq):
    """The candidates are of the boundary's own ET day (from 04:00): yesterday's newest short row is not today's."""
    t = ts(15, 45, D0)
    forming("AZO", t=t)                       # D0's last 15m short; nothing stored on D1 above the 5m
    assert t in si.newest_short(sq._conn(), ["AZO"], t + 900)["AZO"], "the control: found on its own day"
    assert si.newest_short(sq._conn(), ["AZO"], ts(9, 45)) == {}



# ---- the real grid: the 60m's 09:00 stub and its half bar at the close (review round 2, F1) ---------------------------

def _whole_day(sq, sym, day, lo=(8, 0), hi=(18, 0)):
    """A complete, correct family from `lo` to `hi` ET: the 5m, and the 15m / 30m / 60m made of it on the real grid."""
    t0, t1 = ts(*lo, day=day), ts(*hi, day=day)
    rows = []
    for i, t in enumerate(range(t0, t1, 300)):
        p = round(50.0 + (i % 7) * 0.1, 4)
        rows.append({"t": t, "o": p, "h": round(p + 0.2, 4), "l": round(p - 0.2, 4), "c": round(p + 0.1, 4), "v": 500 + i})
    seed(sq, sym, rows)
    return t0, t1


def test_a_whole_extended_day_has_no_candidates_at_any_boundary(sq):
    """A fixed hour compared the 09:00 stub and the 15:30 half bar with the next half hour's 5m too: every ticker was a
    candidate at 10:00 / 10:15 and 16:30 / 16:45 ET."""
    t0, t1 = _whole_day(sq, "CZO", D1)
    assert bf._bucket_end("60", ts(9, 0), 3600) == ts(9, 30) and bf._bucket_end("60", ts(15, 30), 3600) == ts(16, 0)
    for e in range(t0 + 900, t1 + 1, 900):
        assert si.newest_short(sq._conn(), ["CZO"], e) == {}, e
    for hm in ((10, 0), (10, 15), (16, 30), (16, 45)):
        assert run(ts(*hm), "dry", syms=("CZO",))["candidates"] == 0


def test_the_stub_and_the_half_bar_are_found_as_soon_as_they_close(sq):
    _whole_day(sq, "CZO", D1)
    for start, end in ((ts(9, 0), ts(9, 30)), (ts(15, 30), ts(16, 0))):
        raw("UPDATE ohlcv SET v=v-400 WHERE ticker='CZO' AND tf='60' AND ts=?", start)
        assert si.newest_short(sq._conn(), ["CZO"], end - 900) == {}, "not before it has ended"
        assert si.newest_short(sq._conn(), ["CZO"], end) == {"CZO": {start}}
        raw("UPDATE ohlcv SET v=v+400 WHERE ticker='CZO' AND tf='60' AND ts=?", start)


def test_a_half_day_has_no_candidates_at_any_boundary(sq):
    from api.services import rth_calendar as cal
    day = (2026, 11, 27)                                                  # the day after Thanksgiving: 13:00 close
    assert cal.rth_close_min(20261127) == cal.RTH_EARLY_CLOSE_MIN
    t0, t1 = _whole_day(sq, "CZO", day, hi=(17, 0))
    assert bf._bucket_end("60", ts(12, 30, day=day), 3600) == ts(13, 0, day=day)
    for e in range(t0 + 900, t1 + 1, 900):
        assert si.newest_short(sq._conn(), ["CZO"], e) == {}, e


# ---- a refusal is not re-planned every boundary (review round 2, R2-L1) ----------------------------------------------

def test_a_basis_refusal_and_its_parents_are_held_until_an_open_moves(sq):
    """`basis` turns on the stored open and the first 5m's open, both in the hold signature (review round 4, L1)."""
    _short_with(o=70.0)                                                   # refused: another open
    first = run(E30, "on")                                               # the 15m and its 30m / 60m: all refused
    assert first["candidates"] == 1 and first["written"] == dict.fromkeys(si.TFS, 0)
    assert first["skipped"]["15"].get("basis") == 1
    assert first["skipped"]["30"]["child_refused"] == 1 and first["skipped"]["60"] == {"child_refused": 1}
    line = run(E30 + 900, "on")
    assert line["held"] == 1 and line["candidates"] == 0
    raw("UPDATE ohlcv SET o=l+0.01 WHERE ticker='AZO' AND tf='5' AND ts=?", X)   # the first 5m's open moved
    line = run(E30 + 1800, "on")
    assert line["held"] == 0 and line["skipped"]["15"].get("basis") == 1
    assert run(E30 + 2700, "on")["held"] == 1
    o5 = stored(sq, "AZO", "5")[X][0]
    raw("UPDATE ohlcv SET o=? WHERE ticker='AZO' AND tf='15' AND ts=?", o5, X)  # the stored open moved: written
    line = run(E30 + 3600, "on")
    assert line["held"] == 0 and line["written"]["15"] == 1


def test_a_basis_refusal_off_the_signature_is_not_held(sq, monkeypatch):
    """A row the signature does not hold (its open is not in it) refused for `basis` is planned again."""
    _short_with(o=70.0)
    monkeypatch.setattr(si, "_one", _one_with_sig(frozenset()))
    run(E30, "on")
    assert si._state["held"] == {} and run(E30 + 900, "on")["replanned"] == 1


def _one_with_sig(sig):
    real = si._one
    return lambda c, s, e, targets, how, out, top, _sig=None: real(c, s, e, targets, how, out, top, sig)


def test_an_extended_hours_thin_refusal_is_held(sq):
    """`thin_widen` turns on the volumes and extremes, all in the signature (review round 4, M1)."""
    t = _eth_thin(sq)
    assert run(t + 900, "on")["skipped"]["15"] == {"thin_widen": 1} and "AZO" in si._state["held"]
    line = run(t + 1800, "on")
    assert line["held"] == 1 and line["candidates"] == 0
    raw_put("AZO", "5", t + 600, 78.0, 78.3, 77.9, 78.0, 101)            # its 5m moved: planned again
    assert run(t + 2700, "on")["held"] == 0


def test_a_spike_that_stays_isolated_is_held_once_its_neighbours_are_in(sq):
    """`spike_rth` is decided once the bucket ended DERIVE_NEAR_S before the boundary; until then it is `replanned`."""
    forming()
    raw("UPDATE ohlcv SET h=107.06 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 300)
    assert run(E15, "on")["skipped"]["15"] == {"spike_rth": 1} and si._state["held"] == {}
    line = run(E15 + 900, "on")
    assert line["replanned"] == 1 and si._state["held"] == {}
    assert run(E15 + bf.DERIVE_NEAR_S - 900, "on")["replanned"] == 1 and si._state["held"] == {}
    run(E15 + bf.DERIVE_NEAR_S, "on")
    assert "AZO" in si._state["held"]
    line = run(E15 + bf.DERIVE_NEAR_S + 900, "on")
    assert line["held"] == 1 and line["replanned"] == 0
    assert stored(sq, "AZO", "15")[X][1] < 100


def test_a_refusal_the_signature_decides_is_held_while_its_rows_stay_the_same(sq):
    """`narrow` (a stored high no 5m reaches) is decided by the rows and their own 5m: held until one of them moves."""
    _short_with(h=99.0)
    want = made_of_5m()
    raw_put("AZO", "30", P30, *row(want["30"][P30]))                      # the parents are whole: not candidates
    raw_put("AZO", "60", P60, *row(want["60"][P60]))
    assert run(E15, "on")["skipped"]["15"] == {"narrow": 1}
    line = run(E30, "on")
    assert line["held"] == 1 and line["candidates"] == 0
    raw("UPDATE ohlcv SET v=v+50 WHERE ticker='AZO' AND tf='5' AND ts=?", X)   # its 5m moved: planned again
    line = run(E30 + 900, "on")
    assert line["held"] == 0 and line["candidates"] == 1 and line["skipped"]["15"].get("narrow") == 1


def test_a_breakout_the_later_5m_un_isolate_is_written_at_a_later_boundary(sq):
    """A real breakout 5m is one isolated row at E+150 (no 5m after it yet) and refused (`spike_rth`); the 5m after
    the bucket trade there too, so a later boundary writes it (a spike refusal is never held)."""
    forming()
    raw("UPDATE ohlcv SET h=81.0 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 300)
    for t in range(X + 900, X + 3600, 300):                               # the hour after it is not stored yet
        raw("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='5' AND ts=?", t)
    first = run(E15, "on")
    assert first["skipped"]["15"] == {"spike_rth": 1} and si._state["held"] == {}
    for i, t in enumerate(range(X + 900, X + 3600, 300)):                 # it trades at the breakout's level
        raw_put("AZO", "5", t, 80.9, 81.0 + 0.05 * (i % 3), 80.7, 80.9, 1500)
    line = run(E15 + 900, "on")
    assert line["written"]["15"] == 1 and stored(sq, "AZO", "15")[X][1] == 81.0 and line["replanned"] == 1
    forming(t=X + 900)                                                    # a new short row: a first plan, not a re-plan
    assert run(E15 + 1800, "on")["replanned"] == 0


def test_a_parent_over_a_native_child_with_a_late_print_is_written(sq):
    """A stored native 15m whose high no 5m reaches (`narrow`) stands as stored; its short sibling is rebuilt; the
    30m above is the resample of the two (as the lake builds it), never `child_refused`."""
    want = made_of_5m()
    forming(t=X + 900)                                                    # the sibling at 11:15 is short
    native = {**want["15"][X], "h": round(want["15"][X]["h"] + 0.05, 4), "v": want["15"][X]["v"] - 200}
    raw_put("AZO", "15", X, *row(native))                                 # fewer shares, a print above its 5m
    kids = [native, {"t": X + 900, **dict(zip("ohlcv", stored(sq, "AZO", "15")[X + 900]))}]
    raw_put("AZO", "30", P30, *row(bf._resample_derived("30", kids)[0]))   # captured at 11:20: short
    line = run(E30, "on")
    assert line["skipped"]["15"].get("narrow") == 1 and "child_refused" not in line["skipped"]["30"]
    assert line["written"]["15"] == 1 and line["written"]["30"] == 1
    assert stored(sq, "AZO", "30")[P30] == row(bf._resample_derived("30", [native, want["15"][X + 900]])[0])


def test_a_written_ticker_is_never_held(sq):
    forming()
    assert run(E15, "on")["written"]["15"] == 1 and si._state["held"] == {}



def test_a_parent_over_a_child_that_only_differs_in_price_is_written(sq):
    """A child refused for `no_growth` (its shares are its 5m's, a price is not) does not hold the parent back."""
    forming()
    want = made_of_5m()
    raw_put("AZO", "15", X, *row({**want["15"][X], "c": want["15"][X]["c"] + 0.05}))
    line = run(E30, "on")
    assert line["skipped"]["15"].get("no_growth") == 1 and line["written"]["30"] == 1 and line["written"]["60"] == 1


def test_a_note_does_not_stop_a_hold(sq):
    """A plan that made a missing 15m of its 5m for a parent (`from_5m`, a note) and refused the rest by the signature
    is still held."""
    _short_with(h=99.0)
    want = made_of_5m()
    for tf, p in (("30", P30), ("60", P60)):                              # whole, with the stored high: not short
        raw_put("AZO", tf, p, *row({**want[tf][p], "h": 99.0}))
    first = run(E30, "on")
    assert first["notes"].get("from_5m") == 1 and first["planned"] == dict.fromkeys(si.TFS, 0)
    assert first["skipped"]["30"] == {"base_short": 1} and "AZO" in si._state["held"]
    assert run(E30 + 900, "on")["held"] == 1


def test_a_parents_own_unsettled_spike_refusal_is_not_held(sq):
    """A 30m / 60m refused `spike_rth` (its children are their 5m) is decided only once its own neighbours are in."""
    forming()
    want = made_of_5m()
    raw_put("AZO", "15", X, *row(want["15"][X]))
    raw("UPDATE ohlcv SET h=107.06 WHERE ticker='AZO' AND tf='5' AND ts=?", X + 1200)
    raw_put("AZO", "15", X + 900, *row(made_of_5m()["15"][X + 900]))      # the stray print, its own 5m's: `same`
    line = run(E30, "on")
    assert line["planned"] == dict.fromkeys(si.TFS, 0) and line["skipped"]["30"].get("spike_rth") == 1
    assert si._state["held"] == {} and run(E30 + 900, "on")["replanned"] == 1


def test_yesterdays_refusals_are_not_todays_replans(sq):
    si._state.update(day=si._ymd(ts(12, 0, D0)), refused={"AZO"})
    forming()
    assert run(E15, "on")["replanned"] == 0
