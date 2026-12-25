# Arming the series-start rule (`BARS_SERIES_START`)

The rule states a reused ticker's series start (`series_start {own, from}` beside every intraday word, with
`series_start_term`), so a device never shows an earlier company's bars under today's company. Server:
`api/services/bars_series_start.py` (its module doc is the design). Client: `app/src/data/barStore/`. Table:
`api/data/bars_series_start.json`, written by `tools/history_lake/series_start.py`.

Unset (`dry`) it serves nothing new: the same answers as before, plus a `series_start` key in `/api/health`.

## "Ship" means three services, and the worker is deployed BY HAND

A change ships when it is merged to master and promoted to production. web and bars-api deploy on promotion.
**The worker does NOT auto-deploy**, and it builds the device packs: a worker on an older commit serves an older table
version, so an older term, than bars-api and web.

After EVERY ship in this runbook (the preconditions, step 5.2, step 5.4), deploy the worker at the same commit:

    railway deployment list --service worker --json        # meta.commitHash: the worker's commit now
    railway api 'mutation($s:String!,$e:String!,$c:String!){serviceInstanceDeployV2(serviceId:$s,environmentId:$e,commitSha:$c)}' --var s=<worker service id> --var e=<production environment id> --variables '{"c":"<sha>"}'

The two ids come from `railway status --json` (not secrets, but not written here). Check first that no base
snapshot is building on the worker. Then confirm with the probe below that the worker's `version` matches bars-api
and web.

## Reading every service's answer: `tools/series_start_health.py`

`/api/health` of bars-api, worker and web carries `series_start`:
`switch, mode, term, high_water, hw_file, hw_state, floor, version, rolled_back, hw_path, hw_on_volume, pid`.

- Each answer is ONE process's view. The processes per service: **bars-api** `BARS_API_WORKERS` (14 in production),
  **web** `WEB_WORKERS` (4), **worker** 1.
- `high_water` is the term the PROCESS holds; `hw_file` is the term the FILE holds, read now. They must be equal.
- `hw_state`: `ok`; `corrupt` (the file was read and holds no valid term: that process serves `0` at 2v+1);
  `unread` (an OS error: the process keeps the term it knew and retries every 5 s). Each process re-reads the file
  every 60 s, never forgets a higher term, and writes the file again when it is behind, so a service's processes
  converge upward within a minute.

Run the probe inside each service's pod (Git Bash; it reaches the pod's own server, so no domain, Cloudflare or
login is involved, and it never imports the app, so it cannot touch the high-water):

    MSYS_NO_PATHCONV=1 railway ssh --service bars-api -- sh -c 'cd /app; timeout 120 /opt/venv/bin/python tools/series_start_health.py'
    MSYS_NO_PATHCONV=1 railway ssh --service worker -- sh -c 'cd /app; timeout 120 /opt/venv/bin/python tools/series_start_health.py'
    MSYS_NO_PATHCONV=1 railway ssh --service web -- sh -c 'cd /app; timeout 120 /opt/venv/bin/python tools/series_start_health.py'

It calls health until every expected process has answered, prints one line per process and a verdict: exit 0
`AGREE`, 1 `SPLIT`, 2 `INCOMPLETE` (run it again; a process that never answers is a finding). **The three services
must also agree with EACH OTHER**: a device keeps ONE term for all of them, and a split is sticky on devices for the
page's life.

## Arming (five steps)

Before you start: #5884, #5949 and #6020 are live on all three services (the worker deployed by hand, above), and
members run that client build. Publish the lake with `LAKE_IDENTITY_PROVEN=1`, wait a day, and read a day of
bars-api `[series-start] (dry)` lines.

1. **Pre-check.** The probe on all three services, each `AGREE`, and the same on all three: `mode dry`,
   `term None`, `version 2`, `high_water 0`, `hw_file None`, `hw_state ok`, `floor 0`, `hw_on_volume True`.
   **Stop if any service is off a volume** (its high-water would die at the next deploy).
2. **Arm.** Set `BARS_SERIES_START=1` on all three. A Railway variable set only STAGES the change, so redeploy or
   restart all three **back to back**. Prefer outside market hours: a switch restarts bars-api, and a bars-api
   restart in market hours overloaded web on 2026-12-22.
3. **Post-check.** The probe on all three, each `AGREE`: `mode 1`, `term 4`, `high_water 4`, `hw_file 4`. Then
   spot-check:
   - a table symbol's 15m contract has `series_start {own, from}` and `series_start_term 4`;
   - a non-table symbol's contract has `series_start null` and `series_start_term 4`.
   **Any difference: roll back (step 5) and stop.**
