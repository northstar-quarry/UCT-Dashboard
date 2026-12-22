// Watchlist Edit order mode (top-tier audit #2): a finger or a mouse drags a row by its handle, the arrow keys move a
// focused handle's row, the order on screen changes at once, the write goes to the server, a refused write puts the
// rows back and says so, and the app's haptic engine ticks on pick-up, on each slot crossed and on drop.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'

const hapticCalls = []
vi.mock('../../lib/nativeBridge', () => ({ haptic: (k) => { hapticCalls.push(k) } }))

import ReorderList from './ReorderList'

const ITEMS = [
  { id: 'i1', sym: 'AAPL', name: 'Apple' },
  { id: 'i2', sym: 'MSFT', name: 'Microsoft' },
  { id: 'i3', sym: 'NVDA', name: 'NVIDIA' },
  { id: 'i4', sym: 'TSLA', name: 'Tesla' },
]
const ROW_H = 44

// jsdom lays nothing out: each row reports a 44px box at its index (the list's top at 0), so the drag's geometry is
// the one a phone would measure.
let rectSpy
beforeEach(() => {
  hapticCalls.length = 0
  rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    const sym = this.getAttribute?.('data-reorder-row')
    if (sym) {
      const i = [...this.parentElement.children].indexOf(this)
      return { top: i * ROW_H, bottom: (i + 1) * ROW_H, height: ROW_H, left: 0, right: 300, width: 300, x: 0, y: i * ROW_H }
    }
    return { top: 0, bottom: 1000, height: 1000, left: 0, right: 300, width: 300, x: 0, y: 0 }
  })
})
afterEach(() => { rectSpy.mockRestore(); cleanup() })

const rowsOnScreen = () => [...document.querySelectorAll('[data-reorder-row]')].map((el) => el.getAttribute('data-reorder-row'))
const handleOf = (sym) => document.querySelector(`[data-reorder-row="${sym}"] [data-reorder-handle]`)
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

function drag(sym, fromY, toY, { cancel = false } = {}) {
  const h = handleOf(sym)
  fireEvent.pointerDown(h, { pointerId: 1, button: 0, clientY: fromY, pointerType: 'touch' })
  const steps = 6
  for (let s = 1; s <= steps; s++) fireEvent.pointerMove(h, { pointerId: 1, clientY: fromY + ((toY - fromY) * s) / steps, pointerType: 'touch' })
  if (cancel) fireEvent.pointerCancel(h, { pointerId: 1 })
  else fireEvent.pointerUp(h, { pointerId: 1, clientY: toY })
}

