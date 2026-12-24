// The report panel (Release 2 spec B1 to B5): "Report a problem", "Share an idea", "Ask a question", over the page
// the member is on. A lazy chunk: the host (HelpHost.jsx) and the error screen (AppErrorFallback.jsx) each load it
// on a press. It uses no router and no auth hook, so it also works when the whole app tree has fallen: navigation
// is the `onNavigate` prop, or a plain link when `standalone`.
//
// States: writing -> sending -> sent (the receipt REPLACES the form and stays until closed), or back to writing with
// one line saying why it did not send (the words and the token are kept, so pressing Send again is the same report).
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import Textarea from '../ui/Textarea'
import UIcon from '../ui/UIcon'
import { SUPPORT_MESSAGE_MAX, TOO_MANY_LINE, refusalLine } from '../../lib/supportLimits'
import ReportFrame from './ReportFrame'
import useKeyboardInset from './useKeyboardInset'
import useReportLayout from './useReportLayout'
import { collectReportContext, contextLine, foldRows, foldSummary, foldSummaryList } from './reportContext'
import { clearDraft, draftToken, getDraft, resetDrafts, setDraft } from './reportDraft'
import {
  DONE_LABEL, FOLD_TITLE, KIND_COPY, NEVER_SENT_LEAD, NEVER_SENT_REST, RECEIPT_WORDS_MAX, REPLY_PROMISE, REPORTS_HREF,
  SEE_REPORTS_LABEL, SEND_FAILED, SEND_LABEL, SENDING_LABEL, SENT_WORD, enoughToSend, isMacLike, panelKind, receiptHeading,
  sendHint,
} from './reportCopy'
import css from './ReportPanel.module.css'

export const REPORTS_URL = '/api/auth/reports'

/** The "What we send" fold: a real disclosure (a button that says whether it is open, and the region it opens). */
function WhatWeSend({ rows }) {
  const [open, setOpen] = useState(false)
  const regionId = useId()
  return (
    <div className={css.fold} data-open={open ? '' : undefined}>
      <button type="button" className={css.foldSummary} aria-expanded={open} aria-controls={regionId}
        aria-label={foldSummary(rows)} onClick={() => setOpen((v) => !v)}>
        <UIcon name="chevronRight" size={14} gold={false} className={css.foldChevron} />
        <span className={css.foldTitle}>{FOLD_TITLE}</span>
        {/* kept in the row while open (only hidden), so the row's height and the title's place never change */}
        <span className={css.foldList} data-hidden={open ? '' : undefined}>{foldSummaryList(rows)}</span>
      </button>
      <div id={regionId} className={css.foldRegion} hidden={!open}>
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
  )
}

