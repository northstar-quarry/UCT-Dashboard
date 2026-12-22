"""The 1m depth top-up (api/services/ffseed_onemin_depth.py): a thin name's stored 1m is read back from the vendor to the
1m pack's depth, once a symbol, prepend-only, never before its current run, never across a price-basis seam, and it
NEVER makes a whole-series claim (a copy still short stays unproved)."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_onemin as onemin, ffseed_onemin_depth as depth

ET = ZoneInfo("America/New_York")
ASOF = date(2026, 12, 18)                 # Fri
FIRST_HELD = date(2026, 12, 14)           # the store's 1m begins here (the pass's first reach)
QUIET = (date(2026, 11, 30), date(2026, 12, 11))   # no trade at all: a stretch of over seven days
TARGET = 60


def et(d: date, h: int, m: int) -> int:
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def _vendor(start=date(2026, 9, 1), end=ASOF, quiet=QUIET):
    """The vendor's 1m of a thin name: a pre-market print and three regular-session minutes a session, none in `quiet`."""
    out, d = [], start
    while d <= end:
        if ffseed.is_trading_day(d) and not (quiet and quiet[0] <= d <= quiet[1]):
            for i, (h, m) in enumerate(((8, 0), (9, 31), (11, 0), (12, 30))):
                px = round(10.0 + (d.toordinal() % 50) / 10 + i / 100, 2)
                out.append({"t": et(d, h, m), "o": px, "h": round(px + 0.05, 2), "l": round(px - 0.05, 2), "c": round(px + 0.01, 2), "v": 100 + i})
        d += timedelta(days=1)
    return out


def _fetch_from(rows, log=None):
    def fetch(sym, frm, to):
        if log is not None:
            log.append((sym, frm, to))
        return [dict(b) for b in rows if frm <= datetime.fromtimestamp(b["t"], ET).date() <= to]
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


def _sweep(fetch, **kw):
    kw.setdefault("split_listed", lambda s, a, b: False)
    return depth.sweep(ASOF, ["THIN"], fetch=fetch, deadline=60, now=datetime(2026, 12, 19, 1, 0, tzinfo=ET),
                       per_min=0, n_workers=1, **kw)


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
    # prepend only: every row held before is unchanged, and nothing at or after the first held minute was written
    stored = {r[0]: r for r in bs.get_bars("THIN", "1", 100000)}
    for b in held:
        assert stored[b["t"]][4] == b["c"]
    assert min(stored) < held[0]["t"]


def test_the_quiet_stretch_inside_the_answer_does_not_cut_the_copy():
    """Over seven days with no trade between the answer and the held rows: the provider span is noted (the server's own
    proof), or the read would stop at the gap and the copy stay short."""
    _hold()
    _sweep(_fetch_from(_vendor()))
    lo, hi = bars_fetch.proven_spans("THIN", "1")[0]
    assert lo <= et(QUIET[0] - timedelta(days=3), 8, 0) and hi >= et(FIRST_HELD, 8, 0)
    assert len(_pack_window()[0]) == TARGET


def test_it_asks_once_a_symbol_and_never_a_symbol_deep_enough():
    _hold()
    asked = []
    _sweep(_fetch_from(_vendor(), asked))
    assert len(asked) == 1 and asked[0][2] == FIRST_HELD, "one read, ending at the first held day"
    _sweep(_fetch_from(_vendor(), asked))
    assert len(asked) == 1, "the ledger: never asked again"
    bs.put_bars("DEEP", "1", _vendor(start=date(2026, 6, 1)))
    depth.sweep(ASOF, ["DEEP"], fetch=_fetch_from(_vendor(), asked), split_listed=lambda *a: False, deadline=60,
                now=datetime(2026, 12, 19, 1, 0, tzinfo=ET), per_min=0, n_workers=1)
    assert len(asked) == 1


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


# ---- when it runs ----------------------------------------------------------------------------------------------------

def test_it_runs_after_the_nights_packs_and_post_market_pass_and_never_inside_a_session(monkeypatch):
    night = datetime(2026, 12, 19, 1, 0, tzinfo=ET)      # Fri 12-18's night
    monkeypatch.setattr(onemin, "_published", lambda asof: asof <= ASOF)
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    assert depth.due(night) == ASOF
    assert depth.due(datetime(2026, 12, 18, 10, 0, tzinfo=ET)) is None, "inside a trading day's 04:00 to the build"
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: ASOF.isoformat())
    assert depth.due(night) is None, "the post-market pass first"
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    monkeypatch.setattr(onemin, "_published", lambda asof: False)
    assert depth.due(night) is None, "the packs first"
    monkeypatch.setattr(onemin, "_published", lambda asof: True)
    depth.save_state({"v": 1, "asof": ASOF.isoformat(), "complete": True, "topped": 0, "asked": {}})
    assert depth.due(night) is None, "once a session"
    depth.save_state({"v": 1, "asof": ASOF.isoformat(), "complete": False, "topped": depth.per_night(), "asked": {}})
    assert depth.due(night) is None, "at its budget"
    depth.save_state({"v": 1, "asof": ASOF.isoformat(), "complete": False, "topped": 0, "asked": {}})
    assert depth.due(night) == ASOF
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert depth.due(night) is None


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
    night = datetime(2026, 12, 19, 1, 0, tzinfo=ET)
    assert ffseed.tick(night) is None and seen == [ASOF]
    seen.clear()
    monkeypatch.setattr(fi, "eth_catchup_due", lambda now=None: ASOF)
    monkeypatch.setattr(fi, "eth_catchup", lambda asof: None)
    ffseed.tick(night)
    assert seen == [], "the extended packs' catch-up first: one step a tick"


def test_a_sweep_stops_before_the_next_sessions_open():
    _hold()
    asked = []
    st = depth.sweep(ASOF, ["THIN"], fetch=_fetch_from(_vendor(), asked), split_listed=lambda *a: False, deadline=60,
                     now=datetime(2026, 12, 21, 3, 59, tzinfo=ET), per_min=0, n_workers=1)
    assert asked == [] and st["not_reached"] == 1 and st["complete"] is False
