"""The per-write contract stamp (api/services/contract_stamp.py): exact or UNKNOWN, never a guess, never in a write's way.

THE PROPERTY: over random sequences of the store's real writers (rows, deletes, proofs, seals, flushes, a wholesale
floor), after EVERY write and one publish, the stamp a reader folds equals the store's own `series_meta` for every
series the store holds, field for field. Then: a gap in the sequence reads as unknown, a failed publish loses nothing,
and `note` cannot slow, fail or grow without bound under a writer.
"""
from __future__ import annotations

import ast
import gzip
import sqlite3
import inspect
import json
import random
import pathlib
import re
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_sqlite as bs
from api.services import data_sync
from api.services import contract_stamp as cs

ET = ZoneInfo("America/New_York")


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("CONTRACT_STAMP_ENABLED", "1")
    bs.bump_db_epoch()
    bs.reset_meta_state_for_tests()
    bs.init_db()
    cs.reset_for_tests()
    yield tmp_path
    cs.reset_for_tests()
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def et(y, mo, d, h=0, mi=0):
    return int(datetime(y, mo, d, h, mi, tzinfo=ET).timestamp())


class Bucket:
    def __init__(self):
        self.objs = {}
        self.fail = False

    def put(self, key, data, ctype):
        if self.fail:
            return False
        self.objs[key] = data
        return True

    def delete(self, key):
        self.objs.pop(key, None)
        return True

    def head(self):
        raw = self.objs.get(cs.PREFIX + "head.json")
        return json.loads(raw) if raw else None

    def get(self, seq):
        raw = self.objs.get(cs.object_key(seq))
        return json.loads(gzip.decompress(raw)) if raw else None


def _keys():
    return [(t, tf) for t, tf in bs._conn().execute("SELECT ticker, tf FROM series_meta").fetchall()]


def _truth(stamped=None):
    """series_meta for every series the store holds AND every series the stamp names (a proof on a series with no
    row yet is stamped too: it is what series_meta serves for it)."""
    keys = set(_keys()) | {tuple(k.rsplit(":", 1)) for k in (stamped or {})}
    return {f"{t}:{tf}": cs.entry(bs.series_meta(t, tf)) for t, tf in sorted(keys)}


def _publisher(b, start=0, now=None):
    kw = {"now": now} if now else {}
    return cs.Publisher(put=b.put, meta_many=bs.series_meta_many, delete=b.delete, start_seq=start, **kw)


SYMS = ["AAA", "BBB", "CCC"]
TFS = ["5", "D"]


def _rows(tf, day, n, px):
    if tf == "D":
        return [{"t": f"2026-11-{day:02d}", "o": px, "h": px + 1, "l": px - 1, "c": px, "v": 100}]
    base = et(2026, 11, day, 9, 30)
    return [{"t": base + 300 * i, "o": px, "h": px + 1, "l": px - 1, "c": px + i * 0.01, "v": 100 + i} for i in range(n)]


def _random_write(rng):
    sym, tf = rng.choice(SYMS), rng.choice(TFS)
    op = rng.choice(["put", "put", "put", "rewrite", "verify", "seal", "flush", "delete", "floor"])
    day = rng.randint(2, 26)
    if op in ("put", "rewrite"):
        bs.put_bars(sym, tf, _rows(tf, day, rng.randint(1, 6), rng.choice([10.0, 11.5, 12.25])),
                    date_tf=(tf == "D"))
    elif op == "verify":
        bs.record_verified(sym, tf, float(et(2026, 11, day, 16)) + rng.random())
    elif op == "seal":
        bs.record_sealed(sym, tf, float(et(2026, 11, day, 16)), float(et(2026, 11, day, 9)), float(et(2026, 11, day, 17)))
    elif op == "flush":
        bs.flush_meta()
    elif op == "delete":
        bs.delete_bars(sym, tf)
    elif op == "floor":
        bs.bump_store_floor("test")
    return op


@pytest.mark.parametrize("seed", range(8))
def test_after_EVERY_write_the_folded_stamp_IS_series_meta(store, seed):
    rng = random.Random(seed)
    b = Bucket()
    pub = _publisher(b)
    seen_ops = set()
    for step in range(40):
        seen_ops.add(_random_write(rng))
        pub.publish_once()
        got = cs.fold(b.head(), b.get)
        if not _keys():
            continue
        assert got is not None, (seed, step)
        assert got == _truth(got), (seed, step)
    assert len(seen_ops) >= 6, seen_ops               # the sequence really exercised the writers


