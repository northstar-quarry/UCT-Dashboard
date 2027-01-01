// ⭐ THE QUIET RELOAD (lib/quietReload.js): a confirmed newer build is applied by itself, only when nothing would be lost.
//
//   RULES (decide, one per rule)  Q1 no build   Q2 already reloaded toward it   Q3 a hold   Q4 a pop-out   Q5 input just now
//                                 Q6 visible and in use   Q7 visible during the session   Q8 the cap   Q9 hidden at any hour
//                                 Q10 the server's switch, fail closed   Q11 opened less than MIN_OPEN_MS ago
//                                 Q12 how long a page has been open (its own load; a clock set back; a sleep)
//                                 Q13 a browser whose alerts might no longer ring after it
//                                 Q14 another board is stored than the one on the screen: the reload would bring that one here
//                                 Q15 the desktop app while another window is in front, or in the tray: it might come forward
//                                 Q16 another page than a charts board of which all is stored: it might come back without what it shows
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
//               A10 the hour around the session's two ends, for a visible page   A11 the server's board: asked last, and seldom again
//               A12 no note, no reload   A13 the desktop app's page asks for the focus; a browser's does not
//               A14 a page that is not known to come back as it is asks the server nothing
//   BOARD       B1 no charts board here, or one without its voice: no, and nothing is asked   B2 every open board is asked (pages/charts/storedAsShown.test.js: what it says)
//               B4 no answer: no
//               B6 B7 with the real preferences: a ticker set by another device before the board opened; one set by a popup behind it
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
  BEFORE_OPEN_MS, AFTER_CLOSE_MS, SPREAD_MS,
} from './quietReload'
import { setDeskHidden, __resetDeskVisibility } from './deskVisibility'
import { emitWorkspaceConflict, __resetWorkspaceConflictsForTests } from './workspaceConflict'
import { __resetPressClockForTests } from './pressClock'
import {
  holdReload, addReloadCheck, reloadHolds, __resetReloadHoldsForTests, watchFieldInput, markFieldsSaved, fieldOf,
} from './reloadHolds'
import { STORE_WARMERS_KEY } from '../utils/barsWarm'

const HERE = path.dirname(fileURLToPath(import.meta.url))

afterEach(() => { __resetReloadHoldsForTests(); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals() })

