"""The KIND of a history change (2026-11-30, member history loss on XPO:60 / ALX:1 / STLD:15).

A hole fill deep in a series moved history_changed_from years back, and every holder reset. Now:
  * a pure PREPEND (new keys below the stored first row) is no history change at all (rev only);
  * an INTERIOR hole fill (new keys only, nothing held rewritten) is history_change_kind="additive", changed_from = the
    first new key: a holder may merge instead of resetting;
  * a REWRITE of a held row stays a plain history change (kind NULL = reset), also when mixed with hole fills.
Synthetic store; invented prices."""
import pytest

from api.services import bar_contract
from api.services import bars_sqlite as bs
from tests.test_intraday_split_heal_basis import store  # noqa: F401

DAY = 86400
T0 = 1790000000 - 1790000000 % 60


def _rows(ts_list, px=10.0):
    return [{"t": t, "o": px, "h": px, "l": px, "c": px, "v": 1} for t in ts_list]


def _seed(sym, hole=None):
    """A 1m series over 120 days (one row a day at the same minute), optionally with a hole of days."""
    keys = [T0 + d * DAY for d in range(120) if not (hole and hole[0] <= d < hole[1])]
    bs.put_bars(sym, "1", _rows(keys))
    return keys


def _meta(sym):
    return bs.series_meta(sym, "1")


def test_a_pure_prepend_is_not_a_history_change(store):
    _seed("PRE")
    h0 = _meta("PRE")["history_rev"]
    bs.put_bars("PRE", "1", _rows([T0 - d * DAY for d in range(1, 30)]))
    m = _meta("PRE")
    assert m["history_rev"] == h0                          # rev only: no holder resets
    assert m["history_change_kind"] is None


def test_an_interior_hole_fill_is_additive_from_its_first_new_key(store):
    _seed("HOL", hole=(20, 40))
    h0 = _meta("HOL")["history_rev"]
    new = [T0 + d * DAY for d in range(20, 40)]
    bs.put_bars("HOL", "1", _rows(new))
    m = _meta("HOL")
    assert m["history_rev"] > h0
    assert m["history_changed_from"] == new[0] and m["history_change_kind"] == "additive"
    out = bar_contract.changed_from_fields("1", bar_contract.grid_for("1"), m, 0)
    assert out["history_change_kind"] == "additive" and out["history_changed_from"] == new[0]


def test_a_rewrite_is_a_plain_history_change(store):
    keys = _seed("RW")
    bs.put_bars("RW", "1", _rows([keys[10]], px=11.0))
    m = _meta("RW")
    assert m["history_changed_from"] == keys[10] and m["history_change_kind"] is None


def test_a_hole_fill_mixed_with_a_rewrite_is_a_rewrite(store):
    keys = _seed("MIX", hole=(50, 60))
    bs.put_bars("MIX", "1", _rows([T0 + d * DAY for d in range(50, 60)]) + _rows([keys[70]], px=12.0))
    m = _meta("MIX")
    assert m["history_change_kind"] is None


def test_a_later_rewrite_clears_an_earlier_additive_kind(store):
    keys = _seed("SEQ", hole=(20, 30))
    bs.put_bars("SEQ", "1", _rows([T0 + d * DAY for d in range(20, 30)]))
    assert _meta("SEQ")["history_change_kind"] == "additive"
    bs.put_bars("SEQ", "1", _rows([keys[5]], px=13.0))
    assert _meta("SEQ")["history_change_kind"] is None


def test_a_derived_tier_never_serves_additive():
    """A new BASE row inside a held derived bucket rewrites that bucket: a derived tier never says additive."""
    base = {"series_rev": 1, "history_rev": 2, "history_epoch": 0, "history_changed_since": 1,
            "history_changed_from": T0, "history_change_kind": "additive", "adj_basis": None}
    out = bar_contract.derive_for_grid("SYM", "60", "eth", [], base, "15")
    assert out["history_changed_from"] is not None and out["history_change_kind"] is None


def test_B1_the_kind_comes_from_the_same_row_as_the_pair_no_second_query(store, monkeypatch):
    _seed("ONE", hole=(20, 40))
    bs.put_bars("ONE", "1", _rows([T0 + d * DAY for d in range(20, 40)]))
    calls = []
    real = bs._conn

    class _Spy:
        def __init__(self, c):
            self._c = c

        def execute(self, sql, *a):
            calls.append(sql)
            return self._c.execute(sql, *a)

        def __getattr__(self, n):
            return getattr(self._c, n)
    monkeypatch.setattr(bs, "_conn", lambda: _Spy(real()))
    m = bs.series_meta("ONE", "1")
    assert m["history_change_kind"] == "additive"
    meta_reads = [q for q in calls if "FROM series_meta" in q]
    assert len(meta_reads) == 1 and "history_change_kind" in meta_reads[0]
    many = bs.series_meta_many([("ONE", "1")])
    assert many[("ONE", "1")]["history_change_kind"] == "additive"
