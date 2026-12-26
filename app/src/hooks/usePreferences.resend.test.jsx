// review-6508 follow-up — A FAILED SAVE IS RESENT BY ITSELF, THROUGH THE SAME CONFLICT PATH.
//
// Before: a save that failed (a 500 during a deploy, a dropped connection) stayed on screen, counted as "not yet
// saved", and reached the server only with the member's NEXT different edit of the key. Closing the tab first lost it.
// Now `usePreferences` resends it on a bounded backoff (2 s doubling, capped at 30 s, for 5 minutes; shortened here by
// `__setResendTimingForTests`), sooner when the page is visible again or back online, and one last time on `pagehide`
// (keepalive). A resend is a normal save: the newest value only, the key's base revision, a 409 handed to the conflict
// path, never a 4xx other than 429. When it stops, the member is told (`onPreferenceSaveFailed`) and the value still
// counts as not yet saved.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { mutate as mutateGlobal } from 'swr'
import usePreferences, {
  PREFS_URL, onWorkspaceConflict, onWorkspaceAdopt, preferenceWritesOpen,
  __resetRevisionStateForTests, __setAdoptTimingForTests, __setResendTimingForTests, noteBoardCommitted, refreshPreferences,
  mergeIntoPreferenceCache,
} from './usePreferences'
import { onPreferenceSaveFailed } from '../lib/workspaceConflict'

const LAYOUT = 'charts_workspace_layout'
const POINTER = 'charts_active_template'
const board = (ids, tf = 'D') => JSON.stringify({ version: 2, cols: 24, widgets: ids.map((id) => ({ id, type: 'chart', x: 0, y: 0, w: 12, h: 20, opts: { tf } })) })
const ptr = (id) => JSON.stringify({ id, name: `L${id}`, scope: 'user' })

// the resend clock in these rails (ms): first retry at BASE, doubling to CAP, given up WINDOW after the first failure
const BASE = 10
const CAP = 40
const WINDOW = 400

let server
let readVersion
let posts          // POST /api/auth/preferences: { body, keepalive }
let supersedes
let answers        // queued answers for the next POSTs (a function of the body); empty ⇒ the server's own
let changedAt

const ok = (version) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, version }) })
const status = (s, body = {}, hdrs = {}) => ({ ok: s >= 200 && s < 300, status: s, headers: { get: (n) => hdrs[n] ?? null }, json: async () => body })
const http500 = () => status(500, { detail: 'boom' })
const netError = () => { throw new TypeError('Failed to fetch') }
const conflict = (code) => () => status(409, { detail: { code, key: LAYOUT, head_version: readVersion, message: 'm' } })

function serverSets(prefs, version) {
  server = { ...server, ...prefs }
  for (const k of Object.keys(prefs)) changedAt[k] = version
  readVersion = version
}

// write_pref_checked: refused when the key changed after the base this window named
function serverAnswer(body) {
  if ((changedAt[body.key] || 0) > (body.base_version ?? 0)) return conflict('workspace_conflict')()
  serverSets({ [body.key]: body.value }, readVersion + 1)
  return ok(readVersion)
}

function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      if (String(url).includes('/api/workspace/doc/supersede')) {
        supersedes.push(body)
        readVersion += 2
        return status(200, { kept: true, version: readVersion })
      }
      posts.push({ body, keepalive: !!init.keepalive })
      const next = answers.shift()
      return next ? next(body) : serverAnswer(body)
    }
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
const sleep = (ms) => act(() => new Promise((res) => { setTimeout(res, ms) }))
const sentValues = () => posts.map((p) => p.body.value)

function failedEvents() {
  const seen = []
  const off = onPreferenceSaveFailed((e) => seen.push(e))
  return { seen, off }
}

beforeEach(async () => {
  __resetRevisionStateForTests()
  __setAdoptTimingForTests({ base: 5, cap: 20, spacing: 0 })
  __setResendTimingForTests({ base: BASE, cap: CAP, window: WINDOW, resume: 0 })
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; supersedes = []; answers = []; changedAt = {}
  server = { [LAYOUT]: board(['w-chart', 'w-watchlist']), [POINTER]: ptr(1), theme: 'oled' }
  readVersion = 7
  install()
})
afterEach(() => {
  delete globalThis.fetch
  __resetRevisionStateForTests()
  __setAdoptTimingForTests(null)
  __setResendTimingForTests(null)
})

