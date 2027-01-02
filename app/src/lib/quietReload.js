// app/src/lib/quietReload.js — a new build is applied by itself, at a QUIET moment (2026-12-09).
//
// THE PROBLEM. A page (a browser tab, or the desktop app, which loads the site) keeps the JS it loaded. A new build
// only showed a dismissible toast (components/UpdateReadyToast.jsx), so a member who leaves the app open all week runs
// last week's code: none of the day's fixes reach them until they happen to reload.
//
// WHAT THIS DOES. Once the build watcher has CONFIRMED a newer build (lib/buildVersion.createBuildWatcher: the same id
// on two polls), this module looks every CHECK_MS, and the moment the app is hidden, and reloads the page when EVERY
// rule below holds (`decide`, pure, one sentence per rule; each is proved by its own mutant in quietReload.test.js):
//
//   1. a NEWER build is confirmed for this page (lib/buildWatch.js arms this only for a build stamped later than the
//      page's own, seen on two polls of the same source: two pods on different builds cannot bounce a page), and this page has not already reloaded toward it (LOOP_GUARD_MS: a
//      stale CDN that keeps serving the old entry must not reload a page in a loop); and the page has been open for
//      MIN_OPEN_MS, at any hour, hidden or not (the site is released many times a day, and every reload costs the page
//      what it holds in memory: at most one in that time, since every reload starts the count again);
//   2. NO MEMBER WORK WOULD BE LOST: nothing holds (lib/reloadHolds: ANY text field, textarea or contenteditable typed
//      into and not yet saved, whoever rendered it; plus the editors, recordings, the Desk video, voice and agent runs
//      that register by hand), no dialog or modal is open, no text is being typed into a focused field, no <video> or
//      <audio> is playing, no pop-out window is open (a reload closes it) and this page is not a Terminal pop-out child
//      (lib/reloadGuard.shouldDeferReload), and the alerts can still RING afterwards (`keepsSound`: Chrome, Edge and the
//      desktop app; in any other browser the toast stays). AND THE PAGE WOULD COME BACK WITH THE SAME CHARTS, which only the
//      charts board can say of itself (`boardInFront`, `boardsAsShown`): any other page in front may hold what is kept nowhere
//      (the Screener: the stock picked in the list), and so may the board (a maximized chart, the phone's open page, a grid
//      that flips through a list). What only falls back to its default (a panel's period, an opened headline) does not count.
//      The board, its linked tickers and the grid are stored once for a member, and the last window that saved them wins:
//      where the stored ones are not those on the screen, the reload would bring others here (owner decision D1: the chart
//      never moves by itself). Such a page waits, and the toast stays. AND NO WINDOW WOULD COME FORWARD (`appInFront`): the
//      desktop app's shell gives every page it has loaded the focus, also in the tray and behind another program, where
//      Windows may flash its button or bring it to the front: the app's page goes only while its window is the one in front;
//   3. NEVER DURING INPUT OR A SWITCH: no input (pointer, key, wheel, touch) in the last INPUT_SETTLE_MS, even hidden
//      (so the debounced saves an input starts, the charts layout's included, have gone out and come back);
//   4. QUIET: the browser tab is HIDDEN, at any hour; or, visible, no input for QUIET_IDLE_MS OUTSIDE the regular session
//      (a visible chart during the session is being watched, mouse or not). The half hour before the open and the first 15 to
//      25 minutes after the close, in each page its own (`spread`), count as the session too: else every page that nobody
//      touches went in the same 30 seconds at the closing bell. Coming back to a hidden page counts as input;
//   5. THE SERVER HAS NOT TURNED IT OFF: /api/health `quiet_reload` is true, read fresh right before the reload (at
//      most once per KILL_CHECK_MS). Anything else, an error or a missing field included, is off (FAIL CLOSED): the
//      server's QUIET_RELOAD_ENABLED (api/main.py) stops every open page at its next look, with no deploy.
// THE CAP: FORCE_AFTER_MS after the build was confirmed, rule 4's session clause is dropped (a visible page idle for
// QUIET_IDLE_MS reloads during the session too). Rules 1, 2, 3 and 5 never relax: until they hold, the toast stays,
// exactly as before.
//
// AFTER THE RELOAD. The page comes back on the same URL (route, and the charts' layout, symbols and timeframes, which
// persist on their own), and this module puts back the scroll positions it wrote just before it reloaded
// (`RESTORE_KEY`, sessionStorage, read once and deleted). The bar store's MEMORY does not survive a reload (its registry
// starts empty); its persisted copies (IndexedDB `uct_bars_v1`) and the device store (OPFS) do. So the reload also writes
// down the copies the page held (`captureHeld`, newest first, MAX_WARM) and, once the new page's bar store is up, reads
// them back into memory from those stores with no network (`rewarm` -> warmMemFromIDB): the first switches after the
// reload find the same copies the page held before it. That re-read runs at IDLE priority, a few symbols per idle
// callback (`rewarm`), so it never competes with the member's first switch. The charts' zoom and position come back
// through their own view lock (components/StockChart.jsx `viewLockKey`, written at every pan or zoom settle on /charts,
// so always written before the 30 s input settle ends). Scroll positions are BEST EFFORT (a list that renders
// differently after the reload may land elsewhere). Not restored: which pane was active, and the zoom of a grid cell
// (both are not persisted by the charts page). Each chart's COMMITTED view date (its date box) comes back too, through this
// reload's one-shot note only (lib/restoredView.js: never stored anywhere a member's own reload would read it). The alerts
// that went off while the page was hidden pop up when the member is back (alerts2/AlertPopHost.jsx, lib/ownReload.js).
//
// Loaded lazily (lib/buildWatch.js imports it at an idle moment once the page has been open a minute, while its build's
// files are still served, or to restore after a quiet reload), so first open pays nothing for it.

