// ⭐ THE QUIET RELOAD (lib/quietReload.js): a confirmed newer build is applied by itself, only when nothing would be lost.
//
//   RULES (decide, one per rule)  Q1 no build   Q2 already reloaded toward it   Q3 a hold   Q4 a pop-out   Q5 input just now
//                                 Q6 visible and in use   Q7 visible during the session   Q8 the cap   Q9 hidden at any hour
//                                 Q10 the server's switch, fail closed
//   PAGE        P1 an open dialog holds, a hidden one does not   P2 typed text holds, an empty focused field does not
//   HOLDS       H1 holdReload / release   H2 a check that throws holds   H3 a preference write in flight or failed holds
//   ARMED       A1 hidden + quiet: the server is asked, the restore written, the page reloaded
//               A2 the server says no (or fails): no reload; asked again only after KILL_CHECK_MS
//               A3 the world is read again after the wait: input during the ask stops it
//               A4 never twice toward one build; the same build armed twice is one watch; null disarms
//   RESTORE     R1 scroll back on the same URL, warm set always, once   R2 stale or another URL: no scroll
//               R3 captureHeld: newest first, regular keys only   R4 rewarm waits for the store's warmers
//   WIRED       W1 the build watcher arms on a confirmed build, and restores on the next load
//               W2 every source of unsaved work registers a hold (the list is the census of 2026-12-09)
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  decide, pageHolds, armQuietReload, restoreAfterQuietReload, captureHeld, rewarm, captureScroll, armForBuild,
  QUIET_IDLE_MS, INPUT_SETTLE_MS, FORCE_AFTER_MS, LOOP_GUARD_MS, KILL_CHECK_MS, RESTORE_KEY, LAST_KEY,
  RESTORE_MAX_AGE_MS, HELD_KEYS_GLOBAL, WARMERS_GLOBAL, MAX_WARM, armedBuild,
} from './quietReload'
import { holdReload, addReloadCheck, reloadHolds, __resetReloadHoldsForTests } from './reloadHolds'
import { STORE_WARMERS_KEY } from '../utils/barsWarm'

afterEach(() => { __resetReloadHoldsForTests(); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals() })

const H = 3600_000
const base = {
  target: 'assets/index-new.js', announcedAt: 0, now: 2 * H, lastInputAt: 0, hidden: false, rth: false,
  holds: [], popouts: false, looped: false, allowed: true,
}
const d = (o) => decide({ ...base, ...o })

describe('Q the rules', () => {
  it('Q0 everything quiet, visible and idle outside the session: go', () => { expect(d({})).toEqual({ go: true }) })
  it('Q1 no newer build: never', () => { expect(d({ target: null }).go).toBe(false) })
  it('Q2 a page that already reloaded toward this build: never again', () => { expect(d({ looped: true, hidden: true }).go).toBe(false) })
  it('Q3 anything that would be lost holds it, hidden or not, past the cap too', () => {
    expect(d({ holds: ['a note being saved'], hidden: true, now: FORCE_AFTER_MS * 3 })).toMatchObject({ go: false, why: 'would lose: a note being saved' })
  })
  it('Q4 a pop-out window open: never, past the cap too', () => { expect(d({ popouts: true, hidden: true, now: FORCE_AFTER_MS * 3 }).go).toBe(false) })
  it('Q5 input within INPUT_SETTLE_MS: never, even hidden', () => {
    expect(d({ hidden: true, lastInputAt: base.now - INPUT_SETTLE_MS + 1 }).go).toBe(false)
    expect(d({ hidden: true, lastInputAt: base.now - INPUT_SETTLE_MS }).go).toBe(true)
  })
  it('Q6 visible: only after QUIET_IDLE_MS without input', () => {
    expect(d({ lastInputAt: base.now - QUIET_IDLE_MS + 1 })).toMatchObject({ go: false, why: 'visible and in use' })
    expect(d({ lastInputAt: base.now - QUIET_IDLE_MS }).go).toBe(true)
  })
  it('Q7 visible and idle DURING the session: not before the cap', () => {
    expect(d({ rth: true })).toMatchObject({ go: false, why: 'visible during the session' })
  })
  it('Q8 the cap: FORCE_AFTER_MS after the build, a quiet visible page reloads during the session too', () => {
    expect(d({ rth: true, now: base.announcedAt + FORCE_AFTER_MS - 1, lastInputAt: -Infinity }).go).toBe(false)
    expect(d({ rth: true, now: base.announcedAt + FORCE_AFTER_MS, lastInputAt: -Infinity }).go).toBe(true)
    expect(d({ rth: true, now: base.announcedAt + FORCE_AFTER_MS, lastInputAt: base.announcedAt + FORCE_AFTER_MS - 60_000 }).go).toBe(false)
  })
  it('Q9 hidden: at any hour, the session included, with no idle wait beyond the settle', () => {
    expect(d({ hidden: true, rth: true, lastInputAt: base.now - INPUT_SETTLE_MS }).go).toBe(true)
  })
  it('Q10 the server switch: only an explicit true lets it through', () => {
    for (const allowed of [false, null, undefined, 'true', 1]) expect(d({ allowed, hidden: true }).go).toBe(false)
  })
})

