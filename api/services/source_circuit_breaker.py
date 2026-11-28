"""Per-source pass-rate circuit breaker.

Tracks attempts in a rolling 1-hour window. When pass rate drops below 95%
(with at least 20 attempts recorded), the source is marked 'degraded' and
fetch_with_validation should skip it. Auto-recovers when a fresh window
shows 95%+ pass rate.
"""
import threading
import time
from collections import deque

_WINDOW_SEC = 3600  # 1 hour
_MIN_ATTEMPTS = 20
_PASS_RATE_THRESHOLD = 0.95

_lock = threading.RLock()
_attempts: dict[str, deque] = {}
_last_state: dict[str, str] = {}


def _reset():
    """Test helper -- clear all state."""
    with _lock:
        _attempts.clear()
        _last_state.clear()
        _last_probe.clear()


def _reset_source(source: str):
    with _lock:
        _attempts.pop(source, None)


def _prune(source: str, now: int):
    if source not in _attempts:
        return
    cutoff = now - _WINDOW_SEC
    dq = _attempts[source]
    while dq and dq[0][0] < cutoff:
        dq.popleft()


#: (2026-11-28) a DEGRADED source is asked again at most once per this many seconds (a half-open probe). Without it a
#: degraded source was never asked, so nothing new was recorded and it could only recover when its failures aged out
#: of the 1-hour window: up to an hour of every cold intraday fetch skipping the primary provider.
_PROBE_INTERVAL_SEC = 30
_last_probe: dict[str, int] = {}


def record_attempt(source: str, success: bool, now: int | None = None):
    if now is None:
        now = int(time.time())
    with _lock:
        if source not in _attempts:
            _attempts[source] = deque()
        if success and _last_state.get(source) == "degraded":
            # a probe answered: the source is back. Start a fresh window (the old failures would hold it degraded
            # for up to an hour while it answers).
            _attempts[source].clear()
            _last_state[source] = "ok"
            _last_probe.pop(source, None)
        _attempts[source].append((now, success))
        _prune(source, now)


def pass_rate(source: str, now: int | None = None) -> float:
    if now is None:
        now = int(time.time())
    with _lock:
        _prune(source, now)
        dq = _attempts.get(source)
        if not dq:
            return 1.0
        passes = sum(1 for _, ok in dq if ok)
        return passes / len(dq)


def state(source: str, now: int | None = None) -> str:
    if now is None:
        now = int(time.time())
    with _lock:
        _prune(source, now)
        dq = _attempts.get(source)
        if not dq or len(dq) < _MIN_ATTEMPTS:
            return "ok"
        rate = pass_rate(source, now)
        new_state = "degraded" if rate < _PASS_RATE_THRESHOLD else "ok"
        # Emit alert on first transition to degraded
        if new_state == "degraded" and _last_state.get(source) != "degraded":
            try:
                from api.services import chart_health_alerts
                chart_health_alerts.emit(
                    f"source_degraded:{source}",
                    "warning",
                    f"Source '{source}' pass rate dropped below 95%",
                    metadata={"source": source, "pass_rate": round(rate, 3)},
                )
            except Exception:
                pass
        _last_state[source] = new_state
        return new_state


def is_ok(source: str, now: int | None = None) -> bool:
    """PURE status: is the source healthy? No side effect, so any number of status checks (the no-blank guard, an
    admin read) can never spend the half-open probe. Only a FETCH asks `try_probe`."""
    return state(source, now) == "ok"


def try_probe(source: str, now: int | None = None) -> bool:
    """For a FETCH only: ask the source? Yes when ok; when degraded, yes for ONE probe per `_PROBE_INTERVAL_SEC`,
    claimed by this call (the caller's `record_attempt` then heals or keeps the state)."""
    if now is None:
        now = int(time.time())
    if state(source, now) == "ok":
        return True
    with _lock:
        if now - _last_probe.get(source, -10**9) >= _PROBE_INTERVAL_SEC:
            _last_probe[source] = now
            return True
    return False


def all_states(now: int | None = None) -> dict[str, dict]:
    """Return per-source telemetry -- used by admin endpoint."""
    if now is None:
        now = int(time.time())
    with _lock:
        result = {}
        for source in list(_attempts.keys()):
            _prune(source, now)
            dq = _attempts.get(source)
            n = len(dq) if dq else 0
            rate = pass_rate(source, now)
            result[source] = {
                "attempts": n,
                "pass_rate": round(rate, 3),
                "state": state(source, now),
            }
        return result
