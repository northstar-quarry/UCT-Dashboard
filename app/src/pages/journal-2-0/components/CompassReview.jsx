/**
 * One weekly review: which week, the text, and what can be done with it (compass/CoachPiece.jsx).
 *
 * Props:
 *   review: { id, body, summary, metadata, feedback, created_at, week_start }
 *   onFeedback(value: 'helpful'|'unhelpful'), onRegenerate(), onForget(): may answer a promise
 *   accountId: the J2 selected account (or null for all of them), whose week a drafted note covers
 */
import { useMemo } from 'react'
import { dateWord } from '../../../lib/journal-2-0'
import useReviewDrafts from '../hooks/useReviewDrafts'
import CoachPiece from './compass/CoachPiece'

// The text opens with its own title ("# Week of 2026-12-07 — Compass's Review"); the line above it already says the week.
const withoutTitle = (body) => String(body || '').replace(/^\s*# Week of [^\n]*\n*/, '')

export default function CompassReview({ review, onFeedback, onRegenerate, onForget, accountId }) {
  const { drafting, failed, weekItems } = useReviewDrafts(accountId)
  const week = review?.week_start || review?.metadata?.week_start || null
  const items = useMemo(() => weekItems(week), [weekItems, week])
  if (!review) return null
  return (
    <CoachPiece
      id={review.id} name="review" when={`Week of ${week ? dateWord(week) : '—'}`} writtenAt={review.created_at} text={withoutTitle(review.body)}
      feedback={review.feedback} onFeedback={onFeedback} onRegenerate={onRegenerate} onForget={onForget}
      about={`Weekly Review · week of ${week || 'unknown'}`} drafts={{ items, drafting, failed }}
    />
  )
}