describe('a failed save is resent by itself', () => {
  it('⭐ a 500 is resent once its retry time comes, on the same base, and then counts as saved', async () => {
    const { result } = await mount()
    const edit = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, edit) })
    expect(r).toBe(false)
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
    expect(posts).toHaveLength(1)
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].body).toEqual({ key: LAYOUT, value: edit, base_version: 7 })
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))
    expect(server[LAYOUT]).toBe(edit)
    await sleep(WINDOW)
    expect(posts).toHaveLength(2)                                // saved: nothing more is sent
  })

  it('a network error is resent the same way', async () => {
    const { result } = await mount()
    answers.push(netError)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await waitFor(() => expect(server.theme).toBe('light'))
    expect(sentValues()).toEqual(['light', 'light'])
  })

  it('CONTROL: a save that never failed arms nothing — no further request, ever', async () => {
    const { result } = await mount()
    await act(async () => { await result.current.setPref('theme', 'light') })
    await sleep(WINDOW)
    expect(posts).toHaveLength(1)
    expect(preferenceWritesOpen()).toBe(null)
  })

  it('⭐ the NEWEST value wins: a failed older value is never resent after a newer edit, sent or failed', async () => {
    const { result } = await mount()
    const older = board(['w-chart', 'w-watchlist'], 'W')
    const newer = board(['w-chart', 'w-watchlist'], 'M')
    answers.push(http500, http500)
    await act(async () => { await result.current.setPref(LAYOUT, older) })
    await act(async () => { await result.current.setPref(LAYOUT, newer) })
    await waitFor(() => expect(server[LAYOUT]).toBe(newer))
    await sleep(WINDOW)
    expect(sentValues()).toEqual([older, newer, newer])          // the resend is the newer one, and only it
    expect(server[LAYOUT]).toBe(newer)
    expect(preferenceWritesOpen()).toBe(null)
  })

  it('⭐ the newest value wins when the newer edit is HELD (a background read failed): the older one is never resent over it', async () => {
    const { result } = await mount()
    const older = board(['w-chart', 'w-watchlist'], 'W')
    const newer = board(['w-chart', 'w-watchlist'], 'M')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, older) })
    // a background read fails (a pod swap): the next edit is held until a good read, not sent
    const realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      if (init && init.method === 'POST') return realFetch(url, init)
      throw new TypeError('network')
    })
    await act(async () => { try { await mutateGlobal(PREFS_URL) } catch { /* the failed read */ } })
    let r
    await act(async () => { r = await result.current.setPref(LAYOUT, newer) })
    expect(r).toBe(false)                                        // held, not sent
    await sleep(WINDOW / 2)
    // the superseded record is gone: no resend timer keeps waking for a value that will never be sent
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await sleep(WINDOW / 2)
    expect(timers.mock.calls.filter(([fn]) => fn && fn.name === 'runResends')).toHaveLength(0)
    timers.mockRestore()
    expect(sentValues()).toEqual([older])                        // the older value was NOT resent over the newer intent
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
  })

  it('the newest value wins when the newer edit SUCCEEDS before the older one\'s retry: nothing old is resent', async () => {
    const { result } = await mount()
    const older = board(['w-chart'], 'W')
    const newer = board(['w-chart'], 'M')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, older) })
    await act(async () => { await result.current.setPref(LAYOUT, newer) })
    await sleep(WINDOW)
    expect(sentValues()).toEqual([older, newer])
    expect(server[LAYOUT]).toBe(newer)
  })
})

describe('a resend takes the same conflict path as a save', () => {
  it('⭐ a 409 to the resend goes to conflict handling: refused-and-told, nothing more is sent', async () => {
    const { result } = await mount()
    const conflicts = []
    const offC = onWorkspaceConflict((e) => conflicts.push(e))
    answers.push(http500, conflict('workspace_revision_required'))
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await waitFor(() => expect(conflicts).toHaveLength(1))
    offC()
    expect(conflicts[0].code).toBe('workspace_revision_required')
    await sleep(WINDOW)
    expect(posts).toHaveLength(2)                                // the save and its resend: never retried past the 409
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
  })

  it('⭐ a board REPLACED in another window while the save waited is adopted, never overwritten by the resend', async () => {
    const { result } = await mount()
    const adopt = []
    const offA = onWorkspaceAdopt((e) => adopt.push(e.phase))
    const mine = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, mine) })
    // window B applies a template before the retry: a new board and a new origin pointer
    const theirs = board(['t1', 't2', 't3'])
    serverSets({ [LAYOUT]: theirs, [POINTER]: ptr(2) }, 9)
    await waitFor(() => expect(adopt).toContain('loaded'))
    offA()
    await sleep(WINDOW)
    expect(server[LAYOUT]).toBe(theirs)                          // B's board stands
    expect(sentValues()).toEqual([mine, mine])                   // the refused resend, and no merged re-send
    expect(supersedes.map((s) => s.value)).toEqual([mine])       // this window's board went to Version History
  })

  it('an EDIT made elsewhere is merged onto, as a save is (the resend re-applies on the re-read base)', async () => {
    const { result } = await mount()
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
    serverSets({ [LAYOUT]: board(['w-chart', 'w-watchlist', 'w-news']) }, 9)   // B added a widget: an edit
    await waitFor(() => expect(posts).toHaveLength(3))
    const merged = JSON.parse(posts[2].body.value)
    expect(posts[2].body.base_version).toBe(9)
    expect(merged.widgets.map((w) => w.id)).toEqual(['w-chart', 'w-watchlist', 'w-news'])
    expect(merged.widgets.find((w) => w.id === 'w-chart').opts.tf).toBe('W')
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))
  })
})

