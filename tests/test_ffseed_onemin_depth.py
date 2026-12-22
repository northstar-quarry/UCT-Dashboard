"""The 1m depth top-up (api/services/ffseed_onemin_depth.py): a thin name's stored 1m is read back from the vendor to the
1m pack's depth, once a symbol, prepend-only, never before its current run or its served daily, never across a price-basis
seam, bounded per read and per turn, the night's proofs kept true, the gap proof seen by the nightly build, and it NEVER
makes a whole-series claim (a copy still short stays unproved). DARK unless FFSEED_1M_DEPTH=1."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sanitize, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_onemin as onemin, ffseed_onemin_depth as depth, ffseed_parallel

ET = ZoneInfo("America/New_York")
ASOF = date(2026, 12, 18)                 # Fri
FIRST_HELD = date(2026, 12, 14)           # the store's 1m begins here (the pass's first reach)
QUIET = (date(2026, 11, 30), date(2026, 12, 11))   # no trade at all: a stretch of over seven days
TARGET = 60
NIGHT = datetime(2026, 12, 19, 1, 0, tzinfo=ET)    # Fri 12-18's night, before the pre-open re-read (01:30)


def et(d: date, h: int, m: int) -> int:
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def _vendor(start=date(2026, 9, 1), end=ASOF, quiet=QUIET):
    """The vendor's 1m of a thin name: a pre-market print and three regular-session minutes a session, none in `quiet`."""
    out, d = [], start
    while d <= end:
        if ffseed.is_trading_day(d) and not (quiet and quiet[0] <= d <= quiet[1]):
            for i, (h, m) in enumerate(((8, 0), (9, 31), (11, 0), (12, 30))):
                px = round(10.0 + (d.toordinal() % 50) / 10 + i / 100, 2)
                out.append({"t": et(d, h, m), "o": px, "h": round(px + 0.05, 2), "l": round(px - 0.05, 2),
                            "c": round(px + 0.01, 2), "v": 100 + i})
        d += timedelta(days=1)
    return out


def _fetch_from(rows, log=None):
    """The vendor's read: its newest `limit` minutes of [frm, to] (whole ET days), oldest first."""
    def fetch(sym, frm, to, limit):
        if log is not None:
            log.append((sym, frm, to))
        got = [dict(b) for b in rows if frm <= datetime.fromtimestamp(b["t"], ET).date() <= to]
        return got[-limit:]
    return fetch


