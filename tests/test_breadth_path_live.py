"""Breadth intraday history, live era (owner 2026-12-10): `tools/breadth_exch/path_tap.py` records the minute path a
producer's own run folded, and `api/services/breadth_path_live.py` keeps it only when the re-run reproduces the
published rows and both of the producer's runs recorded the identical path. Synthetic values only."""
import json
import os
import runpy
import sqlite3
import sys
import time
import types
import zlib

import pytest

from api import services
from api.services import breadth_minute_history as bmh
from api.services import breadth_path_grind as bpg
from api.services import breadth_path_live as bpl

ROOT = os.path.normpath(os.path.join(os.path.dirname(__file__), ".."))
TAP = os.path.join(ROOT, "tools", "breadth_exch", "path_tap.py")
D = "2026-10-01"
T0 = 1759325400  # 09:30 ET on D


# ── a stand-in engine: the same call shapes path_capture taps in the pinned one ───────────────────────────────

def _engine(monkeypatch, drift=False):
    """Stub api.services.breadth_{corrected_pass,live,wick_recon,calendar,session}. Every minute's 'advancing' is a
    function of the bucket, so a re-run records the same path unless `drift` perturbs the second run."""
    calls = {"n": 0}
    bl = types.ModuleType("bl")
    bl.compute_metrics = lambda levels, prices, *a, **k: {"advancing": float(prices.get("v", 0)) + (
        0.5 if drift and calls["n"] > 1 else 0.0)}
    wr = types.ModuleType("wr")

    def session_ohlc(Dx, per_ticker, levels, bucket_min, members=None, calendar_window=False, **k):
        close = bl.compute_metrics(levels, {"v": 3})
        path = [bl.compute_metrics(levels, {"v": i}) for i in range(len(per_ticker["X"]))]
        vals = [p["advancing"] for p in path]
        o, c = vals[0], close["advancing"]
        return {"advancing": {"o": o, "h": max(vals + [o, c]), "l": min(vals + [o, c]), "c": c,
                              "source": "intraday_recon"}}
    wr.session_ohlc = session_ohlc
    bcal = types.ModuleType("bcal")
    bcal.session_window = lambda Dx: (570, 960)
    bsess = types.ModuleType("bsess")
    bsess.et_minute = lambda t: 570 + (int(t) - T0) // 60
    cp = types.ModuleType("cp")
    cp.applies = lambda m, u: True
    cp.resolve_universes = lambda Dx, traded, inp, ref, unis: {u: ["A", "B"] if u != "nyse" else ["A"] for u in unis}

    def run(art, dates, universes, inputs, progress_every=0):
        calls["n"] += 1
        for Dx in dates:
            base = cp.resolve_universes(Dx, None, None, {}, universes)
            for u, names in base.items():
                wr.session_ohlc(Dx, {"X": [{"t": T0 + 60 * i} for i in range(4)]}, {}, 1, members=set(names),
                                calendar_window=True)
        return {"done": len(dates)}
    cp.run = run
    for name, mod in (("breadth_corrected_pass", cp), ("breadth_live", bl), ("breadth_wick_recon", wr),
                      ("breadth_calendar", bcal), ("breadth_session", bsess)):
        monkeypatch.setitem(sys.modules, "api.services." + name, mod)
        # `from api.services import x` reads the PACKAGE's attribute first: once an earlier test imported the real
        # module, the stand-in in sys.modules alone was never reached.
        monkeypatch.setattr(services, name, mod, raising=False)
    return cp


def _target(tmp_path, body):
    p = tmp_path / "target.py"
    p.write_text(body)
    return str(p)


TARGET_TWICE = """
import sys
from api.services import breadth_corrected_pass as cp
_o = cp.resolve_universes
def mine(D, traded, inp, ref, unis):            # the target's own membership rule must be what the tap notes
    out = _o(D, traded, inp, ref, unis)
    out["nyse"] = ["B"]
    return out
cp.resolve_universes = mine
for _ in range(2):
    cp.run("art", [sys.argv[1]], ("us", "nyse"), "inp")
sys.exit(int(sys.argv[2]))
"""


