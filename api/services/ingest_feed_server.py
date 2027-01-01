"""stream-ingest: the internal feed server (ingest PR4a, the DARK skeleton).

Web pods connect to `ws://stream-ingest.railway.internal:$PORT/internal/feed`, say
`hello`, then send their `desired` set (and `patch` deltas). The server holds every
client's set in one `feed_protocol.DesiredUnion` (with the client lease, so a web
deploy keeps the feed warm), and sends each client `batch` messages from that client's
own `CoalescingBuffer`.

This module is the transport + protocol half and opens no market-data socket itself.
The data half (PR4b, `ingest_runtime.IngestRuntime`) is plugged in as `data`: it hears
every union change (`on_delta`), every change of one connected client's own set
(`client_updated`, which snapshots what that connection has not been given yet),
every connection end (`client_gone`), and one `before_flush()` per batch tick; it
puts bars and prices into the clients' buffers. Without it (`data=None`) a client
receives only the status batch about once a second: the heartbeat that lets the web
side track epoch and seq. The rail `tests/test_stream_ingest_skeleton.py` keeps any
vendor socket out of this file.

Auth: `Authorization: Bearer <PUSH_SECRET>` on the upgrade request, the same
service-auth convention as the repo's other internal endpoints, compared in constant
time. Fail closed: with no secret configured, every feed request gets 503.

Lifecycle per connection:
  1. the upgrade request is authenticated (process_request; HTTP 401 on failure)
  2. the first message must be `hello` within HELLO_TIMEOUT_S, otherwise close 1008
  3. a decode error / stale gen / out-of-order patch closes 1008 with the reason
  4. a buffer STALL (the client cannot keep up) closes 1013; the client reconnects,
     re-sends desired, and (from PR4b) gets a full snapshot
  5. on disconnect the client's set is HELD for the lease, then released by expire()
Shutdown (SIGTERM): stop accepting, send one final batch to each client, close 1001.
"""
from __future__ import annotations

import asyncio
import hmac
import itertools
import logging
import os
import time
import dataclasses
from dataclasses import dataclass, field
from typing import Callable, Optional

from api.services import feed_protocol as fp

try:   # the transport's "connection is gone" errors; anything else is a bug and is logged
    from websockets.exceptions import ConnectionClosed as _WsClosed
    _CLOSED_ERRORS: tuple = (_WsClosed, ConnectionError, EOFError)
except Exception:  # noqa: BLE001
    _CLOSED_ERRORS = (ConnectionError, EOFError)

log = logging.getLogger("api.services.ingest_feed_server")

FEED_PATH = "/internal/feed"
HEALTH_PATH = "/api/health"
STATUS_PATH = "/status"
HELLO_TIMEOUT_S = 5.0
#: How often each client gets a batch (data when there is any; in PR4a, status only).
BATCH_INTERVAL_S = float(os.environ.get("INGEST_BATCH_INTERVAL_S", "0.05"))
#: How often the status block is refreshed into every buffer (also the heartbeat).
STATUS_INTERVAL_S = 1.0

EXPIRE_INTERVAL_S = 1.0
#: A websockets send that takes longer than this means the client is not draining.
SEND_TIMEOUT_S = 10.0

CLOSE_POLICY = 1008      # protocol / auth violation
CLOSE_TRY_AGAIN = 1013   # stalled buffer: reconnect for a fresh snapshot
CLOSE_GOING_AWAY = 1001  # shutdown
CLOSE_INTERNAL = 1011    # unexpected server error
#: SIGTERM budget: every client's final batch + close, concurrently (Railway drains 15 s).
SHUTDOWN_DEADLINE_S = 5.0
FINAL_SEND_TIMEOUT_S = 2.0