@pytest.fixture(autouse=True)
def _env(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    monkeypatch.setenv("FFSEED_DEPTH_1", str(TARGET))
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    bars_fetch._proven_cache.clear()
    yield
    bars_fetch._proven_cache.clear()
    bs.bump_db_epoch()


def _hold(sym="THIN", rows=None):
    rows = rows if rows is not None else [b for b in _vendor() if datetime.fromtimestamp(b["t"], ET).date() >= FIRST_HELD]
    bs.put_bars(sym, "1", rows)
    return rows


def _pack_window(sym="THIN"):
    return ffseed.seed_window_all(sym, "1", TARGET, int(ASOF.strftime("%Y%m%d")))


def _sweep(fetch, syms=("THIN",), **kw):
    kw.setdefault("split_listed", lambda s, a, b: False)
    kw.setdefault("daily", lambda s: date(2020, 1, 2))
    kw.setdefault("now", NIGHT)
    return depth.sweep(ASOF, list(syms), fetch=fetch, deadline=60, per_min=0, n_workers=1, **kw)


# ---- the fix: the pack's copy of a thin name reaches the depth -------------------------------------------------------

def test_a_thin_names_pack_copy_reaches_the_depth_after_the_top_up_with_the_vendors_own_bars():
    held = _hold()
    before, _every = _pack_window()
    assert 0 < len(before) < TARGET, "the store holds only the pass's sessions: the copy is short (the 12-22 linked8 miss)"
    vendor = _vendor()
    st = _sweep(_fetch_from(vendor))
    assert st["read"] == 1 and st["rows"] > 0 and st["failed"] == 0
    after, _every = _pack_window()
    assert len(after) == TARGET, "the copy covers the depth: a device paints it with no network"
    want = [b for b in vendor if ffseed.is_rth_bar(b["t"])][-TARGET:]
    assert [(b["t"], b["c"]) for b in after] == [(b["t"], b["c"]) for b in want], "the vendor's own minutes, no others"
    stored = {r[0]: r for r in bs.get_bars("THIN", "1", 100000)}
    for b in held:                                       # prepend only: every row held before is unchanged
        assert stored[b["t"]][4] == b["c"]
    assert min(stored) < held[0]["t"]


def test_it_is_dark_unless_armed(monkeypatch):
    monkeypatch.delenv("FFSEED_1M_DEPTH")
    assert depth.enabled() is False
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert depth.enabled() is False
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    assert depth.enabled() is True


def test_the_quiet_stretch_does_not_cut_the_copy_in_the_nightly_builds_own_read_after_a_restart(monkeypatch):
    """Over seven days with no trade between the answer and the held rows: the provider span is noted and persisted, and
    the nightly build (`ffseed_parallel.take_state` -> the frozen read every pack child makes) reads it after a restart
    (review of #5984 M2): the memory cache is empty, as after a deploy or 24 h."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    _hold()
    _sweep(_fetch_from(_vendor()))
    bars_fetch._proven_cache.clear()                       # a restart (or 24 h): no proof in memory
    tok = bars_sanitize.frozen.set(ffseed_parallel.take_state([]))
    try:
        got, _every = _pack_window()
    finally:
        bars_sanitize.frozen.reset(tok)
    assert len(got) == TARGET
    tok = bars_sanitize.frozen.set({"meta": {}, "proofs": {}, "at": 0.0})
    try:
        assert len(_pack_window()[0]) < TARGET, "CONTROL: without the proof the same read is cut at the quiet stretch"
    finally:
        bars_sanitize.frozen.reset(tok)


def test_unarmed_the_build_reads_only_its_frozen_state_and_armed_it_reads_the_span_store(monkeypatch):
    """Re-review N1: the store's spans enter the build's frozen proofs only while FFSEED_1M_DEPTH is armed, so the flag
    unset leaves every seed build as it was (9e3b705dce) and unsetting it rolls this read back too."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    _hold()
    _sweep(_fetch_from(_vendor()))
    bars_fetch._proven_cache.clear()
    key = bars_fetch._proven_key("THIN", "1")
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert key not in ffseed_parallel.take_state([])["proofs"]
    monkeypatch.delenv("FFSEED_1M_DEPTH")
    assert key not in ffseed_parallel.take_state([])["proofs"]
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    assert ffseed_parallel.take_state([])["proofs"].get(key), "CONTROL: armed, the store's span is read"


def test_ext1_is_weighted_for_its_topped_read_only_while_armed(monkeypatch):
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    assert ffseed_parallel.pack_weight("ext/1") == ffseed_parallel.EXT1_DEPTH_WEIGHT > ffseed_parallel.PACK_WEIGHT["ext/1"]
    armed = ffseed_parallel.timeout_for("ext/1")
    assert ffseed_parallel.pack_weight("1") == ffseed_parallel.PACK_WEIGHT["1"]
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert ffseed_parallel.pack_weight("ext/1") == ffseed_parallel.PACK_WEIGHT["ext/1"]
    assert ffseed_parallel.timeout_for("ext/1") < armed


def test_it_asks_once_a_symbol_and_never_a_symbol_deep_enough():
    _hold()
    asked = []
    _sweep(_fetch_from(_vendor(), asked))
    assert len(asked) == 1 and asked[0][2] == FIRST_HELD, "one read, ending at the first held day"
    _sweep(_fetch_from(_vendor(), asked))
    assert len(asked) == 1, "the ledger: never asked again"
    bs.put_bars("DEEP", "1", _vendor(start=date(2026, 6, 1)))
    _sweep(_fetch_from(_vendor(), asked), syms=("DEEP",))
    assert len(asked) == 1


# ---- M1: the night's proofs stay true --------------------------------------------------------------------------------

def test_a_rebuild_of_the_published_session_after_a_top_up_still_packs_the_topped_name():
    """The 1m pass proved THIN's session whole (its last minute is 12:30, not the close): a pre-open or gated-retry rebuild
    after the sweep must still pack it (review of #5984 M1: the prepend moved the revision the proof recorded)."""
    _hold()
    rev = onemin._store_rev("THIN")
    onemin.save_complete({"v": 1, "asof": ASOF.isoformat(), "symbols": {"THIN": [rev, 1.0], "STALE": [rev + 99, 1.0]},
                          "quiet": {"THIN": [rev, 1.0, et(ASOF, 12, 30)]}})
    assert onemin.known_complete(ASOF)("THIN")
    st = _sweep(_fetch_from(_vendor()))
    assert onemin._store_rev("THIN") != rev, "the prepend moved the revision"
    assert st["proofs_carried"] == 2
    _d, bst = ffseed.build_tf("1", ["THIN"], ASOF, "B2", comp="raw", complete_1m=onemin.known_complete(ASOF))
    assert bst["symbols"] == 1 and bst["incomplete"] == 0
    led = onemin.load_complete(ASOF)
    assert led["quiet"]["THIN"][0] == onemin._store_rev("THIN")
    assert led["symbols"]["STALE"] == [rev + 99, 1.0], "an entry that did not hold the revision before is left as it was"


def test_a_proof_already_stale_before_the_top_up_is_never_revived():
    """A completeness proof recorded on another revision (the tail moved since it was taken) is not true now: the carry
    moves only an entry that held the revision the top-up found, so this one stays stale."""
    _hold()
    rev = onemin._store_rev("THIN")
    onemin.save_complete({"v": 1, "asof": ASOF.isoformat(), "symbols": {"THIN": [rev - 1, 1.0]},
                          "quiet": {"THIN": [rev - 1, 1.0, et(ASOF, 12, 30)]}})
    st = _sweep(_fetch_from(_vendor()))
    assert st["rows"] > 0 and st["proofs_carried"] == 0
    assert not onemin.known_complete(ASOF)("THIN")
    assert onemin.load_complete(ASOF)["symbols"]["THIN"] == [rev - 1, 1.0]


def test_a_symbol_that_fails_after_it_wrote_still_carries_its_proof(monkeypatch):
    """Re-review N2: round 1 writes, round 2's read fails (a 429): the revision has moved, so the proof moves with it, or
    a pre-open rebuild would drop the name from the 1m pack."""
    _hold()
    monkeypatch.setattr(depth, "ROUND_ROWS", 10)
    rev = onemin._store_rev("THIN")
    onemin.save_complete({"v": 1, "asof": ASOF.isoformat(), "symbols": {"THIN": [rev, 1.0]}})
    real, calls = _fetch_from(_vendor(quiet=None)), []

    def fetch(sym, frm, to, limit):
        calls.append(1)
        if len(calls) > 1:
            raise RuntimeError("vendor 429")
        return real(sym, frm, to, limit)
    st = _sweep(fetch)
    assert st["failed"] == 1 and len(calls) == 2
    assert onemin._store_rev("THIN") != rev, "round 1 wrote"
    assert st["proofs_carried"] == 1 and onemin.known_complete(ASOF)("THIN")
    assert "THIN" not in depth.load_state()["asked"], "still asked again later"


# ---- the guards: never a wrong bar -----------------------------------------------------------------------------------

def test_an_answer_on_another_price_basis_is_never_stored_beside_the_held_rows():
    held = _hold()
    vendor = _vendor()
    for b in vendor:
        b["c"] = b["c"] * 2                       # a 2:1 basis the held rows are not on
    st = _sweep(_fetch_from(vendor))
    assert st["seam"] == 1 and st["rows"] == 0
    assert [r[0] for r in bs.get_bars("THIN", "1", 100000)] == [b["t"] for b in held]


def test_a_listed_split_inside_the_window_asks_nothing():
    held = _hold()
    asked = []
    st = _sweep(_fetch_from(_vendor(), asked), split_listed=lambda s, frm, asof: True)
    assert asked == [] and st["basis"] == 1
    assert len(bs.get_bars("THIN", "1", 100000)) == len(held)


def test_it_never_reads_before_the_symbols_current_run(monkeypatch):
    from api.services import bars_symbol_since
    _hold()
    run = date(2026, 12, 1)
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: run.isoformat())
    asked = []
    _sweep(_fetch_from(_vendor(quiet=None), asked))
    assert asked and min(a[1] for a in asked) >= run
    assert min(r[0] for r in bs.get_bars("THIN", "1", 100000)) >= et(run, 0, 0)