def _tap(monkeypatch, tmp_path, unis, code=0, drift=False):
    _engine(monkeypatch, drift)
    db = str(tmp_path / "tap.db")
    monkeypatch.setattr(sys, "argv", [TAP, db, unis, _target(tmp_path, TARGET_TWICE), D, str(code)])
    with pytest.raises(SystemExit) as ex:
        runpy.run_path(TAP, run_name="__main__")
    return db, ex.value.code


def test_the_tap_records_each_run_of_only_the_asked_universes_and_keeps_the_targets_exit(monkeypatch, tmp_path):
    db, code = _tap(monkeypatch, tmp_path, "nyse", code=3)
    assert code == 3
    rows = sqlite3.connect(db).execute("SELECT run, universe, date FROM tap_path ORDER BY run").fetchall()
    assert rows == [(1, "nyse", D), (2, "nyse", D)]
    got = bpl.tap_paths(db)[("nyse", D)]
    assert not isinstance(got, str)
    rec = json.loads(zlib.decompress(got[0]))
    assert rec["t0"] == T0 and len(rec["dt"]) == 3 and rec["quality"] == {"advancing": "ok"}


def test_the_tap_attributes_paths_by_the_targets_own_membership_rule(monkeypatch, tmp_path):
    """The target set nyse=['B'] (us=['A','B']); a different population is a different path record."""
    db, _ = _tap(monkeypatch, tmp_path, "us,nyse")
    assert {k[0] for k in bpl.tap_paths(db)} == {"us", "nyse"}


def test_runs_that_record_different_paths_are_never_kept(monkeypatch, tmp_path):
    db, _ = _tap(monkeypatch, tmp_path, "us", drift=True)
    assert bpl.tap_paths(db)[("us", D)] == "NONDETERMINISTIC"


def test_the_tap_restores_the_engine_after_each_run(monkeypatch, tmp_path):
    cp = _engine(monkeypatch)
    orig_resolve = cp.resolve_universes
    db = str(tmp_path / "tap.db")
    body = ("import sys\nfrom api.services import breadth_corrected_pass as cp\n"
            "from api.services import breadth_wick_recon as wr\n_so = wr.session_ohlc\n"
            "cp.run('a', ['%s'], ('us',), 'i')\nassert wr.session_ohlc is _so\n" % D)
    monkeypatch.setattr(sys, "argv", [TAP, db, "us", _target(tmp_path, body)])
    with pytest.raises(SystemExit) as ex:
        runpy.run_path(TAP, run_name="__main__")
    assert ex.value.code == 0
    assert cp.resolve_universes is orig_resolve


# ── the checks ────────────────────────────────────────────────────────────────────────────────────────────────

ROW = ["us", D, "advancing", 1.0, 2.0, 0.5, 1.5, "intraday_recon"]


def test_rows_must_match_the_published_rows_exactly():
    assert bpl.rows_match([ROW], [tuple(ROW)], "us", D) is None
    assert "differ" in bpl.rows_match([ROW[:6] + [1.6, ROW[7]]], [ROW], "us", D)
    assert bpl.rows_match([], [ROW], "us", D) == "re-run produced no rows"
    assert bpl.rows_match([ROW], [], "us", D) == "no published rows"
    assert "differ" in bpl.rows_match([ROW, ["us", D, "declining", 1, 1, 1, 1, "x"]], [ROW], "us", D)


def test_judge_keeps_only_a_reproduced_deterministic_path():
    p = {("us", D): (b"blob", 1, 0, 0), ("uct", D): "ONE_RUN"}
    uct = ["uct"] + ROW[1:]
    out = bpl.judge(("us", "uct"), D, [ROW, uct], [ROW, uct], p)
    assert out["us"] == ("keep", (b"blob", 1, 0, 0))
    assert out["uct"] == ("refuse", "ONE_RUN")
    assert bpl.judge(("us",), D, [ROW], [ROW[:6] + [9.0, ROW[7]]], p)["us"][0] == "refuse"
    assert bpl.judge(("us",), D, [ROW], [ROW], {})["us"] == ("refuse", "no path recorded")


# ── the record, the plan, the publication ─────────────────────────────────────────────────────────────────────

def _blob(n=4):
    return zlib.compress(json.dumps({"f": "bpath/1", "date": D, "t0": T0, "dt": [60] * (n - 1),
                                     "series": {"advancing": [1.0] * n}, "close": {"advancing": 1.0},
                                     "quality": {"advancing": "ok"}}).encode())


