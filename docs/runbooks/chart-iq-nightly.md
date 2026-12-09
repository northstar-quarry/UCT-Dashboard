# Chart IQ v6 nightly pack: install, verify, roll back

Roadmap item 5. One file a night: every stock's latest-session v6 read plus the state table (one compact row per ticker
per session, with history). The web pod answers a latest-session v6 ask from it in one lookup, and items 6-8 (the "at a
trigger" list, "what changed overnight", state alerts) read its state table through `api/services/chart_iq/state.py`.

| piece | where |
|---|---|
| builder | `tools/chart_iq_nightly_v6.py` (the BUILD PC, never the pod) |
| pack store, R2 install, freshness alert | `api/services/chart_iq/pack_v6.py` |
| state rows + read API | `api/services/chart_iq/state.py` |
| route | `api/routers/chart_iq.py` (v6, no `date`: pack first, live fallback) |
| pod jobs | `api/main.py::register_chart_iq_pack_jobs` (one 15-min sync job shared with v4; the v6 behind check rides it: 02:00 ET Tue-Sat, 08:15 ET Mon-Fri) |
| flag | `CHART_IQ_V6_PACK_ENABLED` on `web` (`docs/feature_flags.json`) |
| R2 | `chart_iq_v6/<ts>.db.gz`, `chart_iq_v6/latest_day.txt`, `chart_iq_v6/latest.txt` (pointer, written last); newest 5 kept |

## The build PC

Production scheduled tasks run on the NEW PC (moved 2026-12-06). The OLD PC must not run this on a schedule: it is for dry
runs only. Never create the scheduled task below on the old PC.

What the build needs on that PC:

1. A full checkout of the dashboard repo at `origin/master` (not a sparse one: the context strip reads
   `api/services/screener/*` and `api/services/groups.py`). Keep it on `master`; the pack carries the engine `VERSION` it was
   built with and the site serves a packed read only when that equals the version it runs, so a checkout behind the deploy
   ships reads the site ignores (the behind alert names this).
2. Local stores under one data dir (default `C:\data`): `bars.db` (the nightly bars sync keeps it current),
   `industry_map.db`, `screener.db` (RS ratings), `calendar_dates.db` (earnings). Opened read-only.
3. `uct-clips\tools\heavy_lock.py` (the one-heavy-job lock). The builder takes it SHARED (a build has no timing to spoil).
   Different path: `--heavy-lock <path>` or `HEAVY_LOCK_PY`.
4. `DATA_SYNC_ENDPOINT_URL`, `DATA_SYNC_ACCESS_KEY`, `DATA_SYNC_SECRET_KEY`, `DATA_SYNC_BUCKET` in the user environment
   (the same ones the bars and brain packs use). Python with `boto3`.

Work dir: `%USERPROFILE%\.uct\chart_iq_v6\` holds `state_master.db` (the full state history, `--keep-history` 260
sessions), `last_run.json` (the last build's numbers) and `last_upload.json` (the last shipped session + version). On a new
PC with no master, the first `--upload` run seeds it from the published pack's history.

### Dry run first (nothing uploaded, the master untouched)

```bat
cd C:\path\to\uct-dashboard
python tools\chart_iq_nightly_v6.py --limit 50
```

It prints a JSON report (`ok`, `errors`, `seconds`, `per_chart_s`, `db_mb`, `gz_mb`, `body_kb_avg`, `top_errors`) and the
path of the pack it built. A dry run never uploads, even with credentials set.

### Install the schedule (NEW PC only)

Time: after the bars sync. The bars sync lands the day file in the evening (the "UCT Ledger Bars Retry" job runs 23:30 CT
Mon-Fri and 06:00 CT Tue-Sat). Run the pack at 23:50 CT Mon-Fri, and again at 06:20 CT Tue-Sat as the catch-up (it skips
itself when that session and engine version already shipped: `last_upload.json`).

Run this once, in a terminal on the NEW PC (edit the two paths first):

```bat
schtasks /Create /TN "UCT Chart IQ v6 Pack" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 23:50 /F ^
  /TR "cmd /c cd /d %USERPROFILE%\uct-dashboard && python tools\chart_iq_nightly_v6.py --upload >> %USERPROFILE%\.uct\chart_iq_v6\nightly.log 2>&1"
schtasks /Create /TN "UCT Chart IQ v6 Pack Retry" /SC WEEKLY /D TUE,WED,THU,FRI,SAT /ST 06:20 /F ^
  /TR "cmd /c cd /d %USERPROFILE%\uct-dashboard && python tools\chart_iq_nightly_v6.py --upload >> %USERPROFILE%\.uct\chart_iq_v6\nightly.log 2>&1"
```

(Create `%USERPROFILE%\.uct\chart_iq_v6\` first. If the other UCT tasks launch through `run_hidden.vbs` to avoid a console
window, point these at it the same way.) The first scheduled run takes ~15-25 minutes for ~4.5k names at 4 processes
(see the dry-run numbers); rerun by hand with `--force` to rebuild a session that already shipped.

Then arm the pod, once the first upload is in R2:

```sh
railway variables --service web --set CHART_IQ_V6_PACK_ENABLED=1
```

Confirm from the pod (a real boot: uptime reset) and the admin status below, not from `--kv`.

## Verify freshness

- From the build PC: `python tools\chart_iq_nightly_v6.py --check` prints the published `latest_day.txt` against the local
  bars' latest session and the engine version, and exits 1 when behind (`pack_v6.alert_text`, the same text the pod pages).
- From the site (admin): `GET /api/chart-iq/pack/status` carries a `v6` block: `pack_day`, `market_day`, `rows`, `version`,
  `serving_version`. Healthy = `pack_day >= market_day` and `version == serving_version`. `asks_by_day` counts `pack`
  hits against `live_latest`.
- The pod pages ops itself (`pack_v6.maybe_alert` on the 15-min sync tick: once after 02:00 ET Tue-Sat and once after
  08:15 ET Mon-Fri, i.e. after the 23:50 CT build and the 06:20 CT catch-up) when the pack is behind the market or was built by
  another engine version. It reuses the v4 pack's behind report shape (`behind_report`), not a new monitor.
- Build-side numbers: `last_run.json` in the work dir; the task log `nightly.log`.

## Roll back

- Members off the pack at once: `railway variables --service web --set CHART_IQ_V6_PACK_ENABLED=0`. `pack_v6.get` reads the
  flag per call, so every v6 read computes live again; the pack file stays on disk and is never served while the flag is off.
  (A `variable delete` does NOT restart the pod: if you delete instead of setting 0, follow with
  `railway redeploy --service web --yes`.)
- A bad pack shipped: point R2 back at the previous one (`chart_iq_v6/latest.txt` = the previous `<ts>`, still kept: the
  builder keeps 5). The pod installs only a NEWER ts, so also delete `/data/chart_iq_pack_v6.r2ts` on the pod or set the flag
  to 0 until the next good build.
- Stop building: disable the two scheduled tasks on the NEW PC (`schtasks /Change /TN "UCT Chart IQ v6 Pack" /DISABLE`, same
  for the Retry). Do not delete `state_master.db`: it is the only full state history.

## What reads the state table (roadmap items 6 and 7)

No job and no schedule of their own: both are request-time reads of the installed pack's `state` table
(`api/services/chart_iq/daily.py`, routes in `api/routers/chart_iq_daily.py`). They answer `held: false` and empty
lists until `CHART_IQ_V6_PACK_ENABLED=1` and a pack is installed, and they keep Chart IQ's own gates
(`CHART_IQ_ENABLED`, `CHART_IQ_MEMBERS_ENABLED`).

- `GET /api/chart-iq/daily/setups?risk=1&kinds=pivot,gap,sr&mine=0`: names within 0.5 ATR of a live trigger (base
  pivot, key gap edge, structural S/R level; no trendline kind exists), tightest stop first, sized at the member's
  risk % (at most 2%, position at most 25%).
- `GET /api/chart-iq/daily/overnight?lines=5`: the member's watchlist + open positions, newest session vs the one
  before: lost support, pivot crossed, gap filled / tagged, trigger armed, new base (only once it is current two
  sessions running, so it needs three sessions in the table).
- `GET /api/chart-iq/daily/cells?tickers=A,B`: base + % to its trigger per name (for a watchlist "CIQ" column).

The member sees them in the chart's Chart IQ popover under "Tonight" (`ChartIqTonight.jsx`), fetched only when opened.
Rows written by a pack built before the `extra.bar` / `extra.sr_kind` fields existed still work: the gap-tagged check
falls back to the close, and an S/R level without a structural kind is never listed.