def test_a_delta_carries_only_the_series_that_changed(store):
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 3, 10.0))
    bs.put_bars("BBB", "5", _rows("5", 3, 3, 10.0))
    pub.publish_once()                                  # the first is a full
    bs.put_bars("AAA", "5", _rows("5", 4, 2, 11.0))
    head = pub.publish_once()
    o = b.get(head["seq"])
    assert o["kind"] == "delta" and set(o["series"]) == {"AAA:5"}
    assert pub.publish_once() is None                   # nothing changed: nothing published


def test_a_wholesale_floor_makes_the_next_object_a_FULL(store):
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 3, 10.0))
    bs.put_bars("BBB", "D", _rows("D", 3, 1, 10.0), date_tf=True)
    pub.publish_once()
    bs.bump_store_floor("test")
    head = pub.publish_once()
    assert b.get(head["seq"])["kind"] == "full" and head["full_seq"] == head["seq"]
    assert (lambda g: g == _truth(g))(cs.fold(b.head(), b.get))


# ── a gap reads as UNKNOWN, never a guess ───────────────────────────────────────────────────────────────────────

def _three(store_b):
    pub = _publisher(store_b)
    for d in (3, 4, 5):
        bs.put_bars("AAA", "5", _rows("5", d, 2, 10.0 + d))
        pub.publish_once()
    return pub


def test_a_MISSING_delta_is_unknown(store):
    b = Bucket()
    pub = _three(b)
    assert cs.fold(b.head(), b.get) is not None
    del b.objs[cs.object_key(pub.seq - 1)]
    assert cs.fold(b.head(), b.get) is None


def test_a_missing_full_a_foreign_version_or_a_wrong_link_is_unknown(store):
    b = Bucket()
    pub = _three(b)
    h = b.head()
    assert cs.fold({**h, "v": 2}, b.get) is None
    assert cs.fold({**h, "full_seq": h["seq"] + 1}, b.get) is None
    assert cs.fold(None, b.get) is None
    bad = dict(b.get(pub.seq))
    bad["prev_seq"] = pub.seq - 5
    real = b.get

    def get(s):
        return bad if s == pub.seq else real(s)
    assert cs.fold(h, get) is None
    del b.objs[cs.object_key(h["full_seq"])]
    assert cs.fold(h, b.get) is None


def test_a_reader_that_lost_its_place_RECOVERS_at_the_next_full(store, monkeypatch):
    monkeypatch.setattr(cs, "FULL_EVERY", 3)
    b = Bucket()
    pub = _three(b)
    del b.objs[cs.object_key(pub.seq)]                  # the newest delta is lost
    for d in (6, 7, 8):
        bs.put_bars("AAA", "5", _rows("5", d, 2, 10.0 + d))
        pub.publish_once()
    assert (lambda g: g == _truth(g))(cs.fold(b.head(), b.get))


# ── never in a write's way ──────────────────────────────────────────────────────────────────────────────────────

def test_a_FAILED_publish_loses_nothing_and_does_not_advance(store):
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    pub.publish_once()
    seq = pub.seq
    bs.put_bars("BBB", "5", _rows("5", 3, 2, 10.0))
    b.fail = True
    assert pub.publish_once() is None and pub.seq == seq
    b.fail = False
    assert pub.publish_once() is not None
    assert (lambda g: g == _truth(g))(cs.fold(b.head(), b.get))


def test_a_write_succeeds_whatever_the_publish_does(store, monkeypatch):
    """The writer path never touches R2: with every put raising, a write still lands (and is stamped later)."""
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("r2 down")))
    assert bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0)) >= 1
    assert ("AAA", "5") in cs._dirty


def test_note_is_BOUNDED_and_never_raises(store, monkeypatch):
    monkeypatch.setattr(cs, "MAX_DIRTY", 100)
    cs.note([(f"S{i}", "5") for i in range(150)])
    assert cs._full[0] is not None and len(cs._dirty) == 0     # past the bound: the next publish is a full
    cs.note([("X", "5")])
    assert len(cs._dirty) == 0                                 # nothing grows while a full is pending
    saved = cs._dirty
    cs._dirty = None                                           # a broken state still never raises into a writer
    try:
        cs._full[0] = None
        cs.note([("Y", "5")])
        cs.note_all()
    finally:
        cs._dirty = saved


def test_OFF_records_nothing(store, monkeypatch):
    monkeypatch.setenv("CONTRACT_STAMP_ENABLED", "0")
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    bs.bump_store_floor("test")
    assert not cs._dirty and cs._full[0] is None


# ── the census: every writer of what series_meta serves calls the stamp ─────────────────────────────────────────

