"""One price grain everywhere (2026-12-13): the write door stores every new row at the store's grain, a one-time pass
re-grains what was stored before it (BARS_REGRAIN 0 | dry | 1 | undo, on bars-api and the worker), and a device pack
never carries a 5th decimal. The rows are the sweeps' own (12-12/13): IRAB-WS 0.270001, FFR 0.43615 against the vendor's
0.4361, OTGAW 0.30995 against 0.31 and a volume of 925.276412. A real bars.db."""
import inspect
import json
import logging
from datetime import date

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_regrain as rg, bars_sqlite as bs
from api.services import bars_vendor_check as vc, ffseed, ffseed_format as fmt
from tests.test_bars_night_fill import AT, NIGHT, env, ts  # noqa: F401 -- fixture
from tests.test_history_rev_corrections import store  # noqa: F401 -- fixture

T = ts(10, 0)
RAW = {
    ("IRAB-WS", "60"): (0.2525, 0.270001, 0.2501, 0.26, 18100),
    ("FFR", "D"): (0.43615, 0.44, 0.43, 0.43615, 1000),
    ("OTGAW", "5"): (0.30995, 0.31, 0.30995, 0.30995, 925.276412),
    ("ZZW", "W"): (12.345671, 12.5, 12.2, 12.4, 70),
}
GRAINED = {
    ("IRAB-WS", "60"): (0.2525, 0.27, 0.2501, 0.26, 18100),
    ("FFR", "D"): (0.4361, 0.44, 0.43, 0.4361, 1000),
    ("OTGAW", "5"): (0.31, 0.31, 0.31, 0.31, 925),
    ("ZZW", "W"): (12.3457, 12.5, 12.2, 12.4, 70),
}
CLEAN = (10.0, 10.5, 9.5, 10.25, 1000)


def key(tf):
    return {"D": 20261001, "W": 20261002, "60": ts(10, 30)}.get(tf, T)


def raw(sym, tf, rows):
    """Rows as the store kept them before the grain (written past the write door, as they were)."""
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows])
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): rows[0][0]}, changed_from={(sym, tf): rows[0][0]})
        c.commit()


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def hist(sym, tf):
    return bs.series_meta(sym, tf)["history_rev"]


@pytest.fixture
def rgn(env, monkeypatch):
    s, _v = env
    for k, v in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_REGRAIN", "1")):
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(vc, "REST", 0.0)
    for (sym, tf), r in RAW.items():
        raw(sym, tf, [(key(tf), r)])
    raw("AAA", "5", [(T + i * 300, CLEAN) for i in range(5)])
    return s


def run(night=NIGHT):
    return rg.run(night, clock=lambda: AT)


# ── 1. the write door ──────────────────────────────────────────────────────────────────────────────────────────────

def test_put_bars_stores_a_new_row_at_the_grain(store):
    bs.put_bars("AAA", "5", [{"t": T, "o": 0.270001, "h": 0.43615, "l": 0.2501, "c": 0.30995, "v": 925}])
    assert held("AAA", "5")[T] == (0.27, 0.4361, 0.2501, 0.31, 925)


def test_put_bars_many_stores_a_new_row_at_the_grain(store):
    """The live feed's door (the sweep of 2026-12-10: 28.836561 as received)."""
    bs.put_bars_many("5", {"BBB": [{"t": T, "o": 28.840049, "h": 28.870001, "l": 28.819999, "c": 28.836561, "v": 5.7}]})
    assert held("BBB", "5")[T] == (28.84, 28.87, 28.82, 28.8366, 5)


def test_replace_ticker_tf_rows_stores_a_new_row_at_the_grain(store):
    bs.replace_ticker_tf_rows("CCC", "5", [{"t": T, "o": 1.234567, "h": 1.30001, "l": 1.2, "c": 1.25, "v": 3}])
    assert held("CCC", "5")[T] == (1.2346, 1.3, 1.2, 1.25, 3)


def test_a_price_already_at_the_grain_is_exactly_itself(store):
    """Upgrade only: a real 4-decimal price never moves (CVX W 143.045, DHR M 232.345, a sub-penny 0.0001)."""
    bs.put_bars("DDD", "D", [{"t": "2026-10-01", "o": 0.9427, "h": 232.345, "l": 0.0001, "c": 143.045, "v": 10}],
                date_tf=True)
    assert held("DDD", "D")[20261001] == (0.9427, 232.345, 0.0001, 143.045, 10)


