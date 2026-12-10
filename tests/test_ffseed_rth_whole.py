"""RTH_WHOLE: a pack names the short intraday copies that are every regular-session bar the server can serve.

A device paints a named copy at once however few rows it holds (a thin or young ticker). So a name is a PROOF, and
each rule here is one way the proof could be given falsely."""
from datetime import date, timedelta

import pytest

from api.services import ffseed, ffseed_delta, ffseed_format as fmt, ffseed_intraday as fi
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _trading_days
from tests.test_ffseed_delta import _days, _window

ASOF = date(2026, 11, 18)


def _proof(asked, *, first=None, count=10, reach=None):
    return fi.whole_series(ASOF, asked=asked, first_daily=lambda s: first, daily_count=lambda s: count,
                           reach=reach or (lambda tf: {"5": 365}.get(tf, 3200)))


def test_serve_reach_is_the_serve_paths_own_table():
    import inspect
    from api.services import bars_fetch
    src = inspect.getsource(bars_fetch)
    assert "max_lookback = {1: 60, 5: 365, 15: 3200, 30: 3200, 60: 3200}" in src
    assert [fi.serve_reach_days(t) for t in ("5", "15", "30", "60")] == [365, 3200, 3200, 3200]


def test_reach_a_request_that_began_at_the_serve_paths_limit_proves_the_series():
    at = (ASOF - timedelta(days=365)).isoformat()
    late = (ASOF - timedelta(days=364)).isoformat()
    assert _proof({"5": {"THIN": at}})("THIN", "5") is True
    assert _proof({"5": {"THIN": late}})("THIN", "5") is False           # one day short of the limit: no proof
    assert _proof({"5": {"THIN": at}})("OTHER", "5") is False            # never asked
    assert _proof({})("THIN", "5") is False


def test_each_timeframe_is_proved_by_its_own_stored_rows_and_at_its_own_reach():
    at400 = (ASOF - timedelta(days=400)).isoformat()
    p = _proof({"15": {"THIN": at400}, "5": {"THIN": at400}})
    assert p("THIN", "5") is True                                        # 400 days reaches 5m's 365
    assert p("THIN", "15") is False and p("THIN", "30") is False and p("THIN", "60") is False   # 3200 not reached
    at3200 = {"THIN": (ASOF - timedelta(days=3200)).isoformat()}
    deep = _proof({"15": at3200, "30": at3200})
    assert deep("THIN", "15") is True and deep("THIN", "30") is True
    assert deep("THIN", "60") is False                                   # its base was, its own rows were not
    assert _proof({"5": {"THIN": at400}})("THIN", "60") is False         # 60m itself was never asked


def test_listing_a_symbol_that_listed_inside_the_request_has_nothing_older():
    began = ASOF - timedelta(days=400)
    asked = {"60": {"YOUNG": began.isoformat()}}
    ymd = lambda d: int(d.strftime("%Y%m%d"))
    inside = began + timedelta(days=fi.LISTED_INSIDE_DAYS)
    assert _proof(asked, first=ymd(inside))("YOUNG", "60") is True
    assert _proof(asked, first=ymd(inside - timedelta(days=1)))("YOUNG", "60") is False   # too near the request's start
    assert _proof(asked, first=ymd(began - timedelta(days=900)))("YOUNG", "60") is False  # an old thin ticker
    assert _proof(asked, first=None)("YOUNG", "60") is False                              # no daily: unknown
    assert _proof(asked, first=ymd(inside), count=0)("YOUNG", "60") is False
    assert _proof(asked, first=ymd(inside), count=ffseed.depth_for("D"))("YOUNG", "60") is False   # daily not whole


def test_a_proof_that_cannot_be_read_is_no_proof():
    def boom(_s):
        raise RuntimeError("store")
    p = fi.whole_series(ASOF, asked={"15": {"X": (ASOF - timedelta(days=400)).isoformat()}, "5": {"X": "not a day"}},
                        first_daily=boom, daily_count=lambda s: 5, reach=lambda tf: 3200)
    assert p("X", "15") is False and p("X", "5") is False


