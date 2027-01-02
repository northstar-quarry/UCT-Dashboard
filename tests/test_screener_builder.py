import importlib
import logging

import pytest


def test_build_row_merges_all_groups(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    bars = [{"t": 20260100 + i, "o": float(i), "h": i * 1.01, "l": i * 0.99,
             "c": float(i), "v": 1_000_000} for i in range(1, 260)]
    # ratings + funda are already keyed by snapshot columns (the readers map them)
    ratings = {"uct_composite": 95, "rs_rank": 92, "accdis": "B"}
    funda = {"company": "NVIDIA", "sector": "Technology", "industry": "Semis",
             "market_cap": 4.5e12, "pe_ttm": 41.0, "pe_fwd": 30.0,
             "eps_growth": 50.0, "op_margin": 40.0, "roe": 30.0,
             "dividend_yield": 0.0, "beta": 1.6}
    row = b.build_row("nvda", bars, ratings, funda)
    assert row["ticker"] == "NVDA"
    assert row["company"] == "NVIDIA"
    assert row["uct_composite"] == 95
    assert row["pe_fwd"] == 30.0
    assert row["above_50sma"] is True
    assert row["ma_stack"] == "full-bull"
    assert row["candle_type"] is not None
    assert row["avg_volume_30d"] == 1_000_000
    # ⚰️ 2026-08-30: was `row["patterns"]`, the retired six-detector
    # heuristic. The structure group replaces it, and its SHAPE is a total
    # partition — every row with enough history gets exactly one, so this
    # asserts a stronger property than the old column could.
    assert row["base_shape"]
    assert row["base_matches"].startswith(",")
    assert "snapshot_date" in row and row["built_at"]


def test_build_row_survives_empty_bars(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    row = b.build_row("AAA", [], {}, {"company": "A"})
    assert row["ticker"] == "AAA"
    assert row["price"] is None
    assert row["company"] == "A"


# ───────────────────────── the RS wire + the population census ──────────────
#
# 🔴 THE DEFECT THESE COVER. The 2026-08-09 03:05 build logged
# `built=3708 skipped=0 errors=0` while writing NULL into `market_cap`,
# `rs_rank` and `rs_return` on EVERY row. Nothing was red, because every
# producer's unit test mocks its provider. These rails watch the two things a
# mock cannot: which SOURCE owns a column, and whether the run can SAY a column
# came out empty.

def test_rs_fields_maps_the_ranking_entry_to_both_columns():
    from api.services.screener import snapshot_builder as b
    assert b.rs_fields(None) == {}
    assert b.rs_fields({}) == {}
    out = b.rs_fields({"ticker": "NVDA", "rs_rank": 97, "rs_score": 41.25})
    assert out == {"rs_rank": 97, "rs_return": 41.25}
    # A partial entry contributes what it has and invents nothing.
    assert b.rs_fields({"rs_rank": 12}) == {"rs_rank": 12}
    assert b.rs_fields({"rs_score": -3.5}) == {"rs_return": -3.5}


def test_the_rs_authority_wins_over_a_ratings_row_that_still_carries_rank(tmp_path, monkeypatch):
    """⛔ ONE AUTHORITY, ENFORCED BY MERGE ORDER.

    `enrich.ratings_fields` no longer emits `rs_rank`/`rs_return` (its own rail
    says so). This is the belt to that braces: even handed a ratings dict that
    DOES carry a rank — the shape that shipped for months — the value written is
    `rs_ranking`'s. Without the ordering, flipping RATINGS_PERCENTILE_ENABLED
    would silently change what `rs_rank > 80` means.
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    row = b.build_row("AAA", [], {"rs_rank": 11, "rs_return": 1.0},
                      {}, {"rs_rank": 97, "rs_score": 41.25})
    assert row["rs_rank"] == 97
    assert row["rs_return"] == 41.25


# ───────────────────── FIX 3 (2026-08-22 receipts-fix): _read_rs_map ────────
#
# 🔴 THE DEFECT. The 2026-08-22 03:04 ET build logged `rs_map=0`,
# `sources["rs_ranking"] == {"no_rank": 3741}` — rs_rank/rs_return/
# chg_pct_3m/chg_pct_6m NULL universe-wide. Proven mechanism: `rs_ranking`'s
# warmed cache lives under ONE key in the shared bounded LRU and was evicted
# by the overnight job flood between the 06:41Z warm and the 07:00Z build.
# `_read_rs_map` (and ONLY this nightly-build reader) now computes once on a
# cold cache rather than accepting `{}` — `cached_rank_map` itself keeps its
# no-compute contract for request-path callers.

def test_read_rs_map_warm_cache_never_computes(monkeypatch, caplog):
    from api.services import rs_ranking
    from api.services.screener import snapshot_builder as b

    warm_map = {"AAA": {"ticker": "AAA", "rs_rank": 90, "rs_score": 12.5}}
    monkeypatch.setattr(rs_ranking, "cached_rank_map", lambda: warm_map)

    calls = {"compute": 0}

    def _boom_if_called(force=False):
        calls["compute"] += 1
        raise AssertionError("compute_rs_scores must not be called on a warm cache")

    monkeypatch.setattr(rs_ranking, "compute_rs_scores", _boom_if_called)

    with caplog.at_level(logging.INFO, logger=b.log.name):
        out = b._read_rs_map()

    assert out == warm_map
    assert calls["compute"] == 0
    assert any("source=cache-warm" in r.getMessage() for r in caplog.records)


def test_read_rs_map_computes_on_cold_and_succeeds(monkeypatch, caplog):
    from api.services import rs_ranking
    from api.services.screener import snapshot_builder as b

    populated = {"AAA": {"ticker": "AAA", "rs_rank": 77, "rs_score": 5.0}}
    state = {"computed": False}

    def _cached_rank_map():
        return populated if state["computed"] else {}

    def _compute_rs_scores(force=False):
        assert force is False
        state["computed"] = True
        return list(populated.values())

    monkeypatch.setattr(rs_ranking, "cached_rank_map", _cached_rank_map)
    monkeypatch.setattr(rs_ranking, "compute_rs_scores", _compute_rs_scores)

    with caplog.at_level(logging.INFO, logger=b.log.name):
        out = b._read_rs_map()

    assert out == populated
    assert any("source=computed-on-cold" in r.getMessage() for r in caplog.records)


def test_read_rs_map_cold_compute_raises_degrades_to_empty_no_raise(monkeypatch, caplog):
    from api.services import rs_ranking
    from api.services.screener import snapshot_builder as b

    monkeypatch.setattr(rs_ranking, "cached_rank_map", lambda: {})

    def _boom(force=False):
        raise RuntimeError("no universe available")

    monkeypatch.setattr(rs_ranking, "compute_rs_scores", _boom)

    with caplog.at_level(logging.WARNING, logger=b.log.name):
        out = b._read_rs_map()  # must not raise

    assert out == {}
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert warnings, "a failed compute-on-cold logged nothing"


def test_read_fundamentals_counts_a_MISS_not_only_a_raise(monkeypatch):
    """🔴 THE RED PROOF FOR THE CENSUS ITSELF.

    `massive.get_ticker_details` swallows its own errors and returns `{}`, so a
    missing `MASSIVE_API_KEY` arrives here as a polite `None`. The first cut of
    this counter watched `except` arms only and could never fire on the exact
    outage it was written for — measured by
    `.superpowers/sdd/phase-e/fix_empty_scalars_measure.py --no-key`.
    """
    from api.services.screener import snapshot_builder as b
    import api.services.massive as massive
    import api.services.ticker_meta as ticker_meta
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: None)
    monkeypatch.setattr(ticker_meta, "get_ticker_meta", lambda t: {"name": "A", "sector": "Tech"})
    failures = {}
    out = b._read_fundamentals("AAA", price=10.0, failures=failures)
    assert "market_cap" not in out
    assert failures["massive_market_cap"] == {"none": 1}

    # ...and a genuine raise is still counted, BY EXCEPTION NAME.
    def _boom(t):
        raise RuntimeError("MASSIVE_API_KEY not set in environment")
    monkeypatch.setattr(massive, "get_ticker_details", _boom)
    failures = {}
    b._read_fundamentals("AAA", price=10.0, failures=failures)
    assert failures["massive_market_cap"] == {"RuntimeError": 1}


def test_run_build_names_the_columns_that_came_out_empty(tmp_path, monkeypatch):
    """The line the 03:05 build could not print.

    ⛔ `empty_columns` is DERIVED from `snapshot_db.COLUMNS`, so a 66th column
    is counted the day it lands. The assertion below is likewise derived: it
    asks whether the two columns this run could not fill are named, not whether
    the list equals something retyped here.
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000}
            for i in range(60)]
    monkeypatch.setattr(b, "_load_universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(b, "_read_daily_bars", lambda t: bars)
    monkeypatch.setattr(b, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_fundamentals",
                        lambda t, price=None, failures=None: {"company": "X"})
    monkeypatch.setattr(b, "_read_rs_map", lambda: {})
    # ⛔ EXPLICIT, not left to a missing key. `fetch_bulk` no-ops without
    # FMP_API_KEY, so this test would PASS on a dry box and quietly fire six
    # bulk requests on a developer's — the order-dependent, environment-shaped
    # green this repo has measured before.
    monkeypatch.setattr(b, "_read_bulk_fundamentals",
                        lambda targets, failures=None: {})
    from api.services.screener import context_joins as cj
    # context readers stubbed: run_build unit tests predate context joins; real reads trip the shared-data-root guard on the dev box
    monkeypatch.setattr(cj, "read_breadth_flags", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_uct20", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_index_flags", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_etf_flags", lambda targets, failures=None: {})

    stats = b.run_build()
    assert stats["built"] == 2
    assert stats["populated"]["company"] == 2
    # Nothing supplied these, and the run SAYS SO instead of printing errors=0.
    assert "market_cap" in stats["empty_columns"]
    assert "rs_rank" in stats["empty_columns"]
    # A cold RS cache is attributed, not inferred from the empty column.
    assert stats["sources"]["rs_ranking"] == {"no_rank": 2}
    # ...and a column that WAS filled is not slandered.
    assert "price" not in stats["empty_columns"]
    # ...and a LIVE-ONLY column (NULL at 03:00 by design: `rvol_live`, volume vs
    # usual by now) is not reported as a gap either, while still being written NULL.
    from api.services.screener import snapshot_db as sdb
    assert sdb.LIVE_ONLY_COLUMNS and stats["populated"]["rvol_live"] == 0
    assert not (sdb.LIVE_ONLY_COLUMNS & set(stats["empty_columns"]))


def test_run_build_stops_naming_a_column_once_it_is_filled(tmp_path, monkeypatch):
    """The control for the rail above: same run, one reader now answering.

    A census that named `market_cap` unconditionally would pass the previous
    test forever.
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s2.db"))
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000}
            for i in range(60)]
    monkeypatch.setattr(b, "_load_universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(b, "_read_daily_bars", lambda t: bars)
    monkeypatch.setattr(b, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_fundamentals",
                        lambda t, price=None, failures=None: {"market_cap": 1.0e9})
    monkeypatch.setattr(b, "_read_rs_map",
                        lambda: {"AAA": {"rs_rank": 90, "rs_score": 12.5},
                                 "BBB": {"rs_rank": 10, "rs_score": -4.0}})
    monkeypatch.setattr(b, "_read_bulk_fundamentals",
                        lambda targets, failures=None: {})
    from api.services.screener import context_joins as cj
    # context readers stubbed: run_build unit tests predate context joins; real reads trip the shared-data-root guard on the dev box
    monkeypatch.setattr(cj, "read_breadth_flags", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_uct20", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_index_flags", lambda targets, failures=None: {})
    monkeypatch.setattr(cj, "read_etf_flags", lambda targets, failures=None: {})
    stats = b.run_build()
    assert "market_cap" not in stats["empty_columns"]
    assert "rs_rank" not in stats["empty_columns"]
    assert stats["populated"]["rs_return"] == 2
    assert "rs_ranking" not in stats["sources"]


# ══════════════════════════════════════════════════════════════════════════
# FIX ROUND 2 — accuracy audit 2026-08-23, defect #4: FRESHNESS
#
# Two columns in one row disagreed about what day it is. Measured on
# `C:\data\screener.db`, `snapshot_date='2026-08-23'`:
#   * 805 of 3,707 rows (21.7%) carry bars older than 2026-08-01;
#   * ages behind 2026-08-23 — 2,749 at 0 sessions, 137 at 1, 5 at 2-9,
#     11 at 10-20, 812 at 21+ (a healthy row, then a cliff);
#   * ACA/APGE/CRNX/NUVL are absent from `cap_universe.json` and still serve
#     rows stamped 2026-07-10 — CRNX at price 35.87 against an 8/21 close of
#     84.69 (+136%);
#   * HCICU raises `ZeroDivisionError` out of `setup_score.compute` every
#     night, so its whole row is discarded and the served one is 30 sessions
#     stale.
# ══════════════════════════════════════════════════════════════════════════

import datetime


def _weekday_ymds(n, end=None):
    """`n` consecutive weekday `YYYYMMDD` ints ending on `end` (default TODAY).

    ⛔ DERIVED FROM THE CLOCK. Staleness is measured against today, so a
    fixture pinned to a literal date passes this week and goes red on its own
    next month — `_weekday_only_test_time_bombs`.
    """
    out, d = [], (end or datetime.date.today())
    while len(out) < n:
        if d.weekday() < 5:
            out.append(int(d.strftime("%Y%m%d")))
        d -= datetime.timedelta(days=1)
    return list(reversed(out))


def _bars(n=40, end=None, close=100.0):
    return [{"t": ymd, "o": close, "h": close + 0.5, "l": close - 0.5,
             "c": close, "v": 1000} for ymd in _weekday_ymds(n, end)]


# ───────────────────── the age measurement + the policy ─────────────────────

def test_price_age_is_borrowed_from_the_live_tier_never_recomputed(monkeypatch):
    """⛔ ONE AUTHORITY FOR "HOW OLD IS THIS ANCHOR".

    `live_tier.anchor_age_sessions` already counts weekday sessions in
    `(bars_asof, ymd]` and is what the live overlay's own staleness gate reads.
    This asserts the builder CALLS it rather than carrying a private copy — a
    second implementation would be the exact defect this whole audit found
    everywhere else. The stub returns a value no real calendar produces, so a
    private copy could not accidentally agree with it.
    """
    from api.services.screener import snapshot_builder as b, live_tier
    seen = {}

    def _fake(bars_asof, ymd):
        seen["args"] = (bars_asof, ymd)
        return 999

    monkeypatch.setattr(live_tier, "anchor_age_sessions", _fake)
    assert b.price_age_sessions("20260618", today_ymd=20260823) == 999
    assert seen["args"] == ("20260618", 20260823)


def test_price_is_stale_reads_the_real_calendar_at_the_shipped_threshold():
    """The measurement, unstubbed, on the audit's own dates."""
    from api.services.screener import snapshot_builder as b
    # RDDT's row: a 2026-06-18 bar served on 2026-08-23 — 46 weekdays in
    # (6/18, 8/23], counted independently, not copied out of the function.
    assert b.price_age_sessions("20260618", today_ymd=20260823) == 46
    assert b.price_is_stale("20260618", today_ymd=20260823) is True
    # Friday's close served on Sunday's build is the HEALTHY case and must not
    # trip the gate — 0 sessions, the shape 2,749 of 3,707 rows are in.
    assert b.price_age_sessions("20260821", today_ymd=20260823) == 0
    assert b.price_is_stale("20260821", today_ymd=20260823) is False
    # A row that will not say what day its price is from cannot be shown to be
    # fresh, so unknown reads as STALE — the direction that withholds.
    assert b.price_is_stale(None, today_ymd=20260823) is True
    assert b.price_is_stale("not-a-date", today_ymd=20260823) is True


def test_the_staleness_threshold_is_this_module_s_own_knob(monkeypatch):
    """⛔ NOT `live_tier.max_anchor_age_sessions()`. That answers "may we hang a
    live tick on this level"; this answers "may we divide last night's analyst
    target by this price". Moving one must not move the other.
    """
    from api.services.screener import snapshot_builder as b, live_tier
    assert b.stale_price_sessions() == 10
    monkeypatch.setenv("SCREENER_STALE_PRICE_SESSIONS", "2")
    assert b.stale_price_sessions() == 2
    # ...and the live tier's own gate is untouched by that env var.
    assert live_tier.max_anchor_age_sessions() == 5
    # A junk value falls back to the documented default rather than raising
    # inside a nightly build.
    monkeypatch.setenv("SCREENER_STALE_PRICE_SESSIONS", "soon")
    assert b.stale_price_sessions() == 10


# ─────────────── a raising bar consumer costs its columns, not the row ───────

def test_a_raising_bar_consumer_costs_its_columns_never_the_row(monkeypatch):
    """🔴 THE HCICU DEFECT. `setup_score.compute` divides by the mean volume of
    the window's down days and raises `ZeroDivisionError` when every one of
    them is zero-volume. `build_row` did not wrap it, so the exception escaped
    to `run_build`'s per-ticker `except`, the row was DISCARDED, and the
    previously-upserted row was never touched — which is not an absence, it is
    last month's row staying live. Reproduced from `bars.db`: HCICU's served
    row is `snapshot_date=2026-08-10, bars_asof=20260709` while bars.db holds
    it through 20260820.
    """
    from api.services.screener import snapshot_builder as b, setup_score

    def _boom(bars, pole_pct=None):
        raise ZeroDivisionError("division by zero")

    monkeypatch.setattr(setup_score, "compute", _boom)
    bars = _bars()
    failures = {}
    row = b.build_row("HCICU", bars, None, None, failures=failures)

    # The row exists, is re-dated, and every OTHER consumer's columns landed.
    assert row["ticker"] == "HCICU"
    assert row["bars_asof"] == str(bars[-1]["t"])
    assert row["price"] == 100.0
    assert row["candle_type"] is not None
    # The failed consumer's columns are honestly NULL...
    assert row["candle_score"] is None
    assert row["ema_touch_count"] is None
    # ...and the reason is COUNTED BY NAME in the same census every reader in
    # this file reports into, never swallowed.
    assert failures["bars_setup_score"] == {"ZeroDivisionError": 1}


def test_the_control_the_same_row_with_setup_score_working():
    """The control for the rail above. Without it, a `build_row` that had
    simply stopped calling `setup_score` would pass forever."""
    from api.services.screener import snapshot_builder as b
    failures = {}
    row = b.build_row("HCICU", _bars(), None, None, failures=failures)
    assert row["candle_score"] is not None
    assert row["ema_touch_count"] is not None
    assert "bars_setup_score" not in failures


def test_a_raising_consumer_still_advances_the_rows_date(monkeypatch):
    """`bars_asof` is stamped OUTSIDE every guard. Even with EVERY bar consumer
    dead, the row still says which session its bars came from — a row that
    cannot date itself is the one shape no downstream label can rescue."""
    from api.services.screener import (snapshot_builder as b, technicals,
                                       candles, setup_score, bases)

    def _boom(*a, **k):
        raise RuntimeError("dead")

    for mod, fn in ((technicals, "compute_technicals"),
                    (technicals, "ath_fields"), (candles, "single_candle"),
                    (candles, "multi_candle"), (setup_score, "compute"),
                    (bases, "classify")):
        monkeypatch.setattr(mod, fn, _boom)
    bars = _bars()
    failures = {}
    row = b.build_row("AAA", bars, None, None, failures=failures)
    assert row["bars_asof"] == str(bars[-1]["t"])
    assert row["price"] is None            # honest-None, never a fabricated 0
    # ⛔ A SUBSET, NOT A COUNT. This asserted `len(failures) == 6` — a hand-typed
    # number beside the list it describes, which is this repo's most repeated
    # defect (the writer-index FOUR, the COT router's "4 routes", the setup
    # catalog's "24"). Two more bar consumers landed and it went stale the same
    # day, while the property actually under test — every failure is NAMED, never
    # rolled into one anonymous bucket — had not changed at all.
    named = {"bars_technicals", "bars_ath_fields", "bars_single_candle",
             "bars_multi_candle", "bars_setup_score", "bars_structure"}
    assert named <= set(failures), sorted(named - set(failures))
    # each entry is keyed by its own label and counts the exception BY TYPE
    for label, kinds in failures.items():
        assert label and isinstance(kinds, dict) and kinds, label
        assert all(isinstance(k, str) and v >= 1 for k, v in kinds.items()), label


# ───────────── the target set includes the rows we already serve ─────────────

def test_stalest_queues_a_row_the_universe_no_longer_lists(tmp_path, monkeypatch):
    """🔴 CRNX +136%. `_stalest` iterated `cap_universe.json` alone, so a ticker
    dropped from the universe kept its row FOREVER — still selected by every
    scan, still sorting, still filtering, never revisited. Four such rows are
    live on this box (ACA, APGE, CRNX, NUVL, all stamped 2026-07-10).
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    sdb.init_db()
    sdb.upsert_rows([{"ticker": "CRNX", "price": 35.87, "built_at": 1},
                     {"ticker": "AAA", "price": 10.0, "built_at": 99}])

    out = b._stalest(["AAA", "BBB"], 10)
    assert "CRNX" in out, "a row we already serve is a rebuild target"
    # ...and it is ordered ahead of the fresher built row, because it is the
    # stalest thing in the table.
    assert out.index("CRNX") < out.index("AAA")
    # Never-built symbols still come first overall.
    assert out[0] == "BBB"


def test_stalest_does_not_turn_a_missing_universe_into_a_whole_rebuild(tmp_path, monkeypatch):
    """The control. `_load_universe` returns `[]` when the file is missing or
    unreadable, and "no universe" must keep meaning "build nothing" — the union
    turning that into "rebuild every row we hold" would make a missing config
    file silently launch a whole-universe run."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s2.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    sdb.init_db()
    sdb.upsert_rows([{"ticker": "CRNX", "price": 35.87, "built_at": 1}])
    assert b._stalest([], 10) == []


# ───────────── one row per listing: a class share's second spelling ─────────────

def _fresh_builder(tmp_path, monkeypatch, name):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / name))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    sdb.init_db()
    return sdb, b


