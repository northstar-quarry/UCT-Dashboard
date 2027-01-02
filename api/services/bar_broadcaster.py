"""In-memory state and subscriber routing for real-time bars.

ONE source of truth per symbol: a PER-MINUTE MAP (minute_ms -> minute state).
Every (sym, tf) developing bar is DERIVED from that map, never accumulated in a
per-tf partial. That is what makes the stream TradingView-correct:

- T (per-trade tick, the primary input) updates ONLY the minute its TRADE
  timestamp falls in (never server receive time). Out-of-order trades are
  placed by timestamp: the minute's open is its earliest last-sale-eligible
  trade, its close the latest, high/low the extremes of high/low-eligible
  trades (SIP sale-condition filter, `trade_conditions.classify`), volume the
  sum of every print. A late trade at a bucket boundary lands in the old bucket.
- AM (authoritative 1-min close) REPLACES ONLY ITS OWN MINUTE (D6). The current
  minute's T accumulation is untouched, so the developing close never snaps
  back and volume never dips; the bucket high can only move down when an AM
  authoritatively corrects an earlier minute. An AM that arrives after its
  bucket closed is applied, and the corrected bucket is re-emitted with
  `final: true` (D7).
- A (per-second aggregate) never moves a bar (D5). Its prices are computed over
  ALL prints of the second and carry no condition codes, so it cannot be
  filtered; every trade it summarises also arrives as a T event (bar_stream
  subscribes T.<sym> with every A.<sym>), so dropping its close nudge loses
  nothing and removes the ghost-close class by construction. Only its `av`
  (cumulative day volume, for the quote feed) is kept.
- Subscribe mid-bucket: `ensure_seeded(sym)` folds the stored/REST 1-min bars of
  the day into the map (authoritative for completed minutes) so a subscriber
  sees the true bucket-to-date O/H/L/V, not "since I subscribed" (D8). A new
  subscriber also gets the current bucket immediately.
- Emission is throttled to 10 Hz per (sym, tf) WITH A TRAILING FLUSH (D9): the
  last update of a burst is always delivered within one throttle window. Bucket
  closes, AM bars and seeds bypass the throttle.

Wire shape (unchanged + additive): `{"sym", "tf", "bar": {t, o, h, l, c, v,
final, trade_ts?}}`, plus `"session"` on 60m. `t` is the bucket start (ms).
`final` is true once the bucket is no longer developing (data for a later bucket
arrived, or the AM for its last minute did); a later correction re-emits the same
`t` with `final: true` again. `trade_ts` is the unix-ms timestamp of the last
trade included (omitted when only AM/seed data is known).

Ordering contract. Per (sym, tf) a flush sends its bars in ascending `t`. An
OLDER-`t` frame (the late-AM correction of a closed bucket, which typically
lands ~1-2 s after the next bucket opened) is sent ONLY to subscribers that
opted in (`subscribe(..., v2=True)`, `/api/stream/bars?v=2`). Legacy
subscribers never receive a frame whose `t` is older than one they already got,
so a consumer that blindly takes `bar.c` as "the live price" can never snap
back to the previous minute's close.

Buckets come from `bar_rollup.tv_bucket_bounds` (the single TradingView bucket
helper): 60m is session-aligned, `session="rth"` (9:30, 10:30 ... 15:30) or
`"eth"` (clock hours 04:00 ... 19:00).

Reference counting: subscribe() returns a Queue. Caller must call unsubscribe() with the
same queue when done. on_last_unsubscribe is invoked when (sym, *) drops to zero
subscribers across all timeframes — used to tell bar_stream.py to unsubscribe upstream.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import asyncio
import logging
import os
import threading
import time as _time
from typing import Callable, Optional

from api.services.bar_rollup import TF_TO_SECONDS, tv_bucket_bounds  # noqa: F401 (TF_TO_SECONDS re-export)
from api.services import trade_conditions
from api.services import extended_session, overnight_session

_logger = logging.getLogger(__name__)

# ⭐ THE PER-PAIR EMIT THROTTLE IS A KNOB (2026-11-25, objective 2, gap 4). Leading edge + one trailing
# flush per (symbol, series): a trade inside the window waits for the trailing flush (half the window
# on average under flow). BARS_EMIT_THROTTLE_MS on the service that runs the broadcaster (stream-ingest
# in production; web in local mode). Unset = 100 ms, the value before the knob; clamped 10..1000.
EMIT_THROTTLE_DEFAULT_MS = 100


def emit_throttle_ms_from_env() -> int:
    raw = (os.environ.get("BARS_EMIT_THROTTLE_MS") or "").strip()
    if not raw:
        return EMIT_THROTTLE_DEFAULT_MS
    # (review of #2755) read when the broadcaster is BUILT: an exception here stops IngestRuntime (the whole live
    # feed), so anything unusable is the default: not a number, inf / nan (OverflowError / ValueError), and 0 or
    # below ("unset", never the most aggressive value).
    try:
        v = int(float(raw))
    except (ValueError, OverflowError):
        _logger.warning("[bar_broadcaster] BARS_EMIT_THROTTLE_MS=%r is not usable: %d ms", raw[:20], EMIT_THROTTLE_DEFAULT_MS)
        return EMIT_THROTTLE_DEFAULT_MS
    if v <= 0:
        return EMIT_THROTTLE_DEFAULT_MS
    return min(1000, max(10, v))

ROLLUP_TFS = ("5", "15", "30", "60")  # plus "1"; every tf is derived from the per-minute map.

# Internal subscription keys: tf for RTH, "60e" for the 60m extended-hours view.
# 1/5/15/30 buckets are identical in both sessions, so only 60m needs two keys.
_KEY_SPEC = {
    "1": ("1", "rth"), "5": ("5", "rth"), "15": ("15", "rth"), "30": ("30", "rth"),
    "60": ("60", "rth"), "60e": ("60", "eth"),
}
_ALL_KEYS = tuple(_KEY_SPEC)

_MINUTE_MS = 60_000
# How far back (trade time) a minute stays correctable. 3h covers the developing
# 60m bucket plus the one before it (a 60m bucket starts <= 60 min before now).
_RETAIN_MS = 3 * 60 * _MINUTE_MS

# ⭐ THE EXTENDED SESSION, AT THE LIVE GATE (2026-11-25, the follow-up to #2781). A print at 20:00:05 ET used to open a
# live 20:00 minute (and a 20:00 60m eth bar) that the store's serve path now refuses; the client kept it, because a
# delta answer never deletes a bar. `_accept_minute` therefore refuses a minute outside its ET trading day's extended
# session for every name the session governs (`extended_session.applies` / `inside`, the one rule; both cached, so
# this costs a dict lookup per trade).
_session_applies: dict[str, bool] = {}


def _session_minute_ok(sym: str, m_ms: int) -> bool:
    try:
        ap = _session_applies.get(sym)
        if ap is None:
            ap = _session_applies[sym] = bool(extended_session.applies(sym))
        if (not ap) or extended_session.inside(int(m_ms) // 1000):
            return True
        # ⭐ THE OVERNIGHT SESSION IS LIVE TOO (2026-12-10). From 21:00 to 04:00 ET on a night before a trading day
        # (`overnight_session.on_tape`) a stock's trades form live bars like any other session's, so a chart in the
        # 24-hour view builds its candle tick by tick. Nothing stores them (the live store and the REST developing
        # row keep their own extended-session rule) and a chart in any other view refuses the frame at its store
        # (app/src/data/barStore/reducer.js `_offSession`). OVERNIGHT_LIVE_FRAMES_DISABLED=1 closes it again.
        return _overnight_live() and overnight_session.on_tape(int(m_ms) // 1000)
    except Exception:                      # noqa: BLE001 - the gate must never stop the tape
        return True


def _overnight_live() -> bool:
    import os
    return os.environ.get("OVERNIGHT_LIVE_FRAMES_DISABLED", "").strip() != "1"


#: `print_counts`' answer for a print the live feed does not notice at all (compared with `is`): the feed's own clock must
#: not move by it either, or a name that last traded at the 16:00 close would lose its minutes (_RETAIN_MS) at 19:00.
IGNORED = (False, False, False)
_PRIOR_REFERENCE = 22          # the vendor's "Prior Reference Price"


def print_counts(conditions, t_ms: int) -> tuple:
    """What a print may move, (high / low, last, volume): `trade_conditions.classify3`, and two rules on top of it.

    ⭐ A PRINT THAT ADDS NO SHARES SETS NO PRICE OUTSIDE THE REGULAR SESSION (2026-12-31). At 19:00 ET the listing market
    reports a NYSE name's official close once more (condition 38, Corrected Consolidated Close). The vendor's table lets
    it move open / close and high / low but not the volume, so it opened a flat live candle at a price nobody traded at:
    KO on 2026-12-30 at 94.11, where the last trade was 94.20 and the next one, at 19:19, 94.2655 (BHP and BCS alike;
    OWL's 19:00 half hour opened at 9.27 instead of 9.3379). It moved the last price of lists and headers the same way.
    The vendor's own minute bars leave it out, alone in its minute or not: of 302 bars of 19:00 ET with real trades in
    them (48 NYSE names, 48 days) 7 % open at the official close, as in the minutes around it (3 to 6 %).

    ⭐ A BLOCK REPORTED LATER AT AN OLDER PRICE IS NO PART OF AN EXTENDED-HOURS CANDLE (2026-12-31). After the close, blocks
    done at the official closing price are still being reported: Form T and "Prior Reference Price", 12 and 22. By the
    vendor's table 22 may move high / low and the volume, and 12 is never held against an evening trade
    (trade_conditions._SESSION_CODES). So until its minute ended the running candle of a liquid name had a wick to the
    close and a multiple of its real volume. The vendor's own minute bars have neither its price nor its shares: in 10 of
    10 such minutes (six liquid names, that evening) volume, high and low are those of the other prints. Inside the regular
    session the table decides as before."""
    hl_ok, last_ok, vol_ok = trade_conditions.classify3(conditions, ts_ms=t_ms)
    if not vol_ok and (hl_ok or last_ok) and not trade_conditions.in_regular_session(t_ms):
        return IGNORED
    # (`not last_ok`: by the table 22 never sets the last price; with the filter off everything does, and this rule is off too)
    if (not last_ok and isinstance(conditions, (list, tuple)) and _PRIOR_REFERENCE in conditions
            and (12 in conditions or 13 in conditions) and not trade_conditions.in_regular_session(t_ms)):
        return IGNORED
    return hl_ok, last_ok, vol_ok


def _key_for(tf: str, session: str = "rth") -> str:
    if tf != "1" and tf not in ROLLUP_TFS:
        raise ValueError(f"Unsupported tf: {tf!r}")
    if session not in ("rth", "eth"):
        raise ValueError(f"Unsupported session: {session!r}")
    return "60e" if (tf == "60" and session == "eth") else tf


# ── Telemetry (GIL-atomic plain ints/floats, off the _lock hot path) ──
# The single clearest "push is silently dead — everyone fell back to Finnhub" signal is
# bars_emitted_total flat + last_emit_at old while stream_bars connections > 0 during RTH.
_bars_emitted_total = 0     # bar dispatches that reached >=1 subscriber
_bars_dropped_total = 0     # slow-consumer QueueFull drops (was silently swallowed)
_last_emit_at = 0.0         # epoch seconds of the last dispatch
_trailing_flush_total = 0   # D9 trailing flushes that delivered a throttled update
_final_emits_total = 0      # bars emitted with final=true (closes + late corrections)
_seed_total = 0             # D8 successful seeds
_seed_fail_total = 0        # D8 seed fetches that raised / returned nothing
#: Coverage: T requested, no trade arrived yet — no minute is known whole (sorts after any ms).
_COVER_PENDING = 1 << 62
#: Coverage: a REST minute bar is taken as the whole minute only this long after it ended.
_SEED_SETTLE_MS = 2_000
#: Coverage: how far before the gap minute a seed vouches for every minute (the widest bucket).
_COVER_LOOKBACK_MS = 60 * _MINUTE_MS
#: Coverage: a first trade stamped this long before T was requested is a straggler, not the flow.
_STRAGGLER_MS = 2_000
#: ⛔ (2026-12-31) T GIVEN UP AND ASKED FOR AGAIN within seconds (a chart left and opened again before it was kept, or kept just after
#: it was left): trades of the OLD subscription may still wait here, and the first of them was taken for the first of the new one. The
#: trades of the pause, which the vendor never sent, were then fetched by nobody: the running candle lacked them (its high, its low)
#: until the minute's own bar. What is stamped before the second asking, or so soon after it that the vendor cannot have answered yet,
#: is not the new flow: the tape supplies it.
_T_AGAIN_MS = 150


class _Minute:
    """One minute of one symbol. Prices are None until an eligible print/bar."""
    __slots__ = ("o", "o_ts", "h", "l", "c", "c_ts", "v", "last_ts", "auth", "seeded", "seed_only", "rest")

    def __init__(self):
        self.o = None
        self.o_ts = 0
        self.h = None
        self.l = None
        self.c = None
        self.c_ts = 0
        self.v = 0
        self.last_ts = None   # unix ms of the latest T trade seen for this minute
        self.auth = False     # True = AM / completed-REST bar (T can no longer change it)
        self.seeded = False   # True = a REST partial covered this minute's start (coverage)
        # True = the minute is the vendor's REST 1-min bar a SEED wrote, and nothing the live feed saw (an AM, a trade)
        # has touched it since (snapshot_bars `skip_seeded_before_ms`)
        self.seed_only = False
        self.rest = False     # True = its authoritative values are a seed's REST bar, not the stream's own AM


def _default_tape_probe(sym: str, at_ms: int) -> bool:
    """Coverage: does the vendor's tape hold a print at/after `at_ms` yet? Raises on error."""
    from api.services import bars_fetch
    return bars_fetch.tape_reaches(sym, at_ms)


def rest_post_close_mark_from_env() -> bool:
    """BARS_REST_POST_CLOSE_MARK_ENABLED == '1' (read when a BarBroadcaster is built). Set it on stream-ingest ONLY: a
    web pod's local broadcaster reads the same variable. Over the ingest feed the mark travels in the batch's opaque
    `ext.rpc`, never in the strict bar, so it may be armed in any deploy order: a reader without it relays as before."""
    return os.environ.get("BARS_REST_POST_CLOSE_MARK_ENABLED", "0").strip() == "1"


def _post_close(start_ms: int) -> bool:
    """The bucket starting at `start_ms` lies in its ET day's POST-MARKET: from the regular close (16:00, 13:00 on an
    early close) to the extended close four hours later. Never raises (False)."""
    try:
        from datetime import datetime
        from api.services import bar_rollup
        dt = datetime.fromtimestamp(int(start_ms) / 1000, bar_rollup._et_zone())
        close = bar_rollup._rth_close_min(dt.year * 10000 + dt.month * 100 + dt.day)
        return close <= dt.hour * 60 + dt.minute < close + 240
    except Exception:  # noqa: BLE001 - unknown: send as before
        return False


def seed_days(now_s: float) -> tuple[str, str]:
    """The vendor date range a seed asks for at unix second `now_s`: today's New York date through the trading day the
    instant belongs to.
    ⛔ (2026-12-10, 200 names live at night) THE VENDOR FILES AN OVERNIGHT MINUTE UNDER THE TRADING DAY IT ENDS IN: from
    20:00 ET tonight's minutes are under TOMORROW's date. Asked for today alone, a seed between 20:00 and midnight held
    none of them, coverage then marked those minutes known-empty, and every overnight candle forming when a chart opened
    was built from the minutes after it opened (SPY 45m showed one minute of its bucket)."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from api.services import overnight_session
    today = datetime.fromtimestamp(int(now_s), ZoneInfo("America/New_York")).date()
    last = max(today, overnight_session.trade_date(now_s))
    return today.isoformat(), last.isoformat()


def _default_seed_fetcher(sym: str) -> list[dict]:
    """Today's (ET) stored/REST 1-min bars as {t(ms), o, h, l, c, v}, tonight's overnight minutes included."""
    import time as _t
    from api.services import bars_fetch
    first, last = seed_days(_t.time())
    # raise_errors: a vendor ERROR must not read as "no bars today" (coverage retries an error)
    bars = bars_fetch._fetch_intraday_range(sym, "1", first, last, raise_errors=True)
    out = []
    for b in bars or []:
        t = int(b["t"])
        out.append({**b, "t": t * 1000 if t < 10_000_000_000 else t})
    return out


def _default_trades_fetcher(sym: str, from_ms: int, to_ms: int) -> list:
    """Coverage: the vendor's trades with SIP time in [from_ms, to_ms) as
    [(t ms, price, size, conditions)] — the same fields the T feed carries. Raises on error."""
    from api.services import bars_fetch
    return bars_fetch.fetch_trades_between(sym, from_ms, to_ms)


class BarBroadcaster:
    def __init__(self,
                 on_first_subscribe: Optional[Callable[[str], None]] = None,
                 on_last_unsubscribe: Optional[Callable[[str], None]] = None,
                 *,
                 clock_ms: Optional[Callable[[], int]] = None,
                 scheduler: Optional[Callable[[float, Callable[[], None]], None]] = None,
                 seed_fetcher: Optional[Callable[[str], list]] = None,
                 publisher: Optional[Callable[[asyncio.Queue, asyncio.AbstractEventLoop, dict], None]] = None,
                 mark_rest_post_close: Optional[bool] = None):
        # sym -> {minute_ms -> _Minute}: THE state. Every tf's bar is derived from it.
        self._minutes: dict[str, dict[int, _Minute]] = {}
        # sym -> highest event timestamp seen (trade ts, or AM minute end) — the
        # stream's own notion of "now", in TRADE time.
        self._hwm: dict[str, int] = {}
        self._pruned_at: dict[str, int] = {}
        # (sym, key) -> bucket starts whose bar changed since the last emit
        self._dirty: dict[tuple[str, str], set[int]] = {}
        # C1: store (queue, loop) tuples so _emit can use call_soon_threadsafe
        # (queue, loop, v2): v2 subscribers also receive older-t `final` corrections.
        self._subscribers: dict[tuple[str, str], set[tuple[asyncio.Queue, asyncio.AbstractEventLoop, bool]]] = {}
        # (sym, key) -> newest bucket start sent to that key's LEGACY subscribers
        self._legacy_hi: dict[tuple[str, str], int] = {}
        self._sym_keys: dict[str, set[str]] = {}
        # Quote-feed INTEREST refcount (per symbol). The live-price SSE
        # (/api/stream/prices) needs Massive ticks for watchlist/theme/header
        # symbols, but it reads the developing bar directly (get_last_price) and
        # must NOT create a per-(sym,tf) subscriber queue — that would dispatch a
        # throttled tick into the request event loop for every watched symbol
        # (the 524 surface). Interest keeps the symbol subscribed upstream + its
        # minute map alive, WITHOUT any queue dispatch.
        self._interest: dict[str, int] = {}
        # Latest ACCUMULATED day volume per symbol (Massive `av` on AM/A aggregate
        # events) — a live-ticking source for the quote feed's Volume column,
        # served via get_last_price. Lock-free (atomic int assignment / read).
        self._day_volume: dict[str, int] = {}
        self._lock = threading.Lock()
        self._on_first_subscribe = on_first_subscribe or (lambda sym: None)
        self._on_last_unsubscribe = on_last_unsubscribe or (lambda sym: None)
        # Throttle: 10 Hz max per (sym, key) + trailing flush (D9).
        self._last_emit_ms: dict[tuple[str, str], int] = {}
        self._flush_pending: set[tuple[str, str]] = set()
        # (sym, key) -> {bucket start -> last bar sent}: never send an identical
        # frame twice (e.g. the closed bucket re-marked at the boundary).
        self._last_sent: dict[tuple[str, str], dict[int, dict]] = {}
        self._emit_throttle_ms: int = emit_throttle_ms_from_env()
        self._emit_base_ms: int = self._emit_throttle_ms
        # `rest_post_close` on the frames it applies to (see `_rest_post_close_ended`); BARS_REST_POST_CLOSE_MARK_ENABLED=1
        # on stream-ingest (over the feed it rides in the batch's `ext.rpc`: no deploy order)
        self._mark_rpc: bool = (mark_rest_post_close if mark_rest_post_close is not None
                                else rest_post_close_mark_from_env())
        # (sym, key) -> newest contract `rev` dispatched (HLC ms; see `_dispatch`).
        self._rev: dict[tuple[str, str], int] = {}
        self._clock_ms = clock_ms or (lambda: int(_time.time() * 1000))
        self._scheduler = scheduler or self._default_schedule
        self._seed_fetcher = seed_fetcher or _default_seed_fetcher
        # Publisher seam (ingest PR1): HOW a derived frame reaches one subscriber queue.
        # Default = today's cross-thread hop (call_soon_threadsafe onto the queue's own
        # loop). The stream-ingest relay (PR5) passes a same-loop publisher instead.
        # Called under self._lock, in dispatch order, once per (frame, subscriber).
        self._publish = publisher or self._threadsafe_publish
        # sym -> ET session day (YYYYMMDD) it was seeded for: a symbol that stays
        # subscribed overnight is re-seeded for the next session (F5).
        self._seeded: dict[str, int] = {}
        self._seed_failed_at: dict[str, int] = {}   # sym -> clock ms of the last empty/failed seed
        self._seed_retry_ms: int = 60_000
        # ⭐ COVERAGE (owner 2026-11-23: "the current candle should be completely accurate as if
        # they were already watching it. It should not change."). sym -> clock ms from which the
        # minute map holds EVERY trade (T (re)started there). A minute that began before it is
        # known only through an AM / REST bar (auth) or a seed (seeded); until then any bucket
        # containing it is NOT derived: never emitted, never snapshotted, so no client ever sees
        # a candle built from part of its minute. Absent = no gap (the seed or AM covered it, or
        # this process never declared one: the in-web local mode is unchanged).
        self._cover_from: dict[str, int] = {}
        self._gap: dict = {}                # sym -> (minute M ms, first-trade ms B): see Coverage
        self._t_floor: dict = {}            # sym -> B+1: feed trades stamped before it are dropped
        self._flow_from: dict = {}          # sym -> a trade stamped before it (ms) is not the flow T was last requested for
        self._reseed_on_flow: set = set()   # seeded while coverage was still pending
        self._reseed_wanted: set = set()    # ...and their first trade has since arrived
        # D3 CP3 (G3): monotonic-ms of the last AM/A/T event received for this symbol,
        # across every tf -- the bars lane's own staleness answer, mirroring
        # realtime_stream.get_last_seen for the quote lane. Read by last_tick_age().
        # No caller yet -- see the inertness rail in tests/test_d3_cp3_staleness_reader.py.
        self._last_tick_wall_ms: dict[str, int] = {}

    # ── Subscription management (called from SSE endpoint coroutines) ──

    def subscribe(self, sym: str, tf: str, session: str = "rth", v2: bool = False) -> asyncio.Queue:
        sym = sym.upper()
        k = _key_for(tf, session)
        key = (sym, k)
        q: asyncio.Queue = asyncio.Queue(maxsize=64)
        # C1: capture the calling coroutine's loop so _emit can dispatch safely
        loop = asyncio.get_running_loop()
        with self._lock:
            had_any = self._symbol_wanted(sym)
            self._subscribers.setdefault(key, set()).add((q, loop, bool(v2)))
            self._sym_keys.setdefault(sym, set()).add(k)
            # Hand the new subscriber the current bucket right away (it may have
            # joined mid-bucket of a symbol other charts already stream).
            hwm = self._hwm.get(sym)
            snap = self._derive(sym, k, tv_bucket_bounds(hwm, *_KEY_SPEC[k])[0]) if hwm else None
            if snap is not None:
                # Put under the lock (we are on the queue's own loop): anything the
                # WS thread derives later is queued behind it, never ahead of it.
                self._safe_put(q, self._msg(sym, k, snap))
        if not had_any:
            try:
                self._on_first_subscribe(sym)
            except Exception as e:
                _logger.warning("[bar_broadcaster] on_first_subscribe(%s) failed: %s", sym, e)
        return q

    def subscribe_sink(self, sym: str, tf: str, sink, session: str = "rth") -> None:
        """stream-ingest (PR4b): register `sink` as a v2 subscriber of (sym, tf).

        Like subscribe(), but no queue and no event loop: every frame for the key,
        older-t corrections included (v2), goes to the PUBLISHER as
        `publisher(sink, None, msg)`, which needs a publisher that knows sinks (the
        default cross-thread one does not). No subscribe-time snapshot is put: the
        ingest feed snapshots per client connection (`snapshot_bars`). Release with
        unsubscribe(sym, tf, sink, session)."""
        sym = sym.upper()
        k = _key_for(tf, session)
        with self._lock:
            had_any = self._symbol_wanted(sym)
            self._subscribers.setdefault((sym, k), set()).add((sink, None, True))
            self._sym_keys.setdefault(sym, set()).add(k)
        if not had_any:
            try:
                self._on_first_subscribe(sym)
            except Exception as e:
                _logger.warning("[bar_broadcaster] on_first_subscribe(%s) failed: %s", sym, e)

    def hwm_ms(self, sym: str) -> Optional[int]:
        """The symbol's trade-time high-water mark (unix ms), or None."""
        with self._lock:
            return self._hwm.get(sym.upper())

    def seeded_only_closed_before(self, sym: str, k: str, start: int, before_ms: int) -> bool:
        """Is bucket `start` of key `k` one `snapshot_bars(skip_seeded_before_ms=before_ms)` leaves out: ended at or before
        `before_ms`, every minute of it a seed's vendor REST bar? (the runtime's live publish path asks it per client;
        called under the broadcaster's lock, from its publisher)"""
        tf, sess = _KEY_SPEC[k]
        _, end = tv_bucket_bounds(start, tf, sess)
        return end <= before_ms and self._seed_only_bucket(sym.upper(), k, start)

    def _seed_only_bucket(self, sym: str, k: str, start: int) -> bool:
        """Every minute of bucket `start` that holds anything is the vendor's REST bar a seed wrote (see snapshot_bars)."""
        mins = self._minutes.get(sym) or {}
        tf, sess = _KEY_SPEC[k]
        _, end = tv_bucket_bounds(start, tf, sess)
        seen = False
        for m in range(start, end, _MINUTE_MS):
            st = mins.get(m)
            if st is None or (st.o is None and not st.v):
                continue
            if not st.seed_only:
                return False
            seen = True
        return seen

    def snapshot_bars(self, sym: str, tf: str, session: str = "rth",
                      lookback_ms: int = 15 * _MINUTE_MS, skip_seeded_before_ms: Optional[int] = None,
                      stats: Optional[dict] = None) -> list:
        """stream-ingest (PR4b): what a (re)connecting feed client must get for (sym, tf).

        Every bucket the minute map can derive whose END is within `lookback_ms` of
        the symbol's trade-time high-water mark, plus the developing bucket, in
        ascending t, each exactly as `_derive` builds it (closed buckets carry
        final=True). A stalled client lost its pending frames, late-AM corrections
        of closed buckets among them, so the developing bucket alone is not enough
        (PR3 review): a correction lands within seconds of its minute, and a client
        reconnects within seconds, so 15 minutes covers it many times over.

        ⛔ (2026-12-11, the market-hours sweep: 45 chart switches saw a closed bucket of TODAY change volume 0.2-2.5 s after
        their first paint, 1-95%, four of them DOWN) `skip_seeded_before_ms`: a CLOSED bucket every minute of which is the
        vendor's REST 1-min bar a seed wrote (`_Minute.seed_only`: no AM, no trade of the live feed since), and which ENDED
        at or before this time, is not sent. The client holds that bucket already, from /api/bars or the device's minute
        frames, and both carry the live AM sum: the seeded vendor aggregate (late and corrected prints included) arrived
        as a second, different truth that replaced it on screen. During the session the live AM sum is shown
        consistently; the late prints reach every copy with the nightly settle. A bucket that closed later, or that the
        live feed touched, is sent as before. `stats['seeded_skipped']` counts what was left out."""
        su = sym.upper()
        k = _key_for(tf, session)
        tfx, sess = _KEY_SPEC[k]
        with self._lock:
            hwm = self._hwm.get(su)
            mins = self._minutes.get(su)
            if hwm is None or not mins:
                return []
            floor = hwm - lookback_ms
            starts = sorted({tv_bucket_bounds(m, tfx, sess)[0] for m in mins})
            out = []
            for st in starts:
                end = tv_bucket_bounds(st, tfx, sess)[1]
                if end <= floor:
                    continue
                b = self._derive(su, k, st)
                if b is None:
                    continue
                if (skip_seeded_before_ms is not None and b.get("final") and end <= skip_seeded_before_ms
                        and self._seed_only_bucket(su, k, st)):
                    if stats is not None:
                        stats["seeded_skipped"] = stats.get("seeded_skipped", 0) + 1
                    continue
                out.append(self._mark(su, k, st, b))
            return out

    # ⭐ AFTER THE REGULAR CLOSE, AN ENDED BUCKET BUILT FROM THE SEED'S REST MINUTES IS SENT MARKED `rest_post_close`
    # (2026-12-11). With extended hours on, 20-35% of chart switches after the close repainted ~0.2 s after the first paint:
    # a just-ended post-market bar's volume (sometimes its price) jumped (META 60m 16:00 119,202 -> 286,780; GEV 15m 16:45
    # 1,277 -> 11,588, 691.00 -> 691.76). The first paint is the store (the stream's own minute bars, saved as each ended);
    # the second was a snapshot / seed flush built from the seed's read of the vendor's minute bars, which for a while carry
    # late prints at the closing price that the vendor later withdraws: in 98 of 98 disagreeing bars the smaller number won,
    # and the vendor's own minute bars read at 22:15 / 22:25 ET said META 16:00-16:59 = 119,222 and GEV 16:45-16:59 =
    # 1,277, as the store did. The server cannot tell that case from a GAP FILL (a reconnect's re-seed is how a client gets
    # the minutes it missed), so it SAYS what the bar is and the client decides: a marked final is dropped where the chart
    # already holds a final for that bucket (the store's), and applied where it holds none or a forming one. A reader that
    # ignores the field behaves as before. Unmarked as ever: regular hours and the pre-market, the developing bucket, and an
    # ended bucket the stream built from its own AM / trades.
    def _mark(self, sym: str, k: str, start: int, bar: dict) -> dict:
        """`bar` with `rest_post_close: True` where `_rest_post_close_ended` (and the mark is on); else `bar` itself."""
        if self._mark_rpc and self._rest_post_close_ended(sym, k, start):
            return {**bar, "rest_post_close": True}
        return bar

    def _rest_post_close_ended(self, sym: str, k: str, start: int) -> bool:
        """(caller holds _lock) The bucket `start` of key `k` has ENDED (in the symbol's trade time), lies in the
        post-market, and a minute of it holds a seed's REST bar rather than the stream's own (see above)."""
        tf, sess = _KEY_SPEC[k]
        end = tv_bucket_bounds(start, tf, sess)[1]
        hwm = self._hwm.get(sym)
        if hwm is None or end > hwm or not _post_close(start):
            return False
        mins = self._minutes.get(sym) or {}
        return any((x := mins.get(m)) is not None and x.rest for m in range(start, end, _MINUTE_MS))

    def unsubscribe(self, sym: str, tf: str, q: asyncio.Queue, session: str = "rth") -> None:
        sym = sym.upper()
        k = _key_for(tf, session)
        key = (sym, k)
        with self._lock:
            subs = self._subscribers.get(key)
            # C1: subs contains (queue, loop) tuples — find by queue identity
            if subs:
                match = next((t for t in subs if t[0] is q), None)
                if match:
                    subs.discard(match)
                    if not subs:
                        self._subscribers.pop(key, None)
                        ks = self._sym_keys.get(sym)
                        if ks is not None:
                            ks.discard(k)
                            if not ks:
                                self._sym_keys.pop(sym, None)
            still_any = self._symbol_wanted(sym)
            if not still_any:
                self._clear_symbol(sym)
        if not still_any:
            try:
                self._on_last_unsubscribe(sym)
            except Exception as e:
                _logger.warning("[bar_broadcaster] on_last_unsubscribe(%s) failed: %s", sym, e)

    def _clear_symbol(self, sym: str) -> None:
        """I1: drop every piece of per-symbol state (caller holds _lock)."""
        self._minutes.pop(sym, None)
        self._hwm.pop(sym, None)
        self._pruned_at.pop(sym, None)
        self._seeded.pop(sym, None)
        self._cover_from.pop(sym, None)
        self._gap.pop(sym, None)
        self._t_floor.pop(sym, None)
        self._flow_from.pop(sym, None)
        self._reseed_on_flow.discard(sym)
        self._reseed_wanted.discard(sym)
        self._day_volume.pop(sym, None)
        for k in _ALL_KEYS:
            self._dirty.pop((sym, k), None)
            self._last_emit_ms.pop((sym, k), None)
            self._flush_pending.discard((sym, k))
            self._last_sent.pop((sym, k), None)
            self._legacy_hi.pop((sym, k), None)

    def _symbol_has_any_subscriber(self, sym: str) -> bool:
        return bool(self._sym_keys.get(sym))

    def _symbol_wanted(self, sym: str) -> bool:
        """A symbol must stay subscribed upstream while ANY chart is streaming it
        (a subscriber queue) OR the quote feed holds interest in it."""
        return self._interest.get(sym, 0) > 0 or self._symbol_has_any_subscriber(sym)

    # ── Quote-feed interest (no queues; keeps the minute map alive for get_last_price) ──

    def add_interest(self, symbols) -> None:
        """Register live-price interest in symbols (refcounted). Triggers the
        upstream Massive subscription (via on_first_subscribe) so tick-by-tick
        trades start flowing into the minute map, readable via get_last_price."""
        for raw in symbols:
            sym = str(raw).upper()
            if not sym:
                continue
            with self._lock:
                was_wanted = self._symbol_wanted(sym)
                self._interest[sym] = self._interest.get(sym, 0) + 1
            if not was_wanted:
                try:
                    self._on_first_subscribe(sym)
                except Exception as e:
                    _logger.warning("[bar_broadcaster] on_first_subscribe(%s) failed: %s", sym, e)

    def remove_interest(self, symbols) -> None:
        """Release live-price interest. When a symbol has no interest AND no chart
        subscriber left, unsubscribe it upstream and drop its state."""
        for raw in symbols:
            sym = str(raw).upper()
            if not sym:
                continue
            with self._lock:
                cur = self._interest.get(sym, 0)
                if cur <= 1:
                    self._interest.pop(sym, None)
                else:
                    self._interest[sym] = cur - 1
                still = self._symbol_wanted(sym)
                if not still:
                    self._clear_symbol(sym)
            if not still:
                try:
                    self._on_last_unsubscribe(sym)
                except Exception as e:
                    _logger.warning("[bar_broadcaster] on_last_unsubscribe(%s) failed: %s", sym, e)

    # ── Reads ──

    def get_last_price(self, sym: str) -> Optional[dict]:
        """Latest Massive-derived live quote for a symbol, or None if no tick yet.

        `price` is the close of the newest priced minute (SIP-filtered T trades,
        or AM), `ts` that minute's start (ms; kept for existing callers),
        `trade_ts` the unix-ms TRADE time of that close when a trade set it (else
        the newest trade seen in that minute, else None), and `volume` the
        cumulative day volume (Massive `av`, may be None).

        FRESHNESS CONTRACT. Per-trade freshness is promised ONLY for a symbol
        with registered interest here (`add_interest`, released with
        `remove_interest` when done) or a live chart subscriber: that is what
        holds the symbol on the T channel upstream (owner "bars"). For any other
        symbol the answer rides whichever bar_stream owner happens to hold it, and
        an A event never moves the price (D5). Under STREAM_SCOPED_CHANNELS=1 a
        symbol held only by the volume owner (A/AM, no T) moves once a minute, on
        AM; a symbol no owner holds returns None or a stale minute. A caller that
        cannot register (a one-shot read inside one request) must treat the result
        as best-effort and label it with `ts`. Every caller is listed, by kind, in
        tests/test_get_last_price_consumers.py."""
        su = sym.upper()
        with self._lock:
            mins = self._minutes.get(su)
            if not mins:
                return None
            m = max(mins)         # nearly always priced: only else the whole map (up to three hours of minutes) is put in order
            for m in ((m,) if mins[m].c is not None else sorted(mins, reverse=True)):
                st = mins[m]
                if st.c is not None:
                    trade_ts = st.last_ts if st.auth else (st.c_ts if st.last_ts is not None else None)
                    return {"price": st.c, "ts": m, "trade_ts": trade_ts,
                            "volume": self._day_volume.get(su)}
        return None

    def get_partial(self, sym: str, tf: str, session: str = "rth") -> Optional[dict]:
        """The developing bar for (sym, tf) — derived exactly as it is emitted."""
        su = sym.upper()
        k = _key_for(tf, session)
        with self._lock:
            hwm = self._hwm.get(su)
            if hwm is None:
                return None
            return self._derive(su, k, tv_bucket_bounds(hwm, *_KEY_SPEC[k])[0])

    def last_tick_age(self, sym: str) -> Optional[float]:
        """D3 CP3 (G3) -- the bars lane's own staleness answer, mirroring
        realtime_stream.get_last_seen for the quote lane. Seconds since the last
        AM/A/T event for this symbol arrived, across any tf, or None if this
        symbol has never had one. Read-only; no product code calls this yet
        (see the inertness rail in tests/test_d3_cp3_staleness_reader.py) --
        this is a read path with no caller, and D3's own gate packet names
        that exact shape as the defect to avoid shipping again."""
        ms = self._last_tick_wall_ms.get(sym.upper())
        if ms is None:
            return None
        return (_time.monotonic() * 1000 - ms) / 1000.0

    # ── Inbound from bar_stream ──

    def push_aggregate(self, sym: str, payload: dict, kind: str) -> None:
        """Called from bar_stream's on_bar callback (background asyncio loop).

        `kind` is "AM" (authoritative 1-min bar {t, o, h, l, c, v, av?}),
        "A" (per-second aggregate — only its `av` is used, see module doc), or
        "T" (per-trade tick {t, p, s, c?}; t = trade timestamp ms, c = SIP
        condition codes).
        """
        sym = sym.upper()
        # D3 CP3 (G3): stamp arrival for EVERY kind (AM/A/T).
        self._last_tick_wall_ms[sym] = int(_time.monotonic() * 1000)

        if kind != "T":
            av = payload.get("av")
            if av is not None:
                try:
                    self._day_volume[sym] = int(av)
                except (TypeError, ValueError):
                    pass
            if kind != "AM":
                return  # D5: an A event never moves a bar (unfilterable; T already carries its trades)

        with self._lock:
            prev_hwm = self._hwm.get(sym)
            if kind == "T":
                if self._cover_from.get(sym) == _COVER_PENDING:
                    t0 = int(payload["t"])
                    if t0 < self._flow_from.get(sym, 0):
                        return    # stamped well before T was asked for (a straggler), or the old subscription's: not the flow
                    self._first_trade(sym, t0)
                counts = print_counts(payload.get("c"), int(payload["t"]))
                if counts is IGNORED:
                    return
                hl_ok, last_ok, vol_ok = counts
                minute = self._apply_trade(sym, int(payload["t"]), payload["p"],
                                           payload.get("s") or 0, hl_ok, last_ok, vol_ok)
            else:
                minute = self._apply_minute_bar(sym, payload, authoritative=True)
            if minute is None:
                return
            work = self._mark_dirty(sym, [minute], prev_hwm, force=(kind == "AM"))
        self._run_flushes(sym, work)

    def emit_no_sooner_than(self, ms: float) -> None:
        """For now: a running candle goes out at most every `ms` (never sooner than BARS_EMIT_THROTTLE_MS says)."""
        self._emit_throttle_ms = max(self._emit_base_ms, int(ms))

    def push_trades(self, sym: str, trades: list) -> None:
        """TRADES IN RUNS (ingest_core.apply_frames): one ticker's trades [(t, p, s, conditions: a tuple or None)] in the order they
        came. The map is what `push_aggregate` for each of them leaves; its candles are looked at once, after the last one."""
        sym = sym.upper()
        self._last_tick_wall_ms[sym] = int(_time.monotonic() * 1000)
        with self._lock:
            if self._cover_from.get(sym) == _COVER_PENDING:
                since = self._flow_from.get(sym, 0)
                first = next((i for i, tr in enumerate(trades) if tr[0] >= since), None)
                if first is None:
                    return                   # stragglers, or the old subscription's: not the flow
                self._first_trade(sym, trades[first][0])
                if first:
                    trades = trades[first:]
            hwm, floor, pruned = self._hwm.get(sym), self._t_floor.get(sym), self._pruned_at.get(sym)
            mins = self._minutes.get(sym)
            judged: dict = {}                # conditions -> what such a print may move in the minute in hand
            touched: list = []               # the minutes that took one
            jumps: list = []                 # (the mark before, after) wherever one of those moved it into another minute
            at = st = None                   # the minute in hand, and its state
            open_ = False                    # is it one of this ticker's sessions?
            for t, p, s, c in trades:
                m = t // _MINUTE_MS * _MINUTE_MS
                if m != at:
                    at, st, judged, open_ = m, None, {}, _session_minute_ok(sym, m)
                hl_ok = last_ok = vol_ok = True
                if c:
                    counts = judged.get(c)
                    if counts is None:
                        counts = judged[c] = print_counts(c, t)
                    if counts is IGNORED:
                        continue
                    hl_ok, last_ok, vol_ok = counts
                if not open_ or (hwm is not None and m < hwm - _RETAIN_MS):
                    continue                 # `_accept_minute`
                before = hwm
                if floor is not None and t < floor:
                    if hwm is None or t > hwm:
                        hwm = t
                        if m != pruned:
                            self._bump_hwm(sym, t)
                            pruned = m
                    continue                 # coverage: at / before the first live trade: the seed's tape holds it
                if st is None:
                    if mins is None:
                        mins = self._minutes.setdefault(sym, {})
                    st = mins.get(m)
                    if st is None:
                        st = mins[m] = _Minute()
                if hwm is None or t > hwm:
                    hwm = t
                    if m != pruned:
                        self._bump_hwm(sym, t)
                        pruned = m
                st.seed_only = False
                if st.last_ts is None or t > st.last_ts:
                    st.last_ts = t
                if st.auth:
                    continue                 # the AM / completed REST bar for this minute already includes it
                # `_fold_trade`
                if vol_ok:
                    st.v += s or 0
                if last_ok:
                    if st.o is None or t < st.o_ts:
                        st.o, st.o_ts = p, t
                    if st.c is None or t >= st.c_ts:
                        st.c, st.c_ts = p, t
                if hl_ok:
                    if st.h is None or p > st.h:
                        st.h = p
                    if st.l is None or p < st.l:
                        st.l = p
                if m not in touched:
                    touched.append(m)
                if before is not None and before // _MINUTE_MS != hwm // _MINUTE_MS:
                    jumps.append((before, hwm))
            if hwm is not None:
                self._bump_hwm(sym, hwm)
            if not touched:
                return
            work = []
            for k in self._sym_keys.get(sym) or ():       # `_mark_dirty`
                tf, sess = _KEY_SPEC[k]
                d = self._dirty.setdefault((sym, k), set())
                for m in touched:
                    d.add(tv_bucket_bounds(m, tf, sess)[0])
                force = False
                for old, new in jumps:
                    was = tv_bucket_bounds(old, tf, sess)[0]
                    if tv_bucket_bounds(new, tf, sess)[0] != was:
                        d.add(was)
                        force = True
                work.append((k, force))
        self._run_flushes(sym, work)

    def push_minute_bar(self, sym: str, bar: dict) -> None:
        """Backward-compat alias — delegates to push_aggregate with kind="AM"."""
        self.push_aggregate(sym, bar, "AM")

    def ensure_seeded(self, sym: str) -> bool:
        """D8: fold today's stored/REST 1-min bars into the minute map once per
        upstream subscription, so a mid-bucket subscriber gets the true
        bucket-to-date bar. Blocking (does IO) — call off the event loop.
        Completed minutes become authoritative (like AM); the still-developing
        minute is merged with the live T accumulation. Returns True when a seed
        was applied."""
        su = sym.upper()
        if not self.begin_seed(su):
            return False
        try:
            bars = self._seed_fetcher(su) or []
        except Exception as e:
            bars = []
            _logger.warning("[bar_broadcaster] seed(%s) failed: %s", su, type(e).__name__)
        return self.apply_seed(su, bars)

    def begin_seed(self, sym: str) -> bool:
        """D8 step 1 (ensure_seeded = begin_seed, fetch, apply_seed): True when `sym`
        needs a seed now, and marks it seeded for this session so a concurrent caller
        does not fetch it twice. Non-blocking."""
        su = sym.upper()
        with self._lock:
            day = self._session_day()
            if self._seeded.get(su) == day or not self._symbol_wanted(su):
                return False
            failed = self._seed_failed_at.get(su)
            if failed is not None and self._clock_ms() - failed < self._seed_retry_ms:
                return False   # a thin/pre-market name: don't re-fetch on every chart switch
            self._seeded[su] = day
        return True

    def reset_seed(self, sym: str, forget_failure: bool = True) -> None:
        """Forget that `sym` was seeded (and, unless `forget_failure` is False, any failed
        attempt), so the next begin_seed fetches again. stream-ingest calls it for every chart
        symbol after a Massive RECONNECT: the minutes the socket missed come back from REST (D8);
        and with forget_failure=False when T restarts for a symbol, so a name whose seed keeps
        failing is still fetched at most once per _seed_retry_ms however often it is reopened."""
        su = sym.upper()
        with self._lock:
            self._seeded.pop(su, None)
            if forget_failure:
                self._seed_failed_at.pop(su, None)

    # ── Coverage (owner 2026-11-23: the forming candle exact at once, never replaced) ──
    #
    # T (re)requested ............ PENDING: nothing new is known whole; no seed counts.
    # first T arrives at exchange ms B, in minute M:
    #     every trade at/after B reaches the map from the feed (an earlier-stamped straggler is
    #     dropped: `_t_floor`); minutes after M are whole from T alone; M lacks its trades in
    #     [M, B); minutes before M lack everything.            cover = M + 1 min, gap = (M, B)
    # a seed after the flow ....... completed minutes before M from the vendor's minute bars
    #     (auth); M's missing trades from the vendor's TRADES in [M, B), classified exactly like
    #     the feed's (trade_conditions) and folded in: M is then the same minute an all-day
    #     watcher built, volume included. Coverage closes.
    # no seed yet / it failed ..... any bucket holding M or an earlier non-auth minute is not
    #     derived: never emitted, never snapshotted (a minute's AM still makes it derivable).

    def trades_started(self, sym: str, again: bool = False) -> None:
        """Coverage: T was (re)requested for `sym` (see the block above). A seed mark from before
        the restart no longer counts: the minutes since then miss the gap's trades.
        `again`: it was given up a moment ago (_T_AGAIN_MS)."""
        su = sym.upper()
        with self._lock:
            self._cover_from[su] = _COVER_PENDING
            self._flow_from[su] = self._clock_ms() + (_T_AGAIN_MS if again else -_STRAGGLER_MS)
            self._gap.pop(su, None)
            self._t_floor.pop(su, None)
            self._reseed_on_flow.discard(su)
            self._reseed_wanted.discard(su)
            for st in (self._minutes.get(su) or {}).values():
                if not st.auth:
                    st.seeded = False

    def _first_trade(self, sym: str, t: int) -> None:
        """Coverage (caller holds _lock): the first trade since T was requested arrived."""
        m = t // _MINUTE_MS * _MINUTE_MS
        self._cover_from[sym] = m + _MINUTE_MS
        self._gap[sym] = (m, t)
        # the vendor's tape supplies M through B's own millisecond (several prints can share it);
        # the feed keeps only what is stamped after it — the first trade itself included in the tape
        self._t_floor[sym] = t + 1
        st = (self._minutes.get(sym) or {}).get(m)
        if st is not None and not st.auth:
            # whatever the map held for M came from before the restart: M is rebuilt from the
            # vendor's trades before B plus the feed's from B on
            (self._minutes.get(sym) or {}).pop(m, None)
        if sym in self._reseed_on_flow:
            self._reseed_on_flow.discard(sym)
            self._seeded.pop(sym, None)
            self._reseed_wanted.add(sym)

    def seed_failed(self, sym: str) -> None:
        """A seed errored: forget the seed mark and arm the retry gate (_seed_retry_ms)."""
        global _seed_fail_total
        su = sym.upper()
        _seed_fail_total += 1
        with self._lock:
            self._seeded.pop(su, None)
            self._seed_failed_at[su] = self._clock_ms()

    def trades_flowing(self, sym: str) -> bool:
        """Coverage: a trade has arrived since the last trades_started (or none is pending)."""
        with self._lock:
            return self._cover_from.get(sym.upper()) != _COVER_PENDING

    def gap_window(self, sym: str):
        """Coverage: (minute M ms, first-trade ms B) whose trades [M, B) a seed must supply, or
        None (pending, or no gap)."""
        with self._lock:
            return self._gap.get(sym.upper())

    def take_reseeds(self) -> list:
        """Symbols whose first trade arrived after a seed that ran before it (pending): the
        ingest seeds them again. Cheap when empty (called once per trade)."""
        if not self._reseed_wanted:
            return []
        with self._lock:
            out, self._reseed_wanted = sorted(self._reseed_wanted), set()
        return out

    def covered(self, sym: str) -> bool:
        with self._lock:
            return sym.upper() not in self._cover_from

    def apply_seed(self, sym: str, bars, gap_trades=None, fetched_at=None, tape_from=None) -> bool:
        """D8 step 3: fold fetched 1-min bars into the minute map (see ensure_seeded).
        Empty `bars` = a failed seed (retried after _seed_retry_ms). Non-blocking.

        COVERAGE MODE (the symbol has a declared gap — stream-ingest): see the block above.
        `gap_trades` = the vendor's trades for gap_window() as [(t ms, price, size, conditions)],
        fetched AFTER the flow began; [] = none happened. `fetched_at` = the clock ms taken BEFORE
        the fetch (what "settled" is judged against — never the apply time). `tape_from` = where
        the tape starts: M-1 min when the vendor had no settled bar for M-1, which is then built
        from the tape (proving it empty or whole) instead of assumed empty. Returns True when
        coverage closed."""
        su = sym.upper()
        with self._lock:
            coverage_mode = su in self._cover_from
        if coverage_mode:
            return self._apply_coverage_seed(su, bars or [], gap_trades, fetched_at, tape_from)
        return self._apply_seed_legacy(su, bars)

    def _apply_coverage_seed(self, su: str, bars, gap_trades, fetched_at=None, tape_from=None) -> bool:
        global _seed_total
        now = self._clock_ms() if fetched_at is None else int(fetched_at)
        with self._lock:
            if not self._symbol_wanted(su) or su not in self._cover_from:
                return False
            cover = self._cover_from[su]
            gap = self._gap.get(su)
            prev_hwm = self._hwm.get(su)
            touched = []
            seen = set()
            for b in bars:
                try:
                    m = int(b["t"]) // _MINUTE_MS * _MINUTE_MS
                    if m + _MINUTE_MS + _SEED_SETTLE_MS > now:
                        continue    # a minute still open (or just closed) vouches for nothing:
                                    # an open gap minute comes from the trades instead
                    seen.add(m)
                    got = self._apply_minute_bar(su, b, authoritative=True, from_seed=True)
                except (KeyError, TypeError, ValueError):
                    continue
                if got is not None:
                    touched.append(got)
            if gap is not None and gap_trades is not None and cover != _COVER_PENDING:
                if gap[0] + _SEED_SETTLE_MS > now:
                    gap_trades = None     # the minute before M is not settled yet: not ready
                else:
                    # every settled minute of the widest bucket before M that the vendor has no
                    # bar for had no trade: known EMPTY (auth), not a hole — so no bucket waits
                    # on it, and no stale pre-restart state in it is ever shown
                    mins = self._minutes.setdefault(su, {})
                    prev = gap[0] - _MINUTE_MS
                    held = mins.get(prev)
                    if prev not in seen and tape_from is not None and tape_from <= prev \
                            and self._accept_minute(su, prev) \
                            and not (held is not None and held.auth and held.o is not None):
                        # (an AM for M-1 that already arrived is the minute: never overwritten)
                        # no settled vendor bar for M-1 (late, or no trade): the tape decides
                        e = _Minute()
                        for (t, p, s, conds) in gap_trades:
                            if prev <= t < gap[0]:
                                hl_ok, last_ok, vol_ok = print_counts(conds, t)
                                self._fold_trade(e, t, p, s, hl_ok, last_ok, vol_ok)
                        e.auth = True
                        mins[prev] = e
                        seen.add(prev)
                        touched.append(prev)
                    for m in range(gap[0] - _COVER_LOOKBACK_MS, gap[0], _MINUTE_MS):
                        if m in seen or not self._accept_minute(su, m):
                            continue
                        st = mins.get(m)
                        if st is None or not st.auth:
                            e = _Minute()
                            e.auth = True
                            mins[m] = e
            if cover == _COVER_PENDING or gap is None or gap_trades is None:
                if cover == _COVER_PENDING:
                    self._reseed_on_flow.add(su)  # the first trade asks for the real seed
                work = self._mark_dirty(su, touched, prev_hwm, force=True) if touched else []
                closed = False
            else:
                m0, b0 = gap
                st = self._minutes.setdefault(su, {}).get(m0)
                if st is None:
                    st = _Minute()
                    self._minutes[su][m0] = st
                if not st.auth:
                    for (t, p, s, conds) in gap_trades:
                        if m0 <= t <= b0:      # through B's own ms (the feed keeps t > B)
                            hl_ok, last_ok, vol_ok = print_counts(conds, t)
                            self._fold_trade(st, t, p, s, hl_ok, last_ok, vol_ok)
                    st.seeded = True
                self._cover_from.pop(su, None)
                self._gap.pop(su, None)
                touched.append(m0)
                work = self._mark_dirty(su, touched, prev_hwm, force=True)
                closed = True
        if closed:
            _seed_total += 1
        self._run_flushes(su, work)
        return closed

    def _apply_seed_legacy(self, su: str, bars) -> bool:
        global _seed_total, _seed_fail_total
        bars = bars or []
        if not bars:
            _seed_fail_total += 1
            with self._lock:
                self._seeded.pop(su, None)   # allow a retry (after _seed_retry_ms)
                self._seed_failed_at[su] = self._clock_ms()
            return False
        fetched_at = self._clock_ms()
        with self._lock:
            if not self._symbol_wanted(su):
                return False
            prev_hwm = self._hwm.get(su)
            touched = []
            for b in bars:
                try:
                    m = int(b["t"]) // _MINUTE_MS * _MINUTE_MS
                    complete = m + _MINUTE_MS <= fetched_at
                    got = self._apply_minute_bar(su, b, authoritative=complete, from_seed=True)
                except (KeyError, TypeError, ValueError):
                    continue
                if got is not None:
                    touched.append(got)
            if not touched:
                return False
            # F2: emit only each key's CURRENT bucket. The seeded history is
            # already on the client (REST); replaying ~3h of buckets into a
            # 64-slot queue only overflowed it.
            work = self._mark_dirty(su, [self._hwm[su]], prev_hwm, force=True)
        _seed_total += 1
        self._run_flushes(su, work)
        return True

    def _session_day(self) -> int:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        d = datetime.fromtimestamp(self._clock_ms() / 1000, tz=ZoneInfo("America/New_York"))
        return d.year * 10000 + d.month * 100 + d.day

    # ── State transitions (caller holds _lock) ──

    def _accept_minute(self, sym: str, m: int) -> bool:
        hwm = self._hwm.get(sym)
        return (hwm is None or m >= hwm - _RETAIN_MS) and _session_minute_ok(sym, m)

    def _bump_hwm(self, sym: str, ts: int) -> None:
        cur = self._hwm.get(sym)
        if cur is None or ts > cur:
            self._hwm[sym] = ts
            m = ts // _MINUTE_MS * _MINUTE_MS
            if self._pruned_at.get(sym) != m:
                self._pruned_at[sym] = m
                mins = self._minutes.get(sym)
                if mins:
                    floor = ts - _RETAIN_MS
                    for old in [x for x in mins if x < floor]:
                        del mins[old]

    def _apply_trade(self, sym, t, p, s, hl_ok, last_ok, vol_ok=True) -> Optional[int]:
        m = t // _MINUTE_MS * _MINUTE_MS
        if not self._accept_minute(sym, m):
            return None
        floor = self._t_floor.get(sym)
        if floor is not None and t < floor:
            self._bump_hwm(sym, t)
            return None   # coverage: at/before the first live trade — the seed's tape holds it
        mins = self._minutes.setdefault(sym, {})
        st = mins.get(m)
        if st is None:
            st = _Minute()
            mins[m] = st
        self._bump_hwm(sym, t)
        # the live feed saw this minute: a seeded minute (auth) is no longer seeded-only either, so its bucket is sent as
        # before (snapshot_bars `skip_seeded_before_ms`: clearing it can only send more, never hide a bucket)
        st.seed_only = False
        if st.auth:
            st.last_ts = t if st.last_ts is None else max(st.last_ts, t)
            return None   # the AM / completed REST bar for this minute already includes it
        self._fold_trade(st, t, p, s, hl_ok, last_ok, vol_ok)
        return m

    @staticmethod
    def _fold_trade(st, t, p, s, hl_ok, last_ok, vol_ok=True) -> None:
        """One eligible-classified trade into a minute (the feed's and the seed's alike).
        ⭐ (2026-11-25, candle-accuracy audit class 1) its size counts only when its conditions update
        consolidated volume (`vol_ok`, trade_conditions.classify3): the vendor's own minute bar (AM, REST)
        leaves out the official open / close reports and a corrected consolidated close, and the developing
        bar summed them until that minute's AM replaced it."""
        st.last_ts = t if st.last_ts is None else max(st.last_ts, t)
        if vol_ok:
            st.v += s
        if last_ok:
            if st.o is None or t < st.o_ts:
                st.o, st.o_ts = p, t
            if st.c is None or t >= st.c_ts:
                st.c, st.c_ts = p, t
        if hl_ok:
            st.h = p if st.h is None else max(st.h, p)
            st.l = p if st.l is None else min(st.l, p)

    def _apply_minute_bar(self, sym, bar, authoritative: bool, from_seed: bool = False) -> Optional[int]:
        m = int(bar["t"]) // _MINUTE_MS * _MINUTE_MS
        if not self._accept_minute(sym, m):
            return None
        mins = self._minutes.setdefault(sym, {})
        st = mins.get(m)
        if st is None:
            st = _Minute()
            mins[m] = st
        elif from_seed and st.auth and st.o is not None:
            return None   # AM already authoritative for this minute (a seed's "known empty"
                          # minute, auth with no prices, still takes a later-arriving REST bar)
        if authoritative:
            st.o, st.h, st.l, st.c, st.v = bar["o"], bar["h"], bar["l"], bar["c"], bar["v"]
            st.o_ts, st.c_ts = m, m + _MINUTE_MS - 1
            st.auth = True
            st.seed_only = bool(from_seed)
            st.rest = bool(from_seed)
            # An AM means the minute is over in trade time; a seed only proves it began.
            self._bump_hwm(sym, m if from_seed else m + _MINUTE_MS - 1)
        else:
            # Seed for a still-developing minute (REST partial): merge with the T
            # accumulation — the REST bar saw the minute's earlier prints.
            st.seeded = True
            # the REST bar's open IS the minute's first eligible trade (it saw the minute from
            # its start); it replaces whatever an earlier, less complete seed or T put there
            st.o, st.o_ts = bar["o"], m
            if st.c is None:
                st.c, st.c_ts = bar["c"], m
            st.h = bar["h"] if st.h is None else max(st.h, bar["h"])
            st.l = bar["l"] if st.l is None else min(st.l, bar["l"])
            st.v = max(st.v, bar["v"])
            self._bump_hwm(sym, m)
        return m

    def _mark_dirty(self, sym, minutes, prev_hwm, force: bool):
        """Mark the buckets of `minutes` dirty for every subscribed key; a key
        whose developing bucket just closed gets the closed bucket too and is
        forced (a bucket close bypasses the throttle). Returns [(key, force)]."""
        keys = self._sym_keys.get(sym)
        if not keys:
            return []
        new_hwm = self._hwm.get(sym)
        work = []
        for k in keys:
            tf, sess = _KEY_SPEC[k]
            d = self._dirty.setdefault((sym, k), set())
            for m in minutes:
                d.add(tv_bucket_bounds(m, tf, sess)[0])
            kf = force
            if prev_hwm is not None and new_hwm is not None:
                ps = tv_bucket_bounds(prev_hwm, tf, sess)[0]
                if tv_bucket_bounds(new_hwm, tf, sess)[0] != ps:
                    d.add(ps)
                    kf = True
            work.append((k, kf))
        return work

    def _derive(self, sym: str, k: str, start: int) -> Optional[dict]:
        """The bar for bucket `start` of key `k`, aggregated from the minute map."""
        mins = self._minutes.get(sym)
        if not mins:
            return None
        tf, sess = _KEY_SPEC[k]
        _, end = tv_bucket_bounds(start, tf, sess)
        # A BUCKET THE MINUTE MAP CANNOT HOLD WHOLE IS NEVER BUILT (2026-12-04, production wire: IWM's closed 11:30 ET
        # hour went out `final` at 15:07 ET with open 277.48 and volume 475,381; /api/bars holds open 276.88 and
        # volume 1,666,081. Charts drew the cut candle for the rest of the day). The map keeps _RETAIN_MS of minutes
        # behind the high-water mark and refuses older ones (_accept_minute, _bump_hwm), so a bucket that starts before
        # that floor has lost its first minutes: what is left of it is not the bucket. The client holds it from REST.
        hwm0 = self._hwm.get(sym)
        if hwm0 is not None and start < hwm0 - _RETAIN_MS:
            return None
        o = h = l = c = None
        v = 0
        trade_ts = None
        cover = self._cover_from.get(sym)
        for m in range(start, end, _MINUTE_MS):
            st = mins.get(m)
            if cover is not None and m < cover and not (
                    st is not None and (st.auth or (st.seeded and cover != _COVER_PENDING))):
                # coverage: began before T did and no seed/AM has filled it yet (a seed taken
                # before the first trade arrived vouches for nothing: see Coverage)
                return None
            if st is None or st.c is None:
                # A MINUTE WITHOUT A LAST-SALE-ELIGIBLE TRADE IS NO MINUTE (2026-12-23, AAPL 18:25 ET, measured against the
                # vendor): it makes no minute bar of it, and its 5m bar is the sum of its minute bars. A lone 39,837-share
                # print at a prior reference price (conditions 12, 22: high / low and volume, never last) gave the live 5m
                # candle a 342.43 low and 40,081 shares; /api/bars and the vendor: 342.98 flat, 134. Counted in full from
                # the moment the minute has an eligible trade.
                continue
            v += st.v
            if st.last_ts is not None:
                trade_ts = st.last_ts if trade_ts is None else max(trade_ts, st.last_ts)
            if st.c is not None:
                if o is None:
                    o = st.o
                c = st.c
            if st.h is not None:
                h = st.h if h is None else max(h, st.h)
                l = st.l if l is None else min(l, st.l)
        if o is None:
            return None   # no last-sale-eligible price yet: never invent a bar
        h = max(x for x in (h, o, c) if x is not None)
        l = min(x for x in (l, o, c) if x is not None)
        last_min = mins.get(end - _MINUTE_MS)
        final = self._hwm.get(sym, 0) >= end or bool(last_min is not None and last_min.auth)
        bar = {"t": start, "o": o, "h": h, "l": l, "c": c, "v": v, "final": final}
        if trade_ts is not None:
            bar["trade_ts"] = trade_ts
        return bar

    # ── Emission ──

    def _run_flushes(self, sym: str, work) -> None:
        for (k, force) in work:
            self._flush(sym, k, force)

    def _flush(self, sym: str, k: str, force: bool) -> None:
        key = (sym, k)
        now = self._clock_ms()
        schedule_in = None
        with self._lock:
            if not self._dirty.get(key):
                return
            last = self._last_emit_ms.get(key, 0)
            if not force and now - last < self._emit_throttle_ms:
                # D9: throttled — guarantee the latest state still goes out.
                if key in self._flush_pending:
                    return
                self._flush_pending.add(key)
                schedule_in = max(0.0, (last + self._emit_throttle_ms - now) / 1000.0)
            else:
                self._last_emit_ms[key] = now
                starts = sorted(self._dirty.pop(key))
                sent = self._last_sent.setdefault(key, {})
                bars = []
                for s in starts:
                    b = self._derive(sym, k, s)
                    if b is not None:
                        b = self._mark(sym, k, s, b)
                    if b is not None and sent.get(s) != b:
                        sent[s] = b
                        bars.append(b)
                if len(sent) > 4:
                    for old in sorted(sent)[:-4]:
                        del sent[old]
                pairs = list(self._subscribers.get(key, ()))
                # Dispatch UNDER the lock: call_soon_threadsafe is non-blocking and
                # FIFO per loop, so serialising it here guarantees each key's frames
                # reach the queue in the order they were derived (two flushes on
                # different threads can no longer swap a newer and an older bar).
                self._dispatch(sym, k, bars, pairs)
        if schedule_in is not None:
            try:
                self._scheduler(schedule_in, lambda: self._trailing_flush(sym, k))
            except Exception as e:
                with self._lock:
                    self._flush_pending.discard(key)
                _logger.debug("[bar_broadcaster] trailing flush schedule failed: %s", e)

    def _trailing_flush(self, sym: str, k: str) -> None:
        global _trailing_flush_total
        with self._lock:
            self._flush_pending.discard((sym, k))
            had = bool(self._dirty.get((sym, k)))
        if had:
            _trailing_flush_total += 1
            self._flush(sym, k, force=True)

    @staticmethod
    def _default_schedule(delay_s: float, fn: Callable[[], None]) -> None:
        try:
            asyncio.get_running_loop().call_later(delay_s, fn)
        except RuntimeError:
            t = threading.Timer(delay_s, _cpu_pin.bg(fn))
            t.daemon = True
            t.start()

    @staticmethod
    def _msg(sym: str, k: str, bar: dict) -> dict:
        tf, sess = _KEY_SPEC[k]
        msg = {"sym": sym, "tf": tf, "bar": bar}
        if tf == "60":
            msg["session"] = sess
        return msg

    def _dispatch(self, sym: str, k: str, bars: list, pairs: list) -> None:
        global _bars_emitted_total, _last_emit_at, _final_emits_total
        if not bars or not pairs:
            return
        for bar in bars:
            msg = self._msg(sym, k, dict(bar))
            # ⭐ BAR CONTRACT `rev` (docs/architecture/bar-contract.md): a hybrid-logical-
            # clock MILLISECOND revision per (sym, key) — max(prev + 1, now_ms), assigned
            # here under the lock in dispatch order, so it strictly increases for every
            # frame of a key and is comparable with REST `developing.rev` (as-of ms).
            rk = (sym, k)
            rev = max(self._rev.get(rk, 0) + 1, int(self._clock_ms()))
            self._rev[rk] = rev
            msg["rev"] = rev
            legacy_ok = bar["t"] >= self._legacy_hi.get((sym, k), bar["t"])
            if legacy_ok:
                self._legacy_hi[(sym, k)] = bar["t"]
            for (q, loop, v2) in pairs:
                if not (v2 or legacy_ok):
                    continue   # F1: older-t correction — opt-in (v2) subscribers only
                self._publish(q, loop, msg)
            _bars_emitted_total += 1
            if bar.get("final"):
                _final_emits_total += 1
        _last_emit_at = _time.time()

    @classmethod
    def _threadsafe_publish(cls, q: asyncio.Queue, loop: asyncio.AbstractEventLoop, msg: dict) -> None:
        """Default publisher. C1: dispatch via call_soon_threadsafe — safe from any thread."""
        try:
            loop.call_soon_threadsafe(cls._safe_put, q, msg)
        except RuntimeError:
            pass   # loop closed — subscriber's session is dead

    @staticmethod
    def _safe_put(q: asyncio.Queue, msg: dict) -> None:
        """Runs on the queue's owner loop via call_soon_threadsafe."""
        global _bars_dropped_total
        try:
            q.put_nowait(msg)
        except asyncio.QueueFull:
            # Slow consumer — drop the oldest, push the new. Real-time data:
            # freshness > completeness. Count it (was silently swallowed = invisible loss).
            try:
                q.get_nowait()
                q.put_nowait(msg)
                _bars_dropped_total += 1
            except Exception:
                pass

    def get_status(self) -> dict:
        with self._lock:
            return {
                "subscriber_pairs": len(self._subscribers),
                "quote_interest_symbols": len(self._interest),
                "tracked_partials": sum(len(v) for v in self._sym_keys.values()),
                "tracked_symbols": len(self._minutes),
                "symbols": sorted(self._sym_keys),
                "bars_emitted_total": _bars_emitted_total,
                "bars_dropped_total": _bars_dropped_total,
                "trailing_flush_total": _trailing_flush_total,
                "final_emits_total": _final_emits_total,
                "seed_total": _seed_total,
                "seed_fail_total": _seed_fail_total,
                "last_emit_at": _last_emit_at,
                "last_emit_age_s": (round(_time.time() - _last_emit_at, 1) if _last_emit_at else None),
            }


# Module-level singleton — initialized at app startup, importable everywhere
_singleton: Optional[BarBroadcaster] = None


def get_broadcaster() -> BarBroadcaster:
    global _singleton
    if _singleton is None:
        raise RuntimeError("BarBroadcaster not initialized — call init_broadcaster() first")
    return _singleton


def init_broadcaster(*, on_first_subscribe=None, on_last_unsubscribe=None) -> BarBroadcaster:
    global _singleton
    # I4: guard against double-init — would orphan in-flight subscriber queues
    if _singleton is not None:
        raise RuntimeError("BarBroadcaster already initialized — call once at app startup")
    _singleton = BarBroadcaster(
        on_first_subscribe=on_first_subscribe,
        on_last_unsubscribe=on_last_unsubscribe,
    )
    return _singleton


def install_broadcaster(obj) -> None:
    """STREAM_FEED_SOURCE=remote: make `obj` (a remote_broadcaster.RemoteBroadcaster, the
    same interface) THE broadcaster every caller of get_broadcaster() gets. Once, at
    startup, instead of init_broadcaster."""
    global _singleton
    if _singleton is not None:
        raise RuntimeError("BarBroadcaster already initialized — call once at app startup")
    _singleton = obj


def reset_broadcaster_for_tests() -> None:
    """Test-only: clear the singleton so init_broadcaster can be called again."""
    global _singleton
    _singleton = None


# The live last-price source for readers that must not import this module (`live_price_source`): looked up
# at call time, so `get_broadcaster`'s own contract (and any stub of it) is what a reader sees.
from api.services import live_price_source as _live_price_source  # noqa: E402

_live_price_source.register(lambda: get_broadcaster())
