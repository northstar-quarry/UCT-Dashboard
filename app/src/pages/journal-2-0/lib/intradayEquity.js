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
import { closeBeforeFor, currentPriceFor, partsOfToday, soldFrom } from '../../../lib/journal-2-0'
import { closeTime } from '../../../lib/marketClock/sessionCalendar'

const SLOT = 300      // seconds: a point every five minutes, like the bars
const slotOf = (t) => Math.floor(t / SLOT)

/** The calendar day in New York of a moment, in epoch seconds. */
export const nyDate = (t) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

/** A coin's own day at a moment, in epoch seconds: it begins at midnight in London, 19:00 or 20:00 in New York. */
export const londonDay = (t) => new Date(t * 1000).toISOString().slice(0, 10)

/** Everything the day is made of. With another holding, fill, sale or option, what was read and noted of it before does not fit any more. */
export const bookOf = (positions, options = [], sold = []) => [
  ...positions.map((p) => [p.symbol, p.side, p.shares, p.entryPrice, p.entryDate, p.entryEstimated]),
  ...options.map((s) => [s.id, s.netEntry]),
  ...(sold || []).map((c) => ['sold', c.symbol, c.side, c.shares, c.from, c.to, c.at]),
].map(String).sort().join('|')

/** The bars since something was bought in this session: from the bar of its fill, or, when only the day is known, from the first one that traded
 *  at its price. What the stock did before that was not the member's. */
function since(bars, at, price) {
  if (at) return bars.filter((b) => b.t + SLOT > at)
  return bars.slice(Math.max(0, bars.findIndex((b) => b.l <= price && price <= b.h)))
}

/** The bars until it was sold, and from then on what it brought. Sold in the night before this day, that is so from the day's first bar (`dawn`) on. */
function until(bars, { at, to }, session, dawn) {
  const k = bars.findIndex(at ? (b) => b.t + SLOT > at : (b) => b.l <= to && to <= b.h), n = k < 0 ? bars.length : k
  const t = at ? (nyDate(at) < session ? dawn : slotOf(at) * SLOT) : (bars[k] || bars.at(-1))?.t
  return [...bars.slice(0, n), ...(Number.isFinite(t) ? [{ t, c: to }] : []), ...bars.slice(n).map((b) => ({ t: b.t, c: to }))]
}

/**
 * What the line of the day is put together from: every piece of the book with its shares (below zero when short), the price its "Today" starts at,
 * and the bars of its stock while it was held. Where a stock's bars were not read, what was sold of it steps to its price at its sale.
 *
 * @param {{positions: object[], sold?: object[], barsOf: Record<string, Array<{t, l, h, c}>>, prices: object, session: string}} day  `sold`: the
 *   account's `closedInSession` (broker/session_fills.py)
 * @param {{bell?: number, evening?: boolean, coinDay?: string}} [now]  `bell`: where the day's part of the line ends, epoch seconds (Infinity while a
 *   half day goes on); `evening`: is an evening said beside "Today"? `coinDay`: the day it is in London now (londonDay)
 */