const H = 3600_000
const base = {
  target: 'assets/index-new.js', announcedAt: 0, now: 2 * H, lastInputAt: 0, hidden: false, rth: false, openMs: MIN_OPEN_MS,
  holds: [], popouts: false, looped: false, allowed: true, sound: true, board: true, front: true, known: true,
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
  it('Q14 another board is stored than the one on the screen: never, past the cap too', () => {
    for (const board of [false, null, undefined]) {
      expect(d({ board, hidden: true, now: FORCE_AFTER_MS * 3 })).toMatchObject({ go: false, why: 'another board is stored than the one on the screen' })
    }
  })
  it('Q15 the desktop app not in front: never, in the tray, idle behind another program, past the cap', () => {
    for (const o of [{}, { hidden: true }, { now: FORCE_AFTER_MS * 3 }]) expect(d({ ...o, front: false })).toMatchObject({ go: false, why: 'the desktop app is not in front' })
  })
  it('Q16 a page that is not known to come back as it is (the Screener with its picked stock, a maximized chart): never, past the cap too', () => {
    for (const o of [{}, { hidden: true }, { now: FORCE_AFTER_MS * 3 }, { known: undefined }]) expect(d({ known: false, ...o })).toMatchObject({ go: false, why: 'it might not come back as it is' })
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
    health: vi.fn(async () => ({ quiet_reload: true })), board: vi.fn(async () => true), reloads: 0, store: new Map(), openMs: 10 * H,
  }
  const store = { getItem: (k) => w.store.get(k) ?? null, setItem: (k, v) => w.store.set(k, v), removeItem: (k) => w.store.delete(k) }
  const win = { location: { pathname: '/charts', search: '?x=1', hash: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const ctl = armQuietReload('assets/index-new.js', {
    announcedAt: 9 * H, now: () => w.t, sessionNow: () => w.t, win, doc: null, store,
    visible: () => w.visible, onDeskChange: () => () => {}, holds: () => w.holds, page: () => w.page,
    deferred: () => w.popouts, rth: () => w.rth, fetchHealth: (...a) => w.health(...a), board: (...a) => w.board(...a), spread: 0,
    reload: () => { w.reloads++ }, capture: () => ({ x: 0, y: 120, els: [] }), held: () => [['NVDA', '5']],
    views: () => ({ c1: { date: '2026-03-02', width: 120 } }), open: () => w.openMs, sound: () => true, front: () => true, known: () => true,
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

  it('A10 a visible page: the session begins half an hour before the open and ends 15 minutes after the close, later in some pages', async () => {
    expect([BEFORE_OPEN_MS, AFTER_CLOSE_MS, SPREAD_MS]).toEqual([30 * 60_000, 15 * 60_000, 10 * 60_000])
    const MIN = 60_000, open = Date.parse('2026-12-09T14:30:00Z'), close = Date.parse('2026-12-09T21:00:00Z')
    const at = async (t, { spread = 0, visible = true } = {}) => {
      const { ctl, w } = armed({ rth: undefined, spread, announcedAt: t - H })      // (the real calendar)
      w.visible = visible
      w.t = t
      return (await ctl.check()).go
    }
    const goes = async (when, o) => Object.fromEntries(await Promise.all(Object.entries(when).map(async ([k, t]) => [k, await at(t, o)])))
    const moments = { early: open - 31 * MIN, soon: open - 30 * MIN, open, noon: open + 3 * H, last: close - 1, bell: close, after: close + 15 * MIN - 1, free: close + 15 * MIN }
    expect(await goes(moments)).toEqual({ early: true, soon: false, open: false, noon: false, last: false, bell: false, after: false, free: true })
    expect(await goes({ a: close + 24 * MIN, b: close + 25 * MIN }, { spread: SPREAD_MS })).toEqual({ a: false, b: true })
    expect(Object.values(await goes(moments, { visible: false }))).not.toContain(false)      // hidden: at any hour, as before
    const saturday = { bell: close + 72 * H }
    expect(await goes(saturday)).toEqual({ bell: true })
  })

  it('A10b each page has its own moment after the close', async () => {
    const close = Date.parse('2026-12-09T21:00:00Z')
    const leaves = []
    for (const r of [0, 0.5, 0.99]) {
      vi.spyOn(Math, 'random').mockReturnValue(r)
      const { ctl, w } = armed({ rth: undefined, spread: undefined, announcedAt: close - H })
      vi.mocked(Math.random).mockRestore()
      w.visible = true
      for (let m = 0; m < 30 && !w.reloads; m++) { w.t = close + m * 60_000; await ctl.check() }
      leaves.push((w.t - close) / 60_000)
    }
    expect(leaves).toEqual([15, 20, 25])
  })

  it('A11 the server holds another board: no reload; asked again only after KILL_CHECK_MS, and then it may go', async () => {
    const { ctl, w } = armed()
    w.board = vi.fn(async () => false)
    expect((await ctl.check()).why).toBe('another board is stored than the one on the screen')
    w.t += KILL_CHECK_MS - 1
    expect((await ctl.check()).why).toBe('another board is stored than the one on the screen')
    expect(w.board).toHaveBeenCalledTimes(1)
    w.board = vi.fn(async () => { throw new Error('502') })                // no answer is no yes
    w.t += 1
    expect((await ctl.check()).go).toBe(false)
    w.board = vi.fn(async () => true)
    w.t += KILL_CHECK_MS
    expect((await ctl.check()).go).toBe(true)
    expect([w.board.mock.calls.length, w.reloads]).toEqual([1, 1])
    const held = armed()                                                   // nothing is asked while another rule holds it, or the switch is off
    held.w.holds = ['an agent run']; await held.ctl.check()
    held.w.holds = []; held.w.health = vi.fn(async () => ({ quiet_reload: false })); await held.ctl.check()
    expect(held.w.board).not.toHaveBeenCalled()
  })

  it('A11b input while the board is asked for stops it', async () => {
    const { ctl, w } = armed()
    w.board = vi.fn(async () => { w.holds = ['a drawing in progress']; return true })
    expect((await ctl.check()).why).toBe('would lose: a drawing in progress')
    expect(w.reloads).toBe(0)
  })

  it('A12 the next page cannot be told (storage blocked or full): no reload, or it would go again and again', async () => {
    for (const store of [null, { getItem: () => null, setItem: () => { throw new Error('full') }, removeItem: () => {} }]) {
      const { ctl, w } = armed({ store })
      expect((await ctl.check()).why).toBe('the next page could not be told')
      expect(w.reloads).toBe(0)
    }
    expect(LOOP_GUARD_MS).toBeGreaterThan(MIN_OPEN_MS)                     // (a shorter one is over before the next page may go at all)
  })

  it('A13 the desktop app goes only while its window is in front (its shell focuses every page it has loaded, in the tray too); a browser\'s page need not be', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    __resetPressClockForTests()
    try {
      expect((await armed({ front: undefined }).ctl.check()).go).toBe(true)
      window.uctDesktop = { bridgeVersion: 1, capabilities: [] }
      const { ctl, w } = armed({ front: undefined })
      const why = async () => (await ctl.check()).why
      expect(await why()).toBe('the desktop app is not in front')
      focus.mockReturnValue(true)                                          // loaded in the tray, and focused there
      expect(await why()).toBe('the desktop app is not in front')
      navigator.userActivation = { hasBeenActive: true }                   // (the engine's word of the page before it, carried over a reload)
      expect(await why()).toBe('the desktop app is not in front')
      document.body.dispatchEvent(new Event('wheel', { bubbles: true }))   // a window that is not in front is scrolled too
      expect(await why()).toBe('the desktop app is not in front')
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))      // somebody has used this page,
      setDeskHidden(true)                                                  // and every window of the app was put away since
      expect(await why()).toBe('the desktop app is not in front')
      expect(w.health).not.toHaveBeenCalled()
      setDeskHidden(false)
      focus.mockReturnValue(false)                                         // on the screen, but another program is the one in use
      expect(await why()).toBe('the desktop app is not in front')
      expect(w.health).not.toHaveBeenCalled()
      focus.mockReturnValue(true)
      expect((await ctl.check()).go).toBe(true)
    } finally { focus.mockRestore(); delete window.uctDesktop; delete navigator.userActivation; __resetDeskVisibility(); __resetPressClockForTests() }
  })

  it('A14 a page that is not known to come back as it is asks the server nothing, and goes once it is', async () => {
    const { ctl, w } = armed({ known: () => w.known })
    expect((await ctl.check()).why).toBe('it might not come back as it is')
    expect([w.health, w.board].map((f) => f.mock.calls.length)).toEqual([0, 0])
    w.known = true
    expect((await ctl.check()).go).toBe(true)
    expect((await armed({ known: undefined }).ctl.check()).why).toBe('it might not come back as it is')     // by default: is a charts board in front?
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
      // #7040's review: an answer being written, and what is kept in memory only (each store's own test shows when it holds)
      '../pages/charts/widgets/AiSearchWidget.jsx': "useReloadHold(loading || (!readOnly && thread.length > 0), 'an answer in the AI search')",
      '../pages/charts/widgets/ScanBuilder.jsx': "useReloadHold(true, 'a scan being built')",
      '../pages/journal-2-0/components/notebook/AskPanel.jsx': "useReloadHold(status === 'asking' || status === 'done', 'an answer in the notebook')",
      '../pages/journal-2-0/components/notebook/WritingHelpPanel.jsx': "useReloadHold(status === 'writing' || status === 'ready', 'a draft in the notebook')",
      '../pages/journal-2-0/hooks/useOutliving.js': "'words or an answer in the journal'",
      '../pages/journal-2-0/lib/tradeSaves.js': "addReloadCheck(() => (unsent.size || open.size ? 'a trade being saved' : null))",
      '../components/help/reportDraft.js': "'a report not sent yet'",
      '../components/help/reportOutbox.js': "'a report on its way'",
      // ...and the autosaving editors say when their typed fields are saved (the generic hold)
      '../pages/journal-2-0/components/notebook/NoteEditorPage.jsx#saved': "useFieldsSaved(pageRef, saveStatus === 'saved')",
      '../pages/journal-2-0/components/calendar/DayReflection.jsx#saved': "useFieldsSaved(sectionRef, status === 'saved' || status === 'idle')",
    }
    for (const [rel, call] of Object.entries(sites)) {
      expect(fs.readFileSync(path.resolve(HERE, rel.split('#')[0]), 'utf8').replace(/\r\n/g, '\n'), rel).toContain(call)
    }
    expect(fs.readFileSync(path.resolve(HERE, './quietReload.js'), 'utf8'))
      .toContain("holds = () => [...reloadHolds(), ...[preferenceWritesOpen()].filter(Boolean), ...(anyWorkspaceConflict() ? ['a board change the server refused'] : [])]")
  })

  it('H7 a board change the server refused holds it: what is on the screen is stored nowhere', async () => {
    const { ctl } = armed({ holds: undefined })
    try {
      emitWorkspaceConflict({ key: 'multichart_state', code: 'workspace_conflict' })
      expect((await ctl.check()).why).toBe('would lose: a board change the server refused')
    } finally { __resetWorkspaceConflictsForTests() }
    expect((await ctl.check()).go).toBe(true)
  })
})

