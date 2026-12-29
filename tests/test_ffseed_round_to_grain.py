"""A price past the store's grain is packed AT the grain (2026-12-29, ffseed_format `at_grain`, FFSEED_ROUND_TO_GRAIN).

GE, DHR, IP and KMB had no daily copy on any device for weeks: the 12-01 split repair wrote their old rows at 6 decimals,
`bars_regrain` leaves such rows to that repair, and one of them kept the whole ticker out of a timeframe's packs.

  G1 the ticker is in the pack, every price as the store's own write door keeps it; "0" refuses it, as before (CONTROL)
  G2 the pack is byte for byte the one the same store gives once `bars_regrain` has re-grained it
  G3 what the page compares it treats as the same price: from a dollar up, by its own rule (read from reducer.js)
  G4 refused as before: a price under a dollar a switch compares, one moved by over half a percent, one that would be 0, a
     volume that is not whole; one such bar leaves the whole ticker out
  G5 a ticker at the grain is packed exactly as with the switch off
  G6 the weekly / monthly packs: bars-api's rows, and this worker's older ones; daily + weekly is the server's answer
  G7 one line a build names them, their bars and the largest change; none when there is nothing to say
All data synthetic, in a scratch bars.db.
"""
import logging
import re
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api.services import bars_fetch as bf, bars_regrain as rg, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, wm_served
from tests.test_ffseed_wm import WED, WED_YMD, _resample, _sessions_through, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import _device, _run, _served, _why, r2  # noqa: F401 -- fixture

REDUCER = Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "barStore" / "reducer.js"
BUILD = "20261119T0130Z"
N = 700                                    # deeper than the 600 rows the server's first daily answer holds
OLD = 80                                   # the oldest rows, all outside that answer


def _daily(n=N, at=100.0):
    return [{"t": d.isoformat(), "o": at + i / 8, "h": at + 1 + i / 8, "l": at - at / 100 + i / 8, "c": at + i / 8, "v": 1000 + i}
            for i, d in enumerate(_sessions_through(WED, n))]


def _flat(price, n=N):
    """The same series at one price (nothing about a bar at `price` is then unusual but its decimals)."""
    p = max(round(price, 4), 0.0001)
    return [{"t": d.isoformat(), "o": p, "h": p, "l": p, "c": p, "v": 1000 + i} for i, d in enumerate(_sessions_through(WED, n))]


def _raw(sym, tf, change):
    """Rows as a repair left them, past the write door: `change(i, [o, h, l, c, v])` edits row i of the stored series."""
    c = bs._conn()
    rows = c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()
    with bs._WRITE_LOCK:
        for i, r in enumerate(rows):
            new = list(r[1:6])
            change(i, new)
            c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?", (*new, sym, tf, r[0]))
        bs.bump_series_revs(c, [(sym, tf)])
        c.commit()


def _six(i, r):
    """The oldest rows at 6 decimals; every other one opens on a half tick the store's own rounding takes DOWN (half up would not)."""
    if i < OLD:
        r[0] += 0.000049 if i % 2 else 0.00025
        r[1] += 0.000123
        r[2] -= 0.000321
        r[3] = r[0]


def _set(at, price):
    def change(i, r):
        if i == at:
            r[:4] = [price] * 4
    return change


def _stored(sym, tf="D"):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def _pack(syms=("AAA",), tf="D"):
    return ffseed.build_tf(tf, list(syms), WED, BUILD, comp="raw")


