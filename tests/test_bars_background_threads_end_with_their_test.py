"""A bars background thread a test starts ends with THAT test, and bars-api's boot warm-up is off in tests (2026-11-29).

⚰️ Master deploy gate run 46206670563 ("Bars rails"): tests/test_bars_integrity_repair_tool.py's fixture failed with
"database is locked" at `PRAGMA journal_mode=WAL` on its own FRESH store. A thread an earlier test had started was
still reading and writing through `bars_sqlite._conn()`, which opens whatever store `_DB_PATH` names at that moment.
The file just before, tests/test_bars_index_daily_warm.py, enters the bars-api lifespan, and the lifespan started
the real boot warm-up (`bars-api-boot-warm`: a serve of the top tickers, then up to 45 s of row reads over 300 hot
tickers).

conftest's rule joins every thread named in `BARS_REFRESH_THREADS` after a test's body, before its patches are
undone. That list named two of the ten writer-thread prefixes bars_fetch uses. The rail below DERIVES the prefixes
from bars_fetch's own source, so a new writer thread cannot be missed.
"""
from __future__ import annotations

import pathlib
import re
import threading

import tests.conftest as rule

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _bars_fetch_thread_prefixes() -> set[str]:
    src = (ROOT / "api" / "services" / "bars_fetch.py").read_text(encoding="utf-8")
    names = re.findall(r'name=f?"([a-z][a-z0-9-]*?-)\{', src)
    return set(names)


def test_the_rule_joins_every_thread_bars_fetch_starts():
    prefixes = _bars_fetch_thread_prefixes()
    assert len(prefixes) >= 10, prefixes                   # the census saw the module's threads
    missing = sorted(p for p in prefixes if not p.startswith(rule.BARS_REFRESH_THREADS))
    assert missing == [], f"bars_fetch thread(s) a test could leave writing into a LATER test's store: {missing}"


def test_the_rule_joins_the_bars_api_boot_warm_up():
    from api.services import bars_boot_warm
    import inspect
    assert 'name="bars-api-boot-warm"' in inspect.getsource(bars_boot_warm.start)
    assert "bars-api-boot-warm".startswith(rule.BARS_REFRESH_THREADS)


def test_the_boot_warm_up_is_off_in_tests_unless_a_test_turns_it_on():
    from api.services import bars_boot_warm
    assert bars_boot_warm.WARM_ENABLED is False, "a lifespan entered by a test would start the real warm-up"


def test_a_lifespan_entered_by_a_test_starts_no_warm_up_thread(monkeypatch):
    from api.services import bars_boot_warm
    bars_boot_warm._reset_for_tests(enabled=False)
    before = {t.ident for t in threading.enumerate()}
    bars_boot_warm.start(None)
    new = [t for t in threading.enumerate() if t.ident not in before and t.name == "bars-api-boot-warm"]
    for t in new:
        t.join(5)
    assert bars_boot_warm.STATE.get("done") is True and bars_boot_warm.STATE.get("pairs", 0) == 0, bars_boot_warm.STATE
    bars_boot_warm._reset_for_tests(enabled=False)


def test_a_writer_thread_still_running_is_listed_by_the_rule():
    gate = threading.Event()
    t = threading.Thread(target=gate.wait, args=(5,), daemon=True, name="bars-deepfetch-RAIL-5")
    t.start()
    try:
        assert "bars-deepfetch-RAIL-5" in [x.name for x in rule.live_bars_refreshes()]
    finally:
        gate.set()
        t.join(5)
    assert rule.end_bars_refreshes(5) == []
