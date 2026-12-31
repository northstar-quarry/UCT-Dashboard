// ⭐ THE QUIET RELOAD (lib/quietReload.js): a confirmed newer build is applied by itself, only when nothing would be lost.
//
//   RULES (decide, one per rule)  Q1 no build   Q2 already reloaded toward it   Q3 a hold   Q4 a pop-out   Q5 input just now
//                                 Q6 visible and in use   Q7 visible during the session   Q8 the cap   Q9 hidden at any hour
//                                 Q10 the server's switch, fail closed   Q11 opened less than MIN_OPEN_MS ago
//                                 Q12 how long a page has been open (its own load; a clock set back; a sleep)
//                                 Q13 a browser whose alerts might no longer ring after it
//   PAGE        P1 an open dialog holds, a hidden one does not   P2 typed text holds, an empty focused field does not
//               P3 a <video> or <audio> playing holds; paused or ended does not
//   HOLDS       H1 holdReload / release   H2 a check that throws holds   H3 a preference write in flight or failed holds
//               H4 THE GENERIC HOLD: an UNLISTED component's typed field holds, focused or not, until saved, submitted,
//                  emptied or gone; `data-reload-safe` opts out   H4b useFieldsSaved   H5 the Desk video, live voice
//               H6 a <select>, checkbox or cleared date changed alone holds too (any field that fires input or change)
//   ARMED       A1 hidden + quiet: the server is asked, the restore written, the page reloaded
//               A2 the server says no (or fails): no reload; asked again only after KILL_CHECK_MS
//               A3 the world is read again after the wait: input during the ask stops it
//               A4 never twice toward one build; the same build armed twice is one watch; null disarms
//               A5 what came before the watch is not known: its start counts as input, for a visible and a hidden page
//               A6 the page's age is read at every look, before the server is asked
//               A7 coming back to a hidden page counts as input   A8 hiding it: looked at at once
//               A9 the page asks its own browser about the sound
//   RESTORE     R1 scroll back on the same URL, warm set always, once   R2 stale or another URL: no scroll
//               R3 captureHeld: newest first, regular keys only   R4 rewarm waits for the store's warmers, at IDLE
//               R4b one chunk per idle callback, the next only after the last one's reads
//   WIRED       W1 the build watcher arms on a confirmed build, and restores on the next load
//               W1c a build that is different but NOT newer: the toast, never the quiet reload   N1 isNewerBuild
//               W2 every source of unsaved work registers a hold (the list is the census of 2026-12-09, and #4443's review)
//               W3 the charts' zoom comes back through their view lock   W4 the watcher installs the generic hold
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decide, pageHolds, armQuietReload, restoreAfterQuietReload, captureHeld, rewarm, captureScroll, armForBuild,
  QUIET_IDLE_MS, INPUT_SETTLE_MS, FORCE_AFTER_MS, LOOP_GUARD_MS, KILL_CHECK_MS, RESTORE_KEY, LAST_KEY,
  RESTORE_MAX_AGE_MS, HELD_KEYS_GLOBAL, WARMERS_GLOBAL, MAX_WARM, WARM_CHUNK, MIN_OPEN_MS, openFor, keepsSound,
} from './quietReload'
import {
  holdReload, addReloadCheck, reloadHolds, __resetReloadHoldsForTests, watchFieldInput, markFieldsSaved, fieldOf,
} from './reloadHolds'
import { STORE_WARMERS_KEY } from '../utils/barsWarm'

const HERE = path.dirname(fileURLToPath(import.meta.url))

afterEach(() => { __resetReloadHoldsForTests(); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals() })

