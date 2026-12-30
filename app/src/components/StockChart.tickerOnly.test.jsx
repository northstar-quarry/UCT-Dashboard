// app/src/components/StockChart.tickerOnly.test.jsx
//
// ⭐⭐ (2026-12-29) WHAT IS ABOUT ONE TICKER STAYS WITH IT. A list-linked widget draws two charts in turn and shares what the member
// set between them (chart/widgetChoices.js). Two things a member opens are about the ticker, and put its PRICES on the chart:
// a pattern's panel (the team's trigger, entry and stop as lines) and the position calculator (entry, stop, target, and the
// share count worked out from them). On the next ticker they were another stock's.
// The real chart, twice, on the real library (recorded): the first ticker on either layer, the second on the other one, the
// third back on the first; and one chart alone, as every host without a second layer has it.
//   T1 a pattern's panel: closed, and none of its lines, on the second and on the third ticker
//   T2 the calculator: empty on another ticker, so it starts from that ticker's own last price; its lines and share count too
//   T3 a timeframe change keeps the calculator's numbers, on both layers
//   T4 the Agent reads and sets the numbers of the ticker on screen
//   T5 the same with the props of the three one-chart screens that are drawn twice (chart/useSoloLayers.jsx): Terminal, Research,
//      Review charts. None has the calculator, the first two can open a pattern
// All prices are synthetic.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false, AuthContext: createContext({ user: null, isPaid: false, loading: false }) }
})
// the toolbar and the pattern drawings hand over their props: `arm the tool`, `open this pattern`, per ticker
const got = vi.hoisted(() => ({ bar: {}, overlay: {} }))
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar(props, _ref) { got.bar[props.currentSym] = props; return null }) }
})
vi.mock('./chart/PatternOverlay', async (orig) => {
  const { useContext } = await import('react')
  const { LayerChoicesContext: Ctx } = await import('./chart/widgetChoices')
  return { ...(await orig()), default: function Overlay(props) { got.overlay[useContext(Ctx)?.id ?? 'one'] = props; return null } }
})
vi.mock('./chart/autoStructuresGate', async (orig) => ({ ...(await orig()), useAutoStructuresScope: () => 'trusted' }))

