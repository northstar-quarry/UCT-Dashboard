"""Incident 2026-12-12: breadth_custom.db lost its header at a web deploy ("file is not a database").

The repair (api/services/breadth_custom_recover.py, wired in breadth_custom): the damaged file and its -wal / -shm are
MOVED, never deleted, into `<stem>.unreadable.<UTC>/`; the members' metric rows are recovered from the quarantined set
(the WAL's page 1 laid over a copy, else a page-level read); a fresh store opens; history is queued again; the metric
definitions live in their own store, registered for the off-box backup; a store that cannot be used answers 503.

Every fixture here is synthetic: no member data.
"""
from __future__ import annotations

import gc
import hashlib
import json
import os
import random
import shutil
import sqlite3

import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from api.services import breadth_custom_recover as rec

ABOVE = {"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}}
AT_HIGH = {"measure": "count", "when": {"cmp": [{"field": "price"}, ">=", {"field": "day_high", "pct": -0.25}]}}

#: the schema an older build kept in breadth_custom.db (the members' `metric` table inside the minute store)
OLD_SCHEMA = (
    """CREATE TABLE frame (session_date TEXT NOT NULL, as_of INTEGER NOT NULL, fp TEXT NOT NULL, blob BLOB NOT NULL,
       PRIMARY KEY (session_date, as_of))""",
    """CREATE TABLE session_levels (session_date TEXT NOT NULL, fp TEXT NOT NULL, tickers TEXT NOT NULL,
       blob BLOB NOT NULL, PRIMARY KEY (session_date, fp))""",
    """CREATE TABLE metric (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, rule TEXT NOT NULL,
       text TEXT, created_at REAL NOT NULL)""",
    "CREATE INDEX idx_metric_owner ON metric(owner, created_at)",
    """CREATE TABLE session_meta (session_date TEXT NOT NULL, fp TEXT NOT NULL, body TEXT NOT NULL,
       PRIMARY KEY (session_date, fp))""",
)


def _rule(r: dict, indent=None) -> str:
    return json.dumps(bc.validate(r), sort_keys=True, indent=indent)


def _rows() -> list:
    return [
        ("aaaaaaaaaaa1", "owner-one", "Up today", _rule(ABOVE), "up on the day", 1000.0),
        ("aaaaaaaaaaa2", "owner-one", "At the high", _rule(AT_HIGH), None, 1001.0),
        # a rule longer than a page's local payload: its record runs into overflow pages
        ("aaaaaaaaaaa3", "owner-two", "Up (long)", _rule(ABOVE, indent=900), "long", 1002.5),
        ("aaaaaaaaaaa4", "owner-two", "Newest", _rule(AT_HIGH), "only in the WAL", 1003.0),
    ]


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "breadth_custom.db"))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    bc.reset()
    yield
    rec.wait_recoveries()
    bc.reset()


def _path() -> str:
    return os.environ["BREADTH_CUSTOM_DB"]


def _legacy(path, rows) -> sqlite3.Connection:
    c = sqlite3.connect(str(path))
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA wal_autocheckpoint=0")
    for sql in OLD_SCHEMA:
        c.execute(sql)
    c.executemany("INSERT INTO metric VALUES (?,?,?,?,?,?)", rows)
    rnd = random.Random(7)
    c.executemany("INSERT INTO frame VALUES (?,?,?,?)",
                  [("2026-12-11", i, "fp", bytes(rnd.getrandbits(8) for _ in range(6000))) for i in range(30)])
    c.commit()
    return c


def _garble(path, n: int) -> None:
    with open(path, "r+b") as fh:
        fh.write(bytes((i * 37 + 11) % 256 for i in range(n)))


#: what the WAL fixture holds: two metrics in the main file and the newest only in the -wal
WAL_IDS = ["aaaaaaaaaaa1", "aaaaaaaaaaa2", "aaaaaaaaaaa4"]


