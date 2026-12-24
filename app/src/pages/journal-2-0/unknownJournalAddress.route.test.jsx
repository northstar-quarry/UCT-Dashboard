// An address under /journal that is no page of it (a board's name typed as one, a page that is gone) opens the Journal,
// not the bare 404. Rendered through the real App, because the route table is what answers. App reads window.location,
// so the address is set before the render.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

vi.mock('../../components/voice/GlobalVoiceLayer', () => ({ default: () => null }))
const App = (await import('../../App')).default
const json = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/auth/me')) return json({ user: { id: 1, email: 'rail@local', name: 'Rail', role: 'admin', email_verified: true }, plan: 'lifetime' })
    if (u.startsWith('/api/maintenance')) return json({ maintenance: false })
    return json(u.startsWith('/api/watchlists') || u.startsWith('/api/tweets/feed') ? [] : {})
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.pushState({}, '', '/') })

const open = async (url) => {
  window.history.pushState({}, '', url)
  render(<App />)
  await screen.findByTestId('nav-sidebar', {}, { timeout: 20000 })
}

it('a board\'s name typed as an address opens the Journal', async () => {
  await open('/journal/edge')
  await waitFor(() => expect(window.location.pathname).toBe('/journal'))
  expect(screen.queryByText('Page not found')).toBeNull()
}, 45000)

it('a real page of the Journal keeps its own address', async () => {
  await open('/journal/accounts')
  expect(window.location.pathname).toBe('/journal/accounts')
  expect(screen.queryByText('Page not found')).toBeNull()
}, 45000)
