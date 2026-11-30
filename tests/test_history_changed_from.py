"""`history_changed_from` (2026-11-29): which held rows a history_rev rise left alone.

When a series' history_rev rises, a client used to have no way to know which rows moved, so it dropped every deep row
it held beyond the server's depth. Now every write that moves history_rev records the OLDEST bucket key it changed
(`history_changed_from`) and the history_rev the store served just before it (`history_changed_since`). The claim
(bars_sqlite `_HCF_SET`): every row keyed strictly before `history_changed_from` is byte-identical to what the store
served at ANY history_rev in [history_changed_since, history_rev). Missing / unknown (None) = everything may have
changed, never "nothing changed".

Rails:
  P  (property) random writes of every production kind: for every earlier served copy whose history_rev lies in
     [since, now), the rows older than history_changed_from are identical (and the pair is not vacuously None).
  C1 every `bump_series_revs` call names `changed_from` (with `history=`) / `deleted_from` (with `deleted=`).
  C2 every SQL statement that writes history_rev writes history_changed_from, or is a named rev-only raise.
  F  a wholesale floor (an install) makes it unknown; a rev-only adoption keeps it.
  K  the bars contract serves it in contract units (+ the epoch), a derived tf floors it to its bucket.
"""
from __future__ import annotations

import ast
import pathlib
import random
import re
import sqlite3

import pytest

from api.services import bar_contract
from api.services import bars_sqlite as bs
from api.services import data_sync
from tests.test_history_rev_corrections import W, _days, _grid, _snap, _write_ops, bar, store  # noqa: F401

API = pathlib.Path(bs.__file__).resolve().parents[1]


def _meta(t="AAA", tf="5"):
    return bs.series_meta(t, tf)


def _rows(t="AAA", tf="5"):
    return [tuple(r) for r in bs.get_bars(t, tf, 10 ** 6)]


def _served(t="AAA", tf="5"):
    """The CLIENT's view: the rows as the serve path formats them (bars_fetch._fmt_sqlite_bars, with the ticker, so
    every serve-time transform runs), as (t, o, h, l, c, v) tuples."""
    from api.services import bars_fetch
    return [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"])
            for b in bars_fetch._fmt_sqlite_bars(bs.get_bars(t, tf, 10 ** 6), tf, t)]


def _delete_some(rng, tf, ticker="AAA"):
    """A purge / heal: some stored rows deleted, `deleted_from` = the oldest (every delete writer's shape)."""
    stored = [r[0] for r in bs.get_bars(ticker, tf, 10 ** 6)]
    if len(stored) < 4:
        return
    gone = sorted(rng.sample(stored[1:], rng.randint(1, 3)))
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts=?", [(ticker, tf, k) for k in gone])
        bs.bump_series_revs(c, [(ticker, tf)], deleted=True, deleted_from=min(gone))
        c.commit()


def _merge_correction(rng, tf, tmp_path, step, ticker="AAA"):
    """The R2 merge correcting stored rows (a snapshot whose rows carry more volume)."""
    rows = bs.get_bars(ticker, tf, 10 ** 6)
    if len(rows) < 6:
        return
    pick = {r[0] for r in rng.sample(rows[:-1], rng.randint(1, 3))}
    snap = str(tmp_path / f"m{step}.db")
    _snap(snap, [(ticker, tf, r[0], r[1], r[2], r[3], r[4], r[5] + (7 if r[0] in pick else 0)) for r in rows])
    data_sync._merge_ohlcv_from(snap, local_db=bs._DB_PATH)
    bs.bump_db_epoch()


def _op(rng, tf, keys, tmp_path, step):
    x = rng.random()
    if x < 0.08:
        _delete_some(rng, tf)
        return "delete"
    if x < 0.12 and tf in ("5", "60"):
        _merge_correction(rng, tf, tmp_path, step)
        return "merge"
    if x < 0.14:
        rows = bs.get_bars("AAA", tf, 10 ** 6)
        if rows:
            bs.replace_ticker_tf_rows("AAA", tf, [bar(r[0], r[4] + 1) for r in rows])
        return "replace"
    if x < 0.16:
        bs.bump_store_floor("test install")
        return "floor"
    return _write_ops(rng, tf, keys)


def _boundary(tf, tail):
    """The first key a copy whose newest row is `tail` re-reads by its `since` poll (H1's Client._since + 1)."""
    return tail - W + 1 if tf not in ("D", "W", "M") else tail


_DAYS = {"5": 4, "60": 4, "D": 25, "W": 150, "M": 420}