def _damaged_with_wal(tmp_path, page1_in_wal: bool = False, dst: str = None) -> str:
    """The old layout, checkpointed; then one more metric lands in the WAL only; the main file's whole page 1 is
    destroyed. ⭐ This is the state that answers "file is not a database": SQLite reads page 1 from a live WAL when
    the WAL holds one, so a WAL WITHOUT page 1 is the production case. `page1_in_wal` adds a schema change (page 1
    enters the WAL) and the long metric, for the spliced-copy path."""
    src = tmp_path / "src"
    src.mkdir()
    p = src / "breadth_custom.db"
    rows = _rows()
    c = _legacy(p, rows[:3] if page1_in_wal else rows[:2])
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    if page1_in_wal:
        c.execute("CREATE TABLE compile_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, at REAL)")
    c.execute("INSERT INTO metric VALUES (?,?,?,?,?,?)", rows[3])
    c.commit()
    dst = dst or _path()
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    for s in ("", "-wal", "-shm"):
        shutil.copyfile(str(p) + s, dst + s)      # a copy taken while the writer is open: its WAL is live
    c.close()
    _garble(dst, 4096)
    wal = rec.read_wal(dst + "-wal")
    assert wal is not None and wal.pages and (1 in wal.pages) == page1_in_wal
    return dst


def _damaged_without_wal() -> str:
    """The old layout, fully checkpointed and closed (no -wal), then page 1 destroyed: no schema to read."""
    dst = _path()
    c = _legacy(dst, _rows()[:3])
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    c.close()
    assert not os.path.exists(dst + "-wal")
    _garble(dst, 4096)
    return dst


def _sha(p) -> str:
    with open(p, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def _hashes(path) -> dict:
    return {s: _sha(path + s) for s in ("", "-wal", "-shm") if os.path.exists(path + s)}


def _evidence(h: dict) -> dict:
    """The main file and the -wal: the bytes a recovery reads (the -shm is derived from the -wal)."""
    return {k: v for k, v in h.items() if k != "-shm"}


def _quarantined(qdir, base="breadth_custom.db") -> dict:
    return {s: _sha(os.path.join(qdir, base + s)) for s in ("", "-wal", "-shm")
            if os.path.exists(os.path.join(qdir, base + s))}


def _report(qdir) -> dict:
    with open(qdir + rec.REPORT_SUFFIX, encoding="utf-8") as fh:
        return json.load(fh)


def _all_metrics() -> dict:
    return {m["id"]: m for o in ("owner-one", "owner-two") for m in bc.list_metrics(o)}


# ── quarantine + recovery ───────────────────────────────────────────────────────────────────────

def test_boot_moves_the_damaged_set_aside_untouched_and_recovers_every_metric_with_the_wal(tmp_path):
    path = _damaged_with_wal(tmp_path)
    before = _hashes(path)
    assert set(before) == {"", "-wal", "-shm"} and rec.is_unreadable(path)
    # asking SQLite did not checkpoint into the main file nor delete the -wal (its -shm, SQLite's own rebuildable
    # index of the -wal, may be rewritten by any open)
    assert _evidence(_hashes(path)) == _evidence(before)

    out = bc.repair_at_boot(wait=True)

    qdir = out["minutes"]["quarantined"]
    assert qdir and os.path.isdir(qdir) and os.path.basename(qdir).startswith("breadth_custom.unreadable.")
    moved = _quarantined(qdir)
    assert _evidence(moved) == _evidence(before) and "-shm" in moved    # every file MOVED, none deleted
    assert not [f for f in os.listdir(tmp_path) if f.endswith(".scratch.db")]      # the scratch copy is gone
    rep = _report(qdir)
    assert rep["method"] == "scan" and rep["metric_rows"] == 3 and rep["members"] == 2
    assert rep["wal"]["pages"] > 0 and rep["wal"]["has_page1"] is False
    assert rep["inserted"] == 3 and rep["recoverable"] is True
    assert rep["header16"] == open(os.path.join(qdir, "breadth_custom.db"), "rb").read(16).hex()
    text = open(qdir + rec.REPORT_SUFFIX, encoding="utf-8").read()
    assert "owner-one" not in text and "Up today" not in text      # counts only, never row content

    got = _all_metrics()
    assert sorted(got) == WAL_IDS                             # the WAL-only metric came back too
    assert got["aaaaaaaaaaa1"]["rule"] == bc.validate(ABOVE) and got["aaaaaaaaaaa4"]["text"] == "only in the WAL"
    assert not rec.is_unreadable(path)
    with bc._conn() as c:                                     # a fresh minute store, the code's own schema
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"frame", "session_levels", "session_meta"} <= names and "metric" not in names
    assert bcd.status(bc.rule_key(bc.validate(ABOVE)))["state"] == "queued"     # history asked for again
    assert rep["history_requeued"] >= 1


