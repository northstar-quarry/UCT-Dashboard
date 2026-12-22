// THE DRAFT BEFORE ITS YEAR IS WHOLE (2026-12-22): chart/dateWarm `ahead` over a stub store facade.
// The date sweeps of 12-20/12-21 (387 scored jumps on builds holding #5461 and #5524): 68 of the 113 late jumps waited on
// rows that were not on the page at Enter; the read-ahead starts ~205 ms before Enter, when the year is whole, and a lake
// piece the edge had never read takes longer than that. Rails:
//   A1 month and day typed: the edge is asked for the front chart's window on every year the draft can still become
//   A2 the month only: the window ending the month's last day, all or nothing; not even the month: every month's
//   A3 a further key refines: the same ask is nothing new, and nothing in flight is given up for it
//   A4 the year whole: the asks already out run on; the edit ended, a text that is no draft, another chart: given up
//   A5 nothing on the touch tier, on D/W/M, with the store off, without the facade's method, at or past today
//   A6 the FRONT symbol's read-ahead is `wanted` (its lake pieces asked at once); the rows beside it are not
//   A7 wiring: the date box gives every draft to `ahead`, with the rows of the view Go would give
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDateWarm, DATE_AHEAD_FIRST_YEAR, DATE_AHEAD_SPAN_AT } from './dateWarm'
import { maskMDY } from './dateText'
import { viewKeyFor } from '../../data/barStore/prefetch'
import { viewWindowOfDate } from './viewWindow'

const NOW = Date.UTC(2026, 10, 27, 17)   // Fri 2026-11-27, midday ET
const keyOf = (s, tf, iso) => viewKeyFor(s, tf, { showExtended: false, window: viewWindowOfDate(iso, tf) })
function rig({ touch = false, enabled = true, method = true } = {}) {
  const asks = []
  const store = {
    primeLake: vi.fn(),
    ensure: vi.fn(() => Promise.resolve({})),
    ...(method ? { lakeEdgeWarmWindows: vi.fn((keys, o) => { asks.push({ keys, o }); return Promise.resolve(keys.length) }) } : {}),
  }
  return { dw: createDateWarm({ store: () => store, enabled, touch: () => touch, now: () => NOW }), asks, store }
}
const ctx = { sym: 'aaa', tf: '5', showExtended: false }