WRITES = re.compile(r"INSERT INTO series_meta|UPDATE series_meta|INSERT INTO store_meta|_pending_verified\[[^\]]+\]\s*=|"
                    r"_pending_seals\.setdefault|_pending_seals\[[^\]]+\]\s*=|_mem_floors\[[^\]]+\]\s*=|"
                    r"\b_REV_UPSERT_SQL\b|\b_REV_HISTORY_UPSERT_SQL\b|\b_REV_DELETE_UPSERT_SQL\b|"
                    r"\b_VERIFIED_UPSERT_SQL\b|\b_ADJ_STAMP_SQL\b")
STAMP_CALL = re.compile(r"\b_stamp(_txn)?(_all)?\(")
#: functions that write but need no stamp, each with its reason
EXEMPT = {
    "reset_meta_state_for_tests": "test-only reset",
    "_create_meta_tables": "DDL",
    "_write": "flush_meta's own transaction body (flush_meta stamps what it persists before calling it)",
}


def test_every_function_that_changes_what_series_meta_serves_calls_the_stamp():
    src = inspect.getsource(bs)
    tree = ast.parse(src)
    missing = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name in EXEMPT:
            continue
        if node.name in ("_stamp", "_stamp_all", "_stamp_txn", "_stamp_txn_all", "_committed", "_rolled_back"):
            continue
        body = ast.get_source_segment(src, node) or ""
        if WRITES.search(body) and not STAMP_CALL.search(body):
            missing.append(node.name)
    assert not missing, f"bars_sqlite writers that do not tell the contract stamp: {missing}"


def test_the_census_can_FAIL():
    assert WRITES.search('c.execute("UPDATE series_meta SET rev = 1")')
    assert WRITES.search("_pending_verified[key] = 1.0")
    assert not WRITES.search("x = _pending_verified.get(key)")


def test_bars_api_starts_the_publisher_after_the_install():
    from api import bars_api_main
    src = inspect.getsource(bars_api_main._start_background_work)
    assert "contract_stamp.start()" in src and "_install.join()" in src


# ── the edge reader's cases (edge/bars-edge-router/contract.js is railed against these) ─────────────────────────

FIXTURE = __import__("pathlib").Path(__file__).resolve().parents[1] / "edge" / "bars-edge-router" / "__fixtures__" / "contract_stamp.json"


def _fixture_cases(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "fx.db"))
    monkeypatch.setenv("CONTRACT_STAMP_ENABLED", "1")
    monkeypatch.setattr(bs, "_now_ms", lambda: 1795900000000)
    bs.bump_db_epoch()
    bs.reset_meta_state_for_tests()
    bs.init_db()
    cs.reset_for_tests()
    b = Bucket()
    pub = cs.Publisher(put=b.put, meta_many=bs.series_meta_many, delete=b.delete, start_seq=100, now=lambda: 1795900000.0)
    rng = random.Random(42)
    for _ in range(12):
        _random_write(rng)
        pub.publish_once()
    objs = {str(s): b.get(s) for s in range(101, pub.seq + 1) if b.get(s)}
    head = b.head()
    cases = [{"name": "whole", "head": head, "objects": objs, "expected": cs.fold(head, b.get, max_age_s=None)}]
    gap = dict(objs)
    gap.pop(str(head["seq"] - 1), None)
    cases.append({"name": "gap", "head": head, "objects": gap,
                  "expected": cs.fold(head, lambda s: gap.get(str(s)), max_age_s=None)})
    cases.append({"name": "foreign-version", "head": {**head, "v": 2}, "objects": objs, "expected": None})
    cs.reset_for_tests()
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()
    return {"_comment": "generated by tests/test_contract_stamp.py; do not edit", "cases": cases}


def test_the_JS_fixture_is_current(tmp_path, monkeypatch):
    import os
    fx = _fixture_cases(tmp_path, monkeypatch)
    assert fx["cases"][0]["expected"] and fx["cases"][1]["expected"] is None
    want = json.dumps(fx, separators=(",", ":"), sort_keys=True) + "\n"
    have = FIXTURE.read_text(encoding="utf-8") if FIXTURE.exists() else ""
    if have != want:
        if os.environ.get("UPDATE_CONTRACT_FIXTURE") == "1":
            FIXTURE.write_text(want, encoding="utf-8", newline="\n")
            return
        pytest.fail("edge/bars-edge-router/__fixtures__/contract_stamp.json is stale: rerun with UPDATE_CONTRACT_FIXTURE=1")



# ── review of #3202 ─────────────────────────────────────────────────────────────────────────────────────────────

