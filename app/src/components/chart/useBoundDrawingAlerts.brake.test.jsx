// @vitest-environment jsdom
/* An alert on a line that ends PAST THE LAST CANDLE is written only when somebody moves the line, by a chart on screen, once.
 *
 * That end is "a candle plus N bars", so every timeframe counts another time for it. One 5-minute chart whose hidden layer
 * was on the daily rewrote its alert 73 times in 3 seconds (2026-12-29), the price jumping between the two answers.
 * Here the charts are the hook itself, with the real board handle a widget gives its two layers, against a server that
 * keeps what it is sent. All prices are synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { SWRConfig, mutate } from 'swr'
import { BoardVisibilityContext, boardHiddenNow, createBoardVisibility } from './boardVisibility'
import useBoundDrawingAlerts, { _resetBoundAlertSync } from './useBoundDrawingAlerts'
import { anchorsForDrawing, geometrySignature } from './drawingAlertAnchors'
import { fromChartTime } from './barTime'

vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))

const LAST = Math.floor(Date.now() / 300_000) * 300
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const rows = (last, at) => Array.from({ length: 200 }, (_, i) => ({ t: at(199 - i, last), o: 104, h: 105, l: 103, c: 104, v: 1 }))
const five = (last) => rows(last, (back) => last - back * 300)
const M5 = { tf: '5', bars: five(LAST) }
const DAY = { tf: 'D', bars: rows(LAST, (back) => iso(LAST - back * 86400)) }

const line = (id, over = {}) => ({ id, type: 'trendline', tb: 'unix', points: [{ time: LAST - 10 * 86400, price: 100 }, { time: LAST, price: 110, futureBars: 12, ...over }] })
const other = { id: 'other-line', type: 'horizontal', points: [{ price: 50 }] }
const geom = (d, c) => anchorsForDrawing(d, { bars: c.bars, tf: c.tf, etOffset: fromChartTime })
const armed = (sym, d, c = M5, id = 1) => ({ id, sym, is_active: true, direction: 'above', drawing_id: d.id, ...geom(d, c) })

let list = [], patches = [], deletes = [], refuse = 0, slow = 5
const row = (id) => list.find((a) => a.drawing_id === id)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = (ms = 120) => act(() => wait(ms))
beforeEach(async () => {
  _resetBoundAlertSync(); list = []; patches = []; deletes = []; refuse = 0; slow = 5
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const did = decodeURIComponent(String(url).split('/bound/')[1] || '')
    await wait(slow)
    if (init?.method === 'PATCH') {
      if (refuse > 0) { refuse -= 1; patches.push({ refused: true }); return { ok: false, status: 500, json: async () => ({}) } }
      const body = JSON.parse(init.body)
      patches.push(body); list = list.map((a) => (a.drawing_id === did ? { ...a, ...body } : a))
    } else if (init?.method === 'DELETE') {
      deletes.push(did); list = list.filter((a) => a.drawing_id !== did)
    } else return { ok: true, status: 200, json: async () => list.map((a) => ({ ...a })) }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

let n = 100
/** The member's alert list changes for a reason of its own (an alert on another ticker): every chart looks again. */
const listChanges = async () => {
  n += 1
  list = [...list, { id: n, sym: 'ZZZ', is_active: true, alert_type: 'line', target_price: n, drawing_id: null }]
  await act(async () => { await mutate((k) => typeof k === 'string' && k.startsWith('/api/watchlist-alerts')) })
  await rest()
}
/** One layer of a chart widget, its reads quiet while it is hidden (as ChartWidget gives them). */
const layer = (shown = true) => {
  const vis = createBoardVisibility({ layer: true, current: true })
  if (!shown) vis.set('hidden')
  const config = { isVisible: () => !boardHiddenNow(vis) }
  return { vis, wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}><SWRConfig value={config}>{children}</SWRConfig></BoardVisibilityContext.Provider> }
}
/** One chart: `bars` through a ref, as StockChart gives them (a stable getBars). */
const chart = (sym, c, drawings, { wrapper = layer().wrapper, namespace } = {}) => {
  const held = { current: c.bars }
  const getBars = () => held.current || []
  let now = { tf: c.tf, drawings }
  const h = renderHook((p) => useBoundDrawingAlerts({ sym, etOffset: fromChartTime, getBars, namespace, ...p }), { initialProps: now, wrapper })
  return { ...h, set: (over, bars) => { if (bars !== undefined) held.current = bars; now = { ...now, ...over }; h.rerender(now) } }
}
const knows = (...charts) => charts.forEach((h) => expect(h.result.current.length, 'NON-VACUITY: the chart has the alert list').toBeGreaterThan(0))
/** A widget on 5 minutes with no list beside it: its hidden layer holds the daily of the same ticker. */
const widget = async (sym, d) => {
  list = [armed(sym, d)]
  const la = layer(), lb = layer(false)
  const A = chart(sym, M5, [d], la), B = chart(sym, DAY, [d], lb)
  await rest(200); knows(A, B)
  let shown = la.vis, hidden = lb.vis
  const swap = async () => { act(() => { shown.set('hidden'); hidden.set('visible') });[shown, hidden] = [hidden, shown]; await rest(60) }
  return { A, B, swap }
}
/** The alert stands where chart `c` draws the line `d`. */
const standsOn = (d, c) => expect(geometrySignature(row(d.id))).toBe(geometrySignature(geom(d, c)))

