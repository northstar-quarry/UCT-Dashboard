"""Full-universe 1m for the first-frame seed (api/services/ffseed_onemin.py), the store's prefix trim
(bars_sqlite.prune_before), the prewarm's published active set, and the seed's nightly sequence and
forced rebuild (ffseed.nightly / tick / forced_rebuild_due)."""
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_prewarm, bars_sqlite as bs, ffseed, ffseed_onemin as onemin

ET = ZoneInfo("America/New_York")
REPO = Path(__file__).resolve().parents[1]
FRI = date(2026, 11, 20)
THU = date(2026, 11, 19)


@pytest.fixture(autouse=True)
def _private_data_dir(monkeypatch, tmp_path):
    """Every marker and the long-tail ledger go to a private directory: never the box's real DATA_DIR."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))


def et(d: date, h: int, m: int) -> int:
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


# ---- the calendar ----------------------------------------------------------------------------

def test_sessions_back_and_last_regular_minute_follow_the_nyse_calendar():
    assert onemin.prev_session(date(2026, 11, 27)) == date(2026, 11, 25)          # Thanksgiving
    assert onemin.sessions_back(date(2026, 11, 30), 5) == date(2026, 11, 23)     # Mon 30, Fri 27, Wed 25, Tue 24, Mon 23
    assert onemin.last_rth_minute_ts(FRI) == et(FRI, 15, 59)
    assert onemin.last_rth_minute_ts(date(2026, 11, 27)) == et(date(2026, 11, 27), 12, 59)   # half day
    assert onemin.session_start_ts(FRI) == et(FRI, 4, 0)


# ---- the plan --------------------------------------------------------------------------------

MON = date(2026, 11, 16)               # the fifth session back of FRI


def test_plan_skips_current_symbols_and_reaches_back_to_the_newest_minute_held():
    stored = {
        "CUR": et(FRI, 19, 59),       # the prewarm keeps it current: no call
        "RTH": et(FRI, 15, 59),       # reaches the last regular minute: no call
        "THIN": et(FRI, 15, 30),      # today, but short of the close: fetch today only
        "YDAY": et(THU, 16, 30),      # reaches yesterday: all of it again (its post-market may be short)
        "PART": et(THU, 11, 0),       # ...as here
        "LATE": et(THU, 19, 59),      # (an ET day, not a UTC one)
        "OLD": et(date(2026, 11, 17), 15, 59),   # missed for days: every one since, that one included
        "EDGE": et(MON, 9, 30),       # the fifth session back...
        "ANCIENT": et(date(2026, 11, 13), 15, 59),   # ...and no further
        "NONE": None,                 # nothing stored: the five
        "AHEAD": et(date(2026, 11, 23), 5, 0),       # (a row past the session: never from a day after it)
    }
    rth = {"AHEAD": et(FRI, 15, 0)}
    got = dict(onemin.plan(FRI, list(stored), stored.get, lambda s: rth.get(s, et(FRI, 15, 59))))
    assert got == {"THIN": FRI, "YDAY": THU, "PART": THU, "LATE": THU, "OLD": date(2026, 11, 17), "EDGE": MON, "ANCIENT": MON,
                   "NONE": MON, "AHEAD": FRI}
    # (#4724 LOW, review of #4752) from the NEXT session only where that session's post-market is held whole too
    done = {(THU, "YDAY"), (THU, "LATE"), (date(2026, 11, 17), "OLD"), (THU, "PART")}
    got = dict(onemin.plan(FRI, list(stored), stored.get, lambda s: rth.get(s, et(FRI, 15, 59)),
                           post_done=lambda d, s: (d, s) in done))
    assert got == {"THIN": FRI, "YDAY": FRI, "PART": THU, "LATE": FRI, "OLD": date(2026, 11, 18), "EDGE": MON, "ANCIENT": MON,
                   "NONE": MON, "AHEAD": FRI}


def test_a_session_half_held_is_made_whole():
    """A member read it until 11:00; the rest of it was never fetched again."""
    have = set(range(et(THU, 9, 30), et(THU, 11, 0), 60))
    full = [t for d in (THU, FRI) for t in range(et(d, 9, 30), et(d, 16, 0), 60)]

    def fetch(sym, frm, to):
        return [{"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for t in full if t >= et(frm, 0, 0)]
    onemin.backfill(FRI, ["A"], fetch=fetch, store=lambda s, rows, c: have.update(b["t"] for b in rows) or len(rows),
                    last_ts=lambda s: max(have), n_workers=1, rev=lambda s: 1)
    assert sorted(have) == full


def test_it_reaches_no_further_than_what_is_kept():
    assert onemin.REACH_SESSIONS == 5 == onemin.keep_sessions()


# ---- the pass --------------------------------------------------------------------------------

def test_backfill_fetches_the_plan_stores_rows_and_counts_failures():
    stored = {"A": None, "B": et(THU, 18, 0), "C": et(FRI, 19, 0), "BAD": None, "EMPTY": None}
    calls, writes = [], {}

    def fetch(sym, frm, to):
        calls.append((sym, frm, to))
        if sym == "BAD":
            raise RuntimeError("provider down")
        if sym == "EMPTY":
            return []
        return [{"t": et(FRI, 9, 30), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}] * 3

    def store(sym, rows, checked_at):
        writes[sym] = len(rows)
        return len(rows)

    st = onemin.backfill(FRI, list(stored), fetch=fetch, store=store, last_ts=stored.get, n_workers=2)
    assert sorted(calls) == [("A", MON, FRI), ("B", THU, FRI), ("BAD", MON, FRI), ("EMPTY", MON, FRI)]
    assert writes == {"A": 3, "B": 3}
    assert (st["current"], st["todo"], st["fetched"], st["rows"], st["failed"], st["empty"]) == (1, 4, 3, 6, 1, 1)


def test_backfill_stops_at_its_deadline():
    t = [0.0]

    def clock():
        return t[0]

    def fetch(sym, frm, to):
        t[0] += 10.0                   # every call takes 10 s
        return []

    st = onemin.backfill(FRI, ["A", "B", "C", "D"], fetch=fetch, store=lambda *a: 0,
                         last_ts=lambda s: None, n_workers=1, deadline=15.0, clock=clock)
    assert st["fetched"] == 2 and st["not_reached"] == 2


def test_the_default_write_is_the_range_repair_write(monkeypatch):
    from api.services import bars_fetch
    seen = {}

    class _Check:
        def __init__(self, t):
            seen["checked"] = t

        def __enter__(self):
            seen["inside"] = True

        def __exit__(self, *a):
            seen["inside"] = False

    monkeypatch.setattr(bars_fetch, "_provider_write", _Check)
    monkeypatch.setattr(bs, "put_bars", lambda sym, tf, rows, **k: seen.update(put=(sym, tf, len(rows), seen.get("inside"))) or len(rows))
    assert onemin._store("ZZ", [{"t": 1}], 123.0) == 1
    assert seen["checked"] == 123.0 and seen["put"] == ("ZZ", "1", 1, True)


# ---- the retention ---------------------------------------------------------------------------

def _ledger(**symbols):
    return {"v": 1, "symbols": {k: dict(v) for k, v in symbols.items()}}


def test_retention_never_runs_without_the_active_set_or_when_off():
    asked = []
    prune = lambda syms, cutoff: asked.append((syms, cutoff)) or 7
    led = _ledger(AAA={"first": "2026-11-19", "active": None})
    assert onemin.retention(FRI, ["AAA"], protected=None, keep=5, prune=prune, ledger=led,
                            first_ts=lambda s: None) == {"skipped": "active set unknown"}
    assert onemin.retention(FRI, ["AAA"], protected=frozenset(), keep=0, prune=prune, ledger=led,
                            first_ts=lambda s: None) == {"skipped": "disabled"}
    assert asked == []


def test_retention_trims_only_what_this_pass_wrote_for_long_idle_symbols():
    asked = []
    prune = lambda syms, cutoff: asked.append((syms, cutoff)) or 7
    led = _ledger(
        FILLED={"first": "2026-11-12", "active": None},          # the pass's own: trimmed
        IDLE={"first": "2026-11-12", "active": "2026-11-05"},    # active 15 days ago: trimmed
        RECENT={"first": "2026-11-12", "active": "2026-11-16"},  # active 4 days ago: kept
        ACTIVE={"first": "2026-11-12", "active": None},          # active today: kept
        OLDER={"first": "2026-11-17", "active": None},           # holds 1m from before the pass's first fill: kept
    )
    first = {"FILLED": et(date(2026, 11, 12), 4, 0), "IDLE": et(date(2026, 11, 13), 9, 30),
             "RECENT": et(date(2026, 11, 12), 4, 0), "ACTIVE": et(date(2026, 11, 12), 4, 0),
             "OLDER": et(date(2026, 3, 2), 9, 30), "NOTFILLED": et(date(2026, 1, 2), 9, 30)}
    out = onemin.retention(FRI, ["filled", "IDLE", "RECENT", "ACTIVE", "OLDER", "NOTFILLED"],
                           protected=frozenset({"ACTIVE", "SPY"}), keep=5, prune=prune, ledger=led,
                           first_ts=first.get, idle_days=10)
    assert asked == [(["FILLED", "IDLE"], et(date(2026, 11, 16), 4, 0))]   # 5 sessions: Fri 20 .. Mon 16
    assert out["skipped"] == {"not_filled": 1, "active": 1, "recently_active": 1, "older_rows": 1}
    assert out["deleted"] == 7 and out["eligible"] == 2
    assert led["symbols"]["ACTIVE"]["active"] == "2026-11-20"             # today's active set is recorded


def test_the_ledger_records_what_the_pass_stored_and_when_each_was_active(monkeypatch):
    monkeypatch.setattr(onemin, "protected_symbols", lambda: frozenset({"B"}))
    stored = {"A": None, "B": None, "EMPTY": None, "BAD": None, "REJ": None, "CUR": et(FRI, 19, 0)}

    def fetch(sym, frm, to):
        if sym == "BAD":
            raise RuntimeError("down")
        return [] if sym == "EMPTY" else [{"t": et(FRI, 9, 30)}]

    # REJ: the provider answered but the store kept none of it (every row refused): not the pass's
    onemin.backfill(FRI, list(stored), fetch=fetch, store=lambda sym, rows, t: 0 if sym == "REJ" else len(rows),
                    last_ts=stored.get, n_workers=1)
    led = onemin.load_ledger()
    assert led["symbols"] == {"A": {"first": "2026-11-16", "active": None},
                              "B": {"first": "2026-11-16", "active": "2026-11-20"}}
    # a later pass from a later day never moves `first` forward
    onemin.backfill(date(2026, 11, 23), ["A"], fetch=fetch, store=lambda sym, rows, t: len(rows),
                    last_ts=lambda s: None, n_workers=1)
    assert onemin.load_ledger()["symbols"]["A"]["first"] == "2026-11-16"


def test_an_unreadable_ledger_reads_as_empty_and_trims_nothing(tmp_path):
    (tmp_path / "ffseed_1m_longtail.json").write_text("{not json", encoding="ascii")
    assert onemin.load_ledger() == {"v": 1, "symbols": {}}
    asked = []
    out = onemin.retention(FRI, ["AAA"], protected=frozenset(), keep=5,
                           prune=lambda syms, cutoff: asked.append(syms) or 0, first_ts=lambda s: None)
    assert asked == [] and out["eligible"] == 0


def test_the_prewarm_publishes_its_active_set_and_the_retention_reads_it(monkeypatch):
    monkeypatch.setattr(bars_prewarm, "_ACTIVE_INTRADAY", None)
    assert onemin.protected_symbols() is None
    bars_prewarm._publish_active_intraday(["spy", "AAPL", ""])
    assert onemin.protected_symbols() == frozenset({"SPY", "AAPL"})
    # and the prewarm pass really calls the publisher with the set it warms
    src = (REPO / "api/services/bars_prewarm.py").read_text(encoding="utf-8")
    assert "    _publish_active_intraday(_active_intraday)\n" in src
    assert src.index("_active_intraday = (") < src.index("    _publish_active_intraday(_active_intraday)\n")


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    yield tmp_path
    bs.bump_db_epoch()


def _bars(ts):
    return [{"t": t, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 100} for t in ts]


def test_prune_before_deletes_only_the_named_series_rows_older_than_the_cutoff(store):
    cut = et(FRI, 4, 0)
    old = [et(THU, 9, 30), et(THU, 9, 31)]
    new = [et(FRI, 9, 30), et(FRI, 9, 31)]
    for sym in ("AAA", "BBB", "KEEP"):
        bs.put_bars(sym, "1", _bars(old + new))
    bs.put_bars("AAA", "5", _bars([et(THU, 9, 30)]))
    rev_before = bs.series_meta("AAA", "1")["history_rev"]
    n = bs.prune_before(["AAA", "bbb", "NOPE"], "1", cut, chunk=1)
    assert n == 4
    assert [r[0] for r in bs.get_bars("AAA", "1", 100)] == new
    assert [r[0] for r in bs.get_bars("BBB", "1", 100)] == new
    assert [r[0] for r in bs.get_bars("KEEP", "1", 100)] == old + new        # not named: untouched
    assert [r[0] for r in bs.get_bars("AAA", "5", 100)] == [et(THU, 9, 30)]   # another timeframe: untouched
    assert bs.series_meta("AAA", "1")["history_rev"] > rev_before             # the one-writer rule
    assert bs.prune_before(["AAA"], "1", cut) == 0                             # idempotent


# ---- the nightly sequence and the forced rebuild ---------------------------------------------

@pytest.fixture
def seq(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    log = []
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: log.append(("backfill", asof)) or {"not_reached": 0})
    monkeypatch.setattr(onemin, "retention", lambda asof: log.append(("retention", asof)))
    monkeypatch.setattr(onemin, "catchup_due", lambda now=None: None)   # the one-time post-market catch-up: its own tests
    # the intraday completion pass (ffseed_intraday) runs between the 1m pass and the build: it is the
    # provider's here, so it is stubbed out; tests/test_ffseed_intraday.py pins its place in the sequence
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "complete_session", lambda asof, **kw: {})

    def bp(asof):
        log.append(("publish", asof))
        return {"build": "B", "asof": asof.isoformat(), "tfs": {}}
    monkeypatch.setattr(ffseed, "build_and_publish", bp)
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    return log


def test_nightly_backfills_then_publishes_then_trims(seq, monkeypatch):
    ffseed.nightly(FRI)
    assert seq == [("backfill", FRI), ("publish", FRI), ("retention", FRI)]
    assert ffseed._read_marker() == 20261120
    seq.clear()
    monkeypatch.setenv("FFSEED_1M_BACKFILL", "0")
    ffseed.nightly(FRI)
    assert seq == [("publish", FRI), ("retention", FRI)]


def test_a_failed_backfill_or_retention_never_stops_the_publish(seq, monkeypatch):
    def boom(asof, **kw):
        raise RuntimeError("x")
    monkeypatch.setattr(onemin, "backfill", boom)
    monkeypatch.setattr(onemin, "retention", boom)
    assert ffseed.nightly(FRI)["asof"] == "2026-11-20"
    assert seq == [("publish", FRI)]


SAT = datetime(2026, 11, 21, 10, 0, tzinfo=ET)


def test_forced_rebuild_of_the_newest_session_runs_once(seq, monkeypatch):
    ffseed._write_marker(20261120)                       # Friday already published
    onemin._write_pass_marker("2026-11-20/eth")          # and its 1m pass done, the post-market included
    assert ffseed.tick(SAT) is None and seq == []        # nothing due
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-20")
    assert ffseed.tick(SAT)["asof"] == "2026-11-20"
    assert seq == [("backfill", FRI), ("publish", FRI), ("retention", FRI)]
    seq.clear()
    assert ffseed.tick(SAT) is None and seq == []        # done once; the variable may stay set


def test_a_session_is_forced_once_more_by_a_new_suffix_and_only_once(seq, monkeypatch):
    ffseed._write_marker(20261120)
    onemin._write_pass_marker("2026-11-20/eth")
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-20")
    assert ffseed.tick(SAT)["asof"] == "2026-11-20"
    seq.clear()
    assert ffseed.tick(SAT) is None and seq == []        # spent
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-20#2")
    assert ffseed.tick(SAT)["asof"] == "2026-11-20"      # the same session, forced once more
    assert ("publish", FRI) in seq
    seq.clear()
    assert ffseed.tick(SAT) is None and seq == []        # and that one is spent too
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-19#2")
    assert ffseed.forced_rebuild_due(SAT) is None        # a suffix never forces an older session


@pytest.mark.parametrize("value", ["2026-11-19", "2026-11-23", "11/20/2026"])
def test_forced_rebuild_is_refused_for_anything_but_the_newest_closed_session(seq, monkeypatch, value):
    ffseed._write_marker(20261120)
    onemin._write_pass_marker("2026-11-20/eth")
    monkeypatch.setenv("FFSEED_FORCE_ASOF", value)
    assert ffseed.forced_rebuild_due(SAT) is None
    assert ffseed.tick(SAT) is None and seq == []


# ---- the pass right after the close, and on a boot after it ------------------------------------

@pytest.mark.parametrize("now, marker, want", [
    (datetime(2026, 11, 20, 16, 10, tzinfo=ET), "", THU),          # before 16:20: the newest closed is Thursday
    (datetime(2026, 11, 20, 16, 10, tzinfo=ET), "2026-11-19", None),
    (datetime(2026, 11, 20, 16, 25, tzinfo=ET), "2026-11-19", FRI),  # Friday's pass is due
    (datetime(2026, 11, 20, 19, 5, tzinfo=ET), "2026-11-20", None),  # a boot after it ran: nothing
    (datetime(2026, 11, 21, 10, 0, tzinfo=ET), "2026-11-19", FRI),   # a Saturday boot catches Friday up
])
def test_pass_due(monkeypatch, tmp_path, now, marker, want):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    if marker:
        onemin._write_pass_marker(marker)
    assert onemin.pass_due(now) == want
    monkeypatch.setenv("FFSEED_1M_BACKFILL", "0")
    assert onemin.pass_due(now) is None


# (2026-12-11) the post-market pass outside the build: after the session's packs are out, until the next 04:00
@pytest.mark.parametrize("now, marker, published, want", [
    (datetime(2026, 11, 20, 20, 12, tzinfo=ET), "2026-11-20", 20261119, None),   # before the build: the build's own pass
    (datetime(2026, 11, 20, 20, 5, tzinfo=ET), "2026-11-20", 20261120, None),    # 20:00 closed, not yet settled
    (datetime(2026, 11, 20, 21, 30, tzinfo=ET), "2026-11-20", 20261120, FRI),    # what the build's pass left
    (datetime(2026, 11, 20, 21, 30, tzinfo=ET), "2026-11-20/eth", 20261120, None),
    (datetime(2026, 11, 21, 10, 0, tzinfo=ET), "2026-11-20", 20261120, FRI),     # a Saturday boot
    (datetime(2026, 11, 23, 3, 59, tzinfo=ET), "2026-11-20", 20261120, FRI),     # until the next session's 04:00...
    (datetime(2026, 11, 23, 4, 0, tzinfo=ET), "2026-11-20", 20261120, None),     # ...never inside it
    (datetime(2026, 11, 23, 10, 0, tzinfo=ET), "2026-11-20", 20261120, None),
    (datetime(2026, 11, 27, 17, 10, tzinfo=ET), "2026-11-27", 20261127, date(2026, 11, 27)),   # a half day: 17:00 + 10
    (datetime(2026, 11, 27, 17, 5, tzinfo=ET), "2026-11-27", 20261127, None),
])
def test_the_post_market_pass_is_due_after_the_build_until_the_next_session(monkeypatch, now, marker, published, want):
    onemin._write_pass_marker(marker)
    ffseed._write_marker(published)
    assert onemin.pass_due(now) == want
    monkeypatch.setenv("FFSEED_1M_ETH", "0")
    assert onemin.pass_due(now) is None


def test_run_pass_records_only_a_complete_pass(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    at_1630 = datetime(2026, 11, 20, 16, 30, tzinfo=ET)
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: {"not_reached": 3})
    onemin.run_pass(FRI, now=at_1630)
    assert onemin.read_pass_marker() == ""                      # cut short by its deadline: not done
    asked = []
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: asked.append(kw["eth"]) or {"not_reached": 0})
    onemin.run_pass(FRI, now=at_1630)
    assert onemin.read_pass_marker() == "2026-11-20" and asked == [False]
    at_2015 = datetime(2026, 11, 20, 20, 15, tzinfo=ET)
    onemin.run_pass(FRI, now=at_2015)                           # the packs are not out: never outside the build
    assert onemin.read_pass_marker() == "2026-11-20" and asked == [False, False]
    onemin.run_pass(FRI, now=at_2015, build=True)               # the build's own pass reads the post-market
    assert onemin.read_pass_marker() == "2026-11-20/eth" and asked == [False, False, True]
    monkeypatch.setenv("FFSEED_1M_ETH", "0")                    # off: the regular close's pass...
    onemin.run_pass(FRI, now=at_2015, build=True)
    assert asked[-1] is False and onemin.read_pass_marker() == "2026-11-20/eth"   # ...never undoing a complete one


def test_a_missed_night_never_brings_a_post_market_pass_into_the_next_session(monkeypatch):
    """(review of #4752, 1) a 10:00 boot after a night the pass missed would have read ~11.7k symbols' post-market in
    the session, on the worker's 300/min."""
    asked = []
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: asked.append(kw["eth"]) or {"not_reached": 0})
    ffseed._write_marker(20261120)
    onemin.run_pass(FRI, now=datetime(2026, 11, 23, 10, 0, tzinfo=ET), build=True)
    onemin.run_pass(FRI, now=datetime(2026, 11, 23, 3, 59, tzinfo=ET))
    assert asked == [False, True]


