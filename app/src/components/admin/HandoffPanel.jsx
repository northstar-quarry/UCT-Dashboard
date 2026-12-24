/**
 * The developers' hand-off in the admin conversation drawer (Release 5): from a report to a fix to "it's fixed".
 *
 * It sits under "What was sent" and above the thread, and prints the view the server built for this report
 * (`handoff`, the admin thread's own field): the browser composes nothing about a report. By state:
 *
 *   none, off   "Send to developers". Pressed, it opens a note in place. Whose words go is said BEFORE the tap: a
 *               member's words go only when that member has agreed to AI features (a coding session is an AI). When
 *               they are withheld the note is all the developers get, so it is required: Send stays aria-disabled
 *               until one is written, and a press without one says so.
 *   queued      the steps, and "Take back"
 *   picked      the same
 *   merged      the steps, and the pull request and commit
 *   live        "Fixed and live": the ready line (the server's, never one built here) with "Tell the reporter" and
 *               "Edit first"; on the owner's own report "Close as fixed", because there is nobody to tell
 *   told        when the reporter was told; and, if the report is open again, "Send to developers again"
 *
 * Nothing here sends anything to a member except the owner's own tap on "Tell the reporter", which posts the reply
 * route the drawer's composer posts. Buttons are aria-disabled (never natively disabled) while a call is out, so
 * focus stays where it is; after a tap that worked, focus moves to the panel itself, which stays on screen while its
 * buttons change. Every result is said in one status line.
 *
 * props: ticketId, handoff (the view, or null), onChanged() (after a tap that worked: the drawer and the list
 * reload), onUseLine(text, { outcome, onlyIfEmpty }) (hand a line to the drawer's reply box).
 */
import { useEffect, useId, useRef, useState } from 'react'
import UIcon from '../ui/UIcon'
import Textarea from '../ui/Textarea'
import { timeAgo } from '../../lib/serverTime'
import {
  CANCEL, CLOSE_SELF, EDIT_FIRST, FAILED, FIXED_AND_LIVE, NOTE_COUNT_FROM, NOTE_HINT, NOTE_LABEL, NOTE_LABEL_OPTIONAL,
  NOTE_MAX, NOTE_NEEDED, NOTE_PLACEHOLDER, OPEN_AGAIN_OWN, PREFILL, SAID, SEND, SEND_AGAIN, STATE_LINE, TAKE_BACK, TELL,
  TELL_HINT, WHAT_IS_SENT, WHAT_IS_SENT_WITHHELD, WROTE_BACK, byHandLine, fixDetail, noteCount, stepsOf, toldLine,
  wordsLine,
} from './handoffCopy'
import s from './HandoffPanel.module.css'

const WITH_STEPS = new Set(['queued', 'picked', 'merged', 'live', 'told'])
const KNOWN = new Set(['none', 'off', ...WITH_STEPS])
// The refusals that carry a sentence for the owner: a state that does not allow the call (409), and on "Send to
// developers" a note that is missing or too long (400).
const SAYS_WHY = [409]
const SEND_SAYS_WHY = [409, 400]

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
    const said = await r.json().catch(() => null)
    if (typeof said?.detail === 'string' && said.detail.trim()) refused.sentence = said.detail.trim()
  }
  throw refused
}

/** The steps strip: an ordered list, each reached step with how long ago, the one it stands on marked as current. */
function Steps({ steps, state }) {
  const now = steps.findIndex(st => st.key === state)
  return (
    <ol className={s.steps} aria-label="Steps">
      {steps.map((st, i) => (
        <li key={st.key} className={`${s.step} ${i === now ? s.stepNow : i < now ? s.stepDone : ''}`}
          aria-current={i === now ? 'step' : undefined} data-step={st.key}>
          <span className={s.stepLabel}>{st.label}</span>
          <span className={s.stepAt}>{st.at ? timeAgo(st.at) : ''}</span>
        </li>
      ))}
    </ol>
  )
}

export default function HandoffPanel({ ticketId, handoff, onChanged, onUseLine }) {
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
  const words = offersSend ? wordsLine(handoff) : ''
  const noteMissing = noteRequired && !note.trim()

  /** One tap that talks to the server. `then` runs after it worked, before the drawer reloads. */
  async function run(doCall, saidAfter, then) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSaid({ text: '', bad: false })
    let worked = false
    try { await doCall(); worked = true } catch (refused) {
      if (aliveRef.current) setSaid({ text: refused?.sentence || FAILED, bad: true })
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
      // His own report has nobody to write to: no prefill.
      () => { if (!own) onUseLineRef.current?.(PREFILL, { onlyIfEmpty: true }) })
  }
  const takeBack = () => run(() => call(`/api/auth/admin/tickets/${ticketId}/handoff`, 'DELETE'), SAID.takenBack)
  // The line is the server's. With none there is nothing to tell the reporter, and an empty reply would close the
  // report without telling anybody.
  const tell = () => { if (line) run(() => call(`/api/auth/admin/tickets/${ticketId}/reply`, 'POST', { message: line, outcome: 'fixed' }), SAID.told) }
  const closeSelf = () => run(() => call(`/api/auth/admin/tickets/${ticketId}/reply`, 'POST', { message: '', outcome: 'fixed' }), SAID.closed)
  const editFirst = () => { if (!busyRef.current && line) onUseLineRef.current?.(line, { outcome: 'fixed' }) }
  const openNote = () => { if (!busyRef.current) { setSaid({ text: '', bad: false }); setOpenFor(formKey) } }
  const cancel = () => { if (!busyRef.current) { backToOpener.current = true; setSaid({ text: '', bad: false }); setOpenFor(null) } }
  const off = busy ? 'true' : undefined

  return (
    <section ref={panelRef} tabIndex={-1} className={s.panel} aria-label="Developers" aria-busy={busy || undefined}
      data-handoff-panel={state}>
      {state === 'live' && (
        <h3 className={s.heading}><UIcon name="check" size={14} gold={false} /> {FIXED_AND_LIVE}</h3>
      )}
      {steps.length > 0 && <Steps steps={steps} state={state} />}
      {STATE_LINE[state] && <p className={s.line}>{STATE_LINE[state]}</p>}
      {detail && <p className={s.detail}>{detail}</p>}
      {byHand && <p className={s.detail}>{byHand}</p>}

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
      {state === 'live' && can.close_self === true && (
        <div className={s.buttons}>
          <button type="button" className={s.btnPrimary} aria-disabled={off} onClick={closeSelf}>{CLOSE_SELF}</button>
        </div>
      )}

      {state === 'told' && <p className={s.line}>{toldLine(own, steps.find(st => st.key === 'told')?.at)}</p>}
      {again && offersSend && <p className={s.line}>{own ? OPEN_AGAIN_OWN : WROTE_BACK}</p>}

      {offersSend && (
        <>
          {words && <p className={withheld ? s.wordsWithheld : s.words} data-member-words={handoff.member_words || ''}>{words}</p>}
          {open ? (
            <div className={s.form}>
              <label htmlFor={noteId} className={s.label}>{noteRequired ? NOTE_LABEL : NOTE_LABEL_OPTIONAL}</label>
              <Textarea id={noteId} ref={noteRef} className={s.note} rows={3} maxLength={NOTE_MAX} value={note}
                placeholder={NOTE_PLACEHOLDER} aria-describedby={hintId} aria-required={noteRequired || undefined}
                onChange={e => { setNote(e.target.value); if (said.bad) setSaid({ text: '', bad: false }) }} />
              <div className={s.under}>
                <span id={hintId} className={s.small}>{NOTE_HINT}</span>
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
  )
}