@pytest.mark.parametrize("tf", ["5", "60", "D", "W", "M"])
@pytest.mark.parametrize("seed", range(8))
def test_P_rows_older_than_history_changed_from_are_byte_identical(store, tmp_path, monkeypatch, tf, seed):
    from datetime import date
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda *a, **k: False)
    rng = random.Random(seed * 7919 + len(tf))
    keys = _grid(tf, _days(_DAYS[tf], **({"start": date(2025, 9, 1)} if tf in ("W", "M") else {})))
    start = len(keys) // 3
    bs.put_bars("AAA", tf, [bar(k, 20.0) for k in keys[start:start + len(keys) // 3] if rng.random() > 0.15])
    served = [(_meta("AAA", tf)["history_rev"], _served("AAA", tf))]   # every copy a client could hold
    claims = 0
    for step in range(50):
        op = _op(rng, tf, keys, tmp_path, step)
        m, now = _meta("AAA", tf), _served("AAA", tf)
        pair = bar_contract.changed_from_fields(tf, bar_contract.grid_for(tf), m, 0)   # what the contract serves
        h, hcf, since = m["history_rev"], pair["history_changed_from"], pair["history_changed_since"]
        if tf in bar_contract.PAIR_UNSAFE_TFS:
            assert hcf is None and since is None, (seed, step, op)       # H1: never served for D/W/M
        if hcf is not None:
            assert since is not None and since < h, (seed, step, op, m)
            for h0, rows0 in served:
                if since <= h0 < h and rows0:
                    # THE CLIENT RULE (bar_contract.changed_from_fields): a copy keeps the rows keyed before
                    # min(history_changed_from, its own delta boundary): rows it holds INSIDE its mutable window are
                    # never trusted (its `since` poll re-reads them), and the HELD span starts at its oldest row (a
                    # prepend below it is not held, history_rev H3).
                    lo, top = rows0[0][0], min(hcf, _boundary(tf, rows0[-1][0]))
                    claims += 1
                    assert [r for r in rows0 if r[0] < top] == [r for r in now if lo <= r[0] < top], \
                        (seed, step, op, hcf, since, h0, h)
        served.append((h, now))
    if tf not in bar_contract.PAIR_UNSAFE_TFS:
        assert claims > 0, "the pair never applied: a store that always answers None passes vacuously"


def test_a_deep_correction_names_its_bucket_and_the_rev_before_it(store):
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    h0 = _meta()["history_rev"]
    bs.put_bars("AAA", "5", [bar(keys[9], 5.0), bar(keys[4], 6.0)])   # two old rows: the OLDER one names it
    m = _meta()
    assert m["history_rev"] > h0 and m["history_changed_from"] == keys[4] and m["history_changed_since"] == h0


def test_deletes_name_the_oldest_deleted_key_and_whole_rewrites_are_unknown(store):
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    _delete_some(random.Random(3), "5")
    assert _meta()["history_changed_from"] is not None
    bs.replace_ticker_tf_rows("AAA", "5", [bar(k, 3.0) for k in keys])
    assert _meta()["history_changed_from"] is None                    # unknown: everything may have changed
    bs.put_bars("AAA", "5", [bar(keys[2], 4.0)])
    assert _meta()["history_changed_from"] == keys[2]
    bs.delete_bars("AAA", "5")
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    assert _meta()["history_changed_from"] is None


def test_F_a_store_floor_makes_it_unknown_until_the_next_write(store):
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    bs.put_bars("AAA", "5", [bar(keys[3], 5.0)])
    assert _meta()["history_changed_from"] == keys[3]
    bs.bump_store_floor("an install")
    m = _meta()
    assert m["history_changed_from"] is None and m["history_changed_since"] is None
    bs.put_bars("AAA", "5", [bar(keys[6], 7.0)])
    m2 = _meta()
    assert m2["history_changed_from"] == keys[6] and m2["history_changed_since"] == m["history_rev"]


def test_F_a_rev_only_adoption_says_NOTHING_changed(store, tmp_path, monkeypatch):
    """The double rise (lead, 2026-11-29: 15m history_rev rising with nothing visible changed): a snapshot merge
    corrects rows under this pod's clock, then the next delta ships the worker's HIGHER number for the same rows and
    D1 adopts it. That adoption writes no row: the pair says so (one past the newest key, since the pod's previous
    number), so a client polling this pod keeps its copy."""
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda *a, **k: False)
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    rows = bs.get_bars("AAA", "5", 10 ** 6)
    snap = str(tmp_path / "snapshot.db")                     # no ship_meta: the pod's own clock
    _snap(snap, [("AAA", "5", r[0], r[1], r[2], r[3], r[4], r[5] + (5 if r[0] == keys[4] else 0)) for r in rows])
    data_sync._merge_ohlcv_from(snap, local_db=bs._DB_PATH)
    bs.bump_db_epoch()
    m0, held = _meta(), _rows()
    assert m0["history_changed_from"] == keys[4]
    delta = str(tmp_path / "delta.db")                       # the same rows, the worker's higher number
    _snap(delta, [("AAA", "5", *r) for r in held])
    c = sqlite3.connect(delta)
    c.execute(data_sync.SHIP_META_DDL)
    c.execute(f"INSERT INTO {data_sync.SHIP_META_TABLE} VALUES ('AAA', '5', ?)", (m0["history_rev"] + 10 ** 6,))
    c.commit()
    c.close()
    data_sync._merge_ohlcv_from(delta, local_db=bs._DB_PATH)
    bs.bump_db_epoch()
    m1 = _meta()
    assert _rows() == held                                    # byte-identical: nothing changed
    assert m1["history_rev"] == m0["history_rev"] + 10 ** 6    # D1 still aligns the number across pods
    assert m1["history_changed_since"] == m0["history_rev"]
    assert m1["history_changed_from"] == held[-1][0] + 1      # every held row unchanged


def test_F_a_merge_under_the_workers_number_names_its_bucket(store, tmp_path, monkeypatch):
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda *a, **k: False)
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    h0 = _meta()["history_rev"]
    rows = bs.get_bars("AAA", "5", 10 ** 6)
    snap = str(tmp_path / "ship2.db")
    _snap(snap, [("AAA", "5", r[0], r[1], r[2], r[3], r[4], r[5] + (9 if r[0] == keys[7] else 0)) for r in rows])
    c = sqlite3.connect(snap)
    c.execute(data_sync.SHIP_META_DDL)
    c.execute(f"INSERT INTO {data_sync.SHIP_META_TABLE} VALUES ('AAA', '5', ?)", (h0 + 5 * 10 ** 6,))
    c.commit()
    c.close()
    data_sync._merge_ohlcv_from(snap, local_db=bs._DB_PATH)
    bs.bump_db_epoch()
    m = _meta()
    assert m["history_rev"] >= h0 + 5 * 10 ** 6
    assert m["history_changed_from"] == keys[7] and m["history_changed_since"] == h0


def test_an_old_store_without_the_columns_reads_unknown(store):
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    c = sqlite3.connect(bs._DB_PATH)
    cols = ("ticker, tf, rev, history_rev, verified_through, sealed_through, sealed_checked_at, unsealed_from, "
            "covered_at, proof_floor, adj_basis")
    c.execute("CREATE TABLE sm2 (ticker TEXT NOT NULL, tf TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, "
              "history_rev INTEGER NOT NULL DEFAULT 0, verified_through REAL, sealed_through REAL, "
              "sealed_checked_at REAL, unsealed_from INTEGER, covered_at REAL, proof_floor REAL, adj_basis TEXT, "
              "PRIMARY KEY (ticker, tf)) WITHOUT ROWID")
    c.execute(f"INSERT INTO sm2 ({cols}) SELECT {cols} FROM series_meta")
    c.execute("DROP TABLE series_meta")
    c.execute("ALTER TABLE sm2 RENAME TO series_meta")
    c.commit()
    c.close()
    bs.bump_db_epoch()
    m = _meta()
    assert m["history_rev"] > 0 and m["history_changed_from"] is None
    bs.put_bars("AAA", "5", [bar(keys[2], 3.0)])                      # the write path self-heals the columns
    assert _meta()["history_changed_from"] == keys[2]


# ── C1 / C2: the census ──────────────────────────────────────────────────────────────────────────────────────────

def _calls(name: str):
    for f in sorted(API.rglob("*.py")):
        src = f.read_text(encoding="utf-8")
        if name not in src:
            continue
        for node in ast.walk(ast.parse(src)):
            if isinstance(node, ast.Call):
                fn = node.func
                n = fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, "id", None)
                if n == name:
                    yield f, node