def test_a_re_read_that_only_restates_a_stored_row_is_still_no_change(store):
    """#5200 holds: the door's grain is what the restatement rule compares, so the stored row and history stay."""
    k = key("60")
    raw("IRAB-WS", "60", [(k, RAW[("IRAB-WS", "60")])])
    h0 = hist("IRAB-WS", "60")
    o, h, l, c, v = RAW[("IRAB-WS", "60")]
    assert bs.put_bars("IRAB-WS", "60", [{"t": k, "o": o, "h": h, "l": l, "c": c, "v": v}]) == 1
    assert held("IRAB-WS", "60")[k] == RAW[("IRAB-WS", "60")] and hist("IRAB-WS", "60") == h0


@pytest.mark.parametrize("row,off", [
    ((0.2525, 0.270001, 0.2501, 0.26, 18100), True), ((0.31, 0.31, 0.31, 0.31, 925.276412), True),
    ((0.43615, 0.44, 0.43, 0.44, 1), True), ((0.4361, 0.44, 0.43, 0.44, 1), False), ((10, 11, 9, 10, 5), False),
    ((None, 1.0, 1.0, 1.0, 1), False), ((143.045, 232.345, 0.0001, 143.045, 0), False),
])
def test_what_off_the_grain_is(row, off):
    assert bs.off_grain(*row) is off


# ── 2. the re-grain ────────────────────────────────────────────────────────────────────────────────────────────────

def test_dry_counts_per_timeframe_and_names_the_largest_changes_and_writes_nothing(rgn, monkeypatch, caplog):
    monkeypatch.setenv("BARS_REGRAIN", "dry")
    before = {k: held(*k) for k in RAW}
    revs = {k: hist(*k) for k in RAW}
    with caplog.at_level(logging.WARNING, logger=rg.__name__):
        out = run()
    assert out["ended"] == "done" and out["done"]
    assert {k: held(*k) for k in RAW} == before and {k: hist(*k) for k in RAW} == revs
    assert out["total"]["rows"] == 4 and out["total"]["written"] == 0 and out["total"]["series"] == 4
    assert {tf: n for tf, n in out["per_tf"].items() if n} == {"60": 1, "D": 1, "5": 1, "W": 1}
    assert [(x["sym"], x["tf"]) for x in out["top"]] == [("OTGAW", "5"), ("FFR", "D"), ("IRAB-WS", "60"), ("ZZW", "W")]
    assert out["top"][0]["old"][0] == 0.30995 and out["top"][0]["new"][0] == 0.31   # 0.0161%: the largest share
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("[regrain] (dry) {"))
    assert json.loads(line[len("[regrain] (dry) "):])["per_tf"]["W"] == 1


def test_on_every_row_past_the_grain_becomes_its_grain_and_nothing_else_moves(rgn):
    revs = {k: hist(*k) for k in RAW}
    clean = (held("AAA", "5"), hist("AAA", "5"), bs.series_meta("AAA", "5")["rev"])
    out = run()
    assert out["ended"] == "done" and out["total"]["written"] == 4 and out["total"]["raced"] == 0
    for k, want in GRAINED.items():
        assert held(*k)[key(k[1])] == want, k
        assert hist(*k) > revs[k], f"{k}: a held copy is replaced"
    assert (held("AAA", "5"), hist("AAA", "5"), bs.series_meta("AAA", "5")["rev"]) == clean
    assert run(NIGHT + 1)["total"]["written"] == 4 and rg.due(AT) is None, "done: nothing again"


def test_a_series_moves_its_history_once_however_many_transactions_it_takes(rgn, monkeypatch):
    monkeypatch.setattr(rg, "BATCH", 2)
    raw("MANY", "1", [(T + i * 60, (0.270001, 0.270001, 0.270001, 0.270001, 5)) for i in range(5)])
    moves = []
    real_bump = bs.bump_series_revs

    def bump(c, keys, **kw):                                 # (bump_history_once makes its one move through it too)
        if kw.get("history"):
            moves.extend(sorted({(str(t), str(tf)) for t, tf in keys}))
        return real_bump(c, keys, **kw)
    monkeypatch.setattr(bs, "bump_series_revs", bump)
    out = run()
    assert out["total"]["written"] == 9
    assert sorted(moves) == sorted([("MANY", "1"), *RAW]), "each changed series: one history move"
    assert set(held("MANY", "1").values()) == {(0.27, 0.27, 0.27, 0.27, 5)}


