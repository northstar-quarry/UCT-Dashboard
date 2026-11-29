// app/src/pages/charts/widgets/FixedFigures.jsx
//
// ⭐ (2026-11-29, zero shifts) A LIVE NUMBER THAT NEVER CHANGES ITS ROW'S GEOMETRY. The shown figures and a hidden SIZER
// share one grid cell, so the readout is as wide as the wider of the two. The sizer is the same readout in its widest
// like shape (`zeroShape`: every digit 0 in tabular figures, a '+' sign, at least two integer digits), so a tick, a sign
// flip or a move from 9.99 to 10.01 lays out at the same width, and nothing after it in the row moves. Only a value past
// the reserved shape (a change of $100 or 100%) widens it, once.
import styles from '../ChartsWorkspace.module.css'

export default function FixedFigures({ children, sizer }) {
  return (
    <span className={styles.fixedFigures}>
      <span className={styles.fixedFiguresShown}>{children}</span>
      <span className={styles.fixedFiguresSizer} aria-hidden="true" data-fixed-figures-sizer="">{sizer}</span>
    </span>
  )
}
