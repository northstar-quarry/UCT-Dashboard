// Lane O2 (2026-12-20) — a watchlist look saved before the account's preferences were read is ADDED to the account's
// templates, never written over them (Lane M's audit, #5557: "a click before the read lands writes [tpl] only").
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { useWatchlistTemplates, WATCHLIST_TEMPLATES_KEY } from './watchlistTemplates'
import { __resetRevisionStateForTests } from '../../hooks/usePreferences'

const PAPER = { id: 'tpl-paper', name: 'Paper', settings: {} }
let server, posts, release
beforeEach(() => {
  __resetRevisionStateForTests()
  server = { [WATCHLIST_TEMPLATES_KEY]: JSON.stringify([PAPER]) }
  posts = []
  release = null
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const b = JSON.parse(init.body); posts.push(b); server[b.key] = b.value
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
    }
    await new Promise((r) => { release = r })            // the first read is slow
    const snapshot = { ...server }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => snapshot }
  })
})
afterEach(() => { vi.restoreAllMocks() })
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }

describe('saving a watchlist look before the first read', () => {
  it('adds it to the account\'s templates (Paper survives)', async () => {
    const { result } = renderHook(() => useWatchlistTemplates(), { wrapper })
    await flush()
    act(() => { result.current.saveTemplate({ name: 'Night Desk', settings: {} }) })
    await flush()
    expect(posts).toHaveLength(0)                          // nothing sent before the read answers
    await act(async () => { release() })
    await flush(30)
    const names = JSON.parse(server[WATCHLIST_TEMPLATES_KEY]).map((t) => t.name)
    expect(names).toEqual(['Paper', 'Night Desk'])
  })

  it('removing one keeps the others', async () => {
    const { result } = renderHook(() => useWatchlistTemplates(), { wrapper })
    await flush()
    await act(async () => { release() })
    await flush(30)
    act(() => { result.current.saveTemplate({ name: 'Clean', settings: {} }) })
    await flush(30)
    act(() => { result.current.removeTemplate('tpl-paper') })
    await flush(30)
    expect(JSON.parse(server[WATCHLIST_TEMPLATES_KEY]).map((t) => t.name)).toEqual(['Clean'])
  })
})
