// review-6522 R3-3 ("Q5") — A REFRESH THAT DOES NOT REDRAW THE BOARD DOES NOT MOVE THE BOARD'S BASE.
//
// The Charts board seeds its layout, its origin pointer and its linked symbols ONCE and holds its own copy
// (`noteBoardSeeded`). Before this, every `refreshPreferences()` moved those keys' base (value and revision) to the
// server's copy, also when the caller did not re-seed the board from it (UCT Agent's digest, the journal layout editor
// and adopt sheet while the board is kept alive, the re-read after this window's own apply). The board on screen then
// read as having DELETED whatever another window had added, and its next ordinary save (or a failed save's resend,
// through the rebase) dropped it. Now a refresh leaves the held keys' base, and only the keys the board then RE-SEEDS
// from the answer (it says `noteBoardSeeded` with what it drew: review-6531 F1) take it; any other keeps it, so the next
// save names the old revision, answers 409 if another window wrote meanwhile, and goes through the one reconciler
// (`rebaseRefused`).
//
// The "board" here is a holder seeded through lib/workspaceConflict (what ChartsWorkspace calls), so the rails also
// prove the hook registered its handlers there.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { mutate as mutateGlobal } from 'swr'
import usePreferences, {
  PREFS_URL, __resetRevisionStateForTests, __setAdoptTimingForTests, __setResendTimingForTests, refreshPreferences,
  resetPreferencesState,
} from './usePreferences'
import { onPreferenceSaveFailed, onWorkspaceAdopt, noteBoardSeeded, releaseBoardSeeds } from '../lib/workspaceConflict'

const LAYOUT = 'charts_workspace_layout'
const POINTER = 'charts_active_template'
const GROUPS = 'charts_workspace_groups'
const widget = (id, tf = 'D') => ({ id, type: 'chart', x: 0, y: 0, w: 12, h: 20, opts: { tf } })
const board = (ids, tf = 'D') => JSON.stringify({ version: 2, cols: 24, widgets: ids.map((id) => widget(id, tf)) })
const ptr = (id) => JSON.stringify({ id, name: `L${id}`, scope: 'user' })
const ids = (ser) => JSON.parse(ser).widgets.map((w) => `${w.id}:${w.opts.tf}`).join(',')

const BASE = 10
const CAP = 40
const WINDOW = 400

let server
let readVersion
let posts
let supersedes
let answers
let changedAt
let holder
let reads          // queued answers for the next GETs (a function); empty => the server's own

const ok = (version) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, version }) })
const status = (s, body = {}) => ({ ok: s >= 200 && s < 300, status: s, headers: { get: () => null }, json: async () => body })
const http500 = () => status(500, { detail: 'boom' })

function serverSets(prefs, version) {
  server = { ...server, ...prefs }
  for (const k of Object.keys(prefs)) changedAt[k] = version
  readVersion = version
}
// write_pref_checked: refused when the key changed after the base this window named
function serverAnswer(body) {
  if ((changedAt[body.key] || 0) > (body.base_version ?? 0)) {
    return status(409, { detail: { code: 'workspace_conflict', key: body.key, head_version: readVersion, message: 'm' } })
  }
  serverSets({ [body.key]: body.value }, readVersion + 1)
  return ok(readVersion)
}
function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      if (String(url).includes('/api/workspace/doc/supersede')) {
        supersedes.push(body)
        return status(200, { kept: true, version: readVersion })
      }
      posts.push({ body })
      const next = answers.shift()
      return next ? next(body) : serverAnswer(body)
    }
    const nextRead = reads.shift()
    if (nextRead) return nextRead()
    const v = readVersion
    const snapshot = { ...server }
    return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'x-workspace-doc' ? `document; v=${v}` : null) },
      json: async () => snapshot }
  })
}
async function mount() {
  const r = renderHook(() => usePreferences())
  await waitFor(() => expect(r.result.current.loading).toBe(false))
  return r
}
/** What ChartsWorkspace does on its first load: seed the board once from the preferences, and hold that copy. */
function seedBoard(h = holder) {
  noteBoardSeeded(h, { [LAYOUT]: server[LAYOUT], [POINTER]: server[POINTER], [GROUPS]: server[GROUPS] })
}
const sleep = (ms) => act(() => new Promise((res) => { setTimeout(res, ms) }))
/** Another window or device adds a widget to the board (an edit, not a replacement). */
function otherWindowAdds(id) {
  const cur = JSON.parse(server[LAYOUT])
  cur.widgets.push(widget(id))
  serverSets({ [LAYOUT]: JSON.stringify(cur) }, readVersion + 1)
}
/** The merged-save state: the other window added w-other, this window's save 409ed and was merged onto it. */
async function mergedState(result) {
  otherWindowAdds('w-other')
  await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
  expect(ids(server[LAYOUT])).toBe('w-chart:W,w-watchlist:W,w-other:D')
}

