# builtin5: the 2026-12-07 built-in parity entries, against TradingView (tier c)

2026-12-08. Entries in `api/data/named_indicators.json`. Tier (c): TradingView's OWN built-ins, captured and compared bar by bar.

**Method.** Each built-in was added from TradingView's Indicators dialog (its standard library, `STD;` ids) to the UCT
capture rig layout at its DEFAULT inputs, captured with `tools/vendor_harness/tv_capture.js` (every capture re-verified
by `verify_capture.mjs`, VERDICT PASS), and removed. Two daily charts: AMEX:SPY (8,523 bars, from 1993-01-29) and
NYSE:RDDT (682 bars, from its listing). The forming bar is dropped. `grade_builtin5.py` runs each entry's tree through
the server's evaluator on the captured bars; a bar is equal within one part in a billion. The captures are vendor
data and are **not** in this repository (run `builtin5-2026-12-08` on the capturing machine).

**Defaults read back from TradingView** (each equals the entry's): BBTrend 20 / 50 / 2; PVO 12 / 26 / 9, EMA and EMA;
SMI ergodic indicator and oscillator 20 / 5 / 5; Median hl2 / 3, ATR 14 x 2; Aroon oscillator 14; Klinger has no
length inputs (34 / 55 / 13 fixed in the script).

| entry | TradingView built-in | SPY | RDDT | grade |
|---|---|---|---|---|
| Klinger Oscillator (KVO, signal) | Klinger oscillator | 8,468 / 8,456 all | 627 / 615 all | EQUAL |
| BBTrend | BBTrend | 8,473 all | 632 all | EQUAL |
| Percentage Volume Oscillator (PVO, signal, histogram) | Percentage volume oscillator | 8,497 / 8,489 / 8,489 all | 656 / 648 / 648 all | EQUAL |
| SMI Ergodic Indicator (SMI, signal) | SMI ergodic indicator | 8,498 / 8,494 all | 657 / 653 all | EQUAL |
| SMI Ergodic Oscillator | SMI ergodic oscillator | 8,494 all | 653 all | EQUAL |
| Median ATR Bands, version 2 (median, upper, lower, median EMA) | Median | 8,520 / 8,509 / 8,509 / 8,518 all | 679 / 668 / 668 / 677 all | EQUAL |
| Aroon, oscillator line at length 14 | Aroon oscillator | 8,508 all | 667 all | EQUAL |

### The Median's bands: version 1 DIVERGED

Version 1 wrote the true range as `max(high - low, |high - close[1]|, |low - close[1]|)`, empty on the first bar (no
prior close). TradingView's Median uses `ta.atr`, which is `ta.rma(ta.tr(true))`: the first bar's true range is
high - low, so the ATR seeds one bar earlier. Version 1's bands differed on bars 14 to about 200 of both charts (SPY
8,327 of 8,508 equal; RDDT 463 of 667), converging. Version 2 writes `nz(close[1], high)` / `nz(close[1], low)`, which
makes the first bar's true range high - low, and is equal on every bar. `tests/test_median_atr_bands_tv_seed.py` holds
the seed; mutant MB-1 (`ci/mutants/median-atr-bands-tv-seed.json`).
