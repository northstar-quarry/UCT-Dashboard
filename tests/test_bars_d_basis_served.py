"""The worker's old dailies on another scale, taken from the rows members are served (bars_d_basis_served, 2026-12-29).
A real bars.db. Shapes from the sweep of that day: a flat stretch and then a ramp (O, LH), prices squeezed to four decimals
(GAB x0.0035, CRESY), sessions the vendor does not hold (everything before 2003-09-10)."""
import inspect
import json
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import bars_corrections, bars_fetch as bf, bars_d_basis_repair as db, bars_d_basis_served as ds, bars_rebuild
from api.services import bars_regrain as rg, bars_sqlite as bs, bars_vendor_check as vc, ffseed, ffseed_served as door
from tests.test_bars_d_basis_repair import held, put
from tests.test_history_rev_corrections import store  # noqa: F401 -- fixture

DAYS = [int(d.strftime("%Y%m%d")) for d in (date(2025, 5, 1) + timedelta(n) for n in range(70))
        if d.weekday() < 5 and d != date(2025, 5, 26)]
SERVED = {t: (20.0 + i, 21.5 + i, 19.25 + i, 20.75 + i, 1000 + i) for i, t in enumerate(DAYS)}
STRETCH = DAYS[2:32]
FIRST_VENDOR = DAYS[12]                                             # the vendor holds nothing before this session
RAMP = {t: 0.1 + 0.08 * (i + 1) for i, t in enumerate(STRETCH[-8:])}      # eight sessions, each at its own scale
ENTRY = [STRETCH[0], STRETCH[-1], len(STRETCH), SERVED[STRETCH[0]][3], SERVED[STRETCH[-1]][3]]


def scaled(t, k):
    o, h, lo, c, v = SERVED[t]
    return (*(round(x * k, 4) for x in (o, h, lo, c)), int(v / k))


def seed(sym="OLDX", **other):
    rows = {t: scaled(t, RAMP.get(t, 0.0035)) if t in STRETCH else SERVED[t] for t in DAYS}
    rows.update({int(k[1:]): v for k, v in other.items()})
    put(sym, sorted((t, r) for t, r in rows.items() if r is not None))
    return held(sym)


