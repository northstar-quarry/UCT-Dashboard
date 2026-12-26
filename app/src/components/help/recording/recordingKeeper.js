// The short screen recording a report panel holds (2026-12-26). In the panel's chunk. The code that records is a
// chunk of its own (recording/screenRecorder.js), fetched on the member's own move to the button.
//
// One keeper per open panel, made by the panel's shell (ReportPanel.jsx): the recording outlives a change of kind,
// and the panel stepping out of the way while the tab records (ReportFrame.jsx `away`).
// ⛔ IN MEMORY ONLY, like the draft and the picture: nothing here is written to storage, and it is dropped when the
//    panel closes.
// ⛔ ONE MEMBER'S. Another member on the page, or a sign-out, stops whatever is recording and drops what was recorded
//    (dropRecordings, called by reportDraft.js resetDrafts).
import { isDesktopApp } from '../../../lib/desktopBridge'
import { isChromium } from '../shot/shotPolicy'

/** The longest a recording runs: it stops by itself here. The server keeps a little room over it. */
export const MAX_SECONDS = 30
/** "3, 2, 1" before anything is recorded: the panel gets out of the way and the member gets ready. */
export const COUNTDOWN_SECONDS = 3

const open = new Set()

const START = Object.freeze({
  // 'idle'      nothing on its way: the button, or the recording when there is one
  // 'ask'       the member pressed the button: what will be recorded, "Hide my amounts", Start and Cancel
  // 'starting'  Start was pressed: the browser is asking its own question
  // 'countdown' the tab is shared and nothing is recorded yet
  // 'recording'
  // 'saving'    stopped: the file is being put together (a moment)
  phase: 'idle',
  hide: true,         // "Hide my amounts" for the next recording: on every time a panel opens, never remembered
  left: 0,            // seconds left in the countdown
  seconds: 0,         // how long it has recorded
  clip: null,         // the recording (makeClip, below): { blob, seconds, hidden, mime, url, waited }
  line: '',           // the quiet line under the row
  off: false,         // this browser would not record the tab: the button is not offered again by this panel
  drops: 0,           // goes up each time another member takes the page
})

/**
 * A recording as the keeper holds it. `url` is the address the row plays it from, made here once and taken back by
 * the keeper when the recording goes (so it never outlives it). `waited`: it came back from the offline queue with
 * its report, it was not made just now.
 */
export function makeClip(blob, seconds, hidden, { waited = false } = {}) {
  let url = ''
  try { url = URL.createObjectURL(blob) || '' } catch { url = '' }
  return Object.freeze({ blob, seconds, hidden: hidden !== false, mime: blob?.type || '', url, waited })
}
const letGoOf = (clip) => {
  if (!clip?.url) return
  try { URL.revokeObjectURL(clip.url) } catch { /* already gone */ }
}

/** The tab is being shared, or what it recorded is being put together (a moment): the panel is out of the way
 *  meanwhile, and the bar is on screen in its place. */
export const isLive = (phase) => phase === 'countdown' || phase === 'recording' || phase === 'saving'

/**
 * Can this browser record ONE TAB? The report records this tab and nothing else, and only a Chromium engine offers
 * that (every other engine shares a whole window or the whole screen, which is more than a report should ever hold).
 * So: the two browser features the recording is made with, in a Chromium engine (shot/shotPolicy.js isChromium:
 * the engine alone, never the name of a device). A phone's browser has no screen sharing, so it answers no here by
 * itself.
 * ⛔ Not in the desktop app. It is the same engine in its own shell, and whether that shell lets a page share one tab
 * (and only one tab) has not been tried: a button that might share a whole window, or never work, is not offered.
 */
export function canRecordTab(win = typeof window !== 'undefined' ? window : null) {
  try {
    const nav = win?.navigator
    if (!nav || typeof nav.mediaDevices?.getDisplayMedia !== 'function') return false
    const Recorder = win.MediaRecorder
    if (typeof Recorder !== 'function' || typeof Recorder.isTypeSupported !== 'function') return false
    // parity:exempt recording one tab is offered only where it has been tried: the desktop shell has not been (it may
    // hand the page a whole window, not one tab), and a phone's browser cannot share a tab at all
    if (isDesktopApp()) return false
    return isChromium(nav)
  } catch { return false }
}

/**
 * One per open panel.
 *   get()         a frozen snapshot of what the row and the bar show (the same object until something changes)
 *   subscribe(fn) for useSyncExternalStore
 *   set(patch)    change what is shown
 *   session       the recording on its way, { stop(), cancel() } (screenRecorder.js), or null
 *   stop()        "Stop": what was recorded so far is kept. During the countdown nothing was, so it only ends.
 */
export function createRecordingKeeper() {
  let snap = START
  const listeners = new Set()
  const end = (patch) => {
    const session = keeper.session
    keeper.session = null
    try { session?.cancel?.() } catch { /* already over */ }
    keeper.set({ phase: 'idle', left: 0, seconds: 0, clip: null, line: '', ...patch })
  }
  const keeper = {
    session: null,
    get: () => snap,
    subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    set(patch) {
      let same = true
      for (const key of Object.keys(patch)) { if (!Object.is(patch[key], snap[key])) { same = false; break } }
      if (same) return
      // a recording that is replaced or removed takes its address with it
      if ('clip' in patch && patch.clip !== snap.clip) letGoOf(snap.clip)
      snap = Object.freeze({ ...snap, ...patch })
      for (const fn of [...listeners]) { try { fn() } catch { /* a listener's own trouble */ } }
    },
    stop() {
      try { keeper.session?.stop?.() } catch { /* already over */ }
    },
    /** The panel is on the page: a change of member reaches it. */
    attach() { open.add(keeper) },
    /** The panel has closed: whatever records is stopped and nothing of it is kept. */
    release() {
      open.delete(keeper)
      end({})
    },
    /** Another member has taken the page: the same, and the row starts again for whoever is here now. */
    drop() { end({ off: false, hide: true, drops: snap.drops + 1 }) },
  }
  return keeper
}

/** Another member is on the page, or nobody is: every open panel's recording is stopped and dropped. */
export function dropRecordings() {
  for (const keeper of [...open]) keeper.drop()
}

/** A tab is being recorded for an open panel: it is stopped (what it has is kept, and the panel comes back with it).
 *  True when there was one. */
export function stopLiveRecording() {
  let any = false
  for (const keeper of [...open]) {
    if (!isLive(keeper.get().phase)) continue
    keeper.stop()
    any = true
  }
  return any
}

let recorderCode = null
/** The recorder's chunk (screenRecorder.js): fetched on the first need and kept. A failed fetch is tried again. */
export function loadRecorder() {
  if (!recorderCode) {
    recorderCode = import('./screenRecorder')
    recorderCode.catch(() => { recorderCode = null })
  }
  return recorderCode
}

/** Tests only: how many panels hold a keeper right now. */
export const openRecorders = () => open.size
