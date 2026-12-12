# TradingView captures: `time(tf, session)` other-tf, `time()` DST zones, `ta.sar` (2026-12-10)

Evidence only. These captures were requested for the engine agent's probes (written in `census-causes`, committed
here verbatim; byte-identical to that worktree's files). No engine code changed and nothing was graded here.

## How it was taken

- Rig: `%LOCALAPPDATA%\uct-capture-profile\tradingview`, `--channel chrome`. `batch_capture.py run`, default 30 s
  throttle, 7/7 CAPTURED, every `cleanup.ok` true, every fresh-load verify `studies: []`.
- Extended hours OFF for the other-tf rows: run on the regular-hours rig layout `MyS1vKSg` (`--layout`, row
  `session: regular`, ids `-rth`; `symbol.session` reads `0930-1600` on all three). The other rows ran on
  `B8PyGuX3`.
- Redacted (`redact_capture.mjs`) and re-verified (`verify_capture.mjs` PASS 7/7).

| capture | chart | bars | first bar (UTC) | from the listing |
|---|---|---:|---|---|
| `vw-time-session-other-tf-spy-5-rth-2026-12-10` | AMEX:SPY 5, RTH | 20130 | 2025-12-01 | as deep as it loads |
| `vw-time-session-other-tf-spy-60-rth-2026-12-10` | AMEX:SPY 60, RTH | 20977 | 2015-01-02 | as deep as it loads |
| `vw-time-session-other-tf-spy-1d-rth-2026-12-10` | AMEX:SPY 1D, RTH | 8525 | 1993-01-29 | yes |
| `vw-ta-sar-spy-1d-2026-12-10` | AMEX:SPY 1D | 8525 | 1993-01-29 | yes (`startsAtBar0` asserted) |
| `vw-ta-sar-rddt-1d-2026-12-10` | NYSE:RDDT 1D | 684 | 2024-03-21 | yes (`startsAtBar0` asserted) |
| `vw-ta-sar-spy-15-2026-12-10` | AMEX:SPY 15 | 20572 | 2025-09-02 | as deep as it loads |
| `vw-time-session-dst-zones-btcusd-60-2026-12-10` | BITSTAMP:BTCUSD 60 | 25799 | 2024-01-01 | spans 2024-2026: every March / Oct-Nov (north) and April / October (south) change |

The 1D captures were taken less than 5 h after the 2026-12-10 close (the capture warns that TradingView may still
read `barstate.isconfirmed` 0 on the newest bar).
