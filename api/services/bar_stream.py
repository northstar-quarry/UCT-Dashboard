"""Real-time bar streaming via Massive WebSocket.

Connects to wss://socket.massive.com/stocks (Polygon-protocol-compatible),
authenticates with MASSIVE_API_KEY, subscribes to AM.<sym>, A.<sym>, and T.<sym>
channels for the lazy-managed active set, and forwards parsed events to a callback
(usually BarBroadcaster.push_aggregate).

Phase 4.5: subscribes to both AM.* (authoritative 1-min closes) and A.* (per-second
aggregates) so the chart's developing candle updates sub-second instead of once per
minute. The callback receives a third `kind` arg ("AM" or "A") so the broadcaster
can treat them differently.

Phase 4.6: also subscribes to T.* (per-trade ticks) for true tick-by-tick updates.
T events carry {sym, trade: {t, p, s}, kind: "T"} — NOT a bar dict, because trades
are not OHLCV aggregates. The broadcaster's push_aggregate branches on kind="T".

Lifecycle:
- start_stream(on_bar) launches a daemon thread running an asyncio event loop
- subscribe_symbols(syms, owner, channels) / unsubscribe_symbols(syms, owner) are
  thread-safe entry points, refcounted per (symbol, channel) across owners
  (channels honoured only with STREAM_SCOPED_CHANNELS=1; off = every channel)
- reconnect uses exponential backoff capped at 60s; on reconnect the full active
  set is resubscribed from scratch (Massive protocol does not persist subs)
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import asyncio
import json
import logging
import os
import threading
import time
from bisect import bisect_left, bisect_right
from collections import deque
from typing import Callable, Iterable, Optional

from api.services import ingest_core

_logger = logging.getLogger(__name__)

_WS_URL = os.environ.get("MASSIVE_WS_URL", "wss://socket.massive.com/stocks")
_API_KEY = os.environ.get("MASSIVE_API_KEY", "")

# State (module globals — single connection per process by design)
_active: set[str] = set()              # symbols subscribed on at least one channel
# Per-channel protocol state: sym -> the channels ("AM"/"A"/"T") currently wanted
# upstream, i.e. the UNION of every owner's channels for that symbol.
_active_channels: dict[str, set[str]] = {}
# Queued for next send (when ws live): sym -> channels to subscribe / unsubscribe.
_pending_subscribe: dict[str, set[str]] = {}
_pending_unsubscribe: dict[str, set[str]] = {}
# Owner refcount, PER CHANNEL: sym -> {owner: channels}. A symbol is subscribed on a
# channel while ANY owner needs that channel, and a channel is unsubscribed only
# when its last owner releases it. Lets independent consumers (the chart bars feed,
# owner "bars"; the NH/NL print-exact tap, owner "nhnl"; the volume push, owner
# "volume") share the one connection without one's release narrowing another's feed.
_sub_owners: dict[str, dict[str, frozenset[str]]] = {}
_state_lock = threading.Lock()
#: STREAM_FEED_SOURCE=remote: this pod has no socket; owner holds are only RECORDED
#: (feed_client sends them to stream-ingest), so nothing is queued for a drain that
#: never runs. Set once at startup by feed_client.start_remote.
_record_only = False

# ── Owner-scoped channels (STREAM_SCOPED_CHANNELS) ───────────────────────────
# Wire order of the channels for one symbol. Fixed so the messages stay
# byte-identical to the pre-scoping builder (AM.X,A.X,T.X per symbol, sorted).
_CHANNEL_ORDER = ("AM", "A", "T")
#: Every channel: what each owner got before owner scoping existed.
CHANNELS_FULL: frozenset[str] = frozenset(_CHANNEL_ORDER)
#: Aggregates only (AM + per-second A), no per-trade T. AM is dropped on the wire
#: whenever the universe AM.* wildcard is on, exactly as before.
CHANNELS_AGGREGATE: frozenset[str] = frozenset({"AM", "A"})


def _scoped_channels_enabled() -> bool:
    """STREAM_SCOPED_CHANNELS=1: each owner gets only the channels it declares.
    Unset/0 (default): every owner gets CHANNELS_FULL, i.e. exactly today's messages."""
    return os.environ.get("STREAM_SCOPED_CHANNELS", "0") == "1"

# Extra per-trade listeners (beyond the primary on_bar). Only T. events fan out to
# these; the list is empty (zero cost) unless a consumer registers one. Used by the
# NH/NL scanner to count every print without a second WebSocket connection.
_trade_listeners: list = []             # list[Callable[[str, dict], None]]

_ws_loop: Optional[asyncio.AbstractEventLoop] = None
_ws_connection = None
_running = False

# ── Feed-load instrumentation (measurement-only, zero effect on the feed) ──────
# Per-channel message + byte counters so we can measure the REAL cost of the live
# feed (and project what adding an A.* aggregate consumer for the volume scanner
# would add) without a second connection or any subscription change. Incremented
# on the WS thread; read via get_status(). Plain ints (GIL-atomic enough for a
# monitor); reset_feed_counters() starts a clean measurement window.
_feed_counts = {"A": 0, "AM": 0, "T": 0}
_feed_bytes = 0
_feed_frames = 0
_feed_since = time.time()

# ── Liveness + stall diagnosis (2026-10-14) ──────────────────────────────────
# The library keepalive (ping every 30 s, close if no pong within 30 s) dropped the
# socket at 15:37:57 and 16:00:27 ET with the universe feed on. A pong travels in the
# same TCP stream as the data, so whenever this loop falls behind the inbound frames
# (or is starved of the GIL) the pong waits behind them and the library declares a
# live connection dead. Every drop costs a reconnect and a bucket the stream did not
# see whole. So the decision moved here: the socket is dead only when NEITHER a data
# frame NOR a pong has arrived for LIVENESS_S of time this loop was actually running.
# A stall of the loop itself is measured (max, count, and the WS thread's stack while
# it is stalled) instead of being mistaken for a dead peer.
LIVENESS_S = float(os.environ.get("BAR_STREAM_LIVENESS_S", "90"))
_PING_EVERY_S = 10.0
#: The WS loop is "stalled" when its 0.5 s beat is this late.
_STALL_S = float(os.environ.get("BAR_STREAM_STALL_S", "3"))
#: A beat this late is told, the worst of each minute, with where its time went (`_where_it_went`). 2026-12-31 20:00:05Z: every
#: price up to 6 s late, and nothing said whether this thread worked, waited for a processor or for the interpreter's lock.
_LATE_S = 0.3
_loop_beat_mono: Optional[float] = None
_ws_thread_ident: Optional[int] = None
_stall = {"count": 0, "max_s": 0.0, "last_s": 0.0, "last_at": None, "dumps": 0}
_liveness = {"pongs": 0, "dead_closes": 0, "last_pong_rtt_ms": None}
#: Minute-bar delivery lag (receipt time minus the minute's end), current minute window.
_am_lag = {"window_start": 0.0, "max_ms": 0, "prev_window_max_ms": 0, "worst_ms": 0}

# ── Ingest telemetry (2026-11-13, measurement-only) ─────────────────────────────
# Answers ONE question in production: is live-price lag a LOCAL consumer backlog
# (this loop starved of the GIL, frames piling up in kernel/upstream buffers once
# websockets' max_queue pauses reads) or an UPSTREAM delay? Per wall-clock minute:
#   trade_lag_ms  now - T.t, taken when the event is processed
#   recv_lag_ms   frame-dequeue time - T.t (the moment `async for` handed us the frame)
#   idle_s/busy_s time awaiting the next frame vs processing frames; busy_ratio -> 1
#                 means the consumer never waits, i.e. it is the bottleneck
#   busy_cpu_s    time.thread_time() over the busy slices; busy_cpu_over_wall far
#                 below 1 means the thread was runnable but waiting for the GIL
#   recv_queue    library receive-queue depth at dequeue (max) + frames dequeued
#                 while the library had paused socket reads
#   events        per-minute arrival counts per ev type (feed.msgs_per_sec is since boot)
# Hot-path cost: plain int/float updates + one bisect per T event; no locks, no logs.
# Lag percentiles come from fixed buckets: p50/p90 are the bucket's upper edge (ms),
# capped at the observed max, so they are "<=" bounds, never sorted samples.
# Clock skew: a T.t ahead of this pod's clock gives a NEGATIVE lag; it lands in
# bucket 0 and max/p50/p90 can then read negative (a skew signal, not an error).
_LAG_EDGES_MS = (100, 250, 500, 1000, 2000, 3000, 5000, 7500, 10000, 15000, 20000,
                 30000, 45000, 60000, 90000, 120000, 180000, 300000)


def _new_hist() -> dict:
    return {"n": 0, "max": None, "b": [0] * (len(_LAG_EDGES_MS) + 1)}


def _new_ingest_window(minute) -> dict:
    return {"minute": minute, "frames": 0, "events": {"A": 0, "AM": 0, "T": 0},
            "trade": _new_hist(), "recv": _new_hist(),
            "idle_s": 0.0, "busy_s": 0.0, "busy_cpu_s": 0.0, "await_cpu_s": 0.0,
            "q_max": None, "paused_frames": 0, "behind_s": 0.0, "bytes_max": 0, "light": 0}


