"""The worker's old dailies on another scale, taken from the rows members are served (bars_d_basis_served, 2026-12-29).
A real bars.db. Shapes from the sweep of that day: a flat stretch and then a ramp (O, LH), prices squeezed to four decimals
(GAB x0.0035, CRESY), sessions the vendor does not hold (everything before 2003-09-10)."""
import inspect
import json
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import bars_corrections, bars_fetch as bf, bars_d_basis_repair as db, bars_d_basis_served as ds, bars_rebuild
from api.services import bars_gap_sweep, bars_regrain as rg, bars_sqlite as bs, bars_vendor_check as vc, ffseed
from api.services import ffseed_daily_start as dstart
from api.services import ffseed_served as door, split_auto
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
    monkeypatch.setenv("BARS_DROP_NO_TRADE_FILLERS", "1")               # as on both servers
    monkeypatch.setattr(bars_gap_sweep, "main_symbols", frozenset)      # (the order of the names has its own test)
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
    was = seed()

    def moved_meanwhile(sym):
        put("OLDX", [(STRETCH[3], (1.0, 1.0, 1.0, 1.0, 1))])
        return dict(SERVED)
    v = {t: r[:4] for t, r in SERVED.items()}
    out = ds.run(20261230, clock=lambda: datetime(2026, 12, 30, 21, 0), served=moved_meanwhile, sleep=lambda s: None,
                 vendor=lambda *a: v)
    # (2027-01-01) its one row is on no scale anybody knows: the others do not stay without it
    assert (out["raced"], out["written"], out["refused"]["OLDX"][0]) == (1, 0, "went-back")
    assert held("OLDX") == {**was, STRETCH[3]: (1.0, 1.0, 1.0, 1.0, 1)}
    out = run()
    assert (out["raced"], out["written"]) == (0, len(STRETCH)) and held("OLDX") == SERVED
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


# ---- the days nobody traded (2027-01-01) ------------------------------------------------------------------------------

BESIDE = [DAYS[1], DAYS[32]]                                       # right before the stretch and right after it
IDLE = [STRETCH[7], STRETCH[8], STRETCH[-4], *BESIDE]              # two in a row in the flat part, one in the ramp
TRADED = {t: r for t, r in SERVED.items() if t not in IDLE}        # what members are served: no such day
IN_STRETCH = [t for t in STRETCH if t in TRADED]
SHUT = (20250619, 20250704)                                        # holidays in DAYS: no chart draws a bar on them either
THIN = [STRETCH[0], STRETCH[-1], len(IN_STRETCH), *ENTRY[3:]]


def flat(close):
    return (close, close, close, close, 0)


def thin_stock(env, **other):
    """A stock nobody traded on some days: the vendor wrote volume 0 and the close before them, on the scale of that time."""
    env.setattr(ds, "listed", lambda: {"OLDX": THIN})
    quote = {DAYS[1]: round(SERVED[DAYS[0]][3] * 0.0035, 4), DAYS[32]: scaled(STRETCH[-1], RAMP[STRETCH[-1]])[3],
             STRETCH[7]: scaled(STRETCH[6], 0.0035)[3], STRETCH[8]: scaled(STRETCH[6], 0.0035)[3],
             STRETCH[-4]: scaled(STRETCH[-5], RAMP[STRETCH[-5]])[3]}
    return seed(**{**{f"d{t}": flat(c) for t, c in quote.items()}, **other})


#: each takes the served close before it
MENDED = {**TRADED, DAYS[1]: flat(SERVED[DAYS[0]][3]), STRETCH[7]: flat(SERVED[STRETCH[6]][3]),
          STRETCH[8]: flat(SERVED[STRETCH[6]][3]), STRETCH[-4]: flat(SERVED[STRETCH[-5]][3]), DAYS[32]: flat(SERVED[STRETCH[-1]][3])}


