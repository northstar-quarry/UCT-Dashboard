// app/src/components/chart/pane/SymbolActionsMenu.slot.test.jsx
//
// (2026-11-30, zero shifts: the cold tfBar +26 px, diag 46357584759) THE ▾ SLOT IS ALWAYS THERE. The symbol menu's caret
// mounted only once the symbol was known to have actions (fetched), after the paint, and pushed the timeframe strip.
//   C1 a chart widget pane whose symbol has no known actions holds the caret's box: the same button (same element, same
//      class) that shows once actions arrive; only its visibility changes, so nothing after it moves
//   C2 the reserved caret is invisible and inert: disabled, out of the tab order, hidden from assistive tech, no menu,
//      and a click opens nothing
//   C3 a pane that is not a chart widget's (no slot asked for) and has no actions renders no caret, as before
//   C4 (review of #3413, N1) open, then inert, then active again: closed
import { render, cleanup, fireEvent } from '@testing-library/react'
import { vi, test, expect, afterEach } from 'vitest'

vi.mock('../../StockChart', () => ({ default: () => <div /> }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef(({ displayLabel }, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <span data-testid="sym-label">{displayLabel}</span>
    }),
  }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span>10:00:05</span> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span>+1.23</span> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => ({ name: 'SPDR S&P 500' }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'

afterEach(() => cleanup())
const noop = () => {}
const pane = (slots) => <ChartPane chartId="sa" tf="D" sym="SPY" onSymbolChange={noop} onTfChange={noop} slots={{ identityDragClass: 'drag', ...slots }} />
const caret = (c) => c.querySelector('[data-guide="chart.symbolActions"], button[data-inert]')
const ACTIONS = <div data-testid="lev-row">Leveraged ETFs</div>

test('C1 the caret\'s box is held before the actions are known: the same element shows once they arrive', () => {
  const view = render(pane({ symbolActionsSlot: true, symbolActions: null }))
  const held = caret(view.container)
  expect(held, 'no caret slot while the actions are unknown').not.toBeNull()
  view.rerender(pane({ symbolActionsSlot: true, symbolActions: ACTIONS }))
  const shown = caret(view.container)
  expect(shown, 'the caret was remounted (a new box)').toBe(held)
  expect(shown.style.visibility).toBe('')
  expect(shown.disabled).toBe(false)
  expect(shown.getAttribute('aria-label')).toBe('More for this symbol')
})

test('C2 the reserved caret is invisible and inert', () => {
  const { container } = render(pane({ symbolActionsSlot: true, symbolActions: null }))
  const c = caret(container)
  expect(c.style.visibility).toBe('hidden')
  expect(c.disabled).toBe(true)
  expect(c.getAttribute('tabindex')).toBe('-1')
  expect(c.getAttribute('aria-hidden')).toBe('true')
  expect(c.getAttribute('aria-label')).toBeNull()
  fireEvent.click(c)
  expect(document.querySelector('[data-symbol-actions-menu]'), 'a menu for an inert slot').toBeNull()
})

test('C3 no slot asked for and no actions: no caret, as before', () => {
  const { container } = render(pane({ symbolActions: null }))
  expect(caret(container)).toBeNull()
})

test('C4 a menu open when the caret goes inert is closed when it comes back', () => {
  const view = render(pane({ symbolActionsSlot: true, symbolActions: ACTIONS }))
  fireEvent.click(caret(view.container))
  expect(caret(view.container).getAttribute('aria-expanded'), 'NON-VACUITY: open').toBe('true')
  view.rerender(pane({ symbolActionsSlot: true, symbolActions: null }))
  view.rerender(pane({ symbolActionsSlot: true, symbolActions: ACTIONS }))
  expect(caret(view.container).getAttribute('aria-expanded')).toBe('false')
})
