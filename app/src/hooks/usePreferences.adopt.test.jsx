// review-6504 #10 / review-6508 — A BOARD REPLACED IN ANOTHER WINDOW IS ADOPTED, NEVER MERGED INTO OR REVERTED.
//
// Window A has an autosave pending when window B (another monitor, the desktop app) applies a template. A's save names
// the revision it loaded at, the server refuses it (409), and A re-reads. When the re-read board is a REPLACEMENT
// (lib/boardRebase.js), A does not re-apply its widgets onto it:
//   · it holds every further save of the board (`phase: 'pending'`), counted by preferenceWritesOpen, and re-reads the
//     server's copy with a bounded backoff until one lands (`phase: 'loaded'`, with the fresh prefs);
//   · its refused board — and the newest one it tried to save while held — goes to Version History
//     (`/api/workspace/doc/supersede`), retried and spaced, and the outcome is reported (`phase: 'kept'`).
// The review-6508 repros R1-R3 are rails here. The server half is tests/test_workspace_layout_cas.py.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { mutate as mutateGlobal } from 'swr'
import usePreferences, {
  PREFS_URL, refreshPreferences, onWorkspaceConflict, onWorkspaceAdopt, noteBoardCommitted, preferenceWritesOpen,
  mergeIntoPreferenceCache, settlePreferenceWrites, __resetRevisionStateForTests, __setAdoptTimingForTests,
} from './usePreferences'
import { beginPrefsOp } from '../lib/prefsSession'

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
let failReads      // how many GETs fail (a network error)...
let passReads      // ...after this many more have answered (the refusal's own re-read is one)
let changedAt      // key -> the version that last changed it (the server's per-key compare-and-set)

const ok = (version) => ({ ok: true, status: 200, json: async () => ({ ok: true, version }) })
const conflict = (code = 'workspace_conflict') => ({ ok: false, status: 409, json: async () => ({ detail: { code, key: LAYOUT, head_version: readVersion, message: 'm' } }) })
const status = (s, body = {}) => ({ ok: s >= 200 && s < 300, status: s, json: async () => body })

function serverSets(prefs, version) {
  server = { ...server, ...prefs }
  for (const k of Object.keys(prefs)) changedAt[k] = version
  readVersion = version
}

function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      if (String(url).includes('/api/workspace/doc/supersede')) { supersedes.push(body); return supersedeAnswer(body) }
      posts.push(body)
      return answer(body)
    }
    if (passReads > 0) passReads -= 1
    else if (failReads > 0) { failReads -= 1; throw new TypeError('network') }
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

function events() {
  const seen = []
  const off = onWorkspaceAdopt((e) => seen.push(e))
  return { seen, off, phases: () => seen.map((e) => (e.phase === 'kept' ? `kept:${e.kept}` : e.phase)) }
}

beforeEach(async () => {
  __resetRevisionStateForTests()
  __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 0 })
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; supersedes = []; changedAt = {}; failReads = 0; passReads = 0
  server = { [LAYOUT]: board(['w-chart', 'w-watchlist']), [POINTER]: ptr(1), chart_settings: '{}' }
  readVersion = 7
  // write_pref_checked: refused when the key changed after the base this window named
  answer = (body) => {
    if ((changedAt[body.key] || 0) > body.base_version) return conflict()
    serverSets({ [body.key]: body.value }, readVersion + 1)
    return ok(readVersion)
  }
  // keep_superseded: on whatever the head is now; a base AHEAD of it is 409; two versions, no value changes
  supersedeAnswer = (body) => {
    if (body.base_version > readVersion) return status(409, { detail: { error: 'version_conflict' } })
    readVersion += 2
    return status(200, { kept: true, version: readVersion })
  }
  install()
})
afterEach(() => { delete globalThis.fetch; __resetRevisionStateForTests(); __setAdoptTimingForTests(null) })

