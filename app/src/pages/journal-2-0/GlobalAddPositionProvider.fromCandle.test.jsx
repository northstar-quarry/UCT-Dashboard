/**
 * "+ Add to Portfolio" on the chart's right-click menu takes the candle's price, low, high and TRADING DAY into the member's
 * records (2026-12-29). The real provider, driven through the event every chart sends, with the candle in each form a chart
 * gives it (StockChart.canvasRows.test.jsx E10 has the chart's half: which candle it is).
 */
import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, loading: false }) }))
vi.mock('./hooks/useJ2Settings', () => ({ default: () => ({ settings: {} }) }))
vi.mock('./hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', accounts: [] }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn() }) }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../../hooks/useTickerTags', () => ({
  default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }),
}))
vi.mock('../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('swr', () => ({
  default: () => ({ data: [], mutate: vi.fn() }),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}))
const asked = []
vi.mock('./components/AddPositionModal', () => ({ default: ({ prefill }) => { asked.push(prefill); return null } }))

import GlobalAddPositionProvider from './GlobalAddPositionProvider'

afterEach(() => cleanup())

beforeEach(() => { asked.length = 0 })

const candle = (t) => ({ t, o: 100, h: 103, l: 99, c: 102 })
it.each([
  ['a daily candle under the mouse: midnight UTC of its day', 'D', Date.UTC(2026, 11, 28) / 1000, '2026-12-28'],
  ['the newest daily candle, the click beside it: its day as text', 'D', '2026-12-28', '2026-12-28'],
  ['a weekly candle under the mouse', 'W', Date.UTC(2026, 11, 25) / 1000, '2026-12-25'],
  ['5 minutes, 10:00 in New York', '5', Date.UTC(2026, 11, 28, 15) / 1000, '2026-12-28'],
  ['5 minutes, 7:30 in the evening: still that day', '5', Date.UTC(2026, 11, 29, 0, 30) / 1000, '2026-12-28'],
  ['60 minutes, 7:00 in the evening, which is midnight UTC', '60', Date.UTC(2026, 11, 29) / 1000, '2026-12-28'],
])('%s', async (_, tf, t, day) => {
  render(<GlobalAddPositionProvider />)
  await act(async () => {
    window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', { detail: { sym: 'NVDA', tf, bar: candle(t), clientX: 100, clientY: 100, sections: [] } }))
  })
  await screen.findByRole('menu', { name: 'Chart actions for NVDA' })
  await act(async () => { fireEvent.click(screen.getByText('+ Add to Portfolio')) })
  expect(asked.at(-1)).toMatchObject({ symbol: 'NVDA', entryPrice: 102, barLow: 99, barHigh: 103, entryDate: day })
})