def _census_bumps(calls) -> list:
    bad = []
    for f, node in calls:
        kw = {k.arg: k.value for k in node.keywords}
        hist = kw.get("history")
        if hist is not None and not (isinstance(hist, ast.Tuple) and not hist.elts) and "changed_from" not in kw:
            bad.append(f"{f.name}:{node.lineno} history= without changed_from=")
        dele = kw.get("deleted")
        if dele is not None and not (isinstance(dele, ast.Constant) and dele.value is False) \
                and "deleted_from" not in kw:
            bad.append(f"{f.name}:{node.lineno} deleted= without deleted_from=")
    return bad


def test_C1_every_history_or_delete_bump_names_what_it_changed():
    calls = list(_calls("bump_series_revs"))
    assert len(calls) >= 14, len(calls)                              # every writer found (2026-11-29: 15)
    assert not _census_bumps(calls), _census_bumps(calls)


def test_C1_the_bump_census_can_FAIL():
    tree = ast.parse("bump_series_revs(c, k, history=True)\nbump_series_revs(c, k, deleted=True)\n"
                     "bump_series_revs(c, k, history=(), deleted=False)\n")
    calls = [(pathlib.Path("x.py"), n) for n in ast.walk(tree) if isinstance(n, ast.Call)]
    assert len(_census_bumps(calls)) == 2


