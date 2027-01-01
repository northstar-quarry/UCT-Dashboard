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

/** Everything the day is made of. With another holding, fill or option, what was read and noted of it before does not fit any more. */
export const bookOf = (positions, options = []) => [
  ...positions.map((p) => [p.symbol, p.side, p.shares, p.entryPrice, p.entryDate, p.entryEstimated]),
  ...options.map((s) => [s.id, s.netEntry]),
].map(String).sort().join('|')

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

/** What the day had made, and the options' part of it, every five minutes, for as long as the page is open: the line goes on without
 *  reading the bars again. `key`: the account, the session and what is held; another one begins anew. */
export function dayNotes() {
  let of = null, at = new Map()
  return {
    put(key, now, made, options = 0) {
      if (of !== key) { of = key; at = new Map() }
      const slot = Math.floor(now / SLOT)
      at.set(slot, [slot, made, options])
    },
    seen: (key) => (of === key ? [...at.values()] : []),
  }
}

/**
 * The line as it is drawn. It starts at what the account was worth before the session and ends at what it is worth now: the figures
 * written above it. In between it has the course of the shares. What the options made is spread over the session: nobody quotes them
 * through the day. What else the bars do not say came after they were read, and belongs to the last one, which was still running. (Where
 * nobody knows the close before, there is no telling: then all of it is spread.)
 *
 * ⛔ (2027-01-01) Until then only its end was held to the account's value, and the rest was what the bars said. Under "+$70 today" the
 * line ended at "+$250" at night and at weekends, for the bars go on until 20:00; it was green on a losing day for what was bought that
 * day; and on a page left open it stood still.
 *
 * @param {Array<{t: number, value: number, baseline?: boolean}>|null} points  buildIntradayEquitySeries
 * @param {{
 *   value: number,            what the account is worth now
 *   made?: number|null,       what the day made of that value, the evening in it or not; null when nobody knows
 *   options?: number,         the options' part of it
 *   close?: number,           epoch seconds of the session's close
 *   atClose?: number|null,    what the day had made by then, when the evening is said beside it; else null, and the line ends there
 *   seen?: Array<[number, number, number?]>,  [five-minute slot, what `made` was by its end, and the options' part]: dayNotes
 *   now?: number|null,        epoch seconds while the market trades, else null
 * }} day
 * @returns {Array<{t: number, value: number, baseline?: boolean}>}
 */
export function lineOfTheDay(points, { value, made = null, options = 0, close = Infinity, atClose = null, seen = [], now = null }) {
  const shown = (t) => t < close || atClose != null
  const bars = (points || []).filter((p) => !p.baseline && shown(p.t))
  if (!bars.length || !Number.isFinite(value)) return []
  const last = bars.at(-1)
  const began = Boolean(points[0].baseline)              // is it known where every holding's day began?
  const from = began ? points[0].value : bars[0].value
  const all = Number.isFinite(made) ? made : last.value - from
  const start = value - all

  // A page left open goes on with what it has shown since. The slot that is running is the end of the line.
  const later = seen.filter(([slot]) => slot * SLOT > last.t && shown(slot * SLOT) && (now == null || slot < Math.floor(now / SLOT))).sort((a, b) => a[0] - b[0])
  const [, met, metOptions = options] = seen.find(([slot]) => slot === Math.floor(last.t / SLOT)) || later[0] || [null, all]

  /** Some bars, from what the day `had` made before them to what it `has` made with the last one. `keep`: how much of their own course.
   *  `even`: what the options made of it. */
  const part = (list, before, had, has, keep = 1, even = 0) => {
    const rest = list.length ? has - had - keep * (list.at(-1).value - before) : 0
    const spread = began ? even : rest
    return list.map((p, i) => ({
      t: p.t,
      value: start + had + keep * (p.value - before) + (spread * (i + 1)) / list.length + (i === list.length - 1 ? rest - spread : 0),
    }))
  }
  // With an evening: to the close what "Today" says, and from there only as much of the evening as the value has in it. (A stock
  // without a trade since the page was opened is still valued at its close.)
  const day = bars.filter((p) => p.t < close), night = bars.slice(day.length)
  // ⛔ (2027-01-01) Left open over the close, the page has notes of its own up to it, and the bar read last is not the close: with what
  // "Today" says put there, a page opened at 9:31 drew the whole day's gain at 9:30 and fell from it at 9:35.
  const atLastBar = atClose == null || later.some(([slot]) => slot * SLOT < close)
  const bell = day.length ? day.at(-1).value : from, by = day.length ? (atLastBar ? met : atClose) : 0
  const own = last.value - bell
  const line = [
    { t: bars[0].t - 1, value: start, baseline: true },
    ...part(day, from, 0, by, 1, atLastBar ? metOptions : options),
    ...part(night, bell, by, met, own ? Math.min(1, Math.max(0, (met - by) / own)) : 1),
    ...later.map(([slot, had]) => ({ t: slot * SLOT, value: start + had })),
  ]
  if (now != null && now > line.at(-1).t) line.push({ t: now, value })
  else line[line.length - 1] = { ...line.at(-1), value }
  return line
}
