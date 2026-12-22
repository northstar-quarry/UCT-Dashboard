# Intraday alerts that read another symbol's day as it forms: DESIGN ONLY, not built

2026-12-22. Read against master `6b47423d5` plus #5942 (`d927a94a6`, open at the time of writing). No product code changed.

**What a member wants.** An indicator on a 5-minute AMD chart that compares QQQ's price today with QQQ's own 20-day
average. The chart draws it. An alert on it is refused: "this indicator reads QQQ's day as it forms, built from that
symbol's own bars of the day, and this alert holds only AMD's" (`alert_daily_supply.frame_for`, code
`daily-read:day-not-held`). That sentence is still true and stays.

## Why it was not built

The task set four conditions and said to stop if one could not be met.

| condition | met? |
|---|---|
| no new vendor subscription | yes |
| at most one shared read per symbol per round, capped | yes, with the design below: 0 vendor requests |
| **no extra load on the web pod** | **no** |
| the other symbol's day cut at the bar being judged | yes |

**The blocking fact: there is no alert worker. Alerts are evaluated on the web pod's leader process.**

- `api/main.py` starts `indicator_alert_evaluator.start_evaluator(interval_sec=60)`, a thread of the web leader.
- The job that keeps alert bars fresh (`alert_bars_freshness.run_scheduled_sweep`, every 60 s) is on the same leader's
  scheduler.
- Neither is in `jobs_split.MOVABLE`, the list of tasks that may run outside the leader.

So any read, parse or calculation for another symbol lands on that process. `jobs_split.py` records it on 2026-11-30 at
about 1.5 cores, its request loop mostly waiting for the interpreter lock, `/api/live-prices` p95 2.6 s.

**Web does not already hold the bars either.** Web's own store gets an intraday series from three places:

1. the refresh sweep, which asks only for symbols that have an armed alert, never for a symbol an alert reads
   (`armed_groups`); the daily series it reads are asked for (`daily_series_to_ask`), the intraday ones are not;
2. a chart read served locally, but the edge sends member chart reads to bars-api, and web's own route can too;
3. the R2 snapshot merge, whose uploads are 20 minutes apart (`SNAPSHOT_INTERVAL_SECONDS` 1200).

A build that added no load by using only what web holds would therefore answer "not ready" on most 5-minute bars.

## What it would cost, measured

Synthetic store, 4-core Linux container, 400 five-minute bars, 600 daily bars. Not production; use the ratios.

| step, per evaluation | p50 |
|---|---|
| read 400 five-minute bars of one symbol from the store | 0.54 ms |
| write 3 refreshed bars | 0.16 ms |
| build the day so far for 400 bars (`running_rows`) | 1.4 ms |
| one read of a 20-day average as today forms, answers remembered (`today_values` memo) | 12.8 ms |
| the same read, nothing remembered (after every web boot) | 516 ms |

The last two were measured on the alert's OWN symbol, where this is already allowed; another symbol runs the same code.
The memo is keyed on the day rows and the read, not on the alert, so alerts on AMD and NVDA that both read QQQ at one
timeframe would share the 516 ms. The 12.8 ms is paid per alert per read. The example indicator has two such reads (QQQ's
close and its average), so 100 such alerts would be about 2.6 s of leader time a minute, roughly 4% of one core.
**Calculation, not fetching, is the larger cost.**

## Proposed design

**1. The bars come from bars-api's own store. Vendor requests: 0.** bars-api keeps the 5-minute series of its covered
symbols current from the market stream (`bars_live_store`; the flag ledger records 3,640 covered on 2026-10-14) and derives
15, 30 and 60 minutes from it. Add one service-only route there: a timeframe, up to 12 symbols and a start time in; each
symbol's stored bars and the time its feed is proven through out. It must read the store only. The existing
`/api/bars/{ticker}` is not a substitute: for an uncovered symbol it may ask the vendor.

