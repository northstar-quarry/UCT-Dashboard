// app/src/components/chart/dateText.js
//
// ⭐ THE ONE PARSER OF A TYPED DATE (review of #2987, N1). The chart's date box (ChartDateNav: Enter and the calendar's
// "Go to a date"), its digit-by-digit warm (chart/dateWarm.js) and any later reader of the draft (lane C's PR 2.2) read
// a typed M/D/YYYY through this function, so the warm always names the date Enter will go to.

/**
 * M/D/YYYY (the masked form; `-` or `.` also separate; a 2-digit year is 20YY). Returns UTC-midnight ms, or null.
 * A day past its month's end rolls into the next (2/30/2006 is 3/2/2006), as the date box always has.
 * @param {string} txt
 * @param {{whole?: boolean}} [o] `whole`: a DRAFT still being typed: only a 4-digit year is a date yet. A 3-digit year
 *   ("3/14/200" may become 2006) is not, and ⛔ (2026-12-19, the date sweeps 12-10..12-18: 372 of 1,406 window reads were
 *   for the wrong date and aborted) neither is a 2-digit one: "03/14/20" is what the box shows two keystrokes before
 *   "03/14/2024", and reading it as 2020 warmed (and read ahead) a window nobody went to, on the lanes Go then waited on.
 *   Enter still takes a 2-digit year as 20YY (`whole` false): only the draft's warm waits for the year to be whole.
 * @returns {number|null}
 */
export function parseDate(txt, { whole = false } = {}) {
  if (!txt) return null
  const s = String(txt).trim()
  const mm = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/)
  if (!mm) return null
  if (whole && mm[3].length !== 4) return null
  let m = +mm[1], d = +mm[2], y = +mm[3]
  if (!y || !m || !d) return null
  if (y < 100) y += 2000
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return Date.UTC(y, m - 1, d)
}

/**
 * ⭐ (2026-12-22) WHAT A DRAFT CAN STILL BECOME. The masked box holds the month, then the day, then the year: "0", "03",
 * "03/1", "03/14", "03/14/2", "03/14/20", "03/14/200". Returns what is whole of it so far and the 4-digit years of
 * `from`..`to` it can still name, the newest first:
 *   - `month`: null while a further digit can change it ("0", "1": 1 may become 10, 11 or 12; the mask ends the month at
 *     a digit 2-9, at two digits, or at a typed "/");
 *   - `day`: null while a further digit can change it ("3/1" may become 3/14; a day 4-9, two digits, or a "/" ends it);
 *   - `years`: every year of the span until the month and the day are whole; then those that begin with what is typed of
 *     the year.
 * Null for a text that is no draft of a date, once the year is whole (parseDate's), or when no year of the span fits
 * ("3/14/19" under a span from 2003; a 2-digit year is Enter's reading only, #5461). Only a date warm reads it
 * (chart/dateWarm `ahead`: which pieces the edge is asked to hold); nothing goes anywhere on it, and Enter's rule
 * (parseDate) is untouched.
 * @param {string} txt
 * @param {{from: number, to: number}} span the first and the last year a date can name
 * @returns {{month: number|null, day: number|null, years: number[]}|null}
 */
export function draftYears(txt, { from, to } = {}) {
  if (!txt || !Number.isFinite(from) || !Number.isFinite(to)) return null
  const mm = String(txt).trim().match(/^(\d{1,2})(?:([/\-.])(?:(\d{1,2})(?:([/\-.])(\d{0,3}))?)?)?$/)
  if (!mm) return null
  const [, ms, cut1, ds, cut2, ys] = mm
  const m = +ms
  const monthWhole = !!cut1 || ms.length === 2 || m >= 2
  if (monthWhole && (m < 1 || m > 12)) return null
  if (!monthWhole && m > 1) return null
  let d = null
  if (ds != null) {
    d = +ds
    if (d > 31 || (ds.length === 2 && d < 1)) return null
    if (!(cut2 || ds.length === 2 || d >= 4)) d = null
    else if (d < 1) return null
  }
  const years = []
  for (let y = to; y >= from; y -= 1) if (String(y).startsWith(ys || '')) years.push(y)
  return years.length ? { month: monthWhole ? m : null, day: d, years } : null
}

/**
 * ⭐ THE ONE MASK OF A TYPED DATE (owner, 2026-11-28): both date boxes (the chart's ChartDateNav and the Breadth Monitor's
 * BreadthDateNav) format what the member types through this. Month and day take 2 digits only when the first two form a
 * valid value ("15..." -> 1/5, "12..." -> 12/...); the trailing year takes up to 4.
 * ⭐ A TYPED "/" (or "-" / ".") ENDS THE FIELD IT FOLLOWS. ⚰️ The mask used to strip every separator and re-infer them from the
 * digits, so "6/2/2023" became 6/22/023 and "1/2/2024" became 12/20/24, and the jump went to the wrong day or nowhere.
 * Digits alone keep the inference unchanged.
 * @param {string} raw
 * @returns {string}
 */
export function maskMDY(raw) {
  const ds = []
  const cuts = new Set()
  for (const ch of String(raw || '')) {
    if (ch >= '0' && ch <= '9') { if (ds.length < 8) ds.push(ch) } else if (ch === '/' || ch === '-' || ch === '.') cuts.add(ds.length)
  }
  const d = ds.join('')
  if (!d) return ''
  const endAt = (start, len) => { for (let p = start + 1; p < start + len; p += 1) if (cuts.has(p)) return p - start; return len }
  let i = 0
  let mlen
  if (d[0] === '0') mlen = 2
  else if (d[0] === '1') mlen = (d.length > 1 && '012'.includes(d[1])) ? 2 : 1
  else mlen = 1
  mlen = endAt(0, mlen)
  const month = d.slice(0, mlen); i = mlen
  if (i >= d.length) return cuts.has(i) ? `${month}/` : month
  let dlen
  if (d[i] === '0' || d[i] === '1' || d[i] === '2') dlen = 2
  else if (d[i] === '3') dlen = (d.length > i + 1 && '01'.includes(d[i + 1])) ? 2 : 1
  else dlen = 1
  dlen = endAt(i, dlen)
  const day = d.slice(i, i + dlen); i += dlen
  if (i >= d.length) return cuts.has(i) && day.length ? `${month}/${day}/` : `${month}/${day}`
  return `${month}/${day}/${d.slice(i, i + 4)}`
}
