// app/src/components/chart/builder/studio/ScriptReadNotes.jsx
//
// ⭐ (2026-12-28) On the Chat's card of the program drawn on the chart: what the chart could not hand it (a read with no
// data here, and why). ⚰️ The reason was said on the Code tab only; a member who never leaves Chat saw an empty pane
// and "It is drawn on your chart now." Nothing is drawn where there is nothing to say.
import { useScriptReadNotes } from './useScriptReadNotes'
import styles from './IndicatorStudio.module.css'

export default function ScriptReadNotes({ source, readNotes, testId = 'create-indicator-standin-read-notes' }) {
  const notes = useScriptReadNotes(readNotes, source, true)
  if (!notes.length) return null
  return (
    <ul className={styles.codeNotes} role="status" data-testid={testId} aria-label="What this chart could not give the program">
      {notes.map((n) => <li key={n}>{n}</li>)}
    </ul>
  )
}