import { reloadHolds } from './reloadHolds'
import { PREFS_URL, openBoards, preferenceWritesOpen, savedPref } from '../hooks/usePreferences'
import { anyWorkspaceConflict } from './workspaceConflict'
import { shouldDeferReload, reloadNow } from './reloadGuard'
import { isAppVisible, onDeskHiddenChange } from './deskVisibility'
import { isDesktopApp } from './desktopBridge'
import { inRegularSession } from '../data/deviceStore/fresh'
import { serverNow } from './serverClock'
import { captureViewDates, seedRestoredViewDates } from './restoredView'
import { lastPress, onPress, PRESS, PRESS_OR_TYPE } from './pressClock'
import { BEGAN_AT, OWN_RELOAD_KEY } from './ownReload'

/** A page moves by itself only once it has been open this long: at most one such reload in that time. */
export const MIN_OPEN_MS = 2 * 3600_000
/** No input for this long and the visible page is quiet (outside the regular session, or past the cap). */
export const QUIET_IDLE_MS = 10 * 60_000
/** Never within this long of the last input, even hidden: a switch is still being answered, and every debounced save an
 *  input starts (the charts layout: 500 ms + up to 3 s; a day reflection: 1.5 s; the terminal layout: 1 s) has been
 *  sent and answered. */
export const INPUT_SETTLE_MS = 30_000
/** How often the rules are looked at while a newer build waits (and at once when the app becomes hidden). */
export const CHECK_MS = 30_000
/** For a visible page the session begins this long before the open and ends this long after the close, and up to SPREAD_MS later, each
 *  page at its own moment (rule 4). */
export const BEFORE_OPEN_MS = 30 * 60_000
export const AFTER_CLOSE_MS = 15 * 60_000
export const SPREAD_MS = 10 * 60_000
/** The cap: this long after the build was confirmed, a quiet visible page reloads during the session too. */
export const FORCE_AFTER_MS = 24 * 3600_000
/** A page that reloaded toward a build does not reload toward the SAME build again within this long. ⛔ Longer than MIN_OPEN_MS: a shorter
 *  one is over before that page may go again, and holds nothing. */
