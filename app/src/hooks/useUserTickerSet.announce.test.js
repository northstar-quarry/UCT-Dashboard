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
    expect(await userListsFetcher(USER_LISTS_URL)).toEqual([])
    expect(got).not.toHaveBeenCalled()
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: async () => [{ id: 7, items: [] }] })))
    await userListsFetcher(USER_LISTS_URL)
    expect(got).toHaveBeenCalledWith([{ id: 7, items: [] }])
  })
})
