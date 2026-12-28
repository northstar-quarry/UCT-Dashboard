"""THE PACKS MEET BARS-API'S STORE (2026-12-11). FLAG: PACK_RECONCILE = 0 (the default: nothing) | dry | 1.

WHY. The device packs are built from the worker's store. Closed bars bars-api corrected after the worker had read their
session (blocks reported late, the settle's replacements before `settle_share` existed) never reached it, so a device
paints the old bar first and repaints when `/api/bars` answers. #4851's ABBA, device pack -> /api/bars, volume only:
DIA 60m 12-07 09:30 ET +4,500 (1.97%: under the settle's own 2%), UNH 60m 12-04 10:30 +34,001, AMD 60m 12-04 06:30
+200,015, AAPL 60m 12-02 10:30 +1,760,001, ORCL 60m 12-08 07:30 +450,000 (its 30m too). `settle_share` only carries
what a settle replaces from now on; this carries what is ALREADY in the packs, as deep as they reach.

THE SHAPE: the comparison is made where both copies are, and only differences travel.
  * BARS-API (`step`, from its OWN loop since 2026-12-17 (`start_loop`, OWN LOOP below); the leader; once per pair of
    published builds; from 21:30 to 04:00 ET on a trading day, any time on any other day; never while the night's
    settle is due or running). It downloads the packs devices hold now (`ffseed/latest.json`: the main
    and `ext` packs; `ffseed/eth/latest.json`: the extended-hours packs and, since 2026-12-13, their `ext` packs; the sha256 of each checked), and for every
    symbol reads its OWN stored rows over the pack's range (raw SQL: nothing is served, nothing is written). A bar is
    FLAGGED when its volume differs (past the noise floor, below), or its open or close at the store's grain, while
    its open and close are within
    `spike_share.BASIS_TOL` (0.5%) of ours: another split basis is counted (`basis`), never flagged. High and low are
    not compared (the serve's wick clamp). The extended 60m is the hourly resample of the 15m (`/api/bars` derives it
    so), so it is compared with bars-api's 15m resampled the same way (`bars_fetch._session_resample_hourly`, eth grid).
    For each flagged bar the object carries bars-api's STORED 5m / 15m rows inside it and the 30m / 60m buckets holding
    those (the worker derives its 30m / 60m from its 15m: a 60m row alone would be undone by its next derivation), the
    largest volume change first, at most `MAX_ROWS` (250,000) keys (`capped`). 1m (and D, by `PACK_RECONCILE_COUNT_TFS`)
    are compared and COUNTED only. Published in `dry` too: the worker's dry pass reads it.
  * THE WORKER (`run_due`, FIRST in `ffseed.share_steps`, in `spike_share.due`'s window) applies it with the settle
    share's own guard (`settle_share.apply_day`: never a bar it does not hold; open and close within 0.5%; on a spike-
    repaired bar its own high / low; a session it read again after the publish keeps its rows). ONE object, ONE
    `put_bars` per (ticker, timeframe), so each series' `history_rev` moves ONCE however many sessions changed.
    ⛔ THE SEAL. Every provider read of the worker seals its series (`record_sealed`: through ~now, at its check
    instant) and `put_bars(checked_at=...)` DROPS a row inside a seal a NEWER check took. Written at an old instant
    (a past settle's) every past-session row would vanish without a trace, and a dry pass (which never writes) would
    still list them. The apply counts what a seal would still drop (`sealed`) instead of listing it.
    ⭐⭐ NEITHER STORE IS THE AUTHORITY: THE VENDOR IS (review HIGH of #4874, #4709's shape: a stream-built bar at
    bars-api holding a late print the vendor withdrew, under the settle's 2% so nothing recorded it; the worker's night
    pass read the vendor's final bar; "more volume at bars-api" would have written the inflated bar over the right one).
      * For the largest flagged symbols (`PACK_RECONCILE_ARBITRATE_N`, 300 a run, at most
        `PACK_RECONCILE_ARBITRATE_CALLS` vendor reads, on its own share of the settle's budget: `_arb_take`) bars-api
        reads each flagged bar's session from the vendor (5m; 15m / 30m / 60m and the extended hour derived from it)
        and ARBITRATES: the vendor agrees with the worker (the pack) -> nothing is published for that bar; otherwise
        the vendor's rows go, carrying that read's own instant. Wherever bars-api's own row is not the vendor's, it is
        corrected in bars-api's store too (`1` only; undo-logged; `bars_api_corrected`, dry: `bars_api_wrong`), so
        /api/bars stops serving it.
        (Review of 3f75807d16: the vendor's 15m is read natively, as the worker reads it; a read on another basis
        than bars-api's row does nothing (`vendor_basis`); a truncated day is rejected (`vendor_partial`); a spike-
        repaired key keeps bars-api's high / low; the arbiter has half the settle's rate and waits out the settle.)
      * A flagged bar not arbitrated goes only with bars-api's RECORDED read instant (its settle's `settle_replaced`);
        with none it is not published (`unarbitrated`).
      * The worker (`settle_share.apply_day`) writes a row ONLY when both instants are known and the row's is the
        newer: ours = max(our ledger read of the session, our seal's check instant when the seal covers the bar). A
        row with no instant, or ours the newer, is ours (`newer_read` / `unproven`). Written at the row's own instant.
      * FLAGGED at all, and counted toward the breaker, only past the noise floor: |dv| >= max(100 shares, 0.1%), or an
        open or close not the same price at the store's grain (`_differs`, `_same_px`; 2026-12-17: it was "the close
        beyond one tick", which left every bar the stores hold a tick apart repainting on the device); each pack logs
        a |dv| histogram (<=1, <=100, <=0.1%, larger). The breaker (`PACK_RECONCILE_BREAKER_PCT`) is an ERROR alarm:
        the pack's flags above the floor still go to arbitration.
    Refused keys, mode: review L2 / L3 (`build_object`, `run_due`).
BARS-API'S OWN VENDOR-PROVEN WRITES ARE RECORDED READS (2026-12-19). The vendor check (`bars_vendor_check`,
BARS_VENDOR_CHECK=1) writes the vendor's bar (its open, close and volume; bars-api's wick rule) over a stored bar the
vendor reads otherwise, logged in `vendor_check_log`. Those rows reached the worker only through the arbitration, which
reads the vendor AGAIN and is the scarce part: run 1|20261219T0241Z arbitrated 1,036 symbols before its deadline, its
vendor rows filled the object's 250,000 keys, and 688,465 flags went unarbitrated, none of them even looked at (the
cap was reached first). Now (`_proven`) a key the vendor check wrote, still exactly as it wrote it and not undone, is a
RECORDED read of bars-api's, at its night's 20:00 ET (the check never runs 04:00-20:00 ET, `bars_vendor_check._must_stop`:
a lower bound, so the worker's own read must be OLDER than the check's earliest possible read to lose to it). A flagged
bar whose own key is so recorded (`proven_flags`) is NOT sent to the arbitration (no vendor read is spent on it); its
keys are RESERVED in the object first (`_reserve`: at most half of `max_rows()`), the arbitration gets the rest, and the
object takes those flags before every other unarbitrated one. Each row travels with its own instant and the worker
applies it by the rule above (`settle_share.apply_day`: newer than ours, or nothing; another basis, nothing). A row the
check wrote that anything has written over since is not recorded by it, and neither is a key the check's undo put back.
Only the vendor check's writes: the intraday precision heal never proves a volume (it writes prices only, and each
tier runs its own), and the derive regrade's put-back rows are right within the settle's 2%, not the vendor's bar.
THE DRY LOG. bars-api: stats (packs, symbols, bars compared, absent, basis, flagged, count-only flags, rows, raw and
gzipped bytes, ms, capped) and the largest changes (`pack_reconcile_publish.json` in DATA_DIR holds every flag); the
worker: what it would change (`pack_reconcile_worker_<mode>.json`). Both log every PROBE on every run
(`PACK_RECONCILE_PROBE`, default `DEFAULT_PROBES`: the bars above, KO and SPY): bars-api the pack's bar beside its
stored one and whether it flagged it; the worker its verdict (would_write / write / unchanged / basis / newer_read /
sealed / not_held / absent).
RESUME (2026-12-12). bars-api redeploys on every api/ merge, often every 10-16 minutes, and its thread dies with it:
before, every attempt compared again (~10 min of CPU), re-read the vendor for the same largest symbols, and was killed
before its publish, so the worker never got the vendor's rows. Now an attempt keeps its finished comparison
(`_COMPARED_FILE`) and its arbitration after every symbol (`_PROGRESS_FILE`: rows, decided flags, counts), both under
`step`'s marker; the next attempt of that marker goes on from there (a killed run loses at most one symbol's reads; the
vendor budget is one budget across attempts) and finally publishes what every attempt decided. Another marker's files
are dropped; `step` drops this one's once its done file is written. No partial object is published before the end: a
flag not yet arbitrated goes with bars-api's recorded row, which the vendor's answer later in the run may overrule.
OWN LOOP (2026-12-17). `step` was called from bars-api's settle loop, which runs its passes ONE AFTER ANOTHER and
blocks on each: the settle, the spike backfill of past days (`spike_backfill_step`: until 04:00 ET while a day is
pending), the night fill (~1h40m), own wicks, 15m-from-5m, regrain, derive backfill. `step` came last, so it was reached
only once all of them had finished inside the same deployment. The night of 2026-12-16/17 (ten bars-api deploys) the
loop sat in the settle until 04:52Z, the night fill 04:52-05:01Z, the spike backfill 05:19-07:02Z, the night fill
07:02-07:37Z and the spike backfill 07:38-09:00Z (04:00 ET), each cut by a deploy or by the window: at most one
17-minute deployment (05:01-05:18Z) could have started a run, and a killed run said nothing. On 12-15/16 (no deploy
all night) it started at 05:53:19Z, two seconds after the night fill ended, and published at 04:00 ET. Now `start_loop` (bars_live_store's
`start`) calls `step` every LOOP_S on a thread of its own; the settle loop no longer does. What `step` gave the settle
loop's order, it now asks itself: never while the night's settle is due or running (`_settle_busy`; the arbitration
also stops for a settle, `settle_running`). Each run says it STARTED (marker, done-file state, whether a finished
comparison is resumed) and when its comparison is done, so a run a deploy kills is still seen.
HIGH AND LOW (2026-12-13, `PACK_RECONCILE_HL=1`, default off). AZO 2026-12-10 19:00 ET: bars-api's 15m held a high of
3162.05 (the 16:00 close) over 5m / 1m highs of 3154.99, and nothing compared a high. With the switch a bar whose high
or low is not the same price at the store's grain (open and close within BASIS_TOL, as before) is flagged too (`hl` on
the flag). Such
a bar is arbitrated against the vendor's 15m MADE OF ITS OWN 5m (and the 30m / 60m / extended hour from that), never its
native 15m: a native 15m can carry a late print its own 5m never had (`bars_own_wicks` WHY), so it would side with a
worker holding the same wick. Its rows go in that form. D is never compared on high / low (the daily serve clamp).
BARS THE PACK LACKS (2026-12-13, `PACK_RECONCILE_MISSING=1`, default off). The comparison walked the pack's own bars, so
a bar bars-api stores inside a symbol's packed span and the pack does not hold was never flagged, and the worker refused
it as "not held". With the switch, every such bar (on the pack's grid: regular hours for main / ext, a whole extended
hour of four 15m for eth 60; a price on every field, some volume) is flagged (`kind` "missing", `packed` None), unless a
pack's missing bars pass `breaker_pct()` of its compared bars (`missing_breaker`: an ERROR, NONE of that pack's go: a pack
lacking that many is another session or grid, not a lost bar). Only the vendor's arbitration sends one (a missing flag is
never sent on bars-api's recorded read: `missing_unarbitrated`); its rows carry an 8th field, 1 (`MISSING_MARK`), and the
worker (`settle_share.apply_day`) INSERTS a marked row it does not hold, beside a held neighbour on the same basis, unless
its own read of the session is the newer.
BARS BARS-API LACKS (2026-12-16, `PACK_RECONCILE_ABSENT` = 0 (default) | dry | 1). The 2026-12-16 16:31Z sweep (wider
list) found charts drawing bars /api/bars does not serve: thin names and warrants, mostly 60m (PALOW 57, VRXAW 55, PEVC
42, EPMB 25, PLTL 22, EMTY 12; 0 on the popular runs). A held device copy asks only a `since=` delta, so only its tail
is ever checked, and the comparison COUNTED such a bar (`absent`) and did nothing. With the switch, a pack bar bars-api
does not store, inside bars-api's own stored span of that series (`absent_outside`: before its first or after its last
row, counted only; 1m and D: never), is flagged (`kind` "absent", `stored` None; `absent_breaker` as the missing one:
past `breaker_pct()` of the pack's compared bars none goes) and the VENDOR decides it, on the same arbitration and its
budgets (`PACK_RECONCILE_ARBITRATE_N` / `_CALLS` / `_ARB_SHARE` / `_DEADLINE_S`; a vendor day short of bars-api's 5m
or of its own 15m decides nothing):
  * the vendor HAS it, on the pack's basis (`absent_vendor_has`): bars-api INSERTS it (`_insert_bars_api`: the vendor's
    5m of the span and the buckets above them in bars-api's own form, each only where the derivation IS the vendor's
    bar; undo-logged; `absent_inserted`, with PACK_RECONCILE=1 only), and when the worker's own bar is not the
    vendor's, the vendor's rows go to the worker as any arbitrated flag's (`absent_to_worker`). Both stores then agree;
  * the vendor LACKS it (`absent_vendor_lacks`): the WORKER drops it (`_absent_drop_keys`: the bar's 5m and every
    15m / 30m / 60m wholly inside it that the vendor lacks too, so no derivation brings it back), published as the
    ticker's "drop" {tf: [[t, the read's instant]]} (`drops`; old workers ignore the key). The worker (`apply_drops`,
    after `apply_day`) drops a key it holds unless its own read is as new (`newer_read`), each row UNDO-LOGGED FIRST
    (reseal_backfill, reason ABSENT_REASON; `restore_changes` puts it back), and only on ITS OWN switch at 1;
  * NO ANSWER, NO CHANGE: a flag not arbitrated (`absent_unarbitrated`: the budget, the deadline, a failed read), an
    empty vendor day (`absent_vendor_empty`), a day whose answer ends before the bar (`absent_vendor_tail`), a vendor
    whose native 15m and own 5m disagree on it (`absent_vendor_mixed`), another basis (`absent_basis`): kept as it is.
  `dry` flags and arbitrates (vendor reads included) and writes and publishes nothing for these bars; THE ABSENT LINE
  (`_log_absent`) and the largest cases (`ABSENT_CASES`) say what `1` would do.
SUB-FLOOR ADOPT (2026-12-22, `PACK_RECONCILE_ADOPT` = 0 | dry (the default: counted) | 1, written only beside
PACK_RECONCILE=1). WHY. A device paints its pack and repaints when /api/bars answers ANY other value (the client compares
rows exactly, Object.is on o / h / l / c / v), and a prepared hidden layer is refused `stale`. Everything above acts only
past the noise floor, so a bar whose four prices are the same at the store's grain and whose volume differs by less than
max(FLOOR_SHARES, FLOOR_REL) was never flagged, never arbitrated and never installed (the one writer carries only the
newest session and the days a build changed): it stayed different for as long as the pack reached back. The production
parity of 2026-12-22 (tools/ffseed_intraday_parity.py, build 20261222T0422Z, 160 main tickers, pack vs /api/bars) found
them the larger part of every difference: 60m 9,206 of 14,440 differing rows, 30m 6,868 of 7,829, 15m 531 of 1,173, 5m
268 of 837 (a share or a few, both stores' 30m / 60m derived from different bases and roundings). The vendor cannot
arbitrate them (it is below its own floor) and nothing is more right either way, so the decided authority holds: for a
packed closed bar THE WORKER'S ROW IS THE ROW (docs/charts/one-writer.md section 2). For every such bar of a 5m / 15m /
30m / 60m pack (any label; never the extended 60m, which bars-api resamples from its 15m and does not store, never 1m or
D, which the one writer never writes either), whose stored row is not EXACTLY the pack's, bars-api writes the pack's bar
over its row (`_adopt_write`: its OWN undo log FIRST, `pack_adopt_undo`, every row's pre- AND post-image; one `put_bars`
per series and pack at the run's instant, past the one writer's yield gate; the (ticker, tf, ET day) marked in the one
writer's `one_writer_authority` (INSERT OR IGNORE: an install's marker stands) so ONE_WRITER_YIELD=1 keeps the row from
any bars-api re-deriver that would put back its own resample; the served caches cleared), at most `adopt_max()` rows a run
(`capped` past it). Left as they are, counted: a high or low not the same price at the grain (`hl`: a wick, the
arbitration's and the spike repair's, never adopted), a pack bar the write door would change (`off_grain`), a key an
un-reverted split / basis repair wrote (`held`, `bars_regrain._held_keys`: BARS_REGRAIN_HELD's to settle), and a
regular-session key of an extended-hours pack (`main_owned`: the main / ext pack of the same timeframe holds it, ONE
pack per key, so the two never flip it night after night). Another basis, a flag, a missing or absent bar: never.
`dry`: the same comparison, counted per pack (`adopt` in each pack's stats and the run's `adopt` line), nothing written.
THE UNDO LOG IS ITS OWN (review of #5890, HIGH): the shared `reseal_changes` (CHANGES_MAX 3,000,000, never evicted: an
operator's trim) holds the reseal's, the installs' and the arbitration's pre-images (504,102 rows on 2026-12-22), and a
600,000-row night written BEFORE the same run's arbitration could have filled it and made `_correct_bars_api` and the
next install raise UndoLogFull. `pack_adopt_undo` is adopt's alone: at most ADOPT_UNDO_MAX rows (`undo_full` past it:
the rest is counted and waits), rows older than ADOPT_UNDO_KEEP_DAYS dropped at each run's start (a sub-floor value
served for that many nights is the settled one, and its undo would find most keys moved anyway). Each night that
writes is noted at its FIRST write (`_ADOPTED_FILE`, appended: a run a deploy kills mid-comparison is still on it).
OFF: PACK_RECONCILE_ADOPT=0, then `undo_adopt(since)` on bars-api's leader: each adopted key whose stored row is STILL
EXACTLY what adopt wrote (compare-and-set on the logged post-image; anything written since is `moved` and kept) gets its
pre-image back, every night since `since` (default: all of them), killed attempts included; nothing else is touched (no
other writer's rows, no seal lowered), the adopt markers of those days deleted; refused inside a trading day's
09:25-16:05 ET. Set PACK_RECONCILE_ADOPT before the night's builds publish (~23:00 ET): the run marker carries it
(`+adopt`), so a change after a pair was compared makes the pair compared again (its arbitration's vendor budget too).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import threading
import time
from datetime import datetime
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from api.services import rth_write_budget as _rth   # A LIVE PUSH FIRST: the apply's writes give way to a live push

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

KIND = "pack-reconcile"
VERSION = 1
KEY = "pack-reconcile/{build}.json.gz"
INDEX_KEY = "pack-reconcile/index.json"
#: the manifests devices read (`ffseed.PREFIX`/latest.json, `ffseed_eth.MANIFEST_KEY`; bars-api never imports ffseed)
MAIN_MANIFEST = "ffseed/latest.json"
ETH_MANIFEST = "ffseed/eth/latest.json"
COMPARE_TFS = ("5", "15", "30", "60")
#: the label of the extended-hours EXT packs (the extended-hours manifest's `ext`); every rule of "eth" holds for them
ETH_EXT = "eth-ext"
ETH_LABELS = ("eth", ETH_EXT)


def is_eth(label: str) -> bool:
    """Is `label` an extended-hours pack (both sessions; its 60m the 15m resampled on the eth grid)?"""
    return label in ETH_LABELS
STORED_BASE = ("5", "15")
DERIVED = ("30", "60")
MAX_ROWS_DEFAULT = 250_000
LOG_BARS = 50
DEADLINE_S_DEFAULT = 1800
#: (review M2) a pack with more flags than this share of its compared bars publishes nothing
BREAKER_PCT_DEFAULT = 5.0
#: (review M2) the flags the publish file keeps (the largest |dv|), beside the counts
PUBLISH_FILE_FLAGS = 1000
#: (review HIGH) vendor arbitration: the flagged symbols read a run, and the vendor reads at most
ARBITRATE_N_DEFAULT = 300
ARBITRATE_CALLS_DEFAULT = 1000
#: (review HIGH, 4) the noise floor: a difference is flagged only from max(FLOOR_SHARES, FLOOR_REL x volume), or an open
#: or close that is not the same price at the store's grain (`_same_px`)
FLOOR_SHARES = 100
FLOOR_REL = 0.001
#: the undo log's reason for a correction of bars-api's own store (reseal_backfill's log)
CORRECT_REASON = "pack-reconcile"
#: (review L3) the keys the worker refused at its last apply, read by bars-api's next run
REFUSED_KEY = "pack-reconcile/refused.json.gz"
REFUSED_MAX = 100_000
#: on a trading day bars-api compares only from 21:30 ET (the session's packs and its settle are done) to 04:00
QUIET_FROM_MIN = 21 * 60 + 30
QUIET_UNTIL_MIN = 4 * 60
DEFAULT_PROBES = ",".join((
    "DIA@60@2026-12-07T09:30", "UNH@60@2026-12-04T10:30", "AMD@60@2026-12-04T06:30", "AAPL@60@2026-12-02T10:30",
    "ORCL@60@2026-12-08T07:30", "ORCL@30@2026-12-08T08:00", "ORCL@15@2026-12-08T09:45",
    "KO@60@2026-12-01T13:30", "SPY@60@2026-12-04T13:30"))
_DONE_FILE = "pack_reconcile_done.json"
_APPLIED_FILE = "pack_reconcile_applied.json"
_PUBLISH_FILE = "pack_reconcile_publish.json"
#: (2026-12-12, RESUME) one attempt's finished comparison (written once) and its arbitration so far (after each symbol)
_COMPARED_FILE = "pack_reconcile_compared.json"
#: (2026-12-12) how many times `step` runs a pair of builds again after its run FAILED (an exception, not a cut)
RETRIES = 3
_PROGRESS_FILE = "pack_reconcile_progress.json"
#: (2026-12-18, NO CRASH LOOP) 2026-12-18 08:07-08:27Z: a 3,091,160-flag comparison saved as a 549 MB
#: `_COMPARED_FILE`; every leader that started the run (one a minute: the loop on each newly promoted leader) died
#: silently ~6 s later parsing it, and bars-api's processes failed `pthread_create` beside it. A resume file past this
#: size is DROPPED UNREAD (`_load_progress`): the comparison / arbitration is made again instead.
#: PACK_RECONCILE_RESUME_MAX_MB overrides it.
RESUME_MAX_MB_DEFAULT = 64.0
#: (NO CRASH LOOP) a comparison with more flags than this is not saved for a resume (`run`)
RESUME_MAX_FLAGS = 250_000
#: (NO CRASH LOOP) each start of a marker, kept until its run returns: a start that finds the last one of the same
#: marker under FAST_DEATH_S old means that process died in the run (a deploy kills a run ~15 min or more in); after
#: FAST_DEATHS_MAX such starts in a row the marker is REFUSED (an ERROR line) until the next pair of builds
_STARTS_FILE = "pack_reconcile_starts.json"
#: (2026-12-18, FLAG CAP) the flags one run holds at most (PACK_RECONCILE_MAX_FLAGS). 12-16's 1,019,620 flags ran
#: all night; the 3,091,160 of 12-18 did not survive a reload. Past it the comparison stops (an ERROR, `cut` "flags"),
#: no flag past the cap is ever held in memory (a pack's missing / absent bars are counted, not kept), and the next
#: run starts its packs where this one stopped (`_ROTATE_FILE`), so the rest is compared on later runs.
#: ⛔ (2026-12-19, A FAIR SHARE) the cap is SHARED: each pack may hold `fair_share` of what is left (the rest over the
#: packs still to compare, so a pack's unused share rolls forward to the ones after it). Before, the first packs took
#: it all: run 1|20261219T0241Z hit the cap at eth-ext:30 with 13 packs left, mostly 'missing' flags of thin names, and
#: eth-ext 30 / 60 / 1 were never compared. Every pack is compared every run; one that fills its share stops there (an
#: ERROR, `cut` "flags", its `share` in its stats), and the run never holds more than the cap.
MAX_FLAGS_DEFAULT = 750_000
_ROTATE_FILE = "pack_reconcile_rotate.json"
FAST_DEATH_S = 300.0
FAST_DEATHS_MAX = 3
_running = threading.Event()


def mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call, on both services."""
    m = os.environ.get("PACK_RECONCILE", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def hl_on() -> bool:
    """(2026-12-13) PACK_RECONCILE_HL=1: high and low are compared too (module doc, HIGH AND LOW). Default off."""
    return os.environ.get("PACK_RECONCILE_HL", "0").strip() == "1"


def missing_on() -> bool:
    """(2026-12-13) PACK_RECONCILE_MISSING=1: bars the pack lacks inside its span are flagged (module doc). Default off."""
    return os.environ.get("PACK_RECONCILE_MISSING", "0").strip() == "1"


def absent_mode() -> str:
    """(2026-12-16) PACK_RECONCILE_ABSENT: "0" (the default: an absent bar is only counted, as before) | "dry" (flagged
    and arbitrated, every outcome counted and the largest logged; nothing written, nothing published) | "1" (module
    doc, BARS BARS-API LACKS). Read per call, on both services: the worker drops a row only on its own "1"."""
    m = os.environ.get("PACK_RECONCILE_ABSENT", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


#: (BARS BARS-API LACKS) the undo log's reason for a worker row dropped because the vendor lacks it
ABSENT_REASON = "pack-reconcile-absent"
#: (BARS BARS-API LACKS) a published ticker's drop keys travel in `arbitrate`'s rows under this prefix + the timeframe
#: (so the resume file keeps them as it keeps rows); `build_object` moves them to the ticker's "drop": {tf: [[t, at]]}
DROP = "drop:"
#: (BARS BARS-API LACKS) the absent cases a run logs line by line (the largest packed volume first)
ABSENT_CASES = 50


#: (SUB-FLOOR ADOPT) the one writer's marker `build` of an adopted day (`one_writer_authority`)
ADOPT_BUILD = "adopt:"
#: (SUB-FLOOR ADOPT) the rows one run writes at most (PACK_RECONCILE_ADOPT_MAX); past it, counted only (`capped`)
ADOPT_MAX_DEFAULT = 600_000
#: (SUB-FLOOR ADOPT) the timeframes a row is adopted in: the one writer's own (`one_writer.WRITE_TFS`)
ADOPT_TFS = ("5", "15", "30", "60")
#: (SUB-FLOOR ADOPT) the nights that wrote, each noted at its first write: {"nights": [{marker, at}]}
_ADOPTED_FILE = "pack_reconcile_adopted.json"
ADOPTED_NIGHTS_KEEP = 60
#: (SUB-FLOOR ADOPT) adopt's OWN undo log: every adopted row's pre- and post-image
ADOPT_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS pack_adopt_undo (id INTEGER PRIMARY KEY AUTOINCREMENT, sym TEXT NOT NULL, "
                  "tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, po REAL, ph REAL, "
                  "pl REAL, pc REAL, pv REAL, marker TEXT, at REAL NOT NULL)")
ADOPT_UNDO_IDX = "CREATE INDEX IF NOT EXISTS pack_adopt_undo_key ON pack_adopt_undo (sym, tf, ts)"
#: (SUB-FLOOR ADOPT) the rows adopt's undo log holds at most (PACK_RECONCILE_ADOPT_UNDO_MAX); past it nothing is written
ADOPT_UNDO_MAX_DEFAULT = 2_000_000
#: (SUB-FLOOR ADOPT) the days an adopted row's undo is kept
ADOPT_UNDO_KEEP_DAYS = 30


def adopt_mode() -> str:
    """(2026-12-22) PACK_RECONCILE_ADOPT: "0" (nothing) | "dry" (the default: counted) | "1" (written, with
    PACK_RECONCILE=1 only). Module doc, SUB-FLOOR ADOPT."""
    m = os.environ.get("PACK_RECONCILE_ADOPT", "dry").strip().lower()
    return m if m in ("0", "1") else "dry"


def adopt_max() -> int:
    try:
        return max(0, int(os.environ.get("PACK_RECONCILE_ADOPT_MAX", ADOPT_MAX_DEFAULT)))
    except ValueError:
        return ADOPT_MAX_DEFAULT


def adopt_undo_max() -> int:
    try:
        return max(0, int(os.environ.get("PACK_RECONCILE_ADOPT_UNDO_MAX", ADOPT_UNDO_MAX_DEFAULT)))
    except ValueError:
        return ADOPT_UNDO_MAX_DEFAULT


#: the 8th field of a published row: the pack lacked this key; the worker may insert it (settle_share.apply_day)
MISSING_MARK = 1
#: (VENDOR-PROVEN WRITES) the ET minute from which a vendor check night may run (`bars_vendor_check._must_stop`)
VENDOR_CHECK_FROM_MIN = 20 * 60
#: (HIGH AND LOW) the vendor family a high / low flag is judged and published in: its 15m made of its own 5m
HL_FAMILY = {"5": "5", "15": "15d", "30": "30d", "60": "60d", "eth60": "eth60d"}
NATIVE_FAMILY = {"5": "5", "15": "15", "30": "30", "60": "60", "eth60": "eth60"}


def max_rows() -> int:
    try:
        return max(0, int(os.environ.get("PACK_RECONCILE_MAX_ROWS", MAX_ROWS_DEFAULT)))
    except ValueError:
        return MAX_ROWS_DEFAULT


def count_tfs() -> Tuple[str, ...]:
    raw = os.environ.get("PACK_RECONCILE_COUNT_TFS", "1")
    return tuple(t.strip() for t in raw.split(",") if t.strip() in ("1", "D"))


def _data(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _read_json(name: str) -> dict:
    try:
        with open(_data(name), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _write_json(name: str, data) -> None:
    try:
        p = _data(name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[pack-reconcile] could not write %s", name)


def _et(t: int) -> str:
    return datetime.fromtimestamp(int(t), _ET).strftime("%m-%d %H:%M")


def probes(spec: Optional[str] = None) -> List[Tuple[str, str, int]]:
    """[(SYM, tf, t)] of `PACK_RECONCILE_PROBE` (default `DEFAULT_PROBES`), each `SYM@TF@YYYY-MM-DDTHH:MM` (ET). A
    malformed item is left out."""
    spec = os.environ.get("PACK_RECONCILE_PROBE", DEFAULT_PROBES) if spec is None else spec
    out = []
    for item in [s.strip() for s in spec.split(",") if s.strip()]:
        try:
            sym, tf, at = item.split("@")
            out.append((sym.upper(), str(tf), int(datetime.fromisoformat(at).replace(tzinfo=_ET).timestamp())))
        except ValueError:
            log.warning("[pack-reconcile] probe %r is not SYM@TF@YYYY-MM-DDTHH:MM", item)
    return out


# ── bars-api: the comparison ─────────────────────────────────────────────────────────────────────────────────────────

def breaker_pct() -> float:
    """(review M2) A pack whose flags exceed this share of its compared bars publishes NOTHING (an ERROR is logged):
    that many differences is a wrong comparison (a basis, a grid, a store), never late blocks."""
    try:
        return float(os.environ.get("PACK_RECONCILE_BREAKER_PCT", BREAKER_PCT_DEFAULT))
    except ValueError:
        return BREAKER_PCT_DEFAULT


def _stored(c, sym: str, tf: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{ts: (ts, o, h, l, c, v)} of this store's rows of (sym, tf) with lo <= ts <= hi, AS STORED. READ ONLY.
    `c` None: this thread's CURRENT connection (`bars_sqlite._conn()`, asked at every read: see `arbitrate`)."""
    if c is None:
        from api.services import bars_sqlite
        c = bars_sqlite._conn()
    return {int(r[0]): r for r in c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? "
                                            "AND ts<=? ORDER BY ts", (sym, tf, int(lo), int(hi))).fetchall()
            if None not in r[1:5]}


def _eth_hours(c, sym: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{hour: (t, o, h, l, c, v, quarters)}: this store's 15m of [lo, hi + 1 h) resampled on the extended (clock-hour)
    grid, as `/api/bars` derives the extended 60m and the extended pack holds it; `quarters`: the 15m rows it holds."""
    from api.services import bars_fetch
    rows = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
            for r in _stored(c, sym, "15", lo, hi + 3599).values()]
    n: Dict[int, int] = {}
    for b in rows:
        k = int(bars_fetch.bucket_60_et_unix_seconds(int(b["t"]), grid="eth"))
        n[k] = n.get(k, 0) + 1
    out = bars_fetch._session_resample_hourly(rows, grid="eth") if rows else []
    return {int(b["t"]): (int(b["t"]), b["o"], b["h"], b["l"], b["c"], b.get("v") or 0, n.get(int(b["t"]), 0))
            for b in out}


#: ⛔ ONE PRICE RULE: THE STORE'S GRAIN (2026-12-17). Two prices are the same bar's price when they are equal at the
#: store's grain (`bars_fetch._px`, the write door's own rounding; the device mirrors it bit for bit,
#: app/src/data/deviceStore/price.js `serverPrice`), and only then. The floor used to be "the close beyond ONE TICK"
#: (0.0001 under $1, 0.01 from $1) and the open was never compared, so a bar the two stores hold a tick apart was
#: noise here and never reached the worker, while the device paints the pack's price and /api/bars answers the
#: other: the 2026-12-16 16:31Z market-hours sweep (wider list) redrew 25 device-painted charts for exactly that (PROP
#: 60m 0.2607 -> 0.2606, PETS 0.7805 -> 0.7804, SBIO 59.2646 -> 59.2645; 106 prices, 38 of them opens, every one on
#: a session before 12-12). Float noise is still no difference: 0.270001 and 0.27, a stored 0.13515 and a packed 0.1351
#: are one price at the grain. Volume keeps its floor (a volume under 1% is no redraw, the sweep's own rule).
_PX: list = [None]


def _same_px(a, b) -> bool:
    """Two prices equal at the store's grain (`bars_fetch._px`)."""
    px = _PX[0]
    if px is None:
        from api.services.bars_fetch import _px as px            # (bars_fetch is heavy: bound on first use)
        _PX[0] = px
    return px(a) == px(b)


def _differs(o1, c1, v1, o2, c2, v2) -> bool:
    """(review HIGH, 4) A difference worth a write: volume by max(FLOOR_SHARES, FLOOR_REL of the larger), or the open
    or the close not the same price at the store's grain (`_same_px`). Below it: noise, never flagged."""
    a, b = float(v1 or 0), float(v2 or 0)
    if abs(a - b) >= max(FLOOR_SHARES, FLOOR_REL * max(a, b)):
        return True
    return not (_same_px(o1, o2) and _same_px(c1, c2))


def _hl_differs(h1, l1, h2, l2) -> bool:
    """(HIGH AND LOW) The high or the low not the same price at the store's grain (`_same_px`)."""
    return not (_same_px(h1, h2) and _same_px(l1, l2))


def _bar_differs(a: dict, b: dict, hl: bool) -> bool:
    """`_differs` of two bars ({o, h, l, c, v}), and with `hl` their high / low too."""
    if _differs(a["o"], a["c"], a.get("v"), b["o"], b["c"], b.get("v")):
        return True
    return bool(hl) and _hl_differs(a["h"], a["l"], b["h"], b["l"])


def _as_bar(row) -> dict:
    """[o, h, l, c, v] (a flag's `packed` / `stored`) as a bar."""
    return {"o": row[0], "h": row[1], "l": row[2], "c": row[3], "v": row[4]}


def _hist_bucket(dv: int, v: float) -> str:
    a = abs(int(dv))
    return "le1" if a <= 1 else "le100" if a <= 100 else "le0p1pct" if a <= FLOOR_REL * abs(float(v or 0)) else "larger"


def _verdict(pack: dict, mine: tuple, hl: bool = False) -> Optional[str]:
    """None (equal, or a difference under the noise floor), "basis" (open or close beyond BASIS_TOL: another basis or
    source, never flagged) or "flag". `hl` (PACK_RECONCILE_HL): a high or low not the same price at the grain flags
    too."""
    from api.services import spike_share
    if not (spike_share._near(pack["o"], mine[1]) and spike_share._near(pack["c"], mine[4])):
        return "basis"
    if _differs(pack["o"], pack["c"], pack.get("v"), mine[1], mine[4], mine[5]):
        return "flag"
    if hl and _hl_differs(pack["h"], pack["l"], mine[2], mine[3]):
        return "flag"
    return None


def _on_grain(b: dict) -> bool:
    """(SUB-FLOOR ADOPT) The pack's bar as the store's write door keeps it (`bars_sqlite._grained`): every price at
    PRICE_DP decimals, whole shares. Another bar would be stored as another value than the device holds."""
    try:
        v = float(b.get("v") or 0)
        return all(round(float(b[k]), 4) == float(b[k]) for k in "ohlc") and v == int(v)
    except (KeyError, TypeError, ValueError):
        return False


def _adoptable(b: dict, m: tuple) -> Optional[str]:
    """(SUB-FLOOR ADOPT) What to do with pack bar `b` and this store's row `m` (ts, o, h, l, c, v) once `_verdict` said
    None (under the noise floor, same basis): None when the row IS the bar exactly (what /api/bars serves is what the
    device holds), "hl" when its high or low is not the same price at the grain (a wick: never adopted), "off_grain"
    when the write door would store another value than the pack's (`_on_grain`), else "adopt"."""
    try:
        if all(float(b[k]) == float(m[i]) for k, i in (("o", 1), ("h", 2), ("l", 3), ("c", 4))) and \
                float(b.get("v") or 0) == float(m[5] or 0):
            return None
    except (TypeError, ValueError):
        return "off_grain"
    if _hl_differs(b["h"], b["l"], m[2], m[3]):
        return "hl"
    return "adopt" if _on_grain(b) else "off_grain"


def _adopt_undo_prepare(now: float) -> int:
    """(SUB-FLOOR ADOPT) adopt's undo log made, its rows past ADOPT_UNDO_KEEP_DAYS dropped; the rows it holds."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(ADOPT_UNDO_DDL)
        c.execute(ADOPT_UNDO_IDX)
        c.execute("DELETE FROM pack_adopt_undo WHERE at < ?", (float(now) - ADOPT_UNDO_KEEP_DAYS * 86400.0,))
        c.commit()
        return int(c.execute("SELECT COUNT(*) FROM pack_adopt_undo").fetchone()[0])


def _note_night(marker: Optional[str], at: float) -> None:
    """(SUB-FLOOR ADOPT) this night on `_ADOPTED_FILE`, once, at its first write (appended: every night and attempt)."""
    got = _read_json(_ADOPTED_FILE).get("nights") or []
    if not any(n.get("marker") == marker and n.get("at") == at for n in got):
        got = (got + [{"marker": marker, "at": at}])[-ADOPTED_NIGHTS_KEEP:]
        _write_json(_ADOPTED_FILE, {"nights": got})


def _mark_adopted(c, sym: str, tf: str, keys: List[int], marker: Optional[str], at: float) -> None:
    """(SUB-FLOOR ADOPT) the regular-session (ticker, tf, ET day) of `keys` held by the one writer's yield gate (an
    install's own marker stands: INSERT OR IGNORE). Never raises."""
    from api.services import one_writer
    days = sorted({y for y in (one_writer._rth_ymd(int(k)) for k in keys) if y is not None})
    if not days:
        return
    try:
        c.execute(one_writer.AUTHORITY_DDL)
        c.executemany("INSERT OR IGNORE INTO one_writer_authority (ticker, tf, ymd, build, at) VALUES (?, ?, ?, ?, ?)",
                      [(sym, tf, y, ADOPT_BUILD + str(marker), float(at)) for y in days])
    except Exception:  # noqa: BLE001 - the row is written all the same; only the gate does not keep it
        log.warning("[pack-reconcile] could not mark %s %sm adopted days", sym, tf)


def _adopt_write(sym: str, tf: str, held: Dict[int, tuple], rows: List[list], at: float,
                 marker: Optional[str]) -> int:
    """(SUB-FLOOR ADOPT) bars-api's rows of (sym, tf) at `rows`' keys made the pack's: the pre- and post-images in
    `pack_adopt_undo` FIRST (committed), then ONE `put_bars` at `at` past the yield gate (`authority_bypass`; the derive
    hook deferred: these rows ARE the rows), the days marked for the gate, the served caches cleared. The rows put."""
    from api.services import bars_fetch, bars_sqlite, one_writer
    S = str(sym).upper()
    log_rows = [(S, str(tf), int(a[0]), *(held[int(a[0])][1:6]), *(float(x) for x in a[1:6]), marker, float(at))
                for a in rows]
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.executemany("INSERT INTO pack_adopt_undo (sym, tf, ts, o, h, l, c, v, po, ph, pl, pc, pv, marker, at) "
                      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", log_rows)
        _mark_adopted(c, S, str(tf), [int(a[0]) for a in rows], marker, at)
        c.commit()
    with one_writer.authority_bypass(), bars_fetch.derive_deferred():
        n = int(bars_sqlite.put_bars(S, tf, [one_writer._bar(a) for a in rows], checked_at=at) or 0)
    one_writer._invalidate(S, tf)
    return n


class _Adopter:
    """(SUB-FLOOR ADOPT, `1`) Writes one series' adopted rows (`_adopt_write`), at most `left` rows a run and never past
    adopt's own undo log's room (`undo_full`). Never raises: a failed series is counted (`failed`) and left as it is."""

    def __init__(self, left: int, at: float, marker: Optional[str] = None, room: Optional[int] = None):
        self.left, self.at, self.marker = int(left), float(at), marker
        self.room = int(room) if room is not None else adopt_undo_max() - _adopt_undo_prepare(self.at)
        self.stopped: Optional[str] = None
        self.capped = self.failed = self.undo_full = 0
        self.symbols: set = set()

    def __call__(self, sym: str, tf: str, held: Dict[int, tuple], rows: List[list]) -> int:
        if self.left <= 0:
            self.capped += len(rows)
            return 0
        if len(rows) > self.left:
            self.capped += len(rows) - self.left
            rows = rows[:self.left]
        if len(rows) > self.room:
            self.undo_full += len(rows) - max(0, self.room)
            rows = rows[:max(0, self.room)]
            if self.stopped is None:
                self.stopped = "undo-full"
                log.error("[pack-reconcile] adopt stopped: its undo log holds %d rows (PACK_RECONCILE_ADOPT_UNDO_MAX)",
                          adopt_undo_max())
            if not rows:
                return 0
        try:
            if not self.symbols:
                _note_night(self.marker, self.at)
            n = _adopt_write(sym, tf, held, rows, self.at, self.marker)
        except Exception as e:  # noqa: BLE001 - this series stays as it is; the next run compares it again
            self.failed += 1
            log.warning("[pack-reconcile] adopting %s %sm failed: %s", sym, tf, type(e).__name__)
            return 0
        self.left -= len(rows)
        self.room -= len(rows)
        self.symbols.add(str(sym).upper())
        return n


def _adopt_summary(packs: List[dict], adopter: Optional[_Adopter], marker: Optional[str]) -> dict:
    """(SUB-FLOOR ADOPT) The run's totals over its packs (`symbols`: symbol-packs) and one log line."""
    tot = {"mode": adopt_mode(), "rows": 0, "symbols": 0, "written": 0, "hl": 0, "off_grain": 0, "held": 0,
           "main_owned": 0}
    for p in packs:
        for k, v in (p.get("adopt") or {}).items():
            tot[k] = tot.get(k, 0) + int(v or 0)
    if adopter is not None:
        tot.update(capped=adopter.capped, failed=adopter.failed, stopped=adopter.stopped, undo_full=adopter.undo_full,
                   tickers_written=len(adopter.symbols))
    log.warning("[pack-reconcile] adopt %s %s", marker, json.dumps(tot, sort_keys=True))
    return tot


def _in_session(now: Optional[datetime] = None) -> bool:
    """A trading day's 09:25-16:05 ET (the one writer's busy window): no undo then."""
    from api.services import one_writer
    from api.services import rth_calendar as cal
    now = now or datetime.now(_ET)
    m = now.hour * 60 + now.minute
    return cal.is_trading_day(now.date()) and one_writer.BUSY_FROM_MIN <= m < one_writer.BUSY_UNTIL_MIN


def undo_adopt(since: float = 0.0, *, now: Optional[datetime] = None) -> dict:
    """THE OFF SWITCH'S SECOND HALF (SUB-FLOOR ADOPT; module doc): after PACK_RECONCILE_ADOPT=0, every key adopted at
    or after `since` (every night by default, killed attempts included) whose stored row is still EXACTLY the logged
    post-image gets its pre-image back (one `put_bars` per series, past the yield gate; no seal lowered); a key written
    since is `moved` and kept. Its undo rows and adopt markers go. bars-api's leader (Railway ssh): `python -c "from
    api.services import pack_reconcile as p; print(p.undo_adopt())"`. Refused inside the session (`_in_session`).
    {restored, series, moved} or {refused} / {error}."""
    import sqlite3
    from api.services import bars_fetch, bars_sqlite, one_writer
    if _in_session(now):
        return {"refused": "inside a trading day's 09:25-16:05 ET: run it after the close"}
    c = bars_sqlite._conn()
    try:
        got = c.execute("SELECT id, sym, tf, ts, o, h, l, c, v, po, ph, pl, pc, pv FROM pack_adopt_undo WHERE at >= ? "
                        "ORDER BY id", (float(since),)).fetchall()
    except sqlite3.OperationalError:
        got = []
    if not got:
        return {"error": "no adoption recorded"}
    series: Dict[Tuple[str, str], Dict[int, list]] = {}
    for r in got:                                       # per key: [first row (the pre-image), last row (post), ids]
        k = series.setdefault((r[1], r[2]), {}).setdefault(int(r[3]), [r, r, []])
        k[1] = r
        k[2].append(int(r[0]))
    res = {"restored": 0, "series": 0, "moved": 0}
    for (sym, tf), keys in sorted(series.items()):
        stored = _stored(c, sym, tf, min(keys), max(keys))
        puts, ids, days = [], [], set()
        for t, (first, last, kid) in sorted(keys.items()):
            cur = stored.get(t)
            if cur is None or any(float(cur[i]) != float(last[i + 8]) for i in range(1, 6)):
                res["moved"] += 1                       # written since adopt: kept as it stands
                continue
            puts.append({"t": t, "o": first[4], "h": first[5], "l": first[6], "c": first[7], "v": first[8]})
            ids.extend(kid)
            days.add(one_writer._rth_ymd(t))
        if puts:
            with one_writer.authority_bypass(), bars_fetch.derive_deferred():
                bars_sqlite.put_bars(sym, tf, puts, checked_at=time.time())
            one_writer._invalidate(sym, tf)
            res["restored"] += len(puts)
            res["series"] += 1
        with bars_sqlite._WRITE_LOCK:
            w = bars_sqlite._conn()
            w.executemany("DELETE FROM pack_adopt_undo WHERE id=?", [(i,) for i in ids])
            try:
                w.executemany("DELETE FROM one_writer_authority WHERE ticker=? AND tf=? AND ymd=? AND build LIKE ?",
                              [(sym, tf, y, ADOPT_BUILD + "%") for y in days if y is not None])
            except sqlite3.OperationalError:
                pass
            w.commit()
    log.warning("[pack-reconcile] undo of the adoptions since %s: %s", since, json.dumps(res, sort_keys=True))
    return res


def _rth_key(t: int) -> bool:
    """A key of the regular session (the main / ext packs hold those only: `ffseed.is_rth_bar`, the same calendar)."""
    from api.services import rth_calendar as cal
    d = datetime.fromtimestamp(int(t), _ET)
    if not cal.is_trading_day(d.date()):
        return False
    m = d.hour * 60 + d.minute
    return cal.RTH_OPEN_MIN <= m < cal.rth_close_min(int(d.strftime("%Y%m%d")))


def _packable(label: str, tf: str, t: int, m: tuple, eth60: bool) -> bool:
    """(BARS THE PACK LACKS) Would the pack hold this stored row? On its grid, in its session, a price on every field
    and some volume; an extended hour only when bars-api holds all four of its 15m (review L1's rule)."""
    try:
        if None in m[1:5] or min(float(x) for x in m[1:5]) <= 0 or float(m[5] or 0) <= 0:
            return False
    except (TypeError, ValueError):
        return False
    if eth60:
        return int(m[6]) >= 4
    if tf == "60":
        if _bucket("60", t) != int(t):
            return False
    elif int(t) % (int(tf) * 60):
        return False
    return is_eth(label) or _rth_key(t)


def _row(x) -> list:
    return [round(float(v), 6) for v in x[:4]] + [int(round(float(x[4] or 0)))]


def _sign(dv: int) -> str:
    return "up" if dv > 0 else "down" if dv < 0 else "price"


def compare_pack(data: bytes, label: str, tf: str, out: dict, *, conn=None, watch=(),
                 stop: Optional[Callable[[], Optional[str]]] = None, room: Optional[int] = None,
                 adopt: Optional[Callable[[str, str, Dict[int, tuple], List[list]], int]] = None) -> dict:
    """One pack against this store. Appends each flagged bar to `out["flags"]` ({sym, pack, tf, t, packed, stored,
    dv, sign}) and each probe's facts to `out["probes"]`; returns the pack's counts. `label`: main | ext | eth | eth-ext
    (`is_eth`: eth 60 = the 15m resampled). `stop()`: a reason to stop now (the deadline, the quiet window), asked every symbol.
    (review L1) An extended hour bars-api holds fewer than four 15m rows of is never flagged (`eth_partial`): its sum is
    short of rows, not of trades. Over `breaker_pct()` of the compared bars flagged: an ERROR (`breaker`); the flags
    stay, every one past the noise floor (review HIGH, 4).
    (2026-12-18, FLAG CAP) `room`: the flags this pack may still add (None: no cap). A flag past it is never kept (a
    missing / absent bar still counts toward its breaker); the pack stops there (`cut` "flags", `capped`).
    (2026-12-22, SUB-FLOOR ADOPT) each pack of ADOPT_TFS but the extended 60m counts its bars under the floor whose row
    is not exactly the pack's (`adopt` in its stats, unless PACK_RECONCILE_ADOPT=0); with `adopt` (`run` passes an
    `_Adopter` on 1 / 1) each symbol's are written through it: the comparison's only write."""
    from api.services import bars_sqlite
    from api.services import ffseed_format as fmt
    c = conn or bars_sqlite._conn()
    tr = fmt.read_trailer(data)
    eth60 = is_eth(label) and tf == "60"
    adopting = tf in ADOPT_TFS and not eth60 and adopt_mode() != "0"
    hl, missing = hl_on() and tf != "D", missing_on() and tf != "D"
    absent = absent_mode() != "0" and tf in COMPARE_TFS
    st = {"pack": label, "tf": tf, "symbols": 0, "bars": 0, "absent": 0, "basis": 0, "flagged": 0, "eth_partial": 0,
          "breaker": False, "cut": None, "dv_hist": {"le1": 0, "le100": 0, "le0p1pct": 0, "larger": 0}}
    if hl:
        st["flagged_hl"] = 0
    if missing:
        st.update(missing=0, missing_breaker=False)
    if absent:
        st.update(absent_flagged=0, absent_outside=0, absent_breaker=False)
    if adopting:
        st["adopt"] = {"rows": 0, "symbols": 0, "written": 0, "hl": 0, "off_grain": 0, "held": 0, "main_owned": 0}
    lacking: List[dict] = []
    gaps: List[dict] = []
    n_lacking = n_gaps = 0
    f0 = len(out["flags"])
    st["capped"] = 0

    def keep() -> bool:                                 # (FLAG CAP) one more flag fits in this pack's room
        if room is None or len(out["flags"]) - f0 + len(lacking) + len(gaps) < room:
            return True
        st["capped"] += 1
        return False
    want = {(s, t) for s, wtf, t in watch if wtf == tf}
    for sym in fmt.iter_symbols(tr):
        why = stop() if stop else None
        if not why and st["capped"]:
            why = "flags"
        if why:
            st["cut"] = why
            break
        served = fmt.read_served(data, sym, tr) or []
        if not served or tf == "D":
            st["symbols"] += 1 if served else 0
            if tf == "D" and served:
                st["bars"] += _count_daily(c, sym, served, out, label)
            continue
        st["symbols"] += 1
        lo, hi = int(served[0]["t"]), int(served[-1]["t"])
        mine = _eth_hours(c, sym, lo, hi) if eth60 else _stored(c, sym, tf, lo, hi)
        take: List[list] = []                           # (SUB-FLOOR ADOPT) this symbol's rows to make the pack's
        for b in served:
            st["bars"] += 1
            t = int(b["t"])
            m = mine.get(t)
            v = None if m is None else _verdict(b, m, hl)
            if adopting and m is not None and v is None:
                a = _adoptable(b, m)
                if a == "adopt" and is_eth(label) and _rth_key(t):
                    st["adopt"]["main_owned"] += 1      # ONE pack per key: the main / ext pack of this timeframe
                elif a == "adopt":
                    take.append([t, float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(float(b.get("v") or 0))])
                elif a:
                    st["adopt"][a] += 1
            if m is not None and v != "basis":
                d0 = int(round(float(m[5] or 0))) - int(round(float(b.get("v") or 0)))
                if d0:
                    st["dv_hist"][_hist_bucket(d0, max(float(m[5] or 0), float(b.get("v") or 0)))] += 1
            if v == "flag" and eth60 and m[6] < 4:
                v = "eth_partial"
            if (sym, t) in want:
                out["probes"].append({"sym": sym, "tf": tf, "t": t, "pack": label,
                                      "packed": _row([b["o"], b["h"], b["l"], b["c"], b.get("v")]),
                                      "stored": None if m is None else _row(m[1:6]),
                                      "verdict": "absent" if m is None else (v or "equal")})
            if m is None:
                st["absent"] += 1
                if absent and mine and min(mine) <= t <= max(mine):
                    # (BARS BARS-API LACKS) inside bars-api's own stored span of this series: the vendor decides
                    pv = int(round(float(b.get("v") or 0)))
                    n_gaps += 1
                    if keep():
                        gaps.append({"sym": sym, "pack": label, "tf": tf, "t": t, "kind": "absent",
                                     "packed": _row([b["o"], b["h"], b["l"], b["c"], b.get("v")]), "stored": None,
                                     "dv": -pv, "sign": "absent"})
                elif absent:
                    st["absent_outside"] += 1           # before bars-api's first / after its last row: counted only
            elif v == "basis":
                st["basis"] += 1
            elif v == "eth_partial":
                st["eth_partial"] += 1
            elif v == "flag":
                st["flagged"] += 1
                dv = int(round(float(m[5] or 0))) - int(round(float(b.get("v") or 0)))
                f = {"sym": sym, "pack": label, "tf": tf, "t": t,
                     "packed": _row([b["o"], b["h"], b["l"], b["c"], b.get("v")]),
                     "stored": _row(m[1:6]), "dv": dv, "sign": _sign(dv)}
                if hl and _hl_differs(b["h"], b["l"], m[2], m[3]):
                    f["hl"] = True
                    st["flagged_hl"] += 1
                if keep():
                    out["flags"].append(f)
        if take:
            from api.services import bars_regrain
            held_keys = bars_regrain._held_keys(c, sym, tf)  # an un-reverted split / basis repair's rows: never
            if held_keys:
                n0 = len(take)
                take = [a for a in take if int(a[0]) not in held_keys]
                st["adopt"]["held"] += n0 - len(take)
        if take:
            st["adopt"]["rows"] += len(take)
            st["adopt"]["symbols"] += 1
            if adopt is not None:
                st["adopt"]["written"] += int(adopt(sym, tf, mine, take) or 0)
        if missing:
            # (BARS THE PACK LACKS) bars-api's rows inside this symbol's packed span that the pack does not hold
            packed = {int(b["t"]) for b in served}
            for t in sorted(mine):
                m = mine[t]
                if t in packed or not lo <= t <= hi or not _packable(label, tf, t, m, eth60):
                    continue
                n_lacking += 1
                if keep():
                    lacking.append({"sym": sym, "pack": label, "tf": tf, "t": t, "kind": "missing", "packed": None,
                                    "stored": _row(m[1:6]), "dv": int(round(float(m[5] or 0))), "sign": "missing"})
                if (sym, t) in want:
                    out["probes"].append({"sym": sym, "tf": tf, "t": t, "pack": label, "packed": None,
                                          "stored": _row(m[1:6]), "verdict": "missing"})
        time.sleep(0)                                   # the serving threads' turn
    compared = st["bars"] - st["absent"]
    if n_lacking:
        if n_lacking > breaker_pct() / 100.0 * max(1, compared):
            st["missing_breaker"] = True
            log.error("[pack-reconcile] MISSING BREAKER %s %sm: the pack lacks %d of bars-api's bars beside %d compared "
                      "(over %.1f%%): none of them is flagged (another session or grid, not a lost bar)", label, tf,
                      n_lacking, compared, breaker_pct())
        else:
            st["missing"] = len(lacking)
            out["flags"].extend(lacking)
    if n_gaps:
        if n_gaps > breaker_pct() / 100.0 * max(1, compared):
            st["absent_breaker"] = True
            log.error("[pack-reconcile] ABSENT BREAKER %s %sm: bars-api lacks %d of the pack's bars beside %d compared "
                      "(over %.1f%%): none of them is flagged (another session or grid, not a lost bar)", label, tf,
                      n_gaps, compared, breaker_pct())
        else:
            st["absent_flagged"] = len(gaps)
            out["flags"].extend(gaps)
    if st["flagged"] and st["flagged"] > breaker_pct() / 100.0 * max(1, compared):
        st["breaker"] = True
        log.error("[pack-reconcile] BREAKER %s %sm: %d flags of %d compared bars (over %.1f%%, every one past the noise "
                  "floor): they still go to the vendor's arbitration", label, tf, st["flagged"], compared,
                  breaker_pct())
    if st["capped"]:
        st["cut"] = "flags"
    return st


def _count_daily(c, sym: str, served: List[dict], out: dict, label: str) -> int:
    """D, counted only: the pack's last 40 daily bars beside the stored ones (YYYYMMDD keys)."""
    tail = served[-40:]
    keys = {int(str(b["t"]).replace("-", "")): b for b in tail}
    mine = _stored(c, sym, "D", min(keys), max(keys))
    for k, b in keys.items():
        m = mine.get(k)
        if m is not None and _verdict(b, m) == "flag":
            out["counted"][f"{label}:D"] = out["counted"].get(f"{label}:D", 0) + 1
    return len(tail)


def _bucket(tf: str, t: int) -> int:
    from api.services import bars_fetch
    return int(bars_fetch._derived_bucket_start(tf, int(t)))


def _quarters(d: str, b: int) -> List[int]:
    """The 15m keys a stored `d` (30 / 60) bucket starting at `b` is derived from (a 60m half hour: two)."""
    return [k for k in range(b, b + int(d) * 60, 900) if _bucket(d, k) == b]


def span_keys(c, f: dict) -> Dict[str, set]:
    """{tf: keys} this store holds for one flagged bar: its 5m and 15m rows (the bar itself for a 5m; for a 5m, the 15m
    holding it) and the 30m / 60m buckets holding any of them, plus the flagged key itself. (review L1) A 30m / 60m
    bucket goes only when this store holds EVERY 15m row it is derived from: a bucket summed over missing rows would
    teach the worker a short bar."""
    from api.services import bars_fetch, bars_sqlite
    c = c or bars_sqlite._conn()
    tf, t, eth60 = f["tf"], int(f["t"]), is_eth(f["pack"]) and f["tf"] == "60"
    if eth60:
        span = 3600
        same = lambda k: bars_fetch.bucket_60_et_unix_seconds(k, grid="eth") == t     # noqa: E731
    else:
        span = int(tf) * 60 if tf != "60" else 3600
        same = lambda k: k == t if tf == "5" else _bucket(tf, k) == t                     # noqa: E731
    keys: Dict[str, set] = {}
    for base in STORED_BASE:
        lo = t if not (tf == "5" and base == "15") else t // 900 * 900
        got = [k for k in _stored(c, f["sym"], base, lo, t + span - 1) if (same(k) if not (tf == "5" and base == "15")
                                                                          else k == lo)]
        if got:
            keys[base] = set(got)
    base_keys = [k for ks in keys.values() for k in ks]
    for d in DERIVED:
        ks = {_bucket(d, k) for k in base_keys}
        if tf == d and not eth60:
            ks.add(t)
        whole = set()
        for b in ks:
            need = _quarters(d, b)
            if need and len(_stored(c, f["sym"], "15", min(need), max(need))) == len(need):
                whole.add(b)
        if whole:
            keys[d] = whole
    if tf in ("5", "15") and not eth60:
        keys.setdefault(tf, set()).add(t)
    return keys


def _recorded(c, sym: str) -> Dict[int, float]:
    """{5m / 1m key: the instant bars-api's settle read it from the vendor and replaced it} (`settle_share`'s record;
    empty when it is off or the table does not exist). READ ONLY."""
    try:
        return {int(ts): float(at) for ts, at in c.execute(
            "SELECT ts, at FROM settle_replaced WHERE ticker=? AND tf IN ('1', '5')", (sym,)).fetchall()}
    except Exception:  # noqa: BLE001 - no record
        return {}


def _night_start(night: int) -> float:
    """20:00 ET of the vendor check's `night` (YYYYMMDD): the earliest instant its reads can have been made."""
    d = datetime(night // 10000, night // 100 % 100, night % 100, VENDOR_CHECK_FROM_MIN // 60,
                 VENDOR_CHECK_FROM_MIN % 60, tzinfo=_ET)
    return float(d.timestamp())


def _proven(c, sym: str) -> Dict[Tuple[str, int], float]:
    """(VENDOR-PROVEN WRITES) {(tf, key): the earliest instant of the vendor read} of every key of `sym` the vendor check
    wrote, not undone, whose stored row is STILL exactly what it wrote (anything written over it since is another
    writer's, unproven). Empty with no log. READ ONLY."""
    try:
        got = c.execute(
            "SELECT l.tf, l.ts, MAX(l.night) FROM vendor_check_log l JOIN ohlcv o ON o.ticker = l.ticker AND o.tf = l.tf "
            "AND o.ts = l.ts WHERE l.ticker = ? AND l.undone IS NULL AND o.o IS l.o2 AND o.h IS l.h2 AND o.l IS l.l2 "
            "AND o.c IS l.c2 AND o.v IS l.v2 GROUP BY l.tf, l.ts", (sym,)).fetchall()
    except Exception:  # noqa: BLE001 - no log: the vendor check never wrote here
        return {}
    return {(str(tf), int(ts)): _night_start(int(n)) for tf, ts, n in got}


def proven_flags(flags: List[dict], *, conn=None) -> set:
    """(VENDOR-PROVEN WRITES) The ids (`_fid`) of the flagged bars whose OWN stored key the vendor check wrote and still
    holds as written (`_proven`): bars-api's row there is a recorded vendor read, the arbitration's question answered.
    An extended hour (eth 60: no stored key of its own), a missing or an absent bar is never one. READ ONLY."""
    from api.services import bars_sqlite
    out: set = set()
    by: Dict[str, List[dict]] = {}
    for f in flags:
        if f.get("kind") in ("missing", "absent") or (is_eth(f["pack"]) and f["tf"] == "60"):
            continue
        by.setdefault(f["sym"], []).append(f)
    for sym, fs in by.items():
        prov = _proven(conn or bars_sqlite._conn(), sym)
        if prov:
            out.update(_fid(f) for f in fs if (str(f["tf"]), int(f["t"])) in prov)
    return out


def _reserve(flags: List[dict], ids: set, cap: int, *, conn=None) -> int:
    """(VENDOR-PROVEN WRITES) The object keys the proven flags take (their spans, `span_keys`), at most half of `cap`:
    what the arbitration leaves for them. READ ONLY."""
    from api.services import bars_sqlite
    room, n, held = cap // 2, 0, {}
    for f in flags:
        if _fid(f) not in ids:
            continue
        mine = held.setdefault(f["sym"], {})
        for tf, ks in span_keys(conn or bars_sqlite._conn(), f).items():
            new = ks - mine.get(tf, set())
            n += len(new)
            mine.setdefault(tf, set()).update(new)
        if n >= room:
            return room
    return n


def _row_at(rec: Dict[int, float], tf: str, t: int) -> Optional[float]:
    """(review M1) bars-api's own READ instant of its stored row: the newest settle replacement inside it, None when no
    record says when this store read it (the worker then needs the volume to prove bars-api's the newer read)."""
    span = 3600 if tf == "60" else int(tf) * 60
    hit = [a for k, a in rec.items() if t <= k < t + span and (tf in ("1", "5") or _bucket(tf, k) == t)]
    return max(hit) if hit else None


def _fid(f: dict) -> tuple:
    return (f["sym"], f["pack"], f["tf"], int(f["t"]))


#: (review of 3f75807d16, budget) the arbiter's own share of the settle's vendor rate, and it never reads while the
#: settle runs
ARB_SHARE_DEFAULT = 0.5
_arb_bucket = {"tokens": 0.0, "at": None}
_arb_lock = threading.Lock()


def _arb_rate() -> float:
    """Vendor reads a minute the arbiter may make: `PACK_RECONCILE_ARB_SHARE` (0.5) of the settle's own rate."""
    from api.services import bars_live_store as bls
    try:
        share = float(os.environ.get("PACK_RECONCILE_ARB_SHARE", ARB_SHARE_DEFAULT))
    except ValueError:
        share = ARB_SHARE_DEFAULT
    return max(0.5, bls._settle_rate_per_min() * max(0.0, min(1.0, share)))


def _arb_take() -> None:
    """Block until the arbiter may make one more vendor call: its OWN token bucket (`_arb_rate`), never the settle's."""
    rate = _arb_rate()
    while True:
        with _arb_lock:
            now = time.monotonic()
            b = _arb_bucket
            if b["at"] is None:
                b["tokens"], b["at"] = rate, now
            b["tokens"] = min(rate, b["tokens"] + (now - b["at"]) * rate / 60.0)
            b["at"] = now
            if b["tokens"] >= 1.0:
                b["tokens"] -= 1.0
                return
            wait = (1.0 - b["tokens"]) * 60.0 / rate
        time.sleep(min(wait, 1.0))


def settle_running() -> bool:
    """bars-api's settle is running now: the arbiter does not read the vendor meanwhile (its budget is the settle's)."""
    try:
        from api.services import bars_live_store as bls
        return bool(bls._settle.get("running")) or bls._settle_gate.locked()   # a pass holding the gate counts
    except Exception:  # noqa: BLE001
        return False


def _vendor_day(sym: str, ymd: int) -> Tuple[List[dict], List[dict], float]:
    """(the vendor's 5m rows of ET day `ymd`'s whole session, its NATIVE 15m rows (review M1: the worker reads 15m
    natively), the read's instant), on the arbiter's own budget (`_arb_take`). Raises on a failed read."""
    from api.services import bars_fetch
    from api.services import bars_live_store as bls
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, 12, tzinfo=_ET)
    lo, hi = bars_fetch._session_window(d, "eth")
    _arb_take()
    at = time.time()
    five = [b for b in bls._fetch(sym, 5, lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    if bars_fetch.derive_mode() == "on":
        return five, [], at                  # (BARS_DERIVE_FROM_BASE=1) no store holds a native 15m: never read
    _arb_take()
    fifteen = [b for b in bls._fetch(sym, 15, lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    return five, fifteen, at


def _vendor_series(five: List[dict], fifteen: List[dict]) -> Dict[str, Dict[int, dict]]:
    """{tf: {t: bar}} of one vendor day. As the WORKER holds it (compared, published): "5", the vendor's native "15",
    "30" / "60" derived from that 15m, and the extended hour ("eth60") resampled from it as `/api/bars` does. As
    BARS-API holds it (its own correction only): "15d" / "30d" / "60d" / "eth60d", from the 5m (bars-api's settle
    derives its 15m from its 5m).
    ⭐ ONE RULE FOR A DERIVED BAR (BARS_DERIVE_FROM_BASE=1, `bars_fetch.derive_mode`): BOTH stores hold the family made
    of the 5m, so the worker's form IS bars-api's: "15" / "30" / "60" / "eth60" are the 5m-made family too (every flag
    arbitrated on it, high / low or volume), and a native 15m (`fifteen`, not read then) is never consulted."""
    from api.services import bars_fetch

    def fam(f15):
        return {"30": bars_fetch._resample_derived("30", f15) if f15 else [],
                "60": bars_fetch._resample_derived("60", f15) if f15 else [],
                "eth60": bars_fetch._session_resample_hourly([dict(b) for b in f15], grid="eth") if f15 else []}
    five = sorted((dict(b) for b in five), key=lambda b: int(b["t"]))
    native = sorted((dict(b) for b in fifteen), key=lambda b: int(b["t"]))
    derived = bars_fetch._resample_derived("15", five) if five else []
    if bars_fetch.derive_mode() == "on":
        native = derived
    out = {"5": five, "15": native, **fam(native), "15d": derived, **{k + "d": v for k, v in fam(derived).items()}}
    return {tf: {int(b["t"]): b for b in rows} for tf, rows in out.items()}


def _vendor_span(f: dict, vm: Dict[str, Dict[int, dict]], fam: Optional[Dict[str, str]] = None) -> Dict[str, set]:
    """{tf: keys} of the vendor's rows for one flagged bar: as `span_keys`, from the vendor's own day. `fam` (tf -> the
    `vm` series it is read from): NATIVE_FAMILY by default, HL_FAMILY for a high / low flag."""
    from api.services import bars_fetch
    fam = fam or NATIVE_FAMILY
    tf, t, eth60 = f["tf"], int(f["t"]), is_eth(f["pack"]) and f["tf"] == "60"
    if eth60:
        same = lambda k: bars_fetch.bucket_60_et_unix_seconds(k, grid="eth") == t     # noqa: E731
    else:
        same = lambda k: k == t if tf == "5" else _bucket(tf, k) == t                     # noqa: E731
    keys: Dict[str, set] = {}
    for base in STORED_BASE:
        if tf == "5" and base == "15":
            got = [k for k in vm[fam["15"]] if k == t // 900 * 900]
        else:
            got = [k for k in vm[fam[base]] if same(k)]
        if got:
            keys[base] = set(got)
    base_keys = [k for ks in keys.values() for k in ks]
    for d in DERIVED:
        ks = {_bucket(d, k) for k in base_keys if _bucket(d, k) in vm[fam[d]]}
        if ks:
            keys[d] = ks
    return keys


def _same4(b: dict, r) -> bool:
    """The bar `b` IS the stored row `r` (ts, o, h, l, c, v): prices at 4 decimals, volume to the share."""
    if r is None:
        return False
    same_px = all(round(float(b[k]), 4) == round(float(x), 4) for k, x in zip("ohlc", r[1:5]))
    return same_px and int(round(float(b.get("v") or 0))) == int(r[5] or 0)


def _keep_repaired_hl(sym: str, tf: str, b: dict, r) -> dict:
    """(review H1 of 3f75807d16) A key this store's spike repair changed (`spike_repair.repaired_keys`, the late-wick
    rule's own test, `settle_share._spike_repaired`) keeps OUR high / low over the vendor's raw wick, as the worker's
    apply does: high = max(ours, open, close), low = min(ours, open, close)."""
    from api.services import settle_share
    if r is None or None in r[2:4] or not settle_share._spike_repaired(sym, tf, int(b["t"])):
        return b
    o, c = float(b["o"]), float(b["c"])
    return dict(b, h=max(float(r[2]), o, c), l=min(float(r[3]), o, c))


def _vrow(b: dict, at: float, missing: bool = False) -> list:
    row = [int(b["t"]), float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(round(float(b.get("v") or 0))),
           float(at)]
    return row + [MISSING_MARK] if missing else row


def _correct_bars_api(c, sym: str, keys: Dict[str, set], vm: Dict[str, Dict[int, dict]], at: float) -> int:
    """(`1` only; the caller has checked the vendor's basis against bars-api's, review H2) bars-api's OWN rows at `keys`
    made the vendor's: the 5m first, then 15m / 30m / 60m re-derived from the stored base (bars-api's own derivation), each row
    that differs from it at all; a spike-repaired key keeps its high / low (review H1); undo-logged (reseal_backfill),
    written at the vendor read's instant. The rows written."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as _rb
    n = 0
    k5 = sorted(keys.get("5") or ())
    if k5:
        held = _stored(c, sym, "5", k5[0], k5[-1])
        out = []
        for k in k5:
            if k not in vm["5"]:
                continue
            b = _keep_repaired_hl(sym, "5", vm["5"][k], held.get(k))
            if not _same4(b, held.get(k)):
                out.append(b)
        if out:
            _rb._log_changes(sym, "5", held, [int(b["t"]) for b in out], CORRECT_REASON)
            n += int(bars_sqlite.put_bars(sym, "5", out, checked_at=at) or 0)
    lo = min((min(v) for v in keys.values() if v), default=None)
    hi = max((max(v) for v in keys.values() if v), default=None)
    if lo is None:
        return n
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        b0 = _bucket(tf, lo)
        stored = _stored(c, sym, tf, b0, hi + 3600)
        if not stored:
            continue
        rows = [_keep_repaired_hl(sym, tf, b, stored.get(int(b["t"])))
                for b in bars_fetch._derive_from_stored_base(sym, tf, b0, base)
                if int(b["t"]) in (keys.get(tf) or ()) and int(b["t"]) in stored]
        out = [b for b in rows if not _same4(b, stored.get(int(b["t"])))]
        if out:
            _rb._log_changes(sym, tf, stored, [int(b["t"]) for b in out], CORRECT_REASON)
            n += int(bars_sqlite.put_bars(sym, tf, out, checked_at=at) or 0)
    return n


def _absent_span(f: dict) -> Tuple[Callable[[int], bool], int]:
    """(BARS BARS-API LACKS) (is this 5m key inside the flagged bar?, the end of its span) of an absent flag."""
    from api.services import bars_fetch
    tf, t = f["tf"], int(f["t"])
    if is_eth(f["pack"]) and tf == "60":
        return (lambda k: bars_fetch.bucket_60_et_unix_seconds(k, grid="eth") == t), t + 3600
    if tf == "5":
        return (lambda k: k == t), t + 300
    inside = (lambda k: _bucket(tf, k) == t)
    return inside, max(k for k in range(t, t + 3600, 300) if inside(k)) + 300


def _absent_drop_keys(f: dict, vm: Dict[str, Dict[int, dict]]) -> Dict[str, List[int]]:
    """(BARS BARS-API LACKS; the vendor lacks the flagged bar) {tf: keys} the WORKER drops: every 5m key inside the
    flagged bar, and every 15m / 30m / 60m bucket lying WHOLE inside it (each of its 5m keys inside), that the vendor
    lacks too: the 5m in its 5m, a 15m / 30m / 60m in its native family AND in the family made of its 5m. A worker's
    30m / 60m is derived from its 15m (and with BARS_DERIVE_FROM_BASE its 15m from its 5m): a bucket alone would come
    back at its next derivation, so the rows under it go with it. A bucket only partly inside is left (its other rows
    are not this flag's: the next comparison sees it whole)."""
    inside, end = _absent_span(f)
    t = int(f["t"])
    fives = [k for k in range(t, end, 300) if inside(k)]
    cand: Dict[str, List[int]] = {"5": fives}
    for d in ("15", "30", "60"):
        cand[d] = sorted(b for b in {_bucket(d, k) for k in fives}
                         if all(inside(x) for x in range(b, b + 3600, 300) if _bucket(d, x) == b))
    fams = {"5": ("5",), "15": ("15", "15d"), "30": ("30", "30d"), "60": ("60", "60d")}
    out = {d: [k for k in ks if not any(k in vm[s] for s in fams[d])] for d, ks in cand.items()}
    return {d: ks for d, ks in out.items() if ks}


def _insert_bars_api(c, sym: str, fs: List[dict], vm: Dict[str, Dict[int, dict]], at: float) -> int:
    """(BARS BARS-API LACKS, `1` and PACK_RECONCILE=1 only; the vendor holds each flagged bar on the pack's basis) the
    vendor's rows INSERTED into bars-api's store, in bars-api's own form (the 5m; the 15m made of the stored 5m, the
    30m / 60m of the stored 15m: `_correct_bars_api`'s derivation): every vendor 5m of each flag's span bars-api does
    not hold, then every 15m / 30m / 60m bucket of the span it does not hold whose derivation from the stored base IS
    the vendor's bar (field by field at the store's grain: `_bar_differs`); a bucket whose base bars-api still lacks
    elsewhere is never inserted short. Never a row bars-api holds (those are `_correct_bars_api`'s). Undo-logged first
    (reseal_backfill: an `insert`, which a restore deletes), written at the vendor read's instant. The rows written."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as _rb
    keys: Dict[str, set] = {}
    for f in fs:
        for tf, ks in _vendor_span(f, vm, HL_FAMILY).items():
            keys.setdefault(tf, set()).update(ks)
    n = 0
    with bars_fetch.derive_deferred():                  # the derivation below is this call's own, once
        k5 = sorted(keys.get("5") or ())
        if k5:
            held = _stored(c, sym, "5", k5[0], k5[-1])
            out = [vm["5"][k] for k in k5 if k not in held]
            if out:
                _rb._log_changes(sym, "5", held, [int(b["t"]) for b in out], ABSENT_REASON)
                n += int(bars_sqlite.put_bars(sym, "5", out, checked_at=at) or 0)
        for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
            want = sorted(keys.get(tf) or ())
            if not want:
                continue
            own = vm[HL_FAMILY[tf]]
            held = _stored(c, sym, tf, want[0], want[-1])
            rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
                    for r in _stored(c, sym, base, want[0], want[-1] + 3599).values()]
            made = {int(b["t"]): b for b in bars_fetch._resample_derived(tf, rows)} if rows else {}
            out = [made[k] for k in want if k not in held and k in made and k in own
                   and not _bar_differs(made[k], own[k], True)]
            if out:
                _rb._log_changes(sym, tf, held, [int(b["t"]) for b in out], ABSENT_REASON)
                n += int(bars_sqlite.put_bars(sym, tf, out, checked_at=at) or 0)
    return n


def arbitrate_n() -> Tuple[int, int]:
    def num(name, d):
        try:
            return max(0, int(os.environ.get(name, d)))
        except ValueError:
            return d
    return num("PACK_RECONCILE_ARBITRATE_N", ARBITRATE_N_DEFAULT), num("PACK_RECONCILE_ARBITRATE_CALLS",
                                                                      ARBITRATE_CALLS_DEFAULT)


#: (2026-12-24, THE BACKLOG) the run 1+adopt|20261224T0303Z|20261224T0517Z arbitrated 303 symbols in ~175 min, cut
#: by the window: 12,064 symbol-days, two vendor reads each, at the arbiter's 150 reads a minute (PACK_RECONCILE_
#: ARB_SHARE=1.0: the whole settle share) = rate-bound. The order (the largest |dv| first) put the same symbols first
#: every night (AMOD held 37-40 of the 50 largest flags both nights; 4,746 / 5,216 tickers and 750,000 flags both
#: nights): their flags decide nothing that changes a store (the vendor lacks a bar bars-api holds, `vendor_lacks`
#: 46,528; an absent bar on `dry`, 47,866; a short vendor day, 2,815) so they come back the same, and the other ~4,400
#: tickers were never read. PACK_RECONCILE_ARB_PLAN=1 (`arb_plan`, default 0: as before):
#:   * ROUND ROBIN (`_arb_order`): never-read symbols first; then the read ones re-flagged on a bar newer than their
#:     read; then the rest; the oldest read first in each tier; among equals the members' recorded hot set
#:     (`bars_boot_warm.hot_tickers`, the leader's `.bars-hotset.json`), then the largest |dv|. The record
#:     (`_ARBITRATED_FILE`, {sym: read instant}) is written as the arbitration goes; a symbol not decided whole
#:     (`UNDECIDED_COUNTS`: a capped flag, a failed read, a short vendor session) is not recorded as decided.
#:     The 30-day expiry (ARBITRATED_KEEP_S) holds while a cycle over the flagged symbols takes under 30 nights
#:     (~4,746 symbols: at least ~160 symbols a night). A symbol read but not decided whole is stamped `tried` in the
#:     same file and goes behind every never-tried one in tier 0 (review R2-M1: one vendor-short for ever otherwise led
#:     every night). ⛔ The order is STRICT PRIORITY, not a fairness guarantee: a later tier is read only when the
#:     earlier ones hold fewer than PACK_RECONCILE_ARBITRATE_N symbols that night; the 30-day expiry is its bound.
#:   * ONE READ A CHUNK (`_vendor_days`): a symbol's flagged sessions are read from the vendor together, every
#:     ARB_CHUNK_DAYS calendar days in one 5m read and one native 15m read (the same `_fetch_intraday_range` call as a
#:     day's, over a wider window; an answer not read to its end (`facts["complete"]`) decides nothing), then split
#:     into the same per-session answers: every rule below is applied per session exactly as before. `calls` counts
#:     these reads (a chunk, two vendor calls) against PACK_RECONCILE_ARBITRATE_CALLS.
ARB_PLAN_ENV = "PACK_RECONCILE_ARB_PLAN"
#: (THE BACKLOG) the calendar span one vendor read covers: 45 days of a full extended session's 1-minute base bars
#: (~31 sessions x 960) stay under one 50,000-row page
ARB_CHUNK_DAYS = 45
_ARBITRATED_FILE = "pack_reconcile_arbitrated.json"
#: (THE BACKLOG) a record older than this is dropped (the symbol is as never read)
ARBITRATED_KEEP_S = 30 * 86400.0
#: (THE BACKLOG) the hot set's size the order reads (bars_boot_warm.persist_hotset keeps 1,000)
ARB_HOT_N = 1000
#: (THE BACKLOG) the record is written every this many symbols recorded, and when the arbitration returns
ARB_RECORD_EVERY = 25


def arb_plan() -> bool:
    """(2026-12-24) PACK_RECONCILE_ARB_PLAN=1: the round-robin order and one vendor read per chunk of a symbol's
    sessions (THE BACKLOG, above). Default 0: the largest |dv| first, one read per session, as before."""
    return os.environ.get(ARB_PLAN_ENV, "0").strip() == "1"


def _arbitrated(now: float, key: str = "syms") -> Dict[str, float]:
    """(THE BACKLOG) {sym: the instant its arbitration last read the vendor} (`key` "syms": decided whole; "tried": read
    but NOT decided whole, `UNDECIDED_COUNTS`), records older than ARBITRATED_KEEP_S dropped."""
    got = _read_json(_ARBITRATED_FILE).get(key)
    if not isinstance(got, dict):                       # (review L4 of #6415) anything else: as never read
        return {}
    out = {}
    for s, at in got.items():
        try:
            if float(at) > now - ARBITRATED_KEEP_S:
                out[str(s)] = float(at)
        except (TypeError, ValueError):
            continue
    return out


def _hot_rank() -> Dict[str, int]:
    """(THE BACKLOG) {sym: rank} of the members' recorded hot set (hottest 0); {} when none is readable."""
    try:
        from api.services import bars_boot_warm
        return {s: i for i, s in enumerate(bars_boot_warm.hot_tickers(ARB_HOT_N)[0])}
    except Exception:  # noqa: BLE001 - no hot set: the order falls back to the largest |dv|
        return {}


def _arb_order(by: Dict[str, List[dict]], refused: set, last: Dict[str, float], hot: Dict[str, int],
               tried: Optional[Dict[str, float]] = None) -> List[str]:
    """(THE BACKLOG) the symbols in priority order: refused-only last (as before); then three tiers: never decided (0),
    decided before and RE-FLAGGED on a bar newer than that read (1), decided before with nothing newer (2); within tier
    0 the never-TRIED first, then the oldest try (`tried`: read but not decided whole); within tiers 1 / 2 the oldest
    read first; then the hot set's rank; then the largest |dv|.
    ⛔ (review R2-M1 of #6415) a symbol undecided every night (a vendor short of bars-api's 5m for ever, #4709's shape;
    a read that always fails) is never in `last`; without `tried` it sat in front of tier 0 on |dv| every night.
    ⛔ STRICT PRIORITY, NOT A FAIRNESS GUARANTEE (review R2-L1): tier 1 is read only when tier 0 has fewer than
    PACK_RECONCILE_ARBITRATE_N symbols left that night, tier 2 only when tiers 0 and 1 together do. The bound is the
    record's expiry (ARBITRATED_KEEP_S, 30 days): an expired symbol is never decided again, so it returns to tier 0
    behind every one never tried.
    ⛔ (review M1 of #6415) a re-flagged symbol is NEVER ranked with the never-read: the chronic ones (AMOD: `missing`
    flags the vendor lacks, re-flagged on each new session: 12-21, 12-22, 12-23) would otherwise tie with them every
    night and win on |dv|, the defect this order exists to end."""
    def since(s: str) -> Tuple[int, float]:
        at = last.get(s)
        if at is None:
            return 0, (tried or {}).get(s, 0.0)             # never tried first, then the oldest try
        newest = max(int(f["t"]) for f in by[s])
        # (review R3-L1 of #6415) the age is the LATEST attempt: a symbol decided once and undecided since keeps its
        # old decided instant in `last`, and would lead its tier every night until that record expired
        age = max(at, (tried or {}).get(s, 0.0))
        return (1 if newest > at else 2), age               # a bar newer than that read: new information, after tier 0
    return sorted(by, key=lambda s: (all(_refused_flag(f, refused) for f in by[s]), since(s), hot.get(s, len(hot)),
                                     -max(abs(f["dv"]) for f in by[s]), s))


#: (review H1 of #6415) the counts that say a symbol's flags were NOT all decided on this read: a flag past the object's
#: cap, a failed read (a chunk that raised or was not read to its end), a vendor session too short to judge
#: (`vendor_partial` = `vendor_short` + `vendor_15m_short`). A symbol any of them
#: moved for is not recorded: it stays in front for the next night, as the switch-off order would keep it.
UNDECIDED_COUNTS = ("capped", "failed", "vendor_partial")


def _undecided(st: dict) -> int:
    return sum(int(st.get(k) or 0) for k in UNDECIDED_COUNTS)


def _chunks(ymds: List[int]) -> List[List[int]]:
    """(THE BACKLOG) a symbol's flagged sessions (ascending) in runs of at most ARB_CHUNK_DAYS calendar days."""
    from datetime import date
    out: List[List[int]] = []
    for ymd in sorted(set(ymds)):
        d = date(ymd // 10000, ymd // 100 % 100, ymd % 100)
        if out:
            f = out[-1][0]
            if (d - date(f // 10000, f // 100 % 100, f % 100)).days < ARB_CHUNK_DAYS:
                out[-1].append(ymd)
                continue
        out.append([ymd])
    return out


def _vendor_days(sym: str, ymds: List[int]) -> Dict[int, Tuple[List[dict], List[dict], float]]:
    """(THE BACKLOG) `_vendor_day`'s answer for every session of `ymds` (one chunk, ascending) from ONE 5m read and ONE
    native 15m read over the chunk's span, on the arbiter's budget (`_arb_take`, once a read). Each session gets the
    rows inside its own extended window, as `_vendor_day` keeps. Raises on a failed read or an answer not read to its
    end."""
    from api.services import bars_fetch
    days = [datetime(y // 10000, y // 100 % 100, y % 100, 12, tzinfo=_ET) for y in ymds]
    wins = [bars_fetch._session_window(d, "eth") for d in days]
    lo, hi = wins[0][0], wins[-1][1]

    def read(tf: str) -> List[dict]:
        facts: dict = {}
        got = bars_fetch._fetch_intraday_range(sym, tf, str(lo * 1000), str(hi * 1000 - 1), raise_errors=True,
                                               facts=facts)
        if not facts.get("complete"):
            raise RuntimeError("vendor answer not read to its end")
        return got
    _arb_take()
    at = time.time()
    five = read("5")
    if bars_fetch.derive_mode() == "on":
        fifteen: List[dict] = []         # (BARS_DERIVE_FROM_BASE=1) no store holds a native 15m: never read
    else:
        _arb_take()
        fifteen = read("15")
    return {y: ([b for b in five if a <= int(b["t"]) < z], [b for b in fifteen if a <= int(b["t"]) < z], at)
            for y, (a, z) in zip(ymds, wins)}


def _session_count(c, sym: str, ymd: int) -> int:
    """bars-api's stored 5m rows of ET day `ymd`'s whole session."""
    from api.services import bars_fetch
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, 12, tzinfo=_ET)
    lo, hi = bars_fetch._session_window(d, "eth")
    return len(_stored(c, sym, "5", lo, hi - 1))


def arbitrate(flags: List[dict], *, conn=None, refused: Optional[set] = None, write: bool = False, cap: int = 0,
              stop: Optional[Callable[[], Optional[str]]] = None,
              vendor_day: Optional[Callable[[str, int], tuple]] = None, resume: Optional[dict] = None,
              checkpoint: Optional[Callable[[dict, set, dict, List[str]], None]] = None,
              vendor_days: Optional[Callable[[str, List[int]], dict]] = None) -> Tuple[dict, set, dict]:
    """(review HIGH of 7f90b6a6cc) The vendor decides. For the largest flagged symbols (`arbitrate_n`; refused-only
    symbols last), each flagged bar's session is read from the vendor once (5m and native 15m: `calls` counts these
    symbol-days, two vendor calls each; never while the settle runs: `stopped` "settle"), then per flagged bar:
      * the vendor's open / close beyond BASIS_TOL of bars-api's row -> `vendor_basis`, NOTHING done (review H2: a
        split between the session and this read would re-base rows mid-chart);
      * the vendor agrees with the worker's (packed) bar -> nothing goes (`vendor_worker`);
      * else the vendor's rows of its span go (the worker's own form: native 15m and what derives from it), carrying
        the read's instant (`vendor_published`: `vendor_bars_api` / `vendor_neither`); a key bars-api's spike repair
        changed keeps bars-api's high / low (review H1).
    Where bars-api's own bar is not the vendor's (in bars-api's own form: 15m from the 5m), its store is corrected
    (`write`) or counted (`bars_api_wrong`). A vendor day holding fewer 5m rows than bars-api stores for it is
    rejected whole (`vendor_partial`: `vendor_short`), and so is one whose native 15m does not cover every 15m bucket
    of its own 5m (`vendor_15m_short`). The vendor's rows count toward `cap` keys (`capped`).
    (2026-12-12, RESUME) `resume` ({rows, decided, counts, symbols}: an earlier attempt's, `_load_progress`): its
    symbols are never read again, its rows and decided flags are this run's start, and its counts (`calls` against
    the budget, `symbols` against `arbitrate_n`, `keys` against `cap`) go on from where it stopped (`resumed`: the
    symbols it held). `checkpoint(rows, done, counts, symbols)` is called after EVERY symbol arbitrated whole (a symbol
    cut mid-way is not one), so a run killed mid-way loses at most that symbol's reads.
    (2026-12-24, THE BACKLOG) PACK_RECONCILE_ARB_PLAN=1 (`arb_plan`): the symbols in `_arb_order`, each one's sessions
    read a chunk at a time (`vendor_days`, default `_vendor_days`; `calls` counts chunks), and each symbol read whole
    with nothing capped recorded in `_ARBITRATED_FILE`.
    ({sym: {tf: {t: row}}} to publish, the flags decided, counts)."""
    # (2026-12-12) NOT one connection for the whole run: a snapshot merge replaces bars.db (`bump_db_epoch`), and the
    # next `bars_sqlite._conn()` on THIS thread (a `put_bars` of `_correct_bars_api`'s) closes the old one under any
    # holder. Production's 10:13Z run died so ("correcting bars-api's KAPA failed: ProgrammingError", then the whole
    # run). `conn` None: every read asks `_conn()` for the thread's current one (`_stored`); tests pass their own.
    c = conn
    vendor_day = vendor_day or _vendor_day
    n_syms, max_calls = arbitrate_n()
    refused = refused or set()
    amode = absent_mode()
    st = {"symbols": 0, "calls": 0, "failed": 0, "vendor_lacks": 0, "vendor_partial": 0, "vendor_short": 0,
          "vendor_15m_short": 0, "vendor_basis": 0,
          "vendor_worker": 0, "vendor_published": 0, "vendor_bars_api": 0, "vendor_neither": 0, "bars_api_wrong": 0,
          "bars_api_corrected": 0, "cut": None, "keys": 0, "capped": 0, "resumed": 0, "vendor_missing": 0,
          # (BARS BARS-API LACKS) module doc
          "absent_vendor_has": 0, "absent_vendor_lacks": 0, "absent_drop_keys": 0, "absent_inserted": 0,
          "absent_to_worker": 0, "absent_vendor_empty": 0, "absent_vendor_tail": 0, "absent_vendor_mixed": 0,
          "absent_basis": 0, "absent_failed": 0}
    cases: List[dict] = []
    st["absent_cases"] = cases                          # (not an int: never in the resume file's counts)
    rows: Dict[str, Dict[str, Dict[int, list]]] = {}
    done: set = set()
    finished: List[str] = []
    if resume:
        rows, done, finished = resume["rows"], set(resume["decided"]), list(resume["symbols"])
        st.update({k: v for k, v in (resume.get("counts") or {}).items() if k in st and isinstance(v, int)})
        st["resumed"] = len(finished)
    skip = set(finished)
    by: Dict[str, List[dict]] = {}
    for f in flags:
        by.setdefault(f["sym"], []).append(f)
    plan = arb_plan()
    last: Optional[Dict[str, float]] = None
    tried: Dict[str, float] = {}
    if plan:                                            # (THE BACKLOG) round robin, one read a chunk
        last = _arbitrated(time.time())
        tried = _arbitrated(time.time(), "tried")
        order = _arb_order(by, refused, last, _hot_rank(), tried)
        st["arb_plan"] = 1
        st["never_read"] = sum(1 for s in by if s not in last)
        st["tried"] = sum(1 for s in by if s in tried)              # flagged symbols last read undecided
        st["tier0_tried"] = sum(1 for s in by if s in tried and s not in last)
    else:
        order = sorted(by, key=lambda s: (all(_refused_flag(f, refused) for f in by[s]),
                                          -max(abs(f["dv"]) for f in by[s]), s))
    try:
        _arbitrate_symbols(order, skip, by, st, n_syms, max_calls, stop, c, vendor_day,
                           (vendor_days or _vendor_days) if plan else None, rows, done, finished, checkpoint, cap,
                           write, amode, cases, last, tried)
    finally:
        if last is not None:
            _write_json(_ARBITRATED_FILE, {"syms": last, "tried": tried})
    return rows, done, st


def _arbitrate_symbols(order, skip, by, st, n_syms, max_calls, stop, c, vendor_day, vendor_days, rows, done, finished,
                       checkpoint, cap, write, amode, cases, last, tried=None) -> None:
    """`arbitrate`'s walk over its symbols, in `order` (`vendor_days` and `last` given: THE BACKLOG's chunked reads
    and its record)."""
    from api.services import spike_share
    for sym in order:
        if sym in skip:                                 # an earlier attempt arbitrated it: never read again
            continue
        if st["symbols"] >= n_syms:
            break
        st["symbols"] += 1
        undecided0 = _undecided(st)
        days: Dict[int, List[dict]] = {}
        for f in by[sym]:
            days.setdefault(int(datetime.fromtimestamp(int(f["t"]), _ET).strftime("%Y%m%d")), []).append(f)
        got: Dict[int, Optional[tuple]] = {}            # (THE BACKLOG) this symbol's sessions read so far
        chunks = _chunks(list(days)) if vendor_days is not None else []
        for ymd, fs in sorted(days.items()):
            why = (stop() if stop else None) or ("settle" if settle_running() else None)
            need = vendor_days is None or ymd not in got
            if why or (need and st["calls"] >= max_calls):
                st["cut"] = why or "calls"
                return
            if vendor_days is None:
                st["calls"] += 1
                try:
                    five, fifteen, at = vendor_day(sym, ymd)
                except Exception:  # noqa: BLE001 - not arbitrated: the bar goes only with a recorded read instant
                    st["failed"] += 1
                    continue
            else:
                if need:
                    st["calls"] += 1
                    chunk = next(ch for ch in chunks if ymd in ch)
                    try:
                        ans = vendor_days(sym, chunk)
                    except Exception:  # noqa: BLE001 - the chunk is not arbitrated, as a failed session's read
                        ans = {}
                    for d in chunk:
                        got[d] = ans.get(d)
                if got.get(ymd) is None:
                    st["failed"] += 1
                    continue
                five, fifteen, at = got[ymd]
            short5 = len({int(b["t"]) for b in five}) < _session_count(c, sym, ymd)
            vm = _vendor_series(five, fifteen)
            short15 = not set(vm["15d"]) <= set(vm["15"])
            if short5 or short15:
                # the day is not arbitrated on this answer. `vendor_short`: bars-api holds MORE 5m than the vendor (a
                # truncated answer, or #4709's shape: a stream bar the vendor never had); `vendor_15m_short`: the
                # native 15m leaves a bucket of the vendor's own 5m uncovered
                st["vendor_partial"] += 1
                st["vendor_short" if short5 else "vendor_15m_short"] += 1
                continue
            fix: Dict[str, set] = {}
            ins: List[dict] = []

            def send(f, ks, fam, lacked) -> bool:
                """The vendor's rows of `ks` (family `fam`) into this run's object, within the cap."""
                mine = rows.setdefault(sym, {})
                new = sum(len(v - set(mine.get(tf) or ())) for tf, v in ks.items())
                if st["keys"] + new > cap:
                    st["capped"] += 1                   # past the object's cap: not sent
                    return False
                st["keys"] += new
                for tf, v in ks.items():
                    held = _stored(c, sym, tf, min(v), max(v))
                    for k in v:
                        b = _keep_repaired_hl(sym, tf, vm[fam[tf]][k], held.get(k))
                        was = mine.get(tf, {}).get(k)
                        mine.setdefault(tf, {})[k] = _vrow(b, at, lacked or (was is not None and len(was) > 7))
                return True
            for f in fs:
                eth60 = is_eth(f["pack"]) and f["tf"] == "60"
                if f.get("kind") == "absent":
                    # (BARS BARS-API LACKS) the vendor decides, as for a missing bar; an answer that does not speak
                    # about this bar (an empty day, a day ending before it, the two families split) decides nothing
                    t = int(f["t"])
                    vb = vm[NATIVE_FAMILY["eth60" if eth60 else f["tf"]]].get(t)
                    own = vm[HL_FAMILY["eth60" if eth60 else f["tf"]]].get(t)
                    if not five:
                        st["absent_vendor_empty"] += 1  # kept: a whole session the vendor did not answer
                        continue
                    if vb is None and own is None and max(int(b["t"]) for b in five) < _absent_span(f)[1]:
                        st["absent_vendor_tail"] += 1   # kept: the answer ends before this bar (cut short?)
                        continue
                    if (vb is None) != (own is None):
                        st["absent_vendor_mixed"] += 1  # kept: its native 15m and its own 5m disagree
                        continue
                    done.add(_fid(f))
                    if vb is None:
                        drops = _absent_drop_keys(f, vm)
                        st["absent_vendor_lacks"] += 1
                        st["absent_drop_keys"] += sum(len(v) for v in drops.values())
                        cases.append(dict(f, vendor=None, drop=drops))
                        if amode != "1":
                            continue
                        mine = rows.setdefault(sym, {})
                        new = sum(len(set(v) - set(mine.get(DROP + tf) or ())) for tf, v in drops.items())
                        if st["keys"] + new > cap:
                            st["capped"] += 1
                            continue
                        st["keys"] += new
                        for tf, v in drops.items():
                            for k in v:
                                mine.setdefault(DROP + tf, {})[k] = [k, at]
                        continue
                    if not (spike_share._near(vb["o"], f["packed"][0]) and spike_share._near(vb["c"], f["packed"][3])):
                        st["absent_basis"] += 1         # the vendor's bar is on another basis than the pack's: nothing
                        continue
                    st["absent_vendor_has"] += 1
                    cases.append(dict(f, vendor=_row([own["o"], own["h"], own["l"], own["c"], own.get("v")])))
                    if amode != "1":
                        continue
                    ins.append(f)                       # bars-api gains it (below, `write` only)
                    if _bar_differs(vb, _as_bar(f["packed"]), False) and send(f, _vendor_span(f, vm), NATIVE_FAMILY,
                                                                                False):
                        st["absent_to_worker"] += 1     # and the worker's own bar is not the vendor's: it goes too
                    continue
                hl, lacked = bool(f.get("hl")), f.get("kind") == "missing"
                # (HIGH AND LOW) a high / low flag is judged by the vendor's 15m made of its own 5m, never its native 15m
                fam = HL_FAMILY if hl else NATIVE_FAMILY
                vb = vm[fam["eth60" if eth60 else f["tf"]]].get(int(f["t"]))
                own = vm[("eth60d" if eth60 else f["tf"] + "d") if f["tf"] != "5" else "5"].get(int(f["t"]))
                done.add(_fid(f))
                if vb is None or own is None:
                    st["vendor_lacks"] += 1             # the vendor holds no such bar: nothing goes
                    continue
                s_o, s_c = f["stored"][0], f["stored"][3]
                if not (spike_share._near(vb["o"], s_o) and spike_share._near(vb["c"], s_c)):
                    st["vendor_basis"] += 1             # (H2) another basis than bars-api's row: nothing at all
                    continue
                ks = _vendor_span(f, vm, fam)
                if not _bar_differs(own, _as_bar(f["stored"]), hl):
                    bars_api_ok = True
                else:
                    bars_api_ok = False
                    st["bars_api_wrong"] += 1
                    for tf, v in ks.items():
                        fix.setdefault(tf, set()).update(v)
                if not lacked and not _bar_differs(vb, _as_bar(f["packed"]), hl):
                    st["vendor_worker"] += 1            # the worker holds the vendor's bar: nothing to send
                    continue
                if not send(f, ks, fam, lacked):
                    continue
                st["vendor_published"] += 1
                st["vendor_bars_api" if bars_api_ok else "vendor_neither"] += 1
                if lacked:
                    st["vendor_missing"] += 1           # (BARS THE PACK LACKS) the vendor holds it: it goes, marked
            if fix and write:
                try:
                    st["bars_api_corrected"] += _correct_bars_api(c, sym, fix, vm, at)
                except Exception as e:  # noqa: BLE001 - bars-api's store stays as it is; the flag stands
                    log.warning("[pack-reconcile] correcting bars-api's %s failed: %s", sym, type(e).__name__)
            if ins and write:
                try:
                    st["absent_inserted"] += _insert_bars_api(c, sym, ins, vm, at)
                except Exception as e:  # noqa: BLE001 - bars-api's store stays as it is (an undo log full included)
                    st["absent_failed"] += 1
                    log.warning("[pack-reconcile] inserting into bars-api's %s failed: %s", sym, type(e).__name__)
        finished.append(sym)
        if last is not None:
            if _undecided(st) == undecided0:
                last[sym] = time.time()                 # (THE BACKLOG) decided whole: behind the ones not read since
                if tried is not None:
                    tried.pop(sym, None)
            elif tried is not None:
                tried[sym] = time.time()                # (R2-M1) undecided: behind the never-tried in tier 0
            st["arb_recorded"] = st.get("arb_recorded", 0) + 1
            if st["arb_recorded"] % ARB_RECORD_EVERY == 0:  # a run a deploy kills keeps most of its record
                _write_json(_ARBITRATED_FILE, {"syms": last, "tried": tried or {}})
        if checkpoint:
            checkpoint(rows, done, st, finished)


def _refused_flag(f: dict, refused: set) -> bool:
    """(review L3) The worker refused this bar's own key last time (basis, not held, sealed; an extended hour: all four
    of its 15m)."""
    if not refused:
        return False
    if is_eth(f["pack"]) and f["tf"] == "60":
        return all((f["sym"], "15", int(f["t"]) + 900 * i) in refused for i in range(4))
    return (f["sym"], f["tf"], int(f["t"])) in refused


def build_object(flags: List[dict], *, conn=None, write_at: float, cap: int, watch=(), refused: Optional[set] = None,
                 stop: Optional[Callable[[], Optional[str]]] = None, run_mode: str = "dry",
                 vendor: Optional[Tuple[dict, set]] = None, first: Optional[set] = None) -> Tuple[dict, dict]:
    """(the object, its counts). The vendor's rows of the arbitrated bars first (`vendor`: `arbitrate`'s rows and the
    flags it decided); then, for a flagged bar not arbitrated, bars-api's stored rows at its keys that carry a RECORDED
    read instant (`_row_at`; a row with none is not sent: `unrecorded`). Order: bars the worker did not refuse last
    time first (review L3), then the largest |dv|. A bar whose keys would take the object past `cap` is left out
    (`capped`) and a smaller one that still fits goes in; once `cap` is reached, or `stop()` names a reason (the
    deadline), nothing more is looked at (review M2). Every row's 7th field is its read instant. READ ONLY.
    (VENDOR-PROVEN WRITES) `first`: the flags `proven_flags` named, taken before every other unarbitrated one; a key the
    vendor check wrote (`_proven`) carries that read's instant, the newer of it and a settle record's."""
    from api.services import bars_sqlite, settle_share
    first = first or set()
    c = conn or bars_sqlite._conn()
    refused = refused or set()
    vrows, decided = vendor if vendor is not None else ({}, set())
    n = sum(len(ks) for by in vrows.values() for ks in by.values())
    capped, cut, unrecorded = 0, None, 0
    late = sum(1 for f in flags if _refused_flag(f, refused))
    want: Dict[str, Dict[str, set]] = {}
    # (BARS THE PACK LACKS) a missing bar goes only on the vendor's word (`arbitrate`), never on bars-api's own record
    lacked = sum(1 for f in flags if f.get("kind") == "missing" and _fid(f) not in decided)
    # (BARS BARS-API LACKS) nor an absent one: bars-api holds no row of it to send
    absent_un = sum(1 for f in flags if f.get("kind") == "absent" and _fid(f) not in decided)
    order = sorted((f for f in flags if _fid(f) not in decided and f.get("kind") not in ("missing", "absent")),
                   key=lambda x: (_fid(x) not in first, _refused_flag(x, refused), -abs(x["dv"]), x["sym"], x["tf"],
                                  x["t"]))
    for i, f in enumerate(order):
        if n >= cap:
            capped += len(order) - i
            break
        why = stop() if stop else None
        if why:
            cut = why
            capped += len(order) - i
            break
        ks = span_keys(c, f)
        held = want.setdefault(f["sym"], {})
        new = sum(len(v - held.get(tf, set())) for tf, v in ks.items())
        if n + new > cap:
            capped += 1
            continue
        for tf, v in ks.items():
            held.setdefault(tf, set()).update(v)
        n += new
    tickers: Dict[str, dict] = {}
    for sym in sorted(set(want) | set(vrows)):
        rows: Dict[str, Dict[int, list]] = {}
        by = want.get(sym) or {}
        if by:
            rec, prov = _recorded(c, sym), _proven(c, sym)
            for tf, ks in sorted(by.items()):
                for r in settle_share._rows_at(c, sym, tf, ks):
                    ats = [a for a in (_row_at(rec, tf, int(r[0])), prov.get((str(tf), int(r[0])))) if a is not None]
                    at = max(ats) if ats else None
                    if None in r[1:5] or at is None:
                        unrecorded += 1 if at is None else 0
                        continue
                    rows.setdefault(tf, {})[int(r[0])] = [int(r[0]), *(float(x) for x in r[1:5]), int(r[5] or 0), at]
        drop: Dict[str, Dict[int, list]] = {}
        for tf, ks in (vrows.get(sym) or {}).items():
            if tf.startswith(DROP):                     # (BARS BARS-API LACKS) the worker's rows the vendor lacks
                drop.setdefault(tf[len(DROP):], {}).update(ks)
                continue
            rows.setdefault(tf, {}).update(ks)          # the vendor's word wins
        out = {tf: [rs[k] for k in sorted(rs)] for tf, rs in sorted(rows.items()) if rs}
        ent: dict = {"rows": out} if out else {}
        if drop:
            ent["drop"] = {tf: [ks[k] for k in sorted(ks)] for tf, ks in sorted(drop.items()) if ks}
        if ent:
            tickers[sym] = ent
    body = {"v": VERSION, "kind": KIND, "mode": run_mode, "write_at": float(write_at), "tickers": tickers,
            "watch": sorted([list(w) for w in watch])}
    digest = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()
    return dict(body, digest=digest), {"keys": n, "capped": capped, "refused_last": late, "cut": cut,
                                       "unrecorded": unrecorded, "missing_unarbitrated": lacked,
                                       "absent_unarbitrated": absent_un}


def _manifests(get) -> Tuple[Optional[dict], Optional[dict]]:
    out = []
    for key in (MAIN_MANIFEST, ETH_MANIFEST):
        try:
            raw = get(key)
            m = json.loads(raw) if raw else None
            out.append(m if isinstance(m, dict) and isinstance(m.get("tfs"), dict) else None)
        except Exception:  # noqa: BLE001
            out.append(None)
    return out[0], out[1]


def pack_entries(main: Optional[dict], eth: Optional[dict]) -> List[Tuple[str, str, dict]]:
    """[(label, tf, manifest entry)] of every pack to compare (COMPARE_TFS) or count (`count_tfs`): the main and `ext`
    packs, the extended-hours packs (`eth`) and (2026-12-13) THEIR ext packs (`eth-ext`, the extended-hours manifest's
    `ext`: the device's y slots, ffseed_eth THE EXT PACKS). Those were never compared, so a late print bars-api took on an
    ext-universe ticker stayed in the y pack it was built into and the chart repainted when `/api/bars` answered."""
    tfs = COMPARE_TFS + count_tfs()
    out = []
    if main:
        for label, entries in (("main", main.get("tfs") or {}), ("ext", main.get("ext") or {})):
            out += [(label, tf, entries[tf]) for tf in tfs if isinstance(entries.get(tf), dict)]
    if eth:
        for label, entries in (("eth", eth.get("tfs") or {}), (ETH_EXT, eth.get("ext") or {})):
            out += [(label, tf, entries[tf]) for tf in tfs if tf != "D" and isinstance(entries.get(tf), dict)]
    return out


def _pack_bytes(get, entry: dict) -> Optional[bytes]:
    data = get(entry.get("key") or "")
    if not data or hashlib.sha256(data).hexdigest() != entry.get("sha256"):
        return None
    return data


def load_refused(get) -> set:
    """{(SYM, tf, t)} the worker refused at its last apply (`REFUSED_KEY`), or empty. Never raises."""
    try:
        raw = get(REFUSED_KEY)
        got = json.loads(gzip.decompress(raw)) if raw else {}
        return {(str(k[0]), str(k[1]), int(k[2])) for k in got.get("keys") or () if len(k) >= 3}
    except Exception:  # noqa: BLE001
        return set()


def _drop(*names: str) -> None:
    for name in names:
        try:
            os.remove(_data(name))
        except OSError:
            pass


def _save_progress(marker: str, rows: dict, done: set, counts: dict, symbols: List[str]) -> None:
    """(RESUME) The arbitration so far, for a rerun of the same marker: rows as lists (their own key first)."""
    _write_json(_PROGRESS_FILE, {
        "marker": marker, "symbols": list(symbols), "decided": sorted([list(f) for f in done]),
        "counts": {k: v for k, v in counts.items() if isinstance(v, int)},
        "rows": {s: {tf: [ks[k] for k in sorted(ks)] for tf, ks in by.items()} for s, by in rows.items()}})


def max_flags() -> int:
    """(FLAG CAP) the flags one run holds at most (PACK_RECONCILE_MAX_FLAGS, MAX_FLAGS_DEFAULT)."""
    try:
        return max(0, int(os.environ.get("PACK_RECONCILE_MAX_FLAGS", MAX_FLAGS_DEFAULT)))
    except ValueError:
        return MAX_FLAGS_DEFAULT


def fair_share(left: int, packs: int) -> int:
    """(FLAG CAP, A FAIR SHARE) the flags the next pack may hold: what is `left` of the cap over the `packs` still to
    compare (this one included), rounded up. Never more than `left`, so the run never holds more than the cap."""
    left = max(0, int(left))
    return left if packs <= 1 else -(-left // int(packs))


def _rotated(entries: List[Tuple[str, str, dict]], start: Optional[str]) -> List[Tuple[str, str, dict]]:
    """(FLAG CAP) the packs in their order, from `start` ("label:tf", where the last run's cap stopped) round."""
    keys = [f"{label}:{tf}" for label, tf, _e in entries]
    i = keys.index(start) if start in keys else 0
    return entries[i:] + entries[:i]


def _log_breakdown(marker: Optional[str], flags: List[dict]) -> None:
    """(FLAG CAP) what the flags ARE, before any vendor read: by kind, by pack, the largest tickers, the sessions."""
    from collections import Counter
    kinds = Counter(("hl" if f.get("hl") else f.get("kind") or f["sign"]) for f in flags)
    packs = Counter(f"{f['pack']}:{f['tf']}" for f in flags)
    syms = Counter(f["sym"] for f in flags)
    days = Counter(datetime.fromtimestamp(int(f["t"]), _ET).strftime("%Y-%m-%d") for f in flags)
    log.warning("[pack-reconcile] flags of %s: %d | by kind %s | by pack %s | %d tickers, the largest %s | %d sessions "
                "%s..%s, the largest %s", marker, len(flags), dict(kinds.most_common()), dict(packs.most_common()),
                len(syms), syms.most_common(10), len(days), min(days) if days else None, max(days) if days else None,
                days.most_common(5))


def resume_max_bytes() -> float:
    """(NO CRASH LOOP) the largest resume file `_load_progress` parses (PACK_RECONCILE_RESUME_MAX_MB)."""
    try:
        mb = float(os.environ.get("PACK_RECONCILE_RESUME_MAX_MB", RESUME_MAX_MB_DEFAULT))
    except ValueError:
        mb = RESUME_MAX_MB_DEFAULT
    return max(0.0, mb) * 1024 * 1024


def _load_progress(marker: Optional[str]) -> Tuple[Optional[dict], Optional[dict]]:
    """(RESUME) (the comparison, the arbitration) an earlier attempt of THIS marker left (`run`'s, `arbitrate`'s
    `resume`), each None when there is none. Files of another marker are removed. A file that does not decode is not
    resumed from."""
    if not marker:
        return None, None
    cap = resume_max_bytes()
    for name in (_COMPARED_FILE, _PROGRESS_FILE):          # (NO CRASH LOOP) never parse one this large
        try:
            size = os.path.getsize(_data(name))
        except OSError:
            continue
        if size > cap:
            log.warning("[pack-reconcile] %s is %.1f MB, past the resume cap %.1f MB: dropped unread", name,
                        size / 1e6, cap / 1e6)
            _drop(name)
    comp, prog = _read_json(_COMPARED_FILE), _read_json(_PROGRESS_FILE)
    if comp.get("marker") != marker:
        comp = None
        _drop(_COMPARED_FILE)
    if prog.get("marker") != marker:
        prog = None
        _drop(_PROGRESS_FILE)
    compared = arb = None
    try:
        if comp is not None:
            acc = comp["acc"]
            if isinstance(acc.get("flags"), list) and isinstance(acc.get("probes"), list) \
                    and isinstance(acc.get("counted"), dict) and isinstance(comp.get("packs"), list):
                compared = {"acc": acc, "packs": comp["packs"]}
    except Exception:  # noqa: BLE001 - compared again
        compared = None
    try:
        if prog is not None:
            arb = {"symbols": [str(s) for s in prog["symbols"]],
                   "decided": {(str(f[0]), str(f[1]), str(f[2]), int(f[3])) for f in prog["decided"]},
                   "counts": dict(prog.get("counts") or {}),
                   "rows": {str(s): {str(tf): {int(r[0]): list(r) for r in rs} for tf, rs in by.items()}
                            for s, by in prog["rows"].items()}}
    except Exception:  # noqa: BLE001 - arbitrated again
        arb = None
    return compared, arb


def _rss_peak_kb() -> Optional[int]:
    try:
        import resource
        return int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    except Exception:  # noqa: BLE001 - no `resource` (Windows)
        return None


@_rth.bulk_writes("pack-reconcile")      # (2026-12-17) every store write of the run gives way to a live push first
def run(*, get: Optional[Callable[[str], Optional[bytes]]] = None, put: Optional[Callable[[str, bytes, str], bool]] = None,
        now: Optional[float] = None, window: Optional[Callable[[], bool]] = None,
        marker: Optional[str] = None) -> Optional[dict]:
    """bars-api's comparison and publish (dry or 1). `window()`: is the quiet window still open (`step` passes it; the
    run stops when it closes, `stopped` = "window"). Stats, or None (off, no manifest). Never raises.
    (2026-12-12, RESUME) bars-api redeploys on every api/ merge and the thread dies with it, before its publish. With
    a `marker` (`step`'s), a comparison that finished is kept (`_COMPARED_FILE`) and the arbitration after each symbol
    (`_PROGRESS_FILE`); a rerun of the same marker compares nothing, reads no symbol an earlier attempt arbitrated, and
    publishes what every attempt decided (`resumed`). `step` removes both once its done file is written."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import data_sync
        get = get or data_sync.get_bytes
        put = put or data_sync.put_bytes
        main, eth = _manifests(get)
        if main is None:
            log.warning("[pack-reconcile] no published manifest: nothing compared")
            return None
        t0, cpu0 = time.monotonic(), time.thread_time()
        try:
            deadline = t0 + float(os.environ.get("PACK_RECONCILE_DEADLINE_S", DEADLINE_S_DEFAULT))
        except ValueError:
            deadline = t0 + DEADLINE_S_DEFAULT
        checks = {"window": 0}

        def stop() -> Optional[str]:
            if time.monotonic() > deadline:
                return "deadline"
            if window is not None:
                checks["window"] += 1
                if not window():
                    return "window"
            return None
        watch = probes()
        refused = load_refused(get)
        # (SUB-FLOOR ADOPT) written only on 1 / 1, at this run's instant, inside the comparison (a resumed comparison
        # adopts nothing more: its first attempt wrote what it found)
        adopter = (_Adopter(adopt_max(), float(now if now is not None else time.time()), marker)
                   if m == "1" and adopt_mode() == "1" else None)
        compared, progress = _load_progress(marker)
        if compared is not None:                        # an earlier attempt of this marker finished the comparison
            acc, packs = compared["acc"], compared["packs"]
        else:
            acc = {"flags": [], "probes": [], "counted": {}}
            packs = []
            cap = max_flags()
            order = _rotated(pack_entries(main, eth), _read_json(_ROTATE_FILE).get("start"))
            sharing = sum(1 for _l, tf, _e in order if tf not in count_tfs())    # the packs the cap is shared by
            for label, tf, entry in order:
                shares = tf not in count_tfs()                                    # 1m: counted only, no share
                why = stop() or ("flags" if len(acc["flags"]) >= cap else None)
                if why:
                    packs.append({"pack": label, "tf": tf, "cut": why, "compared": False})
                    sharing -= shares
                    continue
                data = _pack_bytes(get, entry)
                if data is None:
                    packs.append({"pack": label, "tf": tf, "error": "unreadable"})
                    sharing -= shares                   # its share rolls forward
                    continue
                flags0 = len(acc["flags"])
                room = fair_share(cap - len(acc["flags"]), sharing) if shares else None
                st = compare_pack(data, label, tf, acc, watch=watch, stop=stop, room=room, adopt=adopter)
                del data
                if shares:
                    sharing -= 1
                    st["share"] = room
                    if st.get("cut") == "flags":        # (A FAIR SHARE) this pack filled its share: it stops there
                        log.error("[pack-reconcile] FLAG CAP %s: %s:%s held its share, %d flags (cap %d, %d flags held "
                                  "in all), stopped there; %d packs still to compare", marker, label, tf,
                                  len(acc["flags"]) - flags0, cap, len(acc["flags"]), sharing)
                if tf in count_tfs():                       # counted only: never published
                    acc["counted"][f"{label}:{tf}"] = acc["counted"].get(f"{label}:{tf}", 0) + st["flagged"]
                    del acc["flags"][flags0:]
                packs.append(st)
            first = next((p for p in packs if p.get("cut") == "flags"), None)
            if first is not None:                       # (FLAG CAP) the next run starts where this one stopped
                _write_json(_ROTATE_FILE, {"start": f"{first['pack']}:{first['tf']}", "marker": marker})
                log.error("[pack-reconcile] FLAG CAP %s: %d flags held (cap %d), first stopped at %s:%s; %d packs cut "
                          "at their share, %d not compared", marker, len(acc["flags"]), cap, first["pack"],
                          first["tf"], sum(1 for p in packs if p.get("cut") == "flags" and p.get("compared") is not False),
                          sum(1 for p in packs if p.get("cut") == "flags" and p.get("compared") is False))
            else:
                _drop(_ROTATE_FILE)
            _log_breakdown(marker, acc["flags"])
            if marker and not any(p.get("cut") for p in packs):     # only a WHOLE comparison is resumed from
                if len(acc["flags"]) <= RESUME_MAX_FLAGS:
                    _write_json(_COMPARED_FILE, {"marker": marker, "acc": acc, "packs": packs})
                else:                                   # (NO CRASH LOOP) too large to parse again: not kept
                    _drop(_COMPARED_FILE)
                    log.warning("[pack-reconcile] comparison of %s not saved for a resume: %d flags (cap %d)", marker,
                                len(acc["flags"]), RESUME_MAX_FLAGS)
        adopted = _adopt_summary(packs, adopter, marker)
        # (2026-12-17, OWN LOOP) said BEFORE the arbitration, so a run a deploy kills there is still seen
        log.warning("[pack-reconcile] compared %s: %d flags, %d packs (%d cut), %s in %.0f s; arbitration resumes %d "
                    "symbols", marker, len(acc["flags"]), len(packs), sum(1 for p in packs if p.get("cut")),
                    "resumed" if compared is not None else "compared now", time.monotonic() - t0,
                    len((progress or {}).get("symbols") or ()))
        write_at = float(now if now is not None else time.time())
        save = (lambda rows, done, counts, syms: _save_progress(marker, rows, done, counts, syms)) if marker else None
        # (VENDOR-PROVEN WRITES) the flags bars-api's vendor check already answered: no vendor read, their keys first
        proven = proven_flags(acc["flags"])
        reserved = _reserve(acc["flags"], proven, max_rows()) if proven else 0
        vrows, decided, arb = arbitrate([f for f in acc["flags"] if _fid(f) not in proven], refused=refused,
                                        write=(m == "1"), stop=stop, cap=max_rows() - reserved, resume=progress,
                                        checkpoint=save)
        obj, cs = build_object(acc["flags"], write_at=write_at, cap=max_rows(), watch=_worker_watch(watch, acc["probes"]),
                               refused=refused, stop=stop, run_mode=m, vendor=(vrows, decided), first=proven)
        obj["build"], obj["eth_build"] = main.get("build"), (eth or {}).get("build")
        raw = json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("ascii")
        body = gzip.compress(raw, 6, mtime=0)
        key = KEY.format(build=main.get("build"))
        ok = bool(put(key, body, "application/gzip"))
        if ok:
            ok = bool(put(INDEX_KEY, json.dumps({"key": key, "digest": obj["digest"], "build": obj["build"],
                                                 "eth_build": obj["eth_build"], "write_at": write_at, "mode": m},
                                                sort_keys=True).encode("ascii"), "application/json"))
        rows = sum(len(rs) for e in obj["tickers"].values() for rs in (e.get("rows") or {}).values())
        drops = sum(len(ks) for e in obj["tickers"].values() for ks in (e.get("drop") or {}).values())
        cases = arb.pop("absent_cases", None) or []
        signs = {s: sum(1 for f in acc["flags"] if f["sign"] == s)
                 for s in ("up", "down", "price", "missing", "absent")}
        stopped = cs["cut"] or (arb["cut"] if arb["cut"] != "calls" else None) or next(
            (p["cut"] for p in packs if p.get("cut")), None)
        # `asof`: the main manifest's session, for the daily data invariant's row (chart_data_invariant)
        st = {"mode": m, "build": obj["build"], "eth_build": obj["eth_build"], "asof": main.get("asof"),
              "flagged": len(acc["flags"]),
              "flagged_up": signs["up"], "flagged_down": signs["down"], "flagged_price": signs["price"],
              "tickers": len(obj["tickers"]), "rows": rows, "keys": cs["keys"], "capped": cs["capped"] + arb["capped"],
              "refused_last": cs["refused_last"], "refused_known": len(refused), "counted": acc["counted"],
              "arbitration": arb, "unrecorded": cs["unrecorded"], "proven": len(proven), "proven_reserved": reserved,
              "resumed": {"compare": compared is not None, "symbols": arb["resumed"]},
              "unarbitrated": len(acc["flags"]) - len(decided & {_fid(f) for f in acc["flags"]}),
              "flagged_missing": signs["missing"], "flagged_hl": sum(1 for f in acc["flags"] if f.get("hl")),
              "missing_unarbitrated": cs["missing_unarbitrated"],
              "missing_breakers": [f"{p['pack']}:{p['tf']}" for p in packs if p.get("missing_breaker")],
              "absent_mode": absent_mode(), "flagged_absent": signs["absent"], "drops": drops,
              "absent_unarbitrated": cs["absent_unarbitrated"],
              "absent_outside": sum(int(p.get("absent_outside") or 0) for p in packs),
              "absent_breakers": [f"{p['pack']}:{p['tf']}" for p in packs if p.get("absent_breaker")],
              "dv_hist": {f"{p['pack']}:{p['tf']}": p.get("dv_hist") for p in packs if p.get("dv_hist")},
              "breakers": [f"{p['pack']}:{p['tf']}" for p in packs if p.get("breaker")], "adopt": adopted,
              "bytes_raw": len(raw), "bytes_gz": len(body), "ms": round((time.monotonic() - t0) * 1000.0, 1),
              "cpu_s": round(time.thread_time() - cpu0, 2), "rss_peak_kb": _rss_peak_kb(),
              "window_checks": checks["window"], "stopped": stopped, "cut": bool(stopped), "uploaded": ok,
              "packs": packs}
        flags = sorted(acc["flags"], key=lambda x: -abs(x["dv"]))
        _write_json(_PUBLISH_FILE, {"stats": st, "probes": acc["probes"], "flags": flags[:PUBLISH_FILE_FLAGS],
                                    "flags_total": len(flags)})
        log.warning("[pack-reconcile] published %s", json.dumps({k: v for k, v in st.items() if k != "packs"},
                                                                 sort_keys=True))
        for p in packs:
            log.warning("[pack-reconcile] pack %s", json.dumps(p, sort_keys=True))
        for f in flags[:LOG_BARS]:
            log.warning("[pack-reconcile] bars-api %s %s %s tf=%s t=%s pack %s -> stored %s (volume %+d)", f["sign"],
                        f["pack"], f["sym"], f["tf"], _et(f["t"]), f["packed"], f["stored"], f["dv"])
        _log_probes(watch, acc["probes"])
        if absent_mode() != "0":
            _log_absent(st, arb, cases)
        return st
    except Exception as e:  # noqa: BLE001 - the packs stay as they are; the next build pair tries again
        log.warning("[pack-reconcile] run failed: %s", type(e).__name__)
        return None


def _log_absent(st: dict, arb: dict, cases: List[dict]) -> None:
    """(BARS BARS-API LACKS) THE ABSENT LINE: what the vendor said of the bars the packs hold and bars-api lacks, and
    the largest cases (by the packed volume)."""
    log.warning("[pack-reconcile] absent %s: flagged %d (outside bars-api's span %d, breakers %s) | vendor has %d "
                "(bars-api rows inserted %d, worker bars sent %d) | vendor lacks %d (worker keys to drop %d, published "
                "%d) | kept: unarbitrated %d, empty day %d, day ends before %d, families split %d, basis %d, failed %d",
                st["absent_mode"], st["flagged_absent"], st["absent_outside"], st["absent_breakers"],
                arb["absent_vendor_has"], arb["absent_inserted"], arb["absent_to_worker"], arb["absent_vendor_lacks"],
                arb["absent_drop_keys"], st["drops"], st["absent_unarbitrated"], arb["absent_vendor_empty"],
                arb["absent_vendor_tail"], arb["absent_vendor_mixed"], arb["absent_basis"], arb["absent_failed"])
    for f in sorted(cases, key=lambda x: (x["dv"], x["sym"], x["tf"], x["t"]))[:ABSENT_CASES]:
        log.warning("[pack-reconcile] absent %s tf=%s t=%s (%s pack): packed %s -> %s", f["sym"], f["tf"], _et(f["t"]),
                    f["pack"], f["packed"],
                    f"vendor has {f['vendor']}" if f.get("vendor") is not None
                    else "vendor lacks: drop " + json.dumps(f.get("drop") or {}, sort_keys=True))


def _worker_watch(watch, facts: List[dict], *, conn=None) -> List[Tuple[str, str, int]]:
    """The keys whose verdict the worker logs: each probe's, and for a probe flagged here every key its rows go to
    (an extended 60m is no key of the worker's: its 15m / 30m / 60m are)."""
    out = set(watch)
    for p in facts:
        if p["verdict"] == "flag":
            for tf, ks in span_keys(conn, {"sym": p["sym"], "pack": p["pack"], "tf": p["tf"], "t": p["t"]}).items():
                if tf != "5":
                    out.update((p["sym"], tf, int(k)) for k in ks)
    return sorted(out)


def _log_probes(watch, facts: List[dict]) -> None:
    for sym, tf, t in watch:
        got = [p for p in facts if p["sym"] == sym and p["tf"] == tf and p["t"] == t]
        if not got:
            log.warning("[pack-reconcile] probe %s %sm %s: in no pack", sym, tf, _et(t))
        for p in got:
            dv = None if p["stored"] is None or p["packed"] is None else p["stored"][4] - p["packed"][4]
            log.warning("[pack-reconcile] probe %s %sm %s (%s pack): packed %s stored %s -> %s%s", sym, tf, _et(t),
                        p["pack"], p["packed"], p["stored"], p["verdict"], "" if dv is None else f" (volume {dv:+d})")


def _quiet(now: datetime) -> bool:
    from api.services.rth_calendar import is_trading_day
    if not is_trading_day(now.date()):
        return True
    mins = now.hour * 60 + now.minute
    return mins >= QUIET_FROM_MIN or mins < QUIET_UNTIL_MIN


def step(now: Optional[datetime] = None, *, get=None, put=None, background: bool = True,
         clock: Optional[Callable[[], datetime]] = None) -> Optional[str]:
    """bars-api's reconcile loop (`start_loop`), every minute: when on, the leader, quiet hours, the night's settle
    neither due nor running (`_settle_busy`), and the published pair of builds (or the mode) has not been compared yet,
    `run` (in its own thread off the serving CPU), which stops when the quiet window closes under it (`clock`, the wall
    clock by default). The marker it started, or None. Never raises."""
    try:
        m = mode()
        if m == "0" or _running.is_set():
            return None
        from api.services import bars_api_roles, data_sync
        if bars_api_roles.is_follower() or (get is None and not data_sync.credentials_ok()):
            return None
        now = now or datetime.now(_ET)
        if not _quiet(now) or _settle_busy(now):
            return None
        main, eth = _manifests(get or data_sync.get_bytes)
        if main is None:
            return None
        marker = _marker(m, main, eth)
        prev = _read_json(_DONE_FILE)
        if _done_for(prev, marker):
            return None
        if _crash_looped(marker):
            return None
        _running.set()
        clock = clock or (lambda: datetime.now(_ET))
        try:
            saved = os.path.getsize(_data(_COMPARED_FILE))
        except OSError:
            saved = None
        # (2026-12-17, OWN LOOP) every start says so: a run a deploy kills before its publish is no longer silent
        log.warning("[pack-reconcile] started %s (last done %s, failures %s, saved comparison %s)", marker,
                    prev.get("marker"), prev.get("failures") or 0,
                    "none" if saved is None else f"{saved / 1e6:.1f} MB")

        def go():
            try:
                st = run(get=get, put=put, window=lambda: _quiet(clock()), marker=marker)
                if st is None:
                    # (2026-12-12) the run FAILED (`run failed: ...`): tried again next minute, from its saved progress,
                    # at most RETRIES times. Before, a failure was marked done and the pair was never compared again.
                    was = _read_json(_DONE_FILE)
                    n = int(was.get("failures") or 0) + 1 if was.get("marker") == marker else 1
                    _write_json(_DONE_FILE, {"marker": marker, "at": time.time(), "ok": False, "failed": True,
                                             "failures": n, "stopped": None})
                    return
                _write_json(_DONE_FILE, {"marker": marker, "at": time.time(), "ok": bool(st.get("uploaded")),
                                         "stopped": st.get("stopped")})
                _drop(_COMPARED_FILE, _PROGRESS_FILE)       # (RESUME) this marker is done: nothing to resume
            finally:
                _drop(_STARTS_FILE)                         # (NO CRASH LOOP) this process lived through it
                _running.clear()
        if background:
            from api.services import bars_cpu_pin as _cpu_pin
            threading.Thread(target=_cpu_pin.bg(go), daemon=True, name="pack-reconcile").start()
        else:
            go()
        return marker
    except Exception as e:  # noqa: BLE001
        _running.clear()
        log.warning("[pack-reconcile] step failed: %s", type(e).__name__)
        return None


def _marker(m: str, main: dict, eth: Optional[dict]) -> str:
    """The run marker of a pair of builds. (SUB-FLOOR ADOPT) the switch is in it: turned on after a pair was compared,
    the pair is compared again."""
    return f"{m}{'+adopt' if m == '1' and adopt_mode() == '1' else ''}|{main.get('build')}|{(eth or {}).get('build')}"


def _done_for(prev: dict, marker: str) -> bool:
    """The done file names `marker` and no retry of a failed run is still owed."""
    return prev.get("marker") == marker and not (prev.get("failed") and int(prev.get("failures") or 0) < RETRIES)


def pair_done(get) -> bool:
    """(2026-12-27, STORE REPAIRS) The published pair of builds has been compared in this mode (its done file names
    its marker): `pack_reconcile_repairs` runs only after it, so the build-pair run keeps its priority. Never raises."""
    try:
        main, eth = _manifests(get)
        return main is not None and _done_for(_read_json(_DONE_FILE), _marker(mode(), main, eth))
    except Exception:  # noqa: BLE001
        return False


def _crash_looped(marker: str) -> bool:
    """(NO CRASH LOOP) Records this start of `marker`; True (do not start) once FAST_DEATHS_MAX starts in a row found
    the last start of the same marker under FAST_DEATH_S old and never returned (its process died in the run), and from
    then on for that marker. Never raises; a store it cannot read or write does not stop a run."""
    try:
        last = _read_json(_STARTS_FILE)
        same = last.get("marker") == marker
        if same and last.get("refused"):
            return True
        fast = int(last.get("fast") or 0) + 1 if same and time.time() - float(last.get("at") or 0) < FAST_DEATH_S else 0
        if fast >= FAST_DEATHS_MAX:
            _write_json(_STARTS_FILE, dict(last, refused=True))
            log.error("[pack-reconcile] %s: %d starts in a row, each process gone within %.0f s of the last: NOT "
                      "started again until the next pair of builds (%s)", marker, fast + 1, FAST_DEATH_S, _STARTS_FILE)
            return True
        _write_json(_STARTS_FILE, {"marker": marker, "at": time.time(), "fast": fast})
    except Exception:  # noqa: BLE001
        pass
    return False


def _settle_busy(now: datetime) -> bool:
    """(2026-12-17, OWN LOOP) The night's settle is due or running: `step` waits for it, as it did when the settle loop
    called it after `settle_pass` (a run begun under it would have its arbitration cut at once: `settle_running`).
    False where the live store is not loaded or cannot say. Never raises."""
    if settle_running():
        return True
    try:
        from api.services import bars_live_store as bls
        return bool(bls._settle_due(now))
    except Exception:  # noqa: BLE001
        return False


#: (2026-12-17, OWN LOOP) how often the reconcile loop asks `step`
LOOP_S = 60
_loop_started = threading.Event()


def _loop() -> None:
    while True:
        try:
            time.sleep(LOOP_S)
            step()                                    # never raises; the loop outlives anything that does
            from api.services import pack_reconcile_repairs
            pack_reconcile_repairs.step()             # (2026-12-27, STORE REPAIRS) after it, never beside it
        except Exception:  # noqa: BLE001
            log.exception("[pack-reconcile] loop tick failed")


def start_loop() -> bool:
    """(2026-12-17, OWN LOOP) bars-api's reconcile loop: `step` every LOOP_S on a thread of its own, never behind the
    settle loop's long passes (module doc). Once a process; True when this call started it."""
    if _loop_started.is_set():
        return False
    _loop_started.set()
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="pack-reconcile-loop").start()
    return True


# ── the worker ───────────────────────────────────────────────────────────────────────────────────────────────────────

def load(key: str, *, get) -> Optional[dict]:
    try:
        raw = get(key)
        obj = json.loads(gzip.decompress(raw)) if raw else None
        if isinstance(obj, dict) and obj.get("kind") == KIND and obj.get("v") == VERSION \
                and isinstance(obj.get("tickers"), dict):
            return obj
    except Exception as e:  # noqa: BLE001
        log.warning("[pack-reconcile] object %s unreadable: %s", key, type(e).__name__)
    return None


def _publish_refused(keys: List[list], build, *, put) -> bool:
    """(review L3) The keys this apply refused (basis, not held, sealed), for bars-api's next run to send last."""
    try:
        body = json.dumps({"build": build, "keys": keys[:REFUSED_MAX]}, separators=(",", ":")).encode("ascii")
        return bool(put(REFUSED_KEY, gzip.compress(body, 6, mtime=0), "application/gzip"))
    except Exception:  # noqa: BLE001
        return False


def apply_drops(obj: dict, *, write: bool) -> dict:
    """(BARS BARS-API LACKS) The object's drops over THIS (the worker's) store: each ticker's "drop" {tf: [[t, at]]},
    the rows bars-api's arbitration found the vendor LACKS (`at`: that read's instant). A key is dropped when this store
    holds it and no read of ours is as new as the vendor's (ours = max(our ledger read of the session, our seal's check
    instant when the seal covers the key): `newer_read`; none known: nothing of ours claims the bar exists). Written
    (`write` AND this service's own PACK_RECONCILE_ABSENT=1) as one `delete_rows` per (ticker, timeframe), each row
    UNDO-LOGGED FIRST (reseal_backfill `_log_changes`, reason ABSENT_REASON; `reseal_backfill.restore_changes(sym)`
    puts it back); a full undo log drops nothing (`undo_full`). With BARS_DERIVE_FROM_BASE the 15m / 30m / 60m over the
    dropped span are derived again from what is left (`bars_fetch.rederive_span`). Otherwise listed only (`listed`;
    `off`: the rows a write here would have dropped but this service's switch is not 1). {listed, dropped, not_held,
    newer_read, undo_full, failed, off, changes: [{sym, tf, t, held, row_at, worker_read, worker_seal}]}."""
    from api.services import bars_fetch, bars_sqlite, settle_share
    from api.services import reseal_backfill as _rb
    on = absent_mode() == "1"
    rule = bars_fetch.derive_mode() if write and on else "off"
    st = {"listed": 0, "dropped": 0, "not_held": 0, "newer_read": 0, "undo_full": 0, "failed": 0, "off": 0,
          "changes": []}
    for sym, e in sorted((obj.get("tickers") or {}).items()):
        sym = str(sym).upper()
        span: List[int] = []
        for tf, rows in sorted(((e or {}).get("drop") or {}).items()):
            if str(tf) not in COMPARE_TFS or not rows:
                continue
            tf = str(tf)
            row_at = {int(r[0]): (float(r[1]) if len(r) > 1 and r[1] is not None else None) for r in rows}
            ts = sorted(row_at)
            held = _stored(None, sym, tf, ts[0], ts[-1])
            seal = bars_sqlite.series_meta(sym, tf).get("sealed_checked_at")
            covered = set(bars_sqlite.sealed_drops(sym, tf, ts, -1.0)) if seal is not None else set()
            reads: Dict[int, Optional[float]] = {}
            go: List[int] = []
            for t in ts:
                if t not in held:
                    st["not_held"] += 1
                    continue
                day = settle_share._et_ymd(t)
                if day not in reads:
                    reads[day] = settle_share.last_read(sym, tf, day)
                mine = [x for x in (reads[day], seal if t in covered else None) if x is not None]
                ours = max(mine) if mine else None
                if row_at[t] is None or (ours is not None and ours >= row_at[t]):
                    st["newer_read"] += 1           # our own read is as new as the vendor's: it stays
                    continue
                go.append(t)
                st["changes"].append({"sym": sym, "tf": tf, "t": t, "held": _row(held[t][1:6]), "row_at": row_at[t],
                                      "worker_read": reads[day], "worker_seal": seal})
            if not go:
                continue
            st["listed"] += len(go)
            if not write:
                continue
            if not on:
                st["off"] += len(go)
                continue
            try:
                _rb._log_changes(sym, tf, held, go, ABSENT_REASON)
            except _rb.UndoLogFull:
                st["undo_full"] += len(go)              # nothing dropped without its undo row
                continue
            except Exception as ex:  # noqa: BLE001 - not logged: not dropped
                st["failed"] += len(go)
                log.warning("[pack-reconcile] undo log of %s tf=%s failed: %s", sym, tf, type(ex).__name__)
                continue
            st["dropped"] += int(bars_sqlite.delete_rows(sym, tf, go) or 0)
            span += go
        if span and rule != "off":
            bars_fetch.rederive_span(sym, min(span), max(span) + 3600, how=rule)
    return st


def run_due(now: Optional[datetime] = None, *, get=None, put=None) -> Optional[dict]:
    """The worker, FIRST in `ffseed.share_steps`, in `spike_share.due`'s window: the index once a pass; the object
    when its digest is new for this mode, applied (`1`) or dry-listed (`dry`) with `settle_share.apply_day`.
    (review L2) A worker on `1` applies only an object bars-api built on `1` (`built_dry` otherwise: not applied, not
    marked). Off: nothing is read. Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import settle_share, spike_share
        if spike_share.due(now) is None:
            return None
        if get is None or put is None:
            from api.services import data_sync
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        raw = get(INDEX_KEY)
        idx = json.loads(raw) if raw else None
        if not isinstance(idx, dict) or not idx.get("key") or not idx.get("digest"):
            return None
        applied = _read_json(_APPLIED_FILE)
        if applied.get(m) == idx["digest"]:
            return {"mode": m, "applied": True}
        obj = load(str(idx["key"]), get=get)
        if obj is None or obj.get("digest") != idx["digest"]:
            return None
        if m == "1" and obj.get("mode") != "1":
            return {"mode": m, "built_dry": True}
        st = settle_share.apply_day(obj, write=(m == "1"))
        dropped: List[dict] = []
        if any((e or {}).get("drop") for e in obj["tickers"].values()):
            ab = apply_drops(obj, write=(m == "1"))     # (BARS BARS-API LACKS) after the writes: one pass each
            dropped = ab.pop("changes")
            st["absent"] = dict(ab, mode=absent_mode())
        applied[m] = idx["digest"]
        _write_json(_APPLIED_FILE, applied)
        refused = st.pop("refused_keys", [])
        st["refused_published"] = _publish_refused(refused, obj.get("build"), put=put)
        changes = sorted(st.pop("changes"), key=lambda x: -abs(x["dv"]))
        st.update({"mode": m, "build": obj.get("build"), "bars": len(changes), "refused": len(refused)})
        _write_json(f"pack_reconcile_worker_{m}.json", {"stats": st, "changes": changes[:PUBLISH_FILE_FLAGS],
                                                         "changes_total": len(changes),
                                                         "drops": dropped[:PUBLISH_FILE_FLAGS],
                                                         "drops_total": len(dropped)})
        log.warning("[pack-reconcile] worker %s %s", m, json.dumps({k: v for k, v in st.items() if k != "watched"},
                                                                    sort_keys=True))
        for ch in changes[:LOG_BARS]:
            log.warning("[pack-reconcile] worker %s %s tf=%s t=%s %s -> %s (volume %+d; bars-api read %s, ours %s, "
                        "our seal %s)", m, ch["sym"], ch["tf"], _et(ch["t"]), ch["held"], ch["new"], ch["dv"],
                        ch.get("row_at"), ch.get("worker_read"), ch.get("worker_seal"))
        for d in dropped[:LOG_BARS]:
            log.warning("[pack-reconcile] worker %s drop %s tf=%s t=%s held %s (the vendor lacks it; its read %s, ours "
                        "%s, our seal %s)", m, d["sym"], d["tf"], _et(d["t"]), d["held"], d["row_at"], d["worker_read"],
                        d["worker_seal"])
        for w in st.get("watched") or ():
            log.warning("[pack-reconcile] worker probe %s %sm %s: %s held %s new %s", w["sym"], w["tf"], _et(w["t"]),
                        w["verdict"], w.get("held"), w.get("new"))
        return st
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[pack-reconcile] apply failed")
        return None