def test_the_builds_pass_never_holds_the_build_past_21_00(monkeypatch):
    """(review of #4752, 2) a 20:10 post-market pass cut at its 45 minutes left the marker, and the build's pass took
    45 more: the build slipped ~90 minutes."""
    got = []
    onemin._write_pass_marker("2026-11-20")                     # the 16:20 regular-session pass is done
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: got.append((kw["eth"], kw.get("deadline"))) or {"not_reached": 1})
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 20, 20, tzinfo=ET), build=True)        # the first post-market pass
    assert got[-1] == (True, 40 * 60.0) and onemin._eth_tried() == "2026-11-20"
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 20, 50, tzinfo=ET), build=True)        # a retry: regular only
    assert got[-1] == (False, 10 * 60.0)
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 21, 20, tzinfo=ET), build=True)        # past 21:00: no wait at all
    assert got[-1] == (False, 0.0)
    onemin.run_pass(FRI, now=datetime(2026, 11, 21, 10, 0, tzinfo=ET), build=True)         # a forced rebuild next day
    assert got[-1] == (False, None)
    assert onemin.read_pass_marker() == "2026-11-20"           # every one was cut short: nothing recorded
    monkeypatch.setenv("FFSEED_1M_BUILD_BY_MIN", str(22 * 60))
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 21, 20, tzinfo=ET), build=True)
    assert got[-1] == (False, 40 * 60.0)


