// app/src/alerts2/EditAlert.test.jsx — the centered edit window: opens from openCreateAlert({ edit }), saves only what
// changed, deletes, and closes on Escape.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn() }) }))
vi.mock('./alertSounds', () => ({ playSound: vi.fn(), soundName: () => 'Chime', NO_SOUND: 'none' }))
const editPriceAlert = vi.fn(async () => ({ ok: true, alert: null }))
const deletePriceAlert = vi.fn(async () => true)
vi.mock('../hooks/priceAlertEdits', () => ({ editPriceAlert: (...a) => editPriceAlert(...a), deletePriceAlert: (...a) => deletePriceAlert(...a) }))
const createPriceAlert = vi.fn(async () => ({ ok: true, alert: { id: 'new1' } }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ createPriceAlert: (...a) => createPriceAlert(...a) }))
vi.mock('../components/chart/IndicatorAlertPopover', () => ({ default: () => null }))
import CreateAlertHost from './CreateAlertHost'
import { openCreateAlert } from './popBus'

const row = { id: 'a9', sym: 'nvda', target_price: 140, direction: 'above', alert_type: 'price', repeat: false, expires_at: null, is_active: true }

describe('Edit alert window', () => {
  beforeEach(() => { editPriceAlert.mockClear(); deletePriceAlert.mockClear() })
  it('opens centered with the alert filled in; Save is off until something changes', async () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ edit: row }))
    expect(screen.getByTestId('edit-alert')).toBeTruthy()
    expect(screen.getByTestId('edit-alert-level').value).toBe('140')
    expect(screen.getByTestId('edit-alert-save').disabled).toBe(true)
    fireEvent.change(screen.getByTestId('edit-alert-level'), { target: { value: '145' } })
    fireEvent.click(screen.getByTestId('edit-alert-save'))
    await waitFor(() => expect(editPriceAlert).toHaveBeenCalledWith('a9', { target_price: 145, direction: 'above', repeat: undefined, expires_at: undefined }))
    await waitFor(() => expect(screen.queryByTestId('edit-alert')).toBeNull())
  })
  it('Delete asks first, then removes it; Escape closes', async () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ edit: row }))
    fireEvent.click(screen.getByTestId('edit-alert-delete'))
    expect(deletePriceAlert).not.toHaveBeenCalled()
    expect(screen.getByTestId('edit-alert-delete').textContent).toBe('Delete?')
    fireEvent.click(screen.getByTestId('edit-alert-delete'))
    await waitFor(() => expect(deletePriceAlert).toHaveBeenCalledWith('a9'))
    act(() => openCreateAlert({ edit: row }))
    fireEvent.keyDown(screen.getByTestId('edit-alert'), { key: 'Escape' })
    expect(screen.queryByTestId('edit-alert')).toBeNull()
  })
})

describe('Edit alert window, other states', () => {
  it('a triggered alert sets a new one again; an expired one renews and clears the old row', async () => {
    deletePriceAlert.mockClear(); createPriceAlert.mockClear()
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ edit: { ...row, is_active: false, triggered_at: '2026-12-28T15:00:00Z' } }))
    expect(screen.getByTestId('edit-alert').textContent).toMatch(/Triggered/)
    fireEvent.click(screen.getByTestId('edit-alert-save'))
    await waitFor(() => expect(createPriceAlert).toHaveBeenCalledWith({ sym: 'NVDA', target_price: 140, direction: 'above' }))
    expect(deletePriceAlert).not.toHaveBeenCalled()
    deletePriceAlert.mockClear()
    act(() => openCreateAlert({ edit: { ...row, is_active: true, expires_at: '2026-01-01T00:00:00Z', created_at: '2025-12-31T00:00:00Z' } }))
    expect(screen.getByTestId('edit-alert-save').textContent).toBe('Renew')
    fireEvent.click(screen.getByTestId('edit-alert-save'))
    await waitFor(() => expect(deletePriceAlert).toHaveBeenCalledWith('a9'))
  })
  it('a line alert shows a note, no level and no Save', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ edit: { ...row, alert_type: 'trendline', drawing_id: 'd1' } }))
    expect(screen.getByTestId('edit-alert').textContent).toMatch(/follows a line/)
    expect(screen.queryByTestId('edit-alert-save')).toBeNull()
    expect(screen.queryByTestId('edit-alert-level')).toBeNull()
  })
})
