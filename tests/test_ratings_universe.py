"""Tests for the nightly universe gather (ratings_universe) — fully offline."""
from __future__ import annotations

import importlib

import pytest


@pytest.fixture()
def ru(tmp_path, monkeypatch):
    monkeypatch.setenv("RESEARCH_RATINGS_DB_PATH", str(tmp_path / "rr.db"))
    monkeypatch.setenv("RATINGS_PERCENTILE_MIN_SAMPLE", "5")
    monkeypatch.setenv("RATINGS_PERCENTILE_SLEEP", "0")  # no sleeps in tests
    import api.services.research.ratings_db as rdb
    importlib.reload(rdb)
    import api.services.research.ratings_universe as ru_mod
    importlib.reload(ru_mod)
    rdb.init_db()
    # run_in_pool → just call the fn (no real pool/timeout in tests)
    monkeypatch.setattr(ru_mod, "run_in_pool", lambda fn, timeout=None: fn())
    yield ru_mod
    _cleanup_ratings_db(rdb)  # keep seeded distributions out of other test files


def _cleanup_ratings_db(rdb):
    import os
    rdb._invalidate_memo()
    for suf in ("", "-wal", "-shm"):
        try:
            os.remove(rdb.DB_PATH + suf)
        except OSError:
            pass


def _fake_bars(sym):
    # 130 oldest-first daily rows (ts,o,h,l,c,v); rising closes so RS return is computable
    base = (hash(sym) % 50) + 10
    return [(20240000 + i, base + i, base + i + 1, base + i - 1, base + i * 0.5, 1000 + i * 10)
            for i in range(130)]


def test_compute_one_composes_local_and_fundamentals(ru, monkeypatch):
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s))
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: {
        "earnings_growth_pct": 25.0, "revenue_growth_pct": 15.0,
        "operating_margin_pct": 20.0, "roe_pct": 30.0,
        "peg": 1.5, "pe_forward": 22.0, "held_pct_institutions": 65.0,
        "sector": "Technology",
    })
    m = ru._compute_one("AAPL")
    assert m["earnings_growth"] == 25.0
    assert m["rev_growth"] == 15.0
    assert m["blended_growth"] is not None       # _blend_growth(15, 25)
    assert m["rs_return"] is not None             # from local bars
    assert m["accdis_ratio"] is not None          # from local bars
    assert m["inst_pct"] == 65.0
    assert m["peg"] == 1.5
    assert m["sector"] == "Technology"            # for Sector RS


def test_compute_one_survives_missing_bars_and_funds(ru, monkeypatch):
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: [])
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: {"error": "no data", "ticker": s})
    m = ru._compute_one("ZZZZ")
    assert m["rs_return"] is None
    assert m["earnings_growth"] is None
    assert ru._has_data(m) is False  # nothing gathered → not worth storing


def test_disabled_returns_disabled(ru, monkeypatch):
    monkeypatch.delenv("RATINGS_PERCENTILE_ENABLED", raising=False)
    assert ru.run_percentile_refresh()["status"] == "disabled"


def test_force_refresh_builds_distributions(ru, monkeypatch):
    universe = [f"T{i}" for i in range(20)]
    monkeypatch.setattr(ru, "_load_universe", lambda: universe)
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s))
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: {
        "earnings_growth_pct": float(hash(s) % 60), "revenue_growth_pct": float(hash(s) % 40),
        "operating_margin_pct": float(hash(s) % 30), "roe_pct": float(hash(s) % 50),
        "peg": 1.0 + (hash(s) % 30) / 10.0, "pe_forward": 15.0, "held_pct_institutions": float(hash(s) % 90),
    })
    res = ru.run_percentile_refresh(force=True)
    assert res["status"] == "ok"
    assert res["universe"] == 20
    assert res["processed"] == 20
    assert res["distributions"]["earnings_growth"] == 20
    # distributions are now usable downstream
    dists = ru.ratings_db.get_distributions()
    assert dists["rs_return"]["n"] == 20


def test_incremental_skips_fresh(ru, monkeypatch):
    universe = [f"T{i}" for i in range(10)]
    monkeypatch.setattr(ru, "_load_universe", lambda: universe)
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s))
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: {"earnings_growth_pct": 10.0, "roe_pct": 5.0})
    monkeypatch.setenv("RATINGS_PERCENTILE_ENABLED", "1")
    first = ru.run_percentile_refresh()
    assert first["processed"] == 10
    # second run: all fresh → none processed
    second = ru.run_percentile_refresh()
    assert second["processed"] == 0
    assert second["stale"] == 0


