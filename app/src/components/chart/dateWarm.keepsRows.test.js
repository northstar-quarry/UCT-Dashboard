// (2027-01-01) THE DATE BOX NAMES THE WINDOW WHOSE ROWS STAY. In two cloud counts 57 of 204 intraday date jumps read their window twice: the
// read-ahead had landed it before Enter, the page was at its bar budget, and the next landing (the list's next row at the same date) took the
// front chart's rows out again (registry `_evict`: an idle entry no chart has shown goes first). The chart found no bars at Enter and read the
// very same window once more.
//   K1 the real store at its budget: the front's rows are there at Enter, one read, the very rows the read-ahead landed
//   K2 CONTROL, the switch off: gone at Enter, and read again (as before)
//   K3 told for a typed date on an intraday pane only, the front's own window only: not a day rested on, not the present, not touch, not a daily pane
//   K4 a newer date: told again, in the older one's place
//   K5 EXPECT_MS later the rows are idle ones like any other
//   K6 a store that cannot be told: nothing breaks
//   K7 date after date: the window of the older date goes, the page stays within its budget (review of #7156)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBarStore } from '../../data/barStore'
import { createRegistry, EXPECT_MS } from '../../data/barStore/registry'
import { viewKeyFor } from '../../data/barStore/prefetch'
import { etMidnightEpoch } from '../../data/historyLake/adjust'
import { viewWindowOfDate } from './viewWindow'
import { createDateWarm, DATE_KEEP_KEY } from './dateWarm'

const NOW = Date.UTC(2026, 11, 10, 17, 0)
const ms = (iso) => Date.parse(`${iso}T00:00:00Z`)
const at = (sym, iso = '2026-09-15', tf = '5') => viewKeyFor(sym, tf, { showExtended: false, window: viewWindowOfDate(iso, tf) })
/** 04:00-20:00 New York, every 5 minutes, the weekdays from Aug 24 to Sep 15 (made-up prices) */
const ROWS = (() => {
  const out = []
  for (let d = Date.UTC(2026, 7, 24, 12); d <= Date.UTC(2026, 8, 15, 12); d += 86400000) {
    const day = new Date(d); if ([0, 6].includes(day.getUTCDay())) continue
    const m0 = etMidnightEpoch(day.toISOString().slice(0, 10))
    for (let t = m0 + 4 * 3600; t < m0 + 20 * 3600; t += 300) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
  }
  return out
})()

const still = { subscribe: () => () => {}, subscribeStatus: () => () => {}, getCandle: () => null, getPrice: () => null }
/** The store on a page whose bar budget holds one window of 2,000 rows and no second. `late`: ms an answer takes, by ticker. */
function page({ late = { AAA: 30, BBB: 60, CCC: 90 }, budget = 3000 } = {}) {
  const asked = []
  const request = vi.fn(async (url) => {
    const sym = /\/api\/bars\/([A-Z]+)/.exec(url)?.[1]
    asked.push(sym)
    await new Promise((r) => setTimeout(r, late[sym] ?? 30))
    return { ticker: sym, tf: '5', bars: ROWS.slice(-Number(/[?&]bars=(\d+)/.exec(url)[1])) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), barBudget: budget })
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  const store = createBarStore({ registry, request, io, history: null, device: null, stream: still, candle: still, prices: still,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const dw = createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW })
  const reads = (sym) => asked.filter((s) => s === sym).length
  return { dw, store, registry, reads }
}
const typed = { sym: 'AAA', neighbors: ['BBB', 'CCC'], tfs: ['5'], tf: '5', depth: 2000 }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.clear() })
afterEach(() => { vi.useRealTimers(); localStorage.clear() })

