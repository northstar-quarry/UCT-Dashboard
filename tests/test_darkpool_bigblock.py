"""Dark Pool %ADV big-block alerts — pct math, absolute + %ADV floors, per-day dedup."""
import re
import sqlite3

import pytest

from api import darkpool_bigblock as bb


def test_pct_adv_math():
    # 100k shares ($4M / $40) against 1M avg daily shares = 10%.
    assert bb.pct_adv(4_000_000, 40.0, 1_000_000) == pytest.approx(10.0)
    # guards → None when a factor can't support the ratio.
    assert bb.pct_adv(4_000_000, 0, 1_000_000) is None
    assert bb.pct_adv(4_000_000, 40.0, 0) is None
    assert bb.pct_adv(0, 40.0, 1_000_000) is None
    assert bb.pct_adv(None, None, None) is None


@pytest.fixture
def temp_db(tmp_path, monkeypatch):
    db = str(tmp_path / "dp.db")
    monkeypatch.setattr(bb, "_conn", lambda: sqlite3.connect(db))
    monkeypatch.setattr(bb, "_is_etf", lambda tk: False)  # no ETFs unless a test overrides
    return db


def _fake_daily_stats(avg50_by_ticker):
    def _f(tk):
        return {"avg50": avg50_by_ticker.get((tk or "").upper(), 0.0), "close": 0.0}
    return _f


def _patch_stats(monkeypatch, avg50_by_ticker):
    import api.darkpool_eod as eod
    monkeypatch.setattr(eod, "_daily_stats", _fake_daily_stats(avg50_by_ticker))


