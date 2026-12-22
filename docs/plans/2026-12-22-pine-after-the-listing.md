# Pine scripts on charts that start after the listing

Research, 2026-12-22, measured on master `6ee3ed7d2`. No product code changes. Every number marked "measured" comes from
one opt-in script; section 9 says how to repeat it.

## 1. The answer

**The refusal is right wherever a run begins on a bar TradingView did not begin on. The rule that draws far more and stays
honest is not a better comparison of two late starts. It is to begin the run where TradingView begins its own.**
TradingView does not start at the listing on most of these charts either: an intraday run starts about 20,000 bars back,
and a daily run starts where its data starts.

**The rule, exactly**

1. **Drawn.** Find TradingView's first bar for this chart. If the chart holds that bar, run the script from it as a run
   from the listing runs today: every line, colour and drawing.
   - 1 and 5 minutes: the first bar of the week that holds the 20,000th newest bar. 15 minutes: of that month.
     30, 45, 60, 65, 120, 195 and 240 minutes: of that year. Bars are counted in the chart's own session.
   - Daily: the first bar TradingView holds for that symbol, from a recorded date. For old companies this is not the
     listing (33 of the 184 daily symbols in our captures start on 1968-01-02, 6 on 1962-01-02).
2. **From which bar.** From that bar on. Bars before it are left blank: they do not exist for the script on TradingView.
3. **Withheld.** Nothing after that bar.
4. **Stays refused.** Everything else, whole, as today: the first bar is not held, or the count is so close to a week,
   month or year edge that two starts are possible, or our bars and TradingView's differ in number (thin names in extended
   hours), or the timeframe was never measured.
5. **The two-start check stays off**, in its old form and in the stronger full-memory form. Both draw wrong values.

**The one sentence a member reads:**
> Calculated from Jun 22, 2026, the first bar TradingView uses on this chart.

**What it adds**, out of 266 committed scripts, 50 of which are refused whole on such charts today:

| Chart that holds TradingView's first bar | Scripts that draw | of those, nothing draws today | Also get their missing drawings |
|---|---|---|---|
| Daily (SPY / AAPL / JPM) | 38 / 37 / 38 | 31 / 30 / 31 | 6 |
| 5-minute (SPY / RDDT) | 36 / 36 | 30 / 30 | 6 |

The other 12 to 14 stop for reasons that have nothing to do with the start (section 3).

**What stands between us and those numbers is history depth, not cleverness.**
- **Daily.** 67 of 184 symbols have more TradingView daily bars than our 12,500 cap. None has more than 16,333. A cap of
  16,500 covers every one, if our own data goes back that far. That is not measured.
- **Intraday.** Draft PR #2944 already builds the intraday half. Its table (2026-11-27) found the first bar held on SPY
  30-minute and just missed on 1, 5 and 15. The page now asks for 30,000 five-minute bars, so that table needs re-reading.

**Known remaining risk.** Starting one block off. If our bar count differs from TradingView's, the run could start a week
late and look normal. After a late start on SPY 5-minute (measured), half the scripts have every line right within 111 bars and
90% within 430, but begun 2,073 bars late the Renko script was still wrong 10,731 bars on. That is the worst example, and why rule 4 refuses any doubt.

**A second step, worth having but small.** Where the first bar is not held, draft PR #5027 marks each value that an earlier
start could have changed and leaves it blank. I re-measured it on four charts: **0 wrong**, but only 4 or 5 more scripts
that draw nothing today. Section 6 has a provable addition that makes it 6 or 7.

## 2. Why two late starts agreeing proves nothing

The switched-off check ran the script from the chart's first bar and again 251 bars later, and drew where both agreed.
Measured on five charts (SPY, AAPL and JPM daily; SPY and RDDT 5-minute), each pair graded against a run from the first bar
of the capture:

| What must agree | Starts | Pairs | Drawn | **Agree, and both wrong** |
|---|---|---|---|---|
| Lines and drawings (the switched-off check) | 251 bars apart | 645 | 548 | **17 (3.1%)**, 9 scripts |
| Lines and drawings | 2,000 to 10,000 apart | 645 | 559 | **6 (1.1%)**, 4 scripts |
| Whole memory, to the last bit | 251 apart | 645 | 244 | **1 (0.4%)** |
| Whole memory, to the last bit | far apart | 645 | 251 | **3 (1.2%)**, 1 script |
| Whole memory, rounding and bar numbers forgiven | 251 apart | 645 | 362 | **8 (2.2%)**, 5 scripts |
| Whole memory, rounding and bar numbers forgiven | far apart | 645 | 377 | **6 (1.6%)**, 4 scripts |

So comparing the whole memory removes most errors, loses more than half of what was drawn, and **still leaves wrong values**.

### The scripts and the causes

| Script | What a member would have seen | Cause | Could reading the script name it? |
|---|---|---|---|
| order-block-finder | JPM daily, 12,500 bars: 0 for 86 bars, truth 5.72 | A level holds its starting 0 until an event; the last event was before both starts | Only by following when the value was last written |
| opening-range | RDDT 5-minute: blank for 2,585 bars, truth 219.20 | Its clock is fixed to summer time, so in winter it finds no opening in regular hours and holds October's | Same |
| fibonacci-dolphintradebot, trendlines | Blank for 1 to 313 bars, truth a price | Waits for an event that came before both starts | Same |
| one-sided-gaussian | A line grey where it should be invisible, and the reverse, to the last bar | Colour alternates on odd and even bar numbers; both starts were odd | Yes: it reads the bar number |
| renko-candles-overlay | Bricks and signals wrong, 25 to 54 bars, spread over the chart | Each brick is placed on the last one; two ladders can merge while the true one is elsewhere | **No simple pattern.** Not an extreme, a counter, or a bar number |
| trend-targets | A stop level wrong in the 9th digit for up to 72 bars, too small to see | A level frozen from an average that had not quite settled | Only by following the average |
| parabolic-sar, swing-highlow, atr-support-and-resistance, fair-value-gap | 2 to 56 drawings too many or too few | Which old drawings remain depends on how many were ever made, or on old ones never cleared | Partly: that it leaves old drawings to be cleaned up can be read; whether it matters cannot |

**Can a static reading list the leftovers?** Not with the three patterns suggested (an extreme kept for ever, a counter that
never resets, a read of the bar number or first bar). They name the gaussian script. They miss the opening range and Renko,
and those are two of the plainest wrong pictures. What names all of them is following every value, which is what #5027 does.

**A deliberately wrong memory.** I also started each script with every remembered number replaced by a high, a low or a
flipped value, and drew only where all runs came to the same memory. That drew 50 runs over 10 scripts with 0 wrong. It is
still a test and not a proof, and it draws little, so I do not recommend it.

## 3. How many scripts are refused, and why

Measured through the member door with production's switches (own-drawings pane, bar-by-bar pane, member pane and strategy
report on). The counts are the same on all five charts.

| 266 committed scripts | |
|---|---|
| Not accepted by the door at all | 122 |
| Drawn by formulas, on any chart | 76 |
| Bar by bar, **refused whole after the listing** | **50** |
| Formulas draw the lines, the bar-by-bar drawings are refused | 6 |
| Strategy runs, which have their own window rule | 10 |
| Bar by bar, no need of the first bar | 2 |

| The 50 refused whole | All | Another form draws | **Nothing draws** |
|---|---|---|---|
| Carried state only | 24 to 25 | 6 | **18 to 19** |
| Drawings only | 4 | 0 | **4** |
| Both | 19 | 1 | **18** |
| Neither: only its own functions, or the past of a plain name | 2 to 3 | 0 | **2 to 3** |
| Total | 50 | 7 | **43** |

The ranges are one script, read differently on daily and 5-minute charts.