describe('nobody moved the line: nothing is written', () => {
  it('B1 one 5-minute chart, its hidden layer on the daily: 0 writes in 3 seconds', async () => {
    const d = line('B1'); await widget('AAA', d)
    expect(geometrySignature(geom(d, M5)), 'NON-VACUITY: the two layers count differently').not.toBe(geometrySignature(geom(d, DAY)))
    await listChanges(); await rest(3000)
    expect(patches).toEqual([])
  }, 15_000)

  it('B2 the hidden daily layer is shown, then the alert list changes', async () => {
    const d = line('B2'), w = await widget('BBB', d)
    await w.swap(); await listChanges(); await listChanges()
    expect(patches).toEqual([])
    standsOn(d, M5)
  }, 15_000)

  it('B3 the timeframe changes in place, the new candles come a moment later', async () => {
    const d = line('B3'); list = [armed('CCC', d)]
    const h = chart('CCC', M5, [d]); await rest(); knows(h)
    h.set({ tf: 'D' }, null); await rest()
    h.set({}, DAY.bars); await listChanges()
    expect(patches).toEqual([])
  }, 15_000)

  it('B4 a page load on the daily, and one on 5 minutes an hour of candles later', async () => {
    const d = line('B4', { time: LAST - 3600 }); list = [armed('DDD', d, { tf: '5', bars: five(LAST - 3600) })]
    for (const c of [DAY, M5]) {
      _resetBoundAlertSync()
      const h = chart('DDD', c, [d]); await listChanges(); knows(h)
      h.unmount()
    }
    expect(patches).toEqual([])
  }, 15_000)

  it('B5 two charts on screen on two timeframes', async () => {
    const d = line('B5'); list = [armed('EEE', d)]
    const a = chart('EEE', M5, [d]), b = chart('EEE', DAY, [d])
    await rest(600); knows(a, b); await listChanges()
    expect(patches).toEqual([])
  }, 15_000)
})