_ing_cur = _new_ingest_window(None)
_ing_prev: Optional[dict] = None
_ing_recv_ms = 0.0          # wall ms at which the frame being processed was dequeued
_ing_queue_source = "unavailable"

OnBarCallback = Callable[[str, dict, str], None]  # (symbol, payload_dict, kind) -> None
# kind is "AM" (authoritative 1-min close), "A" (per-second aggregate), or "T" (per-trade tick)
# For AM/A: payload is a bar dict {t, o, h, l, c, v}
# For T: payload is a trade dict {t, p, s}

# The AM/A/T event parser lives in ingest_core (shared with the stream-ingest
# service); re-exported here so existing imports keep working.
from api.services.ingest_core import (  # noqa: E402
    _AGGREGATE_EVENT_TYPES, _TRADE_EVENT_TYPE, parse_aggregate_event)


def parse_am_event(raw: dict) -> Optional[dict]:
    """Backward-compat wrapper around parse_aggregate_event for AM events only.

    Returns {sym, bar} (without the `kind` key) to preserve the original signature
    used by existing tests. New code should call parse_aggregate_event directly.
    """
    result = parse_aggregate_event(raw)
    if result is None or result["kind"] != "AM":
        return None
    return {"sym": result["sym"], "bar": result["bar"]}


class BarStreamClient:
    """Container for state — used in tests; in production we use module globals."""

    def __init__(self, ws_url: str = _WS_URL, api_key: str = _API_KEY):
        self.ws_url = ws_url
        self.api_key = api_key
        self.active: set[str] = set()
        self.pending_subscribe: set[str] = set()
        self.pending_unsubscribe: set[str] = set()

    def queue_subscribe(self, syms: Iterable[str]) -> None:
        new = {s.upper() for s in syms} - self.active
        self.active |= new
        self.pending_subscribe |= new
        self.pending_unsubscribe -= new  # cancel pending unsub if re-added

    def queue_unsubscribe(self, syms: Iterable[str]) -> None:
        gone = {s.upper() for s in syms} & self.active
        self.active -= gone
        self.pending_unsubscribe |= gone
        self.pending_subscribe -= gone


def _wire_parts(entries, universe: bool) -> list[str]:
    """`CH.SYM` params for `entries`, in wire order: symbols sorted, then AM, A, T.

    `entries` is either an iterable of symbols (every channel, the pre-scoping
    shape) or a mapping sym -> channels (owner-scoped). Under the universe feed
    AM.<sym> is never sent: the AM.* wildcard already carries every symbol, and an
    AM.<sym> unsubscribe must never be sent out from under it."""
    # Local import: keeps this PR off the module import block (PR #1183 edits it).
    from collections.abc import Mapping
    if isinstance(entries, Mapping):
        pairs = [(s, entries[s]) for s in sorted(entries)]
    else:
        pairs = [(s, CHANNELS_FULL) for s in sorted(entries)]
    parts = []
    for s, chans in pairs:
        for ch in _CHANNEL_ORDER:
            if ch not in chans or (ch == "AM" and universe):
                continue
            parts.append(f"{ch}.{s}")
    return parts


def _channel_message(action: str, entries, universe: Optional[bool] = None) -> Optional[str]:
    """The subscribe/unsubscribe frame for `entries`, or None when nothing is left
    to send (e.g. only AM.<sym> changed while the universe wildcard is on)."""
    if universe is None:
        universe = _universe_stream_enabled()
    parts = _wire_parts(entries, universe)
    if not parts:
        return None
    return json.dumps({"action": action, "params": ",".join(parts)})


def _build_subscribe_message(syms, universe: Optional[bool] = None) -> str:
    """Polygon-compatible subscribe message.

    `syms` as a plain iterable subscribes AM.*, A.*, and T.* for each symbol (the
    pre-scoping shape). As a mapping sym -> channels it subscribes only those.

    Phase 4.5: includes A.<sym> alongside AM.<sym> so we receive per-second aggregates
    for sub-second chart flicker in addition to the authoritative 1-min closes.
    Phase 4.6: adds T.<sym> for per-trade tick events enabling true tick-by-tick updates.
    Example: AM.AAPL,A.AAPL,T.AAPL,AM.MSFT,A.MSFT,T.MSFT
    """
    if universe is None:
        universe = _universe_stream_enabled()
    params = ",".join(_wire_parts(syms, universe))
    return json.dumps({"action": "subscribe", "params": params})


def _build_unsubscribe_message(syms, universe: Optional[bool] = None) -> str:
    """Unsubscribe counterpart of _build_subscribe_message (same two input shapes)."""
    if universe is None:
        universe = _universe_stream_enabled()
    params = ",".join(_wire_parts(syms, universe))
    return json.dumps({"action": "unsubscribe", "params": params})


def _universe_stream_enabled() -> bool:
    """Universe live bars (`bars_live_ingest`): subscribe AM.* for every ticker."""
    try:
        from api.services import bars_live_ingest
        return bars_live_ingest.enabled()
    except Exception:
        return False


def _build_auth_message(api_key: str) -> str:
    return json.dumps({"action": "auth", "params": api_key})


class _DefaultReconnectPolicy:
    """The web pod's waits, exactly as they always were: 60 s after a failed auth,
    the reader's own exponential backoff (1, 2, 4 ... 60 s) after a disconnect, and
    NO wait after a clean close (the socket's `async for` simply ends). The
    stream-ingest service passes `massive_reconnect.MaxConnLadder` instead."""

    #: No status hook: the frame loop is built exactly as before.
    note_status = None

    def connected(self) -> None:
        pass

    def auth_failed_delay(self, status) -> float:
        return 60.0

    def disconnect_delay(self, err, backoff) -> float:
        return backoff

    def normal_close_delay(self) -> float:
        return 0


# ── HOT STANDBY (2026-11-19) ─────────────────────────────────────────────────────────────────────────
# INGEST_HOT_STANDBY=1 (stream-ingest only: its runtime passes a second reconnect policy) runs TWO
# Massive sockets with the same subscriptions. Massive confirmed (support, 2026-11-19) that both of our
# stocks connections may carry the same channels at once (the plan allows two). While one is down
# (reconnecting, kicked, a dead socket closed by the liveness watch) the other keeps delivering, so a
# vendor drop is no longer a gap. Each AM/A/T event arrives twice and is applied once
# (ingest_core.EventDedup). Only a connect while NO socket was live is a gap: then, and only then, the
# serving tier starts a new epoch (bars_live_ingest.mark_connected) and the runtime re-seeds its chart
# symbols (policy.connected(notify=...)); the standby (re)connecting under a live primary changes
# nothing downstream. One drain task sends every queued (un)subscribe to EVERY live socket; a socket
# that misses one (closing, or mid-handshake) resubscribes the whole active set when it reconnects, so
# a (re)connect no longer clears the queue the other socket still has to send.
#
# Off (default, and always on the web pod): exactly one connection, exactly as before.
STANDBY_START_DELAY_S = 3.0
_live_sockets: set = set()
_hot: dict = {"enabled": False, "dedup": None, "connects": [0, 0], "gaps": 0}


