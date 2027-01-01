"""ingest_core: one Massive stocks WebSocket frame in, the same calls out.

Ingest-process PR1 (INGEST-PROCESS-DESIGN, 2026-11-13). This is the per-frame body of
`bar_stream._run_websocket`, moved here verbatim so that two hosts can run the exact
same code:

* today: the in-web bar_stream reader thread;
* next: the `stream-ingest` service (PR4), which must emit byte-identical bar frames.

`apply_frame` owns NO state. Everything it touches comes in through a `FrameContext`
that the host builds once per connection: the bar callback, the live `_active` set
(read, never mutated), the trade-listener list, the universe AM hook and the two
telemetry hooks. The golden tapes in tests/golden_tapes/ pin its output: every call
to on_bar / the trade listeners / the universe hook, plus every bar frame the
BarBroadcaster derives from them, byte for byte.

Hot path: this runs once per WS frame, on the reader loop that 11-13 RTH proved is
GIL-starved, so it binds every context field to a local once per frame and adds no
locks, no allocations beyond the old body's, and no logging on routine events.
"""
from __future__ import annotations

import json
import logging
import operator
import os
import re
import time
from dataclasses import dataclass, field
from typing import Callable, Optional

import orjson


OnBar = Callable[[str, dict, str], None]          # (sym, payload, kind) -> None

_AGGREGATE_EVENT_TYPES = frozenset({"AM", "A"})

# ── the router's symbol identity (2026-12-08, review of #4354 B1) ──────────────
#: Plain upper-case letters: a spelling no convention in this codebase rewrites (they rewrite '.', '-', '/'), so the
#: vendor and every resolver spell it the same.
_PLAIN_SYMBOL = re.compile(r"[A-Z]{1,8}")


def route_name(vendor_sym: str) -> str:
    """THE name the router files a vendor event under (`apply_frame`): the vendor's own spelling, unchanged. A desired
    symbol is routed only when it IS this string."""
    return vendor_sym


def spelling_proven(sym: str) -> bool:
    """True only when a desired `sym` is provably the vendor's own spelling, so the router files that symbol's AMs
    under it: `sym` is plain letters (no resolver maps it: BRK-B, BRK.B, ABC.WS, ABC.U all fail) and `route_name` maps
    it to itself. The no-trade watermark stamps nothing else (ingest_runtime.watermark_ext): a statement for a name the
    router never fills would vouch for minutes it never saw. Strict by design: a dotted class share (BRK.B) the vendor
    does spell the same is refused too, as its spelling cannot be proven from the name alone; it asks, as before."""
    return bool(_PLAIN_SYMBOL.fullmatch(sym or "")) and route_name(sym) == sym
_TRADE_EVENT_TYPE = "T"


#: INGEST_FAST_READ=0: every frame through Python's own JSON reader again (a restart of stream-ingest; the output is the same).
FAST_READ = os.environ.get("INGEST_FAST_READ", "1").strip() != "0"


def read_frame(raw_msg):
    """One WS frame's JSON. (2026-12-30) orjson reads a trade in a third of json's time, and every frame is read twice (the two
    connections of the hot standby). What orjson refuses, json reads or refuses as before: NaN, Infinity, 1E400, a lone surrogate.
    (The one difference: an integer beyond 64 bits comes as a float. No field of a stocks event is one.)"""
    if FAST_READ:
        try:
            return orjson.loads(raw_msg)
        except ValueError:                     # orjson.JSONDecodeError is one
            pass
    return json.loads(raw_msg)