describe('what is never resent, and the bound', () => {
  it('⭐ a 4xx (other than 429) is never resent: the member is told at once, and it stays not yet saved', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    answers.push(() => status(400, { detail: 'too big' }))
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    await sleep(WINDOW)
    ev.off()
    expect(posts).toHaveLength(1)
    expect(ev.seen).toEqual([{ key: LAYOUT, phase: 'failed', retryable: false }])
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
  })

  it('a 429 waits out its retry_after before the resend', async () => {
    const { result } = await mount()
    answers.push(() => status(429, { detail: { retry_after: 0.15 } }))
    await act(async () => { await result.current.setPref('theme', 'light') })
    await sleep(100)
    expect(posts).toHaveLength(1)                                // BASE is 10 ms: only the retry_after holds it
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(server.theme).toBe('light')
  })

  it('⭐ a failure that never recovers is given up after the window: the member is told ONCE, nothing more is sent', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    const edit = board(['w-chart'], 'W')
    for (let i = 0; i < 100; i += 1) answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, edit) })
    await waitFor(() => expect(ev.seen).toHaveLength(1), { timeout: WINDOW * 4 })
    const sent = posts.length
    expect(ev.seen[0]).toEqual({ key: LAYOUT, phase: 'failed', retryable: true })
    // 10, 20, 40, 40 … ms over a 400 ms window: bounded, and more than one try
    expect(sent).toBeGreaterThan(3)
    expect(sent).toBeLessThanOrEqual(1 + Math.ceil(WINDOW / CAP) + 3)
    expect(sentValues().every((v) => v === edit)).toBe(true)
    await sleep(WINDOW)
    expect(posts).toHaveLength(sent)                             // given up: no timer, no request
    expect(ev.seen).toHaveLength(1)
    expect(preferenceWritesOpen()).toBe('a setting not yet saved')
    ev.off()
  })

  it('given up, the network coming back tries once more; a later success tells the member it is saved', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    for (let i = 0; i < 100; i += 1) answers.push(http500)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await waitFor(() => expect(ev.seen).toHaveLength(1), { timeout: WINDOW * 4 })
    answers.length = 0                                           // the server is back
    const sent = posts.length
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(posts).toHaveLength(sent + 1))
    await waitFor(() => expect(ev.seen.map((e) => e.phase)).toEqual(['failed', 'saved']))
    ev.off()
    expect(server.theme).toBe('light')
    expect(preferenceWritesOpen()).toBe(null)
  })

  it('a page visible again brings the resend forward', async () => {
    __setResendTimingForTests({ base: 5000, cap: 30000, window: WINDOW * 100, resume: 0 })
    const { result } = await mount()
    answers.push(http500)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await sleep(50)
    expect(posts).toHaveLength(1)                                // its own retry is 5 s away
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })   // jsdom: 'visible'
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(server.theme).toBe('light')
  })
})

describe('pagehide: one last send', () => {
  it('⭐ a failed save is sent with keepalive on pagehide: the newest value, its base', async () => {
    __setResendTimingForTests({ base: 60000, cap: 60000, window: WINDOW * 1000, resume: 0 })
    const { result } = await mount()
    const edit = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, edit) })
    expect(posts).toHaveLength(1)
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual({ body: { key: LAYOUT, value: edit, base_version: 7 }, keepalive: true })
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))   // (kept in the back-forward cache: it answered)
  })

  it('CONTROL: pagehide with nothing failed sends nothing; a 4xx-refused value is not sent either', async () => {
    const { result } = await mount()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(posts).toHaveLength(0)
    answers.push(() => status(422, {}))
    await act(async () => { await result.current.setPref('theme', 'light') })
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(posts).toHaveLength(1)
  })
})

