// Records this tab for a report (2026-12-26): up to 30 seconds, no sound. A chunk of its own, fetched on the member's
// own move to the button (RecordingRow.jsx); nothing here runs before they press Start.
//
// ⛔ TWO YESES BEFORE ANYTHING IS SHARED: the member's press on Start, and their answer to the browser's own question
//    (getDisplayMedia). The browser shows that the tab is shared for as long as it is, with its own Stop.
// ⛔ THIS TAB AND NOTHING ELSE. The browser is asked for this tab; what comes back is checked (a tab, and where the
//    browser can say which, this one). A window, a screen or another tab is let go of at once and nothing is recorded.
// ⛔ NOTHING IS RECORDED DURING THE COUNTDOWN. The tab is shared from the member's yes so the page can hide what it
//    must first (recordMask.js); the recorder starts one beat after the countdown ends (LEAD_MS), when the bar on
//    the page already says "Recording".
// ⛔ NO SOUND, EVER: no audio is asked for.
// ⛔ IN MEMORY ONLY. What was recorded is handed to the panel's keeper (recordingKeeper.js) and goes nowhere else
//    until the member presses Send. A change of member drops it: the keeper's session is what every wait here reads
//    back before it goes on.
import {
  RECORD_DECLINED, RECORD_FAILED, RECORD_TAB_ONLY, RECORD_TOO_BIG, RECORD_TOO_SHORT, RECORD_UNAVAILABLE,
} from '../reportCopy'
import { lengthOf } from './clipPlayback'
import { startMask } from './recordMask'
import { COUNTDOWN_SECONDS, MAX_SECONDS, makeClip } from './recordingKeeper'

/** A recording shorter than this is a slip of the finger, not a recording. */
export const MIN_MS = 1000
/** Under the server's own limit (15 MB): a recording over this is not kept. At the rate below 30 seconds is about 6 MB. */
export const MAX_BYTES = 14 * 1024 * 1024
/** The picture's rate. A tab of text and charts reads well at this, and 30 seconds stays a small file. */
export const VIDEO_BITS = 1500000
/** What the recorder may write, the first this browser knows wins. */
export const TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
const TICK_MS = 200
/** Between the bar saying "Recording" and the recorder's first picture: one beat, so that picture is of the page as
 *  it records and never of the countdown. */
export const LEAD_MS = TICK_MS

const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())

/** The first of TYPES this browser's recorder can write, or '' when it knows none. */
export function pickType(Recorder = globalThis.MediaRecorder) {
  try {
    for (const type of TYPES) { if (Recorder.isTypeSupported(type)) return type }
  } catch { /* no recorder here */ }
  return ''
}

