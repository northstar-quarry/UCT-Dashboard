"""The night fill (2026-12-10): it INSERTS the 5m / 15m / 30m / 60m bars the store lacks, from a vendor answer proven
complete, and never deletes or overwrites. A real bars.db in a temp dir, a stubbed vendor. Prices synthetic."""
import sqlite3
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_night_fill as nf

ET = ZoneInfo("America/New_York")
D0, D1 = (2026, 12, 9), (2026, 12, 10)              # the damaged session, and the one settled tonight
NIGHT = 20261210
AT = datetime(2026, 12, 10, 22, 0, tzinfo=ET)


def ts(h, m, day=D1):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def five(day, skip=()):
    out = []
    for i in range(78):
        t = ts(9, 30, day) + i * 300
        if t not in skip:
            p = round(78.0 + (i % 9) * 0.1, 4)
            out.append({"t": t, "o": p, "h": round(p + 0.2, 4), "l": round(p - 0.2, 4), "c": round(p + 0.1, 4), "v": 1000 + i})
    return out


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_NIGHT_FILL", "1")
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT)
    monkeypatch.setattr(nf, "WORKERS", 1)
    monkeypatch.setattr(nf, "RETRY_S", 0.0)
    v = {"rows": {}, "calls": [], "fail": set()}

    def read(sym, lo, hi):
        v["calls"].append((sym, lo, hi))
        if sym in v["fail"] or "*" in v["fail"]:
            raise RuntimeError("provider 503")
        return [dict(b) for b in v["rows"].get(sym, [])]
    monkeypatch.setattr(nf, "read_proven", read)
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def seed(sq, sym, rows, derived=True):
    sq.put_bars(sym, "5", rows)
    if derived:
        f15 = bars_fetch._resample_derived("15", rows)
        sq.put_bars(sym, "15", f15)
        for tf in ("30", "60"):
            sq.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def stored(sq, sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in sq.get_bars_since(sym, tf, 0)}


def everything(sq):
    return sq._conn().execute("SELECT * FROM ohlcv ORDER BY ticker, tf, ts").fetchall()


def night(splits=frozenset(), clock=lambda: AT):
    return nf.run_night(NIGHT, clock=clock, splits=lambda first: splits)


# ---- what it fills -----------------------------------------------------------------------------------------------

def test_a_lost_hour_is_filled_for_a_ticker_the_settle_never_covers(env):
    sq, v = env
    lost = {ts(10, 30, D0) + i * 300 for i in range(12)}         # 10:30 to 11:30 on the earlier day
    seed(sq, "XYZ", five(D0, skip=lost) + five(D1))
    whole = five(D0) + five(D1)
    v["rows"]["XYZ"] = whole
    before = {tf: stored(sq, "XYZ", tf) for tf in ("5", "15", "30", "60")}
    out = night()
    assert out["ended"] == "done" and out["rows_5"] == 12 and out["inserted"] == 12 + 4 + 2 + 1
    f15 = bars_fetch._resample_derived("15", whole)
    want = {"5": whole, "15": f15, "30": bars_fetch._resample_derived("30", f15), "60": bars_fetch._resample_derived("60", f15)}
    for tf in before:
        got = stored(sq, "XYZ", tf)
        assert set(got) == {b["t"] for b in want[tf]}, tf
        assert {t: got[t] for t in before[tf]} == before[tf], "a bar that was there changed"


def test_one_lost_five_minutes_is_filled_and_the_bars_over_it_are_left_as_they_are(env):
    sq, v = env
    hole = ts(10, 20, D0)
    seed(sq, "XYZ", five(D0, skip={hole}) + five(D1))
    v["rows"]["XYZ"] = five(D0) + five(D1)
    before = {tf: stored(sq, "XYZ", tf) for tf in ("15", "30", "60")}
    assert night()["inserted"] == 1 and hole in stored(sq, "XYZ", "5")
    assert {tf: stored(sq, "XYZ", tf) for tf in before} == before


def test_nothing_is_ever_deleted_or_overwritten(env):
    sq, v = env
    mine = five(D0) + five(D1) + [{"t": ts(8, 0, D0), "o": 70.0, "h": 70.0, "l": 70.0, "c": 70.0, "v": 0}]
    seed(sq, "AAA", mine)
    v["rows"]["AAA"] = [dict(b, h=b["h"] + 5, v=b["v"] * 3) for b in five(D0) + five(D1)]   # every bar differs
    before = everything(sq)
    assert night()["inserted"] == 0 and everything(sq) == before