def _tickers(sdb):
    with sdb.connect() as conn:
        return sorted(r[0] for r in conn.execute("SELECT ticker FROM screener_rows"))


def test_a_second_spelling_row_is_deleted_when_the_hyphen_row_exists(tmp_path, monkeypatch):
    """BRK.B beside BRK-B is one stock on two rows (eleven such pairs were live on
    2026-11-15, each taking its own place in every ranking). `_stalest` would rebuild
    the dot row forever; `_prune_second_spellings` deletes it, and only it."""
    sdb, b = _fresh_builder(tmp_path, monkeypatch, "dup.db")
    sdb.upsert_rows([{"ticker": t, "price": 1.0, "built_at": 1} for t in
                     ("BRK-B", "BRK.B", "BRK-A", "LEN.B", "BF.A", "CRNX", "NVDA")])
    universe = ["BRK-A", "BRK-B", "BF-A", "LEN.B", "NVDA"]
    assert b._prune_second_spellings(universe) == ["BRK.B"]
    # BF.A stays: BF-A is in the universe but has no row yet, and a listing must never
    # vanish for a night. LEN.B stays: it is the only spelling held. CRNX stays: an
    # orphan is rebuilt, not pruned (the rule above).
    assert _tickers(sdb) == ["BF.A", "BRK-A", "BRK-B", "CRNX", "LEN.B", "NVDA"]
    assert b._prune_second_spellings(universe) == []          # nothing left to do
    # the dot row is no longer an orphan the target set drags along
    assert "BRK.B" not in b._stalest(universe, 100)
    # once BF-A has its own row, the next build drops BF.A
    sdb.upsert_rows([{"ticker": "BF-A", "price": 1.0, "built_at": 2}])
    assert b._prune_second_spellings(universe) == ["BF.A"]


