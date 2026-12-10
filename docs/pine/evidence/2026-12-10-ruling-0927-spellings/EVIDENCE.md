# RULING-0927 follow-up: the remaining `input.time` default spellings, as TradingView reads them

Date: 2026-12-10 (afternoon CT). Base: origin/master `cf4dcddbf7`. Evidence only: no engine code changed.
Follows `docs/pine/evidence/2026-12-10-ruling-0927-c45-captures/EVIDENCE.md` (PR #4576) and uses the same route.

## How it was taken

- Rig: the session-owned profile `%LOCALAPPDATA%\uct-capture-profile\tradingview`, launched with `--channel chrome`,
  rig layout `B8PyGuX3` ("UCT CAPTURE RIG EXTENDED - no studies"). Already signed in (`/chart/B8PyGuX3/` answered
  200); no sign-in was needed.
- `batch_capture.py --self-check`: 17/17 PASS. `recon` before: AMEX:SPY 1D, `studies: []`.
- Route: `batch_capture.py run --channel chrome --manifest <scratch manifest>` (rows in the `evidence_engine.py
  manifest` format, `symbol` AMEX:SPY, `tf` 1D and 15), default 30 s throttle. Every result's `cleanup.ok` is true; the
  driver clicked only `Create new > Indicator` and `Add to chart` on an "Untitled script".
- Probes (new, ours): one spelling GROUP per file, each row's default plotted in raw milliseconds next to the T16 control
  `"18 May 2022 00:00 +0000"` (1652832000000) and `bar_index`:
  `vw-input-time-spell-negoff.pine`, `-isospace.pine`, `-isooff-sec.pine`, `-isooff-nosec.pine`.
  Both ISO-offset group files failed to compile as a whole (`timestamp(s): unrecognized datetime format`), so each
  row was split into its own file (`-isooff-o01` ... `-o06`) and captured separately.
- Each capture was assembled and verified by `verify_capture.mjs`, redacted by `redact_capture.mjs`, and verified
  again: 12/12 PASS, `redact_capture.mjs --check` 0 in the clear. The batch result files of every non-capture are in
  `batch-results/`.
- Rig state: both runs ended with the batch's fresh load reading `studies: []` on AMEX:SPY but at resolution **15**
  (the 15-minute adds were autosaved with the resolution; the batch's restore is not saved). Each time the rig was
  put back with the guarded `batch_capture.py repair --symbol AMEX:SPY --tf 1D` (no study to remove), and its fresh
  load read AMEX:SPY 1D, `studies: []`. 0 studies before and after throughout.

## Answers (AMEX:SPY 1D and 15 read the same value on every bar; `metaInfo().inputs[].defval` agrees)

| row | default string | TradingView's reading (ms) | meaning |
|---|---|---|---|
| N01 | `"18 May 2022 00:00 -0400"` | 1652846400000 | 2022-05-18 04:00Z: **UTC-04:00** |
| N02 | `"18 May 2022 00:00 -400"` | 1652846400000 | UTC-04:00 (short offset, like `+530`) |
| N03 | `"18 May 2022 00:00 -0530"` | 1652851800000 | 05:30Z: UTC-05:30 |
| N04 | `"18 May 2022 00:00:00 -0400"` | 1652846400000 | UTC-04:00 with seconds |
| S01 | `"2022-05-18 09:30"` | 1652866200000 | 09:30Z: space-separated, no zone = **GMT+0** |
| S02 | `"2022-05-18 09:30:15"` | 1652866215000 | 09:30:15Z: seconds kept, GMT+0 |
| S03 | `"2022-05-18T09:30"` | 1652866200000 | `T`, no seconds, no zone = GMT+0 |
| O01 | `"2022-05-18T09:30:15-04:00"` | 1652880615000 | 13:30:15Z: UTC-04:00 |
| O02 | `"2022-05-18T09:30:15+05:30"` | 1652846415000 | 04:00:15Z: UTC+05:30 |
| O03 | `"2022-05-18T09:30:15Z"` | **does not compile**: `Compilation error: timestamp(s): unrecognized datetime format` | the `Z` suffix is refused |
| O04 | `"2022-05-18T09:30-04:00"` | 1652880600000 | 13:30Z: UTC-04:00, no seconds |
| O05 | `"2022-05-18T09:30+05:30"` | 1652846400000 | 04:00Z: UTC+05:30, no seconds |
| O06 | `"2022-05-18T09:30Z"` | **does not compile** (same message) | the `Z` suffix is refused |

Every served value equals the natural reading written in its probe header. Witnesses:
`tests/fixtures/vendor/harness/vw-input-time-spell-{negoff,isospace}-spy-{1d,15}-2026-12-10.json` and
`vw-input-time-spell-isooff-o0{1,2,4,5}-spy-{1d,15}-2026-12-10.json`; refusals in
`batch-results/vw-input-time-spell-isooff-{o03,o06,sec,nosec}-spy-{d,15}.json` (status type 3, both charts).

## Q-D5b (what a `confirm = true` pick hands the script): not taken

The earlier run showed `Add to chart` creates no study until a time is picked on the chart. Picking is a chart click
the driver does not make (it clicks only controls it can name), so this was skipped. It needs a hand-driven session.

## What this witnesses, for the engine owner (not done here)

- Served, value known: negative numeric offsets (`-0400`, short `-400`, `-0530`, with or without seconds); ISO date
  with a space and no zone (with or without seconds) and `T` without seconds, all **GMT+0**; ISO with a `+hh:mm` /
  `-hh:mm` offset, with or without seconds.
- Refused by TradingView with a witness: ISO with a `Z` suffix (`...T09:30:15Z`, `...T09:30Z`), a compile error, so
  a script using it does not run on TradingView either.
