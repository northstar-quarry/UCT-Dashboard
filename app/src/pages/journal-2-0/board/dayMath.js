// The arithmetic behind the board's two day views (ColumnsView, MonthHeatView). Pure: no clock, no DOM.
// A row is the engine's own (tableModelOf): `label` is its day ('YYYY-MM-DD') or month, `values[0]` its cell.
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MS = 86400000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const WEEKDAYS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])

const stamp = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))
const dayOf = (t) => new Date(t).toISOString().slice(0, 10)
/** Monday = 0 ... Sunday = 6, read in UTC so a day never slides with the browser's zone. */
export const weekdayOf = (day) => (new Date(stamp(day)).getUTCDay() + 6) % 7
export const valueOf = (row) => (typeof row?.values?.[0]?.value === 'number' ? row.values[0].value : null)

/** Rows oldest first (a day or a month label sorts as text). */
export const inOrder = (rows) => [...rows].sort((a, b) => String(a.label).localeCompare(String(b.label)))

/** The columns chart's scale: every bar as a share of the biggest move, and where the zero line sits. */
export function columnsOf(rows) {
  const list = inOrder(rows)
  const vals = list.map(valueOf)
  const top = Math.max(0, ...vals.filter((v) => v != null))
  const bottom = Math.min(0, ...vals.filter((v) => v != null))
  const span = top - bottom || 1
  return {
    top, bottom,
    zero: top / span,                       // share of the height above the zero line
    columns: list.map((row, i) => ({ row, value: vals[i], share: vals[i] == null ? 0 : Math.abs(vals[i]) / span })),
  }
}

/** The month heat map: one column per week (Monday first), one cell per day from the first row's week to the last
 *  row's. Weekend rows appear only when a weekend day carries a value. Rows that are not days are left out. */
export function weeksOf(rows) {
  const days = inOrder(rows.filter((r) => DAY.test(String(r.label))))
  if (!days.length) return { weeks: [], rowsShown: 5, max: 0, months: [] }
  const byDay = new Map(days.map((r) => [r.label, r]))
  const first = stamp(days[0].label) - weekdayOf(days[0].label) * MS
  const last = stamp(days[days.length - 1].label)
  const weeks = []
  for (let t = first; t <= last; t += 7 * MS) {
    weeks.push(Array.from({ length: 7 }, (_, d) => {
      const day = dayOf(t + d * MS)
      return { day, row: byDay.get(day) || null }
    }))
  }
  const weekend = days.some((r) => weekdayOf(r.label) > 4)
  const max = Math.max(0, ...days.map((r) => Math.abs(valueOf(r) ?? 0)))
  // A month's name sits over the first week that holds its 1st (or the first week shown).
  const months = weeks.map((w, i) => {
    const firstOfMonth = w.find((c) => c.day.endsWith('-01'))
    const day = firstOfMonth ? firstOfMonth.day : (i === 0 ? w[0].day : null)
    return day ? MONTHS[Number(day.slice(5, 7)) - 1] : ''
  })
  return { weeks, rowsShown: weekend ? 7 : 5, max, months }
}

/** 0 (no move) to 4 (the biggest), so the colour steps are few and readable. */
export const stepOf = (value, max) => (value == null || !max ? 0 : Math.max(1, Math.ceil((Math.abs(value) / max) * 4)))
