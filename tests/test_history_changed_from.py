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
    served = [(_meta("AAA", tf)["history_rev"], _rows("AAA", tf))]     # every copy a client could hold
    claims = 0
    for step in range(50):
        op = _op(rng, tf, keys, tmp_path, step)
        m, now = _meta("AAA", tf), _rows("AAA", tf)
        h, hcf, since = m["history_rev"], m["history_changed_from"], m["history_changed_since"]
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
    meta = {"history_changed_from": 20261020, "history_changed_since": 1795231900000}
    out = bar_contract.changed_from_fields("D", bar_contract.grid_for("D"), meta, 2_000_000)
    assert out == {"history_changed_from": 20261020, "history_changed_since": 1795231900000 + 2_000_000,
                   "history_epoch": 2_000_000}
    for missing in ({}, {"history_changed_from": 1}, {"history_changed_since": 1}):
        o = bar_contract.changed_from_fields("D", bar_contract.grid_for("D"), missing, 5)
        assert o["history_changed_from"] is None and o["history_changed_since"] is None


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