#: SQL that raises history_rev WITHOUT writing the pair, each with its reason
REV_ONLY = {
    ("data_sync", "_SHIP_INSERT_SQL"): "a new meta row: the pair is NULL (unknown)",
    ("bars_sqlite", "_HIST_SET"): "a fragment: every statement that uses it also uses _HCF_SET",
}
WRITES_HREV = re.compile(r"(UPDATE\s+\S*series_meta\s+SET\b.*\bhistory_rev\s*=)|"
                         r"(INSERT\s+INTO\s+\S*series_meta\s*\([^)]*\bhistory_rev\b)|(^history_rev\s*=)",
                         re.I | re.S)


def _sql_text(node) -> str:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(v.value if isinstance(v, ast.Constant) else "{%s}" % ast.unparse(v.value) for v in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _sql_text(node.left) + _sql_text(node.right)
    return ""


def _census_sql(src: str, mod: str) -> list:
    bad = []
    tree = ast.parse(src)
    named = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            txt = _sql_text(node.value)
            named.update(id(n) for n in ast.walk(node.value))
            name = node.targets[0].id
            if txt and WRITES_HREV.search(txt) or "{_HIST_SET}" in txt:
                if (mod, name) in REV_ONLY:
                    continue
                if "history_changed_from" not in txt and "{_HCF_SET}" not in txt:
                    bad.append(f"{mod}.{name}")
    for node in ast.walk(tree):                                      # literal SQL passed straight to execute()
        if isinstance(node, ast.JoinedStr):
            named.update(id(n) for n in ast.walk(node) if n is not node)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Constant, ast.JoinedStr)) and id(node) not in named:
            txt = _sql_text(node)
            if txt and WRITES_HREV.search(txt) and "history_changed_from" not in txt:
                bad.append(f"{mod}:{getattr(node, 'lineno', '?')}")
    return bad


def test_C2_every_sql_that_writes_history_rev_writes_the_pair():
    bad = []
    for f in sorted(API.rglob("*.py")):
        src = f.read_text(encoding="utf-8")
        if "history_rev" in src and "series_meta" in src:
            bad += _census_sql(src, f.stem)
    assert not bad, f"history_rev written without history_changed_from: {bad}"
    for mod, name in REV_ONLY:                                       # the exemptions still exist
        src = (API / "services" / f"{mod}.py").read_text(encoding="utf-8")
        assert re.search(rf"^{name} = ", src, re.M), (mod, name)


def test_C2_the_sql_census_can_FAIL():
    src = ('A = "UPDATE main.series_meta SET history_rev = max(history_rev, ?) WHERE ticker=?"\n'
           'B = ("INSERT INTO series_meta(ticker, tf, rev, history_rev) VALUES (?, ?, ?, ?)")\n'
           'C = f"x {_HIST_SET} y"\n'
           'D = "UPDATE series_meta SET history_rev = 1, history_changed_from = NULL"\n')
    assert _census_sql(src, "m") == ["m.A", "m.B", "m.C"]


# ── K: the bars contract ─────────────────────────────────────────────────────────────────────────────────────────

def test_K_contract_units_add_the_epoch_and_unknown_stays_unknown():
    k = 1795300200                                       # a 5m bucket start
    meta = {"history_changed_from": k, "history_changed_since": 1795231900000}
    out = bar_contract.changed_from_fields("5", bar_contract.grid_for("5"), meta, 2_000_000)
    assert out == {"history_changed_from": k, "history_changed_since": 1795231900000 + 2_000_000,
                   "history_epoch": 2_000_000, "history_change_kind": None}
    for missing in ({}, {"history_changed_from": k}, {"history_changed_since": 1}):
        o = bar_contract.changed_from_fields("5", bar_contract.grid_for("5"), missing, 5)
        assert o["history_changed_from"] is None and o["history_changed_since"] is None


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_K_H1_DWM_never_serve_the_pair(tf):
    """sanitize_daily_bars rewrites served D/W/M rows from an in-process cache no rev tracks (review of #3232 H1)."""
    o = bar_contract.changed_from_fields(tf, bar_contract.grid_for(tf),
                                         {"history_changed_from": 20261020, "history_changed_since": 1}, 0)
    assert o["history_changed_from"] is None and o["history_changed_since"] is None


