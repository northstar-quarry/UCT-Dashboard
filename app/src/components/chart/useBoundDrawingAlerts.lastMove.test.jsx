// @vitest-environment jsdom
/* A line is dragged and the member presses the next ticker: the alert ends where the line was let go.
 *
 * The first position of a drag is written at once; the ones after it wait for the answer. By the time it comes the chart
 * can be hidden, or on another ticker, and then nobody looked at the line again (2026-12-29, the reviewer's race test: the
 * line ended at 118, the alert at 111). The charts are the hook itself, with the board handle a widget gives its layers,
 * against a server that takes 800 ms. All prices are synthetic.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { SWRConfig, mutate } from 'swr'
import { BoardVisibilityContext, boardHiddenNow, createBoardVisibility } from './boardVisibility'
import useBoundDrawingAlerts, { _resetBoundAlertSync } from './useBoundDrawingAlerts'
import { anchorsForDrawing, geometrySignature } from './drawingAlertAnchors'
import { fromChartTime } from './barTime'

vi.mock('../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))

const LAST = Math.floor(Date.now() / 300_000) * 300
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const M5 = { tf: '5', bars: Array.from({ length: 200 }, (_, i) => ({ t: LAST - (199 - i) * 300, c: 104 })) }
const DAY = { tf: 'D', bars: Array.from({ length: 200 }, (_, i) => ({ t: iso(LAST - (199 - i) * 86400), c: 104 })) }
/** An ordinary trend line, or one whose end stands past the last candle ('old': stored before points named their timeframe). */
const line = (id, price, ahead) => ({ id, type: 'trendline', tb: 'unix', points: [{ time: LAST - 86400, price: 100 }, ahead ? { time: LAST, price, futureBars: 12, ...(ahead === 'old' ? {} : { futureTf: '5' }) } : { time: LAST - 3000, price }] })
const geom = (d) => anchorsForDrawing(d, { bars: M5.bars, tf: '5', etOffset: fromChartTime })
const armed = (sym, d, id) => ({ id, sym, is_active: true, direction: 'above', drawing_id: d.id, ...geom(d) })

let list = [], sent = [], refuse = 0, slow = 5
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = (ms) => act(() => wait(ms))
beforeEach(async () => {
  _resetBoundAlertSync(); list = []; sent = []; refuse = 0; slow = 5
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const did = decodeURIComponent(String(url).split('/bound/')[1] || '')
    if (init?.method === 'PATCH') {
      const body = JSON.parse(init.body); sent.push(body.anchor_p2)
      await wait(slow)
      if (refuse > 0) { refuse -= 1; return { ok: false, status: 500, json: async () => ({}) } }
      list = list.map((a) => (a.drawing_id === did ? { ...a, ...body } : a))
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: true, status: 200, json: async () => list.map((a) => ({ ...a })) }
  }))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const layer = (shown) => {
  const vis = createBoardVisibility({ layer: true, current: true })
  if (!shown) vis.set('hidden')
  const config = { isVisible: () => !boardHiddenNow(vis) }
  return { vis, wrapper: ({ children }) => <BoardVisibilityContext.Provider value={vis}><SWRConfig value={config}>{children}</SWRConfig></BoardVisibilityContext.Provider> }
}
const chart = (sym, drawings, wrapper, c = M5) => {
  let now = { sym, drawings }
  const getBars = () => c.bars
  const h = renderHook((p) => useBoundDrawingAlerts({ tf: c.tf, etOffset: fromChartTime, getBars, ...p }), { initialProps: now, wrapper })
  return { ...h, set: (over) => { now = { ...now, ...over }; act(() => h.rerender(now)) } }
}
/** AAA on screen with its line and alert, BBB in the hidden layer (or no layers at all); the server takes 800 ms from here on. */
const page = async (id, { layers = true, ahead = false } = {}) => {
  const a = line(id, 110, ahead), b = line(`${id}-b`, 120)
  list = [armed('AAA', a, 1), armed('BBB', b, 2)]
  const la = layers ? layer(true) : {}, lb = layers ? layer(false) : {}
  const A = chart('AAA', [a], la.wrapper)
  if (layers) chart('BBB', [b], lb.wrapper)
  await rest(200)
  expect(A.result.current.length, 'NON-VACUITY: the alerts are known').toBe(2)
  slow = 800
  const next = () => (layers ? act(() => { la.vis.set('hidden'); lb.vis.set('visible') }) : A.set({ sym: 'BBB', drawings: [b] }))
  return { A, b, next, to: (price) => A.set({ drawings: [line(id, price, ahead)] }) }
}
/** The alert stands where the line was let go, and `prices` is all that was sent. */
const ends = (id, price, prices, ahead) => {
  expect(sent).toEqual(prices)
  expect(geometrySignature(list.find((x) => x.drawing_id === id))).toBe(geometrySignature(geom(line(id, price, ahead))))
}

