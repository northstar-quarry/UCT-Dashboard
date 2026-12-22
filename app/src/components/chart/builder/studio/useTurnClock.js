// app/src/components/chart/builder/studio/useTurnClock.js
//
// The turn in flight, timed (`waitWords.js` holds the rules; `WaitLine.jsx` draws the wait).
import { useEffect, useMemo, useRef } from 'react'
import { recordTurnTime, turnKindOf, typicalMs, wasAnswered } from './waitWords'

/**
 * The turn in flight, for the wait line: its kind and what is usual for it here. When the turn ends with an answer of
 * the door's, its time is kept for the next wait (a stopped wait, a lost connection and a refusal are not).
 */
export function useTurnClock(busy, transcript, { now = Date.now, storage = null } = {}) {
  const running = useRef(null)
  const kind = busy ? turnKindOf(transcript) : null
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per turn, when it starts
  const typical = useMemo(() => (busy ? typicalMs(kind, storage) : null), [busy])
  useEffect(() => {
    if (busy) { running.current = { at: now(), kind: turnKindOf(transcript) }; return }
    const was = running.current
    running.current = null
    if (was && wasAnswered(transcript)) recordTurnTime(was.kind, now() - was.at, storage)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the turn's own edges only
  }, [busy])
  return { kind, typical }
}
