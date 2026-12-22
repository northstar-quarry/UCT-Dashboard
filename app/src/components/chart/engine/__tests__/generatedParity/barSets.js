// app/src/components/chart/engine/__tests__/generatedParity/barSets.js
//
// The bars a generated script is run over: seeded, in the product's own daily shape (an ISO date, weekdays only).
import { rngOf } from './rng.js'

export const BAR_KINDS = Object.freeze(['walk', 'gaps', 'flat', 'novolume', 'tiny', 'huge'])
/** The histories each script meets. 1 and 2 bars are the first-bar rules; 600 is past every generated window. */
export const BAR_COUNTS = Object.freeze([1, 2, 7, 40, 160, 600])

const PRICE = { tiny: 0.00042, huge: 734000 }
const round = (v, unit) => Number((Math.round(v / unit) * unit).toFixed(8))

export function makeBars(kind, n, seed, start = '2019-03-04') {
  const r = rngOf(seed)
  const base = PRICE[kind] || 100
  const unit = kind === 'tiny' ? 0.0000001 : 0.01
  const step = base * 0.012
  let day = Date.parse(`${start}T00:00:00Z`)
  let c = base
  let flat = 0
  const out = []
  while (out.length < n) {
    const wd = new Date(day).getUTCDay()
    const t = new Date(day).toISOString().slice(0, 10)
    day += 86400000
    if (wd === 0 || wd === 6) continue
    if (kind === 'flat' && flat === 0 && r.chance(0.08)) flat = r.int(5, 30)
    if (flat > 0) { flat -= 1; out.push({ t, o: c, h: c, l: c, c, v: 1000 }); continue }
    const jump = kind === 'gaps' && r.chance(0.12) ? (r.next() - 0.5) * base * 0.25 : 0
    const o = Math.max(base * 0.05, round(c + jump + (r.next() - 0.5) * step * 0.4, unit))
    c = Math.max(base * 0.05, round(o + (r.next() - 0.5) * 2 * step, unit))
    c = round(c, unit)
    const h = round(Math.max(o, c) + r.next() * step * 0.6, unit)
    const l = round(Math.max(base * 0.02, Math.min(o, c) - r.next() * step * 0.6), unit)
    const v = kind === 'novolume' && r.chance(0.35) ? (r.chance(0.5) ? 0 : null) : 1000 + r.int(0, 5000000)
    out.push({ t, o, h, l, c, v })
  }
  return out
}

/** The bar sets of one script: every length class over the seeds, every kind reached (six kinds, six lengths). */
export function barSetsFor(seed, count = BAR_COUNTS.length) {
  const out = []
  for (let i = 0; i < count; i += 1) {
    const kind = BAR_KINDS[(seed + i) % BAR_KINDS.length]
    const n = BAR_COUNTS[BAR_COUNTS.length - 1 - (i % BAR_COUNTS.length)]
    out.push({ kind, n, seed: seed * 7 + i })
  }
  return out
}