describe('the two-writer race: a template applied elsewhere while this window had a save pending', () => {
  it('⭐ the stale board is NOT re-sent (no revert, no graft): it is kept in the history and the server board is loaded', async () => {
    const { result } = await mount()
    const ev = events()
    const conflicts = []
    const offC = onWorkspaceConflict((e) => conflicts.push(e))
    otherWindowAppliesTemplate()
    const stale = board(['w-chart', 'w-watchlist'], 'W')       // a timeframe press, still pending
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, stale) })
    expect(r).toBe(false)                                       // not saved, and nothing claims it was
    await waitFor(() => expect(ev.phases()).toEqual(expect.arrayContaining(['pending', 'loaded', 'kept:true'])))
    ev.off(); offC()
    expect(ev.phases()[0]).toBe('pending')
    expect(posts).toHaveLength(1)                               // the refused save, and NO re-applied (merged) one
    expect(posts[0].base_version).toBe(7)
    expect(supersedes).toEqual([{ key: LAYOUT, value: stale, base_version: 9 }])
    expect(ev.seen.find((e) => e.phase === 'loaded').fresh[LAYOUT]).toBe(server[LAYOUT])
    expect(result.current.prefs[LAYOUT]).toBe(server[LAYOUT])  // the cache holds the template, not the stale board
    expect(conflicts).toEqual([])                               // adopted, not "reload to see it"
    expect(preferenceWritesOpen()).toBe(null)
  })

  it('after the server copy has loaded, saving resumes on the new revision', async () => {
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('loaded'))
    ev.off()
    const next = board(['t1', 't2', 't3'], '60')
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, next) })
    expect(r).toBe(true)
    expect(posts.at(-1)).toEqual({ key: LAYOUT, value: next, base_version: readVersion - 1 })
  })
})

describe('R1 (review-6508 #1): a window\'s OWN template apply is never "replaced elsewhere"', () => {
  function ownApply(tpl, version) {
    // commitBoard: the cache takes the patch (pending), /apply moves the head, and its answer is noted
    const op = beginPrefsOp()
    mergeIntoPreferenceCache(LAYOUT, tpl, op, { pending: true })
    mergeIntoPreferenceCache(POINTER, ptr(2), op, { pending: true })
    serverSets({ [LAYOUT]: tpl, [POINTER]: ptr(2) }, version)
    settlePreferenceWrites([LAYOUT, POINTER])
  }

  it('an edit right after its own apply (before any re-read lands) saves on the apply\'s version: no 409, nothing adopted', async () => {
    const { result } = await mount()
    const ev = events()
    const tpl = board(['t1', 't2'])
    ownApply(tpl, 8)
    noteBoardCommitted({ [LAYOUT]: tpl, [POINTER]: ptr(2) }, 8)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['t1', 't2'], 'W')) })
    ev.off()
    expect(r).toBe(true)
    expect(posts.map((p) => p.base_version)).toEqual([8])
    expect(supersedes).toEqual([])
    expect(ev.seen).toEqual([])
  })

  it('⭐ R4 (review-6508 round 2, R2-1): own apply T, adopt L from elsewhere, the other window re-opens T -> ADOPTED, never grafted', async () => {
    const { result } = await mount()
    const ev = events()
    // A applies template T itself (commitBoard -> /apply -> noteBoardCommitted)
    const T = board(['t1', 't2'])
    serverSets({ [LAYOUT]: T, [POINTER]: ptr(2) }, 8)
    noteBoardCommitted({ [LAYOUT]: T, [POINTER]: ptr(2) }, 8)
    // B opens layout L (pointer 3); A has a pending edit on T -> adopted
    serverSets({ [LAYOUT]: board(['l1', 'l2']), [POINTER]: ptr(3) }, 9)
    await act(async () => { await result.current.setPref(LAYOUT, board(['t1', 't2'], 'W')) })
    await waitFor(() => expect(ev.phases().filter((p) => p === 'loaded')).toHaveLength(1))
    const postsBefore = posts.length
    // the member now works on L in A; meanwhile B re-opens T
    serverSets({ [LAYOUT]: T, [POINTER]: ptr(2) }, readVersion + 1)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['l1', 'l2'], 'M')) })
    await waitFor(() => expect(ev.phases().filter((p) => p === 'loaded')).toHaveLength(2))
    ev.off()
    expect(r).toBe(false)
    const sent = posts.slice(postsBefore).map((p) => JSON.parse(p.value).widgets.map((w) => w.id))
    expect(sent).toEqual([['l1', 'l2']])                         // the refused save only: nothing re-applied onto T
    expect(JSON.parse(server[LAYOUT]).widgets.map((w) => w.id)).toEqual(['t1', 't2'])   // B's choice stands
    expect(ev.phases().filter((p) => p === 'pending')).toHaveLength(2)
    expect(supersedes.map((b) => b.value)).toContain(board(['l1', 'l2'], 'M'))           // and A's change is kept
  })
})

