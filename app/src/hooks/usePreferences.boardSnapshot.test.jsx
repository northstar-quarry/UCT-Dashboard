// (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 1) THE PROVISIONAL BOARD IN THE PREFERENCES HOOK (lib/boardSnapshot.js).
//   HP1 while the cache holds nothing, an armed record stands in for its keys (unkeyed and keyed readers), `provisional`
//   HP2 ⛔ NOTHING IS WRITTEN while it stands: setPref is refused with no request (red first: the refusal line)
//   HP3 once the server answers, its values win and `provisional` is false; a write then goes out
//   HP4 ⛔ another member's record is never served
//   HP5 (review of #3357, a) another key's write is HELD until the read lands, never dropped; a board key stays refused
//   HP6 (review of #3357, b) the signed-in mark cleared: never served, and deleted
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import usePreferences, { __resetRevisionStateForTests } from './usePreferences'
import { armBoardSnapshot, BOARD_SNAPSHOT_KEY, BOARD_SNAPSHOT_FLAG_KEY, __resetBoardSnapshotForTests } from '../lib/boardSnapshot'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetBootFetchForTests } from '../lib/bootFetch'

const SNAP_BOARD = '{"widgets":[{"id":"s1"}],"cols":24,"version":1}'
const SERVER_BOARD = '{"widgets":[{"id":"srv"}],"cols":24,"version":1}'
let answer
let release
const POSTS = () => globalThis.fetch.mock.calls.filter(([, init]) => init && init.method === 'POST')

beforeEach(() => {
  localStorage.clear()
  __resetBoardSnapshotForTests(); __resetPrefsSessionForTests(); __resetRevisionStateForTests(); __resetBootFetchForTests()
  localStorage.setItem(BOARD_SNAPSHOT_FLAG_KEY, '1')
  localStorage.setItem('uct.signedIn.v1', '1')
  localStorage.setItem(BOARD_SNAPSHOT_KEY, JSON.stringify({ v: 1, userId: 'A', rev: 'dark|', at: Date.now(), prefs: { charts_workspace_layout: SNAP_BOARD, chart_settings: '{"extendedHoursShading":false}' } }))
  answer = new Promise((r) => { release = r })
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    await answer
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ charts_workspace_layout: SERVER_BOARD }) }
  })
})
afterEach(() => { delete globalThis.fetch; __resetBoardSnapshotForTests() })

let api = null
let keyedApi = null
function Plain() { api = usePreferences(); return null }
function Keyed() { keyedApi = usePreferences(true, { keys: ['chart_settings'] }); return null }
const mount = () => {
  const map = new Map()
  return render(<SWRConfig value={{ provider: () => map }}><Plain /><Keyed /></SWRConfig>)
}

describe('the provisional board', () => {
  it('HP1 stands in for its keys while nothing is cached (unkeyed and keyed readers)', () => {
    publishPrefsUser('A')
    armBoardSnapshot()
    mount()
    expect(api.provisional).toBe(true)
    expect(api.loading).toBe(true)
    expect(api.prefs.charts_workspace_layout).toBe(SNAP_BOARD)
    expect(keyedApi.prefs.chart_settings).toBe('{"extendedHoursShading":false}')
    expect(keyedApi.prefs.charts_workspace_layout).toBeUndefined()   // a keyed reader sees its keys only
  })

  it('HP2 nothing is written while it stands: setPref refused, no request', async () => {
    publishPrefsUser('A')
    armBoardSnapshot()
    mount()
    let r
    await act(async () => { r = await api.setPref('charts_workspace_groups', '{"A":"NVDA"}') })
    expect(r).toBe(false)
    expect(POSTS()).toHaveLength(0)
    expect(api.prefs.charts_workspace_groups).toBeUndefined()
  })

  it('HP3 the server answer wins; then a write goes out', async () => {
    publishPrefsUser('A')
    armBoardSnapshot()
    mount()
    await act(async () => { release() })
    await waitFor(() => expect(api.provisional).toBe(false))
    expect(api.prefs.charts_workspace_layout).toBe(SERVER_BOARD)
    expect(api.prefs.chart_settings).toBeUndefined()   // the record no longer stands in
    await act(async () => { await api.setPref('charts_workspace_groups', '{"A":"NVDA"}') })
    expect(POSTS()).toHaveLength(1)
  })

  it('HP5 (review of #3357, a) a key the record does NOT hold is held until the read lands, then written; a board key stays refused', async () => {
    publishPrefsUser('A')
    armBoardSnapshot()
    mount()
    let other, board
    await act(async () => {
      const o = api.setPref('watchlist_columns', '{"v":2}')
      board = await api.setPref('charts_workspace_groups', '{"A":"NVDA"}')
      expect(POSTS()).toHaveLength(0)                                  // nothing goes while the record stands in
      release()
      other = await o
    })
    expect(board).toBe(false)
    expect(other).not.toBe(false)
    const sent = POSTS().map(([, init]) => JSON.parse(init.body).key)
    expect(sent).toEqual(['watchlist_columns'])
  })

  it('HP6 (review of #3357, b) the signed-in mark cleared: the record is not served, and is gone', () => {
    publishPrefsUser('A')
    armBoardSnapshot()
    localStorage.removeItem('uct.signedIn.v1')
    mount()
    expect(api.provisional).toBe(false)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })

  it('HP4 another member\'s record is never served', () => {
    publishPrefsUser('B')
    armBoardSnapshot()
    mount()
    expect(api.provisional).toBe(false)
    expect(api.prefs.charts_workspace_layout).toBeUndefined()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
})
