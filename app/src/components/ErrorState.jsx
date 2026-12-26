// app/src/components/ErrorState.jsx — THE app's one "this section did not load" block: a sentence written for members
// and a Retry that asks again (re-fetches the section; never reloads the page). Top-tier audit round 2: a failed read
// must never look like an empty list or a "Loading…" that never ends. `compact` sits inside a tile or a list;
// without it the block fills a page. Pass a member-facing `message`, never a caught error's own text.
// "Report this" (2026-12-26): a quiet link under the sentence opens the report panel with that sentence in the box
// (ReportThis.jsx). `report={false}` leaves it out where a report makes no sense.
import UIcon from './ui/UIcon'
import ReportThis from './ReportThis'
import styles from './ErrorState.module.css'

export default function ErrorState({ message = 'Something went wrong', onRetry, compact = false, testId = 'section-error', report = true }) {
  return (
    <div className={compact ? styles.wrapper : styles.wrapperFull} role="alert" data-testid={testId}>
      <span className={styles.icon} aria-hidden="true"><UIcon name="warning" size={24} /></span>
      <p className={styles.message}>{message}</p>
      {(onRetry || report) && (
        <div className={styles.actions}>
          {onRetry && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onRetry()}>
              Retry
            </button>
          )}
          {report && <ReportThis said={message} />}
        </div>
      )}
    </div>
  )
}
