// app/src/data/ratio/combine.js — a ratio's candles from its legs' candles (lib/ratioSymbol). Pure.
//
// ⭐ ONE RULE FOR EVERY CANDLE, CLOSED OR FORMING, ON EVERY TIMEFRAME: the expression over the legs' opens, highs, lows and
// closes of the SAME bucket, then the high / low widened to contain all four (a ratio's high/high can sit under its
// close/close, and 1/X turns a high into a low). The forming candle uses the rule the closed one will, so a candle never
// changes its shape when its bucket ends or the page reloads.
// ⭐ A QUIET LEG KEEPS ITS LAST PRICE (intraday). A bucket where one leg traded and another did not is a real moment for the
// ratio: the quiet leg is worth its last close, so it stands in at that price. Only inside one trading day, only after
// the leg's first trade of it, and never past the newest row of a leg whose own feed is behind (`live[i]` false): there
// the missing rows are missing data, not a quiet market. D / W / M join exactly: a day without one leg has no candle.

const finite = Number.isFinite
/** The trading day of an intraday bucket: 04:00-20:00 ET falls inside one day of a clock 8 h behind UTC, all year. */
const dayOf = (t) => Math.floor((t - 28800) / 86400)

/** One candle of the ratio from one candle per leg, or null where the math has no answer (a zero divisor). */
export function ratioBar(t, legs, evaluate) {
  const n = legs.length
  const pick = (f) => { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = legs[i][f]; return evaluate(v) }
  const o = pick('o'), a = pick('h'), b = pick('l'), c = pick('c')
  if (!finite(o) || !finite(a) || !finite(b) || !finite(c)) return null
  return { t, o, h: Math.max(o, a, b, c), l: Math.min(o, a, b, c), c, v: finite(legs[0].v) ? legs[0].v : 0 }
}

/** A leg that did not trade in the bucket, at its last close. */
const held = (bar) => ({ o: bar.c, h: bar.c, l: bar.c, c: bar.c, v: 0 })

/**
 * @param {Array<Array<{t,o,h,l,c,v}>>} legRows  each leg's rows, ascending (intraday: unix s; D/W/M: 'YYYY-MM-DD')
 * @param {(values:number[]) => number} evaluate
 * @param {{intraday?: boolean, live?: boolean[]}} [o]
 */
export function combineRows(legRows, evaluate, { intraday = false, live = null } = {}) {
  const n = legRows.length
  const out = []
  if (!n || legRows.some((r) => !r?.length)) return out
  const at = new Array(n).fill(0)
  const bars = new Array(n)
  for (;;) {
    // the next bucket any leg has (every leg's, on D / W / M, is found by the skip below)
    let t = null
    let open = false
    for (let i = 0; i < n; i++) {
      const b = legRows[i][at[i]]
      if (!b) { if (!intraday || (live && !live[i])) return out; continue }
      open = true
      if (t === null || b.t < t) t = b.t
    }
    if (!open) return out
    let ok = true
    for (let i = 0; i < n; i++) {
      const rows = legRows[i]
      const b = rows[at[i]]
      if (b && b.t === t) { bars[i] = b; at[i]++; continue }
      const prev = at[i] > 0 ? rows[at[i] - 1] : null
      if (intraday && prev && dayOf(prev.t) === dayOf(t)) bars[i] = held(prev)
      else ok = false
    }
    if (!ok) continue
    const r = ratioBar(t, bars, evaluate)
    if (r) out.push(r)
  }
}

/**
 * The forming candle: each leg's own forming candle of the newest bucket any leg is in; a leg not in it yet stands at
 * its closed row of that bucket, or (intraday, same day) its last close. null when a leg has nothing to stand on.
 * @param {Array<{dev: object|null, last: object|null, live: boolean}>} legs  `last`: the leg's newest row
 */
export function ratioDeveloping(legs, evaluate, { intraday = false } = {}) {
  let t = null
  for (const { dev } of legs) if (dev && (t === null || dev.t > t)) t = dev.t
  if (t === null) return null
  const bars = []
  for (const { dev, last, live } of legs) {
    if (!live) return null
    if (dev && dev.t === t) { bars.push(dev); continue }
    const b = dev && (!last || dev.t >= last.t) ? dev : last
    if (b && b.t === t) { bars.push(b); continue }
    if (!intraday || !b || b.t > t || dayOf(b.t) !== dayOf(t)) return null
    bars.push(held(b))
  }
  return ratioBar(t, bars, evaluate)
}
