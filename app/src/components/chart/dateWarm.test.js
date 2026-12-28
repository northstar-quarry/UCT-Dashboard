// The date warmed digit by digit (zero-network plan PR 1.2, 2026-11-28): chart/dateWarm.js over a stub store facade.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDateWarm, DATE_WARM_NEIGHBORS } from './dateWarm'
import { parseDate } from './dateText'
import { viewKeyFor } from '../../data/barStore/prefetch'
import { viewWindowOfDate } from './viewWindow'

const NOW = Date.UTC(2026, 10, 27, 17)   // Fri 2026-11-27, midday ET
function rig({ touch = false } = {}) {
  const calls = []
  const store = { primeLake: vi.fn((key, o) => calls.push({ key, signal: o?.signal })) }
  const dw = createDateWarm({ store: () => store, enabled: true, touch: () => touch, now: () => NOW })
  return { dw, calls, store }
}
const ms = (iso) => Date.parse(`${iso}T00:00:00Z`)
const ctx = { sym: 'AAA', neighbors: ['BBB', 'CCC', 'DDD'], tfs: ['5', '15', 'D'], showExtended: false }

describe('the front chart own window is read into the store ahead of Go (2026-12-02, zero-network item 3)', () => {
  const rig2 = ({ carries = true } = {}) => {
    const ensured = []
    const store = {
      primeLake: vi.fn(),
      lakeCarriesWindow: vi.fn(() => carries),
      ensure: vi.fn((key, o) => { ensured.push({ key, o }); return Promise.resolve({}) }),
    }
    return { dw: createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW }), ensured, store }
  }
  const keyOf = (s, tf, iso = '2006-03-14') => viewKeyFor(s, tf, { showExtended: false, window: viewWindowOfDate(iso, tf) })
  // ⚡ (2026-12-09, GO TO A DATE: the first row click after a jump waited 94-399 ms on its row's window) the rows warmed
  // beside the front are READ too, on the pane's own timeframe only: held at Go, as the front's is
  it('the reads: the front symbol AND the rows warmed beside it, on the pane own timeframe only, background, a warm, under the draft signal', () => {
    const { dw, ensured, store } = rig2()
    dw.draft(ms('2006-03-14'), { ...ctx, tf: '5' })
    expect(DATE_WARM_NEIGHBORS).toBe(2)
    expect(ensured.map((e) => e.key)).toEqual([keyOf('AAA', '5'), keyOf('BBB', '5'), keyOf('CCC', '5')])
    expect(ensured.map((e) => e.key), 'never a row past the warmed ones, never another timeframe').not.toContain(keyOf('DDD', '5'))
    for (const e of ensured) {
      expect(e.o).toMatchObject({ priority: 'background', warm: true, race: true })
      expect(e.o.signal.aborted).toBe(false)
    }
    expect(store.primeLake).toHaveBeenCalledTimes(6)                      // the primes are unchanged
    dw.draft(ms('2006-03-15'), { ...ctx, tf: '5' })
    expect(ensured.slice(0, 3).every((e) => e.o.signal.aborted), 'a newer date gives every older read up').toBe(true)
    expect(ensured.slice(3).map((e) => e.key)).toEqual([keyOf('AAA', '5', '2006-03-15'), keyOf('BBB', '5', '2006-03-15'), keyOf('CCC', '5', '2006-03-15')])
  })
  it('no read: no pane timeframe told (CONTROL of the rail above), a D pane, a store without ensure', async () => {
    const a = rig2(); a.dw.draft(ms('2006-03-14'), ctx)
    expect(a.ensured).toEqual([])
    const b = rig2(); b.dw.draft(ms('2006-03-14'), { ...ctx, tf: 'D' })
    expect(b.ensured).toEqual([])
    const { dw, calls } = rig()                                           // the older stub store: primeLake only
    expect(() => dw.draft(ms('2006-03-14'), { ...ctx, tf: '5' })).not.toThrow()
    expect(calls.length).toBe(6)
  })
  // ⚡ (2026-12-19, the date sweeps: a window the lake does not carry waited at Go on the server's `to=` read, p50 668 ms)
  it('a window the lake does NOT carry is read ahead too (the server answers it), raced, under the draft signal', () => {
    const { dw, ensured, store } = rig2({ carries: false })
    dw.draft(ms('2006-03-14'), { ...ctx, tf: '5' })
    expect(ensured.map((e) => e.key)).toEqual([keyOf('AAA', '5'), keyOf('BBB', '5'), keyOf('CCC', '5')])
    for (const e of ensured) expect(e.o).toMatchObject({ priority: 'background', warm: true, race: true })
    expect(store.lakeCarriesWindow).not.toHaveBeenCalled()
  })
  it('(2026-12-10) the read carries the rows the view draws at the date: a wide view is not painted short, then filled', () => {
    const { dw, ensured } = rig2()
    dw.draft(ms('2006-03-14'), { ...ctx, tf: '5', depth: 7419 })
    expect(ensured.length).toBe(3)
    for (const e of ensured) expect(e.o.depth).toBe(7419)
  })
  it('(2026-12-26, R4) ...and the drawn rows that view needs, on every read-ahead; none named, none sent', () => {
    const { dw, ensured } = rig2()
    dw.draft(ms('2006-03-14'), { ...ctx, tf: '5', depth: 19000, drawn: 7719 })
    expect(ensured.length).toBe(3)
    for (const e of ensured) expect(e.o).toMatchObject({ depth: 19000, drawn: 7719 })
    const b = rig2()
    b.dw.draft(ms('2006-03-14'), { ...ctx, tf: '5', depth: 19000 })
    for (const e of b.ensured) expect(e.o.drawn).toBeUndefined()
  })
  it('(2026-12-10) wiring: the date box gives its draft the rows of the view Go would give', () => {
    const src = readFileSync(join(process.cwd(), 'src/pages/charts/widgets/ChartWidget.jsx'), 'utf8')
    expect(src).toContain('const width = Number.isFinite(ms) ? dateNavRef.current?.anchorFor?.(ms)?.width : null')
    expect(src).toContain('depth: width > 0 ? windowReadRows(rowsLeftOfDate(width), !!paneExtRef.current) : 0,')
    // (2026-12-26, R4) ...and the drawn rows of that view, all its read-ahead lands (network `_trimWindow`)
    // ...raised by the page's charts' studies' lookback (review of #6571 F1: windowLookback)
    expect(src).toContain('drawn: width > 0 ? drawnWithLookback(windowDrawnRows(rowsLeftOfDate(width), !!paneExtRef.current), pageWindowLookback(c.tf, !!paneExtRef.current)) : 0 })')
  })
  it('a read that rejects or throws breaks nothing', async () => {
    const store = { primeLake: vi.fn(), lakeCarriesWindow: () => true, ensure: vi.fn(() => Promise.reject(new Error('x'))) }
    const dw = createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW })
    expect(dw.draft(ms('2006-03-14'), { ...ctx, tf: '5' }).length).toBe(6)
    await Promise.resolve(); await Promise.resolve()
    store.ensure = vi.fn(() => { throw new Error('y') })
    expect(dw.draft(ms('2006-03-15'), { ...ctx, tf: '5' }).length).toBe(6)
  })
})