export const LOOP_GUARD_MS = 12 * 3600_000
/** The server's switch is asked at most this often, and so is the server's board once another window's was found there. */
export const KILL_CHECK_MS = 5 * 60_000
/** What is stored once for a member, whichever window saves it: the charts board, the layout it came from, its linked tickers, the grid. */
export const BOARD_KEYS = ['charts_workspace_layout', 'charts_active_template', 'charts_workspace_groups', 'multichart_state']
/** Does a page keep the right to play a sound (an alert's ring) over its own reload? A browser refuses sound to a page nobody
 *  has clicked. Checked 2026-12-31: Chrome and Edge 159 keep the right when a page reloads itself, hidden or not, twice in a
 *  row too; the desktop app's engine always allows sound. Not known of Safari and Firefox (neither has `userAgentData`). */
export const keepsSound = (nav = globalThis.navigator) => !!nav && 'userAgentData' in nav
/** Is this the page the member has in front of them, as far as the desktop app goes? (A browser takes no window to the front for a page.)
 *  ⛔ The focus alone does not say so: the shell gives it to a page that loads in the tray too, and the word "hidden" may come before anybody
 *  here listens. Where somebody has pressed something in this page, its window was in front, and putting it away took the focus. (⛔ Not the
 *  engine's own word for it, `userActivation.hasBeenActive`: that is carried over a load which the page itself began.)
 *  parity:exempt only the desktop shell brings its window to the front when a page has loaded; a browser and the phone apps do not */
export const appInFront = () => !isDesktopApp() || (isAppVisible() && document.hasFocus() && lastPress(PRESS_OR_TYPE) > 0)
/** sessionStorage: what the reload puts back (scroll positions) and which build it reloaded toward. */
export const RESTORE_KEY = 'uct.quietReload.restore'
export const LAST_KEY = OWN_RELOAD_KEY
/** A restore older than this is not applied (the page was reloaded by hand much later). */
export const RESTORE_MAX_AGE_MS = 2 * 60_000
/** Scrolled elements written down, at most. */
export const MAX_SCROLLS = 40
/** The bar store's held keys, as the store publishes them (data/barStore/index.js getBarStore; pinned equal). */
export const HELD_KEYS_GLOBAL = '__uctBarStoreKeys'
/** The store's warmers, once the bar store is loaded (utils/barsWarm.js STORE_WARMERS_KEY; pinned equal). */
export const WARMERS_GLOBAL = '__uctStoreWarmers'
/** Held copies written down for the re-warm, at most. */
export const MAX_WARM = 300

// a member's input: a key, a press, the wheel or a typed character through the page's ONE press clock (lib/pressClock.js:
// a key listener of our own would be a raw one outside the shortcut registry, pages/command/keyListenerCensus.test.js),
// plus the pointer moves and touches it does not watch
const PRESSES = [...new Set([...PRESS, ...PRESS_OR_TYPE])]
const INPUT_EVENTS = ['pointermove', 'touchstart']
const DIALOG_SELECTOR = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]'
/** Symbols re-read per idle callback after a quiet reload (`rewarm`). */
export const WARM_CHUNK = 8
const TEXT_INPUT = /^(text|search|email|url|tel|number|password|date|time|datetime-local|month|week|)$/

/**
 * THE RULES (the header), pure. Returns { go: true } or { go: false, why } (the first rule that holds it).
 * @param {object} s
 * @param {string|null} s.target       the confirmed newer build id (null: none)
 * @param {number} s.announcedAt       when it was confirmed (ms)
 * @param {number} s.now               ms
 * @param {number} s.lastInputAt       ms of the newest member input since the watch began (none: its start)
 * @param {boolean} s.hidden           the app is hidden
 * @param {boolean} s.rth              the regular session is open (the server's clock)
 * @param {string[]} s.holds           what would be lost (reloadHolds + the page's own: dialogs, typing)
 * @param {boolean} s.popouts          a reload would close a window in use (reloadGuard.shouldDeferReload)
 * @param {boolean} s.looped           this page already reloaded toward `target` within LOOP_GUARD_MS
 * @param {number} s.openMs            how long this page has been open (`openFor`)
 * @param {boolean} s.sound            its alerts can still ring after the reload (`keepsSound`)
 * @param {boolean} s.front            no window would come forward by it (`appInFront`)
 * @param {boolean} s.known            a charts board is in front, and would come back with the same charts (`boardInFront`)
 * @param {boolean|null} s.allowed     the server's switch (true: on; anything else: off). Asked LAST, by the caller.
 * @param {boolean} s.board            the page would come back with the board it shows (`boardsAsShown`). Asked last too.
 */
