"""The OIC market build is ONE ordered pass over each screen file, never a join on `contract` (2026-11-30: the screen
files index only `underlying`, so the JOIN and the NOT EXISTS counts scanned the earlier file once per contract; in
the jobs process one build ran 924 s of CPU over 1.5 TB of reads and never finished: the lists were never built in
production). Measured after the fix on the real 2026-11-27 / 2026-11-25 pair: 18.5 s, peak working set 46 MB, the
same lists as the old query on an indexed subset."""
import inspect
import sqlite3

import pytest

from api.services import jobs_split
from api.services.options_analytics import oi_market as oim


def _file(path, n, offset, drop_every):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE contracts (contract TEXT, underlying TEXT, exp INT, dte INT, cp TEXT, strike_m INT, "
              "otm_d INT, iv_bp INT, delta_m INT, bid_c INT, ask_c INT, spread_d INT, oi INT, vol INT)")
    c.execute("CREATE INDEX ix_underlying ON contracts(underlying)")          # the real files' only index
    c.execute("CREATE TABLE meta (k TEXT, v TEXT)")
    c.execute("INSERT INTO meta VALUES ('volume_present', '1')")
    rows = []
    for i in range(n):
        if i % drop_every == offset:
            continue
        und = "U%03d" % (i % 40)
        rows.append(("O:%s%06d" % (und, i), und, 20261219, 19, "C" if i % 2 else "P", 100000 + i % 50, 0, 0, 0, 0,
                     0, 0, (i * 7 + offset) % 900, i % 30))
    c.executemany("INSERT INTO contracts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()


def _pair(tmp_path, n):
    new, old = str(tmp_path / f"new{n}.sqlite"), str(tmp_path / f"old{n}.sqlite")
    _file(new, n, 3, 31)
    _file(old, n, 5, 29)
    return {"path": new, "prior_path": old, "session": "2026-11-27", "prior_session": "2026-11-25"}


def _steps(monkeypatch, pair) -> int:
    """SQLite VM steps the build costs (a progress handler on every connection it opens): deterministic, unlike time."""
    count = [0]
    real = sqlite3.connect

    def _connect(*a, **k):
        con = real(*a, **k)

        def _tick():
            count[0] += 1
            return 0
        con.set_progress_handler(_tick, 100)
        return con
    monkeypatch.setattr(oim.sqlite3, "connect", _connect)
    oim.build(pair)
    monkeypatch.setattr(oim.sqlite3, "connect", real)
    return count[0]


def test_the_build_grows_linearly_with_the_files(monkeypatch, tmp_path):
    small, large = _steps(monkeypatch, _pair(tmp_path, 2000)), _steps(monkeypatch, _pair(tmp_path, 8000))
    # x4 rows: an ordered pass costs ~x4 (x5 with the n log n sorts); the old quadratic join cost ~x16
    assert large < 6 * small, (small, large)


def test_the_build_never_joins_or_correlates_on_contract():
    """Every SQL string the build runs (its string constants, not its comments) is a single-table read."""
    import ast
    import textwrap
    fn = ast.parse(textwrap.dedent(inspect.getsource(oim.build))).body[0]
    sql = [n.value.upper() for n in ast.walk(fn) if isinstance(n, ast.Constant) and isinstance(n.value, str)
           and "SELECT" in n.value.upper()]
    assert sql and all(" JOIN " not in q and "EXISTS" not in q and "ATTACH" not in q for q in sql), sql


def test_the_ordered_walk_equals_the_old_join_on_an_indexed_pair(tmp_path):
    pair = _pair(tmp_path, 3000)
    for p in (pair["path"], pair["prior_path"]):                          # index so the old query is fast here
        c = sqlite3.connect(p)
        c.execute("CREATE INDEX ix_c ON contracts(contract)")
        c.commit()
        c.close()
    got = oim.build(pair)
    con = sqlite3.connect(pair["path"])
    con.execute("ATTACH DATABASE ? AS prior", (pair["prior_path"],))
    compared = con.execute("SELECT COUNT(*) FROM main.contracts c JOIN prior.contracts p ON p.contract = c.contract "
                           "WHERE c.oi IS NOT NULL AND p.oi IS NOT NULL").fetchone()[0]
    new = con.execute("SELECT COUNT(*), COALESCE(SUM(c.oi), 0) FROM main.contracts c WHERE c.oi > 0 AND NOT EXISTS "
                      "(SELECT 1 FROM prior.contracts p WHERE p.contract = c.contract)").fetchone()
    gone = con.execute("SELECT COUNT(*), COALESCE(SUM(p.oi), 0) FROM prior.contracts p WHERE NOT EXISTS "
                       "(SELECT 1 FROM main.contracts c WHERE c.contract = p.contract)").fetchone()
    net = dict(con.execute("SELECT c.underlying, SUM(c.oi - p.oi) FROM main.contracts c JOIN prior.contracts p "
                           "ON p.contract = c.contract WHERE c.oi IS NOT NULL AND p.oi IS NOT NULL "
                           "GROUP BY c.underlying").fetchall())
    con.close()
    assert got["compared"] == compared
    assert (got["new"]["contracts"], got["new"]["oi"]) == tuple(new)
    assert (got["gone"]["contracts"], got["gone"]["prior_oi"]) == tuple(gone)
    for row in got["stocks"]["any"]:
        assert row["change"] == net[row["symbol"]]


def test_a_failed_fallback_build_is_held_longer_than_a_producer_s(monkeypatch):
    """G1's fallback (this process builds only because the moved producer did not) backs off FALLBACK_FAIL_HOLD_S after
    a failure, so a multi-minute build is not retried every ERROR_HOLD_S on the leader."""
    assert oim.FALLBACK_FAIL_HOLD_S >= 10 * oim.ERROR_HOLD_S
    src = inspect.getsource(oim.market_change)
    assert "hold_s = FALLBACK_FAIL_HOLD_S if fallback else ERROR_HOLD_S" in src
    assert "now - _failed[1] < hold_s" in src


def test_a_failed_build_is_logged_with_its_traceback(monkeypatch, caplog, tmp_path):
    import logging
    monkeypatch.setattr(oim, "build", lambda pair: (_ for _ in ()).throw(RuntimeError("scan blew up")))
    monkeypatch.setattr(jobs_split, "in_jobs_process", False)
    oim.reset()
    with caplog.at_level(logging.WARNING, logger=oim._log.name):
        oim._build_bg({"path": "x", "prior_path": "y", "session": "a", "prior_session": "b"})
    rec = [r for r in caplog.records if "build failed" in r.getMessage()]
    assert rec and rec[0].exc_info is not None
    oim.reset()