const ARCHIVE = {
  setup_id: 'bull_flag', name: 'Bull flag', stats: { all: { n_scored: 3, win20: 0.5 } },
  lines: [{ price: 111.25, label: 'Trigger', role: 'trigger' }, { price: 95.5, label: 'Stop', role: 'stop' }],
}
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 800 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 600 }, configurable: true })
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  Object.assign(S, { calls: [], n: 0, chart: null, charts: [] }); S.ids.clear(); S.live.clear()
  got.bar = {}; got.overlay = {}
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this },
    json: async () => (/\/api\/wisdom\/archive\/pattern\//.test(String(url)) ? ARCHIVE : {}),
  })))
})
afterEach(() => { cleanup(); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { LayerChoicesContext, createWidgetChoices } = await import('./chart/widgetChoices')
const { OVERVIEW_CHART } = await import('../pages/research/overviewChart')

const rowsAt = (mid) => Array.from({ length: 120 }, (_, i) => { const c = mid * (1 + 0.08 * Math.sin(i / 7)); return { t: 1_700_000_000 + i * 86400, o: c * 0.996, h: c * 1.01, l: c * 0.988, c, v: 1e6 } })
const ROWS = { AAA: rowsAt(100), BBB: rowsAt(500), CCC: rowsAt(20) }
const last = (sym) => ROWS[sym].at(-1).c.toFixed(2)
const entryAlone = (sym) => [`Entry ${Number(last(sym))}`]   // no stop yet: no share count
const CS = mergeChartSettings({ positionCalc: { accountSize: 100000, riskPct: 1 } })
const DETECTION = {
  id: 'd1', sym: 'AAA', tf: 'D', pattern_id: 'bull_flag', pattern_name: 'Bull flag', direction: 'bullish', confidence: 80,
  levels: { entry: 111.25, stop: 95.5 }, context: {}, narrative: {}, quality_components: {},
}
const api = {}
const setApi = [0, 1].map((i) => (a) => { api[i] = a })
const rest = (ms = 500) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

/** A widget: [ticker, timeframe] per layer. `store` null = one chart alone. */
function widget(store, props = { showDrawingTools: true }) {
  const ui = (tickers) => (
    <>{tickers.map((t, i) => {
      if (!t) return null
      const [sym, tf = 'D'] = t
      const chart = <div data-testid={`chart${i}`}><StockChart sym={sym} tf={tf} barsOverride={ROWS[sym]} settingsOverride={CS} {...props} onDateNavApi={setApi[i]} /></div>
      if (!store) return <div key={i}>{chart}</div>
      store.layers[i].id = i
      return <LayerChoicesContext.Provider key={i} value={store.layers[i]}>{chart}</LayerChoicesContext.Provider>
    })}</>
  )
  let h = null
  return async (tickers) => { if (h) h.rerender(ui(tickers)); else h = render(ui(tickers)); await rest(1300) }
}
/** the price lines a chart holds whose title says `what`, as `title price` */
const linesOn = (i, what) => [...S.live.values()].filter((e) => e.chart === S.charts[i])
  .flatMap((e) => (typeof e.s.priceLines === 'function' ? e.s.priceLines() : [])).map((p) => p.options())
  .filter((o) => what.test(o.title || '')).map((o) => `${o.title} ${o.price}`)
const patternPanels = () => document.querySelectorAll('#pattern-side-panel-title').length
const TEAM = /^(Trigger|Stop)$/
const calculator = (i) => within(document.querySelector(`[data-testid="chart${i}"]`)).queryByText('Position Calculator')?.closest('[data-report-private]') || null
const boxes = (i) => [...calculator(i).querySelectorAll('input')].slice(0, 3)
const numbers = (i) => boxes(i).map((x) => x.value)
const arm = async (sym) => { act(() => { got.bar[sym].setActiveTool('position') }); await rest() }
const type = async (i, values) => { values.forEach((v, n) => fireEvent.change(boxes(i)[n], { target: { value: v } })); await rest() }
// what each screen hands its chart that decides whether a pattern or the calculator can be opened on it
const SCREENS = [
  ['the Terminal', { showDrawingTools: false, hideReplay: true }],
  ['Research', OVERVIEW_CHART],
  ['Review charts', { showDrawingTools: false, showSavedDrawings: true, hideReplay: true, hidePatterns: true, hideCompare: true, hideCountdown: true, disablePatterns: true, volumeSeparatePane: true }],
]
const at = (layer, a, b) => { const out = []; out[layer] = a; out[1 - layer] = b; return out }

for (const [name, first] of [['the first ticker on the first layer', 0], ['the first ticker on the second layer', 1]]) {
  describe(name, () => {
    const other = 1 - first
    it('T1 a pattern opened on it: the second and the third ticker have neither its panel nor its lines', async () => {
      const store = createWidgetChoices()
      const show = widget(store)
      await show(at(first, ['AAA'], ['BBB']))
      store.shown(first)
      act(() => { got.overlay[first].onDetectionClick(DETECTION) })
      await rest(1300)
      expect([linesOn(first, TEAM), patternPanels()], 'NON-VACUITY: it is open, its lines are drawn').toEqual([['Trigger 111.25', 'Stop 95.5'], 1])
      expect(store.behind(other), 'and it does not stop the press').toBe(null)
      expect(linesOn(other, TEAM), 'the second ticker, before the press').toEqual([])
      act(() => { store.shown(other) })
      await rest()
      expect([linesOn(0, TEAM), linesOn(1, TEAM), patternPanels()], 'the second ticker, shown').toEqual([[], [], 0])
      await show(at(first, ['CCC'], ['BBB']))
      act(() => { store.shown(first) })
      await rest()
      expect([linesOn(0, TEAM), linesOn(1, TEAM), patternPanels()], 'the third ticker').toEqual([[], [], 0])
    }, 60000)

    it('T2 the calculator filled in on it: the second and the third ticker start from their own price', async () => {
      const store = createWidgetChoices()
      const show = widget(store)
      await show(at(first, ['AAA'], ['BBB']))
      store.shown(first)
      await arm('AAA')
      expect(numbers(first), 'AAA: its own last price').toEqual([last('AAA'), '', ''])
      await type(first, ['100', '95', '120'])
      expect(linesOn(first, /^(Entry|Stop|Target)/), 'NON-VACUITY: drawn, with the shares').toEqual(['Entry · 200 sh 100', 'Stop · -$1,000 95', 'Target · +$4,000 · 1:4.00R 120'])
      act(() => { store.shown(other) })
      await arm('BBB')
      expect([numbers(other), linesOn(other, /^(Entry|Stop|Target)/)], 'the second ticker').toEqual([[last('BBB'), '', ''], entryAlone('BBB')])
      await type(other, ['500', '480', '560'])
      await show(at(first, ['CCC'], ['BBB']))
      act(() => { store.shown(first) })
      await arm('CCC')
      expect([numbers(first), linesOn(first, /^(Entry|Stop|Target)/)], 'the third ticker').toEqual([[last('CCC'), '', ''], entryAlone('CCC')])
    }, 60000)

    it('T3 the same ticker on another timeframe keeps the numbers', async () => {
      const store = createWidgetChoices()
      const show = widget(store)
      await show(at(first, ['AAA'], ['AAA', 'W']))
      store.shown(first)
      act(() => { api[first].positionCalc({ open: true, entry: '100', stop: '95', target: '120' }) })
      await rest()
      act(() => { store.shown(other) })
      await rest()
      expect(calculator(first), 'the layer a swap hides puts the tool down').toBe(null)
      act(() => { api[other].positionCalc({ ...api[other].getDateMeta().positionCalc, open: true }) })   // (both toolbars are AAA's here)
      await rest()
      expect(numbers(other)).toEqual(['100', '95', '120'])
    }, 60000)

    it('T4 the Agent reads the numbers of the ticker on screen, and what it sets is that ticker’s', async () => {
      const store = createWidgetChoices()
      const show = widget(store)
      await show(at(first, ['AAA'], ['BBB']))
      store.shown(first)
      const read = (i) => { const p = api[i].getDateMeta().positionCalc; return [p.open, p.entry, p.stop, p.target] }
      act(() => { api[first].positionCalc({ open: true, entry: '100', stop: '95', target: '120' }) })
      await rest()
      expect([read(first), read(other)]).toEqual([[true, '100', '95', '120'], [false, '', '', '']])
      act(() => { store.shown(other) })
      const before = api[other].getDateMeta().positionCalc
      act(() => { api[other].positionCalc({ open: true, entry: '500', stop: '480', target: '560' }) })
      await rest()
      expect(read(other)).toEqual([true, '500', '480', '560'])
      act(() => { api[other].positionCalc({ ...before }) })   // its Undo
      await rest()
      expect(read(other), 'the Undo puts back what this ticker had: nothing').toEqual([false, '', '', ''])
      await show(at(first, ['CCC'], ['BBB']))
      act(() => { store.shown(first) })
      expect(read(first), 'the third ticker').toEqual([false, '', '', ''])
    }, 60000)

    it.each(SCREENS)('T5 %s: neither is on the second or the third ticker', async (_screen, props) => {
      const store = createWidgetChoices()
      const show = widget(store, props)
      await show(at(first, ['AAA'], ['BBB']))
      store.shown(first)
      const patterns = !!got.overlay[first]
      expect(patterns, 'can a pattern be opened here').toBe(!props.disablePatterns)
      act(() => { got.overlay[first]?.onDetectionClick(DETECTION); api[first].positionCalc({ open: true, entry: '100', stop: '95', target: '120' }) })
      await rest(1300)
      expect([linesOn(first, TEAM), patternPanels()]).toEqual(patterns ? [['Trigger 111.25', 'Stop 95.5'], 1] : [[], 0])
      expect(linesOn(other, /Trigger|Stop|Entry|Target/), 'the second ticker, before the press').toEqual([])
      expect(store.behind(other), 'the press is not refused').toBe(null)
      act(() => { store.shown(other) })
      await rest()
      await show(at(first, ['CCC'], ['BBB']))
      for (const i of [0, 1]) {
        const p = api[i].getDateMeta().positionCalc
        expect([linesOn(i, /Trigger|Stop|Entry|Target/), calculator(i), p.can, p.open, p.entry, p.stop, p.target], `layer ${i}`).toEqual([[], null, false, false, '', '', ''])
      }
      expect(patternPanels(), 'the panel').toBe(0)
    }, 60000)
  })
}

describe('one chart alone', () => {
  it('T1 the pattern’s panel and its lines go when the ticker moves', async () => {
    const show = widget(null)
    await show([['AAA']])
    act(() => { got.overlay.one.onDetectionClick(DETECTION) })
    await rest(1300)
    expect([linesOn(0, TEAM), patternPanels()]).toEqual([['Trigger 111.25', 'Stop 95.5'], 1])
    await show([['BBB']])
    expect([linesOn(0, TEAM), patternPanels()]).toEqual([[], 0])
  }, 60000)

  it('T2 + T3 the calculator: empty on the next ticker, kept on another timeframe', async () => {
    const show = widget(null)
    await show([['AAA']])
    await arm('AAA')
    await type(0, ['100', '95', '120'])
    await show([['AAA', 'W']])
    expect(calculator(0), 'the timeframe puts the tool down').toBe(null)
    await arm('AAA')
    expect(numbers(0), 'the numbers are kept').toEqual(['100', '95', '120'])
    await show([['BBB']])
    await arm('BBB')
    expect([numbers(0), linesOn(0, /^(Entry|Stop|Target)/)]).toEqual([[last('BBB'), '', ''], entryAlone('BBB')])
  }, 60000)
})
