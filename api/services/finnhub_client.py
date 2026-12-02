"""Shared Finnhub REST client — the SINGLE process-wide coordination point for
every Finnhub call in this codebase, REST *and* the realtime WebSocket
reconnect loop.

Extracted 2026-08-05 from `api/services/earnings_estimates.py`, where this
token bucket + reactive cooldown originally lived (Task 13, 2026-08-04) — but
at that time it only paced whatever happened to route through
`earnings_estimates._fh_get`.

── Why this had to move (production incident, 2026-08-04) ──────────────────
Live probe of `/api/earnings/intel/{sym}`:
    CAT  -> beat_history 4, consensus present     (fine)
    TSN  -> beat_history 4, consensus present     (fine)
    AMD  -> beat_history 0, consensus NULL        (all Finnhub legs empty)
    MCD  -> beat_history 0, consensus NULL        (all Finnhub legs empty)
All three Finnhub legs failing together for one symbol but not another is the
signature of an ACCOUNT-level rate limit/cooldown, not a per-endpoint or
per-symbol data gap. A data-coverage audit found two causes:

  1. ~15 files called `requests.get`/`httpx.get("https://finnhub.io/...")`
     directly, spending the SAME 60/min account budget with ZERO
     coordination with the token bucket below. A burst in one caller (a
     heavy earnings day's calendar enrichment fan-out — 80+ symbols x 3
     calls each, fired by a worker pool in a couple of seconds) could
     exhaust the whole account's minute before the earnings modal's own
     calls ever got a token, and the modal's caller had no visibility into
     why it came back empty.
  2. `realtime_stream.py`'s WebSocket reconnect loop shares the same
     account budget but had no concept of it at all — a reconnect storm
     (observed live: "reconnecting in 8s" ... "15s" ... "2s", NON-monotonic)
     could burn the account's request budget continuously and starve the
     REST calls the modal depends on. (The non-monotonic pattern itself was
     a second bug — the old loop reset its backoff to zero the instant a
     connection was accepted, even if Finnhub kicked it again immediately;
     see the fix in realtime_stream.py.)

This module fixes (1): it is the ONE place every Finnhub caller — REST or
WS — routes through, so a burst anywhere is visible, and rationed, from
everywhere else. (2) is fixed in realtime_stream.py by consulting the
priority-aware gate here (`fh_ws_reconnect_allowed`) before every reconnect
attempt, and by reporting a WS-side 429 back into the shared cooldown via
`fh_note_429` so REST backs off in step too.

── Priority: REST over WS ───────────────────────────────────────────────────
The earnings modal (and everything else on the request path) is user-facing;
the WS reconnect loop is a background convenience for live tick updates. When
budget is scarce, WS must yield FIRST. `fh_ws_reconnect_allowed()` requires
`_FH_WS_RESERVE_TOKENS` more headroom than a bare REST call
(`fh_get`/`fh_take_token` always use reserve=0) before it will spend a token —
so during a busy minute the bucket runs dry for WS reconnects well before it
runs dry for REST. WS's own self-throttling on that reserve does NOT count
against `fh_budget_denied_total()` (see `count_denial` on `_fh_take_token`) —
that counter is calendar.py's signal for "REST was actually rate-limited this
window" (see `test_calendar_enrichment_throttle.py`), and WS politely backing
off before REST ever felt pressure must not be misread as REST distress.

── Process-scope caveat ─────────────────────────────────────────────────────
Every piece of state below (`_fh_bucket_tokens`, `_fh_cooldown_until`, the
forbidden-endpoint cache) is per-PROCESS — plain module globals guarded by
`threading.Lock`s, no cross-process store. The web pod is deliberately
single-process (one uvicorn worker, one event loop, one shared anyio
threadpool — see CLAUDE.md "Performance & Scale — 2026-07-01
launch-hardening"), so a single in-process bucket for the whole pod covers
the WHOLE account's traffic today, which is why this design is sufficient
now. It would silently double-book the account's rate limit if the web pod
were ever scaled to multiple processes/instances — same caveat already
called out for `sync._locks` / `recent_orders._last_poll` etc. in the
broker-sync "SINGLE-PROCESS assumptions" section of CLAUDE.md. A durable
(DB- or Redis-backed) budget would be required at that point; out of scope
here.
⭐ 2026-12-01: that point came (web's jobs process, `WEB_WORKERS` > 1). While web
runs several processes the bucket and the cooldown are ONE table in /dev/shm that
every process in the container shares (`_SharedBudget`, below); the forbidden-
endpoint cache and the denial counter stay per process.
"""
from __future__ import annotations