def test_the_prune_needs_the_hyphen_name_in_the_universe_and_a_universe_at_all(tmp_path, monkeypatch):
    """Two rows that look like a pair are NOT a pair unless the universe holds the
    hyphen name (a retired BRK-B row beside a live BRK.B must not delete the live one),
    and an empty universe (missing or unreadable file) deletes nothing."""
    sdb, b = _fresh_builder(tmp_path, monkeypatch, "dup2.db")
    sdb.upsert_rows([{"ticker": t, "price": 1.0, "built_at": 1} for t in ("BRK-B", "BRK.B")])
    assert b._prune_second_spellings(["BRK.B", "NVDA"]) == []
    assert b._prune_second_spellings([]) == []
    assert b._prune_second_spellings(None) == []
    assert _tickers(sdb) == ["BRK-B", "BRK.B"]


def test_a_prune_that_cannot_read_the_table_costs_the_build_nothing(tmp_path, monkeypatch):
    sdb, b = _fresh_builder(tmp_path, monkeypatch, "dup3.db")

    def _boom(*a, **k):
        raise RuntimeError("locked")
    monkeypatch.setattr(b.snapshot_db, "connect", _boom)
    assert b._prune_second_spellings(["BRK-B"]) == []


# ───────────── market_cap keeps ONE meaning on a stale row ─────────────

