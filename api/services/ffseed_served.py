"""ONE SOURCE, stage 1 (2026-12-28): the main device packs carry the rows bars-api SERVES.

One switch, read once per build on the worker: FFSEED_SERVED = "0" (the default: nothing here runs, the build is
byte for byte what it was) | "dry" (everything below runs and is logged, the published packs do not change by one
byte) | "1" (the packs are published with the server's rows).

WHY (C:/uct-runs/builders/one-source/DESIGN.md and PARITY.md, measured 2026-12-28). A device paints its pack first and
the server's answer second; a closed bar that differs between the two is a candle that redraws. The packs are read from
the WORKER's store and `/api/bars` answers from BARS-API's, and the two stores differ on about 3.9 million packed
closed bars (in the main packs a daily record holds a differing bar for 52% of symbols, a 30m or 60m record for 43%).
The W / M packs have been built from the rows bars-api serves since 2026-12-10 (`wm_served`) and differ about 100 times
less often. This does the same for the main packs' regular session, at 1 / 5 / 15 / 30 / 60 and the daily tail.

WHAT. The build makes each main pack exactly as before (`ffseed.build_tf`, every gate and proof unchanged). Then, for
that pack alone (`Run.apply`, called by `ffseed._build_loop` on the nightly path only: `ffseed.build_and_publish`):
  1. THE READS. Each symbol's rows are read through the public door members use, `/api/bars/{sym}`, with the read a
     chart draws its regular-session view from (`url_for`: intraday `bars=1199&rth_rows=1000`, the daily `bars=600`,
     by its date: below), with no cookie and no login. They begin when the build begins and run beside it, the pack
     where the most bars differ first (READ_ORDER: 60m, D, 30m, 15m, 5m, 1m), the most traded symbols first.
  2. THE RECORD. The server's rows are cut the way the pack's are (`ffseed.select_window`: sessions up to the as-of one,
     the regular session, the newest `depth`). The daily tail is joined to the worker's deeper rows by the client's own
     seam rule (`ffseed.join_daily`'s: the rows older than the tail's first day, the two closes on that day within 2%).
  3. TAKEN ONLY WHEN EVERY CHECK HOLDS (`judge_intraday`, `judge_daily`), else the worker's own record stays exactly as
     it is and the reason is counted (the log line names each):
       newest       the server's newest bar is not the worker's newest bar (a stale or a later answer)
       short        the server's rows do not reach as far back (unless both hold the full depth)
       lacks_bar    the server lacks a bar the worker's record holds inside its span: no bar ever leaves a pack here
       whole_claim  the worker's record is named WHOLE (`whole`, `rth_whole`, `series_from`) and the server's rows start
                    elsewhere: the claim was proven for the worker's rows alone
       basis        the two newest closes differ by more than 0.5% (another split or dividend basis)
       split        the server's intraday rows show a declared split unapplied (`ffseed.unapplied_splits`, the guard the
                    worker's rows pass)
       seam         (daily) the worker holds no row on the tail's first day, or the two closes there differ by over 2%
       unencodable  the pack format cannot hold a value bit for bit, or it is past the store's grain
       fewer_bars   (a last guard: the judges allow none) the record would hold fewer bars than the worker's
       known_wrong  the record would hold a bar the known-wrong list names in its wrong form (`ffseed_known_wrong`:
                    the packs' own corrections, and the vendor's 22 bad prints by minute): a listed bar never reaches
                    a device from the server's store either (review H3)
       stale        every answer was marked stale (below): bars-api was still refreshing the series behind it
       not_final    (daily, review M3) bars-api has not said its daily of the session is the vendor's final bar (the
                    mark the evening D waits for: `daily_final`), or this answer was read before it said so. On a
                    trading night the server's daily still holds the 20:00 volume until its final pass has run; taken
                    then, the newest daily candle would repaint the next morning
       no_rows / warming / refused / not_public / http / edge / unread / market_hours / door_failing / error: no
                    usable answer
     A pack never loses a symbol, and never a bar, because of this module.
  4. THE CHECK BEFORE PUBLISH, two parts (review H4), both on the FINAL pack bytes; either failing refuses that pack's
     served records: the worker's own pack is published, as before, and an ERROR is logged.
       a. EVERY replaced record is decoded from the final bytes, as a device decodes it, and must be exactly the rows
          that were judged (`_decode_fault`: all of them, no network; a fault of the splice or the encoding).
       b. A seeded sample of the REPLACED records (CHECK_SAMPLE = 299, every one when there are fewer: a fault in 1% of
          a pack's replaced records is met with probability 1 - 0.99^299 = 95%) is read AGAIN (`Run._check`) and each
          record compared with the answer's RAW rows, bar by bar on `t` (`raw_fault`): not through this module's own
          cut or encoding, so a fault there is seen. A difference on a symbol whose `history_rev` did not move
          refuses; one whose `history_rev` moved is counted (`moved`: the server rewrote it between the two reads);
          more than half the sample moved, or more than a quarter unreadable, refuses too. Cost: 299 reads a pack, 60 s
          at 5 a second (100 s at 3), about 6 minutes for the six packs; they go ahead of the queued reads
          (`Reader.front`). The daily's check has two rules of its own (THE DAILY IS READ BY ITS DATE).
  5. Nothing is written to either bar store. On disk: one small sidecar a published pack (THE KEEP, below).
  6. THE ONE WRITER STANDS DOWN FOR A PACK PUBLISHED HERE (review H1). The manifest entry of a pack with replaced
     records carries `served: {records, replaced, of}`; `one_writer` then publishes none of the worker's rows for that
     pack's symbols and carries no changed day from a difference with it (the build before, or the undo build after):
     bars-api, with ONE_WRITER_INSTALL=1, would write them over its own rows. In code, on the build's own record: it
     holds through a restart and whatever a variable says.
  7. WHAT THE PACK RECONCILE NO LONGER SEES (review M5). `pack_reconcile` compares the PUBLISHED packs with bars-api's
     store and has the vendor arbitrate each difference, correcting bars-api where it is the wrong one. A record taken
     here equals that store, so its bars are never flagged again. What still puts bars-api right for them is on
     bars-api alone: the night's settle (the as-of session), the daily settle (the daily), and the vendor check
     (`bars_vendor_check`: every stored 5m / 15m / 30m / 60m bar of its span against Massive's own; BARS_VENDOR_CHECK
     must be 1 for it to write). Each pack's line counts the bars it replaced that differ from the worker's row
     (`differs_from_worker`: `asof_session`, `older`): the bars that went to arbitration before. A night where `older`
     does not fall while BARS_VENDOR_CHECK is dry says nothing is correcting them. Kept records, the ext packs and
     the extended-hours packs are compared and arbitrated as before.

THE DAILY IS READ BY ITS DATE (2026-12-29): `/api/bars/<sym>?tf=D&bars=600&to=<the as-of session>`.
Asked with no date at night, bars-api answers its stored daily rows marked stale and asks the vendor for the newest days
behind the answer (98 of 100 symbols, 05:47Z): never taken, read again 2 s and 32 s later, 2.8 reads and a vendor call or
more for each record. With the date it answers the same stored rows with no vendor behind them, never marked: one read
(`bars_fetch._get_bars_to_response`; both answers are formatted by the one `_fmt_sqlite_bars`).
  * THE CHECK BEFORE PUBLISH asks the first CHECK_LIVE of its sample as the chart does, with no date: what the dated
    answers say must be what a chart is served. The others are asked by the date (299 undated reads inside a minute would
    be 299 vendor calls).
  * THE AS-OF BAR'S VOLUME MAY MOVE (`asof_volume_moved`, ASOF_VOL_TOL). The vendor still corrects that one number during
    the night, bars-api rewrites it behind the next undated read of the symbol, and no revision says so: 5 of 100 daily
    series between 05:47Z and 10:01Z, by 1 to 156 shares. A sampled record that differs in it alone, by 0.5% at most, is
    counted (`moved`, `asof_volume`). Held against the pack, one of them in 299 refused the whole daily, on nearly every
    trading night. A price, an older bar, a larger move still refuse.

THE KEEP (review H2): A REBUILD OF A PUBLISHED SESSION KEEPS THE RECORDS IT CAN PROVE UNCHANGED.
Every rebuild (the pre-open pass at 01:30 ET, a gated retry, a forced rebuild) started its reads from zero, with less
time than they need: the records taken at night went back to the worker's rows before the open. So:
  * THE SIDECAR. A pack published here (`1`) leaves `<DATA_DIR>/ffseed_cache/<build>/<tf>.served.json` beside the
    worker's own copy of that pack (`ffseed._cache_pack`): for each intraday record that is the server's rows, the
    `history_rev` and `history_epoch` its answer stated; and what the step cost (`step_s`). It lives and dies with that
    build's cache folder (`ffseed._prune_cache`), survives a restart, and is never read for another build than the one
    the PUBLISHED manifest names, whose pack must match that manifest's sha256. Missing, unreadable, another build's:
    no keep, every record is read in full as before, and the line says so.
  * THE CONFIRMATION. In a rebuild of that session, a record the sidecar lists is not read in full: ONE short read
    (`?tf=..&bars=<CONFIRM_BARS>`: the newest rows, with the answer's `history_rev`) confirms it. It is UNCHANGED when
    the revision and the epoch are the sidecar's AND every row of the answer after `newest bar - 8 h` equals the kept
    record's (`unchanged`). That is the store's own rule for a client (docs/architecture/bar-contract.md, held by a
    property test): `history_rev` covers every row at or below `stored tail - 8 h`, and the rows above it are read
    again. A confirmed record is the kept pack's record, row for row, and still passes every judge against the NEW
    worker record. A record that MOVED (another revision, a row of the tail, an answer that does not reach back) is
    read in full at once, as any record; one not confirmed by its pack's turn keeps the worker's.
    THE DAILY is never kept: no revision covers the served daily rows, so it is read in full in every build.
  * BEGUN AT 00:30 ET, AN HOUR AHEAD OF THE PRE-OPEN PASS (`confirm_tick`, CONFIRM_LEAD_S, 2026-12-29), on a thread of
    its own: the builder loop is inside the night's 1m pass then. The pass finds the confirmations begun and lets them go
    on (`confirm_begin`, from `ffseed_preopen.run`: it begins them itself when they are not, before a closed day always),
    and the build it makes afterwards takes them over (`begin`). WHY. The six main packs of a trading night need about
    27,000 reads (3,640 symbols each; three intraday records in ten have moved by then and are read again in full). At
    the 3 a second of the sweep's window, from 01:30 ET, about 12,000 are made before the pass's build hands its first
    packs over: the 5m, the 15m and the daily land, and the 30m, the 60m and the 1m would go back to the worker's rows on
    every trading morning. The hour before that window is read at the night's 5 a second: all six are in, with a quarter of
    an hour to spare, and the 5m, the 15m and the daily still are when the pace is halved at the first read (the tests'
    G18, on the clock of the pass's publishes). No more reads than before, none of them a vendor call; the time a record
    has to move between its confirmation and the open is an hour longer.
    IN THE PASS'S OWN ORDER (ORDER_CONFIRM): 5m, 15m, the daily, then `e5`, `e15`, `e60`, then 30m, 60m, `e30`, 1m, `e1`:
    that build hands its packs over in the order 1, 5, 15, 30, 60, D, and the night's order (the daily, 60, 30, 15, 5, 1)
    is the reverse. With the `e` packs named too (43,440 records), at 3 a second, the 30m, the 60m, the 1m and `e30` are
    the worker's again, and each pack's `keep` says so: FFSEED_SERVED_PREOPEN_PACE at 6 (`preopen_pace`: PACE_MAX at
    most), or a lead of 90 minutes, brings in all but the main 1m. A PACK WHOSE TURN IS OVER GIVES THE QUEUE UP
    (`Run._turn_over`): its reads not made yet are not made, nor are those of the `e` packs of its series when it did not
    take the server's rows. A symbol the night's pack did not hold is read with its own pack's (`Reader.add`), not behind
    every other pack's.
  * A DEADLINE PASSED IN (`room_s`). The pre-open pass hands the build the seconds this step may ADD to it: what is
    left before the extended-hours packs must begin their own publish, beyond the main publish's reserve. Every second
    the step spends on the build's thread counts against it (the wait, the check, its own work); a pack whose step
    would not fit is left the worker's whole, and said. No pack waits into what the packs after it still need: each
    one's own work AND its check before publish (`Run._cost`: the daily, last and never kept, reads a full sample
    again; review K1 of #6716). `ffseed_preopen.reserve_s` holds FFSEED_SERVED_PREOPEN_S
    (default 600) for it while the switch is not off, so the extended-hours packs never lose their publish to this
    step, in any mode.
  * THE CHECK of a kept record is its confirmation (every one of them, not a sample); the sample before publish is
    drawn from the records read in full in this build. When that sample cannot be read in time, those records go back
    to the worker's and the kept ones stay.
Each pack's line: `keep: {from, listed, carried, moved, reread, unconfirmed}`.

CONTAINMENT (the design's table "What can go wrong with (b1)", each a rule here and a test in tests/test_ffseed_served.py):
  * retry with back-off: a 429, a 5xx, a network error, or a 401 / 403 (the edge asked WEB, which refuses a read with no
    session: bars-api was slow or restarting) pauses EVERY read (5, 15, 45 s, a Retry-After honoured to 120 s) and the
    read is tried again, 4 times at most. A 200 that the tier did not answer (`X-Bars-Edge` other than `tier`: web's
    store, whose `history_rev` is not comparable) is never taken. Six failures inside ten minutes halve the pace and
    rest 120 s; the third such burst ends the reads for this build.
  * pacing: 5 reads a second, 3 between 06:30Z and 08:30Z (the cloud rig's nightly sweep), under its own User-Agent;
    an answer slower than 2 s rests every read 30 s, 120 s when it is the second inside three minutes (the edge hedges
    to web at 2.5 s and opens a 5 s window on members' reads). The pre-open pass's run has ONE rate of its own for
    that window (FFSEED_SERVED_PREOPEN_PACE, default 3, never above PACE_MAX = 8 in code): above 3 its rests grow in
    proportion, above 5 its reads in flight do (`in_flight`). Each run's reads are counted in one line at its end
    (`reads:`: GETs, and per pack asked / landed / not landed / dropped, the seconds, the rate).
  * never in market hours (14:30 to 21:00Z on a weekday, or the regular session of a trading day): no read is made and
    every record keeps the worker's.
  * an answer the server marks stale (`Server-Timing: bars;desc="stale-swr"`: the stored rows, a refresh running behind
    them that may rewrite the newest bars) is NEVER taken (review M1). It is read again after 2 s, and once more 30 s
    after that; the first answer that is not marked stale is the one used, and a record whose third answer is still
    marked keeps the worker's (`stale`).
  * the budget (FFSEED_SERVED_BUDGET_S, default 1200): the longest this step may ADD to a build in all. Every second
    it spends on the build's thread counts against it (review M7): the wait for a pack's reads, the check before
    publish (60 to 100 s a pack), its own work. The build waits for one pack only when its reads can land inside what
    is left; a record not read by its pack's turn keeps the worker's.
  * a pack read in part (UNREAD_MAX; review P2 of #6773): one of a timeframe the one writer aligns bars-api to (5 / 15 /
    30 / 60, main and ext; its switch on) with over a tenth of its records unread at its turn keeps the worker's rows
    WHOLE. A single replaced record would make the one writer stand down for every symbol of the pack, and nothing would
    align bars-api to the records that stayed the worker's.

COST. One pack's reads are its symbols / the pace (3,620 / 5 a second: 12 min), and the six packs' reads end about 73
min after the build begins. The build's own packs are ready sooner, so the manifest waits (the budget), and what a build
does not read in time is the worker's record again. The reads are the public door's ordinary first reads: 12 to 190 ms
of bars-api's time each.

UNDO. FFSEED_SERVED=0 and one forced rebuild (FFSEED_FORCE_ASOF): devices take the delta within 25 minutes.

THE EXT PACKS (slice A, 2026-12-28; DESIGN.md section 12). The ext list's REGULAR packs (`ffseed/<build>/ext/<tf>.ffs`)
go through the same `build_tf`, so the same step takes the server's rows for them, by the same rules and the same check
before publish. FFSEED_SERVED_PACKS says which packs a build takes: `main` (the default: stage 1 alone), `ext` (all six
ext packs), `ext/<tf>` (one of them); FFSEED_SERVED_TFS still narrows the timeframes of both. A pack is keyed `<tf>`
(main) or `ext/<tf>`. The main packs are read first, then the ext packs, each family where the most bars differ first.
  * NOTHING OF AN EXT PACK IS CARRIED BETWEEN BUILDS. Every record an ext pack takes was read during THAT build and
    checked before the pack is uploaded (THE KEEP, above, is the main packs' alone: the worker keeps no copy of an ext
    pack to keep from). An ext pack the list does not name, or whose reads did not land, is the worker's own rows,
    and its line says so (`not read in this build`, `unread`).
  * THE FULL PASS. All of main + ext is about 79,000 reads: 4.4 hours at 5 a second. That is a forced rebuild on a
    closed night with FFSEED_SERVED_BUDGET_S above it.
  * THE DRY PASS THAT PUBLISHES NOTHING (`pass_due`, `run_pass`; FFSEED_SERVED_PASS=<session>[#token] on the worker).
    A forced rebuild publishes a new build, and every open device then downloads the ext packs whole (322 MB: they have
    no delta). So the dry count of the ext packs is one LOCAL build of the published session, by the builder loop on a
    closed day: every pack is built and judged exactly as the nightly path does it, every line is logged, and nothing
    is uploaded, named or pruned (the build's own history asks run as in any build: `ffseed.ask_history`). Once per
    value of the variable (recorded BEFORE the work). It is its OWN switch: it reads whatever FFSEED_SERVED says.
    IN STAGES (`run_pass`): the main packs, then the `e` packs (built locally too, judged beside what the main stage
    would have published), then the ext packs, those FFSEED_SERVED_PACKS names; each stage's verdicts are logged when
    it ends, so the main packs' are read about 90 minutes in, the `e` packs' an hour later, and the ext packs' last.
    ⛔ THE PASS HOLDS THE BUILDER LOOP'S TURN (review M6b): no build, pre-open pass or held build's release runs
    beside it. So it is begun only when none of them is due or waiting (`pass_room`: a held rebuild, the
    extended-hours packs of the published session, the pre-open pass) and its reads END `PASS_MARGIN_S` before the
    next of them is due (the pre-open pass's start, the next session's 04:00 ET, the next market hours); with less
    than `PASS_MIN_S` of room (5 hours) it is not begun, and its value is not spent: it runs on a closed day, after
    that day's pre-open pass. The share steps and the 1m top-up, which hold no deadline of their
    own, wait for it. With the vendor-fetch share above 5% the pace halves once: all of main + ext is then about 9
    hours, not 4.4 (in stages it halves for the ext packs alone: about 7.5). The `e` packs add about an hour.
  * THE DOOR. FFSEED_SERVED_DOOR=direct reads bars-api's own address (RAILWAY_SERVICE_BARS_API_URL, with the service
    bearer the tier's origin gate knows): the same route and store, no edge, so a slow read can no longer send an edge
    location's member reads to web for 5 seconds. Default: the public door, as stage 1. A 401 / 403 there is the
    bearer refused: a failed try like any other (back-off, the breaker), never "not public" (review M6a).
  * FETCHES. An answer bars-api had to ask the vendor for (FETCH_LAYERS) is counted; more than 5% of them in 200
    answers halves the pace, once (a cold thin name's read is a first visit: it can make bars-api fetch and write).
    Measured 2026-12-28 on 40 ext symbols x 6 timeframes: 23 of 278 answers were such fetches (8%), 68 were the
    stored rows with a background vendor delta behind them (`stale-swr`, 24%), 187 plain store reads; in the main
    packs' sample 0 and 3 of 542.

THE EXTENDED-HOURS PACKS OF THE MAIN SYMBOLS (the `e` packs: `ffseed_eth`, `ffseed/eth/<build>/<tf>.ffs`; 2026-12-29).
Extended hours is the account default, so an intraday chart paints from the `e` copy first, not from the main pack:
with the main packs alone, the charts most members look at still drew the worker's rows. FFSEED_SERVED_PACKS names them
`eth` (all five) or `eth/<tf>`; a pack is keyed `eth/<tf>`. The `y` packs (the ext list's extended copies) are not
taken: they stay the worker's rows.
  * A TAKEN RECORD IS THE CHART'S OWN FIRST PAGE: the very answer of the request an extended-hours chart makes first,
    `/api/bars/<sym>?tf=<tf>&bars=960&session=eth` at 1 / 5 / 15 / 30 and `bars=600&session=eth` at 60 (ETH_PAGE:
    app/src/utils/barsBackfill.js `EXT_FIRST_PAGE`, `firstPaintBarsFor`; data/barStore/barsUrl.js). At 60 that answer
    is the server's OWN extended hours (clock hours it resamples from its 15m rows on read:
    `routers/bars._serve_eth_hourly`), so no hour here is this module's computation. One GET a record: five packs of
    the 3,620 main symbols are about 17,900 reads, 60 minutes at 5 a second.
  * NOT CUT AT THE JUNK FLOOR. bars-api cuts nothing when it serves extended-hours rows, so that page is what a member
    sees from the server today, rows of sessions before FFSEED_ETH_FLOOR included; a taken record changes no bar a
    member sees. It is cut only after the as-of session (`ffseed_eth._last_rows`) and holds no row beyond the page:
    below it a chart draws the lake, as today. A record that stays the worker's keeps the worker's floor, and the
    pack's line says so (`kept_from_worker`). A pack whose depth is under the page takes nothing.
  * THE RULES (`judge_eth`): the worker's record is the reference for the newest bar, a bar the page lacks, a
    whole-series claim, the basis, an unapplied split. The worker's record is floored and the page is not, so the page
    may begin before or after it: only a page that is NOT full and still begins after the worker's record is `short`.
    Then, as for every pack: the known-wrong list, the decode of every replaced record, the second read of a sample
    (the same request; every bar of that answer up to the record's newest must be in the record), the budget, the
    market-hours stop, the stale rule.
  * WHEN THEY ARE READ. The extended packs are built after the main publish, by the same loop. Their reads are queued
    with the main build's own when it begins (`_begin`: `ffseed_eth.universe`); the main build's `close` does not end
    them (PARKED, at most `PARK_S`), and the extended publish takes them over (`eth_step`, called by
    `ffseed_eth.publish` before its uploads: the delta clock does not count the step). A publish no main build
    precedes (a 1m rebuild) begins its own. The step has a budget of its own, of the same size
    (FFSEED_SERVED_BUDGET_S), and the room its caller passes: what is left of the session's quiet gap beyond the
    uploads. While it waits, the builder loop's thread does nothing else (its next turn, the pre-open pass, the one
    writer's extended publish, the share steps): at most the smaller of that budget and that room.
  * THE ORDER (`order`; decided 2026-12-28; every night alike since review T2 of #6748, 12-29): the main DAILY first
    (every member's D chart paints from it), the main intraday packs, the ext list's daily where a build names it (the
    main build waits for it too), then the `e` packs 60 / 30 / 15 / 5 / 1, then the other ext packs. An `e` pack is taken only beside its main pack (THE PAIRING, below), so reading it first helps on
    no night: it only delays the reads it depends on. The pre-open pass's confirmations have their own order
    (ORDER_CONFIRM: THE KEEP, above). FFSEED_SERVED_ORDER, when set, replaces both; no night needs it. Under a
    budget, and before an open, what is read first carries the server's rows and the rest falls back to the
    worker's rows; each build's last line says so per pack: `got: {server, confirmed, back_to_worker}`, with
    `all_read` for the build.
  * THE KEEP holds here too: a pack published with the server's rows leaves the worker a copy and a sidecar
    (`<DATA_DIR>/ffseed_eth_cache/<build>/`); a rebuild of that session (the pre-open republish, a rebuild after the
    main packs') confirms each kept record and keeps the ones that have not moved. The confirmation of a 60m record
    compares the hours of the last NINE hours: an hour is made of quarters, and the newest of them that no revision
    covers may lie in the hour before the eight-hour mark.
  * THE PAIRING (`unpaired`, 2026-12-29): an `e` pack is taken only beside a main pack of its series (5, 15, 30; the
    60m's is the 15m) that carries the server's rows in the main build it follows. Named without it inside the budget,
    the `e` pack stays the worker's, says why, and its reads are not begun: otherwise the one writer would align
    bars-api to the worker's rows of that series UNDER a pack made of bars-api's own, or (with the main object standing
    down for it) nothing would align that series at all.
  * THE ONE WRITER STANDS DOWN for them (`one_writer.publish_eth`): the worker's rows of a symbol whose `e` pack carries
    the server's rows are in no extended object, so bars-api never installs them over the rows the pack was made of.
  * DRY (FFSEED_SERVED=dry) runs every step and line of the above at each extended publish and publishes the worker's
    packs. The dry pass that publishes nothing (`run_pass`) builds and judges these packs in its second stage.
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import logging
import math
import os
import random
import re
import threading
import time
import urllib.parse
import weakref
from array import array
from collections import deque
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
from api.services import ffseed_format as fmt

log = logging.getLogger(__name__)

ENV = "FFSEED_SERVED"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
SERVED_MODE_FLAGS = {"FFSEED_SERVED": ("0", ("0", "dry", "1"))}

#: the packs this module knows how to take the server's rows for (FFSEED_SERVED_TFS narrows it: "D" is the daily alone)
SUPPORTED_TFS = ("1", "5", "15", "30", "60", "D")
#: the public door (FFSEED_SERVED_BASE overrides: a test, never a member's or a private origin)
BASE = "https://uctintelligence.com"
#: its own name in the edge's and bars-api's logs
USER_AGENT = "uct-ffseed-served/1 (worker pack build; closed bars; unauthenticated)"
#: the chart's first reads: the daily tail (`ffseed.FIRST_PAINT_READ["D"]`), and a regular-hours intraday read asked in
#: DRAWN rows (bars_rth_window: the stored rows back to RTH_ROWS regular-session rows, else `bars` as asked)
DAILY_BARS = 600
INTRADAY_BARS = 1199
RTH_ROWS = 1000

#: THE ORDER THE PACKS ARE READ IN: where the most bars differ first (PARITY.md T1, main packs: 60m 146,318 differing
#: bars, D 91,132, 30m 53,271, 5m 15,229, 15m 14,251, 1m 10,461), not the order the build consumes them in (1 5 15 30
#: 60 D). The six packs' reads take about 84 minutes and the build's packs are ready in about 20, so under a budget the
#: reads that land in time must be the ones that remove the most repaints; a pack whose reads cannot land inside what
#: is left of the budget is not waited for at all (`Run.apply`).
READ_ORDER = ("60", "D", "30", "15", "5", "1")
PACE = 5.0                          # reads a second (FFSEED_SERVED_PACE can only lower it)
PACE_OVERLAP = 3.0                  # ...between OVERLAP_UTC (the cloud rig's nightly sweep and its calibration)
OVERLAP_UTC = (6 * 60 + 30, 8 * 60 + 30)
PACE_FLOOR = 1.0                    # the slowest a failing door is read at
#: THE PRE-OPEN PASS'S RATE HAS A CEILING IN CODE (`preopen_pace`, FFSEED_SERVED_PREOPEN_PACE; decided 2026-12-29): no
#: value of the setting reads faster than this. The default is PACE_OVERLAP: the pass reads beside the nightly sweep.
PACE_MAX = 8.0
THREADS = 4                         # reads in flight at PACE (`in_flight`: more only for a rate above it)
ATTEMPTS = 4                        # tries of one read
BACKOFF_S = (5.0, 15.0, 45.0)       # the pause of EVERY read after a failed try
RETRY_AFTER_MAX_S = 120.0
BARE_401_RETRY_S = 5.0              # a 401 / 403 with no edge stamp is tried once more (then: not public)
SLOW_S = 2.0                        # an answer slower than this...
SLOW_REST_S = 30.0                  # ...rests every read this long,
SLOW_AGAIN_REST_S = 120.0           # ...and this long when it is the second one
SLOW_AGAIN_WITHIN_S = 180.0         # ...inside this window
VENDOR_SLOW_MAX_S = 10.0            # the most FFSEED_SERVED_VENDOR_SLOW_S can say (`vendor_slow_s`)
BREAKER_FAILS = 6                   # failed tries
BREAKER_WINDOW_S = 600.0            # ...inside this window: the pace halves and every read rests BREAKER_REST_S
BREAKER_REST_S = 120.0
BREAKER_TRIPS = 3                   # the third burst ends the reads of this build
STALE_REREAD_S = 2.0                # a stale-marked answer is read again this much later,
STALE_LATER_S = 30.0                # ...and once more this much after that (then the record keeps the worker's)
STALE_REREADS_S = (STALE_REREAD_S, STALE_LATER_S)
FRONT_POLL_S = 0.05                 # how often a queued read looks again while a caller's reads go ahead of it
#: THE KEEP (the module doc). A job is a full read, or the short read that confirms a kept record.
FULL, CONFIRM = "full", "confirm"
#: the store's mutable window: a row within this of the series' tail may change with no move of `history_rev`
#: (`bars_sqlite.CLIENT_MUTABLE_WINDOW_S`: the client's contract value; the server's own is never wider)
KEEP_WINDOW_S = 8 * 3600
#: rows a confirmation asks for: the 8 hours before a record's newest bar, the 4 hours of post-market after it and the
#: 5.5 hours of the next pre-market, with room; an answer that does not reach back that far confirms nothing
CONFIRM_BARS = {"1": 1150, "5": 256, "15": 96, "30": 56, "60": 32}
#: what one pack's step costs the build's thread when nothing has measured it (seconds): the night's own `step_s`,
#: from the sidecar, replaces it
STEP_S = {"D": 180.0}
STEP_S_OTHER = 45.0
STEP_MARGIN = 1.5                   # the measured cost is trusted this far
PREOPEN_S = 600                     # seconds the pre-open pass holds for this step (FFSEED_SERVED_PREOPEN_S)
_SIDE_V = 1
BUDGET_S = 1200                     # the longest a build waits for reads, in all (FFSEED_SERVED_BUDGET_S)
CLOSE_TOL = 0.005                   # the two newest closes: further apart is another basis
#: replaced records read again per pack before it is published (every one when there are fewer): the smallest sample
#: that meets a fault in 1% of them 95 times in 100 (0.99 ** 299 = 0.0495)
CHECK_SAMPLE = 299
CHECK_MAX_S = 300.0                 # the longest that second read of a pack's sample may take
CHECK_UNREAD_MAX = 0.25             # more of the sample unreadable than this: no check was made, the pack is refused
CHECK_MOVED_MAX = 0.5               # more of the sample rewritten between the two reads than this: the reads are stale
#: (the daily) the sampled records read as the chart asks, with no date (THE DAILY IS READ BY ITS DATE): each may cost
#: bars-api one vendor call; the others are read as the records were
CHECK_LIVE = 30
#: (the daily) the as-of bar's volume may move this much between the two reads with no revision to say so (`_check`)
ASOF_VOL_TOL = 0.005
#: a pack the one writer aligns bars-api to (`one_writer.WRITE_TFS`) with more of its records unread than this stays the
#: worker's, whole (`Run._apply`; review P2 of #6773)
UNREAD_MAX = 0.10
EXAMPLES = 5                        # symbols named per reason in a pack's line

#: (slice A) the ext packs' family name in a pack key (`ext/<tf>`: ffseed.EXT_DIR) and in FFSEED_SERVED_PACKS
EXT = "ext"
#: (the `e` packs) the extended-hours packs' family name in a pack key (`eth/<tf>`) and in FFSEED_SERVED_PACKS; the
#: order they are read in (`ffseed_eth.ETH_TFS`: the most opened first); how long their reads outlive the main build
#: that queued them when no extended publish takes them over; the worker's own copies of the packs it may keep from
ETH = "eth"
ETH_READ_ORDER = ("60", "30", "15", "5", "1")
#: THE ORDER THE FAMILIES ARE READ IN (`order`, read when a run begins and when a build takes reads over; a comma list
#: of pack keys and of the families `main`, `eth`, `ext`). A family token stands for its packs that no earlier token
#: named, in the family's own order (READ_ORDER; ETH_READ_ORDER); a pack no token names is read last, in the default
#: order. Under a budget or before an open, what is read first is what members get from the server.
#:   * FFSEED_SERVED_ORDER set: that order, every night, for a night's full reads and the pre-open pass's
#:     confirmations alike. No night needs it set.
#:   * unset, a build's own reads: ORDER on EVERY night, the main daily, the main intraday packs, the `e` packs, the
#:     ext packs (review T2 of #6748, decided 12-29). THE PAIRING takes an `e` pack only beside a main pack of its
#:     series that carries the server's rows, so an `e` pack read before its main pack only delays the reads it
#:     depends on: under a short budget the main pack is dropped first and the `e` pack, though read, is refused. The
#:     `e`-first order of a closed night (#6744) is gone with it. The ext list's DAILY, on the closed day a build names
#:     it (`ext/D`), comes behind the main packs and before the `e` packs (2026-12-29): the MAIN build hands it over, so
#:     read behind the `e` packs it would hold every main pack back by their hour of reads. A trading night never
#:     names it.
#:   * unset, the confirmations the pre-open pass begins (`confirm_begin`): ORDER_CONFIRM, then ORDER for the rest.
ORDER = ("D", "main", EXT + "/D", ETH, EXT)
#: THE ORDER OF THE PRE-OPEN PASS'S CONFIRMATIONS (decided 2026-12-29). The pass's main build hands its packs over in
#: the order 1, 5, 15, 30, 60, D, from about 13 minutes after it begins (worker log 2026-12-23, build 20261223T0754Z:
#: 1m +13:12, 5m +13:35, 15m +13:56, 30m +19:12, 60m +24:27, D +27:12), and the extended packs' step comes after that
#: build. READ_ORDER's order (D, 60, 30, 15, 5, 1) is the reverse: at the window's 3 reads a second the 5m, the 1m and
#: every `e` pack would go back to the worker's rows each trading morning, their confirmations not made by their turn
#: (43,440 are asked; from the pass's own hour about 12,000 are made before the first hand-over, from the
#: confirmations' own, CONFIRM_LEAD_S, about 30,000). So: what members open most outside
#: regular hours first (5m, 15m), each in time for its main pack's hand-over; the daily, handed over last; then the
#: `e` packs, each AFTER the main pack of its series (THE PAIRING: an `e` pack is never confirmed beside a main pack
#: that was not); 30m, 60m and 1m, which the hand-over reaches before their reads at that pace, after the pairs they
#: would delay. A pack whose turn passes with reads not made gives the queue up (`Run._turn_over`).
ORDER_CONFIRM = ("5", "15", "D", "eth/5", "eth/15", "eth/60", "30", "60", "eth/30", "1", "eth/1")
#: THE CHART'S OWN FIRST PAGE: the rows an extended-hours chart asks the server for first (app/src/utils/barsBackfill.js:
#: `EXT_FIRST_PAGE` 960 at 1 / 5 / 15 / 30; at 60 `FIRST_PAINT_BARS` 600, clock hours the server builds from its 15m)
ETH_PAGE = {"1": 960, "5": 960, "15": 960, "30": 960, "60": 600}
PARK_S = 3 * 3600
#: THE CONFIRMATIONS' OWN HOUR (`confirm_due`, FFSEED_SERVED_CONFIRM_LEAD_S): they begin this long before the pre-open
#: pass's hour (00:30 ET for a pass at 01:30), on a thread of their own that looks once in CLOCK_S. An hour is the least
#: that brings in all six main packs at the window's 3 a second, the 1m too, and still the daily at half that pace
CONFIRM_LEAD_S = 60 * 60
CLOCK_S = 60.0
_ETH_CACHE_DIR = "ffseed_eth_cache"
#: an extended 60m bar is made of the quarters of its hour: the confirmation of a kept one looks an hour further back
ETH_HOUR_S = 3600
#: serve layers that say bars-api ASKED THE VENDOR to answer (a synchronous or a full fetch). `stale-swr` is not one:
#: the stored rows, with one bounded background delta behind them.
FETCH_LAYERS = frozenset({"fetch", "miss", "cold-wait", "cold-bg", "sd-partial", "sd-deadline", "deep-filling",
                          "inflight-wait", "delta", "delta-deadline", "delta-async-heal"})
FETCH_WINDOW = 200                  # answers judged together
FETCH_SHARE_MAX = 0.05              # more fetches than this in a window: the pace halves, once a build
PASS_MAX_S = 12 * 3600              # the longest a dry pass reads (FFSEED_SERVED_PASS_MAX_S)
#: a pass is not begun with less than this before the builder loop's next step (one hour until 2026-12-29). All of
#: main + ext reads for 4.4 to 5 hours, and a pass that its deadline cuts is SPENT all the same: with less room it waits
#: for a better turn, its value unspent. Two such turns come before every closed day's long one. The night's packs are
#: out about two hours before the pre-open pass. And on a WEEKDAY without a session (New Year's Day) that pass reads
#: every symbol until 12:40 to 13:35Z, and served reads stop at 14:30Z: the pass waits for 21:00Z.
PASS_MIN_S = 5 * 60 * 60
#: ...and its reads end this long before that step: a build's own packs take about 25 minutes however few reads land
PASS_MARGIN_S = 30 * 60
PASS_ENV = "FFSEED_SERVED_PASS"
_PASS_FILE = ".ffseed_served_pass"
_STALE_MARK = re.compile(r'bars;desc="?stale-swr"?')
_LAYER = re.compile(r'bars;desc="?([A-Za-z0-9_-]+)')


def mode() -> str:
    """"off" (the default), "dry" or "on". Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, SERVED_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def tfs() -> Tuple[str, ...]:
    """The packs taken (FFSEED_SERVED_TFS, a comma list read per build; unset: every one of SUPPORTED_TFS). A name this
    module does not know is ignored."""
    raw = os.environ.get("FFSEED_SERVED_TFS", "").strip()
    if not raw:
        return SUPPORTED_TFS
    want = {x.strip().upper() for x in raw.split(",") if x.strip()}
    return tuple(tf for tf in SUPPORTED_TFS if tf in want)