**2. One request per timeframe per round, however many alerts.** Collect the distinct other symbols of armed alerts before
the group loop. Cap at 12 distinct symbols across all alerts (12 is also today's `maxOtherSymbols` for one indicator); one
past the cap is refused by name. The first round asks for the alert's window, later rounds only for new bars. Worst case is
5 small internal requests a minute (1, 5, 15, 30, 60), against 0 to the vendor.
A 1-minute series is covered on bars-api only once asked for, so 1-minute alerts start as "not ready".

**3. The cut.** Read the other symbol at the ALERT'S timeframe, whose buckets close together with the alert's. For the alert
bar at time `t`, its day so far is `running_rows` over its own bars with time `<= t`. Never "the newest row" for every bar:
that is the look-ahead fixed in #5859. `today_values` then needs the other symbol's per-bar row beside its finished days;
today it substitutes a row only for the alert's own symbol (`today["own"]`).

**4. Missing is never false or zero.** For the bar being judged:

| the other symbol | answer |
|---|---|
| has a bar at `t` | its day so far through `t` |
| has no bar at `t`, feed proven through the close of that bar | it did not trade in it: its last row of the day stands |
| has no bar at `t`, feed NOT proven that far | not ready: no value, asked again next round |
| proven, no trade yet today | no value, as on a day it did not trade |
| yesterday's bar not confirmed | not ready (`finished`, as today) |

Telling row 2 from row 3 is why the route must return the proof and not only bars. The judging cursor already behaves: it
moves only to the newest bar that had a value (`_judged_close`), so a not-ready bar is caught up later. Pin that with a test
for this case.

**5. Still refused:** another symbol's week or month as it forms, a symbol bars-api does not cover, one past the cap. The
raw daily walk (`series.close[index]`) stays on finished days, because one array serves every bar.

**6. Rollout.** One flag, default off, refusing exactly as now when unset; then the owner's account, then members.

**Parity needs one ruling.** On a reload the chart puts the day's LATEST value on every bar of today, so the test must
compare each bar with the chart as it stood when that bar closed. The chart's forming day comes from the vendor's daily bar
and the alert's would come from summed 5-minute bars, as it already does for the alert's own symbol. Close should agree;
volume may not. Test at least: a half day, a symbol that did not trade, a gap, both clock-change days, and a later spike
that moves nothing before it.

## Scans

There is no intraday lane to extend. A saved scan of a JavaScript indicator is refused at the door if it declares the
timeframe 'D' (`cadence`) or any other symbol (`symbol`), whatever the timeframe (`scan_script.script_scan_spec`), and the
live sweep runs daily bars only. The reason is not a missing QQQ bar: `_wrong_tf_reason` lists what an intraday sweep lacks.
That is a separate project.

## Decision needed

1. **Accept a small, capped load on web** (recommended): at most 5 internal requests a minute, no vendor requests, and the
   calculation time above. Then this design can be built as written.
2. **Move the evaluator off the web leader first.** This meets the condition as written only if it leaves the pod: the
   existing jobs process has its own interpreter but shares the pod. Alerts live in `auth.db` on web's volume, so another
   service would need a way to read them and record fires. Larger, and it would help every alert.
3. **Refresh the other symbols from web like armed ones.** Not recommended: at least 12 more vendor requests a minute at the
   cap (24 if each needs the sweep's one retry), and they would compete with the alerts' own symbols for its 24 slots.

Until then a member can alert on QQQ's last FINISHED day against its average; that read is already supported.

## Found on the way, not fixed

An intraday alert that reads another symbol at the SAME timeframe (`sym('QQQ', close)` on 5 minutes) is accepted today, and
nothing refreshes QQQ's 5-minute bars for it (point 1 under "Web does not already hold the bars"). Where the bar is missing
the column has no value, so it does not fire wrongly; it may stay silent. Read from the code and one synthetic run; how
often it happens in production was not measured.

## Not checked

Production: web's current load, how fresh web's QQQ 5-minute bars are in a session, and bars-api's coverage now. The route,
the day-so-far change and the parity tests do not exist, so nothing here is proved to work.