B_ = 1e9
M_ = 1e6


def _stub_run_build_readers(monkeypatch, b, tickers, bars, got):
    """Stub every reader `run_build` calls, recording the price that reaches
    `_read_fundamentals` (the argument `massive.get_market_cap` uses for its
    shares x price fallback)."""
    from api.services.screener import (context_joins as cj, finviz_universe,
                                       earnings_dates, earnings_context,
                                       analyst_pass, insider_capture,
                                       pattern_join, darkpool_agg, opt_flow)
    import api.services.bars_sqlite as bs
    tuples = [(x["t"], x["o"], x["h"], x["l"], x["c"], x["v"]) for x in bars]
    monkeypatch.setattr(b, "_load_universe", lambda: list(tickers))
    monkeypatch.setattr(bs, "get_bars", lambda t, tf, n: tuples)
    monkeypatch.setattr(b, "_read_rs_map", lambda: {})
    monkeypatch.setattr(b, "_read_bulk_fundamentals",
                        lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_spy_closes", lambda: [])

    def _funda(t, price=None, failures=None):
        got["price"] = price
        return {}

    monkeypatch.setattr(b, "_read_fundamentals", _funda)
    for fn in ("read_breadth_flags", "read_uct20", "read_index_flags",
               "read_etf_flags"):
        monkeypatch.setattr(cj, fn, lambda targets, failures=None: {})
    for mod, fn in ((finviz_universe, "read_finviz_fields"),
                    (earnings_dates, "read_earnings_dates"),
                    (earnings_context, "read_last_report_move"),
                    (earnings_context, "read_implied_context"),
                    (analyst_pass, "read_analyst_fields"),
                    (insider_capture, "read_insider_fields"),
                    (pattern_join, "read_pattern_fields"),
                    (darkpool_agg, "read_darkpool_fields"),
                    (opt_flow, "read_opt_flow_fields")):
        monkeypatch.setattr(mod, fn, lambda targets, failures=None, **kw: {})


def test_the_market_cap_price_is_the_row_s_own_price(tmp_path, monkeypatch):
    """`anchor_asof` must agree with what `build_row` stamps, or the two would
    be two answers to "what day is this row's price from". This pins that the
    price handed to `massive.get_market_cap` on a FRESH row is the row's own
    `price`, and that the row's `bars_asof` is the one `anchor_asof` predicted.
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s3.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    bars = _bars(60)
    got = {}

    _stub_run_build_readers(monkeypatch, b, ["AAA"], bars, got)
    b.run_build(max_tickers=1)
    row = sdb.get_row("AAA")
    assert b.anchor_asof(bars) == row["bars_asof"]
    assert got["price"] == row["price"] == 100.0


@pytest.mark.parametrize("why, expected", [
    ("an earlier night had it", 80.0 * B_), ("the source has it", 3.0 * B_), ("a fund", None), ("no night had it", None),
    ("that night has no close here", None), ("the row is stale", None), ("the nights cannot be read", None),
    ("a new ticker with a printed count", 42.43e6 * 100.0), ("a printed count of nothing", None), ("a note with its company's count", None),
    ("a printed count and an earlier night", 80.0 * B_), ("a fund with a printed count", None)])
def test_a_company_the_size_source_does_not_know_tonight_keeps_its_share_count(tmp_path, monkeypatch, why, expected):
    """🔴 Energy Transfer, Dillard's and Cullen/Frost had no market value on 9 of 14 nights in December 2026, while their
    listings moved to another exchange, and so were in no scan that asks for a size. Nor was Texas Capital for weeks under its
    new ticker, which no earlier night knew: it has the count we print (`listed_share.as_printed`)."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s5.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    from api.services.screener import asof_archive, finviz_universe, listed_share
    stale = why == "the row is stale"
    bars = _bars(60, end=datetime.date.today() - datetime.timedelta(days=120)) if stale else _bars(60)
    bars[-3]["c"] = 125.0                                               # that night's close; the newest is 100
    then, before, older = (int(bars[i]["t"]) for i in (-3, -5, -9))
    nights = {then: {"AAA": 100.0 * B_, "ZZZ": 1.0}, before: {"AAA": 500.0 * B_}, older: {"AAA": 900.0 * B_}}
    printed = "printed count" in why or "its company's count" in why
    if why == "no night had it" or printed and "earlier night" not in why:
        nights = {then: {"ZZZ": 1.0}}
    if why == "that night has no close here":
        nights = {19990104: {"AAA": 100.0 * B_}}
    loaded = []

    def load(session):
        loaded.append(session)
        rows = {t: {"market_cap": cap, "price": 1.0} for t, cap in nights[session].items()} | {"NONE": {"price": 1.0}}
        return asof_archive.Session(asof_archive.encode_session(session, rows, "nightly"))

    def nights_kept():
        if why == "the nights cannot be read":
            raise OSError("bucket down")
        return set(nights)

    _stub_run_build_readers(monkeypatch, b, ["AAA", "BBB"], bars, {})
    monkeypatch.setattr(asof_archive, "load", load)
    monkeypatch.setattr(asof_archive, "kept_sessions", nights_kept)
    monkeypatch.setattr(b, "_security_types", lambda: {"AAA": "ETF" if why.startswith("a fund") else "Stock", "BBB": "Stock"})
    if printed:
        monkeypatch.setattr(finviz_universe, "read_finviz_fields", lambda targets, failures=None: {
            "AAA": {"shares_outstanding": 0.0 if "of nothing" in why else 42.43e6}})
    if why == "a note with its company's count":
        monkeypatch.setattr(listed_share, "NOTES", (*listed_share.NOTES, "AAA"))
    if why == "the source has it":
        monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: {"market_cap": 3.0 * B_})
    receipt = b.run_build(max_tickers=2)
    row = sdb.get_row("AAA")
    assert row["market_cap"] == (None if expected is None else pytest.approx(expected)) and row["price"] == 100.0
    assert sdb.get_row("BBB")["price"] == 100.0 and receipt["errors"] == 0
    told = receipt["sources"].get("massive_market_cap") or {}
    assert told.get("an_earlier_night", 0) == (why in ("an earlier night had it", "a printed count and an earlier night"))
    assert told.get("the_printed_count", 0) == (why == "a new ticker with a printed count")
    assert len(loaded) == len(set(loaded)) == (0 if stale or why in ("the source has it", "the nights cannot be read") else len(nights))