export function holdingsOfTheDay({ positions, sold = [], barsOf, prices, session }, { bell = (closeTime(session)?.getTime() ?? Infinity) / 1000, evening = false, coinDay = session } = {}) {
  const dawn = Math.min(...Object.values(barsOf).map((bars) => bars[0]?.t ?? Infinity))
  const way = (x) => (x.side === 'Short' ? -x.shares : x.shares)
  // ⛔ (2027-01-02) After the bell a piece has only what the figures above have of it after the bell, or it counted twice, or moved a line that says it
  // did not. A stock: the evening that is said beside "Today", and without one only what it made until its sale then (madeAfter). A coin: nothing, all
  // of its day is in "Today"; but where no evening is said, what it made when London's day had turned and it was sold. Bought after the bell: all.
  // And when a coin's day has turned, its "Today" starts at the price of London's midnight. Measured from there, every bar before it was a step that no
  // price had made: until then it stands at its start. (`filled`: not so what was bought in this session. That counts from its fill.)
  const ofTheDay = (symbol, bars, { filled, boughtAt = null, soldAt = null }, turns) => {
    const coin = prices?.[symbol]?.asset_class === 'crypto', its = coin ? (soldAt ? londonDay(soldAt) : coinDay) : session, turned = its > session
    const own = turned && turns && !filled ? bars.filter((b) => londonDay(b.t) >= its) : bars
    return boughtAt >= bell || (coin ? soldAt && turned && !evening : evening || soldAt >= bell) ? own : own.filter((b) => b.t < bell)
  }
  const pieces = (turns) => [
    ...positions.flatMap((p) => partsOfToday(p, prices?.[p.symbol], session).map((part) => {
      const bars = barsOf[p.symbol] || [], held = part.price === null
      return { shares: way({ ...p, shares: part.shares }), start: held ? closeBeforeFor(p, prices?.[p.symbol], session) : part.price, bars: ofTheDay(p.symbol, held ? bars : since(bars, part.at, part.price), { filled: !held, boughtAt: held ? null : part.at }, turns) }
    })),
    ...sold.map((c) => ({ c, start: soldFrom(c, prices?.[c.symbol], session), bars: barsOf[c.symbol] || [] })).filter((x) => x.start != null).map(({ c, start, bars }) => {
      const filled = start === c.from
      return { shares: way(c), start, bars: ofTheDay(c.symbol, until(filled ? since(bars, c.fromAt, c.from) : bars, c, session, dawn), { filled, boughtAt: filled ? c.fromAt : null, soldAt: c.at }, turns) }
    }),
  ]
  // (Coins alone: from London's midnight on nothing by day would be left, and there was no line, or only its last minutes. Then it goes as its bars say.)
  const own = pieces(true), stock = [...positions, ...sold].some((x) => prices?.[x.symbol]?.asset_class !== 'crypto')
  return own.some((h) => h.bars.some((b) => stock || b.t < bell)) ? own : pieces(false)
}

/**
 * How much of "Today" was made after the close (`bell`, epoch seconds) by what was sold since then, from that close or its own fill, and by what was
 * bought since then. For when the evening is not said beside "Today": under the broker's own marks and at a weekend, where what was held all through
 * stands at the close.
 */
export function madeAfter(bell, { positions, sold = [], prices, session, preferBroker = false }) {
  const way = (x, shares = x.shares) => (x.side === 'Short' ? -shares : shares)
  let made = 0
  for (const c of sold) {
    const snap = prices?.[c.symbol], start = soldFrom(c, snap, session)
    if (start == null) continue   // in no "Today" any more
    // A coin has no close at the bell: its row's `day_close` is its price of now. Sold when London's day had turned it starts there, which came after the
    // bell; sold before that, nobody knows what of it was made since.
    const coin = snap?.asset_class === 'crypto', turned = coin && londonDay(c.at) > session
    const from = c.fromAt >= bell || turned ? start : coin ? null : snap?.day_close
    if (c.day >= session && c.at >= bell && from > 0) made += way(c) * (c.to - from)
  }
  for (const p of positions) {
    const now = currentPriceFor(p, prices, preferBroker)
    for (const part of partsOfToday(p, prices?.[p.symbol], session)) {
      if (part.price !== null && part.at >= bell && Number.isFinite(now)) made += way(p, part.shares) * (now - part.price)
    }
  }
  return made
}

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
 * `put` is called every minute with what the account says then: what the day `made`, the `options`' part of it, and the `evening`'s where one is
 * said beside "Today". Where none is after the bell, `late` is what was bought or sold since then has made (madeAfter). `key`: the account, the
 * session and what is held; another one begins anew.
 *
 * ⛔ (2027-01-01) Nothing is noted in the first two minutes, nor in the first two after a pause. The prices of the shares, their closes
 * before and the options' prices arrive one after the other then, and a "Today" that lacked some of them stood in the line all day, as a
 * fall to $0.00 or as a step.
 */
export function dayNotes() {
  let of = null, at = new Map(), since = 0, upTo = 0
  return {
    put(key, now, { made, options = 0, evening = null, late = null }) {
      if (of !== key) { of = key; at = new Map(); since = now } else if (now - upTo > 120) since = now
      upTo = now
      if (now - since >= 120) at.set(slotOf(now), [slotOf(now), made, options, now, evening, late])
    },
    /** [five-minute slot, what the day had made when it was last seen in it, the options' part of it, that moment, the evening's part or null]
     *  `said`: is an evening said beside "Today" now? ⛔ (2027-01-02) When none is, a note of one speaks of another "Today" and is left out: on Saturday the
     *  evening of what is still held stood in the line, which "Today" has not. And where its price was missing for a minute, the note before it stands;
     *  before its first price the evening is what `late` says. */
    seen: (key, said = false) => {
      let before = null
      return (of === key ? [...at.values()] : []).flatMap(([slot, had, options, t, evening, late]) => {
        if (!said) return evening == null ? [[slot, had, options, t, null]] : []
        if (evening == null && before) return [[slot, before[1], before[2], t, before[4]]]
        const note = [slot, had, options, t, evening ?? late]
        if (evening != null) before = note
        return [note]
      })
    },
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
 *   made?: number|null,       what the day made of that value, and the evening when that is said beside it; null when nobody knows
 *   options?: number,         the options' part of it
 *   optionsFrom?: number,     epoch seconds since when they can have made it: 9:30, or the first fill when all were bought in this session
 *   close?: number,           epoch seconds of the session's close
 *   atClose?: number|null,    what the day had made by then, when the evening is said beside it; else null, and the line ends there
 *   seen?: Array<[number, number, number?, number?, number?]>,  dayNotes().seen
 *   readAt?: number|null,     epoch seconds: when the bars were read
 *   now?: number|null,        epoch seconds while something trades, else null
 * }} day
 * @returns {Array<{t: number, value: number, baseline?: boolean}>}
 */
