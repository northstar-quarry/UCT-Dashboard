import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useSWRConfig } from 'swr'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import {
  AI_ACTIONS_EXAMPLES, applyApproved, describeApply, describeUndo, groupChangesByNote,
  planAiChanges, undoAiChangeSet,
} from '../../lib/aiActions'
import plainReason from '../../lib/plainReason'
import { MainButton, PlainButton } from '../formParts'
import f from '../formParts.module.css'
import { isNotebookKey } from './onboarding/sampleNotebook'
import RowFold from './RowFold'
import styles from './AiActionsPanel.module.css'

/**
 * "Change notes" in the Notebook's AI window (NotebookAiPanel.jsx).
 *
 * request → PLAN (nothing written) → REVIEW (every change, grouped by note,
 * before → after, a checkbox each, all checked) → APPLY N (note by note, with
 * progress; failures listed) → UNDO all of it in one click.
 *
 * ⛔ Hidden entirely while `notebook_ai_actions_enabled` is off.
 * ⛔ Keyboard: every step is a native control in tab order — the request
 *    (Ctrl/⌘+Enter plans), each checkbox (Space), Apply, Undo; focus moves to
 *    each new step's heading so a screen reader hears where it is.
 */
export default function AiActionsBox(props) {
  if (notebookFlag('notebook_ai_actions_enabled') !== true) return null
  return <AiActionsPanel {...props} />
}

const STATUS_WORDS = {
  conflict: 'Not applied',
  failed: 'Not applied',
  held: 'Held back',
  skipped: 'Not applied',
  unchanged: 'Already that way',
  undo_refused: 'Left as it is',
  undo_failed: 'Left as it is',
}

const many = (n) => `${n} ${n === 1 ? 'change' : 'changes'}`
/** What was done, without the words that point at the list: it stands right under them. */
const outcome = (sentence) => sentence.replace(' — listed below', '')