def test_the_days_nobody_traded_move_with_their_neighbours_and_undo_holds_them(env):
    was = thin_stock(env)
    out = run(served=dict(TRADED))
    assert out["tickers"] == {"ok": 1} and out["refused"] == {}
    assert (out["rows"], out["quiet"], out["unseen"], out["written"]) == (len(IN_STRETCH), 5, 0, len(IN_STRETCH) + 5)
    assert held("OLDX") == MENDED
    drawn = dstart._drawn("OLDX", {t: (t, *r) for t, r in held("OLDX").items()})
    assert {t: r[3] for t, r in drawn.items()} == {t: r[3] for t, r in TRADED.items() if t not in SHUT}     # a chart: no other
    env.setenv(ds.ENV, "undo")
    assert run()["written"] == len(IN_STRETCH) + 5 and held("OLDX") == was


def test_a_day_nobody_traded_that_is_on_the_right_scale_is_not_written(env):
    thin_stock(env, **{f"d{STRETCH[8]}": flat(round(SERVED[STRETCH[6]][3] * 1.004, 4)), f"d{DAYS[1]}": flat(20.8)})
    out = run(served=dict(TRADED))
    assert out["tickers"] == {"ok": 1} and out["quiet"] == 3
    assert held("OLDX")[STRETCH[8]] == flat(round(SERVED[STRETCH[6]][3] * 1.004, 4)) and held("OLDX")[DAYS[1]] == flat(20.8)


def test_days_a_chart_of_this_store_draws_still_hold_the_ticker_back(env):
    """The rule is about rows no chart shows. With the filler rule off this store's chart shows them: they would stay old."""
    env.setenv("BARS_DROP_NO_TRADE_FILLERS", "0")
    was = thin_stock(env)
    assert run(served=dict(TRADED))["refused"] == {"OLDX": ["lacks", {"lacks": 3}]} and held("OLDX") == was
    env.setenv("BARS_DROP_NO_TRADE_FILLERS", "1")
    t = STRETCH[9]                                                     # (and with it on: a day somebody did trade)
    env.setattr(ds, "listed", lambda: {"OLDX": THIN, "NEWX": THIN})
    assert run(served={d: r for d, r in TRADED.items() if d != t})["refused"]["OLDX"] == ["lacks", {"lacks": 1}]
    assert held("OLDX") == was


def test_any_other_row_no_chart_draws_is_left_alone_and_counted(env):
    broken = (0.07, 0.08, 0.06, 0.0, 12)                               # a close of zero: no chart draws the bar
    thin_stock(env, **{f"d{STRETCH[7]}": broken})
    out = run(served=dict(TRADED))
    assert out["tickers"] == {"ok": 1} and (out["quiet"], out["unseen"]) == (4, 1) and held("OLDX")[STRETCH[7]] == broken


def test_a_day_bars_api_has_trades_for_takes_its_bar(env):
    """Here the vendor wrote "nobody traded", there another one had the day's trades. The reviewed number did not count such
    days (no chart of this store drew them)."""
    env.setattr(ds, "listed", lambda: {"OLDX": [*ENTRY[:2], 20, *ENTRY[3:]]})
    seed(**{f"d{t}": flat(0.07) for t in STRETCH[3:13]})
    out = run()
    assert out["tickers"] == {"ok": 1} and (out["rows"], out["quiet"]) == (30, 0) and held("OLDX") == SERVED


def test_a_thin_ticker_cut_in_the_middle_is_finished_the_next_night(env):
    """The reviewed number is of sessions a chart drew: the days nobody traded that were written before the cut do not count."""
    many = {t: flat(0.07) for t in STRETCH[1:13]}
    env.setattr(ds, "listed", lambda: {"OLDX": [*ENTRY[:2], 18, *ENTRY[3:]]})
    was = seed(**{f"d{t}": r for t, r in many.items()})
    served = {t: r for t, r in SERVED.items() if t not in many}
    first = [(t, was[t], served.get(t) or flat(SERVED[STRETCH[0]][3])) for t in STRETCH[:16]]
    db.apply_symbol("OLDX", first)
    out = run(served=served)
    assert out["tickers"] == {"ok": 1} and out["written"] == 14
    assert held("OLDX") == {**served, **{t: flat(SERVED[STRETCH[0]][3]) for t in many}}