def test_it_never_reads_before_the_first_day_of_the_served_daily():
    """M4: a reused ticker the identity tables miss: the served daily (the daily serve path's listing cutoff) starts the
    current company; no minute before it is read. The real serve read, on stored daily rows."""
    _hold()
    start = date(2026, 12, 8)                            # inside the window the density asks for (~26 sessions back)
    d, rows = start, []
    while d <= ASOF:
        if ffseed.is_trading_day(d):
            rows.append({"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.1, "v": 1000})
        d += timedelta(days=1)
    bs.put_bars("THIN", "D", rows, date_tf=True)
    assert depth.daily_start("THIN") == start
    asked = []
    _sweep(_fetch_from(_vendor(quiet=None), asked), daily=None)
    assert asked and min(a[1] for a in asked) >= start
    assert min(r[0] for r in bs.get_bars("THIN", "1", 100000)) >= et(start, 0, 0)


def test_no_served_daily_asks_nothing():
    _hold()
    asked = []
    st = _sweep(_fetch_from(_vendor(), asked), daily=lambda s: None)
    assert asked == [] and st["no_daily"] == 1


# ---- M5: bounded reads and writes, a crash-safe ledger ---------------------------------------------------------------

def test_one_read_and_one_write_are_bounded_in_rows(monkeypatch):
    _hold()
    monkeypatch.setattr(depth, "ROUND_ROWS", 10)
    monkeypatch.setattr(depth, "WRITE_ROWS", 4)
    asks, writes = [], []

    def store(sym, rows, checked):
        writes.append(len(rows))
        return onemin._store(sym, rows, checked)

    def fetch(sym, frm, to, limit):
        asks.append(limit)
        return [dict(b) for b in _vendor(quiet=None) if frm <= datetime.fromtimestamp(b["t"], ET).date() <= to]  # all
    _sweep(fetch, store=store)
    assert asks and set(asks) == {10}, "the vendor is asked for no more than the cap"
    assert writes and max(writes) <= 4 and len(writes) > len(asks), "the answer goes in in transactions of WRITE_ROWS"
    assert sum(writes) <= 10 * len(asks), "never more rows than the cap a read, whatever the vendor answers"


def test_fetch_newest_asks_the_vendor_newest_first_for_the_cap_and_answers_oldest_first(monkeypatch):
    seen = {}

    class _Client:
        _api_key = "k"

        def _get(self, url):
            seen["url"] = url
            return {"results": [{"t": 3000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
                                {"t": 2000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
                                {"t": 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Client())
    monkeypatch.setattr(bars_fetch._roles, "leader_only", lambda what: None)
    got = depth.fetch_newest("THIN", date(2026, 11, 1), date(2026, 12, 14), 2)
    assert "/range/1/minute/2026-11-01/2026-12-14?" in seen["url"]
    assert "sort=desc" in seen["url"] and "limit=2" in seen["url"] and "adjusted=true" in seen["url"]
    assert [b["t"] for b in got] == [2, 3]


def test_a_crash_mid_symbol_never_asks_it_again_and_keeps_the_nights_budget():
    _hold()

    class Crash(BaseException):
        pass

    def fetch(sym, frm, to, limit):
        raise Crash()
    with pytest.raises(Crash):
        _sweep(fetch)
    st = depth.load_state()                               # the next boot: the append log replays
    assert st["asked"]["THIN"][1] == "pending" and depth.topped(st, ASOF.isoformat()) == 1
    asked = []
    _sweep(_fetch_from(_vendor(), asked))
    assert asked == []


def test_a_failed_read_is_forgotten_and_asked_again():
    _hold()

    def fetch(sym, frm, to, limit):
        raise RuntimeError("vendor 503")
    assert _sweep(fetch)["failed"] == 1
    assert "THIN" not in depth.load_state()["asked"]
    asked = []
    _sweep(_fetch_from(_vendor(), asked))
    assert len(asked) == 1


# ---- never a whole-series claim --------------------------------------------------------------------------------------

def test_a_copy_still_short_after_the_top_up_is_never_named_whole(monkeypatch):
    """The vendor holds nothing older than a few sessions before the store (a young listing): the copy stays short and
    the pack names it neither `series_from` nor whole. A device then joins the lake, as before."""
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "1")
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    _hold()
    st = _sweep(_fetch_from(_vendor(start=date(2026, 12, 9), quiet=None)))
    assert st["rows"] > 0
    assert bars_fetch.series_from("THIN", "1", TARGET) is None
    data, bst = ffseed.build_tf("1", ["THIN"], ASOF, "B1", comp="raw")
    tr = fmt.read_trailer(data)
    assert bst["symbols"] == 1 and bst["short"] == 1 and bst["series_from"] == 0
    assert "series_from" not in tr and "rth_whole" not in tr and "whole" not in tr


# ---- when it runs (M3: a short turn, the pre-open re-read first) -----------------------------------------------------

def test_it_runs_after_the_nights_packs_and_post_market_pass_and_never_inside_a_session(monkeypatch):
    from api.services import ffseed_preopen
    monkeypatch.setattr(onemin, "_published", lambda asof: asof <= ASOF)
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: None)
    assert depth.due(NIGHT) == ASOF
    assert depth.due(datetime(2026, 12, 18, 10, 0, tzinfo=ET)) is None, "inside a trading day's 04:00 to the build"
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: ASOF)
    assert depth.due(NIGHT) is None, "the pre-open re-read goes first"
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: None)
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: ASOF.isoformat())
    assert depth.due(NIGHT) is None, "the post-market pass first"
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    monkeypatch.setattr(onemin, "_published", lambda asof: False)
    assert depth.due(NIGHT) is None, "the packs first"
    monkeypatch.setattr(onemin, "_published", lambda asof: True)
    depth.save_state({"v": 2, "asof": ASOF.isoformat(), "complete": True, "asked": {}})
    assert depth.due(NIGHT) is None, "once a session"
    full = {f"S{i}": [ASOF.isoformat(), "2026-11-01", 1] for i in range(depth.per_night())}
    depth.save_state({"v": 2, "asof": ASOF.isoformat(), "complete": False, "asked": full})
    assert depth.due(NIGHT) is None, "at its budget"
    depth.save_state({"v": 2, "asof": ASOF.isoformat(), "complete": False, "asked": {}})
    assert depth.due(NIGHT) == ASOF
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert depth.due(NIGHT) is None


def test_a_turn_is_short_by_default_and_never_reaches_into_the_pre_open_hour(monkeypatch):
    from api.services import ffseed_preopen
    assert depth.slice_s() == 300
    _hold()
    monkeypatch.setattr(ffseed_preopen, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_preopen, "load_state", lambda: {})
    start = datetime.fromtimestamp(ffseed_preopen.start_ts(ASOF), ET)
    asked = []
    st = _sweep(_fetch_from(_vendor(), asked), now=start - timedelta(seconds=60))
    assert asked == [] and st["not_reached"] == 1, "inside the margin before the pre-open re-read: nothing asked"
    st = _sweep(_fetch_from(_vendor(), asked), now=start - timedelta(minutes=20))
    assert len(asked) == 1


def test_the_builder_tick_runs_it_when_nothing_else_is_due(monkeypatch):
    from api.services import data_sync, ffseed_intraday as fi
    seen = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "withdraw_npd_if_off", lambda: None)
    monkeypatch.setattr(ffseed, "forced_rebuild_due", lambda now: None)
    monkeypatch.setattr(ffseed, "should_build", lambda now: False)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now: None)
    monkeypatch.setattr(onemin, "pass_due", lambda now: None)
    monkeypatch.setattr(onemin, "catchup_due", lambda now=None: None)
    monkeypatch.setattr(fi, "eth_catchup_due", lambda now=None: None)
    monkeypatch.setattr(depth, "due", lambda now=None: ASOF)
    monkeypatch.setattr(depth, "sweep", lambda asof, now=None: seen.append(asof))
    assert ffseed.tick(NIGHT) is None and seen == [ASOF]
    seen.clear()
    monkeypatch.setattr(fi, "eth_catchup_due", lambda now=None: ASOF)
    monkeypatch.setattr(fi, "eth_catchup", lambda asof: None)
    ffseed.tick(NIGHT)
    assert seen == [], "the extended packs' catch-up first: one step a tick"


def test_a_sweep_stops_before_the_next_sessions_open():
    _hold()
    asked = []
    st = _sweep(_fetch_from(_vendor(), asked), now=datetime(2026, 12, 21, 3, 59, tzinfo=ET))
    assert asked == [] and st["not_reached"] == 1 and st["complete"] is False
