"""A browser or edge copy of the worker's raw-row history for a rebuilt ticker is replaced (2026-12-01).

The worker (web's /api/bars-history origin) served the STORED rows of rebuilt tickers, `immutable` for a year, until it
loaded the rebuilt history. A browser keeps a history it holds until `history_rev` rises, and the edge keeps an
immutable answer until its URL changes, so both move once: `bars_rebuild.WORKER_FIX_EPOCH` and the history URL's
revision. Every price here is synthetic.
"""
import gzip
import json
import re
from pathlib import Path

import pytest

from api.services import bars_rebuild as R
from api.services import history_prewarm as H

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def vol(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(R.ENV_SERVE, raising=False)
    saved = dict(R._state)
    R._cache.clear()
    yield tmp_path
    R._state.clear()
    R._state.update(saved)
    R._cache.clear()


def _publish(tmp_path, version, symbols, retired=(), revs=None):
    for s in symbols:
        rv = (revs or {}).get(s, version)
        p = tmp_path / "bars_rebuild" / f"v{rv}" / f"{s}.json.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(gzip.compress(json.dumps({"bars": [["2020-01-02", 1, 2, 0.5, 1.5, 10]]}).encode()))
    R._set_manifest({"version": version, "end": "2020-01-02", "symbols": list(symbols), "retired": list(retired),
                     "revs": revs or {}})


def test_a_served_rebuilt_series_carries_the_fix_epoch_once(vol):
    _publish(vol, 3, ["DHR"])
    for tf in ("D", "W", "M"):
        assert R.history_epoch("DHR", tf) == 3 * R.EPOCH_STEP + R.WORKER_FIX_EPOCH
    assert R.history_epoch("AAPL", "D") == 0
    assert R.history_epoch("DHR", "5") == 0


def test_the_fix_epoch_is_below_a_version_step_so_retiring_still_rises(vol):
    assert 0 < R.WORKER_FIX_EPOCH < R.EPOCH_STEP
    _publish(vol, 3, ["DHR"])
    served = R.history_epoch("DHR", "D")
    _publish(vol, 4, [], retired=["DHR"], revs={"DHR": 4})
    assert R.history_epoch("DHR", "D") > served


def test_the_history_url_revision_moved_past_the_raw_row_answers():
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    rev = re.search(r"export const HISTORY_URL_REV = '([^']+)'", js).group(1)
    assert int(rev) >= 4 and H.URL_REV == rev      # 4: ADP's rebuilt history served immutable after its retire
