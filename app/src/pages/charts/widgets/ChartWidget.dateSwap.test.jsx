// ⚡⚡ (2027-01-01, `uct.press.dateSwap`) A TYPED DATE'S CHART IS DRAWN BEFORE ENTER, at the widget: the real widget, pane, date box
// and dateBoxNav; the chart is a stand-in that reports each pass with the date it was given and reads its frame off its own candles.
//   WS1 a date typed: the hidden chart gets the front's ticker at the very date and width Enter will set; the front chart is not rendered
//   WS2 Enter SWAPS: no chart and no pane is rendered in the press; afterwards the shown chart is never rendered for it (no second
//       picture), and the next ticker is prepared at the date
//   WS3 from a date to another date, the same
//   WS4 the candles not on the page yet: the next ticker stays on the hidden chart until they are
//   WS5 a date before the first candle, and one at the present: nothing is prepared, Enter is the jump as it was
//   WS6 Escape, another text, or the box left (a right-click menu takes the focus): the next ticker comes back
//   WS7 the key at '0': nothing is prepared, Enter is the jump as it was
//   WS8 "Latest" after a swap hands the date back on the chart shown
//   WS9 a day pressed in the calendar is a date typed
//   WS10 something in the member's hand on the chart (review of #7115): Enter is the jump as it was, and it stays in hand
//   WS11 a device that reports less than 8 GB, or nothing: nothing is prepared, Enter is the jump as it was (WS1-WS10: 8 GB)
import { render, act, fireEvent, within, screen } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { WidgetChromeContext } from '../widgetChromeContext'

vi.mock('../../../utils/barsMemCache', () => ({ memPeek: () => null, memHas: () => false, memPut: () => {} }))
vi.mock('../../../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: async () => new Promise(() => {}), prepareDailyForDisplay: async () => 'current', prefetchReplayTimeframes: () => {} }))
const R = vi.hoisted(() => ({ charts: [], panes: [], rows: {} }))
vi.mock('../../../components/StockChart', async () => {
  const { useContext, useLayoutEffect, useEffect, useRef, useState } = await import('react')
  const { useLayerHand } = await import('../../../components/chart/widgetChoices')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  const { rowsThrough } = await import('../../../components/chart/dateSwap')
  const metaOf = ({ sym, anchorDate, anchorWidth }) => {
    const bars = R.rows[sym] || [], last = bars.length - 1
    const ms = (i) => bars[i].t * 1000
    const base = { rows: bars.length, firstMs: ms(0), lastMs: ms(last), firstYear: 2000, lastYear: 2026, fullyLoaded: true, activeRange: null, priceAuto: true, replay: { on: false } }
    if (!(anchorWidth > 0)) return { ...base, rightMs: ms(last), frame: { fromRight: 160, toRight: -5, locked: false }, anchor: null, anchorFrame: null, anchorEarliest: false }
    const n = rowsThrough(bars, anchorDate)
    const at = n ? n - 1 : Math.ceil(anchorWidth) - 1
    const f = { fromRight: last - (at + 0.5 - anchorWidth), toRight: last - (at + 0.5) }
    return { ...base, rightMs: ms(at), frame: { ...f, locked: false }, anchor: { date: anchorDate, width: anchorWidth }, anchorFrame: f, anchorEarliest: !n }
  }
  return {
    default: (props) => {
      const { sym, tf, onDateNavApi, anchorDate, anchorWidth } = props
      R.charts.push(`${sym} ${anchorWidth ? `${anchorDate}|${anchorWidth}` : 'now'}`)
      const report = useContext(LayerPaintContext)
      const latest = useRef(props)
      latest.current = props
      const [tool, setTool] = useState('')   // (StockChart's `activeTool`, and its rule)
      useLayerHand(!!tool, () => setTool(''))
      useLayoutEffect(() => { report?.({ sym, tf, ext: false, bars: R.rows[sym], cutoff: null, anchor: anchorWidth ? `${anchorDate}|${anchorWidth}` : null }) })
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        onDateNavApi({ getDateMeta: () => metaOf(latest.current), restoreView: () => {}, stepBar: () => {}, goToDate: () => {}, goToYear: () => {}, ensureFullHistory: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return <><span data-testid="chart-sym" data-at={anchorWidth ? `${anchorDate}|${anchorWidth}` : ''}>{sym}</span><button type="button" data-testid="tool" onClick={() => setTool('trendline')}>{tool}</button></>
    },
  }
})
vi.mock('../../../components/chart/pane/samePaneProps', async (orig) => {
  const m = await orig()
  const moved = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !m.sameStructure(a?.[k], b?.[k], 1))
  const named = (a, b) => moved(a, b).map((k) => (k === 'stockChartProps' || k === 'slots' ? `${k}.${moved(a[k], b[k]).join('+')}` : k))
  return { ...m, samePaneProps: (a, b) => { const r = m.samePaneProps(a, b); if (!r) R.panes.push(`${b.sym}: ${named(a, b).join(', ')}`); return r } }
})
vi.mock('./ChartDetailDock', () => ({ default: ({ children }) => children }))
vi.mock('../../../components/chart/SymbolSearch', async () => { const { forwardRef } = await import('react'); return { default: forwardRef(() => <span>search</span>) } })
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => null }))
vi.mock('./ChartDayGain', () => ({ default: () => null }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: () => {} }))

