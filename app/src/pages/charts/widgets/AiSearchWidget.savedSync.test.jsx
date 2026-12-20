import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn() }), parsePref: (v, d) => d }))
import AiSearchWidget from './AiSearchWidget'

// Lane X13: saved answers follow the ACCOUNT. The server list is the authority; this browser's copy is its cache.

const KEY = 'uct.aisearch.saved'
const OWNER_KEY = 'uct.memberScope.owner'
let posts = []
let serverSaved = []

beforeEach(() => {
  localStorage.clear()
  posts = []
  serverSaved = []
  global.fetch = vi.fn((url, opts = {}) => {
    if (url === '/api/ai-search/saved' && (opts.method || 'GET') === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ saved: serverSaved }) })
    }
    if (url === '/api/ai-search/saved' && opts.method === 'POST') {
      posts.push(JSON.parse(opts.body))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
})
afterEach(() => { delete global.fetch; localStorage.clear() })

const stored = () => JSON.parse(localStorage.getItem(KEY) || '[]')

describe('AiSearchWidget saved answers follow the account (X13)', () => {
  it('a confirmed item the server no longer lists was removed on another device: it leaves here too', async () => {
    localStorage.setItem(OWNER_KEY, 'u1')
    localStorage.setItem(KEY, JSON.stringify([
      { q: 'gone elsewhere', answer: 'a', answerId: 'x1', synced: true },
      { q: 'kept', answer: 'b', answerId: 'x2', synced: true },
    ]))
    serverSaved = [{ answer_id: 'x2', q: 'kept', answer: 'b', citations: [] }]
    render(<AiSearchWidget />)
    await waitFor(() => expect(stored().map((s) => s.q)).toEqual(['kept']))
    expect(posts).toEqual([])
  })

  it('an unconfirmed item (legacy, no answer id) is kept and sent up once with a stable id, then marked synced', async () => {
    localStorage.setItem(OWNER_KEY, 'u1')
    localStorage.setItem(KEY, JSON.stringify([{ q: 'old question', answer: 'old answer' }]))
    render(<AiSearchWidget />)
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({ q: 'old question', answer: 'old answer' })
    expect(posts[0].answer_id).toMatch(/^local-/)
    await waitFor(() => expect(stored()[0].synced).toBe(true))
  })

  it("another account's leftovers are never pushed into this one, and never dropped", async () => {
    localStorage.setItem(OWNER_KEY, '~out:someone')
    localStorage.setItem(KEY, JSON.stringify([{ q: 'theirs', answer: 'z', answerId: 'y1' }]))
    render(<AiSearchWidget />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(posts).toEqual([])
    expect(stored().map((s) => s.q)).toEqual(['theirs'])
  })
})
