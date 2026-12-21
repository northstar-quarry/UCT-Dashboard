// Lane Y4 (D5, 2026-12-20): the recorder sends where the member is, debounced, once per place, at once on hide, never
// signed out, and stops when the server says the member switched it off.
import { useEffect } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { AuthContext } from '../context/AuthContext'
import PlaceRecorder from './PlaceRecorder'
import { setPlaceDetail, resumePlaceRecording, RECORD_DEBOUNCE_MS, RESEND_SAME_MS, PLACES_URL } from '../lib/places'

let posts
let answer
beforeEach(() => {
  vi.useFakeTimers()
  posts = []
  answer = { recorded: true }
  localStorage.clear()
  globalThis.fetch = vi.fn(async (url, init) => {
    if (String(url) === PLACES_URL && init?.method === 'POST') posts.push({ ...JSON.parse(init.body), keepalive: !!init.keepalive })
    return new Response(JSON.stringify(answer), { status: 200 })
  })
})
afterEach(() => { cleanup(); vi.useRealTimers(); setPlaceDetail(null); resumePlaceRecording() })

const nav = { go: null }
function Nav() {
  const n = useNavigate()
  useEffect(() => { nav.go = n })
  return null
}
const mount = (user = { id: 'u1' }, route = '/breadth') => render(
  <MemoryRouter initialEntries={[route]}>
    <AuthContext.Provider value={{ user, loading: false }}>
      <PlaceRecorder /><Nav />
    </AuthContext.Provider>
  </MemoryRouter>,
)
const settle = async () => { await act(async () => { vi.advanceTimersByTime(RECORD_DEBOUNCE_MS + 10) }) }

test('a settled page is sent once, 2 s after it settles, with this device', async () => {
  document.title = 'Breadth — UCT Intelligence'
  mount()
  await act(async () => { vi.advanceTimersByTime(RECORD_DEBOUNCE_MS - 100) })
  expect(posts).toEqual([])
  await settle()
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ url: '/breadth', title: 'Breadth', device_class: 'desktop', keepalive: false })
  expect(posts[0].device_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  // the page hidden on the same place: not re-sent within RESEND_SAME_MS, re-sent after it (refreshes its time)
  const hide = async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  }
  await hide()
  expect(posts, 'the same place is not re-sent').toHaveLength(1)
  await act(async () => { vi.advanceTimersByTime(RESEND_SAME_MS) })
  await hide()
  expect(posts).toHaveLength(2)
})

test('a quick run of pages sends only the one the member stopped on', async () => {
  mount()
  act(() => { nav.go('/screener') })
  act(() => { nav.go('/research/NVDA') })
  await settle()
  expect(posts.map((p) => p.url)).toEqual(['/research/NVDA'])
})

test('the chart is its published symbol and timeframe', async () => {
  mount(undefined, '/charts')
  act(() => { setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' }) })
  await settle()
  expect(posts.map((p) => [p.url, p.title])).toEqual([['/charts?sym=NVDA&tf=D', 'NVDA 1D chart']])
  act(() => { setPlaceDetail({ path: '/charts', sym: 'AMD', tf: '60' }) })
  await settle()
  expect(posts.map((p) => p.url)).toEqual(['/charts?sym=NVDA&tf=D', '/charts?sym=AMD&tf=60'])
})

test('hidden: sent at once, with keepalive', async () => {
  mount()
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ url: '/breadth', keepalive: true })
})

test('signed out: nothing', async () => {
  mount(null)
  await settle()
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('switched off on the server: no more requests on this page', async () => {
  answer = { recorded: false, reason: 'off' }
  mount()
  await settle()
  await act(async () => { await Promise.resolve() })
  expect(posts).toHaveLength(1)
  act(() => { nav.go('/screener') })
  await settle()
  expect(posts, 'stopped after "off"').toHaveLength(1)
})
