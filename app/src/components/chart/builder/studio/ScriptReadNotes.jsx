// app/src/components/chart/builder/studio/ScriptReadNotes.jsx
//
// ⭐ (2026-12-28) On the Chat's card of the program drawn on the chart: what the chart could not hand it (a read with no
// data here, and why). ⚰️ The reason was said on the Code tab only; a member who never leaves Chat saw an empty pane
// and "It is drawn on your chart now." Nothing is drawn where there is nothing to say.
// ⭐ (2026-12-29) `line`: the card's own "It is drawn on your chart now. ..." is said HERE when given, because whether it
// is true is this asker's answer: where the chart ran the program and drew nothing (`isNotDrawnNote`), the line says
// that instead (`cardLineNotDrawn`) and the reason is the note under it. ⚰️ The card said "drawn" over an empty pane.
import { useScriptReadNotes } from './useScriptReadNotes'
import { isNotDrawnNote, cardLineNotDrawn } from './scriptCodeWords'
import styles from './IndicatorStudio.module.css'

export default function ScriptReadNotes({ source, readNotes, line = null, testId = 'create-indicator-standin-read-notes' }) {
  const notes = useScriptReadNotes(readNotes, source, true)
  const notDrawn = notes.some(isNotDrawnNote)
  return (
    <>
      {line && <p className={styles.replyNote} data-testid="create-indicator-standin-drawn" data-drawn={notDrawn ? 'false' : 'true'}>{notDrawn ? cardLineNotDrawn(line) : line}</p>}
      {notes.length > 0 && (
        <ul className={styles.codeNotes} role="status" data-testid={testId} aria-label="What this chart could not give the program">
          {notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
    </>
  )
}