def test_max_per_run_caps_batch(ru, monkeypatch):
    universe = [f"T{i}" for i in range(50)]
    monkeypatch.setattr(ru, "_load_universe", lambda: universe)
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s))
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: {"earnings_growth_pct": 10.0, "roe_pct": 5.0})
    res = ru.run_percentile_refresh(max_per_run=15, force=True)
    assert res["processed"] == 15
    assert res["remaining"] == 35


def test_compute_one_prefers_bulk_no_yf(ru, monkeypatch):
    def _boom(sym):
        raise AssertionError("get_fundamentals must NOT be called when bulk has the symbol")
    monkeypatch.setattr(ru, "get_fundamentals", _boom)
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda *a, **k: [])
    bulk = {"earnings_growth_pct": 11.0, "revenue_growth_pct": 8.0, "roe_pct": 147.0,
            "peg": 2.1, "pe_forward": 28.0, "operating_margin_pct": 30.0,
            "held_pct_institutions": 60.0, "sector": "Technology"}
    m = ru._compute_one("ZZAAPL", bulk_fund=bulk)
    assert m["earnings_growth"] == 11.0 and m["roe"] == 147.0 and m["sector"] == "Technology"


def test_compute_one_falls_back_when_no_bulk(ru, monkeypatch):
    called = {"n": 0}
    def _fake(sym):
        called["n"] += 1
        return {"earnings_growth_pct": 5.0, "revenue_growth_pct": 4.0, "roe_pct": 10.0}
    monkeypatch.setattr(ru, "get_fundamentals", _fake)
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda *a, **k: [])
    m = ru._compute_one("ZZX", bulk_fund=None)
    assert called["n"] == 1 and m["earnings_growth"] == 5.0


def test_every_stored_ticker_gets_tonights_prices_not_only_the_ones_due(ru, monkeypatch):
    """MSFT on 2026-12-23 was scored on its Dec 17 prices: only a ticker due for its company figures (one night in
    six) had its prices re-read. `updated_at` must not move, or the company figures would never come due again."""
    db = ru.ratings_db
    held = {"earnings_growth": 32.3, "roe": 34.2, "rs_return": -9.0, "accdis_ratio": 0.7, "sector": "Technology"}
    for sym in ("MSFT", "GONE"):
        db.upsert_metrics(sym, held)
    with db._conn() as c:
        before = dict(c.execute("SELECT sym, updated_at FROM ticker_metrics").fetchall())
    monkeypatch.setenv("RATINGS_PERCENTILE_ENABLED", "1")
    monkeypatch.setattr(ru, "_load_universe", lambda: ["MSFT", "GONE"])
    monkeypatch.setattr(ru, "get_fundamentals", lambda s: pytest.fail("nothing is due tonight"))
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s) if s == "MSFT" else [])
    out = ru.run_percentile_refresh()
    assert out["processed"] == 0 and out["price_legs"] == 1
    msft, gone = db.get_ticker_metrics("MSFT"), db.get_ticker_metrics("GONE")
    assert (msft["rs_return"], msft["accdis_ratio"]) == ru._price_legs("MSFT") and msft["rs_return"] > 0
    assert (msft["earnings_growth"], msft["roe"], msft["sector"]) == (32.3, 34.2, "Technology")
    assert gone["rs_return"] == -9.0 and gone["accdis_ratio"] == 0.7      # no bars: the held figures stay
    with db._conn() as c:
        assert dict(c.execute("SELECT sym, updated_at FROM ticker_metrics").fetchall()) == before


HELD = {"earnings_growth": 32.3, "rev_growth": 11.0, "pe_fwd": 30.0, "op_margin": 44.0, "roe": 34.2, "inst_pct": 71.0,
        "rs_return": -9.0, "accdis_ratio": 0.7, "sector": "Technology"}
WHOLE = {"earnings_growth_pct": 25.0, "revenue_growth_pct": 15.0, "operating_margin_pct": 20.0, "roe_pct": 30.0,
         "pe_forward": 22.0, "held_pct_institutions": 65.0, "sector": "Technology"}


def _age(db, sym, seconds):
    with db._conn() as c:
        c.execute("UPDATE ticker_metrics SET updated_at = updated_at - ? WHERE sym = ?", (seconds, sym)); c.commit()


