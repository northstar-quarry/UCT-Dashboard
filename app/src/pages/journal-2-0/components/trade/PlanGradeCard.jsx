/**
 * Wave 13 lane 13A — "Plan vs execution" on the closed-trade page.
 *
 * Four checks against the plan the member wrote BEFORE the trade: Entry, Stop, Size, Target.
 * Every number comes from the server (`plan_grading.py`, deterministic arithmetic); this card
 * only words it. The plan is FROZEN at its first match, so editing the plan note later never
 * changes what this card says — only Re-link does, and it says so.
 *
 * A trade with no plan says so on one line, with the way to link one: flagged, never hidden. Dark behind
 * `notebook_plan_grading_enabled` (renders nothing while off).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import usePlanGrade from '../../hooks/usePlanGrade'
import p from '../pageParts.module.css'
import styles from './PlanGradeCard.module.css'
import { LABEL_TEXT, TIER_TEXT, checkDetail, checkVerdict, px, saysShares } from '../../lib/planGradeText'

const CHECKS = [
  { key: 'entry', label: 'Entry' },
  { key: 'stop', label: 'Stop' },
  { key: 'size', label: 'Size' },
  { key: 'target', label: 'Target' },
]

function noteHref(id) {
  return `/journal?j2tab=notebook&note=${encodeURIComponent(id)}`
}

function CandidateList({ candidates, busy, onPick, allowNone }) {
  return (
    <ul className={styles.candidates}>
      {candidates.map((c) => (
        <li key={`${c.kind}:${c.id}`}>
          <button type="button" className={styles.candidate} disabled={busy}
            onClick={() => onPick(c.kind === 'verdict' ? { verdictId: c.id } : { noteId: c.id })}>
            <span className={styles.candidateTitle}>{c.title || (c.kind === 'verdict' ? 'Compass verdict' : 'Untitled note')}</span>
            <span className={styles.candidateMeta}>
              Entry {px(c.plan?.entry)} · Stop {px(c.plan?.stop)}
              {c.editedAfterEntry ? ' · edited after entry' : ''}
            </span>
          </button>
        </li>
      ))}
      {allowNone && (
        <li>
          <button type="button" className={styles.candidate} disabled={busy} onClick={() => onPick({ none: true })}>
            <span className={styles.candidateTitle}>This trade had no plan</span>
          </button>
        </li>
      )}
    </ul>
  )
}

/** The review door, loaded on the click (it pulls the chart-embed builder in with it). */
async function defaultWriteReview(grade, trade) {
  const { createPlanReviewNote } = await import('../../lib/planReview')
  return createPlanReviewNote(grade, trade)
}