describe('R2 (review-6508 #2): a held board is always released, and nothing tried while held is silently dropped', () => {
  it('the re-read fails (no board listening): it is retried with backoff; meanwhile saves are counted as unsaved; then they resume', async () => {
    const { result } = await mount()
    otherWindowAppliesTemplate()
    passReads = 1; failReads = 3                                // the refusal's re-read answers; the next three fail
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    const held = []
    for (const tf of ['60', 'M']) {
      let r
      await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart'], tf)) })
      held.push(r)
      if (failReads > 0) expect(preferenceWritesOpen()).toBe('a setting not yet saved')
    }
    expect(held).toEqual([false, false])
    expect(posts).toHaveLength(1)                               // nothing of the stale board went to the board
    await waitFor(() => expect(result.current.prefs[LAYOUT]).toBe(server[LAYOUT]))
    // the newest board tried while held reached the history too, not just the first refused one
    await waitFor(() => expect(supersedes.map((b) => b.value)).toEqual([board(['w-chart'], 'W'), board(['w-chart'], 'M')]))
    expect(preferenceWritesOpen()).toBe(null)
    const next = board(['t1'], 'W')
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, next) })
    expect(r).toBe(true)
    expect(posts.at(-1).value).toBe(next)
  })

  it('any good preferences read starts the re-read at once, instead of waiting out the backoff', async () => {
    __setAdoptTimingForTests({ base: 60000, cap: 60000, spacing: 0 })
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    passReads = 1; failReads = 1                                // the hold's first re-read fails: the next is 60 s away
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await new Promise((res) => setTimeout(res, 30))
    expect(ev.phases()).not.toContain('loaded')
    await act(async () => { await mutateGlobal(PREFS_URL) })    // a background revalidate answers
    await waitFor(() => expect(ev.phases()).toContain('loaded'))
    ev.off()
  })

  it('a member change while held drops the hold and its timers: the next member is never held', async () => {
    const { result } = await mount()
    otherWindowAppliesTemplate()
    passReads = 1; failReads = 100
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
    __resetRevisionStateForTests()
    expect(preferenceWritesOpen()).toBe(null)
  })
})

