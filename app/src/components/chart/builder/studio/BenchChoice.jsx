// app/src/components/chart/builder/studio/BenchChoice.jsx
//
// The question about the draft on the bench, drawn in the dock (`benchWords.js` holds the rules and the words). A
// notice with its answers as buttons, never a browser dialog. The answer that changes nothing is first and takes focus.
import { useEffect, useRef } from 'react'
import { benchChoice } from './benchWords'
import styles from './IndicatorStudio.module.css'

export default function BenchChoice({ ask, bench, busy = false, onAnswer }) {
  const first = useRef(null)
  useEffect(() => { first.current?.focus({ preventScroll: true }) }, [ask])
  if (!ask) return null
  const c = benchChoice(ask, bench)
  return (
    <div className={styles.notice} role="alertdialog" aria-label="Your draft" data-testid="create-indicator-bench-choice" data-ask={ask}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onAnswer('keep') } }}>
      <span data-testid="create-indicator-bench-question">{c.question}</span>
      {c.note && <span data-testid="create-indicator-bench-note">{c.note}</span>}
      <div className={styles.cardActions}>
        {c.options.map((o, i) => (
          <button key={o.id} ref={i === 0 ? first : undefined} type="button" className={styles.ghost} disabled={busy && o.id !== 'keep'}
            data-testid="create-indicator-bench-answer" data-answer={o.id} onClick={() => onAnswer(o.id)}>{o.label}</button>
        ))}
      </div>
    </div>
  )
}
