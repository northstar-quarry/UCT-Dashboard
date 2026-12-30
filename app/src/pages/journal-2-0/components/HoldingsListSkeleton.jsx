/** Holds the place of a book while it loads: a few rows with the shape of the real ones (BookTable.jsx, or BookList.jsx when `list`).
 *  `what`: "positions", "trades". */
import { SkeletonBlock, SkeletonLine } from '../../../components/Skeleton'
import s from './HoldingsListSkeleton.module.css'

const CELLS = ['44px', '34px', '48px', '40px', '56px', '56px', '64px', '44px']

export default function HoldingsListSkeleton({ rows = 3, what = 'positions', list = false }) {
  return (
    <div className={s.wrap} role="status" aria-busy="true">
      <span className="sr-only">Loading {what}…</span>
      {Array.from({ length: rows }, (_, i) => (list
        ? (
            <div key={i} className={s.row} aria-hidden="true">
              <SkeletonBlock width="28px" height={28} />
              <div className={s.two}><SkeletonLine width="56px" height={13} /><SkeletonLine width="72px" height={10} /></div>
              <div className={`${s.two} ${s.right}`}><SkeletonLine width="84px" height={13} /><SkeletonLine width="96px" height={10} /></div>
            </div>
          )
        : <div key={i} className={s.line} aria-hidden="true">{CELLS.map((w, c) => <SkeletonLine key={c} width={w} height={10} />)}</div>
      ))}
    </div>
  )
}