def test_a_boot_after_the_close_runs_the_pass_before_the_build_is_due(seq):
    ffseed._write_marker(20261119)                       # Thursday's seed is out
    boot = datetime(2026, 11, 20, 19, 5, tzinfo=ET)      # a worker deploy at 19:00 ET
    assert ffseed.tick(boot) is None
    assert seq == [("backfill", FRI)]                    # the pass, no build yet
    assert onemin.read_pass_marker() == "2026-11-20"
    seq.clear()
    assert ffseed.tick(datetime(2026, 11, 20, 19, 35, tzinfo=ET)) is None and seq == []   # done once
    m = ffseed.tick(datetime(2026, 11, 20, 20, 20, tzinfo=ET))                             # build time
    assert m["asof"] == "2026-11-20"
    assert seq == [("backfill", FRI), ("publish", FRI), ("retention", FRI)]               # build waits on its pass


def test_before_the_close_no_pass_for_today_runs(seq):
    ffseed._write_marker(20261119)
    onemin._write_pass_marker("2026-11-19")
    assert ffseed.tick(datetime(2026, 11, 20, 14, 0, tzinfo=ET)) is None
    assert seq == []


# ---- the proof: the pass read the symbol's as-of session whole -----------------------------------
# (2026-12-05) 3,996 of the 1m ext pack's 8,224 symbols ended before the closing minute on build 20261205T0442Z; a
# device handed none of them out as complete, although this pass had asked the provider for each after the close.

