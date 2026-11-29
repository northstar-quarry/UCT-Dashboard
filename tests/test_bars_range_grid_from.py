"""An N-minute aggregates range is anchored at its `from` (2026-11-29, the reseal canary): a ms `from` off the tf's grid
came back as off-grid buckets (15:39, 15:44, ...). bars_fetch._fetch_intraday_range floors a ms `from` to the bucket that
holds it, for every caller (the settle, the live backfill, the reseal backfill); a date `from` is left alone."""
from api.services import bars_fetch


def test_a_ms_from_is_floored_to_its_bucket():
    t = 1794861579436                                     # 15:39:39.436 ET
    assert bars_fetch._grid_from(str(t), 5) == str(t - t % 300_000)
    assert int(bars_fetch._grid_from(str(t), 5)) % 300_000 == 0
    assert int(bars_fetch._grid_from(str(t), 1)) % 60_000 == 0
    assert int(bars_fetch._grid_from(str(t), 15)) % 900_000 == 0
    assert bars_fetch._grid_from("1794861300000", 5) == "1794861300000"     # already on the grid: unchanged


def test_a_date_from_is_left_alone():
    assert bars_fetch._grid_from("2026-11-16", 5) == "2026-11-16"


def test_the_request_asks_from_the_bucket(monkeypatch):
    asked = []

    class C:
        _api_key = "k"

        def _get(self, url):
            asked.append(url)
            return {"results": []}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: C())
    monkeypatch.setattr(bars_fetch._roles, "leader_only", lambda what: None)
    bars_fetch._fetch_intraday_range("AAPL", "5", "1794861579436", "1795900000000")
    assert "/range/5/minute/1794861300000/1795900000000" in asked[0]
