// Is the member looking at the app at all? The answer SWR uses to decide whether to poll.
//
// In a browser this is just the page's own visibility. In the desktop app the page cannot know:
// the shell turns off background throttling, so a minimized window still reports
// `document.visibilityState === 'visible'` and every SWR poll kept running at full rate (measured,
// desktop Task 12 P4). The shell reports the WHOLE desk instead (`desk-visibility`: hidden only when
// every app window is hidden or minimized), and this module folds that in.
//
// What stops while hidden: SWR's interval polling (its `isVisible` config reads `isAppVisible`).
// What does NOT stop: the live price and bar streams and alert delivery, which are not SWR polls.
// When the desk comes back, each poll resumes on its next interval.
//
// ⭐ (2027-01-01) A PAGE THAT RELOADED ITSELF IN THE TRAY IS STILL THERE (lib/quietReload.js). The shell tells a new page once, after its
// load, and the listener (components/DesktopBridgeSync.jsx, a chunk of its own) may come later than that. Until it knew, or for good, such a
// page took itself for visible: an alert's card was shown to nobody, and every poll ran (review of #7040). The page before it knew, and what
// it noted stands until the shell, or the member, says otherwise: a window that is shown gets the focus, or the pointer moves over it.
import { ownReload } from './ownReload'

let deskHidden = false
const listeners = new Set()

function begin() {
  deskHidden = !!ownReload()?.desk && !document.hasFocus()
  if (!deskHidden) return
  const seen = () => setDeskHidden(false)
  window.addEventListener('focus', seen, { once: true })          // (the window's own: an element's does not bubble)
  for (const ev of ['pointermove', 'pointerdown']) window.addEventListener(ev, seen, { once: true, capture: true })
}

export function setDeskHidden(hidden) {
  const next = !!hidden
  if (next === deskHidden) return
  deskHidden = next
  for (const l of [...listeners]) { try { l(deskHidden) } catch { /* one bad listener never breaks the rest */ } }
}

export function isDeskHidden() { return deskHidden }

/** SWR's `isVisible`: false while the desktop desk is hidden, or while a browser tab is hidden. */
export function isAppVisible() {
  if (deskHidden) return false
  try {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  } catch {
    return true
  }
}

export function onDeskHiddenChange(cb) {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Test seam: as on a page that begins now. */
export function __resetDeskVisibility() { listeners.clear(); begin() }

begin()
