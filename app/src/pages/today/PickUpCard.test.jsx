// Lane Y4 (D5, 2026-12-20): Today's "Pick up where you left off".
import { useEffect } from 'react'
import { render, screen, waitFor, act, cleanup } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, beforeEach, afterEach, describe, test, expect } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import PickUpCard, { isPlaceHere, pickUpUnknownHere } from './PickUpCard'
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
const mount = (user = { id: 'u1' }, onSettled = undefined) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={['/today']}>
      <AuthContext.Provider value={{ user, loading: false }}>
        <PickUpCard onSettled={onSettled} /><Where />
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

// QA pass 4 (2026-12-21), seen live on the App Review account: a place recorded before its page had a title was stored
// as the site's own, and this card offered "UCT Intelligence: Coming soon" on the first screen after sign-in.
test('a place stored under the site\'s own name is shown as its page, never as "Coming soon"', async () => {
  body.places.unshift({ url: '/calendar', title: 'UCT Intelligence: Coming soon', at: body.places[0].at + 60, device_class: 'tablet', client: 'android', device_label: 'your Android tablet' })
  mount()
  await waitFor(() => expect(card()).toBeTruthy())
  expect(card().textContent).not.toMatch(/coming soon/i)
  const first = card().querySelector('button[data-pickup-url="/calendar"]')
  expect(first.textContent).toMatch(/UCT Terminal/)
  expect(first.textContent).toMatch(/On your Android tablet/)
  // CONTROL: the rows that had real titles are untouched
  expect(card().textContent).toMatch(/NVDA 1D chart/)
})