def parse_aggregate_event(raw: dict) -> Optional[dict]:
    """Validate + normalize a Massive AM, A, or T event or return None.

    For AM/A events: returns {sym, bar: {t, o, h, l, c, v}, kind: "AM"|"A"}.
    For T events:   returns {sym, trade: {t, p, s}, kind: "T"}.

    Returns None for non-aggregate/non-trade events (status, Q, etc.) and events
    missing required fields. Caller should treat None as "skip silently".

    Phase 4.5: accepts ev=AM and ev=A (same OHLCV field layout).
    Phase 4.6: accepts ev=T (per-trade ticks); extracts p, s, t fields.
    """
    if not isinstance(raw, dict):
        return None
    ev = raw.get("ev")

    # T-event path (Phase 4.6)
    if ev == _TRADE_EVENT_TYPE:
        sym = raw.get("sym")
        if not sym:
            return None
        # Required: p (price), s (size), t (ms timestamp)
        if any(raw.get(k) is None for k in ("p", "s", "t")):
            return None
        return {
            "sym": sym,
            "trade": {
                "t": raw["t"],
                "p": raw["p"],
                "s": raw["s"],
                # SIP sale-condition codes (Polygon `c`). Carried so the broadcaster
                # can drop ghost prints (odd-lot / out-of-sequence / form-T / average-
                # priced) from the developing candle's high/low + last — matching how
                # TC2000/TradingView filter the consolidated tape. Absent on some feeds
                # → treated as a plain regular trade (fully eligible).
                "c": raw.get("c"),
            },
            "kind": "T",
        }

    # AM/A aggregate path (Phase 4.5)
    if ev not in _AGGREGATE_EVENT_TYPES:
        return None
    sym = raw.get("sym")
    if not sym:
        return None
    required = ("o", "h", "l", "c", "v", "s")
    if any(raw.get(k) is None for k in required):
        return None
    return {
        "sym": sym,
        "bar": {
            "t": raw["s"],
            "o": raw["o"],
            "h": raw["h"],
            "l": raw["l"],
            "c": raw["c"],
            "v": raw["v"],
            # av = today's ACCUMULATED (cumulative day) volume — authoritative,
            # unlike summing T-tick sizes (which drifts on reconnects). Carried so
            # the quote feed can serve a live-ticking Volume column. May be absent.
            "av": raw.get("av"),
        },
        "kind": ev,  # "AM" or "A"
    }


@dataclass
class FrameContext:
    """What one frame's processing may touch. Built once per connection."""
    on_bar: OnBar
    #: Symbols a chart / owner subscribed (the live set object; read-only here).
    active: set
    #: Extra per-trade listeners (the NH/NL print tap). Live list; empty = zero cost.
    trade_listeners: list
    #: Universe AM.* wildcard on for this connection.
    universe: bool = False
    #: Universe hook for every AM event (bars_live_ingest.on_am); None when off.
    on_universe_am: Optional[Callable[[str, dict], None]] = None
    #: Per-event telemetry for AM/A/T (feed counters + ingest lag); None = skip.
    count_event: Optional[Callable[[str, dict], None]] = None
    #: AM delivery-lag telemetry, given the event's `e` (minute end ms); None = skip.
    note_am_lag: Optional[Callable[[object], None]] = None
    #: Every NON-routine status event's `status` (e.g. "max_connections" when another
    #: connection kicks this one); None = skip. stream-ingest's reconnect policy.
    on_status: Optional[Callable[[object], None]] = None
    logger: logging.Logger = field(default_factory=lambda: logging.getLogger("api.services.bar_stream"))
    #: HOT STANDBY: `first(ev) -> bool`, False for an AM/A/T event another connection already
    #: delivered (EventDedup). None (one connection) = every event is applied, as before.
    dedup: Optional[Callable[[dict], bool]] = None
    #: TRADES IN RUNS (`apply_frames`; the same three for every connection of a reader): takes one ticker's trades
    #: [(t, p, s, conditions: a tuple or None)] in the order they came, as `on_bar` takes each; the filter `dedup` belongs to; and
    #: `count_event` for all of them, given [(when they arrived in wall ms, the `t` of each)].
    on_trades: Optional[Callable[[str, list], None]] = None
    copies: Optional["EventDedup"] = None
    count_trades: Optional[Callable[[list], None]] = None


#: ev types the telemetry counts (bar_stream._feed_counts keys).
COUNTED_EVENTS = frozenset({"A", "AM", "T"})


