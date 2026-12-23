# Session clocks, and the past of a record's field (engine 139, 2026-12-23)

Eighteen readings of thirteen scripts of our own on TradingView. Every plotted column was compared bar by bar in both of our engines:
`app/src/components/chart/engine/runtime/__tests__/clockAndRecords.test.js` holds them, and names each column that is not whole.

| Capture (`tests/fixtures/vendor/harness/`) | Chart | What it asks |
|---|---|---|
| hist-check-51 | NYSE:RDDT 1D, 15 | `time` / `time_close` with a window, days, a zone, a length, `bars_back` (v6) |
| hist-check-57 | RDDT 15, 15 extended, 60 | the length grid, inside a window and without one; `timeframe.change` |
| hist-check-52, -53, -54, -55, -58, -59 | BITSTAMP:BTCUSD 60 | the default days and an overnight window, Pine v4, v3, v5, v6, v2, v1 |
| hist-check-72 | RDDT 1D, 15, 15 extended | several windows, `session.regular` / `session.extended`, zones with daylight saving, `bars_back`, half days (v5) |
| hist-check-56, -70, -73, -76 | RDDT 1D | a record's field at an offset: the same record, one that changes, a missing one (v5, v6), in blocks, loops and functions |

## Clocks

1. **A length with a window counts from the window's start.** `time("60", "0930-1600")` answers 09:30, 10:30, ... whatever the chart. Without a
   window the count starts where the chart's session does: 09:30, or 04:00 with extended hours, and the last piece ends at 16:00 or 20:00.
2. `time_close(length, window)` is the grid's next step, or the window's end if that comes first.
3. **On a chart of whole days every length answers the window itself**: its start from `time`, its end from `time_close`.
4. **Days.** A window that names none runs Monday to Friday in Pine v1 to v4 and every day in v5 and v6. A window past midnight belongs to the
   day it ENDS on. Several windows (`"0930-1130,1300-1600"`) are read together.
5. `session.regular` is 09:30 to 16:00 and ends at **13:00 on a half day** (2026-11-27); `session.extended` is 04:00 to 20:00.
6. A zone keeps its own daylight saving (London, Sydney and Chicago were read across their changes).
7. `time_close("D")` with extended hours on is 20:00. A zone alone in the session's place (`time_close("1D", syminfo.timezone)`) changes nothing.
8. `bars_back = n` is the answer n bars before.

## A record's field at an offset

`b.h[1]` is what the field `h` of whatever `b` named held one bar back. It follows the NAME, not the record: a new record in `b` does not carry its
own past along.

9. **Read directly it counts bars**, wherever it is written: in an `if`, a loop, an arm of `?:` (`-76` b1 to b3, l1 to l5, a1).
10. It is the value the field had where the read stands, before or after a write of the same bar (`-70` r5, r6).
11. **Through a function, or as a built-in's source in a block, it counts that place's own runs** (`-76` b4 to b7, b9), as every call's past does. A
    record born in a block has the block's past (n1).
12. `(high + 0)[1]`, an expression and not a name, counts the block's runs too (b8).
13. `(b[1]).h` where `b[1]` is missing stops the script on TradingView as well (`-71`, an error and no reading); behind `na(b[1]) ? na :` it does not.

Rule 12 was already followed by the bar-by-bar engine and by neither the fast one nor a drawing. What a label prints from a `ta.*` call written in an
`if`, an `else if` condition, an arm or a loop is now the same number a plot in that place holds
(`runtime/__tests__/drawingCallsCountRuns.test.js`).

## Where a clock reading is served

A window of times on a timeframe that is not the chart's own, a bar of so many minutes and the close of the day are served where `time("D")` is:
daily bars, regular-hours bars, extended-hours bars, weeks and months. Checked against TradingView's own values, 0 different:
`vw-bt-time-1440-spy-1d` (8,508 bars), `-spy-60` (20,861) and `vw-bi-time-d-extended-spy-60` (23,615), rows S1 to S5 and R1 to R7.

- On a chart that trades around the clock they are withheld by name: TradingView counts there in the exchange's own zone (UTC for BITSTAMP:BTCUSD) and
  this engine in New York's. A first build of 139 drew them, and 10,880 of 25,298 bars of S1 were wrong.
- On an overnight bar of an extended-hours chart they are withheld on that bar, and a read one bar back from 04:00 answers the 19:00 bar.

## Refused by name, or left blank

- `bars_back` below zero (a bar still to come): read on `-51` c2 to c4, not served.
- `time("W", window)`; `time("W")` and `time_close("W")` below a day where the first session's opening is not settled (`-51` b12, `-72` t13).
- `bars_back` on the first bars of an intraday chart: TradingView knows the bars before the first one it loaded, and we do not (`-51` c1, `-72` t14, t15).
- 2, 3 and 5 days, 2 and 3 weeks and 24 months, in `time`, `time_close` and `timeframe.change`. The rule is known, see below; not served yet.
- `"1H"` and `"4H"`: TradingView stops the script itself, *Cannot parse resolution '1H'* (`-78`, an error and no reading). An hour is `"60"`.
- In a block, the past of a field that the same top-level statement writes.

## Periods of several days, weeks and months (`-77`, RDDT 1D and 15, 1,974 bars, 0 against the rule)

For whoever builds them. They are not counted from the first bar of the chart.

- **`"nD"`** groups the exchange's own trading days, counted from the first one of the calendar YEAR (holidays skipped), and starts again each January.
- **`"nW"`** groups weeks counted from the year's first MONDAY. The days before it belong to the last week of the year before.
- **`"nM"`** groups calendar months from January.
- `time` answers the opening of the period's first trading day, also when that day is older than the symbol. A window of times is about the hours of
  one day and leaves the grouping alone.
