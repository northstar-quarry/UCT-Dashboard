// The report panel (Release 2 spec B1 to B5): "Report a problem", "Share an idea", "Ask a question", over the page
// the member is on. A lazy chunk: the host (HelpHost.jsx) and the error screen (AppErrorFallback.jsx) each load it
// on a press. It uses no router and no auth hook, so it also works when the whole app tree has fallen: navigation
// is the `onNavigate` prop, or a plain link when `standalone`.
//
// States: writing -> sending -> sent (the receipt REPLACES the form and stays until closed), or back to writing with
// one line saying why it did not send (the words are kept, and pressing Send again with the same words is the same
// report: reportDraft.js tokenFor).
//
// ⛔ FOCUS NEVER FALLS TO THE PAGE'S BODY WHILE THE PANEL IS OPEN. Send is never `disabled` (a disabled button drops
// the focus it holds, and from the body Escape is dead and Tab starts at the top of the page): it is `aria-disabled`
// and keeps focus while it sends. After a send that failed, focus goes to the text box; after one that worked, to the
// receipt's heading. The panel moves focus only when focus is already in it or nowhere: a member who has clicked back
// into the page (the card and the docked pane leave it live) keeps their place.
// ⛔ A SEND OUTLIVES THE PANEL. Closing the panel while it sends loses nothing: the send is kept in reportDraft.js, and
// the next panel to open, by any door, shows its receipt first (or the words again, with why it did not send).
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Textarea from '../ui/Textarea'
import UIcon from '../ui/UIcon'
import { SUPPORT_MESSAGE_MAX, TOO_MANY_LINE, refusalLine } from '../../lib/supportLimits'
import ReportFrame from './ReportFrame'
import useHeldPlace from './useHeldPlace'
import useKeyboardInset from './useKeyboardInset'
import useReportLayout from './useReportLayout'
import { collectReportContext, contextLine, foldRows, foldSummary, foldSummaryList } from './reportContext'
import {
  getDraft, resetDrafts, seenReceipt, sendInFlight, setDraft, startSend, tokenFor, unseenReceipt,
} from './reportDraft'
import {
  DONE_LABEL, FOLD_TITLE, KIND_COPY, NEVER_SENT_LEAD, NEVER_SENT_REST, REPLY_PROMISE, REPORTS_HREF,
  SEE_REPORTS_LABEL, SEND_FAILED, SEND_LABEL, SENDING_LABEL, SENT_WORD, TOO_SHORT, enoughToSend, isMacLike, panelKind,
  receiptHeading, receiptWords, sendHint,
} from './reportCopy'
import css from './ReportPanel.module.css'

export const REPORTS_URL = '/api/auth/reports'

/**
 * One POST of one report. Resolves { receipt } when it was sent and { line } (why not) when it was not; it never
 * throws. It touches no panel: the panel that started it may be closed when the answer comes (reportDraft startSend).
 * `created: false` in the answer is the server saying "this one I already have" (a retry after a lost answer): the
 * same report, and as true a receipt as the first.
 */
async function post(kind, message, token, context) {
  let res = null
  try {
    res = await fetch(REPORTS_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, message, token, context }),
    })
  } catch { res = null }
  if (res && res.ok) {
    let body = null
    try { body = await res.json() } catch { /* sent all the same */ }
    return { receipt: { kind, no: body?.public_no, words: receiptWords(message) } }
  }
  let line = ''
  if (res) line = res.status === 429 ? TOO_MANY_LINE : await refusalLine(res)
  return { line: line || SEND_FAILED }
}

const doc = () => (typeof document !== 'undefined' ? document : null)

/** May the panel move focus to `el`? When focus is already in the panel, or nowhere. */
function focusIsOurs(el) {
  const at = doc()?.activeElement
  if (!at || at === document.body || at === document.documentElement) return true
  const panel = el.closest('[role="dialog"]')
  return !!panel && panel.contains(at)
}

/**
 * The shortcut pressed while a panel is open and focus is elsewhere in the page: focus goes to the panel's text box
 * (or its receipt). False when there is no panel, or focus is already in it: the host then closes it (HelpHost.jsx).
 */
