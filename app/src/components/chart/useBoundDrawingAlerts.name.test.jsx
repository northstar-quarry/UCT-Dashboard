// @vitest-environment jsdom
/* AN ALERT FROM BEFORE THE SERVER COUNTED CANDLES does not say where its line stands on a chart (`candle_mark` null).
 * The first chart on screen that shows the line says it, once; the price of the alert is not touched (2026-12-29).
 * The charts are the hook itself, with the board handle a widget gives its layers. All prices are synthetic.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { mutate } from 'swr'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import useBoundDrawingAlerts, { _resetBoundAlertSync } from './useBoundDrawingAlerts'
import { anchorsForDrawing } from './drawingAlertAnchors'
import { fromChartTime } from './barTime'

vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))

// two regular sessions of five minutes, Tue 17 and Wed 18 November 2026 (New York = UTC-5); round the clock: from Tuesday 0:00 UTC
const at = (d, h, m = 0) => Date.UTC(2026, 10, d, h, m) / 1000
const RTH = [17, 18].flatMap((d) => Array.from({ length: 78 }, (_, i) => ({ t: at(d, 14, 30) + i * 300, c: 104 })))
const ALL = Array.from({ length: 500 }, (_, i) => ({ t: at(17, 0) + i * 300, c: 104 }))
const WEEKS = Array.from({ length: 30 }, (_, i) => ({ t: new Date(Date.UTC(2026, 4, 1 + 7 * i)).toISOString().slice(0, 10), c: 104 }))
const line = (id, rows, price = 104) => ({ id, type: 'trendline', tb: 'unix', points: [{ time: rows[5].t, price: 100 }, { time: rows[28].t, price }] })
/** What the door for the mark gets: the mark, and nothing a server could take for a move. */
const said = (d, rows, tf) => ({ candle_mark: body(d, rows, tf).candle_mark, door: 'mark' })
const body = (d, rows, tf) => anchorsForDrawing(d, { bars: rows, tf, etOffset: fromChartTime })

let list = [], sent = []
const rest = (ms = 150) => act(() => new Promise((r) => setTimeout(r, ms)))
beforeEach(async () => {
  _resetBoundAlertSync(); list = []; sent = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'PATCH') { sent.push({ ...JSON.parse(init.body), ...(url.endsWith('/mark') ? { door: 'mark' } : {}) }); return { ok: true, status: 200, json: async () => ({ ok: true }) } }
    return { ok: true, status: 200, json: async () => list.map((a) => ({ ...a })) }
  }))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** The alert as the server holds it: the line's own geometry, and what it knows of the chart. */
const held = (sym, d, rows, tf, more = { candle_mark: null }) => {
  const { candle_mark: _m, ...geom } = body(d, rows, tf)
  list = [...list, { id: list.length + 1, sym, is_active: true, direction: 'above', drawing_id: d.id, ...geom, ...more }]
}
const show = async (sym, d, rows, tf, shown = true) => {
  const vis = createBoardVisibility({ layer: true, current: true })
  if (!shown) vis.set('hidden')
  const getBars = () => rows
  let drawings = [d]
  const h = renderHook(() => useBoundDrawingAlerts({ sym, drawings, tf, etOffset: fromChartTime, getBars }), { wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider> })
  await rest()
  expect(h.result.current.length, 'NON-VACUITY: the alert list is known').toBeGreaterThan(0)
  return { vis, again: async (next = drawings) => { drawings = [...next]; h.rerender(); await rest() } }
}

it('N1 the chart on screen names itself, once, and marks it as no move', async () => {
  const d = line('N1', RTH)
  held('AAA', d, RTH, '5')
  const w = await show('AAA', d, RTH, '5')
  expect(sent).toEqual([said(d, RTH, '5')])
  expect(sent[0].candle_mark).toMatch(/^5:rth 100 100 /)
  await w.again(); await show('AAA', d, RTH, '5')
  expect(sent).toHaveLength(1)
})

it('N2 a hidden layer says nothing; shown, it does', async () => {
  const d = line('N2', RTH)
  held('AAA', d, RTH, '5')
  const w = await show('AAA', d, RTH, '5', false)
  expect(sent).toEqual([])
  act(() => w.vis.set('visible')); await w.again()
  expect(sent).toEqual([said(d, RTH, '5')])
})

it.each([
  ['the server knows it', { candle_mark: '5:ext 100 40 1795012200 104 0.1' }],
  ['a server that does not count candles yet', {}],
])('N3 nothing to say: %s', async (_, more) => {
  const d = line('N3', RTH)
  held('AAA', d, RTH, '5', more)
  await show('AAA', d, RTH, '5')
  expect(sent).toEqual([])
})

it.each([['a future', 'ES1!', []], ['a coin', 'BTCUSD', ['5:all 100 100']]])('N4 candles round the clock: %s', async (_, sym, marks) => {
  const d = line('N4', ALL)
  held(sym, d, ALL, '5')
  await show(sym, d, ALL, '5')
  expect(sent.map((s) => s.candle_mark.split(' ').slice(0, 3).join(' '))).toEqual(marks)
})

it('N5 a weekly chart does not say it: the line can be a daily one', async () => {
  const d = line('N5', WEEKS)
  held('AAA', d, WEEKS, 'W')
  await show('AAA', d, WEEKS, 'W')
  expect(sent).toEqual([])
})

it('N7 the line stands elsewhere than its alert: one write that moves it, and no other', async () => {
  const d = line('N7', RTH), was = line('N7', RTH, 102)
  held('AAA', was, RTH, '5')
  await show('AAA', d, RTH, '5')
  expect(sent).toEqual([body(d, RTH, '5')])
})

it('N8 an old line past the last candle: another chart gives its end another time, and still says where the line stands', async () => {
  const rows = RTH.slice(0, 102), wide = rows.filter((_, i) => i % 3 === 0)
  const d = { id: 'N8', type: 'trendline', tb: 'unix', points: [{ time: rows[60].t, price: 100 }, { time: rows[99].t, price: 104, futureBars: 6 }] }
  held('AAA', d, rows, '5')
  expect(body(d, wide, '15').anchor_t2, 'NON-VACUITY: another time').not.toBe(list[0].anchor_t2)
  await show('AAA', d, wide, '15')
  expect(sent).toEqual([said(d, wide, '15')])
})

it('N6 a line somebody moved is written as a move, with its chart', async () => {
  const d = line('N6', RTH), moved = line('N6', RTH, 103)
  held('AAA', d, RTH, '5', { candle_mark: body(d, RTH, '5').candle_mark })
  const w = await show('AAA', d, RTH, '5')
  await w.again([moved])
  expect(sent).toEqual([body(moved, RTH, '5')])
  expect(sent[0]).toMatchObject({ target_price: 103, candle_mark: expect.stringMatching(/^5:rth 100 100 /) })
})
