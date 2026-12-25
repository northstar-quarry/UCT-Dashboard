// app/src/components/chart/builder/studio/WaitLine.jsx
//
// The wait as the dock draws it (`waitWords.js` holds every word and the rules). One announced sentence, the round
// elapsed time and what is usual under it, and Stop. The clock is this component's own: it starts when the turn does.
import { useEffect, useState } from 'react'
import { waitWords } from './waitWords'
import styles from './IndicatorStudio.module.css'

/** How often the elapsed time is looked at. The words change every ten seconds at most. */
const WAIT_TICK_MS = 1000

export default function WaitLine({ onStop, typical = null, kind = 'words', stage = 'followup', now = Date.now }) {
  const [startedAt] = useState(() => now())
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setElapsed(now() - startedAt), WAIT_TICK_MS)
    return () => clearInterval(id)
  }, [now, startedAt])
  const w = waitWords(elapsed, { typical, kind, stage })
  return (
    <div className={styles.thinking} data-testid="create-indicator-working" data-long={w.long ? 'true' : 'false'}>
      <div className={styles.steps}>
        <span className={`${styles.stepNow} ${styles.waitStage}`} role="status" aria-live="polite" data-testid="create-indicator-wait-stage">
          <span className={styles.stepDot} aria-hidden="true" />{w.stage}
        </span>
        {w.lines.map((l) => <span key={l} className={styles.replyNote} data-testid="create-indicator-wait-line">{l}</span>)}
      </div>
      <button type="button" className={styles.linkBtn} data-testid="create-indicator-stop" onClick={() => onStop && onStop()}>Stop</button>
    </div>
  )
}