beforeEach(async () => {
  __resetRevisionStateForTests()
  __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 0 })
  __setResendTimingForTests({ base: BASE, cap: CAP, window: WINDOW, resume: 0 })
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; supersedes = []; answers = []; changedAt = {}; reads = []
  server = { [LAYOUT]: board(['w-chart', 'w-watchlist']), [POINTER]: ptr(1), [GROUPS]: JSON.stringify({ A: 'AAPL', B: 'MSFT' }), theme: 'oled' }
  readVersion = 7
  holder = {}
  install()
})
afterEach(() => {
  releaseBoardSeeds(holder)
  delete globalThis.fetch
  __resetRevisionStateForTests()
  __setAdoptTimingForTests(null)
  __setResendTimingForTests(null)
})

describe('a refresh that does not redraw the board (digest, journal layout editor, adopt sheet, own apply)', () => {
  it('Q5: merged state, a 500, a refresh, another window adds w-x, the resend 409s and rebases: w-other SURVIVES', async () => {
    const { result } = await mount()
    seedBoard()
    await mergedState(result)
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'M')) })   // fails
    await act(async () => { await refreshPreferences() })
    otherWindowAdds('w-x')
    await sleep(150)
    expect(ids(server[LAYOUT])).toBe('w-chart:M,w-watchlist:M,w-other:D,w-x:D')
  })

  it('the other window\'s widget survives this window\'s next ordinary edit (no merged state before)', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')                                   // version 8; this board never redraws
    await act(async () => { await refreshPreferences() })        // e.g. UCT Agent's digest
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'E')) })
    expect(ids(server[LAYOUT])).toBe('w-chart:E,w-watchlist:E,w-other:D')
    // the save named the revision the board was built from, and the one reconciler (the 409 rebase) merged it
    expect(posts[0].body.base_version).toBe(7)
    expect(posts).toHaveLength(2)
  })

  it('merged state, a refresh, then the next ordinary edit: w-other survives', async () => {
    const { result } = await mount()
    seedBoard()
    await mergedState(result)
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'E')) })
    expect(ids(server[LAYOUT])).toBe('w-chart:E,w-watchlist:E,w-other:D')
  })

  it('the linked symbols are held too: another window\'s symbol survives this window\'s next symbol change', async () => {
    const { result } = await mount()
    seedBoard()
    serverSets({ [GROUPS]: JSON.stringify({ A: 'AAPL', B: 'NVDA' }) }, readVersion + 1)   // the desktop app moved B
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(GROUPS, JSON.stringify({ A: 'TSLA', B: 'MSFT' })) })   // this board still shows B=MSFT
    expect(JSON.parse(server[GROUPS])).toEqual({ A: 'TSLA', B: 'NVDA' })
  })

  it('a real deletion by this window is still a deletion', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'])) })      // the member closed w-watchlist
    expect(ids(server[LAYOUT])).toBe('w-chart:D,w-other:D')
  })

  it('a real deletion in the merged state, after a refresh, is still a deletion', async () => {
    const { result } = await mount()
    seedBoard()
    await mergedState(result)
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-watchlist'], 'W')) })   // the member closed w-chart
    expect(ids(server[LAYOUT])).toBe('w-watchlist:W,w-other:D')
  })

  it('a key the screen reads from the cache still moves (unchanged): its next save goes at the refreshed revision', async () => {
    const K = 'chart_settings'
    server = { ...server, [K]: '{"v":0}' }
    const { result } = await mount()
    seedBoard()
    serverSets({ [K]: '{"v":5}' }, readVersion + 1)
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(K, '{"v":6}') })
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toMatchObject({ key: K, value: '{"v":6}', base_version: 8 })
  })

  it('a board that is gone holds nothing: with no board mounted, a refresh moves the board keys as before', async () => {
    const { result } = await mount()
    seedBoard()
    releaseBoardSeeds(holder)
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist', 'w-other'], 'E')) })
    expect(posts).toHaveLength(1)
    expect(posts[0].body.base_version).toBe(8)
  })

  it('a remount that seeds from exactly the refreshed answer takes it as its base (and its revision)', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })        // deferred: the mounted board still shows the old copy
    const kept = holder                                          // (it stays held: a seed, not a release, moves the base here)
    holder = {}
    seedBoard()                                                  // a new board is built from the cache = that answer
    releaseBoardSeeds(kept)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'])) })   // it removed w-other
    expect(posts).toHaveLength(1)
    expect(posts[0].body.base_version).toBe(8)
    expect(ids(server[LAYOUT])).toBe('w-chart:D,w-watchlist:D')
  })

  it('(review-6531 F2) the <Activity> route keep hides the board WITHOUT releasing it: a refresh while hidden, then reveal + edit keeps w-other', async () => {
    const { result } = await mount()
    const seeded = { [LAYOUT]: server[LAYOUT], [POINTER]: server[POINTER], [GROUPS]: server[GROUPS] }
    noteBoardSeeded(holder, seeded)
    // hidden: the hold effect's cleanup runs but keeps the hold (ChartsWorkspace `routeHiddenRef`; its own rail is in
    // ChartsWorkspace.adoptBoard.test.jsx). A digest / journal editor refresh while hidden:
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })
    noteBoardSeeded(holder, seeded)                              // revealed: the hold effect holds the same seeds again
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'E')) })   // never redrew
    expect(ids(server[LAYOUT])).toBe('w-chart:E,w-watchlist:E,w-other:D')
  })

  it('(review-6531 F4) a 200 with no object body moves nothing, not the revision either: the next edit still merges', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')                                   // version 8
    const v = readVersion
    reads.push(() => ({ ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'x-workspace-doc' ? `document; v=${v}` : null) },
      json: async () => null }))
    let got
    await act(async () => { got = await refreshPreferences() })
    expect(got).toBeNull()
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'E')) })
    expect(posts[0].body.base_version).toBe(7)                   // the revision the board was built from
    expect(ids(server[LAYOUT])).toBe('w-chart:E,w-watchlist:E,w-other:D')
  })

  it('(review-6531 F4) a 200 with no object body, no board mounted: a cache-driven key keeps its revision too', async () => {
    const K = 'chart_settings'
    server = { ...server, [K]: '{"v":0}' }
    const { result } = await mount()
    serverSets({ [K]: '{"v":5}' }, readVersion + 1)
    const v = readVersion
    reads.push(() => ({ ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'x-workspace-doc' ? `document; v=${v}` : null) },
      json: async () => 'not an object' }))
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(K, '{"v":6}') })
    expect(posts[0].body.base_version).toBe(7)                   // never paired with a version this window did not read
  })

  it('CONTROL: another board built from anything else (the cache moved on since) takes nothing; the 409 merge decides', async () => {
    const { result } = await mount()
    seedBoard()                                                  // a board that still holds its copy (kept, hidden)
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })        // deferred answer: ...,w-other
    otherWindowAdds('w-y')                                       // landed in the cache by another route (member sync)
    const h2 = {}
    try {
      seedBoard(h2)                                              // a second board built from ...,w-other,w-y: not that answer
      await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist', 'w-other', 'w-y'], 'E')) })
      expect(posts[0].body.base_version).toBe(7)                 // not the deferred answer's 8
      expect(ids(server[LAYOUT])).toBe('w-chart:E,w-watchlist:E,w-other:E,w-y:E')
    } finally { releaseBoardSeeds(h2) }
  })
})