@pytest.mark.parametrize("why, expected", [
    ("a split it has not taken in", 25.0), ("only an older night had it", 25.0), ("a fund", 250.0), ("the row is stale", 250.0),
    ("the splits cannot be read", 250.0), ("a split that is no split", 250.0), ("no night before it", 250.0),
    ("the night before had the new count already", 250.0),
    ("the night before had the new price already", 25.0), ("only a night with the new price is kept", 25.0),
    ("only a night with the new price is kept, and the size of the day before", 250.0), ("only nights with the new price are kept", 25.0),
    ("the source was early and the printed count is off", 250.0), ("a night known to be early is no older word", 250.0),
    ("too old a night had it", 250.0), ("the nights cannot be read", 250.0), ("that night has no close here", 250.0)])
def test_a_company_does_not_grow_tenfold_by_a_reverse_split(tmp_path, monkeypatch, why, expected):
    """🔴 Magic Empire stood at $11 million on 2026-12-17 and at $780 million on the 18th, after 1 for 100 (`listed_share.counted`).
    🔴 And SES AI at $2.3 billion instead of $114 million on 2026-12-31: the night before a split has its price already, $7.12 for
    $0.37, beside the size of the day before. Measured from that night the old count looked like another one."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s6.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    from api.services import reference_corp_actions as rca
    from api.services.screener import asof_archive, finviz_universe, listed_share
    stale = why == "the row is stale"
    bars = _bars(60, end=datetime.date.today() - datetime.timedelta(days=120)) if stale else _bars(60)
    since, split, before, *older = (int(bars[-k]["t"]) for k in range(4, 14))
    bars[-6]["c"] = bars[-7]["c"] = 80.0                    # worth $20 million the night before, $25 million at tonight's 100
    asked, opened = [], []

    def splits(first, last):
        asked.append((first, last))
        if why == "the splits cannot be read":
            raise OSError("the source is down")
        return [{"ticker": t, "execution_date": f"{str(split)[:4]}-{str(split)[4:6]}-{str(split)[6:]}", "split_to": 1,
                 "split_from": 0 if why == "a split that is no split" else 10} for t in ("AAA", "BF.B", "DDD", "EEE", "ZZZ")]

    nights = {since: 250.0, split: 250.0, before: 20.0, **dict.fromkeys(older, 0.0)}
    if why == "only an older night had it":
        nights.update({before: 0.0, older[0]: 20.0})
    elif why == "no night before it":
        nights = {since: 250.0, split: 250.0}
    elif why == "too old a night had it":
        nights.update({before: 0.0, older[b.NIGHTS_BEFORE - 1]: 25.0})
    elif why == "that night has no close here":
        nights = {since: 250.0, 19990104: 25.0}
    elif why == "the night before had the new count already":                       # at its old price of $8: worth $200 million, not 20
        nights.update({before: (20.0, 8.0, 10.0 * M_), older[0]: (200.0, 8.0, 10.0 * M_)})
    elif "the new price" in why:                                                   # at 80 already, which is that night's close here
        nights.update({before: (18.0 if "before had" in why or "day before" in why else 20.0, 80.0, 2.5 * M_)})
        nights.update({older[0]: (20.0, 8.0, 2.5 * M_)} if "before had" in why else {older[0]: (18.0, 80.0, 2.5 * M_)} if "nights with" in why else {})
    elif why == "the source was early and the printed count is off":                # 2.5 million shares tonight are right; a tenth of them is printed
        nights.update({before: (200.0, 80.0, 2.4 * M_), older[0]: (20.0, 8.0, 2.4 * M_), older[1]: (200.0, 8.0, 2.4 * M_)})
    elif why == "a night known to be early is no older word":
        nights.update({before: (20.0, 8.0, 2.4 * M_), older[0]: (200.0, 8.0, 2.4 * M_), older[1]: (20.0, 8.0, 25.0 * M_)})

    def load(session):
        opened.append(session)
        if why == "the nights cannot be read":
            raise OSError("bucket down")
        cap, price, printed = nights[session] if isinstance(nights[session], tuple) else (nights[session], 1.0, None)
        return asof_archive.Session(asof_archive.encode_session(session, {
            t: {"market_cap": cap * M_ or None, "price": price, "shares_outstanding": printed} for t in ("AAA", "BF-B", "DDD", "EEE")}, "nightly"))

    monkeypatch.setattr(asof_archive, "load", load)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(nights))
    stocks = ("AAA", "BF-B", "CCC", "DDD", "EEE")
    _stub_run_build_readers(monkeypatch, b, list(stocks), bars, {})
    monkeypatch.setattr(rca, "fetch_confirmed_splits", splits)
    monkeypatch.setattr(b, "_security_types", lambda: dict.fromkeys(stocks, "ETF" if why == "a fund" else "Stock"))
    monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: {"market_cap": 250.0 * M_})
    monkeypatch.setattr(finviz_universe, "read_finviz_fields", lambda targets, failures=None: {
        t: {"shares_outstanding": {"CCC": 2.5, "DDD": 1.0}.get(t, 0.24) * M_} for t in stocks})
    monkeypatch.setattr(b, "_read_bulk_fundamentals", lambda targets, failures=None: {
        t: {listed_share.CARRIER: {"listed_cap": (250.0 if t in ("DDD", "EEE") else 25.0) * M_, "price": 100.0, "currency": "USD", "rate": 1.0}}
        for t in stocks})
    receipt = b.run_build(max_tickers=len(stocks))
    assert receipt["errors"] == 0
    # CCC's counts agree, and of DDD the other source counts as many: more than one share class. So it does of EEE, where it is as
    # late with the split as the source: the printed count is the one the split makes
    assert [sdb.get_row(t)["market_cap"] for t in stocks] == [pytest.approx(expected * M_)] * 2 + [250.0 * M_] * 2 + [pytest.approx(expected * M_)]
    assert (receipt["sources"].get("massive_market_cap") or {}).get("counted_again", 0) == (3 if expected == 25.0 else 0)
    # one request for the whole night, and none where no count is in doubt; of the nights only those before the split, and for DDD none
    assert len(asked) == (0 if why in ("a fund", "the row is stale") else 1)
    five = [before, *older[:b.NIGHTS_BEFORE - 1]]                                   # and where the last one fits, all of them for an older word
    assert opened == 3 * {"a split it has not taken in": [before, *five], "only an older night had it": [before, older[0], *five],
                          "too old a night had it": five, "the nights cannot be read": [before], "that night has no close here": [19990104],
                          "the night before had the new count already": [before, older[0]],
                          "the night before had the new price already": [before, older[0], *five],
                          "only a night with the new price is kept": five + five, "only nights with the new price are kept": five + five,
                          "only a night with the new price is kept, and the size of the day before": five,
                          "the source was early and the printed count is off": [before, older[0], *five],
                          "a night known to be early is no older word": [before, *five]}.get(why, [])
    for first, last in asked:
        assert last <= (datetime.date.today() + datetime.timedelta(days=b.SPLITS_AHEAD)).isoformat()
        assert (datetime.date.fromisoformat(last) - datetime.date.fromisoformat(first)).days == b.SPLIT_DAYS + b.SPLITS_AHEAD


@pytest.mark.parametrize("why, expected", [
    ("the price did it", 250.0), ("nearly four times", 250.0), ("it lost four fifths", 250.0), ("a split long before", 250.0),
    ("a split announced for later", 250.0), ("five times: rather a split nobody has told of", 50.0),
    ("a split since last night", 100.0), ("a split tonight", 100.0), ("a split the next morning", 100.0), ("the splits cannot be read", 100.0),
    ("a split its chart alone has", 100.0), ("no close of that night", 100.0),
    ("last night counted otherwise", 100.0), ("last night had no size", 100.0), ("no night is kept", 100.0), ("only tonight is kept", 100.0),
    ("the nights cannot be read", 100.0), ("a fund", 100.0), ("the row is stale", 100.0)])
def test_the_size_goes_with_a_price_that_more_than_doubled(tmp_path, monkeypatch, why, expected):
    """🔴 Waton Financial rose 119% on 2026-12-29 and stood at $35 million, the size of the day before, instead of $77 million: every
    stock that more than doubled or halved in a day looked like one that had split. ⛔ And the night before a split tonight's price has
    it in already: SES AI, at $7.12 for $0.37 on 2026-12-28, was worth $132 million and not $2.5 billion."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s7.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    from api.services import reference_corp_actions as rca
    from api.services.screener import asof_archive
    bars = _bars(60, end=datetime.date.today() - datetime.timedelta(days=120)) if why == "the row is stale" else _bars(60)
    tonight, last, older = (int(bars[-k]["t"]) for k in (1, 3, 5))                 # the night between was not kept
    iso = lambda d: f"{str(d)[:4]}-{str(d)[4:6]}-{str(d)[6:]}"
    later = lambda n: int((datetime.date.fromisoformat(iso(tonight)) + datetime.timedelta(days=n)).strftime("%Y%m%d"))
    day = {"a split since last night": int(bars[-2]["t"]), "a split tonight": tonight, "a split long before": last,
           "a split the next morning": later(1), "a split announced for later": later(b.SPLITS_AHEAD + 1)}.get(why)
    price = {"nearly four times": 26.0, "it lost four fifths": 500.0, "five times: rather a split nobody has told of": 20.0}.get(why, 40.0)
    size = 2.5 * price                                                               # 2.5 million shares; tonight at $100
    then = {"last night counted otherwise": 150.0, "last night had no size": None}.get(why, size)
    nights = {tonight: size, last: then, older: 150.0 if why != "last night counted otherwise" else size}
    bars[-3]["c"] = 10 * price if why == "a split its chart alone has" else price
    if why == "no close of that night":
        nights[int(bars[-2]["t"])], last = size, int(bars[-2]["t"])
        del bars[-2]
    if why in ("no night is kept", "only tonight is kept"):
        nights = {tonight: size} if why == "only tonight is kept" else {}
    opened = []

    def load(session):
        opened.append(session)
        if why == "the nights cannot be read":
            raise OSError("bucket down")
        return asof_archive.Session(asof_archive.encode_session(session, {
            t: {"market_cap": nights[session] and nights[session] * M_, "price": price} for t in ("AAA", "BBB")}, "nightly"))

    monkeypatch.setattr(asof_archive, "load", load)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(nights))
    monkeypatch.setattr(b, "settled_session", lambda: None)                         # tonight is the newest bar's day, whatever the clock says
    _stub_run_build_readers(monkeypatch, b, ["AAA", "BBB"], bars, {})
    known = [] if why == "the splits cannot be read" else [("ZZZ", iso(last))] + ([("AAA", iso(day))] if day else [])
    monkeypatch.setattr(rca, "fetch_confirmed_splits", lambda first, last_: [
        {"ticker": t, "execution_date": d, "split_from": 10, "split_to": 1} for t, d in known if first <= d <= last_])
    monkeypatch.setattr(b, "_security_types", lambda: dict.fromkeys(("AAA", "BBB"), "ETF" if why == "a fund" else "Stock"))
    monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: (
        {"market_cap": size * M_, b.DOUBTED: 2.5 * M_ * 100.0} if t == "AAA" else {"market_cap": size * M_}))
    receipt = b.run_build(max_tickers=2)
    assert receipt["errors"] == 0
    assert [sdb.get_row(t)["market_cap"] for t in ("AAA", "BBB")] == [pytest.approx(expected * M_), size * M_]
    assert (receipt["sources"].get("massive_market_cap") or {}).get("a_day_s_move", 0) == (1 if expected == 250.0 else 0)
    # no count is printed here: a split asks for the nights before it as well (`listed_share.counted`), and the last one has its price already
    assert opened == {"a split long before": [last, older], "a split since last night": [last, last, older], "a split tonight": [last, last, older]}.get(
        why, [] if why in ("no night is kept", "only tonight is kept", "a fund", "the row is stale", "the splits cannot be read",
                           "five times: rather a split nobody has told of") else [last])


