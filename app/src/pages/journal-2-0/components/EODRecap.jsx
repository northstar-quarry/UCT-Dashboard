/**
 * One day recap: which day, the text, and what can be done with it (compass/CoachPiece.jsx). A recap that says something the
 * trades do not show says so above the text.
 *
 * Props:
 *   recap: { id, body, day, metadata, feedback, created_at, validation }
 *   onFeedback(value: 'helpful'|'unhelpful'), onRegenerate(), onForget(): may answer a promise
 *   accountId: the J2 selected account (or null for all of them), whose day a drafted note covers
 */
import { useMemo } from 'react'
import { dateWord } from '../../../lib/journal-2-0'
import useReviewDrafts from '../hooks/useReviewDrafts'
import CoachPiece from './compass/CoachPiece'

export default function EODRecap({ recap, onFeedback, onRegenerate, onForget, accountId }) {
  const { drafting, failed, dayItems } = useReviewDrafts(accountId)
  const day = recap?.day || recap?.metadata?.day || null
  const items = useMemo(() => dayItems(day), [dayItems, day])
  if (!recap) return null
  const unsure = recap.validation?.passed === false ? recap.validation.flags?.length || 1 : 0
  return (
    <CoachPiece
      id={recap.id} name="recap" when={day ? dateWord(day) : '—'} writtenAt={recap.created_at} text={recap.body}
      warning={unsure ? `Unverified claims in this recap: ${unsure}. Check them before you act on them.` : null}
      feedback={recap.feedback} onFeedback={onFeedback} onRegenerate={onRegenerate} onForget={onForget}
      about={`Day recap · ${day || 'unknown'}`} drafts={{ items, drafting, failed }}
    />
  )
}