describe('a refresh the board re-seeds from: only the keys it re-seeds move', () => {
  /** What ChartsWorkspace does after a restore / refused apply / adopt re-read: says which values it redrew. */
  const reseed = (keys) => noteBoardSeeded(holder, Object.fromEntries(keys.map((k) => [k, server[k]])))

  it('version restore / refused apply (layout re-seeded): the board shows the answer, so the answer is the base', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })
    reseed([LAYOUT, POINTER])
    // the board now shows w-other; the member removes it: that IS a deletion, sent at the refreshed revision
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'])) })
    expect(posts).toHaveLength(1)
    expect(posts[0].body.base_version).toBe(8)
    expect(ids(server[LAYOUT])).toBe('w-chart:D,w-watchlist:D')
  })

  it('a failed save is NOT resent over a restore the board re-seeded from (review-6522 #1 holds with a board mounted)', async () => {
    const { result } = await mount()
    seedBoard()
    const seen = []
    const off = onPreferenceSaveFailed((e) => seen.push(e))
    try {
      answers.push(http500)
      await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
      serverSets({ [LAYOUT]: board(['r1']) }, readVersion + 2)                          // /restore wrote the restored board
      await act(async () => { await refreshPreferences(); reseed([LAYOUT, POINTER]) })  // handleVersionRestored re-seeds
      await sleep(120)
      expect(posts).toHaveLength(1)                                                       // only the first, failed attempt
      expect(ids(server[LAYOUT])).toBe('r1:D')
      expect(seen.some((e) => e.superseded)).toBe(true)
    } finally { off() }
  })

  it('an adopt\'s re-read re-seeds the board (phase loaded): the held keys take the adopted board as their base', async () => {
    const { result } = await mount()
    seedBoard()
    const phases = []
    // the board's 'loaded' handler re-seeds the layout and its pointer from the adopted answer
    const off = onWorkspaceAdopt((e) => {
      phases.push(e.phase)
      if (e.phase === 'loaded') noteBoardSeeded(holder, { [LAYOUT]: e.fresh[LAYOUT], [POINTER]: e.fresh[POINTER] })
    })
    try {
      // the other window REPLACED the board (another layout opened): this window's save is adopted, not merged
      serverSets({ [LAYOUT]: board(['t1', 't2']), [POINTER]: ptr(2) }, readVersion + 1)
      await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
      await sleep(80)
      expect(phases).toContain('loaded')
      const n = posts.length
      // the board shows t1,t2 now; the member removes t2: a deletion, at the adopted revision, no 409
      await act(async () => { await result.current.setPref(LAYOUT, board(['t1'])) })
      expect(posts.length - n).toBe(1)
      expect(ids(server[LAYOUT])).toBe('t1:D')
    } finally { off() }
  })

  it('(review-6531 F1, probe P1) the refused apply re-seeds the layout and pointer, NOT the linked symbols: the other device\'s symbol survives', async () => {
    const { result } = await mount()
    seedBoard()
    serverSets({ [GROUPS]: JSON.stringify({ A: 'AAPL', B: 'NVDA' }) }, readVersion + 1)   // the desktop app moved B
    await act(async () => { await refreshPreferences(); reseed([LAYOUT, POINTER]) })      // ChartsWorkspace r.status === 'conflict'
    // groupSymsStore still {A:AAPL,B:MSFT}; the member picks C (writeGroups writes the whole store)
    await act(async () => { await result.current.setPref(GROUPS, JSON.stringify({ A: 'AAPL', B: 'MSFT', C: 'TSLA' })) })
    expect(JSON.parse(server[GROUPS])).toEqual({ A: 'AAPL', B: 'NVDA', C: 'TSLA' })
  })

  it('(review-6531 F1) a restore that DOES re-seed the linked symbols: they take the answer (a change there is a change)', async () => {
    const { result } = await mount()
    seedBoard()
    serverSets({ [GROUPS]: JSON.stringify({ A: 'AAPL', B: 'NVDA' }) }, readVersion + 1)
    await act(async () => { await refreshPreferences(); reseed([LAYOUT, POINTER, GROUPS]) })   // the board shows B=NVDA now
    await act(async () => { await result.current.setPref(GROUPS, JSON.stringify({ A: 'AAPL', B: 'AMD' })) })
    expect(posts).toHaveLength(1)
    expect(posts[0].body.base_version).toBe(8)
    expect(JSON.parse(server[GROUPS])).toEqual({ A: 'AAPL', B: 'AMD' })
  })
})

