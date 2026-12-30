/** The latest headlines about it (the chart's own news feed): the newest few, the rest on request. */
import { useId, useState } from 'react'
import { timeAgo } from '../../../../utils/timeAgo'
import p from '../pageParts.module.css'
import styles from './PositionDetailPage.module.css'

const FIRST = 4
const MAX_ITEMS = 8

export default function NewsSection({ items, failed = false }) {
  const titleId = useId()
  const [all, setAll] = useState(false)
  const news = (items || []).slice(0, MAX_ITEMS)
  // TERM-033: a FAILED read is stated, never hidden like an empty one.
  if (!news.length && failed) {
    return (
      <section className={`${p.card} ${p.line}`} aria-labelledby={titleId}>
        <h2 id={titleId} className={p.title}>News</h2>
        <p className={p.quiet} role="alert">The news could not be loaded. That does not mean there is none.</p>
      </section>
    )
  }
  if (!news.length) return null
  const shown = all ? news : news.slice(0, FIRST)
  return (
    <section className={p.card} aria-labelledby={titleId}>
      <h2 id={titleId} className={p.title}>News</h2>
      <ul className={p.rows}>
        {shown.map((n) => (
          <li key={`${n.url}-${n.time_published}`} className={styles.row}>
            {n.url ? <a className={styles.headline} href={n.url} target="_blank" rel="noreferrer">{n.headline}</a> : <span className={styles.headline}>{n.headline}</span>}
            <span className={styles.meta}>{[n.source, Number.isFinite(n.time_published) && timeAgo(n.time_published * 1000)].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
      {news.length > shown.length && <button type="button" className={`${p.btn} ${styles.more}`} onClick={() => setAll(true)}>Show {news.length - shown.length} more</button>}
    </section>
  )
}
