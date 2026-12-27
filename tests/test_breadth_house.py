"""The site's own created columns (owner 2026-12-26): made by the breadth creation engine, listed once held."""
import json

import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from api.services import breadth_house as bh
from api.services import index_history as ih
from api.services.market_indicators import producers, registry, series


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    bc.reset()
    bh.reset_for_tests()
    producers.invalidate()
    yield
    bh.reset_for_tests()
    producers.invalidate()


def test_every_column_is_a_rule_the_engine_accepts_with_a_history_and_a_library_row():
    assert len(bh.rules()) == len(bh.SERIES) == 38
    # no name of the breadth library is taken twice (`US:A20`, `NYSE:A50` are stored series)
    from api.services import breadth_symbols as bs
    assert not set(bh.SERIES) & {r["symbol"] for r in bs.library_rows(["uct", "us", "nyse", "nasdaq"])}
    for sid, raw in bh.SERIES.items():
        assert bcd.history_support(bc.validate(raw)) == (True, None), sid
        row = registry.get(sid)
        assert row.universe == raw["universe"], sid
        assert "S&P 500 stocks" in bc.readback(bc.validate(raw), {}) if row.universe == "sp500" else True
    assert set(bh.SERIES) == set(registry.HOUSE_SERIES_IDS)


def test_a_series_is_offered_only_once_its_history_is_held():
    assert registry.resolve("NYSE:UVOL") is None and series.build_bars("NYSE:UVOL")["bars"] == []
    bh.ensure()
    k = bh.key_of("NYSE:UVOL")
    assert bcd.status(k)["state"] == "queued"
    assert len(bcd.queued(limit=99)) == len(bh.SERIES)
    bcd.put(k, [("2026-12-22", 3.0e9), ("2026-12-23", 2.5e9)], "history")
    bcd.set_status(k, bh.rules()[k], "done", None, "2026-12-22", "2026-12-23")
    bh.reset_for_tests()
    assert bh.ready() == {"NYSE:UVOL"}
    row = registry.resolve("NYSE:UVOL")
    assert row.status == registry.ST_PUBLISHED and row.display == "NYSE · Up Volume"
    bars = series.build_bars("NYSE:UVOL")["bars"]
    assert [(b["t"], b["c"]) for b in bars] == [("2026-12-22", 3.0e9), ("2026-12-23", 2.5e9)]
    assert registry.resolve("SP500:A200") is None
    assert bh.held() == [{"key": k, "rule": bh.rules()[k], "last": "2026-12-23"}]


def test_rows_stored_by_an_older_runner_are_never_read_as_the_column():
    """An older runner did not know a total: under the up-volume rule it stored how many stocks rose (1,236)."""
    from api.services import breadth_custom_store as cs, pine_breadth as pb
    k = bh.key_of("NYSE:UVOL")
    bcd.put(k, [("2026-12-22", 1005.0), ("2026-12-23", 1236.0)], "history")
    bcd.set_status(k, bh.rules()[k], "done", None, "2026-12-22", "2026-12-23")
    assert bh.daily("NYSE:UVOL") == (["2026-12-22", "2026-12-23"], [1005.0, 1236.0])
    with cs.reading() as c:
        path = c.execute("PRAGMA database_list").fetchone()[2]
    import sqlite3
    with sqlite3.connect(path) as w:
        assert w.execute("UPDATE metric_basis SET basis=1 WHERE rule_key=?", (k,)).rowcount == 1
    assert bh.daily("NYSE:UVOL") == ([], [])
    with pytest.raises(RuntimeError, match="no history is held"):
        pb.fetch_rows("nyse", "up_volume")
    bcd.set_status(k, bh.rules()[k], "building", None, "2026-12-22", "2026-12-23")
    assert bh.daily("NYSE:UVOL") == ([], [])


def test_a_formula_may_read_a_column_only_once_it_is_held():
    from api.services import formula_data_reads_uct as fr
    assert "history is not built yet" in fr.unserved_now("SP500:A50")
    k = bh.key_of("SP500:A50")
    bcd.set_status(k, bh.rules()[k], "done", None, "2026-12-22", "2026-12-23")
    bh.reset_for_tests()
    assert fr.unserved_now("SP500:A50") is None


