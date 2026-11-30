// app/src/components/chart/pane/ChartPane.nameReserve.test.jsx
//
// (review of #3350, B1 + M3) THE NAME ROOM, AT THE PANE. `reserveNameFor` is railed alone in ladderFits.test.js; this is the
// wiring in ChartPane: a symbol whose company name is still pending reserves a fixed room for it only where the label SHOWS
// the name. jsdom lays nothing out, so the identity row "clips" while it holds a reserved room (or, for N2, the clock):
// exactly the pressure that sends the real ladder / the title collapse up.
//   N1 one-row, titleMode both, the row needs the ticker level (2; cold, and at a remembered 2): NO room at 2
//   N2 one-row at level 1 (and at 0): the room is there
//   N3 the title-collapse path (the integrated header without its timeframe bar: not one-row): once the title collapses to
//      the ticker, NO room
//   N4 (M3) the title mode turned from ticker to both while the name is still pending: the room appears
import { render, cleanup } from '@testing-library/react'
import { vi, test, expect, afterEach, beforeAll } from 'vitest'

vi.mock('../../StockChart', () => ({ default: () => <div /> }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    // the real SymbolSearch draws `reserveName` as [data-sym-name-reserve] (SymbolSearch.reserveName.test.jsx)
    // (only in the split label: the integrated header, where the identity row is the widget's drag handle)
    default: forwardRef(({ displayLabel, reserveName, splitLabel }, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <span data-testid="sym-label">{displayLabel}{splitLabel && reserveName ? <span data-sym-name="" data-sym-name-reserve="" /> : null}</span>
    }),
  }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span data-testid="market-clock">10:00:05</span> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span data-testid="day-gain">+1.23</span> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
// the company name is PENDING: no meta yet
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane, { __ladderFitsForTests } from './ChartPane'

const F = __ladderFitsForTests()
// what makes the row clip in jsdom (set per test)
const CLIP = { when: () => false }
beforeAll(() => {
  // the pane width is measured with a ResizeObserver (jsdom has none): width 0, never called back
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')
  Object.defineProperty(Element.prototype, 'scrollWidth', { configurable: true, get() { return CLIP.when(this) ? 1000 : d.get.call(this) } })
})
afterEach(() => { cleanup(); CLIP.when = () => false; F.clear() })

const noop = () => {}
const holdsRoom = (el) => !!el.querySelector?.('[data-sym-name-reserve]')
const room = (c) => c.querySelector('[data-sym-name-reserve]')
const BOTH = { header: { titleMode: 'both' } }
const TICKER = { header: { titleMode: 'ticker' } }
const ONE_ROW = { identityDragClass: 'drag' }
const pane = (props) => <ChartPane chartId="nr" tf="D" sym="ZZZQ" onSymbolChange={noop} onTfChange={noop} stored={BOTH} {...props} />

test('N1 one-row, both, the ticker level: no name room (cold, and from a remembered 2)', () => {
  CLIP.when = holdsRoom
  const a = render(pane({ slots: ONE_ROW }))
  expect(F.at('nr', 0, 'ZZZQ', 'both'), 'NON-VACUITY: the row settled at the ticker level').toBe(2)
  expect(room(a.container), 'a name room at the ticker level').toBeNull()
  a.unmount()
  F.clear()
  F.remember('nr', 0, 2, 'ZZZQ', 'both', true)
  const b = render(pane({ slots: ONE_ROW }))
  expect(F.at('nr', 0, 'ZZZQ', 'both')).toBe(2)
  expect(room(b.container), 'a name room at a remembered level 2').toBeNull()
})

test('N2 one-row at level 1 and at level 0: the name room is there', () => {
  CLIP.when = (el) => !!el.querySelector?.('[data-testid="market-clock"]')   // only the clock (shed at level 1) clips
  const a = render(pane({ slots: ONE_ROW }))
  expect(F.at('nr', 0, 'ZZZQ', 'both'), 'NON-VACUITY: level 1').toBe(1)
  expect(room(a.container), 'no name room at level 1').not.toBeNull()
  a.unmount()
  F.clear()
  CLIP.when = () => false
  const b = render(pane({ slots: ONE_ROW }))
  expect(F.at('nr', 0, 'ZZZQ', 'both')).toBe(0)
  expect(room(b.container), 'no name room at level 0').not.toBeNull()
})

test('N3 the title collapse (not one-row): no name room once the title is the ticker', () => {
  const free = render(pane({ slots: ONE_ROW, showTfBar: false }))
  expect(room(free.container), 'NON-VACUITY: an unpressed row keeps the room').not.toBeNull()
  free.unmount()
  CLIP.when = holdsRoom
  const { container } = render(pane({ slots: ONE_ROW, showTfBar: false }))
  expect(room(container), 'a name room under the title collapse').toBeNull()
})

test('N4 (M3) the mode turned to both while the name is still pending: the room appears', () => {
  const view = render(pane({ slots: ONE_ROW, stored: TICKER }))
  expect(room(view.container), 'NON-VACUITY: ticker mode reserves nothing').toBeNull()
  view.rerender(pane({ slots: ONE_ROW, stored: BOTH }))
  expect(room(view.container), 'no room after the mode turned to both').not.toBeNull()
})
