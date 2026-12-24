// app/src/components/chart/engine/monthsOnWeeks.js
//
// (2026-12-22) A MONTH READ ON A WEEKLY CHART: what a member is told where it is not the calendar month on every bar. One place
// for a script's reads (`scriptColumns.js`) and a formula's (`astColumns.js`); the reads are computed in `scriptColumns.js::
// monthsOnDays` and `ast/interpret.js::interpretMonthsOnDays`.
import { isoDay, tfBucket } from './ast/interpret.js'

/** no days are held for the symbol: its weeks are grouped into months, on every bar */
export const MONTHS_FROM_WEEKS = 'script:months-from-weeks'
/** the held days start later than the chart: the weeks before them are blank */
export const MONTHS_FROM_DAY = 'script:months-from-day'
export const monthsFromWeeksSentence = (who) => `UCT holds no daily bars of ${who} here, so on this weekly chart its months are put together `
  + 'from whole weeks: each can start and end a few days off the calendar month'
export const monthsFromDaySentence = (who, day) => `Months of ${who} on this weekly chart are the calendar months, from the days inside each week. UCT `
  + `holds those days here from ${day}: monthly values before that are left blank`

/** `[{code, reason}]` for the months of `whos` ('' the chart's own symbol) read on weekly `bars`, from the days `daysOf(who)`. */
export function monthReadNotes(whos, bars, daysOf, own) {
  const out = []
  const first = Array.isArray(bars) && bars.length ? isoDay(bars[0] && bars[0].t) : null
  for (const who of whos) {
    const days = daysOf(who)
    const from = Array.isArray(days) && days.length ? isoDay(days[0] && days[0].t) : null
    if (!from) out.push({ code: MONTHS_FROM_WEEKS, reason: monthsFromWeeksSentence(who || own) })
    else if (first && first < from && String(tfBucket(first, 'W')) !== String(tfBucket(from, 'W'))) {
      out.push({ code: MONTHS_FROM_DAY, reason: monthsFromDaySentence(who || own, from) })
    }
  }
  return out
}