describe('ReorderList', () => {
  it('shows the rows in the list order with a handle each, and a Done button that closes the mode', () => {
    const onDone = vi.fn()
    render(<ReorderList items={ITEMS} onCommit={vi.fn(() => true)} onDone={onDone} listName="Core" />)
    expect(rowsOnScreen()).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
    expect(handleOf('NVDA').getAttribute('aria-label')).toMatch(/Move NVDA, position 3 of 4/)
    fireEvent.click(screen.getByTestId('watchlist-reorder-done'))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('a finger drag moves the row, writes the whole new order once, and ticks the haptics', async () => {
    const onCommit = vi.fn(() => Promise.resolve(true))
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    // AAPL (centre 22) dragged down past MSFT (66) and NVDA (110) but not TSLA (154)
    drag('AAPL', 22, 22 + 100)
    await flush()
    expect(rowsOnScreen()).toEqual(['MSFT', 'NVDA', 'AAPL', 'TSLA'])
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(['i2', 'i3', 'i1', 'i4'])
    expect(hapticCalls[0]).toBe('medium')                                 // pick-up
    expect(hapticCalls.filter((k) => k === 'selection').length).toBe(2)   // two slots crossed
    expect(hapticCalls[hapticCalls.length - 1]).toBe('light')             // drop
    expect(screen.getByRole('status').textContent).toMatch(/AAPL moved to position 3 of 4/)
  })

  it('a drag up works the same way (a mouse uses the same pointer events)', async () => {
    const onCommit = vi.fn(() => true)
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    const h = handleOf('TSLA')
    fireEvent.pointerDown(h, { pointerId: 2, button: 0, clientY: 154, pointerType: 'mouse' })
    fireEvent.pointerMove(h, { pointerId: 2, clientY: 10, pointerType: 'mouse' })
    fireEvent.pointerUp(h, { pointerId: 2, clientY: 10 })
    await flush()
    expect(rowsOnScreen()).toEqual(['TSLA', 'AAPL', 'MSFT', 'NVDA'])
    expect(onCommit).toHaveBeenCalledWith(['i4', 'i1', 'i2', 'i3'])
  })

  it('a drag that ends where it began, or is cancelled by the system, writes nothing', async () => {
    const onCommit = vi.fn(() => true)
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    drag('MSFT', 66, 70)
    drag('MSFT', 66, 200, { cancel: true })
    await flush()
    expect(onCommit).not.toHaveBeenCalled()
    expect(rowsOnScreen()).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
  })

  it('a refused write puts the rows back where the server has them and says so', async () => {
    const onCommit = vi.fn(() => Promise.resolve(false))
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    drag('AAPL', 22, 22 + 140)
    // shown at once (optimistic) ...
    expect(rowsOnScreen()).toEqual(['MSFT', 'NVDA', 'TSLA', 'AAPL'])
    await flush()
    // ... and rolled back when the server refuses
    expect(rowsOnScreen()).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
    expect(screen.getByRole('status').textContent).toMatch(/Could not save the new order/)
    expect(hapticCalls).toContain('error')
  })

  it('a network error rolls back too', async () => {
    const onCommit = vi.fn(() => Promise.reject(new Error('offline')))
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    drag('NVDA', 110, 10)
    await flush()
    expect(rowsOnScreen()).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
  })

  it('the arrow keys on a focused handle move its row one place (and Home / End to the ends)', async () => {
    const onCommit = vi.fn(() => true)
    render(<ReorderList items={ITEMS} onCommit={onCommit} onDone={() => {}} />)
    fireEvent.keyDown(handleOf('NVDA'), { key: 'ArrowUp' })
    await flush()
    expect(rowsOnScreen()).toEqual(['AAPL', 'NVDA', 'MSFT', 'TSLA'])
    fireEvent.keyDown(handleOf('AAPL'), { key: 'End' })
    await flush()
    expect(rowsOnScreen()).toEqual(['NVDA', 'MSFT', 'TSLA', 'AAPL'])
    // already at the top: nothing to write
    fireEvent.keyDown(handleOf('NVDA'), { key: 'ArrowUp' })
    await flush()
    expect(onCommit).toHaveBeenCalledTimes(2)
    expect(onCommit).toHaveBeenLastCalledWith(['i3', 'i2', 'i4', 'i1'])
  })

  it('the arrow key does not reach the list behind it (its own arrow-key walk)', () => {
    const outer = vi.fn()
    render(<div onKeyDown={outer}><ReorderList items={ITEMS} onCommit={() => true} onDone={() => {}} /></div>)
    fireEvent.keyDown(handleOf('MSFT'), { key: 'ArrowDown' })
    expect(outer).not.toHaveBeenCalled()
  })

  it('the remove control calls onRemove with the symbol, and a row removed upstream leaves the list', () => {
    const onRemove = vi.fn()
    const { rerender } = render(<ReorderList items={ITEMS} onCommit={() => true} onRemove={onRemove} onDone={() => {}} />)
    fireEvent.click(screen.getByLabelText('Remove MSFT'))
    expect(onRemove).toHaveBeenCalledWith('MSFT')
    rerender(<ReorderList items={ITEMS.filter((i) => i.sym !== 'MSFT')} onCommit={() => true} onRemove={onRemove} onDone={() => {}} />)
    expect(rowsOnScreen()).toEqual(['AAPL', 'NVDA', 'TSLA'])
  })

  it('shows each row\'s live price and day change when a quote is known', () => {
    const quoteFor = (s) => (s === 'NVDA' ? { price: 181.2, change_pct: 2.345 } : null)
    render(<ReorderList items={ITEMS} quoteFor={quoteFor} onCommit={() => true} onDone={() => {}} />)
    const row = document.querySelector('[data-reorder-row="NVDA"]')
    expect(row.textContent).toContain('181.20')
    expect(row.textContent).toContain('+2.35%')
  })
})