export default function ReportPanel({
  kind: asked = 'problem', prefill = '', context = null, returnTo = null, overModal = false, standalone = false,
  onNavigate, onClose,
}) {
  const kind = panelKind(asked)
  const copy = KIND_COPY[kind]
  const layout = useReportLayout(overModal)
  // a card or a modal on a wide screen; a sheet where a soft keyboard can cover the bottom of the screen
  const wide = layout === 'card' || layout === 'modal'

  // Collected ONCE, as the panel opens, and frozen: what the fold shows is what Send sends.
  const [ctx] = useState(() => collectReportContext(context))
  const rows = useMemo(() => foldRows(ctx), [ctx])
  const where = contextLine(ctx)

  // A draft wins over a prefill: the member's own words are never overwritten.
  const [text, setText] = useState(() => getDraft(kind)?.text || (typeof prefill === 'string' ? prefill : ''))
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')     // why it did not send
  const [receipt, setReceipt] = useState(null)   // { no, words, height } once sent
  const textRef = useRef(null)
  const formRef = useRef(null)
  const headingRef = useRef(null)
  const alertId = useId()
  useKeyboardInset(formRef, !wide)

  // The text box has focus the moment the panel opens, in every layout (the card and the docked pane move no focus
  // themselves), with the caret after any words already there. Again if the layout changes under it (a rotation).
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    try { el.setSelectionRange(el.value.length, el.value.length) } catch { /* not a text control here */ }
  }, [layout])
  // The receipt takes focus on its heading, so a screen reader says it and Tab starts at its buttons.
  useEffect(() => { if (receipt) headingRef.current?.focus({ preventScroll: true }) }, [receipt])

  const ready = enoughToSend(text)

  const onText = (e) => {
    const next = e.target.value
    setText(next)
    setDraft(kind, next)
  }

  async function send() {
    if (sending || !enoughToSend(text)) return
    setSending(true)
    setProblem('')
    const token = draftToken(kind)   // the same one on every retry of this draft
    let res = null
    try {
      res = await fetch(REPORTS_URL, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, message: text, token, context: ctx }),
      })
    } catch { res = null }
    if (res && res.ok) {
      let body = null
      try { body = await res.json() } catch { /* sent all the same */ }
      clearDraft(kind)
      // the receipt takes the form's place at the form's own height: nothing on screen moves as it arrives
      const height = Math.round(formRef.current?.getBoundingClientRect?.().height || 0)
      setReceipt({ no: body?.public_no, words: text.trim().slice(0, RECEIPT_WORDS_MAX), height })
      setSending(false)
      return
    }
    let line = ''
    if (res) line = res.status === 429 ? TOO_MANY_LINE : await refusalLine(res)
    setProblem(line || SEND_FAILED)
    setSending(false)
  }

  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent?.isComposing) return
    e.preventDefault()
    send()
  }

  const seeReports = (e) => {
    if (standalone || typeof onNavigate !== 'function') return   // a plain link: the page loads fresh
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return   // a new tab is the member's call
    e.preventDefault()
    onNavigate(REPORTS_HREF)
    onClose?.()
  }

  const contextEl = where ? <p className={css.context}>{where}</p> : null
  const box = (
    <Textarea ref={textRef} className={css.text} rows={4} value={text} onChange={onText} onKeyDown={onKeyDown}
      placeholder={copy.placeholder} aria-label={copy.title} aria-describedby={problem ? alertId : undefined}
      maxLength={SUPPORT_MESSAGE_MAX} readOnly={sending} data-report-text="" />
  )
  const fold = <WhatWeSend rows={rows} />
  const alert = problem ? <p id={alertId} role="alert" className={css.problem}>{problem}</p> : null
  const sendRow = (
    <div className={css.sendRow}>
      <button type="button" className={css.send} onClick={send} disabled={sending || !ready}>
        {sending ? SENDING_LABEL : SEND_LABEL}
      </button>
      {wide ? <span className={css.hint}>{sendHint(isMacLike())}</span> : null}
    </div>
  )
  const promise = <p className={css.promise}>{REPLY_PROMISE}</p>
  // said to a screen reader (the button's own words change too, but a disabled button's change is not announced)
  const status = <p role="status" className={css.srOnly}>{sending ? SENDING_LABEL : ''}</p>

  let body
  if (receipt) {
    body = (
      <div className={css.receipt} data-report-receipt="" style={receipt.height ? { minHeight: receipt.height } : undefined}>
        <span className={css.sentMark}><UIcon name="check" size={20} gold={false} /></span>
        <h3 ref={headingRef} tabIndex={-1} className={css.receiptHeading}>{receiptHeading(kind, receipt.no)}</h3>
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
        <div className={css.scroll}>{box}{fold}</div>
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
    // a sheet over a soft keyboard: Send sits right under the words, so it stays above the keyboard
    body = (
      <div ref={formRef} className={css.stack} data-report-form="">
        {box}{alert}{sendRow}{contextEl}{fold}{promise}{status}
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

// The host clears every draft through the loaded chunk when another member takes the page (HelpHost.jsx). It may not
// import reportDraft.js itself: that would put the panel's code in the entry.
ReportPanel.resetDrafts = resetDrafts
