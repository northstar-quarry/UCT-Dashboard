// Read something again every minute while the page is being looked at, and at once when it is looked at again
// (2026-12-26). The Support inbox reads its list this way, and the Admin page its count of who is waiting: both
// were read once, when the page opened, and then sat still until a reload.
//
// Nothing is read while the tab is hidden or, in the desktop app, while every window is hidden or minimized
// (lib/deskVisibility.js). Coming back reads at once, unless it was read a moment ago.
import { useEffect, useRef } from 'react'
import { isAppVisible, onDeskHiddenChange } from '../../lib/deskVisibility'

export const REFRESH_EVERY_MS = 60 * 1000
/** A tab flicked away and straight back does not read twice. */
export const REFRESH_MIN_GAP_MS = 5 * 1000

/** Calls `run` every `everyMs` while the app is visible, and when it becomes visible again. `enabled: false` stops it. */
export default function useVisibleRefresh(run, { everyMs = REFRESH_EVERY_MS, enabled = true } = {}) {
  const runRef = useRef(run)
  useEffect(() => { runRef.current = run }, [run])
  useEffect(() => {
    if (!enabled) return undefined
    let last = Date.now()
    const go = () => { last = Date.now(); runRef.current?.() }
    const timer = setInterval(() => { if (isAppVisible()) go() }, everyMs)
    const shown = () => { if (isAppVisible() && Date.now() - last >= REFRESH_MIN_GAP_MS) go() }
    document.addEventListener('visibilitychange', shown)
    const offDesk = onDeskHiddenChange(shown)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
      offDesk()
    }
  }, [everyMs, enabled])
}
