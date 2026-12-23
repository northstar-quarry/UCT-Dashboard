/* Top-tier audit round 2 (Lane E): a Community read that FAILED is said, with a Retry that asks again, and never
 * looks like an empty Floor ("Be the first to post here") or a post that does not exist; a failed post, reply or
 * answer speaks through the app toast in member words, never `alert(e.message)`. Real data hooks, fetch stubbed. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AuthContext } from '../context/AuthContext'
import Floor2 from './Floor2'
import { failWords, MEMBER_WORDS } from './failWords'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const EMPTY = { threads: [], notifications: [], activity: [], unseen: 0 }

function serve(answer) {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (u) => {
    const url = String(u)
    calls.push(url)
    const [status, body] = answer(url)
    return { ok: status < 400, status, json: async () => body }
  }))
  return calls
}

function renderFloor(path = '/community', addressSpaceEnabled = false) {
  window.history.pushState({}, '', path)
  const auth = { user: { id: 'u-me', role: 'user', email: 'me@example.invalid' }, addressSpaceEnabled }
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <AuthContext.Provider value={auth}><Floor2 embedded /></AuthContext.Provider>
    </SWRConfig>,
  )
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.pushState({}, '', '/') })

const isFeed = (url) => url.startsWith('/api/community/floor/feed')

describe('a failed Community feed', () => {
  it('says the conversations did not load, with Retry, and never "Be the first to post"', async () => {
    let fail = true
    const calls = serve((url) => (isFeed(url) && fail ? [503, { detail: 'Server returned 503' }] : [200, EMPTY]))
    renderFloor()
    expect(await screen.findByText("The conversations didn't load.")).toBeInTheDocument()
    expect(screen.queryByText(/Be the first to post/)).toBeNull()
    expect(document.body.textContent).not.toMatch(/503/)
    const before = calls.filter(isFeed).length
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(calls.filter(isFeed).length).toBeGreaterThan(before))
    expect(await screen.findByText(/Be the first to post here/)).toBeInTheDocument()   // an EMPTY feed still says so
  })
})

describe('a post that did not load', () => {
  it('a failed read says it did not load (Retry); a 404 still says "Post not found"', async () => {
    serve((url) => (url.startsWith('/api/community/floor/threads/41') ? [500, { detail: 'boom' }] : [200, EMPTY]))
    renderFloor('/community?thread=41', true)
    expect(await screen.findByText("This post didn't load.")).toBeInTheDocument()
    expect(screen.queryByText('Post not found')).toBeNull()
    cleanup()
    serve((url) => (url.startsWith('/api/community/floor/threads/41') ? [404, { detail: 'Thread not found' }] : [200, EMPTY]))
    renderFloor('/community?thread=41', true)
    expect(await screen.findByText('Post not found')).toBeInTheDocument()
  })
})

describe('a failed post, reply or answer', () => {
  it('Floor2 never calls alert(): failures go to the app toast through failWords', () => {
    const src = fs.readFileSync(path.join(HERE, 'Floor2.jsx'), 'utf8')
    expect(src).not.toMatch(/\balert\(/)
    expect(src.match(/showAppToast\(failWords\(/g)).toHaveLength(3)
  })

  it('member words, never the raw detail or a status code', () => {
    const raw = (status, message) => Object.assign(new Error(message), { status })
    for (const [kind, e] of [
      ['post', raw(400, 'Body must be TipTap JSON')], ['reply', raw(500, '500')], ['post', new TypeError('Failed to fetch')],
      ['answer', raw(403, 'Only the author or a mentor')], ['post', raw(429, 'Thread rate limit — try again later')],
      ['post', raw(403, 'acknowledgment_required')], ['reply', raw(404, 'Thread not found')],
    ]) {
      const w = failWords(kind, e)
      expect(w, e.message).not.toContain(e.message)
      expect(w, e.message).not.toMatch(/\d{3}|TipTap|_/)
      expect(w.endsWith('.'), w).toBe(true)
    }
    expect(failWords('post', raw(400, 'Title required (max 200 chars)'))).toBe('Add a title (200 characters at most), then post again.')
  })

  it('a sentence the server wrote for members is shown as it is', () => {
    for (const m of MEMBER_WORDS) {
      expect(failWords('post', Object.assign(new Error(m), { status: 400 }))).toBe(m.endsWith('.') ? m : `${m}.`)
    }
  })
})