export function AiActionsPanel({ blockedNoteIds = null }) {
  const { mutate } = useSWRConfig()
  const ids = useId()
  const [request, setRequest] = useState('')
  const [phase, setPhase] = useState('idle') // idle | planning | review | applying | done | undoing | undone
  const [error, setError] = useState('')
  const [changeSet, setChangeSet] = useState(null)
  const [checked, setChecked] = useState(() => new Set())
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [applyResults, setApplyResults] = useState([])
  const [undoBody, setUndoBody] = useState(null)
  const headingRef = useRef(null)
  const requestRef = useRef(null)

  const groups = useMemo(() => groupChangesByNote(changeSet?.changes || []), [changeSet])
  const byId = useMemo(() => new Map((changeSet?.changes || []).map((c) => [c.id, c])), [changeSet])

  useEffect(() => {
    if (['review', 'done', 'undone'].includes(phase)) headingRef.current?.focus()
  }, [phase])
  // Back at the request, from a later step.
  const goingBack = useRef(false)
  useEffect(() => { if (phase === 'idle' && goingBack.current) { goingBack.current = false; requestRef.current?.focus() } }, [phase])

  const reset = () => {
    goingBack.current = true
    setPhase('idle'); setChangeSet(null); setChecked(new Set()); setError('')
    setApplyResults([]); setUndoBody(null); setProgress({ done: 0, total: 0 })
  }

  const plan = async (e) => {
    e?.preventDefault?.()
    if (phase === 'planning' || !request.trim()) {
      if (!request.trim()) { setError('Say what to change first.'); requestRef.current?.focus() }
      return
    }
    setError('')
    setPhase('planning')
    try {
      const cs = await planAiChanges(request.trim())
      setChangeSet(cs)
      setChecked(new Set((cs.changes || []).map((c) => c.id)))
      setPhase('review')
    } catch (err) {
      setError(plainReason(err, "Couldn't plan that. Nothing was changed. Try again."))
      setPhase('idle')
    }
  }

  const toggle = (id) => setChecked((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  const apply = async () => {
    if (!changeSet || !checked.size) return
    setPhase('applying')
    setError('')
    const out = await applyApproved({
      changeSet, approvedIds: [...checked], blockedNoteIds, onProgress: setProgress,
    })
    setChangeSet(out.changeSet || changeSet)
    setApplyResults(out.results)
    setPhase('done')
    mutate(isNotebookKey)
  }

  const undo = async () => {
    if (!changeSet) return
    setPhase('undoing')
    setError('')
    try {
      const body = await undoAiChangeSet(changeSet.id)
      setUndoBody(body)
      if (body.changeSet) setChangeSet(body.changeSet)
      setPhase('undone')
      mutate(isNotebookKey)
    } catch (err) {
      setError(plainReason(err, "Couldn't undo that. Nothing was changed. Try again."))
      setPhase('done')
    }
  }

  const onRequestKey = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) plan(e)
  }

  // Fin-ai K4: a plan with NO changes is not a review. It is a plain message: the model's own explanation (or the product's
  // sentence when it gave none), whatever the plan skipped, and the way back to the request, which is kept.
  const emptyPlan = Boolean(changeSet) && (changeSet.changes || []).length === 0
  const skippedList = changeSet?.skipped?.length > 0 ? (
    <div className={styles.skipped}>
      <RowFold label={`${changeSet.skippedCount || changeSet.skipped.length} skipped`}>
        <ul className={styles.lines} aria-label="Skipped changes">
          {changeSet.skipped.map((s, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <li key={i}>{s.noteTitle ? <strong>{s.noteTitle}: </strong> : null}{s.reason}</li>
          ))}
        </ul>
      </RowFold>
    </div>
  ) : null

  const appliedCount = applyResults.filter((r) => r.status === 'applied').length
  const notApplied = applyResults.filter((r) => r.status !== 'applied')
  const undoLeft = (undoBody?.results || []).filter((r) => r.status !== 'undone')

  /** What was not done, change by change, with the reason. */
  const leftList = (list, label) => (
    <ul className={styles.lines} aria-label={label}>
      {list.map((r) => {
        const c = byId.get(r.id)
        const said = STATUS_WORDS[r.status] && phase !== 'undone' ? `${STATUS_WORDS[r.status]}. ` : ''
        return <li key={r.id}><strong>{c?.noteTitle || 'A note'}</strong>: {c?.label || 'a change'}. {said}{r.message}</li>
      })}
    </ul>
  )
  const askAgain = <PlainButton onClick={() => { reset(); setRequest('') }}>Ask for something else</PlainButton>
  const asked = changeSet && <p className={styles.asked}>You asked: “{changeSet.request}”</p>
  const heading = (words) => <h3 ref={headingRef} tabIndex={-1} className={styles.heading}>{words}</h3>

  return (
    <div className={styles.part}>
      {(phase === 'idle' || phase === 'planning') && (
        <form onSubmit={plan} className={styles.step}>
          <textarea
            ref={requestRef}
            className={f.area}
            rows={3}
            maxLength={1000}
            value={request}
            placeholder={AI_ACTIONS_EXAMPLES[0]}
            aria-label="What should Notebook do?"
            aria-describedby={`${ids}-hint`}
            onChange={(e) => setRequest(e.target.value)}
            onKeyDown={onRequestKey}
            disabled={phase === 'planning'}
          />
          <p id={`${ids}-hint`} className={styles.asked}>
            It can add or take off a tag, set a property, move a note to a folder, add something at the end of a note, or make a new
            note. It never deletes or rewrites.
          </p>
          <div className={styles.row}>
            <MainButton type="submit" disabled={phase === 'planning'} title="Ctrl+Enter">
              {phase === 'planning' ? 'Planning…' : 'Plan changes'}
            </MainButton>
          </div>
          <span role="status" className="sr-only">{phase === 'planning' ? 'Planning. Nothing is changed until you approve it.' : ''}</span>
        </form>
      )}

      {error && <p role="alert" className={styles.error}>{error}</p>}

      {phase === 'review' && changeSet && emptyPlan && (
        <div className={styles.step}>
          {heading('Nothing to change')}
          {asked}
          <p role="status">{changeSet.summary || 'Notebook found nothing to change for that request.'}</p>
          {skippedList}
          <div className={styles.row}><MainButton onClick={reset}>Change the request</MainButton></div>
        </div>
      )}

      {(phase === 'review' || phase === 'applying') && changeSet && !emptyPlan && (
        <div className={styles.step}>
          {heading(`Review ${many(changeSet.changes.length)}`)}
          {asked}
          {changeSet.summary && <p>{changeSet.summary}</p>}
          {changeSet.capped && (
            <p role="note">
              A plan holds {changeSet.capped.limit} changes at most: {changeSet.capped.dropped} more
              {changeSet.capped.dropped === 1 ? ' was' : ' were'} left out.
            </p>
          )}
          <div>
            {groups.map((g) => (
              <fieldset key={g.key} className={styles.group} disabled={phase === 'applying'}>
                <legend className={styles.legend}>{g.noteTitle}{g.isNew ? ' (new note)' : ''}</legend>
                <ul className={styles.changes}>
                  {g.changes.map((c) => {
                    const said = [['Before', c.before], ['After', c.after === g.noteTitle ? '' : c.after]].filter(([, words]) => words)
                    return (
                      <li key={c.id}>
                        <label className={`${f.tick} ${styles.change}`}>
                          <input
                            type="checkbox"
                            checked={checked.has(c.id)}
                            onChange={() => toggle(c.id)}
                            aria-labelledby={`${ids}-l-${c.id}`}
                            aria-describedby={said.length ? `${ids}-d-${c.id}` : undefined}
                          />
                          <span className={f.tickWords}>
                            <span id={`${ids}-l-${c.id}`}>{c.label}</span>
                            {said.length > 0 && (
                              <small id={`${ids}-d-${c.id}`} className={styles.diff}>
                                {/* a real space between them, so a screen reader hears "…print. After:" not "printAfter:" */}
                                {said.map(([key, words], i) => (
                                  <Fragment key={key}>{i > 0 && ' '}<span data-after={key === 'After' || undefined}><i>{key}:</i> {words}</span></Fragment>
                                ))}
                              </small>
                            )}
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              </fieldset>
            ))}
          </div>
          {skippedList}
          {phase === 'applying' ? (
            <div className={styles.working}>
              <progress className={styles.progress} max={progress.total || 1} value={progress.done} aria-label="Applying changes" />
              <span role="status">Applying… {progress.done} of {progress.total} {progress.total === 1 ? 'note' : 'notes'}</span>
            </div>
          ) : (
            <div className={styles.row}>
              <PlainButton onClick={reset}>Discard</PlainButton>
              <MainButton onClick={apply} disabled={!checked.size}>Apply {many(checked.size)}</MainButton>
            </div>
          )}
        </div>
      )}

      {(phase === 'done' || phase === 'undoing') && changeSet && (
        <div className={styles.step}>
          {heading(outcome(describeApply(applyResults)))}
          {asked}
          {notApplied.length > 0 && leftList(notApplied, 'Changes that were not applied')}
          <div className={styles.row}>
            {appliedCount > 0 && (
              <PlainButton onClick={undo} disabled={phase === 'undoing'}>{phase === 'undoing' ? 'Undoing…' : 'Undo'}</PlainButton>
            )}
            {askAgain}
          </div>
        </div>
      )}

      {phase === 'undone' && (
        <div className={styles.step}>
          {heading(outcome(describeUndo(undoBody)))}
          {undoLeft.length > 0 && leftList(undoLeft, 'Changes that were left as they are')}
          <div className={styles.row}>{askAgain}</div>
        </div>
      )}
    </div>
  )
}