const H = 3600_000
const base = {
  target: 'assets/index-new.js', announcedAt: 0, now: 2 * H, lastInputAt: 0, hidden: false, rth: false, openMs: MIN_OPEN_MS,
  holds: [], popouts: false, looped: false, allowed: true, sound: true,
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
  it('Q11 a page opened less than MIN_OPEN_MS ago stays, hidden or idle, in the session or not; from then on it may go', () => {
    expect(MIN_OPEN_MS).toBe(2 * H)
    for (const o of [{ hidden: true }, { hidden: true, rth: true }, {}]) {
      expect(d({ ...o, openMs: MIN_OPEN_MS - 60_000 })).toMatchObject({ go: false, why: 'opened not long ago' })
      expect(d({ ...o, openMs: MIN_OPEN_MS }).go).toBe(true)
    }
    for (const openMs of [NaN, undefined]) expect(d({ hidden: true, openMs }).go).toBe(false)
  })
  it('Q12 openFor counts from this page\'s own load; a clock set back never holds it up, and a sleep counts', () => {
    expect(openFor(0, 0)).toBe(0)                                          // just loaded: a reload, or a tab the browser brought back
    expect(openFor(2 * H, 2 * H)).toBe(2 * H)
    expect(openFor(2 * H, -22 * H)).toBe(2 * H)                            // the computer's clock was set back a day
    expect(openFor(H, 9 * H)).toBe(9 * H)                                  // asleep for eight hours
  })
  it('Q13 a browser whose alerts might no longer ring afterwards: never, past the cap too', () => {
    for (const sound of [false, undefined]) expect(d({ sound, hidden: true, now: FORCE_AFTER_MS * 3 }).go).toBe(false)
    expect(keepsSound({ userAgentData: { brands: [] } })).toBe(true)       // Chrome, Edge, the desktop app
    for (const nav of [{ userAgent: 'Mozilla/5.0 (Macintosh) Version/26.0 Safari/605.1.15' }, null]) expect(keepsSound(nav)).toBe(false)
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

describe('P3 media', () => {
  it('P3 a <video> or <audio> playing holds; paused or ended does not', () => {
    const shown = () => true
    document.body.innerHTML = '<video id="v"></video><audio id="a"></audio>'
    const v = document.getElementById('v'); const a = document.getElementById('a')
    const set = (el, paused, ended = false) => {
      Object.defineProperty(el, 'paused', { value: paused, configurable: true })
      Object.defineProperty(el, 'ended', { value: ended, configurable: true })
    }
    set(v, true); set(a, true)
    expect(pageHolds(document, shown)).toEqual([])
    set(a, false)
    expect(pageHolds(document, shown)).toEqual(['media playing'])
    set(a, false, true)
    expect(pageHolds(document, shown)).toEqual([])
    set(v, false)
    expect(pageHolds(document, shown)).toEqual(['media playing'])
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
    const answers = []
    vi.stubGlobal('fetch', vi.fn((url, init) => new Promise((r) => { answers.push({ method: init?.method || 'GET', r }) })))
    const prefs = await import('../hooks/usePreferences')
    const { renderHook } = await import('@testing-library/react')
    expect(prefs.preferenceWritesOpen()).toBe(null)
    const { result } = renderHook(() => prefs.default(true))
    let p
    await vi.waitFor(() => { expect(typeof result.current.setPref).toBe('function') })
    p = result.current.setPref('charts_workspace_layout', '{"widgets":[]}')
    // (Lane O2) the write waits for the member's first read: it holds the reload from the start
    await vi.waitFor(() => { expect(prefs.preferenceWritesOpen()).toBe('a setting being saved') })
    await vi.waitFor(() => { expect(answers.some((a) => a.method === 'GET')).toBe(true) })
    answers.find((a) => a.method === 'GET').r({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) })
    await vi.waitFor(() => { expect(answers.some((a) => a.method === 'POST')).toBe(true) })
    expect(prefs.preferenceWritesOpen()).toBe('a setting being saved')
    answers.find((a) => a.method === 'POST').r({ ok: true, status: 200, json: async () => ({ version: 2 }) })
    await p
    await vi.waitFor(() => { expect(prefs.preferenceWritesOpen()).toBe(null) })
  })
})

describe('H4 the generic hold: any field typed into', () => {
  const TYPED = (n) => [`a field changed and not yet saved (${n} field${n === 1 ? '' : 's'})`]

  it('H4 an UNLISTED component: its typed textarea holds while connected and non-empty, focused or not', async () => {
    const React = await import('react')
    const { render, fireEvent } = await import('@testing-library/react')
    watchFieldInput(document)
    // a component no hand list names (a filing watch's note, a trader profile, a recap...)
    function SomeoneElsesPanel() {
      const [v, setV] = React.useState('')
      return React.createElement('form', null,
        React.createElement('textarea', { 'aria-label': 'note', value: v, onChange: (e) => setV(e.target.value) }))
    }
    const { getByLabelText, unmount } = render(React.createElement(SomeoneElsesPanel))
    const ta = getByLabelText('note')
    expect(reloadHolds()).toEqual([])
    fireEvent.input(ta, { target: { value: 'my thesis on NVDA' } })
    ta.blur()
    expect(reloadHolds()).toEqual(TYPED(1))                              // not focused: still holds
    fireEvent.input(ta, { target: { value: '' } })
    expect(reloadHolds()).toEqual([])                                    // emptied: nothing to lose
    fireEvent.input(ta, { target: { value: 'again' } })
    expect(reloadHolds()).toEqual(TYPED(1))
    unmount()
    expect(reloadHolds()).toEqual([])                                    // gone from the page: nothing to keep
  })

  it('H4 saved, submitted, opted out, rich text and non-text inputs', () => {
    watchFieldInput(document)
    document.body.innerHTML = `
      <div id="ed"><input id="title" type="text"><div id="host" contenteditable="true"><p id="para">x</p></div></div>
      <form id="f"><input id="msg" type="text"></form>
      <div data-reload-safe><input id="sym" type="search"></div>
      <input id="hid" type="hidden"><input id="go" type="submit">`
    const $ = (id) => document.getElementById(id)
    const type = (el, v) => { if ('value' in el && el.tagName === 'INPUT') el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })) }
    type($('title'), 'Q4 plan')
    type($('para'), '')                                                   // rich text: the input lands on a child
    expect(fieldOf($('para'))).toBe($('host'))
    expect(reloadHolds()).toEqual(TYPED(2))
    markFieldsSaved($('ed'))
    expect(reloadHolds()).toEqual([])
    type($('msg'), 'hello')
    expect(reloadHolds()).toEqual(TYPED(1))
    $('f').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(reloadHolds()).toEqual([])
    type($('sym'), 'NVDA')
    type($('hid'), 'x')
    type($('go'), 'Save')
    expect(reloadHolds()).toEqual([])
  })

  it('H6 an UNLISTED component: a <select> or a checkbox changed alone holds, a blank choice included, until it leaves', async () => {
    const React = await import('react')
    const { render, fireEvent } = await import('@testing-library/react')
    watchFieldInput(document)
    // a profile editor no hand list names: only its select and its checkbox change
    function SomeoneElsesProfile() {
      const [style, setStyle] = React.useState('swing')
      const [alerts, setAlerts] = React.useState(false)
      return React.createElement('div', null,
        React.createElement('select', { 'aria-label': 'style', value: style, onChange: (e) => setStyle(e.target.value) },
          React.createElement('option', { value: '' }, '-'),
          React.createElement('option', { value: 'swing' }, 'Swing'),
          React.createElement('option', { value: 'day' }, 'Day')),
        React.createElement('input', { type: 'checkbox', 'aria-label': 'alerts', checked: alerts, onChange: (e) => setAlerts(e.target.checked) }))
    }
    const a = render(React.createElement(SomeoneElsesProfile))
    expect(reloadHolds()).toEqual([])
    fireEvent.change(a.getByLabelText('style'), { target: { value: '' } })   // a `change` alone, to the blank choice
    expect(reloadHolds()).toEqual(TYPED(1))
    a.unmount()
    expect(reloadHolds()).toEqual([])
    const b = render(React.createElement(SomeoneElsesProfile))
    fireEvent.click(b.getByLabelText('alerts'))
    fireEvent.click(b.getByLabelText('alerts'))                               // back off: still a change not saved
    expect(reloadHolds()).toEqual(TYPED(1))
    b.unmount()
    expect(reloadHolds()).toEqual([])
    // a non-text field CLEARED is still a change to lose (the empty-text release is for text fields only)
    document.body.innerHTML = '<input id="d" type="date" value="2026-12-01">'
    const d = document.getElementById('d')
    d.value = ''
    d.dispatchEvent(new Event('change', { bubbles: true }))
    expect(d.value).toBe('')
    expect(reloadHolds()).toEqual(TYPED(1))
  })

  it('H4b useFieldsSaved: an autosaving editor says its fields are saved', async () => {
    vi.resetModules()                                                     // one module graph for the hook and the holds
    const { renderHook } = await import('@testing-library/react')
    const { useFieldsSaved } = await import('./useReloadHold')
    const { watchFieldInput, reloadHolds } = await import('./reloadHolds')
    watchFieldInput(document)
    document.body.innerHTML = '<section id="s"><textarea id="t"></textarea></section>'
    const t = document.getElementById('t')
    t.value = 'today I sized up too early'
    t.dispatchEvent(new Event('input', { bubbles: true }))
    const ref = { current: document.getElementById('s') }
    const { rerender } = renderHook(({ saved }) => useFieldsSaved(ref, saved), { initialProps: { saved: false } })
    expect(reloadHolds()).toEqual(TYPED(1))
    rerender({ saved: true })
    expect(reloadHolds()).toEqual([])
  })

  it('H5 an open Desk video holds; closed does not (the store registers its own check as it loads)', async () => {
    vi.resetModules()
    const { reloadHolds: holds } = await import('./reloadHolds')
    const vs = await import('../components/video/videoStore')
    vs.__reset()
    expect(holds()).toEqual([])
    vs.play([{ youtube_id: 'abc', title: 'Desk' }], 0)
    expect(holds()).toEqual(['a Desk video open'])
    vs.close()
    expect(holds()).toEqual([])
  })
})