def _packed(data, sym="AAA"):
    return {int(b["t"].replace("-", "")): (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in fmt.read_served(data, sym) or []}


@pytest.fixture(autouse=True)
def on(monkeypatch):
    monkeypatch.delenv("FFSEED_ROUND_TO_GRAIN", raising=False)


# ── the daily ───────────────────────────────────────────────────────────────────────────────────────────────────────

def test_G1_the_ticker_is_packed_at_the_stores_grain(store, monkeypatch):  # noqa: F811
    bs.put_bars("AAA", "D", _daily(), date_tf=True)
    _raw("AAA", "D", _six)
    held = _stored("AAA")
    past = [t for t, r in held.items() if bs.off_grain(*r)]
    assert len(past) == OLD, "NON-VACUITY: the store holds them past the grain"
    data, st = _pack()
    got = _packed(data)
    assert got == {t: (*(bs._grain_px(x) for x in r[:4]), int(r[4])) for t, r in held.items()}, "the write door's own values"
    assert {t: r for t, r in got.items() if t not in past} == {t: r for t, r in held.items() if t not in past}
    (name, rows, most), = st["grained_names"]
    assert (st["grained"], name, rows) == (1, "AAA", OLD) and 0 < most <= 0.0000501
    assert not st.get("off_grain") and "AAA" in fmt.whole_symbols(fmt.read_trailer(data)), "a whole copy, as deep as the store"
    monkeypatch.setenv("FFSEED_ROUND_TO_GRAIN", "0")
    data, st = _pack()
    assert st["off_grain"] == 1 and "AAA" not in fmt.read_trailer(data)["symbols"], "CONTROL: refused with the switch off"
    assert "grained" not in st


def test_G2_the_pack_is_the_one_the_re_grained_store_gives(store, monkeypatch):  # noqa: F811
    bs.put_bars("AAA", "D", _daily(), date_tf=True)
    _raw("AAA", "D", _six)
    before = _pack()[0]
    rows, counts = rg.plan_series("AAA", "D")
    assert len(rows) == OLD and not any(counts.values()) and rg.apply_series("AAA", "D", rows) == (OLD, 0)
    monkeypatch.setenv("FFSEED_ROUND_TO_GRAIN", "0")
    assert _pack()[0] == before, "byte for byte"


def test_G3_the_page_keeps_the_drawn_price_where_this_rounds_a_compared_bar(store):  # noqa: F811
    src = REDUCER.read_text(encoding="utf-8")
    rule = re.search(r"const same = \(a, b\) => a === b \|\| \(a >= ([\d.]+) && b >= ([\d.]+) && serverPrice\(a\) === "
                     r"serverPrice\(b\)\)", src)
    assert rule and {float(x) for x in rule.groups()} == {fmt.DRAWN_KEPT_FROM}, "reducer.js _asDrawn moved: read it again"
    assert float(re.search(r"export const BASIS_EPS = ([\d.]+)", src).group(1)) == fmt.GRAIN_MOVE_MAX
    bs.put_bars("AAA", "D", _daily(), date_tf=True)
    _raw("AAA", "D", lambda i, r: r.__setitem__(1, r[1] + 0.000049))          # every bar, the newest too: a high past the grain
    data, st = _pack()
    held, got = _stored("AAA"), _packed(data)
    assert st["grained_names"][0][1] == N
    for t, r in held.items():                   # `serverPrice` is Python's round bit for bit (test_device_store_server_price)
        assert r[1] != got[t][1] and bf._px(r[1]) == got[t][1] and min(r[:4]) >= fmt.DRAWN_KEPT_FROM


@pytest.mark.parametrize("at,price,taken", [
    (N - 1, 0.530001, False), (N - 600, 0.530001, False),      # under a dollar, inside the server's first answer: compared
    (N - 601, 0.530001, True), (0, 0.050349, True),            # older than it (DHR's oldest rows sit at 0.05)
    (N - 1, 1.000049, True),                                   # from a dollar up the page keeps the drawn price
    (0, 0.003333, False), (0, 0.00004, False),                 # over half a percent; would be 0
])
def test_G4_what_may_not_be_rounded_is_refused_as_before(store, at, price, taken):  # noqa: F811
    bs.put_bars("AAA", "D", _flat(price), date_tf=True)
    assert _pack()[1]["grained"] == 0 and "AAA" in fmt.read_trailer(_pack()[0])["symbols"], "CONTROL: the series itself is packed"
    _raw("AAA", "D", _set(at, price))
    data, st = _pack()
    assert ("AAA" in fmt.read_trailer(data)["symbols"]) is taken
    assert (st["grained"], st.get("off_grain", 0)) == ((1, 0) if taken else (0, 1))


def test_G4_one_refused_bar_leaves_the_ticker_out_and_so_does_a_part_of_a_share(store):  # noqa: F811
    for sym in ("AAA", "BBB"):
        bs.put_bars(sym, "D", _flat(0.53) if sym == "AAA" else _daily(), date_tf=True)
        _raw(sym, "D", _set(0, 0.530049) if sym == "AAA" else _six)
    assert _pack(("AAA", "BBB"))[1]["grained"] == 2, "CONTROL: both are packed without the next two bars"
    _raw("AAA", "D", _set(N - 1, 0.530001))
    _raw("BBB", "D", lambda i, r: r.__setitem__(4, 925.276412) if i == 0 else None)
    data, st = _pack(("AAA", "BBB"))
    assert st["off_grain"] == 2 and not fmt.read_trailer(data)["symbols"]


def test_G4_every_bar_of_an_intraday_pack_is_compared():
    t = 1794000600
    row = lambda i, px: {"t": t + 300 * i, "o": px, "h": px, "l": px, "c": px, "v": 5}   # noqa: E731
    assert ffseed.compared_from("5", [row(i, 2.0) for i in range(1000)]) is None
    for px, taken in ((0.30995, False), (28.836561, True)):     # OTGAW; the live feed's longer price
        pb = fmt.PackBuilder("5", asof="2026-11-18", build="B", depth=1000, to_grain=True)
        rows = [row(0, px)] + [row(i, 30.0) for i in range(1, 900)]
        if taken:
            pb.add_served("X", rows)
            assert pb.grained["X"][0] == 1 and fmt.read_served(pb.finish(), "X")[0]["c"] == 28.8366
        else:
            with pytest.raises(fmt.OffGrainError):
                pb.add_served("X", rows)
            assert not pb.grained and not len(pb)


def test_G5_a_ticker_at_the_grain_is_packed_as_with_the_switch_off(store, monkeypatch):  # noqa: F811
    for sym, at in (("AAA", 100.0), ("BBB", 0.4)):
        bs.put_bars(sym, "D", _daily(at=at), date_tf=True)
    on_, st = _pack(("AAA", "BBB"))
    monkeypatch.setenv("FFSEED_ROUND_TO_GRAIN", "0")
    assert _pack(("AAA", "BBB"))[0] == on_ and st["grained"] == 0 and st["grained_names"] == []


def test_G5_a_series_too_wide_for_one_scale_is_still_shortened():
    rows = [{"t": d.isoformat(), "o": p, "h": p, "l": p, "c": p, "v": 5}
            for d, p in zip(_sessions_through(WED, 3), (9e12 + 0.5, 12.3456, 12.5))]
    pb = fmt.PackBuilder("D", asof=WED.isoformat(), build="B", depth=9, to_grain=True)
    with pytest.raises(fmt.InexactError):
        pb.add_served("X", rows)
    assert len(fmt.newest_exact(rows, "D", 1)) == 2


# ── the weekly and the monthly ──────────────────────────────────────────────────────────────────────────────────────

def _wm_seed(sym="AAA", daily=None):
    daily = daily or _daily()
    bs.put_bars(sym, "D", daily, date_tf=True)
    for tf in ("W", "M"):
        bs.put_bars(sym, tf, [dict(p) for p in _resample(tf, daily)], date_tf=True)
    return daily


def _long(i, r):
    if i < 5:
        r[1] += 0.000123


def test_G6_bars_apis_rows_past_the_grain_are_published_at_it(r2, monkeypatch, caplog):  # noqa: F811
    _wm_seed()
    for tf in ("D", "W", "M"):
        _raw("AAA", tf, _long)
    with caplog.at_level(logging.WARNING):
        packs = _run(r2, ["AAA"])
    assert packs is not None and all("AAA" in packs[tf][1]["symbols"] for tf in ("W", "M"))
    for tf in ("W", "M"):
        now_in = f"{bf._wm_key_of(tf, WED_YMD)}"
        done = lambda rows: {t: r for t, r in rows.items() if t.replace("-", "") < now_in}   # noqa: E731
        want = {t: (*(bf._px(x) for x in r[:4]), r[4]) for t, r in done(_served("AAA", tf)).items()}
        assert want != done(_served("AAA", tf)), "NON-VACUITY: the served rows are past the grain"
        assert done(_device("AAA", tf, packs)) == want, "daily + weekly is the server's answer, at the grain"
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("[wm-served] {"))
    assert re.search(r'"W": \{"bytes": \d+, "grained": \{"most": 2\.3e-05, "names": \{"AAA": 5\}, "series": 1\}', line)
    monkeypatch.setenv("FFSEED_ROUND_TO_GRAIN", "0")
    wm_served.export(WED, names=["AAA"], recent=frozenset(), rest=lambda s: None)
    assert not fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"], "CONTROL: OffGrainError with the switch off"
    assert b'"AAA":"error-OffGrainError"' in r2[wm_served.LEFT_KEY]