def test_seed_window_all_says_whether_every_stored_row_was_read():
    days = _trading_days(date(2026, 11, 2), 13)
    rows = [b for d in days for b in _eth_day(d, 5)]
    sel, every = ffseed.seed_window_all("A", "5", 5000, 20261118, read=_fake_read({("A", "5"): rows}))
    assert every is True and 0 < len(sel) < 5000
    sel2, every2 = ffseed.seed_window_all("A", "5", 5000, 20261118, read=_fake_read({("A", "5"): rows}), read_max=64)
    assert every2 is False                                               # stopped at the read limit: proves nothing
    assert ffseed.seed_window("A", "5", 5000, 20261118, read=_fake_read({("A", "5"): rows})) == sel


def _table():
    days = _trading_days(date(2026, 11, 2), 13)
    assert days[-1] == ASOF
    return {("DEEP", "5"): [b for d in days for b in _eth_day(d, 5)],
            ("THIN", "5"): [b for b in _eth_day(ASOF, 5)],
            ("UNPROVED", "5"): [b for b in _eth_day(ASOF, 5)]}


def test_build_names_only_a_short_copy_that_is_proved():
    calls = []

    def proof(sym, tf):
        calls.append((sym, tf))
        return sym != "UNPROVED"
    data, st = ffseed.build_tf("5", ["DEEP", "THIN", "UNPROVED"], ASOF, "B1", depth=300, read=_fake_read(_table()),
                               complete=_ALL, series_whole=proof)
    tr = fmt.read_trailer(data)
    assert tr["rth_whole"] == ["THIN"] and st["rth_whole"] == 1 and st["short"] == 2
    assert ("DEEP", "5") not in calls                                    # a copy at full depth is never asked
    # no proof given with a caller's own gate: nothing is named, and the key is absent (an older reader's pack)
    data2, st2 = ffseed.build_tf("5", ["DEEP", "THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL)
    assert "rth_whole" not in fmt.read_trailer(data2) and st2["rth_whole"] == 0


def test_build_names_nothing_when_the_read_stopped_before_the_stores_end(monkeypatch):
    monkeypatch.setattr(ffseed, "seed_window_all", lambda *a, **k: (_table()[("THIN", "5")][-40:], False))
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL,
                               series_whole=lambda s, t: True)
    assert "rth_whole" not in fmt.read_trailer(data) and st["rth_whole"] == 0


def test_a_proof_that_raises_names_nothing():
    def boom(sym, tf):
        raise RuntimeError("ledger")
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL,
                               series_whole=boom)
    assert "rth_whole" not in fmt.read_trailer(data) and st["symbols"] == 1


def _pack(tf, named, extra=None):
    pb = fmt.PackBuilder(tf, asof="2026-11-20", build="B2", depth=300)
    for k, sym in enumerate(["AAA", "BBB"]):
        pb.add_served(sym, _window(_days(date(2026, 11, 20), 3), 20.0 + k, seed=k))
    for s in named:
        pb.mark_rth_whole(s)
    return pb.finish()


def test_the_trailer_names_only_symbols_of_the_pack_and_refuses_a_malformed_list():
    tr = fmt.read_trailer(_pack("5", ["BBB", "GONE"]))
    assert tr["rth_whole"] == ["BBB"]
    assert "rth_whole" not in fmt.read_trailer(_pack("5", []))
    with pytest.raises(fmt.SeedError):
        fmt.PackBuilder("D", asof="2026-11-20", build="B", depth=300).mark_rth_whole("AAA")
    import json
    data = _pack("5", ["BBB"])
    # rewrite the trailer with a name the pack does not hold
    tail = fmt._TAIL.size + len(fmt.MAGIC)
    tlen = fmt._TAIL.unpack(data[-tail:-len(fmt.MAGIC)])[0]
    body, raw = data[:-tail - tlen], json.loads(data[-tail - tlen:-tail])
    for bad in (["ZZZ"], [], "BBB", [7]):
        raw["rth_whole"] = bad
        t2 = fmt._json(raw)
        with pytest.raises(fmt.SeedError):
            fmt.read_trailer(body + t2 + fmt._TAIL.pack(len(t2)) + fmt.MAGIC)