def _night(ru, monkeypatch, universe, answers):
    """One armed run over `universe`; `answers(sym)` is what the company read says. Returns (result, who was asked)."""
    asked = []
    monkeypatch.setenv("RATINGS_PERCENTILE_ENABLED", "1")
    monkeypatch.setattr(ru, "_load_universe", lambda: sorted(universe))
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: _fake_bars(s))

    def ask(sym):
        asked.append(sym)
        if len(asked) > 200:
            pytest.fail("the run asks without an end")       # no Exception, so the run's own guard lets it through
        return answers(sym)
    monkeypatch.setattr(ru, "get_fundamentals", ask)
    return ru.run_percentile_refresh(), asked


@pytest.fixture()
def pauses(ru):
    """The real breaker, opened by hand; clean before and after."""
    from api.services import yf_util
    yf_util.reset_guard_state()
    yield yf_util
    yf_util.reset_guard_state()


@pytest.mark.parametrize("answer", [
    {"error": "no fundamentals available"},                            # refused
    {"pe_forward": 27.0, "earnings_growth_pct": 40.0},                 # refused half way: TXN, ABNB, UAL, 2026-12-29
])
def test_a_read_that_failed_keeps_the_held_figures_and_the_stock_stays_due(ru, monkeypatch, answer):
    """Until 2026-12-29 the price legs made such a row worth storing: every company figure went blank and fresh for 6 days."""
    db = ru.ratings_db
    db.upsert_metrics("ORCL", HELD); _age(db, "ORCL", 7 * 86400)
    out, asked = _night(ru, monkeypatch, ["ORCL"], lambda s: answer)
    now = db.get_ticker_metrics("ORCL")
    assert asked == ["ORCL"] and (out["processed"], out["kept"], out["price_legs"]) == (0, 1, 1)
    assert {k: now[k] for k in HELD if k not in ("rs_return", "accdis_ratio")} == \
        {k: v for k, v in HELD.items() if k not in ("rs_return", "accdis_ratio")}
    assert (now["rs_return"], now["accdis_ratio"]) == ru._price_legs("ORCL")      # the prices are tonight's
    out, asked = _night(ru, monkeypatch, ["ORCL"], lambda s: WHOLE)
    assert asked == ["ORCL"] and db.get_ticker_metrics("ORCL")["rev_growth"] == 15.0


def test_figures_nobody_can_confirm_leave_after_a_month(ru, monkeypatch):
    """A company renamed or delisted: Yahoo knows nothing under its old name, and last year's growth must not stay."""
    db = ru.ratings_db
    for sym, days in (("GONE", 31), ("BUSY", 29)):
        db.upsert_metrics(sym, HELD); _age(db, sym, days * 86400)
    out, asked = _night(ru, monkeypatch, ["BUSY", "GONE"], lambda s: {"error": "no fundamentals available"})
    assert asked == ["BUSY", "GONE"] and (out["kept"], out["processed"]) == (1, 1)
    assert db.get_ticker_metrics("BUSY")["rev_growth"] == 11.0 and db.get_ticker_metrics("GONE")["rev_growth"] is None
    assert db.blank_syms() == {"GONE"}


def test_the_run_waits_a_pause_out_and_asks_the_refused_stock_again(ru, monkeypatch, pauses):
    db, naps, refuse = ru.ratings_db, [], ["BBB"]
    for sym in ("AAA", "BBB", "CCC"):
        db.upsert_metrics(sym, HELD); _age(db, sym, 7 * 86400)

    def answers(sym):
        if sym in refuse:
            refuse.remove(sym); pauses._trip(pauses.YFRateLimitError()); return {"error": "no fundamentals available"}
        return WHOLE

    def nap(seconds):
        naps.append(seconds)
        with pauses._state_lock:
            pauses._state["cooldown_until"] = 0.0
    monkeypatch.setattr(ru.time, "sleep", nap)
    out, asked = _night(ru, monkeypatch, ["AAA", "BBB", "CCC"], answers)
    assert asked == ["AAA", "BBB", "BBB", "CCC"] and len(naps) == 1 and 60 < naps[0] <= 61
    assert (out["processed"], out["kept"], out["unread"], out["waited_s"]) == (3, 0, 0, 61)
    assert db.get_ticker_metrics("BBB")["rev_growth"] == 15.0


