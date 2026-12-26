// The whole path of the "What's new" dot, with the real hooks (Release 6 spec B6, C3): the weeks are read when the
// menu opens, the row carries the dot, the list is shown, ONE write stores the week as opened, and the dot is gone.
// Only the network is a stand-in.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig, mutate as globalMutate } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { __resetRevisionStateForTests } from '../../hooks/usePreferences'
import { __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { MQ } from '../../styles/breakpoints'

let mockUser = { id: 'u1' }
let mockPaid = true
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: mockUser, isPaid: mockPaid }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => true }))

import HelpMenu from './HelpMenu'

const Y = new Date().getFullYear()
const LATEST = Y + '-12-21'
const OLDER = Y + '-12-14'
const NEWS = {
  latest: LATEST,
  weeks: [
    { week: LATEST, label: 'Week of December 21', groups: [{ key: 'new', label: 'New', items: [{ line: 'Send a report from Discord with /report.', credit: false }] }] },
    { week: OLDER, label: 'Week of December 14', groups: [{ key: 'fixed', label: 'Fixed', items: [{ line: 'The watchlist keeps its order.', credit: true }] }] },
  ],
}
const ok = (json) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => json })

let server, posts, gets
function installFetch() {
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push({ url: u, body })
      server[body.key] = body.value
      return ok({ ok: true })
    }
    gets.push(u)
    if (u === '/api/auth/whats-new') return ok(NEWS)
    if (u === '/api/auth/preferences') return ok({ ...server })
    return ok({})
  })
}

const realMatchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined
function setWindow(touch) {
  window.matchMedia = (q) => ({
    matches: q === MQ.touchDown ? touch : q === MQ.desktop ? !touch : false,
    media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
}

beforeEach(async () => {
  mockUser = { id: 'u1' }
  mockPaid = true
  __resetSheetHistory()
  __resetRevisionStateForTests(); __resetPrefsSessionForTests()
  await globalMutate(() => true, undefined, { revalidate: false })
  server = {}; posts = []; gets = []
  installFetch()
  setWindow(false)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.matchMedia = realMatchMedia
  document.body.style.overflow = ''
})

function Page() {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <MemoryRouter initialEntries={['/charts']}>
        <button ref={setOpener} onClick={() => setOpen((o) => !o)}>Opener</button>
        {open && <HelpMenu returnTo={opener} anchored onReport={() => setOpen(false)} onClose={() => setOpen(false)} />}
      </MemoryRouter>
    </SWRConfig>
  )
}
function openMenu() {
  render(<Page />)
  const opener = screen.getByRole('button', { name: 'Opener' })
  opener.focus()
  fireEvent.click(opener)
  return opener
}
const newsRow = () => document.querySelector('[data-help-item="whats-new"]')
const dot = () => newsRow()?.querySelector('[data-help-new]')
const seenPosts = () => posts.filter((p) => p.body.key === 'whats_new_seen')
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }

describe.each([['wider than 1024, in the popover', false], ['1024 and narrower, in the sheet', true]])('the dot, %s', (_where, touch) => {
  beforeEach(() => setWindow(touch))

  it('a week not opened yet: the dot shows, the list is shown, one write stores it, and the dot is gone', async () => {
    server.whats_new_seen = OLDER
    openMenu()
    // the weeks are read as the menu opens, before the row is pressed
    await waitFor(() => expect(dot()).toBeTruthy())
    expect(gets).toContain('/api/auth/whats-new')
    expect(newsRow()).toHaveAccessibleName('What’s new, new since you last looked')
    expect(posts).toEqual([])                              // opening the menu stores nothing

    fireEvent.click(newsRow())
    await screen.findByText('Send a report from Discord with /report.')
    await waitFor(() => expect(seenPosts()).toHaveLength(1))
    expect(seenPosts()[0]).toEqual({ url: '/api/auth/preferences', body: expect.objectContaining({ key: 'whats_new_seen', value: LATEST }) })

    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(dot()).toBeNull()
    expect(newsRow()).toHaveAccessibleName('What’s new')
    expect(document.activeElement).toBe(newsRow())

    // the list opened a second time writes nothing more
    fireEvent.click(newsRow())
    await screen.findByText('Send a report from Discord with /report.')
    await flush()
    expect(seenPosts()).toHaveLength(1)
    expect(posts).toHaveLength(1)
  })

  it('a member who has opened the newest week: no dot, and the list writes nothing', async () => {
    server.whats_new_seen = LATEST
    openMenu()
    await waitFor(() => expect(gets).toContain('/api/auth/whats-new'))
    await flush()
    expect(dot()).toBeNull()
    fireEvent.click(newsRow())
    await screen.findByText('Send a report from Discord with /report.')
    await flush()
    expect(posts).toEqual([])
  })
})

describe('who it is for', () => {
  it('a member without a plan gets the row, the dot and the list all the same', async () => {
    mockPaid = false
    openMenu()
    await waitFor(() => expect(dot()).toBeTruthy())
    fireEvent.click(newsRow())
    await screen.findByText('The watchlist keeps its order.')
    await waitFor(() => expect(seenPosts()).toHaveLength(1))
  })

  it('the menu reads the weeks once per opening and keeps no timer', async () => {
    openMenu()
    await waitFor(() => expect(dot()).toBeTruthy())
    await flush()
    expect(gets.filter((u) => u === '/api/auth/whats-new')).toHaveLength(1)
  })
})
