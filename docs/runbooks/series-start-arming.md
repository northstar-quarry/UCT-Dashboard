# Arming the series-start rule (`BARS_SERIES_START`)

The rule states a reused ticker's series start (`series_start {own, from}` beside every intraday word, with
`series_start_term`), so a device never shows an earlier company's bars under today's company. Server:
`api/services/bars_series_start.py` (its module doc is the design). Client: `app/src/data/barStore/`. Table:
`api/data/bars_series_start.json`, written by `tools/history_lake/series_start.py`.

Unset (`dry`) it serves nothing new: the same answers as before, plus a `series_start` key in `/api/health`.

## What every service reports

`/api/health` of **bars-api, worker and web** carries `series_start`:
`switch, mode, term, high_water, floor, hw_state, version, rolled_back, hw_path, hw_on_volume, pid`.

- Each answer is ONE process's view (`pid`). bars-api runs 14 processes and web runs 4, so **sample several
  answers per service** (repeat the request until you have seen at least 3 pids).
- A device keeps ONE term for all services, so all three services and all their processes **must agree** on `mode`,
  `term` and `high_water`. A split is sticky on devices for the page's life.
- `hw_state` is `ok`, `corrupt` (the file was read and holds no valid term: that process serves `0` at 2v+1) or
  `unread` (an OS error: the process keeps the term it knew and retries every 5 s). Each process re-reads the file
  every 60 s and never forgets a higher term, so a service's processes converge **upward** within a minute.

## Arming (five steps)

Before you start: #5884 and #5949 are live, and members run that client build. Publish the lake with
`LAKE_IDENTITY_PROVEN=1`, wait a day, and read a day of bars-api `[series-start] (dry)` lines.

1. **Pre-check.** On bars-api, worker and web, sampling several processes each, `series_start` must read:
   `mode "dry"`, `term null`, `version 2`, `rolled_back []`, `high_water 0`, `floor 0`, `hw_state "ok"`,
   `hw_on_volume true`. **Stop if any service is off a volume** (its high-water would die at the next deploy).
2. **Arm.** Set `BARS_SERIES_START=1` on all three. A Railway variable set only STAGES the change, so redeploy or
   restart all three **back to back**. Prefer outside market hours: a switch restarts bars-api, and a bars-api
   restart in market hours overloaded web on 2026-12-22.
3. **Post-check.** All three, several processes each: `mode "1"`, `term 4`, `high_water 4`. Then spot-check:
   - a table symbol's 15m contract has `series_start {own, from}` and `series_start_term 4`;
   - a non-table symbol's contract has `series_start null` and `series_start_term 4`.
   **Any difference: set `0` on all three, redeploy, and stop.**
4. **Watch for 30 minutes.** None of these ERROR lines may appear:
   - `[series-start] ... below ... already served`;
   - `present but unreadable` or `cannot be read`;
   - `NOT on a mounted volume`;
   - `cannot keep the high-water`.
5. **Rollback, then re-arm, in this order** (run the three-service compare after every step):
   1. set `0` on all three and redeploy; check `term 5` on all three;
   2. ship `python tools/history_lake/series_start.py rolled-back` (records version v as rolled back);
   3. set `1` on all three; it is still served as `0` at term 5 (version v is listed), with a warning;
   4. ship `table --next-version`: term 6, armed again.

## Never

- **Never ship a table version bump while the switch is `0`**: 2(v+1)+1 then sits above the re-armed 2(v+1), and
  the high-water serves it as `0` again (one more version spent). The table tool says so when it forces a bump.
- **Never set the switch in a pod shell** (`railway ssh`, a one-off): any read there writes that service's
  high-water for good.
- Never lower or delete a high-water file by hand. To recover a lost or new volume, set
  `BARS_SERIES_START_HW_MIN` to the highest `series_start_term` any service ever answered. The term served from
  it is written to the file, so the knob can be removed once `high_water` shows it on all three services.

## Budget

The term is 2 x version (+1 rolled back), up to version 49. Each rollback and each forced bump spends one version.
The table tool forces the next version when a symbol leaves the table or a start moves earlier; a symbol that leaves
stays in `retired`, so its history term never falls. If version 49 is rolled back, the rule stays at `0` for good.