def test_out_of_patience_the_rest_stays_due_and_the_ranks_are_still_built(ru, monkeypatch, pauses):
    db = ru.ratings_db
    names = [f"T{i}" for i in range(8)]
    for sym in names:
        db.upsert_metrics(sym, HELD); _age(db, sym, 7 * 86400)

    def refused(sym):
        pauses._trip(pauses.YFRateLimitError()); return {"error": "no fundamentals available"}

    def nap(seconds):
        with pauses._state_lock:
            pauses._state["cooldown_until"] = 0.0
    monkeypatch.setattr(ru.time, "sleep", nap); monkeypatch.setattr(ru, "PATIENCE_S", 200.0)
    out, asked = _night(ru, monkeypatch, names, refused)
    assert set(asked) == {"T0"} and len(asked) == 4                               # 61 + 121 + the 18 s left of 200
    assert (out["processed"], out["kept"], out["unread"], out["waited_s"]) == (0, 0, 8, 200)
    assert out["price_legs"] == 8 and out["distributions"]["roe"] == 8 and db.get_ticker_metrics("T5")["roe"] == 34.2
    pauses.reset_guard_state()
    assert _night(ru, monkeypatch, names, lambda s: WHOLE)[1] == names


def test_a_row_without_figures_is_asked_again_the_next_night_behind_the_ones_due(ru, monkeypatch):
    """The rows blanked before the fix heal the next night instead of after six; a company Yahoo knows nothing of costs one
    question a night and never stands in front of another."""
    db = ru.ratings_db
    blank = {"rs_return": 4.0, "accdis_ratio": 1.0, "pe_fwd": 27.0}
    for sym, held, age in (("AAPL", blank, 86400), ("GOOG", blank, 3600), ("ORCL", HELD, 86400), ("MSFT", HELD, 7 * 86400)):
        db.upsert_metrics(sym, held); _age(db, sym, age)
    assert db.blank_syms() == {"AAPL", "GOOG"}
    names = ["AAPL", "GOOG", "ORCL", "MSFT"]
    out, asked = _night(ru, monkeypatch, names, lambda s: WHOLE if s == "MSFT" else {"error": "no fundamentals available"})
    assert asked == ["MSFT", "AAPL"], "MSFT is due by age; AAPL's blank row is a day old; GOOG was asked an hour ago"
    assert (out["processed"], out["kept"]) == (1, 1) and db.get_ticker_metrics("AAPL")["pe_fwd"] == 27.0
    # a company Yahoo has a forward P/E for and nothing else (a foreign listing) still gets tonight's one
    out, asked = _night(ru, monkeypatch, names, lambda s: {"pe_forward": 28.0})
    assert asked == ["AAPL"] and (out["processed"], out["kept"]) == (1, 0)
    assert db.get_ticker_metrics("AAPL")["pe_fwd"] == 28.0 and db.blank_syms() == {"AAPL", "GOOG"}


def test_a_stock_seen_for_the_first_time_without_figures_is_stored_and_asked_again(ru, monkeypatch):
    """Its price legs already rank it; its company figures come with the next night's question, not after six days."""
    db = ru.ratings_db
    out, asked = _night(ru, monkeypatch, ["NEWCO"], lambda s: {"error": "no fundamentals available"})
    assert out["processed"] == 1 and db.get_ticker_metrics("NEWCO")["rs_return"] is not None
    _age(db, "NEWCO", 86400)
    out, asked = _night(ru, monkeypatch, ["NEWCO"], lambda s: WHOLE)
    assert asked == ["NEWCO"] and db.get_ticker_metrics("NEWCO")["roe"] == 30.0 and db.blank_syms() == set()


def test_one_tickers_empty_bar_never_stops_the_ranks(ru, monkeypatch):
    """Live 2026-12-24 to 12-28: SCVL held one daily row with no prices, and the ranks were not rebuilt for four days."""
    db = ru.ratings_db
    for sym in ("SCVL", "MSFT", "BADD"):
        db.upsert_metrics(sym, {"roe": 10.0, "rs_return": -9.0, "accdis_ratio": 0.7})
    empty = _fake_bars("SCVL")
    empty[100] = (empty[100][0], None, None, None, None, 0)
    odd = [r[:4] + ("x",) + r[5:] for r in _fake_bars("BADD")]
    monkeypatch.setenv("RATINGS_PERCENTILE_ENABLED", "1")
    monkeypatch.setattr(ru, "_load_universe", lambda: ["SCVL", "MSFT", "BADD"])
    monkeypatch.setattr(ru.bars_sqlite, "get_bars", lambda s, tf, n: {"SCVL": empty, "BADD": odd}.get(s) or _fake_bars(s))
    out = ru.run_percentile_refresh()
    assert out["status"] == "ok" and out["price_legs"] == 2 and out["distributions"]["rs_return"] == 3
    assert db.get_ticker_metrics("SCVL")["rs_return"] > 0 and db.get_ticker_metrics("BADD")["rs_return"] == -9.0
    assert not ru.distributions_stale()
