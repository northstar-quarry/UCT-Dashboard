"""The `to=` window waits the bars rails were written against (2026-12-14). Imported by the modules that need it: an
autouse fixture imported into a test module applies to that module only.

bars_fetch answers a SHORT `to=` window from the store at once (`_TO_SHORT_WAIT_SECONDS`, 0; it waited 2 s) and an
EMPTY one after a brief wait (`_TO_MISSING_WAIT_SECONDS`, 0.9 s; it waited the 6 s deep ceiling). The rails written
before read a window's FINAL answer on the first ask, because their instant fake fetch landed inside the old wait; their
subject is what the answer says once the fill has run, not how long the request waits. So those modules keep the old
waits; tests/test_bars_answer_from_store.py pins the production ones (`_TO_SHORT_WAIT_PROD`). A pan's depth jobs
(`bars_fetch._deep_jobs`) are per process: cleared, so one test's job never answers another's.
"""
import pytest

from api.services import bars_fetch


@pytest.fixture(autouse=True)
def _bars_window_waits_as_the_rails_were_written(monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_SHORT_WAIT_SECONDS", 2.0)
    monkeypatch.setattr(bars_fetch, "_TO_MISSING_WAIT_SECONDS", 6.0)
    bars_fetch._deep_jobs.clear()
    yield
    bars_fetch._deep_jobs.clear()