def _min_bars(d, h, m, n=3):
    return [{"t": et(d, h, m + i), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(n)]


def test_the_pass_proves_a_symbol_it_read_after_the_close_and_only_with_bars_of_the_asof_day(monkeypatch):
    stored = {"THIN": et(FRI, 11, 0), "YONLY": None, "EMPTY": None, "NOREV": et(FRI, 11, 0)}
    answers = {"THIN": _min_bars(FRI, 11, 0), "YONLY": _min_bars(THU, 11, 0), "EMPTY": [], "NOREV": _min_bars(FRI, 11, 0)}
    revs = {"THIN": 4, "YONLY": 5, "EMPTY": 6}                       # NOREV: its revision cannot be read
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 16, 20)))
    st = onemin.backfill(FRI, list(stored), fetch=lambda s, f, t: answers[s], store=lambda s, r, c: len(r),
                         last_ts=stored.get, n_workers=1, rev=lambda s: revs[s])
    led = onemin.load_complete(FRI)
    assert led["symbols"] == {"THIN": [4, float(et(FRI, 16, 20))]} and st["proved"] == 1
    assert onemin.load_complete(THU)["symbols"] == {}               # another session's ledger is empty
    # asked BEFORE the regular close had settled: the answer may hold a forming minute, nothing is proven
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 16, 0)) + 30)
    st = onemin.backfill(FRI, ["EARLY"], fetch=lambda s, f, t: _min_bars(FRI, 15, 50), store=lambda s, r, c: len(r),
                         last_ts=lambda s: None, n_workers=1, rev=lambda s: 9)
    assert st["proved"] == 0 and "EARLY" not in onemin.load_complete(FRI)["symbols"]
    assert onemin.load_complete(FRI)["symbols"] == {"THIN": [4, float(et(FRI, 16, 20))]}   # ...and what was proven stays


def test_the_proof_holds_until_the_series_is_written_again_and_only_when_no_5m_bucket_shows_a_later_trade():
    led = {"v": 1, "asof": FRI.isoformat(), "symbols": {"THIN": [4, 1.0], "MOVED": [4, 1.0], "LATER": [4, 1.0],
                                                         "GONE": [4, 1.0], "SAMEBKT": [4, 1.0]}}
    revs = {"THIN": 4, "MOVED": 5, "LATER": 4, "GONE": 4, "SAMEBKT": 4}
    tails = {("THIN", "1"): et(FRI, 11, 2), ("THIN", "5"): et(FRI, 11, 0),
             ("MOVED", "1"): et(FRI, 11, 2),
             ("LATER", "1"): et(FRI, 11, 2), ("LATER", "5"): et(FRI, 11, 5),      # a 5m bucket after the last minute
             ("SAMEBKT", "1"): et(FRI, 11, 0), ("SAMEBKT", "5"): et(FRI, 11, 0)}  # GONE: no 1m bar of the day held
    led["symbols"].update({"LIGHT": [4, 1.0], "PAST": [4, 1.0]})
    revs.update({"LIGHT": 4, "PAST": 4})
    tails.update({("LIGHT", "1"): et(FRI, 11, 1), ("LIGHT", "5"): et(FRI, 11, 0),   # its 1m lacks volume the 5m has
                  ("PAST", "1"): et(FRI, 11, 7), ("PAST", "5"): et(FRI, 11, 0)})    # the 1m runs past the 5m held
    vols = {"LIGHT": (1000.0, 600.0), "PAST": (1000.0, 0.0)}
    ok = onemin.known_complete(FRI, rev=revs.get, ledger=led, day_tail=lambda s, tf, d: tails.get((s, tf)),
                               bucket_vol=lambda s, t5: vols.get(s, (500.0, 500.0)))
    assert ok("THIN") and ok("thin") and ok("SAMEBKT") and ok("PAST")
    assert not ok("MOVED") and not ok("LATER") and not ok("GONE") and not ok("NEVER") and not ok("LIGHT")
    # the plan: an after-hours row is not the last regular minute, and a proven symbol is not asked again
    stored = {"AH": et(FRI, 17, 5), "AHFULL": et(FRI, 17, 5), "THIN": et(FRI, 11, 2), "LATER": et(FRI, 11, 2)}
    rth = {"AH": et(FRI, 14, 0), "AHFULL": et(FRI, 15, 59)}
    assert dict(onemin.plan(FRI, list(stored), stored.get, rth.get, ok)) == {"AH": FRI, "LATER": FRI}

    def broken(sym):
        raise RuntimeError("store down")
    assert not onemin.known_complete(FRI, rev=broken, ledger=led, day_tail=lambda s, tf, d: 1,
                                     bucket_vol=lambda s, t5: (1.0, 1.0))("THIN")


# ---- the post-market (2026-12-11) ----------------------------------------------------------------
# On 12-08 and 12-09 the long-tail symbols' 1m in this store stopped at 16:29-16:33 for good (RIVN, S, U, VTI, SNOW,
# KO...): the 16:20 pass read them then, and a session that reaches the last regular minute counted as done. Web's
# local store (the edge's fallback) and the packs read this store; the vendor and bars-api held every minute.