# ---- written is not proven ------------------------------------------------------------------------------------------------

def _chart_with(env, change):
    """A chart of the NEW rows that `change` bends; the chart of the old ones as it is."""
    real = dstart._drawn

    def drawn(sym, rows):
        out = real(sym, rows)
        if rows[STRETCH[0]][4] > 1:                                    # the stretch on the served scale
            change(out)
        return out
    env.setattr(dstart, "_drawn", drawn)


def _bend(t):
    return lambda out: out.__setitem__(t, (*(x * 1.02 for x in out[t][:4]), out[t][4]))


@pytest.mark.parametrize("change,counted", [
    (_bend(STRETCH[5]), [1, 0, 0]), (_bend(DAYS[-5]), [0, 1, 0]), (lambda out: out.pop(DAYS[-5]), [0, 0, 1]),
    (lambda out: out.update({20250526: (30.0, 31.0, 29.0, 30.0, 5)}), [1, 0, 0])],
    ids=["the stretch", "elsewhere", "a session lost", "a day nobody is served"])
def test_a_chart_that_would_still_be_wrong_refuses_before_a_row_is_written(env, change, counted):
    was = seed()
    _chart_with(env, change)
    out = run()
    assert out["refused"]["OLDX"][0] == "chart" and out["refused"]["OLDX"][1]["chart"][1] == counted
    assert out["written"] == 0 and held("OLDX") == was
    assert bs._conn().execute("SELECT COUNT(*) FROM sqlite_master WHERE name='d_basis_undo'").fetchone()[0] == 0
    assert run() is None                                               # a verdict


def test_sessions_elsewhere_that_were_wrong_before_do_not_hold_it_back(env):
    seed()
    real = dstart._drawn
    env.setattr(dstart, "_drawn", lambda s, rows: {**real(s, rows), DAYS[-5]: (1.0, 1.0, 1.0, 1.0, 1)})       # both charts
    assert run()["tickers"] == {"ok": 1} and held("OLDX") == SERVED


def _spoil(env, t, row=(9.0, 9.0, 9.0, 9.0, 9)):
    """Right after the write one row of the ticker is another one."""
    real = db.apply_symbol

    def write(sym, rows, at_ms=None):
        out = real(sym, rows, at_ms=at_ms)
        put(sym, [(t, row)])
        return out
    env.setattr(db, "apply_symbol", write)


@pytest.mark.parametrize("thin", [False, True], ids=["plain", "with days nobody traded"])
def test_a_ticker_that_is_not_proven_after_the_write_goes_back_in_the_same_pass(env, thin):
    was = thin_stock(env) if thin else seed()
    t, n = STRETCH[3], len(IN_STRETCH) + 5 if thin else len(STRETCH)
    _spoil(env, t)
    told, real = [], bs.bump_series_revs
    env.setattr(bs, "bump_series_revs", lambda *a, **k: told.append(k.get("changed_from")) or real(*a, **k))
    out = run(served=dict(TRADED)) if thin else run()
    why, facts = out["refused"]["OLDX"]
    assert why == "went-back" and facts["after"][1][0] == 1 and (facts["written"], facts["back"]) == (n, n - 1)
    assert held("OLDX") == {**was, t: (9.0, 9.0, 9.0, 9.0, 9)}         # every row of ours; the one that is not ours stays
    assert out["written"] == 0 and out["rows"] == 0 and out["tickers"] == {"went-back": 1}
    # (the write, the other row, the way back) a device that read meanwhile reads again, from the first row that went back
    assert len(told) == 3 and told[2] == told[0] == (DAYS[1] if thin else STRETCH[0])
    assert db._load(ds.STATE_FILE)["told"] == []
    assert ds._written_before("OLDX", STRETCH[0], STRETCH[-1]) == 0    # the log says so too: nothing of ours stands
    assert run() is None                                               # written once and taken back: not night after night


