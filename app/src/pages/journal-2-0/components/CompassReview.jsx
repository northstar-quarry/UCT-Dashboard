/**
 * One weekly review: which week, the text (lib/coachMarkdown), and what can be done with it.
 *
 * Props:
 *   review: { id, body, summary, metadata, feedback, created_at, week_start }
 *   onFeedback(value: 'helpful'|'unhelpful'): void
 *   onRegenerate(): void
 *   onForget(): void
 *   accountId: the J2 selected account (or null for unified) — wave 13 lane 13F's
 *     "Draft weekly review note" door reads the same week this review covers
 *   alone: drawn alone in a board card, which is its frame (no box of its own)
 */

import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import UIcon from '../../../components/ui/UIcon'
import { renderMarkdown } from '../lib/coachMarkdown'
import CompassAssistButton from '../../../components/voice/CompassAssistButton'
import { formatETDate, formatETFull } from '../../../utils/timeAgo'
import { dateWord } from '../../../lib/journal-2-0'
import { reviewDraftsEnabled, draftWeeklyReview } from '../lib/reviewDrafts'
import { compassScope } from '../hooks/compassScope'
import styles from './CoachWriting.module.css'

// The text opens with its own title ("# Week of 2026-12-07 — Compass's Review"); the line above it already says the week.
const withoutTitle = (body) => String(body || '').replace(/^\s*# Week of [^\n]*\n*/, '')

export default function CompassReview({ review, onFeedback, onRegenerate, onForget, accountId, alone = false }) {
  const body = useMemo(() => renderMarkdown(withoutTitle(review?.body)), [review?.body])
  const navigate = useNavigate()
  const [drafting, setDrafting] = useState(false)
  const [draftError, setDraftError] = useState(null)
  if (!review) return null

  const weekStart = review.week_start || review.metadata?.week_start
  const handleDraft = async () => {
    if (drafting || !weekStart) return
    setDrafting(true)
    setDraftError(null)
    try {
      const { note } = await draftWeeklyReview({ accountId: compassScope(accountId), weekStart })
      navigate(`/journal/notebook?note=${encodeURIComponent(note.id)}`)
    } catch {
      setDraftError('This week’s review note could not be drafted. Try again.')
    } finally {
      setDrafting(false)
    }
  }

  const feedback = review.feedback

  return (
    <article className={styles.card} data-alone={alone ? '' : undefined}>
      <header className={styles.when}>
        Week of {weekStart ? dateWord(weekStart) : '—'}
        {review.created_at && <span title={formatETFull(review.created_at)}> · written {formatETDate(review.created_at)}</span>}
      </header>
      <div className={styles.body}>{body}</div>
      {draftError && <p role="alert" className={styles.said}>{draftError}</p>}
      <footer className={styles.foot}>
        <CompassAssistButton
          className={styles.act}
          pageHint={`Weekly Review · week of ${weekStart || 'unknown'}`}
          label={<><UIcon name="mic" size={13} gold={false} />Discuss</>}
        />
        {reviewDraftsEnabled() && (
          <button type="button" className={styles.act} onClick={handleDraft} disabled={drafting}>
            {drafting ? 'Drafting…' : 'Draft weekly review note'}
          </button>
        )}
        <button type="button" className={styles.act} onClick={onRegenerate}>Regenerate</button>
        <button type="button" className={styles.act} onClick={onForget}>Forget</button>
        <div className={styles.thumbs}>
          <button type="button" className={styles.act} aria-label="helpful" title="Helpful" aria-pressed={feedback === 'helpful'}
            onClick={() => onFeedback('helpful')}><UIcon name="thumbsUp" size={14} gold={false} /></button>
          <button type="button" className={styles.act} aria-label="thumbs down" title="Not helpful" aria-pressed={feedback === 'unhelpful'}
            onClick={() => onFeedback('unhelpful')}><UIcon name="thumbsDown" size={14} gold={false} /></button>
        </div>
      </footer>
    </article>
  )
}
