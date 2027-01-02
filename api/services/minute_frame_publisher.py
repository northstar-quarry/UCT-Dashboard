"""Universe minute frames, PUBLISHER side (stream-ingest): one frame a minute to R2.

The goal (owner's #1 priority): any stock, any timeframe, opened at random, draws from the
member's DEVICE in under 20 ms. A first-frame seed covers everything up to the last close; this
keeps every device current to the minute DURING the session, for EVERY symbol, not only the ones
on screen. stream-ingest already receives the whole market's minute bars (`AM.*`, the universe
feed `bars_live_ingest` forwards to bars-api); this module packs each minute's bars into one
compact frame (`minute_frames`, the format) and puts it in R2, where the edge Worker serves it
to entitled members (`edge/bars-edge-router/live1m.js`). Browsers poll it once a minute
(`app/src/lib/minuteFrames/`). Why R2 + the edge rather than a broadcast channel on
stream-edge: `docs/plans/2026-11-20-universe-minute-frames.md`.

OFF unless `MINUTE_FRAMES_ENABLED=1` (and it only ever runs where the universe feed runs:
`BARS_UNIVERSE_STREAM_ENABLED=1`). Off, `bars_live_ingest.universe_am_handler()` hands
bar_stream the very same `on_am` it always had and nothing here is ever called.

R2 OBJECTS (prefix `MINUTE_FRAMES_PREFIX`, default `live1m/`; bucket `MINUTE_FRAMES_BUCKET`,
default `DATA_SYNC_BUCKET`; the DATA_SYNC_* credentials every other R2 write uses):
    live1m/<YYYY-MM-DD>/<HHMM>.bin   one frame, gzip, written ONCE (immutable)
    live1m/<YYYY-MM-DD>/today.bin    every frame of the day so far, gzip, rewritten every
                                     `MINUTE_FRAMES_ROLL_EVERY` frames (default 5)
    live1m/<YYYY-MM-DD>/head.json    {"day", "seq", "hhmm", "today_seq", "epoch", "at_ms"},
                                     rewritten after each frame (written AFTER the frame, so it
                                     never names a frame that is not there)

WHEN A FRAME IS PUBLISHED. Massive sends minute M's AM bar just after M closes. The frame for
M is built `MINUTE_FRAMES_GRACE_S` (default 5 s) after M's end, then every minute after it in
the 04:00-20:00 ET session is published, EMPTY when nothing traded: an empty frame is the
statement "nothing arrived in this minute", which is what makes a missing one detectable.
⭐ (2026-12-08, perf/minute-frame-lag) AT the grace, not up to a second after it: the loop sleeps until the next
frame is due (`next_wait_s`, still at least once a second), so a frame no longer waits for the 1 s beat's phase.
head.json carries the grace (`grace_ms`), and the browser times its read from it (app/src/lib/minuteFrames/
consumer.js), so a grace changed here on stream-ingest reaches every device without a client release.
⛔ THE GRACE IS AN ACCURACY KNOB, MEASURE BEFORE LOWERING IT: an AM bar that arrives after its minute's frame was
built rides the next frame as LATE, so for up to a minute every device holds that symbol's minute as "no trade"
(a closed bar that appears later). `am_first_lag_ms` (status) counts every (symbol, minute)'s FIRST AM bar by how
long after its minute's end it arrived, whatever the grace: the share above a candidate grace is the share of
bars that grace would publish late. (Massive's minute bars are also REBROADCAST for up to 15 minutes when a late
trade changes them: those ride as REPLACE whatever the grace, and are not counted there.)

⭐ THE EARLY FILE (2026-12-15, perf/closed-minute-at-boundary). The frame is the device's ONLY channel for a closed
minute, and it waits the whole grace (5 s) for the LAST symbol's AM bar: every symbol's closed minute reached the
device ~6-7 s after the boundary (rig 12-14/12-15, the device consumer's `lastAppliedAt` 5.9-6.8 s after each close),
though bars-api serves an active name's closed bar 1.4-4.2 s after it (measured on production 12-11, app
barStore/prefetch.js RECHECK_MS). So `MINUTE_FRAMES_EARLY_S` (default 2.5; 0, or not below the grace, = off) after a
minute's end, before its frame, the publisher puts up `<HHMM>.early.bin`: the SAME encoder, the bars of that minute
received SO FAR (the very row objects the frame will carry: `pending`, read on the reader's loop, encoded off it), and
the late and replace blocks held so far exactly as the frame will carry them (a bar of an earlier minute that came
after that minute's frame reaches the device with the early file, not ~4 s later with the frame). Nothing else: no
daily section, not linked (`prev_seq` NO_SEQ), never in today.bin, never named by head.json except as `early_ms`, and
FLAGGED INCOMPLETE: it says what arrived, never that a symbol did not trade. The frame at the grace stays the only word on a minute (absence, completeness, the chain). A device that
holds every frame through the minute before applies an early file's rows (consumer.js) and may hand out THOSE
symbols' copies through that minute (deviceStore/live.js): the same AM bar the server writes, so the same values.
Best effort: an early upload that fails is dropped (never retried, never ahead of a frame in the queue).

⭐ THE BURST DECIDES, NOT THE CLOCK ALONE (2026-12-21, perf/minute-roll-proof). The vendor sends a minute's AM bars as ONE
BURST, and neither fixed time knew whether it had come. Measured on production 12-21 (R2's own write times of all 800
frames and 792 early files, each early file decoded against its frame; `am_first_lag_ms` of that afternoon; frames of
12-15..12-21):
  * no bar arrives in the first second; 80% of a minute's bars are in 1.0-1.5 s after it ends, 94% by 2.0 s, and in 788 of
    792 minutes EVERY bar of the frame was in the early file (2.5 s): the early file waited ~1 s for nothing;
  * in the other 4 minutes (10:31, 12:48, 14:33, 15:58 ET) the burst was late: 13-78% of it by 2.5 s, all of it by 5 s;
  * ⛔ THE CLOSING MINUTE IS LATE EVERY DAY: on 4 of 5 sessions the 15:59 frame went out COMPLETE WITH ZERO ROWS. On three
    (12-15, 12-16, 12-21) its ~8,300 bars arrived after the grace (5-10 s after 16:00 on 12-21) and rode the 16:00 frame as
    LATE, a minute later; on the fifth (12-17) 170 of them did. For that minute every device held "no trade at 15:59" for
    every symbol: a 1m chart drawn then lacked the day's last bar. (On 12-18 no frame of the next 15 minutes carried them
    at all: A BURST THAT NEVER CAME, below.)
  * no value ever differed: 1.75 M early rows equal their frame rows field for field, and no REPLACE record all day.
So the publisher now watches each minute's burst (`burst`: the first and the newest new bar of a pending minute, O(1) in
`on_am`):
  * THE EARLY FILE LEAVES WHEN THE BURST IS IN: from `MINUTE_FRAMES_EARLY_MIN_S` (default 1.5; 0, or not below
    MINUTE_FRAMES_EARLY_S, = the fixed time as before) after the minute's end, as soon as no NEW bar of it has come for
    `MINUTE_FRAMES_BURST_QUIET_S` (0.3) and its row count is LIKE the minute before's: at least
    `MINUTE_FRAMES_EARLY_SHARE` (0.9) and at most EARLY_SHARE_MAX (1.25) of the rows that minute published. Else at
    MINUTE_FRAMES_EARLY_S as before (the deadline: a late or thin burst costs nothing it did not cost).
    ⛔ "LIKE", NOT "AT LEAST" (review of #5780, S1): a minute far bigger than the one before it passes a floor alone
    after a fraction of its burst (12-21: 09:29 published 1,462 rows and 09:30 10,488: the first 0.3 s pause past 1,316
    rows would have cut 09:30's early file at an eighth of it), and a minute after one that published NOTHING passes it
    with one row. So: never when the minute before published nothing, never past 1.25x of it, and never the regular
    session's first minute nor the first minute after its close (nothing there is like the minute before).
    Still ONE file a minute, the same bytes' rules: a bar that comes after it rides the frame, as before.
    head.json names `early_min_ms`, the earliest it can be out, so the browser asks from then (consumer.js).
  * THE FRAME WAITS FOR A BURST THAT IS STILL COMING: at the grace a frame is NOT built while (a) a new bar of its minute
    came within the last MINUTE_FRAMES_BURST_QUIET_S, or (b) its burst has not come: fewer than a twentieth (HOLD_SHARE)
    of the rows a BUSY minute carries. What "busy" is read from (`_short_of_busy`, the one place):
      - a REGULAR-SESSION minute of a session day (09:30 to the close; `regular_close_seq`: 13:00 on an early close):
        the row count of the newest busy frame of the day, carried forward (`busy_ref`), and never less than
        MINUTE_FRAMES_BUSY_ROWS (1000). An absolute floor, not "the minute before" (review S2): on a thin morning 09:29
        is under 1000 and a late 09:30 burst is still a late burst, and after an empty or missing minute the minute
        before says nothing. (The lowest regular-session minute of 12-21 carried 3,839 rows.)
      - a pre- or post-market minute: the minute before, when IT published at least MINUTE_FRAMES_BUSY_ROWS (a thin
        minute there is never held; nor are the minutes after the close: 16:00 carries ~40% of 15:59's rows, 16:01 ~18%
        of 16:00's, 12-15..12-21).
    At most until `MINUTE_FRAMES_GRACE_MAX_S` (default 15; 0, or not above the grace, = off) after the minute's end; the
    regular session's LAST minute (15:59 ET, 12:59 on an early close) until `MINUTE_FRAMES_GRACE_MAX_CLOSE_S` (default
    30, never below the other): its bars came 5-10 s after 16:00 on 12-21, and on 12-15 / 12-16 some time before 16:01:05
    (unmeasured), and holding it delays no other frame (16:00's is due a minute later). A held frame's bars are ON TIME
    in it; the minutes after it wait their turn (frames are built in order). A device reads a frame that is not out yet
    again (consumer.js LATE_TRIES), so a held frame is a later one, never a missing one. A vendor socket that was not
    live while it was held makes it INCOMPLETE, as for any frame.
  * ⛔ A BURST THAT NEVER CAME IS NEVER PUBLISHED AS "NO TRADES" (`MINUTE_FRAMES_BURST_MISSING`, default on; 0 = the
    complete empty frame, as before). A REGULAR-SESSION minute still short by rule (b) at its bound did not have its
    bars delivered: the whole market does not stop for a minute. Published complete it would tell every device "no
    trade" for every symbol (12-18: the closing minute, all evening). So NO FRAME IS PUBLISHED FOR IT (`_skip`): the
    next frame links past it (`prev_seq`), every device sees a `not-published` hole exactly as after a restart, and it
    is `unproven` at once: the publisher's own repair reads the vendor's 1m aggregates for it and PATCHES it symbol by
    symbol, members' symbols first, within minutes (THE PUBLISHER REPAIRS ITS OWN HOLE, below).
    ⛔ NEVER AN INCOMPLETE FRAME FOR IT: an incomplete frame's minute is never patched (its partial rows are on every
    device; `_maybe_start_repair`), so every device copy would be off until the WHOLE repair (~20 min in the regular
    session). The few bars that did come are dropped and counted (the repair's rows are the minute); an EARLY file
    that carried them is on the devices as what it is, and a patch row replaces its row exactly (consumer.js).
    ⛔ A STALL OF SEVERAL MINUTES IS ONE STALL (`stalled`): the busy count is carried, so minutes 2..n are short too, and
    after the first hole they are NOT held to the bound again: each is decided at its grace (its bars still arriving
    are still waited for, rule a), until a frame is built again.
    ⛔ ITS OWN REPAIR BUDGET: a repair started for a burst-missing minute no repair has tried yet is counted against
    MINUTE_FRAMES_REPAIR_MAX_BURST_PER_DAY (24), not REPAIR_MAX_PER_DAY (6: seven separated minutes would have left the
    rest unrepaired). A repair is ~12k paced reads on its own vendor budget, one at a time, REPAIR_RETRY_S apart: 24 is
    more than a regular session can start. A RETRY of one that failed is the general budget's, as before.
    ⛔ A MARKET-WIDE HALT (a circuit breaker: every symbol stops, by rule, for 15 minutes or the day) reads the same
    here, and is NOT told apart: each of its minutes is a hole (the first held to the bound, the rest decided at the
    grace), and the repair then PROVES them empty (the vendor's strict empty answers). More than PATCH_MINUTES_MAX of
    them are not patched, so device copies stay off until the whole repair after trading resumes: slow charts, never a
    wrong one, on a day that has happened four times since 2013. (The review's canary, one strict REST read of SPY's
    minute at the bound, would tell the two apart. Not built: it is a vendor read timed inside the frame's own clock,
    and the minute's aggregate is not reliably served within the bound; the repair asks the same question properly.)
    Never a pre- or post-market minute (a quiet minute there is a quiet minute), never a seq an earlier epoch
    published, never with the bound off (`MINUTE_FRAMES_GRACE_MAX_S` 0: nothing says how long "never" is).
`status()`: `burst_end_lag_ms` (when each minute's LAST new bar came) and `burst_gap_max_ms` (the longest pause inside a
burst) are the measurements that must gate any change of the quiet time or the grace; `early_at_ms`, `early_quiet`,
`early_missed_rows` (bars that came after their minute's early file), `frames_held`, `held_ms_max`, `burst_missing`
(minutes whose burst never came), `burst_missing_rows_dropped`, `busy_ref`, `stalled`. THE LOG says the same without a
probe: one `[minute-frames] stats` line every STATS_LOG_FRAMES frames (`stats_line`), a line for every frame held past
the grace, and a warning for every burst that never came.

LATE AND CORRECTED BARS. An AM bar for a minute whose frame is already out rides in the NEXT
frame: as a LATE block if that (symbol, minute) was never published, or a REPLACE block if it
was and the values differ (an identical repeat is dropped). Published minutes are remembered
for `MINUTE_FRAMES_LATE_KEEP_MIN` (default 10: a full-market minute is ~8,500 rows, so ten of
them are ~20 MB; Massive's late bars are seconds late, not minutes); older is counted and dropped.

HONESTY ABOUT GAPS. A frame is flagged INCOMPLETE when the vendor socket was not live at some
point between the minute's end and the build (`bar_stream._running`, sampled every tick, plus
every gap connect bar_stream reports): AM bars emitted while no socket was live are gone, so
that frame cannot claim a symbol did not trade. A publisher restart (deploy) continues the
day's `today.bin` (read back from R2 at start) and links its first frame to the last frame
there through `prev_seq`; minutes it was not alive for are simply missing, and every reader
sees the hole the same way.

⭐ THE PUBLISHER REPAIRS ITS OWN HOLE (2026-12-09, after the 12-09 mid-session deploy). A hole in the regular session
(`not-published` or `incomplete` on every device) made every device's overlay unusable for the rest of the day
(deviceStore/live.js `gapRth`), so every chart asked the server until tomorrow. Every seq of the day that is not
PROVEN (never published, or published INCOMPLETE; from today.bin at resume, from each frame built) is now held in
`unproven`. Once the feed is whole again (the newest frame is complete) and the hole's newest minute is
MINUTE_FRAMES_REPAIR_SETTLE_S old, a CHILD process (`_repair_child`: its own Massive budget, never the reader's GIL,
PACED: REPAIR_PER_MIN_RTH) reads the vendor's 1m aggregates for EVERY symbol that traded today (the whole-market
snapshot's tickers plus every symbol in today's frames; none is skipped) over the hole's span, the very URL and row format bars-api's 1m read uses
(`bars_fetch._fetch_intraday_range`; `server_minute_row` is pinned equal to it by the tests). ⛔ STRICT: a symbol's
answer counts only when every page says status OK, and an empty one only by the server's own `clean_empty` rule (one
page, OK, a result count of zero); silence is never "no trade". One symbol unproven and NOTHING is published: the hole
stays marked and devices keep refusing their copy, as before. Each repaired frame is decoded again and must equal the
vendor rows exactly, or nothing is published. The repair is DECLARED: today.bin is rewritten with the repaired frames
in place (and the frames after them relinked through `prev_seq`, so the chain is whole), rolled with the next frame,
and head.json names `repaired_at_ms` and what is still `unproven`. A device holding a publisher gap reads the head and,
when none of its gap is unproven any more, re-syncs through today.bin (consumer.js / liveFeed.js): `gapRth` lifts. The
minute FILES are never rewritten (immutable at the edge): the repair lives in today.bin.
⭐ ...AND PUBLISHES IT AS IT PROVES IT, SYMBOL BY SYMBOL (2026-12-21). The repair is ~12k strict reads at 600/min, so a
one-minute hole cost EVERY member's device copies ~20 minutes (12-21: stream-ingest redeployed 15:14Z, hole 10:21 ET,
every chart asked bars-api until the repair landed: 72% of that session's extra switch delay). A symbol's proof does
not depend on any other symbol's, so the child now reads in MEMBER-INTEREST order (the symbols members' live charts
hold on this service, `set_interest`, then the snapshot's day dollar volume) in batches (REPAIR_BATCHES), and hands
each proven batch back (`{"batch": ...}` through the same `done`): the publisher writes it as a PATCH,
`live1m/<date>/patch-<job id>-<k>.json` (gzip JSON, written once: the symbols proven, and their vendor rows for the
hole's NEVER-PUBLISHED minutes), and head.json lists them (`patches`: [{id, n, minutes}], `patching` while a repair
runs). A device holding that hole applies a patch's rows to those symbols alone and serves them again
(consumer.js / deviceStore/live.js): the names members look at come back in ~2 minutes, the rest as the batches land.
⛔ Same strictness: a symbol is in a patch only when every page of its answer was proven; silence never proves "no
trade". An INCOMPLETE frame's minute is never patched (the device applied its partial rows: only the whole repaired
frame replaces them). A hole of more than PATCH_MINUTES_MAX never-published minutes is not patched (a patch's size
grows with it; review of #5720). The full repair is unchanged and still the end of it: today.bin, `repaired_at_ms`,
the re-sync.
⛔ A HANDOVER CANNOT CLOSE THE HOLE BY OVERLAP: Massive allows one socket, so a new deployment waits
INGEST_CONNECT_GRACE_S before it connects (overlapSeconds 0, railway.ingest.json), and two publishers would race the
same seqs and today.bin. The repair is what covers a restart.

THE DAY'S DAILY BAR, ALL SESSION (MINUTE_FRAMES_WITH_DAILY, default ON since 2026-11-28). From the regular
OPEN (09:30 ET) to 20:00, every frame carries a DAILY section (minute_frames
FLAG_DAILY): each symbol's daily bar for the day exactly as the server holds it, i.e. the row bars-api
writes from the whole-market snapshot's `day` object (`bars_live_store.daily_rows_from_snapshot`, the
one parser, so the same symbols, prices and whole-share volume) and /api/bars?tf=D serves: the
official close (closing auction) and the consolidated day volume, which no sum of minute bars gives.
The first frame of an epoch from the open carries every symbol, later frames only the symbols whose
row changed. ⭐ FROM THE OPEN, NOT THE CLOSE (zero-network PR 3.4, 2026-11-28): the server's D bar IS the
snapshot's `day` object all session (bars_live_store writes it from 09:30), and a D bar built from minute
bars cannot equal it. Measured offline over 7 sessions x the cap universe (24,776 symbol-days, vendor
daily rows vs the history lake's vendor minutes at 4 dp): the open always equals the first regular
minute's, but the day high / low differ in 216 (0.87%): 146 are prints NO minute bar carries (the
vendor's day range includes trades its minute aggregates exclude), 70 the 16:00 closing cross. So the
device's developing D bar is this row (deviceStore/forming.js DEVICE_DAILY_SERVER_ROW), never a rollup.
The snapshot is read in a CHILD process every `MINUTE_FRAMES_DAILY_POLL_S` (default 30)
during that window only: parsing ~13k tickers holds the GIL 150-230 ms (measured on bars-api), which
the reader's loop must never pay.

⭐ THE DAY SNAPSHOT (2026-12-21, MINUTE_FRAMES_SNAPSHOT, default ON; the format and the why: minute_snapshot.py). A
page opened mid-session read today.bin (62 MB at 14:30 ET, 50 MB on the wire) before any device copy was current.
The publisher now also keeps the day SYMBOL-MAJOR (`SnapWriter`) and, every MINUTE_FRAMES_SNAP_EVERY frames (default
1), writes it out as `live1m/<date>/snap-<SSSS>-<id>.bin`: the frame chain, and every symbol's rows and newest daily
row in 256 shards a device can ask for a few at a time (8.5 MB for the day today.bin holds in 44).
⛔ NONE OF IT ON THE ENCODE THREAD: a frame's upload and head never wait for it. `encode_pending` only hands the
frame's bytes (and a copy of the daily rows sent as of it) to the SNAPSHOT WORKER, a thread of its own that takes them
in order: the frame's records into the writer (read from the frame's own bytes, 10-35 ms), then the join (~0.2 s),
the compression (~0.7 s) AND THE PUT. ⛔ The snapshot never rides the frames' upload queue (review of #5764: that queue
is serial and retries its head for ever, so one snapshot put that failed held every frame and head behind it; and a
queue that overflowed in an outage dropped a snapshot a later head still named). The worker writes it to R2 itself
and only a put that RETURNED TRUE is handed on: the next head written after that names it (`snap`: {v, seq, name,
hdr, chain, shards, bytes}), so a head names a snapshot a second or two older than itself, and never one that is not
in the bucket. A put that fails or raises is counted (`snap_put_errors`) and that snapshot is simply not named: the
head keeps the one before, the next frame writes the next. Written ONCE under a new name (the newest SNAP_KEEP /
SNAP_KEEP_MIN minutes stay, older ones are deleted, best effort: `snap_delete_errors`; the bucket's own expiry takes
what is left). One log line every SNAP_LOG_EVERY snapshots says what the worker spent (`[minute-frames] snapshot`).
⛔ A snapshot is the day through its `seq` as today.bin holds it, or it is not named: after a restart, or a repair
(which rewrites frames inside the day), the writer is rebuilt from the day's frames by that worker (~5 s for a day at
14:30), and until it holds every frame again the head names none (`snap`: null) and devices read today.bin as
before. Any failure of it (a frame it cannot follow, a build that raises) turns it off for the day: frames, today.bin
and the head go on.
⭐ ...AND NONE OF IT IN THIS PROCESS (2026-12-31, MINUTE_FRAMES_SNAP_CHILD, default ON; `SnapChild`). A thread keeps the
encode free, not the reader's loop: adding a frame and the join are pure Python, so for all that time the loop waited for
the GIL at every socket call. It grows with the day: measured in production that day, join 0.08 s at 13:30Z, 0.63 at 15:00Z,
1.16 at 17:00Z, and each minute's live prices, 0.14 s old otherwise, came up to 2 s late in its seconds 5 to 10. The writer
now lives in a child process: the worker thread hands it each frame's bytes and the daily rows, and the child joins,
compresses and puts. A child that dies or hangs costs the snapshots of that moment, never one that is named: the head keeps
the one before (its day has not changed), a new child is given the day's frames again from today's stream (`_snap_again`),
and after SNAP_CHILD_LOSSES in one day the thread does it for the rest of that day, as before.

COST ON THE READER'S LOOP. `on_am` is a dict write per event. The encode (~10-40 ms for a busy
full-market minute) and the gzip run on a worker thread; uploads run on a worker thread.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import asyncio
import bisect
import collections
import itertools
import json
import logging
import os
import threading
import time
from typing import Callable, Optional

from api.services import minute_frames as mf
from api.services import minute_snapshot as msnap
from api.services.vendor_symbols import app_symbol as _vendor_app_symbol

_log = logging.getLogger(__name__)


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def enabled() -> bool:
    return os.environ.get("MINUTE_FRAMES_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")


# ⭐ BOTH ON BY DEFAULT (2026-11-28, owner decision, zero-network switch PR 3.4: "the developing D bar on, with `av`, plus
# MINUTE_FRAMES_WITH_DAILY=1"). The DAILY section is the server's own day row from the open: the device's developing D
# bar (deviceStore/forming.js DEVICE_DAILY_SERVER_ROW), exact by construction. `av` (the vendor's accumulated day
# volume, +75% frame bytes; already set to 1 on stream-ingest) stays on for the minute rollups. Either is switched off by
# setting its variable to "0" on stream-ingest (a `--set` restarts it: after hours only).
def _flag(name: str, default: str) -> bool:
    return os.environ.get(name, default).strip().lower() in ("1", "true", "yes", "on")


def _with_av() -> bool:
    return _flag("MINUTE_FRAMES_WITH_AV", "1")


def _with_daily() -> bool:
    return _flag("MINUTE_FRAMES_WITH_DAILY", "1")


def _snapshot_on() -> bool:
    """MINUTE_FRAMES_SNAPSHOT (default ON): the day snapshot a device reads in part (see the header).
    (Read by its literal name, as MINUTE_FRAMES_SNAP_EVERY below: docs/feature_flags.json `knobs` holds both to
    the code by an AST scan, which sees only a literal.)"""
    return os.environ.get("MINUTE_FRAMES_SNAPSHOT", "1").strip().lower() in ("1", "true", "yes", "on")


def _snap_child_on() -> bool:
    """MINUTE_FRAMES_SNAP_CHILD (default ON): the day snapshot is made in a child process (`SnapChild`; see the header)."""
    return os.environ.get("MINUTE_FRAMES_SNAP_CHILD", "1").strip().lower() in ("1", "true", "yes", "on")


def _snap_every_env() -> int:
    """MINUTE_FRAMES_SNAP_EVERY: a snapshot every this many frames (unset or unreadable: SNAP_EVERY)."""
    try:
        return int(float(os.environ.get("MINUTE_FRAMES_SNAP_EVERY", "") or SNAP_EVERY))
    except ValueError:
        return SNAP_EVERY


#: a snapshot is written every this many frames (MINUTE_FRAMES_SNAP_EVERY). ONE: a device then reads at most the one
#: or two minute files published since (a minute file is ~145 KB on the wire, each one a part of every page open),
#: for one 8 MB upload a minute off the encode thread. A slower cadence costs every mid-session open those files.
SNAP_EVERY = 1
#: the newest snapshots left in the bucket: at least this many, and at least this many minutes' worth (a device that
#: read a head a while ago, or is still reading its shards on a slow line, still finds its own)
SNAP_KEEP = 3
SNAP_KEEP_MIN = 15
#: one log line every this many snapshots written (and the first): what the worker spent on the newest, and the
#: counts since the process began (`[minute-frames] snapshot ...`)
SNAP_LOG_EVERY = 30


def _repair_on() -> bool:
    """MINUTE_FRAMES_REPAIR (default ON): the publisher repairs its own holes (see the header)."""
    return _flag("MINUTE_FRAMES_REPAIR", "1")


#: a hole is repaired only once its newest minute is this old (s): the vendor's late prints and corrections settle
REPAIR_SETTLE_S = _env_float("MINUTE_FRAMES_REPAIR_SETTLE_S", 90.0)
#: a repair that failed is tried again after this (s), at most REPAIR_MAX_PER_DAY times a day
REPAIR_RETRY_S = _env_float("MINUTE_FRAMES_REPAIR_RETRY_S", 300.0)
REPAIR_MAX_PER_DAY = int(_env_float("MINUTE_FRAMES_REPAIR_MAX_PER_DAY", 6))
#: a repair child that has not answered in this long (s) is stopped: the repair failed
REPAIR_MAX_S = _env_float("MINUTE_FRAMES_REPAIR_MAX_S", 1800.0)
# ⛔ THE REPAIR IS PACED, NEVER BURST (review of #4396). `massive._take_token` never waits: an empty bucket refuses
# at once. Unpaced, 8 workers spent the child's 1800-token bucket in ~20 s (~90 requests/s on the key the members'
# fills use) and every later symbol got three instant refusals, so the repair failed (2697/3000 unproven in 0.8 s,
# simulated with the real bucket). Now every vendor read waits its turn on one pacer (`_Pacer`: evenly spaced at the
# rate, no burst), a LOCAL refusal waits a token (never an attempt), a vendor 429 or a transient failure backs off
# 1/4/10 s as `massive.get_grouped_daily_frame` does, and the first symbol that stays unproven stops the repair.
# THE RATE. Every other Massive caller is a process with its own 300/min bucket (MASSIVE_RATE_LIMIT_PER_MIN, 5/s);
# the plan lists unlimited calls (docs/runbooks/capacity-500.md), so the only way the repair can reach a member is the
# vendor throttling the shared key. During the regular session the repair holds to REPAIR_PER_MIN_RTH, 600/min
# (10/s, two processes' worth, never a burst); outside it REPAIR_PER_MIN, 1800/min (30/s).
REPAIR_PER_MIN_RTH = _env_float("MINUTE_FRAMES_REPAIR_PER_MIN_RTH", 600.0)
REPAIR_PER_MIN = _env_float("MINUTE_FRAMES_REPAIR_PER_MIN", 1800.0)
REPAIR_WORKERS = int(_env_float("MINUTE_FRAMES_REPAIR_WORKERS", 4))
#: a vendor 429 or a transient failure: waits before the 2nd and 3rd try (s); then the symbol is unproven
REPAIR_BACKOFF_S = (1.0, 4.0, 10.0)
REPAIR_TRIES = 3
#: a local bucket that never refills is a broken process: this many waits for one read, then it is unproven
REPAIR_LOCAL_SHED_MAX = 600
#: THE PATCHES (see the header): the first batches' sizes, then REPAIR_BATCH_MAX each. Small first, so the names members
#: look at (first in the order) are published within a minute of the repair's start.
REPAIR_BATCHES = (100, 200, 400, 800)
REPAIR_BATCH_MAX = 1000
#: the interest symbols put first, at most
REPAIR_FIRST_MAX = 2000
#: the repairs whose patches head.json lists (a day has at most REPAIR_MAX_PER_DAY per process)
PATCH_JOBS_KEPT = 8
#: (review of #5720) a hole of more never-published minutes than this is NOT patched: the whole repair alone covers it.
#: A patch carries a row per symbol per minute, so its size (and the JSON the ENCODE thread builds, and what every gapped
#: device downloads and parses) grows with the hole; a restart's hole is one or two minutes (12-21: one). At 3 minutes a
#: patch is at most REPAIR_BATCH_MAX x 3 rows (~150 KB of JSON, ~50 KB gzipped).
PATCH_MINUTES_MAX = 3


def repair_rate(now_ms: int) -> float:
    """The repair's pace (requests a minute) at `now_ms`: REPAIR_PER_MIN_RTH inside the regular session, else
    REPAIR_PER_MIN."""
    day, seq = mf.seq_of_minute(int(now_ms) // 60000)
    if seq >= 0 and _is_trading_day(day) and regular_open_seq(day) <= seq < regular_close_seq(day):
        return REPAIR_PER_MIN_RTH
    return REPAIR_PER_MIN


def _is_trading_day(day: int) -> bool:
    """Is `day` an NYSE session (a weekday, not a holiday)? Holes on other days hold no trade worth a repair."""
    from datetime import date
    try:
        from api.services.nyse_calendar import NYSE_HOLIDAYS_YYYYMMDD
    except Exception:  # noqa: BLE001 - unreadable calendar: treat it as a session (repair, never skip on a guess)
        NYSE_HOLIDAYS_YYYYMMDD = frozenset()
    return date(day // 10000, day // 100 % 100, day % 100).weekday() < 5 and int(day) not in NYSE_HOLIDAYS_YYYYMMDD


def regular_open_seq(day: int) -> int:
    """The seq of `day`'s regular open minute (09:30 ET; a half day opens at 09:30 too): the DAILY section's start."""
    return 9 * 60 + 30 - mf.SESSION_START_MIN


def regular_close_seq(day: int) -> int:
    """The seq of `day`'s regular close minute (16:00 ET, 13:00 on an NYSE early close)."""
    try:
        from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD
        close = 13 * 60 if int(day) in NYSE_EARLY_CLOSES_YYYYMMDD else 16 * 60
    except Exception:  # noqa: BLE001 - unreadable calendar: a full day
        close = 16 * 60
    return close - mf.SESSION_START_MIN