describe('the rows of a typed date stay in the store until its chart opens', () => {
  it('K1 (red first) a page at its bar budget: there at Enter, read once, the very rows the read-ahead landed', async () => {
    const p = page()
    p.dw.draft(ms('2026-09-15'), typed)
    await vi.advanceTimersByTimeAsync(45)
    const rows = p.registry.peek(at('AAA'))?.bars
    expect(rows?.length, 'NON-VACUITY: read ahead').toBeGreaterThan(1500)
    await vi.advanceTimersByTimeAsync(155)
    expect([p.reads('AAA'), p.reads('BBB'), p.reads('CCC')], 'NON-VACUITY: the rows beside it landed after it').toEqual([1, 1, 1])
    expect(p.registry.peek(at('AAA'))?.bars, 'gone at Enter').toBe(rows)
    const off = p.store.subscribe(at('AAA'), () => {}, { depth: 2000 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(p.reads('AAA'), 'the same window read again').toBe(1)
    expect(p.registry.peek(at('AAA')).bars).toBe(rows)
    off()
  })
  it('K2 CONTROL, the switch off: gone at Enter, and read again, as before', async () => {
    localStorage.setItem(DATE_KEEP_KEY, '0')
    const p = page()
    p.dw.draft(ms('2026-09-15'), typed)
    await vi.advanceTimersByTimeAsync(200)
    expect(p.reads('AAA')).toBe(1)
    expect(p.registry.peek(at('AAA'))?.bars?.length ?? 0).toBe(0)
    const off = p.store.subscribe(at('AAA'), () => {}, { depth: 2000 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(p.reads('AAA')).toBe(2)
    off()
  })
  it('K5 EXPECT_MS after the date was typed its rows are idle ones like any other', async () => {
    const p = page({ late: { AAA: 30, BBB: 60, CCC: EXPECT_MS + 200 } })
    p.dw.draft(ms('2026-09-15'), typed)
    await vi.advanceTimersByTimeAsync(EXPECT_MS)
    expect(p.registry.peek(at('AAA'))?.bars?.length, 'NON-VACUITY: kept so far').toBeGreaterThan(1500)
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.registry.has(at('AAA'))).toBe(false)
  })
  it('K7 (red first) date after date: the window of the older date goes, the newer one stays, within the budget', async () => {
    const p = page()
    const only = { ...typed, neighbors: [] }
    p.dw.draft(ms('2026-09-15'), only)
    await vi.advanceTimersByTimeAsync(100)
    expect(p.registry.peek(at('AAA'))?.bars?.length, 'NON-VACUITY: the first date is read ahead').toBeGreaterThan(1500)
    p.dw.draft(ms('2026-09-14'), only)
    await vi.advanceTimersByTimeAsync(100)
    expect(p.registry.peek(at('AAA', '2026-09-14'))?.bars?.length, 'the date in the box').toBeGreaterThan(1500)
    expect(p.registry.has(at('AAA')), 'the date before it').toBe(false)
    expect(p.registry.stats().bars).toBeLessThanOrEqual(3000)
  })
})

describe('who is told, and when', () => {
  const told = ({ touch = false } = {}) => {
    const names = []
    const store = { primeLake: vi.fn(), ensure: vi.fn(() => Promise.resolve({})), registry: { expect: (lane, sym) => names.push(`${lane} ${sym}`) } }
    return { names, store, dw: createDateWarm({ store: () => store, enabled: true, touch: () => touch, now: () => NOW }) }
  }
  it('K3 a typed date on an intraday pane, the front ticker and its own window only', () => {
    const a = told(); a.dw.draft(ms('2026-09-15'), { ...typed, tfs: ['5', '60'] })
    expect(a.names).toEqual([`date ${at('AAA')}`])
    for (const [why, o, date, extra] of [
      ['no pane timeframe (a day rested on names none)', {}, '2026-09-15', { tf: undefined }],
      ['a day rested on', {}, '2026-09-15', { rest: true }],
      ['the present', {}, '2026-12-10', {}],
      ['touch', { touch: true }, '2026-09-15', {}],
      ['a daily pane', {}, '2026-09-15', { tf: 'D', tfs: ['D', '5'] }],
    ]) {
      const b = told(o); b.dw.draft(ms(date), { ...typed, ...extra })
      expect(b.names, why).toEqual([])
    }
    const c = told(); c.dw.draft(null, typed)
    expect(c.names, 'no date').toEqual([])
    localStorage.setItem(DATE_KEEP_KEY, '0')
    const d = told(); d.dw.draft(ms('2026-09-15'), typed)
    expect(d.names, 'the switch off').toEqual([])
    expect(d.store.ensure, 'and the read ahead is as it was').toHaveBeenCalledTimes(3)
  })
  it('K4 a newer date tells it again, the same date does not', () => {
    const a = told()
    a.dw.draft(ms('2026-09-15'), typed); a.dw.draft(ms('2026-09-15'), typed)
    expect(a.names).toEqual([`date ${at('AAA')}`])
    a.dw.draft(ms('2026-09-14'), typed)
    expect(a.names).toEqual([`date ${at('AAA')}`, `date ${at('AAA', '2026-09-14')}`])
  })
  it('K6 a store that cannot be told, or that throws: the reads go out all the same', () => {
    for (const registry of [undefined, {}, { expect: () => { throw new Error('no') } }]) {
      const ensure = vi.fn(() => Promise.resolve({}))
      const dw = createDateWarm({ store: () => ({ primeLake: () => {}, ensure, registry }), enabled: true, touch: () => false, now: () => NOW })
      expect(() => dw.draft(ms('2026-09-15'), typed)).not.toThrow()
      expect(ensure).toHaveBeenCalledTimes(3)
    }
  })
})