import ChartWidget from './ChartWidget'
import { createGroupSymsStore } from '../groupSymsStore'
import * as nf from '../../../components/chart/neighborFrames'
import * as dbm from '../../../components/chart/doubleBuffer'
import { __setDoubleBufferBarsSourceForTests, __setDoubleBufferStoreForTests } from '../../../components/chart/useDoubleBuffer'
import { __setPressDateSwapForTests } from '../../../components/chart/pressSwitch'
import { __resetKeptCatchUpForTests } from '../../../components/chart/boardVisibility'

const DAY = 86400
/** one made-up candle a weekday, from `from` to 2026-09-16 */
const weekdays = (from, seed) => {
  const out = []
  for (let t = Date.parse(`${from}T00:00:00Z`) / 1000; t <= Date.parse('2026-09-16T00:00:00Z') / 1000; t += DAY) {
    const d = new Date(t * 1000).getUTCDay()
    if (d && d < 6) out.push(Object.freeze({ t, o: seed, h: seed + 1, l: seed - 1, c: seed, v: 100 }))
  }
  return Object.freeze(out)
}
const ROWS = { AAA: weekdays('2000-01-03', 10), BBB: weekdays('2000-01-03', 20), CCC: weekdays('2000-01-03', 30) }
const S0 = Object.freeze({ chartType: 'candles', extendedHoursShading: false, preset: 'custom', header: { timeframes: ['D'] } })
// (the charts board's own header, as the members have it)
const CHROME = Object.freeze({ left: <span>dot</span>, right: <span>controls</span>, dragHandleClass: 'charts-widget-drag-handle' })
function Wrap() {
  const [store] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  const value = useMemo(() => ({
    groupSyms: store.get(), groupSymsStore: store, setGroupSym: (c, v) => store.set((p) => ({ ...p, [c]: v })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false }, activeChartRef: { current: null }, replayCutoff: null,
  }), [store])
  const opts = useMemo(() => ({ tf: 'D', settings: S0 }), [])
  return <MemoryRouter><WorkspaceContext.Provider value={value}><WidgetChromeContext.Provider value={CHROME}><ChartWidget color="A" opts={opts} /></WidgetChromeContext.Provider></WorkspaceContext.Provider></MemoryRouter>
}
const settle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
/** the candles are looked for after the paint, the hidden chart takes the date in a task after that render: a render each */
const drawn = async (ms = 60) => { for (let k = 0; k < 4; k++) await settle(ms) }
const layer = (role) => document.querySelector(`[data-db-layer="${role}"]`)
const shows = (role) => { const el = layer(role)?.querySelector('[data-testid="chart-sym"]'); return el ? `${el.textContent} ${el.dataset.at || 'now'}` : null }
const box = () => within(layer('front')).getByPlaceholderText('M/D/YYYY')
const SPAN = 165
const log = () => dbm.doubleBufferStats().log.map((x) => `${x.press}:${x.why}`)