def snapshot_at_once_enabled() -> bool:
    """⚡ (2026-12-29, the owner: "need everything under 60 ms") A NEW KEY'S FIRST BARS DO NOT WAIT FOR THE BATCH TICK. A member
    switches to a ticker nobody was watching at that timeframe: the edge asks for the key, `client_updated` puts its
    recent candles and the running one in the client's buffer at once, and they then waited up to BATCH_INTERVAL_S for
    the tick. Now they leave as soon as they are there (`_send_loop`); the quotes and the side feeds keep the tick, and a
    client still gets at most one extra batch per `desired` / patch it sends that adds something.
    Kill switch (default on): INGEST_SNAPSHOT_AT_ONCE_ENABLED=0 on stream-ingest leaves them to the tick, as before."""
    return (os.environ.get("INGEST_SNAPSHOT_AT_ONCE_ENABLED", "1") or "1").strip().lower() not in ("0", "false", "off", "no")


def bearer_ok(header_value: Optional[str], secret: str) -> bool:
    """Constant-time `Bearer <secret>` check. An empty secret never authenticates."""
    if not secret or not header_value:
        return False
    return hmac.compare_digest(header_value.encode("utf-8"), f"Bearer {secret}".encode("utf-8"))


@dataclass
class _Client:
    client_id: str
    conn: object
    buffer: fp.CoalescingBuffer
    connected_at: float
    batches_sent: int = 0
    last_send_s: Optional[float] = None
    #: desired/patch messages applied on THIS connection (the no-trade watermark's `n`: ingest_runtime.watermark_ext)
    desired_n: int = 0
    #: a snapshot was put in the buffer between two batch ticks (snapshot_at_once_enabled)
    fresh: asyncio.Event = field(default_factory=asyncio.Event)


def stamp_batch(batch: fp.Batch) -> fp.Batch:
    """The batch with ingest's send time (`ext.ts`, wall ms) when INGEST_BATCH_TS_ENABLED=1, else unchanged.
    ⛔ Switch it on only after every receiver (web, stream-edge) runs a parser that knows `ext`:
    _parse_batch refuses an unknown top-level field, so an old receiver would drop the whole feed
    (and the same if web/stream-edge are ROLLED BACK past that parser: unset the flag first)."""
    if os.environ.get("INGEST_BATCH_TS_ENABLED", "").strip() != "1":
        return batch
    return dataclasses.replace(batch, ext={**(batch.ext or {}), "ts": int(time.time() * 1000)})


@dataclass
class FeedCounters:
    connections_total: int = 0
    auth_rejected: int = 0
    protocol_closes: int = 0
    stall_closes: int = 0
    hello_timeouts: int = 0
    desired_total: int = 0
    patches_total: int = 0
    deltas_applied: int = 0
    leases_expired: int = 0
    send_errors: int = 0
    snapshots_at_once: int = 0
    last_close_reason: Optional[str] = None
    extra: dict = field(default_factory=dict)


def wishes_by_change_enabled() -> bool:
    """Kill switch (default on), read when the server is built: INGEST_WISHES_BY_CHANGE=0 works the whole union, its routes and
    its seeds out again with every change of one client's list, as before (feed_protocol.DesiredUnion `by_change`)."""
    return (os.environ.get("INGEST_WISHES_BY_CHANGE", "1") or "1").strip().lower() not in ("0", "false", "off", "no")