def tf_of(key: str) -> str:
    """The timeframe of a pack key: `5` is 5, `ext/5` is 5."""
    return str(key).rsplit("/", 1)[-1]


def is_ext(key: str) -> bool:
    return str(key).startswith(EXT + "/")


def is_eth(key: str) -> bool:
    return str(key).startswith(ETH + "/")


def packs() -> Tuple[str, ...]:
    """FFSEED_SERVED_PACKS, read per build: `main` (the default), `ext`, `ext/<tf>`, `eth`, `eth/<tf>` (the `e`
    packs: an extended pack has no daily). A token it does not know is ignored."""
    raw = os.environ.get("FFSEED_SERVED_PACKS", "").strip() or "main"
    out = []
    for tok in (x.strip() for x in raw.split(",")):
        low = tok.lower()
        if low in ("main", EXT, ETH):
            out.append(low)
        elif low.startswith(EXT + "/") and tok.split("/", 1)[1].upper() in SUPPORTED_TFS:
            out.append(EXT + "/" + tok.split("/", 1)[1].upper())
        elif low.startswith(ETH + "/") and tok.split("/", 1)[1] in ETH_READ_ORDER:
            out.append(low)
    return tuple(dict.fromkeys(out))


def wanted(key: str) -> bool:
    """Does this build take the server's rows for the pack `key` (FFSEED_SERVED_PACKS and FFSEED_SERVED_TFS)?"""
    if tf_of(key) not in tfs():
        return False
    named = packs()
    if is_eth(key):
        return tf_of(key) in ETH_READ_ORDER and (ETH in named or key in named)
    return (EXT in named or key in named) if is_ext(key) else ("/" not in str(key) and "main" in named)


def ext_named() -> bool:
    return any(t == EXT or t.startswith(EXT + "/") for t in packs())


