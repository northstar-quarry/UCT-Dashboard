// app/src/components/chart/builder/studio/ScriptExamples.jsx
//
// ─── PROGRAMS TO START FROM, UNDER THE CODE (2026-12-30) ────────────────────────────────────────────
//
// One short program for each kind of thing an indicator can be (`editor/exampleScripts.js`): a dashboard, a heatmap, a
// projection, a tested rule. Pressing one puts it in the editor as an edit not yet applied: Apply draws it, and "Discard
// my edits" brings back the program on the chart. ⛔ Work typed and not applied is never replaced without asking.
// ⛔ The programs are loaded when the list is first opened, never with the Code tab.
import { useCallback, useRef, useState } from 'react'
import styles from './IndicatorStudio.module.css'

const loadExamples = () => import('../editor/exampleScripts').then((m) => m.EXAMPLE_SCRIPTS)

export default function ScriptExamples({ edited = false, onOpen, load = loadExamples }) {
  const [list, setList] = useState(null)          // null: not read; false: could not be read
  const [asking, setAsking] = useState(null)      // the example waiting for "Replace what I typed"
  const asked = useRef(false)
  const opened = useCallback((e) => {
    if (!e.currentTarget.open || asked.current) return
    asked.current = true
    Promise.resolve().then(() => load()).then((rows) => setList(rows)).catch(() => { asked.current = false; setList(false) })
  }, [load])
  const put = (x) => { setAsking(null); onOpen(x.source, x) }
  return (
    <details className={styles.support} data-testid="create-indicator-js-examples" onToggle={opened}>
      <summary>Example programs</summary>
      <p className={styles.replyNote}>Each one runs as it is. Open it in the editor, press Apply to draw it, and change what you like.</p>
      {list === false && <p className={styles.replyNote} role="status">The examples could not be loaded. Close this list and open it again.</p>}
      <ul className={styles.refList}>
        {(list || []).map((x) => (
          <li key={x.id} className={styles.refRow}>
            <button type="button" className={styles.refName} data-testid="create-indicator-js-example" data-name={x.id}
              onClick={() => (edited ? setAsking(x.id) : put(x))}>{x.name}</button>
            <span className={styles.refNote}>{x.shows}</span>
            {asking === x.id && (
              <span className={styles.refNote} role="status" data-testid="create-indicator-js-example-ask">
                This replaces what you typed and have not applied.{' '}
                <button type="button" className={styles.linkBtn} data-testid="create-indicator-js-example-replace" onClick={() => put(x)}>Replace it</button>{' '}
                <button type="button" className={styles.linkBtn} data-testid="create-indicator-js-example-keep" onClick={() => setAsking(null)}>Keep mine</button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}