**Of the 50, 12 to 14 cannot run even from the first bar** (they hit a size limit, use `varip`, stop on their own error, or
ask for data the measurement does not hold), so no start rule helps them. The server's capability gate would also hold back 4
of the 56: three `varip` scripts, which are among those 12 to 14, and one-sided-gaussian, so members gain one script fewer than
section 1 says.

## 4. When a late run meets the truth

Each script was run from the first bar and from three later ones: 10%, 30% and 60% in, or for JPM the start of a 12,500-bar chart, 30%
and 60%.

| Chart (bars) | Lines equal to the truth on the last bar, per start | Bars until all lines are right: median / 90% / worst | Drawings the same at the end | Whole memory equal at the end (bar numbers aside) |
|---|---|---|---|---|
| SPY daily (8,531) | 37, 37, 38 of 38 | 66 / 495 / 7,678 | 13, 13, 13 of 22 | 26, 27, 28 of 44 |
| AAPL daily (11,587) | 37, 37, 37 of 37 | 82 / 382 / 1,461 | 14, 14, 14 of 21 | 29, 29, 30 of 43 |
| JPM daily (14,546) | 38, 37, 37 of 38 | 86 / 408 / 10,183 | 16, 15, 14 of 22 | 30, 27, 27 of 44 |
| SPY 5-minute (20,737) | 35, 34, 36 of 36 | 111 / 430 / 18,664 | 15, 15, 13 of 22 | 28, 28, 27 of 42 |
| RDDT 5-minute (20,208) | 36, 36, 36 of 36 | 83 / 520 / 13,519 | 16, 15, 15 of 22 | 28, 29, 29 of 42 |

- **Most lines do come right, and soon.** That is why the two-start idea looks attractive.
- **They do part again.** Between 13 and 21 scripts per start matched for 20 bars or more, then differed again before
  settling. The product cannot see from a late start which case it is in.
- **Drawings are the hard part.** Seven to nine scripts per chart never hold the right set at the end from at least one start.
- Memory was read at about 90 bars per run, not on every bar, so its meeting point can be late by one step.

## 5. What TradingView itself does on an intraday chart

- **It starts late too, by a known rule.** 75 intraday captures in `tvRunStartCaptures.json` give the week / month / year
  rule in section 1; `tvRunStart.js` implements it and its 98 tests pass. Nothing in the product uses it yet.
- **Started there, we match it.** The repo holds seven intraday captures of bar-by-bar scripts. Four gave comparable lines,
  and **all four match on every bar**: parabolic SAR on SPY 15-minute (20,572 bars), and session probes on SPY 5-minute, SPY
  60-minute and BTCUSD 60-minute. The other three (a session highs and lows script twice, and a strategy) produced no lines on our
  side. Only the SAR script carries memory across the whole chart, so **this is thin evidence**.
- **What a member could never tell apart.** Lines that forget: averages, SAR, session highs, opening ranges. SAR begun
  2,057, 6,171 or 12,343 bars late was right again within 54 bars.
- **What a member could tell at once.** Bar numbers, running counts and totals (never right again), alternating colours,
  Renko ladders, the first levels a script latches, and which old labels and lines are still on the chart.
- **Its own start moves**, a block at a time, so those things also change on TradingView from one week to the next. Whether
  an open chart moves its start on scroll or reload has never been checked.

## 6. The fallback: marking what an earlier start could change

PR #5027 (open draft, 3,111 commits behind master) runs once from the chart's first bar and draws a bar of a line only where no
earlier start could have changed it. I ran its branch, unchanged, under the measuring script:

| Chart | Draws something | More than fixed level lines | **of those, nothing draws today** | Wrong bars |
|---|---|---|---|---|
| SPY, AAPL, JPM daily | 10 | 7 | **5** | 0 |
| SPY 5-minute | 9 | 6 | **4** | 0 |

- **It catches the historical wrong value.** The small test script that copies the order-block fault is refused, and
  order-block-finder itself is drawn with no wrong bar. The branch's own 44 tests pass here.
