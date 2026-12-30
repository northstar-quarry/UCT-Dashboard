/**
 * The frame of a page anyone with its link can read (a shared note, a published page, a public track record): no app around
 * it, never indexed (PublicPageMeta), the line that says where it was made, and the three ways it can have nothing to show.
 *
 * `read` is usePublicRead's answer. `gone`: the heading, why, and the test id of a link that no longer works.
 */
import { SkeletonLine } from '../../../components/Skeleton'
import LoadFailed from '../components/LoadFailed'
import PublicPageMeta from './PublicPageMeta'
import styles from '../SharedNotePage.module.css'

export default function PublicPage({ read, gone, title, made, testId, children }) {
  if (read.status === 'loading') {
    // A title and a few lines, as the Notebook's own note waits.
    return (
      <div className={styles.page}>
        <PublicPageMeta />
        <div className={styles.centered} role="status" aria-label="Loading…">
          <SkeletonLine width="55%" height={20} />
          <div style={{ height: 14 }} />
          <SkeletonLine width="90%" height={13} />
          <SkeletonLine width="75%" height={13} />
        </div>
      </div>
    )
  }
  if (read.status === 'failed') {
    return (
      <div className={styles.page}>
        <PublicPageMeta title="Couldn't load this page" />
        <main className={styles.centered}><LoadFailed what="this page" error={read.error} onRetry={read.retry} /></main>
      </div>
    )
  }
  if (read.status !== 'ok') {
    return (
      <div className={styles.page}>
        <PublicPageMeta title={gone.title} />
        <main className={styles.centered} data-testid={gone.testId}>
          <h1 className={styles.goneTitle}>{gone.title}.</h1>
          <p className={styles.goneWhy}>{gone.why}</p>
        </main>
      </div>
    )
  }
  return (
    <div className={styles.page} data-testid={testId}>
      <PublicPageMeta title={title} />
      <main>{children}</main>
      <footer className={styles.brandFoot}>
        {made} <span className={styles.brandName}>UCT Intelligence</span>. Navigate the market, effectively.
      </footer>
    </div>
  )
}
