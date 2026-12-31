// ⚡⚡ (2026-12-30, the live page: a timeframe button's chart was there 24-63 ms after the click and its current candle 84-879 ms behind) THE
// MOUSE ON A CHART'S TIMEFRAME BUTTONS puts the ticker ON SHOW on the live stream at each of them (ChartTfBar `onTfsNear`, prefetch
// `tfsAhead`), in the hours the chart shows:
//   A1  (red first) the pane tells its ticker, the buttons it has and its hours
//   A2  CONTROL a chart in a replay, at a past date, a ratio, a breadth series: nothing to ask; a coin, and a chart forced to every hour,
//       are asked for every hour
//   A3  CONTROL a host with fixed timeframes that change nothing: nothing; one that fails breaks no chart
import { cleanup, fireEvent, render } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { PaintMemberContext } from '../paintLog'
import { noteMemberDate } from '../viewDate'

vi.mock('../SymbolSearch', () => ({ default: () => <span /> }))
const tfsAhead = vi.fn()
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), tfsAhead: (...a) => tfsAhead(...a) }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => false }))
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../StockChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div />, TF_ROW_REST_MS: 80 }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../hooks/useBreadthSymbols', async (orig) => ({ ...(await orig()), default: () => new Map([['UCTA50', { symbol: 'UCTA50', name: 'Above 50', universe: 'uct' }]]) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'

if (typeof window.PointerEvent !== 'function') {
  window.PointerEvent = class extends MouseEvent { constructor(t, i = {}) { super(t, i); this.pointerType = i.pointerType || '' } }
}
beforeEach(() => { tfsAhead.mockReset() })
afterEach(() => { cleanup() })

const hours = (on) => ({ extendedHoursShading: on, showExtendedHours: on, extendedHours: on })
function mouseOn(props = {}, member = null) {
  const view = render(<PaintMemberContext.Provider value={member}>
    <ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} {...props} />
  </PaintMemberContext.Provider>)
  const row = view.container.querySelector('[data-guide="chart.timeframe"]')
  const btn = row?.querySelector('button')
  if (btn) fireEvent.pointerDown(btn, { pointerType: 'mouse', button: 0, bubbles: true })
  return { ...view, row, buttons: [...(row?.querySelectorAll('button') || [])].map((b) => b.textContent).filter(Boolean) }
}

test('A1 (red first) its ticker, every timeframe of its row, its hours', () => {
  const v = mouseOn()
  expect(v.buttons.length).toBeGreaterThan(2)
  expect(tfsAhead).toHaveBeenCalledTimes(1)
  const [sym, codes, o] = tfsAhead.mock.calls[0]
  expect(sym).toBe('NVDA')
  expect(codes).toEqual(expect.arrayContaining(['1', '5', '15', '30', '60']))   // (with those its menu holds)
  expect(codes.length).toBeGreaterThanOrEqual(v.buttons.length)
  expect(new Set(codes).size, 'each once').toBe(codes.length)
  expect(o).toEqual({ showExtended: expect.any(Boolean) })
  cleanup(); tfsAhead.mockClear()
  const other = mouseOn({ stored: hours(!o.showExtended) })
  expect(other.row).toBeTruthy()
  expect(tfsAhead.mock.calls[0][2]).toEqual({ showExtended: !o.showExtended })
})

test('A2 CONTROL a replay, a ratio, a past date: nothing; a coin: every hour', () => {
  expect(mouseOn({ stockChartProps: { replayCutoff: '2026-11-10' } }).row).toBeTruthy()
  cleanup()
  expect(mouseOn({ sym: 'NVDA/AMD' }).row).toBeTruthy()
  cleanup()
  expect(mouseOn({ sym: 'UCTA50' }).buttons).toEqual(expect.arrayContaining(['5m']))   // (its own intraday charts have no live stream)
  cleanup()
  expect(tfsAhead).not.toHaveBeenCalled()
  const member = {}
  noteMemberDate(member, { rightMs: Date.parse('2026-06-10T12:00:00Z'), offset: 0.5, width: 200, tf: '5' })
  expect(mouseOn({}, member).row).toBeTruthy()
  expect(tfsAhead.mock.calls.flatMap((c) => c[1]).filter((tf) => /^\d+$/.test(tf))).toEqual([])
  cleanup(); tfsAhead.mockClear()
  mouseOn({ sym: 'BTCUSD', stored: hours(false) })
  expect(tfsAhead.mock.calls.map((c) => [c[0], c[2]])).toEqual([['BTCUSD', { showExtended: true }]])
  cleanup(); tfsAhead.mockClear()
  mouseOn({ stored: hours(false), stockChartProps: { forceExtendedHours: true } })
  expect(tfsAhead.mock.calls.map((c) => [c[0], c[2]])).toEqual([['NVDA', { showExtended: true }]])
})

test('A3 CONTROL a chart whose timeframe nobody may change: nothing; a throw breaks no chart', () => {
  mouseOn({ onTfChange: null })
  expect(tfsAhead).not.toHaveBeenCalled()
  cleanup()
  tfsAhead.mockImplementation(() => { throw new Error('store') })
  expect(() => mouseOn()).not.toThrow()
  expect(tfsAhead).toHaveBeenCalledTimes(1)
})
