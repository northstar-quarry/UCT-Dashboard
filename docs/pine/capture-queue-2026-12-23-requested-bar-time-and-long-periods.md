# Capture queue: what a requested bar says about itself, and periods past the month, 2026-12-23

What engine 138 refuses by name until TradingView is read. Each script is pasted on NYSE:RDDT 1D with its history from the
listing (AMEX:SPY 1D as the second symbol for 61); every reading is a plot value, so no screenshot is needed.

| id | question | script | engine today | scripts that stop there |
|---|---|---|---|---|
| Q-RBT-1 | What are `time` and `time_close` of a requested weekly or monthly bar: the period's scheduled opening and closing moment, or its first and last session's? In a week that opens on a holiday, on the listing's partial first week, and on the bar that is still forming? | Hist Check 60 | refused: "`time` of a requested bar is not measured against TradingView yet" | 15 |
| Q-RBT-2 | Control: `barstate.isfirst` and `bar_index` of a requested bar (served as the first requested bar, and 0 there) | Hist Check 60, `f*` and `n*` | served from the reference's sentence ("true if current bar is first bar in barset") | 0 |
| Q-LONG-1 | Is `"3M"` the calendar quarter, `"6M"` the half and `"12M"` the calendar year? On which daily bar does each switch, look-ahead on and off? | Hist Check 61, `q*`, `s*`, `y*` (answers Q-REQ7 as well) | refused: no bars for that timeframe | 6 with Q-LONG-2 |
| Q-LONG-2 | From which day are `"4D"`, `"5D"`, `"10D"` and `"2W"` counted: the first bar of the chart, or a fixed date? Does a holiday count as a day of the group? | Hist Check 61, `d*` and `w*` | refused: no bars for that timeframe | counted above |
| Q-CBR-1 | `calc_bars_count = n` inside a request: which requested bars answer, and does an average start again at the first of them? | Hist Check 62, `c*` | refused by name | 4 |
| Q-GAP-1 | `gaps = barmerge.gaps_on`: on which chart bar does the value stand, look-ahead on and off, and what does `nz` or a history read see on the others? | Hist Check 62, `g*` | refused by name | 3 |

Still open and not repeated here: the bar that is forming (Q-LAF-1, Q-REQ1).

```pine
//@version=6
indicator("Hist Check 60")
on = barmerge.lookahead_on
t = syminfo.tickerid
plot(time, "t0")
plot(time_close, "t1")
plot(request.security(t, "W", time), "w1")
plot(request.security(t, "W", time_close), "w2")
plot(request.security(t, "W", time, lookahead = on), "w3")
plot(request.security(t, "W", time_close, lookahead = on), "w4")
plot(request.security(t, "W", time[1], lookahead = on), "w5")
plot(request.security(t, "M", time), "m1")
plot(request.security(t, "M", time_close), "m2")
plot(request.security(t, "M", time, lookahead = on), "m3")
plot(request.security(t, "M", time_close, lookahead = on), "m4")
plot(request.security(t, "M", time[1], lookahead = on), "m5")
plot(request.security(t, "D", time, lookahead = on), "d1")
plot(request.security("AMEX:SPY", "W", time, lookahead = on), "o1")
plot(request.security("AMEX:SPY", "W", time_close, lookahead = on), "o2")
plot(request.security(t, "W", barstate.isfirst ? 1 : 0, lookahead = on), "f1")
plot(request.security(t, "M", barstate.isfirst ? 1 : 0, lookahead = on), "f2")
plot(request.security(t, "W", bar_index, lookahead = on), "n1")
plot(request.security(t, "M", bar_index, lookahead = on), "n2")
```

```pine
//@version=6
indicator("Hist Check 61")
on = barmerge.lookahead_on
t = syminfo.tickerid
plot(request.security(t, "3M", open, lookahead = on), "q1")
plot(request.security(t, "3M", high, lookahead = on), "q2")
plot(request.security(t, "3M", close), "q3")
plot(request.security(t, "3M", high[1], lookahead = on), "q4")
plot(request.security(t, "3M", bar_index, lookahead = on), "q5")
plot(request.security(t, "6M", open, lookahead = on), "s1")
plot(request.security(t, "6M", close), "s2")
plot(request.security(t, "6M", bar_index, lookahead = on), "s3")
plot(request.security(t, "12M", open, lookahead = on), "y1")
plot(request.security(t, "12M", high, lookahead = on), "y2")
plot(request.security(t, "12M", close), "y3")
plot(request.security(t, "12M", high[1], lookahead = on), "y4")
plot(request.security(t, "12M", bar_index, lookahead = on), "y5")
plot(request.security(t, "4D", open, lookahead = on), "d1")
plot(request.security(t, "4D", bar_index, lookahead = on), "d2")
plot(request.security(t, "5D", open, lookahead = on), "d3")
plot(request.security(t, "5D", close), "d4")
plot(request.security(t, "5D", bar_index, lookahead = on), "d5")
plot(request.security(t, "10D", open, lookahead = on), "d6")
plot(request.security(t, "10D", bar_index, lookahead = on), "d7")
plot(request.security(t, "2W", open, lookahead = on), "w1")
plot(request.security(t, "2W", close), "w2")
plot(request.security(t, "2W", bar_index, lookahead = on), "w3")
```

```pine
//@version=6
indicator("Hist Check 62")
on = barmerge.lookahead_on
t = syminfo.tickerid
plot(request.security(t, "W", close), "c0")
plot(request.security(t, "W", close, calc_bars_count = 20), "c1")
plot(request.security(t, "W", bar_index, calc_bars_count = 20), "c2")
plot(request.security(t, "W", ta.sma(close, 5), calc_bars_count = 20), "c3")
plot(request.security(t, "W", ta.ema(close, 5), calc_bars_count = 20), "c4")
plot(request.security(t, "W", ta.cum(1), calc_bars_count = 20), "c5")
plot(request.security(t, "D", ta.cum(1), calc_bars_count = 20), "c6")
g1 = request.security(t, "W", close, gaps = barmerge.gaps_on)
g2 = request.security(t, "W", close, gaps = barmerge.gaps_on, lookahead = on)
g3 = request.security(t, "M", ta.sma(close, 3), gaps = barmerge.gaps_on)
plot(g1, "g1")
plot(g2, "g2")
plot(g3, "g3")
plot(nz(g1, -1), "g4")
plot(nz(g1[1], -1), "g5")
plot(ta.barssince(not na(g1)), "g6")
```
