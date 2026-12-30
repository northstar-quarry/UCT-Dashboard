// The indicator alert form as a dialog a keyboard can use (member-experience audit 2026-12-21): Tab stays in it,
// Escape closes it, and closing gives focus back. The real form over stood-in hooks (the neighbours' own stand-in),
// opened the way the toolbar opens it: from a button beside it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'

const H = vi.hoisted(() => ({ loading: false }))
vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: [], isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => ({ catalog: H.loading ? [] : [{ indicator: 'rsi', label: 'RSI', conditions: [{ value: 'above', label: 'Above threshold', needs_threshold: true }], default_threshold: 70 }], isLoading: H.loading, error: null }),
  createIndicatorAlert: () => Promise.resolve({ ok: true, id: 1 }),
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: () => Promise.resolve(null),
}))

import IndicatorAlertPopover from './IndicatorAlertPopover'
import { tabStops, tabStays, focusBack } from './dialogKeys'

/** The toolbar's shape: a bell in a container, the form mounted beside it while open. `via` is another control that can
 *  open it and then goes away (a menu row). */
function Host({ onChartKey = () => {} }) {
  const [open, setOpen] = useState(false)
  const [row, setRow] = useState(true)
  return (
    <div onKeyDown={onChartKey}>
      <div>
        <button type="button" aria-label="Indicator alerts" onClick={() => setOpen((o) => !o)}>bell</button>
        {open && <IndicatorAlertPopover sym="nvda" onClose={() => setOpen(false)} chartTf="D" />}
      </div>
      {row && <button type="button" onClick={() => { setOpen(true); setRow(false) }}>Add alert…</button>}
      <button type="button">elsewhere on the page</button>
    </div>
  )
}
const settle = async () => { await act(async () => { vi.runAllTimers() }) }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); H.loading = false })

describe('the alert form is a dialog', () => {
  it('is named for its symbol', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Indicator alerts' }))
    expect(screen.getByRole('dialog', { name: 'Indicator alerts for NVDA' })).toBeTruthy()
  })

  it('Tab from its last control goes to its first, and Shift+Tab from the first to the last: never to the chart behind', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Indicator alerts' }))
    const dialog = screen.getByTestId('indicator-alert-dialog')
    const stops = tabStops(dialog)
    expect(stops.length).toBeGreaterThan(3)
    stops[stops.length - 1].focus()
    fireEvent.keyDown(document.activeElement, { key: 'Tab' })
    expect(document.activeElement).toBe(stops[0])
    fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(stops[stops.length - 1])
  })

  it('opened while its list is still loading: the keys are the form\'s at once, and its first field gets focus when it can', () => {
    H.loading = true
    const onChartKey = vi.fn()
    const { rerender } = render(<Host onChartKey={onChartKey} />)
    const bell = screen.getByRole('button', { name: 'Indicator alerts' })
    bell.focus()
    fireEvent.click(bell)
    const dialog = screen.getByTestId('indicator-alert-dialog')
    expect(document.activeElement).toBe(dialog)
    H.loading = false
    rerender(<Host onChartKey={onChartKey} />)
    expect(document.activeElement).toBe(screen.getByLabelText('Indicator', { selector: 'select' }))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByTestId('indicator-alert-dialog')).toBeNull()
    expect(onChartKey).not.toHaveBeenCalled()
  })

  it('CONTROL: Tab between two controls in the middle is the browser\'s own (nothing is moved for it)', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Indicator alerts' }))
    const dialog = screen.getByTestId('indicator-alert-dialog')
    const stops = tabStops(dialog)
    stops[1].focus()
    const e = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() }
    expect(tabStays(e, dialog)).toBe(false)
    expect(e.preventDefault).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(stops[1])
  })

  it('Escape closes it, the chart behind does not hear the key, and focus is back on the bell', async () => {
    const onChartKey = vi.fn()
    render(<Host onChartKey={onChartKey} />)
    const bell = screen.getByRole('button', { name: 'Indicator alerts' })
    bell.focus()
    fireEvent.click(bell)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByTestId('indicator-alert-dialog')).toBeNull()
    expect(onChartKey).not.toHaveBeenCalled()
    await settle()
    expect(document.activeElement).toBe(bell)
  })

  it('opened from a row that has gone (a menu), closing gives focus to the bell', async () => {
    render(<Host />)
    const row = screen.getByRole('button', { name: 'Add alert…' })
    row.focus()
    fireEvent.click(row)
    expect(screen.queryByRole('button', { name: 'Add alert…' })).toBeNull()
    fireEvent.keyDown(screen.getByTestId('indicator-alert-dialog'), { key: 'Escape' })
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Indicator alerts' }))
  })

  it('CONTROL: a member who closed it by going somewhere else keeps their place', async () => {
    render(<Host />)
    const bell = screen.getByRole('button', { name: 'Indicator alerts' })
    bell.focus()
    fireEvent.click(bell)
    const elsewhere = screen.getByRole('button', { name: 'elsewhere on the page' })
    elsewhere.focus()
    fireEvent.click(bell)                       // the toolbar's outside press closes it
    expect(screen.queryByTestId('indicator-alert-dialog')).toBeNull()
    elsewhere.focus()
    await settle()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('CONTROL: any other key is the form\'s to type with (it stays open)', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Indicator alerts' }))
    for (const key of ['Enter', 'a', 'ArrowDown', ' ']) fireEvent.keyDown(screen.getByLabelText('Timeframe'), { key })
    expect(screen.getByTestId('indicator-alert-dialog')).toBeTruthy()
  })
})

describe('where focus goes back to', () => {
  afterEach(() => { document.body.innerHTML = '' })
  const button = (name, disabled = false) => { const b = document.createElement('button'); b.textContent = name; b.disabled = disabled; document.body.appendChild(b); return b }
  it('the opener; the stand-in when the opener is gone or cannot take it; nowhere when neither can', () => {
    const opener = button('opener')
    const bell = button('bell')
    expect(focusBack(opener, () => bell)).toBe(true)
    expect(document.activeElement).toBe(opener)
    opener.blur(); opener.remove()
    expect(focusBack(opener, () => bell)).toBe(true)
    expect(document.activeElement).toBe(bell)
    bell.blur()
    expect(focusBack(button('off', true), () => null)).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })
})