4. **Watch for 30 minutes.** Each ERROR line, and what to do:

   | line | what it means | action |
   |---|---|---|
   | `... below ... already served` | a service's computed term is under its high-water: it serves `0` | a switch or table out of order: probe all three, then step 5 |
   | `present but unreadable: FAIL CLOSED` | the file holds no valid term: that service serves `0` at 2v+1 | it rewrites the file itself; re-arm needs step 5 |
   | `cannot be read` | an OS error on the volume: the process keeps its term and retries every 5 s | check the volume (`railway volume list`); if it persists past a minute, roll back (step 5) |
   | `cannot keep the high-water` | a write failed: the process holds the term, the file does not (`hw_file` below `high_water`) | fix the volume, then restart that service: it writes the file again at its next re-read |
   | `NOT on a mounted volume` | the file dies at the next deploy | mount the volume at DATA_DIR before anything else ships; set the knob (below) if it was lost |
   | `BARS_SERIES_START_HW_MIN=... is above 2 x version + 1` | a knob typo, held at 2v+1 | remove or correct the knob, read the term from the probe |

5. **Rollback, then re-arm, in this order** (the probe on all three after every step; deploy the worker by hand after
   every ship):
   1. set `0` on all three and redeploy; check `term 5` on all three;
   2. ship `python tools/history_lake/series_start.py rolled-back` (records version v as rolled back);
   3. set `1` on all three; it is still served as `0` at term 5 (version v is listed), with a warning;
   4. ship `table --next-version`: term 6, armed again.

## Never

- **Never ship a table version bump while the switch is `0`**: 2(v+1)+1 then sits above the re-armed 2(v+1), and
  the high-water serves it as `0` again (one more version spent). The table tool says so when it forces a bump.
- **Never set the switch in a pod shell** (`railway ssh`, a one-off): any read there writes that service's
  high-water for good. The probe above is safe: it only speaks HTTP to the running server.
- Never lower or delete a high-water file by hand.
- **Never take the witness check for an identity check** (2026-12-23, QQQ). `publish.refuse_lost_history` compares
  only five witnesses (SPY, QQQ, AAPL, MSFT, META). The identity net is the LIQUID-NAME RULE (identity.py, under
  `LAKE_IDENTITY_PROVEN=1`): a HOLDER / DARK cut of a top-1,000 symbol by dollar volume (the newest 5 raw minute
  files) without a reviewed `"verdict": "cut"` OF ITS GAP (the keep entry's `asof` = the last bar before the run) in
  `tools/history_lake/same_company_keep.json` is SKIPPED: the symbol keeps its history, the rest publishes, and the
  log names it on one line (`identity: N unreviewed cut(s) of liquid symbols ... SKIPPED`). Review it, add the
  verdict (or a KEEP), ship. The table (`series_start.py table --liquid-raw D:/uct-history/raw`) leaves the same
  symbols out. Below the top 1,000, read the `identity: N symbols ...` line against the table.
- **Both lake writers apply ONE plan** (review of #6233, F5): the PC's daily.py writes its mode and liquid ranking to
  `ref/identity.json` and to lake_state (`state/identity.json`); `cloud_daily.py` applies `publish.proven_plans` from
  that reference (its own environment never chooses; no reference = dry). Never arm PROVEN on a PC running code older
  than this, or the cloud runner would publish the dry plan over it.
- **Never regenerate the table over a local index a refused PROVEN publish wrote** (2026-12-23 11:20 CT). The table
  now REFUSES an index carrying a HOLDER / DARK cut a KEEP of an earlier gap releases, or a liquid cut no verdict
  covers. Regenerate after the next clean daily run.
- **The recovery knob `BARS_SERIES_START_HW_MIN` is a ratchet.** It is for a lost or new volume only: set it to the
  highest `series_start_term` any service answered, **read from a probe or a contract, never typed from memory**.
  The term served from it is written to the file for good: removing the knob does not undo it. The code holds the
  knob at 2 x version + 1 (no device can hold more), so a typo costs at most one version, not the rule. Remove it
  once `hw_file` shows the term on all three services.

## Budget

The term is 2 x version (+1 rolled back), up to version 49. Each rollback and each forced bump spends one version.
The table tool forces the next version when a symbol leaves the table or a start moves earlier; a symbol that leaves
stays in `retired`, so its history term never falls. If version 49 is rolled back, the rule stays at `0` for good.