def _prefix() -> str:
    p = os.environ.get("MINUTE_FRAMES_PREFIX", "live1m/").strip()
    return p if p.endswith("/") else p + "/"


def _iso(day: int) -> str:
    return f"{day // 10000:04d}-{day // 100 % 100:02d}-{day % 100:02d}"


def frame_key(day: int, seq: int, prefix: Optional[str] = None) -> str:
    return f"{prefix or _prefix()}{_iso(day)}/{mf.hhmm_of_seq(seq)}.bin"


def early_key(day: int, seq: int, prefix: Optional[str] = None) -> str:
    """The EARLY file of a minute (see the header): what arrived for it by `early_ms`, before its frame."""
    return f"{prefix or _prefix()}{_iso(day)}/{mf.hhmm_of_seq(seq)}.early.bin"


def patch_key(day: int, job_id: int, k: int, prefix: Optional[str] = None) -> str:
    """A repair's k-th PATCH (see the header): written once, never rewritten (the job id is its start, in ms)."""
    return f"{prefix or _prefix()}{_iso(day)}/patch-{int(job_id)}-{int(k)}.json"


def today_key(day: int, prefix: Optional[str] = None) -> str:
    return f"{prefix or _prefix()}{_iso(day)}/today.bin"


def snap_key(day: int, name: str, prefix: Optional[str] = None) -> str:
    """A day snapshot's object (minute_snapshot.snap_name: its newest seq and the ms it was written)."""
    return f"{prefix or _prefix()}{_iso(day)}/{name}"


def head_key(day: int, prefix: Optional[str] = None) -> str:
    return f"{prefix or _prefix()}{_iso(day)}/head.json"


#: `am_first_lag_ms` buckets (ms after the minute's end; the last bucket is everything later)
FIRST_LAG_EDGES_MS = (250, 500, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 10000, 60000)
#: THE BURST (see the header). `burst_gap_max_ms` buckets: the longest pause between two new bars of one minute
BURST_GAP_EDGES_MS = (50, 100, 200, 300, 500, 1000, 2000, 5000)
#: `early_at_ms` buckets: when a minute's early file was built, after the minute's end
EARLY_AT_EDGES_MS = (1500, 1750, 2000, 2250, 2500, 3000)
#: the frame is held (rule b) while fewer than this share of a BUSY minute's rows have come (`_short_of_busy`)
HOLD_SHARE = 0.05
#: ...and the early file leaves at the burst's end only while the minute holds at most this share of the minute before
#: (see the header: "LIKE", not "at least")
EARLY_SHARE_MAX = 1.25
#: how often the loop looks while a minute's early file or its frame waits on the burst (s): its end is not on the clock
BURST_LOOK_S = 0.05
#: A BURST THAT NEVER CAME (see the header): what turns MINUTE_FRAMES_BURST_MISSING off; anything else, and unset, is on
_OFF_WORDS = ("0", "false", "no", "off")
#: one `[minute-frames] stats` log line every this many frames (minutes)
STATS_LOG_FRAMES = 10