def test_a_ledger_session_that_is_not_as_planned_sends_it_back(env):
    """Its price is not judged against the served one (the correction need not fit), so it must be the planned row itself."""
    t = STRETCH[20]
    env.setattr(bars_corrections, "entries_for", lambda *a: {db._iso(t): {}})
    was = seed()
    _spoil(env, t)
    out = run()
    assert out["refused"]["OLDX"][0] == "went-back" and out["refused"]["OLDX"][1]["after"][1] == [0, 0, 0]
    assert held("OLDX") == {**was, t: (9.0, 9.0, 9.0, 9.0, 9)}


@pytest.mark.parametrize("batch", [8, 2000])
def test_a_write_that_breaks_off_goes_back_and_is_asked_again(env, batch):
    was = seed()
    env.setattr(db, "BATCH", batch)
    rev, calls, real = bs.series_meta("OLDX", "D")["history_rev"], [], bs.bump_series_revs

    def third_fails(*a, **k):
        calls.append(1)
        if len(calls) == (3 if batch == 8 else 1):
            raise RuntimeError("disk")
        return real(*a, **k)
    with env.context() as m:
        m.setattr(bs, "bump_series_revs", third_fails)
        out = run()
    assert out["refused"]["OLDX"][0] == "failed" and out["refused"]["OLDX"][1]["back"] == (16 if batch == 8 else 0)
    assert held("OLDX") == was and out["written"] == 0
    assert (bs.series_meta("OLDX", "D")["history_rev"] != rev) == (batch == 8)
    assert run()["written"] == len(STRETCH) and held("OLDX") == SERVED


def test_the_rows_of_a_night_cut_in_the_middle_go_back_too_those_of_a_whole_stretch_stay(env):
    was = seed()
    db.apply_symbol("OLDX", [(t, was[t], SERVED[t]) for t in STRETCH[:20]], at_ms=1000)
    with env.context() as m:
        _spoil(m, DAYS[40])                                            # (a session elsewhere)
        out = run()
    assert out["refused"]["OLDX"][1]["back"] == len(STRETCH) and held("OLDX") == {**was, DAYS[40]: (9.0, 9.0, 9.0, 9.0, 9)}
    put("OLDX", [(DAYS[40], SERVED[DAYS[40]])])
    env.setattr(ds, "listed", lambda: {"OLDX": ENTRY, "NEWX": ENTRY})
    assert run()["written"] == len(STRETCH)                            # a whole stretch, and told
    old = {t: was[t] for t in STRETCH[:3]}
    put("OLDX", sorted(old.items()))                                   # three rows old again, and a new list
    env.setattr(ds, "listed", lambda: {"OLDX": ENTRY, "OTHX": ENTRY})
    _spoil(env, DAYS[40])
    out = run()
    assert out["refused"]["OLDX"][1]["back"] == 3
    assert held("OLDX") == {**SERVED, **old, DAYS[40]: (9.0, 9.0, 9.0, 9.0, 9)}


