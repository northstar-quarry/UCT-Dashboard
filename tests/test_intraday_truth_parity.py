"""PR0 of "one intraday truth" (tools/intraday_truth_parity.py): the resample, the grain, the comparer and the budget.

Numbers only. The resample is pinned to the lake builder's own `build.aggregate` on a written day file, the 30m / 60m
volume rule to bars-api's own roll-up, and the classes / attribution to hand-built buckets whose answer is known.
"""
import gzip
import json
import random
from datetime import date, datetime
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import bars_fetch
from tools import intraday_truth_parity as ITP
from tools.history_lake import build as BLD

ET = ZoneInfo("America/New_York")
HEADER = "ticker,volume,open,close,high,low,window_start,transactions\n"


def ts(day, h, m):
    return int(datetime(day.year, day.month, day.day, h, m, tzinfo=ET).timestamp())


def _raw(path, day, seed=3, extra_lines=()):
    rng = random.Random(seed)
    with gzip.open(path, "wt", encoding="ascii", newline="") as f:
        f.write(HEADER)
        for sym, base, keep in (("AAA", 100.0, 1.0), ("BBB", 0.4321, 0.3)):
            for m in range(3 * 60, 21 * 60):                         # outside the session both ends, too
                if rng.random() > keep:
                    continue
                o, c = base + rng.randint(-500, 500) / 1e4, base + rng.randint(-500, 500) / 1e4
                v = rng.randint(1, 9000) + rng.randint(0, 999999) / 1e6
                f.write(f"{sym},{v:.6f},{o:.4f},{c:.4f},{max(o, c) + 0.0013:.4f},{max(0.0001, min(o, c) - 0.0021):.4f},"
                        f"{ts(day, m // 60, m % 60) * 10**9},{rng.randint(1, 50)}\n")
        for line in extra_lines:
            f.write(line)
    return path


def _day(tmp_path, day=date(2026, 6, 26)):
    p = _raw(tmp_path / f"{day.isoformat()}.csv.gz", day)
    dd = BLD.read_day(p, day.isoformat(), foreign_rows="drop")
    rows = {}
    for j, nm in enumerate(dd.names):
        a, b = int(dd.offs[j]), int(dd.offs[j + 1])
        rows[nm] = np.stack([dd.cols[k][a:b] for k in ("t", "o", "h", "l", "c", "v", "n")], axis=1)
    return dd, rows


@pytest.mark.parametrize("day", [date(2026, 6, 26), date(2026, 11, 27), date(2026, 3, 8)])  # full, 13:00 close, DST
def test_the_resample_is_the_lake_builders_aggregate(tmp_path, day):
    dd, rows = _day(tmp_path, day)
    for series in ("1", "5", "15", "30", "60", "60e"):
        rec, offs = BLD.aggregate(dd, series)
        for j, nm in enumerate(dd.names):
            want = np.stack([rec[k][offs[j]:offs[j + 1]] for k in ("t", "o", "h", "l", "c", "v", "n")], axis=1)
            got = ITP.resample(rows[nm], series, day.isoformat())
            assert np.array_equal(got, want), (series, nm)