describe('somebody moved it: one write, by the chart on screen', () => {
  it('B6 moved on 5 minutes, the hidden layer saw it first; then the daily is shown', async () => {
    const w = await widget('FFF', line('B6')), next = line('B6', { price: 112 })
    w.B.set({ drawings: [next] }); w.A.set({ drawings: [next] }); await rest()
    expect(patches).toHaveLength(1)
    standsOn(next, M5)
    await w.swap(); await listChanges(); await listChanges()
    expect(patches).toHaveLength(1)
  }, 15_000)

  it('B7 moved on the daily after the swap: its count; back on 5 minutes nothing more', async () => {
    const w = await widget('GGG', line('B7')), next = line('B7', { price: 112 })
    await w.swap()
    w.B.set({ drawings: [next] }); w.A.set({ drawings: [next] }); await rest()
    expect(patches).toHaveLength(1)
    standsOn(next, DAY)
    await w.swap(); await listChanges()
    expect(patches).toHaveLength(1)
  }, 15_000)

  it('B8 only the end is moved, sideways, and the server refuses once: written at the next change of the list', async () => {
    const d = line('B8'), next = line('B8', { futureBars: 30 }); list = [armed('HHH', d)]
    const h = chart('HHH', M5, [d]); await rest(); knows(h)
    refuse = 1
    h.set({ drawings: [next] }); await rest()
    expect(patches, 'NON-VACUITY: one write was refused').toEqual([{ refused: true }])
    await listChanges()
    expect(patches).toHaveLength(2)
    standsOn(next, M5)
  }, 15_000)

  it('B9 moved again while the first write is in the air: the last position stands', async () => {
    const d = line('B9'), last = line('B9', { price: 118 }); list = [armed('III', d)]
    const h = chart('III', M5, [d]); await rest(); knows(h)
    slow = 150
    h.set({ drawings: [line('B9', { price: 111 })] }); await rest(30)
    h.set({ drawings: [last] }); await rest(900)
    expect(patches).toHaveLength(2)
    standsOn(last, M5)
  }, 15_000)

  it('B10 moved in another browser: written once, and never from a chart that has no candles yet', async () => {
    const next = line('B10', { price: 113 }); list = [armed('JJJ', line('B10'))]
    const h = chart('JJJ', { tf: '5', bars: null }, [next]); await rest(); knows(h)
    expect(patches).toEqual([])
    h.set({}, M5.bars); await listChanges(); await listChanges()
    expect(patches).toHaveLength(1)
    standsOn(next, M5)
  }, 15_000)

  it('B11 ...and written by that browser already: another timeframe here lets it stand', async () => {
    const d = line('B11'), next = line('B11', { price: 113 }); list = [armed('KKK', d)]
    const h = chart('KKK', M5, [d]); await rest(); knows(h)
    list = [armed('KKK', next)]; await listChanges()   // (its row comes before its drawing)
    patches = []; list = [armed('KKK', next)]
    h.set({ drawings: [next] }); await listChanges()
    h.set({ tf: 'D' }, DAY.bars); await listChanges()
    expect(patches).toEqual([])
    standsOn(next, M5)
  }, 15_000)

  it('B12 two alerts on one line: one write moves both, a second chart adds none', async () => {
    const d = line('B12'), next = line('B12', { price: 112 }); list = [armed('LLL', d, M5, 1), armed('LLL', d, M5, 2)]
    const a = chart('LLL', M5, [d]), b = chart('LLL', DAY, [d]); await rest(); knows(a, b)
    a.set({ drawings: [next] }); b.set({ drawings: [next] }); await rest(); await listChanges()
    expect(patches).toHaveLength(1)
    standsOn(next, M5)
  }, 15_000)

  it('B13 CONTROL a line between two candles, and a flat one: one write each, as before', async () => {
    const sloped = (price) => ({ id: 'B13a', type: 'trendline', tb: 'unix', points: [{ time: LAST - 86400, price: 100 }, { time: LAST - 3600, price }] })
    const flat = (price) => ({ id: 'B13b', type: 'horizontal', points: [{ price }] })
    for (const [sym, at] of [['MMM', sloped], ['NNN', flat]]) {
      patches = []
      const w = await widget(sym, at(110))
      w.A.set({ drawings: [at(115)] }); w.B.set({ drawings: [at(115)] }); await rest()
      await w.swap(); await listChanges()
      expect(patches).toHaveLength(1)
      standsOn(at(115), M5)
    }
  }, 15_000)

  it('B14 the Notebook\'s panel (its own ids, never a candle) still writes a moved line', async () => {
    const d = line('nb:1:x'), next = line('nb:1:x', { price: 112 }), none = { tf: '5', bars: [] }
    list = [armed('OOO', d, none)]
    const h = chart('OOO', none, [d], { namespace: 'nb:1:' }); await rest(); knows(h)
    expect(patches).toEqual([])
    h.set({ drawings: [next] }); await rest(); await listChanges()
    expect(patches).toHaveLength(1)
    standsOn(next, none)
  }, 15_000)
})

describe('beside a list the hidden layer holds the next ticker', () => {
  /** PPP is shown, the next ticker waits in the hidden layer with its own line and alert; then the press. */
  const pressed = async (sym, d) => {
    const first = line('first')
    list = [armed('PPP', first, M5, 1), armed(sym, d, M5, 2)]
    const la = layer(), lb = layer(false)
    chart('PPP', M5, [first], la)
    const next = chart(sym, M5, [d, other], lb)
    await rest(200); knows(next)
    return { next, press: async () => { act(() => { la.vis.set('hidden'); lb.vis.set('visible') }); await rest(60) } }
  }

  it('B15 its line is deleted after the press: one DELETE. While hidden: none', async () => {
    const d = line('B15'), { next, press } = await pressed('QQQ', d)
    next.set({ drawings: [other] }); await rest()
    expect(deletes, 'a chart nobody sees deletes nothing').toEqual([])
    next.set({ drawings: [d, other] }); await press()
    next.set({ drawings: [other] }); await rest(); await listChanges()
    expect(deletes).toEqual(['B15'])
    expect(patches).toEqual([])
  }, 15_000)

  it('B16 its line is moved after the press: one write', async () => {
    const { next, press } = await pressed('RRR', line('B16')), moved = line('B16', { price: 112 })
    await press()
    next.set({ drawings: [moved, other] }); await rest(); await listChanges()
    expect(patches).toHaveLength(1)
    standsOn(moved, M5)
  }, 15_000)
})
