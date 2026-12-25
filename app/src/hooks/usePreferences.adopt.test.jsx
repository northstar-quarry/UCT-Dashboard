// review-6504 #10 — A BOARD REPLACED IN ANOTHER WINDOW IS ADOPTED, NEVER MERGED INTO OR REVERTED.
//
// Window A has an autosave pending when window B (another monitor, the desktop app) applies a template. A's save names
// the revision it loaded at, the server refuses it (409), and A re-reads. The re-read board is a REPLACEMENT (the
// origin pointer moved: lib/boardRebase.js), so A must not re-apply its widgets onto it: it keeps its refused board in
// Version History (`/api/workspace/doc/supersede`), sends nothing more of the key until it has read the server's copy,
// and tells the board to re-seed (`onWorkspaceAdopt`). The server half is tests/test_workspace_layout_cas.py.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { mutate as mutateGlobal } from 'swr'
import usePreferences, { PREFS_URL, refreshPreferences, onWorkspaceConflict, onWorkspaceAdopt, __resetRevisionStateForTests } from './usePreferences'

const LAYOUT = 'charts_workspace_layout'
const POINTER = 'charts_active_template'
const board = (ids, tf = 'D') => JSON.stringify({ version: 2, cols: 24, widgets: ids.map((id) => ({ id, type: 'chart', x: 0, y: 0, w: 12, h: 20, opts: { tf } })) })
const ptr = (id) => JSON.stringify({ id, name: `L${id}`, scope: 'user' })

let server
let readVersion
let posts          // POST /api/auth/preferences bodies
let supersedes     // POST /api/workspace/doc/supersede bodies
let answer
let supersedeAnswer

const ok = (version) => ({ ok: true, status: 200, json: async () => ({ ok: true, version }) })
const conflict = (code = 'workspace_conflict') => ({ ok: false, status: 409, json: async () => ({ detail: { code, key: LAYOUT, head_version: readVersion, message: 'm' } }) })

function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      if (String(url).includes('/api/workspace/doc/supersede')) { supersedes.push(body); return supersedeAnswer(body) }
      posts.push(body)
      return answer(body)
    }
    const v = readVersion
    const snapshot = { ...server }
    return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'x-workspace-doc' ? `document; v=${v}` : null) },
      json: async () => snapshot }
  })
}

// The app's own (global) SWR cache: `refreshPreferences` lands its answer there, and so must the test read it.
async function mount() {
  const r = renderHook(() => usePreferences())
  await waitFor(() => expect(r.result.current.loading).toBe(false))
  return r
}

/** Window B applies a template: a new board AND a new origin pointer, one write (v=9). */
function otherWindowAppliesTemplate() {
  serverSets({ [LAYOUT]: board(['t1', 't2', 't3']), [POINTER]: ptr(2) }, 9)
}

let changedAt     // key -> the version that last changed it (the server's per-key compare-and-set)
function serverSets(prefs, version) {
  server = { ...server, ...prefs }
  for (const k of Object.keys(prefs)) changedAt[k] = version
  readVersion = version
}

beforeEach(async () => {
  __resetRevisionStateForTests()
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; supersedes = []; changedAt = {}
  server = { [LAYOUT]: board(['w-chart', 'w-watchlist']), [POINTER]: ptr(1), chart_settings: '{}' }
  readVersion = 7
  // write_pref_checked: refused when the key changed after the base this window named
  answer = (body) => {
    if ((changedAt[body.key] || 0) > body.base_version) return conflict()
    serverSets({ [body.key]: body.value }, readVersion + 1)
    return ok(readVersion)
  }
  // keep_superseded: strict on the head; two versions, no value changes
  supersedeAnswer = (body) => {
    if (body.base_version !== readVersion) return { ok: false, status: 409, json: async () => ({ detail: { error: 'version_conflict' } }) }
    readVersion += 2
    return { ok: true, status: 200, json: async () => ({ kept: true, version: readVersion }) }
  }
  install()
})
afterEach(() => { delete globalThis.fetch; __resetRevisionStateForTests() })

