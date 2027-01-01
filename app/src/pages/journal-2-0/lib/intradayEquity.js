/**
 * The line of a broker account's day (Robinhood's 1D).
 *
 * The server keeps one value a day, so the course in between is put together here from the holdings' own five-minute bars:
 *
 *   value(t) = Σ shares × the last close at or before t
 *
 * The cash and the options (nobody quotes them through the day) are not in it: lineOfTheDay places the whole at the account's value.
 *
 * Pure, without fetching: hooks/useIntradayEquityCurve.js reads the bars, components/BrokerAccountHero.jsx draws the line.
 */
const SLOT = 300      // seconds: a point every five minutes, like the bars

/**
 * @param {Array<{shares: number, start?: number, bars?: Array<{t: number, c: number}>}>} holdings  one per position: its shares (below
 *   zero when short), the price its "Today" starts at, and its bars of the session, ascending, from the moment it was bought
 * @returns {Array<{t: number, value: number, baseline?: boolean}>|null}  null without a bar
 */
export function buildIntradayEquitySeries(holdings) {
  // Without a bar and without a known start it has not moved.
  const held = (holdings || []).filter((h) => Number.isFinite(h?.shares) && (h.bars?.length || Number.isFinite(h.start)))
  const times = [...new Set(held.flatMap((h) => (h.bars || []).map((b) => Number(b.t))))].filter(Number.isFinite).sort((a, b) => a - b)
  if (!times.length) return null

  // Until its first bar a holding stands at its start. One whose start is not known stands at its first close: never at nothing.
  const at = held.map((h) => ({ next: 0, price: Number.isFinite(h.start) ? h.start : Number(h.bars[0].c) }))
  const points = times.map((t) => ({
    t,
    value: held.reduce((sum, h, k) => {
      const bars = h.bars || []
      for (; at[k].next < bars.length && Number(bars[at[k].next].t) <= t; at[k].next += 1) {
        const close = Number(bars[at[k].next].c)
        if (Number.isFinite(close)) at[k].price = close
      }
      return sum + (Number.isFinite(at[k].price) ? at[k].price * h.shares : 0)
    }, 0),
  }))
  // Before the first bar: what it was worth when the day began, when that is known of every holding.
  if (held.every((h) => Number.isFinite(h.start))) {
    points.unshift({ t: times[0] - 1, value: held.reduce((sum, h) => sum + h.start * h.shares, 0), baseline: true })
  }
  return points
}

/**
 * The line as it is drawn. It starts at what the account was worth before the session and ends at what it is worth now: the figures
 * written above it. In between it has the course of the shares. What their bars cannot say (what the options made, a close that is not
 * known, a cent between two vendors) is spread over it.
 *
 * ⛔ (2027-01-01) Until then only its end was held to the account's value, and the rest was what the bars said. Under "+$70 today" the
 * line ended at "+$250" at night and at weekends, for the bars go on until 20:00; it was green on a losing day for what was bought that
 * day; and on a page left open it stood still.
 *
 * @param {Array<{t: number, value: number, baseline?: boolean}>|null} points  buildIntradayEquitySeries
 * @param {{
 *   value: number,            what the account is worth now
 *   made?: number|null,       what the day made, with the evening when it is said beside it; null when nobody knows
 *   until?: number,           epoch seconds: bars from here on are left out (the close, unless the evening is said beside "Today")
 *   seen?: Array<[number, number]>,  [five-minute slot, what the day had made by its end], noted while the page is open
 *   now?: number|null,        epoch seconds while the market trades, else null
 * }} day
 * @returns {Array<{t: number, value: number, baseline?: boolean}>}
 */
export function lineOfTheDay(points, { value, made = null, until = Infinity, seen = [], now = null }) {
  const bars = (points || []).filter((p) => !p.baseline && p.t < until)
  if (!bars.length || !Number.isFinite(value)) return []
  const last = bars.at(-1)
  const from = points[0].baseline ? points[0].value : bars[0].value
  const own = last.value - from                                     // what the shares' bars made by themselves
  const all = Number.isFinite(made) ? made : own
  const start = value - all

  // A page left open goes on with what it has shown since. The slot that is running is the end of the line.
  const later = seen.filter(([slot]) => slot * SLOT > last.t && slot * SLOT < until && (now == null || slot < Math.floor(now / SLOT))).sort((a, b) => a[0] - b[0])
  const met = (seen.find(([slot]) => slot === Math.floor(last.t / SLOT)) || later[0] || [null, all])[1]
  const line = [
    { t: bars[0].t - 1, value: start, baseline: true },
    ...bars.map((p, i) => ({ t: p.t, value: start + (p.value - from) + ((met - own) * (i + 1)) / bars.length })),
    ...later.map(([slot, had]) => ({ t: slot * SLOT, value: start + had })),
  ]
  if (now != null && now > line.at(-1).t) line.push({ t: now, value })
  else line[line.length - 1] = { ...line.at(-1), value }
  return line
}
