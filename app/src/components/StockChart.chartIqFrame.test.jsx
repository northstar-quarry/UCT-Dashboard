// app/src/components/StockChart.chartIqFrame.test.jsx
//
// ⭐⭐ (2026-12-31, JAB1230: 25 of 67 trades opened in the Journal were drawn, and then moved) WHEN CHART IQ MAY MOVE THE CHART, on the real chart
// (chart/chartIq/chartIqFrame.js). The drawing library is a stand-in that keeps each chart's range; Chart IQ's answer comes when the test says so.
//   V1 a stock opened with Chart IQ on, the answer 0.3 s and 2 s after the picture, of 12 days for a chart of 829 (JPO): the range does not change by a hair
//   V2 the same with a pattern that began left of the view
//   V3 the button pressed: that pattern is brought into view, counted from the chart's newest candle, once
//   V4 the button pressed where the answer holds 12 days: not one candle fewer
//   V5 the next stock opens as wide as the member's view was before the press (pressed twice: before the first), and so does the one after (BTCI, RENX: 3 candles); a double buffer is told so
//   V6 the button pressed, and another stock opened before the answer: neither one moves
//   V7 the button pressed, and the member moved the view before the answer: it stays where the member put it
//   V8 CONTROL `uct.chartIq.frameOnPress` = '0': as it was, 829 days and 12 shown; V9 the server's chart speed kill does the same
//   V10 the button pressed, and the answer 10 minutes later (it had failed, and was asked again): nothing moves
//   V11 a stock Chart IQ framed, the next one opened and zoomed by hand to just that width: the one after it opens at that width
// Mutation proof: the frame without its ask -> V2 red; the frame as it was (the key's old branch for all) -> V1 V2 V4 red; the ask never made -> V3 red; a press
// that may narrow -> V4 red; `carriedView` out of any of its three places in StockChart, or the second press's own view taken for the member's -> V5 red; the ticker not
// compared -> V6 red; `moved` ignored -> V7 red; the key or the kill ignored -> V8 or V9 red; the press's time ignored -> V10 red; the frame not forgotten -> V11 red. (The day and the axis: chart/chartIq/chartIqV6.test.jsx.)
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async (orig) => {
  const L = (await import('../testing/chartLibrary')).chartLibrary(await orig(), lib)
  // (the stand-in says nothing of a candle's place; the frame is counted from the newest one)
  return { ...L, createChart: (box) => {
    const c = L.createChart(box), me = lib.charts.at(-1)
    const candles = () => me.series.find((s) => s.kind === 'candle')?.points.filter((p) => p.open !== undefined) || []
    return { ...c, addSeries: (...a) => { const s = c.addSeries(...a); s.dataByIndex = () => s.points.filter((p) => p.open !== undefined || p.value !== undefined).at(-1) || null; return s },
      timeScale: () => ({ ...c.timeScale(), timeToIndex: (t) => { const i = candles().findIndex((p) => p.time === t); return i < 0 ? null : i } }) }
  } }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false, AuthContext: createContext({ user: null, isPaid: false, loading: false }) }
})
const bar = vi.hoisted(() => ({}))
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar(props, _ref) { bar.now = props; return null }) }
})
const iq = vi.hoisted(() => ({ said: {}, told: new Set() }))
vi.mock('../hooks/useChartIq', async (orig) => {
  const { useSyncExternalStore } = await import('react')
  const sub = (f) => { iq.told.add(f); return () => iq.told.delete(f) }
  const useChartIq = (sym, _tf, on) => ({ data: useSyncExternalStore(sub, () => (on && iq.said[sym]) || null), error: null, isLoading: false })
  return { ...(await orig()), useChartIq, default: useChartIq }
})
vi.mock('./chart/chartIq/chartIqGate', async (orig) => ({ ...(await orig()), useChartIqAllowed: () => true }))

