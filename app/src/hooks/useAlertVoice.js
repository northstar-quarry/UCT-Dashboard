// app/src/hooks/useAlertVoice.js
//
// Which of the desktop app's tabs keeps reading the alert bell while the desk is hidden (closed to the tray or
// minimized). Exactly one: every tab of the app shares one storage partition, so a Web Lock held for the life of the
// page elects one "voice" and hands over to another tab the moment it closes. The others stop polling while hidden,
// as every SWR poll does (lib/deskVisibility.js), so a desk left in the tray overnight costs one small read a minute,
// not one per tab.
//
// Off (always false) unless `enabled`: AlertBell enables it only inside a desktop shell that shows alert notifications
// itself (capability `alert-notify`). Without Web Locks nothing is elected and the app behaves as before (no reads
// while hidden). Never throws.
import { useEffect, useState } from 'react'

export const ALERT_VOICE_LOCK = 'uct-alert-voice'

/** The bell's `refreshWhenHidden` (components/AlertBell.jsx): true only in the desktop app's voice tab. */
export function pollWhileHidden(shellNotifies, voice) {
  return !!(shellNotifies && voice)
}

export default function useAlertVoice(enabled) {
  const [voice, setVoice] = useState(false)
  useEffect(() => {
    if (!enabled) return undefined
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null
    if (!locks || typeof locks.request !== 'function' || typeof AbortController === 'undefined') return undefined
    const abort = new AbortController()
    let release = null
    let live = true
    try {
      locks.request(ALERT_VOICE_LOCK, { signal: abort.signal }, () => {
        if (!live) return undefined
        setVoice(true)
        // held until this hook unmounts (sign-out, page closed): then the next tab in the queue is elected
        return new Promise((resolve) => { release = resolve })
      }).catch(() => { /* aborted while queued, or no lock manager */ })
    } catch { return undefined }
    return () => {
      live = false
      abort.abort()
      if (release) release()
      setVoice(false)
    }
  }, [enabled])
  return voice
}
