"""The daily hole repair (api/services/bars_daily_holes.py): sessions a stored daily lacks between two it holds are added
from the vendor's whole-market answer, on one price basis, and nothing stored is ever changed. A real bars.db in a temp
dir, a stubbed vendor. Prices synthetic."""
from __future__ import annotations

import inspect
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_daily_holes as dh
from api.services import bars_fetch as bf
from api.services import bars_live_store as bls

ET = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 10, 21, 0, tzinfo=ET)                  # a Thursday evening
CAL = dh.calendar(NOW, 60)                                       # 2026-09-15 to 2026-12-09
HOLE = [d for d in CAL if 20261102 <= d <= 20261117]             # 12 sessions
LAST = CAL[-1]


def px(d: int) -> float:
    return 80.0 + CAL.index(d) * 0.25


def bar(d: int, k: float = 1.0, v: int = 1000) -> tuple:
    p = px(d) * k
    return (round(p, 4), round(p + 1 * k, 4), round(p - 1 * k, 4), round(p + 0.5 * k, 4), v)


def iso(d: int) -> str:
    return dh._iso(d)


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_rebuild, bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_DAILY_HOLES", "1")
    monkeypatch.delenv("BARS_DAILY_HOLES_ONLY", raising=False)
    monkeypatch.setenv("BARS_WM_BACK_WRITE", "1")
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(dh, "SESSIONS", 60)
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", lambda rows, tf, ticker=None, _f=bf._fmt_sqlite_bars: _f(rows, tf, None))
    monkeypatch.setattr(bars_rebuild, "active", lambda s: False)
    v = {"lacks": set(), "k": {}, "asked": [], "fail": set(), "names": ["XLP"]}

    def read(d):
        v["asked"].append(d)
        if d in v["fail"]:
            raise RuntimeError("provider 503")
        return {s: bar(d, v["k"].get((s, d), v["k"].get(s, 1.0))) for s in v["names"] if (s, d) not in v["lacks"]}
    v["read"] = read
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def seed(sq, sym="XLP", skip=HOLE, k=1.0, days=None):
    sq.put_bars(sym, "D", [dict(zip("ohlcv", bar(d, k if callable(k) is False else k(d))), t=iso(d))
                           for d in (days or CAL) if d not in skip], date_tf=True)


def stored(sq, sym="XLP", tf="D") -> dict:
    return {int(r[0]): tuple(r[1:]) for r in sq._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()}


def go(v, now=NOW):
    return dh.run(now, read=v["read"], clock=lambda: now, pause=0)


# ── finding them ────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_calendar_is_the_sessions_before_today():
    assert LAST == 20261209 and len(CAL) == 60 and CAL == sorted(CAL)
    assert 20261126 not in CAL and 20261127 in CAL and 20261128 not in CAL      # Thanksgiving, the half day, a Saturday


@pytest.mark.parametrize("held, want", [
    ([1, 2, 5, 6, 7], [([3, 4], [2, 1], [5, 6, 7])]),
    ([2, 5], [([3, 4], [2], [5])]),                                              # one neighbour a side is what there is
    ([1, 3, 5], [([2], [1], [3, 5]), ([4], [3, 1], [5])]),                        # each hole has its own neighbours
    ([4, 5, 6], []),                                                              # before the first, after the last: none
    ([1, 2, 3], []), ([5], []), ([], []),
    ([1, 2, 99, 5], [([3, 4], [2, 1], [5])]),                                     # (a key that is no session is no neighbour)
])
def test_a_hole_is_between_two_stored_sessions(held, want):
    assert dh.holes(held, [1, 2, 3, 4, 5, 6, 7]) == want


def test_no_more_than_three_neighbours_a_side():
    assert dh.holes([1, 2, 3, 4, 6, 7, 8, 9], list(range(1, 10))) == [([5], [4, 3, 2], [6, 7, 8])]


