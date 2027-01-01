"""Universe live bars, WEB side: every minute bar for every ticker, rolled into 5m
buckets and forwarded to the serving tier (bars-api), which keeps its 5m series
current with them (`api/services/bars_live_store.py` explains the whole design).

The web pod holds the ONE Massive stocks socket (a second connection on the same key
kicks this one off), so the universe feed rides it: `bar_stream` subscribes `AM.*`
when `BARS_UNIVERSE_STREAM_ENABLED=1` and hands every AM event to `on_am` here.

Cost on the shared event loop: `on_am` is a dict update per event (~10k events a
minute in a busy session, arriving as one burst at each minute's close). The flush is
an async HTTP POST, never a thread and never a DB write: it leaves as soon as a new minute's
bars arrive (FLUSH_SETTLE_S after the first one, then every FLUSH_GAP_S while more land), else
every `BARS_LIVE_FLUSH_S` as a heartbeat (see `_wait_turn`).

A bucket is forwarded as a row only if the stream saw it from its FIRST minute. The
one bucket the socket connected inside (the BOUNDARY bucket) is forwarded as its
individual minutes instead: the serving tier fills the minutes before the socket from
the provider and keeps the bucket current from these, so a reconnect never leaves a
bucket that stops updating.

Nothing the serving tier has not acknowledged is dropped: a bucket is pruned only once
a flush carrying it succeeded. If the tier asks for a RESYNC (it restarted, so it
cannot vouch for buckets sent to the process before it), a new epoch starts on the
same socket and the current bucket becomes the new boundary bucket, minutes intact.

**1m** (`BARS_LIVE_1M_ENABLED`, unset = OFF; the serving tier needs the same flag):
each AM minute is already a complete 1m bar, so the payload also carries `m1`, every
minute (`[sym, minute_s, o, h, l, c, v]`) of each dirty bucket and of the boundary
bucket's dirty tickers. `m1` is DERIVED from the same dirty sets as `rows` and
`minutes`, so a failed flush (requeue) resends it and an acknowledged one does not,
exactly like them; a repeated minute replaces itself in `_minutes` before it is sent.
With the flag off the payload is unchanged (no `m1` key).
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Optional

from api.services.vendor_symbols import app_symbol as _vendor_app_symbol

_log = logging.getLogger(__name__)

BUCKET_S = 300
FLUSH_S = float(os.environ.get("BARS_LIVE_FLUSH_S", "3"))
#: Buckets kept per ticker once flushed (the live one and the one before it).
KEEP_BUCKETS = 2
#: Unflushed buckets held per ticker before giving up and starting a new epoch (the
#: serving tier then repairs the gap from the provider). 24 = two hours of outage.
MAX_HELD_BUCKETS = 24
#: ⛔ ACCURACY (2026-12-09 review): an evicted bucket's minutes are RETIRED, not forgotten: this many per ticker (the
#: newest evicted ones), so a LATE minute of one rebuilds the bucket from ALL its minutes plus the late one. Before, the
#: late minute made a new bucket of ONE minute (`per.setdefault`), pushed as the 5m row and written OVER the stored full
#: bar (bars_sqlite.put_bars_many is INSERT OR REPLACE). The retired buckets' starts ARE the evicted bucket ids of the
#: window: every bucket evicted after the oldest retired one is retired, so a late minute of a bucket newer than the
#: oldest retired one that is NOT retired belongs to a bucket this ticker never held (a thin name's only trade in it)
#: and is forwarded as that new bucket, as before (review of #4433, F1). A minute older than the window (held or not:
#: unknown here) is never forwarded as a row: it is counted (`late_unrepaired`), logged, and the bucket is handed to
#: the serving tier's same-day repair (`repair` in the push: the vendor's 5m for it, review of #4433, F2).
#: Cost: ~1.4 KB per retired bucket of a ticker printing every minute.
RETIRED_BUCKETS = max(1, int(os.environ.get("BARS_LIVE_RETIRED_BUCKETS", "3") or 3))
#: At most one `late_unrepaired` log line per this many seconds (the line counts the ones it stands for).
LATE_LOG_S = float(os.environ.get("BARS_LIVE_LATE_LOG_S", "10"))

_epoch_ms: Optional[int] = None
_first_full_bucket_s: Optional[int] = None
#: sym -> bucket_s -> minute_ms -> (o, h, l, c, v)
_minutes: dict[str, dict[int, dict[int, tuple]]] = {}
_dirty: set[tuple[str, int]] = set()
#: The boundary bucket (the one the socket connected inside): sym -> minute_ms -> row.
_b0_bucket_s: Optional[int] = None
_b0_minutes: dict[str, dict[int, tuple]] = {}
_b0_dirty: set[str] = set()
#: sym -> bucket_s -> ((minute_ms, row), ...) of its evicted buckets, the newest RETIRED_BUCKETS (see RETIRED_BUCKETS).
_retired: dict[str, dict[int, tuple]] = {}
#: sym -> the newest bucket evicted for it in this epoch: a minute of a bucket at or before it is LATE.
_evicted_floor: dict[str, int] = {}
_late_log = {"at": None, "unlogged": 0}
#: (sym, bucket_s) of late minutes older than the retired window, to ask the tier to repair (`repair` in the push);
#: carried like the dirty buckets (in flight until acknowledged, back on a failed push).
_repair: set[tuple[str, int]] = set()
_repair_inflight: set[tuple[str, int]] = set()
#: At most this many repair asks per push (the rest ride the next one).
REPAIR_MAX_PER_PUSH = 500
#: Buckets carried by the flush in flight (not prunable until it is acknowledged).
_inflight: set[tuple[str, int]] = set()

# ── (2026-12-11) THE PUSH LEAVES WHEN THE MINUTE'S BARS ARRIVE, NOT ON A FIXED 3 s CLOCK ─────────────────────────────────
#: Measured on production 2026-12-11 (AM): the vendor's minute bars reach this socket 0.5-1.6 s after the minute closes,
#: but the flush slept a FIXED FLUSH_S after every POST, so they waited 0-3 s more before leaving, and a 1m chart switch
#: waited on the server's proof of the minute (`proof-short`) for ~5.3-5.6 s. Now the first bar of a NEW minute wakes the
#: flush: it posts FLUSH_SETTLE_S later (the burst's first part), then, for FLUSH_FOLLOW_S, again whenever more bars are
#: waiting, at least FLUSH_GAP_S after the previous answer. ⛔ Never flooded: one POST in flight at a time (as before), at
#: most ~FLUSH_FOLLOW_S / FLUSH_GAP_S extra posts a minute and only while bars keep landing; after a failure, an
#: `in_progress` answer or a CAPPED push (a backlog draining: PUSH_MAX_ROWS) the next try waits the full FLUSH_S (exactly
#: as before); outside the window a straggler rides the FLUSH_S heartbeat (exactly as before).
FLUSH_SETTLE_S = float(os.environ.get("BARS_LIVE_FLUSH_SETTLE_S", "0.25"))
FLUSH_GAP_S = float(os.environ.get("BARS_LIVE_FLUSH_GAP_S", "0.25"))
FLUSH_FOLLOW_S = float(os.environ.get("BARS_LIVE_FLUSH_FOLLOW_S", "3"))
#: `minute_mono`: when the first bar of the newest minute arrived; `armed`: the flush is waiting inside that minute's
#: window, so any bar wakes it; `event`/`loop`: the flush's wake (created by `_flush_loop` on its own loop).
_wake: dict = {"minute_mono": None, "armed": False, "event": None, "loop": None, "capped": False}

# ── PR B (2026-11-30 open: +2,659 late rows) ─────────────────────────────────────────────────────────────────────────
#: The flush's HTTP read timeout. ⛔ ABOVE the bars-api follower's own forward to its leader
#: (bars_api_roles.FORWARD_TIMEOUT_S, 15 s): at 10 s a push the leader was still applying was given up here, merged
#: into the next one and sent again, so slow pushes grew and the same rows were applied twice.
FLUSH_TIMEOUT_S = float(os.environ.get("BARS_LIVE_FLUSH_TIMEOUT_S", "20"))
#: At most this many 5m rows per push, the NEWEST buckets first; the rest stay dirty for the next push. A backlog
#: drains in bounded pushes instead of one that outgrows every timeout. A capped push carries no watermark: the
#: proof advances only with a push that carried every dirty row (`complete`).
PUSH_MAX_ROWS = int(os.environ.get("BARS_LIVE_PUSH_MAX_ROWS", "12000") or 12000)
#: The push not yet acknowledged, re-sent BYTE FOR BYTE with its own (epoch, seq) until the tier answers it, so the
#: tier can answer a push it already applied as a duplicate instead of applying it again.
_pending: Optional[dict] = None
#: ⛔ A push's `seq` is its OWN: one per payload built, never reused for different rows (review of #3490, F1). It was
#: the acknowledged count + 1, so after an applied push whose answer was lost and whose resend was refused (4xx), the
#: next push carried other rows under the applied seq and the tier answered it as a duplicate: nothing written, the
#: rows acknowledged anyway. `acked` (the epoch's acknowledged pushes) tells the tier about a missed start instead.
_send_seq = 0
#: A capped push keeps this share of its rows for the OLDEST dirty buckets, so a long backlog cannot starve them.
PUSH_OLDEST_SHARE = 0.1
#: Successful flushes in the current epoch (the tier uses it to spot a missed start).
_epoch_flushes: int = 0
_watermark_ms: int = 0
_stats = {"events": 0, "flushes": 0, "flush_errors": 0, "rows_sent": 0, "minutes_sent": 0,
          "resyncs": 0, "overflows": 0, "last_flush_ok": None, "skipped_marked": 0,
          "late_rebuilt": 0, "late_same": 0, "late_new": 0, "late_unrepaired": 0, "repairs_asked": 0}
_flush_task: Optional[asyncio.Task] = None
_m1_stats = {"m1_sent": 0}


def enabled() -> bool:
    return os.environ.get("BARS_UNIVERSE_STREAM_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")


def enabled_1m() -> bool:
    return os.environ.get("BARS_LIVE_1M_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")


def _app_symbol(sym: str) -> Optional[str]:
    # Massive uses DOT class shares (BRK.B); storage keys use the HYPHEN form. A lowercase-
    # marked vendor ticker (a preferred, `BCpC`) has no key: upper-cased it was Balchem's
    # BCPC, and its minutes were written into Balchem's bars (api/services/vendor_symbols.py).
    return _vendor_app_symbol(sym)


def mark_connected(now_ms: Optional[int] = None) -> None:
    """A new socket. Everything held refers to the old one and is dropped."""
    _new_epoch(now_ms, carry=False)


def resync(now_ms: Optional[int] = None) -> None:
    """A new epoch on the SAME socket: the bucket in progress keeps every minute this
    socket saw and becomes the boundary bucket."""
    _stats["resyncs"] += 1
    _new_epoch(now_ms, carry=True)


def _new_epoch(now_ms: Optional[int], carry: bool) -> None:
    global _epoch_ms, _first_full_bucket_s, _b0_bucket_s, _epoch_flushes, _send_seq
    _send_seq = 0
    now_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    b0 = (now_ms // 1000) // BUCKET_S * BUCKET_S
    carried: dict[str, dict[int, tuple]] = {}
    if carry:
        for sym, per in _minutes.items():
            if per.get(b0):
                carried[sym] = dict(per[b0])
        if _b0_bucket_s == b0:
            for sym, mins in _b0_minutes.items():
                carried.setdefault(sym, {}).update(mins)
    _epoch_ms = now_ms
    _first_full_bucket_s = b0 + BUCKET_S
    _b0_bucket_s = b0
    _epoch_flushes = 0
    _minutes.clear()
    _retired.clear()
    _evicted_floor.clear()
    _repair.clear()
    _repair_inflight.clear()
    _dirty.clear()
    _inflight.clear()
    _b0_minutes.clear()
    _b0_minutes.update(carried)
    _b0_dirty.clear()
    _b0_dirty.update(carried)


def on_am(sym: str, bar: dict) -> None:
    """One `AM` (minute) event. `bar["t"]` is the minute's start in ms."""
    global _watermark_ms
    if _first_full_bucket_s is None:
        return
    try:
        t_ms = int(bar["t"])
        row = (float(bar["o"]), float(bar["h"]), float(bar["l"]), float(bar["c"]), int(bar.get("v") or 0))
    except Exception:
        return
    bucket = (t_ms // 1000) // BUCKET_S * BUCKET_S
    s = _app_symbol(sym)
    if s is None:
        _stats["skipped_marked"] += 1
        return
    # (review of #4948) the wake is sent only AFTER the bar is recorded: a flush woken first could look, find nothing
    # unsent, and go back to sleep on a wake already spent
    wake = False
    if t_ms > _watermark_ms:
        _watermark_ms = t_ms
        _wake["minute_mono"] = time.monotonic()   # a new minute's bars are arriving: the flush goes (FLUSH_SETTLE_S)
        wake = True
    elif _wake["armed"]:
        wake = True
    _stats["events"] += 1
    if bucket < _first_full_bucket_s:
        if bucket == _b0_bucket_s:
            _b0_minutes.setdefault(s, {})[t_ms] = row
            _b0_dirty.add(s)
            if wake:
                _signal_flush()
        return
    per = _minutes.setdefault(s, {})
    if bucket not in per and bucket <= _evicted_floor.get(s, -1):
        # ⛔ A LATE minute of a bucket already evicted: never a bucket of this one minute (see RETIRED_BUCKETS)
        if not _revive(s, bucket, t_ms, row, per):
            return
    else:
        per.setdefault(bucket, {})[t_ms] = row  # a repeated minute replaces itself
    _dirty.add((s, bucket))
    if wake:
        _signal_flush()
    if len(per) > KEEP_BUCKETS:
        # Only buckets the tier has acknowledged may go; an unflushed one is kept.
        for old in sorted(per)[:-KEEP_BUCKETS]:
            if (s, old) not in _dirty and (s, old) not in _inflight:
                _retire(s, old, per.pop(old, None))
        if len(per) > MAX_HELD_BUCKETS:
            _stats["overflows"] += 1
            _log.warning("[bars-live-ingest] %d unflushed buckets held for %s; starting a "
                         "new epoch so the tier repairs the gap", len(per), s)
            resync()


def _retire(sym: str, bucket: int, mins: Optional[dict]) -> None:
    """An acknowledged bucket leaves the held set: its minutes are kept, compact, for a late minute (RETIRED_BUCKETS)."""
    if bucket > _evicted_floor.get(sym, -1):
        _evicted_floor[sym] = bucket
    if not mins:
        return
    ret = _retired.setdefault(sym, {})
    ret[bucket] = tuple(sorted(mins.items()))
    while len(ret) > RETIRED_BUCKETS:
        ret.pop(min(ret), None)


def _revive(sym: str, bucket: int, t_ms: int, row: tuple, per: dict) -> bool:
    """A late minute of an evicted bucket. True: the bucket is held again with ALL its minutes and this one (it is
    pushed whole); False: nothing to push (an exact repeat, or a bucket older than the retired window: counted, logged)."""
    ret = _retired.get(sym) or {}
    held = ret.get(bucket)
    if held is None:
        if ret and bucket > min(ret):
            # a bucket this ticker never held (every evicted one newer than the oldest retired is retired): new, as before
            per[bucket] = {t_ms: row}
            _stats["late_new"] += 1
            return True
        _stats["late_unrepaired"] += 1
        _repair.add((sym, bucket))
        _log_late(sym, bucket, t_ms)
        return False
    mins = dict(held)
    if mins.get(t_ms) == row:
        _stats["late_same"] += 1
        return False
    mins[t_ms] = row
    ret.pop(bucket, None)
    per[bucket] = mins
    _stats["late_rebuilt"] += 1
    return True


def _log_late(sym: str, bucket: int, t_ms: int, now: Optional[float] = None) -> None:
    now = time.monotonic() if now is None else now
    _late_log["unlogged"] += 1
    if _late_log["at"] is None or now - _late_log["at"] >= LATE_LOG_S:
        _log.warning("[bars-live-ingest] late minute %s %d (bucket %d) older than the %d retired buckets: not forwarded, "
                     "the stored bar is left as it is and its bucket goes to the tier's repair (%d such minute(s) since the last "
                     "line, %d this epoch)",
                     sym, t_ms // 1000, bucket, RETIRED_BUCKETS, _late_log["unlogged"], _stats["late_unrepaired"])
        _late_log["at"] = now
        _late_log["unlogged"] = 0


def universe_am_handler():
    """The callable bar_stream hands every universe AM event to. With minute frames OFF
    (`MINUTE_FRAMES_ENABLED` unset, the default) it is `on_am` ITSELF, the same object as
    before, so the universe feed is unchanged. On, it is `on_am` followed by the minute-frame
    publisher's (api/services/minute_frame_publisher.py), each guarded so neither can break
    the other. With BARS_STREAM_PRICE_HALF_UP on (price_grain), whichever of the two it is gets
    every bar with its prices at the vendor's grain (`price_grain.vendor_bar`); off (the default),
    exactly as above."""
    from api.services import minute_frame_publisher as mfp, price_grain
    if not mfp.enabled():
        inner = on_am
    else:
        pub_on_am = mfp.on_am

        def both(sym: str, bar: dict) -> None:
            try:
                on_am(sym, bar)
            finally:
                try:
                    pub_on_am(sym, bar)
                except Exception:  # noqa: BLE001 - frames must never cost the forwarder an event
                    pass
        inner = both
    if not price_grain.stream_half_up():
        return inner

    def at_vendor_grain(sym: str, bar: dict) -> None:
        # (2026-12-24) BARS_STREAM_PRICE_HALF_UP: the stream's half ticks at the vendor's own 4-decimal grain, ONCE, before
        # both consumers (bars-api's rows and the devices' frames), so neither ever sees a price the other rounds apart
        # (price_grain WHY: 0.26335 stored 0.2633 where the vendor's aggregates and the device packs hold 0.2634).
        inner(sym, price_grain.vendor_bar(bar) if isinstance(bar, dict) else bar)
    return at_vendor_grain


def note_gap_connect() -> None:
    """A socket connected while none was live: tell the minute-frame publisher (no-op off)."""
    from api.services import minute_frame_publisher as mfp
    if mfp.enabled():
        mfp.note_connected()


def start_minute_frames(loop: asyncio.AbstractEventLoop) -> bool:
    """Start the minute-frame publisher next to the flusher (no-op while its flag is off)."""
    from api.services import minute_frame_publisher as mfp
    return mfp.start(loop)


def bucket_row(sym: str, bucket: int) -> Optional[list]:
    mins = (_minutes.get(sym) or {}).get(bucket)
    if not mins:
        return None
    ordered = [mins[k] for k in sorted(mins)]
    return [sym, bucket, ordered[0][0], max(m[1] for m in ordered),
            min(m[2] for m in ordered), ordered[-1][3], sum(m[4] for m in ordered)]


def _reader_behind() -> bool:
    """(2026-12-31) Frames wait in memory for longer than the proof can bear (bar_stream WATERMARK_BEHIND_S): the first bars of
    a minute are here and others of it are not, and the tier would take those for "no trade" 30 s after the minute."""
    from api.services import bar_stream
    return bar_stream.behind_s() > bar_stream.WATERMARK_BEHIND_S


def take_payload(max_rows: Optional[int] = None) -> dict:
    """The next push: every dirty bucket, at most `max_rows` (PUSH_MAX_ROWS) of them, the newest first. A push that
    left any behind is not `complete` and carries no watermark."""
    global _send_seq
    cap = PUSH_MAX_ROWS if max_rows is None else max_rows
    ordered = sorted(_dirty, key=lambda k: (-k[1], k[0]))
    if cap and cap > 0 and len(ordered) > cap:
        oldest = int(cap * PUSH_OLDEST_SHARE)
        dirty = ordered[:cap - oldest] + (ordered[-oldest:] if oldest else [])
    else:
        dirty = ordered
    complete = len(dirty) == len(ordered)
    _wake["capped"] = not complete
    _send_seq += 1
    rows = []
    for sym, bucket in dirty:
        r = bucket_row(sym, bucket)
        if r is not None:
            rows.append(r)
    _inflight.clear()
    _inflight.update(dirty)
    _dirty.difference_update(dirty)
    if not complete:
        _stats["capped_pushes"] = _stats.get("capped_pushes", 0) + 1
    minutes = []
    b0_syms = list(_b0_dirty)
    for sym in b0_syms:
        for t_ms, (o, h, l, c, v) in sorted((_b0_minutes.get(sym) or {}).items()):
            minutes.append([sym, t_ms // 1000, o, h, l, c, v])
    _b0_dirty.clear()
    repair = sorted(_repair)[:REPAIR_MAX_PER_PUSH]
    _repair.difference_update(repair)
    _repair_inflight.clear()
    _repair_inflight.update(repair)
    payload = {
        "epoch_ms": _epoch_ms,
        "seq": _send_seq,
        "acked": _epoch_flushes,
        "first_full_bucket_ms": None if _first_full_bucket_s is None else _first_full_bucket_s * 1000,
        # ⛔ The proof's watermark only with a push that carried every dirty row (a capped one left buckets behind), and
        # only when no bar of the minute it names can still wait to be worked off (`_reader_behind`).
        "watermark_ms": (_watermark_ms or None) if complete and not _reader_behind() else None,
        "rows": rows,
        "minutes": minutes,
        # This forwarder re-sends an unacknowledged push AS IS (`_pending`), so the tier may answer a repeat of an
        # (epoch, seq) it applied as a duplicate. An older forwarder (no key) merges after a failure: never deduped.
        "resend_as_is": True,
    }
    if repair:   # (no key without one: the payload is otherwise exactly as before)
        payload["repair"] = [[s_, b_] for s_, b_ in repair]
        _stats["repairs_asked"] += len(repair)
    if enabled_1m():
        payload["m1"] = m1_rows(dirty, b0_syms)
    return payload


def m1_rows(dirty, b0_syms) -> list:
    """Every minute of each dirty bucket (and of each dirty boundary-bucket ticker), as
    `[sym, minute_s, o, h, l, c, v]`. Re-sending a bucket's earlier minutes costs a few
    entries and means a minute the tier wrote over (or never received) comes back with
    the bucket's next minute."""
    out = []
    for sym, bucket in dirty:
        for t_ms, (o, h, l, c, v) in sorted(((_minutes.get(sym) or {}).get(bucket) or {}).items()):
            out.append([sym, t_ms // 1000, o, h, l, c, v])
    for sym in b0_syms:
        for t_ms, (o, h, l, c, v) in sorted((_b0_minutes.get(sym) or {}).items()):
            out.append([sym, t_ms // 1000, o, h, l, c, v])
    return out


def requeue(payload: dict) -> None:
    """A flush failed: everything it carried goes out again with the next one (only if
    the epoch is unchanged; a new epoch's tier repairs the old one's gap itself)."""
    _inflight.clear()
    _repair_inflight.clear()
    if payload.get("epoch_ms") != _epoch_ms:
        return
    for s_, b_ in payload.get("repair") or ():
        _repair.add((s_, b_))
    for r_ in payload.get("rows") or ():
        _dirty.add((r_[0], r_[1]))
    for m in payload.get("minutes") or ():
        _b0_dirty.add(m[0])


def flushed(payload: dict, reply: Optional[dict]) -> None:
    global _epoch_flushes
    _inflight.clear()
    _repair_inflight.clear()
    if payload.get("epoch_ms") != _epoch_ms:
        return
    _epoch_flushes += 1
    _stats["flushes"] += 1
    _stats["rows_sent"] += len(payload.get("rows") or ())
    _stats["minutes_sent"] += len(payload.get("minutes") or ())
    if "m1" in payload:
        _m1_stats["m1_sent"] += len(payload.get("m1") or ())
    _stats["last_flush_ok"] = time.time()
    if isinstance(reply, dict) and reply.get("resync"):
        _log.info("[bars-live-ingest] serving tier asked for a resync; new epoch")
        resync()


def _encode_payload(payload: dict) -> bytes:
    import json
    return json.dumps(payload, separators=(",", ":")).encode("utf-8")


#: OBSERVATION ONLY (2026-11-30 open stall: ~5 failed pushes in 64 s logged nothing, because a failure logged only
#: every 20th). Every failure is now logged with how long its POST took, at most once per FLUSH_FAIL_LOG_S (the line
#: counts the failures it stands for), and the first success after a run of failures logs the run.
FLUSH_FAIL_LOG_S = float(os.environ.get("BARS_LIVE_FLUSH_FAIL_LOG_S", "10"))
_fail_run = {"n": 0, "since": None, "logged_at": None, "unlogged": 0}


def _payload_sizes(payload: dict) -> str:
    return "rows=%d m1=%d minutes=%d" % (len(payload.get("rows") or ()), len(payload.get("m1") or ()),
                                        len(payload.get("minutes") or ()))


def _note_flush_failure(e: BaseException, elapsed_s: float, payload: dict, now: Optional[float] = None) -> None:
    now = time.monotonic() if now is None else now
    run = _fail_run
    if run["n"] == 0:
        run["since"] = now
    run["n"] += 1
    run["unlogged"] += 1
    if run["logged_at"] is None or now - run["logged_at"] >= FLUSH_FAIL_LOG_S:
        _log.warning("[bars-live-ingest] flush failed after %.1fs (%d failure(s) since the last line, %d in this run "
                     "over %.0fs; %s): %s", elapsed_s, run["unlogged"], run["n"], now - run["since"],
                     _payload_sizes(payload), e)
        run["logged_at"] = now
        run["unlogged"] = 0


def _note_flush_ok(elapsed_s: float, payload: dict, now: Optional[float] = None) -> None:
    run = _fail_run
    if run["n"] == 0:
        return
    now = time.monotonic() if now is None else now
    _log.warning("[bars-live-ingest] flush recovered after %d failure(s) over %.0fs; this push took %.1fs (%s)",
                 run["n"], now - run["since"], elapsed_s, _payload_sizes(payload))
    run.update(n=0, since=None, logged_at=None, unlogged=0)


def next_payload() -> Optional[dict]:
    """The push to send now: the unacknowledged one again (same epoch and seq, same rows), else a new one. A pending
    push of an older epoch is dropped (the new epoch's tier repairs the old one's gap itself)."""
    global _pending
    if _epoch_ms is None:
        return None
    if _pending is not None and _pending.get("epoch_ms") != _epoch_ms:
        _pending = None
        _inflight.clear()
    if _pending is not None:
        _stats["resends"] = _stats.get("resends", 0) + 1
        return _pending
    return take_payload()


def push_failed(payload: dict, status: Optional[int] = None) -> None:
    """The push was not acknowledged. A server error or no answer: it is kept and sent again AS IS (the tier may have
    applied it; the same (epoch, seq) lets it say so). A 4xx would refuse the same bytes forever: its rows go back to
    the dirty set and ride the next push, as before."""
    global _pending
    if status is not None and 400 <= status < 500 and status not in (408, 409, 429):
        _pending = None
        requeue(payload)
        return
    _pending = payload


def push_answered(payload: dict, reply: Optional[dict]) -> bool:
    """The tier answered 2xx. True = acknowledged (applied now, or a duplicate of one it applied); False = it is
    still applying that very push (`in_progress`): keep it and ask again."""
    global _pending
    if isinstance(reply, dict) and reply.get("in_progress"):
        _pending = payload
        return False
    _pending = None
    if isinstance(reply, dict) and reply.get("duplicate"):
        _stats["duplicates_acked"] = _stats.get("duplicates_acked", 0) + 1
    flushed(payload, reply)
    return True


def _signal_flush() -> None:
    """Wake the flush (`_wait_turn`). Free when it is already woken; safe from another thread (its own loop sets it)."""
    ev, loop = _wake["event"], _wake["loop"]
    if ev is None or ev.is_set():
        return
    try:
        here = asyncio.get_running_loop()
    except RuntimeError:
        here = None
    if here is loop:
        ev.set()
        return
    try:
        loop.call_soon_threadsafe(ev.set)
    except RuntimeError:
        pass   # (its loop is closed: no flush to wake)


def _has_unsent() -> bool:
    return bool(_dirty or _b0_dirty or _repair)


async def _wait_turn(last_end: float, backoff: bool) -> None:
    """Return when the next push is due (see FLUSH_SETTLE_S). `last_end`: monotonic time the previous POST ended;
    `backoff`: it failed, the tier was still applying it, or it was capped, so the next try waits the full FLUSH_S, as
    before."""
    if backoff:
        await asyncio.sleep(FLUSH_S)
        return
    ev = _wake["event"]
    try:
        while True:
            now = time.monotonic()
            m = _wake["minute_mono"]
            follow = m is not None and now - m < FLUSH_FOLLOW_S
            # (review of #4948) armed and cleared BEFORE the look: a bar recorded after the look sets the wake again
            _wake["armed"] = follow
            if ev is not None:
                ev.clear()
            if follow and _has_unsent():
                wait = max(0.0, m + FLUSH_SETTLE_S - now, last_end + FLUSH_GAP_S - now)
                if wait > 0:
                    await asyncio.sleep(wait)
                return
            beat = last_end + FLUSH_S - now
            if beat <= 0:
                return
            if ev is None:
                await asyncio.sleep(beat)
                return
            timeout = min(beat, m + FLUSH_FOLLOW_S - now) if follow else beat
            try:
                await asyncio.wait_for(ev.wait(), timeout)
            except asyncio.TimeoutError:
                pass
    finally:
        _wake["armed"] = False


async def _flush_loop() -> None:
    import httpx
    from api.bars_auth import bars_service_headers
    origin = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/")
    if not origin:
        _log.warning("[bars-live-ingest] BARS_ORIGIN_URL unset; universe bars not forwarded")
        return
    url = f"{origin}/internal/live-bars"
    _wake["event"] = asyncio.Event()
    _wake["loop"] = asyncio.get_running_loop()
    last_end, backoff = time.monotonic(), False
    async with httpx.AsyncClient(timeout=httpx.Timeout(FLUSH_TIMEOUT_S, connect=3.0)) as client:
        while True:
            # (2026-12-29) nothing of the last push is held while the next one waits: an httpx answer sits in a cycle with its
            # request, so a pass of gc_watch just then would set the whole body (~2 MB after a busy minute) aside until the night
            payload = body = r = reply = None
            await _wait_turn(last_end, backoff)
            backoff = True   # (until this push is acknowledged)
            payload = next_payload()
            if payload is None:
                continue
            t_post = time.monotonic()
            try:
                if "m1" in payload:
                    # ⛔ OFF THE LOOP. With 1m the body after a busy minute is ~2 MB and its
                    # encode measured 25-45 ms; this loop is the one reading the Massive
                    # socket (web today, stream-ingest after the cutover), so the encode runs
                    # on a worker thread. Without 1m the post is exactly as before.
                    body = await asyncio.to_thread(_encode_payload, payload)
                    r = await client.post(url, content=body, headers={
                        **bars_service_headers(), "Content-Type": "application/json"})
                else:
                    r = await client.post(url, json=payload, headers=bars_service_headers())
                r.raise_for_status()
                try:
                    reply = r.json()
                except Exception:
                    reply = None
            except Exception as e:  # noqa: BLE001
                _stats["flush_errors"] += 1
                # Kept and sent again as is (push_failed): never merged into a new push.
                status = getattr(getattr(e, "response", None), "status_code", None)
                push_failed(payload, status)
                _note_flush_failure(e, time.monotonic() - t_post, payload)
                last_end = time.monotonic()
                continue
            _note_flush_ok(time.monotonic() - t_post, payload)
            backoff = not push_answered(payload, reply) or bool(_wake["capped"])
            last_end = time.monotonic()


def start_flusher(loop: asyncio.AbstractEventLoop) -> None:
    global _flush_task
    if _flush_task is None or _flush_task.done():
        _flush_task = loop.create_task(_flush_loop())


def status() -> dict:
    out = {
        "enabled": enabled(),
        "epoch_ms": _epoch_ms,
        "first_full_bucket_s": _first_full_bucket_s,
        "watermark_ms": _watermark_ms,
        "tickers_held": len(_minutes),
        "dirty": len(_dirty),
        "b0_bucket_s": _b0_bucket_s,
        "b0_tickers": len(_b0_minutes),
        "epoch_flushes": _epoch_flushes,
        **_stats,
    }
    if enabled_1m():
        out.update(m1_enabled=True, **_m1_stats)
    from api.services import minute_frame_publisher as mfp
    if mfp.enabled():          # off: the status is exactly what it was
        out["minute_frames"] = mfp.status()
    return out


def _reset_for_tests() -> None:
    global _epoch_ms, _first_full_bucket_s, _watermark_ms, _b0_bucket_s, _epoch_flushes, _pending, _send_seq
    _pending = None
    _send_seq = 0
    _wake.update(minute_mono=None, armed=False, event=None, loop=None, capped=False)
    _epoch_ms = _first_full_bucket_s = _b0_bucket_s = None
    _watermark_ms = 0
    _epoch_flushes = 0
    _minutes.clear()
    _retired.clear()
    _evicted_floor.clear()
    _repair.clear()
    _repair_inflight.clear()
    _late_log.update(at=None, unlogged=0)
    _dirty.clear()
    _inflight.clear()
    _b0_minutes.clear()
    _b0_dirty.clear()
    for k in _stats:
        _stats[k] = None if k == "last_flush_ok" else 0
    _m1_stats["m1_sent"] = 0