describe('R3 (review-6508 #3): the refused board always reaches Version History, or the member is told it did not', () => {
  it('the other window saves again between the re-read and the supersede: still kept', async () => {
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    const real = supersedeAnswer
    supersedeAnswer = (body) => { serverSets({ chart_settings: '{"b":1}' }, readVersion + 1); return real(body) }
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('kept:true'))
    ev.off()
    expect(supersedes).toHaveLength(1)
  })

  it('rate-limited (429 + retry_after): it waits and sends again; the wait spends no retry', async () => {
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    const real = supersedeAnswer
    let n = 0
    supersedeAnswer = (body) => (++n <= 6 ? status(429, { detail: { error: 'too_soon', retry_after: 0.001 } }) : real(body))
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('kept:true'))
    ev.off()
    expect(supersedes).toHaveLength(7)                          // more than KEEP_MAX_TRIES: waits are not failures
  })

  it('a network failure is retried for a bounded time; one that never recovers is reported as not kept', async () => {
    __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 0, keepWindow: 120 })
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    supersedeAnswer = () => { throw new TypeError('network') }
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('kept:false'))
    const n = supersedes.length
    await new Promise((res) => setTimeout(res, 80))
    ev.off()
    expect(n).toBeGreaterThan(3)                                // retried...
    expect(supersedes).toHaveLength(n)                          // ...then given up: no request after the report
  })

  it('(R2-2) an outage longer than five quick tries (a deploy) is waited out: the board still reaches history', async () => {
    __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 0, keepWindow: 10000 })
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    const real = supersedeAnswer
    let n = 0
    supersedeAnswer = (body) => {
      n += 1
      if (n <= 4) throw new TypeError('network')               // the pod is down...
      if (n <= 8) return status(503)                            // ...then answering 503 while it starts
      return real(body)
    }
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('kept:true'), { timeout: 3000 })
    ev.off()
    expect(ev.phases()).not.toContain('kept:false')
    expect(supersedes).toHaveLength(9)
  })

  it('(R2-3) a second and third adopt while the first keep spaces the next: every refused board reaches history, in order', async () => {
    __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 150 })
    const { result } = await mount()
    const ev = events()
    const stale = []
    for (let i = 1; i <= 3; i += 1) {
      serverSets({ [LAYOUT]: board([`x${i}`]), [POINTER]: ptr(10 + i) }, readVersion + 1)
      const mine = board(i === 1 ? ['w-chart', 'w-watchlist'] : [`x${i - 1}`], 'W')
      stale.push(mine)
      await act(async () => { await result.current.setPref(LAYOUT, mine) })
      await waitFor(() => expect(ev.phases().filter((p) => p === 'loaded')).toHaveLength(i))
    }
    await waitFor(() => expect(supersedes.map((b) => b.value)).toEqual(stale), { timeout: 3000 })
    ev.off()
    expect(ev.phases()).not.toContain('kept:false')
  })

  it('(R2-3) the queue is bounded per key: past three waiting, the oldest waiting one is dropped AND reported not kept', async () => {
    __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 60000 })
    const { result } = await mount()
    const ev = events()
    for (let i = 1; i <= 5; i += 1) {
      serverSets({ [LAYOUT]: board([`x${i}`]), [POINTER]: ptr(10 + i) }, readVersion + 1)
      await act(async () => { await result.current.setPref(LAYOUT, board(i === 1 ? ['w-chart'] : [`x${i - 1}`], 'W')) })
      await waitFor(() => expect(ev.phases().filter((p) => p === 'loaded')).toHaveLength(i))
    }
    ev.off()
    // the first was sent at once (kept); the next four wait 60 s: one of them is over the bound
    expect(supersedes).toHaveLength(1)
    expect(ev.phases().filter((p) => p === 'kept:true')).toHaveLength(1)
    expect(ev.phases().filter((p) => p === 'kept:false')).toHaveLength(1)
  })

  it('a refusal no retry can change (a 400) is reported at once as not kept', async () => {
    const { result } = await mount()
    const ev = events()
    otherWindowAppliesTemplate()
    supersedeAnswer = () => status(400, { detail: 'too big' })
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(ev.phases()).toContain('kept:false'))
    ev.off()
    expect(supersedes).toHaveLength(1)
  })
})

