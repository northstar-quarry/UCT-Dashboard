"""Task 9 — builder wiring: setup_score + the four context maps into the
nightly build.

Two rails:
  * the bar-consumer disjointness rail (new ground: the five bar consumers
    ``update()`` unconditionally, so a key overlap is a silent clobber, not a
    crash or a duplicate)
  * the wiring proof: `build_row` merges `context_row` and runs
    `setup_score.compute`; `run_build` reads all four context maps once and
    threads the per-ticker merge through.
"""


def test_bar_consumers_write_disjoint_key_sets():
    bars = [{"o": 100.0, "h": 100.5, "l": 99.5, "c": 100.0, "v": 1000}] * 60
    from api.services.screener import technicals, candles, setup_score
    sets = {
        "compute_technicals": set(technicals.compute_technicals(bars)),
        "ath_fields": set(technicals.ath_fields(bars)),
        "single_candle": set(candles.single_candle(bars)),
        "multi_candle": set(candles.multi_candle(bars)),
        "setup_score": set(setup_score.compute(bars)),
    }
    names = sorted(sets)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            overlap = sets[a] & sets[b]
            assert not overlap, f"{a} and {b} both write {sorted(overlap)}"


def test_build_row_merges_context_and_scores(monkeypatch):
    from api.services.screener import snapshot_builder
    # 260 bars: `dist_ath_pct` needs at least a year of history (audit
    # 2026-10-15 #2), so a 60-bar fixture would read "ath_fields did not run".
    bars = [{"o": 100.0, "h": 100.5, "l": 99.5, "c": 100.0, "v": 1000}] * 260
    row = snapshot_builder.build_row(
        "T", bars, None, None,
        context_row={"stage2": True, "in_uct20": False, "index_sp500": True})
    assert row["stage2"] is True and row["index_sp500"] is True
    assert row["candle_score"] is not None        # setup_score ran
    assert row["dist_ath_pct"] is not None        # ath_fields ran


def test_run_build_passes_context_through(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    from api.services.screener import snapshot_builder as sb, snapshot_db
    bars = [(20250101 + i, 100.0, 100.5, 99.5, 100.0, 1000) for i in range(60)]
    monkeypatch.setattr(sb, "_load_universe", lambda: ["AAA"])
    import api.services.bars_sqlite as bs
    monkeypatch.setattr(bs, "get_bars", lambda t, tf, n: bars)
    monkeypatch.setattr(sb, "_read_rs_map", lambda: {})
    monkeypatch.setattr(sb, "_read_bulk_fundamentals", lambda t, failures=None: {})
    monkeypatch.setattr(sb, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(sb, "_read_fundamentals",
                        lambda t, price=None, failures=None: {})
    monkeypatch.setattr(sb, "_read_spy_closes", lambda: [])
    from api.services.screener import context_joins as cj
    monkeypatch.setattr(cj, "read_breadth_flags",
                        lambda targets, failures=None: {"AAA": {"stage2": True}})
    for fn in ("read_uct20", "read_index_flags", "read_etf_flags"):
        monkeypatch.setattr(cj, fn, lambda targets, failures=None: {})
    out = sb.run_build(max_tickers=1)
    assert out["built"] == 1
    assert snapshot_db.get_row("AAA")["stage2"] == 1


def _one_way(step, n=300, ago=0):
    """`n` sessions of a price that goes `step` a day the same way, a record volume on the last, which was `ago` days ago."""
    import datetime
    last = datetime.date.today() - datetime.timedelta(days=ago)
    return [{"t": int((last - datetime.timedelta(days=n - 1 - i)).strftime("%Y%m%d")), "o": p, "h": p * 1.002, "l": p * 0.998, "c": p,
             "v": 9e6 if i == n - 1 else 1e6} for i, p in ((i, 100.0 * step ** i) for i in range(n))]


def test_a_name_the_breadth_page_does_not_look_at_has_its_stage_from_its_own_bars():
    """The breadth page looks at 2,620 of the Screener's 11,900 names. The others were "not in Stage 2" and "not in Stage 4"
    because nobody had looked (Stryker, American Electric Power, 1,100 more stocks in Stage 4)."""
    from api.services.screener import snapshot_builder as sb

    def flags(bars, said=None):
        row = sb.build_row("AAA", bars, None, None, context_row=said)
        return tuple(None if row[c] is None else int(row[c]) for c in ("stage2", "stage4", "hvc_52w"))
    assert flags(_one_way(1.003)) == (1, 0, 1)
    assert flags(_one_way(0.997)) == (0, 1, 0)
    # what the breadth page says of a name it looked at stands (its prices are adjusted for dividends)
    assert flags(_one_way(1.003), {"stage2": False, "stage4": False, "hvc_52w": False}) == (0, 0, 0)
    assert flags(_one_way(1.003), {"stage2": False}) == (0, 0, 1)
    # the flags say the list's date: a stock that has not traded for two months has none
    assert flags(_one_way(1.003, ago=60)) == (None, None, None)
    # fewer bars than the rule needs: no answer, never a "no"
    assert flags(_one_way(1.003, 150))[:2] == (None, None)


def test_a_price_series_that_contradicts_itself_gives_no_stage(monkeypatch):
    from api.services.screener import snapshot_builder as sb, technicals
    monkeypatch.setattr(technicals, "seam_withheld_columns", lambda bars: {"pct_vs_sma200"})
    monkeypatch.setattr(technicals, "series_contradicts_itself", lambda bars: (True, 20250301))
    row = sb.build_row("AAA", _one_way(1.003), None, None)
    assert row["price"] is not None and row["stage2"] is None and row["stage4"] is None and row["hvc_52w"] is None