def test_evaluate_floor_and_adv(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    _patch_stats(monkeypatch, {"AAA": 1_000_000, "BBB": 1_000_000, "CCC": 100_000_000})
    prints = [
        ("AAA", 6_000_000, 40.0, "2026-08-14"),   # 150k sh / 1M   = 15%  → fire
        ("BBB", 4_000_000, 400.0, "2026-08-14"),  # 10k sh / 1M    = 1%   → below 5%, skip
        ("CCC", 5_000_000, 50.0, "2026-08-14"),   # 100k sh / 100M = 0.1% → skip
        ("DDD", 3_000_000, 30.0, "2026-08-14"),   # below the $4M floor   → skip
    ]
    events = bb._evaluate(prints)
    assert {e["ticker"] for e in events} == {"AAA"}
    assert events[0]["pct_adv"] == pytest.approx(15.0)


def test_evaluate_dedup_and_bigger(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    _patch_stats(monkeypatch, {"AAA": 1_000_000})
    d = "2026-08-14"
    assert len(bb._evaluate([("AAA", 6_000_000, 40.0, d)])) == 1   # first cross fires
    assert bb._evaluate([("AAA", 6_000_000, 40.0, d)]) == []       # same size → no re-alert
    assert bb._evaluate([("AAA", 5_000_000, 40.0, d)]) == []       # smaller → no re-alert
    assert len(bb._evaluate([("AAA", 9_000_000, 40.0, d)])) == 1   # strictly bigger → re-alert
    # new day, same ticker → fires again (dedup is per (date, ticker)).
    assert len(bb._evaluate([("AAA", 6_000_000, 40.0, "2026-08-15")])) == 1


def test_etf_gating_bond_out_heavy_index_in(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_EQUITY_ONLY", "0")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_ETF_MIN_NOTIONAL", "100e6")
    _patch_stats(monkeypatch, {"SPAB": 10_000_000, "VUG": 2_000_000,
                               "VOO": 5_000_000, "BIRK": 2_000_000})
    monkeypatch.setattr(bb, "_is_etf", lambda tk: tk.upper() in {"SPAB", "VUG", "VOO"})
    monkeypatch.setattr(bb, "_is_bond_etf", lambda tk: tk.upper() == "SPAB")
    d = "2026-08-14"
    prints = [
        ("SPAB", 200_000_000, 25.0, d),   # bond ETF → excluded even though heavy
        ("VUG",   57_000_000, 89.0, d),   # non-bond ETF < $100M → excluded
        ("VOO",  402_000_000, 713.0, d),  # non-bond ETF ≥ $100M → INCLUDED
        ("BIRK",  41_000_000, 39.0, d),   # equity → included
    ]
    assert {e["ticker"] for e in bb._evaluate(prints)} == {"VOO", "BIRK"}


def test_is_bond_etf_is_network_free():
    for b in ("SPAB", "USHY", "BNDX", "JPST", "MBB", "JAAA", "IGLB", "JMUB", "VTEB", "VCLT"):
        assert bb._is_bond_etf(b) is True, b
    for nb in ("VOO", "GLD", "SPY", "EFV", "VUG"):  # ETFs, but not bond
        assert bb._is_bond_etf(nb) is False, nb


def test_evaluate_max_pct_ceiling(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MAX_PCT_ADV", "400")
    # Thin-ticker artifact: tiny avg vol → absurd %ADV, must be dropped.
    _patch_stats(monkeypatch, {"DYNC": 10_000, "REAL": 1_000_000})
    d = "2026-08-14"
    prints = [
        ("DYNC", 4_400_000, 34.0, d),   # 129k sh / 10k avg = 1294% → artifact, skip
        ("REAL", 6_000_000, 40.0, d),   # 150k sh / 1M avg = 15% → fires
    ]
    assert {e["ticker"] for e in bb._evaluate(prints)} == {"REAL"}


def test_is_etf_is_network_free():
    # Known dark-pool ETFs are caught by the static set with NO FMP call — the
    # resilience fix (FMP-only + fail-open let a wall of ETFs through once).
    for etf in ("SPYG", "VUG", "VTV", "JAAA", "MBB", "EFV", "SCZ", "USHY", "BNDX", "XLC"):
        assert bb._is_etf(etf) is True, etf
    # Real equities are not flagged (fall through to aggregator/FMP → False).
    for eq in ("ACN", "CRWD", "GE", "UAL"):
        assert bb._is_etf(eq) is False, eq


def test_disabled_short_circuits(monkeypatch):
    monkeypatch.delenv("DARKPOOL_BIGBLOCK_ENABLED", raising=False)
    assert bb.refresh_from_today() == {"ok": False, "reason": "disabled"}


# ── embed builder (pure, no I/O) ───────────────────────────────────────────
def _ev(ticker, notional, price, pct, is_etf=False):
    return {"ticker": ticker, "notional": notional, "price": price,
            "pct_adv": pct, "is_etf": is_etf}


def test_embed_ranks_tiers_and_splits_etfs():
    events = [
        _ev("VOO", 1.05e9, 700.65, 19, is_etf=True),
        _ev("IQMM", 320e6, 100.10, 174),
        _ev("BZ", 14.7e6, 15.78, 26),
        _ev("CMS", 48.3e6, 69.83, 19),
    ]
    embed = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")
    d = embed["description"]
    # Headline counts single stocks only, ETF excluded, standout = top %ADV.
    assert "3 single-stock blocks" in d and "standout IQMM" in d
    # All three size-relative tiers present, in order.
    assert d.index("Exceptional") < d.index("Heavy") < d.index("Notable")
    # ETF is bucketed out of the single-stock tiers into its own section.
    assert "Broad ETF / index" in d
    assert d.index("IQMM") < d.index("Broad ETF")  # stocks before the ETF block
    # Stripe carries the TOP TIER present (IQMM at 174% ADV → Exceptional), not a
    # fixed gold on every post.
    assert embed["color"] == bb._RED


def test_embed_star_marks_record_prints_only():
    events = [_ev("IQMM", 320e6, 100.10, 174), _ev("BZ", 14.7e6, 15.78, 26)]
    # IQMM at/above its stored record → ★; BZ below its record → no ★.
    embed = bb._build_embed(events, {"IQMM": 300e6, "BZ": 50e6},
                            "2026-08-20T19:12:00+00:00")
    # Match the TABLE ROW (leads with %ADV), not the headline that also names the
    # standout ticker.
    rows = [l for l in embed["description"].splitlines()
            if re.match(r"\s*\d+%\s", l)]
    iqmm = next(l for l in rows if " IQMM " in l)
    bz = next(l for l in rows if " BZ " in l)
    assert iqmm.rstrip().endswith("★")
    assert not bz.rstrip().endswith("★")


def test_embed_rolls_notable_up_instead_of_tabling_it():
    events = [_ev(f"T{i:02d}", 5e6, 40.0, 20 - (i % 10)) for i in range(20)]
    embed = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")
    d = embed["description"]
    # 20 sub-25% blocks are reference, not signal: one summary line, no table.
    assert "20 blocks" in d and "[open the dashboard" in d
    assert "```" not in d          # no code block at all when only Notable fired
    assert embed["color"] == bb._GREY
    assert len(d) <= 4096


def test_embed_caps_exceptional_and_heavy_and_reports_overflow():
    """The old builder capped Notable and ETF but left Exceptional and Heavy
    UNCAPPED, then hard-sliced the description at [:4096] — a silent mid-table
    chop on a heavy tape. Both are capped now and the remainder is disclosed."""
    events = ([_ev(f"X{i:02d}", 50e6, 40.0, 150 + i) for i in range(14)]
              + [_ev(f"H{i:02d}", 20e6, 40.0, 30 + i) for i in range(15)])
    d = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")["description"]
    assert "+4 more Exceptional" in d          # 14 - cap 10
    assert "+7 more Heavy" in d                # 15 - cap 8
    assert len(d) <= 4096


def test_embed_header_row_aligns_with_data_rows():
    """Each column is floored at its header label, so HEADER and data stay in
    step even when every value is shorter than its title."""
    d = bb._build_embed([_ev("BZ", 14.7e6, 15.78, 26)], {},
                        "2026-08-20T19:12:00+00:00")["description"]
    rows = [l for l in d.splitlines() if l and not l.startswith(("`", "*", "\u26a0", "\U0001f534",
                                                                "\U0001f7e0", "\u26aa", "\U0001f535"))]
    head = next(l for l in rows if "TICKER" in l)
    data = next(l for l in rows if " BZ " in l)
    assert head.index("TICKER") == data.index("BZ")
    assert head.index("WHERE") == data.index("$15.78")   # the $ is part of the cell


def test_embed_all_etf_headline_falls_back():
    events = [_ev("VOO", 1.05e9, 700.65, 19, is_etf=True),
              _ev("IVV", 1.05e9, 765.86, 19, is_etf=True)]
    d = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")["description"]
    # No single stocks → headline speaks to the ETF blocks instead of "0 stocks".
    assert "single-stock" not in d
    assert "broad etf / index block" in d.lower()


# ── coalescing (one embed per window) ──────────────────────────────────────
def _capture_posts(monkeypatch):
    """Stub the Discord post + record lookup so a flush 'succeeds' without network.

    Stubs BOTH surfaces: the flush renders a PNG card and falls back to the text
    embed only if rendering raises, so a test that stubbed one would silently let
    the other reach the network."""
    posts = []

    def _fake_card(png, caption):
        posts.append({"png": png, "caption": caption})
        return True

    def _fake_post(embed):
        posts.append(embed)
        return True

    monkeypatch.setattr(bb, "_post_card", _fake_card)
    monkeypatch.setattr(bb, "_post_embed", _fake_post)
    import api.darkpool_records as dr
    monkeypatch.setattr(dr, "record_notionals", lambda *a, **k: {})
    return posts


def _queue(monkeypatch, ticker, d="2026-08-20"):
    # notional 6e6 @ $40 vs 750k avg50 shares = 20% ADV → clears the 5% floor.
    _patch_stats(monkeypatch, {ticker: 750_000})
    bb._evaluate([(ticker, 6_000_000, 40.0, d)])


def test_coalesce_holds_within_window_then_force(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_COALESCE_MIN", "15")
    posts = _capture_posts(monkeypatch)

    _queue(monkeypatch, "AAA")
    assert bb._flush_due() == 1          # no prior post → first block flushes promptly
    assert len(posts) == 1

    _queue(monkeypatch, "BBB")
    assert bb._flush_due() == 0          # inside the 15-min window → held, not posted
    assert len(posts) == 1

    assert bb._flush_due(force=True) == 1  # a manual/forced flush posts the held block
    assert len(posts) == 2
    assert bb._flush_due(force=True) == 0  # nothing pending now


def test_coalesce_flushes_once_window_elapses(temp_db, monkeypatch):
    from datetime import datetime, timedelta, timezone
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_COALESCE_MIN", "15")
    posts = _capture_posts(monkeypatch)

    _queue(monkeypatch, "AAA")
    assert bb._flush_due() == 1
    # backdate the last post to 20 min ago → the window has now elapsed
    old = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    c = bb._conn()
    c.execute("UPDATE darkpool_bigblock_alerts SET posted_at=? WHERE ticker='AAA'", (old,))
    c.commit()
    c.close()

    _queue(monkeypatch, "BBB")
    assert bb._flush_due() == 1          # elapsed >= window → posts without force
    assert len(posts) == 2


def test_migration_marks_preexisting_rows_posted(tmp_path, monkeypatch):
    # A pre-coalescing DB has the OLD 6-column schema with rows already alerted today.
    # After the migration they must count as POSTED, or the first flush would dump the
    # whole day's history as one catch-up embed.
    db = str(tmp_path / "old.db")
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE darkpool_bigblock_alerts (date TEXT NOT NULL, "
              "ticker TEXT NOT NULL, notional REAL NOT NULL, pct_adv REAL, price REAL, "
              "alerted_at TEXT, PRIMARY KEY (date, ticker))")
    c.execute("INSERT INTO darkpool_bigblock_alerts VALUES "
              "('2026-08-20','AAA',6e6,20,40.0,'2026-08-20T18:00:00+00:00')")
    c.execute("INSERT INTO darkpool_bigblock_alerts VALUES "
              "('2026-08-20','BBB',6e6,15,40.0,'2026-08-20T18:05:00+00:00')")
    c.commit()
    c.close()
    monkeypatch.setattr(bb, "_conn", lambda: sqlite3.connect(db))
    monkeypatch.setattr(bb, "_is_etf", lambda tk: False)
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_COALESCE_MIN", "15")
    posts = _capture_posts(monkeypatch)

    bb._ensure_table()                    # runs the migration + backfill
    assert bb._flush_due(force=True) == 0  # pre-existing rows are posted → nothing dumps
    assert posts == []


def test_coalesce_zero_posts_every_poll(temp_db, monkeypatch):
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6")
    monkeypatch.setenv("DARKPOOL_BIGBLOCK_COALESCE_MIN", "0")  # legacy: no batching
    posts = _capture_posts(monkeypatch)

    _queue(monkeypatch, "AAA")
    assert bb._flush_due() == 1
    _queue(monkeypatch, "BBB")
    assert bb._flush_due() == 1          # window=0 → each poll posts immediately
    assert len(posts) == 2


# ── where a block printed: clock parsing, context, formatting ─────────────
def test_parse_clock_handles_12_hour_text_and_rejects_junk():
    assert bb.parse_clock("4:00:01 PM") == 16 * 60
    assert bb.parse_clock("9:30:23 AM") == 9 * 60 + 30
    assert bb.parse_clock("12:00:00 AM") == 0          # midnight, not noon
    assert bb.parse_clock("12:00:00 PM") == 12 * 60    # noon, not midnight
    assert bb.parse_clock("16:00:01") == 16 * 60       # 24-hour fallback
    assert bb.parse_clock("") is None
    assert bb.parse_clock(None) is None
    assert bb.parse_clock("not a time") is None


def test_parse_clock_beats_the_lexicographic_trap():
    """SQL MIN()/MAX() on the raw 12-hour text column is WRONG: as strings,
    "10:09:36 AM" > "9:30:23 AM", so MIN returns the later time. Parsed, the
    order is right. This is why no window figure may aggregate the raw column."""
    a, b = "10:09:36 AM", "9:30:23 AM"
    assert min(a, b) == a                               # the string trap
    assert bb.parse_clock(b) < bb.parse_clock(a)        # the truth


def _ctx_db(tmp_path, monkeypatch, rows):
    db = str(tmp_path / "ctx.db")
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE darkpool_today (ticker TEXT, price REAL, "
              "timestamp TEXT, notional REAL, date TEXT)")
    c.executemany("INSERT INTO darkpool_today VALUES (?,?,?,?,?)", rows)
    c.commit()
    c.close()
    monkeypatch.setattr(bb, "_conn", lambda: sqlite3.connect(db))
    return db


def test_print_context_price_range_window_and_close_share(tmp_path, monkeypatch):
    _ctx_db(tmp_path, monkeypatch, [
        # ODFL: 3 prints, ONE price, all at/after the close → rebalance fingerprint.
        ("ODFL", 168.94, "4:00:00 PM", 500e6, "12/18/2026"),
        ("ODFL", 168.94, "4:16:00 PM", 300e6, "12/18/2026"),
        ("ODFL", 168.94, "4:32:00 PM", 177e6, "12/18/2026"),
        # CVS: spread through the session, only a slice at the close.
        ("CVS", 78.35, "11:24:00 AM", 150e6, "12/18/2026"),
        ("CVS", 79.01, "4:29:00 PM", 50e6, "12/18/2026"),
    ])
    ctx = bb.print_context("darkpool_today", "12/18/2026")
    o = ctx["ODFL"]
    assert (o["lo"], o["hi"], o["prints"]) == (168.94, 168.94, 3)
    assert (o["t0"], o["t1"]) == (16 * 60, 16 * 60 + 32)
    assert o["close_pct"] == 100.0
    c = ctx["CVS"]
    assert (c["lo"], c["hi"]) == (78.35, 79.01)
    assert c["t0"] == 11 * 60 + 24
    assert c["close_pct"] == 25.0          # 50 of 200


def test_print_context_filters_to_requested_tickers(tmp_path, monkeypatch):
    _ctx_db(tmp_path, monkeypatch, [
        ("AAA", 10.0, "4:00:00 PM", 1e6, "12/18/2026"),
        ("BBB", 20.0, "4:00:00 PM", 1e6, "12/18/2026"),
    ])
    assert set(bb.print_context("darkpool_today", "12/18/2026", ["aaa"])) == {"AAA"}


def test_fmt_where_single_range_and_flat_cross():
    # The $ reads as a PRICE, not a count — members take these as support and
    # resistance levels, and a bare 168.94 beside "18 prints" was ambiguous.
    assert bb._fmt_where({"lo": 168.94, "hi": 168.94, "prints": 18}) == "$168.94 x18"
    assert bb._fmt_where({"lo": 168.94, "hi": 168.94, "prints": 1}) == "$168.94"
    assert bb._fmt_where({"lo": 350.57, "hi": 352.90, "prints": 42}) == "$350.57-$352.90"
    # no context → fall back to the single stored print price
    assert bb._fmt_where({"price": 20.30}) == "$20.30"
    assert bb._fmt_where({}) == ""
    # both ends carry it, matching the EOD card's PRICE ZONE column
    assert bb._fmt_where({"lo": 1234.5, "hi": 1240.0, "prints": 3}).count("$") == 2


def test_fmt_window():
    assert bb._fmt_window({"t0": 16 * 60, "t1": 16 * 60 + 32}) == "16:00-16:32"
    assert bb._fmt_window({}) == ""


def test_embed_tags_close_prints_and_calls_the_rebalance():
    """When most of the tape crossed at/after the close the card has to say so:
    that is mechanics, not a footprint."""
    events = [_ev(f"R{i:02d}", 50e6, 40.0, 150) for i in range(5)]
    for e in events:
        e.update(lo=40.0, hi=40.0, prints=9, t0=16 * 60, t1=16 * 60 + 30,
                 close_pct=100.0)
    d = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")["description"]
    assert "at/after the 16:00 close" in d
    assert "Index rebalance, not accumulation." in d
    assert "5 at a single price" in d
    assert " close" in d                 # the per-row tag


def test_embed_does_not_cry_rebalance_on_ordinary_intraday_tape():
    events = [_ev(f"R{i:02d}", 50e6, 40.0, 150) for i in range(5)]
    for e in events:
        e.update(lo=39.0, hi=41.0, prints=9, t0=10 * 60, t1=15 * 60, close_pct=4.0)
    d = bb._build_embed(events, {}, "2026-08-20T19:12:00+00:00")["description"]
    assert "Index rebalance" not in d
    assert "close" not in d


def test_embed_colour_walks_down_the_tiers():
    mk = lambda pct, etf=False: _ev("AA", 50e6, 40.0, pct, is_etf=etf)  # noqa: E731
    col = lambda ev: bb._build_embed([ev], {}, "2026-08-20T19:12:00+00:00")["color"]
    assert col(mk(150)) == bb._RED
    assert col(mk(50)) == bb._ORANGE
    assert col(mk(10)) == bb._GREY
    assert col(mk(150, etf=True)) == bb._BLUE


def test_embed_footer_no_longer_reprints_the_legend():
    """The ≥5%-of-ADV / ★ legend reprinted on every post; it is pinned now."""
    emb = bb._build_embed([_ev("BZ", 14.7e6, 15.78, 26)], {},
                          "2026-08-20T19:12:00+00:00")
    assert emb["footer"]["text"] == "UCT Intelligence \u00b7 Dark Pool"
    assert "50-day" not in emb["footer"]["text"]


def _table_rows(desc):
    inb, out = False, []
    for line in desc.splitlines():
        if line.startswith("```"):
            inb = not inb
            continue
        if inb:
            out.append(line)
    return out


def test_rows_fit_one_line_in_discord():
    """REGRESSION, PR #5638 test post: at ~54 chars the trailing ★ wrapped onto
    its own line in the embed, on every starred row. The budget is 46."""
    events = [_ev("BRK.B", 2.55e9, 576.18, 150), _ev("ODFL", 977e6, 168.94, 246)]
    for e, (lo, hi, n) in zip(events, [(566.62, 576.18, 9), (168.94, 168.94, 18)]):
        e.update(lo=lo, hi=hi, prints=n, t0=960, t1=992, close_pct=100.0)
    d = bb._build_embed(events, {"BRK.B": 1e6, "ODFL": 1e6},
                        "2026-08-20T19:12:00+00:00")["description"]
    rows = _table_rows(d)
    assert rows, "expected a rendered table"
    assert max(len(r) for r in rows) <= 46


def test_dashboard_link_lands_on_the_dark_pool_tab():
    assert bb._dashboard_url().endswith("/options-flow?view=darkpool")


# ── the card is a PNG, so the TEXT has to carry the tickers ────────────────
# Discord search indexes message content and never the pixels of an attachment.
# Moving from a monospace embed to a rendered card silently cost ticker search;
# these guard the line that buys it back.
def test_search_line_dedupes_and_skips_blanks():
    from api.darkpool_eod import ticker_search_line
    assert ticker_search_line([]) == ""
    assert ticker_search_line([None, "  ", ""]) == ""
    assert ticker_search_line(["hlt", "HLT", None, " gm "]) == "-# HLT GM"


def test_search_line_trims_to_budget_and_discloses_the_tail():
    from api.darkpool_eod import ticker_search_line
    line = ticker_search_line([f"T{i:03d}" for i in range(300)])
    assert len(line) < 1100                      # fits Discord's content cap
    assert "+120 more, searchable on the dashboard" in line
    assert "T000" in line and "T299" not in line  # rank order, head kept


def test_card_caption_carries_every_ticker_for_search():
    events = [_ev("VOO", 1.05e9, 700.65, 19, is_etf=True),
              _ev("IQMM", 320e6, 100.10, 174),
              _ev("MCHP", 977e6, 63.60, 94),
              _ev("TINY", 1e6, 5.00, 3)]
    _png, caption = bb.build_card(events, {})
    for t in ("VOO", "IQMM", "MCHP", "TINY"):
        assert t in caption, f"{t} is unsearchable: not in the message text"


def test_card_renders_a_real_png():
    _png, _ = bb.build_card([_ev("IQMM", 320e6, 100.10, 174)], {})
    assert _png[:8] == b"\x89PNG\r\n\x1a\n"


def _names(entries):
    return [e.get("ticker") for e in entries]


def test_card_draws_the_blocks_even_when_every_one_is_under_25pct_adv():
    """⛔ THE 12/29 BUG. The alert fires at 5% ADV but the card only DREW names at
    or above 25%, so a poll of nothing but Notable blocks posted a header, the
    line "+1 below 25% ADV · $205M", and a blank panel. V $205M, ECHO $60.5M and
    METAM $45.6M each shipped that way. A card with no rows is never correct."""
    shown, _ranked, tail = bb.pick_for_card([_ev("V", 205e6, 330.00, 12)])
    assert _names(shown) == ["V"], "a $205M dark block was folded into a footnote"
    assert tail == [], "nothing was hidden, so nothing should be disclosed"


def test_card_fills_its_empty_slots_from_notable_then_discloses_the_rest():
    events = [_ev("IQMM", 320e6, 100.10, 174)] + [
        _ev(f"N{i}", (9 - i) * 1e7, 20.0, 20 - i) for i in range(8)]
    shown, _ranked, tail = bb.pick_for_card(events)
    assert len(shown) == bb._CARD_MAX
    assert _names(shown)[0] == "IQMM", "the loud name still leads"
    # The 5 highest-%ADV notables fill the rest, in rank order.
    assert _names(shown)[1:] == ["N0", "N1", "N2", "N3", "N4"]
    assert tail == ["+3 below 25% ADV · $90.0M"], tail


def test_card_footer_counts_what_was_not_drawn_not_what_a_tier_holds():
    """4 loud + 3 ETFs is 7 names and the card draws 6, so one ETF is dropped.
    The old count (`len(loud) - len(loud[:4]) + len(etfs) - len(etfs[:3])`) read
    that as +0 and told the reader nothing was missing."""
    events = [_ev(f"L{i}", 5e8, 50.0, 200 - i) for i in range(4)] + \
             [_ev(f"E{i}", 4e8, 60.0, 90 - i, is_etf=True) for i in range(3)]
    shown, _ranked, tail = bb.pick_for_card(events)
    assert len(shown) == 6
    assert tail == ["+1 more at or above 25% ADV"], tail


def test_card_files_a_hidden_sub_25pct_etf_under_below_not_above():
    events = [_ev(f"L{i}", 5e8, 50.0, 200 - i) for i in range(4)] + \
             [_ev("ETFA", 4e8, 60.0, 90, is_etf=True),
              _ev("ETFB", 3e8, 60.0, 40, is_etf=True),
              _ev("ETFC", 2e8, 60.0, 8, is_etf=True)]
    _shown, _ranked, tail = bb.pick_for_card(events)
    assert tail == ["+1 below 25% ADV · $200M"], tail


def test_card_selection_does_not_mutate_the_events_it_is_given():
    events = [_ev("V", 205e6, 330.00, 12), _ev("VOO", 1e9, 700.0, 19, is_etf=True)]
    before = [dict(e) for e in events]
    bb.pick_for_card(events)
    assert events == before