def test_every_stored_daily_is_looked_at_but_what_trades_every_day(env):
    sq, _v = env
    for s in ("XLP", "ZZZ", "BTC-USD"):
        seed(sq, s)
    sq.put_bars("INTRA", "5", [{"t": 1796900400, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    assert sorted(dh.find(CAL, {}, lambda s: False, 0)) == ["XLP", "ZZZ"]
    assert sorted(dh.find(CAL, {}, lambda s: s == "ZZZ", 0)) == ["XLP"]
    none = {str(d): {"lacks": ["XLP"]} for d in HOLE[1:]}
    assert [h for h, _b, _a in dh.find(CAL, none, lambda s: False, 0)["XLP"]] == [[HOLE[0]]]


def test_only_the_tickers_listed(env, monkeypatch):
    sq, _v = env
    seed(sq)
    seed(sq, "ZZZ")
    monkeypatch.setenv("BARS_DAILY_HOLES_ONLY", "zzz")
    assert list(dh.find(CAL, {}, lambda s: False, 0)) == ["ZZZ"]


# ── filling them ────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_missing_sessions_are_added_and_no_stored_one_is_changed(env):
    sq, v = env
    seed(sq)
    before = stored(sq)
    v["k"][("XLP", CAL[0])] = 3.0                                # (the vendor's word on a day far from the hole: not asked)
    out = go(v)
    after = stored(sq)
    assert out["ended"] == "done" and out["sessions"] == len(HOLE)
    assert {d: after[d] for d in HOLE} == {d: bar(d) for d in HOLE}
    assert {d: r for d, r in after.items() if d not in HOLE} == before
    i = CAL.index(HOLE[0])
    assert sorted(v["asked"]) == CAL[i - 3:i + len(HOLE) + 3]    # one read a session: the hole's, and three on each side


def test_a_bar_that_landed_meanwhile_is_not_overwritten(env, monkeypatch):
    sq, v = env
    seed(sq)
    mine = (1.0, 2.0, 0.5, 1.5, 7)
    real = dh._write
    monkeypatch.setattr(dh, "_write", lambda s, at, add: sq.put_bars(
        s, "D", [dict(zip("ohlcv", mine), t=iso(HOLE[0]))], date_tf=True) and real(s, at, add))
    go(v)
    assert stored(sq)[HOLE[0]] == mine and stored(sq)[HOLE[1]] == bar(HOLE[1])


def test_dry_writes_nothing_and_lists_it(env, monkeypatch):
    sq, v = env
    monkeypatch.delenv("BARS_DAILY_HOLES")                        # the default
    assert dh.mode() == "dry"
    seed(sq)
    before = stored(sq)
    out = go(v)
    assert out["sessions"] == len(HOLE) and stored(sq) == before
    t = dh._load()["tickers"]["XLP"]
    assert [r[0] for r in t["add"]] == [iso(d) for d in HOLE] and "wrote" not in t
    assert "to add: 12 days, 2026-11-02" in dh.line("XLP", t)


@pytest.mark.parametrize("value, want", [("1", "on"), ("dry", "dry"), ("0", "off"), ("off", "off"), ("", "dry"), ("x", "dry")])
def test_only_1_writes(monkeypatch, value, want):
    monkeypatch.setenv("BARS_DAILY_HOLES", value)
    assert dh.mode() == want


@pytest.mark.parametrize("side", ["before", "after"])
def test_a_neighbour_on_another_basis_refuses_the_hole(env, side):
    sq, v = env
    first = HOLE[0]
    seed(sq, k=lambda d: 2.0 if (d < first) == (side == "before") else 1.0)
    before = stored(sq)
    out = go(v)
    assert out["refused"] == 1 and out["sessions"] == 0 and stored(sq) == before
    [why] = dh._load()["tickers"]["XLP"]["refused"]
    assert side in why and "at the vendor" in why


def test_a_split_after_the_hole_is_filled_on_todays_basis(env):
    sq, v = env
    v["k"]["XLP"] = 0.1                                          # the vendor's bars, adjusted for a 10-for-1 last week
    seed(sq, k=0.1)                                              # ...and so are ours
    go(v)
    assert stored(sq)[HOLE[3]] == bar(HOLE[3], 0.1)


def test_a_split_in_the_hole_we_have_not_applied_refuses_it(env):
    sq, v = env
    v["k"]["XLP"] = 0.5
    seed(sq, k=lambda d: 1.0 if d < HOLE[0] else 0.5)            # ours before it: still on the old scale
    assert go(v)["refused"] == 1


@pytest.mark.parametrize("off, refused", [(0.004, 0), (0.006, 1)])
@pytest.mark.parametrize("at", [-1, len(HOLE)])
def test_one_on_each_side_must_have_closed_where_the_vendor_says(env, off, refused, at):
    sq, v = env
    d = CAL[CAL.index(HOLE[0]) + at]                             # the only neighbour that side the vendor has
    i = CAL.index(d)
    others = CAL[i - 2:i] if at < 0 else CAL[i + 1:i + 3]
    v["lacks"] |= {("XLP", x) for x in others}
    v["k"][("XLP", d)] = 1 + off
    seed(sq)
    assert go(v)["refused"] == refused


@pytest.mark.parametrize("close, refused", [(0.7, 0), (-1.3, 0), (2.5, 1), (-3.5, 1)])
def test_a_neighbour_kept_in_mid_session_is_listed_and_not_changed(env, close, refused):
    """The vendor's day before the hole: low p - 1, high p + 1, close p + 0.5 (about 90). Ours stopped somewhere else."""
    sq, v = env
    seed(sq)
    d = CAL[CAL.index(HOLE[0]) - 1]
    o, h, l, c, vol = bar(d)
    sq.put_bars("XLP", "D", [{"t": iso(d), "o": o, "h": max(h, c + close), "l": min(l, c + close), "c": c + close, "v": vol}],
                date_tf=True)
    mine = stored(sq)[d]
    assert go(v)["refused"] == refused and stored(sq)[d] == mine
    assert (HOLE[0] in stored(sq)) is (not refused)
    t = dh._load()["tickers"]["XLP"]
    if not refused:
        assert t["unfinished"] == [[iso(d), c + close, c]] and f"unfinished: {iso(d)}" in dh.line("XLP", t)
    else:
        assert "unfinished" not in t


def test_no_vendor_bar_beside_it_refuses_it(env):
    sq, v = env
    seed(sq)
    i = CAL.index(HOLE[0])
    v["lacks"] |= {("XLP", CAL[i - n]) for n in (1, 2, 3)}
    assert go(v)["refused"] == 1


def test_a_ticker_served_rebuilt_is_left(env, monkeypatch):
    from api.services import bars_rebuild
    sq, v = env
    seed(sq)
    monkeypatch.setattr(bars_rebuild, "active", lambda s: s == "XLP")
    assert go(v)["refused"] == 1 and HOLE[0] not in stored(sq)


# ── never inferred ──────────────────────────────────────────────────────────────────────────────────────────────

def test_a_session_the_vendor_lacks_is_left_and_not_asked_about_again(env):
    sq, v = env
    seed(sq)
    v["lacks"].add(("XLP", HOLE[2]))
    out = go(v)
    assert out["sessions"] == len(HOLE) - 1 and out["untraded"] == 1 and HOLE[2] not in stored(sq)
    v["asked"].clear()
    assert go(v)["reads"] == 0 and v["asked"] == []
    assert dh._load()["sessions"] == {str(HOLE[2]): {"lacks": ["XLP"]}}


def test_a_recent_one_is_asked_about_again(env):
    sq, v = env
    seed(sq, skip=[CAL[-2]])                                     # 12-08, two days ago
    v["lacks"].add(("XLP", CAL[-2]))
    assert go(v)["sessions"] == 0 and dh._load()["sessions"] == {}
    v["lacks"].clear()                                           # the vendor has it now
    assert go(v)["sessions"] == 1


def test_a_zero_volume_bar_is_not_a_session_traded(env):
    sq, v = env
    seed(sq, skip=[HOLE[0]])
    dh.run(NOW, read=lambda d: {"XLP": bar(d, v=0)}, clock=lambda: NOW, pause=0)
    assert HOLE[0] not in stored(sq)


@pytest.mark.parametrize("where", ["in the hole", "beside it"])
def test_a_session_that_was_not_read_leaves_the_hole_for_later(env, where):
    sq, v = env
    seed(sq)
    v["fail"].add(HOLE[5] if where == "in the hole" else CAL[CAL.index(HOLE[-1]) + 1])
    out = go(v)
    assert out["ended"] == "reads failed" and HOLE[0] not in stored(sq)
    assert dh._load()["done"] is False and "XLP" not in dh._load()["tickers"]
    v["fail"].clear()
    go(v)
    assert HOLE[0] in stored(sq) and dh._load()["done"] is True


def test_reads_that_keep_failing_stop_the_night(env):
    sq, v = env
    seed(sq)
    v["fail"] |= set(CAL)
    assert go(v)["reads"] == dh.BREAKER


def test_the_reads_are_capped_newest_first(env, monkeypatch):
    sq, v = env
    recent = [d for d in CAL if 20261201 <= d <= 20261202]
    seed(sq, skip=[*HOLE, *recent])
    monkeypatch.setattr(dh, "READS", 8)
    out = go(v)
    assert out["ended"] == "read cap" and out["reads"] == 8 and dh._load()["done"] is True
    assert set(recent) <= set(stored(sq)) and HOLE[0] not in stored(sq)


# ── the vendor's answer ─────────────────────────────────────────────────────────────────────────────────────────

class _Client:
    _api_key = "k"

    def __init__(self, data):
        self.data, self.urls = data, []

    def _get(self, url, **_k):
        self.urls.append(url)
        return self.data


def _answer(**over):
    t = int(datetime(2026, 12, 9, tzinfo=ZoneInfo("UTC")).timestamp() * 1000) + 21 * 3600 * 1000
    rows = [{"T": s, "o": 1.23456, "h": 2, "l": 1, "c": 1.5, "v": 10.0, "t": t} for s in ("XLP", "BRK.B", "BCpC")]
    return dict({"status": "OK", "adjusted": True, "resultsCount": 3, "results": rows}, **over)


@pytest.fixture
def client(monkeypatch):
    def _make(data):
        c = _Client(data)
        monkeypatch.setattr(bf, "_get_client", lambda: c)
        monkeypatch.setattr(dh, "MARKET", 3)
        took = []
        monkeypatch.setattr(bls, "_settle_take", lambda: took.append(1))
        c.took = took
        return c
    return _make


def test_the_whole_market_of_one_session(client):
    c = client(_answer())
    got = dh.read_session(20261209)
    assert got == {"XLP": (1.2346, 2.0, 1.0, 1.5, 10), "BRK-B": (1.2346, 2.0, 1.0, 1.5, 10)}      # (never BCpC as BCPC)
    assert "/grouped/locale/us/market/stocks/2026-12-09?adjusted=true&include_otc=true" in c.urls[0] and c.took == [1]


@pytest.mark.parametrize("over", [
    {"status": "ERROR"}, {"adjusted": False}, {"resultsCount": 4}, {"results": [], "resultsCount": 0},
    {"next_url": "more"}, {"status": "DELAYED"},
])
def test_anything_less_is_no_answer(client, over):
    client(_answer(**over))
    with pytest.raises(ValueError):
        dh.read_session(20261209)


def test_another_sessions_bars_are_no_answer(client):
    client(_answer())
    with pytest.raises(ValueError):
        dh.read_session(20261208)


def test_a_whole_market_is_thousands():
    assert dh.MARKET >= 5000


# ── W and M ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _periods(sq, tf, days):
    rows = [dict(zip("ohlcv", bar(d)), t=iso(d)) for d in days]
    return (bf._resample_weekly_iso if tf == "W" else bf._resample_monthly_iso)(rows, "XLP")


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_weeks_and_months_of_the_filled_days_are_redone(env, tf):
    sq, v = env
    seed(sq)
    sq.put_bars("XLP", tf, _periods(sq, tf, [d for d in CAL if d not in HOLE]), date_tf=True)      # as they are today
    before = stored(sq, tf=tf)
    go(v)
    want = {int(p["t"].replace("-", "")): tuple(p[k] for k in "ohlcv") for p in _periods(sq, tf, CAL)}
    keys = {bf._wm_key_of(tf, d) for d in HOLE}
    after = stored(sq, tf=tf)
    assert keys and {k: after[k] for k in keys} == {k: want[k] for k in keys}
    assert {k: r for k, r in after.items() if k not in keys} == {k: r for k, r in before.items() if k not in keys}


def test_no_other_week_is_touched_nor_the_one_in_progress(env):
    sq, v = env
    hole = [CAL[-2]]                                              # this week's
    seed(sq, skip=[*HOLE, *hole])
    weeks = [dict(p, c=p["c"] + 1) for p in _periods(sq, "W", CAL)]                     # every stored week differs
    sq.put_bars("XLP", "W", weeks, date_tf=True)
    go(v)
    after, was = stored(sq, tf="W"), {int(p["t"].replace("-", "")): p["c"] for p in weeks}
    keys = {bf._wm_key_of("W", d) for d in HOLE}
    assert {k for k in after if after[k][3] != was[k]} == keys
    assert bf._wm_key_of("W", hole[0]) not in keys


def test_a_ticker_with_no_weekly_is_given_none(env):
    sq, v = env
    seed(sq)
    go(v)
    assert stored(sq, tf="W") == {} and stored(sq, tf="M") == {}


def test_dry_lists_the_periods(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_HOLES", "dry")
    seed(sq)
    sq.put_bars("XLP", "W", _periods(sq, "W", [d for d in CAL if d not in HOLE]), date_tf=True)
    before = stored(sq, tf="W")
    go(v)
    p = dh._load()["tickers"]["XLP"]["periods"]["W"]
    assert p["new"] == ["2026-11-06", "2026-11-13"] and [x[0] for x in p["over"]] == ["2026-11-20"]
    assert stored(sq, tf="W") == before


# ── taken back ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_undo_restores_every_row_and_leaves_the_ticker_alone(env):
    sq, v = env
    v["names"] = ["XLP", "ZZZ"]
    for s in v["names"]:
        seed(sq, s)
        sq.put_bars(s, "W", _periods(sq, "W", [d for d in CAL if d not in HOLE]), date_tf=True)
        sq.put_bars(s, "M", _periods(sq, "M", [d for d in CAL if d not in HOLE]), date_tf=True)
    before = {(s, tf): stored(sq, s, tf) for s in v["names"] for tf in "DWM"}
    go(v)
    filled = {(s, tf): stored(sq, s, tf) for s in v["names"] for tf in "DWM"}
    assert all(filled[k] != before[k] for k in before)
    out = dh.undo(["xlp"])
    assert out["tickers"] == ["XLP"] and out["kept"] == 0 and out["removed"] >= len(HOLE) and out["restored"] >= 1
    assert all(stored(sq, *k) == (before if k[0] == "XLP" else filled)[k] for k in before)
    assert go(v)["sessions"] == 0                                  # left alone
    dh.undo()
    assert all(stored(sq, *k) == before[k] for k in before)


def test_undo_keeps_a_row_that_changed_since(env):
    sq, v = env
    seed(sq)
    go(v)
    sq.put_bars("XLP", "D", [dict(zip("ohlcv", bar(HOLE[0], v=9999)), t=iso(HOLE[0]))], date_tf=True)
    out = dh.undo()
    assert (out["removed"], out["kept"]) == (len(HOLE) - 1, 1) and stored(sq)[HOLE[0]][4] == 9999


def test_undo_of_nothing(env):
    assert dh.undo()["removed"] == 0


# ── when ────────────────────────────────────────────────────────────────────────────────────────────────────────

REAL_QUIET = dh.quiet


@pytest.mark.parametrize("when, ok", [
    (datetime(2026, 12, 10, 8, 59, tzinfo=ET), True), (datetime(2026, 12, 10, 9, 0, tzinfo=ET), False),
    (datetime(2026, 12, 10, 16, 29, tzinfo=ET), False), (datetime(2026, 12, 10, 16, 30, tzinfo=ET), True),
    (datetime(2026, 12, 12, 12, 0, tzinfo=ET), True),             # a Saturday
])
def test_never_in_the_session(env, when, ok):
    assert REAL_QUIET(when) is ok


@pytest.mark.parametrize("what", ["base", "packs", "settle", "reheal", "split check", "night fill", "vendor check"])
def test_never_beside_another_job(env, monkeypatch, what):
    import sys
    import types

    from api.services import bars_night_fill, bars_vendor_check, ffseed, split_auto
    assert REAL_QUIET(NOW)
    worker = types.SimpleNamespace(_uploader_state={"base_started_at": 1 if what == "base" else None})
    monkeypatch.setitem(sys.modules, "api.worker_main", worker)
    if what == "packs":
        monkeypatch.setattr(ffseed, "_building", types.SimpleNamespace(is_set=lambda: True))
    for name, d in (("settle", bls._settle), ("reheal", bls._reheal), ("split check", split_auto._status),
                    ("night fill", bars_night_fill._state), ("vendor check", bars_vendor_check._state)):
        if name == what:
            monkeypatch.setitem(d, "running", True)
    assert not REAL_QUIET(NOW)


def test_the_workers_own_flag_for_a_base_is_the_one_asked():
    from api import worker_main
    assert "base_started_at" in inspect.getsource(worker_main._start_uploader)
    assert isinstance(worker_main._uploader_state, dict)


def test_once_a_night_and_again_when_it_did_not_finish(env, monkeypatch):
    sq, v = env
    seed(sq)
    assert dh.due(NOW)
    v["fail"].add(HOLE[0])
    go(v)
    assert not dh.due(NOW)                                         # not at once
    monkeypatch.setattr(dh, "RETRY_S", 0)
    assert dh.due(NOW)
    for _ in range(dh.ATTEMPTS):
        go(v)
    assert not dh.due(NOW)                                         # nor all night
    v["fail"].clear()
    tomorrow = datetime(2026, 12, 11, 1, 0, tzinfo=ET)
    assert dh.due(tomorrow)
    go(v, tomorrow)
    assert not dh.due(tomorrow)
    monkeypatch.setenv("BARS_DAILY_HOLES", "0")
    assert not dh.due(datetime(2026, 12, 12, 1, 0, tzinfo=ET))


def test_it_stops_when_it_is_no_longer_quiet(env, monkeypatch):
    sq, v = env
    seed(sq)
    n = []
    monkeypatch.setattr(dh, "quiet", lambda now: len(n) < 3 or n.append(1))
    read = v["read"]
    v["read"] = lambda d: n.append(1) or read(d)
    out = go(v)
    assert out["ended"] == "out of time" and len(v["asked"]) == 3 and HOLE[0] not in stored(sq)
    assert dh._load()["done"] is False


def test_a_refused_ticker_is_read_again_a_week_later(env):
    sq, v = env
    seed(sq, k=2.0)
    assert go(v)["refused"] == 1
    v["asked"].clear()
    assert go(v)["reads"] == 0
    go(v, datetime(2026, 12, 17, 21, 0, tzinfo=ET))
    assert v["asked"]


def test_one_ticker_never_ends_the_night(env, monkeypatch):
    sq, v = env
    v["names"] = ["XLP", "AAA"]
    seed(sq, "AAA")
    seed(sq)
    real = dh.judge
    monkeypatch.setattr(dh, "judge", lambda s, *a: 1 / 0 if s == "AAA" else real(s, *a))
    out = go(v)
    assert out["failed"] == 1 and HOLE[0] in stored(sq) and dh._load()["done"] is False


@pytest.mark.parametrize("role, runs", [("follower", 0), ("leader", 1), ("solo", 1)])
def test_a_follower_never_runs_it(monkeypatch, role, runs):
    from api.services import bars_api_roles, bars_cpu_pin
    started = []
    monkeypatch.setattr(bars_api_roles, "role", lambda: role)
    monkeypatch.setattr(bars_cpu_pin, "background_thread",
                        lambda f, name: type("T", (), {"start": lambda self: started.append(name)})())
    dh.start()
    assert len(started) == runs


def test_both_stores_start_it():
    from api import bars_api_main, worker_main
    for m, call in ((bars_api_main, "bars_daily_holes.start()"), (worker_main, "_daily_holes.start()")):
        assert call in inspect.getsource(m)
    assert bls.status()["daily_holes"]["mode"] in ("off", "dry", "on")


def test_the_report_and_the_cli(env, capsys):
    sq, v = env
    seed(sq)
    go(v)
    assert dh._cli(["report"]) == 0
    assert "XLP added: 12 days, 2026-11-02" in capsys.readouterr().out
    assert dh._cli(["undo"]) == 2                                  # undo what? never everything by accident
    assert dh._cli(["undo", "XLP"]) == 0 and HOLE[0] not in stored(sq)