def test_only_the_last_seven_sessions_are_asked_for(env):
    sq, v = env
    seed(sq, "AAA", five(D1) + [{"t": ts(9, 45, (2026, 10, 21)), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 0}], derived=False)
    v["rows"]["AAA"] = five(D1)
    night()
    assert v["calls"] == [("AAA", ts(4, 0, (2026, 12, 2)), ts(20, 0, D1))]
    assert len(nf.windows(NIGHT)) == 7
    # a holiday and an early close: still seven trading sessions
    assert [datetime.fromtimestamp(a, ET).day for a, _b in nf.windows(20261130)] == [19, 20, 23, 24, 25, 27, 30]


# ---- only from a proven answer -----------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["error", "empty", "no-session"])
def test_an_answer_that_proves_nothing_changes_nothing(env, how):
    sq, v = env
    seed(sq, "TIZE", five(D0, skip={ts(10, 20, D0)}) + five(D1))
    before = everything(sq)
    if how == "error":
        v["fail"].add("TIZE")
    elif how == "no-session":                                   # the answer holds only the settled day
        v["rows"]["TIZE"] = five(D1)
    out = night()
    assert everything(sq) == before and out["inserted"] == 0
    assert out["ended"] == ("calls failed" if how == "error" else "done")


class _Client:
    _api_key = "k"

    def __init__(self, *pages):
        self.pages, self.urls = list(pages), []

    def _get(self, url):
        self.urls.append(url)
        p = self.pages.pop(0)
        if isinstance(p, Exception):
            raise p
        return p


def _page(rows, status="OK", nxt=None, **more):
    return dict({"status": status, "results": [dict(b, t=b["t"] * 1000) for b in rows], "resultsCount": len(rows)},
                **({"next_url": nxt} if nxt else {}), **more)


REAL_READ = nf.read_proven


def _read(monkeypatch, *pages):
    c = _Client(*pages)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: c)
    return c, lambda: REAL_READ("AAA", ts(4, 0, D0), ts(20, 0, D1))


def test_the_read_takes_every_page_at_five_minutes(monkeypatch):
    a, b = five(D0), five(D1)
    c, read = _read(monkeypatch, _page(a, nxt="https://next"), _page(b))
    assert [x["t"] for x in read()] == [x["t"] for x in a + b]
    assert "/range/5/minute/" in c.urls[0] and "adjusted=true" in c.urls[0] and c.urls[1].startswith("https://next?apiKey=")


@pytest.mark.parametrize("pages", [
    (_page(five(D0), status="DELAYED"),),                        # not OK
    (_page(five(D0), nxt="https://n"), _page(five(D1), status="ERROR")),   # a later page not OK
    (_page(five(D0), nxt="https://n"), RuntimeError("timeout")),           # a page that never came
    ({"status": "OK"},),                                        # empty, and it does not say so
    (_page([dict(five(D0)[0], c=None)]),),                       # a bar that cannot be read
])
def test_a_read_that_is_not_whole_raises(monkeypatch, pages):
    _c, read = _read(monkeypatch, *pages)
    with pytest.raises(Exception):
        read()


def test_the_vendors_own_clean_nothing_is_nothing(monkeypatch):
    _c, read = _read(monkeypatch, {"status": "OK", "resultsCount": 0})
    assert read() == []


# ---- the guards --------------------------------------------------------------------------------------------------

def _damaged(sq, v, sym="SPL"):
    seed(sq, sym, five(D0, skip={ts(10, 20, D0)}) + five(D1))
    v["rows"][sym] = five(D0) + five(D1)


def test_a_split_in_the_window_skips_the_ticker_without_a_read(env):
    sq, v = env
    _damaged(sq, v, "BRK-B")
    out = night(splits=frozenset({"BRK.B"}))
    assert out["skipped_split"] == 1 and out["inserted"] == 0 and v["calls"] == []


def test_a_split_list_that_cannot_be_read_fills_nothing(env):
    sq, v = env
    _damaged(sq, v)
    assert nf.run_night(NIGHT, clock=lambda: AT, splits=lambda first: None)["ended"] == "no split list"
    assert v["calls"] == [] and nf._load(NIGHT, "on")["done"] is False


def test_the_split_list_covers_the_window_to_tomorrow(monkeypatch):
    from api.services import reference_corp_actions as rca
    asked = []
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", lambda a, b, timeout=None: asked.append((a, b)) or [{"ticker": "BRK.B"}])
    assert nf.split_names(date(2026, 12, 2)) == {"BRK.B"}
    assert asked[0][0] == "2026-12-02" and asked[0][1] > datetime.now(ET).date().isoformat()

    def broken(*a, **k):
        raise rca.CorpActionsUnavailable("down")
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", broken)
    assert nf.split_names(date(2026, 12, 2)) is None


