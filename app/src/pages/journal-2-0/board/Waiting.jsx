// What a widget shows until its figures arrive: its own shape in the card's grey, never the word "Loading" in every
// card at once. It appears only when the wait is long enough to notice (Board.module.css), and a screen reader hears
// one word.
import { LOADING_SENTENCE } from './boardWords'
import s from './Board.module.css'

const ROWS = { table: 5, list: 6, bar: 5, part: 4, line: 1 }
const WIDTHS = [86, 64, 78, 52, 70, 58]

/** `kind`: 'number' | 'strip' (`n` figures side by side) | 'chart' | 'bar' | 'table' | 'list' | 'part' | 'line' (a part
 *  that may end as one sentence) */
export default function Waiting({ kind = 'part', n = 4 }) {
  return (
    <div className={s.waiting} data-kind={kind} role="status">
      <span className="sr-only">{LOADING_SENTENCE}</span>
      {kind === 'strip'
        ? Array.from({ length: n }, (_, i) => <span key={i}><i style={{ width: '52%' }} /><i data-big="" style={{ width: '74%' }} /></span>)
        : kind === 'number'
        ? <><i style={{ width: '34%' }} /><i data-big="" style={{ width: '46%' }} /></>
        : kind === 'chart'
          ? <i data-fill="" />
          : Array.from({ length: ROWS[kind] || 4 }, (_, i) => <i key={i} style={{ width: `${WIDTHS[i % WIDTHS.length]}%` }} />)}
    </div>
  )
}