def test_H1_a_tick_BETWEEN_the_note_and_the_commit_still_ends_equal_to_the_committed_meta(store, monkeypatch):
    """The writer notes inside its transaction; a publisher tick on ANOTHER connection (another thread) lands before
    the commit and reads the OLD values. The note is released only at the commit (bars_sqlite `_committed`), so the
    next tick reads the committed ones."""
    import threading
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    pub.publish_once()
    real = bs._stamp_txn
    fired = []

    def stamp_then_tick(c, keys):
        real(c, keys)
        if not fired:
            fired.append(1)
            th = threading.Thread(target=pub.publish_once)      # its own thread: its own connection (committed state)
            th.start()
            th.join()
    monkeypatch.setattr(bs, "_stamp_txn", stamp_then_tick)
    bs.put_bars("AAA", "5", _rows("5", 4, 3, 12.0))             # the tick above ran before this write committed
    assert fired
    pub.publish_once()                                          # the next tick: AAA:5 was released at the commit
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got)


def test_M1_failures_back_off_1s_to_60s_and_reset_on_success(store):
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    b.fail = True
    seen = []
    for _ in range(9):
        pub.publish_once()
        seen.append(pub.delay_s())
    assert seen[:6] == [2.0, 4.0, 8.0, 16.0, 32.0, 60.0] and seen[-1] == cs.BACKOFF_MAX_S
    b.fail = False
    pub.publish_once()
    assert pub.delay_s() == cs.FLUSH_S


def test_M1_a_full_is_ONE_bulk_read_and_the_bulk_read_IS_series_meta(store):
    for s_, tf in (("AAA", "5"), ("BBB", "5"), ("CCC", "D")):
        bs.put_bars(s_, tf, _rows(tf, 3, 2, 10.0), date_tf=(tf == "D"))
    bs.record_verified("AAA", "5", float(et(2026, 11, 3, 16)))
    calls = []
    b = Bucket()
    pub = cs.Publisher(put=b.put, meta_many=lambda keys: calls.append(keys) or bs.series_meta_many(keys),
                       delete=b.delete)
    pub.publish_once()
    assert calls == [None]                                       # the full: one call, the whole store
    many = bs.series_meta_many()
    assert many and all(many[k] == bs.series_meta(*k) for k in many)


def test_M2_a_new_full_prunes_the_window_before_the_previous_full(store, monkeypatch):
    monkeypatch.setattr(cs, "FULL_EVERY", 3)
    b = Bucket()
    pub = _publisher(b)
    for d in range(3, 13):
        bs.put_bars("AAA", "5", _rows("5", d, 2, 10.0 + d))
        pub.publish_once()
    head = b.head()
    kept = sorted(int(k.rsplit("/", 1)[1].split(".")[0]) for k in b.objs if "/s/" in k)
    assert kept[0] == pub.prev_full_seq                           # the previous full's window survives
    assert all(s_ >= pub.prev_full_seq for s_ in kept)
    assert cs.fold(head, b.get) is not None


def test_a_STALE_head_is_unknown_and_the_heartbeat_keeps_a_quiet_one_fresh(store):
    clock = {"t": 2_000.0}
    b = Bucket()
    pub = _publisher(b, now=lambda: clock["t"])
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    pub.publish_once()
    assert cs.fold(b.head(), b.get, now=clock["t"]) is not None
    assert cs.fold(b.head(), b.get, now=clock["t"] + cs.MAX_AGE_S + 1) is None    # a publisher that stopped
    pub.publish_once()                                          # the in-memory note resolves (read past its gen)
    clock["t"] += 10 + cs.HEARTBEAT_S                             # quiet: nothing changes
    pub.publish_once()
    assert cs.fold(b.head(), b.get, now=clock["t"]) is not None   # the heartbeat rewrote the head's at_ms



# ── review 2 of #3202: the commit generation (no time window) ───────────────────────────────────────────────────

