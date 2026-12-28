# 2026-10-09: web restarts during terminal timing, and the two heavy reads behind them

## What happened

Between 19:25 and 19:40 UTC the production `web` process restarted three times with no deploy
in between (`/api/health` uptime reset; 502s for about a minute each time). Two changes had gone
live together at 19:25: terminal batch 2 (`6f6326a7d`) and a privacy update (`edf36e51d`).
Railway keeps only the last 500 log lines, all from the newest start, so the crash itself was
never seen.

Batch 2 was rolled back (`bdaa5ebf4`) per the deploy rule, roll back first. Before the rollback
landed, the batch-2 build ran **16.7 minutes clean** once the timing probes stopped. Every
restart had followed a burst of overlapping requests to `/api/scatter/universes` and
`/api/screener/meta` from one browser. Batch 2 was re-landed (`30b855f17`) with the first fix
below and ran clean.

## The two reads

| Endpoint | Cause (measured with the slow-build log lines) | Fix |
|---|---|---|
| `/api/scatter/universes` | `list_user_watchlists(user_id)` shipped every symbol of every list; on the admin account that includes the prebuilt index lists (~4,700 rows). Then `themes=9.2s`: `get_all_themes()` merges every owner and engine membership for a list of names. | `include_items=False` (`30b855f17`); `theme_db.get_theme_names()` (`c9278d6b3`) |
| `/api/screener/meta` | `filters=3.3s` of 4.1 s: distinct-value scans, list tokens and lift-ledger evidence rebuilt on every request | the member-independent filter list cached per snapshot vintage for 10 min (`c9278d6b3`) |

## Lessons

* Overlapping heavy reads from one admin browser were enough to tip a ~2 GB process. Time
  endpoints one at a time, and never in parallel against production.
* A hidden browser tab throttles timers, so in-page timeouts and waits there are unreliable;
  measure in a fresh tab or from the server log.
* `c9278d6b3`'s web build failed at Docker Hub (`python:3.12-slim-bookworm` metadata), not in
  code. `railway redeploy` refuses a failed deployment, and the master deploy gate refuses an
  empty commit (its secret scan needs a non-empty range), so a real change is the retry. This
  note is that change.

## 2026-12-28: `/api/screener/meta` again, and a stock left a night old

A restart at 03:25 ET cut the nightly Screener build. Two findings, both older than that night:

* **The names of the filters took up to 29.5 s.** Three minutes after the last row the table no longer counted as being
  written, no saved copy had its fingerprint, and the next member's request measured it: 0.2 s of work on a quiet process,
  69 s on one busy with its own start. Lists, answered by the follower processes, took 0.1 to 0.6 s in the same minutes.
  Now a request is served the last copy and the rows are measured behind it, once, by one process; the values a filter
  offers are in that copy; and the followers answer this read too (`api/services/screener/distribution.py`).
* **One stock kept the night before, after every interrupted build.** The pick-up counted the rows behind and asked for that
  many, while the builder takes the symbols it has never built first. VIX has no daily bars, so it is always one of those
  and it took the last stock's place (DIVO that night). The plan has a place for both now, and the log names what was
  skipped (`_snapshot_resume_plan` in `api/main.py`).

The rule both come from: **a request never does the work a job is there for, and a job counts what it will really be handed.**

The same day, the same rule, the other side of the Screener:

* **The Options lists took 32 to 51 s for the first member after a restart** (15:04Z, seven minutes after one; under 2 s once
  in place). The day's screen file (45 MB, 147 MB opened) and some 240 small files were fetched again by whoever asked first,
  and months of days ranked in Python on the request, by the leader only. Now one task in the jobs process keeps the newest
  two files, opened, and the rankings on the volume (`api/services/research/options_log_kept.py`); every web process reads
  them there, the followers too, and a restart fetches nothing while the log is unchanged. The task also reads the newest
  file through at every look: after a restart nothing of it is in memory, and the volume takes 2 to 4 s to hand it over.
  Lists over the whole market are about a fifth of the work they were (21 random questions on the real file, the same
  answers): what the file's contracts lack is counted once, and a contract's numbers are checked before its name. The
  ranking files are no longer held in memory: 260 MB less in the process that answers members.
  Live, at the restart of 19:10Z: the three lists answered at 36 s of uptime in 0.35 s or less, and in 0.45 s at most in
  the four minutes after it.
* **The open interest change said "computing" once after every restart**, and once more for each new session, and the page
  asked again five seconds later. Its two files are the ones kept above, so the pair takes milliseconds: the request waits
  for it (`oi_change.KEPT_WAIT_S`), and still never for a download.
