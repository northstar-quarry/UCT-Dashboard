// Lane AL (top-tier audit round 3, #3): a price alert set from the stock page's quick form is FELT, the same success
// cue the phone alert sheet gives; a refused one is not.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, test, expect } from 'vitest'

const m = vi.hoisted(() => ({ success: vi.fn(), createAlert: vi.fn() }))
vi.mock('./haptics', () => ({ default: { tap: vi.fn(), light: vi.fn(), impact: vi.fn(), warn: vi.fn(), success: m.success } }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: m.createAlert, hasAlert: () => false }) }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: [] }) }))
vi.mock('../../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null }) }))
vi.mock('../chart/pane/ChartPane', () => ({ default: () => <div data-testid="stock-chart" /> }))
vi.mock('../StockChart', () => ({ default: () => <div data-testid="stock-chart" /> }))
vi.mock('../voice/CompassAssistButton', () => ({ default: ({ label }) => <button>{label}</button> }))
vi.mock('../chart/SymbolSearch', () => ({ default: () => <button>search</button> }))

import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'

function Opener() {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker('AAPL')}>open AAPL</button>
}
const ui = () => render(<MemoryRouter><TickerHubProvider><Opener /><TickerHubSheet /></TickerHubProvider></MemoryRouter>)

beforeEach(() => { m.success.mockReset(); m.createAlert.mockReset() })

async function setAlert() {
  ui()
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Alert'))
  fireEvent.change(screen.getByPlaceholderText('$ price'), { target: { value: '190' } })
  fireEvent.click(screen.getByText('Set'))
  await waitFor(() => expect(m.createAlert).toHaveBeenCalledWith('AAPL', 190, expect.anything()))
}

test('a saved alert gives the success haptic once', async () => {
  m.createAlert.mockResolvedValue({ ok: true })
  await setAlert()
  await waitFor(() => expect(m.success).toHaveBeenCalledTimes(1))
})

test('a refused alert gives no success haptic', async () => {
  m.createAlert.mockResolvedValue({ ok: false, error: 'Too many alerts.' })
  await setAlert()
  await screen.findByText('Too many alerts.')
  expect(m.success).not.toHaveBeenCalled()
})
