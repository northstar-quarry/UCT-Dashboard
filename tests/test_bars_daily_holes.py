"""The daily hole repair (api/services/bars_daily_holes.py): sessions a stored daily lacks between two it holds are added
from the vendor's whole-market answer, on one price basis, and nothing stored is ever changed. A real bars.db in a temp
dir, a stubbed vendor. Prices synthetic."""
from __future__ import annotations

import gzip
import inspect
import importlib.util
import json
import pathlib
import sys
import types
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_daily_holes as dh
from api.services import bars_fetch as bf
from api.services import bars_live_store as bls
from api.services import barspack, data_sync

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
    monkeypatch.setattr(dh, "_server", {"name": "bars-api", "building": None})
    r2 = {}
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: r2.get(k))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: bool(r2.update({k: b})) or True)
    for name in ("bars-api", "worker"):                           # both have listed today, and refused nothing
        r2[f"daily-holes/list-{name}.json"] = listed(refused=[])
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", lambda rows, tf, ticker=None, _f=bf._fmt_sqlite_bars: _f(rows, tf, None))
    monkeypatch.setattr(bars_rebuild, "active", lambda s: False)
    v = {"r2": r2, "lacks": set(), "k": {}, "asked": [], "fail": set(), "names": ["XLP"]}

    def read(d):
        v["asked"].append(d)
        if d in v["fail"]:
            raise RuntimeError("provider 503")
        return {s: bar(d, v["k"].get((s, d), v["k"].get(s, 1.0))) for s in v["names"] if (s, d) not in v["lacks"]} | {
            f"OTHER{i}": bar(d) for i in range(40)}                # (the rest of the market)
    v["read"] = read
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def listed(day="2026-12-10", refused=(), added=()) -> bytes:
    return json.dumps({"day": day, "mode": "dry", "refused": list(refused), "added": {s: 1 for s in added}}).encode()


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
    monkeypatch.setattr(dh, "_write", lambda s, at, add, leave: sq.put_bars(
        s, "D", [dict(zip("ohlcv", mine), t=iso(HOLE[0]))], date_tf=True) and real(s, at, add, leave))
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
    assert out["ended"] == "reads failed" and HOLE[0] not in stored(sq) and out["failed"] == 0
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


# ── two servers ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_session_is_read_once_a_day_for_both_servers(env, monkeypatch):
    _sq, v = env
    reads = []
    monkeypatch.setattr(dh, "MARKET", 2)
    monkeypatch.setattr(dh, "read_session", lambda d: reads.append(d) or {"XLP": bar(d), "BRK-B": bar(d)})
    a = dh.shared_session(LAST, "2026-12-10")
    b = dh.shared_session(LAST, "2026-12-10")
    assert a == b == {"XLP": bar(LAST), "BRK-B": bar(LAST)} and reads == [LAST]
    dh.shared_session(LAST, "2026-12-11")                          # another day: the vendor's adjustment may have moved
    dh.shared_session(CAL[-2], "2026-12-11")
    assert reads == [LAST, LAST, CAL[-2]]


@pytest.mark.parametrize("kept", [b"not gzip", gzip.compress(b"{}"), gzip.compress(json.dumps(
    {"read": "2026-12-10", "bars": {"XLP": [1, 1, 1, 1, 1]}}).encode())],
    ids=["not-gzip", "no-read-day", "one-symbol"])                  # gzip holds the time, so an unnamed id changes every second
def test_a_copy_that_cannot_be_read_or_is_not_the_market_is_read_again(env, monkeypatch, kept):
    _sq, v = env
    monkeypatch.setattr(dh, "MARKET", 2)
    monkeypatch.setattr(dh, "read_session", lambda d: {"AAA": bar(d), "XLP": bar(d)})
    v["r2"][f"daily-holes/session-{LAST}.json.gz"] = kept
    assert set(dh.shared_session(LAST, "2026-12-10")) == {"AAA", "XLP"}


def test_the_night_reads_the_shared_sessions(env, monkeypatch):
    sq, v = env
    seed(sq)
    asked = []
    monkeypatch.setattr(dh, "shared_session", lambda d, today: asked.append(today) or v["read"](d))
    dh.run(NOW, clock=lambda: NOW, pause=0)
    assert HOLE[0] in stored(sq) and set(asked) == {"2026-12-10"}