# ── READ FIRST, WORK AFTER (2026-12-31) ────────────────────────────────────────────────
# At 09:30:05 ET that day Massive closed BOTH sockets at once: "slow_consumer". It keeps what a connection has not taken yet and
# gives the connection up when that grows too large, and this loop took frames only as fast as it worked them off: the library
# stops reading at 16 waiting frames, and `async for` over frames that are already there never gives the loop a turn. Two seconds
# without a price for everybody, and a hole in the minute files that the repair needed more than 20 minutes for.
#
# With the hot standby every frame now goes into memory as it arrives, into ONE line for both sockets (`FrameLine`), and the line
# is worked off from its front in turns of TURN_S. Between two turns the loop empties both sockets again and sends its 50 ms
# batches. When more comes in than one loop can work off, prices run late for as long as that lasts (`behind_ms` in the status,
# a log line a minute), and nothing is lost.
#   * ONE line, in the order of arrival. The filter for the second copy (EventDedup) remembers an event for 5 to 10 s: with a line
#     for each socket, one of them seconds longer than the other, a trade would be counted twice. Its clock is the ARRIVAL of the
#     frame in hand (`FrameLine.at`), so waiting never makes it forget. And what an AM bar says ("this minute's trades came
#     before me") stays true.
#   * A socket counts as down only when the last frame it delivered has been worked off (`passed`). A connect while no socket is
#     live starts a new epoch: a frame from before the break must never be taken for the first one after it. And a
#     max_connections status is known before the policy is asked how long to wait. ⛔ So a socket that has ended may still count
#     as live when the other one comes back. Nobody listened in between: that connect waits until nothing of it is left, and
#     then it is down (`_behind_a_break`).
#   * ⛔ WHO CONCLUDES FROM SILENCE ASKS THE LINE, NOT THE CLOCK (review by a76c). "No bar came, so there was no trade" is wrong
#     while the bar waits here. `worked_off_to_ms()` is the moment up to which everything that arrived has been worked off: the
#     minute frames (minute_frame_publisher `_run`) and the no-trade statement (ingest_runtime.watermark_ext) go by it, and
#     bars_live_ingest names no watermark while frames wait longer than WATERMARK_BEHIND_S (bars-api judges by its own clock).
#   * LINE_MAX_BYTES and LINE_MAX_S are the end of it: with that much waiting nothing more is taken in, and the vendor decides as
#     before.
# INGEST_READ_FIRST=0 (and a restart of stream-ingest): all of this off, each socket's frames one after the other as before.
READ_FIRST = os.environ.get("INGEST_READ_FIRST", "1").strip() != "0"
#: the longest stretch of work before the loop gets a turn
TURN_S = 0.005
#: TRADES IN RUNS (ingest_core.apply_frames): of the frames that wait, up to this much text is worked off together, the trades of one
#: ticker in one go. INGEST_TRADE_RUNS=0 (and a restart of stream-ingest): frame by frame, trade by trade, as before.
TRADE_RUNS = os.environ.get("INGEST_TRADE_RUNS", "1").strip() != "0"
#: (2 MB are about 8,000 new trades and their copies. The more in one go, the more of them are one ticker's, and the less each costs:
#: the closes of 2026-12-18 and 12-30 replayed side by side, the last five seconds: 9 in 10 prices at most 1.4 and 0.4 s old with it,
#: 3.0 and 0.7 s with 1 MB, 4.3 and 1.1 s with half of that. The loop stands still for a run: 0.33 s at most there, 0.15 to 0.18 s in
#: the cloud with 60,000 trades a second. While so much waits nobody is told anything more often than every 0.25 s anyway.)
RUN_BYTES = 2_000_000
#: ⛔ A run takes as long as many turns of TURN_S, so READ FIRST needs more than one look between two of them (review by a76c: what
#: waited, waited at the vendor again, and the vendor gave up both connections). A look that brought this much (it takes 256 KB at
#: most) left more behind: both sockets are emptied before the next run, for READ_ON_S at most since the last one.
LOOK_FULL = 128_000
READ_ON_S = 0.1
#: text waiting in the line at most (at Wednesday's close, the busiest half minute measured, 11 MB a second came in)
LINE_MAX_BYTES = 512_000_000
#: ...and how long the oldest may wait: a minute's file comes 5 s after its minute, and the pages ask for one that is late for
#: about 40 s (app consumer.js LATE_TRIES)
LINE_MAX_S = 30.0
#: frames the library itself may hold before it stops reading: more than one look at a socket (256 KB) can bring
LIBRARY_QUEUE = 65_536
#: a minute in which a frame waited longer than this gets a line in the log
BEHIND_LOG_S = 0.25
#: frames waiting longer than this: bars_live_ingest names no watermark (bars-api takes a minute that closed 30 s ago without a
#: bar for one without a trade, and a minute's bars take up to 10 s to come)
WATERMARK_BEHIND_S = 5.0


