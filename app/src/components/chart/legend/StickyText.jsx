// app/src/components/chart/legend/StickyText.jsx
//
// A legend value that keeps its width: the shown text, and the widest shape this cell has shown (stickyTextShape.js)
// drawn by a hidden ::after in the same grid cell (its text comes from an attribute, so the value's own text, what a
// screen reader or a copy reads, is only the value). A value of a shape the cell has had never changes the legend's
// layout. Only a plain string or number is wrapped; anything else renders as given.
import styles from './StickyText.module.css'
import { stickyShape } from './stickyTextShape'

export default function StickyText({ k, children }) {
  if (k == null || (typeof children !== 'string' && typeof children !== 'number')) return children ?? null
  // ⛔ the value sits in its OWN span placed in cell 1/1 (2026-12-01, owner: every legend value had dropped a line below its
  // label). As a bare text node it was an anonymous grid item, AUTO-placed: cell 1/1 was taken by the explicitly placed
  // ::after, so the text went to an implicit second row and the cell was two lines tall.
  return <span className={styles.box} data-sticky-shape={stickyShape(k, String(children))}><span className={styles.val}>{children}</span></span>
}