// This tab's own name, given to the browser once, so a shared tab can be told apart from this one. Readable only
// by this site's own pages.
let tabName = ''
function nameThisTab() {
  if (tabName) return
  try {
    const media = navigator.mediaDevices
    if (typeof media.setCaptureHandleConfig !== 'function') return
    const name = `uct-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
    media.setCaptureHandleConfig({ handle: name, exposeOrigin: false, permittedOrigins: [window.location.origin] })
    tabName = name
  } catch { tabName = '' }
}

/** Is what the member shared this tab? A tab at all; and, where the browser can say which tab, this one. */
export function isThisTab(track, name = tabName) {
  let surface = ''
  try { surface = track.getSettings?.().displaySurface || '' } catch { surface = '' }
  if (surface !== 'browser') return false
  if (!name || typeof track.getCaptureHandle !== 'function') return true
  let got = null
  try { got = track.getCaptureHandle() } catch { got = null }
  return !!got && got.handle === name
}

/** What the browser is asked for: this tab, as a picture of at most 1920 by 1200 at 15 frames a second, no sound. */
export const SHARE_ASK = Object.freeze({
  video: { displaySurface: 'browser', frameRate: { ideal: 15, max: 20 }, width: { max: 1920 }, height: { max: 1200 } },
  audio: false,
  preferCurrentTab: true,
  selfBrowserSurface: 'include',
  surfaceSwitching: 'exclude',
  monitorTypeSurfaces: 'exclude',
})

/**
 * Start was pressed (call it from that press: the browser asks only on a press). Everything it does is told
 * through `keeper`: 'starting' while the browser asks, 'countdown', 'recording', 'saving', and back to 'idle' with
 * the recording as `clip`, or with one line saying why there is none. Never throws.
 */
export async function startRecording(keeper) {
  if (keeper.session) return
  const hide = keeper.get().hide !== false
  const session = { stop() {}, cancel() {} }
  keeper.session = session
  const mine = () => keeper.session === session
  keeper.set({ phase: 'starting', line: '', left: 0, seconds: 0 })
  nameThisTab()

  let stream = null
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(SHARE_ASK)
  } catch (e) {
    if (!mine()) return
    keeper.session = null
    // the member said no, or closed the browser's question: that is an answer, not a fault
    const declined = e?.name === 'NotAllowedError' || e?.name === 'AbortError'
    keeper.set(declined ? { phase: 'ask', line: RECORD_DECLINED } : { phase: 'idle', off: true, line: RECORD_UNAVAILABLE })
    return
  }
  const letGo = () => { for (const t of stream.getTracks()) { try { t.stop() } catch { /* already stopped */ } } }
  if (!mine()) { letGo(); return }
  const track = stream.getVideoTracks()[0]
  const type = pickType()
  if (!track || !isThisTab(track)) {
    letGo()
    keeper.session = null
    keeper.set({ phase: 'ask', line: RECORD_TAB_ONLY })
    return
  }
  if (!type) {
    letGo()
    keeper.session = null
    keeper.set({ phase: 'idle', off: true, line: RECORD_UNAVAILABLE })
    return
  }

  // From here the tab is shared. The page hides what it must before anything is recorded.
  const unmask = startMask({ hide })
  let recorder = null
  let chunks = []
  let timer = 0
  let startedAt = 0
  let stoppedAt = 0
  let lead = false          // the countdown is over and the bar says "Recording": the recorder starts on the next beat
  let over = false
  const countFrom = now()

  const close = () => {
    clearInterval(timer)
    track.removeEventListener('ended', onEnded)
    letGo()
    unmask()
  }
  /** It ends with nothing kept. `patch`: what the row says about it. */
  const cancel = (patch = {}) => {
    if (over) return
    over = true
    try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch { /* already stopped */ }
    chunks = []
    close()
    if (!mine()) return
    keeper.session = null
    keeper.set({ phase: patch.phase || 'idle', left: 0, seconds: 0, ...patch })
  }
  /** "Stop": during the countdown nothing was recorded; after it, what was recorded is put together and kept. */
  const stop = () => {
    if (over) return
    // (in the beat before the recorder starts there is nothing either: that is a recording too short to keep)
    if (!recorder) { cancel({ phase: 'ask', line: lead ? RECORD_TOO_SHORT : '' }); return }
    if (recorder.state === 'inactive') return
    stoppedAt = now()
    keeper.set({ phase: 'saving' })
    try { recorder.stop() } catch { cancel({ line: RECORD_FAILED }) }
  }
  // the browser's own "Stop sharing"
  function onEnded() { stop() }
  track.addEventListener('ended', onEnded)
  session.stop = stop
  session.cancel = () => cancel({})

  const begin = () => {
    try {
      recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: VIDEO_BITS })
    } catch { cancel({ line: RECORD_FAILED }); return }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data) }
    recorder.onerror = () => cancel({ line: RECORD_FAILED })
    recorder.onstop = () => {
      if (over) return
      over = true
      const ms = (stoppedAt || now()) - startedAt
      close()
      if (!mine()) { chunks = []; return }
      const blob = new Blob(chunks, { type: type.split(';')[0] })
      chunks = []
      const refuse = (line) => {
        keeper.session = null
        keeper.set({ phase: 'ask', left: 0, seconds: 0, line })
      }
      if (ms < MIN_MS || !blob.size) { refuse(RECORD_TOO_SHORT); return }
      if (blob.size > MAX_BYTES) { refuse(RECORD_TOO_BIG); return }
      /** `real`: how long the browser says the file plays (0: it did not say, and the clock is what there is). */
      const keep = (real) => {
        // the panel closed, or another member took the page, while the length was read
        if (!mine()) return
        keeper.session = null
        const length = real > 0 ? Math.floor(real) : Math.round(ms / 1000)
        const seconds = Math.max(1, Math.min(MAX_SECONDS, length))
        keeper.set({ phase: 'idle', left: 0, seconds: 0, line: '', clip: makeClip(blob, seconds, hide) })
      }
      const reading = lengthOf(blob)
      if (!reading) { keep(0); return }
      keeper.set({ phase: 'saving' })
      reading.then(keep, () => keep(0))
    }
    try {
      recorder.start(1000)
    } catch { cancel({ line: RECORD_FAILED }); return }
    startedAt = now()
  }

  keeper.set({ phase: 'countdown', left: COUNTDOWN_SECONDS, seconds: 0 })
  timer = setInterval(() => {
    if (over) return
    if (!recorder) {
      if (lead) { begin(); return }
      const left = COUNTDOWN_SECONDS - Math.floor((now() - countFrom) / 1000)
      if (left > 0) { keeper.set({ left }); return }
      lead = true
      keeper.set({ phase: 'recording', left: 0, seconds: 0 })
      return
    }
    const ms = now() - startedAt
    if (recorder.state === 'recording') keeper.set({ seconds: Math.min(MAX_SECONDS, Math.floor(ms / 1000)) })
    if (ms >= MAX_SECONDS * 1000) stop()
  }, TICK_MS)
}