# ── HOT STANDBY: the same feed on two connections, applied once (2026-11-19) ────────────────────────
# Massive confirmed (support, 2026-11-19) that both of our stocks connections may carry the same
# channels at once. bar_stream runs two sockets with the same subscriptions when INGEST_HOT_STANDBY
# is on, so one dropping leaves the other delivering; every AM/A/T event then arrives TWICE and must
# be applied ONCE (a trade applied twice doubles its volume). The key is the event's identity AND its
# values: a duplicate is byte-for-byte the same event; an aggregate the vendor re-sends with corrected
# values for the same window is NOT a duplicate and is applied.
def dedup_key(ev) -> Optional[tuple]:
    """The duplicate key of an AM/A/T event, or None (status events, anything else: never dropped)."""
    if not isinstance(ev, dict):
        return None
    k = ev.get("ev")
    if k == _TRADE_EVENT_TYPE:
        return ("T", ev.get("sym"), ev.get("q"), ev.get("i"), ev.get("x"), ev.get("t"), ev.get("p"), ev.get("s"))
    if k in ("A", "AM"):
        return (k, ev.get("sym"), ev.get("s"), ev.get("e"), ev.get("o"), ev.get("h"), ev.get("l"), ev.get("c"), ev.get("v"))
    return None


class EventDedup:
    """`first(ev)`: True the first time an event is seen within `window_s` (by arrival time), False
    for its copy from the other connection. Two generations swapped every `window_s / 2`, so a key is
    remembered for between window/2 and window seconds and memory stays bounded by the event rate
    (the copies of one event arrive milliseconds apart, from the same vendor stream). Thread-safe
    enough for its single caller: both sockets run on bar_stream's one event loop."""

    def __init__(self, window_s: float = 10.0, monotonic: Callable[[], float] = time.monotonic):
        self.half = float(window_s) / 2.0
        self._mono = monotonic
        self._cur: set = set()
        self._prev: set = set()
        self._swap_at = self._mono() + self.half
        self.kept = 0
        self.dropped = 0

    def generations(self) -> tuple:
        """(the keys of now, the ones before), after the swap that is due."""
        now = self._mono()
        if now >= self._swap_at + self.half:
            # a whole window with no rotation (a quiet feed): everything remembered is too old
            self._prev, self._cur = set(), set()
            self._swap_at = now + self.half
        elif now >= self._swap_at:
            self._prev, self._cur = self._cur, set()
            self._swap_at = now + self.half
        return self._cur, self._prev

    def first(self, ev) -> bool:
        key = dedup_key(ev)
        if key is None:
            return True
        cur, prev = self.generations()
        if key in cur or key in prev:
            self.dropped += 1
            return False
        cur.add(key)
        self.kept += 1
        return True

    def stats(self) -> dict:
        return {"kept": self.kept, "dropped": self.dropped, "remembered": len(self._cur) + len(self._prev)}


def apply_frame(raw_msg, ctx: FrameContext) -> int:
    """Process one raw WS frame. Returns the number of events in it (0 for bad JSON).

    Never raises for a bad frame or a failing callback: a bad frame is skipped, a
    callback error is logged (on_bar) or swallowed (listeners), exactly as before.
    """
    try:
        payload = read_frame(raw_msg)
    except json.JSONDecodeError:
        return 0
    # Massive frames messages as a JSON array of events
    return apply_events(payload if isinstance(payload, list) else [payload], ctx)