// review-6522 #1 — a resend is current only while it is still this window's newest intent AND the key still has the base
// the value was built on (`failureSuperseded`, the one authority for the resend and the pagehide send).
describe('a resend never puts an old board back over a newer one (review-6522)', () => {
  const ids = (ser) => JSON.parse(ser).widgets.map((w) => w.id)

  it('⭐ Q1 this window applies a template after a failed save: the old board is never resent over it (and no false notice)', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    const old = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, old) })
    // /apply succeeds (the server is back) and commitBoard notes it: the member's own newer intent
    const T = board(['t1', 't2'])
    serverSets({ [LAYOUT]: T, [POINTER]: ptr(2) }, readVersion + 1)
    noteBoardCommitted({ [LAYOUT]: T, [POINTER]: ptr(2) }, readVersion)
    await sleep(WINDOW)
    ev.off()
    expect(sentValues()).toEqual([old])                          // the failed save only: no resend
    expect(ids(server[LAYOUT])).toEqual(['t1', 't2'])
    expect(server[POINTER]).toBe(ptr(2))
    expect(ev.seen).toEqual([])                                  // superseded by the member's own apply: nothing to tell
    expect(preferenceWritesOpen()).toBe(null)
  })

  it('⭐ Q2 a version restore (a re-read of a newer board) after a failed save: never undone; the member is told', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    const old = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, old) })
    const R = board(['r1'])
    serverSets({ [LAYOUT]: R }, readVersion + 2)                 // /restore wrote the restored board
    await act(async () => { await refreshPreferences() })        // handleVersionRestored re-reads, then re-seeds
    await sleep(WINDOW)
    ev.off()
    expect(sentValues()).toEqual([old])
    expect(ids(server[LAYOUT])).toEqual(['r1'])                  // the restore stands
    expect(ev.seen).toEqual([{ key: LAYOUT, phase: 'failed', retryable: true, superseded: true }])
    expect(preferenceWritesOpen()).toBe(null)                    // dropped: the board on screen is the saved one
  })

  it('⭐ Q2 on the way out: after the base moved, pagehide sends nothing', async () => {
    __setResendTimingForTests({ base: 60000, cap: 60000, window: WINDOW * 1000, resume: 0 })
    const { result } = await mount()
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart'], 'W')) })
    serverSets({ [LAYOUT]: board(['r1']) }, readVersion + 2)
    await act(async () => { await refreshPreferences() })
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(posts).toHaveLength(1)
    expect(ids(server[LAYOUT])).toEqual(['r1'])
  })

  it('⭐ CONTROL, the deploy case: a re-read that found the board unchanged keeps the resend, and it lands', async () => {
    const { result } = await mount()
    const ev = failedEvents()
    const edit = board(['w-chart', 'w-watchlist'], 'W')
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, edit) })
    serverSets({ theme: 'oled' }, readVersion + 1)               // another key moved the document; the board did not
    await act(async () => { await refreshPreferences() })
    await waitFor(() => expect(server[LAYOUT]).toBe(edit))
    ev.off()
    expect(sentValues()).toEqual([edit, edit])
    expect(posts[1].body.base_version).toBe(8)                   // on the re-read revision
    expect(ev.seen).toEqual([])
    expect(preferenceWritesOpen()).toBe(null)
  })
})

// review-6522 #2 — a setting whose screen value the throw path reverted shows the resent value once it lands
describe('a resent setting is put back on screen', () => {
  it('⭐ a network error reverts the toggle on screen; the resend that lands puts it back', async () => {
    const { result } = await mount()
    answers.push(netError)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await waitFor(() => expect(result.current.prefs.theme).toBe('oled'))      // the throw path's revert re-read
    await waitFor(() => expect(server.theme).toBe('light'))
    await waitFor(() => expect(result.current.prefs.theme).toBe('light'))     // the screen matches the server
  })
})

