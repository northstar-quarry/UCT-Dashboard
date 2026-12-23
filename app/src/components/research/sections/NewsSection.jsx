// app/src/components/research/sections/NewsSection.jsx
//
// Company news and the company's own press releases, interleaved by time. The
// modal covered the print, the call and the numbers but had no answer to "what
// else happened", which is often the reason a name moved.
//
// Wire coverage and official announcements arrive from two endpoints but are
// one feed to a reader — they keep a `kind` badge so a company statement is
// never mistaken for independent reporting.
import useSWR from 'swr'
import { SkeletonBlock } from '../../Skeleton'
import { EmptyState } from '../../research-kit'
import { FETCH_FAILED, sectionFetcher } from './sectionFetch'
import styles from './NewsSection.module.css'
import { ageDays, relativeTime, toMs } from '../../../lib/presentation/relativeTime'
import { etDate } from '../../../lib/presentation/marketTime'

/** "2026-08-09 18:00:00" → "2h ago" / "Aug 9". Never throws on junk. */
export function whenLabel(iso, now = Date.now()) {
  // One age style with the phone ("5m ago", lib/presentation/relativeTime), then the ET date from a week on.
  // FMP sends "YYYY-MM-DD HH:MM:SS" with no zone; relativeTime's toMs normalises it (Safari refuses that form).
  const t = toMs(iso)
  if (!Number.isFinite(t)) return ''
  return ageDays(t, now) < 7 ? relativeTime(t, now) : etDate(t, { now })
}

export default function NewsSection({ sym }) {
  const { data, error, isLoading, mutate } = useSWR(
    sym ? `/api/research/news/${encodeURIComponent(sym)}?limit=25` : null, sectionFetcher,
    { revalidateOnFocus: false },
  )
  if (!sym) return null

  // A FAILED request is not an empty feed. Checked FIRST and before the
  // skeleton, because `data` is undefined in both cases and the old code read
  // that ambiguity as "no news" — a factual claim about the company made out
  // of a network error (see sectionFetch.js).
  if (error) {
    return <EmptyState {...FETCH_FAILED} onRetry={() => mutate()} />
  }

  const items = data?.items || []
  if (!items.length) {
    if (isLoading || data === undefined) {
      return (
        <ul className={styles.list} aria-hidden="true">
          {[0, 1, 2, 3, 4].map(i => (
            <li key={i} className={styles.item}><SkeletonBlock height={46} /></li>
          ))}
        </ul>
      )
    }
    return <p className={styles.note}>No recent news for this ticker.</p>
  }

  return (
    <ul className={styles.list} data-testid="news-list">
      {items.map((it, i) => (
        <li key={`${it.url || it.title}-${i}`} className={styles.item}>
          <div className={styles.meta}>
            <span className={it.kind === 'release' ? styles.release : styles.wire}>
              {it.kind === 'release' ? 'PR' : 'NEWS'}
            </span>
            <span className={styles.pub}>{it.publisher}</span>
            <span className={styles.when}>{whenLabel(it.published)}</span>
          </div>
          {/* rel=noopener: these are third-party links and must not get a
              handle on this window. */}
          <a className={styles.title} href={it.url} target="_blank"
             rel="noopener noreferrer">{it.title}</a>
          {it.summary ? <p className={styles.summary}>{it.summary}</p> : null}
        </li>
      ))}
    </ul>
  )
}