describe('P the page itself', () => {
  const shown = (el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true'
  it('P1 an open dialog holds; a hidden one does not', () => {
    document.body.innerHTML = '<div role="dialog" hidden></div><div aria-modal="true" aria-hidden="true"></div>'
    expect(pageHolds(document, shown)).toEqual([])
    document.body.innerHTML = '<div role="dialog"><p>Edit alert</p></div>'
    expect(pageHolds(document, shown)).toEqual(['an open dialog'])
  })
  it('P2 typed text in a focused field holds; an empty focused field (the ticker search) does not', () => {
    document.body.innerHTML = '<input id="q" type="search"><textarea id="t"></textarea><div id="ce" contenteditable="true"></div>'
    const q = document.getElementById('q')
    q.focus()
    expect(pageHolds(document, shown)).toEqual([])
    q.value = 'NVD'
    expect(pageHolds(document, shown)).toEqual(['text being typed'])
    const t = document.getElementById('t'); t.focus(); t.value = 'half a sentence'
    expect(pageHolds(document, shown)).toEqual(['text being typed'])
    document.getElementById('ce').focus()
    expect(pageHolds(document, shown)).toEqual(['text being typed'])
  })
})

describe('H the holds', () => {
  it('H1 holdReload holds until released, and a release is idempotent', () => {
    const a = holdReload('a voice note')
    const b = holdReload('a drawing in progress')
    expect(reloadHolds()).toEqual(['a voice note', 'a drawing in progress'])
    a(); a()
    expect(reloadHolds()).toEqual(['a drawing in progress'])
    b()
    expect(reloadHolds()).toEqual([])
  })
  it('H2 a check that throws HOLDS (fail closed); a falsy one does not', () => {
    addReloadCheck(() => null)
    expect(reloadHolds()).toEqual([])
    const off = addReloadCheck(() => { throw new Error('boom') })
    expect(reloadHolds()).toEqual(['a check that failed'])
    off()
    expect(reloadHolds()).toEqual([])
  })
  it('H1b useReloadHold holds while active, and releases on false and on unmount', async () => {
    const { renderHook } = await import('@testing-library/react')
    const { useReloadHold } = await import('./useReloadHold')
    const { rerender, unmount } = renderHook(({ a }) => useReloadHold(a, 'a voice note'), { initialProps: { a: true } })
    expect(reloadHolds()).toEqual(['a voice note'])
    rerender({ a: false })
    expect(reloadHolds()).toEqual([])
    rerender({ a: true })
    unmount()
    expect(reloadHolds()).toEqual([])
  })

  it('H3 a preference write in flight holds the reload, and stops holding once answered', async () => {
    vi.resetModules()
    let answer
    vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { answer = r })))
    const prefs = await import('../hooks/usePreferences')
    const { renderHook } = await import('@testing-library/react')
    expect(prefs.preferenceWritesOpen()).toBe(null)
    const { result } = renderHook(() => prefs.default(true))
    let p
    await vi.waitFor(() => { expect(typeof result.current.setPref).toBe('function') })
    p = result.current.setPref('charts_workspace_layout', '{"widgets":[]}')
    await vi.waitFor(() => { expect(prefs.preferenceWritesOpen()).toBe('a setting being saved') })
    answer({ ok: true, status: 200, json: async () => ({ version: 2 }) })
    await p
    await vi.waitFor(() => { expect(prefs.preferenceWritesOpen()).toBe(null) })
  })
})