def order(*, confirm: bool = False) -> Tuple[str, ...]:
    """The order of a run's reads (the note at ORDER): FFSEED_SERVED_ORDER's tokens, then the default (ORDER; for the
    pre-open pass's confirmations, `confirm`, ORDER_CONFIRM and then ORDER), so every pack has a place. A token that is
    no family and no pack key is ignored."""
    default = (*ORDER_CONFIRM, *ORDER) if confirm else ORDER
    out = []
    for tok in (x.strip() for x in os.environ.get("FFSEED_SERVED_ORDER", "").split(",")):
        low, tf = tok.lower(), tok.rsplit("/", 1)[-1].upper()
        if low in ("main", ETH, EXT):
            out.append(low)
        elif "/" not in tok and tf in SUPPORTED_TFS:
            out.append(tf)
        elif low.startswith((ETH + "/", EXT + "/")) and tf in SUPPORTED_TFS:
            out.append(low.split("/", 1)[0] + "/" + tf)
    return tuple(dict.fromkeys((*out, *default)))


def read_order(by_tf, *, confirm: bool = False) -> Tuple[str, ...]:
    """The packs of `by_tf` in the order they are read (`order`; `confirm`: the pre-open pass's confirmations); inside
    a family, its own order."""
    family = {"main": [tf for tf in READ_ORDER if tf in by_tf],
              ETH: [f"{ETH}/{tf}" for tf in ETH_READ_ORDER if f"{ETH}/{tf}" in by_tf],
              EXT: [f"{EXT}/{tf}" for tf in READ_ORDER if f"{EXT}/{tf}" in by_tf]}
    out: List[str] = []
    for tok in order(confirm=confirm):
        for key in family.get(tok, [tok] if tok in by_tf else []):
            if key not in out:
                out.append(key)
    return tuple(out + [k for k in by_tf if k not in out])


#: THE PAIRING (N1 of the review of #6744): the stored series whose MAIN pack must carry the server's rows before an
#: `e` pack may. It is the series the `e` pack's regular-session rows are, and the one bars-api is aligned to the
#: worker's rows of by the one writer whenever that main pack is the worker's (the extended 60m is the 15m's). The 1m
#: has none: the one writer never writes 1m rows (`one_writer.WRITE_TFS`).
ETH_PAIR = {"5": "5", "15": "15", "30": "30", "60": "15"}


def unpaired(key: str, main: Optional[dict], asof: date, would: Optional[frozenset] = None) -> Optional[str]:
    """THE PAIRING. Why the `e` pack `key` may NOT carry the server's rows beside the main build `main` (the published
    manifest the extended build follows), or None: it may. An `e` pack holds the regular session too. When the main
    pack of its series carries the worker's rows, the one writer publishes those rows and bars-api installs them: an
    `e` pack of the server's rows read before that install would not match what the server answers after it. So the
    `e` pack is taken only when that main pack stands down (`one_writer.stood_down`: the one writer's own test, on the
    entry's `served` mark), in a build of this session. `would` (dry, where no mark is written): the main packs the
    main build of this run would have published with the server's rows."""
    src = ETH_PAIR.get(tf_of(key))
    if src is None or main is None:
        return None
    if would is not None:
        ok = src in would
    else:
        from api.services import one_writer
        ok = (str(main.get("asof") or "") == asof.isoformat()
              and one_writer.stood_down((main.get("tfs") or {}).get(src)))
    if ok:
        return None
    return (f"the main {src}m pack of build {main.get('build')} {'would not carry' if would is not None else 'does not carry'} "
            f"the server's rows (`{key}` is named without it inside the budget): bars-api is aligned to the worker's "
            f"rows of that series, and an `e` pack of the server's rows would not match them")


def eth_keys() -> Tuple[str, ...]:
    """The `e` packs this build takes the server's rows for, in the order they are read; none unless
    FFSEED_SERVED_PACKS names them."""
    return tuple(k for k in (f"{ETH}/{tf}" for tf in ETH_READ_ORDER) if wanted(k))


def door() -> Tuple[str, bool]:
    """(the origin the reads go to, is it bars-api's own address?). FFSEED_SERVED_DOOR=direct: the address Railway gives
    this service for bars-api (RAILWAY_SERVICE_BARS_API_URL); unset there, the public door."""
    if os.environ.get("FFSEED_SERVED_DOOR", "").strip().lower() == "direct":
        host = (os.environ.get("RAILWAY_SERVICE_BARS_API_URL") or "").strip().rstrip("/")
        if host:
            return (host if "://" in host else "https://" + host), True
        log.warning("[ffseed-served] FFSEED_SERVED_DOOR=direct but RAILWAY_SERVICE_BARS_API_URL is not set: the "
                    "public door is read")
    return base(), False


def budget_s() -> float:
    try:
        return max(0.0, float(os.environ.get("FFSEED_SERVED_BUDGET_S", "") or BUDGET_S))
    except (TypeError, ValueError):
        return float(BUDGET_S)


def pace_cap() -> float:
    """The fastest pace allowed: PACE, or FFSEED_SERVED_PACE where that is LOWER (never under PACE_FLOOR)."""
    try:
        v = float(os.environ.get("FFSEED_SERVED_PACE", "") or PACE)
    except (TypeError, ValueError):
        v = PACE
    return max(PACE_FLOOR, min(PACE, v))


def vendor_slow_s(default: float = SLOW_S) -> float:
    """How long an answer that bars-api asked the vendor for (`asked_vendor`) may take before every read rests, seconds:
    FFSEED_SERVED_VENDOR_SLOW_S, held between SLOW_S and VENDOR_SLOW_MAX_S. Unset, or no number: `default`, the reader's
    own (`Reader.vendor_slow`: SLOW_S, so it rests them like any other slow answer; the older pages' pass has 5).

    WHY (2027-01-01, the trial of the older pages, 04:44Z). bars-api waits 2.0 s for the vendor and then answers with what
    it holds: such an answer takes 2.0 to 2.3 s, just past SLOW_S. Each made every read rest for 30 s, the next within three
    minutes for 120 s: 415 reads took 863 s. That the vendor is slow says nothing of bars-api. Its OWN answers, and one
    that names no layer, rest the reads at SLOW_S whatever is set here."""
    try:
        v = float(os.environ.get("FFSEED_SERVED_VENDOR_SLOW_S", "") or default)
    except (TypeError, ValueError):
        v = default
    return max(SLOW_S, min(VENDOR_SLOW_MAX_S, v)) if math.isfinite(v) else default


def asked_vendor(headers: Dict[str, str]) -> bool:
    """Did bars-api ask the vendor before it gave this answer (the serve layer it names, FETCH_LAYERS)?"""
    m = _LAYER.search(str((headers or {}).get("server-timing") or ""))
    return m is not None and m.group(1) in FETCH_LAYERS


def preopen_pace() -> float:
    """THE PRE-OPEN PASS'S RATE, ONE SETTING (FFSEED_SERVED_PREOPEN_PACE, reads a second; read when the pass begins its
    confirmations, `confirm_begin`): the rate of that run's reads inside the sweep's window (OVERLAP_UTC), where it
    does nearly all of its reading. Default PACE_OVERLAP (3): what the pass read at before the setting existed. Never
    above PACE_MAX, never under PACE_FLOOR, whatever is set; a value that is no finite number above 0 is the default.
    It is raised only on a measured capacity of bars-api and the owner's yes: these are reads of production beside
    members' own, and beside the nightly sweep that measures them. FFSEED_SERVED_PACE still lowers it (`Reader.pace`).
    WHAT SCALES WITH IT, so a higher rate is neither starved nor harder on a slow tier: the reads in flight
    (`in_flight`) and the rest after a slow answer (`Reader._slow`). The 2 s that make an answer slow do not move:
    they are the edge's own 2.5 s, which no setting here changes."""
    try:
        v = float(os.environ.get("FFSEED_SERVED_PREOPEN_PACE", "") or PACE_OVERLAP)
    except (TypeError, ValueError):
        v = PACE_OVERLAP
    if not math.isfinite(v) or v <= 0:
        v = PACE_OVERLAP
    return max(PACE_FLOOR, min(PACE_MAX, v))


def confirm_lead_s() -> float:
    """How long before the pre-open pass's hour the confirmations begin (CONFIRM_LEAD_S; 0: with the pass, as before;
    3 hours at most)."""
    try:
        v = float(os.environ.get("FFSEED_SERVED_CONFIRM_LEAD_S", "") or CONFIRM_LEAD_S)
    except (TypeError, ValueError):
        v = float(CONFIRM_LEAD_S)
    return max(0.0, min(3 * 3600.0, v)) if math.isfinite(v) else float(CONFIRM_LEAD_S)


def in_flight(rate: float) -> int:
    """Reads in flight at once for a run that reads `rate` a second: THREADS up to PACE, and in proportion above it
    (7 at PACE_MAX). Four in flight hold 5 a second only while a read takes under 0.8 s; the same margin at 8."""
    return max(THREADS, int(math.ceil(THREADS * float(rate) / PACE)))


def base() -> str:
    return (os.environ.get("FFSEED_SERVED_BASE", "") or BASE).rstrip("/")


def preopen_reserve_s(eth: bool = False) -> int:
    """Seconds the pre-open pass holds for this step before its main publish (`ffseed_preopen.reserve_s`): 0 with the
    switch off, else FFSEED_SERVED_PREOPEN_S (default PREOPEN_S). `eth`: the same again before its extended publish,
    0 unless FFSEED_SERVED_PACKS names an `e` pack."""
    if mode() == "off" or (eth and not eth_keys()):
        return 0
    try:
        return max(0, int(float(os.environ.get("FFSEED_SERVED_PREOPEN_S", "") or PREOPEN_S)))
    except (TypeError, ValueError):
        return PREOPEN_S


def in_market_hours(now: datetime) -> bool:
    """14:30 to 21:00Z on a weekday (the programme's rule), or the regular session of a trading day (the NYSE calendar,
    half days included: in summer that session begins at 13:30Z)."""
    now = now.astimezone(timezone.utc)
    m = now.hour * 60 + now.minute
    if now.weekday() < 5 and 14 * 60 + 30 <= m < 21 * 60:
        return True
    from api.services import rth_calendar as cal
    if cal.ET is None:
        return False
    et = now.astimezone(cal.ET)
    em = et.hour * 60 + et.minute
    return cal.is_trading_day(et.date()) and cal.RTH_OPEN_MIN <= em < cal.rth_close_min(int(et.strftime("%Y%m%d")))


def url_for(sym: str, tf: str, bars: Optional[int] = None, eth: bool = False, to: Optional[str] = None) -> str:
    """The path and query of the read whose rows a chart draws first for (sym, tf), regular session. `bars`: the short
    read that confirms a kept record (the newest `bars` rows, as stored). `eth` (an `e` pack): the request an
    extended-hours chart makes first (ETH_PAGE rows, `session=eth`: the stored rows of both sessions; at 60 the
    server's extended hours). `to` (the daily alone): the same rows asked up to that session (THE DAILY IS READ BY ITS
    DATE, the module doc)."""
    s = urllib.parse.quote(str(sym), safe="")
    if eth:
        return f"/api/bars/{s}?tf={tf}&bars={int(bars or ETH_PAGE[tf])}&session=eth"
    if bars:
        return f"/api/bars/{s}?tf={tf}&bars={int(bars)}"
    if tf == "D":
        return f"/api/bars/{s}?tf=D&bars={DAILY_BARS}" + (f"&to={to}" if to else "")
    return f"/api/bars/{s}?tf={tf}&bars={INTRADAY_BARS}&rth_rows={RTH_ROWS}"


# --------------------------------------------------------------------------------------------
# an answer, kept small (the pack's own exact encoding: ~4 KB a record, and the first proof it can be held)
# --------------------------------------------------------------------------------------------

def _pack_rows(rows: List[dict], tf: str) -> Tuple[bytes, dict]:
    cols = fmt.served_to_ints(rows, tf)
    tb = fmt.time_base_for(cols["t"], tf)
    body, facts = fmt.encode_body(cols, tf, base=tb)
    return fmt.compress(body, "gzip"), dict(facts, t_base=tb)


def _unpack_rows(blob: bytes, facts: dict, tf: str) -> List[dict]:
    cols = fmt.decode_body_fast(fmt.decompress(blob, "gzip"), bars=facts["bars"], first=facts["first"],
                                last=facts["last"], crc=facts["crc"], body_len=facts["body"], tunit=fmt.T_UNIT[tf],
                                pscale=facts["pscale"], vscale=facts["vscale"])
    if facts.get("t_base"):
        cols["t"] = cols["t"] + facts["t_base"]
    return fmt.ints_to_served(cols, tf)


class Answer:
    """One read's outcome: the selected rows (`rows()`, exactly the doubles the door sent) and the `history_rev` the
    answer stated, or why there are none (`why`)."""
    __slots__ = ("ok", "why", "rev", "tf", "blob", "facts", "at", "stale", "raw", "epoch", "kept")

    def __init__(self, ok: bool, why: str = "", *, rev=None, tf: str = "", blob: bytes = b"", facts: Optional[dict] = None,
                 at: float = 0.0, stale: bool = False, raw: Optional[list] = None, epoch=None, kept: bool = False):
        self.ok, self.why, self.rev, self.tf = ok, why, rev, tf
        self.blob, self.facts, self.at, self.stale = blob, facts, at, stale
        #: (a check read, `Reader.read_now`) the answer's `bars` exactly as the door sent them: no cut, no encoding
        self.raw = raw
        #: the answer's `history_epoch` (THE KEEP: kept with `rev` in the sidecar)
        self.epoch = epoch
        #: (THE KEEP) a confirmation that held: the record is the kept pack's, unchanged; this answer carries no rows
        self.kept = kept

    @classmethod
    def no(cls, why: str) -> "Answer":
        return cls(False, why)

    def rows(self) -> List[dict]:
        return _unpack_rows(self.blob, self.facts, self.tf)


def _served_stale(headers: Dict[str, str]) -> bool:
    return bool(_STALE_MARK.search(str(headers.get("server-timing") or "")))


def _warming(body: bytes) -> bool:
    """Is this 503 the server's "no rows yet, a fetch is running" for ONE symbol (never a sign of the door's health)?"""
    try:
        j = json.loads(body)
    except ValueError:
        return False
    return isinstance(j, dict) and j.get("warming") is True


def _clean(rows: list, tf: str) -> List[dict]:
    """The answer's rows with the six served fields alone (an intraday `t` as a whole number of seconds)."""
    out = []
    for b in rows:
        if not isinstance(b, dict):
            continue
        t = b.get("t")
        if tf not in fmt.DATE_TFS and isinstance(t, float) and t == int(t):
            t = int(t)
        out.append({"t": t, "o": b.get("o"), "h": b.get("h"), "l": b.get("l"), "c": b.get("c"), "v": b.get("v")})
    return out


_tls = threading.local()


def _http_get(path: str) -> Tuple[int, Dict[str, str], bytes]:
    """One plain GET of the public door: no cookie, no login, this module's User-Agent."""
    import requests
    s = getattr(_tls, "session", None)
    if s is None:
        s = _tls.session = requests.Session()
        s.headers["User-Agent"] = USER_AGENT
        s.headers["Accept"] = "application/json"
    origin, direct = door()
    extra = {}
    if direct:
        # bars-api's own address: the service bearer its origin gate knows (tier_origin_gate `service`), sent to the
        # address Railway names and to no other
        from api.bars_auth import bars_service_headers
        extra = bars_service_headers()
    r = s.get(origin + path, timeout=(5, 15), allow_redirects=False, headers=extra or None)
    return r.status_code, {k.lower(): v for k, v in r.headers.items()}, r.content


# --------------------------------------------------------------------------------------------
# the reads
# --------------------------------------------------------------------------------------------