def test_going_back_gives_an_older_repairs_log_its_row_again(env):
    was, t = seed(), STRETCH[4]
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                  ("OLDX", "D", 1, t, 1.0, 2.0, 0.5, 1.5, 7, *was[t]))
        c.commit()
    seen, real = [], db._stored
    env.setattr(db, "_stored", lambda s: seen.append(tuple(c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo")
                                                             .fetchone())) or real(s))
    _spoil(env, STRETCH[3])
    assert run()["refused"]["OLDX"][0] == "went-back"
    assert SERVED[t] in seen                                           # (control) the write had carried it
    assert tuple(c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo").fetchone()) == was[t]


# ---- who is asked first, and what ends the night ----------------------------------------------------------------------------

def test_the_split_names_first_then_the_main_list_by_money_then_the_others(env):
    def money(sym, v):
        put(sym, [(t, (*SERVED[t][:4], v)) for t in DAYS])
    for sym, v in {"VRAX": 1, "AEI": 5, "MSML": 10, "MBIG": 900, "WBIG": 5000, "WSML": 20, "GONE": 9999}.items():
        money(sym, v)
    env.setattr(bars_gap_sweep, "main_symbols", lambda: frozenset(["MSML", "MBIG", "GONE"]))
    names = ["WSML", "VRAX", "GONE", "MSML", "WBIG", "AEI", "MBIG", "NONE"]
    assert ds._order(names, {"GONE"}) == ["AEI", "VRAX", "MBIG", "MSML", "WBIG", "WSML", "NONE", "GONE"]
    env.setattr(bars_gap_sweep, "main_symbols", frozenset)             # (what it answers when the list cannot be read)
    assert ds._order(names, set()) == ["AEI", "VRAX", "GONE", "WBIG", "MBIG", "WSML", "MSML", "NONE"]
    assert set(ds.FIRST) <= set(json.loads(ds.LIST_FILE.read_text(encoding="utf-8"))["tickers"]) and len(ds.FIRST) == 12


def _splits(env, busy, **status):
    """The split pass is at work whenever `busy()` says so, and the hours are over for nothing else."""
    env.setattr(split_auto, "_status", {"running": False, "loop": False, "ended": None, **status})
    env.setattr(split_auto, "pending", lambda now: busy())
    env.setattr(vc, "_must_stop", lambda now: busy())


@pytest.mark.parametrize("status", [{"running": True}, {"loop": True}])
def test_the_split_pass_is_waited_for_and_ends_nothing(env, status):
    names = ["AAA", "BBB", "CCC"]
    env.setattr(ds, "listed", lambda: {s: ENTRY for s in names})
    for s in names:
        seed(s)
    reads, pauses = [], []
    _splits(env, lambda: len(reads) == 1 and pauses.count(ds.WAIT_STEP_S) < 3, **status)     # it comes by after the first name
    v = {t: r[:4] for t, r in SERVED.items() if t >= FIRST_VENDOR}
    out = ds.run(20261230, clock=lambda: datetime(2026, 12, 30, 21, 0), served=lambda s: reads.append(s) or dict(SERVED),
                 vendor=lambda sym, lo, hi: v, sleep=pauses.append)
    assert out["ended"] == "done" and out["tickers"] == {"ok": 3} and out["waited"] == 15.0


def test_the_wait_for_the_split_pass_has_an_end_and_nothing_else_is_waited_for(env):
    seed()
    pauses = []
    _splits(env, lambda: True, running=True)
    how = dict(clock=lambda: datetime(2026, 12, 30, 21, 0), sleep=pauses.append)
    assert ds.before_build(date(2026, 12, 30), **how) is None and sum(pauses) == ds.WAIT_S == 120.0
    out = ds.run(20261230, served=lambda s: 1 / 0, vendor=lambda *a: 1 / 0, **how)
    assert out["ended"] == "out of time" and out["waited"] == 120.0 and out["tickers"] == {}
    pauses.clear()
    _splits(env, lambda: True)                                         # the hours are over: no split pass in sight
    assert ds.before_build(date(2026, 12, 30), **how) is None and pauses == []


def test_before_build_waits_too_and_both_waits_are_one(env):
    pauses, got = [], {}
    _splits(env, lambda: len(pauses) < 4, running=True)
    env.setattr(ds, "run", lambda night, **k: got.update(k, night=night) or "ran")
    assert ds.before_build(date(2026, 12, 30), clock=lambda: datetime(2026, 12, 30, 21, 0), sleep=pauses.append) == "ran"
    assert got["spent"] == {"waited": 20.0} and got["night"] == 20261230 and got["sleep"] is not None


def test_the_vendor_is_asked_again_after_the_split_pass(env):
    seed()
    asked, pauses = [], []
    _splits(env, lambda: len(asked) == 1 and pauses.count(ds.WAIT_STEP_S) < 2, running=True)
    v = {t: r[:4] for t, r in SERVED.items() if t >= FIRST_VENDOR}
    out = ds.run(20261230, clock=lambda: datetime(2026, 12, 30, 21, 0), served=lambda s: dict(SERVED), sleep=pauses.append,
                 vendor=lambda *a: asked.append(1) or (v if len(asked) > 1 else None))
    assert out["tickers"] == {"ok": 1} and out["waited"] == 10.0
