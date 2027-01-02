"""stream-ingest: the market-data side of the service (ingest PR4b).

Wires three existing pieces together on the service's ONE asyncio loop:

    Massive socket --bar_stream._run_websocket--> ingest_core.apply_frame --on_bar-->
    BarBroadcaster (the same class the web pod runs) --publisher--> each feed client's
    CoalescingBuffer --IngestFeedServer--> web

Everything that touches the broadcaster runs on that loop: the reader, the feed
handlers, the trailing-flush timers, and the seed APPLY (only the REST fetch of a seed
runs on a worker thread). So frames reach the buffers in exactly the order the
broadcaster derived them, with no cross-thread hop (the cost that starved the in-web
reader in the first place).

What the web side asks for, and what it gets
--------------------------------------------
* `owners` (per-channel symbol sets, unioned over every client by DesiredUnion) are
  what this process subscribes upstream, as ONE bar_stream owner, "remote", whose
  channels for a symbol are the union's. bar_stream's own refcount does the rest.
  STREAM_SCOPED_CHANNELS means here what it means on web (same env var, same code).
  Every such symbol also holds broadcaster INTEREST, so its minute map (and so its
  last price) stays alive without a chart.
* `keys` (sym, key) are chart subscriptions. Each unioned key holds one v2 SINK
  subscriber in the broadcaster; every frame it derives for the key, older-t final
  corrections included, is offered to the buffer of every connected client that wants
  that key. The legacy older-t filter and the `rev` stamp are the web relay's job
  (feed_protocol.LegacyFilter / RevClock), so they survive an ingest restart.
* prices: `get_last_price` for every symbol a client holds, coalesced: a symbol that
  had an event is read once per batch tick, and only a changed quote is offered.
* NH/NL print counters, the volume push's aggregates and Time & Sales prints (PR4c):
  ingest_side_feeds.SideFeeds, fed from the same on_bar.

A client connection that is new, or that adds a key, is first given a SNAPSHOT of it:
the developing bucket plus every bucket that closed in the last
INGEST_SNAPSHOT_LOOKBACK_MIN minutes (default 15), finals included (PR3 review: a
stall drops pending finals, so the developing bucket alone is not enough).

A ticker that had a chart stays held for INGEST_CHART_KEEP_S after its last one closed (CHART_KEEP_S): going back to it is
not a cold start. With INGEST_HOLD_TOP the most traded tickers of the last session are held all day (HOLD_TOP): nor is a first
look at one of them.

Finality resets: when the broadcaster drops a symbol (`_clear_symbol`: its last
subscriber and interest left), every live buffer forgets that symbol's final
watermarks (`CoalescingBuffer.forget`), or a later resubscribe's non-finals would be
refused as stale.

Seeds (D8): a symbol that gains its first chart key is seeded from REST, and on EVERY
Massive connect (the first too: seeds may have landed during the deploy-handoff
grace) every chart symbol is re-seeded (the minutes the socket missed),
at most INGEST_SEED_WORKERS (default 4) fetches at a time. No seeds while the
connection is not requested: with no live data there is nothing to merge them into.

The Massive connection opens ONLY when all of these hold (break-before-make; never two
stocks sockets, INGEST-PROCESS-DESIGN "DECIDED 11-13"):
    STREAM_INGEST_CONNECT=1, vendor_socket_guard allows it (on Railway, or the local
    opt-in), and MASSIVE_API_KEY is set.
The owner flips STREAM_INGEST_CONNECT only AFTER the web pod has released its socket
(PR6 cutover, off-hours). Reconnects follow massive_reconnect.MaxConnLadder.

DEPLOY HANDOFF. Railway starts a new deployment while the old one still runs, and stops
the old one (SIGTERM; it closes its Massive socket first) only once the new one is
healthy. So the reader waits INGEST_CONNECT_GRACE_S (default 45 s) after boot before
its first connect: the old socket is closed and reaped by then (SIGTERM a moment after
the new health check passes, Massive's 10-30 s reap), and the two never overlap.

Contract with the web side (PR5): a chart key's symbol is always also held under an
owner with channels (the web pod's "bars" owner). A key without channels gets no
upstream subscription here and so no data; it is counted (keys_without_channels).
"""
from __future__ import annotations

import asyncio
import dataclasses
import itertools
import logging
import os
import pickle
import re
import socket
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional

from api.services import bar_broadcaster as bbm
from api.services import bar_stream
from api.services import feed_protocol as fp
from api.services import ingest_core
from api.services import ingest_side_feeds
from api.services import massive_reconnect

log = logging.getLogger("api.services.ingest_runtime")

#: The bar_stream owner every web client's channels are held under.
REMOTE_OWNER = "remote"
SNAPSHOT_LOOKBACK_MIN = float(os.environ.get("INGEST_SNAPSHOT_LOOKBACK_MIN", "15"))
#: (2026-12-11) A closed bucket built only from a seed's vendor REST minutes that ENDED this long before the client added
#: its key (in trade time: the symbol's high-water mark then) is not in that key's snapshot or re-offers: the client holds
#: it already, as the live AM sum (bar_broadcaster.snapshot_bars `skip_seeded_before_ms`).
SNAPSHOT_SKIP_SEEDED_LAG_MS = int(float(os.environ.get("INGEST_SNAPSHOT_SKIP_SEEDED_LAG_S", "45")) * 1000)


def snapshot_skip_seeded_enabled() -> bool:
    """Kill switch (default on): STREAM_SNAPSHOT_SKIP_SEEDED_ENABLED=0 sends every closed bucket again, as before. Read on
    each snapshot, so a variable set on the service takes effect without a deploy."""
    return (os.environ.get("STREAM_SNAPSHOT_SKIP_SEEDED_ENABLED", "1") or "1").strip().lower() not in ("0", "false", "off", "no")
# 16 (was 4): with coverage a charted symbol's open bucket waits for its seed, so after a
# vendor reconnect (every chart symbol at once) the seeds must not queue for tens of seconds.
SEED_WORKERS = max(1, int(os.environ.get("INGEST_SEED_WORKERS", "16")))
# How long a NEW symbol's partial developing bars wait for its first seed (see _seed_hold).
SEED_HOLD_S = float(os.environ.get("INGEST_SEED_HOLD_S", "3"))
#: Coverage: backoff (s) between seed attempts for a charted symbol whose seed failed (the
#: last step repeats), up to SEED_RETRY_MAX attempts (~1 h) while the chart stays open.
SEED_RETRY_S = (2.0, 5.0, 15.0, 30.0, 60.0)
SEED_RETRY_MAX = 64
#: Coverage: how long a seed waits for the symbol's first trade before fetching anyway, and
#: the allowance for the vendor's minute aggregates to include the newest trades.
SEED_WAIT_T_S = float(os.environ.get("INGEST_SEED_WAIT_T_S", "5"))
SEED_LAG_S = float(os.environ.get("INGEST_SEED_LAG_S", "1.0"))
#: T asked for again this soon after it was given up: trades of the old subscription may still wait here (bar_broadcaster._T_AGAIN_MS;
#: none waits longer than bar_stream.LINE_MAX_S)
T_AGAIN_S = 60.0
#: Coverage: a trades tape that does not yet hold the first live trade is asked again this often,
#: up to TAPE_RETRY_MAX times, before the slow seed backoff takes over.
TAPE_RETRY_S = 0.5
TAPE_RETRY_MAX = 10


def first_candle_at_once() -> bool:
    """⭐ (2026-12-30) A CHART'S FIRST LIVE CANDLE WAITS FOR NOTHING THAT IS HERE ALREADY. Kill switch (default on):
    INGEST_FIRST_CANDLE_AT_ONCE_ENABLED=0 waits as before.

    A member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current price and
    correct current candle". Measured on the live site in the session: 16 names an open watchlist held (their trades had been
    arriving for 12 s and more) had the running candle 1,075-1,115 ms after the connection stood on their FIRST chart, and
    9-23 ms after it on the second. Two waits, both for something this process already had:
      * SEED_LAG_S lets the vendor's tape take in the FIRST live trade before it is asked for what came before it. It was slept
        in full however long ago that trade was. It runs from that trade now (`_await_trades_flowing`); a name whose trades
        begin with its chart waits as before.
      * SEED_HOLD_S (2026-11-17) withheld every forming bar until the first seed landed, because a bar could then be built from
        the trades since the subscribe alone. Since 2026-11-23 the broadcaster derives no bucket that began before the trades
        did (`_derive`, Coverage): what it hands out is whole, and is sent. One it cannot hold whole still waits for the seed."""
    return (os.environ.get("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", "1") or "1").strip().lower() not in ("0", "false", "off", "no")


# ⭐ (2026-12-31) A TICKER OPENED FOR THE FIRST TIME IS ASKED FOR IN A PROCESS OF ITS OWN. Its seed is three requests to the
# vendor (the day's minutes, a one-row probe of the tape, the trades of the minute so far). Their TLS, HTTP, JSON and rows are
# Python, and in SEED_WORKERS threads of THIS process they held the GIL the tape is read with. Production, that afternoon: 73 ms
# of processor for one of them (0.56 of a core with one in 30 s, 0.75 with 79); with 60 and more around the start of a minute
# nine live prices in ten were up to 0.6 to 1 s old, with fewer than 15 up to 0.2 s. The child asks, reads and cuts
# (`_seed_child`); this loop sends it one line and is handed the rows.
#   * It hands over what `_fetch_seed` does, newest minute first and without those the minute map cannot keep (`seed_rows`).
#   * A vendor's error is that seed's error, retried as before. A child that died, or left one unanswered for
#     SEED_CHILD_LIMIT_S, is ended: what it had been asked is asked for by this process's threads, as before it, and a new one is
#     started beside them (nothing ever waits for a child to start). SEED_CHILD_LOSSES within a day: the threads, for that day.
#   * It lives below this process's priority (SEED_CHILD_NICE): on a busy machine the tape comes first.
#   * Off (the threads, rows as they come): INGEST_SEED_CHILD=0 and a restart.
SEED_CHILD_LIMIT_S = 60.0           # longer than the vendor client waits for a silent answer (massive._http: 15 + 40 s)
SEED_CHILD_LOSSES = 3
SEED_CHILD_NICE = 5


def seed_child_enabled() -> bool:
    return (os.environ.get("INGEST_SEED_CHILD", "1") or "1").strip().lower() not in ("0", "false", "off", "no")