def test_keep_writes_the_path_and_its_listing_and_clears_a_refusal(tmp_path):
    c = bpl.open_paths(str(tmp_path / "p.db"))
    bpl.refuse(c, "us", D, "rows differ")
    bpl.keep(c, "us", D, _blob(), 1, 0, 0, "producer", "v1")
    assert c.execute("SELECT buckets, metrics, ok FROM session_path").fetchone() == (4, 1, 1)
    assert bpl.kept(c) == {("us", D)}
    assert c.execute("SELECT COUNT(*) FROM path_live_refusal").fetchone()[0] == 0


def test_a_refused_session_waits_a_day_and_stops_after_max_attempts(tmp_path):
    c = bpl.open_paths(str(tmp_path / "p.db"))
    bpl.refuse(c, "us", D, "x")
    now = time.time()
    assert ("us", D) in bpl.due(c, now)
    assert ("us", D) not in bpl.due(c, now + bpl.RETRY_AFTER_S + 60)
    for _ in range(bpl.MAX_ATTEMPTS):
        bpl.refuse(c, "us", D, "x")
    assert ("us", D) in bpl.due(c, now + 10 * bpl.RETRY_AFTER_S)


def _stores(tmp_path):
    ps = sqlite3.connect(str(tmp_path / "state.db"))
    ps.execute("CREATE TABLE session (date TEXT, state TEXT, vintage TEXT)")
    ps.executemany("INSERT INTO session VALUES(?,?,?)", [("2026-09-24", "CURRENT", "v0"), (D, "CURRENT", "v1"),
                                                         ("2026-10-02", "RETRYING", "v1"), ("2026-10-05", "CURRENT", "v2")])
    pc = sqlite3.connect(str(tmp_path / "v2_live.db"))
    pc.execute("CREATE TABLE v2_session (date TEXT)")
    pc.executemany("INSERT INTO v2_session VALUES(?)", [("2026-09-24",), (D,), ("2026-10-05",)])
    st = sqlite3.connect(str(tmp_path / "store.db"))
    st.execute("CREATE TABLE live_session (date TEXT, seq INTEGER, compute_vintage TEXT, vintage_exception TEXT)")
    st.executemany("INSERT INTO live_session VALUES(?,?,?,?)", [(D, 1, "v1", ""), ("2026-10-05", 2, "v2x", "")])
    return ps, pc, st


def test_the_plan_is_every_published_live_era_session_still_lacking_a_kept_path(monkeypatch, tmp_path):
    ps, pc, st = _stores(tmp_path)
    for v in ("v1", "v2"):
        os.makedirs(tmp_path / "archive" / v)
    monkeypatch.setattr(bpl, "ARCHIVE", str(tmp_path / "archive"))
    c = bpl.open_paths(str(tmp_path / "p.db"))
    got = bpl.plan(c, ps, pc, st)
    assert got == {"producer": [(D, "v1"), ("2026-10-05", "v2")], "exch": [(D, "v1"), ("2026-10-05", "v2x")]}
    for u in ("uct", "us", "nyse", "nasdaq"):
        bpl.keep(c, u, D, _blob(), 1, 0, 0, "x", "v1")
    bpl.refuse(c, "us", "2026-10-05", "x", "v2")
    got = bpl.plan(c, ps, pc, st)
    assert got["producer"] == [("2026-10-05", "v2")]          # uct still lacks it; only us is waiting
    assert got["exch"] == [("2026-10-05", "v2x")]


def test_publication_includes_kept_live_era_sessions_and_nothing_else(tmp_path):
    daily = sqlite3.connect(str(tmp_path / "daily.db"))
    daily.execute("CREATE TABLE pass_checkpoint (date TEXT, status TEXT)")
    daily.execute("INSERT INTO pass_checkpoint VALUES('2026-09-24','done')")
    daily.commit()
    c = bpl.open_paths(str(tmp_path / "p.db"))
    with c:
        for u, d in (("us", "2026-09-24"), ("us", D), ("nyse", D)):
            c.execute("INSERT INTO session_path VALUES(?,?,?,4,1,1,0,0,'now')", (u, d, _blob()))
    bpl.keep(c, "us", D, _blob(), 1, 0, 0, "producer", "v1")        # nyse D: a path row, never listed → withheld
    c.close()
    out = bmh.build_shards(str(tmp_path / "p.db"), str(tmp_path / "daily.db"), str(tmp_path / "out"))
    assert {k: v["sessions"] for k, v in out.items()} == {("us", 2026): 2}


