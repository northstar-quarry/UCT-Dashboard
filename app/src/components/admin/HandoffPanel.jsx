/**
 * The developers' hand-off in the admin conversation drawer (Release 5): from a report to a fix to "it's fixed".
 *
 * It sits under "What was sent" and above the thread, and prints the view the server built for this report
 * (`handoff`, the admin thread's own field): the browser composes nothing about a report. By state:
 *
 *   none, off   "Send to developers". Pressed, it opens a note in place. Whose words go is said BEFORE the tap, in
 *               the server's own sentence. When they are withheld the note is all the developers get, so it is
 *               required: Send stays aria-disabled until one is written, and a press without one says so. The note
 *               must be the owner's own words: a hint says so, and the server refuses one that repeats the member
 *               (its sentence is shown).
 *   queued      the steps, and "Take back"
 *   picked      the same
 *   merged      the steps, and the pull request and commit
 *   live        "Fixed and live": the ready line (the server's, never one built here) with "Tell the reporter" and
 *               "Edit first", and "Already told them" (marks it told, sends nothing); on the owner's own report
 *               "Close as fixed", because there is nobody to tell
 *   told        when the reporter was told; and, if the report is open again, "Send to developers again"
 *
 * Whose words go is said in EVERY state, because it can change after sending (a member withdraws, or asks to delete
 * their account): the server's words line, its line for a brief that now holds nothing ("take it back, then send it
 * again with a note"), and, above the block, its line for a member who asked to delete their account.
 *
 * A step is done only when the server stamped it. An earlier step with no stamp reads "skipped", in grey.
 *
 * Nothing here sends anything to a member except the owner's own tap on "Tell the reporter", which posts the reply
 * route the drawer's composer posts, with the hand-off's round: pressed twice, the server answers the second press
 * with the result of the first. Buttons are aria-disabled (never natively disabled) while a call is out, so focus
 * stays where it is; after a tap that worked, focus moves to the panel itself, which stays on screen while its
 * buttons change. Every result is said in one status line.
 *
 * props: ticketId, handoff (the view, or null), kind (the report's kind: an idea gets its own holding reply),
 * onChanged() (after a tap that worked: the drawer and the list reload), onUseLine(text, { outcome, onlyIfEmpty })
 * (hand a line to the drawer's reply box; false when the box could not take it).
 */
import { useEffect, useId, useRef, useState } from 'react'
import UIcon from '../ui/UIcon'
import Textarea from '../ui/Textarea'
import { timeAgo } from '../../lib/serverTime'
import {
  ALREADY_TOLD, ALREADY_TOLD_HINT, CANCEL, CLOSE_SELF, EDIT_FIRST, EDIT_FIRST_NOTE_OPEN, FAILED, FIXED_AND_LIVE,
  NOTE_COUNT_FROM, NOTE_HINT, NOTE_HINT_WITHHELD, NOTE_LABEL, NOTE_LABEL_OPTIONAL, NOTE_MAX, NOTE_NEEDED,
  NOTE_PLACEHOLDER, SAID, SEND, SEND_AGAIN, SKIPPED, STATE_LINE, TAKE_BACK, TELL, TELL_HINT, WHAT_IS_SENT,
  WHAT_IS_SENT_WITHHELD, againLine, byHandLine, fixDetail, noteCount, prefillFor, stepState, stepsOf, toldLine,
  wordsLine,
} from './handoffCopy'
import s from './HandoffPanel.module.css'
import { failureDetail } from '../../lib/responseBody'

const WITH_STEPS = new Set(['queued', 'picked', 'merged', 'live', 'told'])
const KNOWN = new Set(['none', 'off', ...WITH_STEPS])
// The refusals that carry a sentence for the owner: a state that does not allow the call (409), and on "Send to
// developers" a note that is missing, too long, or repeats what the member wrote (400).
const SAYS_WHY = [409]
const SEND_SAYS_WHY = [409, 400]
const MEMBER_WROTE_AGAIN = 'member_wrote_again'
export const WROTE_AGAIN_FIRST = 'They wrote again. Read their new message first, then press this again.'