@pytest.mark.parametrize("why, expected", [("the night since had the new count", 12.5), ("the night since had the old one", 125.0), ("no night since", 125.0),
                                           ("the night since had the old one, at a tenth of the price", 125.0),
                                           ("a late night only", 125.0), ("the nights cannot be read", 125.0),
                                           ("two nights before had the old count", 12.5), ("two nights before, and a night since with the old one", 12.5),
                                           ("the last of two nights before had the new count", 125.0),
                                           ("the last two of three nights before had the new count", 125.0),
                                           ("two nights before, and three new shares for two", 187.5)])
def test_a_company_without_a_printed_count_does_not_grow_by_a_split_either(tmp_path, monkeypatch, why, expected):
    """🔴 707 Cayman stood at $2.6 million on 2026-12-29 and at $36 million on the 30th: the source had gone back to its count from before
    the split, and no count is printed for it. 🔴 Zenta stood at $79 million instead of $6.6 million on the day of its 1 for 12: no night
    since had told, and every later one would have repeated the first. ⛔ And FULC, right at $297 million, must not become $10 million
    because the source had its new count two nights early."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s8.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    from api.services import reference_corp_actions as rca
    from api.services.screener import asof_archive
    bars = _bars(60)
    bars[-3]["c"] = 8.0 if why.endswith("tenth of the price") else 80.0
    tonight, late, split, before = (int(bars[-k]["t"]) for k in (1, 2, 3, 9))
    nights = {tonight: 125.0, late: 125.0, split: 10.0 if why != "the night since had the old one" else 100.0, before: 12.5}        # 1.25 million shares before, 125,000 since
    empty = []
    if why == "no night since":
        nights = {tonight: 125.0, before: 12.5}
    elif why == "a late night only":                                                   # five nights without a size come first
        empty = [int(bars[-k]["t"]) for k in range(8, 8 - b.NIGHTS_BEFORE, -1)]
        nights.update(dict.fromkeys(empty, 0.0))
        split = empty[0]
    elif "nights before" in why:
        earlier = [int(bars[-k]["t"]) for k in ((10, 11) if "of three" in why else (10,))]
        nights = {tonight: 125.0, before: 12.5, **dict.fromkeys(earlier, 12.5)}
        nights.update({earlier[-1]: 125.0} if "the last" in why else {split: 100.0} if "a night since" in why else {})
        if "for two" in why:                                                         # 1.25 million shares at $150 before, 1.875 million at $100 since
            nights = {tonight: 125.0, split: 100.0, before: 187.5, **dict.fromkeys(earlier, 187.5)}
    old, new, then = (2, 3, 150.0) if "for two" in why else (10, 1, 1.0)
    opened = []

    def load(session):
        opened.append(session)
        if why == "the nights cannot be read" and session != before:
            raise OSError("bucket down")
        return asof_archive.Session(asof_archive.encode_session(session, {"AAA": {"market_cap": nights[session] * M_ or None, "price": then}}, "nightly"))

    monkeypatch.setattr(asof_archive, "load", load)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(nights))
    _stub_run_build_readers(monkeypatch, b, ["AAA"], bars, {})
    monkeypatch.setattr(b, "settled_session", lambda: None)
    monkeypatch.setattr(rca, "fetch_confirmed_splits", lambda first, last: [
        {"ticker": "AAA", "execution_date": f"{str(split)[:4]}-{str(split)[4:6]}-{str(split)[6:]}", "split_from": old, "split_to": new}])
    monkeypatch.setattr(b, "_security_types", lambda: {"AAA": "Stock"})
    monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: {"market_cap": 125.0 * M_})
    receipt = b.run_build(max_tickers=1)
    assert receipt["errors"] == 0 and sdb.get_row("AAA")["market_cap"] == pytest.approx(expected * M_)
    # the night before the split, an older one for a second word, and where there is none the first night since
    assert opened == ([before, before, *earlier] if "nights before" in why else
                      [before, before, *(empty or ([] if why == "no night since" else [split]))])


def test_only_the_newest_nights_are_looked_through_for_a_size(monkeypatch):
    import api.services.screener.snapshot_builder as b
    from api.services.screener import asof_archive
    loaded = []

    def load(session):
        loaded.append(session)
        return None if session % 2 else asof_archive.Session(asof_archive.encode_session(session, {"AAA": {"market_cap": float(session)}, "CTGG": {"market_cap": 15.6e9}}, "nightly"))

    monkeypatch.setattr(asof_archive, "load", load)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(range(20261101, 20261131)))
    assert b._last_sizes() == {"AAA": (20261130, 20261130.0)}                   # and never the size a note had for its company's
    assert loaded == list(range(20261130, 20261130 - b.SIZE_NIGHTS, -1))


def test_market_cap_is_handed_no_price_when_the_row_is_stale(tmp_path, monkeypatch):
    """🔴 ONE NAME, ONE MEANING. `massive.get_market_cap` prefers the provider's
    CURRENT `market_cap` field and falls back to `shares x the price WE hand
    it`. On a stale row those two paths publish different quantities under one
    column name — one dated today, one dated a June bar — and nothing on the
    row tells them apart. Handing it no price collapses that to a single
    meaning: the provider's current figure, or honestly absent.

    ⭐ THE CONTROL IS THE TEST ABOVE: identical wiring, a FRESH last bar, and
    the price IS handed over. The bar date is the only difference.
    """
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s4.db"))
    import api.services.screener.snapshot_db as sdb
    import api.services.screener.snapshot_builder as b
    importlib.reload(sdb)
    importlib.reload(b)
    old = datetime.date.today() - datetime.timedelta(days=120)
    bars = _bars(60, end=old)
    got = {}

    _stub_run_build_readers(monkeypatch, b, ["AAA"], bars, got)
    b.run_build(max_tickers=1)
    row = sdb.get_row("AAA")
    assert got["price"] is None
    # The row itself is untouched: price and date still published.
    assert row["price"] == 100.0
    assert row["bars_asof"] == str(bars[-1]["t"])


# ── the conjunction starters ────────────────────────────────────────────────
def test_every_starter_screen_is_executable():
    """⛔ A STARTER THAT REFERENCES A DEAD KEY IS A BROKEN PROMISE a member finds
    before we do. Every filter key must exist, every operator must be legal for
    that key's type, and every view must be real."""
    from api.services.screener import saved_screens, filters
    starters = saved_screens.starters()
    assert starters
    ids = [s["id"] for s in starters]
    assert len(ids) == len(set(ids)), "duplicate starter id"
    for s in starters:
        spec = s["spec"]
        assert s["name"] and spec["view"] in filters.VIEWS, s["id"]
        for f in spec["filters"]:
            key = f["key"]
            assert filters.field(key), (s["id"], key)
            assert filters.is_valid_op(key, f["op"]), (s["id"], key, f["op"])
        sort_key = (spec.get("sort") or {}).get("key")
        if sort_key:
            assert filters.field(sort_key) or sort_key in ("market_cap",), \
                (s["id"], sort_key)