class Reader:
    """The reads of one build: every (timeframe, symbol) of `jobs`, in order, paced, backing off together.

    `threads` 0 (tests): nothing runs in the background, `wait` makes the reads itself, with `sleep` as the only clock
    mover. `select(rows, tf)` cuts an answer's rows to the pack's window."""

    #: what `vendor_slow_s` gives this reader while FFSEED_SERVED_VENDOR_SLOW_S is not set
    vendor_slow = SLOW_S

    def __init__(self, jobs: Iterable[tuple], select: Callable[[list, str], List[dict]], *,
                 fetch: Optional[Callable[[str], Tuple[int, Dict[str, str], bytes]]] = None,
                 now: Callable[[], float] = time.time, mono: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep, threads: int = THREADS,
                 confirm: Optional[Callable[[str, str, "Answer"], Optional[str]]] = None, direct: bool = False,
                 deadline: Optional[float] = None, rate: Optional[float] = None, to: Optional[str] = None):
        self._direct = bool(direct)                   # the door is bars-api itself: no edge stamps its answers
        self._to = to                                 # the as-of session (ISO): the daily is read by its date
        self._deadline = deadline                     # no read is made at or after this (unix s)
        #: (the pre-open pass: `preopen_pace`) this run's OWN rate inside the sweep's window, where every other run
        #: reads at PACE_OVERLAP; None: the night's paces. Never above PACE_MAX, whoever passes it.
        self.rate = None if rate is None else max(PACE_FLOOR, min(PACE_MAX, float(rate)))
        #: per pack key: reads asked, GETs made, reads whose answer is in and can be used, reads taken off the queue
        #: because their pack's turn was over (`drop`); the packs dropped (a read of one still in flight ends unrecorded)
        self.asked: Dict[str, int] = {}
        self.made: Dict[str, int] = {}
        self.landed: Dict[str, int] = {}
        self.dropped: Dict[str, int] = {}
        self._gone: set = set()
        self._recent: List[bool] = []                 # the last answers: was each a vendor fetch (FETCH_LAYERS)?
        #: (pack key, symbol, re-reads made so far, FULL or CONFIRM)
        self._jobs: deque = deque()
        self._later: List[Tuple[float, tuple]] = []                      # a stale answer's next read: (not before, job)
        self._left: Dict[str, int] = {}
        self._known: set = set()
        self.total = 0
        #: (THE KEEP) `confirm(tf, sym, answer)`: why a confirmation's answer does NOT prove the kept record unchanged,
        #: or None; and what the confirmations said, per timeframe
        self._confirm = confirm
        self.moved: Dict[str, Dict[str, int]] = {}
        self._select, self._fetch = select, fetch or _http_get
        self._now, self._mono, self._sleep, self._threads = now, mono, sleep, max(0, int(threads))
        self._cv = threading.Condition()
        self._started = False
        self._ans: Dict[Tuple[str, str], Answer] = {}
        self.stopped: Optional[str] = None            # why the reads ended early (a reason of a kept record)
        self._free_at = 0.0                           # the next read may begin at (monotonic)
        self._pause_until = 0.0
        self._factor = 1.0                            # the pace, halved by each burst of failures
        self._fails: List[float] = []
        self._trips = 0
        self._last_slow = -1e18
        self._workers: List[threading.Thread] = []
        self._front = 0                               # callers whose own reads go ahead of the queued ones (`front`)
        self.n = {"gets": 0, "ok": 0, "reread": 0, "stale": 0, "backoff": 0, "edge_web": 0, "slow": 0, "bursts": 0,
                  "bare_401": 0, "fetches": 0, "fetch_slowed": 0, "direct_refused": 0}
        #: {timeframe: {the serve layer the answer names (Server-Timing `bars;desc=`): answers}}: `sqlite` / `mem` are
        #: plain store reads; `stale-swr`, `sd-partial`, `fetch`, `cold-*` are answers behind which bars-api asked, or
        #: is asking, the vendor (the side effect a member's first visit has too). Counted, never a reason.
        self.layers: Dict[str, Dict[str, int]] = {}
        self.began = mono()
        self.add(jobs)

    def add(self, jobs: Iterable[tuple]) -> int:
        """Queue the reads `jobs` ((timeframe, symbol) or (timeframe, symbol, FULL | CONFIRM)); one already known is not
        queued again. Returns how many were new. THE QUEUE STAYS IN THE ORDER THE PACKS WERE FIRST ASKED IN (`keys`,
        the order `eta` counts in). A read more of a pack asked before goes behind that pack's own reads, not behind
        every other pack's: the build that takes the pre-open pass's reads over names the universe's symbols, a few of
        which the night's pack did not hold (23 of the 5m's 3,639 in the build of 2026-12-25). Behind the 28,000 other
        reads those few held the 5m's hand-over for all the room there was, for records that could not come in time.
        A pack not asked before goes behind them all."""
        n = 0
        with self._cv:
            before, more = set(self._left), False
            for job in jobs:
                tf, sym = job[0], job[1]
                if (tf, sym) in self._known:
                    continue
                self._known.add((tf, sym))
                self._jobs.append((tf, sym, 0, job[2] if len(job) > 2 else FULL))
                self._left[tf] = self._left.get(tf, 0) + 1
                self.asked[tf] = self.asked.get(tf, 0) + 1
                self._gone.discard(tf)                # (asked again: its reads count again)
                more = more or tf in before
                n += 1
            if more:
                place = {tf: i for i, tf in enumerate(self._left)}
                self._jobs = deque(sorted(self._jobs, key=lambda job: place[job[0]]))     # (stable: inside a pack, as queued)
            self.total += n
            self._cv.notify_all()
        if n and self._started:
            self.start()                              # (reader threads that ran out of reads have ended)
        return n

    def keys(self) -> List[str]:
        """The pack keys reads were asked for, in the order they were first queued."""
        with self._cv:
            return list(self._left)

    def drop(self, keys: Iterable[str]) -> Dict[str, int]:
        """THE TURN OF THESE PACKS IS OVER (`Run._turn_over`): every read of the packs `keys` that has not been made
        yet leaves the queue, so the reads behind them begin now. An answer already in stays; a read in flight ends
        unrecorded. Returns {key: reads taken off}, only the keys that lost one."""
        want = set(keys)
        out: Dict[str, int] = {}
        with self._cv:
            if not want:
                return out
            stay: deque = deque()
            for job in self._jobs:
                if job[0] in want:
                    out[job[0]] = out.get(job[0], 0) + 1
                    self._known.discard((job[0], job[1]))
                else:
                    stay.append(job)
            self._jobs = stay
            later = []
            for at, job in self._later:
                if job[0] in want:
                    out[job[0]] = out.get(job[0], 0) + 1
                    self._known.discard((job[0], job[1]))
                else:
                    later.append((at, job))
            self._later = later
            for key in want:
                if key in self._left:
                    self._left[key] = 0
                    self._gone.add(key)
            for key, n in out.items():
                self.dropped[key] = self.dropped.get(key, 0) + n
            self._cv.notify_all()
        return out

    def moved_n(self, tf: str) -> int:
        """Confirmations of `tf` that found their record moved so far (each is read in full, and may be sampled)."""
        with self._cv:
            return sum((self.moved.get(tf) or {}).values())

    def knows(self, tf: str, sym: str) -> bool:
        with self._cv:
            return (tf, sym) in self._known

    # ---- the pace, the pauses
    def _utc(self) -> datetime:
        return datetime.fromtimestamp(self._now(), timezone.utc)

    def pace(self) -> float:
        """Reads a second right now. A run with a rate of its own (the pre-open pass, `preopen_pace`) reads at it
        inside the sweep's window and never slower than the night's PACE outside it; FFSEED_SERVED_PACE, where it is
        set lower, lowers that too (a switch that slows must slow everything)."""
        utc = self._utc()
        m = utc.hour * 60 + utc.minute
        inside = OVERLAP_UTC[0] <= m < OVERLAP_UTC[1]
        if self.rate is None:
            top = min(PACE_OVERLAP if inside else PACE, pace_cap())
        else:
            top = self.rate if inside else max(self.rate, PACE)
            if os.environ.get("FFSEED_SERVED_PACE", "").strip():
                top = min(top, pace_cap())
        return max(PACE_FLOOR, top * self._factor)

    def _slot(self, front: bool = False) -> None:
        """Wait for this read's turn: after every pause, one read each 1 / pace seconds. A queued read (`front` False)
        also waits while a caller's own reads go ahead of it (`front()`)."""
        while True:
            with self._cv:
                if self.stopped:
                    return
                now = self._mono()
                at = max(self._pause_until, self._free_at)
                if self._front and not front:
                    wait = max(FRONT_POLL_S, at - now)
                elif now >= at:
                    self._free_at = now + 1.0 / self.pace()
                    return
                else:
                    wait = at - now
            self._sleep(wait)

    @contextlib.contextmanager
    def front(self):
        """Until this ends the caller's own reads (`read_now`) go AHEAD of the queued ones: the check before publish
        reads at the whole pace, not a share of it beside the packs still being read (299 reads: 60 s, not 5 min)."""
        with self._cv:
            self._front += 1
        try:
            yield self
        finally:
            with self._cv:
                self._front -= 1

    def _pause(self, seconds: float) -> None:
        with self._cv:
            self._pause_until = max(self._pause_until, self._mono() + float(seconds))

    def _failed(self, attempt: int, headers: Dict[str, str]) -> None:
        """A failed try: every read pauses. A burst of failing READS (each counted once, at its first failed try, so one
        symbol the server cannot answer is one) halves the pace, and the third burst ends the reads."""
        try:
            ra = min(RETRY_AFTER_MAX_S, float(headers.get("retry-after") or 0))
        except (TypeError, ValueError):
            ra = 0.0
        pause = max(BACKOFF_S[min(attempt, len(BACKOFF_S) - 1)], ra)
        with self._cv:
            now = self._mono()
            self.n["backoff"] += 1
            self._fails = [t for t in self._fails if now - t < BREAKER_WINDOW_S] + ([now] if attempt == 0 else [])
            if len(self._fails) >= BREAKER_FAILS:
                self._fails = []
                self._trips += 1
                self.n["bursts"] += 1
                self._factor = self._factor / 2.0
                pause = max(pause, BREAKER_REST_S)
                if self._trips >= BREAKER_TRIPS:
                    self._stop_locked("door_failing")
            self._pause_until = max(self._pause_until, now + pause)

    def _slow(self) -> None:
        """An answer slower than SLOW_S: every read rests. A run that reads faster than the window's PACE_OVERLAP
        (`rate`) rests longer in the same proportion: it put that much more on the tier that just answered slowly."""
        with self._cv:
            now = self._mono()
            rest = SLOW_AGAIN_REST_S if now - self._last_slow < SLOW_AGAIN_WITHIN_S else SLOW_REST_S
            if self.rate is not None:
                rest *= max(1.0, self.rate / PACE_OVERLAP)
            self._last_slow = now
            self.n["slow"] += 1
            self._pause_until = max(self._pause_until, now + rest)

    def _stop_locked(self, why: str) -> None:
        if self.stopped is None:
            self.stopped = why
        self._cv.notify_all()

    def stop(self, why: str = "closed") -> None:
        with self._cv:
            self._stop_locked(why)

    # ---- one read
    def _read(self, tf: str, sym: str, *, raw: bool = False, front: bool = False, bars: Optional[int] = None,
              live: bool = False) -> Answer:
        """One read, tried up to ATTEMPTS times. `raw`: the answer keeps the door's rows as they came (`Answer.raw`)
        instead of the pack's cut of them; `front`: the caller's own read (`front()`); `bars`: the short read of a
        confirmation (`url_for`); `live` (the daily): asked as the chart asks, with no date."""
        # (`tf` is the pack's key here: `5`, `ext/5`, `eth/5`)
        path = url_for(sym, tf_of(tf), bars, is_eth(tf), None if live else self._to)
        bare, why = 0, "http"
        for attempt in range(ATTEMPTS):
            if self.stopped:
                return Answer.no(self.stopped)
            self._slot(front)
            if self.stopped:                              # (stopped while this read waited its turn)
                return Answer.no(self.stopped)
            if in_market_hours(self._utc()):              # asked AFTER the wait: the moment the read would be made
                self.stop("market_hours")
                return Answer.no("market_hours")
            if self._deadline is not None and self._now() >= self._deadline:
                self.stop("deadline")
                return Answer.no("deadline")
            with self._cv:
                self.n["gets"] += 1
                self.made[tf] = self.made.get(tf, 0) + 1
            t0 = self._mono()
            try:
                status, headers, body = self._fetch(path)
            except Exception:  # noqa: BLE001 - a network error is a failed try
                status, headers, body = -1, {}, b""
            took = self._mono() - t0
            if took > SLOW_S and not (took <= vendor_slow_s(self.vendor_slow) and asked_vendor(headers)):
                self._slow()                              # never keep reading into a slow tier
            edge = str(headers.get("x-bars-edge") or "").strip().lower()
            if status == 200 and (edge == "tier" or self._direct):
                got = self._parse(body, headers, tf, raw)
                if got is not None:
                    return got
            elif status == 200:
                # answered, but not by bars-api's store (the edge's web hedge, fallback or breaker): never taken
                why = "edge"
                with self._cv:
                    self.n["edge_web"] += 1
            elif status == 503 and _warming(body):
                return Answer.no("warming")               # the server holds no rows of it yet (its own fetch runs)
            elif status in (400, 404, 422):
                return Answer.no("refused")
            elif status in (401, 403) and self._direct:
                # (review M6a of #6676) bars-api's own address REFUSED the service bearer: the door is failing, for
                # every symbol. No edge stamps an answer here, so this is never "a ticker the edge keeps from
                # bars-api": a failed try (the back-off, the breaker, the third burst ends the reads).
                with self._cv:
                    self.n["direct_refused"] += 1
            elif status in (401, 403) and not edge:
                # no `X-Bars-Edge` stamp: the edge never asked bars-api for this ticker (it sends UCT* and namespaced
                # symbols to web, which answers only a signed-in member). Once more, then: not public.
                bare += 1
                with self._cv:
                    self.n["bare_401"] += 1
                if bare >= 2:
                    return Answer.no("not_public")
                self._pause(BARE_401_RETRY_S)
                continue
            elif status in (401, 403):
                with self._cv:
                    self.n["edge_web"] += 1               # the edge asked web: bars-api was slow or restarting
            self._failed(attempt, headers)
        return Answer.no(self.stopped or why)

    def _parse(self, body: bytes, headers: Dict[str, str], tf: str, raw: bool = False) -> Optional[Answer]:
        """The answer of a 200 from the tier; None when it is not one (a failed try)."""
        try:
            j = json.loads(body)
        except ValueError:
            return None
        if not isinstance(j, dict):
            return None
        rows = j.get("bars")
        if j.get("no_data") or j.get("error") or j.get("warming") or not isinstance(rows, list) or not rows:
            return Answer.no("no_rows")
        frame = tf_of(tf)
        epoch = j.get("history_epoch")
        epoch = epoch if isinstance(epoch, (int, float)) and not isinstance(epoch, bool) else None
        if raw:
            rev = j.get("history_rev")
            rev = rev if isinstance(rev, (int, float)) and not isinstance(rev, bool) else None
            return Answer(True, rev=rev, tf=frame, at=self._now(), stale=_served_stale(headers), raw=rows, epoch=epoch)
        try:
            sel = self._select(_clean(rows, frame), tf)
            if not sel:
                return Answer.no("no_rows")
            blob, facts = _pack_rows(sel, frame)
        except fmt.SeedError:
            return Answer.no("unencodable")
        rev = j.get("history_rev")
        rev = rev if isinstance(rev, (int, float)) and not isinstance(rev, bool) else None
        m = _LAYER.search(str(headers.get("server-timing") or ""))
        layer = m.group(1) if m else "unstated"
        with self._cv:
            box = self.layers.setdefault(tf, {})
            box[layer] = box.get(layer, 0) + 1
            # (slice A) a window with too many vendor fetches halves the pace: the reads are making bars-api work
            self.n["fetches"] += layer in FETCH_LAYERS
            self._recent.append(layer in FETCH_LAYERS)
            if len(self._recent) >= FETCH_WINDOW:
                share, self._recent = sum(self._recent) / len(self._recent), []
                if share > FETCH_SHARE_MAX and not self.n["fetch_slowed"]:      # once: half the pace, no less
                    self._factor = self._factor / 2.0
                    self.n["fetch_slowed"] += 1
                    log.warning("[ffseed-served] %.0f%% of the last %d answers were vendor fetches on bars-api: the "
                                "pace is halved (now %.1f a second)", 100 * share, FETCH_WINDOW, self.pace())
        return Answer(True, rev=rev, tf=frame, blob=blob, facts=facts, at=self._now(), stale=_served_stale(headers),
                      epoch=epoch)

    # ---- the queue
    def _take(self) -> Optional[tuple]:
        """The next read: a re-read that is due, else the next first read; None when none is left (or stopped)."""
        while True:
            with self._cv:
                if self.stopped:
                    return None
                now = self._mono()
                due = [i for i, (at, _job) in enumerate(self._later) if at <= now]
                if due:
                    return self._later.pop(due[0])[1]
                if self._jobs:
                    return self._jobs.popleft()
                if not self._later:
                    return None
                wait = min(at for at, _job in self._later) - now
            self._sleep(max(0.01, wait))

    def _do(self, job: tuple) -> Answer:
        """The read of one job: a full read, or a confirmation's short one (its rows kept as they came)."""
        tf, sym, _again, kind = job
        if kind == CONFIRM:
            return self._read(tf, sym, raw=True, bars=CONFIRM_BARS.get(tf_of(tf)))
        return self._read(tf, sym)

    def _finish(self, job: tuple, a: Answer) -> None:
        tf, sym, again, kind = job
        with self._cv:
            if tf in self._gone:                          # (its pack's turn ended while this read was in flight: `drop`)
                return
            if a.ok and a.stale:
                # the stored rows, a refresh running behind them that may rewrite the newest bars: NEVER the answer
                # used. Read again (STALE_REREADS_S); still marked after the last one, the record keeps the worker's.
                if again < len(STALE_REREADS_S) and not self.stopped:
                    self.n["reread"] += 1
                    self._later.append((self._mono() + STALE_REREADS_S[again], (tf, sym, again + 1, kind)))
                    return
                self.n["stale"] += 1
                a = Answer.no("stale")
        if a.ok and kind == CONFIRM:
            # (THE KEEP) does this answer prove the kept record unchanged? Judged here, outside the lock (it decodes
            # the kept record), and the answer's rows are dropped: only the verdict is kept.
            try:
                why = self._confirm(tf, sym, a) if self._confirm is not None else "no_keep"
            except Exception:  # noqa: BLE001 - a confirmation that cannot be judged proves nothing
                log.exception("[ffseed-served] the confirmation of %s tf=%s could not be judged", sym, tf)
                why = "error"
            if why is None:
                a = Answer(True, rev=a.rev, epoch=a.epoch, tf=a.tf, at=a.at, kept=True)
            else:
                with self._cv:
                    if tf in self._gone:
                        return
                    box = self.moved.setdefault(tf, {})
                    box[why] = box.get(why, 0) + 1
                    if not self.stopped:
                        self._jobs.appendleft((tf, sym, 0, FULL))        # moved: read in full, next
                        self._cv.notify_all()
                        return
                a = Answer.no("moved")
        with self._cv:
            if tf in self._gone:
                return
            if a.ok:
                self.n["ok"] += 1
                self.landed[tf] = self.landed.get(tf, 0) + 1
            self._ans[(tf, sym)] = a
            self._left[tf] = self._left.get(tf, 1) - 1
            self._cv.notify_all()

    def _work(self) -> None:
        while True:
            job = self._take()
            if job is None:
                return
            try:
                a = self._do(job)
            except Exception:  # noqa: BLE001 - one read never ends the reads
                log.exception("[ffseed-served] the read of %s tf=%s failed", job[1], job[0])
                a = Answer.no("error")
            self._finish(job, a)

    def start(self) -> None:
        """Start the reader threads (again: the ones that ran out of reads have ended)."""
        with self._cv:
            self._started = True
            self._workers = [t for t in self._workers if t.is_alive()]
            missing = self._threads - len(self._workers)
        for i in range(max(0, missing)):
            t = threading.Thread(target=self._work, name=f"ffseed-served-{i}", daemon=True)
            t.start()
            self._workers.append(t)

    # ---- for the build
    def wait(self, tf: str, budget: float) -> float:
        """Wait until every read of `tf` is in, the reads have stopped, or `budget` seconds have passed. Returns the
        seconds waited."""
        t0 = self._mono()
        if self._threads:
            with self._cv:
                while self._left.get(tf, 0) > 0 and not self.stopped:
                    left = budget - (self._mono() - t0)
                    if left <= 0:
                        break
                    self._cv.wait(min(left, 1.0))
            return self._mono() - t0
        while self._left.get(tf, 0) > 0 and not self.stopped and self._mono() - t0 < budget:
            job = self._take()
            if job is None:
                break
            self._finish(job, self._do(job))
        return self._mono() - t0

    def eta(self, tf: str) -> float:
        """Seconds until every read of `tf` is in, at the pace of this moment: the reads of `tf` and of every pack
        read before it that are not in yet (an estimate: no failure, no slow answer)."""
        with self._cv:
            gets = 0
            for t in self._left:                          # (in the order the packs are read)
                gets += max(0, self._left[t])
                if t == tf:
                    break
            else:
                return 0.0
        return gets / self.pace()

    def answer(self, tf: str, sym: str) -> Optional[Answer]:
        with self._cv:
            return self._ans.get((tf, sym))

    def left(self, tf: str) -> int:
        with self._cv:
            return max(0, self._left.get(tf, 0))

    def forget(self, keep: Callable[[str], bool]) -> int:
        """Drop the answers of every pack `keep(key)` does not name (their build is over); how many were dropped."""
        with self._cv:
            gone = [k for k in self._ans if not keep(k[0])]
            for k in gone:
                del self._ans[k]
        return len(gone)

    def read_now(self, tf: str, sym: str, after: float = 0.0, live: bool = False) -> Answer:
        """One read made now (or `after` seconds from now), by the caller, through the same pace and pauses, ahead of
        the queued reads inside `front()`: the check before publish. The answer carries the door's rows as they came
        (`Answer.raw`), stale-marked or not (`Answer.stale`): the caller decides. `live`: `_read`."""
        if after > 0:
            self._sleep(after)
            with self._cv:
                self.n["reread"] += 1
        return self._read(tf, sym, raw=True, front=True, live=live)


# --------------------------------------------------------------------------------------------
# is the server's record taken?
# --------------------------------------------------------------------------------------------

def _close_apart(served_close, worker_close) -> bool:
    try:
        a, b = float(served_close), float(worker_close)
    except (TypeError, ValueError):
        return True
    return b == 0 or abs(a - b) / abs(b) > CLOSE_TOL


def _lacks(worker: List[dict], served: List[dict]) -> bool:
    """Does `served` lack a bar `worker` holds from `served`'s first bar on?"""
    first = served[0]["t"]
    have = {b["t"] for b in served}
    return any(b["t"] >= first and b["t"] not in have for b in worker)


def judge_intraday(sym: str, tf: str, n: int, worker: List[dict], served: List[dict], claimed: bool,
                   splits: Optional[Callable[[str, List[dict]], list]] = None) -> Optional[str]:
    """Why the server's rows `served` (already cut to the pack's window) are NOT taken for the worker's record `worker`
    of an intraday pack of depth `n`, or None: they are. `claimed`: the record is named whole (`rth_whole` or
    `series_from`). `splits(sym, rows)`: the unapplied-split detector (`ffseed.unapplied_splits`)."""
    if not served:
        return "no_rows"
    if served[-1]["t"] != worker[-1]["t"]:
        return "newest"
    if served[0]["t"] > worker[0]["t"] and not (len(served) >= n and len(worker) >= n):
        return "short"
    if _lacks(worker, served):
        return "lacks_bar"
    if claimed and served[0]["t"] != worker[0]["t"]:
        return "whole_claim"
    if _close_apart(served[-1]["c"], worker[-1]["c"]):
        return "basis"
    if splits is not None and splits(sym, served):
        return "split"
    return None


def judge_eth(sym: str, tf: str, page: int, worker: List[dict], served: List[dict], claimed: bool,
              splits: Optional[Callable[[str, List[dict]], list]] = None) -> Optional[str]:
    """Why the server's rows `served` (the first page of an extended-hours chart of `page` rows, cut only after the
    as-of session) are NOT taken for the worker's record `worker` of an `e` pack, or None: they are. The worker's
    record is cut at the junk floor and the page is not, so the page may begin before the record or after it; it is
    `short` only when it is NOT full and still begins after the worker's record (the server holds less of the series
    than the worker). `claimed`, `splits`: as `judge_intraday`."""
    if not served:
        return "no_rows"
    if served[-1]["t"] != worker[-1]["t"]:
        return "newest"
    if len(served) < page and served[0]["t"] > worker[0]["t"]:
        return "short"
    if _lacks(worker, served):
        return "lacks_bar"
    if claimed and served[0]["t"] != worker[0]["t"]:
        return "whole_claim"
    if _close_apart(served[-1]["c"], worker[-1]["c"]):
        return "basis"
    if splits is not None and splits(sym, served):
        return "split"
    return None


