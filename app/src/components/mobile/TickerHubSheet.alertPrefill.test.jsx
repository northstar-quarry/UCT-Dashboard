// Lane SH (uct-ios bridge v13): Siri / the Shortcuts app's "Set a price alert" opens the hub with its alert form filled
// in (TickerHubUrlDoor -> lib/hubLink setHubAlert -> here). ⛔ Nothing is created until the member presses Set, and a
// set alert is felt (success), the same cue as the chart's alert sheet.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach } from 'vitest'

const M = vi.hoisted(() => ({ createAlert: null, prices: {}, haptics: { success: null, warn: null } }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: M.prices }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: M.createAlert, hasAlert: () => false }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: [] }) }))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null }) }))
vi.mock('./StockPage', () => ({ StockChartBlock: () => null, StockSections: () => null }))
vi.mock('../voice/CompassAssistButton', () => ({ default: () => null }))
vi.mock('./haptics', () => {
  const h = { tap: vi.fn(), light: vi.fn(), impact: vi.fn(), success: (...a) => M.haptics.success(...a), warn: (...a) => M.haptics.warn(...a) }
  return { default: h, ...h }
})

import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'
import { setHubAlertReader } from '../../lib/hubLink'
import { hubAlertReader } from '../../lib/hubAlert'
const setHubAlert = (a) => setHubAlertReader(hubAlertReader(a))

function Open({ sym }) {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker(sym)}>open {sym}</button>
}
const mount = () => render(
  <MemoryRouter><TickerHubProvider><Open sym="NVDA" /><TickerHubSheet /></TickerHubProvider></MemoryRouter>,
)

beforeEach(() => {
  M.createAlert = vi.fn(async () => ({ ok: true }))
  M.prices = {}
  M.haptics.success = vi.fn()
  M.haptics.warn = vi.fn()
  setHubAlert(null)
})

test('a shortcut\'s request opens the form filled in, and creates nothing by itself', () => {
  setHubAlert({ sym: 'NVDA', side: 'below', price: '150' })
  mount()
  fireEvent.click(screen.getByText('open NVDA'))
  expect(screen.getByPlaceholderText('$ price').value).toBe('150')
  expect(screen.getByLabelText('Alert direction').value).toBe('below')
  expect(M.createAlert).not.toHaveBeenCalled()
})

test('the request is for one ticker, once', () => {
  setHubAlert({ sym: 'AMD', side: 'above', price: '99' })
  mount()
  fireEvent.click(screen.getByText('open NVDA'))
  expect(screen.queryByPlaceholderText('$ price')).toBeNull() // another ticker's request opens nothing here
})

test('auto with a level waits for the live price, then picks the side', () => {
  setHubAlert({ sym: 'NVDA', side: 'auto', price: '150' })
  const v = mount()
  fireEvent.click(screen.getByText('open NVDA'))
  expect(screen.queryByPlaceholderText('$ price')).toBeNull()
  M.prices = { NVDA: { price: 120 } }
  v.rerender(<MemoryRouter><TickerHubProvider><Open sym="NVDA" /><TickerHubSheet /></TickerHubProvider></MemoryRouter>)
  expect(screen.getByPlaceholderText('$ price').value).toBe('150')
  expect(screen.getByLabelText('Alert direction').value).toBe('above')
  v.unmount()
})

test('auto picks the side from the live price', () => {
  M.prices = { NVDA: { price: 180 } }
  setHubAlert({ sym: 'NVDA', side: 'auto', price: '150' })
  mount()
  fireEvent.click(screen.getByText('open NVDA'))
  expect(screen.getByLabelText('Alert direction').value).toBe('below')
})

test('pressing Set creates it once and is felt', async () => {
  setHubAlert({ sym: 'NVDA', side: 'above', price: '200' })
  mount()
  fireEvent.click(screen.getByText('open NVDA'))
  await act(async () => { fireEvent.click(screen.getByText('Set')) })
  expect(M.createAlert).toHaveBeenCalledWith('NVDA', 200, 'above')
  expect(M.haptics.success).toHaveBeenCalledTimes(1)
  expect(M.haptics.warn).not.toHaveBeenCalled()
})

// Lane FU (2026-12-23): two ways the request opened nothing.
import TickerHubUrlDoor from './TickerHubUrlDoor'
import { Routes, Route, useNavigate } from 'react-router-dom'
import { AUTO_WAIT_MS } from '../../lib/hubAlert'

let goTo
function Nav() { goTo = useNavigate(); return null }
const mountWithDoor = () => render(
  <MemoryRouter initialEntries={['/today']}>
    <TickerHubProvider>
      <Routes><Route path="*" element={<><TickerHubUrlDoor /><Nav /><Open sym="NVDA" /><TickerHubSheet /></>} /></Routes>
    </TickerHubProvider>
  </MemoryRouter>,
)

test('the hub ALREADY open on that ticker: the link opens its alert form filled in', () => {
  setHubAlertReader(hubAlertReader(null)) // the door's own install, as on every page
  mountWithDoor()
  fireEvent.click(screen.getByText('open NVDA'))
  expect(screen.queryByPlaceholderText('$ price')).toBeNull()
  act(() => { goTo('/today?hub=NVDA&alert=below:150') })
  expect(screen.getByPlaceholderText('$ price').value).toBe('150')
  expect(screen.getByLabelText('Alert direction').value).toBe('below')
  expect(M.createAlert).not.toHaveBeenCalled()
})

test('auto with a level and no live price: after a short wait the form opens, level in, NO side chosen, Set off until one is', async () => {
  vi.useFakeTimers()
  try {
    setHubAlert({ sym: 'NVDA', side: 'auto', price: '150' })
    mount()
    fireEvent.click(screen.getByText('open NVDA'))
    expect(screen.queryByPlaceholderText('$ price')).toBeNull()
    act(() => { vi.advanceTimersByTime(AUTO_WAIT_MS) })
    expect(screen.getByPlaceholderText('$ price').value).toBe('150')
    const side = screen.getByLabelText('Alert direction')
    expect(side.value).toBe('')
    expect(screen.getByText('Set')).toBeDisabled()
    fireEvent.change(side, { target: { value: 'above' } })
    expect(screen.getByText('Set')).not.toBeDisabled()
    expect(M.createAlert).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

test('auto: a price arriving inside the wait still picks the side, and the give-up opens nothing more', () => {
  vi.useFakeTimers()
  try {
    setHubAlert({ sym: 'NVDA', side: 'auto', price: '150' })
    const v = mount()
    fireEvent.click(screen.getByText('open NVDA'))
    M.prices = { NVDA: { price: 120 } }
    v.rerender(<MemoryRouter><TickerHubProvider><Open sym="NVDA" /><TickerHubSheet /></TickerHubProvider></MemoryRouter>)
    expect(screen.getByLabelText('Alert direction').value).toBe('above')
    act(() => { vi.advanceTimersByTime(AUTO_WAIT_MS * 2) })
    expect(screen.getByLabelText('Alert direction').value).toBe('above')
  } finally { vi.useRealTimers() }
})

test('auto: the hub closed before the wait ends opens nothing later', () => {
  vi.useFakeTimers()
  try {
    setHubAlert({ sym: 'NVDA', side: 'auto', price: '150' })
    const v = mount()
    fireEvent.click(screen.getByText('open NVDA'))
    v.unmount()
    act(() => { vi.advanceTimersByTime(AUTO_WAIT_MS) })
    mount()
    fireEvent.click(screen.getByText('open NVDA'))
    expect(screen.queryByPlaceholderText('$ price')).toBeNull()
  } finally { vi.useRealTimers() }
})