import logging
import os
import threading
import time as _time

import requests

from api.services.cache import cache
from api.services.log_redaction import safe_exc as _safe_exc

_logger = logging.getLogger(__name__)

_FH_V1 = "https://finnhub.io/api/v1"
_DEFAULT_TIMEOUT = 6  # seconds — matches the original earnings_estimates._TIMEOUT

# ── Reactive cooldown (post-429 backstop) ────────────────────────────────────
# When a 429 lands (from REST OR the WS handshake), EVERY caller funneling
# through fh_get / fh_ws_reconnect_allowed backs off together for this long —
# without a shared cooldown each caller keeps hammering an already-exhausted
# minute bucket independently.
_FH_COOLDOWN_SECONDS = 20.0
_fh_cooldown_until = 0.0
_fh_cooldown_lock = threading.Lock()

# Endpoints the current Finnhub plan rejects outright (403) — e.g.
# /stock/price-target moved to premium. Re-probed daily via the cache TTL.
_FH_FORBIDDEN_TTL = 86_400

# ── Proactive rate limiting (token bucket) ───────────────────────────────────
# `_FH_RATE_LIMIT_PER_MIN` sits a hair under Finnhub's advertised 60/min —
# headroom for clock/measurement slop, not a magic number. `_fh_take_token()`
# NEVER blocks or sleeps: it returns True (proceed) or False (shed)
# immediately — this runs on the shared request threadpool, so sleeping here
# to "wait for a slot" would just move the 524-outage surface from "burst of
# 429s" to "burst of hung request threads."
#
# 2026-11-02: the ACCOUNT is NOT this pod's alone. The same FINNHUB_API_KEY is
# used by tx-recap (UCT News / #uct-earnings: the earnings calendar every 45 s,
# ~1.3 calls/min) and morning-wire. At 55/min this pod could spend the whole
# minute on a heavy earnings morning and the others got 429 on every retry
# (live 11/02 8:03-8:52 AM ET: 10 of ~66 tx-recap rounds failed). 45/min
# leaves ~15/min for them. `FINNHUB_RATE_PER_MIN` overrides (clamped 30-55).
def _rate_from_env() -> float:
    try:
        v = float(os.environ.get("FINNHUB_RATE_PER_MIN", "45"))
    except ValueError:
        v = 45.0
    return min(55.0, max(30.0, v))


_FH_RATE_LIMIT_PER_MIN = _rate_from_env()
_fh_bucket_tokens = _FH_RATE_LIMIT_PER_MIN
_fh_bucket_updated = _time.monotonic()
_fh_bucket_lock = threading.Lock()
# Process-lifetime count of REST calls shed by the bucket (never resets).
# Calendar enrichment snapshots this before/after a day's fan-out to tell
# "genuinely no data" apart from "throttled — try again soon". WS's own
# reserve-based self-yields are deliberately NOT counted here (see module
# docstring) so they can't manufacture a false "REST was throttled" signal.
_fh_bucket_denied_total = 0

# How much MORE headroom (beyond the 1.0 token a bare call needs) a WS
# reconnect attempt must see before it's allowed to spend a token. REST
# always checks with reserve=0 (the full bucket is available to it) — this
# is the mechanism that makes WS yield to REST under contention.
_FH_WS_RESERVE_TOKENS = 10.0