def test_the_runner_runs_the_live_era_only_after_the_grind_and_can_be_switched_off(monkeypatch):
    seen = []
    monkeypatch.setattr(bpl, "run_once", lambda: seen.append(1) or {"kept": 0})
    monkeypatch.setenv("BREADTH_PATH_LIVE", "0")
    assert bpg.live_tick() == {"skipped": "BREADTH_PATH_LIVE=0"}
    monkeypatch.delenv("BREADTH_PATH_LIVE")
    assert bpg.live_tick() == {"kept": 0} and seen == [1]


def test_run_once_refuses_to_run_alongside_the_grind(monkeypatch, tmp_path):
    fcntl = pytest.importorskip("fcntl")  # POSIX: the runner
    monkeypatch.setattr(bpg, "BASE", str(tmp_path))
    held = open(os.path.join(str(tmp_path), "path_grind.lock"), "w")
    fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
    assert bpl.run_once() == {"skipped": "the grind holds the lock"}


def _fake_tap(db, unis, blob):
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE tap_path (run INTEGER, universe TEXT, date TEXT, blob BLOB, ok INTEGER, mismatch INTEGER, "
              "rejected INTEGER)")
    for run in (1, 2):
        for u in unis:
            c.execute("INSERT INTO tap_path VALUES(?,?,?,?,1,0,0)", (run, u, D, blob))
    c.commit()
    c.close()


def _remapped(monkeypatch, tmp_path):
    g, i = tmp_path / "grouped", tmp_path / "inputs"
    g.mkdir(), i.mkdir()
    (g / "2026-09-30_1.json").write_text("{}")
    (i / "INPUT_MANIFEST.json").write_text(json.dumps({"acquisition_window": {"finished": "2026-10-01T22:00:00Z"}}))
    monkeypatch.setattr(bpg, "BASE", str(tmp_path / "base"))
    monkeypatch.setattr(bpl, "_remap", lambda tag: {"remap_inputs_dir": str(i), "grouped_dir": str(g)})


def test_the_producer_leg_runs_the_producers_own_tool_under_its_overlay_and_judges_its_rows(monkeypatch, tmp_path):
    from api.services import breadth_v2_producer as prod
    _remapped(monkeypatch, tmp_path)
    monkeypatch.setattr(prod, "priors_for", lambda first, cal: {"us": {}})
    uct = ["uct"] + ROW[1:]
    seen = {}

    def run(args, env=None, **k):
        seen["args"], seen["at"] = [os.path.basename(a) for a in args], env.get("BV2_PREFLIGHT_AT")
        tap, out = args[4], args[11]
        _fake_tap(tap, ("uct", "us"), _blob())
        json.dump({"determinism": True, "preflight_problems": [], "rows": [ROW, uct]}, open(out, "w"))
        return types.SimpleNamespace(returncode=0)

    res = bpl.producer_session(D, "v1", [tuple(ROW), tuple(uct)], run=run)
    assert seen["args"][2:4] == ["run_overlay.py", "path_tap.py"] and seen["args"][6] == "produce_sessions.py"
    assert seen["at"] == "2026-10-01T22:00:00Z"
    assert {u: v[0] for u, v in res.items()} == {"uct": "keep", "us": "keep"}
    res = bpl.producer_session(D, "v1", [tuple(ROW)], run=run)          # uct not published → never kept
    assert res["uct"] == ("refuse", "no published rows")