@pytest.mark.parametrize("mine, theirs, left", [
    ("bars-api", "worker", True), ("worker", "bars-api", True), ("web", "worker", True), ("web", "bars-api", True),
    ("bars-api", "web", False), ("worker", "web", False),                                   # (nobody waits for web)
])
def test_what_another_server_refused_is_left_here_too(env, monkeypatch, mine, theirs, left):
    sq, v = env
    dh._server["name"] = mine
    seed(sq)
    v["r2"]["daily-holes/list-bars-api.json"] = listed(added=["XLP"])
    v["r2"][f"daily-holes/list-{theirs}.json"] = listed(refused=["XLP"], added=["XLP"])
    out = go(v)
    assert (HOLE[0] not in stored(sq)) is left and out["refused"] == int(left)
    mine_list = json.loads(v["r2"][f"daily-holes/list-{mine}.json"])
    assert mine_list["refused"] == []                              # (never passed back: each names only its own)
    assert mine_list["added"] == ({} if left else {"XLP": len(HOLE)})
    if left:
        assert "the other server" in dh.line("XLP", dh._load()["tickers"]["XLP"])


@pytest.mark.parametrize("mine, waits_for", [("bars-api", "worker"), ("worker", "bars-api"), ("web", "worker"), ("web", "bars-api")])
@pytest.mark.parametrize("theirs", [None, b"junk", listed(day="2026-12-09", added=["XLP"])])
def test_nothing_is_written_before_the_other_lists_are_the_same_days(env, monkeypatch, mine, waits_for, theirs):
    """A missing list is not "nothing refused"."""
    sq, v = env
    dh._server["name"] = mine
    v["r2"]["daily-holes/list-bars-api.json"] = listed(added=["XLP"])
    if theirs is None:
        del v["r2"][f"daily-holes/list-{waits_for}.json"]
    else:
        v["r2"][f"daily-holes/list-{waits_for}.json"] = theirs
    seed(sq)
    out = go(v)
    assert HOLE[0] not in stored(sq) and out["ended"] == f"waiting for the list of {waits_for}"
    assert dh._load()["done"] is False and json.loads(v["r2"][f"daily-holes/list-{mine}.json"])["day"] == "2026-12-10"
    monkeypatch.setattr(dh, "RETRY_S", 0)
    assert dh.due(NOW)
    v["r2"][f"daily-holes/list-{waits_for}.json"] = listed(added=["XLP"])
    assert go(v)["ended"] == "done" and HOLE[0] in stored(sq) and not dh.due(NOW)


def test_a_failure_is_not_called_waiting(env):
    sq, v = env
    del v["r2"]["daily-holes/list-worker.json"]
    seed(sq)
    v["fail"].add(HOLE[0])
    assert go(v)["ended"] == "reads failed"


