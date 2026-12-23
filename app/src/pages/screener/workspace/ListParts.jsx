// A list that shows only part of itself (screenBus.js): which part, how many of how many, and the ways back.
import UIcon from '../../../components/ui/UIcon'
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import focus from '../focus/FocusScreener.module.css'
import css from './Widgets.module.css'

export function PartsLine({ parts, shown, whole, onDrop, onKeep, onAll }) {
  return (
    <div className={css.parts} role="group" aria-label="Only part of the list is shown">
      <span>Only</span>
      {parts.map(p => (
        <span key={p.by} className={css.part}>
          <span title={p.text}>{p.text}</span>
          <button type="button" aria-label={`Stop showing only ${p.text}`} onClick={() => onDrop(p)}><UIcon name="x" size={10} gold={false} /></button>
        </span>
      ))}
      <span role="status">{shown != null && whole != null ? `${formatNumber(shown)} of ${formatNumber(whole)}` : ''}</span>
      <span className={css.ends}>
        {onKeep && <button type="button" className={`${focus.linkBtn} ${css.quiet}`} title="Make this one of the screen's own filters" onClick={onKeep}>Keep as a filter</button>}
        <button type="button" className={`${focus.linkBtn} ${css.quiet}`} onClick={onAll}>Show all</button>
      </span>
    </div>
  )
}

export const NoneLeft = ({ parts, onAll }) => (
  <div className={css.empty}>
    <p>{parts.length > 1 ? 'No stock in this list is in all of these parts at once.' : 'No stock in this list is in this part any more.'}</p>
    <button type="button" className={focus.btn} onClick={onAll}>Show the whole list</button>
  </div>
)
