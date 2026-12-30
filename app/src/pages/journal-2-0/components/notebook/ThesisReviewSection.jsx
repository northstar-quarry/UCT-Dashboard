import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { dateWord } from '../../../../lib/journal-2-0/format'
import plainReason from '../../lib/plainReason'
import LoadFailed from '../LoadFailed'
import RowFold from './RowFold'
import useThesisReviews from '../../hooks/useThesisReviews'
import { REVIEW_OUTCOMES } from '../../lib/reviewOutcomes'
import rows from './PropertiesSection.module.css'
import styles from './ThesisReviewSection.module.css'
import { settleNoteWrite } from '../../lib/offline/settleNoteWrite'

/**
 * Wave O — the finance-native review loop, where the research already is.
 *
 * ⛔ §32: the member does not open a task app, create a task, link a ticker and
 * come back. They are looking at the thesis; the review opens in place and
 * already knows what it is about.
 *
 * ⛔⛔ THE EPISTEMIC LINE THIS COMPONENT DEFENDS (§3). Five different things
 * appear on this one screen and none of them may be dressed as another:
 *
 *   what the SOURCE said        → the evidence rows (owned by ThesisSection)
 *   what the MEMBER wrote       → "Your assessment", their own textarea
 *   the evidence STANCE         → supporting / opposing counts
 *   what UCT NOTICED            → "Since your last review", facts only
 *   what the MEMBER DECIDED     → the outcome they pick
 *
 * ⛔ AND COMPLETING A REVIEW DOES NOT EDIT THE THESIS (§4/§9/§33). There is no
 * control here that writes a thesis status, and the completion summary says so
 * out loud rather than leaving the member to discover it.
 */

/** ⛔ The vocabulary is the server's (§7). No conviction slider, no 1-10 —
 *  evidence quality and independence differ, and a number derived from counting
 *  rows reads as a measurement while being nobody's opinion.
 *
 *  ⛔ MOVED TO `lib/reviewOutcomes` in O6, not copied: a review's outcome is
 *  now also rendered by Search, and two spellings of "Need more work" would
 *  read as two different decisions. */
const OUTCOMES = REVIEW_OUTCOMES

const fmtDate = (iso) => (iso && !Number.isNaN(new Date(iso).getTime()) ? dateWord(iso) : null)

/** ⛔ §12/§35 — the empty state is a DIFFERENT SENTENCE, not a zero. A thesis
 *  that has never been reviewed has not had "no changes since last review"; it
 *  has had no review, and saying the former makes the feature read as broken. */
function SinceLastReview({ attention }) {
  const ch = attention?.changes
  if (!ch) return null
  if (!ch.hasPriorReview) {
    return <p className={styles.since}>No completed review yet. Once you complete one, this will show what changed since then.</p>
  }
  const facts = []
  if (ch.addedOpposing) facts.push({ k: 'opp', t: `${ch.addedOpposing} opposing evidence item${ch.addedOpposing === 1 ? '' : 's'} added` })
  if (ch.addedSupporting) facts.push({ k: 'sup', t: `${ch.addedSupporting} supporting evidence item${ch.addedSupporting === 1 ? '' : 's'} added` })
  // ⛔ §40 — two different facts. "I changed my mind" and "the world moved
  // under me" must not both read as "evidence removed".
  if (ch.removedByMember) facts.push({ k: 'rm', t: `${ch.removedByMember} evidence item${ch.removedByMember === 1 ? '' : 's'} you removed` })
  if (ch.sourcesNoLongerAvailable) facts.push({ k: 'gone', t: `${ch.sourcesNoLongerAvailable} evidence source${ch.sourcesNoLongerAvailable === 1 ? '' : 's'} no longer available` })
  if (ch.thesisEdits) facts.push({ k: 'edit', t: `the thesis was edited ${ch.thesisEdits} time${ch.thesisEdits === 1 ? '' : 's'}` })
  // ⛔ §13: new opposing evidence means THIS MAY DESERVE ATTENTION. It does
  // not mean the thesis is invalid, and nothing here says or implies it.
  return (
    <div className={styles.since}>
      Since your last review{fmtDate(ch.since) ? ` (${fmtDate(ch.since)})` : ''}
      {facts.length === 0 ? <span>: nothing has changed.</span> : (
        <>: <ul>{facts.map((f) => <li key={f.k}>{f.t}</li>)}</ul></>
      )}
    </div>
  )
}

