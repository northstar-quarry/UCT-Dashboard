// (2026-11-29, 3C) the app shell's member-lists fetcher announces each OK answer (lib/userListsUrl.js), so the page's
// /charts boot seeds the watchlists' first quotes from this ONE read; a refused read announces nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('./useFlagged', () => ({ default: () => ({ flagged: [] }), useFlagged: () => ({ flagged: [] }) }))
import { userListsFetcher, USER_LISTS_URL } from './useUserTickerSet'
import { __resetUserListsAnswerForTests, onUserListsAnswer } from '../lib/userListsUrl'

describe('userListsFetcher announces its answer', () => {
  beforeEach(() => __resetUserListsAnswerForTests())
  afterEach(() => vi.unstubAllGlobals())
  it('an OK answer is announced; a refused one is not', async () => {
    const got = vi.fn()
    onUserListsAnswer(got)
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 401, json: async () => ({}) })))
    await expect(userListsFetcher(USER_LISTS_URL)).rejects.toMatchObject({ status: 401 })
    expect(got).not.toHaveBeenCalled()
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: async () => [{ id: 7, items: [] }] })))
    await userListsFetcher(USER_LISTS_URL)
    expect(got).toHaveBeenCalledWith([{ id: 7, items: [] }])
  })
  // (2026-12-23) a server error is a FAILED read, never "no lists": it answered [] and Today's card read a member with
  // lists as one with none, with no Retry.
  it('a server error rejects with its status; it is never an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 503, json: async () => ({ detail: 'down' }) })))
    await expect(userListsFetcher(USER_LISTS_URL)).rejects.toMatchObject({ status: 503 })
  })
})
