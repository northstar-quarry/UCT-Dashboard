// Lane AL (top-tier audit round 3, #3): "Set alert" in the universal ticker menu gives the success haptic in the phone
// apps (bridge haptic('success'); a no-op in a browser) once the server takes it, and none when it refuses.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi, beforeEach, test, expect } from 'vitest'

const m = vi.hoisted(() => ({ haptic: vi.fn(), createAlert: vi.fn() }))
vi.mock('../lib/nativeBridge', async (orig) => ({ ...(await orig()), haptic: m.haptic }))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: m.createAlert, deleteAlert: vi.fn(), getAlertsForSym: () => [], hasAlert: () => false }),
}))
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../hooks/useBreakpoint', () => ({ useIsTouch: () => false }))
vi.mock('./chart/SymbolSearch', () => ({ default: () => null }))

const TickerActionsMenu = (await import('./TickerActions')).default

beforeEach(() => { m.haptic.mockReset(); m.createAlert.mockReset() })

async function setAlert() {
  render(<TickerActionsMenu menu={{ sym: 'NVDA', x: 100, y: 100 }} onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('Set alert'))
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Alert price' }), { target: { value: '150' } })
  fireEvent.click(screen.getByText('Set'))
  await waitFor(() => expect(m.createAlert).toHaveBeenCalledWith('NVDA', 150, 'above'))
}

test('a saved alert gives the success haptic', async () => {
  m.createAlert.mockResolvedValue({ ok: true })
  await setAlert()
  await waitFor(() => expect(m.haptic).toHaveBeenCalledWith('success'))
})

test('a refused alert gives none', async () => {
  m.createAlert.mockResolvedValue({ ok: false, error: 'Too many alerts.' })
  await setAlert()
  await screen.findByText('Too many alerts.')
  expect(m.haptic).not.toHaveBeenCalledWith('success')
})