def judge_daily(worker: List[dict], whole: bool, tail: List[dict]) -> Tuple[Optional[str], List[dict]]:
    """(why the server's daily tail `tail` is NOT taken for the worker's full-depth record `worker`, or None; the record
    it makes: the worker's rows older than the tail's first day, then the tail). `whole`: the worker's record is named
    the whole series."""
    from api.services import ffseed
    if not tail:
        return "no_rows", []
    if tail[-1]["t"] != worker[-1]["t"]:
        return "newest", []
    if _close_apart(tail[-1]["c"], worker[-1]["c"]):
        return "basis", []
    first = tail[0]["t"]
    if first <= worker[0]["t"]:
        if first < worker[0]["t"] and whole:
            return "whole_claim", []                       # the server holds rows older than a copy named whole
        joined = list(tail)
    else:
        seam = next((b for b in worker if b["t"] == first), None)
        if seam is None or ffseed._seam_refuses(seam, tail[0]):
            return "seam", []
        joined = [b for b in worker if b["t"] < first] + list(tail)
    if _lacks(worker, tail):
        return "lacks_bar", []
    return None, joined


def known_wrong(sym: str, tf: str, rows: List[dict]) -> bool:
    """Does the record `rows` hold a bar the known-wrong list names in its wrong form: one the packs' own correction
    would change, drop or leave the ticker out for (`ffseed_known_wrong.checked`, which compares first), or one of the
    vendor's listed bad prints (`bad_print`)? The worker's record passed that list when it was built; the server's
    rows pass it here or are not taken."""
    from api.services import ffseed_known_wrong as kw
    got = kw.checked(sym, tf, rows)
    if got is None or (got is not rows and got != rows):
        return True
    return kw.bad_print(sym, tf, rows) is not None


def _bad_prints_in(data: bytes, tr: dict) -> List[str]:
    """THE NIGHTLY PROBE OF THE PACK: the symbols of the pack `data` whose record holds a listed bad print."""
    from api.services import ffseed_known_wrong as kw
    out = []
    for sym in sorted(kw.bad_print_symbols() & set(tr["symbols"])):
        if kw.bad_print(sym, tr["tf"], _record_rows(data, tr, sym)) is not None:
            out.append(sym)
    return out


def daily_final(asof: date) -> Tuple[Optional[str], float]:
    """(review M3) (why bars-api's daily of `asof` is NOT known to be final, or None: it is; the instant its final pass
    ran). The mark bars-api writes once its served daily rows of the session are the vendor's grouped daily
    (`bars_live_store.FINAL_MARK_KEY`), judged as the evening D judges it (`ffseed_dfirst.final_mark_refusal`).
    A mark that cannot be read is no mark. Never raises."""
    try:
        from api.services import bars_live_store, data_sync, ffseed_dfirst
        raw = data_sync.get_bytes(bars_live_store.FINAL_MARK_KEY)
        why = ffseed_dfirst.final_mark_refusal(asof, raw)
        if why is not None:
            return why, 0.0
        return None, float(json.loads(raw)["at"])
    except Exception as e:  # noqa: BLE001
        return f"bars-api's final mark could not be read ({type(e).__name__})", 0.0


def _below(rows: List[dict], tf: str, floor_ymd: int) -> int:
    """How many of `rows` (oldest first) are of a session older than `floor_ymd`."""
    from api.services import ffseed
    lo, hi = 0, len(rows)
    while lo < hi:
        mid = (lo + hi) // 2
        if ffseed.session_ymd_of(rows[mid], tf) < floor_ymd:
            lo = mid + 1
        else:
            hi = mid
    return lo


def _record_rows(data: bytes, tr: dict, sym: str) -> List[dict]:
    """A pack record's rows, decoded from the pack's bytes."""
    return fmt.ints_to_served(fmt.decode_symbol_fast(data, tr, sym), tr["tf"])


def _digest(rows: List[dict], tf: str) -> bytes:
    """A record's rows as 16 bytes: every `t` and the bits of every value."""
    h = hashlib.blake2b(digest_size=16)
    if tf in fmt.DATE_TFS:
        h.update("|".join(str(b["t"]) for b in rows).encode("ascii"))
    else:
        h.update(array("q", [int(b["t"]) for b in rows]).tobytes())
    h.update(array("d", [float(b[k]) for b in rows for k in "ohlcv"]).tobytes())
    return h.digest()


def _decode_fault(new: bytes, tf: str, judged: Dict[str, bytes]) -> Optional[str]:
    """THE CHECK, part a: why the pack `new` does NOT hold, for EVERY replaced record, exactly the rows that were
    judged (`judged`: {symbol: `_digest` of them}), or None. Each record is decoded from the final bytes as a device
    decodes it (the trailer's entry, the body, its crc)."""
    tr = fmt.read_trailer(new)
    for sym, want in judged.items():
        try:
            got = _digest(_record_rows(new, tr, sym), tf)
        except Exception as e:  # noqa: BLE001 - a record that cannot be decoded is the fault
            return f"{sym}: the record in the final bytes cannot be decoded ({type(e).__name__})"
        if got != want:
            return f"{sym}: the record in the final bytes does not decode to the rows that were judged"
    return None


def _regular(ts: int) -> bool:
    """Does the bar that starts at `ts` belong to a regular session? Read from the NYSE calendar directly: not
    `ffseed.select_window`, the cut the records were made with."""
    from api.services import rth_calendar as cal
    if cal.ET is None:
        return False
    et = datetime.fromtimestamp(int(ts), cal.ET)
    m = et.hour * 60 + et.minute
    return cal.is_trading_day(et.date()) and cal.RTH_OPEN_MIN <= m < cal.rth_close_min(int(et.strftime("%Y%m%d")))


def raw_fault(tf: str, final: List[dict], raw: list, eth: bool = False) -> Optional[str]:
    """THE CHECK, part b: why the record `final` (decoded from the pack's final bytes) is NOT what the answer's rows
    `raw` say, or None. `raw` is the door's `bars` as they came: nothing of this module's cut (`_clean`,
    `ffseed.select_window`) or encoding (`_pack_rows`) lies between, so a fault there is seen.
      * every bar of the record is in the answer, on its `t`, with the same five values (the daily: the bars from the
        answer's first day on; the older ones are the worker's);
      * no bar of the answer inside the record's span is missing from the record (intraday: no regular-session bar,
        by the calendar). `eth` (an `e` pack's record, the chart's own first page): no bar of the answer at or before
        the record's newest is missing from it, of either session, so the record begins where the answer begins."""
    daily = tf in fmt.DATE_TFS
    by_t: dict = {}
    for b in raw:
        if not isinstance(b, dict):
            continue
        t = b.get("t")
        if daily:
            by_t[str(t)[:10]] = b
        elif isinstance(t, (int, float)) and not isinstance(t, bool) and t == int(t):
            by_t[int(t)] = b
    if not by_t:
        return "the answer holds no bar"
    part = [b for b in final if str(b["t"])[:10] >= min(by_t)] if daily else final
    if not part:
        return "no bar of the record is in the answer's span"
    have = set()
    for b in part:
        t = str(b["t"])[:10] if daily else int(b["t"])
        r = by_t.get(t)
        if r is None:
            return f"the record's bar {t} is not in the answer"
        if any(r.get(k) != b[k] for k in "ohlcv"):
            return f"the bar {t} differs"
        have.add(t)
    lo, hi = min(have), max(have)
    for t in by_t:
        if (t <= hi if eth else lo <= t <= hi) and t not in have and (daily or eth or _regular(t)):
            return f"the answer's bar {t} is not in the record"
    return None


def asof_volume_moved(final: List[dict], raw: list) -> bool:
    """(THE CHECK, the daily) Is the volume of the record's newest bar, by at most ASOF_VOL_TOL of it, the ONLY thing in
    which the daily record `final` is not what the answer's rows `raw` say? That one number the vendor still corrects
    during the night, and no revision covers the served daily rows (THE KEEP): bars-api rewrites it, silently, behind
    any read of the symbol that names no date. Measured 2026-12-29 between two reads four hours apart: 5 of 100 daily
    series moved, each in that number alone, by 1 to 156 shares, `history_rev` unmoved on every one."""
    try:
        last = str(final[-1]["t"])[:10]
        at = next(i for i, b in enumerate(raw) if isinstance(b, dict) and str(b.get("t"))[:10] == last)
        mine, theirs = float(final[-1]["v"]), float(raw[at]["v"])
    except (StopIteration, KeyError, IndexError, TypeError, ValueError):
        return False
    if mine == theirs or not abs(mine - theirs) <= ASOF_VOL_TOL * max(mine, theirs):
        return False
    return raw_fault("D", final, [*raw[:at], dict(raw[at], v=final[-1]["v"]), *raw[at + 1:]]) is None


_MARKS = ("partial", "rth_whole", "series_from", "ended", "t_base")
_HEAD = ("kind", "tf", "tunit", "basis", "grid", "comp", "depth", "asof", "build", "fields", "whole")


def shape_fault(old: bytes, new: bytes, taken: Iterable[str]) -> Optional[str]:
    """Why `new` is NOT `old` with only the records of `taken` replaced, or None: the same symbols, the same marks and
    header, and every other record byte for byte."""
    a, b = fmt.read_trailer(old), fmt.read_trailer(new)
    if set(a["symbols"]) != set(b["symbols"]):
        return "the symbols changed"
    for k in _HEAD:
        if a.get(k) != b.get(k):
            return f"the header's {k} changed"
    for k in _MARKS:
        if a.get(k) != b.get(k):
            return f"the {k} marks changed"
    took = set(taken)
    for sym, ea in a["symbols"].items():
        eb = b["symbols"][sym]
        if sym in took:
            if eb[4:6] != ea[4:6]:
                return f"{sym}: the newest bar or the as-of of a taken record changed"
            continue
        if ea[1:] != eb[1:] or old[ea[0]:ea[0] + ea[1]] != new[eb[0]:eb[0] + eb[1]]:
            return f"{sym}: a record not taken changed"
    return None


# --------------------------------------------------------------------------------------------
# the keep: a rebuild of a published session keeps the records it can prove unchanged
# --------------------------------------------------------------------------------------------

def keep_window_s(key: str) -> int:
    """The seconds before a kept record's newest bar that its confirmation compares row by row: the store's mutable
    window, and for an `e` pack's 60m an hour more (the hour before the mark may hold a quarter no revision covers)."""
    return KEEP_WINDOW_S + (ETH_HOUR_S if is_eth(key) and tf_of(key) == "60" else 0)


def unchanged(tf: str, kept: List[dict], a: Answer, want, eth: bool = False, window: int = KEEP_WINDOW_S) -> Optional[str]:
    """THE KEEP: why the confirmation's answer `a` (its rows as they came, `a.raw`) does NOT prove the kept record
    `kept` unchanged since its sidecar wrote `want` = [history_rev, history_epoch], or None: it does.
      rev    another revision or epoch (or none stated): the server rewrote held history, or its serve code changed
      reach  the answer does not reach back to `newest bar - KEEP_WINDOW_S`: the rows no revision covers are not all
             in it
      tail   a row after that differs, a kept bar is gone, or the answer holds a regular-session bar the record lacks
    The store's rule (docs/architecture/bar-contract.md): `history_rev` moves with every write to a row at or below
    `stored tail - 8 h`; the rows above it are read again here. The stored tail is never older than the record's
    newest bar, so `newest bar - 8 h` is at or below that floor. `eth` (an `e` pack's record: every stored row of its
    span): ANY bar of the answer inside the window that the record lacks is `tail`; `window`: `keep_window_s`."""
    if a.rev is None or [a.rev, a.epoch] != list(want):
        return "rev"
    if not kept:
        return "tail"
    last = int(kept[-1]["t"])
    lo = last - int(window)
    have = {int(b["t"]): b for b in kept if int(b["t"]) > lo}
    reach, seen = None, 0
    for b in a.raw or ():
        t = b.get("t") if isinstance(b, dict) else None
        if isinstance(t, bool) or not isinstance(t, (int, float)) or t != int(t):
            continue
        t = int(t)
        reach = t if reach is None or t < reach else reach
        if t <= lo or t > last:
            continue
        mine = have.get(t)
        if mine is None:
            if eth or _regular(t):
                return "tail"
            continue
        if any(b.get(k) != mine[k] for k in "ohlcv"):
            return "tail"
        seen += 1
    if reach is None or reach > lo:
        return "reach"
    return None if seen == len(have) else "tail"


class Kept:
    """A pack of the build devices hold whose records are the server's rows: its bytes (the worker's own copy, equal
    to the published manifest's sha256), its trailer, and each such record's [history_rev, history_epoch]."""
    __slots__ = ("build", "data", "tr", "records")

    def __init__(self, build: str, data: bytes, tr: dict, records: Dict[str, list]):
        self.build, self.data, self.tr, self.records = build, data, tr, records


def pack_path(build: str, key: str) -> str:
    """The worker's own copy of the pack `key` of `build`: a main pack's is the build's (`ffseed._cache_path`), an `e`
    pack's is this module's (`<DATA_DIR>/ffseed_eth_cache/<extended build>/<tf>.ffs`, written by `eth_step`)."""
    from api.services import ffseed
    if is_eth(key):
        return os.path.join(os.environ.get("DATA_DIR", "/data"), _ETH_CACHE_DIR, build, f"{tf_of(key)}.ffs")
    return ffseed._cache_path(build, key)


def side_path(build: str, tf: str) -> str:
    """The sidecar of the pack `tf` of `build`: beside the worker's own copy of that pack."""
    return os.path.join(os.path.dirname(pack_path(build, tf)), f"{tf_of(tf)}.served.json")


def write_side(build: str, asof_iso: str, tf: str, records: Dict[str, list], step_s: float, check_s: float) -> bool:
    """THE SIDECAR of a pack published with the server's rows (see THE KEEP). Never raises: with none, a rebuild reads
    every record in full, as before."""
    try:
        path = side_path(build, tf)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": _SIDE_V, "build": build, "asof": asof_iso, "tf": tf, "at": round(time.time(), 1),
                       "step_s": round(float(step_s), 1), "check_s": round(float(check_s), 1), "records": records},
                      f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, path)
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("[ffseed-served] the sidecar of %s/%s could not be written (%s): a rebuild of this session reads "
                    "every record of it in full", build, tf, type(e).__name__)
        return False


def load_keep(asof: date, keys: Iterable[str]) -> Tuple[Dict[str, Kept], Dict[str, float]]:
    """THE KEEP of a build of `asof`: ({timeframe: the kept pack}, {timeframe: what its step cost the build that made
    it, seconds}). Empty unless the PUBLISHED manifest is this session's (a rebuild), names the pack as served, and
    the worker holds that very pack (sha256) with its sidecar. Main packs and `e` packs (`eth/<tf>`: the EXTENDED
    manifest devices hold, `ffseed_eth._held`); an ext pack has no local copy; never the daily. Never raises."""
    from api.services import ffseed
    out: Dict[str, Kept] = {}
    cost: Dict[str, float] = {}
    held: Dict[bool, Optional[dict]] = {}

    def manifest(eth: bool) -> Optional[dict]:
        if eth not in held:
            try:
                if eth:
                    from api.services import ffseed_eth
                    m = ffseed_eth._held()
                else:
                    m = ffseed._read_published_manifest()
            except Exception:  # noqa: BLE001
                m = None
            held[eth] = m if m and str(m.get("asof") or "") == asof.isoformat() else None
        return held[eth]

    for tf in keys:
        eth = is_eth(tf)
        m = manifest(eth)
        if m is None:
            continue
        entry = (m.get("tfs") or {}).get(tf_of(tf)) if eth or "/" not in str(tf) else None
        if not isinstance(entry, dict) or not isinstance(entry.get("served"), dict):
            continue
        build = str(m.get("build") or "") if eth else ffseed.entry_build(m, tf)
        try:
            with open(side_path(build, tf), encoding="ascii") as f:
                side = json.load(f)
            if (side.get("v"), side.get("build"), side.get("tf"), side.get("asof")) != (_SIDE_V, build, tf, asof.isoformat()):
                raise ValueError("not this pack's sidecar")
            if isinstance(side.get("step_s"), (int, float)):
                cost[tf] = float(side["step_s"])
            if tf in fmt.DATE_TFS:
                continue
            with open(pack_path(build, tf), "rb") as f:
                data = f.read()
            if hashlib.sha256(data).hexdigest() != entry.get("sha256"):
                raise ValueError("the worker's copy is not the published pack")
            tr = fmt.read_trailer(data)
            recs = {str(sym): list(v) for sym, v in (side.get("records") or {}).items()
                    if sym in tr["symbols"] and isinstance(v, list) and len(v) == 2}
        except Exception as e:  # noqa: BLE001 - no keep for this pack: its records are read in full
            log.warning("[ffseed-served] no keep for tf=%s of build %s (%s: %s): its records are read in full, as "
                        "before", tf, build, type(e).__name__, e)
            continue
        if recs:
            out[tf] = Kept(build, data, tr, recs)
    return out, cost


class _OutOfRoom(Exception):
    """A pack's step ran past the room its caller gave the build: the pack stays the worker's."""


# --------------------------------------------------------------------------------------------
# one build
# --------------------------------------------------------------------------------------------

def _popular(asof: date, symbols: List[str]) -> List[str]:
    """`symbols`, the most traded first (the pre-open pass's own order); as they came when that cannot be read."""
    try:
        from api.services import ffseed_preopen
        return ffseed_preopen.popular(asof, symbols)
    except Exception:  # noqa: BLE001 - an order only
        return list(symbols)


