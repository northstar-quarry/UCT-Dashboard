"""A 30m / 60m's volume IS its stored 15m's whole shares, inside the rounding too (2026-12-23; bars_fetch.
DERIVE_VOL_EXACT_TFS, `_derive_volume`). The history lake and the device packs build 30m / 60m as the sum of the 15m
bars' whole shares (tools/history_lake/server_volume.py, rule 1); bars-api's stored 30m / 60m held an older writer's
rounding (the trunc of the exact sum), a share or two over, and the rule's volume floor kept it: CLEAN1222's "volume
grain" wrong-candle switches. VOX 60m 2026-07-14 14:30 ET (public /api/bars, 2026-12-23): stored 11,647, its own 15m
4,813 + 2,069 + 2,355 + 2,408 = 11,645, the lake's 11,645. A real bars.db; volumes from that read."""
from datetime import datetime

import numpy as np
import pytest

from api.services import bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import ET, env, stored  # noqa: F401 -- fixture
from tools.history_lake import bucketing, server_volume as SV

DAY = (2026, 7, 14)
#: the lake's four 15m of the hour (exact sums of the vendor's minutes, 1e-6 shares) and bars-api's stored 15m of it
LAKE_15 = (4_813_261_718, 2_069_777_200, 2_355_606_840, 2_408_813_800)
WHOLE_15 = tuple(v // SV.SCALE for v in LAKE_15)          # 4,813 / 2,069 / 2,355 / 2,408
PX = ((190.10, 190.30, 190.00, 190.20), (190.20, 190.40, 190.10, 190.35),
      (190.35, 190.50, 190.25, 190.30), (190.30, 190.45, 190.15, 190.40))
#: what the older writer stored: trunc of the exact sums (30m 6,883 / 4,764; 60m 11,647)
LEGACY = {"30": (6_883, 4_764), "60": (11_647,)}


def at(h, m):
    return int(datetime(*DAY, h, m, tzinfo=ET).timestamp())


H0 = at(14, 30)


def bar(t, px, v):
    o, h, l, c = px
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


def seed(legacy=LEGACY):
    f15 = [bar(H0 + 900 * i, PX[i], WHOLE_15[i]) for i in range(4)]
    bs.put_bars("VOX", "15", f15)
    for tf, vols in legacy.items():
        made = [b for b in bars_fetch._resample_derived(tf, f15) if b["t"] >= H0]
        assert len(made) == len(vols)
        bs.put_bars("VOX", tf, [{**b, "v": v} for b, v in zip(made, vols)])
    return f15


def lake_volumes(series):
    """The lake's own rule over its exact 15m: server_volume.apply, as build.py folds a day."""
    base = np.zeros(4, dtype=[("t", np.int64), ("v", np.int64)])
    base["t"], base["v"] = [H0 + 900 * i for i in range(4)], LAKE_15
    starts = lambda t: bucketing.series_bucket_starts(t, series, "2026-07-14")  # noqa: E731
    first = sorted(set(starts(base["t"]).tolist()))
    rec = np.zeros(len(first), dtype=[("t", np.int64), ("v", np.int64)])
    rec["t"] = first
    SV.apply(series, rec, np.array([0, rec.size]), base, np.array([0, base.size]), starts)
    return dict(zip(rec["t"].tolist(), (rec["v"] // SV.SCALE).tolist()))


def plan():
    return bars_fetch.plan_rederive("VOX", fifteen=[H0 + 900 * i for i in range(4)], now=H0 + 86_400 * 30)


def test_the_exact_series_are_the_lakes_rolled_series():
    """The two rules name the same series (bars-api stores no 60e: it serves it from the 15m, the lake's rule too)."""
    assert bars_fetch.DERIVE_VOL_EXACT_TFS == tuple(s for s in SV.ROLLED if s != "60e") == bars_fetch._DERIVED_TFS


@pytest.mark.parametrize("tf", ["30", "60"])
def test_a_stored_bar_two_shares_over_its_15m_is_rebuilt_to_the_lakes_volume(sq, tf):
    seed()
    changes, counts = plan()
    lake = lake_volumes(tf)
    assert lake[H0] == {"30": 6_882, "60": 11_645}[tf], "not vacuous: the lake's volume is under the stored one"
    got = {t: new["v"] for t, _old, new in changes[tf]}
    assert got == lake, (changes[tf], counts[tf])
    for t, old, new in changes[tf]:
        assert (new["o"], new["h"], new["l"], new["c"]) == old[:4], "prices untouched: volume only"
    assert counts[tf]["vol_floor"] == 0 and counts[tf]["base_short"] == 0, counts[tf]


def test_the_write_lands_the_lakes_volume_and_moves_the_revision(sq, monkeypatch):
    seed()
    rev = sq.series_meta("VOX", "60")["rev"]
    monkeypatch.setenv(ENV, "1")
    bars_fetch.rederive_span("VOX", H0 - 3600, H0 + 7200)
    assert stored(sq, "VOX", "60")[H0][4] == lake_volumes("60")[H0] == 11_645
    assert [stored(sq, "VOX", "30")[t][4] for t in (H0, H0 + 1800)] == [6_882, 4_763]
    assert sq.series_meta("VOX", "60")["rev"] != rev


def test_control_a_bar_equal_to_its_15m_is_not_written(sq):
    seed({"30": (6_882, 4_763), "60": (11_645,)})
    changes, counts = plan()
    assert changes["30"] == [] and changes["60"] == [], (changes, counts)
    assert counts["60"]["same"] == 1


def test_control_past_the_rounding_the_stored_bar_stays_whole(sq):
    """61 shares over a 60-minute bucket is not rounding: prints its 15m lack, `base_short` as before."""
    seed({"60": (11_645 + 61,)})
    changes, counts = plan()
    assert changes["60"] == [] and counts["60"]["base_short"] == 1, counts["60"]


@pytest.mark.parametrize("whole", [True, False])
@pytest.mark.parametrize("tf,exact", [("15", False), ("30", True), ("60", True)])
def test_control_the_floor_stays_for_the_15m_and_for_an_incomplete_group(tf, exact, whole):
    made, r = {"t": 0, "o": 1, "h": 1, "l": 1, "c": 1, "v": 100}, (0, 1, 1, 1, 1, 102)
    out, short = bars_fetch._derive_volume(tf, made, r, whole)
    assert not short and out["v"] == (100 if exact and whole else 102)


def test_control_a_missing_15m_part_inside_the_tolerance_never_lowers(sq):
    """Review of #6297: the hour's last 15m (a 40-share slice, inside the 60-share band) is absent from the store, so
    the three present sum fewer prints than the stored 60m holds. The floor stays: the 60m is not written, nor the 30m
    whose part is missing. The complete 30m (both parts stored) is still written to its exact shares."""
    f15 = [bar(H0 + 900 * i, PX[i], WHOLE_15[i]) for i in range(3)]
    bs.put_bars("VOX", "15", f15)
    v60 = sum(WHOLE_15[:3]) + 40                          # the missing slice's 40 shares, inside 1 share a minute
    b60 = [b for b in bars_fetch._resample_derived("60", f15) if b["t"] == H0][0]
    bs.put_bars("VOX", "60", [{**b60, "v": v60}])
    b30 = [b for b in bars_fetch._resample_derived("30", f15) if b["t"] >= H0]
    bs.put_bars("VOX", "30", [{**b30[0], "v": 6_883}, {**b30[1], "v": WHOLE_15[2] + 40}])
    changes, counts = bars_fetch.plan_rederive("VOX", fifteen=[H0 + 900 * i for i in range(3)], now=H0 + 86_400 * 30)
    assert changes["60"] == [] and counts["60"]["vol_floor"] == 1 and counts["60"]["base_short"] == 0, counts["60"]
    assert [(t, n["v"]) for t, _o, n in changes["30"]] == [(H0, 6_882)], (changes["30"], counts["30"])
    assert stored(sq, "VOX", "60")[H0][4] == v60