def test_the_exchange_leg_refuses_when_the_rerun_membership_differs_from_the_stored(monkeypatch, tmp_path):
    _remapped(monkeypatch, tmp_path)
    monkeypatch.setattr(bpl, "_ledger_end", lambda: "2026-09-24")
    monkeypatch.setattr(bpl, "EXCH_STORE_DIR", str(tmp_path / "store"))
    for sub, name in (("dated", D + ".json.gz"), ("tape", D + ".json")):
        os.makedirs(tmp_path / "store" / "evidence" / sub, exist_ok=True)
        (tmp_path / "store" / "evidence" / sub / name).write_text("{}")
    st = sqlite3.connect(":memory:")
    st.execute("CREATE TABLE live_session (date TEXT, seq INTEGER)")
    st.execute("CREATE TABLE breadth_daily_ohlc (universe,date,metric,o,h,l,c,source)")
    st.execute("CREATE TABLE membership (date, ticker, status)")
    ny = ["nyse"] + ROW[1:]
    st.execute("INSERT INTO breadth_daily_ohlc VALUES(?,?,?,?,?,?,?,?)", ny)
    st.execute("INSERT INTO breadth_daily_ohlc VALUES(?,?,?,?,?,?,?,?)", ["nasdaq"] + ROW[1:])
    st.executemany("INSERT INTO membership VALUES(?,?,?)", [(D, "A", "NYSE"), (D, "B", "NASDAQ")])
    hist = sqlite3.connect(":memory:")
    hist.execute("CREATE TABLE breadth_daily_ohlc (universe,date,metric,o,h,l,c,source)")
    member = {"A": ["s", "k", "NYSE"], "B": ["s", "k", "NASDAQ"]}

    def run(args, **k):
        spec = json.load(open(args[-1]))
        assert os.path.exists(os.path.join(spec["evidence_dir"], "tape", D + ".json"))   # a copy, never the store's
        _fake_tap(args[3], ("nyse", "nasdaq"), _blob())
        json.dump({"rows": [ny, ["nasdaq"] + ROW[1:]], "capture": {"member": member}}, open(spec["out"], "w"))
        return types.SimpleNamespace(returncode=0)

    assert {u: v[0] for u, v in bpl.exch_session(D, "v1", st, hist, run=run).items()} == {"nyse": "keep",
                                                                                         "nasdaq": "keep"}
    member["B"] = ["s", "k", "UNRESOLVED"]
    res = bpl.exch_session(D, "v1", st, hist, run=run)
    assert res["nyse"] == ("refuse", "membership differs for 1 ticker(s)")


def test_a_refusal_waits_only_on_the_vintage_it_was_refused_on(tmp_path):
    c = bpl.open_paths(str(tmp_path / "p.db"))
    bpl.refuse(c, "us", D, "FileNotFoundError", "owner")
    bpl.refuse(c, "us", D, "FileNotFoundError", "owner")
    assert c.execute("SELECT attempts FROM path_live_refusal").fetchone()[0] == 2
    wait = bpl.due(c)
    assert bpl.waiting(wait, "us", D, "owner") and not bpl.waiting(wait, "us", D, "substitute")
    bpl.refuse(c, "us", D, "rows differ", "substitute")                  # a new vintage starts counting again
    assert c.execute("SELECT attempts FROM path_live_refusal").fetchone()[0] == 1
    c.execute("UPDATE path_live_refusal SET reason='legacy'")             # pre-vintage records never block
    assert not bpl.waiting(bpl.due(c), "us", D, "owner")


def test_a_missing_owner_vintage_uses_only_the_owner_approved_declared_substitute(tmp_path):
    os.makedirs(tmp_path / "own")
    a = str(tmp_path)
    assert bpl.producer_vintage(D, "own", {D: "sub"}, a) == "own"          # the owner, when archived, always wins
    assert bpl.producer_vintage(D, "gone", {D: "sub"}, a) == "sub"         # declared substitution for this session
    assert bpl.producer_vintage(D, "gone", {}, a) == "gone"                # undeclared: fail closed on the owner


def test_the_plan_takes_the_substitute_only_from_a_session_with_a_declared_exception(monkeypatch, tmp_path):
    ps, pc, st = _stores(tmp_path)
    st.execute("UPDATE live_session SET vintage_exception='{\"declared\": 1}' WHERE date=?", (D,))
    monkeypatch.setattr(bpl, "ARCHIVE", str(tmp_path / "archive-empty"))
    got = bpl.plan(bpl.open_paths(str(tmp_path / "p.db")), ps, pc, st)
    assert got["producer"] == [(D, "v1"), ("2026-10-05", "v2")]            # D: substitute v1 (the store's); else owner
    st.execute("UPDATE live_session SET compute_vintage='v1sub' WHERE date=?", (D,))
    got = bpl.plan(bpl.open_paths(str(tmp_path / "p.db")), ps, pc, st)
    assert got["producer"][0] == (D, "v1sub")