class Run:
    """One build's served rows: the reads (`Reader`), and each pack's step (`apply`)."""

    def __init__(self, asof: date, build: str, by_tf: Dict[str, List[str]], *, how: str,
                 order: Optional[Callable[[date, List[str]], List[str]]] = None,
                 splits: Optional[Callable[[str, List[dict]], list]] = None,
                 budget: Optional[float] = None, keep: Optional[Dict[str, Kept]] = None,
                 cost: Optional[Dict[str, float]] = None, room: Optional[float] = None, skipped: Iterable[str] = (),
                 later: Optional[Dict[str, List[str]]] = None, confirming: bool = False, **reader_kw):
        from api.services import ffseed
        #: the run the pre-open pass begins (`confirm_begin`): its reads follow ORDER_CONFIRM, through the builds that
        #: take it over
        self.confirming = bool(confirming)
        #: (the `e` packs) `later`: packs whose reads are queued behind this build's own for the publish AFTER it (the
        #: extended one): read by this run, applied by the owner that takes it over (`eth_step`)
        later = dict(later or {})
        #: (slice A) ext packs of this build that the list does not name: the worker's own rows, said in a line each
        self.skipped = frozenset(skipped)
        self.asof, self.build, self.how = asof, build, how
        self.dry = how != "on"
        self._asof_ymd = int(asof.strftime("%Y%m%d"))
        self._splits = splits if splits is not None else ffseed.unapplied_splits
        self._budget_left = budget_s() if budget is None else float(budget)
        self.budget = self._budget_left
        self._waited = 0.0                                 # seconds waited for reads, in all (the budget counts more)
        self.tfs = tuple(by_tf)                            # (`tfs`: the pack KEYS this build takes)
        self._depth = {key: self._depth_of(key) for key in (*by_tf, *later)}
        #: (the `e` packs) reads of theirs are queued that no extended publish has taken over yet: `close` parks them
        self._eth_owed = any(is_eth(key) for key in (*by_tf, *later))
        self._park_timer: Optional[threading.Timer] = None
        #: (THE PAIRING, dry) the main packs the main build of this run published, or would have, with the server's
        #: rows: set when that build closes and its `e` reads are parked (`_park`)
        self.main_would: Optional[frozenset] = None
        self._order = order or _popular
        #: THE KEEP: the packs of the build devices hold whose records a confirmation may keep, and what each pack's
        #: step cost the build that made it
        self.keep: Dict[str, Kept] = dict(keep or {})
        self._cost_s: Dict[str, float] = dict(cost or {})
        self._asked: Dict[str, int] = {key: len(syms) for key, syms in by_tf.items()}   # symbols asked, a pack
        #: A DEADLINE PASSED IN: the seconds this step may add to the build (None: the budget alone), and what it has
        #: spent of them on the build's thread
        self._room = None if room is None else max(0.0, float(room))
        self._spent = 0.0
        self._todo: List[str] = list(self.tfs)             # the packs of this build not handed to `apply` yet
        _runs.add(self)
        self.read_tfs = self._read_order({**by_tf, **later})
        self.reader = Reader(self._jobs({**by_tf, **later}), self._select, confirm=self._confirmed, to=asof.isoformat(),
                             **reader_kw)
        self.report: Dict[str, dict] = {}
        self._moved: Dict[str, Dict[str, dict]] = {}       # tf -> {symbol: what taking it changed in the pack's stats}

    @staticmethod
    def _depth_of(key: str) -> int:
        """The rows the reads of the pack `key` are cut to: the pack's depth, or an `e` pack's first page."""
        if is_eth(key):
            return ETH_PAGE[tf_of(key)]
        from api.services import ffseed
        return ffseed.depth_for(tf_of(key))

    def _read_order(self, by_tf) -> Tuple[str, ...]:
        return read_order(by_tf, confirm=self.confirming)

    def _jobs(self, by_tf: Dict[str, List[str]]) -> List[tuple]:
        """The reads of `by_tf`, in order: a record the keep lists is CONFIRMED, any other is read in full."""
        out = []
        for tf in self._read_order(by_tf):
            listed = self.keep[tf].records if tf in self.keep else ()
            out += [(tf, s, CONFIRM if s in listed else FULL) for s in self._order(self.asof, [str(x) for x in by_tf[tf]])]
        return out

    def _confirmed(self, tf: str, sym: str, a: Answer) -> Optional[str]:
        """(the reader's `confirm`) Why `a` does not prove the kept record of (tf, sym) unchanged, or None."""
        k = self.keep.get(tf)
        if k is None or sym not in k.records:
            return "no_keep"
        return unchanged(tf, _record_rows(k.data, k.tr, sym), a, k.records[sym], is_eth(tf), keep_window_s(tf))

    def adopt(self, build: str, by_tf: Dict[str, List[str]], room: Optional[float], skipped: Iterable[str] = (),
              budget: Optional[float] = None) -> "Run":
        """THE BUILD TAKES OVER reads begun before it (`confirm_begin`: the pre-open pass's start; a main build's
        `later` reads, for the extended publish): its id, its packs and their symbols (a read not asked yet is queued
        behind its pack's others: `Reader.add`), and the room its caller gives it. `budget` (the extended publish): a
        budget of its own."""
        self.build = build
        self.tfs = tuple(by_tf)
        self.skipped = frozenset(skipped)
        for tf in self.tfs:
            self._depth.setdefault(tf, self._depth_of(tf))
        self._asked.update({key: len(syms) for key, syms in by_tf.items()})
        if budget is not None:
            self._budget_left = self.budget = float(budget)
            self._waited = 0.0
            self.report = {}                               # (the build before logged its own lines: `close`)
        self._todo = list(self.tfs)
        self._room = None if room is None else max(0.0, float(room))
        self._spent = 0.0
        self.read_tfs = self._read_order({**dict.fromkeys(self.read_tfs), **by_tf})
        added = self.reader.add(self._jobs(by_tf))
        log.warning("[ffseed-served] %s build=%s as-of %s takes over the reads begun %.0f s ago: %d asked, %d more "
                    "queued (room %s)", self.how, build, self.asof, self.reader._mono() - self.reader.began,
                    self.reader.total - added, added, "none passed" if self._room is None else f"{self._room:.0f} s")
        return self

    def _cost(self, tf: str) -> float:
        """What this pack's own step costs the build's thread, seconds: the night's measure with a margin, else a
        default; AND ITS CHECK BEFORE PUBLISH (`_check_s`; review K1 of #6716). The room held back for a later pack was
        its step alone: an earlier pack could wait until only that was left, and the daily (last, never kept, a full
        sample to read again) was then REFUSED for a check it had no time for, with every one of its reads landed."""
        c = self._cost_s.get(tf)
        return (c * STEP_MARGIN + 5.0 if c is not None else STEP_S.get(tf, STEP_S_OTHER)) + self._check_s(tf)

    def _check_s(self, tf: str) -> float:
        """What the check before publish of the pack `tf` may take, seconds: the second read of its sample, at the pace
        of this moment, with the step's margin. The sample is drawn from the records read in full in THIS build: every
        record of a pack with no keep (the daily, always), else the ones the keep does not list and the ones whose
        confirmation has found them moved so far; never more than CHECK_SAMPLE."""
        n = self._asked.get(tf, 0)
        k = self.keep.get(tf)
        if k is not None:
            n = max(0, n - len(k.records)) + self.reader.moved_n(tf)
        return min(CHECK_SAMPLE, n) / self.reader.pace() * STEP_MARGIN

    def _select(self, rows: list, tf: str) -> List[dict]:
        if is_eth(tf):
            # AN `e` PACK'S RECORD IS THE CHART'S OWN FIRST PAGE: the answer's rows of both sessions, cut only after
            # the as-of session, by the pack's own function (whether they reach the worker's newest bar is the judge's
            # question: `newest`). No junk floor: the server cuts none (the module doc).
            from api.services import ffseed_eth
            return ffseed_eth._last_rows(rows, self._depth[tf], self._asof_ymd, tf_of(tf), lambda _last: True)
        from api.services import ffseed
        return ffseed.select_window(rows, tf_of(tf), self._depth[tf], self._asof_ymd)

    def start(self) -> None:
        log.warning("[ffseed-served] %s build=%s as-of %s: %d reads begin, in the order %s (pace %.1f a second, budget "
                    "%.0f s)", self.how, self.build, self.asof, self.reader.total, ",".join(self.read_tfs),
                    self.reader.pace(), self.budget)
        if self.keep:
            log.warning("[ffseed-served] %s build=%s: THE KEEP of build %s: %s records are confirmed, not read in "
                        "full", self.how, self.build, next(iter(self.keep.values())).build,
                        json.dumps({tf: len(k.records) for tf, k in self.keep.items()}, sort_keys=True))
        self.reader.start()

    def close(self) -> None:
        """The build is over. Reads of `e` packs that no extended publish has taken over yet go on, PARKED for it
        (`_park`; at most PARK_S); otherwise no read is made after this (`end`). Never raises."""
        try:
            if self._eth_owed and not self.reader.stopped and _park(self):
                return
        except Exception:  # noqa: BLE001 - reads that cannot be parked end here
            log.exception("[ffseed-served] the extended packs' reads could not be parked (their publish begins its own)")
        self.end()

    def end(self) -> None:
        """No read is made after this, and the run's last line is written. Never raises."""
        try:
            if self._park_timer is not None:
                self._park_timer.cancel()
            self._eth_owed = False
            self.reader.stop("closed")
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] the reads could not be stopped")
        self._reads_line()
        self._last_line()

    def reading(self) -> bool:
        """Is a read of this run still to be made?"""
        return not self.reader.stopped and any(self.reader.left(key) for key in self.reader.keys())

    def _reads_line(self) -> None:
        """THE READS OF THIS RUN, in one line at its end (each pre-open pass's, each build's): GETs made in all and per
        pack; per pack the reads asked, the ones that landed (an answer that can be used), the ones that did not, and
        of those the ones taken off the queue when their pack's turn was over; the seconds; the rate (the pass's own
        setting or None, the pace of this moment after any halving, the reads in flight); the order the queue was read
        in. Never raises."""
        try:
            r = self.reader
            with r._cv:
                series = {key: {"asked": n, "landed": r.landed.get(key, 0), "not_landed": max(0, n - r.landed.get(key, 0)),
                                **({"dropped": r.dropped[key]} if r.dropped.get(key) else {})}
                          for key, n in r.asked.items()}
                made, gets = dict(r.made), r.n["gets"]
            log.warning("[ffseed-served] %s build=%s reads: %s", self.how, self.build, json.dumps({
                "gets": gets, "gets_by_series": made, "series": series, "secs": round(r._mono() - r.began, 1),
                "rate": {"set": r.rate, "now": round(r.pace(), 2), "in_flight": r._threads},
                "order": r.keys(), "preopen_pass": self.confirming}, sort_keys=True))
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] the run's reads line failed")

    def _last_line(self, parked: Optional[int] = None) -> None:
        try:
            secs = self.reader._mono() - self.reader.began
            log.warning("[ffseed-served] %s build=%s done: %s", self.how, self.build, json.dumps({
                **({} if parked is None else {"parked_reads_left": parked}),
                "reads": dict(self.reader.n), "asked": self.reader.total, "secs": round(secs, 1),
                "budget_s": round(self.budget, 1), "waited_s": round(self._waited, 1),
                "spent_s": round(self.budget - self._budget_left, 1),
                "stopped": None if self.reader.stopped == "closed" else self.reader.stopped,
                # EVERY RECORD WAS READ INSIDE THE BUDGET: each pack this build handed over was judged, and none of its
                # records stayed the worker's for want of its read (a pack not named for this build is not counted;
                # reads that were stopped are `stopped`, beside it)
                "all_read": bool(self.report) and all(
                    "kept" in r and not r["kept"].get("unread") for tf, r in self.report.items()
                    if tf not in self.skipped and r.get("paired") is not False),
                # (review M5) the replaced bars that differ from the worker's row and are older than the as-of session:
                # the pack reconcile no longer sees them; only bars-api's own vendor check still can
                "differs_from_worker_older": sum((r.get("differs_from_worker") or {}).get("older", 0)
                                                 for r in self.report.values()),
                "packs": {tf: {**{k: r.get(k) for k in ("symbols", "served", "kept", "result")}, "got": self._got(tf, r)}
                          for tf, r in self.report.items()}}, sort_keys=True))
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] the build's last line failed")

    def _got(self, tf: str, r: dict) -> dict:
        """WHAT MEMBERS GOT of the pack `tf` (each build's last line, so each morning's): the records that carry the
        server's rows (`server`), the ones of them the keep confirmed unchanged (`confirmed`), and the ones that
        carried the server's rows in the build devices held and are the worker's rows in this one
        (`back_to_worker`). A pack that was not published with them (no room, a refusal, a failure) carries none:
        every kept record of it went back."""
        keep = r.get("keep") or {}
        if str(r.get("result") or "").startswith(("published", "dry: would publish")):
            return {"server": r.get("served") or 0, "confirmed": keep.get("carried", 0),
                    "back_to_worker": keep.get("back_to_worker", 0)}
        held = self.keep.get(tf)
        return {"server": 0, "confirmed": 0, "back_to_worker": keep.get("listed", len(held.records) if held is not None else 0)}

    @property
    def spent_s(self) -> float:
        """The seconds of the build's own thread its packs' steps have taken (their waits, their checks, their work)."""
        return float(self._spent)

    # ---- one pack
    def apply(self, tf: str, data: bytes, stats: dict) -> Tuple[bytes, dict]:
        """`(data, stats)` of the main pack `tf` as the build made it -> the pack to publish and its stats: the same two
        objects (dry, a refusal, a failure, a pack this module does not take), or the pack with every taken record
        replaced by the server's rows. Never raises."""
        if tf in self.skipped:
            # (slice A) an ext pack this build's list does not name: nothing was read for it, and it says so
            self.report[tf] = {"symbols": stats.get("symbols"), "result": "not read in this build: the worker's own rows"}
            log.warning("[ffseed-served] %s tf=%s build=%s: not read in this build (FFSEED_SERVED_PACKS): the "
                        "worker's own rows, %s symbols", self.how, tf, self.build, stats.get("symbols"))
            return data, stats
        if tf not in self.tfs:
            return data, stats
        t0, budget = self.reader._mono(), self._budget_left
        if tf in self._todo:
            self._todo.remove(tf)
        try:
            if self._room is not None:
                # A DEADLINE PASSED IN: a pack whose own step does not fit what is left stays the worker's, whole
                left, need = self._room - self._spent, self._cost(tf)
                if need > left:
                    self.report[tf] = {"result": f"not taken: {max(0.0, left):.0f} s of the caller's room are left and "
                                                 f"this pack's step needs about {need:.0f} s"}
                    log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build,
                                self.report[tf]["result"])
                    return data, stats
            return self._apply(tf, data, stats)
        except _OutOfRoom as e:
            self.report[tf] = {"result": f"not taken: {e}"}
            self._moved.pop(tf, None)
            log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, self.report[tf]["result"])
            return data, stats
        except Exception as e:  # noqa: BLE001 - this step never costs a build its pack
            log.exception("[ffseed-served] tf=%s: the step FAILED: the worker's own pack is published, as before", tf)
            self.report[tf] = {"result": f"error: {type(e).__name__}"}
            self._moved.pop(tf, None)
            return data, stats
        finally:
            # (review M7) every second of this pack's step counts against the budget (and the caller's room): its
            # wait, its check, its own work
            spent = self.reader._mono() - t0
            self._spent += spent
            self._budget_left = max(0.0, budget - spent)
            self._turn_over(tf)

    def _turn_over(self, tf: str) -> None:
        """THE TURN OF THE PACK `tf` IS OVER (review T4 of #6748). A read of it that has not been made yet can no longer
        be used, so it leaves the queue and the reads behind it begin now. AND THE PAIRING, ahead of its own step: an
        `e` pack of the series of a MAIN pack that does not carry the server's rows (its reads not made in time, a
        refusal, every record equal) will not be taken (`unpaired`), so its reads are not made either: no `e` pack is
        read whose main pack did not land. (Before, a pack the build had passed kept its place in the queue: on a
        trading morning 3,620 reads of a pack already published without them, 20 minutes at the window's pace, ahead
        of a pack that could still be served.) Never raises."""
        try:
            gone = [tf]
            rep = self.report.get(tf) or {}
            took = bool(rep.get("replaced")) and str(rep.get("result") or "").startswith(("published", "dry: would publish"))
            if "/" not in tf and not took:
                gone += [key for key in self.reader.keys() if is_eth(key) and ETH_PAIR.get(tf_of(key)) == tf]
            dropped = self.reader.drop(gone)
            if dropped:
                log.warning("[ffseed-served] %s tf=%s build=%s: its turn is over: %s reads that were not made yet are "
                            "not made%s", self.how, tf, self.build, json.dumps(dropped, sort_keys=True),
                            "" if len(gone) == 1 or took else
                            " (the `e` packs of this series are not read beside a main pack without the server's rows)")
        except Exception:  # noqa: BLE001 - the reads go on as they were queued
            log.exception("[ffseed-served] tf=%s: the reads its turn left could not be taken off the queue", tf)

    def _apply(self, tf: str, data: bytes, stats: dict) -> Tuple[bytes, dict]:
        from api.services import ffseed
        began = time.perf_counter()
        tr = fmt.read_trailer(data)
        n = int(tr["depth"])
        whole_pack = tr.get("whole") is True
        rep: dict = {"symbols": len(tr["symbols"])}
        self.report[tf] = rep
        frame = tr["tf"]                                   # the pack's timeframe (`tf` is its KEY: `5`, `ext/5`)
        eth = is_eth(tf)                                   # an `e` pack: a taken record is the chart's own first page
        if frame != tf_of(tf):
            rep["result"] = f"not taken: a pack of timeframe {frame} under the key {tf}"
        elif frame == "D" and not whole_pack:
            rep["result"] = "not taken: a shallow daily pack (FFSEED_DEPTH_D)"
        elif eth and n < self._depth[tf]:
            rep["result"] = f"not taken: the pack's depth {n} is under the chart's first page ({self._depth[tf]} rows)"
        elif not eth and n != self._depth[tf]:
            rep["result"] = f"not taken: the pack's depth {n} is not the depth the reads were cut to ({self._depth[tf]})"
        if "result" in rep:
            log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, rep["result"])
            return data, stats
        # THE BUDGET: the build waits for this pack's reads only when they can land inside what is left of it; reads that
        # cannot are not waited for at all (the budget is kept for a pack it can still serve), and what is not read
        # keeps the worker's record (`unread`)
        t_in = self.reader._mono()
        need, had = self.reader.eta(tf), self._budget_left
        limit = None                                       # (A DEADLINE PASSED IN) the seconds this pack's step may take
        if self._room is not None:
            limit = max(0.0, self._room - self._spent)
            # ...and it never waits into what the step itself still needs, for this pack and the ones after it
            had = min(had, max(0.0, limit - self._cost(tf) - sum(self._cost(k) for k in self._todo)))
        waited = self.reader.wait(tf, had) if need <= had else 0.0
        self._waited += waited
        if need > had:
            rep["not_waited"] = f"its reads need about {need:.0f} s more, the budget has {had:.0f} s left"
        # (review P2 of #6773) A PACK READ IN PART IS WORSE THAN ONE NOT READ. One replaced record marks the whole pack
        # as served, and the one writer then publishes none of the worker's rows for ANY of its symbols: nothing aligns
        # bars-api to the records that stayed the worker's until the next night. So a pack of a timeframe the one writer
        # writes, with more than UNREAD_MAX of its records unread at its turn, stays the worker's whole: no mark, every
        # symbol of it aligned as with the switch off, and its `e` packs not read (`_turn_over`). Not the daily and the
        # 1m, which the one writer never writes: there each record that is in only adds. Nor an `e` pack, whose regular
        # session nothing aligns once its main pack is served.
        from api.services import one_writer
        if not eth and frame in one_writer.WRITE_TFS and one_writer.publish_mode() == "1":
            answers = (self.reader.answer(tf, sym) for sym in tr["symbols"])
            unread = sum(1 for a in answers if a is None or not a.ok)
            if unread > UNREAD_MAX * len(tr["symbols"]):
                rep["result"] = (f"not taken: {unread} of {len(tr['symbols'])} records are not read at this pack's turn, "
                                 f"over {UNREAD_MAX:.0%} of it: the worker's own rows, which the one writer aligns bars-api to")
                rep["unread"] = unread
                log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, rep["result"])
                return data, stats
        partial = frozenset(tr.get("partial") or ())
        rth_whole = frozenset(tr.get("rth_whole") or ())
        series_from = tr.get("series_from") or {}
        donor = fmt.PackBuilder(frame, asof=tr["asof"], build=tr["build"], depth=n, comp=tr["comp"], whole=whole_pack)
        kept: Dict[str, int] = {}
        names: Dict[str, List[str]] = {}
        equal: List[str] = []
        taken: List[str] = []
        revs: Dict[str, object] = {}
        epochs: Dict[str, object] = {}
        judged: Dict[str, bytes] = {}                      # each replaced record's rows as judged (`_digest`)
        moved: Dict[str, dict] = {}
        per: Dict[str, Tuple[int, int, int, int]] = {}     # symbol -> bars (changed, added; of the changed: as-of, older)
        ages: List[float] = []
        now = self.reader._now()
        # (review M3) the daily is taken only from an answer read AFTER bars-api made its daily of the session final
        not_final, final_at = daily_final(self.asof) if frame == "D" else (None, 0.0)
        if not_final is not None:
            rep["not_final"] = not_final
        k = self.keep.get(tf)                              # THE KEEP of this pack, when there is one
        listed = k.records if k is not None else {}
        carried: set = set()                               # records that are the kept pack's, confirmed unchanged
        reread = unconfirmed = 0
        # (an `e` pack) THE JUNK FLOOR its build cut the worker's records at (the manifest's `junk_floor`), and what
        # the replaced records hold below it: the server's own rows of older sessions, which the first page shows
        floor_iso = str(stats.get("junk_floor") or "") if eth else ""
        floor_ymd = int(floor_iso.replace("-", "")) if len(floor_iso) == 10 else None
        under: Dict[str, int] = {}                         # symbol -> rows of its replaced record below that floor

        def keep(sym: str, why: str) -> None:
            kept[why] = kept.get(why, 0) + 1
            if len(names.setdefault(why, [])) < EXAMPLES:
                names[why].append(sym)

        for i, sym in enumerate(tr["symbols"]):
            if limit is not None and not i % 128 and self.reader._mono() - t_in > limit:
                raise _OutOfRoom(f"its step ran past the {limit:.0f} s of the caller's room that were left")
            a = self.reader.answer(tf, sym)
            if sym in listed:
                if a is None or not a.ok:
                    unconfirmed += 1
                elif not a.kept:
                    reread += 1
            if a is None:
                keep(sym, self.reader.stopped if self.reader.stopped not in (None, "closed") else "unread")
                continue
            if not a.ok:
                keep(sym, a.why)
                continue
            if frame == "D" and (not_final is not None or a.at < final_at):
                keep(sym, "not_final")
                continue
            try:
                worker = _record_rows(data, tr, sym)
                # a kept record: the rows of the pack devices hold, proven unchanged by this build's confirmation
                served = _record_rows(k.data, k.tr, sym) if a.kept else a.rows()
                if frame == "D":
                    why, rows = judge_daily(worker, sym not in partial, served)
                elif eth:
                    why = judge_eth(sym, frame, self._depth[tf], worker, served, sym in series_from, self._splits)
                    rows = served
                else:
                    why = judge_intraday(sym, frame, n, worker, served, sym in rth_whole or sym in series_from,
                                         self._splits)
                    rows = served
                if why is not None:
                    keep(sym, why)
                    continue
                # (the judges allow none: no record ever gets shorter here; an `e` record is the first page, which
                # may be shorter than the worker's deeper cut: `judge_eth`)
                if not eth and len(rows) < len(worker):
                    keep(sym, "fewer_bars")
                    continue
                if known_wrong(sym, frame, rows):          # (review H3) a listed bar is never taken from the server
                    keep(sym, "known_wrong")
                    continue
                ages.append(now - a.at)
                revs[sym], epochs[sym] = a.rev, a.epoch
                if a.kept:
                    carried.add(sym)
                if rows == worker:
                    equal.append(sym)
                    continue
                digest = _digest(rows, frame)
                facts = donor.add_served(sym, rows)
                judged[sym] = digest
            except fmt.SeedError:
                keep(sym, "unencodable")
                revs.pop(sym, None)
                carried.discard(sym)
                continue
            except Exception:  # noqa: BLE001 - one symbol never costs the pack: its own record stays
                log.exception("[ffseed-served] %s tf=%s could not be judged", sym, tf)
                keep(sym, "error")
                revs.pop(sym, None)
                carried.discard(sym)
                continue
            # the marks stay the worker's: a taken record starts and ends where the claim was proven (`whole_claim`)
            if sym in partial:
                donor.mark_partial(sym)
            if sym in rth_whole:
                donor.mark_rth_whole(sym)
            if sym in series_from:
                donor.mark_series_from(sym, int(series_from[sym]))
            taken.append(sym)
            if floor_ymd is not None:
                under[sym] = _below(rows, frame, floor_ymd)
            was = {b["t"]: b for b in worker}
            changed = added = at_asof = 0
            for b in rows:
                if b["t"] not in was:
                    added += 1
                elif was[b["t"]] != b:
                    changed += 1
                    at_asof += ffseed.session_ymd_of(b, tr["tf"]) == self._asof_ymd
            per[sym] = (changed, added, at_asof, changed - at_asof)
            d = {("bars", None): facts["bars"] - len(worker)}
            if not whole_pack:
                d[("short", None)] = int(facts["bars"] < n) - int(len(worker) < n)
            moved[sym] = {k2: v for k2, v in d.items() if v}

        donor_pack = donor.finish() if taken else None
        new = fmt.splice(data, donor_pack, taken) if taken else data
        fault = (shape_fault(data, new, taken) or _decode_fault(new, frame, judged)) if taken else None
        done_at = time.perf_counter()
        # THE CHECK, part b: the records read in full in THIS build (a kept record's check is its own confirmation)
        fresh = sorted(sym for sym in taken if sym not in carried)
        cap = None if limit is None else max(0.0, limit - (self.reader._mono() - t_in))
        check = self._check(tf, new, fresh, revs, cap) if fault is None else {}
        dropped = 0
        if fault is None and check.get("why") and not check.get("differ") and carried and fresh:
            # the sample could not be read (no time left, the door) or the reads went stale: the records read in full
            # go back to the worker's; the kept ones, each confirmed by its own second read, stay
            for sym in fresh:
                keep(sym, "unchecked")
            dropped, taken = len(fresh), [sym for sym in taken if sym in carried]
            judged = {sym: judged[sym] for sym in taken}
            new = fmt.splice(data, donor_pack, taken) if taken else data
            fault = (shape_fault(data, new, taken) or _decode_fault(new, frame, judged)) if taken else None
            check = dict(check, dropped=dropped)
            check.pop("why")
        served_n = len(equal) + len(taken)
        bars = {"changed": sum(per[sym][0] for sym in taken), "added": sum(per[sym][1] for sym in taken)}
        # (review M5) the replaced bars that are not the worker's row: the pack reconcile no longer sees them
        differs = {"asof_session": sum(per[sym][2] for sym in taken), "older": sum(per[sym][3] for sym in taken)}
        rep.update({"served": served_n, "equal": len(equal), "replaced": len(taken), "kept": dict(sorted(kept.items())),
                    "share": round(served_n / max(1, len(tr["symbols"])), 4), "bars": bars, "names": names,
                    "differs_from_worker": differs,
                    "waited_s": round(waited, 1), "unread": self.reader.left(tf),
                    "layers": dict(sorted((self.reader.layers.get(tf) or {}).items())),
                    "age_s": round(max(ages), 1) if ages else None,
                    "t_base_replaced": sum(1 for sym in taken if sym in (tr.get("t_base") or {}))})
        if eth:
            rep["page"] = self._depth[tf]
            rep["bytes"] = {"worker": len(data), "after": len(new)}
            # the records that stay the worker's keep the worker's cut: no row of a session older than the junk floor
            # (they wait for the server and the lake below it, as today); a replaced record is not cut there
            rep["kept_from_worker"] = {"records": sum(kept.values()), "no_row_older_than": floor_iso or None}
            rep["below_floor"] = None if floor_ymd is None else {
                "records": sum(1 for sym in taken if under.get(sym)), "bars": sum(under.get(sym, 0) for sym in taken)}
        if k is not None:
            why_moved = dict(sorted((self.reader.moved.get(tf) or {}).items()))
            now_served = set(equal) | set(taken)
            rep["keep"] = {"from": k.build, "listed": sum(1 for sym in tr["symbols"] if sym in listed),
                           "carried": len(carried), "moved": sum(why_moved.values()), "moved_why": why_moved,
                           "reread": reread, "unconfirmed": unconfirmed,
                           # the records that carried the server's rows in the build devices hold and are the
                           # worker's rows in this one
                           "back_to_worker": sum(1 for sym in tr["symbols"] if sym in listed and sym not in now_served)}
        rep["decoded"] = len(judged) if taken and fault is None else 0
        # THE NIGHTLY PROBE (review H3): the symbols whose record holds a listed bad print in the worker's own pack
        # (`worker`) and in the pack with this step's records (`after`: never one more than `worker`). `kept.known_wrong`
        # beside it is the server's side: the answers that held a listed bar tonight
        try:
            mine = _bad_prints_in(data, tr)
            rep["bad_prints"] = {"worker": mine, "after": _bad_prints_in(new, fmt.read_trailer(new)) if taken else mine}
        except Exception:  # noqa: BLE001 - a count only
            log.exception("[ffseed-served] tf=%s: the bad-print probe of the pack failed", tf)
        rep["check"] = {key: v for key, v in check.items() if key != "why"}
        # what the step itself cost the build, beside the wait for its reads (`waited_s`) and the check's reads
        rep["step_s"] = round(max(0.0, done_at - began - waited), 1)
        refusal = fault or check.get("why")
        if refusal:
            rep["result"] = f"REFUSED: {refusal}"
            log.error("[ffseed-served] %s tf=%s build=%s REFUSED (%s): the worker's own records are published, as "
                      "before. %s", self.how, tf, self.build, refusal, json.dumps(rep, sort_keys=True))
            return data, stats
        if not self.dry and not is_ext(tf):
            # THE SIDECAR (THE KEEP): what a rebuild of this session needs to keep these records. Never the daily's
            # records: no revision covers the served daily rows.
            write_side(self.build, self.asof.isoformat(), tf,
                       {} if frame in fmt.DATE_TFS else {sym: [revs[sym], epochs.get(sym)] for sym in equal + taken
                                                      if revs.get(sym) is not None},
                       rep["step_s"], check.get("secs") or 0.0)
        if self.dry or not taken:
            rep["result"] = ("dry: would publish" if self.dry else "published") + (" (no record differs)" if not taken else "")
            log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, json.dumps(rep, sort_keys=True))
            return data, stats
        st = copy.deepcopy(stats)
        for sym in taken:
            ffseed.move_counts(st, moved[sym], 1)
        # THE MANIFEST SAYS IT (`ffseed.manifest_entry`: the entry's `served`). The one writer reads it there
        # (`one_writer.stood_down`): it publishes none of the worker's rows for this pack's symbols and carries no day
        # because this pack differs from the build before or after it (bars-api would install them over its own)
        st["served"] = {"records": served_n, "replaced": len(taken), "of": len(tr["symbols"])}
        self._moved[tf] = {sym: moved[sym] for sym in taken}
        rep["result"] = "published"
        log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, json.dumps(rep, sort_keys=True))
        return new, st

    def _check(self, tf: str, new: bytes, taken: List[str], revs: Dict[str, object], max_s: Optional[float] = None) -> dict:
        """THE CHECK BEFORE PUBLISH, part b: a seeded sample of the replaced records `taken` read again, each compared
        with its record decoded from `new` (the bytes that would be published) by `raw_fault`: against the answer's
        rows as they came. `why`: the refusal, when there is one. A stale-marked answer that differs is read once
        more (the stored rows, a refresh behind them) and that answer decides. A daily's first CHECK_LIVE are asked as
        the chart asks; one whose as-of volume alone moved (`asof_volume_moved`) is `moved`, never `differ`: before
        (2026-12-29) one such record in the 299 refused the whole daily pack, on nearly every trading night."""
        seed = int.from_bytes(hashlib.sha256(f"{self.build}/{tf}/served".encode()).digest()[:8], "big")
        sample = random.Random(seed).sample(taken, min(CHECK_SAMPLE, len(taken)))
        out: dict = {"sample": len(sample), "of": len(taken), "same": 0, "moved": 0, "unread": 0, "differ": []}
        if not sample:
            return out
        tr = fmt.read_trailer(new)
        t0 = self.reader._mono()
        first_why = None
        # (`max_s`: A DEADLINE PASSED IN leaves the check no more than this)
        max_s = CHECK_MAX_S if max_s is None else min(CHECK_MAX_S, max_s)
        daily = tr["tf"] == "D"
        with self.reader.front():
            for i, sym in enumerate(sample):
                if self.reader._mono() - t0 > max_s:
                    out["unread"] += 1
                    continue
                live = daily and i < CHECK_LIVE
                a = self.reader.read_now(tf, sym, live=live)
                why = raw_fault(tr["tf"], _record_rows(new, tr, sym), a.raw, is_eth(tf)) if a.ok else None
                if a.ok and why is not None and a.stale:
                    out["stale"] = out.get("stale", 0) + 1
                    a = self.reader.read_now(tf, sym, after=STALE_REREAD_S, live=live)
                    why = raw_fault(tr["tf"], _record_rows(new, tr, sym), a.raw, is_eth(tf)) if a.ok else None
                if not a.ok:
                    out["unread"] += 1
                elif why is None:
                    out["same"] += 1
                elif a.rev is not None and revs.get(sym) is not None and a.rev != revs[sym]:
                    out["moved"] += 1                      # the server rewrote this series between the two reads
                elif daily and asof_volume_moved(_record_rows(new, tr, sym), a.raw):
                    out["moved"] += 1                      # ...or the one number of a daily no revision covers
                    out["asof_volume"] = out.get("asof_volume", 0) + 1
                else:
                    out["differ"].append(sym)
                    first_why = first_why or f"{sym}: {why}"
        out["secs"] = round(self.reader._mono() - t0, 1)
        if out["differ"]:
            out["why"] = (f"{len(out['differ'])} of {len(sample)} sampled records differ from a second read of the "
                          f"server though its history_rev did not move ({', '.join(out['differ'][:EXAMPLES])}; "
                          f"{first_why})")
        elif out["unread"] > CHECK_UNREAD_MAX * len(sample):
            out["why"] = f"the check could not be made: {out['unread']} of {len(sample)} sampled records were not read again"
        elif out["moved"] > CHECK_MOVED_MAX * len(sample):
            out["why"] = (f"{out['moved']} of {len(sample)} sampled records were rewritten on the server between the "
                          f"two reads: the rows read are not the rows served now")
        return out

    def before_v1(self, tf: str, data: bytes, stats: dict) -> dict:
        """(DUAL-PUBLISH) The stats `ffseed_parallel.PackPool.v1_of` starts from. The version 1 copy of the daily pack
        holds each `t_base` symbol as the WORKER's store gives it, clipped at 1970 (built again there), so what taking
        such a symbol moved in `stats` is taken back first. Never raises."""
        try:
            from api.services import ffseed
            moved = self._moved.get(tf) or {}
            named = [s for s in (fmt.read_trailer(data).get("t_base") or {}) if s in moved]
            if not named:
                return stats
            st = copy.deepcopy(stats)
            for sym in named:
                ffseed.move_counts(st, moved[sym], -1)
            return st
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] tf=%s: the version 1 copy's counts could not be set", tf)
            return stats


