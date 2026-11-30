"""Can the R2 merge (data_sync._merge_ohlcv_from) put RAW rows back over a HEALED intraday series? (2026-11-30)

The worker's deep store holds pre-split intraday rows RAW at the same keys bars-api's heal rescaled (SNDK 1m/5m: the
worker's rows are x8). A healed series (rows rescaled, adj_basis stamped) is merged with a worker snapshot holding the
raw twins, at higher volume (the merge's own 'more complete' rule), and must keep its healed rows:
  * rows older than the heal window (local MAX - DATA_SYNC_MERGE_HEAL_DAYS): never written by the merge;
  * rows inside the window, a split declared near it: the interior correction is off;
  * rows inside the window, no declared split, the two stores on different bases: the basis check turns it off.
Synthetic stores; invented prices.
"""
from __future__ import annotations

import random

import pytest

from api.services import bars_sqlite as bs
from api.services import data_sync
from api.services import intraday_split_heal as ish
from tests.test_intraday_split_heal_basis import _grid, _sessions, _truth, store  # noqa: F401


def _scaled(b, f, vmul=1.0):
    return {"t": b["t"], "o": b["o"] * f, "h": b["h"] * f, "l": b["l"] * f, "c": b["c"] * f,
            "v": int(round(b["v"] / f * vmul))}


def _snapshot(tmp_path, tk, tf, rows):
    """A worker-like snapshot bars.db holding `rows`, built through the store's own writer."""
    keep = bs._DB_PATH
    path = str(tmp_path / "snap" / "bars.db")
    import os
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bs._DB_PATH = path
    bs.bump_db_epoch()
    try:
        bs.init_db()
        bs.put_bars(tk, tf, rows)
    finally:
        bs._DB_PATH = keep
        bs.bump_db_epoch()
    return path


def _rows(tk, tf):
    return {r[0]: r for r in bs.get_bars(tk, tf, 10 ** 6)}


def _day(t):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return datetime.fromtimestamp(t, ZoneInfo("America/New_York")).date().isoformat()


@pytest.mark.parametrize("r", [8.0, 0.25])                 # a reverse split's RAW volume is the larger one
@pytest.mark.parametrize("split_cached", [True, False])
def test_a_healed_series_keeps_its_rows_against_raw_worker_twins(store, tmp_path, monkeypatch, split_cached, r):
    from tests.test_intraday_split_heal_basis import _put_daily
    days = _sessions(15)
    truth = _truth(random.Random(5), _grid("5", days))
    ex = days[13].isoformat()          # ONE session before the newest: pre-split rows sit inside the merge's window
    raw = [_scaled(b, r) if _day(b["t"]) < ex else b for b in truth]
    bs.put_bars("HLD", "5", raw)
    _put_daily("HLD", truth)
    boundary = min(b["t"] for b in truth if _day(b["t"]) >= ex)
    # healed through the heal's own writer (as the row planner's driver writes a recent split)
    res = bs.apply_split_basis("HLD", {"5": {"rev": bs.series_meta("HLD", "5")["rev"], "adj_events": [[ex, r]],
                                             "rescale": [(boundary, r)]}})
    assert res["rows"] > 0, res
    assert any(_day(t) >= _day(max(b["t"] for b in truth) - 5 * 86400) for t, *_ in
               [(b["t"],) for b in truth if _day(b["t"]) < ex])        # some healed rows are inside the window
    healed = _rows("HLD", "5")
    assert bs.series_meta("HLD", "5")["adj_basis"]
    # the worker: the SAME keys, raw before the split, and 3x the volume everywhere (the merge's correction rule)
    snap = _snapshot(tmp_path, "HLD", "5", [_scaled(b, r, vmul=3.0) if _day(b["t"]) < ex else dict(b, v=b["v"] * 3)
                                           for b in truth])
    monkeypatch.setattr(ish, "declared_splits_cached", lambda tk: [(ex, r)] if split_cached else [])
    assert data_sync._merge_ohlcv_from(snap, bs._DB_PATH) >= 0         # it MERGED (-1 = no local store)
    bs.bump_db_epoch()
    after = _rows("HLD", "5")
    re_rawed = [t for t, r in healed.items() if abs(after[t][4] / r[4] - 1) > 0.05]
    assert re_rawed == [], f"{len(re_rawed)} healed rows put back raw by the merge"