/** the memory the device reports (navigator.deviceMemory; undefined: none, as Safari and Firefox) */
const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { configurable: true, value: gb })
beforeEach(() => {
  memory(8)
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T15:55:00-04:00').getTime())
  __resetKeptCatchUpForTests()
  vi.stubGlobal('requestIdleCallback', undefined)
  R.rows = { ...ROWS }; R.charts.length = 0; R.panes.length = 0
  dbm.__setDoubleBufferForTests(true); __setDoubleBufferStoreForTests(true); dbm.__resetDoubleBufferStatsForTests()
  __setDoubleBufferBarsSourceForTests((_key, report) => R.rows[report.sym] ?? null)
  __setPressDateSwapForTests(true)
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
})
afterEach(() => {
  memory(undefined)
  vi.useRealTimers(); vi.unstubAllGlobals()
  dbm.__setDoubleBufferForTests(null); __setDoubleBufferStoreForTests(null); __setDoubleBufferBarsSourceForTests(null); __setPressDateSwapForTests(null)
  nf.__setNeighborFramesForTests(null)
})

async function ready() {
  render(<Wrap />)
  for (let k = 0; k < 4; k++) await settle(1000)
  expect([shows('front'), shows('shadow')], 'the start').toEqual(['AAA now', 'BBB now'])
}
const type = (text) => {
  act(() => { fireEvent.focus(box()) })
  act(() => { fireEvent.change(box(), { target: { value: text } }) })
}
const enter = () => act(() => { fireEvent.keyDown(box(), { key: 'Enter' }) })
const mark = () => { R.charts.length = 0; R.panes.length = 0 }

test('WS1 a date typed: the hidden chart gets the ticker at that date and width; the front chart is not rendered', async () => {
  await ready()
  mark()
  type('1/3/2006')
  await drawn()
  expect([shows('front'), shows('shadow')]).toEqual(['AAA now', `AAA 2006-01-03|${SPAN}`])
  expect(R.charts.filter((c) => c.endsWith('now')), 'the chart the member looks at').toEqual([])
  expect(log(), 'typing is no press').toEqual([])
})

test('WS2 Enter SWAPS: nothing is rendered in the press, the shown chart never again for it; the next ticker at the date', async () => {
  await ready()
  type('1/3/2006')
  await drawn()
  const was = layer('front')
  mark()
  enter()
  expect(layer('front'), 'the other layer is shown').not.toBe(was)
  expect([shows('front'), log(), R.charts, R.panes]).toEqual([`AAA 2006-01-03|${SPAN}`, ['date:flip'], [], []])
  for (let k = 0; k < 4; k++) await settle(1000)
  expect(R.charts.filter((c) => c.startsWith('AAA')), 'no second picture, and the chart left is not drawn again').toEqual([])
  expect([shows('front'), shows('shadow')]).toEqual([`AAA 2006-01-03|${SPAN}`, `BBB 2006-01-03|${SPAN}`])
  expect(box().value, 'the box reads the date').toBe('1/3/2006')
})

test('WS3 from a date to another date: nothing is rendered in that press either', async () => {
  await ready()
  type('1/3/2006'); await drawn(); enter()
  for (let k = 0; k < 4; k++) await settle(1000)
  type('6/12/2009'); await drawn()
  expect(shows('shadow')).toBe(`AAA 2009-06-12|${SPAN}`)
  mark()
  enter()
  expect([shows('front'), log(), R.charts, R.panes]).toEqual([`AAA 2009-06-12|${SPAN}`, ['date:flip', 'date:flip'], [], []])
})

test('WS4 the candles not on the page yet: the next ticker stays; once they land the date is drawn', async () => {
  R.rows.AAA = weekdays('2020-01-02', 10)
  await ready()
  type('1/3/2006')
  await drawn(150)
  expect(shows('shadow'), 'no candle at the date').toBe('BBB now')
  R.rows.AAA = ROWS.AAA
  await drawn(30)
  expect(shows('shadow')).toBe(`AAA 2006-01-03|${SPAN}`)
})

test.each([['before the first candle', '1/3/1999', '1999-01-03'], ['at the present', '9/16/2026', null]])('WS5 a date %s: nothing is prepared, Enter is the jump as it was', async (_n, text, iso) => {
  await ready()
  type(text)
  await drawn(150)
  expect(shows('shadow')).toBe('BBB now')
  const was = layer('front')
  enter()
  expect([layer('front') === was, shows('front'), log()]).toEqual([true, iso ? `AAA ${iso}|${SPAN}` : 'AAA now', []])
})