describe('the date box warms the edge while the date is typed', () => {
  it('A1 "3/14": the front symbol\'s window on every year 2003..this one, the newest first, pieces capped (not all or nothing)', () => {
    const { dw, asks } = rig()
    const keys = dw.ahead('3/14', ctx)
    expect(DATE_AHEAD_FIRST_YEAR).toBe(2003)
    const want = []
    for (let y = 2026; y >= 2003; y -= 1) want.push(keyOf('AAA', '5', `${y}-03-14`))
    expect(keys).toEqual(want)
    expect(asks.length).toBe(1)
    expect(asks[0].keys).toEqual(want)
    expect(asks[0].o.signal.aborted).toBe(false)
    expect(asks[0].o.bars, 'no depth told: the feed\'s own count').toBeUndefined()
    expect(asks[0].o.whole, 'the day is typed: the likeliest pieces up to the cap').toBeUndefined()
  })
  it('A1 the rows of Go\'s view go with it (`depth`), and a day not reached yet this year is left out', () => {
    const { dw, asks } = rig()
    const keys = dw.ahead('12/24/', { ...ctx, depth: 7000 })
    expect(asks[0].o.bars).toBe(7000)
    expect(keys[0], '2026-12-24 is after today (2026-11-27)').toBe(keyOf('AAA', '5', '2025-12-24'))
    expect(keys.length).toBe(23)
    expect(dw.ahead('11/27/', ctx)[0], 'today is the present, never a window').toBe(keyOf('AAA', '5', '2025-11-27'))
  })
  it('A2 the month only ("03", "2"): the window ending its last day, each year, ALL OR NOTHING', () => {
    const { dw, asks } = rig()
    const keys = dw.ahead('03', ctx)
    const want = []
    for (let y = 2026; y >= 2003; y -= 1) want.push(keyOf('AAA', '5', `${y}-03-31`))
    expect(keys).toEqual(want)
    expect(asks[0].o.whole, 'a draft this open asks every piece it names or none').toBe(true)
    const feb = rig()
    const k2 = feb.dw.ahead('2', ctx)
    expect(k2.slice(0, 3)).toEqual([keyOf('AAA', '5', '2026-02-28'), keyOf('AAA', '5', '2025-02-28'), keyOf('AAA', '5', '2024-02-29')])
    expect(feb.asks[0].o.whole).toBe(true)
  })
  it('A2 not even the month ("0", "1"): every month\'s last day, each year, the newest first, ALL OR NOTHING', () => {
    const { dw, asks } = rig()
    const keys = dw.ahead('0', { ...ctx, tf: '60' })
    expect(keys.slice(0, 3), 'December and November 2026 end after today').toEqual([keyOf('AAA', '60', '2026-10-31'), keyOf('AAA', '60', '2026-09-30'), keyOf('AAA', '60', '2026-08-31')])
    expect(keys.length).toBe(10 + 23 * 12)
    expect(keys.at(-1)).toBe(keyOf('AAA', '60', '2003-01-31'))
    expect(asks[0].o.whole).toBe(true)
  })
  it('A3 "03142006" as the box shows it: three asks (nothing, the month, the day), one signal, none given up', () => {
    const { dw, asks } = rig()
    let raw = ''
    const out = []
    for (const ch of '03142006') { raw += ch; out.push(dw.ahead(maskMDY(raw), ctx).length) }
    expect(out, '"0", "03", "03/1" (the month again), "03/14", then the year: nothing new').toEqual([286, 24, 0, 24, 0, 0, 0, 0])
    expect(asks.length).toBe(3)
    expect(asks.map((a) => a.o.whole)).toEqual([true, true, undefined])
    expect(new Set(asks.map((a) => a.o.signal)).size, 'one edit, one signal').toBe(1)
    expect(asks[0].o.signal.aborted, 'the whole date never aborts the pieces it reads next').toBe(false)
  })
  it('A3 a corrected day asks again and gives nothing up (its pieces are mostly the same); a digit of the year asks nothing', () => {
    const { dw, asks } = rig()
    dw.ahead('3/14/', ctx)
    expect(dw.ahead('3/14/2', ctx)).toEqual([])
    expect(dw.ahead('3/14/200', ctx)).toEqual([])
    expect(asks.length).toBe(1)
    const k = dw.ahead('3/15/', ctx)
    expect(asks.length).toBe(2)
    expect(k[0]).toBe(keyOf('AAA', '5', '2026-03-15'))
    expect(asks[0].o.signal.aborted).toBe(false)
    expect(dw.ahead('3/14/', ctx), 'asked in this edit already').toEqual([])
  })
  it('A4 the year whole: the asks run on. The edit ended, a text that is no draft, another chart, cancel: given up', () => {
    const { dw, asks } = rig()
    dw.ahead('3/14/200', ctx)
    expect(dw.ahead('3/14/2006', ctx)).toEqual([])
    expect(asks[0].o.signal.aborted).toBe(false)
    expect(dw.ahead('3/14/200', ctx), 'back one digit: the same draft').toEqual([])
    expect(asks.length).toBe(1)
    dw.ahead('', ctx)
    expect(asks[0].o.signal.aborted, 'the edit ended').toBe(true)
    expect(dw.ahead('3/14/', ctx).length, 'a new edit asks again').toBe(24)
    expect(asks[1].o.signal.aborted).toBe(false)
    const b = rig(); b.dw.ahead('3/14/', ctx); b.dw.ahead('13/1', ctx)
    expect(b.asks[0].o.signal.aborted, '"13/1" is no draft of a date').toBe(true)
    const c = rig(); c.dw.ahead('3/14/', ctx); c.dw.cancel()
    expect(c.asks[0].o.signal.aborted, 'cancel (the pane goes)').toBe(true)
    const d = rig(); d.dw.ahead('3/14/', ctx); d.dw.ahead('3/14/', { ...ctx, tf: '15' })
    expect(d.asks.length, 'another timeframe is another series').toBe(2)
    expect(d.asks[0].o.signal.aborted, 'the chart it was for is gone').toBe(true)
    expect(d.asks[1].keys[0]).toBe(keyOf('AAA', '15', '2026-03-14'))
    expect(d.asks[1].o.signal.aborted).toBe(false)
    const e = rig(); e.dw.ahead('3/14/', ctx); e.dw.ahead('3/14/', { ...ctx, sym: 'BBB' })
    expect(e.asks[0].o.signal.aborted, 'another symbol').toBe(true)
    expect(e.asks[1].keys[0]).toBe(keyOf('BBB', '5', '2026-03-14'))
  })
  it('A5 nothing: the touch tier, D/W/M, a custom timeframe, the store off, a facade without the method, no symbol', () => {
    for (const [name, r, c] of [
      ['touch', rig({ touch: true }), ctx], ['D', rig(), { ...ctx, tf: 'D' }], ['W', rig(), { ...ctx, tf: 'W' }],
      ['no tf', rig(), { sym: 'AAA' }], ['custom 7m', rig(), { ...ctx, tf: '7' }], ['store off', rig({ enabled: false }), ctx],
      ['no symbol', rig(), { ...ctx, sym: '' }],
    ]) {
      expect(r.dw.ahead('3/14/', c), name).toEqual([])
      expect(r.asks, name).toEqual([])
    }
    const old = rig({ method: false })
    expect(() => old.dw.ahead('3/14/', ctx)).not.toThrow()
    expect(old.dw.ahead('3/14/', ctx)).toEqual([])
  })
  it('A5 a store whose warm throws or rejects breaks nothing', async () => {
    const store = { lakeEdgeWarmWindows: vi.fn(() => { throw new Error('x') }) }
    const dw = createDateWarm({ store: () => store, enabled: true, touch: () => false, now: () => NOW })
    expect(() => dw.ahead('3/14/', ctx)).not.toThrow()
    const store2 = { lakeEdgeWarmWindows: vi.fn(() => Promise.reject(new Error('y'))) }
    const dw2 = createDateWarm({ store: () => store2, enabled: true, touch: () => false, now: () => NOW })
    expect(dw2.ahead('3/14/', ctx).length).toBe(24)
    await Promise.resolve(); await Promise.resolve()
  })
  it('A6 the whole date: the FRONT symbol\'s read-ahead is wanted, the rows beside it are not (CONTROL)', () => {
    const { dw, store } = rig()
    dw.draft(Date.parse('2006-03-14T00:00:00Z'), { sym: 'AAA', neighbors: ['BBB', 'CCC'], tfs: ['5'], tf: '5' })
    const by = Object.fromEntries(store.ensure.mock.calls.map(([key, o]) => [key, o]))
    expect(Object.keys(by)).toEqual([keyOf('AAA', '5', '2006-03-14'), keyOf('BBB', '5', '2006-03-14'), keyOf('CCC', '5', '2006-03-14')])
    expect(by[keyOf('AAA', '5', '2006-03-14')]).toMatchObject({ priority: 'background', warm: true, race: true, wanted: true })
    expect(by[keyOf('BBB', '5', '2006-03-14')].wanted, 'a row beside it keeps its turn').toBeUndefined()
    expect(by[keyOf('CCC', '5', '2006-03-14')].wanted).toBeUndefined()
  })
  it('A7 wiring: every draft of the date box reaches `ahead`, with the rows of the view Go would give at any past date', () => {
    const src = readFileSync(join(process.cwd(), 'src/pages/charts/widgets/ChartWidget.jsx'), 'utf8')
    expect(src).toContain('const span = dateNavRef.current?.anchorFor?.(DATE_AHEAD_SPAN_AT)?.width')
    expect(src).toContain('dateWarm.ahead(text, { sym: c.sym, tf: c.tf, showExtended: !!paneExtRef.current, depth: span > 0 ? windowReadRows(rowsLeftOfDate(span), !!paneExtRef.current) : 0 })')
    expect(new Date(DATE_AHEAD_SPAN_AT).toISOString().slice(0, 10), 'a past day: anchorFor answers the span, not the present').toBe('2004-01-02')
  })
})
