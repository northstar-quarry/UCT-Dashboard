// The Help door (Release 2, 2026-12-23): how any surface asks for the Help menu or the report panel without importing
// either. Both live in lazy chunks behind components/help/HelpHost.jsx, the one host Layout mounts on every page.
//   openFeedback('menu', opener, { toggle })   the Help menu (the rail's Help row, a page's own "?", the phone More sheet)
//   openReport({ kind, prefill, context, returnTo })   the report panel, over the page it is asked from
//   provideReportContext(getter)   a page says what it shows that its URL does not (the chart's board and indicators)
// This module is in the entry chunk: it holds no words, no markup and no imports.
export const OPEN_FEEDBACK_EVENT = 'uct:open-feedback'

// `returnTo` is the control that opened it: Escape and Close hand focus back THERE. Both doors open on the NEXT frame,
// after the opener's own sheet has restored its focus, so what opens keeps the focus it takes.
// Whether a host is mounted to answer the door (HelpHost, on every Layout page). A page outside Layout asks here
// first and falls back to the Support page.
let menusMounted = 0
export function markFeedbackMenuMounted() {
  menusMounted += 1
  return () => { menusMounted -= 1 }
}
export const feedbackMenuMounted = () => menusMounted > 0

function nextFrame(fire) {
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(fire)
  else fire()
}

/** 'menu' opens the Help menu. 'feedback' (the old stars popup's door) now opens the report panel as an idea: the
 *  host reads the mode, so the event a caller fires is the one it always fired. */
export function openFeedback(mode = 'menu', returnTo = null, { toggle = false } = {}) {
  if (typeof window === 'undefined') return
  nextFrame(() => window.dispatchEvent(new CustomEvent(OPEN_FEEDBACK_EVENT, { detail: { mode, returnTo, toggle } })))
}

// ── The report panel ("Report a problem", "Share an idea", "Ask a question") ─────────────────────────────────────
export const OPEN_REPORT_EVENT = 'uct:open-report'
/** The command bar's doors (pages/journal-2-0/lib/notebookDoors.js): one per kind. */
export const HELP_DOORS = Object.freeze({ problem: 'help:problem', idea: 'help:idea', question: 'help:question' })

/** Opens the report panel over the current page. `prefill` is used only when that kind has no draft; `context` is
 *  laid over what the panel collects itself ({ crash: true } from the error screen); `returnTo` takes focus back.
 *  `view: 'reports'` opens it on the member's own conversations instead of the form. */
export function openReport({ kind = 'problem', prefill = '', context = null, returnTo = null, view = '' } = {}) {
  if (typeof window === 'undefined') return
  nextFrame(() => window.dispatchEvent(new CustomEvent(OPEN_REPORT_EVENT, { detail: { kind, prefill, context, returnTo, view } })))
}

// What a page shows that its URL does not. A getter, read ONCE when the panel opens: nothing is copied or kept here.
const contextGetters = new Set()

/** `getter()` returns { symbol?, timeframe?, indicators?: string[], board? } for the page on screen. Returns the release. */
export function provideReportContext(getter) {
  if (typeof getter !== 'function') return () => {}
  contextGetters.add(getter)
  return () => { contextGetters.delete(getter) }
}

/** Every live getter merged, the last registered winning. A getter that throws is skipped. */
export function readProvidedContext() {
  const out = {}
  for (const getter of Array.from(contextGetters)) {
    try {
      const part = getter()
      if (part && typeof part === 'object') Object.assign(out, part)
    } catch { /* a page's own fault: the report still goes, without its part */ }
  }
  return out
}

// ONE Help menu (components/help/HelpMenu.jsx). A page that has a keyboard-shortcut sheet registers as the SHORTCUTS
// HOST (the menu's "Keyboard shortcuts" row opens it; with no host, the row is not offered). registerHelpHost is kept
// for the pages that call it (the Journal and Settings headers): the corner "?" it used to move aside is gone, so it
// only counts. Module state, read with useSyncExternalStore.
let helpHosts = 0
let shortcutsHost = null
const hostListeners = new Set()
const emitHosts = () => { for (const fn of Array.from(hostListeners)) fn() }

export function subscribeHelpHosts(fn) {
  hostListeners.add(fn)
  return () => hostListeners.delete(fn)
}

/** A page's own Help button is on screen: returns the release. */
export function registerHelpHost() {
  helpHosts += 1
  emitHosts()
  let released = false
  return () => {
    if (released) return
    released = true
    helpHosts -= 1
    emitHosts()
  }
}
export const helpHostMounted = () => helpHosts > 0

/** `open()` shows the page's keyboard-shortcut sheet, `open('chart')` with the keys of the page's chart in front (the Journal's has
 *  both): returns the release. */
export function registerShortcutsHost(open) {
  shortcutsHost = open
  emitHosts()
  return () => {
    if (shortcutsHost === open) shortcutsHost = null
    emitHosts()
  }
}
export const shortcutsHostOpen = () => shortcutsHost
