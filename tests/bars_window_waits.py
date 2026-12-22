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


def answer_after_fill(ticker: str, tf: str, bars: int, to: str, timeout: float = 60.0):
    """A `to=` window's answer ONCE ITS FILL HAS RUN (2026-12-21, master deploy gate 50686368884).

    The old waits above are a timing bet: the fill runs on a background thread and the request waits at most 2 s for
    it. In a CI process where other threads hold the GIL (the bars rails run three groups side by side, and earlier
    tests leave daemon threads behind), the same fill measured 0.015 s alone and 1.1-1.5 s beside ONE busy thread, so
    the bet was sometimes lost and the rail read `filling` (test_a_short_window_whose_fill_reached_the_listing_is_complete,
    red once on master, green on re-run). A rail whose subject is the settled answer waits for the fill's own event, then
    asks again: the production contract (the client re-asks a `filling` answer), with no clock in it."""
    first = bars_fetch._get_bars_to_response(ticker, tf, bars, to)
    # the fill's key names the date it fetched TO (a short window's oldest stored session, not `to`): match the prefix
    prefix = f"replayto::{ticker.upper()}::{tf}::"
    with bars_fetch._inflight_lock:
        running = [ev for key, ev in bars_fetch._inflight.items() if key.startswith(prefix)]
    if not running:
        return first
    for ev in running:
        assert ev.wait(timeout), f"the {ticker} {tf} to={to} fill never finished"
    return bars_fetch._get_bars_to_response(ticker, tf, bars, to)