function takeFocus() {
  const inner = doc()?.querySelector('[data-report-form], [data-report-receipt]')
  const panel = inner?.closest('[role="dialog"]')
  if (!panel || panel.contains(document.activeElement)) return false
  const target = inner.querySelector('[data-report-text], [data-report-heading]')
  target?.focus({ preventScroll: true })
  return panel.contains(document.activeElement)
}

/** The "What we send" fold: a real disclosure (a button that says whether it is open, and the region it opens).
 *  `up`: the panel is anchored to the bottom of the screen, so the rows open ABOVE the row that was pressed and it
 *  stays under the finger. The order in the document is the same either way (the button, then what it opens). */
function WhatWeSend({ rows, up }) {
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const hold = useHeldPlace()
  const toggle = (e) => {
    hold(e.currentTarget)
    setOpen((v) => !v)
  }
  return (
    <div className={css.fold} data-open={open ? '' : undefined} data-opens={up ? 'up' : 'down'}>
      <button type="button" className={css.foldSummary} aria-expanded={open} aria-controls={regionId}
        aria-label={foldSummary(rows)} onClick={toggle}>
        <UIcon name="chevronRight" size={14} gold={false} className={css.foldChevron} />
        <span className={css.foldTitle}>{FOLD_TITLE}</span>
        {/* kept in the row while open (only hidden), so the row's height and the title's place never change */}
        <span className={css.foldList} data-hidden={open ? '' : undefined}>{foldSummaryList(rows)}</span>
      </button>
      <div id={regionId} className={css.foldRegion} hidden={!open}>
        <div className={css.foldInner}>
          <dl className={css.rows}>
            {rows.map((r) => (
              <div key={r.key} className={css.row}>
                <dt className={css.rowLabel}>{r.label}</dt>
                <dd className={css.rowValue}>
                  {r.value}
                  {r.note ? <span className={css.rowNote}>{r.note}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
          <p className={css.never}><strong>{NEVER_SENT_LEAD}</strong> {NEVER_SENT_REST}</p>
        </div>
      </div>
    </div>
  )
}

export default function ReportPanel({
  kind: asked = 'problem', prefill = '', context = null, returnTo = null, overModal = false, standalone = false,
  onNavigate, onClose,
}) {
  const kind = panelKind(asked)
  const layout = useReportLayout(overModal)
  // a card or a modal on a wide screen; a sheet where a soft keyboard can cover the bottom of the screen
  const wide = layout === 'card' || layout === 'modal'
  // anchored to the bottom of the screen: what opens in it opens upward (the docked pane hangs from the top)
  const fromBottom = layout === 'card' || layout === 'bottom-sheet'

  // Collected ONCE, as the panel opens, and frozen: what the fold shows is what Send sends.
  const [ctx] = useState(() => collectReportContext(context))
  const rows = useMemo(() => foldRows(ctx), [ctx])
  const where = contextLine(ctx)

  // What the last panel left behind (reportDraft.js): the receipt of a send that answered after it closed, shown
  // first whichever door opened this one; or this kind's send still on its way. Read without changing anything (a
  // render may run twice); the effects below take them.
  const [late] = useState(unseenReceipt)
  const [flying] = useState(() => (late ? null : sendInFlight(kind)))

  // A draft wins over a prefill: the member's own words are never overwritten.
  const [text, setText] = useState(() => getDraft(kind)?.text || (typeof prefill === 'string' ? prefill : ''))
  const [sending, setSending] = useState(!!flying)
  // why it did not send (a send that failed while the panel was closed says so when its words are opened again)
  const [problem, setProblem] = useState(() => (late || flying ? '' : getDraft(kind)?.line || ''))
  // "Write a few words first." once the words are there: its line keeps its room (nothing moves under the member's
  // typing) and says nothing, until the next Send
  const [spent, setSpent] = useState(false)
  const [receipt, setReceipt] = useState(() => (late ? { ...late, height: 0 } : null))   // { kind, no, words, height }
  const [nudge, setNudge] = useState(0)          // goes up when focus belongs back in the text box
  const textRef = useRef(null)
  const formRef = useRef(null)
  const sendRef = useRef(null)
  const headingRef = useRef(null)
  const alive = useRef(true)
  const watching = useRef(null)
  const alertId = useId()
  const hold = useHeldPlace()
  useKeyboardInset(formRef, !wide)

  // a late receipt belongs to the kind that was sent, whichever door opened this panel
  const copy = KIND_COPY[receipt ? panelKind(receipt.kind) : kind]

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => { if (late) seenReceipt(late) }, [late])

  // The panel takes focus the moment it opens, in every layout (the card and the docked pane move no focus
  // themselves): the text box, with the caret after any words already there, or the heading of a receipt it opened
  // on. Again if the layout changes under it (a rotation).
  useEffect(() => {
    const box = textRef.current
    const el = box || headingRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    if (!box) return
    try { box.setSelectionRange(box.value.length, box.value.length) } catch { /* not a text control here */ }
  }, [layout])
  // The receipt takes focus on its heading, so a screen reader says it and Tab starts at its buttons. (Send, which
  // held focus, has just left the page with the form.) A layout effect, like the next one: focus moves in the same
  // commit as what it moves for, so there is no frame in which it sits on the body.
  useLayoutEffect(() => {
    const el = headingRef.current
    if (receipt && el && focusIsOurs(el)) el.focus({ preventScroll: true })
  }, [receipt])
  // It did not send, or there is too little to send: back to the words.
  useLayoutEffect(() => {
    const el = textRef.current
    if (nudge && el && focusIsOurs(el)) el.focus({ preventScroll: true })
  }, [nudge])

  const ready = enoughToSend(text)

  /** The alert line appears, changes or goes: Send (the control under the finger) keeps its place. */
  const say = (line) => {
    hold(sendRef.current)
    setProblem(line)
    setSpent(false)
  }

  /** This panel follows a send to its answer. A panel that has closed by then does nothing (reportDraft keeps it). */
  const watch = (flight) => {
    if (watching.current === flight) return
    watching.current = flight
    flight.then((result) => {
      if (!alive.current || watching.current !== flight) return
      watching.current = null
      setSending(false)
      if (result.receipt) {
        seenReceipt(result.receipt)
        // the receipt takes the form's place at the form's own height: nothing on screen moves as it arrives
        const height = Math.round(formRef.current?.getBoundingClientRect?.().height || 0)
        setReceipt({ ...result.receipt, height })
      } else if ('line' in result) {
        say(result.line || SEND_FAILED)
        setNudge((n) => n + 1)
      }
    })
  }
  // opened while this kind's send was still on its way: the same send, never a second one
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (flying) watch(flying) }, [flying])

  const onText = (e) => {
    const next = e.target.value
    setText(next)
    setDraft(kind, next)
    if (problem === TOO_SHORT && enoughToSend(next)) setSpent(true)
  }

  function send() {
    if (sending) return
    if (!enoughToSend(text)) {
      say(TOO_SHORT)
      setNudge((n) => n + 1)
      return
    }
    say('')
    setSending(true)
    const words = text
    watch(startSend(kind, () => post(kind, words, tokenFor(kind, words), ctx)))
  }

  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
    // an input method is still composing: the key is its own (Safari says so only with keyCode 229)
    if (e.nativeEvent?.isComposing || e.keyCode === 229) return
    e.preventDefault()
    if (e.repeat) return   // a held key sends once
    send()
  }

  const seeReports = (e) => {
    if (standalone || typeof onNavigate !== 'function') return   // a plain link: the page loads fresh
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return   // a new tab is the member's call
    e.preventDefault()
    onNavigate(REPORTS_HREF)
    onClose?.()
  }

  const said = problem && !spent
  const contextEl = where ? <p className={css.context}>{where}</p> : null
  const box = (
    <Textarea ref={textRef} className={css.text} rows={4} value={text} onChange={onText} onKeyDown={onKeyDown}
      placeholder={copy.placeholder} aria-label={copy.ask} aria-describedby={said ? alertId : undefined}
      maxLength={SUPPORT_MESSAGE_MAX} readOnly={sending} data-report-text="" />
  )
  const fold = <WhatWeSend rows={rows} up={fromBottom} />
  let alert = null
  if (said) alert = <p id={alertId} role="alert" className={css.problem}>{problem}</p>
  else if (problem) alert = <p className={css.problem} data-spent="" aria-hidden="true">{problem}</p>
  const off = sending || !ready
  const sendRow = (
    <div className={css.sendRow}>
      {/* never `disabled`: a disabled button drops the focus it holds. Pressed with too little to send, it says so. */}
      <button ref={sendRef} type="button" className={css.send} onClick={send} aria-disabled={off ? 'true' : undefined}>
        {sending ? SENDING_LABEL : SEND_LABEL}
      </button>
      {wide ? <span className={css.hint}>{sendHint(isMacLike())}</span> : null}
    </div>
  )
  const promise = <p className={css.promise}>{REPLY_PROMISE}</p>
  // said to a screen reader as it starts (the button's own words change too, which not every reader announces)
  const status = <p role="status" className={css.srOnly}>{sending ? SENDING_LABEL : ''}</p>

  let body
  if (receipt) {
    body = (
      <div className={css.receipt} data-report-receipt="" style={receipt.height ? { minHeight: receipt.height } : undefined}>
        <span className={css.sentMark}><UIcon name="check" size={20} gold={false} /></span>
        <h3 ref={headingRef} tabIndex={-1} className={css.receiptHeading} data-report-heading="">
          {receiptHeading(receipt.kind, receipt.no)}
        </h3>
        <p className={css.receiptPromise}>{REPLY_PROMISE}</p>
        <div className={css.quiet}>
          <span className={css.sentWord}>{SENT_WORD}</span>
          <p className={css.quietWords}>{receipt.words}</p>
        </div>
        <div className={css.receiptActions}>
          <a className={css.btn} href={REPORTS_HREF} onClick={seeReports}>{SEE_REPORTS_LABEL}</a>
          <button type="button" className={css.btnBright} onClick={() => onClose?.()}>{DONE_LABEL}</button>
        </div>
      </div>
    )
  } else if (layout === 'card') {
    // the card: its head carries the context line; the words and the fold scroll if they must; Send never moves
    body = (
      <div ref={formRef} className={css.form} data-report-form="">
        <div className={css.scroll} data-report-scroll="">{box}{fold}</div>
        <div className={css.foot}>{alert}{sendRow}{promise}{status}</div>
      </div>
    )
  } else if (wide) {
    body = (
      <div ref={formRef} className={css.stack} data-report-form="">
        {contextEl}{box}{fold}{alert}{sendRow}{promise}{status}
      </div>
    )
  } else {
    // a sheet over a soft keyboard: Send sits right under the words, so it stays above the keyboard. The alert goes
    // on the side the panel grows toward, so Send does not move when the line appears: ABOVE Send in the bottom sheet
    // (it grows upward), under it in the docked pane (it hangs from the top).
    body = (
      <div ref={formRef} className={css.stack} data-report-form="">
        {box}{fromBottom ? alert : null}{sendRow}{fromBottom ? null : alert}{contextEl}{fold}{promise}{status}
      </div>
    )
  }

  return (
    <ReportFrame title={copy.title} subtitle={layout === 'card' ? where : ''} layout={layout} overModal={overModal}
      returnTo={returnTo} onClose={onClose}>
      {body}
    </ReportFrame>
  )
}

// The host reaches the loaded chunk through these two (HelpHost.jsx). It may not import this file or reportDraft.js
// itself: that would put the panel's code in the entry.
//   resetDrafts  another member has taken the page: every draft, receipt and send still out is dropped
//   takeFocus    the shortcut pressed while a panel is open and focus is elsewhere in the page
ReportPanel.resetDrafts = resetDrafts
ReportPanel.takeFocus = takeFocus