class IngestFeedServer:
    """Protocol + lifecycle; the transport (websockets) is passed in per connection,
    so the logic is testable without a real socket."""

    def __init__(self, *, secret: str, lease_s: float = fp.DEFAULT_LEASE_S,
                 epoch: Optional[int] = None,
                 monotonic: Callable[[], float] = time.monotonic,
                 on_delta: Optional[Callable[[fp.ChannelDelta], None]] = None,
                 status_extra: Optional[Callable[[], dict]] = None,
                 limits: fp.BufferLimits = fp.BufferLimits(),
                 data=None):
        self.secret = secret
        # A new epoch per boot: the web mirror resets on an epoch change (invariant 8).
        self.epoch = int(epoch if epoch is not None else time.time() * 1000)
        self._mono = monotonic
        self.union = fp.DesiredUnion(lease_s=lease_s, by_change=wishes_by_change_enabled())
        self._on_delta = on_delta or (lambda d: None)
        # The data plane (ingest_runtime.IngestRuntime) or None (heartbeat only).
        self._data = data
        if data is not None:
            data.attach(self)
        self._status_extra = status_extra or (lambda: {})
        self._limits = limits
        self.clients: dict[str, _Client] = {}
        self.counters = FeedCounters()
        self.started_mono = monotonic()
        self.closing = False
        self._conn_ids = itertools.count(1)
        self._bg: set = set()

    # -- desired-set changes --

    def _apply(self, delta: fp.ChannelDelta) -> None:
        if delta.is_empty():
            return
        self.counters.deltas_applied += 1
        try:
            self._on_delta(delta)
        except Exception as e:  # noqa: BLE001 - one bad delta must not drop the client
            log.warning("[ingest-feed] on_delta failed: %s", e)

    def expire(self) -> None:
        delta = self.union.expire(self._mono())
        if delta.released_clients:
            self.counters.leases_expired += len(delta.released_clients)
        self._apply(delta)

    # -- status --

    def status(self) -> dict:
        now = self._mono()
        return {
            "epoch": self.epoch,
            "uptime_s": round(now - self.started_mono, 1),
            "closing": self.closing,
            "clients": {cid: {"connected_s": round(now - c.connected_at, 1),
                              "batches_sent": c.batches_sent,
                              "pending": c.buffer.pending_size(),
                              "buffer": dict(c.buffer.counters)}
                        for cid, c in self.clients.items()},
            "union": {"clients": {k: {"gen": v["gen"], "connected": v["connected"]}
                                  for k, v in self.union.clients().items()},
                      "symbols": len(self.union.channels()),
                      "keys": len(self.union.keys()),
                      "tas_syms": len(self.union.tas_syms())},
            "counters": {k: v for k, v in vars(self.counters).items() if k != "extra"},
            **self._status_extra(),
        }

    def _wire_status(self) -> dict:
        # What every client sees in its batches: small, JSON-safe, no secrets.
        # `connect`: the Massive socket is up (the web side's "is ingest live?").
        return {"epoch": self.epoch,
                "connect": bool(self._data is not None and self._data.vendor_connected),
                "closing": self.closing, "clients": len(self.clients)}

    def _watermark(self, client) -> Optional[dict]:
        """The data plane's `ext.wm` for `client` (ingest_runtime.watermark_ext), or None. Never fatal."""
        fn = getattr(self._data, "watermark_ext", None) if self._data is not None else None
        if fn is None:
            return None
        try:
            return fn(client)
        except Exception as e:  # noqa: BLE001 - a watermark never costs the feed
            self.counters.extra["wm_errors"] = self.counters.extra.get("wm_errors", 0) + 1
            log.warning("[ingest-feed] watermark failed: %s: %s", type(e).__name__, e)
            return None

    def _data_call(self, name: str, *args) -> None:
        """One data-plane hook; its failure is logged and counted, never fatal."""
        if self._data is None:
            return
        try:
            getattr(self._data, name)(*args)
        except Exception as e:  # noqa: BLE001
            self.counters.extra["data_errors"] = self.counters.extra.get("data_errors", 0) + 1
            log.warning("[ingest-feed] data %s failed: %s: %s", name, type(e).__name__, e)

    # -- one connection --

    async def handle(self, conn) -> None:
        """Run one authenticated client connection to completion.

        `conn` needs: `await recv()`, `await send(bytes)`, `await close(code, reason)`.
        Never raises: every failure ends in a close with a reason and a counter.
        """
        self.counters.connections_total += 1
        client: Optional[_Client] = None
        sender: Optional[asyncio.Task] = None
        try:
            try:
                first = await asyncio.wait_for(conn.recv(), timeout=HELLO_TIMEOUT_S)
            except asyncio.TimeoutError:
                self.counters.hello_timeouts += 1
                await self._close(conn, CLOSE_POLICY, "hello timeout")
                return
            except _CLOSED_ERRORS:   # dropped before hello: nothing to clean up
                return
            if self.closing:
                await self._close(conn, CLOSE_GOING_AWAY, "stream-ingest shutting down")
                return
            try:
                hello = fp.decode(first)
                if not isinstance(hello, fp.Hello):
                    raise fp.MalformedMessage(f"first message must be hello, got {type(hello).__name__}")
                self._apply(self.union.hello(hello.client_id, hello.gen, self._mono()))
            except fp.ProtocolError as e:
                self.counters.protocol_closes += 1
                await self._close(conn, CLOSE_POLICY, f"{type(e).__name__}: {e}")
                return
            client = _Client(client_id=hello.client_id, conn=conn,
                             buffer=fp.CoalescingBuffer(self.epoch, self._limits),
                             connected_at=self._mono())
            # Register BEFORE closing a superseded connection: its handler's cleanup
            # then sees that it no longer owns the id and leaves the union alone
            # (closing first let that cleanup disconnect the NEW live client).
            old = self.clients.get(hello.client_id)
            self.clients[hello.client_id] = client
            if old is not None:
                self._spawn(self._close(old.conn, CLOSE_POLICY, "superseded by a newer connection"))
            client.buffer.set_status(self._wire_status())
            self._data_call("client_updated", client)
            sender = asyncio.create_task(self._send_loop(client))
            sender.add_done_callback(lambda t, c=client: self._sender_done(t, c))
            await self._recv_loop(client)
        except Exception as e:  # noqa: BLE001 - never let a handler error escape to websockets
            log.warning("[ingest-feed] handler error: %s: %s", type(e).__name__, e)
            await self._close(conn, CLOSE_INTERNAL, f"internal error: {type(e).__name__}")
        finally:
            if sender is not None:
                sender.cancel()
                try:
                    await sender
                except asyncio.CancelledError:
                    # The sender's own cancellation is expected; a cancellation of
                    # handle() itself must keep propagating.
                    task = asyncio.current_task()
                    if task is not None and task.cancelling():
                        raise
                except Exception:  # noqa: BLE001 - already reported by _sender_done
                    pass
            if client is not None:
                self._data_call("client_gone", client)
            if client is not None and self.clients.get(client.client_id) is client:
                del self.clients[client.client_id]
                if not self.closing and client.client_id in self.union.clients():
                    self._apply(self.union.disconnect(client.client_id, self._mono()))

    def _spawn(self, coro) -> None:
        task = asyncio.ensure_future(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    def _sender_done(self, task: asyncio.Task, client: _Client) -> None:
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            log.warning("[ingest-feed] send loop failed for %s: %s: %s",
                        client.client_id, type(exc).__name__, exc)
            self._spawn(self._close(client.conn, CLOSE_INTERNAL, f"send loop failed: {type(exc).__name__}"))

    async def _recv_loop(self, client: _Client) -> None:
        conn = client.conn
        while True:
            try:
                data = await conn.recv()
            except _CLOSED_ERRORS:
                return
            if self.clients.get(client.client_id) is not client:
                return   # superseded by a newer connection: it owns the client's set now
            try:
                msg = fp.decode(data)
                now = self._mono()
                if isinstance(msg, fp.Desired):
                    self.counters.desired_total += 1
                    self._apply(self.union.set_desired(client.client_id, msg, now))
                elif isinstance(msg, fp.Patch):
                    self.counters.patches_total += 1
                    self._apply(self.union.apply_patch(client.client_id, msg, now))
                else:
                    raise fp.MalformedMessage(f"unexpected {type(msg).__name__} from a client")
                held = client.buffer.pending_size()
                self._data_call("client_updated", client)
                client.desired_n += 1
                if client.buffer.pending_size() > held and snapshot_at_once_enabled():
                    client.fresh.set()
            except fp.ProtocolError as e:
                self.counters.protocol_closes += 1
                await self._close(conn, CLOSE_POLICY, f"{type(e).__name__}: {e}")
                return

    @staticmethod
    async def _snapshot_before(client: _Client, left_s: float) -> bool:
        """Wait for the batch tick, `left_s` away. True: a snapshot is in the buffer before it (`_Client.fresh`)."""
        if left_s <= 0:
            return False
        try:
            await asyncio.wait_for(client.fresh.wait(), timeout=left_s)
        except asyncio.TimeoutError:
            return False
        client.fresh.clear()
        return True

    async def _send_loop(self, client: _Client) -> None:
        last_status = self._mono()
        loop = asyncio.get_running_loop()
        while True:
            tick = loop.time() + BATCH_INTERVAL_S
            while await self._snapshot_before(client, tick - loop.time()):
                # only what is pending: no `before_flush`, so the quotes and the side feeds go out on the tick as ever
                self.counters.snapshots_at_once += 1
                if not await self.flush_client(client):
                    return
            now = self._mono()
            if now - last_status >= STATUS_INTERVAL_S:
                last_status = now
                client.buffer.set_status(self._wire_status())
            self._data_call("before_flush")
            if not await self.flush_client(client):
                return

    async def flush_client(self, client: _Client, timeout_s: Optional[float] = None) -> bool:
        """Send whatever is pending. False when the client was closed (stall/error)."""
        buf = client.buffer
        if buf.stalled:
            self.counters.stall_closes += 1
            await self._close(client.conn, CLOSE_TRY_AGAIN, f"stalled: {buf.stall_reason}")
            return False
        # the no-trade watermark BEFORE the drain: every bar it vouches for was routed into this buffer already
        wm = self._watermark(client)
        unmarked = buf.counters.get("rpc_unmarked", 0)
        batch = buf.drain()
        if buf.counters.get("rpc_unmarked", 0) > unmarked:
            log.warning("[ingest-feed] %s: %d bar(s) past the %d rest_post_close marks of one batch went unmarked "
                        "(rpc_unmarked=%d)", client.client_id, buf.counters["rpc_unmarked"] - unmarked,
                        fp.RPC_MAX_PER_BATCH, buf.counters["rpc_unmarked"])
        if batch is None:
            if wm is not None:
                self._data_call("watermark_unsent", client)
            return True
        if wm is not None:
            batch = dataclasses.replace(batch, ext={**(batch.ext or {}), "wm": wm})
        batch = stamp_batch(batch)
        try:
            await asyncio.wait_for(client.conn.send(fp.encode(batch)),
                                   timeout=SEND_TIMEOUT_S if timeout_s is None else timeout_s)
        except Exception as e:  # noqa: BLE001
            self.counters.send_errors += 1
            await self._close(client.conn, CLOSE_TRY_AGAIN, f"send failed: {type(e).__name__}")
            return False
        client.batches_sent += 1
        client.last_send_s = self._mono()
        return True

    async def _close(self, conn, code: int, reason: str) -> None:
        self.counters.last_close_reason = reason[:120]
        try:
            await conn.close(code, reason[:120])
        except Exception:  # noqa: BLE001
            pass

    async def shutdown(self, deadline_s: float = None) -> None:
        """SIGTERM: one final batch to each client, then close 1001, every client at
        once under ONE deadline (Railway drains for 15 s). A client that says hello
        after this starts is turned away with 1001 by handle()."""
        self.closing = True
        deadline_s = SHUTDOWN_DEADLINE_S if deadline_s is None else deadline_s

        async def final(client: _Client) -> None:
            client.buffer.set_status(self._wire_status())
            self._data_call("before_flush")
            try:
                await self.flush_client(client, timeout_s=FINAL_SEND_TIMEOUT_S)
            except Exception:  # noqa: BLE001
                pass
            await self._close(client.conn, CLOSE_GOING_AWAY, "stream-ingest shutting down")

        clients = list(self.clients.values())
        if clients:
            try:
                await asyncio.wait_for(asyncio.gather(*(final(c) for c in clients), return_exceptions=True),
                                       timeout=deadline_s)
            except asyncio.TimeoutError:
                log.warning("[ingest-feed] shutdown deadline hit with %d client(s) still closing", len(clients))
        self.clients.clear()