#: the reads no build owns at this moment, until one takes them over: the ones `confirm_begin` began, and the `e`
#: packs' reads a main build left running for the extended publish after it (PARKED: `_park`)
_early: Optional[Run] = None
_early_lock = threading.Lock()
_wall = time.time
#: every run of this process that is still held somewhere (`confirm_due`: does one of them still read?)
_runs: "weakref.WeakSet" = weakref.WeakSet()


def _park(run: Run) -> bool:
    """PARKED (`Run.close` of a build that queued `e` reads for the publish after it): the reads go on, owned by no
    build, until `eth_step` takes them over or PARK_S passes (`_unpark`). The build's own answers and kept packs are
    dropped here: only the `e` packs' are still needed."""
    global _early
    left = sum(run.reader.left(key) for key in run.read_tfs if is_eth(key))
    run.main_would = frozenset(tf for tf, r in run.report.items() if "/" not in tf and r.get("replaced")
                               and str(r.get("result") or "").startswith(("published", "dry: would publish")))
    run._last_line(parked=left)                            # (the build's own last line, before its packs are dropped)
    dropped = run.reader.forget(is_eth)
    run.keep = {key: k for key, k in run.keep.items() if is_eth(key)}
    with _early_lock:
        old, _early = _early, run
    if old is not None and old is not run:
        old.end()
    if run._park_timer is not None:
        run._park_timer.cancel()                           # (begun at the confirmations' own hour: `confirm_begin`)
    t = run._park_timer = threading.Timer(PARK_S, _cpu_pin.bg(_unpark), args=(run,))
    t.daemon = True
    t.start()
    log.warning("[ffseed-served] %s build=%s: the extended packs' reads go on for their publish: %d left, parked at "
                "most %d s (%d answers of this build's own packs dropped)", run.how, run.build, left, PARK_S, dropped)
    return True


def _unpark(run: Run) -> None:
    """(the timer of a run no build owns) No publish took its reads over: they end here. Never raises."""
    global _early
    try:
        with _early_lock:
            mine = _early is run
            if mine:
                _early = None
        if mine:
            log.warning("[ffseed-served] the reads waiting for a publish since %.0f s were taken over by none: they end",
                        run.reader._mono() - run.reader.began)
            run.end()
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-served] the parked reads could not be ended")


def _eth_later(asof: date) -> Dict[str, List[str]]:
    """(a main build's `_begin`) {`eth/<tf>`: the symbols the extended packs of `asof` are built from
    (`ffseed_eth.universe`)} for the `e` packs FFSEED_SERVED_PACKS names, when an extended publish of `asof` can still
    follow this build (the packs are on, the session's quiet gap is not over); else {}. Never raises."""
    try:
        keys = eth_keys()
        if not keys:
            return {}
        from api.services import ffseed_eth, ffseed_intraday
        if not ffseed_eth.enabled() or _wall() >= ffseed_intraday.gap_end(asof):
            return {}
        syms = [str(s).upper() for s in ffseed_eth.universe(asof) if s]
        return {key: list(syms) for key in keys} if syms else {}
    except Exception:  # noqa: BLE001 - the extended publish begins its own reads
        log.exception("[ffseed-served] the extended packs' reads could not be queued with the build (their publish "
                      "begins its own)")
        return {}


def begin(asof: date, build: str, by_tf: Dict[str, List[str]], room_s: Optional[float] = None) -> Optional[Run]:
    """The served rows of one build (`ffseed.build`'s `served`): None when FFSEED_SERVED is off or names no pack of
    this build, else its reads, begun. `by_tf`: {pack key: its symbols} (a main pack's key is its timeframe, an ext
    pack's `ext/<tf>`), in the order the packs are built; the packs taken are the ones FFSEED_SERVED_PACKS and
    FFSEED_SERVED_TFS name (`wanted`). `room_s` (A DEADLINE PASSED IN): the seconds this step may add to the build. A
    rebuild of the published session keeps what it can (THE KEEP), and takes over the reads `confirm_begin` began."""
    return _begin(asof, build, by_tf, mode(), room_s=room_s)


def _begin(asof: date, build: str, by_pack: Dict[str, List[str]], how: str, room_s: Optional[float] = None,
           follow: bool = False, **kw) -> Optional[Run]:
    """`begin` for the mode `how` (`run_pass`: "dry", with its own budget and deadline in `kw`; `follow`: its stage
    that judges the `e` packs comes next, so their reads are queued behind this one's, as behind a nightly build's)."""
    global _early
    with _early_lock:
        early, _early = _early, None
    mine = {key: list(syms) for key, syms in by_pack.items() if wanted(key) and not is_eth(key)}
    if how == "off":
        if early is not None:
            early.end()
        return None
    if early is not None and (early.asof != asof or early.how != how or early.reader.stopped or kw):
        early.end()                                        # (a pass, with a budget and deadline of its own, begins its own reads)
        early = None
    skipped = [key for key in by_pack if is_ext(key) and key not in mine] if ext_named() else []
    if early is not None and not mine and not early._eth_owed:
        early.end()                                        # (this build takes no pack, and no extended publish waits)
        early = None
    if early is not None:
        # (reads of `e` packs it holds stay queued and owed: this build's `close` parks them for the extended publish)
        return early.adopt(build, mine, room_s, skipped)
    # (the `e` packs) their reads are queued behind this build's own and outlive it: `Run.close`, `eth_step`. By a
    # pass that publishes nothing only for its own next stage (`follow`)
    later = _eth_later(asof) if follow or not kw else {}
    if not mine and not later:
        return None
    keep, cost = load_keep(asof, [*mine, *later])
    run = Run(asof, build, mine, how=how, keep=keep, cost=cost, room=room_s, skipped=skipped, direct=door()[1],
              later=later, **kw)
    run.start()
    return run