def test_K_an_off_grid_key_floors_to_its_served_bucket():
    """The serve guard folds an off-grid stored row into its bucket: a change there reaches the bucket's start."""
    k = 1795300200 + 95                                  # 95 s into a 5m bucket
    o = bar_contract.changed_from_fields("5", bar_contract.grid_for("5"),
                                         {"history_changed_from": k, "history_changed_since": 1}, 0)
    assert o["history_changed_from"] == 1795300200


def test_K_a_derived_tf_floors_it_to_the_bucket_that_contains_it():
    grid = bar_contract.grid_for("60", "eth")
    k = 1795300000
    b = bar_contract.bucket_bounds("60", k, grid)
    out = bar_contract.changed_from_fields("60", grid, {"history_changed_from": k, "history_changed_since": 1}, 0,
                                           derived=True)
    assert b is not None and out["history_changed_from"] == b[0] <= k


def test_K_compute_serves_the_store_pair(store):
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    bs.put_bars("AAA", "5", [bar(keys[3], 5.0)])
    m = _meta()
    rows = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in bs.get_bars("AAA", "5", 999)]
    out = bar_contract.compute("AAA", "5", None, rows, store_backed=True, meta=m)
    assert out["history_changed_from"] == keys[3]
    assert out["history_changed_since"] == m["history_changed_since"] + out["history_epoch"]
    assert out["history_rev"] == m["history_rev"] + out["history_epoch"]


def test_one_unknown_part_makes_the_whole_unknown(store):
    """A delete from a known key AND a history write of unknown extent: unknown, never the known part alone."""
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    c = bs._conn()
    with bs._WRITE_LOCK:
        bs.bump_series_revs(c, [("AAA", "5")], deleted=True, deleted_from=keys[5], history=True, changed_from=None)
        c.commit()
    assert _meta()["history_changed_from"] is None
    with bs._WRITE_LOCK:
        bs.bump_series_revs(c, [("AAA", "5")], deleted=True, deleted_from=keys[5], history=True,
                            changed_from=keys[2])
        c.commit()
    assert _meta()["history_changed_from"] == keys[2]


def test_the_two_judgements_of_one_write_combine_to_the_OLDER_key():
    """put_bars judges its rows and its snapped rows separately; the series' key is the older of the two."""
    k = ("AAA", "5")
    assert bs._min_merge({k: 300}, {k: 100, ("BBB", "5"): 7}) == {k: 100, ("BBB", "5"): 7}
    assert bs._min_merge({k: 100}, {k: 300}) == {k: 100}


# ── I: a write that changes no value moves no history_rev (lead, 2026-11-29) ──────────────────────────────────────

@pytest.mark.parametrize("tf", ["5", "15", "60", "D"])
def test_I_a_byte_identical_rewrite_by_every_writer_moves_nothing(store, tmp_path, monkeypatch, tf):
    from api.services import intraday_grid
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda *a, **k: False)
    keys = _grid({"15": "5"}.get(tf, tf), _days(6))
    keys = keys[::3] if tf == "15" else keys
    bs.put_bars("AAA", tf, [bar(k, 10.123456789, 1000) for k in keys])
    rows = _rows("AAA", tf)
    m0 = _meta("AAA", tf)
    as_bars = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in rows]
    snap = str(tmp_path / "same.db")
    _snap(snap, [("AAA", tf, *r) for r in rows])
    writers = {
        "put_bars": lambda: bs.put_bars("AAA", tf, as_bars),
        "put_bars same input": lambda: bs.put_bars("AAA", tf, [bar(k, 10.123456789, 1000) for k in keys]),
        "put_bars ignore": lambda: bs.put_bars("AAA", tf, as_bars, on_conflict="ignore"),
        "put_bars_many": lambda: bs.put_bars_many(tf, {"AAA": as_bars}),
        "replace_ticker_tf_rows": lambda: bs.replace_ticker_tf_rows("AAA", tf, as_bars),
        "merge (R2 snapshot)": lambda: (data_sync._merge_ohlcv_from(snap, local_db=bs._DB_PATH), bs.bump_db_epoch()),
    }
    if tf != "D":
        writers["intraday_grid.repair_pair"] = lambda: intraday_grid.repair_pair("AAA", tf)
        writers["purge_off_session_intraday"] = lambda: bs.purge_off_session_intraday("AAA", apply=True)
    else:
        writers["purge_off_calendar_daily"] = lambda: bs.purge_off_calendar_daily("AAA")
    for name, w in writers.items():
        w()
        m = _meta("AAA", tf)
        assert _rows("AAA", tf) == rows, name
        assert m["history_rev"] == m0["history_rev"], f"{name} moved history_rev with no value changed"
        assert (m["history_changed_from"], m["history_changed_since"]) == \
            (m0["history_changed_from"], m0["history_changed_since"]), name