const clock = pinWallClock('2026-11-23T22:00:00Z')   // a Monday, after the close
const box = { clientWidth: 1000, clientHeight: 600 }
const own = Object.fromEntries(Object.keys(box).map((k) => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
beforeAll(() => { for (const [k, v] of Object.entries(box)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v }) })
afterAll(() => { clock.restore(); vi.unstubAllGlobals(); for (const k of Object.keys(own)) delete HTMLElement.prototype[k] })
beforeEach(() => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  document.cookie = 'uct_chart_speed=; max-age=0; path=/'
  S.__resetChartSpeedForTests()
  lib.charts.length = 0; iq.said = {}; iq.told.clear(); delete bar.now
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})
afterEach(() => { cleanup(); F.__setChartIqFrameOnPressForTests(null); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const F = await import('./chart/chartIq/chartIqFrame')
const S = await import('../lib/chartSpeed')
const { default: READ } = await import('./chart/chartIq/__fixtures__/syntheticV6.json')

const days = (n, c) => {
  const out = []
  for (const d = new Date(Date.UTC(2026, 10, 23)); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: c - 1, h: c + 2, l: c - 2, c, v: 1e6 })
  }
  return out
}
const BARS = { JPO: days(829, 104), BTCI: days(552, 90), RENX: days(300, 70) }
/** Chart IQ's answer for `sym`: its last `n` days, and a flat base that began `began` sessions ago. */
const read = (sym, n, began = null) => {
  const bars = BARS[sym].slice(-n), base = READ.areas.pattern[0]
  const pattern = began ? [{ ...base, pts: [{ d: bars.at(-began).t, p: 110 }, { d: bars.at(-2).t, p: 103 }], detail: { start: bars.at(-began).t } }] : []
  return { ...READ, ticker: sym, bars, areas: { ...READ.areas, pattern } }
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const answers = (sym, body) => act(() => { iq.said = { ...iq.said, [sym]: body }; for (const f of [...iq.told]) f() })
const range = () => lib.charts.at(-1).range
const span = (r = range()) => r.to - r.from
const drawn = () => screen.queryByTestId('chart-iq-overlay') !== null
const api = { now: null }
const setApi = (a) => { if (a) api.now = a }
const chart = (sym, on, more) => <StockChart sym={sym} tf="D" barsOverride={BARS[sym]} settingsOverride={mergeChartSettings({ showChartIq: on })} dailyDefaultBars={126} showDrawingTools keepPresentOnSymbolChange onDateNavApi={setApi} {...more} />
/** The chart of `sym`, painted: its range then (`was`), and the way to the next stock (`to`). */
const open = async (sym, on, more = {}, rest = 900) => {
  const r = render(chart(sym, on, more))
  await wait(rest)
  expect(Number.isFinite(span()), 'NON-VACUITY: the chart has a view').toBe(true)
  expect(BARS[sym].length - 1 - range().from, 'about six months of candles in it').toBeGreaterThan(100)
  return { was: range(), to: async (next) => { r.rerender(chart(next, on, more)); await wait(900) } }
}
const press = () => act(() => { bar.now.onToggleChartIq(true) })

for (const [name, body] of [['V1 an answer of 12 days', (s) => read(s, 12)], ['V2 a pattern that began 160 sessions ago', (s) => read(s, 300, 160)]]) {
  it(`${name}: a stock opened with Chart IQ on keeps the view it was painted with`, async () => {
    const c = await open('JPO', true, {}, 300)
    answers('JPO', body('JPO'))   // 0.3 s after the picture
    await wait(700)
    expect(drawn(), 'NON-VACUITY: Chart IQ is drawn').toBe(true)
    expect(range()).toEqual(c.was)
    await c.to('BTCI')
    const was = range()
    await wait(1100)
    answers('BTCI', body('BTCI')) // 2 s after it
    await wait(700)
    expect(drawn()).toBe(true)
    expect(range(), 'not even set again').toBe(was)
  }, 60000)
}

it('V3 the button: the pattern that began left of the view is brought into it, from the newest candle, once', async () => {
  const c = await open('JPO', false)
  press()
  expect(range(), 'nothing moves before the answer').toBe(c.was)
  await wait(300)
  answers('JPO', read('JPO', 300, 160))
  await wait(300)
  expect(drawn()).toBe(true)
  expect(range()).toEqual({ from: 828 + 0.5 - 168, to: c.was.to })   // (160 sessions and the 8 before it; the empty room at the right stays as it was)
  const at = range()
  answers('JPO', read('JPO', 299, 185))
  await wait(300)
  expect(range(), 'a later answer moves nothing').toBe(at)
}, 60000)

it('V4 the button, and an answer of 12 days: not one candle fewer', async () => {
  const c = await open('JPO', false)
  press()
  answers('JPO', read('JPO', 12))
  await wait(400)
  expect(drawn()).toBe(true)
  expect(range()).toBe(c.was)
}, 60000)

for (const [name, more] of [['the newest candle kept at the right', {}], ['the outgoing view kept', { keepPresentOnSymbolChange: false }]]) {
  it(`V5 (${name}) a view Chart IQ set is that stock's alone`, async () => {
    const c = await open('JPO', false, more)
    const w = span(c.was)
    press()
    answers('JPO', read('JPO', 300, 160))
    await wait(400)
    expect(span(), 'NON-VACUITY: the press widened it').toBeGreaterThan(w + 30)
    const f = api.now.getDateMeta().frame
    expect(f.fromRight - f.toRight, 'what the double buffer reads').toBeCloseTo(w, 6)
    const once = span()
    act(() => { bar.now.onToggleChartIq(false); iq.said = {} })   // (off, and its answer is asked for again)
    press()
    answers('JPO', read('JPO', 300, 185))
    await wait(400)
    expect(span(), 'NON-VACUITY: pressed again, wider again').toBeGreaterThan(once + 20)
    await c.to('BTCI')
    expect(span()).toBeCloseTo(w, 6)
    expect(range().to - 551, 'its newest candle where the last one was').toBeCloseTo(c.was.to - 828, 6)
    await c.to('RENX')
    expect(span()).toBeCloseTo(w, 6)
  }, 60000)
}

it('V6 another stock opened before the answer: neither one moves', async () => {
  const c = await open('JPO', false)
  press()
  await c.to('BTCI')
  const was = range()
  answers('JPO', read('JPO', 300, 160))
  answers('BTCI', read('BTCI', 300, 160))
  await wait(400)
  expect(drawn()).toBe(true)
  expect(range()).toBe(was)
  await c.to('JPO')
  const back = range()
  await wait(400)
  expect(drawn()).toBe(true)
  expect(range(), 'nor the first one, when it is opened again').toBe(back)
}, 60000)

it('V7 the member moved the view before the answer: it stays there', async () => {
  await open('JPO', false)
  press()
  const me = lib.charts.at(-1)
  act(() => { me.range = { from: 600, to: 720 } })
  answers('JPO', read('JPO', 300, 160))
  await wait(400)
  expect(drawn()).toBe(true)
  expect(range()).toEqual({ from: 600, to: 720 })
}, 60000)

for (const [name, off] of [['V8 CONTROL the browser\'s key', () => localStorage.setItem('uct.chartIq.frameOnPress', '0')], ['V9 CONTROL the server\'s kill', () => { document.cookie = 'uct_chart_speed=0; path=/' }]]) {
  it(`${name}: every stock Chart IQ answers for is moved, as before`, async () => {
    off(); F.__setChartIqFrameOnPressForTests(null); S.__resetChartSpeedForTests()
    await open('JPO', true)
    answers('JPO', read('JPO', 12))
    await wait(400)
    expect(range()).toEqual({ from: 829 - 12 - 0.5, to: 828 + 3 })
  }, 60000)
}

it('V10 the button, and the answer 10 minutes later: nothing moves', async () => {
  const c = await open('JPO', false)
  press()
  await wait(300)
  try {
    clock.retarget(new Date(Date.now() + 10 * 60_000).toISOString())
    answers('JPO', read('JPO', 300, 160))
    await wait(400)
    expect(drawn()).toBe(true)
    expect(range()).toBe(c.was)
  } finally { clock.retarget('2026-11-23T22:00:00Z') }
}, 60000)

it('V11 zoomed by hand to the width Chart IQ gave the last stock: that is the member\'s, and is carried', async () => {
  const c = await open('JPO', false)
  press()
  answers('JPO', read('JPO', 300, 160))
  await wait(400)
  const w = span()
  expect(w, 'NON-VACUITY: the press widened it').toBeGreaterThan(span(c.was) + 30)
  await c.to('BTCI')
  expect(span()).toBeCloseTo(span(c.was), 6)
  const me = lib.charts.at(-1), to = me.range.to
  act(() => { me.range = { from: to - w, to } })
  const f = api.now.getDateMeta().frame
  expect(f.fromRight - f.toRight, 'what the double buffer reads').toBeCloseTo(w, 6)
  await c.to('RENX')
  expect(span()).toBeCloseTo(w, 6)
}, 60000)
