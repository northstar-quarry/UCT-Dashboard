// app/src/components/StockChart.widgetChoices.test.jsx
//
// ⭐⭐ (2026-12-29) WHAT A MEMBER SET ON THE CHART, ON BOTH LAYERS OF THE WIDGET. The real chart twice, as a list-linked
// widget holds it (one layer per ticker or timeframe), under the real store (chart/widgetChoices.js). Seen on production:
// the toolbar hidden on one ticker was back on the next and gone on the one after.
//   C1 per switch: set on the first layer, look at the second; then changed on the second, look at the first
//   C2 the same with the second layer on another timeframe instead of another ticker
//   C3 a second layer that mounts after the member picked: it starts on the pick, and does not put the default back
//   C4 the tool in hand and the selection stay where they are; the layer a swap hides puts them down
//   C5 CONTROL: two charts of two widgets share none of it
//   C6 the chart's parts: the risk % and the fold of the plan card, the hidden drawing tools
//   C7 what the chart hands to its panels: the Chart IQ marks that are on, the position calculator's numbers
//   C8 the chart as a member has it all day (toolbar shown, Chart IQ on, the real line and card on it): nothing of it holds the
//      widget on a layer, card folded or open, switches open or not; the keyboard help does, while it is open
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false, AuthContext: createContext({ user: null, isPaid: false, loading: false }) }
})
// the toolbar's own props are the chart's switches: value and setter, per chart
const bar = vi.hoisted(() => ({}))
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar(props, _ref) { bar[`${props.currentSym}@${props.tf}`] = props; return null }) }
})

// (C7) the panels' props, per layer; Chart IQ allowed, with nothing read
const panels = vi.hoisted(() => ({ iq: new Map(), pos: new Map() }))
const spy = vi.hoisted(() => async (kind, Real) => {
  const { createElement, useContext } = await import('react')
  const { LayerChoicesContext: Ctx } = await import('./chart/widgetChoices')
  return function Panel(props) { panels[kind].set(useContext(Ctx), props); return createElement(Real, props) }
})
vi.mock('./chart/chartIq/ChartIqPanel', async (orig) => { const m = await orig(); return { ...m, default: await spy('iq', m.default) } })
vi.mock('./chart/PositionPanel', async (orig) => { const m = await orig(); return { ...m, default: await spy('pos', m.default) } })
// (C8) the read of each chart's ticker, once a test gives one
const iqRead = vi.hoisted(() => ({ of: null }))
vi.mock('../hooks/useChartIq', async (orig) => {
  const useChartIq = (sym, _tf, on) => ({ data: on && iqRead.of ? iqRead.of(sym) : null, error: null, isLoading: false })
  return { ...(await orig()), useChartIq, default: useChartIq }
})
vi.mock('./chart/chartIq/chartIqGate', async (orig) => ({ ...(await orig()), useChartIqAllowed: () => true }))