describe('createDateWarm', () => {
  it('a whole date primes the window keys of the front symbol and its next row each side, on every intraday tf', () => {
    const { dw, calls } = rig()
    const keys = dw.draft(ms('2006-03-14'), ctx)
    const want = []
    for (const tf of ['5', '15']) for (const s of ['AAA', 'BBB', 'CCC']) want.push(viewKeyFor(s, tf, { showExtended: false, window: viewWindowOfDate('2006-03-14', tf) }))
    expect(DATE_WARM_NEIGHBORS).toBe(2)
    expect(keys).toEqual(want)
    expect(calls.map((c) => c.key)).toEqual(want)
    expect(keys.every((k) => k.includes('@to='))).toBe(true)
    expect(calls.every((c) => c.signal && !c.signal.aborted)).toBe(true)
  })

  it('a newer text aborts the older; the same date again keeps it and asks nothing', () => {
    const { dw, calls } = rig()
    dw.draft(ms('2006-03-14'), ctx)
    const first = calls.slice()
    expect(dw.draft(ms('2006-03-14'), ctx)).toEqual([])
    expect(first.every((c) => !c.signal.aborted)).toBe(true)
    dw.draft(ms('2006-03-15'), ctx)
    expect(first.every((c) => c.signal.aborted), 'the older date given up').toBe(true)
    expect(calls.slice(first.length).every((c) => !c.signal.aborted)).toBe(true)
    dw.draft(null, ctx)   // the text is no date any more
    expect(calls.every((c) => c.signal.aborted)).toBe(true)
  })

  it('nothing on the touch tier, at or past the present, on D/W/M only, or with no symbol', () => {
    expect(rig({ touch: true }).dw.draft(ms('2006-03-14'), ctx)).toEqual([])
    const { dw, store } = rig()
    expect(dw.draft(ms('2026-11-27'), ctx)).toEqual([])
    expect(dw.draft(ms('2027-01-04'), ctx)).toEqual([])
    expect(dw.draft(ms('2006-03-14'), { ...ctx, tfs: ['D', 'W'] })).toEqual([])
    expect(dw.draft(ms('2006-03-14'), { ...ctx, sym: '' })).toEqual([])
    expect(store.primeLake).not.toHaveBeenCalled()
  })
})

describe('parseDate (the one parser: Enter and the warm agree)', () => {
  // ⛔ (2026-12-19, the date sweeps: 372 of 1,406 window reads named the wrong date) "03/14/20" is the box two keystrokes
  // before "03/14/2024": a draft is a date only once its year is 4 digits. Enter still reads a 2-digit year as 20YY.
  it('a draft is a date once its year is 4 digits; it is the date Enter parses', () => {
    expect(parseDate('3/14/2006', { whole: true })).toBe(ms('2006-03-14'))
    expect(parseDate('3/14/06', { whole: true }), 'a 2-digit year is no draft date yet (it may become 2006 or 0600...)').toBe(null)
    expect(parseDate('03/14/20', { whole: true }), 'the 2020 the sweeps warmed while 2024 was typed').toBe(null)
    expect(parseDate('3/14/06'), 'Enter still goes to 2006').toBe(ms('2006-03-14'))
    for (const t of ['', '3', '3/1', '3/14/', '3/14/2', '3/14/20', '3/14/200', '13/1/2006']) expect(parseDate(t, { whole: true }), t).toBe(null)
    for (const t of ['3/14/2006', '12/1/2016', '2/30/2006']) expect(parseDate(t, { whole: true }), t).toBe(parseDate(t))
  })
})