// (owner decision D1: the chart never moves by itself) One copy of these per MEMBER: a second window, the desktop app or the phone saves over it.
// What a board says of the stored one: pages/charts/storedAsShown.test.js. Here: that it is asked, and with the real preferences hook.
describe('B the board the page would come back with', () => {
  const GROUPS = 'charts_workspace_groups'
  const mine = {
    charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'c1', type: 'chart' }] }), charts_active_template: 'tpl_1', [GROUPS]: '{"A":"NVDA"}',
    multichart_state: JSON.stringify({ mode: 'workspace', layout: '1x1', cells: [{ id: 'g1', sym: 'NVDA', tf: '5' }] }),
  }
  /** This window has read `mine` once, and no board stands yet. `server.prefs` is what the account holds from then on. */
  async function page() {
    vi.resetModules()
    const server = { prefs: { ...mine }, asked: [], posts: [] }
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const headers = new Headers({ 'X-Workspace-Doc': 'document; v=7' })
      if (init?.method === 'POST') {
        const b = JSON.parse(init.body)
        server.posts.push(b); server.prefs[b.key] = b.value
        return { ok: true, status: 200, headers, json: async () => ({ ok: true, version: 8 }) }
      }
      server.asked.push(String(url)); server.cache = init?.cache
      const wanted = new URL(String(url), 'http://x').searchParams.get('keys')?.split(',')
      const body = wanted ? Object.fromEntries(Object.entries(server.prefs).filter(([k]) => wanted.includes(k))) : server.prefs
      return { ok: true, status: 200, headers, json: async () => structuredClone(body) }
    }))
    const prefs = await import('../hooks/usePreferences')
    const { boardsAsShown: would, boardInFront: known } = await import('./quietReload')
    const { storedAsShown } = await import('../pages/charts/storedAsShown')
    const { SWRConfig } = await import('swr')
    await prefs.refreshPreferences()
    server.asked.length = 0
    const cached = () => SWRConfig.defaultValue.cache.get('/api/auth/preferences').data
    /** A Charts board opens: it draws what this window holds, once, and says so (pages/charts/ChartsWorkspace.jsx). */
    const opens = (asShown) => {
      const { multichart_state: _grid, ...drawn } = cached()
      const holder = { asShown: asShown || ((stored, saved) => storedAsShown(stored, { grid: null, tickers: drawn[GROUPS], saved })) }
      prefs.noteBoardSeeded(holder, drawn)
      return holder
    }
    return { server, prefs, would, known, opens, cached }
  }

  it('B1 no charts board in this window, or one that does not answer for itself: not known to come back, and nothing is asked', async () => {
    const p = await page()
    expect(p.known()).toBe(false)
    const board = p.opens()
    expect(p.known()).toBe(true)
    const voice = board.asShown
    board.asShown = null                                                   // behind another page, or a chart is maximized (ChartsWorkspace.adoptBoard.test.jsx)
    expect(p.known()).toBe(false)
    board.asShown = voice
    board.isAlive = () => false                                            // the window was narrowed to the phone's layout and back: its element is another one
    expect(p.known()).toBe(false)
    p.prefs.releaseBoardSeeds(p.opens())                                   // the member went to another page
    expect([p.known(), p.server.asked]).toEqual([false, []])
  })

  it('B2 every open board is asked about what the server holds now, and told what this window saved last', async () => {
    const p = await page()
    p.opens()
    expect(await p.would()).toBe(true)
    expect(p.server.asked).toEqual(['/api/auth/preferences?keys=charts_workspace_layout,charts_active_template,charts_workspace_groups,multichart_state'])
    expect(p.server.cache).toBe('no-store')                                // never an answer the browser kept
    const second = vi.fn(() => false)
    p.opens(second)
    expect(await p.would()).toBe(false)
    const [stored, saved] = second.mock.calls[0]
    expect([stored, saved('charts_active_template')]).toEqual([mine, 'tpl_1'])
  })

  it('B4 no answer is no yes', async () => {
    const p = await page()
    p.opens()
    fetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => mine })
    expect(await p.would()).toBe(false)
    expect(await p.would()).toBe(true)
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(p.would()).rejects.toThrow()                              // (the watch takes it as a no: A11)
  })

  it('B6 the phone\'s ticker was in this window before the board opened: it shows what the account holds', async () => {
    const p = await page(), phone = '{"A":"TSLA"}'
    p.server.prefs[GROUPS] = phone
    await p.prefs.mergeIntoPreferenceCache(GROUPS, () => phone)            // lib/memberSync.js
    expect(p.cached()[GROUPS]).toBe(phone)
    p.opens()
    expect(await p.would()).toBe(true)
  })

  it('B7 a popup on another page set the ticker behind the board: it still shows NVDA, and would come back with AMD', async () => {
    const p = await page()
    p.opens()
    const { renderHook, act } = await import('@testing-library/react')
    const { default: useAppFocus } = await import('../hooks/useAppFocus')
    const { result, unmount } = renderHook(() => useAppFocus())
    await vi.waitFor(() => expect(result.current.symbol).toBe('NVDA'))
    await act(async () => { result.current.setSymbol('AMD') })             // components/TickerPopup.jsx
    await vi.waitFor(() => expect(p.server.posts.map((b) => [b.key, JSON.parse(b.value).A])).toEqual([[GROUPS, 'AMD']]))
    await vi.waitFor(() => expect(p.prefs.preferenceWritesOpen()).toBeNull())
    expect(p.prefs.savedPref(GROUPS)).toBe(p.server.prefs[GROUPS])         // (what this window saved last says nothing here)
    expect(await p.would()).toBe(false)
    unmount()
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
