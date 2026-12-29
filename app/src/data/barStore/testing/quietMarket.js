// Test-only: ONE small market told twice, as the server answers it and as a device holds it (heldVouch rails).
// A name is its trades, `[[unix s, price], ...]`; every row on either side is rolled up from them here, so a rail says what
// traded and when, and never writes the two sides' rows apart. Never imported by product code.
import { bucketStartUnix, etMinuteOfDay, isRthBar } from '../../../components/chart/barTime'
import { bucketEndUnix } from '../../../components/chart/liveBuckets'
import { isEthSlot } from '../../deviceStore/tfs'
import { tailWordOf } from '../../deviceStore/tailWord'

/** Unix s of a wall time in New York (EST: the rails' days are in November). */
export const et = (iso, hh, mm = 0, ss = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm, ss) / 1000

/** A trade every `every` minutes from `from` to `to` (unix s), at a price that walks. */
export const steady = (from, to, every = 1) => {
  const out = []
  for (let t = from; t <= to; t += every * 60) out.push([t, 10 + ((t / 60) % 37) / 100])
  return out
}

/** The rows of `trades` before `upto` on `tf` ('60': the regular session's grid, '60e': the clock's). */
export function rowsOf(trades, tf, { upto = Infinity, rth = tf === '60' } = {}) {
  const min = tf === '60e' ? 60 : Number(tf)
  const grid = tf === '60e' ? 'clock' : 'session'
  const by = new Map()
  for (const [t, p] of trades) {
    if (t >= upto || (rth && !isRthBar(t))) continue
    const k = bucketStartUnix(t, min, { grid })
    const b = by.get(k)
    if (!b) by.set(k, { t: k, o: p, h: p, l: p, c: p, v: 100 })
    else { b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; b.v += 100 }
  }
  return [...by.values()].sort((a, b) => a.t - b.t)
}
/** Where the bucket of `tf` starting at `t` ends. */
export const endOf = (t, tf) => bucketEndUnix(t, tf === '60e' ? 60 : Number(tf), { grid: tf === '60e' ? 'clock' : 'session' })

/** /api/bars' answer at `at` (unix s): the CLOSED rows it holds (it stores a trade `storeLag` s after it), proven through
 *  `at - proofLag`. No forming bar: the rails are about names that do not trade. */
export function answerOf(sym, trades, tf, at, { proofLag = 30, storeLag = 3, tail = 'verified', over = {} } = {}) {
  const wire = tf === '60e' ? '60' : tf
  const bars = rowsOf(trades, tf, { upto: at - storeLag }).filter((b) => endOf(b.t, tf) <= at)
  return {
    ticker: sym, tf: wire, bars, contract: 1, grid: tf === '60' ? 'rth-tv' : 'eth-clock', session: tf === '60' ? 'rth' : 'eth',
    cache_key: `b1:${sym}:${wire}:${tf === '60' ? 'rth-tv' : 'eth-clock'}`, series_rev: at * 1000, history_rev: 1,
    verified_through: at - proofLag, complete_through: bars.length ? endOf(bars[bars.length - 1].t, tf) : null,
    tail_status: tail, developing: null, ...over,
  }
}

/** The device's word on `slot` ('5', 'e5', '60', 'e60'...) with every minute before `through` applied, or null (no rows). */
export function wordOf(trades, slot, through) {
  const both = isEthSlot(slot)
  const tf = both ? (slot === 'e60' ? '60e' : slot.slice(1)) : slot
  const rows = rowsOf(trades, tf, { upto: through, rth: !both })
  if (!rows.length) return null
  const last = rows[rows.length - 1]
  const col = (k) => rows.map((b) => b[k])
  return tailWordOf({ t: col('t'), o: col('o'), h: col('h'), l: col('l'), c: col('c'), v: col('v'), through, ...(tf !== '1' && endOf(last.t, tf) > through ? { forming: 'intraday' } : {}) })
}

/** The message a device's worker sends when it applied the minute that ends at `through`. */
export function minuteMessage(iso, through) {
  const minute = through / 60 - 1
  const seq = etMinuteOfDay(minute * 60) - 240
  const m = seq + 240
  return { type: 'minute-applied', day: iso, hhmm: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`, seq, minute }
}