describe('the two-writer race: a template applied elsewhere while this window had a save pending', () => {
  it('⭐ the stale board is NOT re-sent (no revert, no graft): it is kept in the history and the board is adopted', async () => {
    const { result } = await mount()
    const adopted = []
    const conflicts = []
    const offA = onWorkspaceAdopt((e) => adopted.push(e))
    const offC = onWorkspaceConflict((e) => conflicts.push(e))
    otherWindowAppliesTemplate()
    const stale = board(['w-chart', 'w-watchlist'], 'W')       // a timeframe press, still pending
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, stale) })
    offA(); offC()
    expect(r).toBe(false)                                       // not saved, and nothing claims it was
    expect(posts).toHaveLength(1)                               // the refused save, and NO re-applied (merged) one
    expect(posts[0].base_version).toBe(7)
    expect(supersedes).toEqual([{ key: LAYOUT, value: stale, base_version: 9 }])
    expect(adopted).toEqual([{ key: LAYOUT, kept: true }])
    expect(conflicts).toEqual([])                               // adopted, not "reload to see it"
  })

  it('until the server copy is read, later saves of the board are not sent at all; after it, saving resumes on the new revision', async () => {
    const { result } = await mount()
    const off = onWorkspaceAdopt(() => {})                     // a board is listening: it re-reads (below), not the hook
    otherWindowAppliesTemplate()
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart'], 'M')) })   // the old screen, again
    expect(r).toBe(false)
    expect(posts).toHaveLength(1)
    // other keys are untouched by the hold
    await act(async () => { await result.current.setPref('chart_settings', '{"a":1}') })
    expect(posts.at(-1)).toMatchObject({ key: 'chart_settings', base_version: 7 })
    await act(async () => { await refreshPreferences() })
    off()
    expect(result.current.prefs[LAYOUT]).toBe(server[LAYOUT])  // the cache holds the template, not the stale board
    const next = board(['t1', 't2', 't3'], '60')
    await act(async () => { r = await result.current.setPref(LAYOUT, next) })
    expect(r).toBe(true)
    expect(posts.at(-1)).toEqual({ key: LAYOUT, value: next, base_version: readVersion - 1 })
  })

  it('with no board listening, the hook re-reads by itself and the cache holds the server board', async () => {
    const { result } = await mount()
    otherWindowAppliesTemplate()
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(result.current.prefs[LAYOUT]).toBe(server[LAYOUT]))
    const next = board(['t1'], 'W')
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, next) })
    expect(r).toBe(true)
    expect(posts.at(-1).value).toBe(next)
  })

  it('the history entry failing (the head moved again) still adopts, and says nothing was kept', async () => {
    const { result } = await mount()
    const adopted = []
    const off = onWorkspaceAdopt((e) => adopted.push(e))
    otherWindowAppliesTemplate()
    supersedeAnswer = () => ({ ok: false, status: 409, json: async () => ({}) })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    off()
    expect(adopted).toEqual([{ key: LAYOUT, kept: false }])
    expect(posts).toHaveLength(1)
  })

  it('a network failure of the history entry adopts all the same', async () => {
    const { result } = await mount()
    const adopted = []
    const off = onWorkspaceAdopt((e) => adopted.push(e))
    otherWindowAppliesTemplate()
    supersedeAnswer = () => { throw new TypeError('network') }
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    off()
    expect(adopted).toEqual([{ key: LAYOUT, kept: false }])
  })
})

describe('⛔ CONTROLS: what must not change', () => {
  it('an EDIT elsewhere (same board, same pointer: the desktop switched a symbol) is still merged per widget', async () => {
    const { result } = await mount()
    const adopted = []
    const off = onWorkspaceAdopt((e) => adopted.push(e))
    serverSets({ [LAYOUT]: board(['w-chart', 'w-watchlist', 'w-new']) }, 12)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
    off()
    expect(r).toBe(true)
    expect(adopted).toEqual([])
    expect(supersedes).toEqual([])
    const sent = JSON.parse(posts.at(-1).value)
    expect(sent.widgets.map((w) => w.id)).toEqual(['w-chart', 'w-watchlist', 'w-new'])   // theirs kept
    expect(sent.widgets[0].opts.tf).toBe('W')                                             // ours kept
  })

  it('a single window saving alone: every save goes straight through, nothing adopted, nothing superseded', async () => {
    const { result } = await mount()
    const adopted = []
    const off = onWorkspaceAdopt((e) => adopted.push(e))
    for (const tf of ['W', 'M', '60']) {
      let r
      await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], tf)) })
      expect(r).toBe(true)
    }
    off()
    expect(posts.map((p) => p.base_version)).toEqual([7, 8, 9])
    expect(posts.map((p) => JSON.parse(p.value).widgets[0].opts.tf)).toEqual(['W', 'M', '60'])
    expect(supersedes).toEqual([])
    expect(adopted).toEqual([])
  })

  it('an out-of-date page (workspace_revision_required) is refused and told, never adopted', async () => {
    const { result } = await mount()
    const adopted = []
    const conflicts = []
    const offA = onWorkspaceAdopt((e) => adopted.push(e))
    const offC = onWorkspaceConflict((e) => conflicts.push(e))
    otherWindowAppliesTemplate()
    answer = () => conflict('workspace_revision_required')
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    offA(); offC()
    expect(adopted).toEqual([])
    expect(supersedes).toEqual([])
    expect(conflicts.map((e) => e.code)).toEqual(['workspace_revision_required'])
  })

  it('a widget-shaped value on ANOTHER key is never adopted (only the board itself is): it merges as before', async () => {
    const KEY = 'fundamentals_settings'
    server = { ...server, [KEY]: JSON.stringify({ widgets: [{ id: 'x', n: 1 }] }) }
    const { result } = await mount()
    // elsewhere: the pointer moved and no widget id survives — a "replacement" by the board's rule
    serverSets({ [KEY]: JSON.stringify({ widgets: [{ id: 'y', n: 1 }] }), [POINTER]: ptr(2) }, 12)
    let r
    await act(async () => { r = await result.current.setPref(KEY, JSON.stringify({ widgets: [{ id: 'x', n: 2 }] })) })
    expect(r).toBe(true)
    expect(supersedes).toEqual([])
    expect(posts).toHaveLength(2)                                  // refused, then re-applied (merged)
    expect(JSON.parse(posts.at(-1).value).widgets.map((w) => w.id)).toEqual(['y', 'x'])
  })
})