def test_the_delta_carries_the_new_packs_names_and_the_proof_refuses_one_that_does_not(monkeypatch):
    def pack(build, asof, end, named):
        pb = fmt.PackBuilder("5", asof=asof, build=build, depth=300)
        for k, sym in enumerate(["AAA", "BBB"]):
            pb.add_served(sym, _window(_days(end, 4), 20.0 + k, seed=k))
        for s in named:
            pb.mark_rth_whole(s)
        return pb.finish()
    base = pack("B1", "2026-11-19", date(2026, 11, 19), [])
    new = pack("B2", "2026-11-20", date(2026, 11, 20), ["BBB"])
    delta, _stats = ffseed_delta.build_delta(base, new)
    assert ffseed_delta.read_delta_trailer(delta)["rth_whole"] == ["BBB"]
    ffseed_delta.verify_delta(base, delta, new)
    other = pack("B2", "2026-11-20", date(2026, 11, 20), ["AAA"])
    with pytest.raises(ffseed_delta.DeltaError):
        ffseed_delta.verify_delta(base, delta, other)


# ---- a copy CUT at a gap (2026-12-10): `bars_fetch.read_newest` stops a series at the first gap of over 7 days nobody
# proved empty, and the rows behind it are still stored. A pack that called such a copy whole drew it at once, and the
# chart then filled in.

def _gapped():
    """(the stored 5m rows of a thin name: two sessions in October, then the as-of day's; where the recent run
    starts)."""
    old = [b for d in _trading_days(date(2026, 10, 5), 2) for b in _eth_day(d, 5)]
    new = _eth_day(ASOF, 5)
    return [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in old + new], new[0]["t"]


@pytest.fixture
def gapped(monkeypatch):
    from api.services import bars_fetch, bars_sqlite
    rows, start = _gapped()
    reads = []

    def get_bars(sym, tf, n):
        reads.append(n)
        return rows[-n:]
    monkeypatch.setattr(bars_sqlite, "get_bars", get_bars)
    bars_fetch._proven_cache.clear()
    yield rows, start, reads
    bars_fetch._proven_cache.clear()


def _build_gapped():
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=ffseed.store_read, complete=_ALL,
                               series_whole=lambda s, t: True, series_from=lambda s, t, n: _gapped()[0][0][0])
    return fmt.read_trailer(data), st, fmt.read_served(data, "THIN")


def test_a_copy_cut_at_a_gap_is_never_named_whole(gapped):
    """The depth record says the provider's answer was stored back to its reach (`whole_series`: yes), and the store does
    hold it all; THIS copy does not."""
    rows, start, reads = gapped
    tr, st, bars = _build_gapped()
    assert bars[0]["t"] >= start and 0 < len(bars) < 300                # the copy is the recent run alone, and short
    assert "rth_whole" not in tr and "series_from" not in tr
    assert st["rth_whole"] == 0 and st["series_from"] == 0 and st["short"] == 1
    assert ffseed.seed_window_all("THIN", "5", 5000, 20261118)[1] is False
    assert len(reads) == 2, "a deeper read cannot reach behind the gap, so none is made"


def test_the_same_series_is_named_once_the_gap_is_proved(gapped):
    from api.services import bars_fetch
    rows, start, _reads = gapped
    bars_fetch.note_provider_span("THIN", "5", rows[0][0], rows[-1][0] + 300)
    tr, st, bars = _build_gapped()
    assert bars[0]["t"] < start                                          # every stored row is in the copy
    assert tr["rth_whole"] == ["THIN"] and st["rth_whole"] == 1 and tr["series_from"] == {"THIN": rows[0][0]}


def test_rows_outside_the_session_are_not_a_cut(gapped, monkeypatch):
    """`read_newest` also leaves out rows no chart draws (20:00 to 04:00 ET): the copy still holds every row it could."""
    from api.services import bars_sqlite
    day = [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in _eth_day(ASOF, 5)]
    night = [(day[-1][0] + 3600 + 300 * i, 1.0, 1.0, 1.0, 1.0, 1) for i in range(3)]
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda s, tf, n: (night_before + day)[-n:])
    night_before = [(t - 86400, *rest) for t, *rest in night]
    tr, st, _bars = _build_gapped()
    assert tr["rth_whole"] == ["THIN"] and st["rth_whole"] == 1