def _open_txn_write(conn, sym, tf, px):
    """A write of `sym` inside an OPEN transaction on `conn` (the stamp noted inside it, the commit still to come)."""
    t0 = et(2026, 11, 20, 9, 30)
    conn.execute("INSERT OR REPLACE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                 (sym, tf, t0, px, px, px, px, 1))
    bs.bump_series_revs(conn, [(sym, tf)], history=True)


def _clocked(b, clock):
    return cs.Publisher(put=b.put, meta_many=bs.series_meta_many, delete=b.delete, now=lambda: clock["t"])


def test_GEN_a_transaction_open_for_minutes_is_caught_at_its_commit(store):
    """flush_meta / put_bars waiting on _WRITE_LOCK (up to ~310 s): every tick while the transaction is open publishes
    the COMMITTED values, and the first tick after the commit publishes the new ones. No window to outlast."""
    clock = {"t": 10_000.0}
    b = Bucket()
    pub = _clocked(b, clock)
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    pub.publish_once()
    conn = sqlite3.connect(bs._DB_PATH, timeout=5, isolation_level=None)
    conn.execute("BEGIN IMMEDIATE")
    _open_txn_write(conn, "AAA", "5", 99.0)
    for k in range(40):                                       # 40 ticks over 400 s with the transaction still open
        clock["t"] += 10
        bs.record_verified("OTHER", "5", clock["t"])            # other writers keep moving the generation meanwhile
        pub.publish_once()
        got = cs.fold(b.head(), b.get, now=clock["t"])
        assert got == _truth(got)                              # never the uncommitted values, never stuck
    conn.execute("COMMIT")
    bs._committed(conn)
    conn.close()
    clock["t"] += 1
    pub.publish_once()
    got = cs.fold(b.head(), b.get, now=clock["t"])
    assert got == _truth(got) and got["AAA:5"] == cs.entry(bs.series_meta("AAA", "5"))


def test_GEN_a_long_merge_chunk_on_its_own_connection_is_caught_at_its_commit(store):
    """data_sync._merge_ohlcv_from: chunks of up to 200 series in BEGIN IMMEDIATE / COMMIT on its own connection,
    each able to exceed 10 s. The chunk's notes are released by its COMMIT (`_bs_stamp()._committed(conn)`)."""
    clock = {"t": 20_000.0}
    b = Bucket()
    pub = _clocked(b, clock)
    for s_ in SYMS:
        bs.put_bars(s_, "5", _rows("5", 3, 2, 10.0))
    pub.publish_once()
    conn = sqlite3.connect(bs._DB_PATH, timeout=5, isolation_level=None)
    conn.execute("BEGIN IMMEDIATE")
    for s_ in SYMS:
        _open_txn_write(conn, s_, "5", 55.0)
    for _ in range(3):                                        # ticks inside the 30 s chunk, the generation moving
        clock["t"] += 10
        bs.record_verified("OTHER", "5", clock["t"])
        pub.publish_once()
        got = cs.fold(b.head(), b.get, now=clock["t"])
        assert got == _truth(got)
    conn.execute("COMMIT")
    data_sync._bs_stamp()._committed(conn)
    conn.close()
    clock["t"] += 1
    pub.publish_once()
    got = cs.fold(b.head(), b.get, now=clock["t"])
    assert got == _truth(got)


def test_GEN_a_floor_bumped_DURING_a_full_keeps_the_full_pending(store):
    """bump_store_floor lands while a full is being read: the full read at an older generation does not resolve it,
    so the next tick reads every series again."""
    b = Bucket()
    for s_ in SYMS:
        bs.put_bars(s_, "5", _rows("5", 3, 2, 10.0))
    bumped = []

    def meta_many(keys):
        out = bs.series_meta_many(keys)
        if keys is None and not bumped:
            bumped.append(1)
            bs.bump_store_floor("mid-full")                   # after the full's read: its values are now stale
        return out
    pub = cs.Publisher(put=b.put, meta_many=meta_many, delete=b.delete)
    pub.publish_once()
    assert bumped and cs._full[0] is not None                 # still pending: read below the floor's generation
    pub.publish_once()
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got)
    assert cs._full[0] is None


COMMIT_LINE = re.compile(r'^\s*(?P<c>[\w.()]+?)\.(?:commit\(\)|execute\("COMMIT"\))\s*(#.*)?$')
ROLLBACK_LINE = re.compile(r'^\s*(?P<c>[\w.()]+?)\.(?:rollback\(\)|execute\("ROLLBACK"\))\s*(#.*)?$')
#: the modules that write series_meta / store_meta (the bars.db contract): every commit and rollback is paired
#: 2026-12-17: + the five repair / correction writers that bump series_meta through `bars_sqlite.bump_series_revs` in
#: their own transaction on the store connection. Each was born pairing every commit with `_committed(c)` and every
#: rollback with `_rolled_back(c)`, but none was added here, so this census read them as meta-touching commits OUTSIDE
#: a store writer and sat red on master with no gated lane running it: bars_split_repair (#3411), junction_repair
#: (#3422), bars_fetch's W/M completed-period writer (#3425), bars_vendor_check (#4556), bars_regrain (#5214).
#: Listing them holds EVERY commit and rollback in those modules to the pairing rule, which is stricter than before.
#: 2026-12-19: + bars_d_basis_repair (the reviewed daily basis repair), same shape as bars_regrain.
#: 2026-12-19: + wm_basis_repair (#5486), the W/M basis repair and repair-held re-grain, same shape as bars_regrain.
#: 2026-12-20: + bars_daily_settle, the daily rows of the last sessions settled to the vendor's grouped bar (phantom's shape).
#: 2026-12-27: + pack_reconcile_repairs, the worker's writes of bars-api's store repairs (intraday_precision_heal's shape).
#: 2027-01-01: + bars_d_basis_served: its way back for ONE ticker (`_take_back`) is bars_d_basis_repair.undo's shape.
STORE_WRITERS = ("bars_sqlite", "data_sync", "bars_reconciliation", "intraday_grid",
                 "bars_split_repair", "junction_repair", "bars_fetch", "bars_vendor_check", "bars_regrain",
                 "intraday_precision_heal", "bars_junk_remove", "bars_d_basis_repair", "wm_basis_repair",
                 "bars_daily_phantom", "bars_daily_settle", "pack_reconcile_repairs", "bars_d_basis_served")