// review-6522 R2-4 — the cache is set to the resent value only while it is still the newest intent AND the cache still
// shows the reverted server value: a newer edit made while the resend was out is never put back to the older value.
describe('the resend\'s cache update never overwrites a newer value (review-6522 R2-4)', () => {
  const K = 'chart_settings'
  const slow = (body) => new Promise((res) => { setTimeout(() => res(serverAnswer(body)), 50) })

  it('⭐ Q3 a newer edit made while the resend is in flight survives it, and so does a later functional edit on it', async () => {
    server = { ...server, [K]: '{"v":0}' }
    const { result } = await mount()
    answers.push(http500)
    await act(async () => { await result.current.setPref(K, '{"v":1}') })
    answers.push(slow)
    await sleep(BASE + 5)                                       // the resend is out now
    let p
    act(() => { p = result.current.setPref(K, '{"v":2}') })    // the member's newer edit, queued behind it
    await sleep(200)
    await act(async () => { await p })
    expect(result.current.prefs[K]).toBe('{"v":2}')
    await act(async () => { await result.current.setPrefMerged(K, (cur) => ({ ...(cur || {}), extra: true })) })
    expect(sentValues()).toEqual(['{"v":1}', '{"v":1}', '{"v":2}', '{"v":2,"extra":true}'])
    expect(server[K]).toBe('{"v":2,"extra":true}')
  })

  it('⭐ a newer edit BACK to the old value while the resend is out: the screen keeps it (the cache alone cannot tell)', async () => {
    const { result } = await mount()
    answers.push(netError)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await waitFor(() => expect(result.current.prefs.theme).toBe('oled'))     // reverted
    answers.push((body) => new Promise((res) => { setTimeout(() => res(serverAnswer(body)), 50) }))
    await sleep(BASE + 5)                                                     // the resend is out
    let p
    act(() => { p = result.current.setPref('theme', 'oled') })               // the member changes it back
    await sleep(200)
    await act(async () => { await p })
    expect(sentValues()).toEqual(['light', 'light', 'oled'])
    expect(server.theme).toBe('oled')
    expect(result.current.prefs.theme).toBe('oled')                          // never the resent 'light'
  })

  it('a value put into the cache by a door meanwhile (no write of the key) is kept over the resend', async () => {
    const { result } = await mount()
    answers.push(netError)
    await act(async () => { await result.current.setPref('theme', 'light') })
    await waitFor(() => expect(result.current.prefs.theme).toBe('oled'))     // reverted
    answers.push((body) => new Promise((res) => { setTimeout(() => res(serverAnswer(body)), 50) }))
    await sleep(BASE + 5)                                                     // the resend is out
    await act(async () => { await mergeIntoPreferenceCache('theme', 'midnight') })
    await waitFor(() => expect(server.theme).toBe('light'))
    await sleep(50)
    expect(result.current.prefs.theme).toBe('midnight')
  })
})

// review-6522 R2-5 — in the merged-save state the base is the server's merged copy, not this window's own value.
describe('a failed edit in the merged-save state (review-6522 R2-5)', () => {
  const ids = (ser) => JSON.parse(ser).widgets.map((w) => w.id)
  const tfOf = (ser, id) => JSON.parse(ser).widgets.find((w) => w.id === id).opts.tf

  /** Another window adds a widget; this window's next save is refused and re-applied (merged) onto it. */
  async function intoMergedState(result) {
    serverSets({ [LAYOUT]: board(['w-chart', 'w-watchlist', 'w-news']) }, 9)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'W')) })
    expect(ids(server[LAYOUT])).toEqual(['w-chart', 'w-watchlist', 'w-news'])   // merged
  }

  it('⭐ resent and lands (not dropped as "rebased"), still merged onto the other window\'s board', async () => {
    const { result } = await mount()
    await intoMergedState(result)
    const ev = failedEvents()
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'M')) })
    await waitFor(() => expect(tfOf(server[LAYOUT], 'w-chart')).toBe('M'))
    ev.off()
    expect(ids(server[LAYOUT])).toEqual(['w-chart', 'w-watchlist', 'w-news'])
    expect(ev.seen).toEqual([])
  })

  it('⭐ a re-read with no other writer meanwhile keeps the resend, and it still carries the other window\'s widget', async () => {
    __setResendTimingForTests({ base: 100, cap: 100, window: WINDOW * 100, resume: 0 })
    const { result } = await mount()
    await intoMergedState(result)
    const ev = failedEvents()
    answers.push(http500)
    await act(async () => { await result.current.setPref(LAYOUT, board(['w-chart', 'w-watchlist'], 'M')) })
    await act(async () => { await refreshPreferences() })       // nothing moved since the failure
    await waitFor(() => expect(tfOf(server[LAYOUT], 'w-chart')).toBe('M'))
    ev.off()
    expect(ids(server[LAYOUT])).toEqual(['w-chart', 'w-watchlist', 'w-news'])   // never this window's whole copy
    expect(ev.seen).toEqual([])
    expect(preferenceWritesOpen()).toBe(null)
  })
})