def _num(raw, default: float) -> float:
    """An environment value as a number; unset, empty or unparseable: the default."""
    try:
        return float(raw) if raw not in (None, "") else float(default)
    except (TypeError, ValueError):
        return float(default)


def _burst_env() -> dict:
    """THE BURST's variables, each read BY NAME (docs/feature_flags.json `knobs` is held to these very reads by
    tests/test_flag_ledger_knobs.py: a read through a helper's argument is invisible to it)."""
    return {"early_min_s": _num(os.environ.get("MINUTE_FRAMES_EARLY_MIN_S"), 1.5),
            "quiet_s": _num(os.environ.get("MINUTE_FRAMES_BURST_QUIET_S"), 0.3),
            "early_share": _num(os.environ.get("MINUTE_FRAMES_EARLY_SHARE"), 0.9),
            "grace_max_s": _num(os.environ.get("MINUTE_FRAMES_GRACE_MAX_S"), 15.0),
            "grace_max_close_s": _num(os.environ.get("MINUTE_FRAMES_GRACE_MAX_CLOSE_S"), 30.0),
            "busy_rows": _num(os.environ.get("MINUTE_FRAMES_BUSY_ROWS"), 1000),
            "burst_missing": (os.environ.get("MINUTE_FRAMES_BURST_MISSING") or "").strip().lower() not in _OFF_WORDS,
            "repair_max_burst": _num(os.environ.get("MINUTE_FRAMES_REPAIR_MAX_BURST_PER_DAY"), 24)}


def _nonzero(edges, counts) -> str:
    """A histogram for a log line: only the buckets that hold something, `<=edge:n` (the last one `>edge:n`)."""
    names = [f"<={e}" for e in edges] + [f">{edges[-1]}"]
    return " ".join(f"{k}:{n}" for k, n in zip(names, counts) if n) or "-"


def _edge_index(edges, x) -> int:
    i = 0
    while i < len(edges) and x > edges[i]:
        i += 1
    return i


