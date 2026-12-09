"""(owner 2026-12-09, step 3) a stock's own multi-day history in custom columns: the live read (build_levels → the
engine) and the history (the daily block) give the same value for the same day. Synthetic prices."""
import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from api.services import breadth_custom_levels as bcl
from api.services import breadth_live as bl

N, T = 6, 320


def _prices(seed=7):
    rng = np.random.default_rng(seed)
    c = 50 * np.exp(np.cumsum(rng.normal(0, 0.02, (N, T)), axis=1))
    c[0, -7] = c[0, -8] * 0.99                                                # stock 0: down, then up 6 days
    c[0, -6:] = c[0, -7] * np.array([1.01, 1.02, 1.03, 1.04, 1.05, 1.06])   # stock 0: up 6 days running
    c[1, -5] = c[1, -6] * 1.01                                                # stock 1: up, then down 4 days
    c[1, -4:] = c[1, -5] * np.array([0.99, 0.98, 0.97, 0.96])
    c[2, -1] = c[2].max() * 1.05                                              # stock 2: a new closing high today
    c[3, 100:110] = np.nan                                                    # stock 3: a gap in its history
    v = rng.uniform(1e5, 1e6, (N, T))
    return c, v


FIELDS = ["up_days", "down_days", "days_since_52w_high", "avg_volume_50d"] + [
    f"close_{b}d_ago" for b in bcl.MORE_BACK]


def _live(c, v):
    tickers = [f"S{i}" for i in range(N)]
    levels = bl.build_levels(tickers, c[:, :-1], v[:, :-1], 0)
    lv = np.stack([np.asarray(a, dtype=np.float64) for a in bc._level_arrays(levels)])
    fr = np.full((len(bc.FRAME_KEYS), N), np.nan)
    fr[bc._FI["price"]] = c[:, -1]
    fr[bc._FI["pclose"]] = c[:, -2]
    return {f: bc._field(f, fr, lv) for f in FIELDS}


def _history(c, v):
    members = {"uct": np.ones(c.shape, dtype=bool)}
    fr, lv = bcd.block(c, c, c, c, v, T - 1, members)
    return {f: np.asarray(bc._field(f, fr, lv))[:, -1] for f in FIELDS}


def test_live_and_history_agree_on_every_new_field():
    c, v = _prices()
    live, hist = _live(c, v), _history(c, v)
    for f in FIELDS:
        np.testing.assert_allclose(live[f], hist[f], rtol=1e-9, equal_nan=True, err_msg=f)


def test_runs_and_highs_read_as_a_trader_would():
    c, v = _prices()
    live = _live(c, v)
    assert live["up_days"][0] == 6
    assert live["down_days"][1] == 4
    assert live["up_days"][1] == 0
    assert live["days_since_52w_high"][2] == 0


def test_lookbacks_are_the_closes_that_many_sessions_back():
    c, v = _prices()
    live = _live(c, v)
    for b in bcl.MORE_BACK:
        np.testing.assert_allclose(live[f"close_{b}d_ago"], c[:, -1 - b], equal_nan=True)


def test_new_fields_have_history():
    for f in FIELDS:
        assert f in bcd.DAILY_FIELDS
    rule = bc.validate({"measure": "pct", "when": {"cmp": [{"field": "up_days"}, ">=", {"num": 3}]}})
    assert bcd.history_support(rule) == (True, None)


def test_stored_minutes_from_before_keep_their_rows():
    """A levels block stored before these rows existed: every older row reads where it did, the new ones NaN."""
    old_rows = len(bc._LEVEL_ROWS) - len(bc._HISTORY_LEVELS)
    old = np.arange(old_rows * 3, dtype=np.float32).reshape(old_rows, 3)
    import zlib
    got = bc._unpack(zlib.compress(old.tobytes()), len(bc._LEVEL_ROWS), 3)
    np.testing.assert_array_equal(got[:old_rows], old)
    assert np.isnan(got[old_rows:]).all()


@pytest.mark.parametrize("c", [np.full((2, 5), np.nan), np.ones((2, 1))])
def test_short_or_empty_histories_do_not_raise(c):
    st = bcl.live_state(c, np.ones_like(c))
    assert set(st) == {"back_more", "up_streak", "down_streak", "since_max52", "vol_avg50"}
