# Q-S1b: the //@version=4 margin default, across declaration shapes (2026-12-10)

Base: origin/master `4a7358d711`. Evidence only: no engine code changed, nothing pinned (B-V4-MARGIN0 widening is the
engine owner's step).

## How it was taken

- Rig: `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`, rig layout `B8PyGuX3`, NYSE:RDDT 1D from
  the 2024-03-21 listing. `batch_capture.py run`, default 30 s throttle, 11/11 CAPTURED, every `cleanup.ok` true,
  `studies: []` before and after. gradeMethod `a`, report read at `_reportData` (`status: ok` on all 11).
- The answer is the capture's own Properties read-back (`provenance.strategySettings.properties`, the strategy
  input list of the chart model): nothing was typed, changed or saved in a dialog.
- Redacted (`redact_capture.mjs`) and re-verified (`verify_capture.mjs` PASS 11/11).
- ⚠️ After the batch the rig layout's fresh load read NYSE:RDDT 1D (0 studies) instead of AMEX:SPY 1D: the symbol
  change autosaved and the restore did not. Not repaired here (a repair is a save); later batches restore to what
  they find.

## Answers: every v4 shape with no margin argument reads back Margin Long 0 and Margin Short 0

| capture | `strategy()` arguments beyond `title`, `overlay=false` | Margin Long / Short |
|---|---|---|
| `s1b-v4-margin-g1-rddt-1d-2026-12-10` | `commission_type=percent, commission_value=0.1` | 0 / 0 |
| `s1b-v4-margin-g2-…` | `initial_capital=50000, currency=currency.EUR` | 0 / 0 |
| `s1b-v4-margin-g3-…` | `pyramiding=3, default_qty_type=percent_of_equity, default_qty_value=10` | 0 / 0 |
| `s1b-v4-margin-g4-…` | `calc_on_every_tick=true, process_orders_on_close=true` | 0 / 0 |
| `s1b-v4-margin-g5-…` | `shorttitle, default_qty_type=cash, default_qty_value=5000` | 0 / 0 |
| `s1b-v4-margin-g6-…` | `shorttitle, initial_capital=25000, currency=USD, pyramiding=2, commission cash_per_order 1, fixed 3, calc_on_every_tick=false, process_orders_on_close=true, slippage=2` | 0 / 0 |
| `s1b-v4-margin-g7-…` | `precision=2, max_bars_back=500, close_entries_rule="ANY"` | 0 / 0 |
| `s1b-v4-margin-g8-…` | `backtest_fill_limits_assumption=1, calc_on_order_fills=true` | 0 / 0 |
| `w9-q-s1b-v4-shape-c-…` (queued probe) | `pyramiding=5, commission_value=0.08` | 0 / 0 |
| `w9-q-s1b-v4-shape-d-…` (queued probe) | `shorttitle, pyramiding=1, currency=NONE, initial_capital=100000, percent_of_equity 100` | 0 / 0 |
| `w9-q-s1b-v4-shape-e-…` (queued probe) | `shorttitle, percent_of_equity 50` | 0 / 0 |

With the committed `w9-q-s1b-defaults-v4`, `w9-q-s1a-size-v4` (title + overlay) and `w9-q-s1b-v4-shape-a/-b`
(2026-11-17), that is **16 v4 declaration shapes, all 0 / 0**. Every other read-back equals what the source states
(capital, currency, pyramiding, qty type/value, commission, process_orders_on_close, calc_on_every_tick, close
entries rule), so the declaration was read, and the margin stays 0 regardless. Supports a general rule: a v4
`strategy()` that states no `margin_long` / `margin_short` runs at margin 0, whatever else it states (the v4
reference's "The default is 100" is not what TradingView runs). For comparison v5 reads 0 / 0 and v6 100 / 100
(`w9-q-s1b-defaults-v5/-v6`).

Not covered: a v4 strategy that states only ONE of the two margins (is the other 0 or 100?).

## Today's grade (committed verdict files, `strategyGrading.test.js` U14 (c))

- `w9-q-s1b-v4-shape-c/-d/-e`, `s1b-v4-margin-g1/-g3/-g4/-g5`: EXPECTED-REFUSAL step 1 (`runtime:strategy-unsettled`,
  D12: a v4 shape other than title + overlay with no margin). These are the rows the read-back above would unlock.
- `s1b-v4-margin-g2/-g6/-g7/-g8`: DIVERGE step 1, `runtime:strategy-option`: our run refuses an option these probes
  state (currency EUR / slippage / close_entries_rule / backtest_fill_limits_assumption, calc_on_order_fills),
  not the margin.
