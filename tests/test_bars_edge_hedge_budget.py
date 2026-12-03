"""bars-api answers inside the edge's hedge (2026-12-01).

Measured 2026-12-01 ~16:36Z: cold 15m reads on bars-api (CALM, CCOI, ...) answered `delta-deadline` at 2,804-2,814 ms:
~150 ms live derive, then the request-path delta wait's own 2.5 s ceiling (`_REQUEST_DEADLINE_SECONDS`), then the read.
The edge gives a `/api/bars/<sym>` read 2.5 s (`BARS_HISTORY_REV_HEDGE_MS`; the shared tail's `TAIL_TIER_TIMEOUT_MS`
aborts at the same 2.5 s and calls it a tier FAILURE). So the tier's stale-but-honest answer always arrived just after
web had won, and the breaker opened a FAILED window for 20 s in that isolate: members saw `web-breaker` on other names
and 2-5 s reads (HLIT 4.6 s, FELE 2.6 s). The request budget was sized for the edge's old 8 s abort only.
"""
import re
from pathlib import Path

from api.services import bars_fetch

ROOT = Path(__file__).resolve().parents[1]


def _js_ms(path: str, name: str) -> float:
    m = re.search(rf"export const {name} = (\d+);", (ROOT / path).read_text(encoding="utf-8"))
    assert m, f"{name} not found in {path}"
    return int(m.group(1)) / 1000.0


def test_the_hedge_this_side_assumes_is_the_edges_own():
    assert bars_fetch._EDGE_HEDGE_SECONDS == _js_ms("edge/bars-edge-router/worker.js", "BARS_HISTORY_REV_HEDGE_MS")
    assert bars_fetch._EDGE_HEDGE_SECONDS == _js_ms("edge/bars-edge-router/tail.js", "TAIL_TIER_TIMEOUT_MS")


def test_on_bars_api_every_wait_of_a_request_ends_before_the_edges_hedge(monkeypatch):
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    bars_fetch.start_request_budget()
    try:
        cap = bars_fetch._EDGE_HEDGE_SECONDS - bars_fetch._EDGE_HEDGE_MARGIN_SECONDS
        assert bars_fetch._budget_cap() <= cap
        # the delta wait's own 2.5 s ceiling is cut to what is left under the hedge
        assert bars_fetch._bounded_wait(bars_fetch._REQUEST_DEADLINE_SECONDS) <= cap
        assert bars_fetch._bounded_wait(bars_fetch._DEEP_DEADLINE_SECONDS) <= cap
    finally:
        bars_fetch.end_request_budget()


def test_the_margin_leaves_room_for_the_trip_back_through_the_edge():
    assert 0.3 <= bars_fetch._EDGE_HEDGE_MARGIN_SECONDS <= 1.0


def test_on_web_the_fallback_keeps_the_old_budget(monkeypatch):
    """web is what the edge falls back TO: its answer is not raced by a hedge, so its waits keep the 8 s bound."""
    monkeypatch.delenv("BARS_API_ENABLED", raising=False)
    assert bars_fetch._budget_cap() == min(bars_fetch._REQUEST_BUDGET_SECONDS,
                                           bars_fetch._EDGE_ABORT_SECONDS - bars_fetch._EDGE_MARGIN_SECONDS)