def test_a_candle_type_starter_queries_the_match_set_not_the_rendered_head():
    """⛔ Candle Type filters `candle_matches`, which is DELIMITER-WRAPPED so
    `contains` is an exact-token test. A starter carrying a bare key would match
    `inverted-hammer` when it meant `hammer` — or nothing at all."""
    from api.services.screener import saved_screens, candle_catalog
    for s in saved_screens.candle_starters():
        for f in s["spec"]["filters"]:
            if f["key"] == "candle_type":
                assert f["op"] == "contains", s["id"]
                assert f["value"].startswith(candle_catalog.MATCH_SEP), s["id"]
                assert f["value"].endswith(candle_catalog.MATCH_SEP), s["id"]
                inner = f["value"].strip(candle_catalog.MATCH_SEP)
                assert inner in candle_catalog.BY_KEY, (s["id"], inner)


def test_starters_only_name_values_the_classifiers_can_actually_emit():
    """⛔ A starter pinned to a label nothing produces returns nothing FOREVER,
    and is indistinguishable from a quiet market. Every enum value is checked
    against the registry that emits it."""
    from api.services.screener import saved_screens, candle_catalog, bar_character
    ok = {
        "bar_character": set(bar_character.BY_KEY),
        "candle_weekly": set(candle_catalog.BY_KEY),
        "candle_monthly": set(candle_catalog.BY_KEY),
        "candle_recent": set(candle_catalog.RELATION_KEYS),
        "candle_trend": {"up", "down", "neutral", "unknown"},
        "candle_recent_status": {"provisional", "opened-with", "opened-against",
                                 "opened-flat"},
    }
    for s in saved_screens.starters():
        for f in s["spec"]["filters"]:
            allowed = ok.get(f["key"])
            if allowed and f["op"] == "eq":
                assert f["value"] in allowed, (s["id"], f["key"], f["value"])