export default function PlanGradeCard({ tradeId, trade, onTagSetup, onOpenNote, onWriteReview = defaultWriteReview }) {
  const { enabled, grade, error, isLoading, relink, mutate } = usePlanGrade(tradeId)
  const [relinking, setRelinking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [reviewState, setReviewState] = useState(null)
  // FIN-A11Y (review R4, M-6): picking a plan closes the list of candidates with focus on
  // one of them, and the grade above changes silently. Focus goes back to the Re-link
  // button, and a status line that is always mounted says which plan was linked.
  const titleId = useId()
  const relinkBtnRef = useRef(null)
  const refocusRelinkRef = useRef(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (relinking || !refocusRelinkRef.current) return
    refocusRelinkRef.current = false
    relinkBtnRef.current?.focus()
  }, [relinking])

  if (!enabled) return null

  const pick = async (choice) => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const picked = (grade?.candidates || []).find((c) => c.id === (choice.noteId ?? choice.verdictId))
      await relink(choice)
      refocusRelinkRef.current = true
      setRelinking(false)
      setNotice(choice.none
        ? 'Marked as a trade with no plan.'
        : `Linked to “${picked?.title || 'the plan you picked'}”. The grade above is for that plan.`)
    } catch (e) {
      setActionError(e.message || 'That plan could not be linked. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const writeReview = async () => {
    if (!onWriteReview || !grade) return
    setReviewState('saving')
    setActionError(null)
    try {
      const note = await onWriteReview(grade, trade)
      setReviewState(null)
      if (note?.id && onOpenNote) onOpenNote(note.id)
    } catch (e) {
      setReviewState(null)
      setActionError(e.message || 'The review note could not be written. Try again.')
    }
  }

  const tagSetup = async () => {
    setActionError(null)
    if (await onTagSetup(grade.setupChip.setup) === false) setActionError('The setup was not saved. Try again.')
    else mutate()
  }

  let body
  if (isLoading && !grade) {
    body = <p className={p.quiet} role="status" data-testid="plan-grade-loading">Reading your plan…</p>
  } else if (error) {
    body = (
      <p className={p.quiet} role="alert">
        Couldn’t load the plan grade.{' '}
        <button type="button" className={p.link} onClick={() => mutate()}>Try again</button>
      </p>
    )
  } else if (!grade) {
    body = null
  } else if (grade.status === 'unplanned' || grade.status === 'member_none') {
    body = (
      <p className={p.quiet} data-testid="plan-grade-unplanned">
        {grade.status === 'member_none' ? 'You marked this trade as having no plan.' : 'No plan for this trade was written before entry.'}
      </p>
    )
  } else if (grade.status === 'needs_pick') {
    body = (
      <>
        <p className={p.text}>More than one plan could be this trade’s. Pick the one you traded:</p>
        <CandidateList candidates={grade.candidates || []} busy={busy} onPick={pick} allowNone />
      </>
    )
  } else {
    const plan = grade.plan || {}
    const checks = grade.checks || {}
    body = (
      <>
        <p className={p.quiet} data-tour="plan-grade-source">
          {plan.sourceLabel || 'Plan'}
          {plan.matchTier ? <span> · {TIER_TEXT[plan.matchTier] || plan.matchTier}</span> : null}
          {plan.noteId ? (
            <> · <Link className={p.link} to={noteHref(plan.noteId)}>{plan.noteTitle || 'Open the plan'}</Link></>
          ) : null}
          {checks.r ? <span> · 1R = {px(checks.r)}</span> : null}
        </p>
        <ul className={styles.checks} aria-label="Plan checks" data-tour="plan-grade-checks">
          {CHECKS.map(({ key, label }) => {
            const c = checks[key]
            const v = checkVerdict(key, c)
            return (
              <li key={key} className={styles.check} data-check={key}>
                <span className={styles.checkName}>{label}</span>
                <span className={`${styles.verdict} ${styles[`tone_${v.tone}`]}`}>{v.word}</span>
                <span className={styles.checkDetail} data-private={saysShares(key, c) || undefined}>{checkDetail(key, c, plan)}</span>
              </li>
            )
          })}
        </ul>
        {grade.labels?.length ? (
          <ul className={styles.labels} aria-label="About this grade">
            {grade.labels.map((l) => <li key={l}>{LABEL_TEXT[l] || l}</li>)}
          </ul>
        ) : null}
        <p className={`${p.quiet} ${styles.frozen}`} data-tour="plan-grade-frozen">
          Frozen when it was first matched{plan.relinkedAt ? ', then re-linked by you' : ''}. Editing the plan does not change this grade.
        </p>
      </>
    )
  }

  const canRelink = grade && grade.status !== 'needs_pick'
  const canReview = grade && grade.status === 'planned'
  // Nothing graded: the name, what is so and the one button share a line.
  const oneLine = !canReview && grade?.status !== 'needs_pick'

  return (
    <section className={`${p.card} ${oneLine ? p.line : ''}`} aria-labelledby={titleId} data-testid="plan-grade-card" data-tour="plan-grade-card">
      <h2 id={titleId} className={p.title}>Plan vs execution</h2>
      {body}
      {(canRelink || canReview) && (
        <div className={`${p.btns} ${oneLine ? '' : styles.actions}`} data-tour="plan-grade-actions">
          {canReview && (
            <button type="button" className={p.btn} onClick={writeReview} disabled={reviewState === 'saving'}>
              {reviewState === 'saving' ? 'Writing…' : 'Write review note'}
            </button>
          )}
          {grade.setupChip && onTagSetup && (
            <button type="button" className={p.btn} data-testid="plan-setup-chip" onClick={tagSetup}>Tag setup: {grade.setupChip.setup}</button>
          )}
          {canRelink && (
            <button type="button" ref={relinkBtnRef} className={p.btn} aria-expanded={relinking}
              onClick={() => setRelinking((v) => !v)}>
              {grade.status === 'planned' ? 'Re-link' : 'Link a plan'}
            </button>
          )}
        </div>
      )}
      {actionError && <p className={`${p.wrong} ${styles.said}`} role="alert">{actionError}</p>}
      <p className={`${p.quiet} ${styles.said}`} role="status" data-plan-grade-status="">{notice}</p>
      {relinking && canRelink && (
        (grade.candidates || []).length
          ? <CandidateList candidates={grade.candidates} busy={busy} onPick={pick} allowNone={grade.status === 'planned'} />
          : <p className={`${p.quiet} ${styles.said}`}>No plan notes on {grade.symbol} from the 30 days before entry. Link one from the note itself.</p>
      )}
    </section>
  )
}