def test_dry_waits_for_nobody(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_HOLES", "dry")
    del v["r2"]["daily-holes/list-worker.json"]
    seed(sq)
    out = go(v)
    assert out["ended"] == "done" and out["sessions"] == len(HOLE) and dh._load()["done"] is True


def test_web_looks_only_at_what_bars_api_mends(env, monkeypatch):
    sq, v = env
    dh._server["name"] = "web"
    v["names"] = ["XLP", "ZZZ"]
    for s in v["names"]:
        seed(sq, s)
    from api.services import bars_sqlite
    monkeypatch.setattr(bars_sqlite, "iter_tickers", lambda c: pytest.fail("the whole store was walked"))
    assert go(v)["reads"] == 0                                     # bars-api names none: nothing is read
    v["r2"]["daily-holes/list-bars-api.json"] = listed(added=["XLP", "NOTHERE"])
    go(v)
    assert HOLE[0] in stored(sq) and HOLE[0] not in stored(sq, "ZZZ") and v["asked"]


def test_what_is_refused_here_is_told(env):
    sq, v = env
    seed(sq, k=2.0)
    go(v)
    assert json.loads(v["r2"]["daily-holes/list-bars-api.json"])["refused"] == ["XLP"]


# ── the copies on a member's device ─────────────────────────────────────────────────────────────────────────────

def test_the_filled_tickers_are_named_for_a_month(env, monkeypatch):
    sq, v = env
    assert dh.recent_fills() == {}
    seed(sq)
    go(v)
    assert dh.recent_fills() == {"XLP": iso(HOLE[0])}
    real = dh.time.time()
    monkeypatch.setattr(dh.time, "time", lambda: real + 31 * 86400)
    assert dh.recent_fills() == {}
    monkeypatch.setattr(dh.time, "time", lambda: real)
    dh.undo()
    assert dh.recent_fills() == {}


@pytest.mark.parametrize("tf, days, since, want", [
    ("D", ["2026-11-0%d" % n for n in range(1, 10)], None, 2), ("D", ["2026-11-0%d" % n for n in range(1, 10)], "2026-11-04", 6),
    ("D", ["2026-11-0%d" % n for n in range(1, 10)], "2026-11-09", 2),                    # never fewer than it carried
    ("W", ["2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20"], "2026-11-04", 3),
    ("M", ["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"], "2026-09-15", 3),
])
def test_the_daily_update_carries_them_from_the_first_day_added(monkeypatch, tf, days, since, want):
    monkeypatch.setattr(barspack, "_DELTA_TAIL", 2)
    assert barspack._delta_bars([{"t": d} for d in days], tf, since) == [{"t": d} for d in days[-want:]]


@pytest.fixture
def split(monkeypatch):
    from api.services import bars_night_fill
    got = {"list": set(), "since": []}
    monkeypatch.setattr(bars_night_fill, "split_names", lambda first: got["since"].append(first.isoformat()) or got["list"])
    return got


@pytest.mark.parametrize("splits, want", [
    (set(), {"XLP": "2026-05-05", "BRK-B": "2026-07-01"}), ({"XLP", "AAPL"}, {"BRK-B": "2026-07-01"}),
    ({"BRK.B"}, {"XLP": "2026-05-05"}), (None, {}),                                        # (the list could not be read)
])
def test_not_of_a_ticker_that_split_since(monkeypatch, split, splits, want):
    """Its new bars would land beside the copy's old ones."""
    split["list"] = splits
    monkeypatch.setattr(dh, "recent_fills", lambda: {"XLP": "2026-05-05", "BRK-B": "2026-07-01"})
    assert barspack._filled() == want and split["since"] == ["2026-05-05"]


def test_with_nothing_filled_no_list_is_read(monkeypatch, split):
    monkeypatch.setattr(dh, "recent_fills", dict)
    assert barspack._filled() == {} and split["since"] == []


def test_the_update_is_built_with_them(monkeypatch):
    """Every bar from the first day filled to the newest, none skipped, at each timeframe: the browser takes the first as
    "joined from here on" (barsIDB joinOnly). The whole pack is what it was."""
    d = [iso(x) for x in CAL]
    series = {"D": d, "W": [p["t"] for p in _periods(None, "W", CAL)], "M": [p["t"] for p in _periods(None, "M", CAL)]}
    monkeypatch.setattr(barspack, "_sanitized_bars", lambda s, tf, depth: [
        {"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for t in series[tf]])
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    monkeypatch.setattr(barspack, "MAX_STALE_DAYS", 10**6)   # CAL ends 2026-12-09: the freshness floor read the wall clock
    monkeypatch.setattr(barspack, "_DELTA_TAIL", 2)
    # the fixture's newest daily is a fixed past session: the freshness floor (a function of the wall clock) is not
    # what this test is about (red from 2026-12-15 on: "pack too stale ... ~5d behind")
    monkeypatch.setattr(barspack, "MAX_STALE_DAYS", 10 ** 6)
    monkeypatch.setattr(barspack, "_filled", lambda: {"XLP": iso(HOLE[3])})
    monkeypatch.setattr(barspack, "publish", lambda built: built)
    built = barspack.build_and_upload(num_shards=1, tickers=["XLP", "ZZZ"])
    got = json.loads(gzip.decompress(built["shards"][built["manifest"]["delta"]["name"]]))["tickers"]
    for tf in "DWM":
        long, short = got["XLP"][tf]["t"], got["ZZZ"][tf]["t"]
        assert short == series[tf][-2:] and long == series[tf][-len(long):]
        k = dh._iso(bf._wm_key_of(tf, HOLE[3])) if tf != "D" else iso(HOLE[3])
        assert long[0] == min(k, short[0])                          # the period HOLDING the first day filled
    whole = json.loads(gzip.decompress(next(b for n, b in built["shards"].items() if n.endswith("000.json.gz"))))["tickers"]
    assert whole["XLP"] == whole["ZZZ"]


def test_an_answer_short_of_the_other_sessions_is_not_read(env):
    sq, v = env
    seed(sq)
    v["names"] = ["XLP"] + [f"N{i}" for i in range(99)]
    short = HOLE[4]
    read = v["read"]
    v["read"] = lambda d: dict(list(read(d).items())[:89 if d == short else 100])
    out = go(v)
    assert out["ended"] == "reads failed" and HOLE[0] not in stored(sq)
    v["read"] = lambda d: dict(list(read(d).items())[:90 if d == short else 100])
    assert go(v)["ended"] == "done" and HOLE[0] in stored(sq)


HALVES = [20241129, 20241224, 20250703, 20251128, 20251224, 20261127]


@pytest.mark.parametrize("n_full, n_half, usual, dropped", [
    ((100,) * 6, (71,), 0, 0), ((100,) * 6, (69,), 0, 1),         # one half day: against the full days, more loosely
    ((100,) * 6, (60,) * 6, 0, 0), ((100,) * 6, (60,) * 5 + (53,), 0, 1),         # several: against each other
    ((100,) * 5, (), 200, 0), ((100,) * 5 + (80,), (), 85, 1),     # enough were read: the last pass says nothing
    ((100,) * 5 + (80,), (60,) * 6, 0, 1),                         # the half days are no part of what is usual
    ((100,) * 5 + (89,), (71,), 0, 1), ((), (70,), 100, 0), ((), (69,), 100, 1),
])
def test_a_half_day_is_judged_by_half_days(n_full, n_half, usual, dropped):
    m = dh.Market({})
    for d, n in [*zip([d for d in CAL if d != 20261127], n_full), *zip(HALVES[::-1], n_half)]:
        m.keep(d, {f"N{i}": (1, 1, 1, 1, 1) for i in range(n)})
    assert m.drop_short(usual)[0] == dropped


def test_where_few_were_read_the_last_pass_says_what_is_usual(env):
    sq, v = env
    seed(sq, skip=[HOLE[4]])
    v["names"] = ["XLP"] + [f"N{i}" for i in range(99)]
    market = dh.Market({HOLE[4]: {"XLP"}})
    for d in CAL[:4]:
        market.keep(d, v["read"](d))
    assert market.drop_short(0) == (0, 140) and market.drop_short(155) == (0, 155)
    assert market.drop_short(156) == (4, 156) and not market.read(CAL[0])
    go(v)
    assert dh._load()["market"] == 140


def test_one_hole_refused_and_none_of_the_tickers_is_filled(env):
    """The other server's refusal is the ticker's: half filled here would be neither there."""
    sq, v = env
    recent = CAL[-10]
    seed(sq, skip=[*HOLE, recent], k=lambda d: 2.0 if d < HOLE[0] else 1.0)      # only the first hole is off
    before = stored(sq)
    out = go(v)
    assert out["refused"] == 1 and out["sessions"] == 0 and stored(sq) == before
    t = dh._load()["tickers"]["XLP"]
    assert len(t["refused"]) == 1 and t["add"] == []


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


def test_they_are_written_before_the_days(env, monkeypatch):
    """Cut between the two, the hole is still there and the next pass does all of it."""
    sq, v = env
    seed(sq)
    sq.put_bars("XLP", "W", _periods(sq, "W", [d for d in CAL if d not in HOLE]), date_tf=True)
    real = sq.put_bars

    class _Killed(BaseException):
        pass

    def _cut(sym, tf, bars, **k):
        if tf == "D":
            raise _Killed()
        return real(sym, tf, bars, **k)
    monkeypatch.setattr(sq, "put_bars", _cut)
    with pytest.raises(_Killed):
        go(v)
    monkeypatch.setattr(sq, "put_bars", real)
    want = {int(p["t"].replace("-", "")): tuple(p[k] for k in "ohlcv") for p in _periods(sq, "W", CAL)}
    keys = {bf._wm_key_of("W", d) for d in HOLE}
    assert {k: stored(sq, tf="W")[k] for k in keys} == {k: want[k] for k in keys} and HOLE[0] not in stored(sq)
    go(v)
    assert set(HOLE) <= set(stored(sq))
    dh.undo()
    assert stored(sq, tf="W").keys() & {20261106, 20261113} == set() and HOLE[0] not in stored(sq)


@pytest.mark.parametrize("what", ["close", "high", "low", "whole"])
def test_one_an_unfinished_day_is_in_is_left_alone(env, what):
    """10-30, the Friday before the hole, is another week's but... 11-18 is the hole's last week's."""
    sq, v = env
    seed(sq)
    d = CAL[CAL.index(HOLE[-1]) + 1]                              # 11-18, in the week of 11-20 as 11-16 and 11-17
    o, h, l, c, vol = bar(d)
    part = {"close": (o, h, l, round(c - 0.6, 4), vol), "high": (o, round(h - 0.3, 4), l, c, vol),
            "low": (o, h, round(l + 0.3, 4), c, vol), "whole": (o, h, l, c, vol)}[what]
    sq.put_bars("XLP", "D", [dict(zip("ohlcv", part), t=iso(d))], date_tf=True)
    for tf in "WM":
        sq.put_bars("XLP", tf, _periods(sq, tf, [x for x in CAL if x not in HOLE]), date_tf=True)
    before = {tf: stored(sq, tf=tf) for tf in "WM"}
    go(v)
    assert set(HOLE) <= set(stored(sq))
    moved = {tf: {k for k, r in stored(sq, tf=tf).items() if before[tf].get(k) != r} for tf in "WM"}
    assert moved == {"W": {20261106, 20261113} | ({20261120} if what == "whole" else set()),
                     "M": {20261101} if what == "whole" else set()}
    listed = {tf: {int(x.replace("-", "")) for x in (*p["new"], *(o[0] for o in p["over"]))}
              for tf, p in dh._load()["tickers"]["XLP"]["periods"].items()}
    assert listed == {tf: ks for tf, ks in moved.items() if ks}, "and the list says the same"


def test_no_other_week_is_touched_nor_the_one_in_progress(env):
    sq, v = env
    hole = [CAL[-2]]                                              # this week's
    seed(sq, skip=[*HOLE, *hole])
    weeks = [dict(p, c=p["c"] - 0.25) for p in _periods(sq, "W", CAL)]                     # every stored week differs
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


# ── the copies that go by history_rev ───────────────────────────────────────────────────────────────────────────

def _revs(sq, sym="XLP") -> dict:
    return {tf: sq.series_meta(sym, tf)["history_rev"] for tf in "DWM"}


@pytest.fixture
def tick(monkeypatch):
    """The store's clock stands still, then falls back: a rev must rise all the same."""
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_now_ms", lambda: 1_900_000_000_000)


def test_a_fill_raises_history_rev_of_all_three_and_an_undo_raises_it_again(env, tick, monkeypatch):
    sq, v = env
    v["names"] = ["XLP", "ZZZ"]
    seed(sq)
    seed(sq, "ZZZ", skip=())                                      # no hole: untouched
    for s in v["names"]:
        for tf in "WM":                                             # (already what the filled daily makes: no W / M row changes)
            sq.put_bars(s, tf, _periods(sq, tf, CAL), date_tf=True)
    r0, z0 = _revs(sq), _revs(sq, "ZZZ")
    before = {tf: stored(sq, tf=tf) for tf in "WM"}
    go(v)
    assert {tf: stored(sq, tf=tf) for tf in "WM"} == before
    r1 = _revs(sq)
    assert all(r1[tf] > r0[tf] for tf in "DWM")
    monkeypatch.setattr(sq, "_now_ms", lambda: 1_700_000_000_000)
    dh.undo()
    r2 = _revs(sq)
    assert all(r2[tf] > r1[tf] for tf in "DWM") and _revs(sq, "ZZZ") == z0


def test_it_rises_after_the_rows_are_in(env, monkeypatch):
    sq, v = env
    seed(sq)
    seen = []
    real = sq.bump_history_once
    monkeypatch.setattr(sq, "bump_history_once", lambda acc: seen.append((sorted(acc["hist"]), set(acc["hist"].values()),
                                                                          HOLE[-1] in stored(sq))) or real(acc))
    go(v)
    dh.undo()
    assert seen == [([("XLP", "D")], {20261101}, True), ([("XLP", "D")], {20261101}, False)]    # (no W or M is held)


def test_dry_raises_nothing(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_HOLES", "dry")
    seed(sq)
    r = _revs(sq)
    go(v)
    assert _revs(sq) == r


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


def test_undo_finds_what_a_pass_cut_short_rewrote(env, monkeypatch):
    sq, v = env
    seed(sq)
    part = _periods(sq, "M", [d for d in CAL if d not in HOLE])
    sq.put_bars("XLP", "M", part, date_tf=True)                  # (only rewritten, never added: nothing else is logged)
    before = {tf: stored(sq, tf=tf) for tf in "DM"}
    real = sq.put_bars

    class _Killed(BaseException):
        pass

    def _cut(sym, tf, bars, **k):
        raise _Killed()
    monkeypatch.setattr(sq, "put_bars", _cut)
    with pytest.raises(_Killed):
        go(v)
    monkeypatch.setattr(sq, "put_bars", real)
    assert stored(sq, tf="M") != before["M"]
    r = _revs(sq)
    assert dh.undo()["tickers"] == ["XLP"]
    assert {tf: stored(sq, tf=tf) for tf in "DM"} == before and _revs(sq)["M"] > r["M"]
    assert sq._conn().execute("SELECT COUNT(*) FROM daily_holes_log WHERE tf='*' AND undone IS NULL").fetchone()[0] == 0


def test_an_undo_while_a_pass_runs_is_kept(env, monkeypatch):
    sq, v = env
    v["names"] = ["AAA", "XLP"]
    seed(sq, "AAA")
    seed(sq)
    real = dh._write

    def _first(sym, *a):
        out = real(sym, *a)
        if sym == "AAA":
            dh.undo(["XLP"])                                       # somebody, meanwhile
        return out
    monkeypatch.setattr(dh, "_write", _first)
    go(v)
    assert HOLE[0] in stored(sq, "AAA") and HOLE[0] not in stored(sq) and dh._left() == {"XLP"}
    go(v)
    assert HOLE[0] not in stored(sq)


def test_an_undo_that_is_cut_short_has_already_stopped_the_pass(env, monkeypatch):
    sq, v = env
    seed(sq)
    go(v)
    monkeypatch.setattr(bf, "wm_undo", lambda *a, **k: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        dh.undo(["XLP"])
    assert dh._left() == {"XLP"}


def test_undo_of_nothing(env):
    assert dh.undo()["removed"] == 0


# ── when ────────────────────────────────────────────────────────────────────────────────────────────────────────

REAL_QUIET = dh.quiet


def at(hh, mm):
    return datetime(2026, 12, 10, hh, mm, tzinfo=ET)


@pytest.mark.parametrize("when, bars_api, worker, web", [
    (at(4, 59), False, False, False), (at(5, 0), True, False, False), (at(5, 29), True, False, False),
    (at(5, 30), True, True, False), (at(5, 59), True, True, False), (at(6, 0), True, True, True),
    (at(8, 44), True, True, True), (at(8, 45), False, False, False), (at(12, 0), False, False, False),
    (at(17, 14), False, False, False), (at(17, 15), True, False, False), (at(17, 45), True, True, False),
    (at(18, 15), True, True, True), (at(19, 59), True, True, True), (at(20, 0), False, False, False),
    (at(22, 0), False, False, False), (at(0, 30), False, False, False),
])
def test_only_well_clear_of_the_snapshot_the_settle_and_the_packs(env, monkeypatch, when, bars_api, worker, web):
    got = []
    for name in ("bars-api", "worker", "web"):
        dh._server["name"] = name
        got.append(REAL_QUIET(when))
    assert got == [bars_api, worker, web]


def test_not_while_a_base_snapshot_is_folded_in(env, monkeypatch):
    seen = []
    monkeypatch.setattr(data_sync, "_merge_snapshot", lambda ts: seen.append(REAL_QUIET(at(18, 0))) or ts == "ok" or 1 / 0)
    assert data_sync.merge_snapshot("ok") is True and seen == [False]
    with pytest.raises(ZeroDivisionError):
        data_sync.merge_snapshot("bad")
    assert REAL_QUIET(at(18, 0)) and not data_sync.folding()


@pytest.mark.parametrize("what", ["base", "packs", "settle", "reheal", "split check", "night fill", "vendor check"])
def test_never_beside_another_job(env, monkeypatch, what):
    from api.services import bars_night_fill, bars_vendor_check, ffseed, split_auto
    now = at(18, 0)
    base = {"base_started_at": None}
    dh._server.update(building=lambda: base["base_started_at"])
    assert REAL_QUIET(now)
    base["base_started_at"] = 1 if what == "base" else None
    if what == "packs":
        monkeypatch.setattr(ffseed, "_building", types.SimpleNamespace(is_set=lambda: True))
    for name, d in (("settle", bls._settle), ("reheal", bls._reheal), ("split check", split_auto._status),
                    ("night fill", bars_night_fill._state), ("vendor check", bars_vendor_check._state)):
        if name == what:
            monkeypatch.setitem(d, "running", True)
    assert not REAL_QUIET(now)


def _as_started(path: str, name: str, wants: str) -> dict:
    """The globals of `path` run as production runs it (`python -m ...`: the module is __main__, not its own name), with
    the one statement of it that starts the repair executed."""
    import ast
    src = pathlib.Path(path).read_text(encoding="utf-8")
    tree = ast.parse(src)
    [block] = [n for n in ast.walk(tree) if isinstance(n, ast.Try) and wants in (ast.get_source_segment(src, n) or "")
               and len(n.body) == 2]
    return block, src


def test_the_worker_says_it_is_the_worker_as_production_starts_it(env, monkeypatch):
    """`python -m api.worker_main`: what runs is `__main__`, and no module of the name api.worker_main is loaded."""
    import ast

    from api.services import bars_cpu_pin
    path = pathlib.Path(dh.__file__).parents[1] / "worker_main.py"
    spec = importlib.util.spec_from_file_location("as_main", path)
    main = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(main)
    monkeypatch.delitem(sys.modules, "api.worker_main", raising=False)
    monkeypatch.setattr(bars_cpu_pin, "background_thread", lambda f, n: types.SimpleNamespace(start=lambda: None))
    block, _src = _as_started(path, "as_main", "_daily_holes.start(")
    exec(compile(ast.Module([block], []), str(path), "exec"), main.__dict__)
    assert dh._server["name"] == dh.status()["server"] == "worker" and not dh._building()
    main._uploader_state["base_started_at"] = 1
    assert dh._building()
    main._uploader_state["base_started_at"] = None
    assert not dh._building()
    assert "base_started_at" in inspect.getsource(main._start_uploader)      # (what its base loop sets)


@pytest.mark.parametrize("file, name", [("bars_api_main.py", "bars-api"), ("main.py", "web")])
def test_the_others_say_which_they_are(env, monkeypatch, file, name):
    import ast

    from api.services import bars_cpu_pin
    monkeypatch.setattr(bars_cpu_pin, "background_thread", lambda f, n: types.SimpleNamespace(start=lambda: None))
    path = pathlib.Path(dh.__file__).parents[1] / file
    block, _src = _as_started(path, name, "bars_daily_holes.start(")
    dh._server.update(name="?")
    exec(compile(ast.Module([block], []), str(path), "exec"), {"print": lambda *a: pytest.fail(str(a))})
    assert dh._server == {"name": name, "building": None}


def test_a_server_it_does_not_know_is_refused(env):
    with pytest.raises(KeyError):
        dh.start("elsewhere")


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
    v["r2"]["daily-holes/list-worker.json"] = listed(day="2026-12-11")
    go(v, tomorrow)
    assert not dh.due(tomorrow)
    monkeypatch.setenv("BARS_DAILY_HOLES", "0")
    assert not dh.due(datetime(2026, 12, 12, 1, 0, tzinfo=ET))


def test_it_does_not_start_when_it_is_not_quiet(env, monkeypatch):
    assert dh.due(NOW)
    monkeypatch.setattr(dh, "quiet", lambda now: False)
    assert not dh.due(NOW)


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
def test_a_follower_never_runs_it(env, monkeypatch, role, runs):
    from api.services import bars_api_roles, bars_cpu_pin
    started = []
    monkeypatch.setattr(bars_api_roles, "role", lambda: role)
    monkeypatch.setattr(bars_cpu_pin, "background_thread",
                        lambda f, name: type("T", (), {"start": lambda self: started.append(name)})())
    dh.start()
    assert len(started) == runs


@pytest.mark.parametrize("server, raw, runs", [
    ("web", None, False), ("web", "", False),                       # the default there: no report nobody reads
    ("web", "dry", True), ("web", "1", True),                       # asked for by name, or it writes
    ("bars-api", None, True), ("worker", None, True)])
def test_on_web_a_report_only_pass_runs_only_when_asked_for(env, monkeypatch, server, raw, runs):
    """2026-12-24: web's report-only passes took half a core for 24 minutes after each morning release, in one turn of
    the background lane. The LOOP is run here, one round of it, so the answer is what is started, not what `wanted` says."""
    from api.services import bars_api_roles, bars_cpu_pin, bars_daily_phantom, bars_daily_settle, bars_late_volume
    ran, loop = [], []
    for job in (bars_daily_phantom, bars_daily_settle):
        monkeypatch.delenv(job.ENV, raising=False)
        if raw is not None:
            monkeypatch.setenv(job.ENV, raw)
        monkeypatch.setattr(job, "tick", lambda now, n=job.__name__: ran.append(n.rsplit(".", 1)[-1]))
    monkeypatch.setattr(bars_late_volume, "tick", lambda now: None)
    monkeypatch.setattr(dh, "due", lambda now: False)
    monkeypatch.setattr(bars_api_roles, "role", lambda: "leader")
    monkeypatch.setattr(bars_cpu_pin, "background_thread",
                        lambda f, name: type("T", (), {"start": lambda self: loop.append(f)})())
    monkeypatch.setitem(dh._server, "building", None)

    class Stop(BaseException):
        pass

    def nap(s):
        if s == 60:
            raise Stop                                              # the end of one round
    monkeypatch.setattr(dh.time, "sleep", nap)
    dh.start(server)
    with pytest.raises(Stop):
        loop[0]()
    assert ran == (["bars_daily_phantom", "bars_daily_settle"] if runs else [])


def test_the_status_names_it():
    assert bls.status()["daily_holes"]["mode"] in ("off", "dry", "on")


def test_the_report_and_the_cli(env, capsys):
    sq, v = env
    seed(sq)
    go(v)
    assert dh._cli(["report"]) == 0
    assert "XLP added: 12 days, 2026-11-02" in capsys.readouterr().out
    assert dh._cli(["undo"]) == 2                                  # undo what? never everything by accident
    assert dh._cli(["undo", "XLP"]) == 0 and HOLE[0] not in stored(sq)


# ── 2026-12-11: the first dry run read NOTHING ("20261210: a bar of 2026-12-11", every session) ──────────────────────
#    The GROUPED answer stamps its rows at the session's END (past 00:00 UTC of the next day), the per-ticker daily bar
#    at the day's start; read in UTC, every grouped row was the next day's. A row is dated by its stamp in New York.

def _et_ms(d, hh, mm=0):
    return int(datetime(*d, hh, mm, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)


@pytest.mark.parametrize("hh", [0, 16, 20, 21, 23])     # the day's start, the close, the extended end, 21:00, late
def test_a_grouped_row_stamped_at_its_sessions_end_is_that_sessions(client, monkeypatch, hh):
    rows = [{"T": "XLP", "o": 80.0, "h": 81.0, "l": 79.0, "c": 80.5, "v": 1000.0, "t": _et_ms((2026, 12, 10), hh)},
            {"T": "SRE", "o": 79.6, "h": 79.8, "l": 79.5, "c": 79.7, "v": 2000.0, "t": _et_ms((2026, 12, 10), hh)}]
    client({"status": "OK", "adjusted": True, "resultsCount": 2, "results": rows})
    monkeypatch.setattr(dh, "MARKET", 1)                 # (a fixture answer, not a whole market)
    assert dh.read_session(20261210) == {"XLP": (80.0, 81.0, 79.0, 80.5, 1000), "SRE": (79.6, 79.8, 79.5, 79.7, 2000)}


def test_the_production_stamp_reads_as_its_own_session_not_the_next_utc_day(client, monkeypatch):
    t = _et_ms((2026, 12, 10), 20)                      # 01:00 UTC on 12-11: the "a bar of 2026-12-11" of the dry run
    assert datetime.fromtimestamp(t / 1000, ZoneInfo("UTC")).date().isoformat() == "2026-12-11"
    client({"status": "OK", "adjusted": True, "resultsCount": 1,
            "results": [{"T": "XLP", "o": 1, "h": 2, "l": 1, "c": 1.5, "v": 10.0, "t": t}]})
    monkeypatch.setattr(dh, "MARKET", 1)                 # (a fixture answer, not a whole market)
    assert set(dh.read_session(20261210)) == {"XLP"}


@pytest.mark.parametrize("d, hh", [((2026, 12, 9), 20), ((2026, 12, 11), 9)])
def test_a_row_of_another_session_still_refuses_the_whole_answer(client, monkeypatch, d, hh):
    rows = [{"T": "XLP", "o": 1, "h": 2, "l": 1, "c": 1.5, "v": 10.0, "t": _et_ms((2026, 12, 10), 20)},
            {"T": "SRE", "o": 1, "h": 2, "l": 1, "c": 1.5, "v": 10.0, "t": _et_ms(d, hh)}]
    client({"status": "OK", "adjusted": True, "resultsCount": 2, "results": rows})
    monkeypatch.setattr(dh, "MARKET", 1)                 # (a fixture answer, not a whole market)
    with pytest.raises(ValueError, match="a bar of"):
        dh.read_session(20261210)


# ── review of #4712: the weeks / months rewritten from the daily are made of the daily AS STORED ──────────────────

@pytest.fixture
def ledger(env, tmp_path, monkeypatch):
    """A published correction of XLP's 11-20 high (the store's read door lays it over the row)."""
    from api.services import bars_corrections as K
    sq, v = env
    seed(sq)
    d = 20261120
    o, h, l, c, _v = bar(d)
    e = {"tf": "D", "src": "store", "d": iso(d), "op": "set", "f": {"h": [h, round(h - 0.4, 4)]}, "chk": {"c": c}}
    (tmp_path / "bars_corrections" / "v2").mkdir(parents=True)
    (tmp_path / "bars_corrections" / "v2" / "XLP.json.gz").write_bytes(K.encode_payload("XLP", 2, [e]))
    (tmp_path / "bars_corrections" / "manifest.json").write_text(json.dumps({"version": 2, "symbols": ["XLP"]}))
    monkeypatch.delenv(K.ENV_SERVE, raising=False)
    K._state.update(version=0, symbols=frozenset(), retired=frozenset(), loaded=False)
    K._cache.clear()
    assert K.load_local()
    yield sq, d, h
    K._state.update(version=0, symbols=frozenset(), retired=frozenset(), loaded=False)
    K._cache.clear()


def test_the_rewritten_week_is_made_of_the_daily_as_stored_never_a_correction(ledger):
    sq, d, h = ledger
    served = {int(r[0]): r for r in bf.read_newest("XLP", "D", 60000)}
    assert served[d][2] == round(h - 0.4, 4), "NON-VACUITY: the store's read door lays the correction over the row"
    sq.put_bars("XLP", "W", _periods(sq, "W", [x for x in CAL if x not in HOLE]), date_tf=True)
    plan = dh.period_plan("XLP", {x: bar(x) for x in HOLE})
    new, changed = plan["W"]
    week = next(p for p, _held in changed if p["t"] == "2026-11-20")
    assert week["h"] == h, "the week of 11-20 holds the stored high, not the corrected one (it is written back)"
