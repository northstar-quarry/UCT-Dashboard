// ⭐ (2026-12-12) THE NAME OF AN INDICATOR THAT ONLY DRAWS IS SHOWN, ASKED OF THE PAGE.
// ⚰️ `legendChips` gave it a name and its unit test was green, and in a browser there was none: the row was in the page with
// `display: none`, because the code that pins a pane's name looks for what drew there among the plotted series. So this
// mounts the real chart on the real chart library and reads the row the member would see.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { fireEvent, render, act, cleanup } from '@testing-library/react'

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false, AuthContext: { Provider: ({ children }) => children } }))

// the real library, with the charts it made kept so the test can put the crosshair on a bar
const H = vi.hoisted(() => ({ charts: [], moves: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, createChart: (...a) => { const c = real.createChart(...a); const on = c.subscribeCrosshairMove.bind(c); c.subscribeCrosshairMove = (fn) => { H.moves.push(fn); return on(fn) }; H.charts.push(c); return c } }
})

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
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  HTMLCanvasElement.prototype.getContext = () => ctx2d
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 800 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 600 }, configurable: true })
})
afterAll(() => vi.unstubAllEnvs())
beforeEach(() => { localStorage.setItem('uct.renderwindow.off', '1'); vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))) })
afterEach(() => { cleanup(); localStorage.removeItem('uct.renderwindow.off') })

const { default: StockChart } = await import('./StockChart')
const registry = await import('./chart/engine/nativeRegistry')
const { memberPaneDefinition } = await import('./chart/builder/memberPane/memberPaneDefinition')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { addInstance } = await import('./chart/engine/instanceControls')

const { legendAlways } = await import('./chart/engine/__tests__/legendProbe')

const BARS = Array.from({ length: 120 }, (_, i) => { const c = 100 + 8 * Math.sin(i / 7); return { t: 1_700_000_000 + i * 86400, o: c - 0.4, h: c + 1, l: c - 1.2, c, v: 1e6 } })

/** The crosshair on the newest bar, as every reader of it is told. */
async function hoverNewestBar() {
  const series = H.charts.at(-1).panes().flatMap((p) => p.getSeries()).find((x) => x.seriesType() === 'Candlestick')
  const bar = series.data().at(-1)
  for (let i = 0; i < 4; i += 1) await act(async () => { for (const fn of H.moves) fn({ time: bar.time, point: { x: 400, y: 100 }, logical: BARS.length - 1, seriesData: new Map([[series, bar]]) }); await new Promise((r) => setTimeout(r, 60)) })
}

/** The pane-name rows of the mounted chart: `[text, shown]`. */
async function namesOf(body) {
  const door = memberPaneDefinition({ source: `//@version=5\nindicator("Only draws")\n${body}`, id: 'u_only-draws-name', name: 'Only draws' })
  expect(door.ok, door.guard).toBe(true)
  const def = registry.installUserDefinitions([door.definition]).installed[0]
  try {
    const view = render(<StockChart sym="AAPL" tf="D" barsOverride={BARS} settingsOverride={legendAlways(addInstance(mergeChartSettings(null), def.id, registry.getDefinition))} />)
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)) })
    await hoverNewestBar()
    return [...view.container.querySelectorAll('[class*="paneLegend"]')].filter((e) => e.textContent.includes('Only draws')).map((e) => e.style.display !== 'none' && e.style.top !== '')
  } finally { registry.uninstallUserDefinition(def.id) }
}

/** What the price chart's own legend lists of these indicators, in order: each row's name. */
async function listedOnPrice(...scripts) {
  const defs = scripts.map(({ id, name = 'Opening range', body, more }) => {
    const door = memberPaneDefinition({ source: `//@version=5\nindicator("${name}", overlay=true)\n${body}`, id, name })
    expect(door.ok, door.guard).toBe(true)
    return { ...door.definition, ...(more ? more(door.definition) : {}) }
  })
  const { installed, errors } = registry.installUserDefinitions(defs); expect(errors).toEqual([])
  try {
    const settings = installed.reduce((cs, d) => addInstance(cs, d.id, registry.getDefinition), mergeChartSettings(null))
    const view = render(<StockChart sym="AAPL" tf="D" barsOverride={BARS} settingsOverride={legendAlways(settings)} />)
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)) })
    await hoverNewestBar()
    const legend = view.container.querySelector('[class*="_legend_"]')
    return [...legend.querySelectorAll('[data-instance-id], [data-testid]')].map((e) => e.textContent).filter((t) => t.includes('Opening range'))
  } finally { for (const d of installed) registry.uninstallUserDefinition(d.id) }
}

