"""Today's 15m / 30m / 60m of a stream-covered ticker are made of bars-api's own 5m, never the worker's capture (2026-12-28).

THE DEFECT, measured on production 2026-12-28. The worker reads a series once a session, so the newest 15m / 30m / 60m
row it ships was caught while forming; bars-api merges its store every 20 minutes and planted that short row on tickers
whose 5m it keeps whole itself (PLUG's first hour 14.6M shares, 23.2M in its own 5m rows, five hours after it closed).
THE RULE (DATA_SYNC_MERGE_OWN_TODAY, dark; data_sync, the block above OWN_TODAY_TFS): such a row is merged only where it
is the bar made of our own 5m; from the first that is not, the rest of that series' rows of today wait for the close.
Real stores, the real merge, through `apply_delta` with a fake bucket.
"""
from __future__ import annotations

import io
import sqlite3
import tarfile
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf
from api.services import bars_live_store as bls
from api.services import data_sync as ds

FLAG = "DATA_SYNC_MERGE_OWN_TODAY"
ET = ZoneInfo("America/New_York")


def _t(h, m=0, d=28):
    return int(datetime(2026, 12, d, h, m, tzinfo=ET).timestamp())


OPEN, NOON = _t(9, 30), _t(12, 2)
FRI = _t(15, 30, 24)


def _five(lo, hi, base=100.0, vol=1_000):
    """[(ts, o, h, l, c, v)]: a 5m row for every slot of [lo, hi), each its own prices."""
    out = []
    for i, t in enumerate(range(lo, hi, 300)):
        px = round(base + i * 0.1, 2)
        out.append((t, px, round(px + 0.3, 2), round(px - 0.2, 2), round(px + 0.1, 2), vol + i))
    return out


def _made(tf, five):
    """The bars the store makes of those 5m rows (`bars_fetch._resample_derived`, the 15m first)."""
    d = [dict(zip(("t", "o", "h", "l", "c", "v"), r)) for r in five]
    rows = bf._resample_derived("15", d)
    rows = rows if tf == "15" else bf._resample_derived(tf, rows)
    return [(int(b["t"]), b["o"], b["h"], b["l"], b["c"], int(b["v"])) for b in rows]


def _short(r, share=0.6):
    """The same bar caught while it was forming: its open, less range, fewer shares."""
    t, o, h, lo, c, v = r
    return (t, o, round((o + h) / 2, 4), round((o + lo) / 2, 4), o, int(v * share))


class World:
    def __init__(self, tmp, sq):
        self.tmp, self.sq, self.objects, self.n = tmp, sq, {}, 0

    def put(self, sym, tf, rows):
        c = self.sq._conn()
        c.executemany("INSERT OR REPLACE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                      [(sym, tf, *r) for r in rows])
        c.commit()

    def rows(self, sym, tf):
        c = sqlite3.connect(self.sq._DB_PATH)
        try:
            return [tuple(r) for r in c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts",
                                                (sym, tf))]
        finally:
            c.close()

    def snapshot(self, name, series):
        """What the worker ships: {(sym, tf): rows} as a store file of its own."""
        p = self.tmp / name
        p.unlink(missing_ok=True)
        c = sqlite3.connect(p)
        c.execute(self.sq.ohlcv_ddl())
        c.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                      [(s, tf, *r) for (s, tf), rows in series.items() for r in rows])
        c.commit()
        c.close()
        return p

    def ship(self, series, arc="delta.db", prefix=None):
        self.n += 1
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            tar.add(self.snapshot("ship.db", series), arcname=arc)
        self.objects[f"{prefix or ds._DELTA_PREFIX}{self.n}.tar.gz"] = buf.getvalue()
        return str(self.n)

    def merge(self, series):
        assert ds.apply_delta(self.ship(series)) is True

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.objects[Key]), "ContentLength": len(self.objects[Key])}