def test_a_row_a_split_repair_wrote_and_can_still_undo_is_left(rgn):
    c = bs._conn()
    with bs._WRITE_LOCK:
        for ddl in bs._UNDO_DDL:
            c.execute(ddl)
        c.execute("INSERT INTO split_heal_undo (ticker, tf, healed_at_ms, ts) VALUES ('OTGAW', '5', 1, ?)", (T,))
        c.execute("INSERT INTO split_heal_undo_log (ticker, tf, healed_at_ms, rescale, rows) VALUES ('OTGAW','5',1,'[]',1)")
        c.commit()
    out = run()
    assert held("OTGAW", "5")[T] == RAW[("OTGAW", "5")] and out["total"]["repair_held"] == 1
    assert held("FFR", "D")[20261001] == GRAINED[("FFR", "D")]
    with bs._WRITE_LOCK:
        c.execute("UPDATE split_heal_undo_log SET reverted_at_ms=2")
        c.commit()
    rg._save_state(rg._fresh_state("on"))                    # a new pass (as deleting the state file starts one)
    assert run(NIGHT + 1)["total"]["written"] == 1 and held("OTGAW", "5")[T] == GRAINED[("OTGAW", "5")]


def test_a_ticker_whose_split_the_split_check_has_not_finished_is_left(rgn, tmp_path):
    (tmp_path / "split_auto.json").write_text(json.dumps({"tickers": {"FFR": {"state": "waiting"}}}))
    out = run()
    assert out["total"]["split_pending"] == 1 and held("FFR", "D")[20261001] == RAW[("FFR", "D")]
    assert held("OTGAW", "5")[T] == GRAINED[("OTGAW", "5")]


def test_a_row_whose_price_would_round_to_nothing_is_left(rgn):
    raw("TINY", "5", [(T, (0.00003, 0.00003, 0.00003, 0.00003, 1))])
    out = run()
    assert out["total"]["zero"] == 1 and held("TINY", "5")[T] == (0.00003, 0.00003, 0.00003, 0.00003, 1)


def test_a_row_with_a_sub_penny_price_is_left_as_it_is_and_counted(rgn):
    """Production's first dry pass (12-14): its TOP change was AAGC 5m 0.00035 -> 0.0003, 14.3% of the price, a
    visible candle change. Any price below $0.01 keeps its stored digits; a row at a cent or more is still re-grained."""
    aagc = (0.00035, 0.0004, 0.00035, 0.0004, 1000)
    mixed = (0.012345, 0.012345, 0.0099, 0.012345, 10)          # ONE price below a cent is enough
    cent = (0.010001, 0.01, 0.01, 0.01, 10)                     # at a cent: re-grained as any other row
    raw("AAGC", "5", [(T, aagc), (T + 300, mixed), (T + 600, cent)])
    out = run()
    assert out["total"]["subpenny"] == 2 and out["total"]["zero"] == 0
    assert held("AAGC", "5")[T] == aagc and held("AAGC", "5")[T + 300] == mixed
    assert held("AAGC", "5")[T + 600] == (0.01, 0.01, 0.01, 0.01, 10)
    assert out["total"]["written"] == 5 and not [x for x in out["top"] if x["pct"] > 0.5], out["top"]


def test_the_pass_resumes_from_its_cursor_within_a_cap_a_night(rgn, monkeypatch):
    monkeypatch.setenv("BARS_REGRAIN_CAP", "1")
    first = run()
    assert first["ended"] == "tonight's rows are spent" and not first["done"]
    assert first["cursor"] == "FFR" and first["tonight"]["written"] == 1          # FFR is the first ticker with a row
    assert rg.due(AT) is None, "once a night"
    nights = [run(NIGHT + n) for n in range(1, 6)]
    assert nights[-1]["done"] and nights[-1]["total"]["written"] == 4
    assert all(held(*k)[key(k[1])] == want for k, want in GRAINED.items())


def test_it_stops_outside_quiet_hours(rgn):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    out = rg.run(NIGHT, clock=lambda: datetime(2026, 12, 11, 10, 0, tzinfo=ZoneInfo("America/New_York")))
    assert out["ended"] == "out of time" and out["total"]["written"] == 0