describe('⛔ CONTROLS: what must not change', () => {
  it('an EDIT elsewhere (same board, same pointer: the desktop switched a symbol) is still merged per widget', async () => {
    const { result } = await mount()
    const ev = events()
    serverSets({ [LAYOUT]: board(['w-chart', 'w-watchlist', 'w-new']) }, 12)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
    ev.off()
    expect(r).toBe(true)
    expect(ev.seen).toEqual([])
    expect(supersedes).toEqual([])
    const sent = JSON.parse(posts.at(-1).value)
    expect(sent.widgets.map((w) => w.id)).toEqual(['w-chart', 'w-watchlist', 'w-new'])   // theirs kept
    expect(sent.widgets[0].opts.tf).toBe('W')                                             // ours kept
  })

  it('(review-6508 #4) a blank board another window added to, same pointer, is an EDIT: merged, not adopted', async () => {
    server = { ...server, [LAYOUT]: board([]) }
    const { result } = await mount()
    const ev = events()
    serverSets({ [LAYOUT]: board(['b1']) }, 12)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, board(['a1'])) })
    ev.off()
    expect(r).toBe(true)
    expect(ev.seen).toEqual([])
    expect(JSON.parse(posts.at(-1).value).widgets.map((w) => w.id).sort()).toEqual(['a1', 'b1'])
  })

  it('a single window saving alone: every save goes straight through, nothing adopted, nothing superseded', async () => {
    const { result } = await mount()
    const ev = events()
    for (const tf of ['W', 'M', '60']) {
      let r
      await act(async () => { r = await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], tf)) })
      expect(r).toBe(true)
    }
    ev.off()
    expect(posts.map((p) => p.base_version)).toEqual([7, 8, 9])
    expect(posts.map((p) => JSON.parse(p.value).widgets[0].opts.tf)).toEqual(['W', 'M', '60'])
    expect(supersedes).toEqual([])
    expect(ev.seen).toEqual([])
  })

  it('an out-of-date page (workspace_revision_required) is refused and told, never adopted', async () => {
    const { result } = await mount()
    const ev = events()
    const conflicts = []
    const offC = onWorkspaceConflict((e) => conflicts.push(e))
    otherWindowAppliesTemplate()
    answer = () => conflict('workspace_revision_required')
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    ev.off(); offC()
    expect(ev.seen).toEqual([])
    expect(supersedes).toEqual([])
    expect(conflicts.map((e) => e.code)).toEqual(['workspace_revision_required'])
  })

  it('a widget-shaped value on ANOTHER key is never adopted (only the board itself is): it merges as before', async () => {
    const KEY = 'fundamentals_settings'
    server = { ...server, [KEY]: JSON.stringify({ widgets: [{ id: 'x', n: 1 }] }) }
    const { result } = await mount()
    serverSets({ [KEY]: JSON.stringify({ widgets: [{ id: 'y', n: 1 }] }), [POINTER]: ptr(2) }, 12)
    let r
    await act(async () => { r = await result.current.setPref(KEY, JSON.stringify({ widgets: [{ id: 'x', n: 2 }] })) })
    expect(r).toBe(true)
    expect(supersedes).toEqual([])
    expect(posts).toHaveLength(2)                                  // refused, then re-applied (merged)
    expect(JSON.parse(posts.at(-1).value).widgets.map((w) => w.id)).toEqual(['y', 'x'])
  })

  it('a refreshPreferences that began BEFORE the hold does not lift it (its answer may predate the other window)', async () => {
    const { result } = await mount()
    const ev = events()
    let release
    const gate = new Promise((res) => { release = res })
    const base = globalThis.fetch
    let gated = true
    globalThis.fetch = vi.fn(async (url, init) => {
      if (gated && !(init && init.method)) {
        gated = false
        const snap = { ...server }
        const v = readVersion
        await gate
        return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'x-workspace-doc' ? `document; v=${v}` : null) }, json: async () => snap }
      }
      return base(url, init)
    })
    const early = refreshPreferences()                          // starts before B's apply
    otherWindowAppliesTemplate()
    passReads = 1; failReads = 100                              // every re-read after the refusal's own fails
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    release()
    await act(async () => { await early })
    ev.off()
    expect(ev.phases()).not.toContain('loaded')
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
  })
})
