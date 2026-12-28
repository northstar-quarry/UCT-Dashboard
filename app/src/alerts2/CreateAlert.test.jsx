// app/src/alerts2/CreateAlert.test.jsx — the Create alert window: opens on the event, sends the body the server takes,
// and offers every kind (indicator through the chart's own form, trendline as steps).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn() }) }))
vi.mock('./alertSounds', () => ({ playSound: vi.fn(), soundName: () => 'Chime', NO_SOUND: 'none' }))
const createPriceAlert = vi.fn(async () => ({ ok: true, alert: { id: 'a1' } }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ createPriceAlert: (...a) => createPriceAlert(...a) }))
vi.mock('../components/chart/IndicatorAlertPopover', () => ({ default: ({ sym }) => <div data-testid="indicator-form">indicator form {sym}</div> }))
import CreateAlertHost from './CreateAlertHost'
import { openCreateAlert } from './popBus'

describe('Create alert', () => {
  it('opens on the event and creates a price alert with the template options', async () => {
    render(<CreateAlertHost />)
    expect(screen.queryByTestId('create-alert')).toBeNull()
    act(() => openCreateAlert({ sym: 'nvda' }))
    expect(screen.getByTestId('create-alert')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('e.g. 150.00'), { target: { value: '140' } })
    expect(screen.getByText('NVDA crosses above 140')).toBeTruthy()
    fireEvent.click(screen.getByTestId('create-alert-submit'))
    await waitFor(() => expect(createPriceAlert).toHaveBeenCalledWith({ sym: 'NVDA', target_price: 140, direction: 'above' }))
    expect(await screen.findByText('Alert set: NVDA crosses above 140.')).toBeTruthy()
  })
  it('offers % move, indicator and trendline', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ sym: 'AAPL' }))
    fireEvent.click(screen.getByRole('button', { name: '% move today' }))
    expect(screen.getByText('Moves up')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Indicator' }))
    expect(screen.getByTestId('indicator-form').textContent).toBe('indicator form AAPL')
    fireEvent.click(screen.getByRole('button', { name: 'Trendline' }))
    expect(screen.getByText(/Right-click the line/)).toBeTruthy()
  })
  it('Escape closes it', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert())
    fireEvent.keyDown(screen.getByTestId('create-alert'), { key: 'Escape' })
    expect(screen.queryByTestId('create-alert')).toBeNull()
  })
})
