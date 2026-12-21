// @vitest-environment jsdom
// The margin arrows as StockChart mounts them: the arrows plus their right-click color picker, writing the chart's
// settings through the host's one `onCommit(field, value)` door (owner 12-02).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import { useRef } from 'react'
import ChartMarginArrows from './ChartMarginArrows'

const styles = new Proxy({}, { get: (_, k) => String(k) })

function fakeChart() {
  const ts = {
    width: () => 800, height: () => 26, options: () => ({ barSpacing: 10 }), scrollPosition: () => 5,
    scrollToPosition() {}, subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {},
    subscribeSizeChange() {}, unsubscribeSizeChange() {},
  }
  return { timeScale: () => ts, priceScale: () => ({ width: () => 60 }), panes: () => [] }
}

function Host({ onCommit, onVerticalStart, handleColor = null, registerDoor = null }) {
  const chartRef = useRef(fakeChart())
  const containerRef = useRef(null)
  const seriesRef = useRef({ getPane: () => ({ getHeight: () => 400, paneIndex: () => 0 }) })
  const mainPriceScale = () => ({ options: () => ({ scaleMargins: { top: 0.1, bottom: 0.1 } }), applyOptions() {} })
  return (
    <div data-testid="chart-el" onContextMenu={() => { window.__chartMenu = (window.__chartMenu || 0) + 1 }}>
      <div ref={containerRef} />
      <ChartMarginArrows styles={styles} chartRef={chartRef} containerRef={containerRef} candleSeriesRef={seriesRef}
        mainPriceScale={mainPriceScale} ready topPct={20} bottomPct={null} gapBars={null}
        canvasTop="#bfe9e6" canvasBottom="#fdf6e3" handleColor={handleColor}
        onVerticalStart={onVerticalStart} onCommit={onCommit} registerDoor={registerDoor} />
    </div>
  )
}

const rightClick = (el) => act(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })) })
const handle = (which) => document.querySelector(`[data-which="${which}"]`)

beforeEach(() => {
  window.__chartMenu = 0
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('ChartMarginArrows', () => {
  it('right-clicking an arrow opens the color picker, and not the chart\'s own menu', async () => {
    render(<Host onCommit={vi.fn()} onVerticalStart={vi.fn()} />)
    expect(screen.queryByRole('menu')).toBeNull()
    await rightClick(handle('bottom'))
    expect(screen.getByRole('menu', { name: 'Margin arrow color' })).toBeTruthy()
    expect(window.__chartMenu).toBe(0)
  })

  it('a swatch saves scaleTime.handleColor through onCommit and closes', async () => {
    const onCommit = vi.fn()
    render(<Host onCommit={onCommit} onVerticalStart={vi.fn()} />)
    await rightClick(handle('top'))
    fireEvent.click(screen.getByLabelText('Arrow color #2f6bff'))
    expect(onCommit).toHaveBeenCalledWith('handleColor', '#2f6bff')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Auto color clears it; the saved color is marked as current', async () => {
    const onCommit = vi.fn()
    render(<Host onCommit={onCommit} onVerticalStart={vi.fn()} handleColor="#e3008c" />)
    await rightClick(handle('gap'))
    expect(screen.getByLabelText('Arrow color #e3008c').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Auto color' }))
    expect(onCommit).toHaveBeenCalledWith('handleColor', null)
  })

  it('Reset this margin resets the margin of the arrow that was clicked (a vertical one releases the axis first)', async () => {
    const onCommit = vi.fn(), onVerticalStart = vi.fn()
    render(<Host onCommit={onCommit} onVerticalStart={onVerticalStart} />)
    await rightClick(handle('bottom'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset this margin' }))
    expect(onVerticalStart).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith('bottomMargin', null)
    await rightClick(handle('gap'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset this margin' }))
    expect(onVerticalStart).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith('rightMargin', null)
  })

  // Lane Y7: the picker's visible touch door. StockChart's chart menu item "Margin arrow color…" calls the door the
  // arrows register; it opens the SAME picker the hold opens, for that arrow, so its reset is that arrow's margin.
  it('the registered door opens the same picker as the hold, anchored under the arrow, and is withdrawn on unmount', async () => {
    let door = null
    const registerDoor = vi.fn((fn) => { door = fn })
    const onCommit = vi.fn()
    const { unmount } = render(<Host onCommit={onCommit} onVerticalStart={vi.fn()} registerDoor={registerDoor} />)
    expect(typeof door).toBe('function')
    expect(screen.queryByRole('menu')).toBeNull()
    await act(async () => { expect(door('top')).toBe(true) })
    expect(screen.getByRole('menu', { name: 'Margin arrow color' })).toBeTruthy()
    expect(window.__chartMenu).toBe(0)
    fireEvent.click(screen.getByText('Reset this margin'))
    expect(onCommit).toHaveBeenCalledWith('topMargin', null)
    unmount()
    expect(door).toBeNull()
  })
})