def test_G6_a_compared_week_under_a_dollar_is_still_left_out(r2):  # noqa: F811
    _wm_seed(daily=_flat(0.53))
    wm_served.export(WED, names=["AAA"], recent=frozenset(), rest=lambda s: None)
    assert "AAA" in fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"], "CONTROL: the series itself is published"
    _raw("AAA", "W", _set(3, 0.530001))
    wm_served.export(WED, names=["AAA"], recent=frozenset(), rest=lambda s: None)
    assert not fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"] and b'"AAA":"error-OffGrainError"' in r2[wm_served.LEFT_KEY]


def test_G6_this_workers_older_weeks(r2, monkeypatch):  # noqa: F811
    """Older than bars-api's newest rows: no answer compares them, so one under a dollar is taken too."""
    _wm_seed()
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 8)
    back = {"t": "2011-01-07", "o": 0.050349, "h": 0.0505, "l": 0.0501, "c": 0.050349, "v": 9}
    older = lambda s, tf, first: [back] + [b for b in _resample(tf, _daily()) if fmt._day_seconds(b["t"]) <= first]   # noqa: E731
    data, st = _why(r2, ["AAA"], older=older)["W"]
    assert st["why"] == {"ok": 1} and list(st["grained"]) == ["AAA"]
    assert next(b for b in fmt.read_served(data, "AAA") if b["t"] == "2011-01-07")["c"] == 0.0503
    monkeypatch.setenv("FFSEED_ROUND_TO_GRAIN", "0")
    assert _why(r2, ["AAA"], older=older)["W"][1]["why"] == {"error-OffGrainError": 1}, "CONTROL"
    assert wx.main_floor_pct() > 0


# ── the line ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_G7_one_line_a_build(store, caplog):  # noqa: F811
    for sym in ("AAA", "BBB", "CCC"):
        bs.put_bars(sym, "D", _daily(), date_tf=True)
    _raw("AAA", "D", _six)
    _raw("CCC", "D", _set(0, 7.123449))

    def build(syms, ext):
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            ffseed.build(tfs=["D"], symbols=syms, ext_symbols=ext, asof=WED, min_symbols=1, workers=1,
                         now=datetime(2026, 11, 19, 1, 31, tzinfo=timezone.utc))
        return [r.getMessage() for r in caplog.records if "past the store's grain" in r.getMessage()]
    line, = build(["AAA", "BBB"], ["CCC"])
    assert "build=20261119T0131Z: 2 series" in line and line.endswith("D: AAA 80; ext/D: CCC 1")
    assert re.search(r"largest change 0\.0000\d+:", line)
    assert build(["BBB"], []) == []