class Publisher:
    """All state for one process. Pure apart from the injected `put`/`get` (R2) and `live`
    (is a vendor socket live) callables, so the tests drive it with a fake clock."""

    def __init__(self, *, put: Callable[[str, bytes, str], bool],
                 get: Optional[Callable[[str], Optional[bytes]]] = None,
                 live: Optional[Callable[[], bool]] = None,
                 grace_s: Optional[float] = None, roll_every: Optional[int] = None,
                 late_keep_min: Optional[int] = None, with_av: Optional[bool] = None,
                 prefix: Optional[str] = None, epoch: Optional[int] = None,
                 now_ms: Optional[Callable[[], int]] = None,
                 worked_off_ms: Optional[Callable[[], int]] = None,
                 arrived_ms: Optional[Callable[[], int]] = None,
                 daily: Optional[Callable[[int], Optional[dict]]] = None,
                 repair: Optional[Callable[[dict, Callable[[dict], None]], None]] = None,
                 early_s: Optional[float] = None,
                 interest: Optional[Callable[[], object]] = None,
                 early_min_s: Optional[float] = None, quiet_s: Optional[float] = None,
                 early_share: Optional[float] = None, grace_max_s: Optional[float] = None,
                 busy_rows: Optional[int] = None, grace_max_close_s: Optional[float] = None,
                 burst_missing: Optional[bool] = None, repair_max_burst: Optional[int] = None,
                 snapshot: Optional[bool] = None, snap_every: Optional[int] = None,
                 snap_spawn: Optional[Callable[[Callable[[], None]], None]] = None,
                 delete: Optional[Callable[[str], bool]] = None,
                 snap_child: Optional["SnapChild"] = None):
        self.put = put
        self.get = get
        self.live = live or (lambda: True)
        self.grace_ms = int(1000 * (_env_float("MINUTE_FRAMES_GRACE_S", 5.0) if grace_s is None else grace_s))
        # THE EARLY FILE (see the header): off at 0 and at or past the grace (the frame is then as early)
        early_ms = int(1000 * (_env_float("MINUTE_FRAMES_EARLY_S", 2.5) if early_s is None else early_s))
        self.early_ms = early_ms if 0 < early_ms < self.grace_ms else 0
        self.early_minute: Optional[int] = None    # newest minute an early file was built for
        self._early: list = []                     # early files built, not yet encoded
        # THE BURST (see the header). The early file's floor: off at 0 and at or past its deadline (`early_ms`)
        env = _burst_env()
        emin = int(1000 * (env["early_min_s"] if early_min_s is None else early_min_s))
        self.early_min_ms = emin if 0 < emin < self.early_ms else 0
        self.quiet_ms = max(0, int(1000 * (env["quiet_s"] if quiet_s is None else quiet_s)))
        self.early_share = env["early_share"] if early_share is None else float(early_share)
        # ...and the frame's bound: off at 0 and at or below the grace (the frame is then built at the grace, as before)
        gmax = int(1000 * (env["grace_max_s"] if grace_max_s is None else grace_max_s))
        self.grace_max_ms = gmax if gmax > self.grace_ms else 0
        # ...the regular session's last minute has its own, never below the other (and off with it)
        gclose = int(1000 * (env["grace_max_close_s"] if grace_max_close_s is None else grace_max_close_s))
        self.grace_max_close_ms = max(gclose, self.grace_max_ms) if self.grace_max_ms else 0
        self.busy_rows = max(1, int(env["busy_rows"] if busy_rows is None else busy_rows))
        # A BURST THAT NEVER CAME (see the header): on unless it says off
        self.burst_missing_on = bool(env["burst_missing"] if burst_missing is None else burst_missing)
        self.busy_ref: Optional[int] = None        # the row count of the day's newest busy frame, carried forward
        self.stalled = False                       # a burst never came, and no frame was built since
        self.burst_holes: set = set()              # today's seqs it left unpublished...
        self._burst_tried: set = set()             # ...and those a repair has been started for
        self.repair_max_burst = max(0, int(env["repair_max_burst"] if repair_max_burst is None else repair_max_burst))
        self.repair_attempts_burst = 0
        self.burst: dict = {}                      # pending minute -> [first new bar ms, newest new bar ms, longest pause ms]
        self.held_minute: Optional[int] = None     # the minute whose frame is held now (None: none)
        self._held_counted: Optional[int] = None   # ...and the newest one counted in `frames_held`
        self._early_rows: dict = {}                # minute -> rows its early file carried (until its frame is built)
        self.roll_every = max(1, int(_env_float("MINUTE_FRAMES_ROLL_EVERY", 5) if roll_every is None else roll_every))
        self.late_keep = int(_env_float("MINUTE_FRAMES_LATE_KEEP_MIN", 10) if late_keep_min is None else late_keep_min)
        self.with_av = _with_av() if with_av is None else bool(with_av)
        self.prefix = prefix or _prefix()
        self._now = now_ms or (lambda: int(time.time() * 1000))
        # ⛔ A minute is judged by the moment up to which every bar that arrived has been worked off, and a burst by when its
        # bars ARRIVED: under load they wait in the reader's memory first (`_worked_off_to_ms`)
        self._worked_off = worked_off_ms or self._now
        self._arrived = arrived_ms or self._now
        self.epoch = int(epoch if epoch is not None else self._now() // 1000) & 0xFFFFFFFF
        self.started_ms = self._now()
        # day -> {sym: (o, h, l, c, v)} of the newest server daily rows (None: off / none yet)
        self.daily = daily
        self.daily_sent: dict = {}                 # what this epoch's frames carried, per symbol
        # minute -> {sym: row}: bars for minutes whose frame is not out yet
        self.pending: dict = {}
        # minute -> {sym: row}: what each recent published minute carried (late/replace test)
        self.published: dict = {}
        self.late: dict = {}
        self.replace: dict = {}
        self.day: Optional[int] = None
        self.last_minute: Optional[int] = None     # newest minute whose frame was BUILT
        self.last_seq: int = mf.NO_SEQ             # its seq (the next frame's prev_seq)
        self.floor_seq: int = -1                   # seqs already published today by an earlier epoch
        self.today: Optional[mf.TodayWriter] = None
        self.today_seq: int = mf.NO_SEQ            # newest seq inside the last uploaded today.bin
        self.last_not_live_ms = 0
        self.last_connect_ms = self.started_ms
        self.uploads: list = []                    # [(key, bytes, content_type)] not yet written
        self._enc: list = []                       # frames built, not yet encoded
        self.stats = {"events": 0, "frames": 0, "empty_frames": 0, "incomplete_frames": 0,
                      "late": 0, "replaced": 0, "repeats": 0, "too_late": 0, "outside_session": 0,
                      "future": 0, "unmapped": 0, "upload_ok": 0, "upload_errors": 0,
                      "uploads_dropped": 0, "today_rolls": 0, "resumed_frames": 0,
                      "last_frame_bytes": 0, "last_encode_ms": 0.0, "last_frame_at_ms": None,
                      "early_files": 0, "early_rows": 0, "early_dropped": 0,
                      "early_quiet": 0, "early_missed_rows": 0, "early_missed_minutes": 0,
                      "frames_held": 0, "held_ms_max": 0, "burst_missing": 0, "burst_missing_rows_dropped": 0}
        # FIRST AM bar of each (symbol, minute), by its arrival after the minute's end (see the header)
        self.first_lag = [0] * (len(FIRST_LAG_EDGES_MS) + 1)
        # THE BURST, measured (see the header): per minute published with rows, when its last new bar came, and its longest pause
        self.burst_end_lag = [0] * (len(FIRST_LAG_EDGES_MS) + 1)
        self.burst_gap_max = [0] * (len(BURST_GAP_EDGES_MS) + 1)
        self.early_at = [0] * (len(EARLY_AT_EDGES_MS) + 1)
        # THE HOLE REPAIR (see the header). `repair(job, done)` starts one off the loop and calls done(result) once.
        self.repair = repair
        self.unproven: set = set()                 # today's seqs not proven: never published, or INCOMPLETE
        self.repairing: frozenset = frozenset()    # minutes a repair owns: the stream's late news for them is dropped
        self.repair_job: Optional[dict] = None     # the repair in flight
        self.repair_result: Optional[dict] = None  # its answer, applied with the next frame (encode thread)
        self.repair_attempts = 0
        self.repair_last_ms = -10 ** 15
        self.repaired_at_ms: Optional[int] = None  # the newest repair today (head.json: devices re-sync on it)
        self.force_roll = False
        # THE PATCHES (see the header): the batches a repair proved, handed in from any thread, written by the encode
        # thread; `patches` is head.json's list of today's repairs that publish them ({id, n, minutes})
        self.interest = interest if interest is not None else (lambda: _interest_fn() if _interest_fn else ())
        self._patch_inbox: collections.deque = collections.deque()
        self.patches: list = []
        self._last_head: Optional[dict] = None
        # THE DAY SNAPSHOT (see the header; minute_snapshot.py). Off unless asked for (production: `publisher()`, by
        # MINUTE_FRAMES_SNAPSHOT). `snap_spawn(fn)` runs the rebuild and the compression off this thread (default:
        # inline, as the tests drive it); `delete(key)` removes a snapshot older than the newest SNAP_KEEP.
        self.snapshot = bool(snapshot)
        self.snap_every = max(1, int(_snap_every_env() if snap_every is None else snap_every))
        self._snap_spawn = snap_spawn or (lambda fn: fn())
        self.delete = delete
        self.deletes: list = []                    # keys to delete once every queued upload is written
        self._snap_lock = threading.Lock()
        # the process the snapshots are made in (see the header; None: here, by the worker), and whether this day has given
        # up on it. `_today_lock`: the worker copies today's stream (`_snap_again`) while the encode thread adds to it.
        self.snap_child = snap_child
        self._snap_here = False
        self._today_lock = threading.Lock()
        self._snap = None                          # msnap.SnapWriter, or its stand-in for the child's (_ChildWriter)
        self._snap_gen = 0                         # a new day, a repair: work begun for an older one is dropped
        self._snap_ready = False                   # the writer holds every frame of the day (False: being rebuilt)
        self._snap_q: collections.deque = collections.deque()   # the worker's jobs, in order: a rebuild, then frames
        self._snap_working = False                 # the worker runs
        self._snap_force = False                   # written with the next frame (a rebuild just ended)
        self._snap_done: Optional[tuple] = None    # (gen, key, name, meta): WRITTEN to R2, named by the next encode
        # the snapshots left in the bucket: SNAP_KEEP of them, and never less than SNAP_KEEP_MIN minutes' worth
        self.snap_keep = max(SNAP_KEEP, -(-SNAP_KEEP_MIN // self.snap_every))
        self.snap_meta: Optional[dict] = None      # head.json's `snap`: the newest one in the upload queue
        self._snap_keys: list = []                 # this epoch's snapshot keys, oldest first

    # ── ingest (the reader's loop; must stay O(1)) ────────────────────────────────

    def on_am(self, sym: str, bar: dict) -> None:
        s = _vendor_app_symbol(sym)
        if s is None:
            self.stats["unmapped"] += 1
            return
        try:
            minute = int(bar["t"]) // 60000
            row = (float(bar["o"]), float(bar["h"]), float(bar["l"]), float(bar["c"]), float(bar["v"] or 0))
            if self.with_av:
                av = bar.get("av")
                row = row + ((float(av) if av is not None else None),)
        except Exception:
            return
        self.stats["events"] += 1
        pub = self.published.get(minute)
        if pub is not None:
            old = pub.get(s)
            if old is None:
                self._note_first(minute)
                self.late.setdefault(minute, {})[s] = row
                self.stats["late"] += 1
            elif old != row:
                self.replace.setdefault(minute, {})[s] = row
                self.stats["replaced"] += 1
            else:
                self.stats["repeats"] += 1
                return
            pub[s] = row
            return
        if self.last_minute is not None and minute <= self.last_minute:
            self.stats["too_late"] += 1
            return
        if minute > self._now() // 60000 + 2:
            self.stats["future"] += 1
            return
        rows = self.pending.setdefault(minute, {})
        if s not in rows:
            now = self._note_first(minute)
            b = self.burst.get(minute)                     # THE BURST (see the header): a NEW bar of a pending minute
            if b is None:
                self.burst[minute] = [now, now, 0]
            else:
                if now - b[1] > b[2]:
                    b[2] = now - b[1]
                b[1] = now
        rows[s] = row                                      # a repeated minute replaces itself

    def _note_first(self, minute: int) -> int:
        """Count a (symbol, minute)'s first AM bar by how late it arrived (O(1): ~10 edges). Returns the clock it read."""
        now = self._arrived()
        self.first_lag[_edge_index(FIRST_LAG_EDGES_MS, now - (minute + 1) * 60000)] += 1
        return now

    def note_connected(self, now_ms: Optional[int] = None) -> None:
        """bar_stream: a socket connected while none was live (a GAP). AM bars emitted before
        this moment were never received."""
        self.last_connect_ms = int(now_ms if now_ms is not None else self._now())

    # ── a new day, or a restart mid-day ──────────────────────────────────────────

    def load_day(self, day: int) -> dict:
        """WORKER THREAD (an R2 read and a re-compress of the morning). Continue `day`'s
        today.bin if an earlier epoch wrote one: its frames go into the new writer as they were,
        so a member opening the app after a deploy still gets the whole morning, and no seq that
        is already out is published twice."""
        import struct
        writer = mf.TodayWriter(day=day, epoch=self.epoch)
        prepared = {"day": day, "today": writer, "floor": -1, "resumed": 0}
        if self.get is None:
            return prepared
        try:
            blob = self.get(today_key(day, self.prefix))
        except Exception as e:  # noqa: BLE001
            _log.warning("[minute-frames] could not read today.bin to resume: %s", e)
            blob = None
        if not blob:
            return prepared
        try:
            buf = mf.maybe_gunzip(blob)
            old = mf.today_outline(buf)            # (proven whole; not a row is unpacked: this process has prices to read)
        except (mf.FrameError, OSError, EOFError) as e:
            _log.warning("[minute-frames] today.bin unreadable (%s); starting the day fresh", e)
            return prepared
        if old["day"] != day or not old["n"]:
            return prepared
        present, incomplete = set(), set()
        frames_raw = []                            # (the day snapshot is rebuilt from them: start_day)
        for seq, frame in _today_entries(buf):
            writer.add(frame, seq)
            frames_raw.append(frame)
            present.add(seq)
            if frame[5] & mf.FLAG_INCOMPLETE:
                incomplete.add(seq)
        floor, resumed = old["seq"], old["n"]
        # Frames published after the last roll are in R2 as minute files but not in today.bin:
        # head.json names the newest, so carry those in too (at most roll_every - 1 of them).
        try:
            head = json.loads(self.get(head_key(day, self.prefix)) or b"null") or {}
        except (ValueError, TypeError, Exception):  # noqa: BLE001 - no head: today.bin is all there is
            head = {}
        if not (isinstance(head, dict) and head.get("day") == day):
            head = {}
        # A repair already in this today.bin stays declared across a restart: a device that kept frames from before it
        # (app dayKeep.js) tells by this that they are not the day's any more, and one still holding the hole re-syncs.
        rep = head.get("repaired_at_ms")
        if isinstance(rep, (int, float)) and not isinstance(rep, bool):
            prepared["repaired_at_ms"] = rep
        # ...and so do its PATCHES (see the header): each proves its symbols' never-published minutes whoever wrote it
        prepared["patches"] = _valid_patches(head.get("patches"))
        newest = head.get("seq")
        if isinstance(newest, int) and newest > floor:
            for seq in range(floor + 1, min(newest, floor + 4 * self.roll_every) + 1):
                try:
                    gz = self.get(frame_key(day, seq, self.prefix))
                    frame = mf.maybe_gunzip(gz) if gz else None
                    if frame is not None:
                        mf.decode_frame(frame)             # whole, or not carried
                except (mf.FrameError, OSError, EOFError):
                    frame = None
                if frame is not None:
                    writer.add(frame, seq)
                    frames_raw.append(frame)
                    floor, resumed = seq, resumed + 1
                    present.add(seq)
                    if frame[5] & mf.FLAG_INCOMPLETE:
                        incomplete.add(seq)
        # every seq through the floor that is not PROVEN: never published (a restart, a late first frame) or INCOMPLETE
        unproven = {s for s in range(floor + 1) if s not in present} | incomplete
        prepared.update(floor=floor, resumed=resumed, unproven=unproven)
        if self.snapshot:
            prepared["frames_raw"] = frames_raw
        _log.info("[minute-frames] resuming %s: %d frame(s) through seq %d, %d unproven", _iso(day), resumed, floor,
                  len(unproven))
        return prepared

    def start_day(self, prepared: dict) -> None:
        """LOOP THREAD: swap the prepared day in (cheap)."""
        self.day = prepared["day"]
        self.today = prepared["today"]
        self.floor_seq = prepared["floor"]
        self.last_seq = prepared["floor"] if prepared["floor"] >= 0 else mf.NO_SEQ
        self.today_seq = self.last_seq
        self.stats["resumed_frames"] += prepared["resumed"]
        self.unproven = set(prepared.get("unproven") or ())
        self.repairing = frozenset()
        self.repair_job = self.repair_result = None
        self.repair_attempts = 0
        self.repair_attempts_burst = 0
        self.busy_ref, self.stalled = None, False
        self.burst_holes, self._burst_tried = set(), set()
        self.repaired_at_ms = prepared.get("repaired_at_ms")
        self.force_roll = False
        self.patches = list(prepared.get("patches") or ())
        self._patch_inbox.clear()
        self._last_head = None
        self.published.clear()
        self.late.clear()
        self.replace.clear()
        self.daily_sent = {}
        self._snap_here = False
        if self.snap_child is not None:
            self.snap_child.losses = 0
        self._snap_reset(prepared.get("frames_raw") or [])

    def _first_minute(self, now: int) -> Optional[int]:
        if self.last_minute is not None:
            return self.last_minute + 1
        if not self.pending:
            return None
        # Start at the minute that closed as this process came up, never earlier: a stray old AM
        # bar must not open a run of empty frames for minutes nobody here was listening to.
        return max(min(self.pending), self.started_ms // 60000 - 1)

    def day_needed(self, now_ms: Optional[int] = None) -> Optional[int]:
        """The ET day the next due frame belongs to, when it is not the day held (so the loop
        can `load_day` it on a worker thread before `tick` reaches it)."""
        now = int(now_ms if now_ms is not None else self._worked_off())
        m = self._first_minute(now)
        if m is None:
            return None
        due_through = (now - self.grace_ms) // 60000 - 1
        for mm in range(m, min(due_through, m + 1440) + 1):
            day, seq = mf.seq_of_minute(mm)
            if seq >= 0:
                return day if day != self.day else None
        return None

    # ── the clock ────────────────────────────────────────────────────────────────

    def next_wait_s(self, now_ms: Optional[int] = None) -> float:
        """How long the loop sleeps before its next tick: until the next frame is due (a minute's end + the grace),
        never more than a second (the beat also retries uploads and loads a new day), never less than 20 ms."""
        now = int(now_ms if now_ms is not None else self._worked_off())
        due = ((now - self.grace_ms) // 60000 + 1) * 60000 + self.grace_ms
        if self.early_ms:                                  # ...or the next EARLY file, when that comes first
            due = min(due, ((now - self.early_ms) // 60000 + 1) * 60000 + self.early_ms)
        if self.early_min_ms:                              # ...or its floor (see THE BURST)
            due = min(due, ((now - self.early_min_ms) // 60000 + 1) * 60000 + self.early_min_ms)
        wait = min(1.0, max(0.02, (due - now) / 1000 + 0.005))
        # ...and while a minute's early file or its frame waits on the burst, soon again: its end is not on the clock
        return min(wait, BURST_LOOK_S) if self._watching(now) else wait

    def _watching(self, now: int) -> bool:
        """Is a frame held, or a minute between its early file's floor and its deadline with that file not built?"""
        if self.held_minute is not None:
            return True
        if not self.early_min_ms:
            return False
        c = (now - self.early_min_ms) // 60000 - 1
        if c <= (now - self.early_ms) // 60000 - 1:        # past its deadline: the clock's (`due`)
            return False
        if self.early_minute is not None and c <= self.early_minute:
            return False
        # (only a minute this process publishes: the day is open, the minute is in the session, its frame is not built)
        return (self.day is not None and (self.last_minute is None or c > self.last_minute)
                and mf.seq_of_minute(c)[1] >= 0)

    def tick(self, now_ms: Optional[int] = None) -> list:
        """Build every frame that is due. Returns the frames built, as dicts for the tests and
        the status page; the bytes to upload are queued on `self.uploads`."""
        now = int(now_ms if now_ms is not None else self._worked_off())
        if not self.live():
            self.last_not_live_ms = now
        due_through = (now - self.grace_ms) // 60000 - 1     # newest minute whose end + grace passed
        start = self._first_minute(now)
        if start is None:
            return []
        for old in [k for k in self.pending if k < start]:      # a stray old bar never waits forever
            self.stats["too_late"] += len(self.pending.pop(old))
        built = []
        m = start
        self.held_minute = None
        while m <= due_through and len(built) < 60:
            if self._held(m, now):                         # THE FRAME WAITS FOR A BURST THAT IS STILL COMING (header)
                self.held_minute = m
                break
            missing = self._missing(m)                     # A BURST THAT NEVER CAME (header): never "no trades"
            if missing is not None:
                self._skip(m, missing)
            else:
                frame = self._build(m, now)
                if frame is not None:
                    built.append(frame)
            m += 1
        if built or m > start:
            self.last_minute = m - 1
        self._build_early(now)
        return built

    def _held(self, minute: int, now: int) -> bool:
        """THE FRAME WAITS FOR A BURST THAT IS STILL COMING (see the header): true while `minute`'s frame, due by the
        grace, is not built yet. Never past its bound after the minute's end (`_bound_ms`). (A minute outside the session is
        never short of anything, `_short_of_busy`: nothing is published for it.)"""
        end = (minute + 1) * 60000
        day, seq = mf.seq_of_minute(minute)
        if not self.grace_max_ms or now >= end + self._bound_ms(day, seq):
            return False
        b = self.burst.get(minute)
        if b is not None and now - b[1] < self.quiet_ms:
            hold = True                                    # (a) its bars are still arriving
        else:                                              # (b) its burst has not come (not again inside one stall)
            hold = not self.stalled and self._short_of_busy(minute) is not None
        if hold and self._held_counted != minute:
            self._held_counted = minute
            self.stats["frames_held"] += 1
        return hold

    def _bound_ms(self, day: int, seq: int) -> int:
        """How long after its end a frame may be held: the regular session's last minute has its own (see the header)."""
        return self.grace_max_close_ms if seq == regular_close_seq(day) - 1 else self.grace_max_ms

    def _short_of_busy(self, minute: int) -> Optional[tuple]:
        """Rule (b), the ONE place it is written (see the header): (the busy row count `minute` is short of, is it a
        regular-session minute of a session day) when fewer than HOLD_SHARE of that count have come for it, else
        None. Never a seq an earlier epoch already published (`floor_seq`: this one publishes nothing for it, and
        must not un-prove it)."""
        day, seq = mf.seq_of_minute(minute)
        if seq <= self.floor_seq:
            return None
        regular = regular_open_seq(day) <= seq < regular_close_seq(day) and _is_trading_day(day)
        if regular:
            n = max(self.busy_rows, self.busy_ref or 0)    # an absolute floor, and the last busy count carried forward
        else:
            prev = self.published.get(minute - 1)          # pre- / post-market: only after a busy minute
            if prev is None or len(prev) < self.busy_rows:
                return None
            n = len(prev)
        return (n, regular) if len(self.pending.get(minute, ())) < HOLD_SHARE * n else None

    def _missing(self, minute: int) -> Optional[int]:
        """A BURST THAT NEVER CAME (see the header), asked when `minute`'s frame is due and not held (its bound passed,
        or a stall's later minute at its grace): the busy row count a REGULAR-SESSION minute is short of, with the
        rule on and the bound on; else None."""
        if not self.burst_missing_on or not self.grace_max_ms:
            return None
        short = self._short_of_busy(minute)
        return short[0] if short is not None and short[1] else None

    def _skip(self, minute: int, busy: int) -> None:
        """NO frame for `minute` (see the header): the next frame links past it; it is unproven from now."""
        rows = self.pending.pop(minute, {})
        self.burst.pop(minute, None)
        self._early_rows.pop(minute, None)
        seq = mf.seq_of_minute(minute)[1]
        self.unproven.add(seq)
        self.burst_holes.add(seq)
        self.stalled = True
        self.stats["burst_missing"] += 1
        self.stats["burst_missing_rows_dropped"] += len(rows)
        _log.warning("[minute-frames] no burst for %s (%d of ~%d rows): NOT published, unproven (the repair proves it)",
                     mf.hhmm_of_seq(seq), len(rows), busy)

    def _burst_in(self, minute: int, now: int) -> bool:
        """THE EARLY FILE LEAVES WHEN THE BURST IS IN (see the header): bars of `minute` came, none new for `quiet_ms`,
        and its row count is LIKE the minute before's (`early_share` .. EARLY_SHARE_MAX of what that one published).
        Never when that minute published nothing or is not held here (a restart, a hole), and never the regular
        session's first minute nor the first after its close: false, the deadline decides."""
        b = self.burst.get(minute)
        rows = self.pending.get(minute)
        if b is None or not rows or now - b[1] < self.quiet_ms:
            return False
        day, seq = mf.seq_of_minute(minute)
        if seq in (regular_open_seq(day), regular_close_seq(day)):
            return False
        prev = self.published.get(minute - 1)
        # (a minute before that published NOTHING admits no count at all: 1.25 x 0)
        return prev is not None and self.early_share * len(prev) <= len(rows) <= EARLY_SHARE_MAX * len(prev)

    def _build_early(self, now: int) -> None:
        """THE EARLY FILE (see the header) of the newest minute whose end + `early_ms` passed (the deadline), or whose
        burst is in from `early_min_ms` on (THE BURST), and whose frame is not built yet: a COPY of the rows that
        arrived for it (the reader's loop; ~8.5k dict entries at most), encoded off the loop with the frames. Once per
        minute; nothing when no bar arrived."""
        if not self.early_ms:
            return
        em = (now - self.early_ms) // 60000 - 1
        quiet = False
        if self.early_min_ms:
            c = (now - self.early_min_ms) // 60000 - 1     # the newest minute past the floor (c >= em)
            if c > em and self._burst_in(c, now):
                em, quiet = c, True
        if self.last_minute is not None and em <= self.last_minute:
            return                                         # its frame is built: the frame says it all
        if self.early_minute is not None and em <= self.early_minute:
            return
        self.early_minute = em
        day, seq = mf.seq_of_minute(em)
        rows = self.pending.get(em)
        if seq < 0 or not rows or day != self.day or seq <= self.floor_seq:
            return
        blocks = [(em, mf.KIND_ONTIME, dict(rows))]
        repairing = self.repairing                         # (as _build: a minute a repair owns carries no late news)
        blocks += [(lm, mf.KIND_LATE, dict(self.late[lm])) for lm in sorted(self.late) if lm not in repairing]
        blocks += [(rm, mf.KIND_REPLACE, dict(self.replace[rm])) for rm in sorted(self.replace) if rm not in repairing]
        self._early.append({"day": day, "seq": seq, "minute": em, "blocks": blocks})
        self._early_rows[em] = len(rows)
        self.early_at[_edge_index(EARLY_AT_EDGES_MS, now - (em + 1) * 60000)] += 1
        if quiet:
            self.stats["early_quiet"] += 1

    def _build(self, minute: int, now: int) -> Optional[dict]:
        day, seq = mf.seq_of_minute(minute)
        rows = self.pending.pop(minute, {})
        # THE BURST, measured (see the header): when this minute's last new bar came, its longest pause, what came after
        # its early file, how long the frame was held past the grace
        b = self.burst.pop(minute, None)
        for old in [k for k in self.burst if k < minute]:
            del self.burst[old]
        if b is not None and seq >= 0:
            self.burst_end_lag[_edge_index(FIRST_LAG_EDGES_MS, b[1] - (minute + 1) * 60000)] += 1
            self.burst_gap_max[_edge_index(BURST_GAP_EDGES_MS, b[2])] += 1
        en = self._early_rows.pop(minute, None)
        for old in [k for k in self._early_rows if k < minute]:
            del self._early_rows[old]
        if en is not None and len(rows) > en:
            self.stats["early_missed_rows"] += len(rows) - en
            self.stats["early_missed_minutes"] += 1
        if self._held_counted == minute:
            held_ms = now - (minute + 1) * 60000 - self.grace_ms
            self.stats["held_ms_max"] = max(self.stats["held_ms_max"], held_ms)
            if seq >= 0:
                _log.info("[minute-frames] %s held %.1f s past the grace for its burst (%d rows)", mf.hhmm_of_seq(seq),
                          held_ms / 1000, len(rows))
        if seq < 0:
            if rows:
                self.stats["outside_session"] += len(rows)
            return None
        if self.day != day:
            self.start_day(self.load_day(day))     # production pre-loads it off the loop (_run)
        if seq <= self.floor_seq:
            # An earlier epoch already published this seq today: anything this one got for it
            # can only be late news.
            if rows:
                self.late.setdefault(minute, {}).update(rows)
            self.published[minute] = dict(rows)
            return None
        blocks = [(minute, mf.KIND_ONTIME, rows)]
        # ⛔ the ONE guard for a minute a repair owns: its rows are that minute's truth, and a late bar or correction
        # riding a later frame would replay over them on every device, so late news for it is not carried
        repairing = self.repairing
        for lm in sorted(self.late):
            if lm not in repairing:
                blocks.append((lm, mf.KIND_LATE, self.late[lm]))
        for rm in sorted(self.replace):
            if rm not in repairing:
                blocks.append((rm, mf.KIND_REPLACE, self.replace[rm]))
        self.late, self.replace = {}, {}
        self.published[minute] = dict(rows)
        for old in [k for k in self.published if k < minute - self.late_keep]:
            del self.published[old]
        end_ms = (minute + 1) * 60000
        complete = max(self.last_not_live_ms, self.last_connect_ms) < end_ms
        # THE BURST (see the header): a frame is built again (a stall is over), and a busy one is the new reference
        self.stalled = False
        if len(rows) >= self.busy_rows:
            self.busy_ref = len(rows)
        frame = {"day": day, "seq": seq, "prev_seq": self.last_seq, "minute": minute,
                 "blocks": blocks, "complete": complete}
        # the seqs this frame skips (a restart's hole, the day's late first frame) and this one if it is incomplete
        lo = 0 if self.last_seq == mf.NO_SEQ else self.last_seq + 1
        if seq > lo:
            self.unproven.update(range(lo, seq))
        if not complete:
            self.unproven.add(seq)
        self.last_seq = seq
        self.stats["frames"] += 1
        if not rows:
            self.stats["empty_frames"] += 1
        if not complete:
            self.stats["incomplete_frames"] += 1
        self._enc.append(frame)
        return frame

    def _daily_rows(self, day: int, seq: int) -> Optional[dict]:
        """The DAILY section for this frame: from the regular open on, the server's daily rows that
        changed since this epoch last carried them (all of them the first time). None before the
        open, when off, or when there is nothing new. Runs in `encode_pending` (a worker thread):
        comparing ~15k rows is a few ms the reader's loop never pays."""
        if self.daily is None or seq < regular_open_seq(day):
            return None
        try:
            rows = self.daily(day)
        except Exception:  # noqa: BLE001 - a missing daily feed costs the section, never the frame
            rows = None
        if rows is DAILY_STALE:
            # C1 (review of PR 3.4): the feed stopped reporting. The rows devices hold may be frozen while the bar
            # moves, so the frame SAYS so (FLAG_DAILY_STALE: consumer.js stops trusting them), and this epoch forgets
            # what it sent: the first section after the feed recovers carries every row again (a full set).
            self.daily_sent = {}
            self.stats["daily_stale_frames"] = self.stats.get("daily_stale_frames", 0) + 1
            return DAILY_STALE
        if not rows:
            return None
        changed = {sym: tuple(r) for sym, r in rows.items() if self.daily_sent.get(sym) != tuple(r)}
        self.daily_sent.update(changed)
        if changed:
            self.stats["daily_rows"] = self.stats.get("daily_rows", 0) + len(changed)
        return changed or None

    # ── encode + upload (worker threads) ─────────────────────────────────────────

    def encode_pending(self) -> int:
        """Encode every built frame, add it to today, queue its uploads. Runs on a worker thread
        in production (the tests call it inline). Returns how many frames it encoded."""
        early, self._early = self._early, []
        for e in early:
            if self.last_minute is not None and e["minute"] <= self.last_minute:
                self.stats["early_dropped"] += 1           # its frame is already built: the frame goes, alone
                continue
            raw = mf.encode_frame(day=e["day"], seq=e["seq"], prev_seq=mf.NO_SEQ, epoch=self.epoch,
                                  minute=e["minute"], blocks=e["blocks"],
                                  with_av=self.with_av, complete=False)
            self.uploads.append((early_key(e["day"], e["seq"], self.prefix), mf.gzip_bytes(raw),
                                 "application/octet-stream"))
            self.stats["early_files"] += 1
            self.stats["early_rows"] += len(e["blocks"][0][2])
        # the PATCHES proven so far (see the header), before the frame whose head lists them, and before a final repair
        # result is applied (the child hands every batch in before its answer)
        patched = self._publish_patches()
        frames, self._enc = self._enc, []
        if frames and self.repair_result is not None:
            self._apply_repair()                    # before the frame, which then rolls today.bin (a new today_seq)
        # ...and a day snapshot that finished compressing (see the header): queued here, named by the next head
        snapped = self._snap_publish()
        if (patched or snapped) and not frames and self._last_head is not None and self._last_head.get("day") == self.day:
            # no frame this time: the newest head again, naming them (written after the patches: the queue is in order)
            head = {**self._last_head, "at_ms": self._now(), "patches": self.patches,
                    "patching": self.repair_job is not None, "snap": self.snap_meta}
            self.uploads.append((head_key(head["day"], self.prefix),
                                 json.dumps(head, separators=(",", ":")).encode(), "application/json"))
        for fr in frames:
            t0 = time.perf_counter()
            daily = self._daily_rows(fr["day"], fr["seq"])
            fr["daily_stale"] = daily is DAILY_STALE
            fr["daily"] = None if fr["daily_stale"] else daily
            raw = mf.encode_frame(day=fr["day"], seq=fr["seq"], prev_seq=fr["prev_seq"],
                                  epoch=self.epoch, minute=fr["minute"], blocks=fr["blocks"],
                                  with_av=self.with_av, complete=fr["complete"], daily=fr.get("daily"),
                                  daily_stale=fr["daily_stale"])
            gz = mf.gzip_bytes(raw)
            self.stats["last_encode_ms"] = round((time.perf_counter() - t0) * 1000, 1)
            self.stats["last_frame_bytes"] = len(gz)
            if self.today is None or self.today.day != fr["day"]:
                self.today = mf.TodayWriter(day=fr["day"], epoch=self.epoch)
            with self._today_lock:
                self.today.add(raw, fr["seq"])
            self.uploads.append((frame_key(fr["day"], fr["seq"], self.prefix), gz, "application/octet-stream"))
            self._snap_add(raw, fr)
            rolled = False
            if (fr["seq"] % self.roll_every == self.roll_every - 1 or fr["seq"] == mf.SESSION_MINUTES - 1
                    or self.force_roll):
                # a repair rolls with the next frame: the edge keeps today.bin under the head's today_seq, and this
                # seq was never rolled, so no member is served the copy from before the repair
                self.force_roll = False
                self.uploads.append((today_key(fr["day"], self.prefix), self.today.snapshot(),
                                     "application/octet-stream"))
                self.today_seq = fr["seq"]
                self.stats["today_rolls"] += 1
                rolled = True
            head = {"day": fr["day"], "seq": fr["seq"], "hhmm": mf.hhmm_of_seq(fr["seq"]),
                    "today_seq": None if self.today_seq == mf.NO_SEQ else self.today_seq,
                    "epoch": self.epoch, "at_ms": self._now(), "complete": fr["complete"],
                    "rolled": rolled, "grace_ms": self.grace_ms, "early_ms": self.early_ms,
                    # THE BURST (see the header): the earliest the early file can be out (0: its fixed time, `early_ms`)
                    "early_min_ms": self.early_min_ms,
                    # the repair, declared (see the header): what is still unproven today, and when it last repaired
                    "unproven": _ranges(self.unproven), "repaired_at_ms": self.repaired_at_ms,
                    # ...and the patches it has published so far (see the header)
                    "patches": self.patches, "patching": self.repair_job is not None,
                    # ...and the day snapshot a device reads in part (see the header; None: read today.bin)
                    "snap": self.snap_meta}
            self._last_head = head
            self.uploads.append((head_key(fr["day"], self.prefix),
                                 json.dumps(head, separators=(",", ":")).encode(), "application/json"))
            self.stats["last_frame_at_ms"] = self._now()
            if fr["seq"] % STATS_LOG_FRAMES == STATS_LOG_FRAMES - 1:
                _log.info("%s", self.stats_line(fr["seq"]))
        if frames:
            self._maybe_start_repair(frames[-1])
        return len(frames)

    def stats_line(self, seq: int) -> str:
        """THE BURST's numbers as one log line (see the header): read from `railway logs`, no probe."""
        st = self.stats
        return ("[minute-frames] stats through %s: frames=%d incomplete=%d held=%d held_ms_max=%d burst_missing=%d "
                "burst_missing_rows_dropped=%d late=%d replaced=%d early_files=%d early_quiet=%d early_missed_rows=%d "
                "early_missed_minutes=%d unproven=%d | burst_end_lag_ms %s | burst_gap_max_ms %s | early_at_ms %s"
                % (mf.hhmm_of_seq(seq), st["frames"], st["incomplete_frames"], st["frames_held"], st["held_ms_max"],
                   st["burst_missing"], st["burst_missing_rows_dropped"], st["late"], st["replaced"], st["early_files"],
                   st["early_quiet"], st["early_missed_rows"], st["early_missed_minutes"], len(self.unproven),
                   _nonzero(FIRST_LAG_EDGES_MS, self.burst_end_lag), _nonzero(BURST_GAP_EDGES_MS, self.burst_gap_max),
                   _nonzero(EARLY_AT_EDGES_MS, self.early_at)))

    # ── the day snapshot (see the header; minute_snapshot.py) ────────────────────────

    def _snap_reset(self, frames: list) -> None:
        """A new day, or a day whose frames changed (a repair): a new writer, rebuilt from `frames` (the day's RAW
        frames, in order) by the snapshot worker. Until it holds them all the head names no snapshot."""
        with self._snap_lock:
            self._snap_gen += 1
            gen = self._snap_gen
            self._snap_q.clear()
            self._snap_done = None
            self._snap_force = False
            self.snap_meta = None
            if not self.snapshot or self.day is None:
                self._snap, self._snap_ready = None, False
                return
            self._snap = self._snap_writer()
            self._snap_ready = not frames
            if frames:
                self._snap_q.append(("day", gen, frames))
        self._snap_kick()

    def _snap_writer(self):
        if self.snap_child is None or self._snap_here:
            return msnap.SnapWriter(day=self.day, epoch=self.epoch)
        return _ChildWriter(self.snap_child, day=self.day, epoch=self.epoch)

    def _snap_again(self, gen: int, why: str) -> None:
        """SNAPSHOT WORKER: the child that held the day is gone. The day's frames are not (today's stream has them all), so
        the next writer starts from them; the snapshot the heads name stays named, its day has not changed."""
        n = self.stats["snap_child_lost"] = self.stats.get("snap_child_lost", 0) + 1
        with self._snap_lock:
            if gen != self._snap_gen:
                return                             # (a newer state of the day is queued already: it starts its own)
            if self.snap_child.losses >= SNAP_CHILD_LOSSES:
                self._snap_here = True
            here = self._snap_here
            self._snap_gen += 1
            if self._snap_done is not None:        # (written, not named yet: it still is the day through its seq)
                self._snap_done = (self._snap_gen, *self._snap_done[1:])
            self._snap = self._snap_writer()
            self._snap_ready = False
            self._snap_q.clear()
            self._snap_q.append(("again", self._snap_gen))
        _log.warning("[minute-frames] the day snapshot's process is lost (%s; %d so far): %s", why, n,
                     "made in this process for the rest of the day" if here else "a new one takes the day again")

    def _snap_off(self, gen: int, why: str) -> None:
        """The snapshot cannot be vouched for: none is written or named for the rest of the day."""
        with self._snap_lock:
            if gen != self._snap_gen:
                return
            self._snap, self._snap_ready = None, False
            self._snap_q.clear()
            self._snap_done = None
            self.snap_meta = None
        self.stats["snap_off"] = str(why)[:160]
        _log.warning("[minute-frames] day snapshot off for the day: %s", why)

    def _snap_due(self, seq: int) -> bool:
        return seq % self.snap_every == self.snap_every - 1 or seq == mf.SESSION_MINUTES - 1

    def _snap_add(self, raw: bytes, fr: dict) -> None:
        """ENCODE THREAD, O(1): hand the frame just encoded to the snapshot worker, with the daily rows sent as of it
        when a snapshot may be written through it. The frame's own upload and head never wait for any of it."""
        if self._snap is None:
            return
        seq = fr["seq"]
        daily = dict(self.daily_sent) if (self._snap_due(seq) or self._snap_force or not self._snap_ready) else None
        with self._snap_lock:
            if self._snap is None:
                return
            self._snap_q.append(("frame", self._snap_gen, raw, seq, daily))
        if self.snap_child is not None:
            self.snap_child.end_if_stuck()         # (the worker itself may be stuck in it)
        self._snap_kick()

    def _snap_kick(self) -> None:
        """Start the snapshot worker when there is work and none runs (one at a time, in the order queued)."""
        with self._snap_lock:
            if self._snap_working or not self._snap_q:
                return
            self._snap_working = True
            gen = self._snap_gen
        try:
            self._snap_spawn(self._snap_work)
        except Exception as e:  # noqa: BLE001
            with self._snap_lock:
                self._snap_working = False
            self._snap_off(gen, f"spawn: {e}")

    def _snap_work(self) -> None:
        """THE SNAPSHOT WORKER (its own thread in production): the day's frames into the writer (a rebuild), then each
        frame as it was encoded, in order, so the writer is exactly the day through the frame it just took; and, when
        one is due, the snapshot through that frame, joined, compressed and WRITTEN TO R2 here (`_snap_publish`
        then has the heads name it)."""
        while True:
            with self._snap_lock:
                if not self._snap_q:
                    self._snap_working = False
                    return
                job = self._snap_q.popleft()
                gen, writer = job[1], self._snap
                if gen != self._snap_gen or writer is None:
                    continue
                more = any(j[0] == "frame" for j in self._snap_q)
            try:
                if job[0] in ("day", "again"):
                    done = True
                    if job[0] == "again":
                        with self._today_lock:
                            blob = self.today.snapshot()
                        entries, blob = _today_entries(mf.maybe_gunzip(blob)), None
                        job = (*job, [raw for _seq, raw in entries])
                        writer.given = entries[-1][0] if entries else -1       # (frames queued since may be in it already)
                    for raw in job[2]:
                        if gen != self._snap_gen:
                            done = False
                            break
                        writer.add_frame(raw)
                    with self._snap_lock:
                        if done and gen == self._snap_gen:
                            self._snap_ready = True
                            self._snap_force = True          # written with the next frame, not at the next cadence
                    continue
                _kind, _gen, raw, seq, daily = job
                t0 = time.perf_counter()
                if seq > getattr(writer, "given", -1):   # (else it came with the copy of today's stream: `again`)
                    writer.add_frame(raw)
                self.stats["snap_add_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                if not (self._snap_ready and (self._snap_due(seq) or self._snap_force)):
                    continue
                if daily is None or more:
                    # (a newer frame is already queued, or this one came without its daily rows: the next one writes it)
                    self._snap_force = True
                    continue
                if isinstance(writer, _ChildWriter):
                    ok, key, name, meta = self._snap_from_child(writer, daily)
                else:
                    t0 = time.perf_counter()
                    parts = writer.parts(daily)
                    t1 = time.perf_counter()
                    body, meta = msnap.assemble(parts)
                    t2 = time.perf_counter()
                    with self._snap_lock:
                        if gen != self._snap_gen:
                            continue                     # (the day changed while it was built: not written at all)
                    # ⛔ written HERE, never through the frames' upload queue (see the header), and handed on only once
                    # the put has answered True
                    name = msnap.snap_name(meta["seq"], self._now())
                    key = snap_key(parts["day"], name, self.prefix)
                    ok = False
                    try:
                        ok = bool(self.put(key, body, "application/octet-stream"))
                    except Exception as e:  # noqa: BLE001 - R2's failure is this snapshot's, never the day's
                        if self.stats.get("snap_put_errors", 0) % 20 == 0:
                            _log.warning("[minute-frames] snapshot put %s failed: %s", key, e)
                    t3 = time.perf_counter()
                    self.stats["snap_join_ms"] = round((t1 - t0) * 1000, 1)
                    self.stats["snap_gzip_ms"] = round((t2 - t1) * 1000, 1)
                    self.stats["snap_put_ms"] = round((t3 - t2) * 1000, 1)
                if not ok:
                    self.stats["snap_put_errors"] = self.stats.get("snap_put_errors", 0) + 1
                    self._snap_force = True              # (the next frame writes the next one, whatever the cadence)
                    continue
                with self._snap_lock:
                    named = gen == self._snap_gen
                    if named:
                        self._snap_done = (gen, key, name, meta)
                        self._snap_force = False
                if not named:
                    self.deletes.append(key)             # (the day changed during the put: written, never named)
            except SnapChildLost as e:
                self._snap_again(gen, str(e))
            except Exception as e:  # noqa: BLE001 - never the frames' problem
                self._snap_off(gen, f"{job[0]}: {e}")

    def _snap_from_child(self, writer: "_ChildWriter", daily: dict) -> tuple:
        """SNAPSHOT WORKER: the snapshot through the newest frame, made and WRITTEN by the child: (written?, key, name, meta)."""
        got = writer.write(daily, self.prefix, self._now())
        if got.get("wrong"):
            raise RuntimeError(got["wrong"])             # (a frame it cannot follow, a build that raised: off for the day)
        self.stats.update({k: got[k] for k in ("snap_add_ms", "snap_join_ms", "snap_gzip_ms", "snap_put_ms", "snap_child_mb")})
        if not got["ok"] and got.get("why") and self.stats.get("snap_put_errors", 0) % 20 == 0:
            _log.warning("[minute-frames] snapshot put %s failed: %s", got["key"], got["why"])
        return got["ok"], got["key"], got["name"], got["meta"]

    def _snap_publish(self) -> bool:
        """ENCODE THREAD: the snapshot the worker WROTE to R2 is the one every head names from here; the ones past
        the newest `snap_keep` are queued for deletion."""
        with self._snap_lock:
            done, self._snap_done = self._snap_done, None
            if not done or done[0] != self._snap_gen or self.day is None:
                return False
        _gen, key, name, meta = done
        self.snap_meta = {**meta, "name": name}
        self._snap_keys.append(key)
        while len(self._snap_keys) > self.snap_keep:
            self.deletes.append(self._snap_keys.pop(0))
        n = self.stats["snapshots"] = self.stats.get("snapshots", 0) + 1
        self.stats["snap_bytes"] = meta["bytes"]
        if n == 1 or n % SNAP_LOG_EVERY == 0:
            st = self.stats
            _log.info("[minute-frames] snapshot n=%d seq=%s bytes=%d add_ms=%s join_ms=%s gzip_ms=%s put_ms=%s "
                      "queued=%d put_errors=%d delete_errors=%d child_mb=%s child_lost=%d", n, meta["seq"], meta["bytes"],
                      st.get("snap_add_ms"), st.get("snap_join_ms"), st.get("snap_gzip_ms"), st.get("snap_put_ms"),
                      len(self._snap_q), st.get("snap_put_errors", 0), st.get("snap_delete_errors", 0),
                      "off" if self.snap_child is None or self._snap_here else st.get("snap_child_mb"),
                      st.get("snap_child_lost", 0))
        return True

    # ── the hole repair (encode thread; the fetch runs in a child process) ──────────

    def _maybe_start_repair(self, newest: dict) -> bool:
        """Start a repair of every unproven seq once the feed is whole again (see the header). Returns True if one
        started."""
        if self.repair is None or self.repair_job is not None or not self.unproven or self.today is None:
            return False
        now = self._now()
        day = newest["day"]
        hi = max(self.unproven)
        # A BURST THAT NEVER CAME has its own budget (see the header): a start for one no repair has tried yet
        fresh = (self.burst_holes & self.unproven) - self._burst_tried
        spent = (self.repair_attempts_burst >= self.repair_max_burst) if fresh else (self.repair_attempts >= REPAIR_MAX_PER_DAY)
        if (not newest["complete"] or newest["seq"] <= hi or self.today.day != day
                or now < (mf.minute_of_seq(day, hi) + 1) * 60000 + REPAIR_SETTLE_S * 1000
                or now - self.repair_last_ms < REPAIR_RETRY_S * 1000 or spent
                or not _is_trading_day(day)):
            return False
        seqs = sorted(self.unproven)
        entries = _today_entries(mf.maybe_gunzip(self.today.snapshot()))
        have = {s: raw for s, raw in entries}
        order = sorted(have)
        epochs = {}
        for s in seqs:
            # an INCOMPLETE frame keeps its own epoch; a seq never published takes the epoch of the frame its run
            # joins (that frame was its epoch's first, and still carries the epoch's full DAILY set after it)
            i = bisect.bisect_right(order, s)
            src = s if s in have else (order[i] if i < len(order) else None)
            epochs[s] = struct_u32(have[src], 20) if src is not None else self.epoch
        # THE PATCHES (see the header): only the minutes NO frame was published for (an incomplete frame's partial rows
        # are on every device; only the whole repaired frame replaces them)
        patch_minutes = [mf.minute_of_seq(day, s) for s in seqs if s not in have]
        if len(patch_minutes) > PATCH_MINUTES_MAX:
            self.stats["patch_skipped_long_hole"] = self.stats.get("patch_skipped_long_hole", 0) + 1
            patch_minutes = []
        job = {"day": day, "seqs": seqs, "epochs": epochs,
               "originals": {s: have[s] for s in seqs if s in have},
               "symbols": sorted(set().union(*(mf.frame_symbols(raw) for _, raw in entries)) if entries else ()),
               "per_min": repair_rate(now), "started_ms": now,
               "id": now, "patch_minutes": patch_minutes, "first": self._interest_now()}
        if patch_minutes:
            self.patches = (self.patches + [{"id": now, "n": 0, "minutes": _ranges(patch_minutes)}])[-PATCH_JOBS_KEPT:]
        # from here the stream's late news for these minutes is not carried (on_am): the repair owns them
        self.repairing = self.repairing | {mf.minute_of_seq(day, s) for s in seqs}
        self.repair_job = job
        if fresh:
            self.repair_attempts_burst += 1
            self._burst_tried |= fresh
        else:
            self.repair_attempts += 1
        self.repair_last_ms = now
        self.stats["repair_started"] = self.stats.get("repair_started", 0) + 1
        _log.info("[minute-frames] repair %d (+%d for a burst that never came) of %s: %d unproven seq(s) %s",
                  self.repair_attempts, self.repair_attempts_burst, _iso(day), len(seqs), _ranges(seqs)[:8])
        try:
            self.repair(job, self._repair_done)
        except Exception as e:  # noqa: BLE001 - a repair that will not start leaves the hole marked, never wrong
            self._repair_done({"ok": False, "why": f"start: {e}"[:200]})
        return True

    def _interest_now(self) -> list:
        """The symbols members' live charts hold now (`set_interest`), first in the repair's order. Never raises."""
        try:
            out = []
            for s in self.interest() or ():
                if isinstance(s, str) and s:
                    out.append(s)
                    if len(out) >= REPAIR_FIRST_MAX:
                        break
            return out
        except Exception:  # noqa: BLE001 - a set changing under us, a broken hook: no order, never no repair
            return []

    def _repair_done(self, result: dict) -> None:
        """ANY THREAD: the repair's answer, applied with the next frame (`encode_pending`); or one of its proven
        BATCHES (`{"batch": ...}`), published as a patch at the next encode (see the header)."""
        if isinstance(result, dict) and "batch" in result:
            self._patch_inbox.append(result)
            return
        self.repair_result = result if isinstance(result, dict) else {"ok": False, "why": "no answer"}

    def _publish_patches(self) -> int:
        """ENCODE THREAD: write every proven batch handed in as the next PATCH of its repair (see the header). A batch
        of a repair head.json does not list, of another day, or not shaped as one is dropped (counted). Returns how
        many were written."""
        n = 0
        while self._patch_inbox:
            msg = self._patch_inbox.popleft()
            entry = next((p for p in self.patches if p["id"] == msg.get("id")), None)
            try:
                if entry is None or int(msg.get("day")) != self.day:
                    raise ValueError("not a repair of today's")
                minutes = {m for a, b in entry["minutes"] for m in range(a, b + 1)}
                syms = sorted({str(s) for s in msg["symbols"]})
                rows: dict = {}
                for m, by in (msg.get("rows") or {}).items():
                    m = int(m)
                    if m not in minutes:
                        raise ValueError(f"minute {m} is not one the repair patches")
                    for s, r in by.items():
                        if s not in syms or len(r) != 5:
                            raise ValueError(f"row {s} is not one of the batch's symbols")
                        rows.setdefault(str(m), {})[s] = [float(x) for x in r]
            except (KeyError, TypeError, ValueError) as e:
                self.stats["patches_dropped"] = self.stats.get("patches_dropped", 0) + 1
                _log.warning("[minute-frames] repair batch dropped: %s", str(e)[:160])
                continue
            body = {"v": 1, "day": self.day, "id": entry["id"], "k": entry["n"], "minutes": entry["minutes"],
                    "symbols": syms, "rows": rows}
            self.uploads.append((patch_key(self.day, entry["id"], entry["n"], self.prefix),
                                 mf.gzip_bytes(json.dumps(body, separators=(",", ":")).encode()), "application/json"))
            entry["n"] += 1
            n += 1
            self.stats["patches"] = self.stats.get("patches", 0) + 1
            self.stats["patched_symbols"] = self.stats.get("patched_symbols", 0) + len(syms)
        return n

    def _apply_repair(self) -> bool:
        """ENCODE THREAD: put a proven repair into today.bin, or record why not. Returns True if it was applied."""
        res, self.repair_result = self.repair_result, None
        job, self.repair_job = self.repair_job, None
        took_s = round((self._now() - job["started_ms"]) / 1000, 1) if job else None
        if not job or not res.get("ok") or self.today is None or self.today.day != job["day"]:
            self.stats["repair_failed"] = self.stats.get("repair_failed", 0) + 1
            self.stats["repair_last"] = {"ok": False, "why": str((res or {}).get("why"))[:200], "took_s": took_s}
            _log.warning("[minute-frames] repair refused (%s), the hole stays marked", self.stats["repair_last"]["why"])
            return False
        new = res.get("frames") or {}
        try:
            for s, raw in new.items():
                hdr = mf.decode_frame(raw)                   # whole, or nothing is applied
                if hdr["seq"] != s or hdr["day"] != job["day"] or hdr["flags"] & mf.FLAG_INCOMPLETE:
                    raise mf.FrameError(f"repaired frame {s} is not a complete frame of the day")
            if not set(job["seqs"]) <= set(new):
                raise mf.FrameError("the repair does not cover every seq it was asked for")
        except mf.FrameError as e:
            self.stats["repair_failed"] = self.stats.get("repair_failed", 0) + 1
            self.stats["repair_last"] = {"ok": False, "why": f"verify: {e}"[:200], "took_s": took_s}
            _log.warning("[minute-frames] repair refused (%s), the hole stays marked", e)
            return False
        merged = dict(_today_entries(mf.maybe_gunzip(self.today.snapshot())))
        merged.update(new)
        # the frames after the hole, AS TODAY.BIN HOLDS THEM NOW (some were encoded while the repair ran): a LATE /
        # REPLACE block for a repaired minute would replay the stream's partial view over the vendor's rows on every
        # device, so it is taken out (everything else in the frame kept, exactly; a frame that does not survive that
        # refuses the repair)
        minutes = {mf.minute_of_seq(job["day"], s) for s in job["seqs"]}
        window = {t for s in job["seqs"] for t in range(s + 1, s + self.late_keep + 3)} - set(new)
        try:
            for s in sorted(window & set(merged)):
                cut = strip_repaired_minutes(merged[s], minutes)
                if cut is not None:
                    merged[s] = cut
                    self.stats["repair_stripped"] = self.stats.get("repair_stripped", 0) + 1
        except mf.FrameError as e:
            self.stats["repair_failed"] = self.stats.get("repair_failed", 0) + 1
            self.stats["repair_last"] = {"ok": False, "why": f"strip: {e}"[:200], "took_s": took_s}
            _log.warning("[minute-frames] repair refused (%s), the hole stays marked", e)
            return False
        writer = mf.TodayWriter(day=job["day"], epoch=self.epoch)
        prev = mf.NO_SEQ
        day_frames = []
        for s in sorted(merged):
            raw = relink(merged[s], prev)
            writer.add(raw, s)
            day_frames.append(raw)
            prev = s
        self.today = writer
        # the day's frames changed: the snapshot is rebuilt from them, and none is named until it is (see the header)
        self._snap_reset(day_frames)
        self.unproven -= set(job["seqs"])
        self.repaired_at_ms = self._now()
        self.force_roll = True
        self.stats["repaired"] = self.stats.get("repaired", 0) + 1
        self.stats["repaired_seqs"] = self.stats.get("repaired_seqs", 0) + len(job["seqs"])
        self.stats["repair_last"] = {"ok": True, "seqs": len(job["seqs"]), "took_s": took_s,
                                     **{k: res.get(k) for k in ("symbols", "requests", "rows", "fetch_s",
                                                                "per_min")}}
        _log.info("[minute-frames] repaired %s: %d seq(s) %s in %ss (%s)", _iso(job["day"]), len(job["seqs"]),
                  _ranges(job["seqs"])[:8], took_s, self.stats["repair_last"])
        return True

    def flush_uploads(self, max_queue: int = 120) -> int:
        """Write queued objects in order; stop at the first failure (the rest retry next time,
        so a head never lands before its frame). Returns how many were written."""
        done = 0
        while self.uploads:
            key, body, ctype = self.uploads[0]
            ok = False
            try:
                ok = bool(self.put(key, body, ctype))
            except Exception as e:  # noqa: BLE001
                if self.stats["upload_errors"] % 20 == 0:
                    _log.warning("[minute-frames] upload %s failed: %s", key, e)
            if not ok:
                self.stats["upload_errors"] += 1
                if key.endswith(".early.bin"):             # best effort (see the header): never holds a frame back
                    self.uploads.pop(0)
                    self.stats["early_dropped"] += 1
                    continue
                break
            self.uploads.pop(0)
            self.stats["upload_ok"] += 1
            done += 1
        # A long outage must not grow without bound: keep the newest, drop the oldest (readers
        # see the dropped frames as missing, the hole is in today.bin's links either way).
        while len(self.uploads) > max_queue:
            self.uploads.pop(0)
            self.stats["uploads_dropped"] += 1
        # a snapshot older than the newest SNAP_KEEP goes once everything queued is written (best effort, once)
        while self.deletes and not self.uploads:
            key = self.deletes.pop(0)
            try:
                gone = self.delete is None or self.delete(key) is not False
            except Exception:  # noqa: BLE001 - the bucket's own expiry takes it
                gone = False
            if not gone:
                self.stats["snap_delete_errors"] = self.stats.get("snap_delete_errors", 0) + 1
        return done

    def status(self) -> dict:
        return {"enabled": True, "epoch": self.epoch, "day": self.day,
                "last_seq": None if self.last_seq == mf.NO_SEQ else self.last_seq,
                "today_seq": None if self.today_seq == mf.NO_SEQ else self.today_seq,
                "today_bytes": self.today.compressed_bytes if self.today else 0,
                "pending_minutes": len(self.pending), "uploads_queued": len(self.uploads),
                "with_av": self.with_av, "with_daily": self.daily is not None,
                "daily_feed": getattr(self.daily, "counts", None),
                "grace_s": self.grace_ms / 1000, "early_s": self.early_ms / 1000,
                "early_min_s": self.early_min_ms / 1000, "grace_max_s": self.grace_max_ms / 1000,
                "grace_max_close_s": self.grace_max_close_ms / 1000, "burst_missing_on": self.burst_missing_on,
                "busy_ref": self.busy_ref, "stalled": self.stalled, "repair_attempts_burst": self.repair_attempts_burst,
                "burst_quiet_s": self.quiet_ms / 1000, "held_minute": self.held_minute,
                "burst_end_lag_ms": dict(zip([f"<={e}" for e in FIRST_LAG_EDGES_MS] + [f">{FIRST_LAG_EDGES_MS[-1]}"],
                                             self.burst_end_lag)),
                "burst_gap_max_ms": dict(zip([f"<={e}" for e in BURST_GAP_EDGES_MS] + [f">{BURST_GAP_EDGES_MS[-1]}"],
                                             self.burst_gap_max)),
                "early_at_ms": dict(zip([f"<={e}" for e in EARLY_AT_EDGES_MS] + [f">{EARLY_AT_EDGES_MS[-1]}"],
                                        self.early_at)),
                "unproven": _ranges(self.unproven), "repair_in_flight": self.repair_job is not None,
                "repaired_at_ms": self.repaired_at_ms, "patch_jobs": self.patches,
                "snapshot": {"on": self.snapshot, "ready": self._snap_ready, "working": self._snap_working,
                             "seq": (self.snap_meta or {}).get("seq"), "name": (self.snap_meta or {}).get("name"),
                             "bytes": (self.snap_meta or {}).get("bytes"), "every": self.snap_every,
                             "queued": len(self._snap_q), "put_errors": self.stats.get("snap_put_errors", 0),
                             "delete_errors": self.stats.get("snap_delete_errors", 0)},
                "am_first_lag_ms": dict(zip([f"<={e}" for e in FIRST_LAG_EDGES_MS] + [f">{FIRST_LAG_EDGES_MS[-1]}"],
                                            self.first_lag)),
                **self.stats}


# ── the hole repair: pure helpers (both threads) and the child process ─────────────

def struct_u32(raw: bytes, pos: int) -> int:
    import struct
    return struct.unpack_from("<I", raw, pos)[0]


def _today_entries(buf: bytes) -> list:
    """RAW (gunzipped) today bytes -> [(seq, raw frame)], in file order (the container `decode_today` proves)."""
    import struct
    out = []
    pos, end = 16, len(buf) - 12            # header, trailer + CRC
    while pos < end:
        (ln,) = struct.unpack_from("<I", buf, pos)
        frame = bytes(buf[pos + 4:pos + 4 + ln])
        out.append((struct.unpack_from("<I", frame, 12)[0], frame))
        pos += 4 + ln
    return out


def relink(raw: bytes, prev_seq: int) -> bytes:
    """The frame with its `prev_seq` set (and its CRC recomputed); the very bytes when it already says so."""
    import struct
    import zlib
    if struct_u32(raw, 16) == prev_seq & 0xFFFFFFFF:
        return raw
    b = bytearray(raw)
    struct.pack_into("<I", b, 16, prev_seq & 0xFFFFFFFF)
    struct.pack_into("<I", b, len(b) - 4, zlib.crc32(bytes(b[:-4])) & 0xFFFFFFFF)
    return bytes(b)


def _valid_patches(v) -> list:
    """head.json's `patches`, read back at a restart: the well-formed entries only (newest PATCH_JOBS_KEPT)."""
    out = []
    for p in v if isinstance(v, list) else ():
        try:
            ok = (isinstance(p, dict) and type(p.get("id")) is int and type(p.get("n")) is int and p["n"] >= 0
                  and isinstance(p.get("minutes"), list) and p["minutes"]
                  and all(isinstance(r, list) and len(r) == 2 and all(type(x) is int for x in r) and r[0] <= r[1]
                          for r in p["minutes"]))
        except (KeyError, TypeError):
            ok = False
        if ok:
            out.append({"id": p["id"], "n": p["n"], "minutes": [list(r) for r in p["minutes"]]})
    return out[-PATCH_JOBS_KEPT:]


#: the symbols members' live charts hold on this service, first in a repair's order (see the header); stream-ingest's
#: runtime sets it (ingest_runtime.IngestRuntime.attach). Read on the encode thread.
_interest_fn: Optional[Callable[[], object]] = None


def set_interest(fn: Optional[Callable[[], object]]) -> None:
    global _interest_fn
    _interest_fn = fn


def repair_order(universe: dict, snap, first=()) -> list:
    """The repair's reads, MEMBER INTEREST FIRST (see the header): `first` (the symbols members' live charts hold), then
    the snapshot's day dollar volume (the prior day's when today has none), then the name. [(app symbol, vendor)]."""
    weight: dict = {}
    for t in (snap.get("tickers") or []) if isinstance(snap, dict) else ():
        try:
            sym = _vendor_app_symbol(t.get("ticker"))
            d = t.get("day") or {}
            w = float(d.get("v") or 0) * float(d.get("c") or 0)
            if w <= 0:
                p = t.get("prevDay") or {}
                w = float(p.get("v") or 0) * float(p.get("c") or 0)
        except (AttributeError, TypeError, ValueError):
            continue
        if sym:
            weight[sym] = w
    lead: list = []
    for s in first or ():
        s = s if s in universe else _vendor_app_symbol(s)
        if s in universe and s not in lead:
            lead.append(s)
    seen = set(lead)
    rest = sorted((s for s in universe if s not in seen), key=lambda s: (-weight.get(s, 0.0), s))
    return [(s, universe[s]) for s in lead + rest]


def repair_batches(items: list) -> list:
    """`items` cut into the repair's batches: REPAIR_BATCHES first, then REPAIR_BATCH_MAX each."""
    out, i = [], 0
    sizes = list(REPAIR_BATCHES)
    while i < len(items):
        n = max(1, int(sizes.pop(0) if sizes else REPAIR_BATCH_MAX))
        out.append(items[i:i + n])
        i += n
    return out


def _ranges(seqs) -> list:
    """{3, 4, 5, 9} -> [[3, 5], [9, 9]]."""
    out: list = []
    for s in sorted(seqs):
        if out and s == out[-1][1] + 1:
            out[-1][1] = s
        else:
            out.append([s, s])
    return out


# (2026-12-11) the pure vendor 1m read lives in its own module, so a caller of it (the night fill, reached by
# flow-worker's import closure through bars_live_store) does not reach this module and bar_stream with it
# (tests/test_alert_taxonomy_price_level_projection.py). Re-exported here: one class, one rule.
from api.services.vendor_minutes import (RepairUnproven, minute_aggs_path, server_minute_row,  # noqa: E402,F401
                                        vendor_minute_bars)


def snapshot_universe(snap) -> dict:
    """{app symbol: vendor ticker} of every ticker in a whole-market snapshot (every ticker that printed today is in
    it), PROVEN whole: status OK, a ticker list, its count when the answer names one."""
    if not isinstance(snap, dict) or snap.get("status") != "OK":
        raise RepairUnproven(f"snapshot status {snap.get('status') if isinstance(snap, dict) else None!r}")
    tickers = snap.get("tickers")
    if not isinstance(tickers, list) or not tickers:
        raise RepairUnproven("snapshot without tickers")
    if "count" in snap and snap.get("count") != len(tickers):
        raise RepairUnproven(f"snapshot count {snap.get('count')} for {len(tickers)} tickers")
    out = {}
    for t in tickers:
        vt = t.get("ticker") if isinstance(t, dict) else None
        sym = _vendor_app_symbol(vt) if vt else None
        if sym:                                     # the stream drops an unmapped ticker too (on_am)
            out[sym] = vt
    return out


class _Pacer:
    """One queue for every vendor read of a repair: evenly spaced at `per_min`, no burst (see REPAIR_PER_MIN_RTH)."""

    def __init__(self, per_min: float, clock=time.monotonic, sleep=time.sleep):
        import threading
        self.gap = 60.0 / max(1.0, float(per_min))
        self._clock, self._sleep, self._lock = clock, sleep, threading.Lock()
        self._next = clock()

    def wait(self) -> None:
        with self._lock:
            now = self._clock()
            at = max(now, self._next)
            self._next = at + self.gap
        if at > now:
            self._sleep(at - now)


def _read_proven(read, sym: str, *, sleep, shed_wait: float):
    """`read()` for one symbol, PROVEN or RepairUnproven: a local bucket refusal waits a token (not a try); a vendor
    429, a transient or a network failure is tried REPAIR_TRIES times, REPAIR_BACKOFF_S apart; an unproven answer, a
    refused credential or a not-found is unproven at once."""
    from api.services import provider_errors as _pe
    tries, sheds = 0, 0
    while True:
        try:
            return read()
        except RepairUnproven:
            raise
        except _pe.ProviderRateLimited as e:
            if getattr(e, "status", None) != 429:     # OUR bucket said no: the request never left
                sheds += 1
                if sheds > REPAIR_LOCAL_SHED_MAX:
                    raise RepairUnproven(f"{sym}: the local budget refused {sheds} times") from e
                sleep(shed_wait)
                continue
            err = e
        except (_pe.ProviderNotConfigured, _pe.ProviderAuthError, _pe.ProviderNotFound) as e:
            raise RepairUnproven(f"{sym}: {type(e).__name__}: {e}"[:160]) from e
        except Exception as e:  # noqa: BLE001 - transient, network: tried again
            err = e
        tries += 1
        if tries >= REPAIR_TRIES:
            raise RepairUnproven(f"{sym}: {tries} tries, last {type(err).__name__}: {err}"[:160]) from err
        sleep(REPAIR_BACKOFF_S[min(tries - 1, len(REPAIR_BACKOFF_S) - 1)])


def strip_repaired_minutes(raw: bytes, minutes) -> Optional[bytes]:
    """The frame without its LATE / REPLACE blocks for `minutes` (re-encoded, verified exact), or None when it has
    none. Raises FrameError when the re-encoded frame is not the old one minus those blocks."""
    f = mf.decode_frame(raw)
    if not any(b["kind"] != mf.KIND_ONTIME and b["minute"] in minutes for b in f["blocks"]):
        return None
    keep = [(b["minute"], b["kind"], dict(b["rows"])) for b in f["blocks"]
            if b["kind"] == mf.KIND_ONTIME or b["minute"] not in minutes]
    want = {**f, "blocks": keep}
    new = _encode_like(want, prev_seq=f["prev_seq"], epoch=f["epoch"], blocks=keep,
                       with_av=bool(f["flags"] & mf.FLAG_AV), complete=not (f["flags"] & mf.FLAG_INCOMPLETE))
    if not _same_frame(new, want):
        raise mf.FrameError(f"frame {f['seq']} does not survive taking out the repaired minutes")
    return new


def _strip_blocks(frame: dict, minutes) -> list:
    """A decoded frame's LATE / REPLACE blocks that do not name one of `minutes`, as encode blocks."""
    return [(b["minute"], b["kind"], dict(b["rows"])) for b in frame["blocks"]
            if b["kind"] != mf.KIND_ONTIME and b["minute"] not in minutes]


def _encode_like(frame: dict, *, prev_seq: int, epoch: int, blocks: list, with_av: bool, complete: bool) -> bytes:
    daily = frame.get("daily") or None
    return mf.encode_frame(day=frame["day"], seq=frame["seq"], prev_seq=prev_seq, epoch=epoch,
                           minute=frame["minute"], blocks=blocks, with_av=with_av, complete=complete,
                           daily=daily, daily_stale=bool(frame.get("daily_stale")))


def _same_frame(raw: bytes, want: dict) -> bool:
    """Does `raw` decode to exactly `want` (header, every block, the daily section)?"""
    got = mf.decode_frame(raw)
    keys = ("day", "seq", "minute", "epoch")
    if any(got[k] != want[k] for k in keys) or bool(got.get("daily_stale")) != bool(want.get("daily_stale")):
        return False
    if (got.get("daily") or None) != (want.get("daily") or None):
        return False
    norm = lambda bl: [(b[0], b[1], {k: tuple(v) for k, v in b[2].items()}) for b in bl]   # noqa: E731
    return norm([(b["minute"], b["kind"], b["rows"]) for b in got["blocks"]]) == norm(want["blocks"])


def build_repair(job: dict, *, get, get_next, to_vendor, workers: int = REPAIR_WORKERS,
                 per_min: Optional[float] = None, clock=time.monotonic, sleep=time.sleep, on_batch=None) -> dict:
    """THE REPAIR (child process; pure apart from `get` / `get_next`, the vendor reads, and the clock). -> {"ok": True,
    "frames": {seq: raw}, ...} or {"ok": False, "why"}. Strict: every symbol proven, every frame verified, or nothing.
    Paced (REPAIR_PER_MIN_RTH), and it stops at the first symbol that stays unproven.
    Read in member-interest order (`repair_order`), batch by batch (`repair_batches`): after each, `on_batch` is given the
    symbols of it that are PROVEN and their rows for the job's `patch_minutes` (see the header: the patches). A batch
    with an unproven symbol still hands over the ones proven before the repair stops."""
    import threading
    from concurrent.futures import ThreadPoolExecutor
    t0 = clock()
    per_min = float(per_min or job.get("per_min") or REPAIR_PER_MIN_RTH)
    pacer = _Pacer(per_min, clock=clock, sleep=sleep)
    shed_wait = max(0.005, 60.0 / per_min)
    counts = {"requests": 0}
    lock = threading.Lock()

    def paced(fn, *a):
        pacer.wait()
        with lock:
            counts["requests"] += 1
        return fn(*a)

    pget = lambda path, params: paced(get, path, params)      # noqa: E731
    pnext = lambda url: paced(get_next, url)                  # noqa: E731
    day, seqs = int(job["day"]), sorted(job["seqs"])
    minute_of = {s: mf.minute_of_seq(day, s) for s in seqs}
    minutes = set(minute_of.values())
    lo, hi = min(minutes) * 60000, max(minutes) * 60000
    try:
        snap = _read_proven(lambda: pget(SNAPSHOT_PATH, None), "snapshot", sleep=sleep, shed_wait=shed_wait)
        universe = snapshot_universe(snap)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "why": f"snapshot: {e}"[:200], "requests": counts["requests"]}
    for s in job.get("symbols") or ():
        universe.setdefault(s, to_vendor(s))         # in today's frames, not in the snapshot: read too
    # ⛔ EVERY symbol is read (review of #4396): no snapshot field is a documented, fresh-checked proof that a ticker
    # did not print in the hole, and a skip on a lagging snapshot would publish a frame missing a trade, as proven.
    # (2026-12-21) The ORDER is member interest first, so the patches reach the names members look at first.
    reads = repair_order(universe, snap, job.get("first"))
    patch_minutes = {int(m) for m in job.get("patch_minutes") or ()} & minutes
    stop = threading.Event()

    def one(item):
        sym, vt = item
        if stop.is_set():
            return sym, None, None                       # the repair already failed: no more reads
        try:
            return sym, _read_proven(lambda: vendor_minute_bars(pget, pnext, vt, lo, hi), sym, sleep=sleep,
                                     shed_wait=shed_wait), None
        except Exception as e:  # noqa: BLE001
            stop.set()                                   # fail fast: one unproven symbol and nothing is published
            return sym, None, f"{type(e).__name__}: {e}"[:160]

    rows = {m: {} for m in minutes}
    unproven = []
    with ThreadPoolExecutor(max(1, int(workers)), initializer=_cpu_pin.to_background) as ex:
        for k, batch in enumerate(repair_batches(reads)):
            proven = []
            for sym, bars, why in ex.map(one, batch):
                if bars is None:
                    if why:
                        unproven.append((sym, why))
                    continue
                try:
                    mine = {}
                    for b in bars:
                        m = int(b["t"]) // 60000
                        if m in minutes:
                            if m in mine:
                                raise RepairUnproven("two aggregates for one minute")
                            mine[m] = server_minute_row(b)
                except Exception as e:  # noqa: BLE001 - a bar the server could not store either
                    stop.set()
                    unproven.append((sym, f"{type(e).__name__}: {e}"[:120]))
                    continue
                for m, r in mine.items():
                    rows[m][sym] = r
                proven.append(sym)
            if on_batch is not None and patch_minutes and proven:
                try:
                    on_batch({"batch": k, "id": job.get("id"), "day": day, "symbols": proven,
                              "rows": {m: {s: rows[m][s] for s in proven if s in rows[m]} for m in sorted(patch_minutes)}})
                except Exception:  # noqa: BLE001 - a patch that cannot be handed over costs the patch, never the repair
                    pass
            if unproven:
                break
    fetch_s = round(clock() - t0, 1)
    stats = {"requests": counts["requests"], "fetch_s": fetch_s, "symbols": len(universe),
             "per_min": per_min}
    if unproven:
        return {"ok": False, "why": f"unproven: {unproven[0][0]}: {unproven[0][1]}"[:200], **stats}
    frames = {}
    for s in seqs:
        m = minute_of[s]
        orig = mf.decode_frame(job["originals"][s]) if s in (job.get("originals") or {}) else None
        want = {"day": day, "seq": s, "minute": m, "epoch": int(job["epochs"][s]),
                "blocks": [(m, mf.KIND_ONTIME, rows[m])], "daily": None, "daily_stale": False}
        if orig is not None:
            # an INCOMPLETE frame: its own minute is the vendor's, its late news for minutes NOT repaired and its
            # daily section stay (dropping those would lose them: later frames carry only what changed after)
            if orig["seq"] != s or orig["minute"] != m:
                return {"ok": False, "why": f"original frame {s} is not seq {s}", **stats}
            want["blocks"] += [(bm, k, {x: tuple(r)[:5] for x, r in br.items()}) for bm, k, br in _strip_blocks(orig, minutes)]
            want["daily"], want["daily_stale"] = orig.get("daily") or None, bool(orig.get("daily_stale"))
        raw = _encode_like(want, prev_seq=s - 1 if s > 0 else mf.NO_SEQ, epoch=want["epoch"], blocks=want["blocks"],
                           with_av=False, complete=True)
        if not _same_frame(raw, want):
            return {"ok": False, "why": f"repaired frame {s} does not decode to the vendor rows", **stats}
        frames[s] = raw
    return {"ok": True, "frames": frames, "rows": sum(len(r) for r in rows.values()), **stats}


def _repair_child(q, job: dict, workers: int) -> None:
    """CHILD PROCESS: the repair's vendor reads on ITS OWN Massive budget (a process's bucket is its own), off the
    reader's GIL, at the job's pace (`job["per_min"]`, see REPAIR_PER_MIN_RTH). Puts one result on `q`."""
    try:
        per_min = float(job.get("per_min") or REPAIR_PER_MIN_RTH)
        os.environ["MASSIVE_RATE_LIMIT_PER_MIN"] = str(per_min * 1.1)
        from api.services import massive, massive_adapter
        # the bucket only backs the pacer up (a tenth above its rate, so an evenly paced read never meets an empty
        # bucket), and never starts full: no burst
        massive._MASSIVE_RATE_LIMIT_PER_MIN = per_min * 1.1
        massive._bucket_tokens = min(float(massive._bucket_tokens), 1.0)

        def get(path, params):
            return massive_adapter.get(path, data_class="bars", activity="minute_frame_publisher.repair",
                                       params=params, timeout=20).value

        def get_next(url):
            return massive_adapter.get_next(url, data_class="bars", activity="minute_frame_publisher.repair",
                                            timeout=20).value

        q.put(build_repair(job, get=get, get_next=get_next, to_vendor=massive.to_polygon_symbol, workers=workers,
                           per_min=per_min, on_batch=q.put))     # each proven batch first (the patches), then the answer
    except Exception as e:  # noqa: BLE001
        q.put({"ok": False, "why": f"child: {type(e).__name__}: {e}"[:200]})


def spawn_repair(job: dict, done: Callable[[dict], None]) -> None:
    """Run one repair in a child process; `done(batch)` for each proven batch it hands over (the patches), then
    `done(result)` once, from a waiter thread (REPAIR_MAX_S at most in all)."""
    import multiprocessing as mp
    import threading
    ctx = mp.get_context("spawn")
    q = ctx.Queue()
    proc = ctx.Process(target=_repair_child, args=(q, job, REPAIR_WORKERS), daemon=True,
                       name="minute-frames-repair")
    proc.start()

    def wait():
        deadline = time.monotonic() + REPAIR_MAX_S
        while True:
            try:
                res = q.get(timeout=max(0.05, deadline - time.monotonic()))
            except Exception:  # noqa: BLE001 - no answer in time: the repair failed
                res = {"ok": False, "why": f"no answer in {REPAIR_MAX_S:.0f}s"}
                break
            if isinstance(res, dict) and "batch" in res:
                try:
                    done(res)                # a proven batch (a patch); the answer is still to come
                except Exception:  # noqa: BLE001
                    pass
                if time.monotonic() >= deadline:
                    res = {"ok": False, "why": f"no answer in {REPAIR_MAX_S:.0f}s"}
                    break
                continue
            break
        try:
            if proc.is_alive():
                proc.terminate()
            proc.join(5)
        except Exception:  # noqa: BLE001
            pass
        done(res)

    threading.Thread(target=_cpu_pin.bg(wait), daemon=True, name="minute-frames-repair-wait").start()


# ── the day snapshot in a child process (see the header) ──────────────────────────

class SnapChildLost(RuntimeError):
    """The snapshot's process is gone or does not answer; what it held is gone with it."""


#: one word with the child may take this long (its put has limits of its own: three tries of 25 s at most); then it is ended
SNAP_CHILD_LIMIT_S = 120.0
#: this many lost in one day: the worker makes the rest of that day's snapshots here, as before the child
SNAP_CHILD_LOSSES = 3
#: the daily rows go over in pieces of this many: pickling one holds the GIL for well under a millisecond
SNAP_CHILD_DAILY = 1000
#: the child steps back by this much (`nice`): on a busy machine the live prices come first, a file can be a second later
SNAP_CHILD_NICE = 10


def _rss_mb() -> Optional[int]:
    try:
        with open("/proc/self/status") as f:
            return next(int(ln.split()[1]) // 1024 for ln in f if ln.startswith("VmRSS"))
    except Exception:  # noqa: BLE001 - not Linux
        return None


def _snap_child(conn, put: Callable[[str, bytes, str], bool]) -> None:
    """CHILD PROCESS: the day's `SnapWriter`, its join, its compression and its put, off the reader's GIL. Its words:
    ("day", day, epoch) a new, empty day; ("frame", raw); ("daily", first piece?, {sym: row}); ("write", prefix, ident),
    the only one answered. It ends when the pipe does, so never outlives its parent."""
    try:
        os.nice(SNAP_CHILD_NICE)
    except (AttributeError, OSError):          # (Windows has none)
        pass
    writer, daily, wrong, add_ms = None, {}, None, 0.0
    while True:
        try:
            what, *said = conn.recv()
        except (EOFError, OSError):
            return
        try:
            if what == "day":
                writer, daily, wrong, add_ms = msnap.SnapWriter(day=said[0], epoch=said[1]), {}, None, 0.0
            elif what == "frame":
                if wrong is None:
                    t0 = time.perf_counter()
                    writer.add_frame(said[0])
                    add_ms += (time.perf_counter() - t0) * 1000
            elif what == "daily":
                if said[0]:
                    daily = {}
                daily.update(said[1])
            elif what == "write":
                if wrong is not None:
                    conn.send({"wrong": wrong})
                    continue
                t0 = time.perf_counter()
                parts = writer.parts(daily)
                t1 = time.perf_counter()
                body, meta = msnap.assemble(parts)
                t2 = time.perf_counter()
                name = msnap.snap_name(meta["seq"], said[1])
                key = snap_key(parts["day"], name, said[0])
                parts, ok, why = None, False, None
                try:
                    ok = bool(put(key, body, "application/octet-stream"))
                except Exception as e:  # noqa: BLE001 - R2's failure is this snapshot's, never the day's
                    why = f"{type(e).__name__}: {e}"[:200]
                t3 = time.perf_counter()
                conn.send({"ok": ok, "why": why, "key": key, "name": name, "meta": meta, "snap_child_mb": _rss_mb(),
                           "snap_add_ms": round(add_ms, 1), "snap_join_ms": round((t1 - t0) * 1000, 1),
                           "snap_gzip_ms": round((t2 - t1) * 1000, 1), "snap_put_ms": round((t3 - t2) * 1000, 1)})
                body, add_ms = None, 0.0
        except Exception as e:  # noqa: BLE001 - said with the next answer (the worker then turns the snapshot off)
            wrong = f"{what}: {type(e).__name__}: {e}"[:200]
            if what == "write":
                conn.send({"wrong": wrong})


class SnapChild:
    """The one child the day snapshots are made in, started with its first word and again after a loss. Only the snapshot
    worker talks to it (one word at a time); `end_if_stuck` is for the encode thread. `put` is pickled by name."""

    def __init__(self, put: Callable[[str, bytes, str], bool], *, limit_s: float = SNAP_CHILD_LIMIT_S,
                 clock: Callable[[], float] = time.monotonic):
        self._put = put
        self.limit_s = float(limit_s)
        self._clock = clock
        self._proc = self._conn = None
        self._since: Optional[float] = None        # when the word being said now began (None: none is)
        self.losses = 0                            # ...in this day (`Publisher.start_day`)

    def say(self, *word) -> None:
        self._word(word, False)

    def ask(self, *word) -> dict:
        return self._word(word, True)

    def _word(self, word: tuple, answered: bool):
        self._since = self._clock()
        try:
            if self._conn is None:
                self._start()
            self._conn.send(word)
            if not answered:
                return None
            if not self._conn.poll(self.limit_s):
                raise TimeoutError(f"no answer in {self.limit_s:.0f}s")
            return self._conn.recv()
        except Exception as e:  # noqa: BLE001 - whatever it is, this child is done with
            self.losses += 1
            code = self._exit_code() if isinstance(e, (EOFError, OSError)) and not isinstance(e, TimeoutError) else None
            self.end()
            raise SnapChildLost(f"{word[0]}: {type(e).__name__}: {e}"[:160] + (f", exit code {code}" if code is not None else "")) from None
        finally:
            self._since = None

    def _start(self) -> None:
        import multiprocessing as mp
        ctx = mp.get_context("spawn")
        self._conn, there = ctx.Pipe()
        try:
            self._proc = ctx.Process(target=_snap_child, args=(there, self._put), daemon=True, name="minute-frames-snapshot")
            self._proc.start()
        finally:
            there.close()                          # (its own copy keeps it open: its end is then this pipe's end)

    def _exit_code(self) -> Optional[int]:
        """How it ended, for the log: a pipe that broke is a child that is ending or has."""
        try:
            self._proc.join(1)
            return self._proc.exitcode
        except Exception:  # noqa: BLE001 - never started
            return None

    def end_if_stuck(self) -> None:
        """A child that stopped reading holds the worker inside `send`, where no time limit reaches: ended from outside, the
        pipe breaks and the worker goes on (`SnapChildLost`)."""
        proc, since = self._proc, self._since      # (in this order: an old time never meets a new process)
        if since is not None and proc is not None and self._clock() - since > self.limit_s + 5:
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass

    def end(self) -> None:
        proc, conn = self._proc, self._conn
        self._proc = self._conn = None
        try:
            if conn is not None:
                conn.close()
            if proc is not None and proc.is_alive():
                proc.kill()
            if proc is not None and proc.pid is not None:
                proc.join(5)
        except Exception:  # noqa: BLE001
            pass


class _ChildWriter:
    """One state of the day at the child: the snapshot worker's writer (msnap.SnapWriter's place). The child hears of it
    with its first frame, so making one says nothing (`_snap_reset` runs on the loop)."""

    def __init__(self, child: SnapChild, *, day: int, epoch: int):
        self._child, self.day, self.epoch = child, day, epoch
        self._told = False

    def _say(self, *word) -> None:
        if not self._told:                         # (whatever comes first: the child still holds the state before this one)
            self._child.say("day", self.day, self.epoch)
            self._told = True
        self._child.say(*word)

    def add_frame(self, raw: bytes) -> None:
        self._say("frame", raw)

    def write(self, daily: dict, prefix: str, ident: int) -> dict:
        rows, first = iter(daily.items()), True
        while True:
            part = dict(itertools.islice(rows, SNAP_CHILD_DAILY))
            if not part and not first:
                break
            self._say("daily", first, part)
            first = False
        return self._child.ask("write", prefix, ident)


# ── the process's one publisher + its loop task ───────────────────────────────────

_publisher: Optional[Publisher] = None
_task: Optional[asyncio.Task] = None


_r2 = {"client": None}


def _r2_client():
    """The R2 client: the same DATA_SYNC_* credentials as every other R2 write, built HERE rather
    than through data_sync so stream-ingest's import closure (and its watch list) stays its own.
    Short timeouts: a frame is ~40-90 KB and a stuck upload must not hold the next minute."""
    if _r2["client"] is None:
        endpoint = os.environ.get("DATA_SYNC_ENDPOINT_URL")
        access = os.environ.get("DATA_SYNC_ACCESS_KEY")
        secret = os.environ.get("DATA_SYNC_SECRET_KEY")
        if not (endpoint and access and secret):
            return None
        import boto3
        from botocore.config import Config
        _r2["client"] = boto3.client(
            "s3", endpoint_url=endpoint, aws_access_key_id=access, aws_secret_access_key=secret,
            region_name=os.environ.get("DATA_SYNC_REGION", "auto"),
            config=Config(connect_timeout=5, read_timeout=20, retries={"max_attempts": 3, "mode": "standard"}))
    return _r2["client"]


def _bucket() -> Optional[str]:
    return os.environ.get("MINUTE_FRAMES_BUCKET") or os.environ.get("DATA_SYNC_BUCKET")


def _default_put(key: str, body: bytes, ctype: str) -> bool:
    cl, bucket = _r2_client(), _bucket()
    if cl is None or not bucket:
        return False
    extra = {"CacheControl": "no-store"} if key.endswith(".json") else {}
    cl.put_object(Bucket=bucket, Key=key, Body=body, ContentType=ctype, **extra)
    return True


def _default_delete(key: str) -> bool:
    cl, bucket = _r2_client(), _bucket()
    if cl is None or not bucket:
        return False
    cl.delete_object(Bucket=bucket, Key=key)
    return True


def _thread_spawn(fn: Callable[[], None]) -> None:
    """The day snapshot's rebuild and compression: a thread of their own, off the serving CPU."""
    threading.Thread(target=_cpu_pin.bg(fn), daemon=True, name="minute-frames-snapshot").start()


def _default_get(key: str) -> Optional[bytes]:
    cl, bucket = _r2_client(), _bucket()
    if cl is None or not bucket:
        return None
    try:
        return cl.get_object(Bucket=bucket, Key=key)["Body"].read()
    except Exception:  # noqa: BLE001 - a missing object is the normal first-boot case
        return None


def _socket_live() -> bool:
    from api.services import bar_stream
    return bool(bar_stream._running)


def _bar_arrived_ms() -> int:
    from api.services import bar_stream
    return bar_stream.arrived_ms()


def _worked_off_to_ms() -> int:
    """⛔ THE CLOCK A MINUTE IS JUDGED BY (2026-12-31, review by a76c). Under load bar_stream's frames wait in memory before they
    are worked off (READ FIRST there). By the wall clock a minute's grace then ends while its bars wait: 13.5 s behind, a frame
    called complete lacked half the tickers, and at 14 s "no burst" left a hole. By the moment up to which everything that
    arrived has been worked off, every minute is judged as if nothing had waited; its file is only that much later."""
    from api.services import bar_stream
    return bar_stream.worked_off_to_ms()


# ── the server's daily rows, read in a child process from the open ─────────────

SNAPSHOT_PATH = "/v2/snapshot/locale/us/markets/stocks/tickers"


def _daily_poll_s() -> float:
    return max(5.0, _env_float("MINUTE_FRAMES_DAILY_POLL_S", 30.0))


def snapshot_daily_rows(snapshot: dict, day: int) -> dict:
    """{sym: (o, h, l, c, v)} for `day` from a whole-market snapshot: bars-api's own parser
    (`bars_live_store.daily_rows_from_snapshot`), so these are the rows /api/bars?tf=D serves."""
    from api.services.snapshot_daily import daily_rows_from_snapshot   # (bars_live_store re-exports it: one parser)
    tickers = snapshot.get("tickers") or []
    # + the snapshot's prevDay close (FLAG_DAILY_PREV): the prior session's close on TODAY's basis, so a device can see
    # a split its seed does not know (the seed's last close is on the old basis) and refuse the row (review of PR 3.4)
    pc = {}
    for t in tickers:
        try:
            v = float(((t.get("prevDay") or {}).get("c")) or 0)
        except (TypeError, ValueError):
            v = 0.0
        sym = _vendor_app_symbol(t.get("ticker"))
        if sym and v > 0:
            pc[sym] = v
    return {r[0]: tuple(r[2:7]) + (pc.get(r[0]),) for r in daily_rows_from_snapshot(tickers, int(day))}


def poll_daily_once(now_s: Optional[float] = None) -> Optional[tuple]:
    """One snapshot read -> (day, {sym: row}) for TODAY (ET), or None outside [open, 20:00) or
    when today's regular session has not opened. ⛔ A holiday's (or a pre-open) snapshot `day` is
    the PRIOR session: dated today it would draw yesterday's candle twice (2026-09-04, 2026-09-11).
    The one rule is bars-api's (`massive._regular_session_has_opened_today`), asked, not restated."""
    day, seq = mf.seq_of_minute(int(time.time() if now_s is None else now_s) // 60)
    if seq < regular_open_seq(day):                 # before the open, or outside 04:00-20:00 (seq -1)
        return None
    from api.services import massive
    if not massive._regular_session_has_opened_today():
        return None
    from api.services import massive_adapter
    data = massive_adapter.get(SNAPSHOT_PATH, data_class="bars",
                               activity="minute_frame_publisher.daily").value or {}
    rows = snapshot_daily_rows(data, day)
    return (day, rows) if rows else None


def daily_changes(state: dict, got: Optional[tuple]) -> Optional[tuple]:
    """CHILD: (day, rows) -> (day, only the rows not yet handed over for that day), or None. Keeps
    the pipe (and the parent's unpickle, which holds ITS GIL) to the few hundred rows that move after
    hours instead of ~15k every poll; the first report of a day is every row."""
    if not got:
        return None
    day, rows = got
    if state.get("day") != day:
        state.clear()
        state.update(day=day, sent={})
    sent = state["sent"]
    changed = {sym: r for sym, r in rows.items() if sent.get(sym) != r}
    sent.update(changed)
    return (day, changed) if changed else None


def _daily_child(q, poll_s: float) -> None:
    """CHILD PROCESS: poll the snapshot during [open, 20:00) ET and hand (day, changed rows) to the parent. Every
    successful read is reported, an unchanged one as (day, {}): the parent's proof that its rows are CURRENT (C1)."""
    state: dict = {}
    while True:
        try:
            got = poll_daily_once()
            if got:
                q.put(daily_changes(state, got) or (got[0], {}))
        except Exception as e:  # noqa: BLE001
            try:
                q.put(("err", str(e)[:200]))
            except Exception:  # noqa: BLE001
                pass
        time.sleep(poll_s)


def _session_opened_today() -> bool:
    """Is a daily report expected now? bars-api's own rule, asked, not restated (the child's poll asks it too)."""
    from api.services import massive
    return bool(massive._regular_session_has_opened_today())


#: what `DailyFeed(day)` answers when its rows may be frozen (C1): the publisher marks the frame FLAG_DAILY_STALE
DAILY_STALE = object()
#: rows are current while the child's newest good report is younger than two polls plus this (seconds)
DAILY_STALE_SLACK_S = 15.0
#: a child that died, or has not reported for this many polls, is replaced (at most once a minute)
DAILY_RESTART_POLLS = 4


class DailyFeed:
    """Today's server daily rows as the child process reports them (changes merged into the day's
    rows); `feed(day)` -> {sym: row} for that day, None, or DAILY_STALE.

    C1 (review of PR 3.4): a dead child, or vendor reads that kept failing, left the last rows in place and every
    device kept painting them as today's live D bar. Now the rows are CURRENT only while the child's newest good
    report is younger than two polls plus DAILY_STALE_SLACK_S; after that the feed answers DAILY_STALE (the
    publisher flags the frame, devices stop trusting their rows), and a child that died or has been silent for
    DAILY_RESTART_POLLS polls is replaced (supervised from the encode thread, at most once a minute). A new
    child's first report is every row, so trust comes back with a full set.

    F1 (review of PR 3.4): supervision runs ONLY when a report is expected, i.e. today's regular session has
    opened (`massive._regular_session_has_opened_today`, the very rule the child's poll asks). On a weekend or a
    holiday the publisher still builds a frame every minute and asks the feed, the child correctly reports
    nothing, and a supervisor that did not ask this killed and re-spawned it (a full api import) every minute,
    ~630 times a day. Silence is measured from the newest of the last report, the start and the last restart, so a
    fresh child always gets DAILY_RESTART_POLLS polls before it can be judged silent. Each child gets its own queue
    and listener: terminate() on a child that holds a shared queue's write lock could wedge every later child."""

    def __init__(self, start_child: bool = True, poll_s: Optional[float] = None, clock=time.monotonic,
                 report_expected: Optional[Callable[[], bool]] = None):
        self._latest: Optional[tuple] = None
        self.counts = {"reports": 0, "errors": 0, "restarts": 0}
        self.poll_s = float(poll_s or _daily_poll_s())
        self._clock = clock
        self._fresh_at: Optional[float] = None
        self._started_at = clock()
        self._restarted_at = -1e18
        self._proc = None
        self._report_expected = report_expected or _session_opened_today
        if start_child:
            import multiprocessing as mp
            self._ctx = mp.get_context("spawn")
            self._start_child()

    def _start_child(self) -> None:
        import threading
        q = self._ctx.Queue()                       # its OWN queue (see the class docstring)
        self._proc = self._ctx.Process(target=_daily_child, args=(q, self.poll_s), daemon=True,
                                       name="minute-frames-daily")
        self._proc.start()
        threading.Thread(target=_cpu_pin.bg(self._listen), args=(q,), daemon=True, name="minute-frames-daily-listener").start()

    def _supervise(self) -> None:
        """Replace a dead or silent child (never more than once a minute)."""
        if self._proc is None:
            return
        try:
            expected = bool(self._report_expected())
        except Exception:  # noqa: BLE001 - cannot tell: never restart on a guess
            expected = False
        dead = not self._proc.is_alive()
        if not expected and not dead:
            return                                   # a weekend / holiday / pre-open: silence is correct
        now = self._clock()
        silent_since = max(t for t in (self._fresh_at, self._started_at, self._restarted_at) if t is not None)
        if not (dead or now - silent_since > DAILY_RESTART_POLLS * self.poll_s) or now - self._restarted_at < 60:
            return
        try:
            if not dead:
                self._proc.terminate()
        except Exception:  # noqa: BLE001
            pass
        self._restarted_at = now
        self.counts["restarts"] += 1
        try:
            self._start_child()
        except Exception as e:  # noqa: BLE001 - a child that will not start leaves the feed stale, never wrong
            _log.warning("[minute-frames] daily child restart failed: %s", e)

    def _listen(self, q) -> None:
        while True:
            try:
                self.report(q.get())
            except Exception:  # noqa: BLE001
                time.sleep(1)

    def report(self, msg) -> None:
        if isinstance(msg, tuple) and len(msg) == 2 and msg[0] != "err" and isinstance(msg[1], dict):
            day, latest = int(msg[0]), self._latest
            # copy, then swap: the encode thread may be iterating the dict it was handed
            rows = dict(latest[1]) if latest is not None and latest[0] == day else {}
            rows.update(msg[1])
            self._latest = (day, rows)
            self._fresh_at = self._clock()
            self.counts["reports"] += 1
        else:
            self.counts["errors"] += 1

    def __call__(self, day: int):
        self._supervise()
        latest = self._latest
        if latest is None or latest[0] != int(day):
            return None
        if self._fresh_at is None or self._clock() - self._fresh_at > 2 * self.poll_s + DAILY_STALE_SLACK_S:
            return DAILY_STALE
        return latest[1]


def publisher() -> Publisher:
    global _publisher
    if _publisher is None:
        daily = None
        if _with_daily():
            try:
                daily = DailyFeed()
            except Exception as e:  # noqa: BLE001 - no daily section, the frames go on
                _log.warning("[minute-frames] daily feed did not start: %s", e)
        _publisher = Publisher(put=_default_put, get=_default_get, live=_socket_live, daily=daily,
                               worked_off_ms=_worked_off_to_ms, arrived_ms=_bar_arrived_ms,
                               repair=spawn_repair if _repair_on() else None,
                               snapshot=_snapshot_on(), snap_spawn=_thread_spawn, delete=_default_delete)
        if _snapshot_on() and _snap_child_on():
            _publisher.snap_child = SnapChild(_default_put)
    return _publisher


def on_am(sym: str, bar: dict) -> None:
    p = _publisher
    if p is not None:
        p.on_am(sym, bar)


def note_connected() -> None:
    if _publisher is not None:
        _publisher.note_connected()


async def _run(p: Publisher) -> None:
    while True:
        await asyncio.sleep(p.next_wait_s())
        try:
            day = p.day_needed()
            if day is not None:
                p.start_day(await asyncio.to_thread(p.load_day, day))
            built = p.tick()
            if built or p._enc or p._early or p._patch_inbox or p._snap_done:
                await asyncio.to_thread(p.encode_pending)
            if p.uploads:
                await asyncio.to_thread(p.flush_uploads)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 - the publisher must never take the reader down
            _log.warning("[minute-frames] tick failed: %s", e)


def start(loop: asyncio.AbstractEventLoop) -> bool:
    """Start the publisher on the reader's loop (idempotent; a no-op while the flag is off)."""
    global _task
    if not enabled():
        return False
    p = publisher()
    if _task is None or _task.done():
        _task = loop.create_task(_run(p))
        _log.info("[minute-frames] publisher started (epoch %d, prefix %s)", p.epoch, p.prefix)
    return True


def status() -> dict:
    if _publisher is None:
        return {"enabled": enabled(), "running": False}
    return {**_publisher.status(), "running": _task is not None and not _task.done()}


def _reset_for_tests() -> None:
    global _publisher, _task
    _publisher = None
    _task = None
    _r2["client"] = None
    set_interest(None)
