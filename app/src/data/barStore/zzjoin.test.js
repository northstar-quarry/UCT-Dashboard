// REVIEW SCRATCH (never merged): (a) a copy that never joins its stream, (b) a frame that joins although something is missing
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { OPEN } from './testing/fakeBarsServer'
import { V } from './zzv'
import { before, after, save } from './zzreal.shared'
import { Stream, Real, press, arrow, board, aheadCut, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
const R = at(10, 5, 0), out = {}
const thin = (n, k = 0) => (sym, t) => /^T/.test(sym) && ((t / 60 + k) % n) !== 0          // (a name with a trade in one minute of n)
const real = { real: true }
const VS = (typeof process !== 'undefined' && process.env.ZZ_VS ? process.env.ZZ_VS.split(',') : ['cand', 'candfix', 'prev', 'old'])
const CASES = {
  // ── (b) a frame that joins although something is missing before it ──
  'B1 1m: the answer lacks the minute that just closed (stored at +1500), no running candle in it': (v) => { Real.lag = 1500; Real.dev = false; return press({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 }) },
  'B1d the same, with the running candle in it': (v) => { Real.lag = 1500; return press({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 }) },
  'B1l the same, pressed 20 s after the roll': (v) => { Real.lag = 1500; Real.dev = false; return press({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 20_000, am: 200 }) },
  'B1a 1m, a row ahead of the arrow key': (v) => { Real.lag = 1500; Real.dev = false; Stream.am = 200; return arrow({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 900 }) },
  'B1al a row ahead, pressed 20 s after the roll': (v) => { Real.lag = 1500; Real.dev = false; Stream.am = 200; return arrow({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 20_000 }) },
  'B2 5m: the answer has the closed bucket short of its last minute': (v) => { Real.lag = 1500; Real.dev = false; return press({ ...v, ...real }, { tf: '5', roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 }) },
  'B2l the same, pressed 20 s after the roll': (v) => { Real.lag = 1500; Real.dev = false; return press({ ...v, ...real }, { tf: '5', roll: R, ask: -300, lat: 100, rtt: 150, press: 20_000, am: 200 }) },
  'B2a 5m, a row ahead': (v) => { Real.lag = 1500; Real.dev = false; Stream.am = 200; return arrow({ ...v, ...real }, { tf: '5', roll: R, ask: -300, lat: 100, rtt: 150, press: 900 }) },
  'B2al 5m, a row ahead, pressed 20 s after the roll': (v) => { Real.lag = 1500; Real.dev = false; Stream.am = 200; return arrow({ ...v, ...real }, { tf: '5', roll: R, ask: -300, lat: 100, rtt: 150, press: 20_000 }) },
  'B3 a quiet name: the answer (now - 30 s) proves half of the minute that closed, it did trade': (v) => { Real.lag = 1500; Real.dev = false; Real.quiet = (s, t) => t * 1000 === R - 120_000; return press({ ...v, ...real }, { roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 }) },
  // ── the 60m, both grids ──
  'H1 60m regular hours, the 10:30 roll': (v) => press(v, { tf: '60', roll: at(10, 30), ask: 150, lat: 50, rtt: 250, press: 600, am: 1200, visitedAgo: 300_000 }),
  'H2 60m extended, the 11:00 roll': (v) => press(v, { tf: '60', roll: at(11, 0), ask: 150, lat: 50, rtt: 250, press: 600, am: 1200, visitedAgo: 300_000, extended: true }),
  // ── (a) a copy that never joins ──
  'A2 a row ahead: the roll between its answer and its stream, the minute bar before it; pressed 5 s after the roll': (v) => { Stream.am = 200; return arrow(v, { roll: R, ask: 150, lat: 50, rtt: 300, press: 5000 }) },
  'A2l the same, pressed 25 s after the roll': (v) => { Stream.am = 200; return arrow(v, { roll: R, ask: 150, lat: 50, rtt: 300, press: 25_000 }) },
  'A3 a name with a trade in one minute of three, rested on 10 s after the roll, pressed 15 s later': (v) => { Real.quiet = thin(3); return press({ ...v, ...real }, { roll: R, ask: -10_000, lat: 80, rtt: 150, press: 25_000, am: 300, visitedAgo: 300_000 }) },
  'A3b the same, told 5 s before a minute it trades in': (v) => { Real.quiet = thin(3, 1); return press({ ...v, ...real }, { roll: at(10, 7), ask: 5000, lat: 80, rtt: 150, press: 3000, am: 300, visitedAgo: 300_000 }) },
  'A4 07:10, extended view, a trade in one minute of four': (v) => { Real.from = OPEN - 5.5 * 3600; Real.quiet = thin(4); return press({ ...v, ...real }, { roll: at(7, 10), ask: 5000, lat: 80, rtt: 150, press: 3000, am: 300, visitedAgo: 300_000, extended: true }) },
  'A4b 07:12 (it trades in that minute)': (v) => { Real.from = OPEN - 5.5 * 3600; Real.quiet = thin(4); return press({ ...v, ...real }, { roll: at(7, 12), ask: 5000, lat: 80, rtt: 150, press: 3000, am: 300, visitedAgo: 300_000, extended: true }) },
  'A5 the open: 09:30, regular hours, rested on 300 ms after it': (v) => { Real.from = OPEN - 5.5 * 3600; return press({ ...v, ...real }, { roll: at(9, 30), ask: -300, lat: 80, rtt: 150, press: 900, am: 300, visitedAgo: 80_000 }) },
  'A6 the close: 16:00, regular hours, rested on 300 ms before it': (v) => press({ ...v, ...real }, { roll: at(16, 0), ask: 300, lat: 80, rtt: 500, press: 900, am: 300, visitedAgo: 80_000 }),
}
describe('one press', () => {
  for (const [n, f] of Object.entries(CASES)) for (const v of VS) {
    it(`${v}: ${n}`, async () => {
      const g = await f(V[v])
      out[`${n.split(' ')[0]} ${v}`] = g; save('join', out)
      expect(g.painted, 'the switch painted').toBeTruthy()
      if (v.startsWith('cand')) expect({ wrong: g.painted.wrong, missing: g.painted.missing, wrongFor: g.wrongFor, missingFor: g.missingFor }, JSON.stringify(g)).toEqual({ wrong: [], missing: [], wrongFor: 0, missingFor: 0 })
    })
  }
})
const BOARDS = {
  'C1 on screen, opened 150 ms before the roll, the stream after it': { open: 150, lat: 50, rtt: 300, am: 200 },
  'C2 on screen, every connection breaks 300 ms before the roll': { open: 5000, cut: -300, am: 200 },
  'C3 on screen, every connection breaks 300 ms before the roll, the minute bar at +2500': { open: 5000, cut: -300, am: 2500 },
  'D1 a hidden chart, opened 150 ms before the roll, the stream after it; shown 3 s after the roll': { open: 150, lat: 50, rtt: 300, am: 200, hidden: true, show: 3000 },
  'D2 a hidden chart, every connection breaks before the roll; shown 3 s after it': { open: 5000, cut: -300, am: 200, hidden: true, show: 3000 },
  'D3 a hidden chart, opened before the roll; shown 40 s after it': { open: 150, lat: 50, rtt: 300, am: 200, hidden: true, show: 40_000, till: 45_000 },
}
describe('a chart that is there already', () => {
  for (const [n, o] of Object.entries(BOARDS)) for (const v of VS) {
    it(`${v}: ${n}`, async () => {
      const g = await board(V[v], { roll: R, ...o })
      out[`${n.split(' ')[0]} ${v}`] = g; save('join', out)
      expect(g.end, JSON.stringify(g)).toMatchObject({ wrong: [], missing: [], lacks: [], stale: null })
    })
  }
})
describe('a row ahead whose stream breaks', () => {
  for (const [n, o] of Object.entries({ 'E1 across the roll, pressed 5 s after it': {}, 'E2 pressed 1 s after it': { press: 1000 }, 'E3 pressed 25 s after it': { press: 25_000 } })) for (const v of VS) {
    it(`${v}: ${n}`, async () => {
      const g = await aheadCut(V[v], { roll: R, ...o })
      out[`${n.split(' ')[0]} ${v}`] = g; save('join', out)
      expect(g.painted, 'the switch painted').toBeTruthy()
      if (v.startsWith('cand')) expect({ wrong: g.painted.wrong, missing: g.painted.missing, bad: g.bad }, JSON.stringify(g)).toEqual({ wrong: [], missing: [], bad: { wrong: 0, missing: 0, lacks: 0, stale: 0 } })
    })
  }
})