def _rows(ts):
    return [{"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for t in ts]


def test_the_extended_session_ends_four_hours_after_the_regular_close(monkeypatch):
    half = date(2026, 11, 27)
    assert onemin.eth_close_ts(FRI) == et(FRI, 20, 0) and onemin.last_eth_minute_ts(FRI) == et(FRI, 19, 59)
    assert onemin.eth_close_ts(half) == et(half, 17, 0) and onemin.last_eth_minute_ts(half) == et(half, 16, 59)
    assert onemin.eth_due_ts(FRI) == et(FRI, 20, 10)
    monkeypatch.setenv("FFSEED_1M_ETH_SETTLE_MIN", "25")
    assert onemin.eth_due_ts(FRI) == et(FRI, 20, 25)


def test_after_the_extended_close_a_session_held_to_the_regular_close_is_read_again_from_the_close():
    stored = {
        "CUT": et(FRI, 16, 33),       # read by the 16:20 pass: its post-market cut where the pass read it
        "RTHEND": et(FRI, 15, 59),    # no trade after the close when it was read
        "WHOLE": et(FRI, 19, 59),     # holds the last extended minute: nothing after it
        "PROVED": et(FRI, 17, 0),     # read again after the extended close already
        "THIN": et(FRI, 15, 30),      # its regular session is not held whole: planned as without `eth`
        "NONE": None,
    }
    rth = {s: et(FRI, 15, 59) for s in ("CUT", "RTHEND", "WHOLE", "PROVED")}
    close = et(FRI, 16, 0)
    assert dict(onemin.plan(FRI, list(stored), stored.get, rth.get)) == {"THIN": FRI, "NONE": MON}
    got = dict(onemin.plan(FRI, list(stored), stored.get, rth.get, eth=True, eth_proven=lambda s: s == "PROVED"))
    assert got == {"CUT": close, "RTHEND": close, "THIN": FRI, "NONE": MON}
    # proven for its regular session (a thin symbol whose last regular trade was 15:30): read from the close too
    assert dict(onemin.plan(FRI, ["THIN"], stored.get, rth.get, lambda s: True, eth=True)) == {"THIN": close}
    # a half day: the regular close is 13:00 and the last extended minute 16:59
    half = date(2026, 11, 27)
    held = {"A": et(half, 13, 40), "B": et(half, 16, 59)}
    assert dict(onemin.plan(half, ["A", "B"], held.get, lambda s: et(half, 12, 59), eth=True)) == {"A": et(half, 13, 0)}


def test_the_post_market_pass_writes_the_minutes_after_the_cut_and_proves_even_an_empty_answer(monkeypatch):
    have = {"CUT": set(range(et(FRI, 4, 0), et(FRI, 16, 34), 60)), "QUIET": set(range(et(FRI, 9, 30), et(FRI, 16, 0), 60))}
    vendor = {"CUT": list(range(et(FRI, 4, 0), et(FRI, 20, 0), 60)), "QUIET": sorted(have["QUIET"])}
    revs = {"CUT": 1, "QUIET": 1}
    asked = []

    def fetch(sym, frm, to):
        asked.append((sym, frm, to))
        lo = frm if isinstance(frm, int) else et(frm, 0, 0)
        return _rows(t for t in vendor[sym] if t >= lo)

    def store(sym, rows, checked):
        have[sym].update(b["t"] for b in rows)
        revs[sym] += 1
        return len(rows)

    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 20, 15)))
    st = onemin.backfill(FRI, ["CUT", "QUIET"], fetch=fetch, store=store, last_ts=lambda s: max(have[s]),
                         rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False, eth_proven=lambda s: False,
                         n_workers=1, rev=revs.get, eth=True, per_min=0)
    assert asked == [("CUT", et(FRI, 16, 0), FRI), ("QUIET", et(FRI, 16, 0), FRI)]   # the post-market only
    assert sorted(have["CUT"]) == vendor["CUT"]                                       # 16:34..19:59 now held
    assert (st["eth"], st["post_only"], st["rows"], st["empty"]) == (True, 2, 240, 1)
    assert onemin.load_complete(FRI)["symbols"] == {"CUT": [2, float(et(FRI, 20, 15))], "QUIET": [1, float(et(FRI, 20, 15))]}
    # the build's own pass right after it asks neither again
    eth_ok = onemin.known_complete(FRI, rev=revs.get, day_tail=lambda s, tf, d: et(FRI, 15, 59),
                                   bucket_vol=lambda s, t5: (1.0, 1.0), after=onemin.eth_due_ts(FRI))
    assert onemin.plan(FRI, ["CUT", "QUIET"], lambda s: max(have[s]), lambda s: et(FRI, 15, 59), eth=True,
                       eth_proven=eth_ok) == []


def test_a_post_market_proof_needs_a_read_after_the_extended_close():
    led = {"v": 1, "asof": FRI.isoformat(), "symbols": {"EARLY": [4, float(et(FRI, 16, 30))],
                                                         "LATE": [4, float(et(FRI, 20, 15))]}}
    kw = dict(rev=lambda s: 4, ledger=led, day_tail=lambda s, tf, d: et(FRI, 15, 59), bucket_vol=lambda s, t5: (1.0, 1.0))
    assert onemin.known_complete(FRI, **kw)("EARLY") and onemin.known_complete(FRI, **kw)("LATE")
    ok = onemin.known_complete(FRI, after=onemin.eth_due_ts(FRI), **kw)
    assert ok("LATE") and not ok("EARLY")


def test_the_post_market_read_asks_the_provider_from_the_close_in_ms(monkeypatch):
    from api.services import bars_fetch
    got = []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range",
                        lambda sym, tf, frm, to, raise_errors=False: got.append((sym, tf, frm, to, raise_errors)) or [])
    onemin._fetch("A", et(FRI, 16, 0), FRI)
    onemin._fetch("A", THU, FRI)
    assert got == [("A", "1", str(et(FRI, 16, 0) * 1000), "2026-11-20", True), ("A", "1", "2026-11-19", "2026-11-20", True)]


def test_the_builds_pass_reads_the_post_market_and_what_it_leaves_follows_the_build(seq, monkeypatch):
    ffseed._write_marker(20261119)
    onemin._write_pass_marker("2026-11-20")              # the 16:20 pass is done
    kws, left = [], [5]

    def backfill(asof, **kw):
        kws.append((asof, kw.get("eth"), kw.get("deadline")))
        n, left[0] = left[0], 0
        return {"not_reached": n}
    monkeypatch.setattr(onemin, "backfill", backfill)
    assert ffseed.tick(datetime(2026, 11, 20, 20, 11, tzinfo=ET)) is None and kws == []   # the build's own pass does it
    m = ffseed.tick(datetime(2026, 11, 20, 20, 30, tzinfo=ET))                             # build time
    assert m["asof"] == "2026-11-20" and kws == [(FRI, True, 30 * 60.0)]                  # bounded to 21:00, cut short
    assert onemin.read_pass_marker() == "2026-11-20"
    assert ffseed.tick(datetime(2026, 11, 20, 21, 30, tzinfo=ET)) is None                 # after the build: the rest
    assert kws[-1] == (FRI, True, None) and onemin.read_pass_marker() == "2026-11-20/eth"
    assert ffseed.tick(datetime(2026, 11, 20, 22, 0, tzinfo=ET)) is None and len(kws) == 2  # once


# ---- the catch-up: the post-market already stored short, once ---------------------------------------

def test_post_market_rows_keep_each_sessions_post_market_and_nothing_else():
    half, sat = date(2026, 11, 27), date(2026, 11, 21)
    ts = [et(THU, 15, 59), et(THU, 16, 0), et(THU, 19, 59), et(THU, 20, 0), et(FRI, 3, 0),
          et(half, 12, 59), et(half, 13, 0), et(half, 16, 59), et(half, 17, 0), et(sat, 17, 0)]
    assert [b["t"] for b in onemin.post_market_rows(_rows(ts))] == [et(THU, 16, 0), et(THU, 19, 59),
                                                                     et(half, 13, 0), et(half, 16, 59)]