/** An armed watch on fakes: { ctl, w } with the world in `w` (move it, then `ctl.check()`). */
function armed(o = {}) {
  const w = {
    t: 10 * H, visible: false, rth: false, holds: [], page: [], popouts: false,
    health: vi.fn(async () => ({ quiet_reload: true })), reloads: 0, store: new Map(),
  }
  const store = { getItem: (k) => w.store.get(k) ?? null, setItem: (k, v) => w.store.set(k, v), removeItem: (k) => w.store.delete(k) }
  const win = { location: { pathname: '/charts', search: '?x=1', hash: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const ctl = armQuietReload('assets/index-new.js', {
    announcedAt: 9 * H, now: () => w.t, sessionNow: () => w.t, win, doc: null, store,
    visible: () => w.visible, onDeskChange: () => () => {}, holds: () => w.holds, page: () => w.page,
    deferred: () => w.popouts, rth: () => w.rth, fetchHealth: (...a) => w.health(...a),
    reload: () => { w.reloads++ }, capture: () => ({ x: 0, y: 120, els: [] }), held: () => [['NVDA', '5']],
    setTimer: () => 0, clearTimer: () => {}, ...o,
  })
  return { ctl, w, win }
}

describe('A armed', () => {
  it('A1 hidden and quiet: the server is asked, the restore and the build are written, the page reloads ONCE', async () => {
    const { ctl, w } = armed()
    expect(await ctl.check()).toEqual({ go: true })
    expect(w.health).toHaveBeenCalledTimes(1)
    expect(w.reloads).toBe(1)
    expect(JSON.parse(w.store.get(LAST_KEY))).toEqual({ target: 'assets/index-new.js', at: w.t })
    expect(JSON.parse(w.store.get(RESTORE_KEY))).toEqual({
      at: w.t, url: '/charts?x=1', target: 'assets/index-new.js', scroll: { x: 0, y: 120, els: [] }, warm: [['NVDA', '5']],
    })
    await ctl.check()
    expect(w.reloads).toBe(1)
  })

  it('A2 the server says no, or does not answer: no reload; asked again only after KILL_CHECK_MS, and then it may go', async () => {
    const { ctl, w } = armed()
    w.health = vi.fn(async () => ({ quiet_reload: false }))
    expect((await ctl.check()).why).toBe('off on the server')
    w.health = vi.fn(async () => { throw new Error('502') })
    w.t += 1000
    expect((await ctl.check()).why).toBe('off on the server')
    w.health = vi.fn(async () => ({ status: 'ok' }))                       // an older server: no field = off
    w.t += 1000
    expect((await ctl.check()).why).toBe('off on the server')
    expect(w.reloads).toBe(0)
    w.health = vi.fn(async () => ({ quiet_reload: true }))
    w.t += KILL_CHECK_MS
    expect(await ctl.check()).toEqual({ go: true })
    expect(w.reloads).toBe(1)
  })

  it('A2c a yes is only good for KILL_CHECK_MS: a kill set after it is read before a later reload', async () => {
    const { ctl, w } = armed()
    w.health = vi.fn(async () => { w.holds = ['a voice note']; return { quiet_reload: true } })   // yes, but held meanwhile
    expect((await ctl.check()).go).toBe(false)
    w.holds = []
    w.health = vi.fn(async () => ({ quiet_reload: false }))                // the server is switched off
    w.t += 1000
    expect((await ctl.check()).go).toBe(true)                              // within KILL_CHECK_MS the yes still stands
    const b = armed()
    b.w.health = vi.fn(async () => { b.w.holds = ['a voice note']; return { quiet_reload: true } })
    await b.ctl.check()
    b.w.holds = []
    b.w.health = vi.fn(async () => ({ quiet_reload: false }))
    b.w.t += KILL_CHECK_MS
    expect((await b.ctl.check()).why).toBe('off on the server')
    expect(b.w.reloads).toBe(0)
  })

  it('A2b while the rules hold the reload, the server is never asked', async () => {
    const { ctl, w } = armed()
    w.holds = ['an agent run']
    expect((await ctl.check()).go).toBe(false)
    w.visible = true; w.holds = []; w.rth = true                           // visible during the session
    expect((await ctl.check()).go).toBe(false)
    expect(w.health).not.toHaveBeenCalled()
  })

  it('A3 the world is read again after the server answers: a hold that appeared meanwhile stops the reload', async () => {
    const { ctl, w } = armed()
    w.health = vi.fn(async () => { w.page = ['an open dialog']; return { quiet_reload: true } })
    expect((await ctl.check()).why).toBe('would lose: an open dialog')
    expect(w.reloads).toBe(0)
  })

  it('A3b real input listeners: an input event stops it for INPUT_SETTLE_MS', async () => {
    const listeners = {}
    const win = { location: { pathname: '/', search: '', hash: '' }, addEventListener: (e, f) => { listeners[e] = f }, removeEventListener: vi.fn() }
    const { ctl, w } = armed({ win })
    listeners.keydown()
    expect((await ctl.check()).why).toBe('input just now')
    w.t += INPUT_SETTLE_MS
    expect((await ctl.check()).go).toBe(true)
    expect(Object.keys(listeners).sort()).toEqual(['input', 'keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel'])
  })

  it('A4 a page that reloaded toward this build within LOOP_GUARD_MS does not again (a stale CDN never loops it)', async () => {
    const { ctl, w } = armed()
    w.store.set(LAST_KEY, JSON.stringify({ target: 'assets/index-new.js', at: w.t - 1000 }))
    expect((await ctl.check()).why).toBe('already reloaded toward this build')
    w.t += LOOP_GUARD_MS
    expect((await ctl.check()).go).toBe(true)
    const other = armed()
    other.w.store.set(LAST_KEY, JSON.stringify({ target: 'assets/index-older.js', at: other.w.t - 1000 }))
    expect((await other.ctl.check()).go).toBe(true)
  })

  it('A4b armForBuild: one watch per build, a new build replaces it, null disarms', () => {
    const a = armForBuild('assets/index-a.js')
    expect(armForBuild('assets/index-a.js')).toBe(a)
    const spy = vi.spyOn(a.ctl, 'disarm')
    const b = armForBuild('assets/index-b.js')
    expect(b).not.toBe(a)
    expect(spy).toHaveBeenCalled()
    expect(armForBuild(null)).toBe(null)
  })
})

describe('R after the reload', () => {
  const mem = (o) => { const m = new Map(Object.entries(o)); return { getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k), m } }
  const note = (o = {}) => JSON.stringify({ at: 1000, url: '/charts?x=1', target: 't', scroll: { y: 120, els: [] }, warm: [['NVDA', '5']], ...o })
  const loc = { pathname: '/charts', search: '?x=1', hash: '' }

  it('R1 on the same URL: scroll put back and the warm set re-read; the note is used ONCE', () => {
    const s = mem({ [RESTORE_KEY]: note() })
    const apply = vi.fn(); const warm = vi.fn()
    expect(restoreAfterQuietReload({ store: s, now: 1000 + RESTORE_MAX_AGE_MS, loc, apply, warm })).toBeTruthy()
    expect(apply).toHaveBeenCalledWith({ y: 120, els: [] })
    expect(warm).toHaveBeenCalledWith([['NVDA', '5']])
    expect(s.m.has(RESTORE_KEY)).toBe(false)
    expect(restoreAfterQuietReload({ store: s, now: 1500, loc, apply, warm })).toBe(null)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('R2 a stale note does nothing; another URL gets the warm set, never the scroll', () => {
    const apply = vi.fn(); const warm = vi.fn()
    expect(restoreAfterQuietReload({ store: mem({ [RESTORE_KEY]: note() }), now: 1001 + RESTORE_MAX_AGE_MS, loc, apply, warm })).toBe(null)
    expect(warm).not.toHaveBeenCalled()
    restoreAfterQuietReload({ store: mem({ [RESTORE_KEY]: note({ url: '/notebook' }) }), now: 1000, loc, apply, warm })
    expect(apply).not.toHaveBeenCalled()
    expect(warm).toHaveBeenCalledTimes(1)
  })

  it('R3 captureHeld: the bar store\'s keys, newest first, no replay window and no 60e, at most MAX_WARM', () => {
    const g = { [HELD_KEYS_GLOBAL]: () => ['AAPL_D', 'MSFT_5@to=1700000000', 'SPY_60e', 'NVDA_60', 'BRK.B_15'] }
    expect(captureHeld(g)).toEqual([['BRK.B', '15'], ['NVDA', '60'], ['AAPL', 'D']])
    const many = { [HELD_KEYS_GLOBAL]: () => Array.from({ length: MAX_WARM + 50 }, (_, i) => `S${i}_D`) }
    const got = captureHeld(many)
    expect(got).toHaveLength(MAX_WARM)
    expect(got[0]).toEqual([`S${MAX_WARM + 49}`, 'D'])
    expect(captureHeld({})).toEqual([])
  })

  it('R4 rewarm waits for the bar store to register its warmers, then reads each tf\'s symbols from the device (no network)', () => {
    const g = {}
    const timers = []
    rewarm([['NVDA', '5'], ['AAPL', '5'], ['SPY', 'D']], { g, setTimer: (f) => timers.push(f) })
    expect(timers).toHaveLength(1)
    const warmMemFromIDB = vi.fn()
    g[WARMERS_GLOBAL] = { warmMemFromIDB }
    timers.shift()()
    expect(warmMemFromIDB.mock.calls).toEqual([[['NVDA', 'AAPL'], ['5']], [['SPY'], ['D']]])
  })

  it('R5 the global names are the ones the bar store publishes', () => {
    expect(WARMERS_GLOBAL).toBe(STORE_WARMERS_KEY)
    const src = fs.readFileSync(path.resolve(__dirname, '../data/barStore/index.js'), 'utf8')
    expect(src).toContain(`globalThis.${HELD_KEYS_GLOBAL} = () => _default?.registry.keys()`)
  })

  it('R6 captureScroll writes the window and each scrolled element by a path that finds it again', () => {
    document.body.innerHTML = '<main><div class="a"></div><div class="list"></div></main>'
    const list = document.querySelector('.list')
    Object.defineProperty(list, 'scrollTop', { value: 340, configurable: true })
    const got = captureScroll({ scrollX: 0, scrollY: 50 }, document)
    expect(got.y).toBe(50)
    expect(got.els).toHaveLength(1)
    expect(document.querySelector(got.els[0][0])).toBe(list)
    expect(got.els[0][1]).toBe(340)
  })
})

describe('W wired', () => {
  it('W1 the build watcher arms the quiet reload on a confirmed build (two polls), and a rollback disarms it', async () => {
    // (both through the module graph the watcher itself imports from: H3 reset the modules)
    const { acquireBuildWatch, __resetBuildWatchForTests } = await import('./buildWatch')
    const { armForBuild, armedBuild } = await import('./quietReload')
    __resetBuildWatchForTests()
    armForBuild(null)
    const script = document.createElement('script')
    script.type = 'module'; script.setAttribute('src', '/assets/index-old.js')
    document.head.appendChild(script)
    let id = 'assets/index-new.js'
    const polls = []
    const release = acquireBuildWatch({ fetchHealth: async () => { polls.push(id); return { build_id: id } }, intervalMs: 25 })
    try {
      await vi.waitFor(() => { expect(polls.length).toBeGreaterThanOrEqual(1) })
      if (polls.length === 1) expect(armedBuild()).toBe(null)                // one poll is not a confirmation
      await vi.waitFor(() => { expect(armedBuild()).toBe('assets/index-new.js') })
      expect(polls.length).toBeGreaterThanOrEqual(2)
      id = 'assets/index-old.js'                                             // the server is back on this page's build
      await vi.waitFor(() => { expect(armedBuild()).toBe(null) })
    } finally {
      release(); __resetBuildWatchForTests(); script.remove(); armForBuild(null)
    }
  })

  it('W1b the load after a quiet reload applies its note (once) as the watcher starts', async () => {
    const { acquireBuildWatch, __resetBuildWatchForTests } = await import('./buildWatch')
    __resetBuildWatchForTests()
    sessionStorage.setItem(RESTORE_KEY, JSON.stringify({ at: Date.now(), url: 'elsewhere', scroll: null, warm: [] }))
    const release = acquireBuildWatch({ fetchHealth: async () => null, intervalMs: 60_000 })
    try {
      await vi.waitFor(() => { expect(sessionStorage.getItem(RESTORE_KEY)).toBe(null) })
    } finally { release(); __resetBuildWatchForTests() }
  })

  it('W2 every source of unsaved work the 2026-12-09 census found registers a hold', () => {
    const sites = {
      '../components/chart/builder/ConverseBox.jsx': "useReloadHold(unsaved, 'an unsaved indicator')",
      '../components/chart/builder/studio/useIndicatorConversation.js': "useReloadHold(unsaved, 'an indicator conversation')",
      '../pages/journal-2-0/components/notebook/VoiceNoteDialog.jsx': "useReloadHold(unsaved || busy, 'a voice note')",
      '../pages/journal-2-0/components/notebook/NoteEditorPage.jsx': "useReloadHold(saveStatus === 'dirty' || saveStatus === 'saving', 'a note being saved')",
      '../pages/journal-2-0/components/calendar/DayReflection.jsx': "useReloadHold(status === 'typing' || status === 'saving', 'a day reflection')",
      '../pages/journal-2-0/components/layout/PageLayoutEditor.jsx': "useReloadHold(unsaved, 'an unsaved page layout')",
      '../pages/journal-2-0/components/notebook/styles/StylesManager.jsx': "useReloadHold(!!editing && editorDirty, 'an unsaved style')",
      '../components/chart/ChartDrawingOverlay.jsx': "useReloadHold(pendingPoints.length > 0 || textInput != null, 'a drawing in progress')",
      '../agent/useAgent.js': "useReloadHold(busy, 'an agent run')",
      '../pages/charts/ChartsWorkspace.jsx': 'useEffect(() => addReloadCheck(() => ((groupsSaveTimerRef.current || deferredCommitRef.current',
    }
    for (const [rel, call] of Object.entries(sites)) {
      expect(fs.readFileSync(path.resolve(__dirname, rel), 'utf8').replace(/\r\n/g, '\n'), rel).toContain(call)
    }
    expect(fs.readFileSync(path.resolve(__dirname, './quietReload.js'), 'utf8'))
      .toContain('holds = () => [...reloadHolds(), ...[preferenceWritesOpen()].filter(Boolean)]')
  })
})
