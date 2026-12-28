/**
 * The voice call with Compass, started from a menu: `ref` is `{ start(about), end() }`, and it draws nothing. It needs the
 * app's voice provider, so what uses it mounts it only where there is one (`useInCall` says whether, and whether a call is on).
 */
import { useEffect, useImperativeHandle, useRef } from 'react'
import useRealtimeSession from '../../../../hooks/useRealtimeSession'
import { setVoicePageHint } from '../../../../context/VoiceContext'

export default function CoachCall({ ref }) {
  const { connect, disconnect } = useRealtimeSession()
  // These two are new at every render; what the menu holds stays the same one.
  const now = useRef(null)
  useEffect(() => { now.current = { connect, disconnect } })
  useImperativeHandle(ref, () => ({
    // `about`: what the member was reading, so that Compass starts there.
    start: (about = null) => { if (about) setVoicePageHint(about); now.current.connect('compass') },
    end: () => now.current.disconnect(),
  }), [])
  return null
}