def test_the_catch_up_reads_each_symbol_once_writes_only_its_post_market_and_resumes():
    now = {"t": 0.0}
    calls, written = [], {}

    def fetch(sym, frm, to):
        calls.append((sym, frm, to))
        if sym == "A":
            now["t"] = 100.0                              # the deadline passes during A
        if sym == "BAD":
            raise RuntimeError("provider")
        return _rows([et(MON, 15, 0), et(MON, 17, 0), et(FRI, 15, 0), et(FRI, 16, 30), et(FRI, 20, 30)])

    def store(sym, rows, checked):
        written.setdefault(sym, []).extend(b["t"] for b in rows)
        return len(rows)

    syms = ["A", "B", "BAD", "C"]
    st = onemin.eth_catchup(FRI, syms, fetch=fetch, store=store, n_workers=1, deadline=50, clock=lambda: now["t"], per_min=0,
                            stored_open=lambda s, tf, t: 1.0, split_listed=lambda *a: False)
    assert calls == [("A", MON, FRI)] and written == {"A": [et(MON, 17, 0), et(FRI, 16, 30)]}
    assert (st["fetched"], st["not_reached"], st["complete"]) == (1, 3, False)
    assert onemin.load_catchup()["done"] == ["A"]
    st = onemin.eth_catchup(FRI, syms, fetch=fetch, store=store, n_workers=1, deadline=50, clock=lambda: now["t"], per_min=0,
                            stored_open=lambda s, tf, t: 1.0, split_listed=lambda *a: False)
    assert [c[0] for c in calls] == ["A", "B", "BAD", "C"]                    # A is not asked again
    assert (st["fetched"], st["failed"], st["complete"]) == (2, 1, True)
    assert onemin.load_catchup()["done"] == ["A", "B", "C"] and set(written) == {"A", "B", "C"}


def test_the_catch_up_is_due_once_after_the_nights_post_market_pass_outside_the_builders_hours(monkeypatch):
    night, sat = datetime(2026, 11, 20, 22, 0, tzinfo=ET), datetime(2026, 11, 21, 1, 0, tzinfo=ET)
    onemin._write_pass_marker("2026-11-20")
    assert onemin.catchup_due(night) is None                   # the night's own post-market pass comes first
    onemin._write_pass_marker("2026-11-20/eth")
    assert onemin.catchup_due(night) == FRI and onemin.catchup_due(sat) == FRI
    assert onemin.catchup_due(datetime(2026, 11, 23, 3, 0, tzinfo=ET)) == FRI    # Monday before 04:00
    assert onemin.catchup_due(datetime(2026, 11, 20, 19, 0, tzinfo=ET)) is None  # before the build: the loop's hours
    onemin.save_catchup({"v": 1, "asof": "2026-11-19", "done": ["A"], "complete": False})
    assert onemin.catchup_due(night) == THU                    # a window once started is finished as it was
    monkeypatch.setenv("FFSEED_1M_ETH_CATCHUP", "0")
    assert onemin.catchup_due(night) is None
    monkeypatch.delenv("FFSEED_1M_ETH_CATCHUP")
    onemin.save_catchup({"v": 1, "asof": "2026-11-19", "done": [], "complete": True})
    assert onemin.catchup_due(night) is None and onemin.catchup_due(sat) is None


def test_the_builder_tick_runs_the_catch_up_when_nothing_else_is_due(seq, monkeypatch):
    ffseed._write_marker(20261120)
    onemin._write_pass_marker("2026-11-20/eth")
    monkeypatch.setattr(onemin, "catchup_due", lambda now=None: FRI)
    monkeypatch.setattr(onemin, "eth_catchup", lambda asof: seq.append(("catchup", asof)))
    assert ffseed.tick(SAT) is None and seq == [("catchup", FRI)]


# ---- the snapshot (review of #4752: one whole-market call skips the names with no trade after their newest minute) --

def test_the_snapshot_names_each_symbols_newest_trade_and_is_refused_when_stale():
    close = onemin.eth_close_ts(FRI)
    snap = {"QUIET": {"last_trade_ns": et(FRI, 15, 59) * 10**9, "min_t_ms": et(FRI, 15, 59) * 1000, "min_close": 9.5,
                      "min_v": 300},
            "PINNED": {"last_trade_ns": et(FRI, 16, 0) * 10**9, "min_t_ms": et(FRI, 18, 40) * 1000},  # lastTrade pinned
            "BRK.B": {"last_trade_ns": None, "min_t_ms": et(FRI, 17, 0) * 1000},
            "BRK-B": {"last_trade_ns": None, "min_t_ms": et(FRI, 16, 10) * 1000},    # two vendor tickers: the newer
            "NOMIN": {"last_trade_ns": et(FRI, 15, 30) * 10**9, "min_t_ms": None},
            "NOTIME": {"last_trade_ns": None, "min_t_ms": None}}
    newest = onemin.snapshot_newest(snap, {"data_at_newest": close - 1}, FRI)
    assert newest == {"QUIET": (et(FRI, 15, 59), et(FRI, 15, 59), 9.5, 300), "PINNED": (et(FRI, 18, 40), et(FRI, 18, 40), None, None),
                      "BRK-B": (et(FRI, 17, 0), et(FRI, 17, 0), None, None), "NOMIN": (et(FRI, 15, 30), None, None, None)}
    assert onemin.snapshot_newest(snap, {"data_at_newest": close - 15 * 60}, FRI) is None    # a delayed snapshot
    assert onemin.snapshot_newest(snap, None, FRI) is None and onemin.snapshot_newest({}, {"data_at_newest": close}, FRI) is None
    rows = {("QUIET", et(FRI, 15, 59)): (9.5, 300.0)}
    quiet = onemin.quiet_from(newest, FRI, row=lambda s, t: rows.get((s, t)))
    lt = et(FRI, 15, 59)
    assert quiet("QUIET", lt) and quiet("quiet", lt)
    assert not quiet("PINNED", lt) and not quiet("BRK-B", lt) and not quiet("NOTIME", lt) and not quiet("NEVER", lt)
    assert not quiet("QUIET", None) and onemin.quiet_from(None) is None
    # (review of #4752) the snapshot's minute IS the stored one but differs: stored while it was forming
    rows[("QUIET", lt)] = (9.5, 200.0)
    assert not quiet("QUIET", lt)
    rows[("QUIET", lt)] = (9.4, 300.0)
    assert not quiet("QUIET", lt)
    del rows[("QUIET", lt)]
    assert not quiet("QUIET", lt)
    # no minute bar, only a lastTrade: quiet only for a minute before the last regular one
    assert quiet("NOMIN", et(FRI, 15, 45)) and not quiet("NOMIN", et(FRI, 15, 59))



def test_a_minute_bar_older_than_the_stored_minute_never_confirms_a_name_quiet():
    """(review of #4752) stored to 16:29, the snapshot's minute bar 15:59, lastTrade pinned at 16:00, real trades at
    17:00: without the guard the name read as quiet and its post-market stayed cut for good."""
    close = onemin.eth_close_ts(FRI)
    snap = {"PIN": {"last_trade_ns": et(FRI, 16, 0) * 10**9, "min_t_ms": et(FRI, 15, 59) * 1000, "min_close": 5.0,
                    "min_v": 10}}
    quiet = onemin.quiet_from(onemin.snapshot_newest(snap, {"data_at_newest": close}, FRI), FRI, row=lambda s, t: None)
    assert not quiet("PIN", et(FRI, 16, 29))


def test_a_quiet_symbol_is_not_read_and_the_pass_says_how_many(monkeypatch):
    stored = {"QUIET": et(FRI, 15, 59), "MOVED": et(FRI, 15, 59), "THIN": et(FRI, 15, 30)}
    asked = []
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 20, 15)))
    st = onemin.backfill(FRI, list(stored), fetch=lambda s, f, t: asked.append((s, f)) or [],
                         store=lambda s, r, c: len(r), last_ts=stored.get, rth_tail=lambda s: et(FRI, 15, 59),
                         proven=lambda s: False, eth_proven=lambda s: False, n_workers=1, rev=lambda s: 1, eth=True,
                         quiet=lambda s, lt: s in ("QUIET", "THIN"), per_min=0)
    assert onemin.load_eth_ledger()["sessions"]["2026-11-20"]["done"] == ["MOVED", "QUIET", "THIN"]   # read or quiet
    # THIN's regular session is not held whole: read as before, never skipped by the snapshot
    assert asked == [("MOVED", et(FRI, 16, 0)), ("THIN", FRI)] and st["quiet"] == 1 and st["snapshot"] is True
    monkeypatch.setenv("FFSEED_1M_ETH_SNAPSHOT", "0")
    assert onemin.snapshot_quiet(FRI) is None