@pytest.mark.parametrize("what", ["correction", "spike"])
def test_a_correction_in_the_window_skips_the_ticker(env, monkeypatch, what):
    from api.services import bars_corrections, spike_repair
    sq, v = env
    _damaged(sq, v)
    day = ["2026-11-30"]                                        # before the window
    monkeypatch.setattr(bars_corrections, "_index", lambda s: {("D", "store"): {day[0]: [1]}})
    if what == "correction":
        day[0] = "2026-12-03"
    else:
        monkeypatch.setattr(spike_repair, "repaired_keys", lambda *a: {ts(11, 0, D0)})
    assert night()["skipped_correction"] == 1 and v["calls"] == []


def test_control_an_older_correction_does_not(env, monkeypatch):
    from api.services import bars_corrections
    sq, v = env
    _damaged(sq, v)
    monkeypatch.setattr(bars_corrections, "_index", lambda s: {("D", "store"): {"2026-11-30": [1]}})
    assert night()["inserted"] == 1


@pytest.mark.parametrize("shape", ["another basis", "one shared bar off", "nothing shared"])
def test_a_thin_ticker_whose_bars_do_not_agree_is_skipped(env, shape):
    sq, v = env
    a, b = five(D0)[10], five(D1)[10]
    sq.put_bars("THIN", "5", [a, b])
    near = {"another basis": [dict(x, o=x["o"] / 2, h=x["h"] / 2, l=x["l"] / 2, c=x["c"] / 2) for x in (a, b)],
            "one shared bar off": [a, dict(b, c=b["c"] * 1.02, h=b["h"] * 1.05)], "nothing shared": []}[shape]
    v["rows"]["THIN"] = near + [five(D0)[40], five(D1)[41]]
    before = everything(sq)
    assert night()["skipped_basis"] == 1 and everything(sq) == before


# ---- the bounds --------------------------------------------------------------------------------------------------

def test_off_by_default_and_a_dry_night_writes_nothing(env, monkeypatch):
    sq, v = env
    _damaged(sq, v)
    monkeypatch.delenv("BARS_NIGHT_FILL")
    assert nf.mode() == "off" and nf.due(AT) is None
    monkeypatch.setenv("BARS_NIGHT_FILL", "dry")
    before = everything(sq)
    assert nf.due(AT) == NIGHT
    out = night()
    assert out["ended"] == "done" and out["inserted"] == 1 and everything(sq) == before
    with pytest.raises(sqlite3.OperationalError):
        sq._conn().execute("SELECT 1 FROM night_fill_log")
    assert nf.due(AT) is None
    monkeypatch.setenv("BARS_NIGHT_FILL", "1")                   # a dry night never stands for the real one
    assert nf.due(AT) == NIGHT


def test_repeated_vendor_errors_stop_the_night_and_it_is_never_done(env, monkeypatch):
    sq, v = env
    for i in range(30):
        seed(sq, f"A{i:02d}", five(D1)[:2], derived=False)
    v["fail"].add("*")
    out = night()
    assert out["ended"] == "breaker" and len(v["calls"]) == nf.BREAKER
    monkeypatch.setattr(nf, "RETRY_S", 1800.0)
    assert nf.due(AT) is None                                    # not again at once
    monkeypatch.setattr(nf, "RETRY_S", 0.0)
    for _ in range(nf.MAX_ATTEMPTS - 1):
        assert nf.due(AT) == NIGHT
        night()
    assert nf.due(AT) is None and nf._load(NIGHT, "on")["done"] is False


def test_a_failed_ticker_keeps_the_night_open_and_only_it_is_asked_again(env):
    sq, v = env
    for s in ("AAA", "BBB", "CCC"):
        _damaged(sq, v, s)
    v["fail"].add("BBB")
    assert night()["ended"] == "calls failed"
    v["fail"].clear()
    v["calls"].clear()
    assert nf.due(AT) == NIGHT and night()["ended"] == "done"
    assert [c[0] for c in v["calls"]] == ["BBB"] and nf.due(AT) is None


def test_the_row_cap_ends_the_night(env, monkeypatch):
    sq, v = env
    monkeypatch.setattr(nf, "MAX_ROWS", 1)
    for s in ("AAA", "BBB"):
        _damaged(sq, v, s)
    out = night()
    assert out["ended"] == "row cap" and out["inserted"] == 1
    assert nf.due(AT) is None and nf._load(NIGHT, "on")["done"] is False