export function decide(s) {
  if (!s.target) return { go: false, why: 'no newer build' }
  if (s.looped) return { go: false, why: 'already reloaded toward this build' }
  if (!s.sound) return { go: false, why: 'its alerts might no longer ring' }
  if (!s.front) return { go: false, why: 'the desktop app is not in front' }
  if (!s.known) return { go: false, why: 'it might not come back as it is' }
  if (!(s.openMs >= MIN_OPEN_MS)) return { go: false, why: 'opened not long ago' }
  if (s.holds && s.holds.length) return { go: false, why: `would lose: ${s.holds.join(', ')}` }
  if (s.popouts) return { go: false, why: 'a pop-out window is open' }
  if (!(s.now - s.lastInputAt >= INPUT_SETTLE_MS)) return { go: false, why: 'input just now' }
  if (!s.hidden) {
    if (!(s.now - s.lastInputAt >= QUIET_IDLE_MS)) return { go: false, why: 'visible and in use' }
    const capped = s.now - s.announcedAt >= FORCE_AFTER_MS
    if (s.rth && !capped) return { go: false, why: 'visible during the session' }
  }
  if (s.allowed !== true) return { go: false, why: 'off on the server' }
  if (s.board !== true) return { go: false, why: 'another board is stored than the one on the screen' }
  return { go: true }
}

/** Is a charts board in front here that shows no chart which is kept nowhere? (pages/charts/ChartsWorkspace.jsx: it takes its `asShown` away
 *  otherwise. A board that lost its element, and so its voice, counts as none.) */
export const boardInFront = () => { const boards = openBoards(); return boards.length > 0 && boards.every((b) => b.asShown) }

/** Would this page come back with the board it shows? The board says so of what the server holds (pages/charts/storedAsShown.js).
 *  Anything else, no answer included: no. */
export async function boardsAsShown() {
  const r = await fetch(`${PREFS_URL}?keys=${BOARD_KEYS.join(',')}`, { cache: 'no-store' })
  if (!r.ok) return false
  const stored = await r.json()
  return openBoards().every((b) => b.asShown(stored, savedPref))
}

/** What open on the PAGE itself would be lost (beside the registered holds): an open dialog, text being typed, media
 *  playing. */
export function pageHolds(doc = typeof document !== 'undefined' ? document : null, shown = _shown) {
  const out = []
  if (!doc) return out
  try {
    for (const el of doc.querySelectorAll(DIALOG_SELECTOR)) {
      if (shown(el)) { out.push('an open dialog'); break }
    }
    const a = doc.activeElement
    if (a && a !== doc.body) {
      const tag = String(a.tagName || '').toLowerCase()
      const typed = (tag === 'textarea' || (tag === 'input' && TEXT_INPUT.test(String(a.type || '').toLowerCase())))
        ? String(a.value || '').length > 0
        : (a.isContentEditable === true || a.getAttribute?.('contenteditable') === 'true')
      if (typed) out.push('text being typed')
    }
    for (const m of doc.querySelectorAll('video,audio')) {
      if (m.paused === false && m.ended !== true) { out.push('media playing'); break }
    }
  } catch {
    out.push('a page check that failed')
  }
  return out
}

function _shown(el) {
  try {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false
    return el.getClientRects().length > 0
  } catch { return true }
}