@pytest.fixture
def w(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    from api.services import intraday_split_heal
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(ds, "_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(ds, "_verify_snapshot_db", lambda p: True)
    monkeypatch.setattr(ds, "_bucket", lambda: "b")
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [])
    monkeypatch.setenv(FLAG, "1")
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    world = World(tmp_path, sq)
    monkeypatch.setattr(ds, "_client", lambda: world)
    _cover("PLUG")
    _at(monkeypatch, NOON)
    yield world
    bls._reset_for_tests()
    sq.bump_db_epoch()


def _cover(*syms):
    bls._covered5.update(syms)
    bls._state["last_push_mono"] = bls._now_mono()


def _at(monkeypatch, now):
    real = ds._wait_for_own_today
    real = getattr(real, "real", real)

    def at(src):
        return real(src, now)
    at.real = real
    monkeypatch.setattr(ds, "_wait_for_own_today", at)


MORNING = _five(OPEN, _t(12))                             # PLUG's 5m on bars-api, whole from the stream
HOURS, QUARTERS = _made("60", MORNING), _made("15", MORNING)


# ── the defect, and the fix ──────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("how", ["0", "dry", "1"])
def test_the_workers_capture_of_a_forming_hour_is_planted_only_with_the_switch_off(w, monkeypatch, how):
    monkeypatch.setenv(FLAG, how)
    w.put("PLUG", "5", MORNING)
    w.merge({("PLUG", "60"): [_short(HOURS[0])], ("PLUG", "30"): [_short(_made("30", MORNING)[1])],
             ("PLUG", "15"): [_short(QUARTERS[2])]})
    for tf in ("15", "30", "60"):
        assert len(w.rows("PLUG", tf)) == (0 if how == "1" else 1), tf


def test_whole_bars_land_and_the_first_that_is_not_ours_stops_its_series(w):
    """A later row on top of a gap would never be filled: a read rebuilds from the newest stored bucket on."""
    w.put("PLUG", "5", MORNING)
    theirs = list(QUARTERS)
    theirs[3] = (*theirs[3][:5], theirs[3][5] + 3)        # the vendor's own 15m: three odd-lot shares more
    w.merge({("PLUG", "15"): theirs, ("PLUG", "60"): HOURS[:2]})
    assert w.rows("PLUG", "15") == QUARTERS[:3] and w.rows("PLUG", "60") == HOURS[:2]


@pytest.mark.parametrize("field", range(1, 6))
def test_every_field_must_be_ours(w, field):
    w.put("PLUG", "5", MORNING)
    r = list(QUARTERS[0])
    r[field] += (0.01, -0.01, 0.01, 0.01, 1)[field - 1]
    w.merge({("PLUG", "15"): [tuple(r)]})
    assert w.rows("PLUG", "15") == []


def test_a_bar_still_forming_waits_though_it_is_ours_so_far(w):
    late = MORNING + _five(_t(12), _t(12, 5), 130.0)
    w.put("PLUG", "5", late)
    w.merge({("PLUG", "15"): QUARTERS[-1:] + _made("15", late)[-1:]})
    assert w.rows("PLUG", "15") == QUARTERS[-1:]


def test_the_half_hour_bars_of_the_60m_grid_are_judged_over_their_own_half_hour(w, monkeypatch):
    """60m 09:00 is 09:00-09:30 and 15:30 is 15:30-16:00: judged over an hour they would never be ours."""
    five = _five(_t(9), _t(18))
    w.put("PLUG", "5", five)
    _at(monkeypatch, _t(18, 2))
    hours = _made("60", five)
    assert {_t(9), _t(15, 30)} <= {r[0] for r in hours}
    w.merge({("PLUG", "60"): hours})
    assert w.rows("PLUG", "60") == hours


def test_our_short_row_is_still_mended_by_a_whole_one_and_ours_is_never_moved_off_our_5m(w):
    before = _five(FRI - 86_400 * 3, FRI)                 # common earlier rows: the merge's own proof of one price basis
    w.put("PLUG", "5", MORNING)
    w.put("PLUG", "15", _made("15", before) + [QUARTERS[0], _short(QUARTERS[1])])
    more = (*QUARTERS[0][:5], QUARTERS[0][5] + 3)
    w.merge({("PLUG", "15"): _made("15", before) + QUARTERS[:2]})
    assert w.rows("PLUG", "15")[-2:] == QUARTERS[:2], "the merge's correction, by its own rule"
    w.merge({("PLUG", "15"): _made("15", before) + [more, QUARTERS[1]]})
    assert w.rows("PLUG", "15")[-2:] == QUARTERS[:2], "three shares more is not ours: before, it replaced our bar"


# ── what waited comes back ───────────────────────────────────────────────────────────────────────────────────────────

def test_what_waited_is_merged_once_the_session_closes_though_the_worker_ships_the_same_rows(w, monkeypatch):
    """The fingerprint of an unchanged pair must not bury it: the night's settle rebuilds only a series that is held."""
    w.put("PLUG", "5", MORNING)
    ship = {("PLUG", "60"): [_short(HOURS[0])], ("PLUG", "D"): [(20261224, 1, 2, 0.5, 1.5, 10)]}
    w.merge(ship)
    _at(monkeypatch, _t(19, 59))
    w.merge(ship)
    assert w.rows("PLUG", "60") == []
    _at(monkeypatch, _t(20, 0))
    w.merge(ship)
    assert w.rows("PLUG", "60") == [_short(HOURS[0])]


def test_a_pair_with_nothing_but_waiting_rows_is_not_merged_again_and_again(w, monkeypatch):
    seen, real = [], ds._merge_pair
    monkeypatch.setattr(ds, "_merge_pair", lambda c, t, tf: seen.append((t, tf)) or real(c, t, tf))
    w.put("PLUG", "5", MORNING)
    old = _made("60", _five(FRI, FRI + 1800))
    for share in (0.3, 0.4, 0.5):                         # the worker's row moves in every delta
        w.merge({("PLUG", "60"): old + [_short(HOURS[0], share)]})
    assert seen == [("PLUG", "60")] and w.rows("PLUG", "60") == old


# ── what stays exactly as it was ─────────────────────────────────────────────────────────────────────────────────────

SHIP = {("PLUG", "1"): _five(OPEN, OPEN + 600)[:1], ("PLUG", "5"): [_short(MORNING[-1])],
        ("PLUG", "D"): [(20261228, 5.0, 6.0, 4.0, 5.5, 77)], ("PLUG", "15"): _made("15", _five(FRI, FRI + 1800)),
        ("GPRO", "15"): [_short(QUARTERS[0])], ("GPRO", "60"): [_short(HOURS[0])]}


def test_uncovered_tickers_1m_5m_the_daily_and_earlier_days_are_merged_as_before(w):
    w.put("PLUG", "5", MORNING[:-1])
    w.put("GPRO", "5", MORNING)
    w.merge(SHIP)
    for (s, tf), rows in SHIP.items():
        assert w.rows(s, tf)[-len(rows):] == rows, (s, tf)
    assert not bls._urgent_set, "and asking who is covered queued no repair"


@pytest.mark.parametrize("why", ["silent stream", "no live store", "a follower", "after the close", "weekend", "holiday"])
def test_with_no_proof_of_our_own_5m_or_no_session_every_row_is_merged(w, monkeypatch, why):
    w.put("PLUG", "5", MORNING)
    day = {"weekend": 27, "holiday": 25}.get(why, 28)
    if why == "silent stream":
        bls._state["last_push_mono"] -= bls.STREAM_ALIVE_S + 1
    elif why == "no live store":                          # (the web pod: the flag may be set, no ticker is covered in it)
        bls._covered5.clear()
    elif why == "a follower":
        monkeypatch.setattr(bls, "_view", SimpleNamespace(stream_alive=lambda: True))
    _at(monkeypatch, _t(20, 1) if why == "after the close" else _t(12, 2, day))
    row = (_t(10, 30, day), 1.0, 2.0, 0.5, 1.5, 9)
    w.merge({("PLUG", "60"): [row]})
    assert w.rows("PLUG", "60") == [row]


def test_a_store_carrying_its_own_rows_into_a_new_file_keeps_every_one(w, tmp_path):
    """`adopt_clustered_store` (and the worker's boot swap) merge this store's OWN rows with the same function."""
    w.put("PLUG", "5", MORNING)
    old = w.snapshot("old.db", {("PLUG", "60"): [_short(HOURS[0])], ("PLUG", "D"): [(20261224, 1, 2, 0.5, 1.5, 10)]})
    new = w.snapshot("new.db", {("PLUG", "D"): [(20261224, 1, 2, 0.5, 1.5, 10)]})
    assert ds._merge_ohlcv_from(str(old), str(new)) == 1


def test_the_daily_base_is_judged_as_a_delta_is(w):
    w.put("PLUG", "5", MORNING)
    ts = w.ship({("PLUG", "15"): [QUARTERS[0], _short(QUARTERS[1])]}, arc="bars.db", prefix=ds._SNAPSHOT_PREFIX)
    assert ds.merge_snapshot(ts) is True and w.rows("PLUG", "15") == QUARTERS[:1]


def test_a_failure_merges_the_copy_as_it_came(w, monkeypatch, caplog):
    w.put("PLUG", "5", MORNING)
    monkeypatch.setattr(ds, "_OWN_TODAY_SQL", "SELECT nope(?)")
    w.merge({("PLUG", "60"): [_short(HOURS[0])]})
    assert len(w.rows("PLUG", "60")) == 1 and "merged as before" in caplog.text


# ── dry ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_dry_counts_what_1_would_hold_back_and_changes_neither_store_nor_copy(w, monkeypatch, caplog):
    monkeypatch.setenv(FLAG, "dry")
    w.put("PLUG", "5", MORNING)
    w.put("PLUG", "30", _made("30", MORNING)[:1])
    more = (*QUARTERS[1][:5], QUARTERS[1][5] + 3)
    ship = {("PLUG", "15"): [QUARTERS[0], more, QUARTERS[2]], ("PLUG", "60"): [_short(HOURS[0]), (_t(11, 30), 1, 1, 1, 1, 1)],
            ("PLUG", "30"): [_short(_made("30", MORNING)[0])]}
    src = w.snapshot("copy.db", ship)
    raw = src.read_bytes()
    got = ds._wait_for_own_today(str(src))
    assert src.read_bytes() == raw
    assert got["covered"] == 1 and got["tfs"] == {
        "15": {"rows": 3, "wait": 2, "new": 2, "forming": 0, "short": 0, "over": 1,
               "series": 1, "larger": 1, "larger_past_rounding": 0},
        "30": {"rows": 1, "wait": 1, "new": 0, "forming": 0, "short": 1, "over": 0,
               "series": 1, "larger": 0, "larger_past_rounding": 0},
        "60": {"rows": 2, "wait": 2, "new": 2, "forming": 1, "short": 1, "over": 0,
               "series": 1, "larger": 0, "larger_past_rounding": 0}}
    assert got["top"] == [["PLUG", "60", "09:30", _short(HOURS[0])[5], HOURS[0][5]]]
    assert got["top_over"] == [["PLUG", "15", "09:45", more[5], QUARTERS[1][5]]]
    w.merge(ship)
    assert len(w.rows("PLUG", "15")) == 3 and "today's own bars (dry)" in caplog.text
    monkeypatch.delenv(FLAG)
    assert ds.own_today_mode() == "off" and ds._wait_for_own_today(str(src)) is None, "off unless set"


@pytest.mark.parametrize("how", ["dry", "1"])
def test_the_line_shows_where_our_own_5m_is_the_short_one(w, monkeypatch, caplog, how):
    """The rule's cost, by design: our 5m lost prints, so the worker's truer bar waits, and its series with it."""
    monkeypatch.setenv(FLAG, how)
    _cover("GPRO", "NVDA")
    w.put("PLUG", "5", [r for r in MORNING if r[0] != _t(10, 10)])          # one whole 5m row lost
    w.put("NVDA", "5", MORNING)
    over = [(*r[:5], r[5] + 1 + i) for i, r in enumerate(QUARTERS)]         # odd lots: 1 to 10 shares a bar
    ship = {("PLUG", "15"): QUARTERS, ("NVDA", "15"): over, ("GPRO", "15"): QUARTERS[:1]}     # GPRO: no 5m of ours at all
    src = w.snapshot("copy.db", ship)
    got = ds._wait_for_own_today(str(src))
    fifteen = {k: got["tfs"]["15"][k] for k in ("rows", "wait", "over", "series", "larger", "larger_past_rounding")}
    assert fifteen == {"rows": 21, "wait": 8 + 10 + 1, "over": 1 + 10 + 1, "series": 3, "larger": 3, "larger_past_rounding": 2}
    lost = next(r for r in MORNING if r[0] == _t(10, 10))[5]
    assert got["top_over"][:2] == [["GPRO", "15", "09:30", QUARTERS[0][5], None],
                                   ["PLUG", "15", "10:00", QUARTERS[2][5], QUARTERS[2][5] - lost]]
    assert [r[0] for r in got["top_over"][2:]] == ["NVDA"] * 8 and got["top_over"][2][2] == "11:45", "the largest ten"
    assert "top_over" in caplog.text and f"({'on' if how == '1' else 'dry'})" in caplog.text


def test_the_live_store_is_never_written_by_the_step_itself(w):
    """Only the downloaded copy is: the live store is attached read-only."""
    w.put("PLUG", "5", MORNING)
    w.put("PLUG", "15", [_short(QUARTERS[0])])
    dump = lambda: list(sqlite3.connect(w.sq._DB_PATH).iterdump())  # noqa: E731
    before, src = dump(), w.snapshot("copy.db", {("PLUG", "15"): [_short(QUARTERS[0], 0.8)]})
    assert ds._wait_for_own_today(str(src))["tfs"]["15"]["wait"] == 1 and dump() == before
    left = sqlite3.connect(src)
    assert left.execute("SELECT COUNT(*) FROM ohlcv").fetchone()[0] == 0
    left.close()


def test_the_step_cannot_write_the_live_store_whatever_its_statements_say(w, monkeypatch, caplog):
    """Two store-writer censuses (test_contract_stamp, test_bar_contract) leave this function out because the live store is
    attached read-only: a statement that writes it, run by the step on its own connection, is refused."""
    w.put("PLUG", "5", MORNING)
    monkeypatch.setattr(ds, "_OWN_TODAY_SQL", "DELETE FROM live.ohlcv WHERE ts >= ?")
    w.merge({("PLUG", "60"): [_short(HOURS[0])]})
    assert w.rows("PLUG", "5") == MORNING and "readonly database" in caplog.text
    assert len(w.rows("PLUG", "60")) == 1, "and the copy is merged as it came"