#: (module, function) -> why its commit owes the stamp nothing
COMMIT_EXEMPT = {("data_sync", "_export_delta_db"): "writes an export FILE, never the live store",
                 ("data_sync", "_wait_for_own_today"): "takes rows out of a DOWNLOADED copy; the live store is attached read-only"}
#: commits on the bars.db connection that write NEITHER series_meta NOR store_meta (review 3 of #3202, note 3):
#: asserted below to stay that way, so they need no `_committed`
META_FREE = {("bars_live_store", "save_checkpoint"), ("bars_live_store", "_save_settle_marker"),
             ("halfday_gap", "mark_done"), ("spike_repair", "mark_done"), ("history_complete", "record")}
META_TOUCH = re.compile(r"series_meta|store_meta|bump_series_revs|bump_store_floor|_stamp_txn")


def _paired(lines, i, pat, call):
    """The next code line after line i is `<call>(<the same connection>)` (any prefix: `_bs_stamp().`, `_bs_gen.`)."""
    m = pat.match(lines[i])
    for nxt in lines[i + 1:i + 4]:
        if nxt.strip().startswith("from ") or not nxt.strip():
            continue
        return re.search(re.escape(call) + r"\(\s*" + re.escape(m.group("c")) + r"\s*\)", nxt) is not None
    return False


def _commit_census(src: str, modname: str):
    """-> (unpaired commits / rollbacks in a store writer, meta-touching commits outside one)."""
    unpaired, touching = [], []
    if "commit" not in src and "COMMIT" not in src:
        return unpaired, touching
    tree = ast.parse(src)
    all_lines = src.split("\n")
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or (modname, node.name) in COMMIT_EXEMPT:
            continue
        lines = all_lines[node.lineno - 1:node.end_lineno]
        body = "\n".join(lines)
        commits = [k for k, l in enumerate(lines) if COMMIT_LINE.match(l)]
        if not commits:
            continue
        if modname not in STORE_WRITERS:
            if META_TOUCH.search(body):
                touching.append(f"{modname}.{node.name}")
            continue
        for k in commits:
            if not _paired(lines, k, COMMIT_LINE, "_committed"):
                unpaired.append(f"{modname}.{node.name}: {lines[k].strip()}")
        for k, l in enumerate(lines):
            if ROLLBACK_LINE.match(l) and not _paired(lines, k, ROLLBACK_LINE, "_rolled_back"):
                unpaired.append(f"{modname}.{node.name}: {l.strip()}")
    return unpaired, touching


def test_GEN_every_commit_and_rollback_of_the_store_names_its_connection():
    """Every module under api/services: in a store writer each COMMIT is followed by `_committed(<that connection>)`
    and each ROLLBACK by `_rolled_back(<that connection>)`; anywhere else a function that commits must not touch
    series_meta / store_meta (or it becomes a store writer and is held to the first rule)."""
    import pathlib
    root = pathlib.Path(bs.__file__).parent
    unpaired, touching, seen = [], [], set()
    for f in sorted(root.glob("*.py")):
        src = f.read_text(encoding="utf-8")
        u, t = _commit_census(src, f.stem)
        unpaired += u
        touching += t
        if f.stem not in {m for m, _ in META_FREE}:
            continue
        for node in ast.walk(ast.parse(src)):
            if isinstance(node, ast.FunctionDef) and (f.stem, node.name) in META_FREE:
                seg = "\n".join(src.split("\n")[node.lineno - 1:node.end_lineno])
                assert any(COMMIT_LINE.match(l) for l in seg.split("\n")), f"{f.stem}.{node.name} no longer commits"
                assert not META_TOUCH.search(seg), f"{f.stem}.{node.name} now touches the contract: pair it"
                seen.add((f.stem, node.name))
    assert seen == META_FREE, f"named meta-free committers not found: {META_FREE - seen}"
    assert not unpaired, f"commits / rollbacks without their contract-stamp call: {unpaired}"
    assert not touching, f"commits that touch series_meta/store_meta outside a store writer: {touching}"