def test_the_next_session_stops_it_and_it_resumes(env):
    sq, v = env
    for s in ("AAA", "BBB", "CCC"):
        _damaged(sq, v, s)
    ticks = [0]

    def clock():
        ticks[0] += 1
        return AT if ticks[0] < 2 else datetime(2026, 12, 11, 4, 1, tzinfo=ET)
    assert night(clock=clock)["ended"] == "out of time"
    assert [c[0] for c in v["calls"]] == ["AAA"] and nf._load(NIGHT, "on")["attempts"] == 0
    assert night()["ended"] == "done" and [c[0] for c in v["calls"]] == ["AAA", "BBB", "CCC"]


def test_it_is_due_only_between_the_settle_and_the_next_session(env, monkeypatch):
    at = lambda h, m, day=D1: datetime(*day, h, m, tzinfo=ET)
    assert nf.due(at(22, 0)) == NIGHT and nf.due(at(3, 0, (2026, 12, 11))) == NIGHT
    assert nf.due(at(4, 0, (2026, 12, 11))) is None and nf.due(at(9, 45, (2026, 12, 11))) is None
    monkeypatch.setitem(bls._settle, "running", True)
    assert nf.due(at(22, 0)) is None
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setitem(bls._settle, "done_ymd", None)
    assert nf.due(at(22, 0)) is None


# ---- undo --------------------------------------------------------------------------------------------------------

def test_every_insert_is_logged_and_undo_takes_exactly_those_back(env):
    sq, v = env
    lost = {ts(10, 30, D0) + i * 300 for i in range(12)}
    seed(sq, "XYZ", five(D0, skip=lost) + five(D1))
    before = {tf: stored(sq, "XYZ", tf) for tf in ("5", "15", "30", "60")}
    v["rows"]["XYZ"] = five(D0) + five(D1)
    out = night()
    assert sq._conn().execute("SELECT COUNT(*) FROM night_fill_log").fetchone()[0] == out["inserted"] == 19
    sq.put_bars("XYZ", "5", [dict(b, h=99.0) for b in five(D0) if b["t"] == min(lost)])   # corrected since
    assert nf.undo(NIGHT) == {"removed": 18, "kept": 1}
    after = {tf: stored(sq, "XYZ", tf) for tf in before}
    assert after["5"].pop(min(lost))[1] == 99.0 and after == before
    assert nf.undo(NIGHT) == {"removed": 0, "kept": 1}


def test_a_bar_that_lands_meanwhile_wins(env, monkeypatch):
    sq, v = env
    hole = ts(10, 20, D0)
    _damaged(sq, v)
    real = nf.missing

    def late(*a):
        out = real(*a)
        sq.put_bars("SPL", "5", [{"t": hole, "o": 1.0, "h": 2.0, "l": 1.0, "c": 2.0, "v": 7}])
        return out
    monkeypatch.setattr(nf, "missing", late)
    night()
    assert stored(sq, "SPL", "5")[hole] == (1.0, 2.0, 1.0, 2.0, 7)
    assert nf.undo(NIGHT)["removed"] == 0


# ---- a write that fails ------------------------------------------------------------------------------------------

def test_a_failed_log_holds_no_lock_and_writes_nothing(env):
    """The second bar's log row is refused: the first must not stay in an open transaction, which would hold the store's
    write lock from every other thread for as long as this one goes on reading."""
    import sqlite3
    sq, _v = env
    bars = five(D0)[:2]
    c = sq._conn()
    c.execute(nf._LOG_DDL)
    c.execute(f"CREATE TRIGGER refuse BEFORE INSERT ON night_fill_log WHEN NEW.ts = {bars[1]['t']} "
              "BEGIN SELECT RAISE(ABORT, 'refused'); END")
    c.commit()
    with pytest.raises(sqlite3.IntegrityError):
        nf._write("XYZ", NIGHT, {"5": bars}, 0.0)
    other = sqlite3.connect(sq._DB_PATH, timeout=0)
    try:
        other.execute("BEGIN IMMEDIATE")                # "database is locked" while one is held
        assert other.execute("SELECT COUNT(*) FROM night_fill_log").fetchone()[0] == 0
        assert other.execute("SELECT COUNT(*) FROM ohlcv").fetchone()[0] == 0
        other.rollback()
    finally:
        other.close()
        c.rollback()                                    # (a held one, so a failure here fails alone)
    c.execute("DROP TRIGGER refuse")
    c.commit()
    nf._write("XYZ", NIGHT, {"5": bars}, 0.0)           # asked again, it is logged and written
    assert set(stored(sq, "XYZ", "5")) == {b["t"] for b in bars}