- **It draws no drawings**, and some "drawn" scripts show only a fixed level such as a zero line. It should also refuse
  a script whose only known lines are constant.
- **It has a slow case.** Every uncertain branch re-walks every list the script holds. A quarter of
  the scripts on SPY daily had not finished after 5 minutes with the time limit off, and a profile put the time there. With the real limit, three scripts spend about 4 seconds before being refused.

**A provable addition: squeezing averages.** #5027 treats every fading average (EMA, RMA, RSI, ATR) as unknown for ever. That
is stricter than needed. Each step of these averages keeps order: a higher starting value can never give a lower result, even
after rounding. So start one copy from an impossibly low value and one from an impossibly high one. **Once the two are equal
to the last bit, every possible past gives that same value.** This is a proof, unlike comparing two ordinary starts.

| Average | Bars until the two extremes meet (AAPL daily, measured) |
|---|---|
| EMA 9 / 20 / 50 / 200 | about 300 / 660 / 1,630 / 6,200 |
| RMA 14 (inside ATR and RSI) / RMA 50 | about 900 / 3,220 |

A prototype on a scratch copy of that branch added 2 scripts, still with 0 wrong: 7 on daily (SPY, AAPL, JPM) and 6 on SPY 5-minute that
draw nothing today. It is not in this pull request.

## 7. Cost

One run and a second run 251 bars later, fastest of three, one process on a 4-core cloud machine. A member's device was
estimated elsewhere in the repo at about 2.9 times slower than the owner's desktop; this machine was compared with neither.