# ── ONE budget across web's processes (2026-12-01) ───────────────────────────────────────────────────────────────
# The bucket and the 429 cooldown above are per PROCESS. Since web runs more than one (the non-serving jobs process,
# `api/services/jobs_split.py`; `WEB_WORKERS` > 1, `web_roles`), each process would spend the whole account share on
# its own: moving the calendar enrichment re-warm (80+ symbols x 3 Finnhub calls) to the jobs process would DOUBLE
# web's Finnhub traffic. So while web runs several processes, the bucket and the cooldown live in ONE small table every
# process in the container maps (`/dev/shm`, gone with the container): the same refill rate, the same capacity, one
# spend. Any failure to use it (no /dev/shm, a lock or I/O error) falls back to this process's own bucket, i.e. to the
# behaviour before; a single process never uses it. `FINNHUB_SHARED_BUDGET=0` turns it off; `FINNHUB_BUDGET_PATH`
# names the table (tests, an operator's own tmpfs).
# The DENIAL counter stays per process on purpose: it is a caller's "was MY window shed" signal (calendar enrichment).
import struct as _struct

_SHARED_MAGIC = b"UCTFH001"
_SHARED = _struct.Struct("<8sddd")       # magic, tokens, refilled-at (wall clock), cooldown-until (wall clock)
_SHM_DIR = "/dev/shm"


def _several_processes() -> bool:
    if os.environ.get("WEB_JOBS_PROCESS", "") == "1":
        return True
    try:
        return int(str(os.environ.get("WEB_WORKERS", "1")).strip() or 1) > 1
    except ValueError:
        return False


def shared_budget_path() -> str | None:
    """Where the shared table lives, or None: this process keeps its own bucket."""
    if os.environ.get("FINNHUB_SHARED_BUDGET", "1").strip() == "0":
        return None
    explicit = os.environ.get("FINNHUB_BUDGET_PATH", "").strip()
    if explicit:
        return explicit
    if os.environ.get("PYTEST_CURRENT_TEST"):    # tests never share the container's real table
        return None
    if not _several_processes() or not os.path.isdir(_SHM_DIR):
        return None
    return _SHM_DIR + "/uct-web-finnhub-budget.tbl"


class _SharedBudget:
    """The bucket + cooldown in a 32-byte file, read-modify-written under a thread lock AND an exclusive file lock
    (flock; msvcrt on Windows). A process that dies holding it releases it with the process. A file whose header does
    not match (new, torn, foreign) starts FULL, exactly like a process's own bucket at boot."""

    def __init__(self, path: str, clock=_time.time):
        self.path = path
        self.clock = clock
        self._tlock = threading.Lock()
        self._fd = None

    def _open(self) -> int:
        if self._fd is None:
            os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
            self._fd = os.open(self.path, os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0), 0o600)
        return self._fd

    def _lock(self, fd: int) -> None:
        os.lseek(fd, 0, os.SEEK_SET)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX)

    def _unlock(self, fd: int) -> None:
        os.lseek(fd, 0, os.SEEK_SET)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_UN)

    def _update(self, fn):
        """fn(tokens, refilled_at, cooldown_until, now) -> (result, tokens, refilled_at, cooldown_until). None on any
        error (the caller falls back to its own bucket)."""
        try:
            with self._tlock:
                fd = self._open()
                self._lock(fd)
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    raw = os.read(fd, _SHARED.size)
                    now = self.clock()
                    if len(raw) == _SHARED.size and _SHARED.unpack(raw)[0] == _SHARED_MAGIC:
                        _m, tokens, at, cool = _SHARED.unpack(raw)
                    else:
                        tokens, at, cool = _FH_RATE_LIMIT_PER_MIN, now, 0.0
                    result, tokens, at, cool = fn(tokens, at, cool, now)
                    os.lseek(fd, 0, os.SEEK_SET)
                    os.write(fd, _SHARED.pack(_SHARED_MAGIC, tokens, at, cool))
                    return (result,)
                finally:
                    self._unlock(fd)
        except Exception as exc:  # noqa: BLE001 - a broken table must never stop a Finnhub call path
            _logger.warning("Finnhub shared budget unavailable (%s): this process's own bucket", _safe_exc(exc))
            return None

    def take(self, reserve: float = 0.0):
        """True / False like `_fh_take_token`, None when the table cannot be used."""
        def fn(tokens, at, cool, now):
            elapsed = max(0.0, now - at)                 # a wall clock that stepped back refills nothing
            tokens = min(_FH_RATE_LIMIT_PER_MIN, tokens + elapsed * (_FH_RATE_LIMIT_PER_MIN / 60.0))
            if tokens >= 1.0 + reserve:
                return True, tokens - 1.0, now, cool
            return False, tokens, now, cool
        out = self._update(fn)
        return None if out is None else out[0]

    def note_cooldown(self, seconds: float) -> bool:
        out = self._update(lambda t, a, c, now: (True, t, a, max(c, now + seconds)))
        return out is not None

    def in_cooldown(self):
        out = self._update(lambda t, a, c, now: (now < c, t, a, c))
        return None if out is None else out[0]