/** How long this page has been open, in ms: since its own load, so a reload, or a tab the browser brought back by loading it
 *  again, begins at zero. The longer of two clocks: the page's own (a clock set back never holds it up) and the wall (time
 *  the computer slept, which the first may leave out). */
export function openFor(own = performance.now(), byWall = Date.now() - BEGAN_AT) {
  return byWall > own ? byWall : own
}

function _session() {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

function _readJson(store, key) {
  try { const v = store?.getItem(key); return v ? JSON.parse(v) : null } catch { return null }
}

/** A CSS path for `el` from the body (tag and nth-of-type), stable across a reload of the same layout. */
export function pathOf(el, doc = document) {
  const parts = []
  let n = el
  while (n && n !== doc.body && n !== doc.documentElement && n.parentElement) {
    const tag = n.tagName.toLowerCase()
    let i = 1
    for (let p = n.previousElementSibling; p; p = p.previousElementSibling) if (p.tagName === n.tagName) i++
    parts.unshift(`${tag}:nth-of-type(${i})`)
    n = n.parentElement
  }
  return parts.length ? `body > ${parts.join(' > ')}` : null
}

/** The page's scroll positions: the window, and every scrolled element (at most MAX_SCROLLS). */
export function captureScroll(win = window, doc = document) {
  const els = []
  try {
    for (const el of doc.querySelectorAll('body *')) {
      if (els.length >= MAX_SCROLLS) break
      if (el.scrollTop > 0 || el.scrollLeft > 0) {
        const p = pathOf(el, doc)
        if (p) els.push([p, el.scrollTop, el.scrollLeft])
      }
    }
  } catch { /* nothing to keep */ }
  return { x: win.scrollX || 0, y: win.scrollY || 0, els }
}

/** Put back what `captureScroll` wrote, retrying while the page fills in (lists load after the first paint). */
export function applyScroll(saved, { win = window, doc = document, tries = 20, every = 250, setTimer = (f, ms) => setTimeout(f, ms) } = {}) {
  if (!saved) return
  let left = tries
  const pending = new Map((saved.els || []).map(([p, t, l]) => [p, [t, l]]))
  let winDone = !(saved.x || saved.y)
  const step = () => {
    if (!winDone) {
      try { win.scrollTo(saved.x || 0, saved.y || 0) } catch { /* none */ }
      winDone = Math.abs((win.scrollY || 0) - (saved.y || 0)) < 2 && Math.abs((win.scrollX || 0) - (saved.x || 0)) < 2
    }
    for (const [p, [t, l]] of [...pending]) {
      let el = null
      try { el = doc.querySelector(p) } catch { pending.delete(p); continue }
      if (!el) continue
      el.scrollTop = t
      el.scrollLeft = l
      if (Math.abs(el.scrollTop - t) < 2 && Math.abs(el.scrollLeft - l) < 2) pending.delete(p)
    }
    if ((winDone && pending.size === 0) || --left <= 0) return
    setTimer(step, every)
  }
  step()
}

/** The copies the bar store holds now, as [sym, tf] (regular keys only: no replay window, no '60e'), at most MAX_WARM. */
export function captureHeld(g = globalThis) {
  let keys = []
  try { keys = g[HELD_KEYS_GLOBAL]?.() || [] } catch { keys = [] }
  const out = []
  for (const k of [...keys].reverse()) {                     // the newest held first (the registry's LRU order)
    if (out.length >= MAX_WARM) break
    if (typeof k !== 'string' || k.includes('@to=')) continue
    const us = k.lastIndexOf('_')
    if (us <= 0) continue
    const sym = k.slice(0, us), tf = k.slice(us + 1)
    if (!sym || !tf || tf === '60e') continue
    out.push([sym, tf])
  }
  return out
}

/** Bring the copies the page held before the reload back into memory, from the device's own stores (IndexedDB, then
 *  the device store: warmMemFromIDB, no network), once the bar store has registered its warmers. AT IDLE PRIORITY: one
 *  chunk of WARM_CHUNK symbols per idle callback, the next only after the last one's reads are done, so the reads never
 *  compete with the member's first switch. Returns a stop. */
export function rewarm(pairs, {
  g = globalThis, tries = 120, every = 500, setTimer = (f, ms) => setTimeout(f, ms), idle = _idle,
} = {}) {
  if (!pairs?.length) return () => {}
  let stopped = false
  let left = tries
  const chunks = []
  const byTf = new Map()
  for (const [sym, tf] of pairs) { if (!byTf.has(tf)) byTf.set(tf, []); byTf.get(tf).push(sym) }
  for (const [tf, syms] of byTf) for (let i = 0; i < syms.length; i += WARM_CHUNK) chunks.push([syms.slice(i, i + WARM_CHUNK), tf])
  const next = (w) => {
    if (stopped || !chunks.length) return
    idle(async () => {
      if (stopped) return
      const [syms, tf] = chunks.shift()
      try { await w.warmMemFromIDB(syms, [tf]) } catch { /* the next list warms it */ }
      next(w)
    })
  }
  const step = () => {
    if (stopped) return
    const w = g[WARMERS_GLOBAL]
    if (w && typeof w.warmMemFromIDB === 'function') { next(w); return }
    if (--left > 0) setTimer(step, every)
  }
  step()
  return () => { stopped = true }
}

/** Run `fn` when the page is idle (requestIdleCallback; a short timer where there is none). */
function _idle(fn) {
  try {
    if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => { void fn() }, { timeout: 10_000 }); return }
  } catch { /* fall through */ }
  setTimeout(() => { void fn() }, 200)
}