def test_when_the_wal_holds_page_1_sqlite_reads_a_spliced_copy_and_the_set_is_untouched(tmp_path):
    qdir = str(tmp_path / "breadth_custom.unreadable.20261212T150502Z")
    main = _damaged_with_wal(tmp_path, page1_in_wal=True, dst=os.path.join(qdir, "breadth_custom.db"))
    before = _hashes(main)
    rows, rep = rec.recover_metric_rows(qdir, "breadth_custom.db")
    assert rep["method"] == "wal-page1-sqlite" and rep["wal"]["has_page1"] is True
    assert sorted(r[0] for r in rows) == [r[0] for r in _rows()]
    assert _hashes(main) == before                            # read, never written
    assert not [f for f in os.listdir(tmp_path) if f.endswith(".scratch.db")]


def test_a_header_only_damage_is_read_through_the_schema_page():
    dst = _path()
    c = _legacy(dst, _rows()[:3])
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    c.close()
    _garble(dst, 16)
    assert rec.is_unreadable(dst)
    qdir = bc.repair_at_boot(wait=True)["minutes"]["quarantined"]
    rep = _report(qdir)
    assert rep["method"] == "btree" and rep["metric_rows"] == 3
    assert sorted(_all_metrics()) == [r[0] for r in _rows()[:3]]


def test_without_a_wal_a_page_scan_still_finds_the_rows_including_overflow():
    path = _damaged_without_wal()
    before = _hashes(path)
    out = bc.repair_at_boot(wait=True)
    qdir = out["minutes"]["quarantined"]
    assert _quarantined(qdir) == before
    rep = _report(qdir)
    assert rep["method"] == "scan" and rep["metric_rows"] == 3 and rep["wal"] is None
    got = _all_metrics()
    assert sorted(got) == [r[0] for r in _rows()[:3]]
    assert len(_rows()[2][3]) > 5000 and got["aaaaaaaaaaa3"]["rule"] == bc.validate(ABOVE)


def test_a_second_boot_does_nothing_and_a_later_damage_keeps_every_set(tmp_path):
    path = _damaged_with_wal(tmp_path)
    first = bc.repair_at_boot(wait=True)["minutes"]["quarantined"]
    first_files = _quarantined(first)
    first_report = _report(first)
    assert bc.delete_metric("owner-one", "aaaaaaaaaaa1")       # a member deletes one after the recovery

    again = bc.repair_at_boot(wait=True)
    assert again["minutes"] == {"quarantined": None, "resumed": []} and again["metrics"]["quarantined"] is None
    assert _report(first) == first_report and _quarantined(first) == first_files
    assert "aaaaaaaaaaa1" not in _all_metrics()               # never recovered twice: the delete stands

    with bc._conn() as c:                                     # the fresh store is damaged in its turn
        c.execute("INSERT INTO frame VALUES ('2026-12-14', 1, 'fp', x'00')")
        c.commit()
    bc.shutdown()
    bc.reset()
    _garble(path, 100)
    second = bc.repair_at_boot(wait=True)["minutes"]["quarantined"]
    assert second and second != first
    assert _quarantined(first) == first_files                 # the first set is kept, unchanged
    assert os.path.exists(os.path.join(second, "breadth_custom.db"))
    assert _report(second)["recoverable"] is False and "manual" in _report(second)["note"]
    assert sorted(_all_metrics()) == ["aaaaaaaaaaa2", "aaaaaaaaaaa4"]
    assert len(rec.quarantined_sets(path)) == 2


def test_a_recovery_a_deploy_cut_short_is_finished_at_the_next_boot(tmp_path, monkeypatch):
    path = _damaged_with_wal(tmp_path)
    monkeypatch.setattr(rec, "_start", lambda *a, **k: None)      # the process dies right after the move
    qdir = bc.repair_at_boot()["minutes"]["quarantined"]
    assert not os.path.exists(qdir + rec.REPORT_SUFFIX) and _all_metrics() == {}
    monkeypatch.undo()
    monkeypatch.setenv("BREADTH_CUSTOM_DB", path)
    out = bc.repair_at_boot(wait=True)
    assert out["minutes"]["resumed"] == [qdir] and sorted(_all_metrics()) == WAL_IDS


