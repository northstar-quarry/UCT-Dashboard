"""oi_market's built lists outlive a restart (2026-11-30: three web restarts in one session each rescanned every
contract of both screen files in pure Python on the leader, holding the GIL member requests wait on)."""
import pytest

from api.services.options_analytics import oi_market as oim


@pytest.fixture
def oi_seed(tmp_path, monkeypatch):
    from api.services.options_analytics import oi_change as oic
    from api.services.research import options_screener as osc
    from tests.test_options_oi_change import Seed
    s = Seed(tmp_path)
    monkeypatch.setattr(osc, "_store_override", s.store)
    oic.reset()
    oim.reset()
    yield s
    oic.reset()
    oim.reset()


# ── oi_market: the built lists outlive a restart ─────────────────────────────────────────────────────────────────
def test_a_restart_serves_the_persisted_lists_without_rescanning(oi_seed, tmp_path, monkeypatch):
    from tests.test_options_oi_market import ready, two_days
    monkeypatch.setenv("OI_MARKET_PERSIST_DIR", str(tmp_path / "oim"))
    two_days(oi_seed)
    first = ready()
    assert oim.builds_started == 1 and list((tmp_path / "oim").glob("*.json"))
    oim.reset()                                   # a new process: nothing held in memory
    monkeypatch.setattr(oim, "build", lambda pair: pytest.fail("rescanned after a restart"))
    again = ready()
    assert oim.builds_started == 0
    assert again["rows"] == first["rows"] and again["session"] == first["session"]


def test_persistence_is_off_under_pytest_unless_a_directory_is_named(monkeypatch):
    monkeypatch.delenv("OI_MARKET_PERSIST_DIR", raising=False)
    assert oim._persist_dir() is None
    assert oim._persist_path(("2026-11-30", "2026-11-27")) is None


def test_only_the_newest_pairs_are_kept_and_a_wrong_pair_is_never_served(tmp_path, monkeypatch):
    monkeypatch.setenv("OI_MARKET_PERSIST_DIR", str(tmp_path))
    for s_, p_ in (("2026-11-25", "2026-11-24"), ("2026-11-26", "2026-11-25"), ("2026-11-27", "2026-11-26")):
        oim._save({"session": s_, "prior_session": p_, "stocks": {}})
    assert sorted(f.name for f in tmp_path.glob("*.json")) == ["2026-11-26_2026-11-25.json",
                                                                 "2026-11-27_2026-11-26.json"]
    assert oim._load(("2026-11-25", "2026-11-24")) is None
    (tmp_path / "2026-11-27_2026-11-26.json").write_text('{"session": "x", "prior_session": "y"}')
    assert oim._load(("2026-11-27", "2026-11-26")) is None        # a file that names another pair is not served