def confirm_begin(asof: date, until: Optional[float] = None) -> Optional[Run]:
    """THE KEEP, BEGUN EARLY (at the confirmations' own hour, `confirm_tick`, and by the pre-open pass when it begins:
    `ffseed_preopen.run`): the confirmations of the records the published build of `asof` keeps, the full reads of its
    other records and of the daily, started now and read beside the pass's own work; the build the pass makes
    afterwards takes them over (`begin`). The pass finds the ones begun at their own hour and lets them go on. `until`
    (unix s): no read at or after it, and a run no build has taken over by then ends. None with the switch off or
    nothing to keep (the build then begins its reads itself, as before). Never raises."""
    global _early, _begun_for
    try:
        how = mode()
        if how == "off":
            return None
        _begun_for = asof.isoformat()                         # (before the work: a failure is not tried every minute)
        with _early_lock:
            early = _early
        if early is not None and early.confirming and (early.asof, early.how) == (asof, how) and not early.reader.stopped:
            log.warning("[ffseed-served] %s as-of %s: the confirmations begun %.0f s ago go on: %s", how, asof,
                        early.reader._mono() - early.reader.began,
                        json.dumps({key: early.reader.left(key) for key in early.reader.keys()}))
            return early
        want = [tf for tf in tfs() if wanted(tf)]             # (the main packs FFSEED_SERVED_PACKS and _TFS name)
        want += list(eth_keys())                              # ...and the `e` packs: the pass may publish them again
        keep, cost = load_keep(asof, want)
        if not keep:
            return None
        by_tf: Dict[str, List[str]] = {tf: list(k.tr["symbols"]) for tf, k in keep.items()}
        main_syms = sorted({sym for key, syms in by_tf.items() if "/" not in key for sym in syms})
        if "D" in want and main_syms:
            # the daily is read in full: the symbols the kept main packs name (one the daily pack alone holds is
            # queued when the build takes over)
            by_tf["D"] = main_syms
        # THE PASS'S OWN ORDER AND RATE: ORDER_CONFIRM (what the pass's build hands over first, and what members open
        # most, first), at `preopen_pace` (one setting, a ceiling in code), with the reads in flight that rate needs
        rate = preopen_pace()
        run = Run(asof, "(before its build)", by_tf, how=how, keep=keep, cost=cost, direct=door()[1], confirming=True,
                  rate=rate, threads=in_flight(rate), deadline=until)
        with _early_lock:
            old, _early = _early, run
        if old is not None:
            old.end()
        if until is not None:
            t = run._park_timer = threading.Timer(max(1.0, until - _wall()), _cpu_pin.bg(_unpark), args=(run,))
            t.daemon = True
            t.start()
        run.start()
        return run
    except Exception:  # noqa: BLE001 - the build begins its own reads, as before
        log.exception("[ffseed-served] the confirmations could not begin before the build")
        return None


def confirm_end() -> None:
    """The pass that began the early reads is over: any that no build took over stop here. Never raises."""
    global _early
    try:
        with _early_lock:
            early, _early = _early, None
        if early is not None:
            early.end()
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-served] the early reads could not be stopped")


# ---- the confirmations' own hour (THE KEEP, the module doc) ----------------------------------------------------------------
_begun_for: Optional[str] = None                               # the session whose confirmations this process began last


def confirm_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose confirmations should begin now, ahead of its pre-open pass, or None:
      * the switch off, the lead 0, that pass's hour more than `confirm_lead_s` away, or the confirmations begun already
        (by either: once a session);
      * no session the next morning (a weekend, a holiday): the pass then reads every symbol for hours and its build is
        made long after these reads would be: they begin with it, as before;
      * no such pass to come (`ffseed_preopen.starts_in`: off, done, too late, the session's own packs not out);
      * a build under way, or another run's reads: going on, or waiting for their publish (a night's `e` reads, PARKED);
      * `e` packs named that the night has not published yet (what is confirmed is what devices hold), until the pass's
        own hour."""
    lead = confirm_lead_s()
    if mode() == "off" or lead <= 0:
        return None
    from api.services import ffseed, ffseed_eth, ffseed_intraday, ffseed_preopen
    now = now or datetime.fromtimestamp(_wall(), ffseed.ET)
    asof = ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN)
    begins = ffseed_preopen.start_ts(asof)
    if (begins - now.timestamp() > lead or asof.isoformat() == _begun_for or not ffseed_preopen.main_enabled()
            or ffseed_intraday.gap_end(asof) - begins > 12 * 3600):
        return None
    ahead = ffseed_preopen.starts_in(now)
    if ahead is None or ffseed.building() or _early is not None or any(run.reading() for run in list(_runs)):
        return None
    if ahead > 0 and eth_keys() and ffseed_eth.enabled() and str((ffseed_eth._held() or {}).get("asof") or "") != asof.isoformat():
        return None
    return asof


def confirm_tick(now: Optional[datetime] = None) -> Optional[Run]:
    """One look at the clock: the confirmations begin when `confirm_due` names a session, once, to the end of its quiet
    gap at most. Never raises."""
    try:
        asof = confirm_due(now)
        if asof is None:
            return None
        from api.services import ffseed_intraday
        return confirm_begin(asof, until=float(ffseed_intraday.gap_end(asof)))
    except Exception:  # noqa: BLE001 - the pre-open pass begins them, as before
        log.exception("[ffseed-served] the confirmations' own hour could not be judged (the pre-open pass begins them)")
        return None


def _clock_loop() -> None:
    while True:
        time.sleep(CLOCK_S)
        confirm_tick()


def clock_start() -> bool:
    """(`ffseed.start_ffseed_builder`) The thread of the confirmations' own hour. None with the switch off (a variable
    changes with a restart). Never raises: without it the pre-open pass begins them."""
    try:
        if mode() == "off" or confirm_lead_s() <= 0:
            return False
        threading.Thread(target=_cpu_pin.bg(_clock_loop), daemon=True, name="ffseed-served-clock").start()
        return True
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-served] the confirmations' clock did not start (the pre-open pass begins them)")
        return False


# --------------------------------------------------------------------------------------------
# the extended-hours packs of the main symbols (the `e` packs)
# --------------------------------------------------------------------------------------------

def _keep_copy(build: str, key: str, data: bytes) -> None:
    """The worker's own copy of an `e` pack published with the server's rows (`pack_path`: what a rebuild of the
    session keeps from, beside its sidecar), and the copies of every build before the last one dropped. Never raises:
    with no copy, a rebuild reads every record in full."""
    import shutil
    try:
        path = pack_path(build, key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
        root = os.path.dirname(os.path.dirname(path))
        for name in sorted(n for n in os.listdir(root) if n != build)[:-1]:   # (the build before this one stays)
            shutil.rmtree(os.path.join(root, name), ignore_errors=True)
    except Exception as e:  # noqa: BLE001
        log.warning("[ffseed-served] no local copy of %s of extended build %s could be kept (%s): a rebuild of this "
                    "session reads every record of it in full", key, build, type(e).__name__)


def eth_step(asof: date, m: dict, packs: Dict[str, bytes], room_s: Optional[float] = None,
             main: Optional[dict] = None, *, dry_until: Optional[float] = None) -> Optional[dict]:
    """THE EXTENDED-HOURS PACKS (`ffseed_eth.publish`, after its build and before its uploads): each `e` pack of the
    extended build `m` that FFSEED_SERVED_PACKS names, with every taken record replaced by the server's rows (the
    module doc). `packs` {timeframe: bytes} and that pack's entry in `m["tfs"]` (bytes, sha256, bars, short, and the
    `served` mark `one_writer.publish_eth` stands down on) are changed IN PLACE, together, for a pack published with
    them; in dry, on a refusal or on a failure a pack and its entry stay as they are. The reads are the ones a main
    build queued (parked), the pre-open pass began (`confirm_begin`), or begun here. `room_s`: the seconds this step
    may add to the publish. `main`: the published main manifest this extended build follows (THE PAIRING, `unpaired`:
    an `e` pack is taken only beside a main pack of its series that carries the server's rows; one that is not says
    why, is the worker's pack, and none of its reads is begun here). `dry_until` (`run_pass` alone: its stage of these
    packs): judged as in dry whatever FFSEED_SERVED says, the reads ending at that moment (unix seconds), which is the
    step's budget too. Returns each pack's report; None with the switch off or no `e` pack named. Never raises."""
    global _early
    try:
        how, budget, limit = mode(), budget_s(), {}
        if dry_until is not None:
            how, budget, limit = "dry", max(0.0, dry_until - time.time()), {"deadline": dry_until}
        with _early_lock:
            early, _early = _early, None
        if early is not None and how != "off" and (early.asof != asof or early.how != how or early.reader.stopped):
            early.end()
            early = None
        # (the order the packs are stepped in is the order their reads were queued in: the pass's own, when it began them)
        keys = [key for key in read_order({f"{ETH}/{tf}": () for tf in packs},
                                          confirm=early is not None and early.confirming) if wanted(key)]
        if how == "off" or not keys:
            if early is not None:
                early.end()
            return None
        build = str(m["build"])
        # THE PAIRING: in dry no mark is written, so the main build of this very run says what it would have published
        # (a dry step with no such build behind it refuses nothing: its lines are the rehearsal)
        would = early.main_would if how == "dry" and early is not None else None
        refused: Dict[str, dict] = {}
        if main is not None and not (how == "dry" and would is None):
            for key in keys:
                why = unpaired(key, main, asof, would)
                if why is not None:
                    refused[key] = {"symbols": m["tfs"][tf_of(key)].get("symbols"), "served": 0, "paired": False,
                                    "result": f"not taken: {why}"}
                    log.warning("[ffseed-served] %s tf=%s build=%s: %s", how, key, build, refused[key]["result"])
        keys = [key for key in keys if key not in refused]
        if early is not None and refused:
            early.reader.drop(refused)                     # (review T4 of #6748) a pack that is not taken is not read
        if not keys and early is None:
            return refused
        by_key = {key: [str(sym) for sym in fmt.read_trailer(packs[tf_of(key)])["symbols"]] for key in keys}
        if early is not None:
            run = early.adopt(build, by_key, room_s, budget=budget)
        else:
            keep, cost = load_keep(asof, by_key)
            run = Run(asof, build, by_key, how=how, keep=keep, cost=cost, room=room_s, direct=door()[1], budget=budget,
                      **limit)
            run.start()
        run.report.update(refused)                         # (its last line names them too: `got` server 0)
        try:
            for key in keys:
                tf = tf_of(key)
                entry, data = m["tfs"][tf], packs[tf]
                new, st = run.apply(key, data, {"symbols": entry.get("symbols"), "bars": entry.get("bars"),
                                                "short": entry.get("short"), "junk_floor": m.get("junk_floor")})
                if new is not data:
                    fields = {"bytes": len(new), "sha256": hashlib.sha256(new).hexdigest(), "bars": st["bars"],
                              "short": st["short"], "served": st["served"]}
                    packs[tf] = new
                    entry.update(fields)
                    _keep_copy(build, key, new)
        finally:
            run.end()
        return dict(run.report)
    except Exception:  # noqa: BLE001 - this step never costs the extended publish a pack
        log.exception("[ffseed-served] the extended packs' step FAILED: the worker's own packs are published, as before")
        return None


# --------------------------------------------------------------------------------------------
# the dry pass that publishes nothing (slice A)
# --------------------------------------------------------------------------------------------

def _pass_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _PASS_FILE)


def _pass_spent() -> str:
    try:
        with open(_pass_path(), encoding="ascii") as f:
            return f.read().strip()
    except Exception:  # noqa: BLE001
        return ""


def _spend_pass(raw: str) -> bool:
    try:
        tmp = _pass_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            f.write(raw)
        os.replace(tmp, _pass_path())
        return True
    except Exception:  # noqa: BLE001
        return False


_pass_said = ""


def pass_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session FFSEED_SERVED_PASS asks ONE dry pass of, when that is due: the value names the newest closed session,
    that session's build is published and no build is due, it is not market hours, and this value was not run before
    (`.ffseed_served_pass`; a `#suffix` makes a value new). Else None; why is logged once a value and reason."""
    raw = os.environ.get(PASS_ENV, "").strip()
    if not raw:
        return None

    def no(why: str) -> None:
        global _pass_said
        if _pass_said != f"{raw}|{why}":
            _pass_said = f"{raw}|{why}"
            log.warning("[ffseed-served] %s=%s: no pass now (%s)", PASS_ENV, raw, why)
        return None
    try:
        want = date.fromisoformat(raw.split("#", 1)[0].strip())
    except ValueError:
        return no("not YYYY-MM-DD")
    from api.services import ffseed
    now = now or datetime.now(ffseed.ET)
    if _pass_spent() == raw:
        return no("already run: add or change a #suffix to run it again")
    if in_market_hours(now):
        return no("market hours")
    if want != ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN):
        return no("not the newest closed session")
    if ffseed._read_marker() < int(want.strftime("%Y%m%d")) or ffseed.should_build(now):
        return no("that session's build is not published yet")
    room, what = pass_room(want, now)
    if room < PASS_MIN_S:
        return no(f"the builder loop's next step is too near: {what}")
    return want


def pass_room(asof: date, now: Optional[datetime] = None) -> Tuple[float, str]:
    """(seconds a pass of `asof` begun now may hold the builder loop's turn, what bounds it: a name with no number in
    it, so `pass_due` says "no pass now" ONCE a reason, not every turn): 0.0 while another step of
    the loop is due or waiting (a held rebuild, the extended-hours packs of the published session, the pre-open pass),
    else the time to the nearest one that WILL be due: the pre-open pass's start, the next session's 04:00 ET (after it
    this session can no longer be built), the next market hours. A step this cannot ask about counts as waiting.
    (The nightly build of the next session comes after that session's 04:00 ET, so it is never the nearest.)"""
    from api.services import ffseed, ffseed_eth, ffseed_intraday, ffseed_preopen
    now = now or datetime.now(ffseed.ET)
    ts = now.timestamp()
    try:
        if ffseed.read_held() is not None:
            return 0.0, "a held rebuild waits for its W / M"
        if ffseed_preopen.due(now) is not None:
            return 0.0, "the pre-open pass is due"
        if ffseed_eth.enabled():
            main = ffseed._read_published_manifest() or {}
            held = ffseed_eth._held()
            iso = asof.isoformat()
            if str(main.get("asof") or "") == iso and not ffseed_intraday.cannot_run(asof, ts):
                if not held or str(held.get("asof") or "") < iso:
                    if ffseed_eth._tries.get(iso, 0) < ffseed_eth.MAX_TRIES:
                        return 0.0, "the extended-hours packs of the published session are not out yet"
                elif ffseed_eth.rebuild_due(asof, main, held) is not None:
                    return 0.0, "the extended-hours packs are to be built again"
        bounds = [(float(ffseed_intraday.gap_end(asof)) - ts, "the next session's 04:00 ET")]
        if ffseed_preopen.enabled():
            st = ffseed_preopen.load_state()
            done = st.get("asof") == asof.isoformat() and (st.get("done") or ffseed_preopen._tries(st, asof.isoformat())
                                                           >= ffseed_preopen.MAX_TRIES)
            if not done:
                bounds.append((float(ffseed_preopen.start_ts(asof)) - ts, "the pre-open pass's start"))
        t = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
        for _ in range(8 * 24 * 12):                       # the next market hours, to 5 minutes, a week ahead
            t += timedelta(minutes=5)
            if in_market_hours(t):
                bounds.append(((t - now).total_seconds(), "the next market hours"))
                break
        room, what = min(bounds)
        return max(0.0, room), what
    except Exception:  # noqa: BLE001 - what cannot be asked counts as waiting: no pass
        log.exception("[ffseed-served] the room for a pass could not be read (no pass now)")
        return 0.0, "the builder loop's next step could not be read"


def pass_stages() -> Tuple[str, ...]:
    """The stages of a dry pass, in order: the families of packs FFSEED_SERVED_PACKS names (the `e` packs only while
    the worker makes them)."""
    from api.services import ffseed_eth
    named = (("main", "main" in packs()), (ETH, bool(eth_keys()) and ffseed_eth.enabled()), (EXT, ext_named()))
    return tuple(name for name, on in named if on)


def _cut_short(report: Dict[str, dict]) -> Optional[str]:
    """Why the reads behind `report` were stopped before every pack of it was read, or None."""
    for r in report.values():
        for why in ("door_failing", "market_hours", "deadline"):
            if (r.get("kept") or {}).get(why):
                return why
    return None


def run_pass(asof: date) -> Optional[dict]:
    """ONE DRY PASS of `asof`, publishing nothing: local builds of the session (nothing is uploaded, named or pruned),
    each pack FFSEED_SERVED_PACKS names judged against the server's rows as the nightly path judges it, every line
    logged as `dry`. Whatever FFSEED_SERVED says (this never publishes). The value of the variable is recorded as run
    BEFORE the work. Returns {pack: its report}, or None. Never raises.

    IN STAGES (2026-12-29), one family of packs each, in the order their verdicts are needed (`pass_stages`):
      main  `ffseed.build` with no ext symbol;
      eth   `ffseed_eth.build`, judged by `eth_step`, the extended publish's own step: beside what the stage before it
            would have published (THE PAIRING), with the reads that stage queued behind its own;
      ext   `ffseed.build` again: its main packs are built (an ext pack is made only beside a fit one) and not judged.
    One build judged them all before, and never the `e` packs. It hands each ext pack over right behind its main pack,
    1m first, and the 1m is what an ext pass reads last: the main 5m to daily were judged only after every ext read, 4
    to 8 hours later. The stages share one deadline. A stage whose reads were stopped (the door failing, the deadline,
    the market hours) is the last one, and so is a main stage that could not be built; the `e` stage failing costs the
    ext stage nothing."""
    from api.services import ffseed, ffseed_eth, ffseed_parallel
    raw = os.environ.get(PASS_ENV, "").strip()
    try:
        longest = max(60.0, float(os.environ.get("FFSEED_SERVED_PASS_MAX_S", "") or PASS_MAX_S))
    except (TypeError, ValueError):
        longest = float(PASS_MAX_S)
    # (review M6b) the pass holds the loop's turn: its reads end before the next step of the loop is due. Read BEFORE
    # the value is spent: a pass that is not begun can be asked again with the same value.
    room, what = pass_room(asof)
    if room < PASS_MIN_S:
        log.warning("[ffseed-served] the pass of %s is not begun: the builder loop's next step is too near (%s)",
                    asof, what)
        return None
    if room - PASS_MARGIN_S < longest:
        longest = room - PASS_MARGIN_S
        log.warning("[ffseed-served] the pass of %s reads for at most %.0f s: %s is %.0f s away", asof, longest, what,
                    room)
    if not _spend_pass(raw):
        log.warning("[ffseed-served] the pass of %s could not be recorded in %s: not run (it would run every turn)",
                    asof, _pass_path())
        return None
    stages, end = pass_stages(), time.time() + longest

    def drop(*_a, **_k) -> None:                           # a pack of these builds goes nowhere
        return None

    def judge(stage: str) -> Dict[str, dict]:
        if stage == ETH:
            m, made = ffseed_eth.build(asof)               # (local: `ffseed_eth.publish` uploads, never `build`)
            return eth_step(asof, m, made, main=ffseed._read_published_manifest() or {}, dry_until=end) or {}
        runs: List[Run] = []

        def served(a: date, build: str, by_pack: Dict[str, List[str]]) -> Optional[Run]:
            mine = {key: syms for key, syms in by_pack.items() if is_ext(key) == (stage == EXT)}
            run = _begin(a, build, mine, "dry", follow=stage == "main" and ETH in stages,
                         budget=max(0.0, end - time.time()), deadline=end)
            if run is not None:
                runs.append(run)
            return run
        with ffseed_parallel.nightly_packs():
            ffseed.build(asof=asof, on_pack=drop, on_ext=drop, served=served,
                         **({} if stage == EXT else {"ext_symbols": []}))
        return dict(runs[0].report) if runs else {}

    log.warning("[ffseed-served] dry pass of as-of %s begins: packs %s, in the stages %s, nothing is published (at most "
                "%.0f s)", asof, ",".join(packs()), ",".join(stages), longest)
    out: Dict[str, dict] = {}
    ffseed._building.set()
    try:
        for i, stage in enumerate(stages):
            t0, why = time.time(), None
            try:
                got = judge(stage)
                out.update(got)
                why = _cut_short(got) or ("deadline" if time.time() >= end else None)
                log.warning("[ffseed-served] dry pass of as-of %s: the stage %s ended after %.0f s: %s", asof, stage,
                            time.time() - t0, json.dumps({k: v.get("result") for k, v in got.items()}, sort_keys=True))
            except Exception:  # noqa: BLE001 - a pass never costs the builder loop its turn
                log.exception("[ffseed-served] the dry pass of %s: the stage %s did not finish", asof, stage)
                why = "the main packs could not be built" if stage == "main" else None
            if why is not None and stages[i + 1:]:
                log.warning("[ffseed-served] dry pass of as-of %s: the stages %s are not begun (%s)", asof,
                            ",".join(stages[i + 1:]), why)
                break
    finally:
        confirm_end()                                      # (reads queued for an `e` stage that did not take them over)
        ffseed._building.clear()
    log.warning("[ffseed-served] dry pass of as-of %s ended: %s", asof,
                json.dumps({k: v.get("result") for k, v in out.items()}, sort_keys=True))
    return out or None
