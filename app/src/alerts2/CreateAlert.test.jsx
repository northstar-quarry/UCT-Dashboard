// app/src/alerts2/CreateAlert.test.jsx — the Create alert window: opens on the event, sends the body the server takes,
// and offers every kind (indicator through the chart's own form, trendline as steps).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn(), setPrefMerged: vi.fn() }) }))
vi.mock('./alertSounds', () => ({ playSound: vi.fn(), soundName: () => 'Chime', NO_SOUND: 'none' }))
const createPriceAlert = vi.fn(async () => ({ ok: true, alert: { id: 'a1' } }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ createPriceAlert: (...a) => createPriceAlert(...a), ALL_ALERTS_KEY: 'all' }))
vi.mock('../components/chart/IndicatorAlertPopover', () => ({ default: ({ sym }) => <div data-testid="indicator-form">indicator form {sym}</div> }))
// Lines drawn on a symbol (the chart's drawings store): AAPL has a trendline and a horizontal line, MSFT has none.
const DRAWN = { AAPL: [{ id: 'd1', type: 'trendline', points: [{ price: 100 }, { price: 110 }] }, { id: 'd2', type: 'horizontal', points: [{ price: 120 }] }, { id: 'd3', type: 'text', points: [] }] }
vi.mock('../components/chart/useChartDrawings', () => ({ default: (sym) => ({ drawings: DRAWN[sym] || [] }) }))
vi.mock('swr', () => ({ default: () => ({ data: [] }) }))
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
    await waitFor(() => expect(createPriceAlert).toHaveBeenCalledWith({ sym: 'NVDA', target_price: 140, direction: 'above', template_id: 'default' }))
    expect(await screen.findByText('Alert set: NVDA crosses above 140.')).toBeTruthy()
  })
  it('a note rides with the alert; the options sit behind More options', async () => {
    createPriceAlert.mockClear()
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ sym: 'NVDA' }))
    expect(screen.queryByText('Goes off')).toBeNull()
    fireEvent.click(screen.getByTestId('create-alert-more'))
    expect(screen.getByText('Goes off')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('e.g. 150.00'), { target: { value: '140' } })
    fireEvent.change(screen.getByTestId('create-alert-note'), { target: { value: '  breakout   from the base ' } })
    fireEvent.click(screen.getByTestId('create-alert-submit'))
    await waitFor(() => expect(createPriceAlert).toHaveBeenCalledWith({ sym: 'NVDA', target_price: 140, direction: 'above', note: 'breakout from the base', template_id: 'default' }))
  })
  it('Trendline lists the lines drawn on the symbol and asks the chart to set the alert', async () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ sym: 'AAPL', kind: 'trendline' }))
    expect(screen.getAllByTestId('create-alert-line')).toHaveLength(2)          // the text box is not a line
    // no chart on AAPL claims it: the window says what to do
    fireEvent.click(screen.getAllByRole('button', { name: 'Crosses above' })[0])
    expect(await screen.findByText(/Open AAPL on a chart/)).toBeTruthy()
    // a chart on AAPL claims it and sets it
    const seen = []
    const onAsk = (e) => { seen.push({ ...e.detail }); e.detail.claimed = true; e.detail.result = Promise.resolve({ ok: true }) }
    window.addEventListener('uct:drawing-alert', onAsk)
    fireEvent.click(screen.getAllByRole('button', { name: 'Crosses below' })[0])
    expect(await screen.findByText('Alert set. It follows the line.')).toBeTruthy()
    window.removeEventListener('uct:drawing-alert', onAsk)
    expect(seen[0]).toMatchObject({ sym: 'AAPL', drawingId: 'd2', direction: 'below' })
  })
  it('Trendline on a symbol with no lines says how to draw one', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ sym: 'MSFT', kind: 'trendline' }))
    expect(screen.getByText('No lines on MSFT yet.')).toBeTruthy()
  })
  it('offers % move, indicator and trendline', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert({ sym: 'AAPL' }))
    fireEvent.click(screen.getByRole('button', { name: '% move today' }))
    expect(screen.getByText('Moves up')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Indicator' }))
    expect(screen.getByTestId('indicator-form').textContent).toBe('indicator form AAPL')
    fireEvent.click(screen.getByRole('button', { name: 'Trendline' }))
    expect(screen.getAllByTestId('create-alert-line')).toHaveLength(2)
  })
  it('Escape closes it', () => {
    render(<CreateAlertHost />)
    act(() => openCreateAlert())
    fireEvent.keyDown(screen.getByTestId('create-alert'), { key: 'Escape' })
    expect(screen.queryByTestId('create-alert')).toBeNull()
  })
})
