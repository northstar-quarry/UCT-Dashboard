# worker: deploys are MANUAL

**Read this before you change ANY file the `worker` service runs** (`api/worker_main.py`,
`api/services/data_sync.py`, `api/services/bars_*`, the prewarmers, `requirements.txt`, ...).

## ⛔⛔ The rule (owner decision 2026-11-13)

**worker AUTO DEPLOY IS DISABLED in Railway** (worker → Settings → Source → Branch connected to
production → "Auto deploy is disabled"). In that heading "production" is the Railway ENVIRONMENT:
the git branch worker is connected to is **`master`**, not `production`, and was before the org
move too. A push or a merged PR no longer restarts it. Your
change reaches the worker only when someone deploys it by hand, **outside market hours**.

Why (measured 2026-11-12): the worker builds the R2 snapshots every other service pulls bars
from. In the rowid bars.db (41 GB) one 20-minute delta took 40+ minutes and the daily base takes
hours, and every master merge restarted the worker, so both died unfinished. **No upload shipped
from 2026-11-10 07:17 UTC to 2026-11-13** (worker `/internal/health`: `uploader_alive=false`,
`seconds_since_last_upload` 244k). The clustered-layout rollout (PR #1102, `SNAPSHOT_CLUSTER=1`,
set 2026-11-13 03:09 UTC) needs the base build to run for hours uninterrupted.

## How to deploy the worker (by hand)

1. **When:** after 16:15 ET and before 07:45 ET on a trading day, or a weekend. Check first that
   no base build is running (below): a deploy kills it, and it starts over the next ET day.
2. **How:** deploy the commit the `production` branch points at (`git rev-parse origin/production`):
   that is the newest commit the master deploy gate has passed.
   ⛔ **"Deploy latest commit"** (Ctrl/Cmd+K) deploys the head of `master`, gated or not. Use it only
   when `origin/master` and `origin/production` are the same commit. On 2026-11-22 07:40 UTC it built
   `757fb5eae6` while that commit's gate was still queued; the build was cancelled and the gated
   commit was deployed by SHA instead (Railway API `serviceInstanceDeploy` with `commitSha`,
   deployment `e4d0a88e`). The two deploys of 2026-11-21 (`f936a01b`, `137e5d6d`) also carried
   master heads. (`railway redeploy --service worker` re-runs the CURRENT image.)
3. **Verify:** the new deployment's commit is the one you meant, then `/internal/health` on the
   pod (below) shows `uploader_alive: true` within ~25 minutes.

## The 2026-11-21 org move: reconnected, and auto deploy had to be switched off again

The repo moved to `northstar-quarry/UCT-Dashboard` and Railway's link to it went dead. `worker` was
reconnected on 2026-11-21 20:02 UTC (deployment `f936a01b`, commit `6f989fd1d4`). ⛔ **The reconnect
turned auto deploy ON**; it was disabled again about 65 seconds later and no push landed in between.
After any change to worker's Source settings, reload Settings → Source and confirm it reads
**"Auto deploy is disabled"**. Steps and the other traps: `railway-repo-reconnect.md`.

## How to read the uploader's state

```sh
# on the pod (railway ssh --service worker), python because the image has no curl:
python3 -c "import urllib.request,os;print(urllib.request.urlopen('http://127.0.0.1:%s/internal/health'%os.environ.get('PORT','8080')).read().decode())"
```

`uploader_last_attempt_at` is set only when an attempt FINISHES, so `null` on a pod that has been up
for an hour means the first delta is still running. `base_upload_started_at` non-null = a base is
building: do not deploy. Log lines to look for: `uploaded delta`, `uploaded base snapshot`,
`snapshot clustered (WITHOUT ROWID)`, `snapshot NOT clustered`.

## The clustered layout (bars.db sorted by ticker) — how a pod switches, and the levers

Every service that holds `bars.db` switches through ONE path, `data_sync.adopt_clustered_store`:
download the latest clustered base, verify it, carry this pod's newer rows into it, swap under
the write + swap locks. web and bars-api switched on 2026-11-13/14; the worker runs it at boot
since `f48fcaf184`.

- `BARS_ADOPT_CLUSTERED=1` turns it on (one-shot: marker `/data/.adopted_clustered`). It runs only
  in the quiet window (20:15-03:45 ET weekdays, all weekend) unless `BARS_ADOPT_IGNORE_WINDOW=1`.