def test_the_pacer_spaces_its_takes(monkeypatch):
    now, slept = [100.0], []

    def sleep(x):
        slept.append(round(x, 6))
        now[0] += x
    p = onemin.Pacer(150, clock=lambda: now[0], sleep=sleep)
    for _ in range(4):
        p.take()
    assert slept == [0.4, 0.4, 0.4]
    onemin.Pacer(0, clock=lambda: now[0], sleep=sleep).take()
    assert len(slept) == 3
    assert onemin.eth_per_min() == 150.0
    monkeypatch.setenv("FFSEED_1M_ETH_PER_MIN", "90")
    assert onemin.eth_per_min() == 90.0


def test_the_catch_up_moves_first_back_only_for_symbols_the_ledger_holds():
    """(review of #4752, 4) the retention skips for good a symbol holding 1m older than its `first` (`older_rows`)."""
    onemin.save_ledger({"v": 1, "symbols": {"A": {"first": "2026-11-19", "active": None},
                                            "B": {"first": "2026-11-16", "active": None}}})
    rows = _rows([et(date(2026, 11, 17), 15, 0), et(date(2026, 11, 17), 17, 0), et(FRI, 15, 0), et(FRI, 16, 30)])
    st = onemin.eth_catchup(FRI, ["A", "B", "C"], fetch=lambda s, f, t: rows, store=lambda s, r, c: len(r),
                            n_workers=1, per_min=0, stored_open=lambda s, tf, t: 1.0, split_listed=lambda *a: False)
    led = onemin.load_ledger()["symbols"]
    assert led == {"A": {"first": "2026-11-17", "active": None}, "B": {"first": "2026-11-16", "active": None}}
    assert st["ledger_moved"] == 1


def test_a_post_market_read_adds_nothing_to_the_ledger(monkeypatch):
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 20, 15)))
    onemin.backfill(FRI, ["A"], fetch=lambda s, f, t: _rows([et(FRI, 17, 0)]), store=lambda s, r, c: len(r),
                    last_ts=lambda s: et(FRI, 15, 59), rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False,
                    eth_proven=lambda s: False, n_workers=1, rev=lambda s: 1, eth=True, per_min=0)
    assert onemin.load_ledger()["symbols"] == {}


# ---- review of #4752: nothing may keep a post-market gap for good; the build always gets its regular-session pass ----

def test_a_failed_post_market_read_leaves_no_marker_and_is_asked_again_at_most_three_times(monkeypatch):
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 21, 30)))
    asked = []

    def fetch(sym, frm, to):
        asked.append(sym)
        if sym == "BAD":
            raise TimeoutError("429")
        return []

    kw = dict(fetch=fetch, store=lambda s, r, c: len(r), last_ts=lambda s: et(FRI, 16, 33),
              rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False, eth_proven=lambda s: False, n_workers=1,
              rev=lambda s: 1, eth=True, per_min=0)
    for _ in range(4):
        st = onemin.backfill(FRI, ["OK", "BAD"], **kw)
    assert asked.count("BAD") == 3 and st["failed"] == 0                 # the fourth pass does not ask it
    assert onemin.load_eth_ledger()["sessions"]["2026-11-20"] == {"done": ["OK"], "failed": {"BAD": 3}}
    # the marker: none while a read failed
    ffseed._write_marker(20261120)
    onemin._write_pass_marker("2026-11-20")
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: {"not_reached": 0, "failed": 1})
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 21, 30, tzinfo=ET))
    assert onemin.read_pass_marker() == "2026-11-20" and onemin.pass_due(datetime(2026, 11, 20, 22, 0, tzinfo=ET)) == FRI
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: {"not_reached": 0, "failed": 0})
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 22, 0, tzinfo=ET))
    assert onemin.read_pass_marker() == "2026-11-20/eth"


def test_a_post_market_gap_left_by_a_failed_read_heals_the_next_night(monkeypatch):
    """A symbol whose post-market read failed (or was wrongly skipped) keeps its 16:33 cut only until the next night:
    the next pass starts it from that session again, not from the next one."""
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 21, 30)))

    def fetch(sym, frm, to):
        if sym == "BAD":
            raise TimeoutError("429")
        return _rows([et(FRI, 17, 0)])
    onemin.backfill(FRI, ["OK", "BAD"], fetch=fetch, store=lambda s, r, c: len(r), last_ts=lambda s: et(FRI, 16, 33),
                    rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False, eth_proven=lambda s: False,
                    n_workers=1, rev=lambda s: 1, eth=True, per_min=0)
    nxt = date(2026, 11, 23)
    calls = []
    onemin.backfill(nxt, ["OK", "BAD"], fetch=lambda s, f, t: calls.append((s, f)) or [], store=lambda s, r, c: 0,
                    last_ts=lambda s: et(FRI, 17, 0) if s == "OK" else et(FRI, 16, 33), n_workers=1, per_min=0)
    assert calls == [("OK", nxt), ("BAD", FRI)]


def test_a_build_after_21_00_still_gets_its_regular_session_pass(monkeypatch):
    """(review of #4752, 2) a build starting after 21:00 (the worker down from 16:20, a deploy) got deadline 0: no 1m
    pass at all, the regular session included."""
    got = []

    def backfill(asof, **kw):
        got.append((kw["eth"], kw.get("deadline")))
        return {"not_reached": 0}
    monkeypatch.setattr(onemin, "backfill", backfill)
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 21, 20, tzinfo=ET), build=True)
    assert got == [(False, None)] and onemin.read_pass_marker() == "2026-11-20"   # uncapped; the post-market after
    got.clear()
    onemin._write_pass_marker("2026-11-19/eth")
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 20, 30, tzinfo=ET), build=True)
    assert got[0] == (False, None) and got[1][0] is True and 29 * 60 <= got[1][1] <= 30 * 60   # then what is left


# ---- 2026-12-12: the extended packs' symbols first, and when their post-market is whole ----------------------------
# The extended 1m pack (ffseed_eth) was refused at 04:00Z for the 12-11 session with 822 of 1,482 symbols (floor 1,000):
# the build's post-market pass (20:43-21:00 ET) read 2,252 of 12,443 symbols in ALPHABETICAL order, so most of the
# extended packs' symbols had no post-market 1m when the packs were built.

def _post_market_pass(symbols, n, **kw):
    """A post-market pass over `symbols` (each held to its regular close) cut after `n` reads: what it asked, in order."""
    t, asked = [0.0], []

    def fetch(sym, frm, to):
        asked.append(sym)
        t[0] += 10.0
        return []
    return asked, onemin.backfill(FRI, symbols, fetch=fetch, store=lambda *a: 0, last_ts=lambda s: et(FRI, 15, 59),
                                  rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False,
                                  eth_proven=lambda s: False, n_workers=1, rev=lambda s: 1, deadline=10.0 * n - 5,
                                  clock=lambda: t[0], per_min=0, **kw)


def test_a_post_market_pass_cut_short_has_read_the_extended_packs_symbols_first(monkeypatch):
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 20, 45)))
    asked, st = _post_market_pass(["AAPL", "ABC", "MSFT", "ZZZ"], 2, eth=True, first=["ZZZ", "MSFT"])
    assert asked == ["ZZZ", "MSFT"] and st["not_reached"] == 2, "the packs' symbols, most traded first"
    asked, _st = _post_market_pass(["AAPL", "ABC", "MSFT", "ZZZ"], 2, eth=True)
    assert asked == ["AAPL", "ABC"], "NON-VACUITY: without them, the fill order (alphabetical)"


