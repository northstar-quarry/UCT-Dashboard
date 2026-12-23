// app/src/components/chart/ScrubAnnouncer.jsx
//
// The hold-to-scrub readout, spoken (top-tier audit round 2 §3, Lane A). The symbol strip shows the bar under the
// finger with `aria-live="off"` on purpose: a sweep crosses a bar every few milliseconds and a live readout would
// chatter. This says it at a THROTTLED rate instead: the first bar at once, then at most one bar per THROTTLE_MS, and
// the bar the finger stops on always gets said (a trailing call), so a VoiceOver / TalkBack member hears where they
// are, not every bar they passed.
//
// Assertive on purpose: each bar supersedes the one before, so a queued older price would be wrong by the time it is
// spoken. The throttle is what keeps it from chattering. It reads the strip's own scrub store (scrubReadout.js) and
// speaks the same numbers the strip prints (chartSummary.scrubSpoken: the quote formatter).

import { useEffect, useRef, useState } from 'react'
import { scrubQuote } from '../../pages/charts/mobile/scrubReadout'
import { scrubSpoken } from './chartSummary'

export const THROTTLE_MS = 1200

export default function ScrubAnnouncer({ store }) {
  const [said, setSaid] = useState('')
  const lastAtRef = useRef(-Infinity)
  const timerRef = useRef(null)
  const barRef = useRef(null)   // the newest bar under the finger: a trailing call after the lift still has it

  useEffect(() => {
    if (!store?.subscribe) return undefined
    const speak = () => {
      timerRef.current = null
      lastAtRef.current = Date.now()
      const text = scrubSpoken(scrubQuote(barRef.current))
      if (text) setSaid(text)
    }
    const off = store.subscribe(() => {
      const bar = store.get()
      // The finger lifted: a pending trailing call still says the bar it stopped on; nothing new to say.
      if (!bar) return
      barRef.current = bar
      const wait = THROTTLE_MS - (Date.now() - lastAtRef.current)
      if (wait <= 0) { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null } speak(); return }
      if (!timerRef.current) timerRef.current = setTimeout(speak, wait)
    })
    return () => {
      off?.()
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [store])

  return <p className="sr-only" role="status" aria-live="assertive" aria-atomic="true" data-testid="scrub-announce">{said}</p>
}