def test_the_first_open_repairs_without_the_boot_hook(tmp_path):
    _damaged_with_wal(tmp_path)
    bc.list_metrics("owner-one")                              # opening the metrics store repairs the minute store
    rec.wait_recoveries()
    assert len(rec.quarantined_sets(_path())) == 1
    assert sorted(_all_metrics()) == WAL_IDS
    lv = {"tickers": ["A"], "prev_close": __import__("numpy").array([10.0])}
    fr = bc.build_frame(lv, {"A": 11.0}, {}, {}, {}, {})
    assert bc.record_frame("2026-12-14", fr, lv, now=2_000_000_000)    # the sampler writes again


def test_nothing_recoverable_is_said_and_the_quarantine_is_kept():
    path = _path()
    with open(path, "wb") as fh:
        fh.write(bytes(random.Random(3).getrandbits(8) for _ in range(64 * 1024)))
    before = _hashes(path)
    qdir = bc.repair_at_boot(wait=True)["minutes"]["quarantined"]
    assert _quarantined(qdir) == before
    rep = _report(qdir)
    assert rep["recoverable"] is False and rep["metric_rows"] == 0 and "manual" in rep["note"]
    assert bc.save_metric("owner-one", "New", ABOVE)["name"] == "New"          # the stores work again


def test_a_healthy_store_is_never_moved():
    with bc._conn() as c:
        c.execute("INSERT INTO frame VALUES ('2026-12-14', 1, 'fp', x'00')")
        c.commit()
    bc.save_metric("owner-one", "Kept", ABOVE)
    out = bc.repair_at_boot(wait=True)
    assert out["minutes"]["quarantined"] is None and out["metrics"]["quarantined"] is None
    assert rec.quarantined_sets(_path()) == [] and len(bc.list_metrics("owner-one")) == 1


# ── the metrics' own store ──────────────────────────────────────────────────────────────────────

def test_metrics_move_once_into_their_own_store_and_the_old_table_is_left_as_it_was():
    c = _legacy(_path(), _rows()[:2])
    c.close()
    got = bc.list_metrics("owner-one")
    assert [m["id"] for m in got] == ["aaaaaaaaaaa1", "aaaaaaaaaaa2"]
    assert os.path.basename(bc._metrics_db_path()) == bc.METRICS_DB_NAME
    with sqlite3.connect(bc._metrics_db_path()) as m:
        assert m.execute("SELECT COUNT(*) FROM metric").fetchone()[0] == 2
    with sqlite3.connect(_path()) as old:
        assert old.execute("SELECT COUNT(*) FROM metric").fetchone()[0] == 2     # untouched (a rollback reads it)
    bc.delete_metric("owner-one", "aaaaaaaaaaa1")
    m = bc.save_metric("owner-one", "Fresh", ABOVE)
    with sqlite3.connect(_path()) as old:
        assert old.execute("SELECT COUNT(*) FROM metric WHERE id=?", (m["id"],)).fetchone()[0] == 0
    bc.reset()                                                # a new process: the move is not made twice
    assert [x["id"] for x in bc.list_metrics("owner-one")] == ["aaaaaaaaaaa2", m["id"]]


def test_a_damaged_minute_store_after_the_move_never_brings_back_a_deleted_metric():
    c = _legacy(_path(), _rows()[:2])
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    c.close()
    assert len(bc.list_metrics("owner-one")) == 2             # moved (source: the minute store)
    bc.delete_metric("owner-one", "aaaaaaaaaaa1")
    bc.shutdown()
    bc.reset()
    _garble(_path(), 4096)
    qdir = bc.repair_at_boot(wait=True)["minutes"]["quarantined"]
    rep = _report(qdir)
    assert rep["metric_rows"] == 2 and rep["inserted"] == 0 and "stale" in rep["skipped"]
    assert [m["id"] for m in bc.list_metrics("owner-one")] == ["aaaaaaaaaaa2"]


def test_a_damaged_metrics_store_is_repaired_from_its_own_quarantine():
    bc.save_metric("owner-one", "One", ABOVE)
    bc.save_metric("owner-two", "Two", AT_HIGH)
    mpath = bc._metrics_db_path()
    bc.shutdown()
    bc.reset()
    _garble(mpath, 4096)
    out = bc.repair_at_boot(wait=True)
    qdir = out["metrics"]["quarantined"]
    assert qdir and os.path.basename(qdir).startswith("breadth_custom_metrics.unreadable.")
    assert _report(qdir)["metric_rows"] == 2
    assert len(bc.list_metrics("owner-one")) == 1 and len(bc.list_metrics("owner-two")) == 1


