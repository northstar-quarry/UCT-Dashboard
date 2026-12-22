// app/src/components/chart/builder/studio/StartRange.jsx
//
// The start screen's range row (`rangeExamples.js`): one example of each kind of thing Create Indicator makes, each
// one tap from started. A row with words sends them; the script row puts the cursor in the box; the picture row
// opens the picker.
import { RANGE_EXAMPLES, RANGE_LABEL } from './rangeExamples'
import styles from './StartRange.module.css'

export default function StartRange({ disabled = false, onAsk, onPaste, onPicture }) {
  const press = (ex) => {
    if (ex.action === 'paste') onPaste && onPaste()
    else if (ex.action === 'picture') onPicture && onPicture()
    else onAsk && onAsk(ex.ask)
  }
  const rows = RANGE_EXAMPLES.filter((ex) => (ex.action === 'paste' ? !!onPaste : ex.action === 'picture' ? !!onPicture : !!onAsk))
  if (!rows.length) return null
  return (
    <div className={styles.range} data-testid="create-indicator-range">
      <div className={styles.label}>{RANGE_LABEL}</div>
      {rows.map((ex) => (
        <button key={ex.id} type="button" className={styles.row} disabled={disabled} data-testid="create-indicator-range-example"
          data-range={ex.id} data-action={ex.action || 'ask'} onClick={() => press(ex)}>
          <span className={styles.kind}>{ex.kind}</span>
          <span className={styles.words}>{ex.ask || ex.line}</span>
        </button>
      ))}
    </div>
  )
}
