# RULING-0927 r1 (Q-D1, Q-D2, Q-D4, Q-D5) and C45 (Q-C45b): what TradingView does

Date: 2026-12-10, 07:56-08:15 CT (pre-market). Base: origin/master `3b9ad64d03`. Evidence only: no engine code changed.

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, launched with `--channel chrome`
  (the bundled Chromium 145 exits at once on this profile, which the installed Chrome 158 last opened), rig layout
  `B8PyGuX3` ("UCT CAPTURE RIG EXTENDED - no studies"). Signed in (`/chart/B8PyGuX3/` answered 200); no sign-in was needed.
- `batch_capture.py --self-check`: 17/17 PASS. `recon` before and after both runs: AMEX:SPY 1D, `studies: []`.
- Route: `batch_capture.py run --channel chrome --manifest <scratch manifest>` with per-row `symbol` / `tf`; rows from
  `evidence_engine.py manifest --only <queue target>` (Q-D1, Q-D2) plus hand-added rows in the same format for the
  probes whose queue row names no chart (their header says AMEX:SPY 1D). Throttle 30 s (default). Every result's
  `cleanup.ok` is true; the driver clicked only `Create new > Indicator` and `Add to chart` on an "Untitled script".
- Each capture was assembled and verified by `verify_capture.mjs`, then its compiled script redacted by
  `redact_capture.mjs` and re-verified: 5/5 PASS, `--check` 0 in the clear.
- `vw-input-time-zones.pine` and `vw-input-time-forms.pine` did not compile as a whole, so (as the probes ask) the rows
  were split into new probe files and each part captured separately: `-zones-str`, `-zones-tzarg`, `-forms-str`,
  `-forms-tzarg`, `-forms-ms`. The batch result files of every non-capture are in `batch-results/`.

TradingView's compile message reaches the model un-interpolated:
`Cannot call "{funId}" with argument "{argDisplayName}"="{argUserFriendlyRepresentation}". An argument of
"{argumentType}" type was used but a "{currentTypeDocStr}" {typePostfix} is expected.` (status type 3). The split
pins it to the one row each failing probe holds.

## Answers

| question | TradingView's answer | witness |
|---|---|---|
| Q-D1 no zone / ISO date | **GMT+0**, not the exchange zone. `"20 Feb 2020"` = 1582156800000 (00:00Z); `"20 Feb 2020 15:30"` = 1582212600000 (15:30Z, not 15:30 ET); `"2020-02-20"` = 1582156800000. Same on 1D and 15 | `vw-input-time-default-spy-1d-2026-12-10.json`, `-spy-15-2026-12-10.json` |
| Q-D2 `GMT+10`, `+530` | `"01 Jan 2000 00:00:00 GMT+10"` = 946648800000 (**UTC+10**: the natural sign, not `Etc/GMT+10`); `"01 Jan 2000 00:00 +530"` = 946665000000 (UTC+05:30). Both equal our parser's expected values | `vw-input-time-zones-str-spy-1d-2026-12-10.json` |
| Q-D2 tz argument `timestamp("UTC+5:30", 2000, 1, 1, 0, 0)` | **does not compile** as an `input.time` default (the type error above) | `batch-results/vw-input-time-zones-tzarg-spy-d.json` |
| Q-D4 ISO date-time `"2022-05-18T00:00:00"` | 19130 days = 1652832000000 (**GMT+0**) | `vw-input-time-forms-str-spy-1d-2026-12-10.json` |
| Q-D4 seconds `"18 May 2022 00:00:00 +0000"` | 19130 (= the T16 form) | same |
| Q-D4 `"18 May 2022 00:00 +0530"` | 1652812200000 (2022-05-17 18:30Z, UTC+05:30) | same |
| Q-D4 `"18 May 2022 00:00 GMT-5"` | 1652850000000 (2022-05-18 05:00Z: **UTC-5**, natural sign) | same |
| Q-D4 tz argument `timestamp("UTC", 2022, 5, 18, 0, 0)` | **does not compile** as an `input.time` default | `batch-results/vw-input-time-forms-tzarg-spy-d.json` |
| Q-D4 literal ms `1652832000000` | **compiles**, reads 1652832000000 (19130 days) | `vw-input-time-forms-ms-spy-1d-2026-12-10.json` |
| Q-D5 `confirm = true` | **No study is created when `Add to chart` is pressed**: the chart model held no new study afterwards (the batch's post-add check, `INCONCLUSIVE: Add to chart was clicked and no study appeared`). The default is NOT run on its own; TradingView waits for the member to pick. The picked value itself was not captured (picking a bar is a chart click the driver does not make) | `batch-results/vw-input-time-confirm-spy-d.json` |
| Q-C45b type words as names | **All eight compile and draw** (`float`, `int`, `bool`, `string`, `line`, `label`, `box`, `table`), and `color` (control, plus reassignment). Last bar 2026-10-02: W02 `float = close*2` 1539.28, W03 `int` 3, W04 `bool` 0, W05 `str.length(string)` 1, W06 `line = high-low` 5.505, W07 `label = close-open` -0.94, W08 `box = hl2` 769.8975, W09 `table = ohlc4` 770.00375, W01 `color.r(color)` 242, W10 `color.t` 50. Already captured 2026-10-02 from the CURRENT probe (source sha `eaa5f358…`), so not re-taken | `tests/fixtures/vendor/harness/vw-type-word-names-spy-1d-2026-10-02.json` (committed in `6418290b25`) |

Every value above is constant on every bar of its capture (8524 daily bars; 20528 15-minute bars), and TradingView's
own `metaInfo().inputs[].defval` carries the same folded millisecond value for each input.

## What this witnesses, for the engine owner (not done here)

- `input.time` default forms now witnessed (served by TradingView, value known): `"D MMM YYYY"` (no time, no zone),
  `"D MMM YYYY hh:mm"` (no zone), `"YYYY-MM-DD"`, `"YYYY-MM-DDThh:mm:ss"` - all **GMT+0**; `"... hh:mm:ss +0000"`;
  `"... +0530"` and `"... +530"` (short offset); `"... GMT+10"` / `"... GMT-5"` (natural sign: GMT+N = UTC+N); a
  literal millisecond count. Still refused with a witness: `timestamp(<tz>, y, m, d, h, m)` (TradingView does not
  compile it as an `input.time` default). Unchanged / not asked: `timestamp(y, m, d)` without tz, named zones.
- `confirm = true`: TradingView does not add the study until a time is picked. **Owner product decision**: whether
  our door serves such a script at its default (TradingView never does), asks for a pick, or stays refused.
- Type words: `TYPE_WORDS_BINDABLE` (`ast/pine.js`) holds only `color`; the 2026-10-02 capture witnesses all eight
  other words compiling as variable names.
- Not covered: Q-D3 (`vw-input-time-member.pine`, a member value set in the dialog), which needs typing into the
  study's settings dialog.