test.each([['Escape', () => fireEvent.keyDown(box(), { key: 'Escape' })], ['a shorter text', () => fireEvent.change(box(), { target: { value: '1/3/200' } })], ['the box left', () => fireEvent.blur(box())]])('WS6 %s: the next ticker comes back', async (_n, leave) => {
  await ready()
  type('1/3/2006')
  await drawn()
  expect(shows('shadow')).toBe(`AAA 2006-01-03|${SPAN}`)
  act(() => { leave() })
  for (let k = 0; k < 3; k++) await settle(1000)
  expect([shows('front'), shows('shadow'), log()]).toEqual(['AAA now', 'BBB now', []])
})

test('WS7 the key off: nothing is prepared, Enter renders the chart at the date as before', async () => {
  __setPressDateSwapForTests(false)
  await ready()
  type('1/3/2006')
  await drawn(150)
  expect(shows('shadow')).toBe('BBB now')
  const was = layer('front')
  mark()
  enter()
  expect([layer('front') === was, shows('front'), log()]).toEqual([true, `AAA 2006-01-03|${SPAN}`, []])
  expect(R.charts.length, 'NON-VACUITY: that press renders a chart').toBeGreaterThan(0)
})

test.each([[4], [undefined], [7.9]])('WS11 a device that reports %s GB: nothing is prepared and no chart is rendered while typing, Enter is the jump as it was', async (gb) => {
  memory(gb)
  await ready()
  mark()
  type('1/3/2006')
  await drawn(150)
  expect([shows('front'), shows('shadow'), R.charts, R.panes]).toEqual(['AAA now', 'BBB now', [], []])
  const was = layer('front')
  enter()
  expect([layer('front') === was, shows('front'), log()]).toEqual([true, `AAA 2006-01-03|${SPAN}`, []])
  expect(R.charts.length, 'NON-VACUITY: that press renders a chart').toBeGreaterThan(0)
  for (let k = 0; k < 4; k++) await settle(1000)
  expect([shows('front'), shows('shadow')], 'the next ticker follows to the date').toEqual([`AAA 2006-01-03|${SPAN}`, `BBB 2006-01-03|${SPAN}`])
})

test('WS8 Latest after a swap hands the date back on the chart shown', async () => {
  await ready()
  type('1/3/2006'); await drawn(); enter()
  for (let k = 0; k < 4; k++) await settle(1000)
  act(() => { fireEvent.click(within(layer('front')).getByLabelText('Back to the latest bar')) })
  for (let k = 0; k < 4; k++) await settle(1000)
  expect([shows('front'), shows('shadow')]).toEqual(['AAA now', 'BBB now'])
  expect(within(layer('front')).queryByLabelText('Back to the latest bar')).toBe(null)
})

test('WS10 (red first) a tool in hand: Enter is the jump as it was, and the tool stays in hand', async () => {
  await ready()
  const was = layer('front')
  act(() => { fireEvent.click(within(was).getByTestId('tool')) })
  type('1/3/2006')
  await drawn()
  expect(shows('shadow'), 'NON-VACUITY: the date is drawn').toBe(`AAA 2006-01-03|${SPAN}`)
  enter()
  expect([layer('front') === was, shows('front'), log()]).toEqual([true, `AAA 2006-01-03|${SPAN}`, ['date:view-choice']])
  for (let k = 0; k < 4; k++) await settle(1000)
  expect([within(layer('front')).getByTestId('tool').textContent, shows('front'), shows('shadow')]).toEqual(['trendline', `AAA 2006-01-03|${SPAN}`, `BBB 2006-01-03|${SPAN}`])
})

test('WS9 a day pressed in the calendar is a date typed: its click swaps', async () => {
  await ready()
  act(() => { fireEvent.click(within(layer('front')).getByLabelText('Pick a date or year')) })
  const day = within(screen.getByRole('dialog', { name: 'Go to date' })).getByText('9')
  act(() => { fireEvent.pointerDown(day) })
  await drawn(30)
  expect(shows('shadow')).toBe(`AAA 2026-09-09|${SPAN}`)
  mark()
  act(() => { fireEvent.click(day) })
  expect([shows('front'), log(), R.charts, R.panes]).toEqual([`AAA 2026-09-09|${SPAN}`, ['date:flip'], [], []])
  expect(screen.queryByRole('dialog', { name: 'Go to date' }), 'the calendar is closed').toBe(null)
})