_shared_budget: "_SharedBudget | None" = None
_shared_budget_lock = threading.Lock()


def _shared():
    """This process's handle on the shared table, or None (a single process, or switched off)."""
    global _shared_budget
    path = shared_budget_path()
    if path is None:
        return None
    with _shared_budget_lock:
        if _shared_budget is None or _shared_budget.path != path:
            _shared_budget = _SharedBudget(path)
        return _shared_budget


def _fh_take_token(reserve: float = 0.0, count_denial: bool = True) -> bool:
    """Non-blocking token-bucket check. True = a call may proceed now and one
    token was consumed; False = the process-wide Finnhub budget for this
    rolling minute (minus `reserve` headroom) is spent — proceed with
    nothing (no network call, no wait).

    `count_denial=False` (used by the WS gate) skips incrementing
    `_fh_bucket_denied_total` — see module docstring "Priority: REST over
    WS" for why a WS self-yield must not look like REST distress.
    """
    global _fh_bucket_tokens, _fh_bucket_updated, _fh_bucket_denied_total
    sb = _shared()
    if sb is not None:
        ok = sb.take(reserve)
        if ok is not None:                       # None: the table failed, this process's own bucket answers
            if not ok and count_denial:
                with _fh_bucket_lock:
                    _fh_bucket_denied_total += 1
            return ok
    with _fh_bucket_lock:
        now = _time.monotonic()
        elapsed = max(0.0, now - _fh_bucket_updated)
        _fh_bucket_updated = now
        _fh_bucket_tokens = min(
            _FH_RATE_LIMIT_PER_MIN,
            _fh_bucket_tokens + elapsed * (_FH_RATE_LIMIT_PER_MIN / 60.0),
        )
        if _fh_bucket_tokens >= 1.0 + reserve:
            _fh_bucket_tokens -= 1.0
            return True
        if count_denial:
            _fh_bucket_denied_total += 1
        return False


def fh_take_token(reserve: float = 0.0) -> bool:
    """Public wrapper of `_fh_take_token` for callers that can't route
    through `fh_get` (e.g. an httpx-based service) but must still consult
    the shared budget before firing a request off their own HTTP client."""
    return _fh_take_token(reserve=reserve)


def fh_budget_denied_total() -> int:
    """Cumulative (process-lifetime) count of Finnhub REST calls shed by the
    proactive token bucket. Monotonically increasing — callers compare two
    snapshots to detect whether budget-shedding happened during a window,
    never read it as an absolute count of "current" anything."""
    return _fh_bucket_denied_total


def fh_in_cooldown() -> bool:
    """True if a prior 429 (from ANY source — REST or WS) has the shared
    reactive cooldown engaged right now. Non-blocking."""
    with _fh_cooldown_lock:
        if _time.monotonic() < _fh_cooldown_until:
            return True
    sb = _shared()                               # a 429 another web process received backs this one off too
    return bool(sb is not None and sb.in_cooldown())


def fh_note_429(source: str = "rest") -> None:
    """Engage the shared reactive cooldown. `fh_get` calls this itself on a
    REST 429. Callers whose own HTTP client received a 429 directly from
    Finnhub — e.g. the WebSocket handshake rejection in realtime_stream.py —
    must call this explicitly so REST and WS back off TOGETHER instead of
    each independently re-discovering the account is rate-limited."""
    global _fh_cooldown_until
    with _fh_cooldown_lock:
        _fh_cooldown_until = _time.monotonic() + _FH_COOLDOWN_SECONDS
    sb = _shared()
    if sb is not None:
        sb.note_cooldown(_FH_COOLDOWN_SECONDS)
    _logger.warning("Finnhub 429 (%s) — shared cooldown engaged for %ss", source, _FH_COOLDOWN_SECONDS)