@pytest.fixture
def env(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setenv(ds.ENV, "1")
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    monkeypatch.setattr(rg, "_split_pending", lambda: set())
    monkeypatch.setattr(bars_rebuild, "active", lambda t: False)
    monkeypatch.setattr(bars_corrections, "entries_for", lambda *a: {})
    monkeypatch.setattr(ds, "listed", lambda: {"OLDX": ENTRY})
    return monkeypatch


def run(served=None, vendor=None, reads=None, night=20261230):
    def take(sym):
        if reads is not None:
            reads.append(sym)
        return dict(SERVED) if served is None else served
    v = {t: r[:4] for t, r in SERVED.items() if t >= FIRST_VENDOR} if vendor is None else vendor
    return ds.run(night, clock=lambda: datetime(2026, 12, 30, 21, 0), served=take, sleep=lambda s: None,
                  vendor=lambda sym, lo, hi: None if v == "unread" else {t: r for t, r in v.items() if lo <= t <= hi})


def test_the_whole_stretch_takes_the_served_bars_ramp_and_prevendor_sessions_included(env):
    seed()
    before = bs.series_meta("OLDX", "D")["history_rev"]
    out = run()
    assert held("OLDX") == SERVED
    assert out["written"] == len(STRETCH) and out["tickers"] == {"ok": 1} and out["refused"] == {}
    assert bs.series_meta("OLDX", "D")["history_rev"] != before
    assert bs._conn().execute("SELECT COUNT(*) FROM d_basis_undo WHERE ticker='OLDX'").fetchone()[0] == len(STRETCH)


def test_dry_is_the_default_writes_nothing_and_each_mode_asks_once(env):
    env.delenv(ds.ENV)
    was, reads = seed(), []
    out = run(reads=reads)
    assert (out["mode"], out["rows"], out["written"]) == ("dry", len(STRETCH), 0) and held("OLDX") == was
    # what a GO is read from: how many sessions the vendor's own bar confirmed, how many differ, tickers it holds none of
    assert out["vendor"] == [sum(t >= FIRST_VENDOR for t in STRETCH), 0, 0] and out["ledger"] == 0
    assert run(reads=reads) is None and reads == ["OLDX"]
    env.setenv(ds.ENV, "1")
    assert run(reads=reads)["written"] == len(STRETCH) and reads == ["OLDX"] * 2
    env.setattr(ds, "listed", lambda: {"OLDX": ENTRY, "NEWX": ENTRY})        # a reviewed change of the list: asked again
    assert run(reads=reads)["tickers"] == {"clean": 1, "gone": 1}


def test_a_ticker_that_is_not_listed_is_neither_read_nor_written(env):
    seed()
    was, reads = seed("BAMX"), []
    run(reads=reads)
    assert reads == ["OLDX"] and held("BAMX") == was


def _with(t, k=None, drop=False, base=SERVED):
    out = dict(base)
    if drop:
        out.pop(t)
    else:
        out[t] = (*(x * k for x in out[t][:4]), *out[t][4:])
    return out


V = {t: r[:4] for t, r in SERVED.items() if t >= FIRST_VENDOR}
REFUSALS = {
    "served-not-vendor": dict(vendor={t: tuple(x * 1.05 for x in r) for t, r in V.items()}),
    "changed first": dict(served={t: tuple(x * 2 for x in r) if t <= STRETCH[4] else r for t, r in SERVED.items()}),
    "changed last": dict(served=_with(STRETCH[-1], 1.03)),
    "join": dict(served={t: tuple(x * 1.02 for x in r) if t > STRETCH[-1] else r for t, r in SERVED.items()}),
    "lacks": dict(served=_with(STRETCH[7], drop=True)),
    "mixed": dict(rows={STRETCH[9]: SERVED[STRETCH[9]], STRETCH[14]: SERVED[STRETCH[14]]}),
    "count": dict(entry=[*ENTRY[:2], len(STRETCH) + 6, *ENTRY[3:]]),
    "left-over": dict(rows={t: scaled(t, 0.5) for t in DAYS[-9:-3]}),
    "served-unread": dict(served={}),
    "vendor-unread": dict(vendor="unread"),
}


@pytest.mark.parametrize("why", sorted(REFUSALS))
def test_every_doubt_refuses_the_whole_ticker_by_name(env, why):
    how = REFUSALS[why]
    if "entry" in how:
        env.setattr(ds, "listed", lambda: {"OLDX": how["entry"]})
    was, reads = seed(**{f"d{t}": r for t, r in how.get("rows", {}).items()}), []
    kw = {k: how[k] for k in ("served", "vendor") if k in how}
    out = run(reads=reads, **kw)
    assert out["refused"]["OLDX"][0] == why.split()[0] and out["written"] == 0 and held("OLDX") == was
    again = run(reads=reads, **kw)                       # a read that failed is no verdict: asked the next night
    assert (again is not None) == why.endswith("unread") and len(reads) == (2 if why.endswith("unread") else 1)


def test_a_ticker_mid_split_or_served_from_a_rebuild_is_left(env):
    was = seed()
    env.setattr(rg, "_split_pending", lambda: {"OLDX"})
    assert run()["tickers"] == {"split_pending": 1}
    env.setattr(rg, "_split_pending", lambda: None)
    assert run()["tickers"] == {}                        # the split check's record cannot be read: nobody is judged
    env.setattr(rg, "_split_pending", lambda: set())
    env.setattr(bars_rebuild, "active", lambda t: True)
    assert run()["tickers"] == {"rebuilt": 1} and held("OLDX") == was


def test_a_lone_day_off_and_a_print_inside_the_stretch(env):
    """A mended print outside the stretch is not a scale: left. Inside it (O 2004-03-22: three prices at x0.802, the high at
    x0.754) the session is on the old scale all the same: it takes the served bar."""
    o, h, lo, c, v = scaled(STRETCH[5], 0.0035)
    lone = scaled(DAYS[-5], 0.9)
    seed(**{f"d{STRETCH[5]}": (o, round(h * 1.06, 4), lo, c, v), f"d{DAYS[-5]}": lone})
    assert run()["written"] == len(STRETCH) and held("OLDX") == {**SERVED, DAYS[-5]: lone}


def test_one_bar_on_another_scale_is_a_stretch_too(env):
    """VRAX 2026-12-11: stored at x4 for a reverse split that was never made; the read-time heal then rescales all the rest."""
    t = STRETCH[9]
    put("VRAX", [(d, scaled(d, 4.0) if d == t else SERVED[d]) for d in DAYS])
    env.setattr(ds, "listed", lambda: {"VRAX": [t, t, 1, SERVED[t][3], SERVED[t][3]]})
    assert run()["written"] == 1 and held("VRAX") == SERVED


def test_a_ledger_session_never_takes_the_served_bar(env):
    """The served bar has the correction in it; the door applies it to the RAW row on every read."""
    early, late = STRETCH[3], STRETCH[20]
    env.setattr(bars_corrections, "entries_for", lambda *a: {db._iso(early): {}, db._iso(late): {}})
    was = seed()
    fixed = dict(SERVED)
    fixed[early] = (*SERVED[early][:1], 99.0, *SERVED[early][2:])
    fixed[late] = (*SERVED[late][:1], 99.0, *SERVED[late][2:])
    assert run(served=fixed)["written"] == len(STRETCH)
    now = held("OLDX")
    assert now[late][:4] == SERVED[late][:4]                             # the vendor's own bar
    k = was[early][3] / SERVED[early][3]                                 # the vendor holds none: the row itself, divided
    assert now[early] == db.moved(was[early], k) and now[early][1] < 40
    assert {t: r for t, r in now.items() if t not in (early, late)} == {
        t: r for t, r in SERVED.items() if t not in (early, late)}


def test_a_bar_the_ledger_drops_is_left_and_does_not_hold_the_ticker_back(env):
    """A day the stock did not trade: the door drops it on both sides, so the served rows lack it."""
    t = STRETCH[7]
    was = seed()
    rows = _with(t, drop=True)
    env.setattr(bars_corrections, "entries_for", lambda *a: {db._iso(t): [("drop", (*was[t][:4], 2.0 * was[t][4]))]})
    assert run(served=rows)["refused"]["OLDX"][0] == "lacks"             # an entry that does not drop THIS row
    env.setattr(ds, "listed", lambda: {"OLDX": ENTRY, "NEWX": ENTRY})    # (asked again)
    env.setattr(bars_corrections, "entries_for", lambda *a: {db._iso(t): [("drop", tuple(map(float, was[t])))]})
    assert run(served=rows)["written"] == len(STRETCH) - 1
    assert held("OLDX") == {**SERVED, t: was[t]}


def test_a_night_cut_in_the_middle_is_finished_the_next_one(env):
    was = seed()
    db.apply_symbol("OLDX", [(t, was[t], SERVED[t]) for t in STRETCH[:20]])
    assert run()["written"] == len(STRETCH) - 20 and held("OLDX") == SERVED


def test_the_vendors_silence_is_named_an_empty_answer_too(env):
    """An empty vendor answer agrees with everything: it is no proof, and the line says whose it was."""
    whole = {t: r[:4] for t, r in SERVED.items()}
    for vendor, want in (({}, {"OLDX": [0, 30]}), (None, {"OLDX": [20, 30]}), (whole, {})):
        seed()
        out = run(vendor=vendor)
        assert out["tickers"] == {"ok": 1} and out["unproven"] == want
        env.setenv(ds.ENV, "undo")
        run()
        env.setenv(ds.ENV, "1")
    env.setattr(ds, "VENDOR_FROM", 20260101)             # (a stretch from before the vendor's first day: nothing it could say)
    assert run(vendor={})["unproven"] == {}


@pytest.mark.parametrize("parts", [2, 4])
def test_a_night_cut_between_two_parts_is_announced_from_its_first_day(env, parts):
    """2 of 4 parts written, or all of them, and the process gone before the one announcement: a device's copy would keep
    the old rows of the parts nobody told it about."""
    was = seed()
    env.setattr(db, "BATCH", 8)
    rev = bs.series_meta("OLDX", "D")["history_rev"]
    with env.context() as m:
        m.setattr(bs, "bump_history_once", lambda acc: 1 / 0)
        with pytest.raises(ZeroDivisionError):
            db.apply_symbol("OLDX", [(t, was[t], SERVED[t]) for t in STRETCH[:8 * parts]])
    assert bs.series_meta("OLDX", "D")["history_rev"] == rev                      # (control) nobody was told
    told, real = [], bs.bump_history_once
    env.setattr(bs, "bump_history_once", lambda acc: told.append(dict(acc["hist"])) or real(acc))
    out = run()
    assert out["tickers"] == ({"ok": 1} if parts == 2 else {"clean": 1}) and held("OLDX") == SERVED
    assert {("OLDX", "D"): STRETCH[0]} in told and bs.series_meta("OLDX", "D")["history_rev"] != rev
    told.clear()                                                                  # once: not again for another list
    env.setattr(ds, "listed", lambda: {"OLDX": ENTRY, "NEWX": ENTRY})
    assert run()["tickers"] == {"clean": 1, "gone": 1} and told == []


def test_a_row_that_changed_under_the_write_is_shown_and_asked_again(env):
    seed()

    def moved_meanwhile(sym):
        put("OLDX", [(STRETCH[3], (1.0, 1.0, 1.0, 1.0, 1))])
        return dict(SERVED)
    v = {t: r[:4] for t, r in SERVED.items()}
    out = ds.run(20261230, clock=lambda: datetime(2026, 12, 30, 21, 0), served=moved_meanwhile, sleep=lambda s: None,
                 vendor=lambda *a: v)
    assert (out["raced"], out["written"], out["rows"]) == (1, len(STRETCH) - 1, len(STRETCH))
    assert run()["raced"] == 0 and held("OLDX") == SERVED
    assert run() is None


def test_three_failed_reads_in_a_row_end_the_night_and_go_last_the_next(env):
    names = ["AAA", "BBB", "CCC", "DDD", "EEE"]
    env.setattr(ds, "listed", lambda: {s: ENTRY for s in names})
    for s in names:
        seed(s)
    reads = []
    out = run(served={}, reads=reads)
    assert reads == names[:3] and out["ended"] == "3 failed reads in a row" and out["tickers"] == {"served-unread": 3}
    reads.clear()
    assert run(reads=reads)["tickers"] == {"ok": 5} and reads == ["DDD", "EEE", "AAA", "BBB", "CCC"]


def _asking(env, answers, stop_after=None):
    """The pass over four tickers with a vendor that answers `answers` in turn (True = its rows). (line, asked, pauses)."""
    names, asked, pauses, left = ["AAA", "BBB", "CCC", "DDD"], [], [], iter(answers)
    env.setattr(ds, "listed", lambda: {s: ENTRY for s in names})
    for s in names:
        seed(s)
    if stop_after is not None:
        env.setattr(vc, "_must_stop", lambda now: len(asked) >= stop_after)

    def vendor(sym, lo, hi):
        asked.append(sym)
        return {t: r[:4] for t, r in SERVED.items() if t >= FIRST_VENDOR and lo <= t <= hi} if next(left) else None
    out = ds.run(20261230, clock=lambda: datetime(2026, 12, 30, 21, 0), served=lambda s: dict(SERVED), vendor=vendor,
                 sleep=lambda x: pauses.append(x) if x != ds.GAP_S else None)
    return out, asked, pauses


def test_the_vendor_is_asked_three_times_before_a_ticker_counts_as_unread(env):
    out, asked, pauses = _asking(env, [False, False, True] * 4)
    assert out["ended"] == "done" and out["tickers"] == {"ok": 4} and out["written"] == 4 * len(STRETCH)
    assert asked == [s for s in ("AAA", "BBB", "CCC", "DDD") for _ in range(3)] and pauses == [10.0, 30.0] * 4


def test_a_vendor_that_answers_is_asked_once_and_without_a_pause(env):
    """(three asks a ticker would be 40 s each: 144 of them do not fit in the night's 900)"""
    out, asked, pauses = _asking(env, [True] * 12)
    assert asked == ["AAA", "BBB", "CCC", "DDD"] and pauses == [] and out["tickers"] == {"ok": 4}


def test_a_vendor_that_is_down_ends_the_night_after_three_tickers(env):
    out, asked, _ = _asking(env, [False] * 12)
    assert out["ended"] == "3 failed reads in a row" and out["tickers"] == {"vendor-unread": 3} and len(asked) == 9


def test_the_vendor_is_not_asked_again_past_the_quiet_hours(env):
    out, asked, pauses = _asking(env, [False] * 12, stop_after=1)
    assert asked == ["AAA"] and pauses == [10.0] and out["ended"] == "out of time" and out["written"] == 0


def test_the_line_gives_the_longest_undo_log(env):
    seed()
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.executemany("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                      [("OLDX", "D", n, STRETCH[0], 1.0, 2.0, 0.5, 1.5, 7, 1.0, 2.0, 0.5, 1.5, 8) for n in range(3)])
        c.commit()
    assert run()["undo_log"] == 3


def test_undo_puts_back_every_row(env):
    was = seed()
    run()
    env.setenv(ds.ENV, "undo")
    assert run()["written"] == len(STRETCH) and held("OLDX") == was
    assert run() is None


def test_the_night_stops_at_its_hours_and_goes_on_later(env):
    seed()
    env.setattr(vc, "_must_stop", lambda now: True)
    assert ds.before_build(date(2026, 12, 30)) is None
    assert run()["ended"] == "out of time"
    env.setattr(vc, "_must_stop", lambda now: False)
    assert run()["written"] == len(STRETCH)


def test_mode_values(monkeypatch):
    for v, want in (("0", "off"), ("1", "on"), ("dry", "dry"), ("undo", "undo"), ("junk", "dry"), ("", "dry")):
        monkeypatch.setenv(ds.ENV, v)
        assert ds.mode() == want


# ---- the read ---------------------------------------------------------------------------------------------------------

BODY = json.dumps({"bars": [{"t": "2025-05-01", "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 7}]}).encode()


def test_the_read_asks_for_the_stored_rows_only(monkeypatch):
    monkeypatch.setattr(door, "in_market_hours", lambda now: False)
    monkeypatch.setattr(door, "door", lambda: ("x", False))
    asked = []

    def fetch(path):
        asked.append(path)
        return 200, {"x-bars-edge": "tier"}, BODY
    assert ds.served_days("BRK-B", date(2026, 12, 30), fetch) == {20250501: (1.0, 2.0, 0.5, 1.5, 7)}
    # without `to=` a series of unconfirmed depth is downloaded from the vendors again
    assert asked == ["/api/bars/BRK-B?tf=D&bars=60000&warm=1&to=2026-12-30"]


@pytest.mark.parametrize("answer", [(200, {"x-bars-edge": "web"}, BODY), (503, {"x-bars-edge": "tier"}, b"{}"),
                                    (200, {"x-bars-edge": "tier"}, b"<html>"), (200, {"x-bars-edge": "tier"}, b'{"bars": []}')])
def test_an_answer_that_is_not_bars_apis_rows_is_no_answer(monkeypatch, answer):
    monkeypatch.setattr(door, "in_market_hours", lambda now: False)
    monkeypatch.setattr(door, "door", lambda: ("x", False))
    assert ds.served_days("OLDX", date(2026, 12, 30), lambda p: answer, sleep=lambda s: None) is None


def test_nothing_is_read_in_market_hours(monkeypatch):
    monkeypatch.setattr(door, "in_market_hours", lambda now: now.tzinfo is timezone.utc)
    assert ds.served_days("OLDX", date(2026, 12, 30), lambda p: pytest.fail("a read in market hours")) is None


# ---- the list and the call site -----------------------------------------------------------------------------------------

def test_the_reviewed_list():
    got = ds.listed()
    assert len(got) >= 120 and {"O", "LH", "GAB", "IHG", "CRESY", "ENVX"} <= set(got)
    for sym, (first, last, rows, c1, c2) in got.items():
        assert 19600101 < first <= last < 20261229 and rows >= 1 and c1 > 0 and c2 > 0, sym
    # where the SERVED rows are the doubtful ones (a share change they miss, a reassigned symbol)
    assert not {"BAM", "GYRO", "CZWI", "TCI", "FCBC"} & set(got)
    # where the WORKER's rows are the right ones, both stores jumping on a later day (review of #6775), and two doubtful
    assert not {"IEP", "CTBI", "PEBO", "CCBG", "BVFL", "SPVM", "UVSP", "LGL", "CLWT", "BFLR"} & set(got)
    assert (len(got), sum(e[2] for e in got.values())) == (149, 343_503)


def test_a_list_that_cannot_be_read_does_nothing(env, tmp_path):
    env.undo()
    env.setattr(ds, "LIST_FILE", tmp_path / "none.json")
    assert ds.listed() == {}
    env.setenv(ds.ENV, "1")
    assert ds.run(20261230) is None


def test_the_worker_runs_it_before_the_older_repair_and_its_packs():
    src = inspect.getsource(ffseed._nightly)
    mine = src.index("bars_d_basis_served.before_build(asof)")
    assert mine < src.index("bars_d_basis_repair.before_build(asof)") < src.index("import ffseed_intraday as intraday")
