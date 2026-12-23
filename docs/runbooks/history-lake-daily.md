# History lake: the daily refresh

**Why.** The lake (`/api/hist`, R2 `uct-bars-snapshots/hist/`) was published once on 2026-11-16 with data
through Fri 11-13, and nothing extended it. A chart joins lake history to its server bars; on 11-17 the
1m server bars of AAPL / NVDA started Mon ~12:30 ET, so Monday's premarket and morning were in neither.
The BarStore now refuses to join across such a hole (#1735), but deep history then comes from the slower
server window. The lake has to end where the vendor's last published day ends.

**What runs.** `tools/history_lake/daily.py` (docstring has every step), started by the Task Scheduler
entry **UCT History Lake Daily** through `D:\uct-history\tools\run_daily.cmd` (a copy of
`tools/history_lake/run_daily.cmd`), which exports `tools/history_lake` from `origin/master` first.
Several runs a day are harmless: with no new vendor day it only writes its status.

One run: download new vendor day files -> fold into `packs-7` (build.py --packs, below-normal priority,
shared heavy lock) the days after the tree's newest day, any HOLE (a listed day never folded, e.g. a
failed download) and any of the newest 10 held days whose file the vendor REWROTE (its size differs from
the one folded) -> refresh the split reference -> publish every tree's indexes and upload, packs rebuilt by
this run always sent (`--force-since`) -> read SPY's live index back from the bucket and require it to
reach the newest day -> only then write `D:\uct-history\daily-state.json` (`published_through`).
A run whose publish failed leaves `published_through` behind the build ledger, so the next run publishes
again even with nothing new to fold.

**It publishes only a whole lake (2026-12-10).** Every publish replaces every symbol's index with one made from the packs
it read. So a publish stops before it sends anything when the bucket holds a pack it did not read, or when SPY, QQQ, AAPL,
MSFT or META would lose a period (`publish.refuse_lost_history`).

**A pack this PC does not hold is read from the bucket (2026-12-17).** The cutover PC (2026-12-06) holds only `packs-7`
(2025 on); the bucket holds 470 packs, 1m from 2003-09 (the first publish, 2026-11-17, from the old PC's seven trees).
Until 12-17 the run refused (`step: whole-lake`) and the lake stopped at 12-04. Now `publish.py --bucket-trailers`
indexes each pack only the bucket holds from its trailer there (two ranged reads, as `cloud_daily.py` reads every pack
it did not rebuild; `cloud_daily.py --compare N` proves those indexes equal the live ones) and never uploads it. The
status's `bucket_only_packs` counts them. Copying the deep packs here (~60 GB) is not needed.

**It keeps exactly the session bars-api serves (2026-12-17).** From 2026-12-07 the vendor's day file carries the
overnight session too (the previous evening from 20:00, and the file's own 00:00-03:59). bars-api stores and serves
04:00 to the close plus four hours (`api/services/extended_session.py`), and the chart drops anything else at ingest, so a
lake that kept 00:00-03:59 handed a date window rows that vanished and the window repainted when the origin answered.
The build keeps only that session (`bucketing.SESSION_RULE`, recorded on every ledger day), every piece it rewrites
loses any bar outside it, and the publish refuses a checked pack that still holds one. A held day from 12-07 on that was
folded before the rule (`plan.session` in the status) is folded again by the next run, with no flag: that is how the
days published 12-07..12-15 lost their 00:00-03:59 bars. Older files hold only stray prints outside the session (one
bar on a few dozen symbol-days a year, e.g. an SPY print at 20:00); a pack still holding one is left as it is until a
run rewrites it, and `daily.py --refold <days>` rewrites the packs of the days named (one day per month rewrites that
month's 1m pack, its quarter's 5m pack and its year's packs). The bucket-only packs (before 2025) are never rewritten
from this PC: their strays stay, and the chart's ingest drops them (`extendedSession.js`).

**Schedule.** Massive's day files usually appear ~00:00-01:10 ET, but are documented complete only by
~11:00 ET the next day, and a file can be rewritten later. Runs at **00:30, 06:30, 10:30 and 15:30 CT**:
the night run makes the lake current before premarket, the 10:30 run refolds a day the vendor completed
or rewrote after the early copy.

**Read it.** `D:\uct-history\daily-status.json` (`ok`, `step`, `days`, `reason`, `exit`, and `alert`: the
series-start check's line after a night run, see `tools/history_lake/series_coverage.py`) and
`D:\uct-history\daily.log`, whose last `[lake-daily] exit N: {...}` line is the run's summary (it carries
`alert` too; no Discord webhook is set: `SERIES_COVERAGE_WEBHOOK` would post it). Exit 0 = published or current; 1 = a step failed; 3 = the lake is more than
one trading day behind and nothing new could be folded (the vendor has not published, or the download failed).

**Recover.** Each run backs up the packs it rewrites to `D:\uct-history\backup-<stamp>\` (kept 7 days)
with the tree's `ledger.json`. To undo a bad day: copy the backup's packs and ledger back into
`D:\uct-history\packs-7\`, then rerun the publish step (or the whole job). An interrupted upload is
resumed by rerunning: packs already in the bucket at their size are skipped, except this run's rebuilt ones.

**When the year changes.** Days keep folding into `packs-7` (a tree is only a directory). January
downloads cover the previous year too.