def test_the_metrics_store_is_backed_up_off_box_as_member_data():
    from api.services import store_backup, store_retention
    spec = next(s for s in store_backup.STORES if s.name == "breadth_custom_metrics")
    assert spec.klass == store_backup.CLASS_MEMBER
    assert os.path.basename(store_backup.resolve_path("breadth_custom_metrics")) == bc.METRICS_DB_NAME
    assert store_retention.get("breadth_custom_metrics").member_data is True


# ── unavailable: 503, never a traceback ─────────────────────────────────────────────────────────

def test_an_unrepairable_store_is_unavailable_not_a_crash(monkeypatch):
    with open(_path(), "wb") as fh:
        fh.write(b"\x0a" * 8192)

    def cannot_move(path):
        raise PermissionError("read-only volume")
    monkeypatch.setattr(rec, "quarantine", cannot_move)
    with pytest.raises(bc.StoreUnavailable):
        bc._conn()
    assert issubclass(bc.StoreUnavailable, sqlite3.DatabaseError)
    lv = {"tickers": ["A"], "prev_close": __import__("numpy").array([10.0])}
    assert bc.record_frame("2026-12-14", bc.build_frame(lv, {"A": 11.0}, {}, {}, {}, {}), lv, now=5) is False
    with pytest.raises(bc.StoreUnavailable):
        bcd.queued()
    assert os.path.exists(_path())                            # nothing moved, nothing deleted


def test_the_routes_answer_503_with_one_log_line_per_window():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()

    @app.get("/x")
    def x():
        raise rec.StoreUnavailable("file is not a database")
    app.add_exception_handler(rec.StoreUnavailable, rec.unavailable_response)
    r = TestClient(app, raise_server_exceptions=False).get("/x")
    assert r.status_code == 503 and "unavailable" in r.json()["detail"]
    rec._noted.clear()
    assert rec.note_unavailable("w", "e", now=100.0) is True
    assert rec.note_unavailable("w", "e", now=100.0 + rec.NOTE_EVERY_S - 1) is False
    assert rec.note_unavailable("w", "e", now=100.0 + rec.NOTE_EVERY_S + 1) is True


def test_the_web_app_registers_the_503_handler_and_the_boot_and_shutdown_hooks():
    src = open(os.path.join(os.path.dirname(__file__), "..", "api", "main.py"), encoding="utf-8").read()
    assert "add_exception_handler(_bc_recover.StoreUnavailable, _bc_recover.unavailable_response)" in src
    assert "_bc_boot.repair_at_boot()" in src and "_bc_stop.shutdown" in src


# ── deploy safety ───────────────────────────────────────────────────────────────────────────────

def test_shutdown_checkpoints_both_stores_and_refuses_new_connections():
    with bc._conn():
        pass
    with bc._mconn():
        pass
    holders = [sqlite3.connect(p) for p in (_path(), bc._metrics_db_path())]   # no close below is the last one
    try:
        for h in holders:
            h.execute("SELECT count(*) FROM sqlite_master").fetchone()
        with bc._conn() as c:
            c.execute("INSERT INTO frame VALUES ('2026-12-14', 1, 'fp', x'00')")
            c.commit()
        del c
        bc.save_metric("owner-one", "Kept", ABOVE)
        assert os.path.getsize(_path() + "-wal") > 0 and os.path.getsize(bc._metrics_db_path() + "-wal") > 0
        out = bc.shutdown()
        assert out["minutes"][0] == 0 and out["metrics"][0] == 0                # not busy: the checkpoint ran
        assert os.path.getsize(_path() + "-wal") == 0 and os.path.getsize(bc._metrics_db_path() + "-wal") == 0
        with pytest.raises(bc.StoreUnavailable):
            bc._conn()
        with pytest.raises(bc.StoreUnavailable):
            bc.list_metrics("owner-one")
    finally:
        for h in holders:
            h.close()


def test_a_close_never_writes_the_main_file():
    with bc._conn():
        pass
    main = _sha(_path())
    with bc._conn() as c:
        c.execute("INSERT INTO frame VALUES ('2026-12-14', 1, 'fp', x'00')")
        c.commit()
    del c
    gc.collect()                                              # a store connection is closed by the collector: the LAST
                                                              # close, as at a dying process's teardown
    assert _sha(_path()) == main and os.path.getsize(_path() + "-wal") > 0
    with bc._conn() as c:                                     # and the row is still there, read through the -wal
        assert c.execute("SELECT COUNT(*) FROM frame").fetchone()[0] == 1
