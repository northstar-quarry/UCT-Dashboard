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
    for k in (si.ENV, bf.DERIVE_ENV, "BARS_SETTLED_INTRADAY_MAX_PLAN", "BARS_DERIVE_HOOK_LOG_MAX_MB"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("BARS_DERIVE_WRITE_RATE", "0")
    monkeypatch.setitem(bf._derive_read_state, "spike", None)
    si._dry15.clear()
    si._state.update(done_end=None, passes=0, last=None, thread=None)
    seed(s, "AZO", five(D0) + five(D1))
    bf._derive_batched_ok(s._conn())
    yield s
    si._dry15.clear()
    si._state.update(done_end=None, passes=0, last=None, thread=None)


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
    assert everything() == before and not os.path.exists(si.log_path())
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
    assert os.path.exists(bf.derive_hook_log_path()) and not os.path.exists(si.log_path())
    line = json.loads(open(bf.derive_hook_log_path()).read().splitlines()[0])
    assert line[:4] == ["AZO", "15", X, list(row(short))]


# ---- dry -------------------------------------------------------------------------------------------------------------

def test_dry_plans_the_short_rows_and_writes_nothing(sq):
    forming()
    before = everything()
    a = run(E15, "dry")
    b = run(E30, "dry")
    assert everything() == before and not os.path.exists(si.log_path())
    want = made_of_5m()
    assert a["planned"] == {"15": 1, "30": 0, "60": 0} and a["written"] == dict.fromkeys(si.TFS, 0)
    assert [x["new"] for x in a["top"]] == [list(row(want["15"][X]))]
    # the dry 15m stands in for the stored one under the 30m / 60m ending at the next boundary
    assert b["planned"] == {"15": 0, "30": 1, "60": 1}
    got = {x["tf"]: x["new"] for x in b["top"]}
    assert got == {"30": list(row(want["30"][P30])), "60": list(row(want["60"][P60]))}
    assert b["skipped"]["15"] == {"absent": 1}, "the 15m tail after the short bar is the read path's"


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
    assert b["from_5m"] == 2
    lines = [json.loads(x) for x in open(si.log_path())]
    assert [(x[0], x[1], x[2]) for x in lines] == [("AZO", "15", X), ("AZO", "30", P30), ("AZO", "60", P60)]
    assert not os.path.exists(bf.derive_hook_log_path()), "its own undo log, not the derive rule's"
    assert run(E15, "on")["written"] == dict.fromkeys(si.TFS, 0), "a second pass finds nothing"
    assert bdb.undo(si.log_path()) == 3
    assert everything() == before


def test_a_stored_row_that_is_already_its_base_is_not_a_candidate(sq):
    assert si.candidates(sq._conn(), ["AZO"], "15", X, E15) == set()
    forming()
    assert si.candidates(sq._conn(), ["AZO", "NOPE"], "15", X, E15) == {"AZO"}
    assert run(E15 + 900, "on")["candidates"] == 0, "the next boundary's 15m is absent: nothing to rebuild"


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
    assert si.candidates(sq._conn(), ["AZO"], "15", X, E15) == set()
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


def test_an_extended_hours_bucket_keeps_the_derive_rules_own_guard(sq):
    """A thin extended-hours 15m is never widened by its base (`thin_widen`); its shares still grow."""
    t = ts(7, 0)
    for i, k in enumerate((t, t + 300, t + 600)):
        raw_put("AZO", "5", k, 78.0, 78.1 + i * 0.1, 77.9, 78.0, 100)
    raw_put("AZO", "15", t, 78.0, 78.1, 77.9, 78.0, 100)                   # captured from its first 5m
    line = run(t + 900, "on")
    assert line["skipped"]["15"] == {"thin_widen": 1}
    assert stored(sq, "AZO", "15")[t] == (78.0, 78.1, 77.9, 78.0, 300)


def test_a_bucket_the_store_lacks_is_never_inserted(sq):
    raw("DELETE FROM ohlcv WHERE ticker='AZO' AND tf='15' AND ts=?", X)
    before = everything()
    run(E15, "on")
    assert everything() == before


def test_a_15m_the_spike_repair_changed_stays(sq, monkeypatch):
    forming()
    real = bf._derive_read_many

    def spiked(c, spans):
        out = real(c, spans)
        for g in out.values():
            g["spiked"] = {X}
        return out
    monkeypatch.setattr(bf, "_derive_read_many", spiked)
    assert run(E15, "on")["skipped"]["15"] == {"spike": 1}


# ---- the write ------------------------------------------------------------------------------------------------------

def test_a_base_that_moved_after_the_plan_is_not_overwritten(sq, monkeypatch):
    forming()
    real = si.plan

    def plan_then_move(*a, **k):
        out = real(*a, **k)
        sq.put_bars("AZO", "5", [{**five(D1)[0], "v": 5555}])            # another writer moves the 5m rev
        return out
    monkeypatch.setattr(si, "plan", plan_then_move)
    before15 = stored(sq, "AZO", "15")[X]
    line = run(E15, "on")
    assert line["conflicts"] == 1 and line["written"]["15"] == 0 and stored(sq, "AZO", "15")[X] == before15


def test_a_full_undo_log_writes_nothing(sq, monkeypatch):
    forming()
    monkeypatch.setenv("BARS_DERIVE_HOOK_LOG_MAX_MB", "0")
    before = everything()
    assert run(E15, "on")["log_full"] == 1 and everything() == before


def test_the_plan_cap(sq, monkeypatch):
    seed(sq, "BZO", five(D1))
    forming("AZO")
    forming("BZO")
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_MAX_PLAN", "1")
    line = run(E15, "dry", syms=("AZO", "BZO"))
    assert line["candidates"] == 1 and line["capped"] == 1 and line["planned"]["15"] == 1


# ---- when it runs ---------------------------------------------------------------------------------------------------

def test_due_boundaries_wait_for_the_grace_and_stay_in_the_session(sq, monkeypatch):
    assert si.due_boundaries(E15 + 60, None) == [E15 - 900]
    assert si.due_boundaries(E15 + 120, None) == [E15]
    assert si.due_boundaries(E15 + 120, E15 - 1800) == [E15 - 900, E15]
    assert si.due_boundaries(E15 + 7200, E15) == [E15 + 5400, E15 + 6300], "older than LAG_MAX_S: the settle's"
    assert si.due_boundaries(ts(21, 0), None) == [], "after 20:00 ET"
    assert si.due_boundaries(ts(4, 0), None) == [], "the 03:45 bucket is outside the session"
    assert si.due_boundaries(ts(4, 17), None) == [ts(4, 15)]
    monkeypatch.setenv("BARS_SETTLED_INTRADAY_GRACE_S", "600")
    assert si.due_boundaries(E15 + 300, None) == [E15 - 900]


def test_a_boundary_the_stream_has_not_proven_waits(sq, monkeypatch):
    forming()
    monkeypatch.setenv(si.ENV, "1")
    monkeypatch.setattr(si, "_proven", lambda e: None)
    assert si.step(now=E15 + 130) == [] and si._state["done_end"] is None
    monkeypatch.setattr(si, "_proven", lambda e: ["AZO"])
    lines = si.step(now=E15 + 130)
    assert [x["e"] for x in lines] == [E15] and si._state["done_end"] == E15
    assert stored(sq, "AZO", "15")[X] == row(made_of_5m()["15"][X])
    assert si.step(now=E15 + 150) == [], "once a boundary"


def test_the_proof_is_the_live_stores(sq, monkeypatch):
    monkeypatch.setattr(bls, "_covered5", {"AZO", "BZO"})
    monkeypatch.setattr(bls, "proven_through_s", lambda s, tf="5": {"AZO": E15, "BZO": E15 - 300}[s])
    assert si._proven(E15) == ["AZO"]
    monkeypatch.setattr(bls, "proven_through_s", lambda s, tf="5": None)
    assert si._proven(E15) is None
    monkeypatch.setattr(bls, "_covered5", set())
    assert si._proven(E15) == []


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
    si.step(now=E30 + 130)
    assert ran == [E15, E30] and si._state["done_end"] == E15, "E30 waits for its proof"
    si.step(now=E30 + 150)
    assert ran == [E15, E30, E30], "E15 is never planned twice"