class FrameLine:
    """Both sockets' frames in the order they arrived, worked off in turns (READ FIRST, above). Everything here runs on
    bar_stream's one loop, and nothing but `room` and `passed` waits."""

    def __init__(self, loop, turn_s: float = TURN_S, max_bytes: int = LINE_MAX_BYTES, max_s: float = LINE_MAX_S,
                 mono: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time):
        self._loop, self._turn_s, self._max, self._max_s, self._mono, self._wall = loop, turn_s, max_bytes, max_s, mono, wall
        self._q: deque = deque()     # (arrived, frame, its socket's FrameContext), or (arrived, None, a future: `passed`)
        self._planned = False        # the loop's next turn is ours: what arrives meanwhile takes its place in the line
        self._waiting_for_room: list = []
        self._last_end: Optional[float] = None
        self._last_cpu = 0.0
        #: TRADES IN RUNS (set by who has an `on_trades`)
        self.runs = False
        #: ...a look left something in its socket; the sockets are looked at once more in any case
        self._more = self._again = False
        self._taken = self._looked = 0           # bytes taken in, ever; at the end of the last look
        self.bytes = 0
        #: when the frame in hand arrived (the filter's clock)
        self.at = mono()

    def __len__(self) -> int:
        return len(self._q)

    @property
    def full(self) -> bool:
        q = self._q
        return self.bytes >= self._max or (bool(q) and q[-1][0] - q[0][0] >= self._max_s)

    def behind_s(self) -> float:
        """How long the oldest waiting frame has waited (0: nothing waits)."""
        q = self._q
        return max(0.0, self._mono() - q[0][0]) if q else 0.0

    def put(self, raw, ctx) -> None:
        self._q.append((self._mono(), raw, ctx))
        self.bytes += len(raw)
        self._taken += len(raw)

    def put_all(self, frames: list, ctx) -> int:
        """One look's frames of one socket. Returns their size."""
        now, size = self._mono(), sum(map(len, frames))
        self._q.extend([(now, raw, ctx) for raw in frames])
        self.bytes += size
        self._taken += size
        return size

    def plan(self) -> None:
        """Work the line off from the loop's next turn on."""
        if not self._planned:
            self._planned = True
            self._loop.call_soon(self._turn)

    def work(self) -> None:
        """One look at a socket is in the line. Work it off now, unless frames wait for a turn already (then these wait behind them)."""
        if self._taken - self._looked >= LOOK_FULL:
            self._more = True
        self._looked = self._taken
        if not self._planned:
            self._turn()

    def _read_on(self) -> bool:
        """(runs) Do the sockets come first? Yes, until a whole pass of the loop has brought no full look (the pass under way may be
        past the other socket already)."""
        due = self._more or self._again
        self._more, self._again = False, self._more
        return due and not self.full and self._last_end is not None and self._mono() - self._last_end < READ_ON_S

    def _turn(self) -> None:
        """From the front, TURN_S at most; what is left gets the loop's next turn, after the sockets."""
        global _ing_cur, _ing_prev, _ing_recv_ms
        self._planned = False
        q, mono = self._q, self._mono
        if not q:
            return
        if self.runs and self._read_on():
            self.plan()
            return
        start, wall, cpu = mono(), self._wall(), time.thread_time()
        end, to_wall = start + self._turn_s, wall - start
        w = _ing_cur
        minute = int(wall // 60)
        if minute != w["minute"]:
            _say_behind(w)
            _ing_prev, w = w, _new_ingest_window(minute)
            _ing_cur = w
        if self._last_end is not None:
            w["idle_s"] += start - self._last_end
            w["await_cpu_s"] += cpu - self._last_cpu
        behind = start - q[0][0]
        if behind > w["behind_s"]:
            w["behind_s"] = behind
        if w["q_max"] is None or len(q) > w["q_max"]:
            w["q_max"] = len(q)
        if self.bytes > w["bytes_max"]:
            w["bytes_max"] = self.bytes
        n = 0

        def arrived_at(when: float) -> float:                # (runs) the filter's clock, and the lag's
            global _ing_recv_ms
            self.at = when
            _ing_recv_ms = (when + to_wall) * 1000.0
            return _ing_recv_ms
        try:
            while q:
                if self.runs and q[0][1] is not None:
                    run, size = [], 0
                    while q and size < RUN_BYTES and q[0][1] is not None:
                        run.append(q.popleft())
                        size += len(run[-1][1])
                    self.bytes -= size
                    n += len(run)
                    try:
                        ingest_core.apply_frames(run, arrived_at)
                    except Exception:  # noqa: BLE001 - it cannot; if it did, one at a time is the way that is known to work
                        self.runs = False
                        _logger.exception("[bar_stream] a run of trades failed: one at a time from here on (INGEST_TRADE_RUNS)")
                    if mono() >= end:
                        break
                    continue
                arrived, raw, ctx = q.popleft()
                if raw is None:
                    if not ctx.done():
                        ctx.set_result(None)
                    continue
                self.bytes -= len(raw)
                self.at = arrived
                _ing_recv_ms = (arrived + to_wall) * 1000.0
                n += 1
                try:
                    ingest_core.apply_frame(raw, ctx)
                except Exception as e:  # noqa: BLE001 - apply_frame never raises; if it did, the line must not stop for it
                    _logger.warning("[bar_stream] a frame could not be worked off: %s: %s", type(e).__name__, e)
                if mono() >= end:
                    break
        finally:
            if self._waiting_for_room and self.bytes <= self._max // 2 and self.behind_s() <= self._max_s / 2:
                waiting, self._waiting_for_room = self._waiting_for_room, []
                for go_on in waiting:                        # (their sockets come before our next turn)
                    go_on()
            if q:
                self._again = True                           # (runs: the sockets were last looked at before this one)
                self.plan()
            self._last_end, self._last_cpu = mono(), time.thread_time()
            w["frames"] += n
            w["busy_s"] += self._last_end - start
            w["busy_cpu_s"] += self._last_cpu - cpu

    def when_room(self, go_on: Callable[[], None]) -> None:
        """`go_on()` once half of what may wait has been worked off (`full`)."""
        self._waiting_for_room.append(go_on)
        self.plan()

    async def room(self) -> None:
        f = self._loop.create_future()
        self.when_room(lambda: None if f.done() else f.set_result(None))
        await f

    async def passed(self) -> None:
        """Until everything that waits now has been worked off."""
        if self._q:
            f = self._loop.create_future()
            self._q.append((self._mono(), None, f))
            self.plan()
            await f

    def clear(self) -> None:
        """The reader has been stopped: nothing that still waits is worked off."""
        self._q.clear()
        self.bytes = 0


#: the running reader's line (READ FIRST); None: no line, a frame is worked off as it is taken
_line: Optional[FrameLine] = None


def behind_s() -> float:
    """How long the oldest frame that waits here has waited (0: none waits)."""
    line = _line
    return line.behind_s() if line is not None else 0.0


def worked_off_to_ms() -> int:
    """⛔ The clock of everyone who concludes something from what has NOT come (READ FIRST, above): every frame that arrived
    before this moment has been worked off. With nothing waiting, the wall clock."""
    return int((time.time() - behind_s()) * 1000)


def arrived_ms() -> int:
    """When the frame that is being worked off arrived."""
    return int(_ing_recv_ms) if _line is not None else int(time.time() * 1000)


def _say_behind(w: dict) -> None:
    """One line for a finished minute in which frames waited (READ FIRST, above)."""
    if w["behind_s"] >= BEHIND_LOG_S:
        _logger.warning("[bar_stream] %s UTC: up to %.2f s behind the vendor (%d frames, %.1f MB waited at most)",
                        time.strftime("%H:%M", time.gmtime(w["minute"] * 60)), w["behind_s"], w["q_max"] or 0, w["bytes_max"] / 1e6)


# ── LIGHT FRAMES (2026-12-31) ──────────────────────────────────────────────────────────
# Of all the work for a trade the largest part was the library's own, for every frame and on both sockets: a generator that asks
# for two bytes, the length, the payload, then an event, a queue, a future and a task's step. Measured with an encrypted
# connection and 43,000 frames a second: 9.9 us of CPU a frame, and 3.1 us when the plain ones are cut out of the bytes directly.
# So `data_received` goes through what came frame by frame. A plain text frame (final, no extension, not masked: 0x81, all that
# Massive sends us while it streams) goes to `sink`; EVERYTHING ELSE goes to the library as it came, in whole frames: the
# handshake, the sign-in, ping, pong, close, a message in pieces, a compressed one. While the library still holds a message, the
# plain ones after it go there too: the order is the order of arrival, always. A frame that cannot be right (masked, or larger
# than the library allows) ends the shortcut for this connection: the library sees it and closes, as before.
# INGEST_LIGHT_FRAMES=0: the library alone.
LIGHT_FRAMES = os.environ.get("INGEST_LIGHT_FRAMES", "1").strip() != "0"
_light: dict = {"class": None, "tried": False}


def _light_connection():
    """The library's connection class with the shortcut above, or None (switched off, or a library without it)."""
    if not LIGHT_FRAMES:
        return None
    import websockets
    if getattr(websockets.connect, "__module__", "") != "websockets.asyncio.client":
        return None                                          # an older library's `connect` (or a test's)
    if _light["tried"]:
        return _light["class"]
    _light["tried"] = True
    try:
        from websockets.asyncio.client import ClientConnection
        library_takes = ClientConnection.data_received
    except Exception as e:  # noqa: BLE001 - another library: as before
        _logger.warning("[bar_stream] light frames off: %s: %s", type(e).__name__, e)
        return None

    class LightConnection(ClientConnection):
        #: takes a list of frames (bytes), in order. None: the library gets them all
        sink: Optional[Callable[[list], None]] = None
        #: what the library holds and nobody has taken yet (`_recv_queue_of`)
        held: Iterable = ()
        #: a frame larger than this is the library's to refuse
        light_max = 1 << 20
        _rest = b""                  # the beginning of a frame whose end has not come (a connection that ends there: nobody's)
        _in_frames: Optional[bool] = None      # None: the HTTP answer is not complete; False: the library takes all from here on

        def data_received(self, data) -> None:
            if self._in_frames is not True:
                if self._in_frames is False:
                    return library_takes(self, data)
                head = self._rest + data
                k = head.find(b"\r\n\r\n") + 4
                if k < 4:
                    self._rest = head
                    return None
                self._rest = b""
                self._in_frames = head.startswith(b"HTTP/1.1 101 ")
                if not self._in_frames:                      # no websocket: its answer, and all that follows
                    return library_takes(self, head)
                library_takes(self, head[:k])
                data = head[k:]
            buf = self._rest + data if self._rest else data
            i, end, sink, got = 0, len(buf), None if self.held else self.sink, []
            while end - i >= 2:
                n, j = buf[i + 1], i + 2
                if n > 125:
                    if n == 126:
                        if end - j < 2:
                            break
                        n = (buf[j] << 8) | buf[j + 1]
                        j += 2
                    elif n == 127:
                        if end - j < 8:
                            break
                        n = int.from_bytes(buf[j:j + 8], "big")
                        j += 8
                    if n > self.light_max or buf[i + 1] > 127:
                        self._in_frames = False
                        break
                k = j + n
                if k > end:
                    break
                if buf[i] == 0x81 and sink is not None:
                    got.append(buf[j:k])
                else:
                    if got:
                        sink(got)
                        got = []
                    library_takes(self, buf[i:k])
                    if self.held:
                        sink = None
                i = k
            if got:
                sink(got)
            self._rest = buf[i:]
            if self._in_frames is False:
                rest, self._rest = self._rest, b""
                library_takes(self, rest)

    _light["class"] = LightConnection
    return LightConnection


async def _take_frames(ws, line: FrameLine, ctx, frames) -> None:
    """READ FIRST: every frame of `ws` into the line as it arrives. Ends as `async for` over the socket ends (an exception
    included), but not before the last frame it delivered has been worked off."""
    global _feed_bytes, _feed_frames, _ing_queue_source
    held, _asm, _ing_queue_source = _recv_queue_of(ws)       # what the library still holds of the same look at the socket
    light = held is not None and _light["class"] is not None and isinstance(ws, _light["class"])

    def take(got: list) -> None:                             # LIGHT FRAMES: one look's plain frames
        global _feed_bytes, _feed_frames
        _feed_bytes += line.put_all(got, ctx)
        _feed_frames += len(got)
        _ing_cur["light"] += len(got)
        frames[0] += len(got)
        if line.full:
            ws.transport.pause_reading()
            line.when_room(ws.transport.resume_reading)
        else:
            line.work()
    try:
        async for raw in ws:
            _feed_bytes += len(raw)
            _feed_frames += 1
            frames[0] += 1
            line.put(raw, ctx)
            if line.full:
                await line.room()
            elif held is None:
                line.plan()
            elif not held:                                   # all of it is in the line, and the next one needs a turn of the loop
                line.work()
                if light:
                    ws.held, ws.sink, light = held, take, False
                    _logger.info("[bar_stream] plain frames are read directly (extensions: %s)",
                                 ", ".join(e.name for e in ws.protocol.extensions) or "none")
    except Exception:
        await line.passed()
        raise
    await line.passed()


def _ended(ws) -> bool:
    """Has this connection ended? (Unknown: no.) Its last frames may still wait here, and it counts as live until they are done."""
    from websockets.protocol import State
    return getattr(ws, "state", None) in (State.CLOSING, State.CLOSED)


async def _behind_a_break(line: FrameLine) -> None:
    """READ FIRST, for a connection that is back, before it is asked whether it ends a break. While every live socket is one that
    has ended, nobody has listened until now: their last frames are worked off first, and then this connect is the gap it is.
    ⛔ It never waits for the end itself: one that has said goodbye may keep its line open, and only our own ping would end it, up
    to 97 s later (review by a76c). With nothing of it left to work off, it is down."""
    while _live_sockets and all(map(_ended, _live_sockets)):
        await line.passed()
        await asyncio.sleep(0.005)                           # (its own loop takes it down)
        if not len(line) and not any(_recv_queue_of(ws)[0] for ws in _live_sockets):
            for ws in list(filter(_ended, _live_sockets)):   # (the other connection may have come back meanwhile: that one stays)
                _socket_down(ws)


def _hot_standby_enabled() -> bool:
    return os.environ.get("INGEST_HOT_STANDBY", "0").strip() == "1"


def hot_standby_status() -> dict:
    """Read-only: is the standby on, how many sockets are live, the dedup counters."""
    d = _hot.get("dedup")
    return {"enabled": bool(_hot.get("enabled")), "live_sockets": len(_live_sockets),
            "connects": list(_hot["connects"]), "gaps": _hot["gaps"],
            "dedup": d.stats() if d is not None else None}


async def _run_websocket(on_bar: OnBarCallback, policy=None, standby_policy=None, on_trades=None) -> None:
    """Main reconnect loop. Returns only when the process exits.

    `policy` decides the waits between connections (and hears each successful
    connect); None = `_DefaultReconnectPolicy`, the web pod's historic behaviour.
    `standby_policy` (stream-ingest) + INGEST_HOT_STANDBY=1: a second connection with the same
    subscriptions, its own policy (see HOT STANDBY above). `on_trades` (READ FIRST): takes a ticker's
    waiting trades in one go (TRADE_RUNS)."""
    if policy is None:
        policy = _DefaultReconnectPolicy()

    if not _API_KEY:
        _logger.warning("[bar_stream] MASSIVE_API_KEY not set — bar stream disabled")
        return

    if standby_policy is not None and _hot_standby_enabled():
        global _line
        line = _line = FrameLine(asyncio.get_running_loop()) if READ_FIRST else None
        dedup = ingest_core.EventDedup() if line is None else ingest_core.EventDedup(monotonic=lambda: line.at)
        _hot.update(enabled=True, dedup=dedup)
        if line is None or not TRADE_RUNS:
            on_trades = None
        else:
            line.runs = on_trades is not None
        _logger.info("[bar_stream] HOT STANDBY on: two connections, same subscriptions, each event applied once%s%s",
                     "" if line is None else "; frames are read first and worked off after",
                     "" if on_trades is None else ", a ticker's trades together")
        drain = asyncio.create_task(_drain_pending_broadcast())
        try:
            await asyncio.gather(
                _connection_loop(on_bar, policy, slot=0, dedup=dedup, line=line, on_trades=on_trades),
                _connection_loop(on_bar, standby_policy, slot=1, dedup=dedup, line=line, on_trades=on_trades,
                                 start_delay=STANDBY_START_DELAY_S))
        finally:
            drain.cancel()
            if line is not None:
                line.clear()
                _line = None
        return
    await _connection_loop(on_bar, policy, slot=0, dedup=None)


def _socket_down(ws) -> None:
    """HOT STANDBY: `ws` stopped delivering. The process is "running" while any socket is live."""
    global _ws_connection, _running
    _live_sockets.discard(ws)
    _running = bool(_live_sockets)
    if _ws_connection is ws:
        _ws_connection = next(iter(_live_sockets), None)


async def _connection_loop(on_bar: OnBarCallback, policy, *, slot: int, dedup, line: Optional[FrameLine] = None,
                           on_trades=None, start_delay: float = 0.0) -> None:
    """One connection's reconnect loop. `dedup` None: the only connection (the historic
    behaviour, line for line). Otherwise one of the two HOT STANDBY sockets, and `line` is
    where both put their frames (READ FIRST; None = switched off)."""
    global _ws_connection, _running, _feed_bytes, _feed_frames
    import websockets

    hot = dedup is not None
    if start_delay:
        await asyncio.sleep(start_delay)
    frames = [0]   # this socket's own frame count: its liveness, independent of the other socket

    backoff = 1
    while True:
        cur = None
        try:
            _logger.info("[bar_stream] Connecting to %s%s", _WS_URL, f" (socket {slot + 1})" if hot else "")
            # Library keepalive OFF: `_liveness_watch` decides (see LIVENESS_S).
            first = {}                                       # READ FIRST, LIGHT FRAMES (above)
            if line is not None:
                first["max_queue"] = LIBRARY_QUEUE
                if _light_connection() is not None:
                    first["create_connection"] = _light_connection()
            async with websockets.connect(_WS_URL, ping_interval=None, ping_timeout=None, **first) as ws:
                cur = ws
                if not hot:
                    _ws_connection = ws

                # Auth handshake — block on auth_success before proceeding
                await ws.send(_build_auth_message(_API_KEY))
                try:
                    auth_resp_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                    auth_resp = json.loads(auth_resp_raw)
                    events = auth_resp if isinstance(auth_resp, list) else [auth_resp]
                    auth_ok = any(
                        isinstance(ev, dict) and ev.get("ev") == "status" and ev.get("status") == "auth_success"
                        for ev in events
                    )
                    if not auth_ok:
                        msg = next((ev for ev in events if isinstance(ev, dict) and ev.get("ev") == "status"), {})
                        status_str = msg.get("status", "unknown")
                        if status_str == "connected":
                            # Massive often sends 'connected' before 'auth_success' — read one more frame.
                            auth_resp2_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                            auth_resp2 = json.loads(auth_resp2_raw)
                            events2 = auth_resp2 if isinstance(auth_resp2, list) else [auth_resp2]
                            auth_ok = any(
                                isinstance(ev, dict) and ev.get("ev") == "status" and ev.get("status") == "auth_success"
                                for ev in events2
                            )
                            if not auth_ok:
                                status_str = next(
                                    (ev.get("status", "unknown") for ev in events2 if isinstance(ev, dict) and ev.get("ev") == "status"),
                                    "unknown",
                                )
                                raise RuntimeError(f"Auth rejected after 'connected' frame: status={status_str!r}")
                        else:
                            raise RuntimeError(f"Auth rejected: status={status_str!r}")
                    _logger.info("[bar_stream] auth_success")
                except (asyncio.TimeoutError, json.JSONDecodeError, RuntimeError) as auth_err:
                    wait = policy.auth_failed_delay(auth_err)
                    _logger.error("[bar_stream] auth handshake failed: %s — backing off %ds", auth_err, wait)
                    if hot:
                        _socket_down(ws)
                    else:
                        _running = False
                        _ws_connection = None
                    await asyncio.sleep(wait)
                    continue  # back to outer while True; async with closes ws cleanly

                # HOT STANDBY: a connect while no socket was live is a GAP (see above). Live BEFORE
                # the resubscribe snapshot, so a change after the snapshot reaches this socket too.
                if line is not None:
                    await _behind_a_break(line)
                gap = not _live_sockets
                if hot:
                    _live_sockets.add(ws)
                    _ws_connection = _ws_connection or ws
                    _hot["connects"][slot] += 1
                    if gap:
                        _hot["gaps"] += 1
                # Resubscribe whatever was active before the disconnect, channel by
                # channel (the per-channel union every owner currently needs).
                n_resub, resub_msg = _take_resubscribe_message(clear_pending=not hot)
                if resub_msg:
                    await ws.send(resub_msg)
                    _logger.info("[bar_stream] Resubscribed %d symbols on (re)connect", n_resub)

                # Universe live bars: every minute bar for every ticker, rolled into 5m
                # and forwarded to the serving tier (`bars_live_ingest`). A new socket
                # starts a new epoch, so the tier re-backfills the gap it left.
                universe = _universe_stream_enabled()
                if universe:
                    from api.services import bars_live_ingest
                    if not hot or gap:
                        bars_live_ingest.mark_connected()
                        bars_live_ingest.note_gap_connect()   # minute frames: no-op unless on
                    bars_live_ingest.start_flusher(asyncio.get_running_loop())
                    bars_live_ingest.start_minute_frames(asyncio.get_running_loop())
                    await ws.send(json.dumps({"action": "subscribe", "params": "AM.*"}))
                    _logger.info("[bar_stream] universe feed: subscribed AM.*")

                _running = True
                backoff = 1
                try:
                    if hot:
                        policy.connected(notify=gap)
                    else:
                        policy.connected()
                except Exception as e:  # noqa: BLE001 - a hook must never break the reader
                    _logger.warning("[bar_stream] reconnect policy hook failed: %s", e)

                # One frame -> the same calls, through the code the stream-ingest
                # service shares (ingest_core; golden tapes pin its output).
                frame_ctx = ingest_core.FrameContext(
                    on_bar=on_bar, active=_active, trade_listeners=_trade_listeners,
                    universe=universe,
                    on_universe_am=(bars_live_ingest.universe_am_handler() if universe else None),
                    count_event=_count_event, note_am_lag=_note_am_lag,
                    on_status=policy.note_status, logger=_logger,
                    dedup=(dedup.first if hot else None),
                    on_trades=on_trades, copies=dedup, count_trades=_count_trades)

                # Concurrent tasks: drain pending sub/unsub queue + read messages
                # HOT STANDBY: one drain for both sockets (_drain_pending_broadcast, started once).
                drain_task = None if hot else asyncio.create_task(_drain_pending_queue(ws))
                live_task = asyncio.create_task(_liveness_watch(ws, frames=frames if hot else None))
                try:
                    if line is not None:
                        await _take_frames(ws, line, frame_ctx, frames)
                    else:
                        async for raw_msg in _timed_frames(ws):
                            # Measurement: frame size + count (cheap; monitoring only).
                            try:
                                _feed_bytes += len(raw_msg)
                                _feed_frames += 1
                                frames[0] += 1
                            except Exception:
                                pass
                            ingest_core.apply_frame(raw_msg, frame_ctx)
                finally:
                    if hot:
                        _socket_down(ws)
                    else:
                        _running = False
                    if drain_task is not None:
                        drain_task.cancel()
                    live_task.cancel()
        except Exception as e:
            wait = policy.disconnect_delay(e, backoff)
            _logger.warning("[bar_stream] disconnected: %s — reconnect in %ds", e, wait)
            if hot:
                if cur is not None:
                    _socket_down(cur)
            else:
                _running = False
                _ws_connection = None
            await asyncio.sleep(wait)
            backoff = min(backoff * 2, 60)
        else:
            # The peer closed cleanly: `async for` ended without an exception. The
            # web pod reconnects at once, as it always has (delay 0); stream-ingest's
            # policy waits (Massive still counts a just-closed session).
            wait = policy.normal_close_delay()
            if wait:
                _logger.warning("[bar_stream] socket closed by the server — reconnect in %ds", wait)
                await asyncio.sleep(wait)


def _count_event(ec, ev) -> None:
    """Feed counters + ingest telemetry for one AM/A/T event (ingest_core hook)."""
    _feed_counts[ec] += 1
    _note_ingest_event(ec, ev)


def _count_trades(seen: list) -> None:
    """`_count_event` for the trades worked off together (ingest_core.apply_frames): [(when they arrived, wall ms; the `t` of each)]."""
    n, w, now_ms = sum(len(ts) for _, ts in seen), _ing_cur, time.time() * 1000.0
    _feed_counts["T"] += n
    w["events"]["T"] += n
    for h, lags in ((w["trade"], sorted([now_ms - t for _, ts in seen for t in ts])),
                    (w["recv"], sorted([r - t for r, ts in seen for t in ts]))):
        if h["max"] is None or lags[-1] > h["max"]:          # (before n: `_hist_add`)
            h["max"] = lags[-1]
        below = 0
        for i, edge in enumerate((*_LAG_EDGES_MS, float("inf"))):
            upto = bisect_right(lags, edge)
            h["b"][i] += upto - below
            below = upto
        h["n"] += n


def _note_am_lag(end_ms) -> None:
    try:
        lag = int(time.time() * 1000) - int(end_ms)
    except (TypeError, ValueError):
        return
    now = time.time()
    if now - _am_lag["window_start"] >= 60:
        _am_lag["prev_window_max_ms"] = _am_lag["max_ms"]
        _am_lag["max_ms"] = 0
        _am_lag["window_start"] = now
    if lag > _am_lag["max_ms"]:
        _am_lag["max_ms"] = lag
        if lag > _am_lag["worst_ms"]:
            _am_lag["worst_ms"] = lag


def _recv_queue_of(ws):
    """(queue, assembler, source) for the library's receive queue, or Nones.
    Private attributes, so every access is guarded; absent -> depth not reported."""
    try:  # websockets >= 14 asyncio implementation (prod runs 16.x)
        asm = ws.recv_messages
        q = asm.frames
        len(q)
        return q, asm, "websockets.recv_messages.frames"
    except Exception:  # noqa: BLE001
        pass
    try:  # legacy implementation (websockets < 14)
        q = ws.messages
        len(q)
        return q, None, "websockets.legacy.messages"
    except Exception:  # noqa: BLE001
        return None, None, "unavailable"


async def _timed_frames(ws):
    """Yield ws's frames unchanged while timing the consumer (measurement only).
    Time between asking for a frame and getting it = idle; time from handing a frame
    to the loop body until it asks for the next = busy (the body never awaits)."""
    global _ing_cur, _ing_prev, _ing_recv_ms, _ing_queue_source
    q, asm, _ing_queue_source = _recv_queue_of(ws)
    mono, cpu, wall = time.monotonic, time.thread_time, time.time
    t_wait, c_wait = mono(), cpu()
    async for raw in ws:
        t_got, c_got, now = mono(), cpu(), wall()
        w = _ing_cur
        m = int(now // 60)
        if m != w["minute"]:
            _ing_prev, w = w, _new_ingest_window(m)
            _ing_cur = w
        _ing_recv_ms = now * 1000.0
        w["frames"] += 1
        w["idle_s"] += t_got - t_wait
        w["await_cpu_s"] += c_got - c_wait
        if q is not None:
            try:
                d = len(q)
                if w["q_max"] is None or d > w["q_max"]:
                    w["q_max"] = d
                if asm is not None and asm.paused:
                    w["paused_frames"] += 1
            except Exception:  # noqa: BLE001
                q = None
        yield raw
        t_wait, c_wait = mono(), cpu()
        w["busy_s"] += t_wait - t_got
        w["busy_cpu_s"] += c_wait - c_got


def _hist_add(h: dict, v: float) -> None:
    # Order matters: get_status() reads from another thread, so max and the bucket
    # are written BEFORE n — a reader that sees n > 0 always sees a max.
    if h["max"] is None or v > h["max"]:
        h["max"] = v
    h["b"][bisect_left(_LAG_EDGES_MS, v)] += 1
    h["n"] += 1


def _note_ingest_event(ec, ev, now_ms: Optional[float] = None) -> None:
    """Per-minute arrival count by ev type, plus trade/receive lag for T events.
    A T event without a usable numeric `t` is counted but never enters the lag stats."""
    w = _ing_cur
    w["events"][ec] += 1
    if ec != "T":
        return
    try:
        t = float(ev["t"])
        if t != t:  # NaN
            return
        if now_ms is None:
            now_ms = time.time() * 1000.0
        _hist_add(w["trade"], now_ms - t)
        _hist_add(w["recv"], _ing_recv_ms - t)
    except Exception:  # noqa: BLE001 — missing/garbage t is ignored, never raises
        return


def _hist_summary(h: dict) -> dict:
    n, mx = h["n"], h["max"]
    if not n or mx is None:  # mid-update read from another thread reads as empty
        return {"n": 0, "max": None, "p50": None, "p90": None}
    b = list(h["b"])

    def pct(p):
        need, acc = max(1, -(-n * p // 100)), 0
        for i, c in enumerate(b):
            acc += c
            if acc >= need:
                return round(min(_LAG_EDGES_MS[i], mx)) if i < len(_LAG_EDGES_MS) else round(mx)
        return round(mx)
    return {"n": n, "max": round(mx), "p50": pct(50), "p90": pct(90)}


def _ingest_window_summary(w: Optional[dict]) -> dict:
    if w is None:
        w = _new_ingest_window(None)
    idle, busy, cpu = w["idle_s"], w["busy_s"], w["busy_cpu_s"]
    return {
        "frames": w["frames"],
        "events": dict(w["events"]),
        "trade_lag_ms": _hist_summary(w["trade"]),
        "recv_lag_ms": _hist_summary(w["recv"]),
        "idle_s": round(idle, 3),
        "busy_s": round(busy, 3),
        "busy_ratio": round(busy / (idle + busy), 3) if idle + busy > 0 else None,
        "busy_cpu_s": round(cpu, 3),
        "busy_cpu_over_wall": round(cpu / busy, 3) if busy > 0 else None,
        "await_cpu_s": round(w["await_cpu_s"], 3),
        "recv_queue_max": w["q_max"],
        "frames_read_paused": w["paused_frames"],
        "behind_ms": round(w["behind_s"] * 1000),          # READ FIRST: the longest a frame waited in the line
        "waiting_mb_max": round(w["bytes_max"] / 1e6, 1),
        "light_frames": w["light"],                        # LIGHT FRAMES: how many never saw the library
    }


def _ingest_status(now: Optional[float] = None) -> dict:
    """this_minute / last_minute views keyed on the wall-clock minute. Read-only: a
    minute with no frames reads as empty instead of showing a stale window."""
    m = int((time.time() if now is None else now) // 60)
    cur, prev = _ing_cur, _ing_prev
    if cur["minute"] == m:
        this, last = cur, (prev if prev is not None and prev["minute"] == m - 1 else None)
    elif cur["minute"] == m - 1:
        this, last = None, cur
    else:
        this = last = None
    return {
        "minute_start": m * 60,
        "recv_queue_source": _ing_queue_source,
        "lag_bucket_edges_ms": list(_LAG_EDGES_MS),
        "this_minute": _ingest_window_summary(this),
        "last_minute": _ingest_window_summary(last),
    }


async def _liveness_watch(ws, frames=None) -> None:
    """Close the socket only when it is really dead (see LIVENESS_S). `frames` (HOT STANDBY): this
    socket's own frame count, so the other socket's traffic never makes a dead one look alive."""
    _frames = (lambda: frames[0]) if frames is not None else (lambda: _feed_frames)
    pongs = [0]
    sent_at = [0.0]

    def _on_pong(fut) -> None:
        if not fut.cancelled() and fut.exception() is None:
            pongs[0] += 1
            _liveness["pongs"] += 1
            _liveness["last_pong_rtt_ms"] = round((time.monotonic() - sent_at[0]) * 1000)

    pending = None
    seen = (_frames(), 0)
    quiet = 0.0
    last = time.monotonic()
    while True:
        await asyncio.sleep(_PING_EVERY_S)
        now = time.monotonic()
        dt, last = now - last, now
        if pending is None or pending.done():
            try:
                sent_at[0] = now
                pending = await ws.ping()
                pending.add_done_callback(_on_pong)
            except Exception:
                return  # the socket is closing; the reader loop handles it
        progress = (_frames(), pongs[0])
        if progress != seen:
            seen, quiet = progress, 0.0
        elif dt < _PING_EVERY_S + _STALL_S:
            quiet += dt  # only time this loop was really running counts as silence
        if quiet >= LIVENESS_S:
            _liveness["dead_closes"] += 1
            _logger.warning("[bar_stream] no frame and no pong for %.0fs of running time; "
                            "closing the socket to reconnect", quiet)
            await ws.close()
            return


def _thread_times() -> Optional[tuple]:
    """Seconds the calling thread (ran, was ready to run and waited for a processor) so far; None where the kernel does not say."""
    try:
        with open("/proc/thread-self/schedstat", "rb") as f:
            ran, waited = f.read().split()[:2]
        return int(ran) / 1e9, int(waited) / 1e9
    except (OSError, ValueError):
        return None


def _held_back() -> Optional[float]:
    """Seconds the whole container was stopped by its processor limit so far (cgroup v2); None where nobody says."""
    try:
        with open("/sys/fs/cgroup/cpu.stat", "rb") as f:
            for line in f:
                if line.startswith(b"throttled_usec "):
                    return int(line.split()[1]) / 1e6
    except (OSError, ValueError):
        pass
    return None


def _where_it_went(took: float, was: Optional[tuple], now: Optional[tuple]) -> str:
    """The `took` seconds between two beats: this thread's own work, a busy machine, or neither (then it slept: the
    interpreter's lock was elsewhere, or there was nothing to read)."""
    if was is None or now is None:
        return "no thread times on this machine"
    ran, waited = now[0] - was[0], now[1] - was[1]
    return "of %.2fs it ran %.2f, waited %.2f for a processor, %.2f for anything else (the lock, the network)" % (
        took, ran, waited, max(0.0, took - ran - waited))


async def _loop_beat() -> None:
    """0.5 s heartbeat of the WS loop; a late beat is a measured stall."""
    global _loop_beat_mono
    _loop_beat_mono = time.monotonic()
    times, held = _thread_times(), _held_back()
    minute, worst, n = time.time() // 60, (0.0, 0.0, ""), 0       # the minute's latest beat: (how late, when, where it went)
    while True:
        await asyncio.sleep(0.5)
        now = time.monotonic()
        late = now - _loop_beat_mono - 0.5
        _loop_beat_mono = now
        was, times = times, _thread_times()
        wall = time.time()
        if wall // 60 != minute:
            if n:
                before, held = held, _held_back()
                _logger.info("[bar_stream] loop late %.2fs at %s (%d beats over %.1fs in that minute): %s; the container held back %s",
                             worst[0], time.strftime("%H:%M:%S", time.gmtime(worst[1])), n, _LATE_S, worst[2],
                             "unknown" if held is None or before is None else "%.2fs" % (held - before))
            minute, worst, n = wall // 60, (0.0, 0.0, ""), 0
        if late >= _LATE_S:
            n += 1
            if late > worst[0]:
                worst = (late, wall, _where_it_went(late + 0.5, was, times))
        if late >= _STALL_S:
            _stall["count"] += 1
            _stall["last_s"] = round(late, 2)
            _stall["last_at"] = time.time()
            _stall["max_s"] = max(_stall["max_s"], round(late, 2))
            _logger.warning("[bar_stream] WS loop stalled %.1fs: %s", late, _where_it_went(late + 0.5, was, times))


def _stall_watch() -> None:
    """Separate OS thread: while the WS loop is stalled, record where it is stuck (its
    own stack) and where every other thread is, once per stall, at most once a minute."""
    import sys
    import traceback
    dumped_beat = None
    last_dump = 0.0
    while True:
        time.sleep(1.0)
        beat = _loop_beat_mono
        if beat is None or _ws_thread_ident is None:
            continue
        age = time.monotonic() - beat
        if age < _STALL_S or dumped_beat == beat or time.monotonic() - last_dump < 60:
            continue
        dumped_beat, last_dump = beat, time.monotonic()
        try:
            frames = sys._current_frames()
            names = {t.ident: t.name for t in threading.enumerate()}
            ws_stack = "".join(traceback.format_stack(frames.get(_ws_thread_ident)))[-2500:]
            others = []
            for tid, fr in frames.items():
                if tid == _ws_thread_ident:
                    continue
                code = fr.f_code
                others.append(f"{names.get(tid, tid)}@{code.co_filename.rsplit('/', 1)[-1]}:"
                              f"{fr.f_lineno}:{code.co_name}")
            _stall["dumps"] += 1
            _logger.warning("[bar_stream] WS loop stalled %.1fs so far. WS thread: %s | "
                            "other threads: %s", age, ws_stack, " | ".join(others)[:3000])
        except Exception as e:  # noqa: BLE001
            _logger.warning("[bar_stream] stall dump failed: %s", e)


async def _drain_pending_broadcast() -> None:
    """HOT STANDBY's one drain: every 250 ms, each queued subscribe / unsubscribe frame goes to EVERY
    live socket. A socket that misses one (closing, or mid-handshake) resubscribes the whole active
    set when it reconnects (`_take_resubscribe_message`), so nothing is re-queued here."""
    global _pending_subscribe, _pending_unsubscribe
    while True:
        await asyncio.sleep(0.25)
        with _state_lock:
            sub = {s: set(c) for s, c in _pending_subscribe.items()}
            unsub = {s: set(c) for s, c in _pending_unsubscribe.items()}
            _pending_subscribe.clear()
            _pending_unsubscribe.clear()
        if not (sub or unsub):
            continue
        universe = _universe_stream_enabled()
        msgs = [m for m in ((_channel_message("subscribe", sub, universe) if sub else None),
                            (_channel_message("unsubscribe", unsub, universe) if unsub else None)) if m]
        for ws in list(_live_sockets):
            for m in msgs:
                try:
                    await ws.send(m)
                except Exception as e:  # noqa: BLE001 - a closing socket resubscribes on reconnect
                    _logger.warning("[bar_stream] broadcast flush failed on one socket: %s", e)
                    break


async def _drain_pending_queue(ws) -> None:
    """Periodically flush queued subscribe/unsubscribe messages to the live WS.

    Runs every 250 ms. Cheap because most ticks the queues are empty. The queues
    are sym -> channels; each flush sends one subscribe and one unsubscribe frame
    built per channel, and on a failed send re-queues only the channels that are
    still wanted (subscribe) or still unwanted (unsubscribe).
    """
    # KEEP this declaration. The re-queue paths now mutate the queue dicts in
    # place (`.setdefault(...).update(...)`), which needs no `global`. But an
    # earlier version re-queued with `_pending_subscribe |= ...` (augmented
    # assignment) and had no declaration: Python made both names function-LOCAL,
    # the first read raised UnboundLocalError, the task died silently and bars
    # never subscribed. The declaration means a future `|=` or `=` here cannot
    # bring that back. tests/test_bar_stream_drain_globals.py pins it.
    global _pending_subscribe, _pending_unsubscribe
    while True:
        await asyncio.sleep(0.25)
        with _state_lock:
            sub = {s: set(c) for s, c in _pending_subscribe.items()}
            unsub = {s: set(c) for s, c in _pending_unsubscribe.items()}
            _pending_subscribe.clear()
            _pending_unsubscribe.clear()
        universe = _universe_stream_enabled() if (sub or unsub) else False
        sub_msg = _channel_message("subscribe", sub, universe) if sub else None
        if sub_msg:
            try:
                await ws.send(sub_msg)
            except Exception as e:
                _logger.warning("[bar_stream] subscribe flush failed: %s", e)
                with _state_lock:
                    # Fix 4: only re-queue channels still wanted
                    for s, chans in sub.items():
                        keep = chans & _active_channels.get(s, set())
                        if keep:
                            _pending_subscribe.setdefault(s, set()).update(keep)
                return  # Fix 3: stop retrying on dead ws; reconnect loop starts fresh drain task
        unsub_msg = _channel_message("unsubscribe", unsub, universe) if unsub else None
        if unsub_msg:
            try:
                await ws.send(unsub_msg)
            except Exception as e:
                _logger.warning("[bar_stream] unsubscribe flush failed: %s", e)
                with _state_lock:
                    # Fix 4: only re-queue channels still unwanted
                    for s, chans in unsub.items():
                        keep = chans - _active_channels.get(s, set())
                        if keep:
                            _pending_unsubscribe.setdefault(s, set()).update(keep)
                return  # Fix 3: stop retrying on dead ws; reconnect loop starts fresh drain task


def _take_resubscribe_message(clear_pending: bool = True) -> tuple[int, Optional[str]]:
    """On (re)connect: clear the pending queues (Massive does not persist subs, so the
    full state is resent) and build ONE subscribe frame carrying, per symbol, exactly
    the channels the owners currently need. Returns (symbol count, frame or None).
    `clear_pending=False` (HOT STANDBY): the queue is the OTHER live socket's to send too."""
    with _state_lock:
        snapshot = {s: set(c) for s, c in _active_channels.items() if c}
        if clear_pending:
            _pending_subscribe.clear()
            _pending_unsubscribe.clear()
    if not snapshot:
        return 0, None
    return len(snapshot), _channel_message("subscribe", snapshot)


def _normalize_channels(channels: Optional[Iterable[str]]) -> frozenset[str]:
    """The channels an owner actually gets. Flag off: always CHANNELS_FULL (exactly
    the pre-scoping behaviour, whatever the owner declares). Flag on: the declared
    set, or CHANNELS_FULL when the caller declares none."""
    if channels is None:
        declared = CHANNELS_FULL
    else:
        declared = frozenset(str(c).upper() for c in channels)
        unknown = declared - CHANNELS_FULL
        if unknown or not declared:
            raise ValueError(f"bar_stream channels must be a non-empty subset of "
                             f"{sorted(CHANNELS_FULL)}; got {sorted(declared)}")
    if not _scoped_channels_enabled():
        return CHANNELS_FULL
    return declared


def _reconcile_locked(sym: str) -> None:
    """Caller holds _state_lock. Recompute `sym`'s wanted channels as the union over
    its owners and queue only the per-channel difference against what is subscribed."""
    owners = _sub_owners.get(sym)
    want: set[str] = set().union(*owners.values()) if owners else set()
    have = _active_channels.get(sym, set())
    added = want - have
    removed = have - want
    if _record_only:
        added = removed = set()      # no socket to send to: just record (see _record_only)
    if added:
        _pending_subscribe.setdefault(sym, set()).update(added)
        left = _pending_unsubscribe.get(sym)
        if left is not None:
            left -= added
            if not left:
                del _pending_unsubscribe[sym]
    if removed:
        _pending_unsubscribe.setdefault(sym, set()).update(removed)
        left = _pending_subscribe.get(sym)
        if left is not None:
            left -= removed
            if not left:
                del _pending_subscribe[sym]
    if want:
        _active_channels[sym] = want
        _active.add(sym)
    else:
        _active_channels.pop(sym, None)
        _active.discard(sym)


def subscribe_symbols(symbols: Iterable[str], owner: str = "bars",
                      channels: Optional[Iterable[str]] = None) -> None:
    """Thread-safe: register `owner`'s interest in `symbols` on `channels`.

    A symbol is subscribed on a channel while ANY owner needs that channel, so only
    channels the symbol does not already carry are queued. Calling again for the same
    (symbol, owner) replaces that owner's channel set. `channels` defaults to every
    channel; with STREAM_SCOPED_CHANNELS off every owner gets every channel, which
    reproduces the pre-scoping messages byte for byte. Flush via _drain_pending_queue."""
    syms = {s.upper() for s in symbols}
    if not syms:
        return
    chans = _normalize_channels(channels)
    with _state_lock:
        for s in syms:
            _sub_owners.setdefault(s, {})[owner] = chans
            _reconcile_locked(s)


def unsubscribe_symbols(symbols: Iterable[str], owner: str = "bars") -> None:
    """Thread-safe: drop `owner`'s interest. A channel is queued for a protocol
    unsubscribe only when no remaining owner needs it, so releasing one owner never
    narrows another owner's channels. Flush via _drain_pending_queue."""
    syms = {s.upper() for s in symbols}
    if not syms:
        return
    with _state_lock:
        for s in syms:
            owners = _sub_owners.get(s)
            if not owners or owner not in owners:
                continue
            del owners[owner]
            if not owners:
                del _sub_owners[s]
            _reconcile_locked(s)


def get_channel_counts() -> dict:
    """Read-only: how many symbols are subscribed on each channel, and each owner's
    symbol count + channels. Lets the STREAM_SCOPED_CHANNELS flip be verified live
    (the T count should fall to the symbols the T-owning owners hold)."""
    with _state_lock:
        per_channel = {ch: sum(1 for c in _active_channels.values() if ch in c)
                       for ch in _CHANNEL_ORDER}
        owners: dict[str, dict] = {}
        for owned in _sub_owners.values():
            for o, c in owned.items():
                row = owners.setdefault(o, {"symbols": 0, "channels": set()})
                row["symbols"] += 1
                row["channels"] |= c
    return {
        "scoped": _scoped_channels_enabled(),
        "symbols_per_channel": per_channel,
        "owners": {o: {"symbols": r["symbols"],
                       "channels": [ch for ch in _CHANNEL_ORDER if ch in r["channels"]]}
                   for o, r in sorted(owners.items())},
    }


def add_trade_listener(fn) -> None:
    """Register an extra per-trade callback fn(sym, trade_dict) for T. events.
    Idempotent. The listener runs on the WS event-loop thread — keep it minimal and
    exception-safe; a raise is swallowed so it can never break the bars path."""
    if fn not in _trade_listeners:
        _trade_listeners.append(fn)


def remove_trade_listener(fn) -> None:
    try:
        _trade_listeners.remove(fn)
    except ValueError:
        pass


def get_active_symbols() -> list[str]:
    with _state_lock:
        return sorted(_active)


def reset_feed_counters() -> None:
    """Start a clean measurement window (per-channel counts + bytes)."""
    global _feed_bytes, _feed_frames, _feed_since
    for k in _feed_counts:
        _feed_counts[k] = 0
    _feed_bytes = 0
    _feed_frames = 0
    _feed_since = time.time()


def get_status() -> dict:
    with _state_lock:
        active_n = len(_active)
    elapsed = max(1e-6, time.time() - _feed_since)
    total_msgs = sum(_feed_counts.values())
    return {
        "connected": _running,
        "ws_url": _WS_URL,
        "active_count": active_n,
        "active_symbols": sorted(_active)[:50],
        # Feed-load measurement over the current window (since boot / last reset).
        "feed": {
            "window_secs": round(elapsed, 1),
            "active_symbols": active_n,
            "frames": _feed_frames,
            "bytes": _feed_bytes,
            "bytes_per_sec": round(_feed_bytes / elapsed),
            "msgs": dict(_feed_counts),
            "msgs_per_sec": {k: round(v / elapsed, 1) for k, v in _feed_counts.items()},
            "total_msgs_per_sec": round(total_msgs / elapsed, 1),
            # Per-symbol A-rate (the aggregate channel the volume push would use) —
            # the number to project the 300-name cost from.
            "a_msgs_per_sym_per_sec": round(_feed_counts["A"] / elapsed / active_n, 3) if active_n else None,
        },
        "universe": _universe_status(),
        "loop_stalls": dict(_stall),
        "liveness": dict(_liveness),
        "am_lag_ms": {"this_minute_max": _am_lag["max_ms"],
                      "last_minute_max": _am_lag["prev_window_max_ms"],
                      "worst": _am_lag["worst_ms"]},
        "ingest": _ingest_status(),
    }


def _universe_status() -> dict:
    try:
        from api.services import bars_live_ingest
        return bars_live_ingest.status()
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def start_stream(on_bar: OnBarCallback) -> None:
    """Launch the WS thread. Safe to call once per process."""
    global _ws_loop
    if _ws_loop is not None:
        _logger.warning("[bar_stream] start_stream called twice — ignoring duplicate call")
        return

    # 🔴 SAME SLOT-THEFT AS FINNHUB, AND ALREADY A DOCUMENTED TRAP: CLAUDE.md
    # warns that `MASSIVE_WS_DRY_RUN=1` does NOT protect the connection slot
    # because "any local run with the prod key kicks production off the feed
    # (Massive allows ~1 conn/key)". That warning existed for weeks as a thing
    # to remember; remembering is what failed on 2026-08-10. Gated at the entry
    # point, not in the reconnect loop — see realtime_stream.start_stream.
    from api.services import vendor_socket_guard
    if vendor_socket_guard.refuse_if_local("massive-bars"):
        return
    # Invariant 11 (stream-ingest): in remote mode the stream-ingest service holds the
    # ONE Massive stocks socket. This pod must never open a second one.
    if os.environ.get("STREAM_FEED_SOURCE", "local").strip().lower() == "remote":
        _logger.warning("[bar_stream] STREAM_FEED_SOURCE=remote: NOT opening the Massive socket "
                        "(stream-ingest holds it)")
        return

    def _thread_target():
        global _ws_loop, _ws_thread_ident
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        _ws_loop = loop
        _ws_thread_ident = threading.get_ident()
        loop.create_task(_loop_beat())
        loop.run_until_complete(_run_websocket(on_bar))

    threading.Thread(target=_cpu_pin.bg(_thread_target), daemon=True, name="bar-stream").start()
    threading.Thread(target=_cpu_pin.bg(_stall_watch), daemon=True, name="bar-stream-stallwatch").start()
    _logger.info("[bar_stream] thread started")


#: Owner "bars" = the BarBroadcaster's refcounted interest. Every consumer that comes
#: in through the broadcaster (chart bars SSE, the live quote, Time & Sales via
#: add_interest, D3's add_interest) shares it, so it keeps every channel: T drives
#: the tick-by-tick developing bar, the last price and the T&S prints.
BARS_OWNER = "bars"
BARS_CHANNELS: frozenset[str] = CHANNELS_FULL


def subscribe_symbols_one(symbol: str) -> None:
    """Single-symbol convenience used by BarBroadcaster.on_first_subscribe."""
    subscribe_symbols([symbol], owner=BARS_OWNER, channels=BARS_CHANNELS)


def unsubscribe_symbols_one(symbol: str) -> None:
    """Single-symbol convenience used by BarBroadcaster.on_last_unsubscribe."""
    unsubscribe_symbols([symbol], owner=BARS_OWNER)