# ── H1 census: every serve-time transform of `_fmt_sqlite_bars` is classified ────────────────────────────────────
#: name called in bars_fetch._fmt_sqlite_bars -> why the pair may still be served for the tfs it touches.
#: "pure": a function of the stored rows and the bundled code/calendar only (a change needs a deploy, and moves
#: nothing a client keeps without also being a stored change). "dwm": D/W/M only (bar_contract.PAIR_UNSAFE_TFS).
#: "read-only": never changes the rows. A NEW call must be added here; one that reads a cache or other state no rev
#: tracks must put its tfs in bar_contract.PAIR_UNSAFE_TFS.
SERVE_TRANSFORMS = {
    "calendar_applies": "pure (ticker string)", "key_ok": "pure (date key rule)", "key_guard": "dwm (key_ok)",
    "_clamp_exempt": "pure (ticker string)", "_clamp_to_extended_session": "pure (bundled session calendar)",
    "fold_for_serve": "pure (rows; queues a repair, which is a stored write)", "_reconcile_developing_week": "dwm",
    "_reconcile_developing_month": "dwm", "sanitize_daily_bars": "dwm (corporate-action cache)",
    "note_served": "read-only (detect + log)",
}
_BUILTINS = {"str", "int", "len", "float", "isinstance", "sorted", "min", "max", "list", "dict", "tuple", "set",
             "append", "get"}


def _serve_calls(src: str) -> set:
    tree = ast.parse(src)
    fn = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "_fmt_sqlite_bars")
    names = set()
    for n in ast.walk(fn):
        if isinstance(n, ast.Call):
            f = n.func
            names.add(f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", None))
    return {x for x in names if x and x not in _BUILTINS}


def test_H1_every_serve_transform_is_classified():
    src = (API / "services" / "bars_fetch.py").read_text(encoding="utf-8")
    calls = _serve_calls(src)
    assert calls, "census found no calls: it is reading the wrong function"
    unknown = calls - set(SERVE_TRANSFORMS)
    assert not unknown, (f"_fmt_sqlite_bars calls {sorted(unknown)}: classify each in SERVE_TRANSFORMS; one that reads "
                         "state no rev or epoch tracks must put its tfs in bar_contract.PAIR_UNSAFE_TFS")
    assert {"D", "W", "M"} <= bar_contract.PAIR_UNSAFE_TFS          # what "dwm" relies on


def test_H1_the_serve_census_can_FAIL():
    src = "def _fmt_sqlite_bars(rows, tf, ticker=None):\n    out = _cache.rewrite(rows)\n    return sanitize_daily_bars(out)\n"
    assert _serve_calls(src) - set(SERVE_TRANSFORMS) == {"rewrite"}


# ── (4): the judgement and the write are one transaction ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("writer", ["put_bars", "put_bars_many"])
def test_4_a_merge_chunk_cannot_commit_between_the_judgement_and_the_write(store, tmp_path, monkeypatch, writer):
    """put_bars judges which held rows it changes (`_history_keys`) and then writes. A data_sync merge chunk (its own
    connection) that committed between the two would change a row the write then rewrites, under a judgement that
    no longer holds: the recorded pair would be too new. With the judgement inside the write's BEGIN IMMEDIATE the
    merge waits for the commit. Every served copy then satisfies the claim."""
    import threading
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda *a, **k: False)
    keys = _grid("5", _days(3))
    bs.put_bars("AAA", "5", [bar(k) for k in keys])
    rows = bs.get_bars("AAA", "5", 10 ** 6)
    snap = str(tmp_path / "chunk.db")                     # the merge corrects keys[3] (more volume)
    _snap(snap, [("AAA", "5", r[0], r[1], r[2], r[3], r[4], r[5] + (50 if r[0] == keys[3] else 0)) for r in rows])
    copies = [(_meta()["history_rev"], _served())]
    real = bs._history_keys
    fired = []

    def judge_then_merge(c, tf, written, **kw):
        out = real(c, tf, written, **kw)
        if not fired:
            fired.append(1)
            th = threading.Thread(target=data_sync._merge_ohlcv_from, args=(snap,), kwargs={"local_db": bs._DB_PATH})
            th.start()
            th.join(timeout=1.5)                         # with the fix it waits on our transaction
            if not th.is_alive():                         # without it, it committed: a client could read this copy
                copies.append((_meta()["history_rev"], _served()))
            fired.append(th)
        return out
    monkeypatch.setattr(bs, "_history_keys", judge_then_merge)
    # rewrite keys[3] with its ORIGINAL value (judged unchanged) and correct keys[8] (judged changed)
    orig3 = next(r for r in rows if r[0] == keys[3])
    write = [{"t": orig3[0], "o": orig3[1], "h": orig3[2], "l": orig3[3], "c": orig3[4], "v": orig3[5]},
             bar(keys[8], 3.0)]
    if writer == "put_bars":
        bs.put_bars("AAA", "5", write)
    else:
        bs.put_bars_many("5", {"AAA": write})
    copies.append((_meta()["history_rev"], _served()))
    fired[1].join(timeout=30)
    bs.bump_db_epoch()
    m, now = _meta(), _served()
    for h0, rows0 in copies:
        pair = bar_contract.changed_from_fields("5", bar_contract.grid_for("5"), m, 0)
        hcf, since = pair["history_changed_from"], pair["history_changed_since"]
        if hcf is not None and since <= h0 < m["history_rev"]:
            top = min(hcf, _boundary("5", rows0[-1][0]))
            assert [r for r in rows0 if r[0] < top] == [r for r in now if rows0[0][0] <= r[0] < top], (h0, m)
    assert len(copies) == 2, "the merge committed inside put_bars' judgement window"