def test_GEN_the_data_sync_meta_writes_are_stamped():
    merge = inspect.getsource(data_sync._merge_ohlcv_from)
    assert "_stamp_txn_all(conn)" in merge and "_SHIP_ADOPT_SQL" in merge
    # the shipped history_rev adoption inside a chunk (`_SHIPPED_HISTORY_SQL`, #3232): stamped before it runs
    pair = inspect.getsource(data_sync._merge_pair)
    i = pair.index("conn.execute(_SHIPPED_HISTORY_SQL")
    assert "_stamp_txn(conn, [(ticker, tf)])" in pair[:i], "the shipped history_rev adoption must be stamped"
    assert "history_rev = max(history_rev, ?)" in data_sync._SHIPPED_HISTORY_SQL


def test_GEN_the_commit_census_can_FAIL():
    bad = ("def w(c, d):\n    c.execute('UPDATE series_meta SET rev=1')\n    c.commit()\n    _committed(d)\n"
           "    c.rollback()\n")
    unpaired, _ = _commit_census(bad, "bars_sqlite")
    assert len(unpaired) == 2                            # the wrong connection, and the bare rollback
    good = "def w(c):\n    c.commit()\n    _committed(c)\n    c.rollback()\n    _rolled_back(c)\n"
    assert _commit_census(good, "bars_sqlite") == ([], [])
    _, touching = _commit_census("def w(c):\n    c.execute('UPDATE store_meta SET v=1')\n    c.commit()\n", "other")
    assert touching == ["other.w"]


def test_GEN_an_interleaved_commit_on_ANOTHER_connection_releases_nothing_it_does_not_hold(store, tmp_path):
    """A's transaction is open on the store; B (another connection, same thread) commits meanwhile. B's commit must
    not release A's keys: a thread-keyed hold would release AAA at B's commit, the next tick would read the
    UNCOMMITTED-to-it old value and resolve, and A's own commit would then release nothing (a stale stamp)."""
    b = Bucket()
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    pub = _publisher(b)
    pub.publish_once()
    ca = sqlite3.connect(bs._DB_PATH, timeout=5, isolation_level=None)
    ca.execute("BEGIN IMMEDIATE")
    _open_txn_write(ca, "AAA", "5", 61.0)
    assert ("AAA", "5") in bs._held[id(ca)]
    cb = sqlite3.connect(str(tmp_path / "other.db"), timeout=5)
    cb.execute("CREATE TABLE t (x)")
    cb.commit()
    bs._committed(cb)                                     # B's commit, interleaved inside A's transaction
    assert ("AAA", "5") in bs._held[id(ca)]
    pub.publish_once()
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got)
    ca.execute("COMMIT")
    bs._committed(ca)
    assert id(ca) not in bs._held
    pub.publish_once()
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got) and got["AAA:5"] == cs.entry(bs.series_meta("AAA", "5"))
    ca.close()
    cb.close()


def test_GEN_a_rollback_drops_what_its_transaction_held(store):
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    c = sqlite3.connect(bs._DB_PATH, timeout=5, isolation_level=None)
    c.execute("BEGIN IMMEDIATE")
    _open_txn_write(c, "AAA", "5", 70.0)
    assert ("AAA", "5") in bs._held[id(c)]
    c.execute("ROLLBACK")
    bs._rolled_back(c)
    assert id(c) not in bs._held
    c.close()


def test_GEN_OFF_is_free_no_lock_no_hold_no_generation(monkeypatch):
    """CONTRACT_STAMP_ENABLED unset: every hook returns before touching the lock, the hold or the counter."""
    monkeypatch.delenv("CONTRACT_STAMP_ENABLED", raising=False)

    took = []

    class NoLock:                                         # records, so a swallowing `except` cannot hide it
        def __enter__(self):
            took.append(1)

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(bs, "_gen_lock", NoLock())
    g0, held0 = bs.commit_generation(), dict(bs._held)
    c = object()
    bs._stamp_txn(c, [("AAA", "5")])
    bs._stamp_txn_all(c)
    bs._committed(c)
    bs._rolled_back(c)
    bs._bump_gen()
    bs._stamp([("AAA", "5")])
    bs._stamp_all()
    assert not took, "OFF took the generation lock"
    assert bs.commit_generation() == g0 and bs._held == held0