def apply_events(events: list, ctx: FrameContext) -> int:
    """The events of one frame, one after the other (`apply_frame`)."""
    on_bar = ctx.on_bar
    active = ctx.active
    listeners = ctx.trade_listeners
    universe = ctx.universe
    on_universe_am = ctx.on_universe_am
    count_event = ctx.count_event
    note_am_lag = ctx.note_am_lag
    logger = ctx.logger
    dedup = ctx.dedup
    for ev in events:
        # HOT STANDBY: the other connection already delivered this exact event (EventDedup).
        if dedup is not None and not dedup(ev):
            continue
        if isinstance(ev, dict):
            _ec = ev.get("ev")
            if _ec in COUNTED_EVENTS and count_event is not None:
                count_event(_ec, ev)
        parsed = parse_aggregate_event(ev)
        if parsed is None:
            # Status events: routine per-subscription "success" acks arrive in bursts
            # of up to ~133 (one per active symbol) on every resubscribe, and each
            # logger.info is a SYNCHRONOUS write on the WS event-loop task — 10+/ms of
            # it added latency to every request the pod served (seen in a congestion
            # diagnosis). Log routine acks at DEBUG; keep real problems (auth/error) at INFO.
            if isinstance(ev, dict) and ev.get("ev") == "status":
                _st = ev.get("status")
                if _st in ("success", "connected", "auth_success"):
                    logger.debug("[bar_stream] status: %s", _st)
                else:
                    logger.info("[bar_stream] status: %s (%s)", _st, ev.get("message"))
                    if ctx.on_status is not None:
                        try:
                            ctx.on_status(_st)
                        except Exception:  # noqa: BLE001 - a hook never breaks the frame loop
                            pass
            continue
        kind = parsed["kind"]
        sym = route_name(parsed["sym"])
        # T events carry "trade" dict; AM/A events carry "bar" dict
        payload_dict = parsed["trade"] if kind == "T" else parsed["bar"]
        if kind == "AM" and note_am_lag is not None:
            note_am_lag(ev.get("e"))
        if universe and kind == "AM":
            if on_universe_am is not None:
                try:
                    on_universe_am(sym, payload_dict)
                except Exception as ing_err:
                    logger.debug("[bar_stream] universe ingest error: %s", ing_err)
            # The wildcard delivers every ticker; only the ones a chart or owner
            # subscribed reach the broadcaster.
            if sym not in active:
                continue
        try:
            on_bar(sym, payload_dict, kind)
        except Exception as cb_err:
            logger.warning("[bar_stream] on_bar callback error: %s", cb_err)
        # Fan T. prints to any extra listeners (NH/NL print tap).
        # Guard keeps this zero-cost when none are registered.
        if kind == "T" and listeners:
            for _lst in listeners:
                try:
                    _lst(sym, payload_dict)
                except Exception:
                    pass
    return len(events)


# ── TRADES IN RUNS (2026-12-31) ─────────────────────────────────────────────────────────────────────
# At 15:50 and 15:55 ET that day (the exchanges publish the closing auction's figures), at the open and at the close, trades come
# several times as fast as one core can take them one by one: 65 us each, 15,000 a second. Every live price was up to 12 s late.
# Most of the 65 us are not the trade's: its ticker's candles, prices and counters are looked up, judged and sent for each one,
# and only what the last one left is ever seen. So of the frames that wait (bar_stream.FrameLine) the trades are put together by
# ticker and applied in one go, in the order they came. The more wait, the longer the runs, and the less each costs.
#   * What a ticker's map, prices and counters hold afterwards is what they hold after one at a time, and what is sent last is
#     the same: tests/test_stream_trades_in_runs.py plays random days both ways.
#   * An AM says "this minute's trades came before me": whatever is not a plain trade is applied the old way (`apply_events`),
#     after the trades that wait of the same ticker.
#   * A trade with anything unusual in it (a price that is a text, a time that is none) is not a plain one. A plain one cannot fail
#     on its way; should a run fail all the same, the reader goes back to one at a time (`FrameLine._turn`), and the minute bars
#     put right what that run lacks.
_NUMBER = (int, float)
_END_OF_TIME = 4_000_000_000_000         # ms: the year 2096
#: `dedup_key` of a trade in one step. An event without one of these is no plain trade.
_TRADE = operator.itemgetter("ev", "sym", "q", "i", "x", "t", "p", "s")
#: the condition lists that were found to be plain numbers: a few hundred there are
_plain_conditions: set = {()}


def _look_at_conditions(c: tuple) -> None:
    """ValueError: not a list of plain numbers."""
    if not all(type(x) is int and 0 <= x < 100_000 for x in c):
        raise ValueError("conditions")
    if len(_plain_conditions) < 20_000:
        _plain_conditions.add(c)


def _read_look(raws: list, logger) -> list:
    """The events of frames that arrived together, in order. One read for all of them; if that fails, each by itself."""
    if len(raws) > 1:
        try:
            comma, a, b = (b",", b"[", b"]") if type(raws[0]) is bytes else (",", "[", "]")
            got = orjson.loads(a + comma.join(raws) + b) if FAST_READ else ()
            if len(got) == len(raws):
                return [ev for x in got for ev in (x if type(x) is list else (x,))]
        except (ValueError, TypeError):                      # (TypeError: text and bytes in one look)
            pass
    out: list = []
    for raw in raws:
        try:
            x = read_frame(raw)
        except json.JSONDecodeError:
            continue
        except Exception as e:  # noqa: BLE001 - what is wrong with one frame stops at that frame, as in the reader's line
            logger.warning("[bar_stream] a frame could not be worked off: %s: %s", type(e).__name__, e)
            continue
        out.extend(x if type(x) is list else (x,))
    return out


