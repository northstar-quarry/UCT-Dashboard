// ⭐ (2026-12-09, the 250-switch sweep: VIV and HD, typed, loaded nothing) A TICKER TYPED WITH THE EARNINGS CARD UP IS
// NEVER LOST. A click on a monthly or weekly chart opens the earnings card of the bar under it; the card is a
// role="dialog", so the pane read "a modal is open" and dropped every key typed next, Enter included.
//   ET1 (red first) the first character opens the search with it, and the card gets out of the search's way
//   ET2 CONTROL: a real dialog over the chart still keeps its keys (nothing opens)
//   ET3 Escape is the card's own (the chart under it never sees the press), unless a real dialog is over the card
import { render, screen, fireEvent, act } from '@testing-library/react'
import { useState } from 'react'
import { vi, test, expect, beforeEach } from 'vitest'

const { openWith } = vi.hoisted(() => ({ openWith: vi.fn() }))
vi.mock('../../StockChart', async () => {
  const { default: Card } = await import('../EarningsMarkerPopover')
  return {
    default: function Chart() {
      const [up, setUp] = useState(false)
      return (
        <div>
          <canvas data-testid="canvas" onClick={() => setUp(true)} />
          {up && <Card data={{ date: '2024-08-07', eps_actual: -0.07, eps_estimate: 0.08 }} x={10} y={10} sym="BGSF" onClose={() => setUp(false)} />}
        </div>
      )
    },
  }
})
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith })); return <span /> }) }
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

import ChartPane from './ChartPane'

const card = () => screen.queryByRole('dialog', { name: 'BGSF earnings' })
const pane = () => screen.getByRole('region', { name: /BGSF/ })
beforeEach(() => { openWith.mockClear() })
function clickTheChart() {
  render(<ChartPane sym="BGSF" tf="M" onTfChange={() => {}} onSymbolChange={() => {}} />)
  fireEvent.click(screen.getByTestId('canvas'))
  expect(card(), 'the click opened the card').toBeTruthy()
  expect(document.activeElement, 'and focused the chart').toBe(pane())
}

test('ET1 a ticker typed with the earnings card up opens the search, and the card closes', () => {
  clickTheChart()
  fireEvent.keyDown(document.activeElement, { key: 'V' })
  expect(openWith.mock.calls).toEqual([['V']])
  expect(card(), 'the card is out of the way of the search').toBeNull()
})

test('ET2 CONTROL: a real dialog over the chart keeps its keys', () => {
  clickTheChart()
  const d = document.createElement('div')
  d.setAttribute('role', 'dialog')
  document.body.appendChild(d)
  try {
    fireEvent.keyDown(document.activeElement, { key: 'V' })
    expect(openWith).not.toHaveBeenCalled()
  } finally { d.remove() }
})

test('ET3 Escape closes the card and goes no further; under a real dialog it goes on to it', () => {
  const seen = vi.fn()
  document.addEventListener('keydown', seen)
  const d = document.createElement('div')
  d.setAttribute('role', 'dialog')
  try {
    clickTheChart()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(card()).toBeNull()
    expect(seen, 'the chart under the card never saw it').not.toHaveBeenCalled()
    act(() => { fireEvent.click(screen.getByTestId('canvas')) })
    document.body.appendChild(d)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(seen).toHaveBeenCalledTimes(1)
  } finally { document.removeEventListener('keydown', seen); d.remove() }
})