@pytest.mark.parametrize("series,tf", [("30", "30"), ("60e", "60")])
def test_the_parts_volume_is_bars_api_s_roll_up_of_its_whole_share_15m(tmp_path, series, tf):
    day = "2026-06-26"
    _, rows = _day(tmp_path)
    fifteen = ITP.resample(rows["AAA"], "15", day)
    src = [{"t": int(r[0]), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": int(r[5] // ITP.SCALE)} for r in fifteen]
    if series == "60e":
        server = bars_fetch._session_resample_hourly(src, grid="eth")
    else:
        server = bars_fetch._aggregate_buckets(src, lambda t: bars_fetch._derived_bucket_start("30", t))
    want = {int(b["t"]): int(b["v"]) for b in server}
    got = ITP.parts_volume(rows["AAA"], series, day, "15")
    assert got == want
    exact = {int(r[0]): int(r[5] // ITP.SCALE) for r in ITP.resample(rows["AAA"], series, day)}
    assert any(exact[t] != got[t] for t in got)                          # the two rules are distinguishable here


def test_the_day_bar_full_session_and_regular_session():
    day = "2026-06-26"
    mins = np.array([[ts(date(2026, 6, 26), 8, 0), 10_000_000, 11_000_000, 9_000_000, 10_500_000, 1_500_000, 2],
                     [ts(date(2026, 6, 26), 9, 30), 10_200_000, 10_300_000, 10_100_000, 10_250_000, 2_500_000, 3],
                     [ts(date(2026, 6, 26), 15, 59), 10_400_000, 10_600_000, 10_300_000, 10_550_000, 1_000_000, 1],
                     [ts(date(2026, 6, 26), 16, 30), 10_700_000, 10_800_000, 10_650_000, 10_750_000, 400_000, 1]],
                    dtype=np.int64)
    full, rth = ITP.day_bar(mins, day), ITP.day_bar(mins, day, rth_only=True)
    assert full[1:].tolist() == [10_000_000, 11_000_000, 9_000_000, 10_750_000, 5_400_000, 7]
    assert rth[1:].tolist() == [10_200_000, 10_600_000, 10_100_000, 10_550_000, 3_500_000, 4]
    assert ITP.day_bar(mins[:1], day, rth_only=True) is None


def _g(o, h, l, c, v):
    return ITP.lake_grain([0, o, h, l, c, v, 1])


def _vg(o, h, l, c, v):
    return ITP.vendor_grain({"t": 0, "o": o / 1e6, "h": h / 1e6, "l": l / 1e6, "c": c / 1e6, "v": v / 1e6, "n": 1})


@pytest.mark.parametrize("lake,vendor,inside,minutes,want", [
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000), _vg(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000),
     True, 1, "equal"),
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000), _vg(1_000_000, 1_100_000, 900_000, 1_050_000, 7_000_000),
     True, 5, "volume_grain"),                                             # 2 shares over 5 minutes
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000), _vg(1_000_000, 1_100_000, 900_000, 1_050_000, 105_000_000),
     True, 5, "volume_vendor_more"),
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 105_000_000), _vg(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000),
     True, 5, "volume_vendor_less"),
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000), _vg(1_000_000, 1_200_000, 900_000, 1_050_000, 5_000_000),
     True, 1, "price_extreme"),
    (_g(1_000_000, 1_100_000, 900_000, 1_050_000, 5_000_000), _vg(1_010_000, 1_100_000, 900_000, 1_050_000, 5_000_000),
     True, 1, "price_first_last"),
    (_g(1_234_549, 1_300_000, 900_000, 1_050_000, 5_000_000), _vg(1_234_551, 1_300_000, 900_000, 1_050_000, 5_000_000),
     True, 1, "rounding"),                                                 # 1.2345 vs 1.2346, 2e-6 apart raw
    (None, _vg(1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000), True, 1, "vendor_only"),
    (None, _vg(1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000), False, 1, "vendor_outside_session"),
    (_g(1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000), None, True, 1, "lake_only"),
])
def test_classes(lake, vendor, inside, minutes, want):
    assert ITP.classify(lake, vendor, inside=inside, minutes=minutes)[0] == want


def test_grain_is_four_decimals_and_whole_shares():
    g = ITP.lake_grain([0, 1_234_567, 2_000_000, 1_000_000, 1_500_049, 12_999_999, 3])
    assert (g["o"], g["c"], g["v"]) == (1.2346, 1.5, 12)
    v = ITP.vendor_grain({"t": 1_700_000_000_000, "o": 1.234567, "h": 2, "l": 1, "c": 1.500049, "v": 12.999999})
    assert (v["t"], v["o"], v["c"], v["v"], v["n"]) == (1_700_000_000, 1.2346, 1.5, 12, 0)


def _vendor_from(rows, series, day, tf_ms=True):
    bars = ITP.resample(rows, series, day) if series != "D" else ITP.day_bar(rows, day)[None, :]
    return [{"t": int(r[0]) * 1000, "o": r[1] / 1e6, "h": r[2] / 1e6, "l": r[3] / 1e6, "c": r[4] / 1e6,
             "v": r[5] / 1e6, "n": int(r[6])} for r in bars]