const ctx2d = new Proxy({}, {
  get: (_t, k) => {
    if (k === 'canvas') return { width: 800, height: 600 }
    if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
    if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
    if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
    return () => {}
  },
  set: () => true,
})
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = () => ctx2d
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 800 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 600 }, configurable: true })
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  for (const k of Object.keys(bar)) delete bar[k]
  panels.iq.clear(); panels.pos.clear(); iqRead.of = null
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})
afterEach(() => { cleanup(); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { ChartIqPlanCard } = await import('./chart/chartIq/ChartIqPlanCard')
const { default: RealToolbar } = await vi.importActual('./chart/ChartToolbar')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { LayerChoicesContext, createWidgetChoices } = await import('./chart/widgetChoices')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')
const { default: READ } = await import('./chart/chartIq/__fixtures__/syntheticV6.json')

// what the plan card draws of a plan (chartIq/chartIqV6.test.jsx has its full rails)
const PLAN = {
  side: 'long', status: 'trigger', note: null, risk_pct: 1, max_risk_pct: 2, max_position_pct: 25, close: 107.7, atr: 2, atr_pct: 1.9,
  adr_pct: 2.1, education: 'Education only, not advice.', trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-11-23' },
  fails_below: { price: 101.2, why: 'the base fails on a close under it' },
  stops: [{ kind: 'structure', price: 98, why: 'under the holding support 98.00', pct: 10.91, atr: 6, over_atr: true, position_pct: 9.2, capped: false }],
  structure_note: null, room: null, room_note: null, anatomy: null,
}
const BARS = Array.from({ length: 120 }, (_, i) => { const c = 100 + 8 * Math.sin(i / 7); return { t: 1_700_000_000 + i * 86400, o: c - 0.4, h: c + 1, l: c - 1.2, c, v: 1e6 } })
const CS = mergeChartSettings(null)
const api = {}
const setApi = { 0: (a) => { api[0] = a }, 1: (a) => { api[1] = a } }
const rest = (ms = 700) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const onLayer = (store, i, child) => <LayerChoicesContext.Provider key={i} value={store.layers[i]}>{child}</LayerChoicesContext.Provider>
const Chart = ({ i, sym, tf = 'D', bars = BARS }) => <StockChart sym={sym} tf={tf} barsOverride={bars} settingsOverride={CS} showDrawingTools onDateNavApi={setApi[i]} />
const pair = (store, second = { sym: 'BBB' }) => (
  <>{onLayer(store, 0, <Chart key="a" i={0} sym="AAA" />)}{second && onLayer(store, 1, <Chart key="b" i={1} {...second} />)}</>
)

/** [what the member sees it as, read it, set it to a value it does not have (twice: there and back is a different one)] */
const SWITCHES = [
  ['the toolbar hidden', (k) => bar[k].collapsed, (k, v) => bar[k].onToggleCollapsed(v), [true, false]],
  ['every indicator hidden', (k, i) => api[i].getDateMeta().indicatorsHidden, (k, v, i) => api[i].setIndicatorsHidden(v), [true, false]],
  ['the drawing colour', (k) => bar[k].color, (k, v) => bar[k].setColor(v), ['#123456', '#654321']],
  ['the line width', (k) => bar[k].lineWidth, (k, v) => bar[k].setLineWidth(v), [3, 1]],
  ['the magnet', (k) => bar[k].magnet, (k, v) => bar[k].setMagnet(v), [true, false]],
  ['the tool kept after a drawing', (k) => bar[k].repeatMode, (k, v) => bar[k].setRepeatMode(v), [true, false]],
  ['Chart IQ', (k) => bar[k].showChartIq, (k, v) => bar[k].onToggleChartIq(v), [true, false]],
  ['the patterns', (k) => bar[k].showPatterns, (k, v) => bar[k].onTogglePatterns(v), [true, false]],
  ['every pattern drawing', (k) => bar[k].showAllDrawings, (k, v) => bar[k].onToggleAllDrawings(v), [true, false]],
  ['the pattern levels', (k) => bar[k].showLevels, (k, v) => bar[k].onToggleLevels(v), [true, false]],
]

for (const [name, second, other] of [['C1 another ticker', { sym: 'BBB' }, 'BBB@D'], ['C2 another timeframe', { sym: 'AAA', tf: 'W' }, 'AAA@W']]) {
  it(`${name}: every switch set on one layer is on the other, both ways round`, async () => {
    const store = createWidgetChoices()
    render(pair(store, second))
    await rest(1500)
    const wrong = []
    const layers = [['AAA@D', 0], [other, 1]]
    for (const [what, read, set, values] of SWITCHES) {
      for (const [n, [from, to]] of [layers, [...layers].reverse()].entries()) {
        const v = values[n]
        store.shown(from[1])   // the layer the member looks at: a swap says so
        if (Object.is(read(from[0], from[1]), v)) { wrong.push(`${what}: already ${v}, the test says nothing`); continue }
        act(() => { set(from[0], v, from[1]) })
        if (!Object.is(read(from[0], from[1]), v)) wrong.push(`${what}: ${from[0]} did not take ${v}`)
        // (Chart IQ is saved in the settings in the click: the other chart hears that at once, and has it)
        if (store.behind(to[1]) === null && !Object.is(read(to[0], to[1]), v)) wrong.push(`${what}: ${to[0]} may be shown before it has it`)
        await rest(400)
        if (!Object.is(read(to[0], to[1]), v)) wrong.push(`${what}: set to ${v} on ${from[0]}, ${to[0]} shows ${read(to[0], to[1])}`)
        if (store.behind(to[1]) !== null) wrong.push(`${what}: ${to[0]} still behind on ${store.behind(to[1])}`)
      }
    }
    expect(wrong).toEqual([])
  }, 60000)
}

it('C3 a second layer that mounts after the picks starts on them, and puts no default back', async () => {
  const store = createWidgetChoices()
  const h = render(pair(store, null))
  await rest(1200)
  for (const [, , set, values] of SWITCHES) act(() => { set('AAA@D', values[0], 0) })
  h.rerender(pair(store))
  await rest(1500)
  const seen = (k, i) => SWITCHES.map(([what, read]) => [what, read(k, i)])
  const want = SWITCHES.map(([what, , , values]) => [what, values[0]])
  expect(seen('BBB@D', 1)).toEqual(want)
  expect(seen('AAA@D', 0), 'the chart the member looks at').toEqual(want)
}, 60000)

it('C4 the tool in hand stays on its layer; the layer a swap hides puts it down, the one shown keeps its own', async () => {
  const store = createWidgetChoices()
  render(pair(store))
  await rest(1200)
  act(() => { bar['AAA@D'].setActiveTool('trendline') })
  await rest(400)
  expect([bar['AAA@D'].activeTool, bar['BBB@D'].activeTool || null]).toEqual(['trendline', null])
  expect(store.behind(1), 'a tool in hand does not stop the press').toBe(null)
  store.shown(1)
  act(() => { bar['BBB@D'].setActiveTool('rect') })
  await rest(400)
  expect([bar['AAA@D'].activeTool || null, bar['BBB@D'].activeTool]).toEqual([null, 'rect'])
}, 60000)

it('C5 CONTROL two widgets share none of it, but for Chart IQ, which is saved in the chart settings, as before', async () => {
  const other = createWidgetChoices()
  const h = render(<>{onLayer(createWidgetChoices(), 0, <Chart key="a" i={0} sym="AAA" />)}<div>{onLayer(other, 0, <Chart key="b" i={1} sym="BBB" />)}</div></>)
  await rest(1200)
  const saved = ['Chart IQ']   // (the patterns are saved too, but these charts are handed settings of their own that name them)
  const want = SWITCHES.map(([what, read, , values]) => [what, saved.includes(what) ? values[0] : read('BBB@D', 1)])
  for (const [, , set, values] of SWITCHES) act(() => { set('AAA@D', values[0], 0) })
  await rest(500)
  expect(SWITCHES.map(([what, read]) => [what, read('BBB@D', 1)])).toEqual(want)
  h.unmount()
}, 60000)

describe('C6 the parts of the chart keep theirs the same way', () => {
  it('the hidden drawing tools', async () => {
    const store = createWidgetChoices()
    const Bar = () => (
      <RealToolbar activeTool={null} setActiveTool={() => {}} color="#c9a84c" setColor={() => {}} lineWidth={1} setLineWidth={() => {}}
        hasSelection={false} onDelete={() => {}} onClearAll={() => {}} onUndo={() => {}} onRedo={() => {}} drawingCount={0} repeatMode={false}
        setRepeatMode={() => {}} chartSettings={CS} onUpdateSettings={() => {}} magnet={false} setMagnet={() => {}} />
    )
    const { getByTestId } = render(<>{[0, 1].map((i) => onLayer(store, i, <div key={i} data-testid={`bar${i}`}><Bar /></div>))}</>)
    const gone = (i) => /toolHidden/.test(getByTestId(`bar${i}`).querySelector('[data-guide="chart.tool.rect"]').className)
    expect([gone(0), gone(1)], 'NON-VACUITY: the rectangle is on both').toEqual([false, false])
    fireEvent.click(within(getByTestId('bar0')).getByLabelText('Customize drawing tools'))
    fireEvent.click(within(document.body).getByRole('checkbox', { name: /^Show Rectangle on the toolbar$/ }))
    expect([gone(0), gone(1)]).toEqual([true, false])
    await rest(400)
    expect([gone(0), gone(1)]).toEqual([true, true])
  }, 30000)

  it('the risk % and the fold of the plan card', async () => {
    const store = createWidgetChoices()
    const { getByTestId } = render(<>{[0, 1].map((i) => onLayer(store, i, <div key={i} data-testid={`card${i}`}><ChartIqPlanCard plan={PLAN} /></div>))}</>)
    const fold = (i) => within(getByTestId(`card${i}`)).getByTestId('chart-iq-plan-toggle')
    expect([0, 1].map((i) => fold(i).getAttribute('aria-expanded'))).toEqual(['false', 'false'])
    fireEvent.click(fold(0))
    await rest(400)
    expect([0, 1].map((i) => fold(i).getAttribute('aria-expanded')), 'opened on the first').toEqual(['true', 'true'])
    const risk = (i) => within(getByTestId(`card${i}`)).getByTestId('chart-iq-plan-risk')
    expect([risk(0).value, risk(1).value]).toEqual(['1', '1'])
    fireEvent.change(risk(0), { target: { value: '0.5' } })
    fireEvent.blur(risk(0))
    await rest(400)
    expect([risk(0).value, risk(1).value], 'set on the first').toEqual(['0.5', '0.5'])
    store.shown(1)
    fireEvent.change(risk(1), { target: { value: '2' } })
    fireEvent.blur(risk(1))
    await rest(400)
    expect([risk(0).value, risk(1).value], 'changed on the second').toEqual(['2', '2'])
  }, 30000)
})

it('C7 the Chart IQ marks that are on and the numbers of the position calculator, both ways round', async () => {
  const store = createWidgetChoices()
  const [A, B] = store.layers
  render(pair(store))
  await rest(1200)
  act(() => { bar['AAA@D'].onToggleChartIq(true) })
  await rest(400)
  const mark = (l) => panels.iq.get(l)?.layers?.sr
  expect([typeof mark(A), mark(B)], 'NON-VACUITY: the panel is on both charts').toEqual(['number', mark(A)])
  const first = mark(A)
  act(() => { panels.iq.get(A).onLayer('sr', 0) })
  await rest(400)
  expect([first > 0, mark(A), mark(B)]).toEqual([true, 0, 0])
  act(() => { bar['AAA@D'].setActiveTool('position') })
  act(() => { panels.pos.get(A).onChange({ entry: '100', stop: '95', target: '120' }) })
  await rest(400)
  store.shown(1)
  await rest(400)
  act(() => { panels.iq.get(B).onLayer('sr', first) })
  act(() => { bar['BBB@D'].setActiveTool('position') })
  await rest(400)
  expect([mark(A), mark(B)], 'set back on the second').toEqual([first, first])
  expect(panels.pos.get(B)).toMatchObject({ entry: '100', stop: '95', target: '120' })
}, 60000)

it('C8 toolbar shown, Chart IQ on, its card folded, open, its switches open: the next chart may be shown each time', async () => {
  const store = createWidgetChoices()
  const seen = {}
  iqRead.of = (sym) => (seen[sym] = seen[sym] || { ...READ, ticker: sym, plan: PLAN })
  // one layer shown, one hidden, as the widget has them (Escape is the shown one's)
  const vis = [0, 1].map(() => createBoardVisibility({ layer: true, current: true }))
  vis[1].set('hidden')
  const { getByTestId } = render(<>{['AAA', 'BBB'].map((sym, i) => onLayer(store, i, (
    <BoardVisibilityContext.Provider value={vis[i]}><div data-testid={`chart${i}`}><Chart i={i} sym={sym} bars={READ.bars} /></div></BoardVisibilityContext.Provider>
  )))}</>)
  await rest(1200)
  act(() => { bar['AAA@D'].onToggleChartIq(true) })
  await rest(800)
  const on = (i, id) => within(getByTestId(`chart${i}`)).queryByTestId(id)
  const look = (i) => [bar[i ? 'BBB@D' : 'AAA@D'].collapsed, !!on(i, 'chart-iq-panel'), on(i, 'chart-iq-plan-toggle')?.getAttribute('aria-expanded'), !!on(i, 'chart-iq-switches')]
  expect([look(0), look(1)], 'the real line and the real card, folded, on both').toEqual([[false, true, 'false', false], [false, true, 'false', false]])
  expect(store.behind(1), 'as a new member has it').toBe(null)
  fireEvent.click(on(0, 'chart-iq-plan-toggle'))
  await rest(400)
  expect([look(0), look(1), store.behind(1)], 'the card open').toEqual([[false, true, 'true', false], [false, true, 'true', false], null])
  fireEvent.click(on(0, 'chart-iq-strip'))
  await rest(400)
  expect([look(0), look(1), store.behind(1)], 'the switches open').toEqual([[false, true, 'true', true], [false, true, 'true', true], null])
  act(() => { bar['AAA@D'].onScreenshot() })
  await rest(400)
  expect(store.behind(1), 'the screenshot box open').toBe(null)
  act(() => { bar['AAA@D'].onShowHelp() })
  await rest(400)
  expect(store.behind(1), 'CONTROL: what does hold it').toBe('open-panel')
}, 60000)