def test_GEN_a_commit_landing_DURING_a_delta_read_keeps_the_key_pending(store):
    """The race the generation closes: the publisher reads the generation, reads the store, and a writer commits (and
    releases its note) before the publisher resolves. Its note was taken at the generation the publisher read, so it
    is NOT resolved (strictly greater only) and the next tick publishes the committed value."""
    b = Bucket()
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    conn = sqlite3.connect(bs._DB_PATH, timeout=5, isolation_level=None)
    fired = []

    def meta_many(keys):
        out = bs.series_meta_many(keys)
        if keys is not None and fired == [0]:
            fired[0] = 1
            conn.execute("COMMIT")                        # lands after the read, before the resolve
            bs._committed(conn)
        return out
    pub = cs.Publisher(put=b.put, meta_many=meta_many, delete=b.delete)
    pub.publish_once()                                    # the first full
    bs.record_verified("AAA", "5", 1.0)                   # AAA:5 pending: the next tick is a delta that reads it
    conn.execute("BEGIN IMMEDIATE")
    _open_txn_write(conn, "AAA", "5", 77.0)
    fired.append(0)                                       # arm: the next delta read commits mid-tick
    pub.publish_once()
    assert fired == [1] and ("AAA", "5") in cs._dirty     # read below the commit's generation: still pending
    pub.publish_once()
    conn.close()
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got) and got["AAA:5"] == cs.entry(bs.series_meta("AAA", "5"))


def test_GEN_a_floor_bumped_during_a_PENDING_full_keeps_it_pending(store):
    """A full that is pending (a floor) is being read when ANOTHER floor lands: noted at the generation the read
    started at, so the full stays pending and the next tick reads every series again."""
    b = Bucket()
    for s_ in SYMS:
        bs.put_bars(s_, "5", _rows("5", 3, 2, 10.0))
    armed = []

    def meta_many(keys):
        out = bs.series_meta_many(keys)
        if keys is None and armed == [1]:
            armed[0] = 2
            bs.bump_store_floor("second floor, mid-full")
        return out
    pub = cs.Publisher(put=b.put, meta_many=meta_many, delete=b.delete)
    pub.publish_once()                                    # the first full (nothing pending after it)
    assert cs._full[0] is None
    bs.bump_store_floor("first floor")                    # a pending full
    armed.append(1)
    pub.publish_once()
    assert armed == [2] and cs._full[0] is not None
    pub.publish_once()
    got = cs.fold(b.head(), b.get)
    assert got == _truth(got) and cs._full[0] is None


def test_GEN_a_note_AT_the_read_generation_is_not_resolved_by_that_read(store):
    """A note taken at generation G may belong to a change made between a writer's note and its bump (an in-memory
    stamp, then `_bump_gen`), so a read that started at G does not resolve it: strictly greater only. And the
    generation is read BEFORE the store read: a commit that lands during the read moves it, but not for this read."""
    b = Bucket()
    gen = {"g": 5}

    def meta_many(keys):
        out = bs.series_meta_many(keys)
        gen["g"] += 1                                     # a commit lands while the store is being read
        return out
    pub = cs.Publisher(put=b.put, meta_many=meta_many, delete=b.delete, gen=lambda: gen["g"])
    bs.put_bars("AAA", "5", _rows("5", 3, 2, 10.0))
    cs.reset_for_tests()
    cs.note_all(gen["g"])
    pub.publish_once()                                    # a full read at 5, the full noted at 5: still pending
    assert cs._full[0] == 5
    pub.publish_once()                                    # read at 6 > 5: resolved
    assert cs._full[0] is None
    cs.note([("AAA", "5")], gen["g"])
    pub.publish_once()                                    # a delta read at 7, the key noted at 7: still pending
    assert cs._dirty.get(("AAA", "5")) == 7
    pub.publish_once()
    assert ("AAA", "5") not in cs._dirty


def test_the_stamp_fields_only_ever_append_and_carry_the_pair():
    """Positional entries: a reader that knows the first five still reads them; the pair rides at the end (#3232)."""
    assert cs.FIELDS[:5] == ("rev", "history_rev", "verified_through", "sealed_through", "adj_basis")
    assert cs.FIELDS[5:] == ("history_changed_from", "history_changed_since")
    js = (pathlib.Path(__file__).resolve().parents[1] / "edge" / "bars-edge-router" / "contract.js").read_text(
        encoding="utf-8")
    m = re.search(r"CONTRACT_FIELDS = \[([^\]]*)\]", js, re.S)
    assert m and re.findall(r'"([^"]+)"', m.group(1)) == list(cs.FIELDS)


def test_a_history_change_reaches_the_stamp_with_its_pair(store):
    b = Bucket()
    pub = _publisher(b)
    bs.put_bars("AAA", "5", _rows("5", 3, 20, 10.0))
    bs.put_bars("AAA", "5", _rows("5", 5, 20, 10.0))         # two days on: day 3 is held history
    pub.publish_once()
    old = bs.get_bars("AAA", "5", 10 ** 6)[4]
    bs.put_bars("AAA", "5", [{"t": old[0], "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 7}])
    pub.publish_once()
    got = cs.fold(b.head(), b.get)
    m = bs.series_meta("AAA", "5")
    assert m["history_changed_from"] == old[0]
    assert got["AAA:5"] == cs.entry(m) and got["AAA:5"][5:] == [old[0], m["history_changed_since"]]
