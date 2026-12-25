/**
 * Single EOD recap render — body + actions + optional unverified-claims badge.
 *
 * Props:
 *   recap: { id, body, day, metadata, feedback, created_at, validation }
 *   onFeedback(value: 'helpful'|'unhelpful'): void
 *   onRegenerate(): void
 *   onForget(): void
 *   accountId: the J2 selected account (or null for unified) — wave 13 lane 13F's
 *     "Draft in today's note" door reads the same period the recap itself covers
 *   alone: drawn alone in a board card, which is its frame (no box of its own)
 */

import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { renderMarkdown } from '../lib/coachMarkdown'
import { formatETDate, formatETFull } from '../../../utils/timeAgo'
import UIcon from '../../../components/ui/UIcon'
import { reviewDraftsEnabled, draftDailyReview, todayDayIso } from '../lib/reviewDrafts'
import { DAILY_FOLDER_NOTICE, DAILY_TEMPLATE_PREF, queueNotebookNotice } from '../lib/dailyNote'
import usePreferences from '../../../hooks/usePreferences'
import { compassScope } from '../hooks/compassScope'
import { dateWord } from '../../../lib/journal-2-0'
import styles from './CoachWriting.module.css'

export default function EODRecap({ recap, onFeedback, onRegenerate, onForget, accountId, alone = false }) {
  const body = useMemo(() => renderMarkdown(recap?.body), [recap?.body])
  const navigate = useNavigate()
  const [drafting, setDrafting] = useState(false)
  const [draftError, setDraftError] = useState(null)
  // Pass 2 final fix (R1): a recap that MAKES the day's note makes it from the member's daily template, with today's
  // plan lines when the day is today (draftDailyReview applies the seed to today only), like the Notebook's doors.
  const { prefs } = usePreferences()
  const templateId = prefs?.[DAILY_TEMPLATE_PREF] || ''
  if (!recap) return null

  const day = recap.day || recap.metadata?.day
  const handleDraft = async () => {
    if (drafting || !day) return
    setDrafting(true)
    setDraftError(null)
    try {
      const { note, created } = await draftDailyReview({ accountId: compassScope(accountId), day, templateId, seedToday: true })
      // Fix round 1 (finding 7): a draft that MADE the day's note says where it went, in the Notebook.
      if (created) queueNotebookNotice(DAILY_FOLDER_NOTICE, { noteId: note.id })
      navigate(`/journal/notebook?note=${encodeURIComponent(note.id)}`)
    } catch (e) {
      // `memberMessage` is a sentence the door wrote for the member (the note is still syncing).
      setDraftError(e?.memberMessage || 'This recap could not be drafted into your daily note. Try again.')
    } finally {
      setDrafting(false)
    }
  }

  const feedback = recap.feedback
  const validationPassed = recap.validation?.passed !== false
  const flags = recap.validation?.flags || []

  return (
    <article className={styles.card} data-alone={alone ? '' : undefined}>
      <header className={styles.when}>
        {day ? dateWord(day) : '—'}
        {recap.created_at && <span title={formatETFull(recap.created_at)}> · written {formatETDate(recap.created_at)}</span>}
      </header>
      {!validationPassed && (
        <p role="alert" className={styles.said}>
          Unverified claims in this recap: check them before you act on them ({flags.length} flagged).
        </p>
      )}
      <div className={styles.body}>{body}</div>
      {draftError && <p role="alert" className={styles.said}>{draftError}</p>}
      <footer className={styles.foot}>
        {reviewDraftsEnabled() && (
          <button type="button" className={styles.act} onClick={handleDraft} disabled={drafting}>
            {/* The draft lands in the daily note OF THE RECAP'S OWN DAY (fin-data M1). */}
            {drafting ? 'Drafting…' : (day === todayDayIso() ? 'Draft in today’s note' : 'Draft in that day’s note')}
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