def test_the_post_market_pass_asks_the_extended_packs_for_its_order_and_only_it_does(monkeypatch):
    from api.services import ffseed_eth
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 20, 45)))
    monkeypatch.setattr(ffseed, "fill_universe", lambda: ["AAPL", "ABC", "MSFT", "ZZZ"])
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAPL", "ABC", "MSFT", "ZZZ"])
    monkeypatch.setattr(ffseed_eth, "pack_symbols", lambda asof: ["ZZZ", "MSFT"] if asof == FRI else [], raising=False)
    asked, _st = _post_market_pass(None, 2, eth=True)
    assert asked == ["ZZZ", "MSFT"]
    t = [0.0]
    regular = []
    onemin.backfill(FRI, None, fetch=lambda s, f, to: regular.append(s) or [], store=lambda *a: 0,
                    last_ts=lambda s: None, n_workers=1, deadline=1e9, clock=lambda: t[0], per_min=0, reread=())
    assert regular == ["AAPL", "ABC", "MSFT", "ZZZ"], "the regular-session pass keeps the fill order"


def test_eth_first_moves_only_the_named_symbols_to_the_front():
    assert onemin.eth_first(["A", "B", "C", "D"], ["d", "X", "B", "D"]) == ["D", "B", "A", "C"]
    assert onemin.eth_first(["A", "B"], []) == ["A", "B"]


def test_the_post_market_is_whole_for_the_packs_symbols_when_each_is_done_or_asked_its_last_time():
    syms = ["A", "B", "C"]
    assert not onemin.post_market_whole(FRI, syms), "nothing read yet"
    led = {"v": 1, "sessions": {FRI.isoformat(): {"done": ["A", "B"], "failed": {"C": 1}}}}
    assert not onemin.post_market_whole(FRI, syms, ledger=led), "C can still be read"
    led["sessions"][FRI.isoformat()]["failed"]["C"] = 3
    assert onemin.post_market_whole(FRI, syms, ledger=led), "C was asked FFSEED_1M_ETH_MAX_TRIES times"
    assert not onemin.post_market_whole(THU, syms, ledger=led), "another session's ledger says nothing"
    assert not onemin.post_market_whole(FRI, [], ledger=led)
    onemin._write_pass_marker(onemin.eth_marker(FRI))
    assert onemin.post_market_whole(FRI, ["NEVER"]), "the session's complete post-market pass is recorded"
    assert not onemin.post_market_whole(THU, ["NEVER"])


# ---- A QUIET SESSION'S 1m (2026-12-20) ----------------------------------------------------------------------------
# build 20261219T1041Z: 1,280 ext symbols' 1m `stale` (their last minute an earlier session's), 1,398 symbols of the 5m ext
# pack in no 1m pack. The pass had asked the provider for them after the close; the answer held their last day and
# nothing after it.

def test_the_pass_records_a_quiet_session_only_from_an_answer_that_holds_the_asked_day_and_nothing_of_the_asof_day(
        monkeypatch):
    # NOTHU: a tail older than the pass reaches (REACH_SESSIONS: asked from MON), and an answer without a bar of the day
    # asked: the sessions between the tail and the answer were never read
    stored = {"QUIET": et(THU, 11, 2), "TRADED": et(THU, 11, 2), "STRAY": et(THU, 15, 0), "NOTHU": et(date(2026, 11, 10), 11, 2),
              "EMPTY": et(THU, 11, 2)}
    answers = {"QUIET": _min_bars(THU, 11, 0), "TRADED": _min_bars(THU, 11, 0) + _min_bars(FRI, 10, 0),
               "STRAY": _min_bars(THU, 11, 0),                    # the store holds a later row the answer lacks
               "NOTHU": _min_bars(date(2026, 11, 17), 11, 0),
               "EMPTY": []}
    held = dict(stored)

    def store(s, rows, c):
        if s != "STRAY":
            held[s] = max([held.get(s) or 0] + [int(b["t"]) for b in rows])
        return len(rows)
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 16, 20)))
    st = onemin.backfill(FRI, list(stored), fetch=lambda s, f, t: answers[s], store=store,
                         last_ts=lambda s: held.get(s), n_workers=1, rev=lambda s: 4)
    led = onemin.load_complete(FRI)
    assert led["quiet"] == {"QUIET": [4, float(et(FRI, 16, 20)), et(THU, 11, 2)]} and st["proved_quiet"] == 1
    assert set(led["symbols"]) == {"TRADED"}, "CONTROL: a trade of the as-of day is the regular proof's"
    # asked before the close had settled: nothing
    monkeypatch.setattr(onemin.time, "time", lambda: float(et(FRI, 16, 0)) + 30)
    held["LATE"] = et(THU, 11, 2)
    st = onemin.backfill(FRI, ["LATE"], fetch=lambda s, f, t: _min_bars(THU, 11, 0), store=store,
                         last_ts=lambda s: held.get(s), n_workers=1, rev=lambda s: 4)
    assert st["proved_quiet"] == 0 and "LATE" not in onemin.load_complete(FRI)["quiet"]


def _quiet_led(**syms):
    return {"v": 1, "asof": FRI.isoformat(), "symbols": {}, "quiet": syms}


def test_a_quiet_session_proves_the_1m_whole_through_its_last_day_on_every_check():
    T1 = et(THU, 11, 2)
    base = dict(rev={"Q": 4}.get, day_tail=lambda s, tf, d: et(THU, 11, 0) if (tf, d) == ("5", THU) else None,
                bucket_vol=lambda s, t5: (10.0, 10.0), last_ts_5=lambda s: et(THU, 11, 0),
                day_shares=lambda s, d: 0.0, cap=1000)

    def ok(t1=T1, led=None, **kw):
        return onemin.known_quiet(FRI, ledger=led or _quiet_led(Q=[4, 1.0, T1]), **{**base, **kw})("q", t1)
    assert ok()
    assert ok(day_shares=lambda s, d: 300.0), "a thin day (under the limit) is quiet too"
    assert not ok(rev=lambda s: 5), "written since"
    assert not ok(led=_quiet_led()), "no proof"
    assert not ok(led=_quiet_led(Q=[4, 1.0])), "an entry of another shape"
    assert not ok(t1=et(FRI, 11, 2)), "a row of the as-of day is not a quiet session's"
    assert not ok(led=_quiet_led(Q=[4, 1.0, et(THU, 11, 1)])), "the proving answer ended before the pack's last row"
    assert not ok(day_shares=lambda s, d: 5000.0), "the daily shows a real session"
    assert not ok(day_shares=lambda s, d: None), "no daily at all: no word on the session"
    assert not ok(day_shares=lambda s, d: 300.0, cap=0), "the thin-day rule off"
    assert not ok(last_ts_5=lambda s: et(FRI, 10, 0)), "a 5m bar of a later day"
    assert not ok(last_ts_5=lambda s: None)
    assert not ok(day_tail=lambda s, tf, d: None), "no 5m of that day to compare with"
    assert not ok(day_tail=lambda s, tf, d: et(THU, 11, 5)), "the 5m ends in a later bucket"
    assert not ok(t1=et(THU, 11, 7), led=_quiet_led(Q=[4, 1.0, et(THU, 11, 7)])), "the 1m runs past the 5m"
    assert not ok(bucket_vol=lambda s, t5: (10.0, 5.0)), "the 1m lacks volume the 5m bucket has"

    def broken(s):
        raise RuntimeError("store down")
    assert not ok(rev=broken)


def test_the_quiet_proof_has_an_off_switch(monkeypatch):
    monkeypatch.setenv("FFSEED_1M_QUIET", "0")
    T1 = et(THU, 11, 2)
    assert not onemin.known_quiet(FRI, ledger=_quiet_led(Q=[4, 1.0, T1]), rev=lambda s: 4,
                                  day_tail=lambda s, tf, d: et(THU, 11, 0), bucket_vol=lambda s, t5: (1.0, 1.0),
                                  last_ts_5=lambda s: et(THU, 11, 0), day_shares=lambda s, d: 0.0, cap=1000)("Q", T1)