def test_K_a_derived_answer_never_serves_half_a_pair():
    """derive_for_grid (ETH 60m from 15m): a base with `since` but no key serves neither."""
    base = {"series_rev": 1, "history_rev": 9, "history_epoch": 0, "history_changed_since": 5,
            "history_changed_from": None}
    out = bar_contract.derive_for_grid("AAA", "60", "eth", [], base, "15")
    assert out["history_changed_from"] is None and out["history_changed_since"] is None
    base["history_changed_from"] = 1795300200
    out = bar_contract.derive_for_grid("AAA", "60", "eth", [], base, "15")
    assert out["history_changed_from"] is not None and out["history_changed_since"] == 5


# ── the BarStore client rule's fixture: real served answers before and after random writes ───────────────────────
BARSTORE_FIXTURE = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "barStore" / "__fixtures__"
                    / "history_changed_from.json")
_KEEP_W = 8 * 3600                                       # barStore reducer KEEP_WINDOW_S (railed equal there)


def _served_payload(tf, rows, now):
    """A FULL answer as the route builds it: the served rows + the bar contract for them."""
    meta = bs.series_meta("AAA", tf)
    fields = bar_contract.compute("AAA", tf, "eth", rows, store_backed=True, meta=meta, now=now)
    fields.pop("_bars", None)
    return {"ticker": "AAA", "tf": tf, "bars": rows, **fields}


def _served_rows(tf):
    from api.services import bars_fetch
    out = bars_fetch._fmt_sqlite_bars(bs.get_bars("AAA", tf, 10 ** 6), tf, "AAA")
    return [{k: b[k] for k in ("t", "o", "h", "l", "c", "v")} for b in out]


def _rule_keeps(tf, a0, a1):
    """The client rule, written here independently of the reducer (bar_contract.changed_from_fields' doc)."""
    if tf in ("D", "W", "M") or not a0["bars"] or not a1["bars"]:
        return False
    hcf, since, ep, h1 = (a1.get(k) for k in ("history_changed_from", "history_changed_since", "history_epoch",
                                              "history_rev"))
    h0, e0 = a0.get("history_rev"), a0.get("history_epoch")
    if None in (hcf, since, ep, h1, h0, e0) or ep != e0 or not (since <= h0 < h1):
        return False
    oldest = min(int(b["t"]) for b in a1["bars"])
    edge = int(a0["bars"][-1]["t"]) - _KEEP_W
    return min(int(hcf), edge) >= oldest


