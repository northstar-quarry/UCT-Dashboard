// The two echarts widget types (NH/NL pulse, scatter) load as their own chunks (WidgetHost lazyDoor, 2026-11-29).
// INVARIANTS: the neutral "Loading…" until the chunk is in, then the widget (never another's content); a failed load is a
// retry and never reloads the page; once loaded, the widget's own error reaches the widget ErrorBoundary as before.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { WorkspaceContext } from './WorkspaceContext'

const gate = vi.hoisted(() => ({ hold: null, scatterFails: true, pulseThrows: false }))
vi.mock('./widgets/ChartWidget', () => ({ default: () => <div data-testid="body-chart">CHART</div> }))
vi.mock('./widgets/NhnlPulseWidget', async () => {
  if (gate.hold) await gate.hold
  return { default: () => { if (gate.pulseThrows) throw new Error('boom: a widget bug'); return <div data-testid="body-pulse">PULSE</div> } }
})
vi.mock('./widgets/ScatterWidget', () => {
  if (gate.scatterFails) throw new Error('Failed to fetch dynamically imported module')
  return { default: () => <div data-testid="body-scatter">SCATTER</div> }
})
const { default: WidgetHost } = await import('./WidgetHost')
const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (type) => render(<WorkspaceContext.Provider value={ws}><WidgetHost widget={{ id: `w-${type}`, type, color: 'A', opts: {} }} onRemove={() => {}} onColorChange={() => {}} /></WorkspaceContext.Provider>)

describe('the echarts widget types are lazy doors', () => {
  it('Loading… until the chunk is in, then the widget', async () => {
    let open
    gate.hold = new Promise((r) => { open = r })
    host('nhnlPulse')
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByTestId('body-pulse')).toBe(null)
    open()
    expect(await screen.findByTestId('body-pulse')).toBeTruthy()
  })
  it('a failed load is a retry, not a widget error, never a reload; the retry RENDERS THE WIDGET', async () => {
    const reload = vi.fn()
    const loc = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...loc, reload } })
    try {
      gate.scatterFails = true
      host('scatter')
      const btn = await screen.findByRole('button', { name: 'Try again' })
      expect(document.querySelector('[data-widget-load-failed="scatter"]')).toBeTruthy()
      expect(document.querySelector('[data-widget-error-type]')).toBe(null)
      gate.scatterFails = false
      fireEvent.click(btn)
      expect(await screen.findByTestId('body-scatter')).toBeTruthy()
      expect(screen.queryByText(/could not load/)).toBe(null)
      expect(reload).not.toHaveBeenCalled()
    } finally { Object.defineProperty(window, 'location', { configurable: true, value: loc }) }
  })
  it('once loaded, a widget error reaches the widget ErrorBoundary', async () => {
    gate.hold = null
    gate.pulseThrows = true
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      host('nhnlPulse')
      await vi.waitFor(() => expect(document.querySelector('[data-widget-error-type="nhnlPulse"]')).toBeTruthy())
      expect(document.querySelector('[data-widget-load-failed]')).toBe(null)
    } finally { spy.mockRestore() }
  })
})