export function lineOfTheDay(points, { value, made = null, options = 0, optionsFrom = -Infinity, close = Infinity, atClose = null, seen = [], readAt = null, now = null }) {
  const shown = (t) => t < close || atClose != null
  const bars = (points || []).filter((p) => !p.baseline && shown(p.t))
  if (!bars.length || !Number.isFinite(value)) return []
  const last = bars.at(-1)
  const began = Boolean(points[0].baseline)              // is it known where every holding's day began?
  const from = began ? points[0].value : bars[0].value
  const all = Number.isFinite(made) ? made : last.value - from
  const start = value - all

  const notes = seen.map(([slot, had, part = 0, at = (slot + 1) * SLOT, evening = null]) => ({ t: slot * SLOT, had, part, at, evening })).sort((a, b) => a.t - b.t)
  const noteOf = (p) => notes.find((n) => n.t === slotOf(p.t) * SLOT)
  // A page left open goes on with what it has shown since. The slot that is running is the end of the line.
  const later = notes.filter((p) => p.t > last.t && shown(p.t) && (now == null || p.t + SLOT <= now))
  const day = bars.filter((p) => p.t < close), night = bars.slice(day.length)
  // Is the session over, and do the bars go to its end? Left open over the close, the page has notes of its own up to it instead.
  const whole = day.length > 0 && (now == null || now >= close) && (readAt == null || readAt >= close) && !later.some((p) => p.t < close)
  // ⛔ (2027-01-02) Then the day stands in the line as "Today" says it now, and a note of the evening goes on from there. What a coin makes in the
  // evening comes into "Today": held to what "Today" said back then, the line fell behind its last bar and climbed back. The same without a bar by day.
  const hadIn = (note) => ((whole || !day.length) && atClose != null && note.evening != null ? atClose + note.evening : note.had)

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
    if (began && note && endOf(p) < p.t + SLOT) line[line.length - 1].value = start + hadIn(note)      // it was running, and this is newer
    return line
  }

  const line = [{ t: bars[0].t - 1, value: start, baseline: true }]
  if (day.length) {
    const by = day.map((p) => p.value - from + ofOptions(endOf(p)))
    if (whole) by[by.length - 1] = day.at(-1).value - from + options       // also of one bought after the last bar
    // (where nobody knows the close before, the bars cannot say what the day had made: then it is spread at all times)
    line.push(...along(day, by, whole ? atClose ?? all : began ? null : (noteOf(day.at(-1)) || later[0])?.had ?? all))
  }
  if (night.length) {
    // ⛔ (2027-01-02) The evening begins at what "Today" says, also without a bar by day (options or a coin all day, the first stock bought after the bell):
    // there it began at nothing, and all of the day stood as one step at the end of the line.
    const bell = day.length ? day.at(-1).value : from
    line.push(...along(night, night.map((p) => atClose + p.value - bell), began || day.length ? null : all))
  }
  line.push(...later.map((p) => ({ t: p.t, value: start + hadIn(p) })))

  const n = line.length - 1
  if (now != null && now > line[n].t) return [...line, { t: now, value }]
  // With the evening beside it "Today" stands at the close: what is still missing is the evening's.
  const atBell = atClose == null ? 0 : line.filter((p) => p.t < close).length - 1, m = atBell < n ? Math.max(0, atBell) : 0
  const lack = now == null ? value - line[n].value : 0
  return line.map((p, i) => ({ ...p, value: i === n ? value : p.value + (lack * Math.max(0, i - m)) / (n - m) }))
}