- **It survives restarts.** The working folder is `/data/adopt_<snapshot ts>`; every other `adopt_*`
  folder is a dead run's leftover and is swept at the start. Once the download passes its checks it
  is marked `.verified`, and a restart resumes from the merge (log: `resuming the verified download`).
- On the worker, deltas and the daily base pause while it runs (uploader outcome `adopting`).
- **Busy pods converge.** After the full carry, unlocked catch-up rounds re-carry only what was
  written meanwhile (worker: 11,464 series -> 33) before the short locked pass.
- **A reader that never lets go cannot block it.** If the old store stays busy past the checkpoint
  budget (`BARS_ADOPT_CHECKPOINT_BUDGET_S`, 300 s), the worker saves the pending series, restarts
  itself (log: `restarting the worker to finish the swap at boot`), and `complete_deferred_swap`
  finishes before anything opens bars.db (log: `installed clustered snapshot ... at boot`).
  Worker switched this way 2026-11-14 14:11 UTC: 41 GB rowid -> 19.9 GB clustered.
- **Restart the service after the swap.** Idle threads keep the old file open until they next touch
  `bars.db`; on web that held 14 GB of disk.
- `BARS_REINSTALL_TOKEN=<new token>` re-installs the full clustered base over a store that is
  already clustered but PARTIAL, through the same safe path, once per distinct token. Use it, never
  `force_resync` / `FORCE_RESYNC_ON_BOOT`: those delete the live file under open connections.
  ⚰️ 2026-11-14: the boot smoke probe ran `ORDER BY rowid` on the new layout, read the error as
  corruption, and the boot resync deleted web's freshly adopted 19.7 GB store (fixed `9f66068877`).

## Do not re-enable auto deploy without the owner.

## The Scanner history supervisor (2026-11-29): deploys are safe for it

The worker keeps the Scanner's past-date ("As of") history archived from 2006-01-03 to two sessions behind
today (`api/services/screener/asof_supervisor.py`, kill switch `SCREENER_HISTORY_BACKFILL_ENABLED=0`).
A deploy kills its backfill child mid-block; ~10 minutes after boot the supervisor relaunches it and it
skips every session already archived, so **you do not need to wait for it or restart it by hand**.
Do not start a second backfill by hand while it runs (the supervisor waits for a manual one; two at once
double the memory). Read its state on the pod: `cat /data/screener_history_supervisor.json`
(coverage, last run, failures), the child's log `/data/screener_history_backfill.log`.
⛔ A manual run over `railway ssh` needs the worker's library path first, or numpy fails to import:
`export $(tr "\0" "\n" < /proc/1/environ | grep "^LD_LIBRARY_PATH=")` and `/opt/venv/bin/python`.

**Row versions (2026-11-30).** Each backfilled session's index entry carries `v`, the
`asof_columns.ROW_VERSION` it was built at. A session built at an older version counts as not done, so
raising `ROW_VERSION` (when a past-day column is added) makes the supervisor rebuild every backfilled
session, newest first, with no manual step. Sessions archived by the nightly build are never rebuilt.
Before it builds, the supervisor refreshes the past earnings dates (`earnings_history`, SEC 8-K Item 2.02,
`/data/earnings_history.db`) when they are a week old: a ~1.6 GB SEC download, deleted after the parse.
While no dates exist yet it waits for them (up to three failed tries, then builds without them).

**Version 4 (2026-12-29): every name the Screener lists, not the 3,639 of the old list.** A stored row of version 3 stays
while the chart has its price; the names a day lacks are built, and what is ranked across the day is ranked again. About
14 million rows in 5,267 days, newest days first, with 26 processes on the 32-core pod (`_workers`; each at low priority,
one thread, 150 to 500 MB). A block's rows wait in `/tmp/screener_history_<pid>_*`, gone with the block or the pod.

**Slower or paused, without a deploy: `/data/screener_history_pace.txt`.** A line is the number of processes, or a UTC time
and the number from then on; the last line whose time has come counts, and no file means full speed. It is read all the time:
the pieces in progress end (up to three minutes), the processes go and their memory with them, and the new number starts.
0 is a pause: nothing is lost, the run goes on when the number rises, and the supervisor starts nothing meanwhile. The file
outlives a deploy, so write the hours another job needs for itself and the end of them in one go:

    2026-12-30T00:50Z 0
    2026-12-30T10:00Z 26