/** One call. A refusal that carries a sentence throws it as `sentence`; anything else that is not a 2xx just throws. */
async function call(url, method, body, saysWhy = SAYS_WHY) {
  const r = await fetch(url, {
    method,
    credentials: 'same-origin',
    ...(body === undefined ? null : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (r.ok) return r.json().catch(() => ({}))
  const refused = new Error(String(r.status))
  if (saysWhy.includes(r.status)) {
    const said = await failureDetail(r)
    // The member wrote after the newest message this drawer shows: nothing was closed. Said in words, not as the
    // server's code, and the conversation is read again so their message is on screen.
    if (r.status === 409 && said && said.trim() === MEMBER_WROTE_AGAIN) {
      refused.sentence = WROTE_AGAIN_FIRST
      refused.wroteAgain = true
    } else if (said && said.trim()) refused.sentence = said.trim()
  }
  throw refused
}

const STEP_CLASS = { now: s.stepNow, done: s.stepDone, skipped: s.stepSkipped, ahead: '' }

/** The steps strip: an ordered list, the one it stands on marked as current. A step is done only when the server
 *  stamped it (then it says how long ago); an earlier step with no stamp did not happen, and reads "skipped". */
function Steps({ steps, state }) {
  const now = steps.findIndex(st => st.key === state)
  return (
    <ol className={s.steps} aria-label="Steps">
      {steps.map((st, i) => {
        const stands = stepState(i, now, st.at)
        return (
          <li key={st.key} className={`${s.step} ${STEP_CLASS[stands]}`}
            aria-current={stands === 'now' ? 'step' : undefined} data-step={st.key} data-step-state={stands}>
            <span className={s.stepLabel}>{st.label}</span>
            <span className={s.stepAt}>{stands === 'skipped' ? SKIPPED : stands !== 'ahead' && st.at ? timeAgo(st.at) : ''}</span>
          </li>
        )
      })}
    </ol>
  )
}

export default function HandoffPanel({ ticketId, handoff, kind, onChanged, onUseLine, seenMessageId = null }) {
  const state = handoff && typeof handoff === 'object' && KNOWN.has(handoff.state) ? handoff.state : null
  const can = state && handoff.can && typeof handoff.can === 'object' ? handoff.can : {}
  const again = state === 'told'
  // "Send to developers" is offered where the report is not with them: never sent, taken back, or told and open again.
  const offersSend = can.send === true && (state === 'none' || state === 'off' || again)
  // The note form is open for the state it was opened in: a hand-off that moves under it (another admin, the tool)
  // closes it, and it does not come back open by itself.
  const formKey = state ? `${state}:${handoff.round ?? ''}` : ''
  const [openFor, setOpenFor] = useState(null)
  const open = offersSend && openFor === formKey
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)             // a call is out
  const [said, setSaid] = useState({ text: '', bad: false })
  const busyRef = useRef(false)                       // the same, readable inside the press that set it
  const panelRef = useRef(null)
  const noteRef = useRef(null)
  const openerRef = useRef(null)
  const backToOpener = useRef(false)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  // The latest props, for a call that answers after a re-render.
  const onChangedRef = useRef(onChanged)
  const onUseLineRef = useRef(onUseLine)
  useEffect(() => { onChangedRef.current = onChanged; onUseLineRef.current = onUseLine }, [onChanged, onUseLine])
  const id = useId()
  const noteId = `${id}-note`
  const hintId = `${id}-hint`
  const lineId = `${id}-line`
  const tellHintId = `${id}-tell`
  const toldHintId = `${id}-told`

  // Opening the note puts the cursor in it; Cancel puts focus back on the button that opened it.
  useEffect(() => {
    if (open) noteRef.current?.focus()
    else if (backToOpener.current) { backToOpener.current = false; openerRef.current?.focus() }
  }, [open])

  if (!state) return null
  const own = handoff.self === true
  const withheld = !own && handoff.member_words === 'withheld'
  const noteRequired = handoff.note_required === true
  const line = typeof handoff.fixed_line === 'string' ? handoff.fixed_line.trim() : ''
  const steps = WITH_STEPS.has(state) ? stepsOf(handoff) : []
  const detail = state === 'merged' || state === 'live' ? fixDetail(handoff.pr, handoff.commit) : ''
  const byHand = state === 'live' ? byHandLine(handoff.live_how, handoff.live_why) : ''
  // Said in every state: what the developers can read NOW. It changes when a member withdraws after sending.
  const words = wordsLine(handoff)
  const lineOf = (key) => (typeof handoff[key] === 'string' ? handoff[key].trim() : '')
  const deletion = lineOf('deletion_line')
  const noteGone = state === 'queued' || state === 'picked' ? lineOf('note_gone_line') : ''
  const openAgain = again && offersSend ? againLine(handoff) : ''
  const round = Number.isInteger(handoff.round) ? handoff.round : undefined
  const noteMissing = noteRequired && !note.trim()
  // Bright only where it asks something of him: before a send, when their words are withheld and a note is needed.
  const wordsP = words && (
    <p className={withheld && offersSend ? s.wordsWithheld : s.words} data-member-words={handoff.member_words || ''}>{words}</p>
  )

  /** One tap that talks to the server. `then` runs after it worked, before the drawer reloads. */
  async function run(doCall, saidAfter, then) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSaid({ text: '', bad: false })
    let worked = false
    try { await doCall(); worked = true } catch (refused) {
      if (aliveRef.current) setSaid({ text: refused?.sentence || FAILED, bad: true })
      if (refused?.wroteAgain) { try { await onChangedRef.current?.() } catch { /* the drawer says a failed reload */ } }
    }
    if (worked && aliveRef.current) {
      setSaid({ text: saidAfter, bad: false })
      setOpenFor(null)
      setNote('')
      // The button that was pressed is about to change or go: focus stays on the panel, which does not.
      panelRef.current?.focus()
      then?.()
      try { await onChangedRef.current?.() } catch { /* a reload that failed is the drawer's to say */ }
    }
    busyRef.current = false
    if (aliveRef.current) setBusy(false)
  }

  function send() {
    if (busyRef.current) return
    const text = note.trim()
    if (noteRequired && !text) {
      setSaid({ text: NOTE_NEEDED, bad: true })
      noteRef.current?.focus()
      return
    }
    run(() => call(`/api/auth/admin/tickets/${ticketId}/handoff`, 'POST', { note: text }, SEND_SAYS_WHY), SAID.sent,
      // His own report has nobody to write to: no prefill. An idea gets its own holding reply.
      () => { if (!own) onUseLineRef.current?.(prefillFor(kind), { onlyIfEmpty: true }) })
  }
  // The server takes a JSON object on every one of the owner's hand-off routes, this one too.
  const takeBack = () => run(() => call(`/api/auth/admin/tickets/${ticketId}/handoff`, 'DELETE', {}), SAID.takenBack)
  // The line is the server's. With none there is nothing to tell the reporter, and an empty reply would close the
  // report without telling anybody. The round goes with it: a second press for a round already told (a double tap, a
  // retry after a slow answer) is answered with the result of the first, and nothing is sent twice.
  // Both closing taps say which message they answer (the newest one the drawer shows): the server will not close a
  // report over words the member wrote after it. An older server ignores the field.
  const seen = seenMessageId != null ? { seen_message_id: seenMessageId } : null
  const tell = () => {
    if (line) run(() => call(`/api/auth/admin/tickets/${ticketId}/reply`, 'POST', { message: line, outcome: 'fixed', handoff_round: round, ...seen }), SAID.told)
  }
  // He told them some other way. Marks the hand-off told. Sends nothing, and leaves the report as it is.
  const markTold = () => run(() => call(`/api/auth/admin/tickets/${ticketId}/handoff/told`, 'POST', { round }), SAID.markedTold)
  const closeSelf = () => run(() => call(`/api/auth/admin/tickets/${ticketId}/reply`, 'POST', { message: '', outcome: 'fixed', ...seen }), SAID.closed)
  const editFirst = () => {
    if (busyRef.current || !line) return
    // The reply box adds the line under what is typed there. It refuses when an internal note is half written.
    const took = onUseLineRef.current?.(line, { outcome: 'fixed' })
    setSaid(took === false ? { text: EDIT_FIRST_NOTE_OPEN, bad: true } : { text: '', bad: false })
  }
  const openNote = () => { if (!busyRef.current) { setSaid({ text: '', bad: false }); setOpenFor(formKey) } }
  const cancel = () => { if (!busyRef.current) { backToOpener.current = true; setSaid({ text: '', bad: false }); setOpenFor(null) } }
  const off = busy ? 'true' : undefined

  return (
    <>
    {/* Above the Developers block: it is about the member, and it is why their words are withheld. */}
    {deletion && <p className={s.deletion} data-deletion-line=""><UIcon name="info" size={13} gold={false} /> {deletion}</p>}
    <section ref={panelRef} tabIndex={-1} className={s.panel} aria-label="Developers" aria-busy={busy || undefined}
      data-handoff-panel={state}>
      {state === 'live' && (
        <h3 className={s.heading}><UIcon name="check" size={14} gold={false} /> {FIXED_AND_LIVE}</h3>
      )}
      {steps.length > 0 && <Steps steps={steps} state={state} />}
      {STATE_LINE[state] && <p className={s.line}>{STATE_LINE[state]}</p>}
      {detail && <p className={s.detail}>{detail}</p>}
      {byHand && <p className={s.detail}>{byHand}</p>}
      {/* Where nothing is being sent, whose words the developers hold is still said: it can change after sending. */}
      {!offersSend && wordsP}
      {noteGone && <p className={s.wordsWithheld} data-note-gone="">{noteGone}</p>}

      {state === 'live' && can.tell === true && line && (
        <>
          <p id={lineId} className={s.ready} data-ready-line="">{line}</p>
          <div className={s.buttons}>
            <button type="button" className={s.btnPrimary} aria-disabled={off} aria-describedby={`${lineId} ${tellHintId}`}
              onClick={tell}>{TELL}</button>
            {/* Edit first belongs to an open report: its "Close as" is what closes it as Fixed. */}
            {handoff.report_open !== false && onUseLine && (
              <button type="button" className={s.btn} aria-disabled={off} onClick={editFirst}>{EDIT_FIRST}</button>
            )}
          </div>
          <p id={tellHintId} className={s.small}>{TELL_HINT}</p>
        </>
      )}
      {state === 'live' && !own && can.mark_told === true && (
        <div className={`${s.buttons} ${s.toldRow}`}>
          <button type="button" className={s.quiet} aria-disabled={off} aria-describedby={toldHintId} onClick={markTold}>{ALREADY_TOLD}</button>
          <span id={toldHintId} className={s.small}>{ALREADY_TOLD_HINT}</span>
        </div>
      )}
      {state === 'live' && can.close_self === true && (
        <div className={s.buttons}>
          <button type="button" className={s.btnPrimary} aria-disabled={off} onClick={closeSelf}>{CLOSE_SELF}</button>
        </div>
      )}

      {state === 'told' && (
        <p className={s.line}>{toldLine(own, steps.find(st => st.key === 'told')?.at, undefined, handoff.told_how)}</p>
      )}
      {openAgain && <p className={s.line} data-again-line="">{openAgain}</p>}

      {offersSend && (
        <>
          {wordsP}
          {open ? (
            <div className={s.form}>
              <label htmlFor={noteId} className={s.label}>{noteRequired ? NOTE_LABEL : NOTE_LABEL_OPTIONAL}</label>
              <Textarea id={noteId} ref={noteRef} className={s.note} rows={3} maxLength={NOTE_MAX} value={note}
                placeholder={NOTE_PLACEHOLDER} aria-describedby={hintId} aria-required={noteRequired || undefined}
                onChange={e => { setNote(e.target.value); if (said.bad) setSaid({ text: '', bad: false }) }} />
              <div className={s.under}>
                <span id={hintId} className={s.small}>{withheld ? NOTE_HINT_WITHHELD : NOTE_HINT}</span>
                {note.length >= NOTE_COUNT_FROM && <span className={s.count}>{noteCount(note.length)}</span>}
              </div>
              <div className={s.buttons}>
                <button type="button" className={s.btnPrimary} aria-disabled={busy || noteMissing ? 'true' : undefined} onClick={send}>
                  <UIcon name="wrench" size={13} gold={false} /> {again ? SEND_AGAIN : SEND}
                </button>
                <button type="button" className={s.quiet} aria-disabled={off} onClick={cancel}>{CANCEL}</button>
              </div>
            </div>
          ) : (
            <div className={s.buttons}>
              <button ref={openerRef} type="button" className={s.btn} aria-disabled={off} onClick={openNote}>
                <UIcon name="wrench" size={13} gold={false} /> {again ? SEND_AGAIN : SEND}
              </button>
            </div>
          )}
          <p className={s.small}>{withheld ? WHAT_IS_SENT_WITHHELD : WHAT_IS_SENT}</p>
        </>
      )}

      {can.take_back === true && (state === 'queued' || state === 'picked') && (
        <div className={s.buttons}>
          <button type="button" className={s.btn} aria-disabled={off} onClick={takeBack}>{TAKE_BACK}</button>
        </div>
      )}

      {/* Always in the page, so a screen reader hears each result as it lands. */}
      <p role="status" className={`${s.said} ${said.bad ? s.saidBad : ''}`}>{said.text}</p>
    </section>
    </>
  )
}
