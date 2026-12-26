// app/src/components/chart/builder/studio/WaitLine.jsx
//
// The wait as the dock draws it (`waitWords.js` holds every word and the rules). One announced sentence, the round
// elapsed time and what is usual under it, and Stop. The clock is this component's own: it starts when the turn does.
// (2026-12-25) While a streamed turn says which stage the server is in (`turnStages.js`), that stage is the announced
// sentence; with none, the wait says what it always said. Once the program is drawn ahead of its words (`drawn`), the
// wait no longer says that nothing on the chart changes.
import { useEffect, useState } from 'react'
import { waitWords, WAIT_LONG, WAIT_LONG_NOTE } from './waitWords'
import { stageWords, DRAWN_EARLY_NOTE } from './turnStages'
import styles from './IndicatorStudio.module.css'

/** How often the elapsed time is looked at. The words change every ten seconds at most. */
const WAIT_TICK_MS = 1000

export default function WaitLine({ onStop, typical = null, kind = 'words', stage = 'followup', serverStage = null, drawn = false, now = Date.now }) {
  const [startedAt] = useState(() => now())
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setElapsed(now() - startedAt), WAIT_TICK_MS)
    return () => clearInterval(id)
  }, [now, startedAt])
  const w = waitWords(elapsed, { typical, kind, stage })
  const said = stageWords(serverStage)
  const lines = [...(said && w.long ? [WAIT_LONG] : []), ...w.lines.filter((l) => !(drawn && l === WAIT_LONG_NOTE)),
    ...(drawn ? [DRAWN_EARLY_NOTE] : [])]
  return (
    <div className={styles.thinking} data-testid="create-indicator-working" data-long={w.long ? 'true' : 'false'} data-server-stage={said ? serverStage : ''} data-drawn={drawn ? 'true' : 'false'}>
      <div className={styles.steps}>
        <span className={`${styles.stepNow} ${styles.waitStage}`} role="status" aria-live="polite" data-testid="create-indicator-wait-stage">
          <span className={styles.stepDot} aria-hidden="true" />{said || w.stage}
        </span>
        {lines.map((l) => <span key={l} className={styles.replyNote} data-testid="create-indicator-wait-line">{l}</span>)}
      </div>
      <button type="button" className={styles.linkBtn} data-testid="create-indicator-stop" onClick={() => onStop && onStop()}>Stop</button>
    </div>
  )
}
