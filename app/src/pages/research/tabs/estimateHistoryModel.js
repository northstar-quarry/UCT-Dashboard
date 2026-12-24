// EEH's order and its rows. JPM's page (production 2026-12-24) opened on a quarter already reported, oldest day first, 48 rows
// that hardly differed: the next quarter's newest estimate was far down the page.

/** The next quarter first, then the ones after it; a quarter that had ended by the newest snapshot goes last. */
export function orderPeriods(periods, lastSnapshot) {
  const rows = [...(periods || [])].sort((a, b) => (a.period_end < b.period_end ? -1 : 1))
  const ended = (p) => Boolean(lastSnapshot) && p.period_end <= lastSnapshot
  return [...rows.filter((p) => !ended(p)), ...rows.filter(ended).reverse()].map((p) => ({ ...p, ended: ended(p) }))
}

const pct = (from, to) => (from == null || to == null || from === 0 ? null : ((to - from) / Math.abs(from)) * 100)

/** The first day held and every day the EPS or revenue estimate read differently, newest first, each with its change from the row
 *  below it. `texts(point)` gives the two figures as the table prints them, so a row never shows a move its own figures do not. */
export function movedDays(points, texts) {
  const out = []
  for (const pt of points || []) {
    const [e, r] = texts(pt)
    const prev = out[0]
    if (prev && prev.e === e && prev.r === r) continue
    out.unshift({ pt, e, r, eps: prev && prev.e !== e ? pct(prev.pt.eps_avg, pt.eps_avg) : null, rev: prev && prev.r !== r ? pct(prev.pt.rev_avg, pt.rev_avg) : null })
  }
  return out
}

/** "48 days read; the estimate moved on 21 of them." */
export function readLine(points, moved) {
  const n = (points || []).length
  const m = Math.max(0, moved.length - 1)
  if (n < 2) return null
  return m === 0 ? `${n} days read, and neither estimate moved.` : `${n} days read. The rows are the ${m === 1 ? 'one day' : `${m} days`} an estimate moved, newest first, down to the first day held.`
}