describe('(review-6531 R2-1) a hold ends with its board: never a frozen base', () => {
  /** The other device opened another layout; a digest refresh ran while this board held its copy. */
  async function replacedElsewhereWhileHeld() {
    serverSets({ [LAYOUT]: board(['t1', 't2']), [POINTER]: ptr(2) }, readVersion + 1)
    await act(async () => { await refreshPreferences() })
  }
  /** Three cache-driven layout writes (mainChartWriter route 2: a popup's settings patched onto the cached t1,t2). */
  async function threeCacheWrites(result) {
    for (let i = 0; i < 3; i += 1) {
      await act(async () => { await result.current.setPref(LAYOUT, board(['t1', 't2'], `S${i}`)) })
      await sleep(80)
    }
  }

  it('R2-P2 belt and braces: the board is gone by a path that released nothing: the hold is dropped, the writes SAVE', async () => {
    const { result } = await mount()
    let alive = true
    holder = { isAlive: () => alive }
    seedBoard()
    await replacedElsewhereWhileHeld()
    alive = false                                                // its root element left the document
    await threeCacheWrites(result)
    expect(ids(server[LAYOUT])).toBe('t1:S2,t2:S2')
    // the hold is found dead at the FIRST write's send, which already counts as owed, so that one write still names the
    // old revision (it could be the gone board's own unmount flush: never sent whole at the new one) and is kept in
    // Version History; its adopt re-read finds no hold, and every later write saves. At most one, never "every write".
    expect(supersedes.length).toBeLessThanOrEqual(1)
    expect(posts.slice(-2).every((p) => p.body.base_version >= 8)).toBe(true)
  })

  it('the route keep drops the hidden board (dispose -> releaseBoardSeeds): the deferred answer is the base, all three writes save', async () => {
    const { result } = await mount()
    seedBoard()
    await replacedElsewhereWhileHeld()
    releaseBoardSeeds(holder)
    await threeCacheWrites(result)
    expect(ids(server[LAYOUT])).toBe('t1:S2,t2:S2')
    expect(supersedes).toHaveLength(0)
    expect(posts[0].body.base_version).toBe(8)                   // the answer the hold had deferred, at its revision
  })

  it('a release while a write of the key is still owed keeps the old base: that write 409s and merges (never sent whole at the new one)', async () => {
    const { result } = await mount()
    seedBoard()
    otherWindowAdds('w-other')                                   // v8
    await act(async () => { await refreshPreferences() })        // deferred: ...,w-other
    answers.push(http500)                                        // this board's save fails: owed, resent later
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'U')) })
    releaseBoardSeeds(holder)                                    // the board goes (its unsaved board is still owed)
    await sleep(150)                                             // the resend
    expect(ids(server[LAYOUT])).toBe('w-chart:U,w-watchlist:U,w-other:D')
  })

  it('sign-out / member change (resetPreferencesState): the next member inherits no hold', async () => {
    await mount()
    seedBoard()                                                  // member A's board, never released
    resetPreferencesState()
    await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
    const { result } = await mount()                             // member B's first read
    await act(async () => { await refreshPreferences() })        // B's base is taken for certain
    otherWindowAdds('w-other')
    await act(async () => { await refreshPreferences() })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist', 'w-other'], 'E')) })
    expect(posts).toHaveLength(1)
    expect(posts[0].body.base_version).toBe(8)                   // not held: the refresh moved it, as for any cache key
  })
})
