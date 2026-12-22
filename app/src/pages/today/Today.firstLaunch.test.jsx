// Lane M3 (2026-12-22): Today's first launch on a device. Measured cold on the live site (phone profile, 4x CPU + Fast
// 4G), the Pick up card (238 px) landed above every widget 0.3 s after they were drawn: a layout shift of 0.24 to 0.65.
// With nothing remembered on the device, Today keeps its widgets laid out but unseen until the card's answer.
import { render, waitFor, act, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import { PICKUP_ROWS_KEY, PLACE_DEVICE_KEY } from '../../lib/places'
import Today, { PICKUP_WAIT_MAX_MS } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let releasePlaces
let placesAsked
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(PLACE_DEVICE_KEY, 'phone-0123456789')
  placesAsked = 0
  releasePlaces = null
  const now = Math.floor(Date.now() / 1000)
  const body = { enabled: true, places: [{ url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart', at: now - 720, device_class: 'desktop', client: 'desktop', device_label: 'your computer' }] }
  globalThis.fetch = vi.fn((url) => {
    const u = String(url)
    if (u.includes('/api/me/places')) {
      placesAsked += 1
      return new Promise((res) => { releasePlaces = () => res(new Response(JSON.stringify(body), { status: 200 })) })
    }
    if (u.includes('/api/auth/preferences')) return Promise.resolve(new Response('{}', { status: 200 }))
    return Promise.resolve(new Response('[]', { status: 200 }))
  })
})
afterEach(cleanup)

const mount = (user = { id: 'u1', display_name: 'Pat' }) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={['/today']}>
      <AuthContext.Provider value={{ user, loading: false }}>
        <Today />
      </AuthContext.Provider>
    </MemoryRouter>
  </SWRConfig>,
)
const grid = () => document.querySelector('[data-today-widget]')?.parentElement
const pickUp = () => document.querySelector('[data-today-pickup]')

test('a device with nothing remembered keeps the widgets unseen until the Pick up card arrives above them', async () => {
  mount()
  await waitFor(() => expect(placesAsked).toBe(1))
  expect(grid().style.visibility).toBe('hidden')
  expect(grid().hasAttribute('data-today-settling')).toBe(true)
  expect(document.querySelectorAll('[data-today-widget]').length, 'laid out (and fetching) while unseen').toBe(7)
  await act(async () => { releasePlaces() })
  await waitFor(() => expect(pickUp()).toBeTruthy())
  await waitFor(() => expect(grid().style.visibility).toBe(''))
  expect(grid().hasAttribute('data-today-settling')).toBe(false)
  expect(localStorage.getItem(PICKUP_ROWS_KEY)).toBe('1')
})

test('CONTROL: a device that has had an answer (none to show included) never hides the widgets', async () => {
  localStorage.setItem(PICKUP_ROWS_KEY, '0')
  mount()
  await waitFor(() => expect(placesAsked).toBe(1))
  expect(grid().style.visibility).toBe('')
  expect(grid().hasAttribute('data-today-settling')).toBe(false)
})

test('the wait has a cap: an answer that never comes does not keep Today blank', async () => {
  mount()
  await waitFor(() => expect(grid().style.visibility).toBe('hidden'))
  await waitFor(() => expect(grid().style.visibility).toBe(''), { timeout: PICKUP_WAIT_MAX_MS + 1500 })
  expect(pickUp()).toBeNull()
})

test('a signed-out view never waits (there is no card to ask about)', async () => {
  mount(null)
  await waitFor(() => expect(grid()).toBeTruthy())
  expect(grid().style.visibility).toBe('')
  expect(placesAsked).toBe(0)
})