def test_a_vendor_built_from_the_same_minutes_agrees_everywhere(tmp_path):
    day = "2026-06-26"
    _, rows = _day(tmp_path)
    m = rows["AAA"]
    vendor = {tf: _vendor_from(m, ITP.TF_SPEC[tf][0] or "D", day) for tf in ITP.TFS}
    # bars-api's 30 / 60 volumes are the 15m whole shares: a vendor that sums exactly differs there by grain
    recs = ITP.compare_ticker_day(m, day, vendor)
    cls = {(r["tf"], r["class"]) for r in recs}
    assert {c for tf, c in cls if tf in ("1", "5", "15", "D")} == {"equal"}
    assert {c for tf, c in cls if tf in ("30", "60")} <= {"equal", "volume_grain"}
    assert all(r["v_alt_equal"] for r in recs if r["tf"] in ("30", "60"))
    s = ITP.summarize(recs)
    assert s["1"]["bar_agreement"] == 1.0 and s["15"]["field_agreement"]["v"] == 1.0


def test_an_aggregate_only_print_is_attributed_to_the_aggregation_and_a_rest_minute_to_the_minute(tmp_path):
    day = "2026-06-26"
    _, rows = _day(tmp_path)
    m = rows["AAA"]
    vendor = {tf: _vendor_from(m, ITP.TF_SPEC[tf][0], day) for tf in ("1", "5")}
    five = vendor["5"]
    five[10] = dict(five[10], v=five[10]["v"] + 40)                       # an odd lot in REST's 5m bar only
    recs = ITP.compare_ticker_day(m, day, vendor)
    bad = [r for r in recs if r["class"] != "equal"]
    assert [(r["tf"], r["class"], r["attribution"], r["dv"]) for r in bad] == [("5", "volume_vendor_more",
                                                                               "aggregation", 40)]
    # the same, but REST's own 1m bar of that bucket carries the 40 shares too: the file is the stale side
    t5 = five[10]["t"] // 1000
    one = vendor["1"]
    k = next(i for i, b in enumerate(one) if t5 <= b["t"] // 1000 < t5 + 300)
    one[k] = dict(one[k], v=one[k]["v"] + 40)
    recs = ITP.compare_ticker_day(m, day, vendor)
    bad = {(r["tf"], r["class"], r.get("attribution")) for r in recs if r["class"] != "equal"}
    assert bad == {("1", "volume_vendor_more", None), ("5", "volume_vendor_more", "minute")}


def test_overnight_rest_bars_are_a_session_boundary_not_a_disagreement(tmp_path):
    day = "2026-12-08"
    _, rows = _day(tmp_path, date(2026, 12, 8))
    m = rows["AAA"]
    vendor = {"1": _vendor_from(m, "1", day)}
    t = ts(date(2026, 12, 8), 2, 15) * 1000                               # 02:15 ET: the overnight session
    vendor["1"].insert(0, {"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 10, "n": 1})
    recs = ITP.compare_ticker_day(m, day, vendor)
    assert Counter_of(recs) == {"equal": len(m), "vendor_outside_session": 1}
    s = ITP.summarize(recs)["1"]
    assert s["inside_session"] == len(m) and s["bar_agreement"] == 1.0


def Counter_of(recs):
    out = {}
    for r in recs:
        out[r["class"]] = out.get(r["class"], 0) + 1
    return out


def test_a_bucket_the_file_lacks_is_vendor_only_with_its_volume(tmp_path):
    day = "2026-06-26"
    _, rows = _day(tmp_path)
    full = rows["AAA"]
    vendor = {"15": _vendor_from(full, "15", day)}
    hole = ts(date(2026, 6, 26), 10, 0)
    lake = full[(full[:, 0] < hole) | (full[:, 0] >= hole + 900)]        # the file holds no minute of 10:00-10:15
    want_v = next(int(b["v"]) for b in vendor["15"] if b["t"] // 1000 == hole)
    recs = ITP.compare_ticker_day(lake, day, vendor)
    only = [r for r in recs if r["class"] != "equal"]
    assert [(r["t"], r["class"], r["vendor_v"], r["attribution"]) for r in only] == [
        (hole, "vendor_only", want_v, "aggregation")]


def test_pick_draws_its_stratum_and_is_seeded(tmp_path):
    _, rows = _day(tmp_path)
    assert ITP.pick(rows, "sub1", seed="x") == "BBB"
    assert ITP.pick(rows, "thin", seed="x") is None                      # AAA has every minute, BBB is under $1
    assert ITP.pick(rows, "sub1", seed="x", exclude=["BBB"]) is None


class _Clock:
    def __init__(self):
        self.now, self.slept = 0.0, []

    def __call__(self):
        return self.now

    def sleep(self, s):
        self.slept.append(s)
        self.now += s


def test_the_vendor_reads_are_capped_paced_and_cached(tmp_path):
    seen = []

    def transport(url):
        seen.append(url)
        if len(seen) == 1:
            return {"status": "OK", "results": [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}],
                    "next_url": "https://api.massive.com/next"}
        return {"status": "OK", "results": [{"t": 2, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}

    clk = _Clock()
    v = ITP.Vendor(tmp_path, max_requests=3, rps=2.0, transport=transport, clock=clk, sleep=clk.sleep)
    rows = v.aggs("AAA", 5, "minute", "2026-06-26", "2026-06-26")
    assert [r["t"] for r in rows] == [1, 2] and v.spent == 2
    assert clk.slept == [0.5]                                             # 2 req/s
    assert "adjusted=false" in seen[0] and "apiKey" not in seen[0]
    assert v.aggs("AAA", 5, "minute", "2026-06-26", "2026-06-26") == rows and v.spent == 2   # cached
    v.aggs("BBB", 5, "minute", "2026-06-26", "2026-06-26")
    assert v.spent == 3
    with pytest.raises(ITP.BudgetSpent):
        v.aggs("CCC", 5, "minute", "2026-06-26", "2026-06-26")
    assert len(seen) == 3


def test_a_bad_status_raises_and_caches_nothing(tmp_path):
    v = ITP.Vendor(tmp_path, max_requests=5, rps=100, transport=lambda u: {"status": "ERROR"})
    with pytest.raises(RuntimeError):
        v.aggs("AAA", 1, "minute", "2026-06-26", "2026-06-26")
    assert not list((tmp_path / "vendor").glob("*.json"))


def test_the_key_is_read_from_the_env_file_and_only_there(tmp_path):
    p = tmp_path / ".env"
    p.write_text("OTHER=1\nMASSIVE_API_KEY='abc123'\n")
    assert ITP.read_key(p) == "abc123"
    p.write_text("OTHER=1\n")
    with pytest.raises(SystemExit) as e:
        ITP.read_key(p)
    assert "abc" not in str(e.value)


def test_every_window_is_settled_ordered_and_short():
    ids = [w[0] for w in ITP.WINDOWS]
    assert len(ids) == len(set(ids))
    for _, first, last, *_ in ITP.WINDOWS:
        assert first <= last < "2026-12-22"
        assert (date.fromisoformat(last) - date.fromisoformat(first)).days <= 7
    named = sum(len(ITP.window_tickers(w)) for w in ITP.WINDOWS) + len(ITP.WINDOWS)
    assert named * len(ITP.TFS) <= 400                                   # the vendor budget holds the sample


def test_the_lake_as_built_is_compared_bar_for_bar_and_a_repaired_high_shows(tmp_path):
    from tools.history_lake import piece as P
    day = "2026-06-26"
    dd, rows = _day(tmp_path)
    held = {}
    for series in ("15", "60e"):
        rec, offs = BLD.aggregate(dd, series)
        j = dd.names.index("AAA")
        bars = {k: np.array(rec[k][offs[j]:offs[j + 1]]) for k in P.COLUMNS}
        if series == "60e":                                               # the build's own volume rule
            fifteen, foffs = BLD.aggregate(dd, "15")
            sub = fifteen[foffs[j]:foffs[j + 1]]
            BLD.server_volume.apply("60e", rec[offs[j]:offs[j + 1]], np.array([0, offs[j + 1] - offs[j]]), sub,
                                    np.array([0, sub.size]),
                                    lambda t: BLD.bucketing.series_bucket_starts(t, "60e", day))
            bars["v"] = np.array(rec["v"][offs[j]:offs[j + 1]])
        if series == "15":
            bars["h"][3] += 50_000                                        # a spike repair would move a high
        blob = P.encode_piece("AAA", series, P.period_of(series, day), bars)
        held[series] = ITP.piece_day_bars(P.decode_piece(blob), day)
    recs = ITP.compare_pieces(rows["AAA"], day, held)
    bad = [(r["tf"], r["class"]) for r in recs if r["class"] != "equal"]
    assert bad == [("15", "price_extreme")]


def test_the_half_up_price_rule_is_decimal_and_the_server_rule_is_pythons_round():
    assert [ITP.grain_price(x, "halfup") for x in (123_450, 123_449, 123_451, 2_000_050, 700_000)] == \
        [0.1235, 0.1234, 0.1235, 2.0001, 0.7]
    assert ITP.grain_price(123_450, "server") == round(0.12345, 4)
    # the rules part on a half-tick whose binary float sits below it: the measured i2 shape
    halves = [x for x in range(100_050, 1_000_000, 100) if ITP.grain_price(x, "server") != ITP.grain_price(x, "halfup")]
    assert halves and all(x % 100 == 50 for x in halves)
    with pytest.raises(ValueError):
        ITP.grain_price(1, "bankers")


def test_a_day_bar_stamped_the_evening_before_belongs_to_the_next_day():
    mid = ts(date(2026, 12, 8), 0, 0) * 1000
    eve = ts(date(2026, 12, 7), 21, 0) * 1000                             # the overnight-era stamp of 12-08's bar
    assert ITP.vendor_day(mid, "D") == ITP.vendor_day(eve, "D") == "2026-12-08"
    assert ITP.vendor_day(eve, "60") == "2026-12-07"                      # an intraday bar keeps its own date


def test_the_early_close_afternoon_and_the_rules():
    d = "2026-11-27"                                                      # a 13:00 close
    assert ITP.early_close_afternoon(ts(date(2026, 11, 27), 13, 30), d)
    assert not ITP.early_close_afternoon(ts(date(2026, 11, 27), 12, 59), d)
    assert not ITP.early_close_afternoon(ts(date(2026, 11, 27), 16, 0), d)
    assert not ITP.early_close_afternoon(ts(date(2026, 11, 25), 13, 30), "2026-11-25")
    rec = lambda tf, h, m, cls="equal", day=d, **k: dict(tf=tf, t=ts(date.fromisoformat(day), h, m), day=day,  # noqa
                                                          **{"class": cls}, **k)
    assert ITP.rule_exclusion(rec("60", 12, 30)) == "early_close_13_16"   # 12:30-13:30 overlaps the close
    assert ITP.rule_exclusion(rec("5", 12, 55)) is None
    assert ITP.rule_exclusion(rec("1", 2, 0, "vendor_outside_session")) == "outside_session"
    assert ITP.rule_exclusion(rec("D", 0, 0)) == "day_bar"
    assert ITP.rule_exclusion(rec("15", 10, 0, day="2026-12-21"), unsettled_from="2026-12-21") == "unsettled"
    recs = [rec("15", 10, 0), rec("15", 10, 15, "price_extreme", attribution="minute"),
            rec("30", 10, 0, "volume_grain", v_alt_equal=True), rec("30", 10, 30, "volume_grain", v_alt_equal=False),
            rec("15", 14, 0, "file_gap_early_close")]
    w = ITP.with_rules(recs)
    assert (w["15"]["compared"], w["15"]["equal"], w["15"]["residual"], w["15"]["left_out"]) == \
        (2, 1, {"price_extreme/minute": 1}, {"early_close_13_16": 1})
    assert (w["30"]["equal"], w["30"]["residual"]) == (1, {"volume_grain": 1})
