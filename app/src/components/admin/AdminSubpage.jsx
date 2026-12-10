/**
 * The frame every dedicated admin page sits in (2026-12-09): one line back to the Admin console's Review tools,
 * where all of these pages are listed. Before this none of them linked back; the way out was the browser's Back
 * button or the sidebar. `padded` gives a page that brings no padding of its own (Rare-pattern preview) the
 * console's margins.
 */
import { Link } from 'react-router-dom'
import UIcon from '../ui/UIcon'
import styles from './AdminSubpage.module.css'

export default function AdminSubpage({ title, padded = false, children }) {
  return (
    <div className={`uct-sig ${styles.frame} ${padded ? styles.padded : ''}`}>
      <nav className={styles.crumbs} aria-label="Admin">
        <Link to="/admin?section=tools" className={styles.back}>
          <UIcon name="chevronLeft" size={13} gold={false} />
          Admin
        </Link>
        <span className={styles.sep} aria-hidden="true">/</span>
        <span className={styles.here} aria-current="page">{title}</span>
      </nav>
      {children}
    </div>
  )
}