describe('a pane is named for the member, not only in the page', () => {
  it('where its indicator draws lines and plots nothing', async () => {
    expect(await namesOf('r = close - open\nline.new(bar_index - 1, r[1], bar_index, r)')).toEqual([true])
  }, 30000)
  it('CONTROL: and where it plots', async () => {
    expect(await namesOf('plot(close - open)')).toEqual([true])
  }, 30000)
})

describe('the price chart lists a member\'s indicator whatever it draws', () => {
  const BOX = 'if bar_index % 10 == 0\n    box.new(bar_index - 3, high, bar_index, low)'
  // as a JavaScript indicator is stored: its values are hidden and say nothing about a legend
  const silent = (d) => ({ plots: d.plots.map(({ legend: _l, ...p }) => ({ ...p, hidden: true })) })
  it('one that draws boxes and plots nothing', async () => {
    const rows = await listedOnPrice({ id: 'u_boxes-only', body: BOX, more: silent }); expect(rows.length, JSON.stringify(rows)).toBeGreaterThan(0)
  }, 30000)
  it('beside another of the same name, each row says which it is', async () => {
    const rows = await listedOnPrice({ id: 'u_boxes-a', body: BOX, more: silent }, { id: 'u_boxes-b', body: 'plot(close)' })
    expect(rows.some((t) => t.includes('Opening range #1')), JSON.stringify(rows)).toBe(true); expect(rows.some((t) => t.includes('Opening range #2')), JSON.stringify(rows)).toBe(true)
  }, 30000)
})

describe('a hidden indicator can be brought back from the chart', () => {
  /** [rows the price legend has for `name`, what pressing that row's Show saved as the indicator's `hidden`]. */
  const controls = async (defId, name, hidden) => {
    const cs = addInstance(mergeChartSettings(null), defId, registry.getDefinition)
    const settings = { ...cs, indicatorInstances: cs.indicatorInstances.map((i) => (i.defId === defId ? { ...i, hidden } : i)) }
    let saved = null
    const view = render(<StockChart sym="AAPL" tf="D" barsOverride={BARS} settingsOverride={legendAlways(settings)} onSettingsPersist={(next) => { saved = next }} verticalLegend showDrawingTools />)
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)) }); await hoverNewestBar()
    // the workspace's legend (`verticalLegend`): the price chart's own stack, every pane's names apart from it
    const all = [...view.container.querySelectorAll('[data-instance-id]')].filter((e) => e.textContent.includes(name))
    const row = all.filter((e) => !e.closest('[class*="paneLegend"]'))
    // the buttons sit beside the name, in the row that holds both
    const show = row[0]?.parentElement.querySelector(`button[aria-label="Show ${row[0].textContent.trim()}"]`)
    if (show) await act(async () => { fireEvent.click(show) })
    return [row.length, saved ? !!saved.indicatorInstances.find((i) => i.defId === defId).hidden : 'no Show']
  }
  it('one with a pane to itself: its row is in the price legend while it is hidden, and only then', async () => {
    expect(await controls('rsi', 'RSI', true)).toEqual([1, false]); cleanup(); expect(await controls('rsi', 'RSI', false)).toEqual([0, 'no Show'])
  }, 30000)
  it('a script that only draws, the same', async () => {
    const door = memberPaneDefinition({ source: '//@version=5\nindicator("Only draws")\nr = close - open\nline.new(bar_index - 1, r[1], bar_index, r)', id: 'u_only-draws-hid', name: 'Only draws' })
    const def = registry.installUserDefinitions([door.definition]).installed[0]
    try { expect(await controls(def.id, 'Only draws', true)).toEqual([1, false]) } finally { registry.uninstallUserDefinition(def.id) }
  }, 30000)
})
