# One writer for closed bars

Written 2026-12-12. Removes ROADMAP-100 section 3, class 1 ("two bar stores disagree"). Code: `api/services/one_writer.py`.

## 1. Who writes closed bars today

Both stores are `bars_sqlite` (`ohlcv`, primary key ticker, tf, ts) on separate volumes. Almost every write goes through
`bars_sqlite.put_bars` (bars_sqlite.py:4391). The exceptions are the live store's `put_bars_many` (:4099) and a few
writers that use raw SQL.

**Worker store** (the device packs are built from it; `api/worker_main.py`). No live stream runs here.

| Writer | Write site | TFs | When |
|---|---|---|---|
| Post-close pass `ffseed_intraday.complete_session` | ffseed_intraday.py:372 (`_store`) | 5, 15 read; 30, 60 derived | quiet gap before the build (about 20:15 ET) |
| 1m long tail `ffseed_onemin.backfill` | ffseed_onemin.py:286 | 1 | from 16:20 ET, before 21:00 |
| Post-market catch-ups (`eth_catchup` of both modules) | ffseed_intraday.py:1567/1572, ffseed_onemin.py:1084 | 1-60 | after the packs |
| Prewarmer and universe crawler (`bars_fetch._get_bars_inner` and its heals) | bars_fetch.py:7879/7900/8087, 1185, 1461, 3881, 6720 | all | every 5 min 04:00-20:00 ET, forming bars included |
| Shares from bars-api: `pack_reconcile.run_due`, `settle_share`, `spike_share` | settle_share.py:462, spike_share.py:405 | 1-60 | `ffseed.share_steps`, after the packs |
| Split repair, daily holes, off-grid sweep, boot purges | bars_split_repair.py:198, bars_daily_holes.py:457, intraday_grid.py:361 | D/W/M, intraday | night or boot |

**bars-api store** (answers `/api/bars`).

