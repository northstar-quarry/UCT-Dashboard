// ⚡ (2026-12-28, press design B item 2, switch `uct.press.headerInRender`) THE HEADER IS RENDERED WITH ITS CHART'S NEW SYMBOL, AND
// TAKEN BACK BEFORE THE PAINT WHEN THAT COMMIT DID NOT DRAW IT. The first frame that shows a chart's new candles shows its new
// header, and no frame shows a header of one symbol over the candles of another. A "frame" here is where the browser would
// paint: after a synchronous commit, its layout phase and every synchronous commit those started (flushSync returns there).
//   H1 (red first) the chart draws the new symbol in the commit that hands it over: ONE commit of the pane, header and canvas
//      agree at the frame. With the switch off: more than one, and they agree too (the control: the rail sees both)
//   H2 the chart does NOT draw it in that commit: at the frame the header still names the candles on screen; when the chart
//      draws it, the header follows in that very task
//   H3 a chart that never draws it: the header shows it after SHOWN_FALLBACK_MS
//   H4 a host whose symbol may move before its chart can draw it (no PaintMemberContext): never ahead of the candles, even in a
//      render that is taken back
//   H5 there and back before anything is drawn, then drawn: the header is not left behind
//   H6 after a series that never paints through a pass (an economic id), a plain ticker's header is not put back to a symbol
//      long gone
//   H7 a hidden layer's re-target renders its pane once, drawn or not; its header is checked in the show's own task
//   H8 (red first) a new bar count does not render the pane (nothing attached names it); with the switch off it does
import { render, cleanup, act } from '@testing-library/react'
import { Profiler } from 'react'
import { flushSync } from 'react-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const H = vi.hoisted(() => ({ search: [], canvas: null, draws: () => true, props: null, bars: null }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); if (typeof p.onTypedIntent === 'function') H.search.push(p.sym); return <b data-testid={typeof p.onTypedIntent === 'function' ? 'head' : 'other'}>{p.sym}</b> }) }
})
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
// The chart: like StockChart, its switch applier is a LAYOUT effect; what it draws is `H.canvas`, and it reports it. The drawn
// count goes out from a passive effect, as StockChart's does.
vi.mock('../../StockChart', async () => {
  const { useEffect, useLayoutEffect } = await import('react')
  return { default: (p) => {
    H.props = p
    useLayoutEffect(() => { if (H.draws(p.sym)) { H.canvas = p.sym; p.onSymbolPainted?.(p.sym) } }, [p.sym])   // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (H.bars) p.onDrawnBarCount?.(H.bars(p.sym)) })
    return <div data-testid="chart" />
  } }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane, { SHOWN_FALLBACK_MS } from './ChartPane'
import { PaintMemberContext } from '../paintLog'
import { BoardVisibilityContext, createBoardVisibility } from '../boardVisibility'
import { __setPressSwitchForTests } from '../pressSwitches'

const MEMBER = {}
const noop = () => {}
let commits = 0
const pane = (sym, { member = MEMBER, vis = null } = {}) => (
  <BoardVisibilityContext.Provider value={vis}>
    <PaintMemberContext.Provider value={member}>
      <Profiler id="pane" onRender={() => { commits += 1 }}>
        <ChartPane sym={sym} tf="D" onTfChange={noop} onSymbolChange={noop} onTypedIntent={noop} />
      </Profiler>
    </PaintMemberContext.Provider>
  </BoardVisibilityContext.Provider>
)
const head = () => document.querySelector('[data-testid="head"]')?.textContent
/** One press: the synchronous update, and what the frame after it would show. */
const press = (view, sym, o) => {
  commits = 0
  H.search.length = 0
  let atFrame = null
  act(() => { flushSync(() => { view.rerender(pane(sym, o)) }); atFrame = { head: head(), canvas: H.canvas, commits } })
  return atFrame
}

beforeEach(() => { H.search.length = 0; H.canvas = null; H.draws = () => true; H.bars = null; commits = 0; __setPressSwitchForTests('headerInRender', true) })
afterEach(() => { cleanup(); vi.useRealTimers(); __setPressSwitchForTests('headerInRender', null) })

test('H1 (red first) the chart draws the new symbol in its commit: one commit of the pane, header and candles together', () => {
  const view = render(pane('REZI'))
  expect(press(view, 'BL')).toEqual({ head: 'BL', canvas: 'BL', commits: 1 })
  cleanup()
  __setPressSwitchForTests('headerInRender', false)
  const old = render(pane('REZI'))
  const p = press(old, 'BL')
  expect([p.head, p.canvas]).toEqual(['BL', 'BL'])
  expect(p.commits, 'CONTROL: the switch off no longer costs its second commit').toBeGreaterThan(1)
})

test('H2 the chart does not draw it in that commit: the header names the candles on screen, and follows when they come', () => {
  const view = render(pane('REZI'))
  H.draws = () => false
  const p = press(view, 'BL')
  expect([p.head, p.canvas], 'the first frame: a new header over the old candles').toEqual(['REZI', 'REZI'])
  expect(H.props.sym, 'NON-VACUITY: the chart was asked for BL').toBe('BL')
  let atDraw = null
  act(() => { flushSync(() => { H.canvas = 'BL'; H.props.onSymbolPainted('BL') }); atDraw = head() })
  expect(atDraw, 'the header did not follow in the task that drew').toBe('BL')
})

test('H3 a chart that never draws the new symbol: the header shows it after SHOWN_FALLBACK_MS', () => {
  vi.useFakeTimers()
  const view = render(pane('REZI'))
  H.draws = () => false
  press(view, 'ZZZQ')
  act(() => { vi.advanceTimersByTime(SHOWN_FALLBACK_MS - 10) })
  expect(head()).toBe('REZI')
  act(() => { vi.advanceTimersByTime(20) })
  expect(head()).toBe('ZZZQ')
  // ...and the next symbol is judged against the one shown, not the one drawn before it
  const p = press(view, 'BL')
  expect(p.head).toBe('ZZZQ')
})

test('H4 a host with no handoff: the header is never ahead of the candles, not even in a render that is taken back', () => {
  const view = render(pane('REZI', { member: null }))
  H.draws = () => false
  const p = press(view, 'BL', { member: null })
  expect(p.head).toBe('REZI')
  expect(H.search.includes('BL'), 'the header was rendered with BL before its candles').toBe(false)
})

test('H5 there and back before anything is drawn, then drawn: the header is not left behind', () => {
  const view = render(pane('REZI'))
  H.draws = () => false
  expect(press(view, 'BL').head).toBe('REZI')
  expect(press(view, 'REZI').head).toBe('REZI')
  H.draws = () => true
  const p = press(view, 'BL')
  expect([p.head, p.canvas]).toEqual(['BL', 'BL'])
})

test('H6 after an economic series, a plain ticker is not put back to the symbol before it', () => {
  const view = render(pane('REZI'))
  H.draws = (s) => !s.startsWith('ECON:') && s !== 'BL'
  expect(press(view, 'ECON:USCPI').head).toBe('ECON:USCPI')
  expect(press(view, 'BL').head).not.toBe('REZI')
})

test('H7 a hidden layer: one render of its pane per re-target, drawn or not; checked in the task that shows it', () => {
  const vis = createBoardVisibility({ layer: true, current: true })
  const view = render(pane('REZI', { vis }))
  act(() => { vis.set('hidden') })
  H.draws = () => false
  expect(press(view, 'BL', { vis }).commits, 'the hidden pane rendered twice before its chart could report').toBe(1)
  let atShow = null
  act(() => { flushSync(() => { vis.set('visible') }); atShow = [head(), H.canvas] })
  expect(atShow, 'the show put a header over the candles of another symbol').toEqual(['REZI', 'REZI'])
})

test('H8 (red first) the chart reports another bar count: the pane does not render for it', () => {
  const rendersFor = (n) => {
    render(pane('REZI'))
    act(() => { H.props.onDrawnBarCount(3490) })
    H.search.length = 0; commits = 0
    act(() => { H.props.onDrawnBarCount(n) })
    const out = { pane: H.search.length, commits }
    cleanup()
    return out
  }
  expect(rendersFor(276)).toEqual({ pane: 0, commits: 0 })
  __setPressSwitchForTests('headerInRender', false)
  expect(rendersFor(276).pane, 'CONTROL: with the switch off the count renders the whole pane').toBe(1)
})