def fetch_seed(fetch, probe, fetch_trades, sym: str, gap, fetched_at: int) -> tuple:
    """The three requests of one seed, one after the other: see `IngestRuntime._fetch_seed`."""
    bars = fetch(sym) or []
    if gap is None:
        return bars, None, fetched_at, None, True
    m0, b0 = gap
    prev = m0 - 60_000
    has_prev = any(int(b.get("t", -1)) // 60_000 * 60_000 == prev for b in bars)
    tape_from = m0 if has_prev else prev
    reaches = bool(probe(sym, b0))     # probed first: the tape then holds it all
    trades = list(fetch_trades(sym, tape_from, b0 + 1) or [])
    return bars, trades, fetched_at, tape_from, reaches


def seed_rows(sym: str, bars: list, fetched_at: int) -> list:
    """`bars` newest first, without the minutes the minute map cannot keep. It keeps _RETAIN_MS behind the newest minute it
    took and refuses anything older (bar_broadcaster `_accept_minute`), so of a day's rows given oldest first each one was
    taken, and thrown out again as the mark rose, with a scan of the whole map every time: 2 to 4 ms of the loop for a ticker
    without a live trade. Newest first the mark stands with the first row. The map, and what is sent, are the same."""
    rows = sorted(bars, key=lambda b: int(b["t"]), reverse=True)
    for b in rows:
        m = int(b["t"]) // 60_000 * 60_000
        # the newest minute it is sure to take: settled when it was asked for, and in a session this ticker has
        if m + 60_000 + bbm._SEED_SETTLE_MS <= fetched_at and bbm._session_minute_ok(sym.upper(), m):
            return [x for x in rows if int(x["t"]) // 60_000 * 60_000 >= m - bbm._RETAIN_MS]
    return rows


class SeedChildLost(RuntimeError):
    """The seeds' process is gone or did not answer: ask here."""


class SeedAskFailed(RuntimeError):
    """The vendor's error inside the child. `kind`: its type's name (its text can hold the request, and the request the key)."""

    def __init__(self, kind: str):
        super().__init__(kind)
        self.kind = kind


def _packed(what) -> bytes:
    body = pickle.dumps(what, protocol=5)
    return len(body).to_bytes(4, "big") + body


def _seed_child(sock, fns: tuple, workers: int) -> None:
    """CHILD PROCESS. It is asked (ident, ticker, gap, the clock when it was asked for) and answers (ident, True, what
    `fetch_seed` returns) or (ident, False, the error's type), each when it is ready, `workers` at a time. Its first word is
    its hello (0, True, None): what it needs is imported. It ends with its socket, so it never outlives its parent."""
    try:
        os.nice(SEED_CHILD_NICE)
    except (AttributeError, OSError):          # not a POSIX machine, or not allowed: it works as well without
        pass
    from api.services import log_redaction
    log_redaction.configure_process_logging("%(asctime)s %(levelname)s %(name)s %(message)s")
    fetch, fetch_trades, probe = fns
    if fetch is bbm._default_seed_fetcher:
        from api.services import bars_fetch    # noqa: F401 - seconds of imports, before the first ticker needs them
    say = threading.Lock()

    def answer(ident, sym, gap, fetched_at) -> None:
        try:
            bars, trades, fetched_at, tape_from, reaches = fetch_seed(fetch, probe, fetch_trades, sym, gap, fetched_at)
            said = _packed((ident, True, (seed_rows(sym, bars, fetched_at), trades, fetched_at, tape_from, reaches)))
        except Exception as e:  # noqa: BLE001 - this seed's error, never the child's
            said = _packed((ident, False, type(e).__name__))
        try:
            with say:
                sock.sendall(said)
        except OSError:                        # the parent is gone: the reader below ends this
            pass

    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="seed")
    with say:
        sock.sendall(_packed((0, True, None)))
    asked = sock.makefile("rb")
    try:
        while True:
            head = asked.read(4)
            if len(head) < 4:
                break
            pool.submit(answer, *pickle.loads(asked.read(int.from_bytes(head, "big"))))
    except (OSError, EOFError, pickle.UnpicklingError):
        pass
    os._exit(0)                                # requests still under way are nobody's any more


class SeedChild:
    """The one child the seeds are asked in, driven from the loop. `fns`: (minutes, trades, probe), pickled by name."""

    def __init__(self, fns: tuple, *, workers: int = SEED_WORKERS, limit_s: float = SEED_CHILD_LIMIT_S):
        self.fns, self.workers, self.limit_s = tuple(fns), int(workers), float(limit_s)
        self._ids = itertools.count(1)
        self._waiting: dict = {}                   # ident -> the future of who asked
        self._life: Optional[asyncio.Task] = None  # one child, from its start to its end
        self._writer = self._proc = None           # set while it can be asked / while it lives
        self._why: Optional[str] = None            # what it was ended for
        self._lost_at: deque = deque(maxlen=SEED_CHILD_LOSSES)
        self.counters = {"started": 0, "answers": 0, "errors": 0, "lost": 0}
        self._minute: list = [None, []]            # the minute being counted, and how long each answer in it took (ms)

    def ready(self) -> bool:
        """Can it be asked now? If not, one is started beside whatever the caller does instead."""
        if self._writer is not None:
            return True
        if self._life is None and not self.given_up():
            self._life = asyncio.get_running_loop().create_task(self._live())
        return False

    def given_up(self) -> bool:
        return len(self._lost_at) >= SEED_CHILD_LOSSES and time.monotonic() - self._lost_at[0] < 86_400

    async def ask(self, sym: str, gap, fetched_at: int) -> tuple:
        """`_fetch_seed`'s answer. Raises SeedAskFailed (the vendor's error) or SeedChildLost."""
        if self._writer is None:
            raise SeedChildLost("not there")
        t0, ident, fut = time.monotonic(), next(self._ids), asyncio.get_running_loop().create_future()
        self._waiting[ident] = fut
        try:
            self._writer.write(_packed((ident, sym, gap, fetched_at)))
            ok, said = await asyncio.wait_for(fut, self.limit_s)
        except asyncio.TimeoutError:
            self._kill(f"one ticker unanswered for {self.limit_s:.0f} s")
            raise SeedChildLost("no answer") from None
        finally:
            self._waiting.pop(ident, None)
        self.counters["answers"] += 1
        self._note((time.monotonic() - t0) * 1000)
        if not ok:
            self.counters["errors"] += 1
            raise SeedAskFailed(said)
        return said

    def _note(self, ms: float) -> None:
        """One log line for every minute with first looks in it (the vendor client's own line per request is off in there)."""
        minute = int(time.time() // 60)
        if self._minute[0] not in (None, minute) and self._minute[1]:
            took = sorted(self._minute[1])
            log.info("[stream-ingest] seeds asked by the child: %d in the minute, answered in %.0f ms (9 in 10: %.0f, most %.0f); "
                     "so far %d errors, %d lost", len(took), took[len(took) // 2], took[len(took) * 9 // 10], took[-1],
                     self.counters["errors"], self.counters["lost"])
            self._minute[1] = []
        self._minute[0] = minute
        self._minute[1].append(ms)

    def _spawn(self, there):
        import multiprocessing as mp
        proc = mp.get_context("spawn").Process(target=_seed_child, args=(there, self.fns, self.workers), daemon=True,
                                               name="ingest-seeds")
        proc.start()
        return proc

    async def _live(self) -> None:
        loop, writer = asyncio.get_running_loop(), None
        self._why = None
        try:
            ours, there = socket.socketpair()
            try:
                self._proc = await loop.run_in_executor(None, self._spawn, there)
            except BaseException:
                ours.close()
                raise
            finally:
                there.close()                      # (the child has its own: when it ends, this pair does)
            reader, writer = await asyncio.open_connection(sock=ours)

            async def word():
                return pickle.loads(await reader.readexactly(int.from_bytes(await reader.readexactly(4), "big")))
            await asyncio.wait_for(word(), self.limit_s)       # its hello
            self.counters["started"] += 1
            self._writer = writer
            while True:
                ident, ok, said = await word()
                fut = self._waiting.get(ident)
                if fut is not None and not fut.done():
                    fut.set_result((ok, said))
        except asyncio.CancelledError:             # `end`: nobody is told, nothing is counted
            self._why = "ended"
            raise
        except Exception as e:  # noqa: BLE001 - whatever it is, this child is done with
            why = self._why = self._why or type(e).__name__
            self.counters["lost"] += 1
            self._lost_at.append(time.monotonic())
            log.warning("[stream-ingest] the seeds' process is lost (%s), %d were waiting: this process's threads ask%s", why,
                        len(self._waiting), " for the rest of the day" if self.given_up() else " until the next one is up")
        finally:
            self._writer = self._life = None
            self._kill("ended")
            if writer is not None:
                writer.close()
            for fut in list(self._waiting.values()):
                if not fut.done():
                    fut.set_exception(SeedChildLost(self._why))

    def _kill(self, why: str) -> None:
        self._why = self._why or why
        proc, self._proc = self._proc, None
        if proc is not None:
            try:
                proc.kill()
            except Exception:  # noqa: BLE001 - never started, or gone already
                pass

    def end(self) -> None:
        """No more seeds (SIGTERM)."""
        if self._life is not None:
            self._life.cancel()
        self._kill("ended")


#: ⭐ (2026-12-30) A TICKER SOMEBODY HAD ON A CHART STAYS ON THE TAPE for CHART_KEEP_S after its last chart closed
#: (INGEST_CHART_KEEP_S, default 30 minutes; 0: dropped with the chart, as before). A ticker nobody else holds lost its trades
#: with the chart, so going back to it was a cold start again: the first trade, SEED_LAG_S, the vendor's answer (1.2 to 4.4 s for
#: 45 of 80 well-known ETFs, live site, 12-30). Kept, its candles go on being built here and the chart finds them.
#: At most CHART_KEEP_MAX tickers without a chart are kept (INGEST_CHART_KEEP_MAX, default 500): the one whose last chart closed
#: longest ago goes first. They are held like any pod's wish, by a client of the union that is this process itself (KEEP_CLIENT),
#: brought up to date once per CHART_KEEP_EVERY_S (with whole lists one change of the union cost ~4 ms, as much as a chart's own).
CHART_KEEP_S = float(os.environ.get("INGEST_CHART_KEEP_S", "1800"))
#: ⭐ (2026-12-31) WHILE TRADES WAIT, WHAT THEY CHANGE IS TOLD LESS OFTEN. Every chart server is told 20 times a second which candles
#: and prices changed. With more trades than one core can take in, that telling is most of the work and the trades wait for it: at
#: 14:50 ET and at the close that day a live price was up to 12.8 s old. So from one telling to the next it is as long as the oldest
#: frame has waited (bar_stream READ FIRST), and this long at most (`_in_steps`). Nothing waits: 50 ms, as ever.
#: INGEST_BURST_STEP_MS=0 (and a restart of stream-ingest): always 50 ms, as before.
BURST_STEP_MS = int(os.environ.get("INGEST_BURST_STEP_MS", "250"))
CHART_KEEP_MAX = int(os.environ.get("INGEST_CHART_KEEP_MAX", "500"))
CHART_KEEP_EVERY_S = 1.0
KEEP_CLIENT = "stream-ingest-keep"
KEEP_OWNER = "keep"
#: ⭐ (2026-12-30) A CLASS SHARE HAS TWO SPELLINGS: the app's BRK-B, the vendor's BRK.B. Every REST read translates it
#: (massive.to_polygon_symbol); this feed did not. Asked for as the app spells it, a name was subscribed as one the vendor does
#: not know, so its charts had no live candle and its lists no live price at all (live site, 12-30: 14 tickers, BRK-B, HEI-A,
#: BF-B among them; BRK.B answered at once). The vendor is asked under its own spelling, and what it sends goes to every spelling
#: somebody asked for. INGEST_CLASS_SHARES_ENABLED=0: as before.
CLASS_SHARES_ON = (os.environ.get("INGEST_CLASS_SHARES_ENABLED", "1") or "1").strip().lower() not in ("0", "false", "off", "no")
_CLASS_SHARE = re.compile(r"[A-Z]{1,5}-[A-Z]")


def vendor_spelling(sym: str) -> str:
    """`sym` as the vendor's feed spells it: BRK-B -> BRK.B. Any other name (BTC-USD too) is itself."""
    return sym.replace("-", ".") if CLASS_SHARES_ON and _CLASS_SHARE.fullmatch(sym) else sym


#: ⭐ (2026-12-30) THE MOST TRADED TICKERS ARE ON THE TAPE ALL DAY, ETFs included: the HOLD_TOP with the most dollars traded in the
#: last closed session (INGEST_HOLD_TOP=2500 switches it on; 0, the default: none), from the vendor's own day list, one request a day.
#: A ticker's trades run only while a list or a chart holds it, so the first chart of one nobody held was a cold start: 61 of 80
#: well-known ETFs, 1.2 to 4.4 s for their running candle or none at all (live site, 12-30). Most of the 2,500 are held by the
#: members' lists anyway (~3,600 tickers in the session): it adds about 1,200, the least traded of them.
#: A newer list is taken while the market sleeps (20:00 to 04:00 ET); at a start there is none yet, and it is taken at once.
#: Only a process that opens the vendor's socket holds any. Held by KEEP_CLIENT, under an owner of its own.
HOLD_TOP = int(os.environ.get("INGEST_HOLD_TOP", "0") or "0")
HOLD_OWNER = "hold"
#: The day list is asked again at most this often while it is missing.
HOLD_RETRY_S = 600.0
#: THE FUSE: after HOLD_LATE_MINUTES minutes in a row in which one trade in ten was handled more than HOLD_LATE_MS after it
#: happened (a normal day: 100 to 250 ms), the held tickers are let go until the next session's list. No restart is needed for
#: it: that would cut every member's candles. Judged by bar_stream's own minute count, and only with this many trades in it.
HOLD_LATE_MS, HOLD_LATE_MINUTES, HOLD_LATE_TRADES = 1000, 2, 1000
_HOLDABLE = re.compile(r"[A-Z]{1,5}(?:-[A-Z])?")


def most_traded(day_list: dict, n: int) -> list:
    """The `n` tickers of a day list ({vendor ticker: {"c", "v", ...}}) with the most dollars traded, most first, as the app
    spells them. A row without a price or a volume, and a name no chart asks this feed for (a warrant, a unit), is left out."""
    from api.services.vendor_symbols import app_symbol
    rows = []
    for name, r in day_list.items():
        sym, c, v = app_symbol(name), r.get("c"), r.get("v")
        if sym and _HOLDABLE.fullmatch(sym) and c and v and c > 0 and v > 0:
            rows.append((-c * v, sym))
    return [s for _, s in sorted(rows)[:max(0, n)]]


def _default_day_fetcher(day_iso: str) -> dict:
    from api.services import massive
    return massive.get_grouped_daily_ohlcv(day_iso)


def _market_sleeps(now_ms: int) -> bool:
    """20:00 to 04:00 in New York."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return not 4 <= datetime.fromtimestamp(now_ms / 1000.0, ZoneInfo("America/New_York")).hour < 20


#: Seconds after boot before the first Massive connect (see DEPLOY HANDOFF).
CONNECT_GRACE_S = float(os.environ.get("INGEST_CONNECT_GRACE_S", "45"))
#: Ingest buffers hold a connect-time snapshot (~16 bars per 1m key) on top of the
#: live flow, so they get more pending-bar room than feed_protocol's default.
BUFFER_LIMITS = fp.BufferLimits(max_pending_bars=65536)

# ⭐ THE NO-TRADE WATERMARK (2026-12-08, perf/stream-no-trade-watermark). The server's `verified_through` for a quiet
# name (bars_live_store.proven_through_s: through `now - LIVE_LATE_S`, never past the market's watermark, within one
# vendor epoch) reached the browser only in an /api/bars answer, so a warm click on a quiet name always asked
# (40-90 ms). This is the SAME statement delivered on the bars stream instead: per client, per chart key,
#     "every AM the vendor socket delivered for SYM since `since` has been routed into your buffer, and the vendor
#      epoch `e` has been unbroken since; nothing newer than `m` is claimed"
# with m = the minute boundary at or before min(the market watermark's minute end, now - WM_LATE_S). It rides
# `ext.wm` (feed_protocol's opaque extension: no deploy order) and stream-edge turns it into the SSE `through` event.
# WHY IT HOLDS: an AM for `sym` reaches the broadcaster only while `sym` is in bar_stream._active (ingest_core: the
# universe wildcard forwards only active symbols), the broadcaster routes it synchronously, on this loop, to every
# client whose view holds the key (_publish), and every AM is a FINAL frame of its bucket. So a key's stamp exists only
# while (sym, key) holds a sink here, sym is active and the client's view holds the key; it is taken at the first
# watermark computation where all three hold (never earlier than the truth) and dropped AT ONCE when any stops
# (a removed key, a cleared symbol, a superseded or gone client), and every stamp of an older vendor epoch is void.
# `n` echoes how many desired messages this connection has applied, so the edge can refuse a stamp the ingest took
# before it applied the edge's latest re-add of that key (feed_client / remote_broadcaster: no cross-pod clock compare).
# OFF unless INGEST_NO_TRADE_WATERMARK=1 (and only with the universe AM.* feed): off, no batch carries `ext.wm`.
WM_ENV = "INGEST_NO_TRADE_WATERMARK"
#: The quiet-name margin: bars_live_store.LIVE_LATE_S (same variable, same default; a rail pins the two), never below 30 s.
WM_LATE_S = max(30.0, float(os.environ.get("BARS_LIVE_LATE_S", "30")))
#: How often a client's watermark is recomputed (and sent when it changed).
WM_EVERY_S = 1.0
#: (review N1) `m` stays this far short of now - WM_LATE_S: at the exact boundary instant the statement waits one more second.
WM_GUARD_MS = 1000
#: (review B1) The vendor's grouped-daily list is asked again at most this often while the needed session's is missing.
WM_GROUPED_RETRY_S = 600.0


def watermark_enabled() -> bool:
    return os.environ.get(WM_ENV, "0").strip() == "1"


def last_closed_session(now_ms: int) -> Optional[str]:
    """ISO date of the newest NYSE session whose regular close (16:00 ET, 13:00 on an early close) is past at `now_ms`."""
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD, NYSE_HOLIDAYS_YYYYMMDD
    now = datetime.fromtimestamp(now_ms / 1000.0, ZoneInfo("America/New_York"))
    d = now.date()
    for _ in range(15):
        ymd = int(d.strftime("%Y%m%d"))
        if d.weekday() < 5 and ymd not in NYSE_HOLIDAYS_YYYYMMDD:
            close_h = 13 if ymd in NYSE_EARLY_CLOSES_YYYYMMDD else 16
            if d < now.date() or (now.hour, now.minute) >= (close_h, 0):
                return d.isoformat()
        d -= timedelta(days=1)
    return None


def _default_grouped_fetcher(day_iso: str) -> dict:
    from api.services import massive
    return massive.get_grouped_daily_closes(day_iso)


def wm_through_ms(watermark_ms: int, now_ms: int, late_s: float = WM_LATE_S) -> Optional[int]:
    """The `m` a watermark may claim: the minute boundary at or before the EARLIER of the market watermark's minute end
    (`watermark_ms` is the newest AM minute's START) and now - late_s. None without a watermark."""
    if not watermark_ms or watermark_ms <= 0:
        return None
    bound = min(int(watermark_ms) + 60_000, int(now_ms) - int(late_s * 1000) - WM_GUARD_MS)
    return bound // 60_000 * 60_000


_stallwatch_started = False


def connect_requested() -> bool:
    return os.environ.get("STREAM_INGEST_CONNECT", "0") == "1"


def connect_decision() -> tuple[bool, str]:
    """(open the Massive socket?, why not). All three gates, in this order."""
    if not connect_requested():
        return False, "STREAM_INGEST_CONNECT is not 1"
    from api.services import vendor_socket_guard
    ok, reason = vendor_socket_guard.may_open("massive-bars")
    if not ok:
        return False, reason
    from api.services import massive_adapter
    if not massive_adapter.is_configured():
        return False, "MASSIVE_API_KEY is not set"
    return True, ""


class _Sink:
    """The one v2 subscriber object every unioned key holds in the broadcaster."""
    __slots__ = ()

    def __repr__(self) -> str:   # pragma: no cover - debugging aid
        return "<ingest sink>"


class IngestRuntime:
    def __init__(self, *, broadcaster_kw: Optional[dict] = None,
                 seed_fetcher: Optional[Callable[[str], list]] = None,
                 trades_fetcher: Optional[Callable[[str, int, int], list]] = None,
                 tape_probe: Optional[Callable[[str, int], bool]] = None,
                 seeding: Optional[bool] = None,
                 policy: Optional[massive_reconnect.MaxConnLadder] = None,
                 snapshot_lookback_ms: Optional[int] = None,
                 grouped_fetcher: Optional[Callable[[str], dict]] = _default_grouped_fetcher,
                 day_fetcher: Callable[[str], dict] = _default_day_fetcher):
        self.sink = _Sink()
        # Upstream subscriptions follow the union, not the broadcaster's refcount, so
        # its first-subscribe hook is a no-op; its last-unsubscribe hook is the
        # finality reset. `broadcaster_kw`: test seams (clock_ms, scheduler).
        self.bc = bbm.BarBroadcaster(on_first_subscribe=lambda sym: None,
                                     on_last_unsubscribe=self._symbol_cleared,
                                     publisher=self._publish, **(broadcaster_kw or {}))
        self._fetch = seed_fetcher or bbm._default_seed_fetcher
        # coverage: the vendor's trades of a gap [M, B) as [(t ms, price, size, conditions)]
        self._fetch_trades = trades_fetcher or bbm._default_trades_fetcher
        self._tape_probe = tape_probe or bbm._default_tape_probe
        # the vendor's own three, asked in a process of their own (SEED_CHILD); a caller's own readers are asked here
        self._seeds_child: Optional[SeedChild] = None
        if seed_fetcher is None and trades_fetcher is None and tape_probe is None and seed_child_enabled():
            self._seeds_child = SeedChild((self._fetch, self._fetch_trades, self._tape_probe))
        self._flow_events: dict = {}             # sym -> asyncio.Event set by its first trade
        # Seeds only when the socket will really open (no live data = nothing to merge into).
        self.seeding = connect_decision()[0] if seeding is None else bool(seeding)
        self.policy = policy or massive_reconnect.MaxConnLadder()
        self.policy.on_connected = self._on_vendor_connected
        self.lookback_ms = int((SNAPSHOT_LOOKBACK_MIN if snapshot_lookback_ms is None
                                else snapshot_lookback_ms / 60_000) * 60_000)
        self.server = None
        self.side = ingest_side_feeds.SideFeeds(
            monotonic=lambda: self.server._mono() if self.server is not None else time.monotonic(),
            wall_ms=lambda: self.bc._clock_ms())          # the broadcaster's clock (a test seam)
        # what this process holds, mirroring the union
        self._interest: set = set()              # symbols holding broadcaster interest
        self._keys: set = set()                  # (sym, key) holding a sink
        self._charted: dict = {}                 # sym -> how many keys of `_keys` it has
        self._check_next = 0.0                   # when `_check_wishes` looks again
        # routing: who gets what (connected clients only; a leased client has no buffer)
        self._routes: dict = {}                  # client_id -> _Client
        self._key_routes: dict = {}              # (sym, key) -> [client]
        self._sym_routes: dict = {}              # sym -> [client]
        self._client_view: dict = {}             # client_id -> (keys, syms) already snapshotted
        self._added_ref: dict = {}               # (client_id, sym, key) -> the symbol's trade-time mark when it was added
        self._resuming: set = set()              # client_ids whose connection has not applied its first `desired` yet
        self._price_dirty: set = set()
        self._told_ms = 0.0                      # when it was told last (`_in_steps`)
        self._price_sent: dict = {}              # (client_id, sym) -> last price dict offered
        self._pool: Optional[ThreadPoolExecutor] = None
        self._seed_sem: Optional[asyncio.Semaphore] = None
        self._seed_tasks: set = set()
        # sym -> monotonic s its FIRST seed was scheduled. Until that seed lands, the
        # symbol's developing bars are partial (only the trades since the subscribe),
        # and a client that takes a partial bucket as its first authoritative frame
        # locks its open (liveBarMerge I2): the owner's wrong first candle. So its
        # NON-final bars are held, and `_reoffer` sends the seeded bucket. Bounded by
        # SEED_HOLD_S so a slow or failed seed never blanks the live candle.
        self._seed_hold: dict = {}
        self._first_seed: set = set()            # first seed scheduled, not finished
        self._seed_gen: dict = {}                # sym -> bumped each time T restarts (stale-seed guard)
        self._seed_attempts: dict = {}           # sym -> retries spent since its last T restart
        self._t_left: dict = {}                  # sym -> the second its T was given up (T_AGAIN_S)
        self._tape_attempts: dict = {}           # sym -> quick re-asks while the tape lags B
        # tickers kept on the tape after their last chart (CHART_KEEP_S): sym -> [channels, None while a chart shows it, else
        # the second its last chart closed]; `_keep_held`: what KEEP_CLIENT holds in the union now
        self._kept: dict = {}
        self._keep_held: dict = {}
        self._keep_next = 0.0
        # the most traded tickers (HOLD_TOP): {sym: channels} of session `_hold_day`; `_hold_sent`: what the union has of it
        self._hold: dict = {}
        self._hold_sent: dict = self._hold
        self._hold_day: Optional[str] = None
        self._hold_tried: Optional[tuple] = None
        self._hold_busy = False
        self._hold_minute, self._hold_late = None, 0
        self._day_fetcher = day_fetcher
        # names with a dot at the vendor: its spelling -> {the spelling asked for: channels} (see `vendor_spelling`)
        self._asked_as: dict = {}
        self._reader: Optional[asyncio.Task] = None
        self._grace_until: Optional[float] = None
        # the no-trade watermark (WM_ENV): (cid, sym, key) -> (vendor epoch ms, since ms); cid -> (mono s, n, sig)
        self._wm_since: dict = {}
        self._wm_last: dict = {}
        self.wm_counters = {"sent": 0, "stamps": 0, "dropped": 0, "voided_epoch": 0, "voided_down": 0,
                            "wm_late": 0, "refused_spelling": 0, "dropped_held": 0, "dropped_invalid": 0,
                            "refused_carry": 0, "grouped_loads": 0, "grouped_empty": 0, "grouped_errors": 0}
        #: (vendor epoch, the newest `m` any statement of that epoch claimed): an AM for a minute it covered is LATE
        self._wm_m_sent: Optional[tuple] = None
        #: (review B1, carry) proof that the VENDOR carries a name: (a) the symbols this vendor epoch has routed an AM
        #: under, exactly as spelled: (epoch, set); (b) the vendor's grouped-daily list of the last closed session:
        #: (session ISO, frozenset) once loaded. `grouped_fetcher(day_iso) -> {TICKER: close}`: massive's own reader.
        self._wm_am_seen: tuple = (None, set())
        self._wm_grouped: tuple = (None, frozenset())
        self._wm_grouped_busy = False
        self._wm_grouped_tried: Optional[tuple] = None
        self._wm_grouped_fetcher = grouped_fetcher
        self._wm_route_ok: dict = {}
        self.counters = {"bars_routed": 0, "bars_unrouted": 0, "bars_superseded": 0,
                         "prices_offered": 0, "snapshot_bars": 0, "snapshots": 0, "snapshot_seeded_skipped": 0,
                         "forgets": 0, "seeds_started": 0, "seeds_applied": 0,
                         "seed_errors": 0, "reseeds": 0, "upstream_changes": 0,
                         "bars_invalid": 0, "prices_invalid": 0, "keys_without_channels": 0,
                         "seed_reoffers": 0, "bars_held_for_seed": 0, "seed_hold_expired": 0,
                         "seeds_superseded": 0, "seeds_empty": 0, "seed_retries": 0,
                         "seed_retry_exhausted": 0, "reseeds_on_flow": 0,
                         "seeds_before_flow": 0, "seed_tape_behind": 0,
                         "seeds_asked_again": 0, "wish_checks": 0, "wish_checks_failed": 0, "charts_kept": 0, "charts_kept_expired": 0, "charts_kept_over": 0,
                         "hold_loads": 0, "hold_empty": 0, "hold_errors": 0, "hold_let_go": 0}

    def attach(self, server) -> None:
        self.server = server
        # (2026-12-21) a minute-frame repair reads the symbols members' live charts hold FIRST, so its patches reach the
        # names they look at first (minute_frame_publisher "...AND PUBLISHES IT AS IT PROVES IT"). Read off the loop:
        # a copy, and a set that changed while copied is no order (the publisher catches it), never a lost repair.
        from api.services import minute_frame_publisher as _mfp
        _mfp.set_interest(lambda: tuple(self._interest))

    # ── control plane: the union changed ─────────────────────────────────────

    def on_delta(self, delta: fp.ChannelDelta) -> None:
        union = self.server.union
        chans = union.held()
        # 1) additions first, so a symbol moving from one hold to another is never
        #    dropped (and its finality reset) in between
        for sym in sorted(delta.subscribe):
            self._upstream(sym, chans.get(sym))
            if chans.get(sym) and sym not in self._interest:
                self._interest.add(sym)
                self.bc.add_interest([sym])
        new_syms = set()
        for sym, key in sorted(delta.keys_added):
            if (sym, key) in self._keys:
                continue
            if not chans.get(sym):
                self.counters["keys_without_channels"] += 1
                log.warning("[stream-ingest] chart key %s/%s has no upstream channels: it gets no data", sym, key)
            tf, sess = fp.KEY_SPEC[key]
            self.bc.subscribe_sink(sym, tf, self.sink, sess)
            self._keys.add((sym, key))
            n = self._charted[sym] = self._charted.get(sym, 0) + 1
            if n == 1:                               # its first chart
                new_syms.add(sym)
        # 2) removals
        for sym, key in sorted(delta.keys_removed):
            if (sym, key) not in self._keys:
                continue
            tf, sess = fp.KEY_SPEC[key]
            self._keys.discard((sym, key))
            n = self._charted.pop(sym, 1) - 1
            if n > 0:
                self._charted[sym] = n
            self._wm_drop((cid, sym, key) for cid in self._routes)
            self.bc.unsubscribe(sym, tf, self.sink, sess)
        for sym in sorted(delta.unsubscribe):
            self._upstream(sym, chans.get(sym))
            if not chans.get(sym) and sym in self._interest:
                self._interest.discard(sym)
                self.bc.remove_interest([sym])
        # 3) T (re)starting: the minute map holds none of the trades from before it, so a
        #    seed from an earlier chart today no longer covers the developing minute. ⛔ Owner
        #    2026-11-23: SPY/QQQ/IWM stay wanted all day via the volume owner (AM+A, no T); a
        #    reopened chart got begin_seed "already seeded today", no seed and no hold, and the
        #    forming candle opened at the first trade after the switch (a flat dash). Forget
        #    the seed; a symbol with a chart key gets a fresh one, held like a new symbol's.
        #    The failed-seed retry gate is kept (a thin name is not re-fetched on every reopen),
        #    and the seed generation moves on so a seed still in flight from before T stopped
        #    can neither release this hold nor end it early (its fetch predates the restart).
        t_started = {s for s, ch in delta.subscribe.items() if "T" in ch}
        charted = self._charted.keys()
        now = self._now()
        self._t_left.update((s, now) for s, ch in delta.unsubscribe.items() if "T" in ch)
        for sym in sorted(t_started):
            left = self._t_left.pop(sym, None)
            self._restart_coverage(sym, forget_failure=False, again=left is not None and now - left < T_AGAIN_S)
            if sym in charted and self.seeding:
                self._seed_hold[sym] = self._now()     # a fresh hold, not an older seed's
        for sym in sorted(new_syms | (t_started & charted)):
            self._schedule_seed(sym, first=True)
        if CHART_KEEP_S > 0:
            self._note_charts({s for s, _ in delta.keys_added}, {s for s, _ in delta.keys_removed}, charted, chans)
        self.side.sync(union)        # lease expiry may have released seeds / volume symbols

    # ── a chart's ticker stays on the tape for a while (CHART_KEEP_S) ─────────

    def _note_charts(self, opened: set, closed: set, charted: set, chans: dict) -> None:
        """Which tickers have a chart, and since when one has none. Only notes it: `_keep_charts` holds them."""
        now = self._now()
        for sym in opened & charted:
            ch = chans.get(sym)
            if ch:                                   # exactly what the union holds for it now: keeping never adds a channel
                self._kept[sym] = [frozenset(ch), None]
        for sym in closed - charted:
            if sym in self._kept:
                self._kept[sym][1] = now

    def _keep_charts(self) -> None:
        """Bring KEEP_CLIENT's wish up to date (at most once per CHART_KEEP_EVERY_S): the tickers with a chart, so that the tape
        never lets go of one between its last chart and the next, those whose last chart closed less than CHART_KEEP_S ago, and
        the most traded ones (HOLD_TOP)."""
        now = self._now()
        if self.server is None or now < self._keep_next:
            return
        self._keep_next = now + CHART_KEEP_EVERY_S
        self._hold_fuse()
        self._hold_refresh(now)
        for sym in [s for s, (_, t) in self._kept.items() if t is not None and now - t >= CHART_KEEP_S]:
            del self._kept[sym]
            self.counters["charts_kept_expired"] += 1
        idle = sorted((t, s) for s, (_, t) in self._kept.items() if t is not None)
        for _, sym in idle[:max(0, len(idle) - CHART_KEEP_MAX)]:
            del self._kept[sym]
            self.counters["charts_kept_over"] += 1
        want, hold = {s: ch for s, (ch, _) in self._kept.items()}, self._hold
        if want == self._keep_held and hold is self._hold_sent:
            return
        union = self.server.union
        if KEEP_CLIENT not in union.clients():
            union.hello(KEEP_CLIENT, 1, now)
        self.counters["charts_kept"] += len(want.keys() - self._keep_held.keys())
        self._keep_held, self._hold_sent = want, hold
        self.server._apply(union.set_desired(KEEP_CLIENT, fp.Desired(gen=1, owners={KEEP_OWNER: want, HOLD_OWNER: hold}), now))

    def _hold_fuse(self) -> None:
        """Let the held tickers go when the feed falls behind (HOLD_LATE_MS)."""
        if not self._hold:
            return
        st = bar_stream._ingest_status()
        if st["minute_start"] == self._hold_minute:
            return
        self._hold_minute = st["minute_start"]
        lag = st["last_minute"]["trade_lag_ms"]
        self._hold_late = self._hold_late + 1 if lag["n"] >= HOLD_LATE_TRADES and lag["p90"] > HOLD_LATE_MS else 0
        if self._hold_late >= HOLD_LATE_MINUTES:
            self.counters["hold_let_go"] += 1
            log.warning("[stream-ingest] one trade in ten is %d ms late: the %d most traded tickers are let go until the next "
                        "session's list", lag["p90"], len(self._hold))
            self._hold, self._hold_late = {}, 0

    def _hold_refresh(self, now: float) -> None:
        """Take the newest closed session's list of the most traded tickers when it is time to (HOLD_TOP), off the loop."""
        if HOLD_TOP <= 0 or self._hold_busy or not connect_requested():
            return
        now_ms = int(self.bc._clock_ms())
        day = last_closed_session(now_ms)
        if day is None or day == self._hold_day or (self._hold_day is not None and not _market_sleeps(now_ms)):
            return
        if self._hold_tried is not None and self._hold_tried[0] == day and now - self._hold_tried[1] < HOLD_RETRY_S:
            return
        self._hold_tried = (day, now)
        self._hold_busy = True

        def run():
            try:
                top = most_traded(self._day_fetcher(day) or {}, HOLD_TOP)
                if top and 2 * len(top) >= HOLD_TOP:             # (a list half its size is not the day's yet)
                    self._hold_day, self._hold = day, dict.fromkeys(top, bar_stream.CHANNELS_FULL)
                    self.counters["hold_loads"] += 1
                    log.info("[stream-ingest] the %d most traded tickers of %s are held (last one: %s)", len(top), day, top[-1])
                else:
                    self.counters["hold_empty"] += 1
                    log.warning("[stream-ingest] day list of %s has %d of %d tickers: what is held stays", day, len(top), HOLD_TOP)
            except Exception as e:  # noqa: BLE001 - no list: what is held stays, and it is asked for again
                self.counters["hold_errors"] += 1
                log.warning("[stream-ingest] day list of %s failed: %s", day, type(e).__name__)
            finally:
                self._hold_busy = False
        threading.Thread(target=run, daemon=True, name="ingest-hold").start()

    def _upstream(self, sym: str, want) -> None:
        self.counters["upstream_changes"] += 1
        name = vendor_spelling(sym)
        if "." in name:                              # BRK.B may be asked for as BRK-B, as BRK.B, or as both
            asked = self._asked_as.setdefault(name, {})
            asked.pop(sym, None)
            if want:
                asked[sym] = frozenset(want)
            want = frozenset().union(*asked.values())
            if not asked:
                del self._asked_as[name]
        if want:
            bar_stream.subscribe_symbols([name], owner=REMOTE_OWNER, channels=want)
        else:
            bar_stream.unsubscribe_symbols([name], owner=REMOTE_OWNER)

    def _symbol_cleared(self, sym: str) -> None:
        """BarBroadcaster dropped `sym` (minute map + hwm): finality starts over."""
        self.counters["forgets"] += 1
        self._wm_drop((cid, sym, key) for cid in self._routes for key in fp.KEY_SPEC)
        self._seed_attempts.pop(sym, None)
        self._tape_attempts.pop(sym, None)
        self._flow_events.pop(sym, None)
        for client in list(self._routes.values()):
            client.buffer.forget(sym)
        for cid in self._routes:
            self._price_sent.pop((cid, sym), None)

    # ── control plane: one client's own set changed (or it just connected) ────

    def client_updated(self, client) -> None:
        """After hello / desired / patch of `client` (a connected _Client): route it,
        and snapshot whatever it holds that its buffer has not been given yet."""
        cid = client.client_id
        union = self.server.union
        keys = union.client_keys(cid)
        syms = union.client_syms(cid)
        fresh = self._routes.get(cid) is not client
        if fresh:
            self._routes[cid] = client
            self._client_view[cid] = (frozenset(), frozenset())   # a fresh buffer
            self._wm_forget(lambda c, s, k: c == cid)
            self._wm_last.pop(cid, None)
            for k in [k for k in self._price_sent if k[0] == cid]:
                del self._price_sent[k]
            for k in [k for k in self._added_ref if k[0] == cid]:
                del self._added_ref[k]
            self._resuming.add(cid)
        # ⛔ (2026-12-11 review) RESUMED KEYS ARE NEVER SKIPPED. A key this connection holds from its hello (the leased set
        # of a reconnect to this process) or from its FIRST `desired` (feed_client sends the pod's whole set right after
        # hello: a reconnect, to this process or to a NEW one after a deploy, crash or failover) is a key the pod already
        # desired before. Its mirror was reset with the new epoch, and a new process's minute map is all seeded, so the
        # skip would drop every bucket that closed while ingest was away. Only a key a LATER `desired` / patch adds is a
        # browser's new subscription: that one skips the old seeded-only finals (`_added_ref`). When unsure, not skipped:
        # this needs nothing from feed_client, so any mix of versions is safe.
        resumed = cid in self._resuming
        if not fresh:
            self._resuming.discard(cid)   # the first call after hello is the connection's first `desired`
        old_keys, old_syms = self._client_view[cid]
        self._client_view[cid] = (keys, syms)
        gone_keys = old_keys - keys
        if gone_keys:
            self._wm_drop((cid, s, k) for s, k in gone_keys)
            for sk in gone_keys:
                self._added_ref.pop((cid,) + tuple(sk), None)
        for sym in old_syms - syms:
            self._price_sent.pop((cid, sym), None)
        if fresh or not union.by_change:
            self._reindex()
        else:
            self._reroute(keys ^ old_keys, syms ^ old_syms)
        self.side.sync(union)
        self.side.client_updated(client, union, fresh)
        buf = client.buffer
        added = sorted(keys - old_keys)
        if added:
            self.counters["snapshots"] += 1
        for sym, key in added:
            tf, sess = fp.KEY_SPEC[key]
            held = self._withheld(sym)
            if resumed:
                self._added_ref.pop((cid, sym, key), None)
            else:
                # (2026-12-12) a symbol ingest holds no mark for yet (no trade seen: a chart nobody else was showing)
                # uses the add time: its seed's old finals are as old as anyone's, and the client holds them already
                h = self.bc.hwm_ms(sym)
                self._added_ref[(cid, sym, key)] = h if h is not None else int(self.bc._clock_ms())
            for bar in self._snapshot_for(cid, sym, key, tf, sess):
                if held and not bar.get("final"):
                    continue                  # partial: the seed's _reoffer sends it
                if buf.offer_bar(sym, key, bar, bool(bar.get("final"))) is fp.Offer.STALLED:
                    return
                self.counters["snapshot_bars"] += 1
        for sym in sorted(syms - old_syms):
            self._offer_price(client, sym)

    def _snapshot_for(self, cid, sym: str, key, tf: str, sess: str) -> list:
        """`sym`/`key`'s snapshot for client `cid`: without the old seeded-only closed buckets (snapshot_skip_seeded_enabled)."""
        skip = None
        if snapshot_skip_seeded_enabled():
            ref = self._added_ref.get((cid, sym, key))
            if ref is not None:
                skip = int(ref) - SNAPSHOT_SKIP_SEEDED_LAG_MS
        stats: dict = {}
        bars = self.bc.snapshot_bars(sym, tf, sess, lookback_ms=self.lookback_ms, skip_seeded_before_ms=skip, stats=stats)
        if stats.get("seeded_skipped"):
            self.counters["snapshot_seeded_skipped"] += stats["seeded_skipped"]
        return bars

    def client_gone(self, client) -> None:
        cid = client.client_id
        if self._routes.get(cid) is client:
            del self._routes[cid]
            self._client_view.pop(cid, None)
            self._resuming.discard(cid)
            for k in [k for k in self._added_ref if k[0] == cid]:
                del self._added_ref[k]
            self._wm_forget(lambda c, s, k: c == cid)
            self._wm_last.pop(cid, None)
            for k in [k for k in self._price_sent if k[0] == cid]:
                del self._price_sent[k]
            self._reindex()
        self.side.client_gone(client)

    def _reindex(self) -> None:
        kr: dict = {}
        sr: dict = {}
        for cid, client in self._routes.items():
            keys, syms = self._client_view.get(cid, (frozenset(), frozenset()))
            for k in keys:
                kr.setdefault(k, []).append(client)
            for s in syms:
                sr.setdefault(s, []).append(client)
        self._key_routes, self._sym_routes = kr, sr

    def _reroute(self, keys, syms) -> None:
        """`_reindex` for these alone: what one connected client's change can have changed."""
        views = [(client, *self._client_view.get(cid, (frozenset(), frozenset()))) for cid, client in self._routes.items()]
        for k in keys:
            to = [client for client, ks, _ in views if k in ks]
            if to:
                self._key_routes[k] = to
            else:
                self._key_routes.pop(k, None)
        for s in syms:
            to = [client for client, _, ss in views if s in ss]
            if to:
                self._sym_routes[s] = to
            else:
                self._sym_routes.pop(s, None)

    def _check_wishes(self) -> None:
        """THE PROOF WHILE IT RUNS (feed_protocol.DesiredUnion `by_change`): once a minute, in its second half, what is kept from
        change to change (the union, the routes, the charted tickers) is worked out in full and compared. It never differs. If it
        ever did, a ticker could be without its live price: the full answer is taken at once, the log says so, and from then on
        every change is worked out in full, as before."""
        now = self._now()
        if self.server is None or not self.server.union.by_change or now < self._check_next:
            return
        if self.bc._clock_ms() % 60_000 < 30_000:
            return
        self._check_next = now + 45.0
        self.counters["wish_checks"] += 1
        union, off, want = self.server.union, self.server.union.off_by(), self.server.union.keys()
        kr, sr, charted = self._key_routes, self._sym_routes, {}
        for s, _ in self._keys:
            charted[s] = charted.get(s, 0) + 1
        self._reindex()
        if not off and want == self._keys and kr == self._key_routes and sr == self._sym_routes and charted == self._charted:
            return
        self.counters["wish_checks_failed"] += 1
        log.error("[stream-ingest] the wish lists kept by change are not what the whole lists say (%d tickers' channels, %d charts, "
                  "%d key and %d ticker routes, counts %s): put right, and whole lists from now on: %s", len(off), len(want ^ self._keys),
                  sum(1 for k in kr.keys() | self._key_routes.keys() if kr.get(k) != self._key_routes.get(k)),
                  sum(1 for k in sr.keys() | self._sym_routes.keys() if sr.get(k) != self._sym_routes.get(k)),
                  "the same" if charted == self._charted else "differ", sorted(off)[:10])
        self._charted = charted
        self.server._apply(dataclasses.replace(union.by_whole_lists(), keys_added=frozenset(want - self._keys),
                                               keys_removed=frozenset(self._keys - want)))

    # ── data plane ────────────────────────────────────────────────────────────

    def on_bar(self, sym: str, payload: dict, kind: str) -> None:
        """bar_stream's callback, with the vendor's spelling: one event for every spelling somebody asked for (`_upstream`)."""
        for name in tuple(self._asked_as.get(sym) or (sym,)):
            self._on_bar(name, payload, kind)

    def _on_bar(self, sym: str, payload: dict, kind: str) -> None:
        """The broadcaster first (it routes bars through `_publish` synchronously), then mark the quote dirty."""
        self.bc.push_aggregate(sym, payload, kind)
        su = sym.upper()
        if kind == "AM" and self._wm_m_sent is not None:
            self._wm_late_check(su, payload)
        if kind == "AM" and watermark_enabled():
            epoch, _wm = self._wm_market()
            if epoch is not None:
                if self._wm_am_seen[0] != epoch:
                    self._wm_am_seen = (epoch, set())
                self._wm_am_seen[1].add(sym)            # the exact name the router filed it under
        if kind == "T":
            # coverage: wake a seed waiting for this symbol's first trade, and redo a seed that
            # ran before the flow began (both cheap no-ops when nothing waits)
            if self._flow_events:
                ev = self._flow_events.pop(su, None)
                if ev is not None:
                    ev.set()
            for s in self.bc.take_reseeds():
                self.counters["reseeds_on_flow"] += 1
                self._schedule_seed(s)
        self._price_dirty.add(su)
        self.side.on_event(su, payload, kind)

    def on_trades(self, sym: str, trades: list) -> None:
        """TRADES IN RUNS (ingest_core.apply_frames): `on_bar` for one ticker's trades [(t, p, s, conditions)], in the order they came."""
        for name in tuple(self._asked_as.get(sym) or (sym,)):
            self.bc.push_trades(name, trades)
            su = name.upper()
            if self._flow_events:
                ev = self._flow_events.pop(su, None)
                if ev is not None:
                    ev.set()
            for s in self.bc.take_reseeds():
                self.counters["reseeds_on_flow"] += 1
                self._schedule_seed(s)
            self._price_dirty.add(su)
            self.side.on_trades(su, trades)

    def _publish(self, sink, loop, msg: dict) -> None:
        """BarBroadcaster's publisher: called under its lock, in dispatch order."""
        if sink is not self.sink:   # a queue subscriber: not expected in this process
            bbm.BarBroadcaster._threadsafe_publish(sink, loop, msg)
            return
        tf = msg["tf"]
        key = "60e" if (tf == "60" and msg.get("session") == "eth") else tf
        sym = msg["sym"]
        bar = msg["bar"]
        targets = self._key_routes.get((sym, key))
        if not targets:
            self.counters["bars_unrouted"] += 1
            return
        final = bool(bar.get("final"))
        if not final and self._withheld(sym):
            self.counters["bars_held_for_seed"] += 1
            self._wm_void_key(sym, key, "dropped_held")     # a frame withheld: nothing may vouch for this key now
            return
        skip_on = final and snapshot_skip_seeded_enabled()
        bkey = bbm._key_for(msg["tf"], msg.get("session") or "rth") if skip_on else None
        for client in targets:
            # (2026-12-11) a seed's own emission of its corrected minutes: an old seeded-only closed bucket is the snapshot's
            # rule here too (`_snapshot_for`): the client added the key after it closed, and holds it as the live AM sum
            if skip_on:
                ref = self._added_ref.get((client.client_id, sym, key))
                if ref is not None and self.bc.seeded_only_closed_before(sym, bkey, int(bar["t"]), int(ref) - SNAPSHOT_SKIP_SEEDED_LAG_MS):
                    self.counters["snapshot_seeded_skipped"] += 1
                    continue
            try:
                r = client.buffer.offer_bar(sym, key, bar, final)
            except fp.ProtocolError as e:
                # Unsendable (e.g. a non-finite price): count it, never let it escape
                # into the broadcaster's flush, which runs inside the reader's frame loop.
                self.counters["bars_invalid"] += 1
                log.warning("[stream-ingest] unsendable bar %s/%s: %s", sym, key, e)
                self._wm_void_key(sym, key, "dropped_invalid")   # a frame never sent: nothing may vouch for it
                return
            if r is fp.Offer.ACCEPTED:
                self.counters["bars_routed"] += 1
            elif r is fp.Offer.SUPERSEDED:
                self.counters["bars_superseded"] += 1
            # STALLED: the server closes that client 1013 at its next flush

    def _in_steps(self) -> bool:
        """BURST_STEP_MS: is it too soon to tell what changed? Candles go by the same step; one that ended waits for none."""
        wait_ms = min(BURST_STEP_MS, bar_stream.behind_s() * 1000.0)
        self.bc.emit_no_sooner_than(wait_ms)
        now_ms = time.monotonic() * 1000.0
        if now_ms - self._told_ms < wait_ms:
            return True
        self._told_ms = now_ms
        return False

    def before_flush(self) -> None:
        """Once per batch tick: the side feeds, then the changed quotes."""
        if self._in_steps():
            return
        self._keep_charts()
        self._check_wishes()
        self.side.flush()
        if not self._price_dirty:
            return
        dirty, self._price_dirty = self._price_dirty, set()
        for sym in dirty:
            clients = self._sym_routes.get(sym)
            if clients:
                lp = self.bc.get_last_price(sym)     # once, however many chart servers hold it (2026-12-30: it was once for each)
                for client in clients:
                    self._offer_last(client, sym, lp)

    # ── the no-trade watermark (WM_ENV; see the module constants) ────────────

    def _wm_forget(self, pred) -> None:
        """Drop every stamp (cid, sym, key) `pred` matches: its continuity ended."""
        if not self._wm_since:
            return
        gone = [k for k in self._wm_since if pred(*k)]
        for k in gone:
            del self._wm_since[k]
        self.wm_counters["dropped"] += len(gone)

    def _wm_drop(self, stamps) -> None:
        """`_wm_forget` for stamps known by name (a stamp's client is always a connected one: `watermark_ext`, `client_gone`)."""
        if self._wm_since:
            for k in stamps:
                if self._wm_since.pop(k, None) is not None:
                    self.wm_counters["dropped"] += 1

    def _wm_vendor_carries(self, sym: str, epoch, now_ms: int) -> bool:
        """(review B1) PROOF THE VENDOR CARRIES `sym` ON THIS STREAM, beyond its spelling. Never for a name the bars
        route does not answer from the vendor's own path: `routers.bars.serve_family`, THE table the route dispatches
        on (VIX, IXIC, a breadth series, a crypto pair, an index, a member series, any family added later), never a copy
        of it; a remapped spelling never gets here (ingest_core.spelling_proven). Then either (a) this vendor epoch routed an AM under exactly `sym`, or (b) `sym` is in the
        vendor's grouped-daily list of the LAST CLOSED session (its own statement that it aggregates the name). A missing
        or older list proves nothing."""
        ck = (epoch, sym)                       # asked again each vendor epoch: a family can be added at runtime
        route_ok = self._wm_route_ok.get(ck)
        if route_ok is None:
            if len(self._wm_route_ok) > 20_000:
                self._wm_route_ok.clear()
            try:
                from api.routers import bars as bars_router
                fam, served_as = bars_router.serve_family(sym)
                route_ok = fam == bars_router.PROVIDER and served_as == sym
            except Exception as e:  # noqa: BLE001 - unknown is never the vendor's
                log.warning("[stream-ingest] serve_family(%s) failed: %s", sym, type(e).__name__)
                route_ok = False
            self._wm_route_ok[ck] = route_ok
        if not route_ok:
            return False
        if self._wm_am_seen[0] == epoch and sym in self._wm_am_seen[1]:
            return True
        day = last_closed_session(now_ms)
        have_day, names = self._wm_grouped
        if day is not None and have_day != day:
            self._wm_grouped_load(day)
        return day is not None and have_day == day and sym in names

    def _wm_grouped_load(self, day: str) -> None:
        """Load the vendor's grouped-daily list for `day` off the loop (one at a time). Empty or failed: nothing."""
        if self._wm_grouped_busy or self._wm_grouped_fetcher is None:
            return
        tried = self._wm_grouped_tried
        if tried is not None and tried[0] == day and self._now() - tried[1] < WM_GROUPED_RETRY_S:
            return                                   # one vendor call per day per WM_GROUPED_RETRY_S, never per second
        self._wm_grouped_tried = (day, self._now())
        self._wm_grouped_busy = True

        def run():
            try:
                got = self._wm_grouped_fetcher(day) or {}
                names = frozenset(str(t) for t in got)
                if names:
                    self._wm_grouped = (day, names)
                    self.wm_counters["grouped_loads"] += 1
                else:
                    self.wm_counters["grouped_empty"] += 1
            except Exception as e:  # noqa: BLE001 - no list proves nothing; never fatal
                self.wm_counters["grouped_errors"] += 1
                log.warning("[stream-ingest] grouped-daily %s failed: %s", day, type(e).__name__)
            finally:
                self._wm_grouped_busy = False
        threading.Thread(target=run, daemon=True, name="wm-grouped").start()

    def _wm_void_key(self, sym: str, key, why: str) -> None:
        """Drop every client's stamp for (sym, key) (every key of sym when `key` is None) and make each client routed to
        client compute its statement again at the next flush: the key leaves it (re-stamped later, `since` = then)."""
        if not self._wm_since:
            return
        n0 = self.wm_counters["dropped"]
        self._wm_forget(lambda c, s, k: s == sym and (key is None or k == key))
        if self.wm_counters["dropped"] != n0:
            self.wm_counters[why] += 1
            self._wm_last.clear()

    def _wm_late_check(self, sym: str, payload) -> None:
        """(review S1) An AM for a minute a statement of this epoch already covered (its end <= that `m`) is a LATE
        print: counted (`wm_late`), and every stamp of `sym` is voided at once (the next statement drops it; the edge
        and the browser follow). A late print can never be vouched past."""
        epoch, _wm = self._wm_market()
        sent = self._wm_m_sent
        if sent is None or epoch is None or sent[0] != epoch:
            return
        try:
            t = int(payload.get("t"))
        except (TypeError, ValueError, AttributeError):
            return
        if t + 60_000 <= sent[1]:
            self.wm_counters["wm_late"] += 1
            self._wm_forget(lambda c, s, k: s == sym)
            self._wm_last.clear()

    @staticmethod
    def _wm_market() -> tuple:
        """(vendor epoch ms, newest AM minute start ms) of the universe feed, or (None, 0) when it is off."""
        if not bar_stream._universe_stream_enabled():
            return None, 0
        from api.services import bars_live_ingest as bli
        return bli._epoch_ms, int(bli._watermark_ms or 0)

    def watermark_ext(self, client, force: bool = False) -> Optional[dict]:
        """`ext.wm` for `client`'s next batch, or None (off, nothing to state, or unchanged since the last one sent).
        Called by the feed server BEFORE it drains the client's buffer, on the loop that routes every bar, so every AM
        this statement covers is already in that buffer."""
        if not watermark_enabled():
            return None
        cid = client.client_id
        if self._routes.get(cid) is not client:
            return None
        epoch, wm_ms = self._wm_market()
        if epoch is None or not self.vendor_connected:
            # no live socket (or no epoch): nothing from before can stand; the next epoch starts over
            if self._wm_since:
                self.wm_counters["voided_down"] += 1
                self._wm_since.clear()
            self._wm_last.pop(cid, None)
            return None
        now_mono = self._now()
        last = self._wm_last.get(cid)
        n = int(getattr(client, "desired_n", 0))
        if not force and last is not None and last[1] == n and now_mono - last[0] < WM_EVERY_S:
            return None
        # ⛔ (2026-12-31) not the wall clock: a bar that arrived may still wait to be worked off (bar_stream, READ FIRST)
        now_ms = int(self.bc._clock_ms() - bar_stream.behind_s() * 1000)
        m = wm_through_ms(wm_ms, now_ms)
        if m is None:
            return None
        keys, _syms = self._client_view.get(cid, (frozenset(), frozenset()))
        active = bar_stream._active
        since: dict = {}
        for sym, key in keys:
            k3 = (cid, sym, key)
            st = self._wm_since.get(k3)
            if st is not None and st[0] != epoch:
                del self._wm_since[k3]
                self.wm_counters["voided_epoch"] += 1
                st = None
            ok = (sym, key) in self._keys and sym in active and not (sym in self._seed_hold and self._holding(sym))
            if ok and not ingest_core.spelling_proven(sym):
                self.wm_counters["refused_spelling"] += 1
                ok = False
            if ok and not self._wm_vendor_carries(sym, epoch, now_ms):
                self.wm_counters["refused_carry"] += 1
                ok = False
            if not ok:
                if st is not None:
                    del self._wm_since[k3]
                    self.wm_counters["dropped"] += 1
                continue
            if st is None:
                st = (epoch, now_ms)
                self._wm_since[k3] = st
                self.wm_counters["stamps"] += 1
            since[f"{sym}|{key}"] = st[1]
        sig = (epoch, m, n, tuple(sorted(since.items())))
        self._wm_last[cid] = (now_mono, n, sig)
        if not force and last is not None and last[2] == sig:
            return None
        self.wm_counters["sent"] += 1
        prev = self._wm_m_sent
        self._wm_m_sent = (epoch, max(int(m), prev[1]) if prev is not None and prev[0] == epoch else int(m))
        return {"e": int(epoch), "m": int(m), "n": n, "s": since}

    def watermark_unsent(self, client) -> None:
        """The batch that was to carry `client`'s watermark was never sent (nothing to drain): compute it again next time."""
        self._wm_last.pop(client.client_id, None)

    def _offer_price(self, client, sym: str) -> None:
        self._offer_last(client, sym, self.bc.get_last_price(sym))

    def _offer_last(self, client, sym: str, lp: Optional[dict]) -> None:
        """`lp` (the broadcaster's last price of `sym`, or None) into `client`'s next batch, when it is not what it was sent last."""
        if lp is None:
            return
        k = (client.client_id, sym)
        if self._price_sent.get(k) == lp:
            return
        try:
            r = client.buffer.offer_price(sym, lp["price"], lp["ts"], lp.get("trade_ts"), lp.get("volume"))
        except fp.ProtocolError:
            self.counters["prices_invalid"] += 1
            return
        if r is fp.Offer.ACCEPTED:
            self._price_sent[k] = lp
            self.counters["prices_offered"] += 1

    # ── seeds (D8) ────────────────────────────────────────────────────────────

    def _holding(self, sym: str) -> bool:
        t = self._seed_hold.get(sym)
        if t is None:
            return False
        if self._now() - t > SEED_HOLD_S:
            self._seed_hold.pop(sym, None)
            self.counters["seed_hold_expired"] += 1
            return False
        return True

    def _withheld(self, sym: str) -> bool:
        """Is a forming bar of `sym` kept back until its first seed lands? Never with `first_candle_at_once`: a hold stands only
        while this process seeds, and then every bar the broadcaster derives is whole. (The watermark still asks `_holding`: it
        vouches for a key only once its first seed is through, as before.)"""
        return sym in self._seed_hold and self._holding(sym) and not first_candle_at_once()

    def _now(self) -> float:
        return self.server._mono() if self.server is not None else time.monotonic()

    def _schedule_seed(self, sym: str, first: bool = False) -> None:
        if not self.seeding:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._pool is None:
            self._pool = ThreadPoolExecutor(max_workers=SEED_WORKERS, thread_name_prefix="ingest-seed")
            self._seed_sem = asyncio.Semaphore(SEED_WORKERS)
        if first:
            self._seed_hold.setdefault(sym, self._now())
            self._first_seed.add(sym)
        # the generation is the one current when the seed is ASKED for: a T restart after
        # this (before or during the fetch) supersedes it
        task = loop.create_task(self._seed(sym, self._seed_gen.get(sym, 0)))
        self._seed_tasks.add(task)
        task.add_done_callback(self._seed_tasks.discard)

    async def _await_trades_flowing(self, sym: str, gen: int) -> None:
        """Coverage: fetch the seed only once T is really flowing (its first trade arrived),
        plus SEED_LAG_S for the vendor's aggregates to catch up, so REST and T overlap and no
        trade falls between them. A name with no trade within SEED_WAIT_T_S is fetched anyway:
        T was requested long before, so it is flowing; there was just nothing to send.
        (2026-12-30) Trades that were flowing before this seed was asked for: SEED_LAG_S runs from the first of
        them (`first_candle_at_once`)."""
        flowing = self.bc.trades_flowing(sym)
        if not flowing:
            ev = self._flow_events.setdefault(sym, asyncio.Event())
            try:
                await asyncio.wait_for(ev.wait(), SEED_WAIT_T_S)
            except asyncio.TimeoutError:
                pass      # the event stays for any other waiter; the first trade pops it
        if gen != self._seed_gen.get(sym, 0):
            return
        wait = SEED_LAG_S
        gap = self.bc.gap_window(sym)
        if gap is not None:
            now_ms = self.bc._clock_ms()
            if flowing and first_candle_at_once():
                # (never longer than before: a first trade stamped ahead of this clock counts as "now")
                wait = SEED_LAG_S - min(SEED_LAG_S, max(0.0, (now_ms - gap[1]) / 1000.0))
            # the minute before M must be settled at the vendor before its bar is believed
            settle = (gap[0] + bbm._SEED_SETTLE_MS - now_ms) / 1000.0
            wait = max(wait, settle)
        if wait > 0:
            await asyncio.sleep(wait)

    def _fetch_seed(self, sym: str, gap):
        """Off the loop: the day's minute bars and, for a declared gap (M, B), the vendor's trades
        from M (or from M-1 when the vendor has no settled bar for M-1) through B — a fixed window
        however often it is retried — plus a one-row probe proving the tape reaches B.
        Returns (bars, trades, fetched_at, tape_from, reaches); fetched_at is taken BEFORE any
        request, so a slow answer can never pass a partial minute off as settled. Raises on any
        vendor error."""
        return fetch_seed(self._fetch, self._tape_probe, self._fetch_trades, sym, gap, self.bc._clock_ms())

    async def _ask_vendor(self, sym: str, gap) -> tuple:
        """`_fetch_seed`'s answer, from the child when one can be asked, else from this process's threads."""
        child = self._seeds_child
        if child is not None and child.ready():
            try:
                return await child.ask(sym, gap, self.bc._clock_ms())
            except SeedChildLost:
                self.counters["seeds_asked_again"] += 1
        return await asyncio.get_running_loop().run_in_executor(self._pool, self._fetch_seed, sym, gap)

    async def _seed(self, sym: str, gen: int) -> None:
        coverage = not self.bc.covered(sym)
        if coverage:
            await self._await_trades_flowing(sym, gen)
        async with self._seed_sem:
            if gen != self._seed_gen.get(sym, 0):
                return                        # T restarted while queued: the newer seed runs
            if not self.bc.begin_seed(sym):
                self._release_hold(sym)       # already seeded today: nothing partial to hide
                if not self.bc.covered(sym) and self.bc.trades_flowing(sym):
                    self._retry_seed(sym, gen)    # a recent failure gates it: try again later
                return
            self.counters["seeds_started"] += 1
            gap = self.bc.gap_window(sym) if coverage else None
            fetched = True
            try:
                bars, trades, fetched_at, tape_from, reaches = await self._ask_vendor(sym, gap)
            except Exception as e:  # noqa: BLE001
                self.counters["seed_errors"] += 1
                log.warning("[stream-ingest] seed(%s) failed: %s", sym, getattr(e, "kind", None) or type(e).__name__)
                bars, trades, fetched, fetched_at, tape_from, reaches = [], None, False, None, None, False
            # back on the loop: the apply (and the frames it emits) is ordered with the reader
            if gen != self._seed_gen.get(sym, 0):
                # T restarted mid-fetch: this fetch predates the restart. Drop it whole (an
                # empty apply would also arm the failure gate against the newer seed); the
                # hold, the first-seed mark and the re-offer belong to the newer seed.
                self.counters["seeds_superseded"] += 1
                return
            if coverage and fetched and gap is not None and not reaches:
                # the tape has nothing at or after the first live trade yet: it may be behind B and
                # miss prints just before it. Not an error: ask again shortly. (Any print at/after
                # B proves it, so a cancelled first print can't block this forever.)
                self.counters["seed_tape_behind"] += 1
                self._release_hold(sym)
                self._tape_retry(sym, gen)
                return
            if coverage and fetched and gap is None and self.bc.trades_flowing(sym):
                # fetched while pending, but the first trade landed meanwhile: seed that gap now
                self.counters["reseeds_on_flow"] += 1
                self._release_hold(sym)
                self.bc.reset_seed(sym, forget_failure=False)
                self._schedule_seed(sym)
                return
            if coverage:
                closed = fetched and self.bc.apply_seed(sym, bars, gap_trades=trades,
                                                        fetched_at=fetched_at, tape_from=tape_from)
                if closed:
                    self.counters["seeds_applied"] += 1
                    self._seed_attempts.pop(sym, None)
                    self._seed_hold.pop(sym, None)
                    self._first_seed.discard(sym)
                    self._reoffer(sym)
                    return
                self._release_hold(sym)
                if fetched and not self.bc.trades_flowing(sym):
                    # no trade yet: the first one asks for the real seed (take_reseeds)
                    self.counters["seeds_before_flow"] += 1
                    return
                self.bc.seed_failed(sym)          # arms the failure gate (a reopen won't refetch)
                self._retry_seed(sym, gen)
                return
            if fetched and not bars:
                self.counters["seeds_empty"] += 1
                self.bc.seed_failed(sym)              # keep the 60 s re-seed gate it had before
                self._release_hold(sym)
                return
            if self.bc.apply_seed(sym, bars):
                self.counters["seeds_applied"] += 1
                self._seed_attempts.pop(sym, None)
                self._seed_hold.pop(sym, None)
                self._first_seed.discard(sym)
                self._reoffer(sym)
            else:
                # a failed seed: the bucket that began before T stays underived (coverage),
                # never shown partial; later buckets are whole. Retry while it matters.
                self._release_hold(sym)
                self._retry_seed(sym, gen)

    def _tape_retry(self, sym: str, gen: int) -> None:
        n = self._tape_attempts.get(sym, 0)
        if n >= TAPE_RETRY_MAX:
            self._tape_attempts.pop(sym, None)
            self.bc.seed_failed(sym)
            self._retry_seed(sym, gen)            # the slow backoff from here on
            return
        self._tape_attempts[sym] = n + 1

        def fire():
            if gen != self._seed_gen.get(sym, 0) or self.bc.covered(sym):
                return
            self.bc.reset_seed(sym, forget_failure=False)
            self._schedule_seed(sym)
        try:
            asyncio.get_running_loop().call_later(TAPE_RETRY_S, fire)
        except RuntimeError:
            pass

    def _retry_seed(self, sym: str, gen: int) -> None:
        """Coverage: a charted symbol whose seed failed is fetched again after a backoff, so
        its current candle appears whole within seconds instead of at the next bucket."""
        n = self._seed_attempts.get(sym, 0)
        if not self.seeding:
            return
        if n >= SEED_RETRY_MAX:
            if n == SEED_RETRY_MAX:
                self._seed_attempts[sym] = n + 1
                self.counters["seed_retry_exhausted"] += 1
                log.warning("[stream-ingest] seed(%s): %d retries failed; its open bucket waits "
                            "for its AMs", sym, n)
            return
        self._seed_attempts[sym] = n + 1
        self.counters["seed_retries"] += 1

        def fire():
            if gen != self._seed_gen.get(sym, 0) or self.bc.covered(sym):
                return
            if not any(s == sym for s, _ in self._keys):
                return
            # this IS the retry, on its own backoff: past the failure gate (which exists to
            # stop a re-fetch per chart switch, not one per backoff step of an open chart)
            self.bc.reset_seed(sym)
            self._schedule_seed(sym)
        try:
            asyncio.get_running_loop().call_later(SEED_RETRY_S[min(n, len(SEED_RETRY_S) - 1)], fire)
        except RuntimeError:
            pass

    def _release_hold(self, sym: str) -> None:
        # Re-offer even when the hold already EXPIRED: a bar dropped while held is marked
        # sent by the broadcaster and would not come again until the bucket changes.
        held = self._seed_hold.pop(sym, None) is not None
        if held or sym in self._first_seed:
            self._first_seed.discard(sym)
            self._reoffer(sym)

    def _reoffer(self, sym: str) -> None:
        """After a seed corrected `sym`'s minute map: give every connected client the
        recent buckets again. The broadcaster re-emits only the CURRENT bucket on a seed
        (F2), so without this a client would keep a closed bucket built from the live
        trades alone (a snapshot taken before the seed, or the minutes a Massive
        reconnect missed). A final replaces a final in the buffer (late-AM rule)."""
        for (s, key) in sorted(self._keys):
            if s != sym:
                continue
            targets = self._key_routes.get((s, key))
            if not targets:
                continue
            tf, sess = fp.KEY_SPEC[key]
            for client in targets:
                for bar in self._snapshot_for(client.client_id, s, key, tf, sess):
                    if client.buffer.offer_bar(s, key, bar, bool(bar.get("final"))) is fp.Offer.STALLED:
                        break
                    self.counters["seed_reoffers"] += 1

    def _on_vendor_connected(self, n: int) -> None:
        """EVERY Massive connect, the first included, re-seeds every chart symbol: a
        seed that landed before it (during the deploy-handoff grace, or before a
        reconnect) cannot contain the trades the socket was not there to see.
        (2026-12-30) A name on the tape without a chart (a watchlist's) missed them too, and its first chart no longer waits
        for the seed to be sent its running minute: that name's coverage starts over here as well (`first_candle_at_once`).
        ⛔ With that switch off the names this process itself holds without a chart (CHART_KEEP_S, HOLD_TOP) still do: nothing else
        starts them over, and every later candle of the running bucket would lack the trades of the break."""
        syms = sorted({s for s, _ in self._keys})
        for sym in sorted((self._interest if first_candle_at_once() else self._kept.keys() | self._hold.keys()) - set(syms)):
            self._restart_coverage(sym, forget_failure=True)
        if not syms:
            return
        self.counters["reseeds"] += 1
        log.info("[stream-ingest] Massive reconnect #%d: re-seeding %d chart symbol(s)", n, len(syms))
        for sym in syms:
            # the socket missed every trade of the gap: nothing from before now is known
            # whole until the reseed lands (coverage), and a seed fetched before the
            # reconnect can no longer clear it
            self._restart_coverage(sym, forget_failure=True)
            self._schedule_seed(sym)

    def _restart_coverage(self, sym: str, forget_failure: bool, again: bool = False) -> None:
        """T (re)started for `sym` (a new subscription or a vendor reconnect): the minute map
        lacks every trade before now. Forget the seed, move the seed generation on (a fetch
        already in flight predates this and is dropped) and tell the broadcaster, which then
        derives no bucket that began before now until a seed or AM fills it."""
        self.bc.reset_seed(sym, forget_failure=forget_failure)
        self._seed_gen[sym] = self._seed_gen.get(sym, 0) + 1
        self._seed_attempts.pop(sym, None)
        self._tape_attempts.pop(sym, None)
        if self.seeding:      # no seeding = nothing could ever fill the gap: keep the old behavior
            self.bc.trades_started(sym, again=again)

    # ── the Massive reader ──────────────────────────────────────────────────

    def start_reader(self, grace_s: Optional[float] = None) -> bool:
        """Open the Massive socket if every gate allows it, after the deploy-handoff
        grace (see module doc)."""
        grace = CONNECT_GRACE_S if grace_s is None else float(grace_s)
        ok, why = connect_decision()
        if not ok:
            log.info("[stream-ingest] Massive socket NOT opened: %s", why)
            return False
        loop = asyncio.get_running_loop()
        bar_stream._ws_loop = loop
        bar_stream._ws_thread_ident = threading.get_ident()
        beat = loop.create_task(bar_stream._loop_beat())
        global _stallwatch_started
        if not _stallwatch_started:   # one watcher thread per process (it never exits)
            _stallwatch_started = True
            threading.Thread(target=bar_stream._stall_watch, daemon=True,
                             name="ingest-stallwatch").start()
        self._grace_until = loop.time() + grace
        if self._seeds_child is not None and self.seeding:
            self._seeds_child.ready()                # started now, up before the first ticker needs it

        async def read() -> None:
            if grace > 0:
                log.info("[stream-ingest] first Massive connect in %.0fs (deploy handoff grace)", grace)
                await asyncio.sleep(grace)
            # HOT STANDBY (INGEST_HOT_STANDBY=1): a second socket with the same subscriptions, its own
            # reconnect ladder. Only a gap re-seeds (bar_stream: `notify`), and WHICHEVER OF THE TWO IS BACK
            # FIRST ends it, so this one is listened to as well. (2026-12-31, review of #7062) Nobody did: at
            # 14:30:07Z it was the first one back, no chart started over, and every running candle lacked the
            # trades of the break until its minute bar came.
            self.standby_policy = (massive_reconnect.MaxConnLadder()
                                   if bar_stream._hot_standby_enabled() else None)
            if self.standby_policy is not None:
                self.standby_policy.on_connected = self._on_vendor_connected
            # ONE socket-opening call (test_the_one_vendor_socket_path_is_behind_every_gate); the
            # standby argument rides along only when the standby is on.
            standby = ({"standby_policy": self.standby_policy, "on_trades": self.on_trades}
                       if self.standby_policy is not None else {})
            await bar_stream._run_websocket(self.on_bar, policy=self.policy, **standby)

        self._reader = loop.create_task(read())
        self._reader.add_done_callback(lambda t: beat.cancel())
        log.info("[stream-ingest] Massive reader started")
        return True

    async def stop_reader(self, timeout_s: float = 3.0) -> None:
        """SIGTERM, step 1: close the Massive socket (the reader's `async with` sends
        the close frame), BEFORE the clients get their final batch."""
        task, self._reader = self._reader, None
        if task is None:
            if self._seeds_child is not None:
                self._seeds_child.end()
            return
        task.cancel()
        try:
            await asyncio.wait_for(task, timeout_s)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            pass
        except Exception as e:  # noqa: BLE001
            log.warning("[stream-ingest] reader ended with %s", type(e).__name__)
        for t in list(self._seed_tasks):
            t.cancel()
        if self._seeds_child is not None:
            self._seeds_child.end()
        if self._pool is not None:
            self._pool.shutdown(wait=False, cancel_futures=True)

    def _in_grace(self) -> bool:
        if self._reader is None or self._grace_until is None:
            return False
        try:
            return asyncio.get_running_loop().time() < self._grace_until
        except RuntimeError:
            return False

    @property
    def vendor_connected(self) -> bool:
        return bool(bar_stream._running) and self._reader is not None

    # ── status ────────────────────────────────────────────────────────────────

    def status(self) -> dict:
        ok, why = connect_decision()
        bs = bar_stream.get_status() if self._reader is not None else None
        bstat = self.bc.get_status()
        bstat.pop("symbols", None)
        return {
            "vendor_socket": ("connected" if self.vendor_connected else
                              "handoff-grace" if self._in_grace() else
                              "connecting" if self._reader is not None and not self._reader.done() else
                              "none"),
            "connect": {"requested": connect_requested(), "allowed": ok, "why_not": why or None,
                        "reconnect": self.policy.status(),
                        "standby": bar_stream.hot_standby_status(),
                        "standby_reconnect": (self.standby_policy.status()
                                              if getattr(self, "standby_policy", None) is not None else None)},
            "upstream": (None if bs is None else {
                "connected": bs["connected"], "active_count": bs["active_count"],
                "feed": bs["feed"], "liveness": bs["liveness"], "loop_stalls": bs["loop_stalls"],
                "am_lag_ms": bs["am_lag_ms"], "ingest": bs["ingest"], "universe": bs["universe"],
                "channels": bar_stream.get_channel_counts()}),
            "broadcaster": bstat,
            "held": {"interest_symbols": len(self._interest), "keys": len(self._keys),
                     "kept_after_chart": sum(t is not None for _, t in self._kept.values()),
                     "most_traded": len(self._hold), "most_traded_day": self._hold_day,
                     "class_shares": sum(s != name for name, asked in self._asked_as.items() for s in asked)},
            "routing": {"clients": len(self._routes), "keys": len(self._key_routes),
                        "symbols": len(self._sym_routes)},
            "seeding": self.seeding,
            "no_trade_watermark": {"enabled": watermark_enabled(), "stamps_held": len(self._wm_since),
                                   **self.wm_counters},
            "side_feeds": self.side.status(),
            "counters": dict(self.counters),
        }