it.each([['on a candle', false], ['past the last candle', true]])('L1 one drag (its end %s), the next ticker 60 ms later', async (_, ahead) => {
  const w = await page('L1', { ahead })
  w.to(118); await rest(60); w.next(); await rest(1200)
  ends('L1', 118, [118], ahead)
}, 20_000)

it.each([['on a candle', false], ['past the last candle', true]])('L2 two drags before the first answer (the end %s), then the next ticker: the second goes out too, once', async (_, ahead) => {
  const w = await page('L2', { ahead })
  w.to(111); await rest(60); w.to(118); await rest(60); w.next(); await rest(2400)
  ends('L2', 118, [111, 118], ahead)
}, 20_000)

it('L3 ...and the chart that was left takes its next ticker', async () => {
  const w = await page('L3')
  w.to(111); await rest(60); w.to(118); await rest(60); w.next(); await rest(100)
  w.A.set({ sym: 'CCC', drawings: [] }); await rest(2400)
  ends('L3', 118, [111, 118])
}, 20_000)

it('L4 no layers: the chart itself goes on to the next ticker', async () => {
  const w = await page('L4', { layers: false })
  w.to(111); await rest(60); w.to(118); await rest(60); w.next(); await rest(2400)
  ends('L4', 118, [111, 118])
}, 20_000)

it('L5 the frames of one drag: the first and the last, none between', async () => {
  const w = await page('L5')
  for (const p of [111, 113, 115, 117, 118]) { w.to(p); await rest(16) }
  w.next(); await rest(2400)
  ends('L5', 118, [111, 118])
}, 20_000)

it('L6 moved and put back before the answer: nothing more is sent', async () => {
  const w = await page('L6')
  w.to(111); await rest(60); w.to(118); await rest(60); w.to(111); await rest(60); w.next(); await rest(2400)
  ends('L6', 111, [111])
}, 20_000)

it('L7 the first write is refused: the last place still goes out', async () => {
  const w = await page('L7'); refuse = 1
  w.to(111); await rest(60); w.to(118); await rest(60); w.next(); await rest(2400)
  ends('L7', 118, [111, 118])
}, 20_000)

/** A second chart of AAA on the daily, which counts that end otherwise. It sees every move just after the first chart, or just before. */
const withDaily = async (id, shown, first) => {
  const w = await page(id, { ahead: 'old' })
  const D = chart('AAA', [line(id, 110, 'old')], layer(shown).wrapper, DAY); await rest(200)
  const daily = (p) => D.set({ drawings: [line(id, p, 'old')] })
  for (const p of [111, 118]) { if (first) daily(p); w.to(p); if (!first) daily(p); await rest(60) }
  await rest(2400)
  ends(id, 118, [111, 118], 'old')
}
it('L8 a daily chart beside it: still two writes, both by the chart that saw it first', () => withDaily('L8', true, false), 20_000)
it('L9 a hidden daily layer that sees it first: both by the chart on screen', () => withDaily('L9', false, true), 20_000)