def test_undo_puts_back_every_row_still_as_written_once(rgn, monkeypatch):
    run()
    h1 = {k: hist(*k) for k in RAW}
    bs.put_bars("FFR", "D", [{"t": "2026-10-01", "o": 0.45, "h": 0.46, "l": 0.43, "c": 0.45, "v": 900}], date_tf=True)
    monkeypatch.setenv("BARS_REGRAIN", "undo")
    out = run(NIGHT + 1)
    assert out["total"]["written"] == 3, "FFR was written since: it stays"
    for k in RAW:
        if k != ("FFR", "D"):
            assert held(*k)[key(k[1])] == RAW[k] and hist(*k) > h1[k], k
    assert held("FFR", "D")[20261001] == (0.45, 0.46, 0.43, 0.45, 900)
    assert rg.undo() == 0


def test_the_switch_reads(monkeypatch):
    for v, want in (("", "off"), ("0", "off"), ("dry", "dry"), ("1", "on"), ("undo", "undo"), ("x", "off")):
        monkeypatch.setenv("BARS_REGRAIN", v)
        assert rg.mode() == want
    monkeypatch.setenv("BARS_REGRAIN", "0")
    assert rg.run(NIGHT) == {"refused": "BARS_REGRAIN is off"}


# ── 3. where it runs ───────────────────────────────────────────────────────────────────────────────────────────────

def test_bars_api_runs_it_from_the_settle_loop_beside_the_15m_repair(rgn):
    src = inspect.getsource(bls._settle_loop)
    assert src.index("_f15.run(") < src.index("_regrain.due(") < src.index("_regrain.run(")
    assert rg.due(AT) == NIGHT
    run()
    assert rg.due(AT) is None


def test_the_worker_runs_it_before_its_packs_are_built(rgn, monkeypatch):
    src = inspect.getsource(ffseed._nightly)
    assert src.index("finish_first()") < src.index("bars_regrain.before_build(asof)") < src.index("build_and_publish(")
    out = rg.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT)
    assert out["tier"] == "worker" and out["total"]["written"] == 4
    assert rg.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None, "once a night"
    monkeypatch.setenv("BARS_REGRAIN", "0")
    assert rg.before_build(date(2026, 12, 11), now=AT, clock=lambda: AT) is None


# ── 4. the pack ────────────────────────────────────────────────────────────────────────────────────────────────────

def _one(px, tf="D"):
    pb = fmt.PackBuilder(tf, asof="2026-10-01", build="B", depth=10)
    t = "2026-10-01" if tf == "D" else T
    return pb.add_served("X", [{"t": t, "o": px, "h": px, "l": px, "c": px, "v": 5}])


@pytest.mark.parametrize("px", [0.270001, 0.30995, 0.43615, 28.836561])
def test_a_pack_never_carries_a_price_past_the_grain(px):
    with pytest.raises(fmt.OffGrainError):
        _one(px)
    with pytest.raises(fmt.OffGrainError):
        _one(px, "5")


@pytest.mark.parametrize("px", [0.27, 0.31, 0.4361, 0.0001, 143.045, 3162.05, 12])
def test_a_pack_carries_every_price_at_the_grain(px):
    assert _one(px)["pscale"] <= 10 ** bars_fetch.PRICE_DP


def test_the_packs_grain_is_the_stores():
    assert fmt.max_price_scale() == 10 ** bars_fetch.PRICE_DP
    assert not issubclass(fmt.OffGrainError, fmt.InexactError), "never shortened: newer rows would not help"


def test_the_build_leaves_the_symbol_out_of_that_timeframe_and_counts_it():
    asof = date(2026, 11, 18)
    rows = {"AAA": [{"t": "2026-11-18", "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7}],
            "OTGAW": [{"t": "2026-11-18", "o": 0.31, "h": 0.31, "l": 0.30995, "c": 0.31, "v": 7}]}

    def read(sym, tf, count):
        return rows[sym], len(rows[sym])
    data, st = ffseed.build_tf("D", ["AAA", "OTGAW"], asof, "B1", depth=200, read=read, complete=lambda s, tf: True)
    assert st["off_grain"] == 1 and st["inexact"] == 0
    assert set(fmt.read_trailer(data)["symbols"]) == {"AAA"}