| | Scripts timed | First run: median / 90% / worst | Second run: median / 90% / worst | Memory of the second run (the engine's own count): median / worst |
|---|---|---|---|---|
| 12,500 daily bars | 30 | 225 / 623 / 1,414 ms | 223 / 607 / 1,277 ms | 0.8 / 11 MB |
| 20,000 five-minute bars | 36 | 350 / 963 / 2,281 ms | 329 / 935 / 2,057 ms | 1.3 / 18 MB |

A second run doubles the time. **The recommended rule needs no second run**, only the bars. The repo's earlier figure for bars is 5 to
8 ms and 1.15 MB more per 10,000; its browser half was never measured.

## 8. History of the two switched-off mechanisms

| | Two-start check (`computeOffListing`) | Static proof (`startFreeProof.js`) |
|---|---|---|
| Switched off by | `ea9ba1d9fb`, PR #2893, merged 2026-11-27 as `738ecfe39e` | Never switched on: added off by `78414618d8`, PR #3062, merged 2026-11-28 as `9a0397c2f7` |
| Why | It drew 0 where an earlier start holds 5.7 (order-block-finder, JPM daily), and other errors on every daily chart | No wrong value. It proved none of the 47 scripts then on this lane, so it would have drawn nothing. Same today: 0 of 50 |
| Caught by the rule proposed here? | **Yes.** The run starts on TradingView's first bar, so the event is inside it. If that bar is not held, it is refused | Not needed |

The wrong value is still there: with the check on today's code, a 12,500-bar JPM chart draws 0 for 86 bars where the truth is
5.722308.

**One correction to the old record.** The earlier census (`curtainCensus.js`) hands daily bars to the engine keyed by seconds.
The product keys them by date. With seconds, Pine's `time` was empty on the whole AAPL history from 1980, which made some correct
runs look wrong. I made the same mistake first; after the fix three scripts left my AAPL list. The old AAPL counts are probably too high.
The JPM case is not affected: it reproduces with dates.

Also, some of what that check got wrong came from a separate off-listing rule for empty conditions. On SPY daily, 7 wrong pairs under that
rule fall to 1 when empty conditions read as Pine reads them.

## 9. Build plan

**Switch.** One flag, read when the page loads, off by default: `PINE_TV_START` with `off`, `admins`, `all`. Off restores
today's refusal with no rebuild. It must be declared in `docs/feature_flags.json`.

1. **Intraday, where the bar is already held.** Bring #2944 up to master. Keep its refusal of doubtful starts. Add the
   sentence from section 1.
2. **Prove it against TradingView before anyone sees it.** Capture order-block-finder, Renko, SuperTrend-type and
   label-heavy scripts on SPY 5, 15, 30 and 60 minutes, extended and regular hours. Check that scrolling and reloading do not move
   TradingView's start. Serve only the timeframes that match on every bar.
3. **Intraday depth.** Regular-hours charts need a separate, unpainted set of bars (`HISTORY-PARITY.md`, section 4).
4. **Daily.** Check how far back our own daily bars go for the 67 symbols. If far enough, raise the cap to 16,500 in its three
   places together (`registry.js`, `barsBackfill.js`, `deep_history_warm.py`), record each old symbol's first TradingView
   date, and accept that date where the code now accepts only the listing.
5. **Then the fallback.** #5027, with constant-only scripts refused, the slow case fixed, and the squeeze added.

**Tests that would prove it.** Each must first be seen to fail with its guard removed.

| Test | Must show |
|---|---|
| The JPM order-block case at 12,500 bars | Refused; at full depth 5.722308, never 0 |
| Start one block early and one block late | Refused, or the test fails on Renko |
| Bar count within the uncertain range, and a thin name | Refused |
| A new bar, a scroll back, a reload | The start does not move while its bar is held |
| TradingView captures per timeframe | Every line and drawing equal from the first bar |
| This document's measurement, on the new build | 0 wrong bars in the "production" line on all five charts |
| Switch off | Today's refusal, word for word |
| Fallback: an average begun from random pasts | Equal to the last bit wherever it is drawn |

## 10. How this was measured, and what was not

**Files**, in `app/src/components/chart/engine/__tests__/vendorHarness/`: `afterTheListing.measure.test.js` (the runs),
`afterTheListing.js` (reading a run's memory), `afterTheListing.summary.mjs` (the tables). CI skips the runs.

```sh
cd app
for i in 0 1 2 3; do AFTER_LISTING=jpm1d AFTER_LISTING_PART=$i/4 AFTER_LISTING_OUT=/tmp/after npx vitest run \
  src/components/chart/engine/__tests__/vendorHarness/afterTheListing.measure.test.js & done; wait
node src/components/chart/engine/__tests__/vendorHarness/afterTheListing.summary.mjs /tmp/after jpm1d --cases
```

`AFTER_LISTING` is `spy1d`, `aapl1d`, `jpm1d`, `spy5`, `rddt5`, `tv` (section 5) or `cost` (section 7, one process). A chart
takes 2 to 4 minutes on 4 cores. To grade a branch that draws something, copy the three files there and add
`AFTER_LISTING_ONLY=production`.

**Method.** "The truth" is a run from the capture's first bar: the listing for SPY and AAPL daily and TradingView's earliest bar for
JPM. On 5-minute charts it is **TradingView's own first bar, not the listing**, because no fixture reaches further back. Values count as equal
within one part in a billion. "Memory" is everything a run carries: variables, their past, built-in averages, windows and
live drawings. To read it, the test makes a temporary copy of the engine file at run time and deletes it afterwards.

**Not measured**
- **The 271 reference scripts.** `corpus/reference` holds only their descriptions; the sources are not in the repo.
- **Production.** No live chart, no real bar depth, and not how often members hit this refusal.
- **Whether our daily data reaches 1962 or 1968** for old companies. Step 4 depends on it.
- **1, 15, 30 and 60-minute charts** in the start comparison, weekly and monthly charts, and symbols beyond these four.
- **TradingView beside a bar-by-bar script with drawings on an intraday chart.** No such comparable capture exists.
- **Scripts at moved settings.** Everything ran at its defaults.
- **A browser or a phone.** Times are from Node on a cloud machine.
- **#2944's branch.** Its results are quoted from its description.