def _case(root, seed, tf, monkeypatch):
    from datetime import date
    rng = random.Random(seed)
    clock = [1795400000000]                              # a deterministic write clock: the fixture is byte-stable

    def now_ms():
        clock[0] += 1000
        return clock[0]
    monkeypatch.setattr(bs, "_now_ms", now_ms)
    monkeypatch.setattr(bs, "_DB_PATH", str(root / f"c{seed}_{tf}.db"))
    bs.bump_db_epoch()
    bs.reset_meta_state_for_tests()
    bs.init_db()
    keys = _grid({"15": "5"}.get(tf, tf), _days(4 if tf != "D" else 30, start=date(2026, 10, 1)))
    keys = keys[::3] if tf == "15" else keys
    bs.put_bars("AAA", tf, [bar(k, 20.0 + (i % 7) * 0.1, 100 + i) for i, k in enumerate(keys)])
    now = float(keys[-1]) + 86400 * 3 if tf != "D" else 1795300000.0
    a0 = _served_payload(tf, _served_rows(tf), now)
    k_a1 = {"5": 200, "15": 60, "D": 15}[tf]                # the next answer: the newest k rows, deeper than a day
    ops = []
    for _ in range(rng.choice([1, 1, 1, 2])):
        stored = [r[0] for r in bs.get_bars("AAA", tf, 10 ** 6)]
        op = rng.choice(["in_answer", "in_answer", "deep", "delete", "identical", "window"])
        if op == "in_answer":                            # older than the window, inside the next answer's span
            k = stored[-rng.randint(110 if tf == "5" else 40 if tf == "15" else 3, k_a1 - 5)]
            bs.put_bars("AAA", tf, [bar(k, 7.0 + rng.random(), 77)])
        elif op == "deep":                               # older than the next answer reaches
            k = stored[rng.randint(5, max(6, len(stored) - k_a1 - 20))]
            bs.put_bars("AAA", tf, [bar(k, 5.0 + rng.random(), 55)])
        elif op == "delete":
            _delete_some(rng, tf)
        elif op == "identical":
            r = bs.get_bars("AAA", tf, 10 ** 6)[rng.randrange(len(stored))]
            bs.put_bars("AAA", tf, [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}])
        else:                                            # inside the mutable window: a delta's, not history
            k = stored[-rng.randint(1, 20)]
            bs.put_bars("AAA", tf, [bar(k, 9.0 + rng.random(), 99)])
        ops.append(op)
    server = _served_rows(tf)
    a1 = _served_payload(tf, server[-k_a1:], now)
    keep = _rule_keeps(tf, a0, a1)
    rose = (a1.get("history_rev") or 0) > (a0.get("history_rev") or 0)
    if keep:                                             # the claim the client leans on, checked here on the store
        lo = min(int(b["t"]) for b in a1["bars"])
        held = [b for b in a0["bars"] if b["t"] < lo]
        assert held == [b for b in server if a0["bars"][0]["t"] <= b["t"] < lo], (seed, tf, ops)
    if not rose:                                         # a same-history answer merges: the store equals the copy too
        lo = min(b["t"] for b in a1["bars"])
        assert [b for b in a0["bars"] if b["t"] < lo] == [b for b in server if a0["bars"][0]["t"] <= b["t"] < lo]

    def pack(p):                                         # rows as [t, o, h, l, c, v] (the JS side rebuilds them)
        return dict(p, bars=[[b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]] for b in p["bars"]])
    return {"name": f"{tf}-{seed}-{'+'.join(ops)}", "tf": tf, "now_ms": int(now * 1000), "a0": pack(a0),
            "a1": pack(a1), "server": pack({"bars": server})["bars"], "expect_keep": keep, "rose": rose}


def _barstore_cases(tmp_path, monkeypatch):
    cases = [_case(tmp_path, seed, tf, monkeypatch) for tf in ("5", "15") for seed in range(10)]
    cases += [_case(tmp_path, seed, "D", monkeypatch) for seed in range(3)]
    return {"note": "generated by tests/test_history_changed_from.py (UPDATE_BARSTORE_FIXTURE=1)", "cases": cases}


def test_the_barstore_fixture_is_current_and_exercises_both_outcomes(tmp_path, monkeypatch):
    import json
    import os
    fx = _barstore_cases(tmp_path, monkeypatch)
    outcomes = {c["expect_keep"] for c in fx["cases"] if c["tf"] != "D"}
    assert outcomes == {True, False}, "the fixture must hold kept AND replaced cases"
    assert not any(c["expect_keep"] for c in fx["cases"] if c["tf"] == "D")
    want = json.dumps(fx, separators=(",", ":"), sort_keys=True) + "\n"
    have = BARSTORE_FIXTURE.read_text(encoding="utf-8") if BARSTORE_FIXTURE.exists() else ""
    if have != want:
        if os.environ.get("UPDATE_BARSTORE_FIXTURE") == "1":
            BARSTORE_FIXTURE.write_text(want, encoding="utf-8", newline="\n")
            return
        pytest.fail(f"{BARSTORE_FIXTURE} is stale: rerun with UPDATE_BARSTORE_FIXTURE=1")
