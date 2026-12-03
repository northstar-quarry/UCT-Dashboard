"""The full-history marker survives a restart and is shared by every process (api/services/histfull_marker.py).

bars-api runs 14 processes and deploys many times a night; the marker lived only in each process' memory, so every
restart re-ran the full deep vendor fetch of every series on its first deep ask. Synthetic store, invented prices.
"""
import pytest

from api.services import bars_fetch
from api.services import bars_sqlite as bs
from api.services import histfull_marker as hfm
from api.services.cache import cache
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

T = "HFMK"


@pytest.fixture
def persisted(store, monkeypatch):
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "1")
    bs.put_bars(T, "D", [{"t": d, "o": 10, "h": 11, "l": 9, "c": 10, "v": 100} for d in (20200102, 20200103, 20200106)],
                date_tf=False)
    cache.delete_prefix(f"histfull_{T}_")
    yield
    cache.delete_prefix(f"histfull_{T}_")


def _restart():
    """A new process: its memory cache holds nothing."""
    cache.delete_prefix(f"histfull_{T}_")


def test_a_marker_survives_a_restart(persisted):
    bars_fetch._mark_history_complete(T, "D", 20000)
    _restart()
    assert bars_fetch._history_complete(T, "D", 20000)
    assert not bars_fetch._history_complete(T, "D", 30000)        # still depth-aware


def test_the_control_without_persistence_a_restart_forgets(store, monkeypatch):
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "0")
    cache.delete_prefix(f"histfull_{T}_")
    bars_fetch._mark_history_complete(T, "D", 20000)
    _restart()
    assert not bars_fetch._history_complete(T, "D", 20000)
    cache.delete_prefix(f"histfull_{T}_")


def test_a_marker_older_than_the_ttl_is_not_trusted(persisted):
    hfm.record(T, "D", 20000, now=1_000_000.0)
    assert hfm.held(T, "D", now=1_000_000.0 + hfm.TTL_S - 1) is not None
    assert hfm.held(T, "D", now=1_000_000.0 + hfm.TTL_S + 1) is None


def test_rows_lost_below_the_marked_first_row_void_it(persisted):
    hfm.record(T, "D", 20000)
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker=? AND tf='D' AND ts=20200102", (T,))
    bs._conn().commit()
    assert hfm.held(T, "D") is None


def test_a_shallower_mark_never_shrinks_a_valid_one(persisted):
    hfm.record(T, "D", 30000)
    hfm.record(T, "D", 3000)
    assert hfm.held(T, "D")[0] == 30000


def test_adopted_into_memory_for_its_time_left(persisted):
    bars_fetch._mark_history_complete(T, "D", 20000)
    _restart()
    assert bars_fetch._history_complete(T, "D", 20000)
    assert cache.get(f"histfull_{T}_D") == 20000
