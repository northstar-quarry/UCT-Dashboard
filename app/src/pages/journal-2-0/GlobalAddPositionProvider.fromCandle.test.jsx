/**
 * "Log open position…" on the chart's right-click menu takes the candle's price, low, high and TRADING DAY into the member's
 * records (2026-12-29). The real provider, driven through the event every chart sends. The chart says which candle and which
 * day (StockChart.canvasRows.test.jsx E10 to E14; chart/candleDay.test.js).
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

it.each([
  ['a candle under the mouse: seconds', Date.UTC(2026, 11, 29, 0, 30) / 1000],
  ['the newest candle of a daily chart, clicked beside it: text', '2026-12-28'],
])('%s', async (_, t) => {
  render(<GlobalAddPositionProvider />)
  const bar = { t, o: 100, h: 103, l: 99, c: 102 }
  await act(async () => {
    window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', { detail: { sym: 'NVDA', tf: '5', bar, barDay: '2026-12-28', clientX: 100, clientY: 100, sections: [] } }))
  })
  await screen.findByRole('menu', { name: 'Chart actions for NVDA' })
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^Log open position/ })) })
  expect(asked.at(-1)).toMatchObject({ symbol: 'NVDA', entryPrice: 102, barLow: 99, barHigh: 103, entryDate: '2026-12-28' })
})