/** On a page load: the restore a quiet reload left, applied once and deleted. Returns what it applied (tests). */
export function restoreAfterQuietReload({
  store = _session(), now = Date.now(), loc = typeof location !== 'undefined' ? location : null,
  apply = applyScroll, warm = rewarm,
} = {}) {
  const r = _readJson(store, RESTORE_KEY)
  try { store?.removeItem(RESTORE_KEY) } catch { /* none */ }
  if (!r || !(now - r.at >= 0 && now - r.at <= RESTORE_MAX_AGE_MS)) return null
  seedRestoredViewDates(r.views)                               // each chart's committed view date (lib/restoredView.js)
  warm(r.warm)                                                 // the warm set, whatever page the reload came back on
  const here = loc ? `${loc.pathname}${loc.search}${loc.hash}` : null
  if (r.url === here) apply(r.scroll)
  return r
}

/**
 * Watch for the quiet moment to apply build `target` (confirmed at `announcedAt`). Returns { disarm, check, state }.
 * Every dependency is injectable (tests); the defaults are the page's.
 */
export function armQuietReload(target, {
  announcedAt = Date.now(),
  now = () => Date.now(),
  sessionNow = () => serverNow(),
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
  store = _session(),
  visible = isAppVisible,
  onDeskChange = onDeskHiddenChange,
  holds = () => [...reloadHolds(), ...[preferenceWritesOpen()].filter(Boolean), ...(anyWorkspaceConflict() ? ['a board change the server refused'] : [])],
  page = pageHolds,
  deferred = shouldDeferReload,
  rth = inRegularSession,
  fetchHealth = _fetchHealth,
  board = boardsAsShown,
  spread = Math.random() * SPREAD_MS,
  reload = () => reloadNow(),
  capture = () => captureScroll(win, doc),
  held = () => captureHeld(),
  views = () => captureViewDates(),
  open = () => openFor(),
  sound = () => keepsSound(),
  front = appInFront,
  known = boardInFront,
  setTimer = (fn, ms) => setInterval(fn, ms),
  clearTimer = (h) => clearInterval(h),
  presses = (cb) => onPress(cb, PRESSES),
} = {}) {
  // ⛔ What the member did BEFORE this watch began is not known here (its listeners start now), so the start counts as input.
  // From -Infinity a page in use went at the first look, CHECK_MS after the release was confirmed, when nothing was touched
  // in just those seconds (reading a chart in the evening): rule 4 asks for QUIET_IDLE_MS.
  let lastInputAt = now()
  let allowed = null
  let allowedAt = -Infinity
  let elsewhereAt = -Infinity                                // another board was found on the server then
  let busy = false
  let done = false
  let last = { go: false, why: 'not looked yet' }
  const onInput = () => { lastInputAt = now() }
  for (const ev of INPUT_EVENTS) win?.addEventListener(ev, onInput, { capture: true, passive: true })
  let offPress = null
  try { offPress = presses(onInput) } catch { /* none */ }
  const onVis = () => { if (visible()) onInput(); else void check() }
  doc?.addEventListener('visibilitychange', onVis)
  let offDesk = null
  try { offDesk = onDeskChange(onVis) } catch { /* none */ }
  const timer = setTimer(() => { void check() }, CHECK_MS)

  function looped() {
    const l = _readJson(store, LAST_KEY)
    return !!l && l.target === target && now() - l.at >= 0 && now() - l.at < LOOP_GUARD_MS
  }

  const session = (t) => rth(t) || rth(t + BEFORE_OPEN_MS) || rth(t - AFTER_CLOSE_MS - spread)

  function state() {
    return {
      target, announcedAt, now: now(), lastInputAt, hidden: !visible(), rth: session(sessionNow()),
      holds: [...holds(), ...page(doc)], popouts: deferred(), looped: looped(), openMs: open(), sound: sound(), front: front(), known: known(), allowed,
    }
  }

  async function check() {
    if (done || busy) return last
    busy = true
    try {
      let s = state()
      last = decide({ ...s, allowed: true, board: now() - elsewhereAt >= KILL_CHECK_MS })      // every rule but what the server says
      if (!last.go) return last
      if (now() - allowedAt >= KILL_CHECK_MS || allowed !== true) {
        allowed = await fetchHealth().then((b) => b?.quiet_reload === true, () => false)
        allowedAt = now()
      }
      const same = allowed === true && await Promise.resolve().then(board).then((yes) => yes === true, () => false)
      if (allowed === true && !same) elsewhereAt = now()
      s = state()                                             // the world again, after the wait
      last = decide({ ...s, board: same })
      if (!last.go || done) return last
      // ⛔ Without its note the next page would know of no reload: it would go again and again, and what went off meanwhile would count as seen
      try { store.setItem(LAST_KEY, JSON.stringify({ target, at: now() })) } catch {
        last = { go: false, why: 'the next page could not be told' }
        return last
      }
      done = true
      try {
        const here = win?.location ? `${win.location.pathname}${win.location.search}${win.location.hash}` : null
        store?.setItem(RESTORE_KEY, JSON.stringify({ at: now(), url: here, target, scroll: capture(), warm: held(), views: views() }))
      } catch { /* a reload without its restore is still a reload */ }
      disarm()
      reload()
      return last
    } finally {
      busy = false
    }
  }

  function disarm() {
    try { clearTimer(timer) } catch { /* none */ }
    for (const ev of INPUT_EVENTS) win?.removeEventListener(ev, onInput, { capture: true })
    try { offPress?.() } catch { /* none */ }
    doc?.removeEventListener('visibilitychange', onVis)
    try { offDesk?.() } catch { /* none */ }
  }

  return { disarm() { done = true; disarm() }, check, state, last: () => last }
}

async function _fetchHealth() {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 10_000)
  try {
    const r = await fetch('/api/health', { cache: 'no-store', signal: ctl.signal })
    return r.ok ? await r.json() : null
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

/** THE PAGE'S ONE quiet reload (lib/buildWatch.js): armed for the confirmed build `id`, disarmed by null (the server is
 *  back on this page's own build). Arming the same build again changes nothing. */
let _armed = null
export function armForBuild(id) {
  if (_armed && _armed.target === id) return _armed
  try { _armed?.ctl.disarm() } catch { /* none */ }
  _armed = id ? { target: id, ctl: armQuietReload(id) } : null
  return _armed
}
/** The build the page's quiet reload is armed for (null: none). */
export function armedBuild() { return _armed ? _armed.target : null }