def fh_ws_reconnect_allowed() -> bool:
    """Non-blocking gate consulted by realtime_stream.py before EVERY
    WebSocket (re)connect attempt. Returns False (don't even attempt the
    handshake — an attempt we already know will fail/compete is worse than
    no attempt) when:
      • a REST or WS 429 has the shared cooldown engaged, or
      • the token bucket doesn't have `_FH_WS_RESERVE_TOKENS` of headroom
        spare beyond a bare call.

    This is the mechanism that makes the background WS reconnect loop yield
    to the user-facing REST path: see "Priority: REST over WS" above.
    """
    if fh_in_cooldown():
        return False
    return _fh_take_token(reserve=_FH_WS_RESERVE_TOKENS, count_denial=False)


def _junk_symbol(sym) -> bool:
    """Symbols Finnhub can never resolve (index/synthetic notations like
    $IDX:SEMICONDUCTORS or ^VIX). Calling for them burns rate budget on
    guaranteed failures, every single time."""
    s = str(sym or "")
    return (not s) or any(c in s for c in ("$", "^", ":", "/"))


def is_configured() -> bool:
    """Whether Finnhub's credential is present, asked of the ADAPTER (TERM-022: no module
    outside it reads the key). The same test `fh_get` makes before every call, for a caller
    that must say "no key" once instead of discovering it per call (fmp_client has the twin)."""
    return bool(os.environ.get("FINNHUB_API_KEY"))


def fh_get(path: str, params: dict, timeout: int | None = None, base_url: str = _FH_V1) -> dict | list | None:
    """Fire a Finnhub GET request. Returns parsed JSON or None on failure.

    THE function every Finnhub REST caller in this codebase should route
    through (a caller stuck on `httpx` because of an existing async
    call-site can instead call `fh_take_token()`/`fh_in_cooldown()`/
    `fh_note_429()` directly — see industry_map.py / implied_store.py).

    Budget guards (all return None without a network call):
      • symbols Finnhub can't resolve ($/^/:-style) are skipped
      • a proactive token bucket sheds calls once ~55/min is spent
      • a shared 20s cooldown engages after any 429 — REST OR the WS
        handshake (see fh_note_429) — backstop for whatever slips past the
        bucket (clock slop, other processes, a WS-side rejection, etc.)
      • endpoints that 403'd (plan-forbidden) are skipped for 24h

    A denied call degrades exactly like any other Finnhub failure: returns
    None, never a fabricated value. Callers are responsible for their own
    honest-degradation handling downstream (see earnings_estimates.
    get_earnings_intel's partial-vs-total-failure caching for the pattern).
    """
    api_key = os.environ.get("FINNHUB_API_KEY", "")
    if not api_key:
        _logger.warning("FINNHUB_API_KEY not set — Finnhub call skipped (%s)", path)
        return None
    if "symbol" in params and _junk_symbol(params.get("symbol")):
        return None
    if cache.get(f"fh_forbidden_{path}"):
        return None
    if fh_in_cooldown():
        return None
    if not _fh_take_token():
        return None
    call_params = dict(params)
    call_params["token"] = api_key
    try:
        resp = requests.get(f"{base_url}{path}", params=call_params, timeout=timeout or _DEFAULT_TIMEOUT)
        if resp.status_code == 429:
            fh_note_429(f"rest:{path}")
            return None
        if resp.status_code == 403:
            cache.set(f"fh_forbidden_{path}", True, ttl=_FH_FORBIDDEN_TTL)
            _logger.warning("Finnhub 403 on %s — plan-forbidden, skipping for 24h", path)
            return None
        resp.raise_for_status()
        return resp.json()
    except Exception as exc:
        _logger.warning("Finnhub %s failed for %s: %s", path, params.get("symbol", "?"), _safe_exc(exc))
        return None