| Writer | Write site | TFs | When |
|---|---|---|---|
| Stream ingest `_ingest_once` | bars_live_store.py:716, 1439/1447 | 1, 5 | live, including late rebuilds |
| Settle `_settle_one` + `_settle_rederive` | bars_live_store.py:2756, 2803 | 1, 5; 15/30/60 | 30 min after the extended close |
| Premarket re-heal `_reheal_write` | bars_live_store.py:3745/3757 | 1, 5 | 04:30 / 06:00 / 09:00 ET |
| A repair's second asking `_read_again_one` (2027-01-01; `BARS_LIVE_READ_AGAIN_S=0` = off) | bars_live_store.py | 5, 1 where covered; 15/30/60 derived | once after a new socket or process: 45 s after the end of the last minute before it (later only where the vendor is, 5 minutes at most), for the tickers repaired before that; where the vendor fails every 30 s, up to 15 minutes after that minute |
| Self-check `_heal5` (2027-01-01; writes only with `BARS_LIVE_SELF_CHECK=1`) | bars_live_store.py | 5; 15/30/60 derived | 46 s after each 5m candle's end: a candle that lacks something of its own minutes |
| Request-path heals and fetches (a candle the store holds with more volume stays until the answer is the vendor's last word on it: asked for 45 s after its end, and published that far: `bars_sqlite._without_thinner`, 2027-01-01; `BARS_KEEP_FULLER=0` = off) | bars_fetch.py:438, 1185, 1461, 3881, 4690, 6720, 7879/7900/8087 | all | on read |
| Vendor check / own wicks / late volume | bars_vendor_check.py:221, bars_own_wicks.py, bars_late_volume.py | 1-60 | settle loop, at night |
| Pack reconcile self-correction `_correct_bars_api` | pack_reconcile.py:559/575 | 5-60 | 21:30-04:00 ET, `PACK_RECONCILE=1` |
| **The worker's snapshot / delta merge** `data_sync._merge_pair` | data_sync.py:1818 (add), 1844 (correct) | all | every 20 min |

**How each store reads the other today.**
- bars-api to worker: the delta merge. It only adds rows, and it corrects a row only where the worker's volume is
  HIGHER, within 5 days of the local tail. Spike-repaired and wick-only rows stay bars-api's. So a bar where bars-api
  holds more volume than the worker (stream overcount, a late print the vendor withdrew) never converges.
- Worker to bars-api: the R2 objects `settle-replaced/`, `spike-repaired/` and `pack-reconcile/`, applied in
  `share_steps` under read-instant rules.
- The pack reconcile meets the two stores after the fact: about 390k flagged bars, and 10-30k corrected per cycle.

## 2. Decision: the worker's row is the only row for a packed closed bar

From the moment a pack is published, every closed regular-session bar it holds (symbol, timeframe, session up to its
as-of session) has one writer: the worker. bars-api installs those exact rows and does not rewrite them. bars-api stays
the writer for everything else: the forming session, symbols outside the packs, and history deeper than a pack reaches.
Before a pack holds session S, no device paints S from a pack, so bars-api is free to write S until that build
publishes.

Why the worker and not bars-api:
- **Devices already hold the worker's rows.** About 3,600 symbols x 1,000 bars per timeframe, plus deltas. If bars-api
  were the authority, every correction would have to rebuild packs. With the worker as authority, only bars-api's rows
  move, and its serve cache is 5-10 s for intraday.
- **Stability.** Worker deploys are manual. bars-api redeploys on most api merges (every 10-16 min on busy days), so the
  authoritative pass should not live there.
- **Vendor budget.** No new vendor calls. The worker already reads each packed symbol's final 5m / 15m / 1m after the
  close. Later, the arbitration's reads (up to 6,000 a cycle) are no longer needed for packed keys.
- **Build bound and memory.** The publish runs after the build (no provider calls, one read pass) and never delays
  `latest.json`. Both ends stream one symbol at a time. bars-api's side runs in its own thread on the leader. Nothing
  runs on web.

Rejected:
- **Packs read bars-api's store.** That needs a bulk export from the least stable service before 21:00. Its stream-built
  bars can also hold prints the vendor later withdrew (#4709).
- **Turn the delta merge into "worker wins".** The deltas run every 20 min, carry forming prewarm rows, and reach back
  only 7 days. The merge code is also heavily shared.

**Correctness (G3) is a separate question.** The vendor stays the judge of the worker's rows. bars-api's settle,
late-volume and vendor checks become **proposers**: what they find goes to the worker (`settle_share` and
`pack_reconcile` already publish it), the worker re-reads, and the next object carries the result.

## 3. Migration slices

| # | Slice | Size | Flag |
|---|---|---|---|
| 1 | **(#5120)** The worker publishes the raw rows its packs were built from (`one-writer/<build>/<tf>.ndjson.gz`, index last). bars-api measures its store against them: same / differs / flagged / missing / extra, no writes. | S | `ONE_WRITER_PUBLISH` (worker), `ONE_WRITER_INSTALL=dry` (bars-api) |
| 2 | **(PR after #5120)** **Install.** `ONE_WRITER_INSTALL=1` measures first (`before`). It then installs each 5m / 15m / 30m / 60m object whose (differs + missing) share is within `ONE_WRITER_INSTALL_MAX_PCT` (default 20; above that the timeframe is refused whole). Undo log first (`reseal_backfill`, reason `one-writer`), then one `put_bars` per series at the install instant, then the served caches are cleared, then it measures again (`after`). An extra row is never deleted: it goes to `one-writer/proposals/<build>.json.gz`. A spike-repaired wick stays bars-api's. A symbol on another split basis is never written. It waits for the settle and the pack reconcile to finish, and installs only the build devices hold. D can be published and measured (`ONE_WRITER_TFS=...,D`); 1m and D are never written. | M | `ONE_WRITER_INSTALL`, `ONE_WRITER_INSTALL_MAX_PCT` |
| 3 | **(PR after #5127)** **Yield.** There is one gate in the store's write door: `put_bars` and `put_bars_many` call `one_writer.gate`. With `ONE_WRITER_YIELD=1` it drops a replacing write of a 5m / 15m / 30m / 60m regular-hours row of a day before today, but only when an install marked that (ticker, tf, ET day) in `one_writer_authority`, the store holds the row, and the write changes it on the same basis. A dropped row is kept in `one_writer_yielded` and goes to the worker with the next install's proposals. These pass the gate: today (the forming bar and the stream), unmarked days, extended hours, adds, a rescale beyond 0.5% (split repairs; the raw-SQL split paths never reach the gate), a wick-only narrowing (the spike repair), `INSERT OR IGNORE`, D / W / M, and the install's own writes and `undo` restores (`authority_bypass`). Never gated, by construction: snapshot installs and the delta merge (raw SQL), and the vendor check / own wicks swaps (raw UPDATE, `dry` by default). A store with no markers table gates nothing: fail open. `undo` deletes the markers it set. | L | `ONE_WRITER_YIELD` |
| 4 | **(PR after #5131)** **History and proposals.** (a) The object is VERSION 2: a line may carry its own windows. For each 5m / 15m / 30m / 60m pack, the worker compares this build's pack with the one it last published (its own record, sha-checked) and finds every older day on which a bar changed or a hole was filled. That day's regular-hours rows go on the symbol's line (the newest `ONE_WRITER_CARRY_DAYS`, default 30). bars-api installs those rows and marks those days. (b) `ONE_WRITER_REREAD` (worker; 0 / dry / 1) reads bars-api's proposals (`extra` + `yielded`) for each installed build and groups them by (symbol, ET day). For the largest groups it re-reads that day from the vendor (5m + native 15m, `ffseed_intraday._fetch`) and writes where the vendor differs on the same basis. 30m / 60m are re-derived, a spike-repaired wick stays, and a series with any row on another basis is not written. The days it writes go to `one_writer_carry.json`, so (a) carries them the next night. **Budget:** at most `ONE_WRITER_REREAD_DAYS` (default 150) days a night = 300 vendor calls, paced at `ONE_WRITER_REREAD_RATE` (default 1 call/s), stopped at `ONE_WRITER_REREAD_MAX_S` (900 s). **Memorial-Day rule:** only NYSE trading days before today are read. Every read, an empty or failed one included, is ledgered and not repeated for 7 days. Bulk backfill beyond what the builds change is still `ONE_WRITER_SESSIONS` for one night. | M-L | `ONE_WRITER_CARRY_DAYS`, `ONE_WRITER_REREAD`, `ONE_WRITER_REREAD_DAYS`, `ONE_WRITER_REREAD_RATE`, `ONE_WRITER_REREAD_MAX_S` |
| 5 | **1m, extended-hours packs and D writes.** `ffseed_eth` publishes its own object after its publish, over full extended windows. 1m installs need the live store's 1m lock. D installs need the corrections door and W / M re-derived. Measuring D is already in slice 2. | M | `ONE_WRITER_TFS` |
| 6 | **Retire.** Pack reconcile arbitration goes off for packed keys after 5 trading days at 0. The settle share stays as the proposal path. | S | `PACK_RECONCILE` |

## 4. Off switch

Every flag is read per call; `0` (the default) reads nothing.
- `ONE_WRITER_PUBLISH=0` on the worker: no objects.
- `ONE_WRITER_INSTALL=0` on bars-api: nothing read or written. Then on bars-api's leader (Railway ssh):
  `python -c "from api.services import one_writer as o; print(o.undo())"`. This puts the newest install back
  (`undo("<build>")` for an older one, up to 14 kept in `one_writer_installs.json`) through
  `reseal_backfill.restore_changes`, and clears the caches.
- `ONE_WRITER_YIELD=0` (slice 3): every bars-api writer writes again, as today. It is read on every write, so it takes
  effect without a restart beyond the variable's own. `undo()` also deletes the install's markers.

## 5. How we prove equality

**Reading a night** (bars-api, `ONE_WRITER_INSTALL=dry`):
- The worker logs `[one-writer] published build <B> asof <D>: {tf: {packed, symbols, rows, bytes}}`.
- bars-api then logs `[one-writer] install dry {...}`. The same numbers, plus the 500 largest differences, are in
  `$DATA_DIR/one_writer_install_dry.json`.

**Safe to flip to `1` when all of these hold:**
- The `dry` line's `build` is the one in `ffseed/latest.json`, and `unreadable` is `[]`.
- Each of 5 / 15 / 30 / 60 has `rows > 0`, and `symbols` is close to the index's `packed`.
- (differs + missing) / rows is well under 20% for every timeframe. Above that, `1` refuses the timeframe anyway.
- `basis` is a small count: it is the split repair's problem, and those symbols are skipped.
- The 20 logged differences are volume or a close within a tick, on the same basis. They should not be wholesale
  price changes.

After the flip, the next `install 1` line shows `after.differs + after.missing = 0`, and the next night's `dry`-style
`before` counts fall to the new session's drift only.

- Each night bars-api logs `[one-writer] install dry {...}`, and `one_writer_install_dry.json` in its DATA_DIR holds the
  same numbers. The strict proof is `differs + missing + extra + basis = 0` over every installed key (`repaired` is
  a wick bars-api's spike repair removed, kept on purpose). `flagged` is the same
  noise floor the pack reconcile uses, so the two numbers line up.
- The pack reconcile keeps comparing every packed key every night. Its `flagged` count after arbitration must go to 0
  (ROADMAP-100 exit criterion 3, five trading days in a row).
- Sweeps: `staged` caused by a server bar differing from the pack's goes to 0. Class 5 (a late print after the build) is
  then the worker's to re-read, and the next object carries it.

**Before `ONE_WRITER_YIELD=1`.** Once an installed day is gated, bars-api's own corrections to it are only proposals.
Until slice 4 is on (`ONE_WRITER_REREAD=1` on the worker), nothing re-reads those proposals. Since slice 4 the object
also carries every older day a build changed. So a fix the worker makes to an OLDER installed day does not reach bars-api; the delta merge still carries
upward-volume corrections within 5 days. With the default of one session the gated set is small: rewrites of the
previous session after its install, mostly request-path heals and the pack reconcile's self-correction. The order is
`ONE_WRITER_INSTALL=1` first, then `ONE_WRITER_YIELD=1` once a few nights show `yield_gate.dropped` small (it is in
the install line), and slice 4 before relying on it for history.

Known gap in slice 1: the worker's prewarmer can still write an as-of row between the build and the publish (prewarm
runs until 20:00 ET; the build is after 20:15). The object then carries the newer row, and the next pack's delta carries
it to devices. The two converge, but only on the next build.