// Phone UX audit #16 (2026-12-29): on Today, the card listed "Today, on your phone": the screen the member is on.
describe('the screen the member is already on is never offered', () => {
  const today = (at, extra = {}) => ({ url: '/today', title: 'Today', at, device_class: 'phone', client: 'ios', device_label: 'your phone', ...extra })

  test('a place that IS this page is left out; the others keep their order', async () => {
    body.places.unshift(today(body.places[0].at + 60))
    mount()
    await waitFor(() => expect(card()).toBeTruthy())
    const rows = [...card().querySelectorAll('button[data-pickup-url]')].map((b) => b.getAttribute('data-pickup-url'))
    expect(rows).toEqual(['/charts?sym=NVDA&tf=D', '/morning-wire#top-picks'])
    expect(card().textContent).not.toMatch(/On your phone/)
  })

  test('its row goes to the next place: three others still show when the newest is this page', async () => {
    const newest = body.places[0].at
    body.places.unshift(today(newest + 60))
    body.places.push({ url: '/uct-20', title: 'UCT 20', at: newest - 2000, device_class: 'desktop', client: 'browser', device_label: 'your computer' })
    mount()
    await waitFor(() => expect(card()).toBeTruthy())
    const rows = [...card().querySelectorAll('button[data-pickup-url]')].map((b) => b.getAttribute('data-pickup-url'))
    expect(rows).toEqual(['/charts?sym=NVDA&tf=D', '/morning-wire#top-picks', '/uct-20'])
    await waitFor(() => expect(localStorage.getItem('uct.pickup.rows')).toBe('3'))
  })

  test('when this page is all there is, there is no card, and no room is held for one next time', async () => {
    body.places = [today(body.places[0].at)]
    mount()
    await waitFor(() => expect(localStorage.getItem('uct.pickup.rows')).toBe('0'))
    expect(card()).toBeNull()
  })

  test('isPlaceHere: the same page, unless the place names a view of its own that is not the one on screen', () => {
    const here = { pathname: '/today', search: '', hash: '' }
    expect(isPlaceHere('/today', here)).toBe(true)
    expect(isPlaceHere('/today/', here)).toBe(true)
    expect(isPlaceHere('/today', { pathname: '/today', search: '?welcome=1', hash: '#top' })).toBe(true)
    expect(isPlaceHere('/today-archive', here)).toBe(false)
    expect(isPlaceHere('/charts?sym=NVDA&tf=D', here)).toBe(false)
    // a page with views: the place is here only when it is the view in the address
    const chart = { pathname: '/charts', search: '?sym=NVDA&tf=D', hash: '' }
    expect(isPlaceHere('/charts?sym=NVDA&tf=D', chart)).toBe(true)
    expect(isPlaceHere('/charts?sym=AMD&tf=D', chart)).toBe(false)
    expect(isPlaceHere('/morning-wire#top-picks', { pathname: '/morning-wire', search: '', hash: '' })).toBe(false)
    expect(isPlaceHere('/morning-wire#top-picks', { pathname: '/morning-wire', search: '', hash: '#top-picks' })).toBe(true)
    for (const none of ['', '/', null, undefined, '?x=1']) expect(isPlaceHere(none, here)).toBe(false)
    expect(isPlaceHere('/today', null)).toBe(false)
  })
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

// ⭐ QA pass 4 (2026-12-21): the card keeps its room while it loads, so it no longer pushes Today down when it arrives
// (a 0.2 layout shift on a phone profile, measured on the live site).
describe('the card holds its room while its places load', () => {
  const hold = () => document.querySelector('[data-today-pickup-hold]')
  const pending = () => { let release; globalThis.fetch = vi.fn(() => new Promise((res) => { release = () => res(new Response(JSON.stringify(body), { status: 200 })) })); return () => release() }

  test('a device that drew two rows last time holds two rows of room, empty, then the card takes its place', async () => {
    localStorage.setItem('uct.pickup.rows', '2')
    const release = pending()
    mount()
    await waitFor(() => expect(hold()).toBeTruthy())
    expect(hold().style.getPropertyValue('--pickup-rows')).toBe('2')
    expect(hold().getAttribute('aria-hidden')).toBe('true')
    expect(hold().textContent).toBe('')
    expect(card()).toBeNull()
    await act(async () => { release() })
    await waitFor(() => expect(card()).toBeTruthy())
    expect(hold()).toBeNull()
  })

  test('a device that never drew the card holds nothing', async () => {
    pending()
    mount()
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(hold()).toBeNull()
    expect(card()).toBeNull()
  })

  test('what was drawn is remembered for next time: the row count, and 0 once there is no card', async () => {
    expect(pickUpUnknownHere(), 'a device that never had an answer').toBe(true)
    mount()
    await waitFor(() => expect(card()).toBeTruthy())
    await waitFor(() => expect(localStorage.getItem('uct.pickup.rows')).toBe('2'))
    cleanup()
    body.places = []
    mount()
    // Lane M3 (2026-12-22): '0', not removed: a missing key is how Today tells a device's first launch (Today.jsx)
    await waitFor(() => expect(localStorage.getItem('uct.pickup.rows')).toBe('0'))
    expect(pickUpUnknownHere()).toBe(false)
    expect(card()).toBeNull()
  })

  test('onSettled is called once the card knows what it is: answered, failed, or no read to make', async () => {
    const release = pending()
    const settled = vi.fn()
    mount({ id: 'u1' }, settled)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(settled, 'not while the answer is on its way').not.toHaveBeenCalled()
    await act(async () => { release() })
    await waitFor(() => expect(settled).toHaveBeenCalled())
    cleanup()
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 500 }))
    const failed = vi.fn()
    mount({ id: 'u1' }, failed)
    await waitFor(() => expect(failed).toHaveBeenCalled())
    cleanup()
    const signedOut = vi.fn()
    mount(null, signedOut)
    await waitFor(() => expect(signedOut).toHaveBeenCalled())
  })

  test('a read that fails holds nothing (the room is not kept open for a card that will not come)', async () => {
    localStorage.setItem('uct.pickup.rows', '3')
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 500 }))
    mount()
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await waitFor(() => expect(hold()).toBeNull())
    expect(card()).toBeNull()
  })

  test('a signed-out visitor holds nothing, whatever the device remembers', async () => {
    localStorage.setItem('uct.pickup.rows', '3')
    mount(null)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(hold()).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
