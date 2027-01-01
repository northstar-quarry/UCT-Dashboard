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
const slotOf = (t) => Math.floor(t / SLOT)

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

/**
 * What the day had made, every five minutes, for as long as somebody looks at the page: the line goes on without reading the bars again.
 * `put` is called every minute with what the account says then: what the day `made`, the `options`' part of it, and when the bars of the line
 * on the screen were read. `key`: the account, the session and what is held; another one begins anew.
 *
 * ⛔ (2027-01-01) Nothing is noted in the first two minutes, nor in the first two after a pause. The prices of the shares, their closes
 * before and the options' prices arrive one after the other then, and a "Today" that lacked some of them stood in the line all day, as a
 * fall to $0.00 or as a step.
 */
export function dayNotes() {
  let of = null, at = new Map(), since = 0, upTo = 0, read = null
  return {
    put(key, now, { made, options = 0, readAt = null }) {
      if (of !== key) { of = key; at = new Map(); since = now; read = null } else if (now - upTo > 120) since = now
      upTo = now
      if (read?.at !== readAt) read = { at: readAt, since: now, low: made, high: made, made }
      if (now - read.since < 120) read = { ...read, low: Math.min(read.low, made), high: Math.max(read.high, made), made }
      if (now - since >= 120) at.set(slotOf(now), [slotOf(now), made, options, now])
    },
    /** [five-minute slot, what the day had made when it was last seen in it, the options' part of it, that moment] */
    seen: (key) => (of === key ? [...at.values()] : []),
    /** What the day had made in the two minutes after those bars were read, or null: the lowest, the highest and the last. */
    begun: (key, readAt) => (of === key && readAt != null && read?.at === readAt ? read : null),
  }
}

/**
 * The line as it is drawn. It starts at what the account was worth before the session and ends at what it is worth now: the figures
 * written above it. In between, what the day had made by then is
 *
 *   the shares     as their own bars say it;
 *   the options    as it was noted while the page was open, evenly where nobody looked, and nothing before they could trade;
 *   since then     after the last bar that was read: what was noted every five minutes;
 *   the rest       while the market trades it came after the bars were read, and is the end of the line. Once the session is over nothing
 *                  comes any more: it was there all day (the broker's own prices against our feed's, a fund without bars) and is spread.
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
 *   optionsFrom?: number,     epoch seconds since when they can have made it: 9:30, or the first fill when all were bought in this session
 *   close?: number,           epoch seconds of the session's close
 *   atClose?: number|null,    what the day had made by then, when the evening is said beside it; else null, and the line ends there
 *   seen?: Array<[number, number, number?, number?]>,  dayNotes().seen
 *   begun?: {low: number, high: number, made: number}|null,  dayNotes().begun
 *   readAt?: number|null,     epoch seconds: when the bars were read
 *   now?: number|null,        epoch seconds while the market trades, else null
 * }} day
 * @returns {Array<{t: number, value: number, baseline?: boolean}>}
 */
export function lineOfTheDay(points, { value, made = null, options = 0, optionsFrom = -Infinity, close = Infinity, atClose = null, seen = [], begun = null, readAt = null, now = null }) {
  const shown = (t) => t < close || atClose != null
  const bars = (points || []).filter((p) => !p.baseline && shown(p.t))
  if (!bars.length || !Number.isFinite(value)) return []
  const last = bars.at(-1)
  const began = Boolean(points[0].baseline)              // is it known where every holding's day began?
  const from = began ? points[0].value : bars[0].value
  const all = Number.isFinite(made) ? made : last.value - from
  const start = value - all

  const notes = seen.map(([slot, had, part = 0, at = (slot + 1) * SLOT]) => ({ t: slot * SLOT, had, part, at })).sort((a, b) => a.t - b.t)
  const noteOf = (p) => notes.find((n) => n.t === slotOf(p.t) * SLOT)
  // A page left open goes on with what it has shown since. The slot that is running is the end of the line.
  const later = notes.filter((p) => p.t > last.t && shown(p.t) && (now == null || p.t + SLOT <= now))

  // What the options had made by a moment. The last bar may have been running when it was read, and tells of no later moment than that.
  const end = Math.min(now ?? close, close)
  const known = [{ at: Math.max(optionsFrom, bars[0].t), had: 0 }, ...notes.map((n) => ({ at: n.at, had: n.part })).filter((k) => k.at > optionsFrom && k.at > bars[0].t && k.at < end), { at: end, had: options }]
  const endOf = (p) => Math.min(p.t + SLOT, readAt ?? Infinity)
  const ofOptions = (t) => {
    if (t <= known[0].at || t >= end) return t >= end ? options : 0
    const k = known.findIndex((x) => x.at >= t), a = known[k - 1], b = known[k]
    return a.had + ((b.had - a.had) * (t - a.at)) / (b.at - a.at)
  }

  /** Some bars: what the day had made by each, `by` the bars alone. `upTo`: what it had made with the last one, where that is known; what the
   *  bars lack until there is spread over them. */
  const along = (list, by, upTo) => {
    const lack = upTo == null ? 0 : upTo - by.at(-1)
    const line = list.map((p, i) => ({ t: p.t, value: start + by[i] + (lack * (i + 1)) / list.length }))
    const p = list.at(-1), note = noteOf(p)
    if (began && note && endOf(p) < p.t + SLOT) line[line.length - 1].value = start + note.had      // it was running, and this is newer
    return line
  }

  const line = [{ t: bars[0].t - 1, value: start, baseline: true }]
  const day = bars.filter((p) => p.t < close), night = bars.slice(day.length)
  if (day.length) {
    // Is the session over, and do the bars go to its end? Left open over the close, the page has notes of its own up to it instead.
    const whole = (now == null || now >= close) && (readAt == null || readAt >= close) && !later.some((p) => p.t < close)
    const by = day.map((p) => p.value - from + ofOptions(endOf(p)))
    if (whole) by[by.length - 1] = day.at(-1).value - from + options       // also of one bought after the last bar
    // (where nobody knows the close before, the bars cannot say what the day had made: then it is spread at all times)
    line.push(...along(day, by, whole ? atClose ?? all : began ? null : (noteOf(day.at(-1)) || later[0])?.had ?? all))
  }
  if (night.length) {
    // Only as much of the evening as the value has in it: a stock without a trade since the page was opened is still valued at its close. The
    // value has all of it as soon as it says what the bars say; what moves after that came after them.
    const bell = day.length ? day.at(-1).value : from, had = day.length ? atClose : 0
    const own = last.value - bell, full = had + own
    const met = begun ? (begun.low - 0.01 <= full && full <= begun.high + 0.01 ? full : begun.made) : (noteOf(last) || later[0])?.had ?? all
    const keep = own ? Math.min(1, Math.max(0, (met - had) / own)) : 1
    line.push(...along(night, night.map((p) => had + keep * (p.value - bell)), met))
  }
  line.push(...later.map((p) => ({ t: p.t, value: start + p.had })))

  const n = line.length - 1
  if (now != null && now > line[n].t) return [...line, { t: now, value }]
  const lack = now == null ? value - line[n].value : 0
  return line.map((p, i) => ({ ...p, value: i === n ? value : p.value + (lack * i) / n }))
}
