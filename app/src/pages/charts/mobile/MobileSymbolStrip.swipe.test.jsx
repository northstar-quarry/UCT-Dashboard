/* Lane Y5 (X9): a flick across the phone chart's symbol strip steps through the active watchlist. Left = next,
 * right = previous; a tap still opens the search; a swipe never ALSO opens it; a press from the screen's
 * left-edge strip (the iOS back-swipe) and a mostly-vertical drag are never a swipe. */
import { render, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'
import MobileSymbolStrip from './MobileSymbolStrip'
import { stepThrough, publishWatchlistOrder, watchlistOrder, __resetWatchlistOrderForTest } from '../../../lib/watchlistOrder'

vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))

function rig() {
  const onSwipe = vi.fn()
  const onOpenSearch = vi.fn()
  const r = render(<MobileSymbolStrip sym="NVDA" onOpenSearch={onOpenSearch} onSwipe={onSwipe} />)
  const strip = r.container.querySelector('[data-swipe-strip]')
  const btn = r.getByLabelText(/Change symbol/)
  const drag = (x0, y0, x1, y1) => {
    fireEvent.pointerDown(btn, { pointerType: 'touch', clientX: x0, clientY: y0 })
    fireEvent.pointerUp(btn, { pointerType: 'touch', clientX: x1, clientY: y1 })
    fireEvent.click(btn)
  }
  return { onSwipe, onOpenSearch, strip, drag }
}

test('a flick LEFT is the next symbol and does not open the search', () => {
  const r = rig()
  r.drag(250, 30, 150, 34)
  expect(r.onSwipe).toHaveBeenCalledWith(1)
  expect(r.onOpenSearch).not.toHaveBeenCalled()
})

test('a flick RIGHT is the previous symbol', () => {
  const r = rig()
  r.drag(120, 30, 240, 30)
  expect(r.onSwipe).toHaveBeenCalledWith(-1)
})

test('a tap still opens the search', () => {
  const r = rig()
  r.drag(200, 30, 202, 31)
  expect(r.onSwipe).not.toHaveBeenCalled()
  expect(r.onOpenSearch).toHaveBeenCalledTimes(1)
})

test('a press from the left-edge strip (the iOS back-swipe) is never a swipe', () => {
  const r = rig()
  r.drag(8, 30, 200, 30)
  expect(r.onSwipe).not.toHaveBeenCalled()
})

test('a mostly vertical drag is never a swipe', () => {
  const r = rig()
  r.drag(200, 10, 150, 120)
  expect(r.onSwipe).not.toHaveBeenCalled()
})

test('stepThrough walks the order and wraps; an unknown symbol starts the list', () => {
  const order = ['AAPL', 'NVDA', 'MSFT']
  expect(stepThrough(order, 'NVDA', 1)).toBe('MSFT')
  expect(stepThrough(order, 'MSFT', 1)).toBe('AAPL')
  expect(stepThrough(order, 'AAPL', -1)).toBe('MSFT')
  expect(stepThrough(order, 'TSLA', 1)).toBe('AAPL')
  expect(stepThrough(order, 'TSLA', -1)).toBe('MSFT')
  expect(stepThrough([], 'NVDA', 1)).toBeNull()
  expect(stepThrough(['NVDA'], 'NVDA', 1)).toBeNull()
})

test('a published order is what the strip reads; an empty one never replaces it', () => {
  __resetWatchlistOrderForTest()
  publishWatchlistOrder(['A', 'B'])
  publishWatchlistOrder([])
  expect(watchlistOrder()).toEqual(['A', 'B'])
})
