// The week header's label: "Dec 7–11, 2026", "Nov 30 – Dec 4, 2026", "Dec 28, 2026 – Jan 1, 2027".
//
// ⛔ (UX audit 2026-12-27) The year is the END date's, and a week that crosses New Year names both years. It used the
// START date's year, so the week of Dec 28 read "Dec 28 – Jan 1, 2026" for a week that ends in 2027.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `start` / `end`: ISO dates (YYYY-MM-DD), read as local calendar days. Pure. */
export function fmtWeekRange(start, end) {
  const s = new Date(start + 'T00:00:00')
  const e = new Date(end + 'T00:00:00')
  const sm = MONTHS[s.getMonth()]
  const em = MONTHS[e.getMonth()]
  if (s.getFullYear() !== e.getFullYear()) {
    return `${sm} ${s.getDate()}, ${s.getFullYear()} – ${em} ${e.getDate()}, ${e.getFullYear()}`
  }
  if (s.getMonth() === e.getMonth()) return `${sm} ${s.getDate()}–${e.getDate()}, ${e.getFullYear()}`
  return `${sm} ${s.getDate()} – ${em} ${e.getDate()}, ${e.getFullYear()}`
}