/** An armed watch on fakes: { ctl, w } with the world in `w` (move it, then `ctl.check()`). It was armed QUIET_IDLE_MS ago and
 *  nobody has touched the page since; `justNow`: it was armed this moment (A5). */
function armed({ justNow = false, ...o } = {}) {
  const w = {
    t: 10 * H, visible: false, rth: false, holds: [], page: [], popouts: false,
    health: vi.fn(async () => ({ quiet_reload: true })), reloads: 0, store: new Map(), openMs: 10 * H,
  }
  const store = { getItem: (k) => w.store.get(k) ?? null, setItem: (k, v) => w.store.set(k, v), removeItem: (k) => w.store.delete(k) }
  const win = { location: { pathname: '/charts', search: '?x=1', hash: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const ctl = armQuietReload('assets/index-new.js', {
    announcedAt: 9 * H, now: () => w.t, sessionNow: () => w.t, win, doc: null, store,
    visible: () => w.visible, onDeskChange: () => () => {}, holds: () => w.holds, page: () => w.page,
    deferred: () => w.popouts, rth: () => w.rth, fetchHealth: (...a) => w.health(...a),
    reload: () => { w.reloads++ }, capture: () => ({ x: 0, y: 120, els: [] }), held: () => [['NVDA', '5']],
    views: () => ({ c1: { date: '2026-03-02', width: 120 } }), open: () => w.openMs, sound: () => true,
    setTimer: () => 0, clearTimer: () => {}, presses: () => () => {}, ...o,
  })
  if (!justNow) w.t += QUIET_IDLE_MS
  return { ctl, w, win }
}
/** The same, with what it listens to in hand: heard.tab (the browser's visibilitychange), heard.desk (the desktop app's). */
function listening() {
  const heard = {}
  return {
    heard,
    ...armed({
      doc: { addEventListener: (ev, fn) => { if (ev === 'visibilitychange') heard.tab = fn }, removeEventListener: () => {} },
      onDeskChange: (fn) => { heard.desk = fn; return () => {} },
    }),
  }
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
      views: { c1: { date: '2026-03-02', width: 120 } },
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
    listeners.pointermove()
    expect((await ctl.check()).why).toBe('input just now')
    w.t += INPUT_SETTLE_MS
    expect((await ctl.check()).go).toBe(true)
    expect(Object.keys(listeners).sort()).toEqual(['pointermove', 'touchstart'])
  })

  it('A3c a key, a press, the wheel and a typed character arrive through the page press clock (no key listener of its own)', async () => {
    const win = { location: { pathname: '/', search: '', hash: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const { ctl, w } = armed({ win, presses: undefined })   // the default: the page's real press clock
    w.health = vi.fn(async () => ({ quiet_reload: false }))   // never goes: the input rule is read before the switch
    for (const type of ['keydown', 'pointerdown', 'wheel', 'input']) {
      w.t += INPUT_SETTLE_MS
      expect((await ctl.check()).why, type).toBe('off on the server')
      window.dispatchEvent(new Event(type))
      expect((await ctl.check()).why, type).toBe('input just now')
    }
    ctl.disarm()
    expect(win.addEventListener.mock.calls.map((c) => c[0]).sort()).toEqual(['pointermove', 'touchstart'])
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

  it('A5 the start of the watch counts as input: a visible page waits QUIET_IDLE_MS from there, a hidden one INPUT_SETTLE_MS', async () => {
    const seen = armed({ justNow: true })
    seen.w.visible = true
    seen.w.t += QUIET_IDLE_MS - 1
    expect((await seen.ctl.check()).why).toBe('visible and in use')
    expect(seen.w.reloads).toBe(0)
    seen.w.t += 1
    expect((await seen.ctl.check()).go).toBe(true)
    const hidden = armed({ justNow: true })
    hidden.w.t += INPUT_SETTLE_MS - 1
    expect((await hidden.ctl.check()).why).toBe('input just now')
    hidden.w.t += 1
    expect((await hidden.ctl.check()).go).toBe(true)
  })

  it('A6 the page\'s own age is read at every look: too young, then old enough; and by default it is this page\'s', async () => {
    const { ctl, w } = armed()
    w.openMs = MIN_OPEN_MS - 1
    expect((await ctl.check()).why).toBe('opened not long ago')
    expect(w.health).not.toHaveBeenCalled()
    w.openMs = MIN_OPEN_MS
    expect((await ctl.check()).go).toBe(true)
    const own = armed({ open: undefined })                                 // the default: this test page, a moment old
    expect((await own.ctl.check()).why).toBe('opened not long ago')
  })

  it('A7 coming back to the page counts as input, in a browser and in the desktop app: QUIET_IDLE_MS from there', async () => {
    for (const from of ['tab', 'desk']) {
      const { heard, ctl, w } = listening()
      w.holds = ['a note being saved']                                     // hidden for hours, and something held it
      w.t += 3 * H
      expect((await ctl.check()).go).toBe(false)
      w.holds = []
      w.visible = true
      heard[from]()
      w.t += QUIET_IDLE_MS - 1
      expect((await ctl.check()).why, from).toBe('visible and in use')
      w.t += 1
      expect((await ctl.check()).go, from).toBe(true)
    }
  })

  it('A8 the moment the page is hidden it is looked at, without waiting for the next CHECK_MS', async () => {
    for (const from of ['tab', 'desk']) {
      const { heard, w } = listening()                                     // hidden and quiet; its timer never ticks here
      heard[from]()
      await vi.waitFor(() => { expect(w.reloads, from).toBe(1) })
    }
  })

  it('A9 by default the page asks its own browser whether alerts can still ring', async () => {
    const { ctl, w } = armed({ sound: undefined })
    expect((await ctl.check()).why).toBe('its alerts might no longer ring')
    expect(w.health).not.toHaveBeenCalled()
    vi.stubGlobal('navigator', { userAgentData: { brands: [] } })
    expect((await ctl.check()).go).toBe(true)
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

  it('R4 rewarm waits for the bar store to register its warmers, then reads each tf\'s symbols from the device AT IDLE', async () => {
    const g = {}
    const timers = []
    const idles = []
    rewarm([['NVDA', '5'], ['AAPL', '5'], ['SPY', 'D']], { g, setTimer: (f) => timers.push(f), idle: (f) => idles.push(f) })
    expect(timers).toHaveLength(1)
    const warmMemFromIDB = vi.fn(async () => {})
    g[WARMERS_GLOBAL] = { warmMemFromIDB }
    timers.shift()()
    expect(warmMemFromIDB).not.toHaveBeenCalled()                         // nothing read until the page is idle
    while (idles.length) await idles.shift()()
    expect(warmMemFromIDB.mock.calls).toEqual([[['NVDA', 'AAPL'], ['5']], [['SPY'], ['D']]])
  })

  it('R4b one chunk of WARM_CHUNK per idle callback, the next scheduled only once the last one\'s reads are done', async () => {
    const pairs = Array.from({ length: WARM_CHUNK * 2 + 1 }, (_, i) => [`S${i}`, 'D'])
    const idles = []
    let finish
    const warmMemFromIDB = vi.fn(() => new Promise((r) => { finish = r }))
    rewarm(pairs, { g: { [WARMERS_GLOBAL]: { warmMemFromIDB } }, idle: (f) => idles.push(f) })
    expect(idles).toHaveLength(1)
    const run = idles.shift()()
    expect(warmMemFromIDB).toHaveBeenCalledTimes(1)
    expect(warmMemFromIDB.mock.calls[0][0]).toHaveLength(WARM_CHUNK)
    expect(idles).toHaveLength(0)                                         // not before the reads are done
    finish(); await run
    expect(idles).toHaveLength(1)
    const run2 = idles.shift()(); finish(); await run2
    const run3 = idles.shift()(); finish(); await run3
    expect(warmMemFromIDB.mock.calls.map((c) => c[0].length)).toEqual([WARM_CHUNK, WARM_CHUNK, 1])
    expect(idles).toHaveLength(0)
  })

  it('R5 the global names are the ones the bar store publishes', () => {
    expect(WARMERS_GLOBAL).toBe(STORE_WARMERS_KEY)
    const src = fs.readFileSync(path.resolve(HERE, '../data/barStore/index.js'), 'utf8')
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
    const release = acquireBuildWatch({
      fetchHealth: async () => { polls.push(id); return { build_id: id, source: 'build', built_at: '2026-12-09T22:00:00.000Z' } },
      intervalMs: 25, clientBuiltAt: '2026-12-08T22:00:00.000Z',
    })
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

  it('W1c a build that is different but NOT newer (another pod, a stale build): the toast, never the quiet reload', async () => {
    const { acquireBuildWatch, __resetBuildWatchForTests } = await import('./buildWatch')
    const { armForBuild, armedBuild } = await import('./quietReload')
    const guard = await import('./reloadGuard')
    __resetBuildWatchForTests()
    armForBuild(null)
    const script = document.createElement('script')
    script.type = 'module'; script.setAttribute('src', '/assets/index-old.js')
    document.head.appendChild(script)
    const announce = vi.spyOn(guard, 'announceNewBuild')
    let polls = 0
    const release = acquireBuildWatch({
      fetchHealth: async () => { polls++; return { build_id: 'assets/index-other.js', source: 'build', built_at: '2026-12-08T21:00:00.000Z' } },
      intervalMs: 25, clientBuiltAt: '2026-12-08T22:00:00.000Z',
    })
    try {
      await vi.waitFor(() => { expect(polls).toBeGreaterThanOrEqual(4) })
      await new Promise((r) => setTimeout(r, 30))
      expect(armedBuild()).toBe(null)
    } finally {
      release(); __resetBuildWatchForTests(); script.remove(); armForBuild(null); announce.mockRestore()
    }
  })

  it('N1 isNewerBuild: only a well-formed stamp LATER than the page\'s own', async () => {
    const { isNewerBuild } = await import('./buildWatch')
    const me = '2026-12-09T10:00:00.000Z'
    expect(isNewerBuild('2026-12-09T10:00:00.001Z', me)).toBe(true)
    expect(isNewerBuild(me, me)).toBe(false)
    expect(isNewerBuild('2026-12-09T09:59:59.999Z', me)).toBe(false)
    for (const bad of ['', null, undefined, 'later', '2026-12-09 11:00:00']) {
      expect(isNewerBuild(bad, me)).toBe(false)
      expect(isNewerBuild('2026-12-10T00:00:00.000Z', bad)).toBe(false)   // a page with no stamp (dev) never reloads
    }
  })

  it('W4 the watcher installs the generic hold from the first input', async () => {
    vi.resetModules()
    const { acquireBuildWatch, __resetBuildWatchForTests } = await import('./buildWatch')
    const rh = await import('./reloadHolds')
    __resetBuildWatchForTests()
    const release = acquireBuildWatch({ fetchHealth: async () => null, intervalMs: 60_000 })
    try {
      document.body.innerHTML = '<textarea id="t"></textarea>'
      const t = document.getElementById('t'); t.value = 'draft'
      t.dispatchEvent(new Event('input', { bubbles: true }))
      expect(rh.reloadHolds()).toEqual(['a field changed and not yet saved (1 field)'])
    } finally { release(); __resetBuildWatchForTests(); rh.__resetReloadHoldsForTests() }
  })

  it('W3 the charts\' zoom and position come back through their own view lock (written at every pan or zoom settle)', () => {
    const pane = fs.readFileSync(path.resolve(HERE, '../components/chart/pane/ChartPane.jsx'), 'utf8')
    expect(pane).toContain('viewLockKey={chartId ? `uct.charts.viewLock.${chartId}` : \'uct.charts.viewLock\'}')
    const sc = fs.readFileSync(path.resolve(HERE, '../components/StockChart.jsx'), 'utf8')
    expect(sc).toContain('if (viewLockKey && !userViewLockedRef.current && userLockedViewRef.current === null) {')
    expect(sc).toContain('const _saved = readViewLock()')
    expect((sc.match(/persistViewLock\(\)/g) || []).length).toBeGreaterThanOrEqual(5)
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
      '../pages/charts/ChartsWorkspace.jsx#replay': "useReloadHold(!!replayCutoff, 'a bar replay')",   // ChartsWorkspace.replayHold.test.jsx
      '../pages/screener/workspace/useReplay.js': "useReloadHold(!!at.cutoff, 'a bar replay')",
      // #4443's review: playing, listening, live and recording
      '../context/VoiceContext.jsx': "useReloadHold(state.status !== 'idle' && state.status !== 'error', 'voice playing or listening')",
      '../pages/journal-2-0/lib/useVoiceRecorder.js': "useReloadHold(state === 'recording' || state === 'paused', 'a recording in progress')",
      '../components/video/videoStore.js': "addReloadCheck(() => (state.mode !== 'closed' ? 'a Desk video open' : null))",
      '../hooks/useRealtimeSession.js': "addReloadCheck(() => (pcRef.current ? 'a live voice conversation' : null))",
      // ...and the autosaving editors say when their typed fields are saved (the generic hold)
      '../pages/journal-2-0/components/notebook/NoteEditorPage.jsx#saved': "useFieldsSaved(pageRef, saveStatus === 'saved')",
      '../pages/journal-2-0/components/calendar/DayReflection.jsx#saved': "useFieldsSaved(sectionRef, status === 'saved' || status === 'idle')",
    }
    for (const [rel, call] of Object.entries(sites)) {
      expect(fs.readFileSync(path.resolve(HERE, rel.split('#')[0]), 'utf8').replace(/\r\n/g, '\n'), rel).toContain(call)
    }
    expect(fs.readFileSync(path.resolve(HERE, './quietReload.js'), 'utf8'))
      .toContain('holds = () => [...reloadHolds(), ...[preferenceWritesOpen()].filter(Boolean)]')
  })
})

// (last in the file: it loads the module anew)
describe('the page\'s own two clocks', () => {
  it('Q12b by default openFor asks both, and a browser that slept before this page (it dates it hours too early) shortens nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T10:00:00Z') })
    let t = 60_000
    vi.stubGlobal('performance', { now: () => t, timeOrigin: Date.now() - 60_000 - 10 * H })
    vi.resetModules()
    const page = await import('./quietReload')                             // fetched when the page is a minute old
    expect(page.openFor()).toBe(60_000)
    t += H                                                                 // then nine hours pass, eight of them asleep
    vi.setSystemTime(Date.now() + 9 * H)
    expect(page.openFor()).toBe(9 * H + 60_000)
  })
})
