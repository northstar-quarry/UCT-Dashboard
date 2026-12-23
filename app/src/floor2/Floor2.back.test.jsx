/* Lane M (top-tier audit round 2): a post opened from the Floor's feed holds one history entry, so Back (Android,
 * the iOS edge-swipe, the browser) returns to the feed instead of leaving Community. Real data hooks; fetch stubbed. */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { __resetSheetHistory } from '../components/mobile/useSheetHistory'
import Floor2 from './Floor2'

const THREAD = {
  id: 41, author_id: 'u-other', author: { name: 'Pat' }, flair: 'Discussion',
  title: 'Breakout watch for semis', body: '', score: 3, my_vote: 0, reactions: [],
  created_at: 1_790_000_000, posts: [],
}
const marker = () => window.history.state?.__uctSheet?.id ?? 0

function serve() {
  vi.stubGlobal('fetch', vi.fn(async (u) => {
    const url = String(u)
    const body = url.startsWith('/api/community/floor/threads/41') ? THREAD
      : { threads: [THREAD], notifications: [], activity: [], unseen: 0 }
    return { ok: true, status: 200, json: async () => body }
  }))
}

function renderFloor() {
  const auth = { user: { id: 'u-me', role: 'user', email: 'me@example.invalid' }, addressSpaceEnabled: true }
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={auth}><Floor2 embedded /></AuthContext.Provider>
    </SWRConfig>,
  )
}

beforeEach(() => {
  __resetSheetHistory()
  window.history.replaceState({ usr: null, key: 'base', idx: 2 }, '', '/community')
})
afterEach(async () => {
  await act(() => new Promise((r) => setTimeout(r, 20)))
  cleanup()
  vi.unstubAllGlobals()
})

async function openPost() {
  const card = await screen.findByText('Breakout watch for semis')
  fireEvent.click(card)
  await screen.findByRole('button', { name: /back to feed/i })
}

describe('The Floor: Back from a post', () => {
  it('opening a post from the feed pushes one entry at the same URL; Back returns to the feed', async () => {
    serve()
    renderFloor()
    expect(marker()).toBe(0)
    await openPost()
    expect(marker()).toBeGreaterThan(0)
    expect(window.location.pathname).toBe('/community')
    window.history.back()
    await waitFor(() => expect(screen.queryByRole('button', { name: /back to feed/i })).toBeNull())
    expect(window.location.pathname).toBe('/community')
    expect(window.history.state.key).toBe('base')
  })

  it('"Back to feed" closes the post and takes its entry back with it', async () => {
    serve()
    renderFloor()
    await openPost()
    fireEvent.click(screen.getByRole('button', { name: /back to feed/i }))
    await waitFor(() => expect(marker()).toBe(0))
    expect(window.history.state.key).toBe('base')
  })

  it('CONTROL: on the feed itself there is no entry to pop', async () => {
    serve()
    renderFloor()
    await screen.findByText('Breakout watch for semis')
    expect(marker()).toBe(0)
  })
})
