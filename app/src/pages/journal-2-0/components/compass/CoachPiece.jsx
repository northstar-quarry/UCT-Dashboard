/**
 * One piece Compass wrote (a weekly review, a day recap): what it is about, the text, whether it helped, and in the "…"
 * what else can be done with it. What did not work is said under the text; forgetting asks first, as it cannot be undone.
 *
 * Props:
 *   name: 'review' | 'recap'; id: of this one
 *   when: what it is about, in words ("Week of Dec 14"), left out where the page says it; writtenAt: when it was written
 *   text: markdown; warning: a sentence above it
 *   feedback: 'helpful' | 'unhelpful' | null
 *   onFeedback(value), onRegenerate(), onForget(): may answer a promise; one that fails is said here. onRegenerate is null
 *     while Compass is turned off: the text can then not be written again or talked through
 *   about: what a call with Compass starts from
 *   drafts: { items, drafting, failed } (hooks/useReviewDrafts.js)
 */
import { useMemo, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { useIsPaid } from '../../../../context/AuthContext'
import { dateWord } from '../../../../lib/journal-2-0'
import { formatETFull } from '../../../../utils/timeAgo'
import { todayET } from '../../lib/calendar'
import { plainWords, renderMarkdown } from '../../lib/coachMarkdown'
import { whyNot } from '../../lib/coachWords'
import ConfirmModal from '../ConfirmModal'
import { SaveFailed } from '../LoadFailed'
import Toast from '../Toast'
import styles from '../CoachWriting.module.css'
import useOutliving from '../../hooks/useOutliving'
import CoachCall from './CoachCall'
import More from './More'
import useInCall from './useInCall'

const IDLE = Object.freeze({ again: false, failed: null })
const writing = (was) => (was.again ? was : IDLE)      // why it failed is said once

export default function CoachPiece({ id, name, when, writtenAt, text, warning = null, feedback, onFeedback, onRegenerate, onForget, about, drafts }) {
  const paid = useIsPaid()
  const call = useInCall()
  const canCall = paid && call.can
  const [line, setLine] = useState(null)
  const free = call.on ? null : line
  const [{ again, failed }, setWork] = useOutliving(`piece:${name}:${id}`, IDLE, writing)      // again: it is being written again
  const [asking, setAsking] = useState(false)
  const [toast, setToast] = useState(null)
  const body = useMemo(() => renderMarkdown(text), [text])

  const items = useMemo(() => [
    free && onRegenerate && { label: 'Discuss it with Compass', icon: 'mic', run: () => free.start(about) },
    ...drafts.items.map((d) => ({ ...d, off: drafts.drafting })),
    onRegenerate && { label: 'Write it again', icon: 'refresh', off: again, run: async () => {
      setWork({ again: true, failed: null })
      try { await onRegenerate(); setWork(IDLE) } catch (e) {
        setWork({ again: false, failed: whyNot(e, `The ${name} could not be written again. This one is still yours.`) })
      }
    } },
    { label: 'Copy the text', icon: 'copy', run: async () => {
      try { await navigator.clipboard.writeText(plainWords(text)); setToast('Copied.') } catch {
        setWork((w) => ({ ...w, failed: 'The text could not be copied. Select it and copy it yourself.' }))
      }
    } },
    { label: `Forget this ${name}`, icon: 'trash', danger: true, line: true, run: () => setAsking(true) },
  ].filter(Boolean), [free, about, drafts.items, drafts.drafting, again, onRegenerate, name, text, setWork])

  const tried = async (work, sentence) => {
    setWork((w) => ({ ...w, failed: null }))
    try { await work() } catch { setWork((w) => ({ ...w, failed: sentence })) }
  }
  const say = (value) => tried(() => onFeedback(value), 'Your answer could not be saved. Try again.')
  const forget = () => tried(onForget, `The ${name} could not be forgotten. Try again.`)
  const problem = failed || drafts.failed
  // The New York day of the moment it was written.
  const written = Number.isFinite(Date.parse(writtenAt)) ? dateWord(todayET(new Date(writtenAt))) : null
  const busy = again ? `Compass is writing the ${name} again…` : drafts.drafting ? 'Drafting the note…' : null
  return (
    <article>
      <header className={styles.when}>
        {when}
        {written && <span title={formatETFull(writtenAt)}>{when ? ', written' : 'Written'} {written}</span>}
      </header>
      <div>
        {warning && <p role="note" className={styles.warn}>{warning}</p>}
        <div className={styles.body}>{body}</div>
        {busy && <p role="status" className={styles.said}>{busy}</p>}
        {problem && <SaveFailed message={problem} />}
      </div>
      <footer className={styles.foot}>
        <div className={styles.thumbs}>
          <button type="button" className={styles.act} aria-label="helpful" title="Helpful" aria-pressed={feedback === 'helpful'}
            onClick={() => say('helpful')}><UIcon name="thumbsUp" size={14} gold={false} /></button>
          <button type="button" className={styles.act} aria-label="thumbs down" title="Not helpful" aria-pressed={feedback === 'unhelpful'}
            onClick={() => say('unhelpful')}><UIcon name="thumbsDown" size={14} gold={false} /></button>
        </div>
        <More items={items} label={`Options for this ${name}`} />
      </footer>
      {canCall && <CoachCall ref={setLine} />}
      {asking && (
        <ConfirmModal
          title={`Forget this ${name}?`} body="It goes for good, and Compass no longer reads it." confirmLabel={`Forget the ${name}`}
          onConfirm={forget} onClose={() => setAsking(false)}
        />
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </article>
  )
}
