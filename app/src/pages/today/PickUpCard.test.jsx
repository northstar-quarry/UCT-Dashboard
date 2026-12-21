// Lane Y4 (D5, 2026-12-20): Today's "Pick up where you left off".
import { useEffect } from 'react'
import { render, screen, waitFor, act, cleanup } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import PickUpCard from './PickUpCard'
import { PICKUP_DISMISSED_KEY, PLACE_DEVICE_KEY } from '../../lib/places'

let body
let urls
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(PLACE_DEVICE_KEY, 'phone-0123456789')
  urls = []
  const now = Math.floor(Date.now() / 1000)
  body = {
    enabled: true,
    places: [
      { url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart', at: now - 720, device_class: 'desktop', client: 'desktop', device_label: 'the desktop app' },
      { url: '/morning-wire#top-picks', title: 'Morning Wire, Top picks', at: now - 900, device_class: 'desktop', client: 'browser', device_label: 'your computer' },
    ],
  }
  globalThis.fetch = vi.fn(async (url) => { urls.push(String(url)); return new Response(JSON.stringify(body), { status: 200 }) })
})
afterEach(cleanup)

const seen = { where: '' }
function Where() {
  const l = useLocation()
  useEffect(() => { seen.where = l.pathname + l.search + l.hash })
  return null
}
const mount = (user = { id: 'u1' }) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={['/today']}>
      <AuthContext.Provider value={{ user, loading: false }}>
        <PickUpCard /><Where />
      </AuthContext.Provider>
    </MemoryRouter>
  </SWRConfig>,
)
const card = () => document.querySelector('[data-today-pickup]')

test('lists the other devices\' places, newest first, and a tap opens the exact view', async () => {
  mount()
  await waitFor(() => expect(card()).toBeTruthy())
  expect(urls[0]).toBe('/api/me/places?device_id=phone-0123456789')
  expect(card().textContent).toMatch(/Pick up where you left off/)
  expect(card().textContent).toMatch(/NVDA 1D chart/)
  expect(card().textContent).toMatch(/On the desktop app/)
  expect(card().textContent).toMatch(/12m ago/)
  const rows = [...card().querySelectorAll('button[data-pickup-url]')]
  expect(rows.map((b) => b.getAttribute('data-pickup-url'))).toEqual(['/charts?sym=NVDA&tf=D', '/morning-wire#top-picks'])
  await act(async () => { rows[0].click() })
  expect(seen.where).toBe('/charts?sym=NVDA&tf=D')
})

test('dismiss hides it until a newer place exists', async () => {
  mount()
  await waitFor(() => expect(card()).toBeTruthy())
  await act(async () => { screen.getByRole('button', { name: /Dismiss/ }).click() })
  expect(card()).toBe(null)
  expect(Number(localStorage.getItem(PICKUP_DISMISSED_KEY))).toBe(body.places[0].at)
  cleanup()
  mount()
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  expect(card(), 'still dismissed on the next open').toBe(null)
  body.places.unshift({ ...body.places[0], url: '/research/AMD', title: 'AMD', at: body.places[0].at + 60 })
  cleanup()
  mount()
  await waitFor(() => expect(card()).toBeTruthy())
  expect(card().textContent).toMatch(/AMD/)
  expect(card().textContent).not.toMatch(/NVDA/)
})

test('nothing when switched off, when there is nothing, or signed out', async () => {
  body = { enabled: false, places: [] }
  mount()
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  expect(card()).toBe(null)
  cleanup()
  urls = []
  mount(null)
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  expect(urls).toEqual([])
})