def test_every_rule_is_written_as_the_engine_writes_it(monkeypatch):
    """The key is the hash of the rule, and the reading path never asks the checker: a rule the checker would write
    another way would be built under one key and looked for under another."""
    from api.services.licensed_reference import SECTORS
    assert set(bh.SECTORS.values()) == set(SECTORS) and bh.SECTORS == registry.HOUSE_SECTORS
    monkeypatch.setattr(bc, "_static_meta", lambda *a, **k: {"vocab": {"sector": sorted(SECTORS)}, "rows": {}})
    for sid, raw in bh.SERIES.items():
        assert bc.validate(raw) == raw and bc.rule_key(bc.validate(raw)) == bh.key_of(sid), sid
    assert "Technology" in registry.SERIES["SP500:TECH:A20"].display


def test_the_sites_own_columns_wait_for_every_members():
    first = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 2}]}})
    bcd.request_history(first)
    bh.ensure()                                                # queued later, and the newest goes first among equals
    assert bcd.queued()[0][0] == bc.rule_key(first)
    bcd.set_status(bc.rule_key(first), first, "done")
    mine = bh.key_of("NYSE:UVOL")
    assert bcd.yield_to_kept(mine) is False                    # nobody else is waiting
    bcd.set_status(mine, bh.rules()[mine], "running")
    early = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 1}]}})
    bcd.request_history(early)
    assert bcd.queued()[0][0] == bc.rule_key(early)
    assert bcd.yield_to_kept(bc.rule_key(early)) is False      # a member's never gives way to the site's
    assert bcd.yield_to_kept(mine) is True and bcd.status(mine)["state"] is None
    bh.ensure()
    assert bcd.status(mine)["state"] == "queued"


def test_a_total_adds_up_volume_only():
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "sum", "of": {"field": "price"}})
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "sum"})


def test_a_column_that_started_today_for_want_of_members_gets_its_history():
    rule = bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [{"field": "price"}, ">", {"num": 1}]}})
    k = bc.rule_key(rule)
    bcd.set_status(k, rule, "today", bcd.NO_INDEX_HISTORY)
    assert bcd.request_history(rule)["state"] == "queued"
    bcd.set_status(k, rule, "today", "another reason")
    assert bcd.request_history(rule)["state"] == "today"


def test_the_list_walks_back_through_the_changes_and_the_tickers_of_that_day():
    w = ih.Walk({"now": ["META", "NEW", "BRK-B"], "changes": [["2024-01-10", "NEW", "OUT"], ["2020-01-02", "META", "Z"]]})
    assert w.listed("2024-01-10") == {"META", "NEW", "BRK.B"} and w.listed("2024-01-09") == {"META", "OUT", "BRK.B"}
    assert w.listed("2019-12-31") is None                      # older than the record: unknown, not guessed
    assert w.members("2021-05-03", {"FB", "OUT", "BRK.B", "META"}) == {"FB", "OUT", "BRK.B"}
    assert w.members("2022-06-09", {"FB", "OUT", "BRK.B", "META"}) == {"META", "OUT", "BRK.B"}
    assert w.members("2021-05-03", {"FB", "OUT"}) is None       # a third of the list missing
    assert ih.Walk(None).members("2024-01-10", {"A"}) is None


def test_the_ticker_table_is_well_formed():
    rows = json.loads(ih._TICKERS_PATH.read_text(encoding="utf-8"))["tickers"]
    for t, steps in rows.items():
        days = [u for _, u in steps]
        assert days == sorted(days) and all(len(u) == 10 for u in days), t
        assert t == ih.norm(t) and all(o == ih.norm(o) for o, _ in steps), t


def test_the_website_hands_over_only_an_index_it_holds_whole(monkeypatch):
    from api.services import index_changes
    rows = {f"T{i}": {"index_dow": 1, "index_sp500": 1} for i in range(30)}
    monkeypatch.setattr(bc, "_static_meta", lambda: {"rows": rows, "vocab": {}})
    held = {"dow": [{"date": "2024-11-08", "added": {"sym": "T1"}, "removed": {"sym": "X"}}],
            "sp500": [{"date": "2024-11-08", "added": {"sym": "T1"}, "removed": None}]}
    monkeypatch.setattr(index_changes, "held_rows", lambda: held)
    got = ih.payload()
    assert set(got) == {"dow"} and got["dow"]["changes"] == [["2024-11-08", "T1", "X"]]     # 30 S&P members: not whole
    monkeypatch.setattr(index_changes, "held_rows", lambda: {})
    assert ih.payload() == {}
