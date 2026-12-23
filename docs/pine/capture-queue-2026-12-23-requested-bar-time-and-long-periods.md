# Capture queue: what a requested bar says about itself, and periods past the month, 2026-12-23

ANSWERED the same day, and served by engine 138. The scripts and every value are in the captures
(`tests/fixtures/vendor/harness/hist-check-{60,61,62,74,75}-*-2026-12-22.json`); every plot is held bar for bar by
`runtime/__tests__/requestPeriodCaptures.test.js`.

| id | question | answer |
|---|---|---|
| Q-RBT-1 | `time` and `time_close` of a requested weekly or monthly bar | 09:30 New York of the first session the calendar holds in the period, before the listing included, and the close of its last one (13:00 on a half day); the bar still forming gives its scheduled close. Another symbol's bars the same. |
| Q-RBT-2 | `barstate.isfirst` and `bar_index` of a requested bar | the first requested bar, and 0 there |
| Q-LONG-1 | `"3M"`, `"6M"`, `"12M"` | the calendar quarter, half and year (Q-REQ7 is answered too) |
| Q-LONG-2 | `"4D"`, `"5D"`, `"10D"`, `"2W"` | sessions of a calendar year counted from its first one, in fours, fives and tens; weeks of a year counted from its first Monday, in pairs. The chart's first bar does not matter: RDDT and SPY change on the same days, and SPY's own numbers (1,824 / 1,471 / 748 / 750 on 2021-09-17) are this count from 1993. TradingView's sessions are counted: no closure before 2000, none in the week of 11 September 2001, none for Hurricane Sandy. |
| Q-CBR-1 | `calc_bars_count = 20` inside a request | on `"W"`: nothing changes (75). At the chart's own period: the whole script is cut to its last 20 bars (62 has 20 rows), so that form stays refused by name. |
| Q-GAP-1 | `gaps = barmerge.gaps_on` | the value stands on the period's last chart bar with look-ahead off, on its first with it on, and every other bar is `na`, for `nz`, `[1]`, `ta.barssince`, `ta.sma` and `fixnan` too (74) |

Still open and not repeated here: the bar that is forming (Q-LAF-1, Q-REQ1).

## Read later the same day (`hist-check-63-{rddt,spy}-1d-2026-12-22.json`), served by engine 141

| id | question | answer |
|---|---|---|
| Q-RBT-3 | `time` and `time_close` of a requested quarter, year, `5D` and `2W` bar | the open of the first session the calendar holds in the period, before the listing included, and the close of its last one; the bar still forming gives its scheduled close |
| Q-LONG-3 | Does the count of `4D` / `5D` / `10D` and `2W` hold for `2D`, `3D`, `15D`, `3W` and `2M`? | Yes: the sessions of a year in twos, threes and fifteens, its weeks in threes from its first Monday, its months in pairs. SPY's own numbers there are this count from 1993. |

Any other length (`6D`, `4W`, `5M`) is in no capture and stays refused by name.