def _give(ctx: FrameContext, sym: str, run: list, failed: list) -> None:
    try:
        ctx.on_trades(route_name(sym), run)
    except Exception as e:  # noqa: BLE001 - it takes no other run with it (`apply_frames` says it when all is done)
        failed.append(e)
    for _lst in ctx.trade_listeners:
        for t, p, s, c in run:
            try:
                _lst(route_name(sym), {"t": t, "p": p, "s": s, "c": c if c is None else list(c)})
            except Exception:  # noqa: BLE001
                pass


def apply_frames(frames: list, arrived: Callable[[float], float]) -> None:
    """`apply_frame` for the frames that wait: [(when it arrived, raw, its connection's context)], in that order.
    `arrived(when)` is told of each moment before its events are looked at (the filter's clock) and answers with it in wall ms.
    Raises, after everything else is done, what a run failed with."""
    runs: dict = {}                      # ticker -> its trades that wait to be given
    seen: list = []                      # (when they arrived, wall ms; the `t` of every new trade)
    failed: list = []
    ctx, i, n = None, 0, len(frames)
    while i < n:
        when, raw, ctx = frames[i]
        i += 1
        raws = [raw]
        while i < n and frames[i][0] == when and frames[i][2] is ctx:       # one look at one socket
            raws.append(frames[i][1])
            i += 1
        recv_ms, copies = arrived(when), ctx.copies
        events = _read_look(raws, ctx.logger)
        try:
            keys = list(map(_TRADE, events))
        except (KeyError, TypeError):    # something else among them
            keys = None
        known = None
        if copies is not None and keys:
            known, before = copies.generations()
            size = len(known)
            try:
                if known.issuperset(keys):                   # the other connection brought all of it
                    copies.dropped += len(keys)
                    continue
            except TypeError:            # (a list in a key: not a plain trade, below)
                pass
        times: list = []
        for k, ev in enumerate(events):
            try:
                key = _TRADE(ev) if keys is None else keys[k]
                kind, sym, _q, _i, _x, t, p, s = key
                plain = (kind == "T" and type(t) is int and 0 <= t < _END_OF_TIME and type(p) in _NUMBER
                         and type(s) in _NUMBER and type(sym) is str and sym != "")
                if plain:
                    c = ev.get("c")
                    if c is not None:
                        c = tuple(c)
                        if c not in _plain_conditions:
                            _look_at_conditions(c)
                if plain and copies is not None:
                    if known is None:
                        known, before = copies.generations()
                        size = len(known)
                    known.add(key)
                    if len(known) == size:                   # the other connection's copy of it
                        copies.dropped += 1
                        continue
                    if key in before:
                        known.discard(key)
                        copies.dropped += 1
                        continue
                    size += 1
                    copies.kept += 1
            except (KeyError, TypeError, ValueError):
                plain = False
            if plain:
                times.append(t)
                run = runs.get(sym)
                if run is None:
                    runs[sym] = [(t, p, s, c)]
                else:
                    run.append((t, p, s, c))
                continue
            known = None                                     # (what follows may add to the filter itself)
            sym = ev.get("sym") if type(ev) is dict else None
            if type(sym) is str and sym in runs:
                _give(ctx, sym, runs.pop(sym), failed)
            try:
                apply_events([ev], ctx)
            except Exception as e:  # noqa: BLE001 - what is wrong with one event stops at that event
                ctx.logger.warning("[bar_stream] an event could not be worked off: %s: %s", type(e).__name__, e)
        if times:
            seen.append((recv_ms, times))
    for sym, run in runs.items():
        _give(ctx, sym, run, failed)
    if seen and ctx.count_trades is not None:
        ctx.count_trades(seen)
    if failed:
        raise failed[0]
