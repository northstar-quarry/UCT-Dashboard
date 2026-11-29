// app/src/pages/charts/widgets/FixedFigures.jsx
//
// ⭐ (2026-11-29, zero shifts) A LIVE NUMBER THAT NEVER CHANGES ITS ROW'S GEOMETRY. The shown figures and a hidden SIZER
// share one grid cell, so the readout is as wide as the wider of the two. The sizer is the same readout in its widest
// like shape (`zeroShape`: every digit 0 in tabular figures, a '+' sign, at least two integer digits), so a tick, a sign
// flip or a move from 9.99 to 10.01 lays out at the same width, and nothing after it in the row moves. Only a value past
// the reserved shape (a change of $100 or 100%) widens it, once.
import styles from '../ChartsWorkspace.module.css'

/** `v` (a number, or a fixed-2 string) as its widest like shape: digits 0, no sign, at least 2 integer digits. Pure. */
export function zeroShape(v) {
  const t = typeof v === 'number' ? (Number.isFinite(v) ? Math.abs(v).toFixed(2) : '0.00') : String(v ?? '0.00').replace(/^[+\-−]/, '')
  const [i, f] = t.split('.')
  const int = (i || '0').replace(/[0-9]/g, '0')
  const frac = f == null ? '' : `.${f.replace(/[0-9]/g, '0')}`
  return `${int.length < 2 ? '0'.repeat(2 - int.length) + int : int}${frac}`
}

export default function FixedFigures({ children, sizer }) {
  return (
    <span className={styles.fixedFigures}>
      <span className={styles.fixedFiguresShown}>{children}</span>
      <span className={styles.fixedFiguresSizer} aria-hidden="true" data-fixed-figures-sizer="">{sizer}</span>
    </span>
  )
}