export default function ThesisReviewSection({
  noteId, evidence = [],
  /** ⭐ O6 §4 — a review reached from Search or from an Ask citation. The
   *  deepest truthful destination for a review is THIS row in THIS history,
   *  so the section opens itself, scrolls to it and marks it. */
  anchorReviewId = null, onAnchorConsumed = null,
}) {
  const { draft, completed, attention, isLoading, error: unread, refresh } = useThesisReviews(noteId)
  const [open, setOpen] = useState(false)
  const [memberNote, setMemberNote] = useState('')
  const [outcome, setOutcome] = useState(null)
  const [nextReviewAt, setNextReviewAt] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [announcement, setAnnouncement] = useState('')
  const triggerRef = useRef(null)
  const reviewIdRef = useRef(null)
  const anchorDoneRef = useRef(null)
  const anchorScrolledRef = useRef(null)
  /** ⛔⛔ THE MARK OUTLIVES THE URL PARAM, AND IT HAS TO.
   *
   * ⚰️ Found by the O6 flagship harness: the member clicked a review result,
   * the history opened and scrolled — and the highlight was gone by the time
   * they looked at it. The anchor is deliberately cleared from the URL the
   * moment it is consumed (so a refresh or a Back does not re-fire the jump),
   * which took `anchorReviewId` to null and un-marked the row on the very next
   * render. Latching it keeps "you are here" on screen while still leaving the
   * URL clean. */
  const [markedId, setMarkedId] = useState(null)
  useEffect(() => {
    if (anchorReviewId) setMarkedId(anchorReviewId)
  }, [anchorReviewId])

  /** ⛔⛔ A CALLBACK REF, NOT A FRAME GUESS. The anchored row does not exist
   *  until the history section has been told to open and React has committed
   *  that render, so scrolling on a `requestAnimationFrame` from the effect
   *  below was a bet on ordering — and it lost: the ref was still null. This
   *  fires the instant the element is actually attached, which is the only
   *  moment the scroll can mean anything. Guarded so a re-render of the same
   *  anchor does not yank the member's scroll position back. */
  const anchorRowRef = useCallback((el) => {
    if (!el || !markedId) return
    if (anchorScrolledRef.current === markedId) return
    anchorScrolledRef.current = markedId
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [markedId])

  const counts = useMemo(() => ({
    supports: evidence.filter((e) => e.stance === 'supports').length,
    opposes: evidence.filter((e) => e.stance === 'opposes').length,
  }), [evidence])

  // Resume the member's own work if a draft already exists.
  useEffect(() => {
    if (!open || !draft) return
    reviewIdRef.current = draft.id
    setMemberNote((v) => v || draft.memberNote || '')
    setOutcome((v) => v || draft.outcome || null)
    setNextReviewAt((v) => v || draft.nextReviewAt || '')
  }, [open, draft])

  const start = async () => {
    setError(null)
    setOpen(true)
    try {
      const r = await fetch(`/api/j2/notes/${noteId}/reviews`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'manual' }),
      })
      if (!r.ok) throw new Error('')
      reviewIdRef.current = (await r.json()).review.id
      await refresh()
    } catch (e) {
      setError(plainReason(e, 'The review did not open, so nothing you write here would be kept. Close it and try again.'))
    }
  }

  // ⛔ §34 — the member's writing must survive a closed modal, a route change
  // or a failed request. Autosaved to the DRAFT, which can never become a
  // completed review on its own.
  useEffect(() => {
    if (!open || !reviewIdRef.current) return undefined
    const t = setTimeout(() => {
      fetch(`/api/j2/reviews/${reviewIdRef.current}`, {
        method: 'PATCH', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberNote, outcome, nextReviewAt: nextReviewAt || null }),
      }).catch(() => {})
    }, 800)
    return () => clearTimeout(t)
  }, [open, memberNote, outcome, nextReviewAt])

  const close = () => {
    setOpen(false)
    setError(null)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }

  const complete = async () => {
    if (!outcome || !reviewIdRef.current) return
    setSaving(true)
    setError(null)
    try {
      const r = await fetch(`/api/j2/reviews/${reviewIdRef.current}/complete`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberNote, outcome, nextReviewAt: nextReviewAt || null }),
      })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || '')
      // ⛔⛔ ONE LIVE AUTHORITY FOR "WHEN IS THIS DUE" (§14/§36). The review row
      // records what the member chose AT THAT REVIEW — a historical fact that
      // must never be edited afterwards. The SCHEDULE the queue reads is the
      // thesis's own `builtin:review_date`, which Research Home has surfaced
      // since Wave H. Those are different facts (a record vs a state), not two
      // copies of one — and keeping the schedule where it already lives is why
      // Wave O adds no second scheduling store.
      // ⭐ Written through the CANONICAL note-update path, so it produces a
      // version and a changelog entry exactly like any other property change.
      // The server's `complete` deliberately does none of this: a review
      // service that could write note properties is one refactor away from
      // writing a thesis status (§4/§9).
      if (nextReviewAt) {
        await fetch(`/api/j2/notes/${noteId}`, {
          method: 'PUT', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ properties: { 'builtin:review_date': nextReviewAt } }),
        })
          // ⛔⛔ A PROPERTY WRITE IS A DOOR. It goes through `update_note` and
          // moves the note's revision; unlanded, the member's next offline
          // drain reads it as somebody else's write and forks the thesis note.
          .then(async (r) => (r.ok ? settleNoteWrite(noteId, r) : null))
          .catch(() => {})
      }
      setAnnouncement(`Review completed: ${OUTCOMES.find((o) => o.id === outcome)?.label}.`)
      setMemberNote(''); setOutcome(null); setNextReviewAt('')
      reviewIdRef.current = null
      await refresh()
      close()
    } catch (e) {
      setError(plainReason(e, 'That did not save. Your words are still here: try again.'))
    } finally {
      setSaving(false)
    }
  }

  const last = completed[0] || null

  // ⛔⛔ CONSUMED ONCE THE ANSWER IS KNOWN, NOT ONCE THE COMPONENT MOUNTS.
  // Acting while the request is still in flight would clear the deep link
  // against an empty list and land the member at the top of the note with the
  // param already gone — a failure that looks identical to the feature never
  // having been built. `isLoading` is the gate; after that, a review that is
  // genuinely no longer here consumes the anchor too, because retrying it on
  // every render would loop.
  useEffect(() => {
    if (!anchorReviewId || isLoading) return
    if (anchorDoneRef.current === anchorReviewId) return
    anchorDoneRef.current = anchorReviewId
    const found = completed.find((r) => r.id === anchorReviewId)
    if (found) {
      setAnnouncement(`Showing your review from ${fmtDate(found.completedAt) || 'this thesis'}.`)
    }
    onAnchorConsumed?.()
  }, [anchorReviewId, isLoading, completed, onAnchorConsumed])

  const chosen = OUTCOMES.find((o) => o.id === outcome)
  return (
    <div className={rows.row} data-export-exclude>
      <div className="sr-only" role="status" aria-live="polite"
           aria-label="Review status">{announcement}</div>
      <span className={rows.label}>Reviews</span>
      <div className={styles.cell}>
        {/* "Not reviewed yet" only once the reviews have been read and there are none. */}
        {!last && unread ? <LoadFailed compact what="your reviews of this thesis" error={unread} onRetry={refresh} /> : (
          <span className={rows.text}>
            {last
              ? `Last reviewed ${fmtDate(last.completedAt)}: ${OUTCOMES.find((o) => o.id === last.outcome)?.label || last.outcome}`
              : isLoading ? '' : 'Not reviewed yet'}
          </span>
        )}
        {!open && (
          <button type="button" ref={triggerRef} className={rows.ghostBtn} onClick={start}>Review thesis</button>
        )}
        {completed.length > 0 && (
          <RowFold label="Review history" openSignal={markedId}>
            <ul className={styles.history}>
              {completed.map((r) => (
                /* ⛔ aria-current IS the mark, not a test hook: this row is
                   literally the one the member was navigated to, and a colour
                   cue alone says nothing to a screen reader — the reader most
                   likely to have lost their place after a jump. */
                <li key={r.id}
                    ref={r.id === markedId ? anchorRowRef : null}
                    aria-current={r.id === markedId ? 'true' : undefined}
                    className={r.id === markedId ? styles.marked : undefined}>
                  <span className={styles.when}>{fmtDate(r.completedAt)}</span>
                  <span>{OUTCOMES.find((o) => o.id === r.outcome)?.label || r.outcome}</span>
                  {/* ⛔ §26 — labelled as the member's own writing, never shown
                      as though it were a source. */}
                  {r.memberNote && <span className={styles.words}>“{r.memberNote}”</span>}
                </li>
              ))}
            </ul>
          </RowFold>
        )}
      </div>

      {open && (
        <div className={rows.form} role="group" aria-label="Thesis review">
          {/* WHAT AM I REVIEWING — evidence state first, because it is the
              thing the member is being asked to weigh. */}
          <p className={styles.counts}>
            <span>{counts.supports} supporting</span>
            <span>{counts.opposes} opposing</span>
          </p>
          <SinceLastReview attention={attention} />

          <label className={styles.question} htmlFor={`review-note-${noteId}`}>Your assessment</label>
          <textarea
            id={`review-note-${noteId}`}
            className={styles.textarea}
            rows={4}
            value={memberNote}
            onChange={(e) => setMemberNote(e.target.value)}
            placeholder="What do you make of it now?"
          />

          <div className={rows.row}>
            <span className={rows.label}>Your decision</span>
            <span className={rows.control}>
              <ChoiceMenu ariaLabel="Your decision" value={outcome || ''} onChange={setOutcome}
                options={[...(outcome ? [] : [{ value: '', label: 'Choose…', disabled: true }]), ...OUTCOMES.map((o) => ({ value: o.id, label: o.label }))]} />
              {chosen && <span className={styles.hint}>{chosen.hint}</span>}
            </span>
          </div>
          <div className={rows.row}>
            <label className={rows.label} htmlFor={`review-next-${noteId}`}>Next review</label>
            <span className={rows.control}>
              <input
                id={`review-next-${noteId}`}
                type="date"
                className={`${rows.field} ${styles.date}`}
                value={nextReviewAt}
                onChange={(e) => setNextReviewAt(e.target.value)}
              />
            </span>
          </div>

          {/* ⛔ §33 — say what completing does, and what it does NOT do. A
              member should never discover afterwards that the thesis was or
              was not touched. */}
          <p className={styles.hint}>
            Completing records your decision and your words in the review history. It does not change the thesis itself.
            {nextReviewAt && ' It also sets this thesis’s Review date, so it appears on your Daily brief when it comes due.'}
          </p>

          {error && <div className={rows.error} role="alert">{error}</div>}

          <div className={rows.formActions}>
            <button type="button" className={rows.mainBtn}
                    onClick={complete} disabled={!outcome || saving}>
              {saving ? 'Completing…' : 'Complete review'}
            </button>
            {/* The words are kept in the draft: opening the review again brings them back. */}
            <button type="button" className={rows.ghostBtn} onClick={close}>Finish later</button>
          </div>
        </div>
      )}
    </div>
  )
}
