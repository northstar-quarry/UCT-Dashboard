// The report panel (Release 2 spec B1 to B5; Release 3 adds the picture): "Report a problem", "Share an idea", "Ask a
// question", over the page the member is on. A lazy chunk: the host (HelpHost.jsx) and the error screen
// (AppErrorFallback.jsx) each load it on a press. It uses no router and no auth hook, so it also works when the whole
// app tree has fallen: navigation is the `onNavigate` prop, or a plain link when `standalone`.
//
// States: writing -> sending -> sent (the receipt REPLACES the form and stays until closed), or back to writing with
// one line saying why it did not send (the words are kept, and pressing Send again with the same words is the same
// report: reportDraft.js tokenFor). Offline, a report WAITS (reportOutbox.js) and goes when the browser is back.
//
// ⛔ FOCUS NEVER FALLS TO THE PAGE'S BODY WHILE THE PANEL IS OPEN. Send is never `disabled` (a disabled button drops
// the focus it holds, and from the body Escape is dead and Tab starts at the top of the page): it is `aria-disabled`
// and keeps focus while it sends. After a send that failed, focus goes to the text box; after one that worked, to the
// receipt's heading. The panel moves focus only when focus is already in it or nowhere: a member who has clicked back
// into the page (the card and the docked pane leave it live) keeps their place.
// ⛔ A SEND OUTLIVES THE PANEL. Closing the panel while it sends loses nothing: the send is kept in reportDraft.js, and
// the next panel to open, by any door, shows its receipt first (or the words again, with why it did not send).
// ⛔ THE PICTURE (Release 3). The row (PictureRow.jsx) shows it before anything is sent. The words go first and the
// receipt never waits for the picture: it is uploaded after them, under the report's first message, and the receipt
// says how that went. What is uploaded is the flattened picture the row hands over at Send, and nothing else.
// ⛔ THE PICTURE LIVES HERE, ABOVE THE ROW (pictureKeeper.js). This component is a card on a wide window and a sheet
// at 1024 px or narrower, and the row is mounted again when the window crosses that line: the picture, its boxes,
// "Hide my amounts" and Remove are held in a keeper made here, in memory, next to the draft, so they survive it. And
// once the member has used the row, no picture is ever taken by itself again for this open panel.
//
// ⛔ A SHORT RECORDING OF THIS TAB (2026-12-26, recording/). Where the browser can record one tab, the form offers it
// under the picture row. The recorder lives in the SHELL (recordingKeeper.js): it outlives a change of kind, and the
// panel getting out of the way while the tab records (ReportFrame.jsx `away`), when a small bar with Stop stands in
// its place (recording/RecordingBar.jsx). Like the picture, the recording is shown first, lives in memory only, and
// is uploaded after the words, under the report's first message.
//
// ⛔ A PICTURE CAN BE PASTED OR DROPPED (2026-12-26). An image pasted while the panel has focus, or a file dropped
// anywhere on the panel, goes to the picture row as a chosen picture (pictureDrop.js watches the panel's own element,
// never the document; PictureRow.jsx addFile). Pasted words go into the box as they always did.
// ⛔ THE TEXT BOX GROWS, AND SAYS WHEN IT IS NEARLY FULL. It grows with the words up to a cap (the stylesheet, and
// useGrowingBox.js where a browser cannot), and for the last 200 characters a quiet counter stands in its corner. A
// screen reader hears it twice only: as it appears, and when the box is full.
// ⛔ ONE SENTENCE ABOUT WHEN TO EXPECT AN ANSWER: lib/supportWords.js promiseUnderSend, under Send and on the
// receipt, from the measured figure asked for once when a panel first opens (replyTime.js).
//
// ONE FRAME, SEVERAL PAGES (2026-12-26). The default export is the shell: it owns the frame (ReportFrame.jsx), the
// context collected as the panel opens, which kind is being written, and which page is on screen:
//   write     the form and its receipt (WriteView, below), mounted again when the member changes the kind: their words
//             go with them (reportDraft.js carryDraft), a picture does not (an idea never carries one by itself)
//   reports   the member's own conversations, and one of them with its reply box (Conversations.jsx, a lazy chunk)
// The frame is never mounted again between them: a sheet does not slide away and back, and focus never visits the page.
import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Textarea from '../ui/Textarea'
import UIcon from '../ui/UIcon'
import { SUPPORT_MESSAGE_MAX } from '../../lib/supportLimits'
import { promiseUnderSend } from '../../lib/supportWords'
import { BAR_COPY, barNotes, barSentence } from '../../lib/barWords'
import AnswerSuggestions from './AnswerSuggestions'
import PictureRow from './PictureRow'
import ReportFrame from './ReportFrame'
import { firstPicture, markDrop, watchPictures } from './pictureDrop'
import { createPictureKeeper } from './pictureKeeper'
import RecordingBar from './recording/RecordingBar'
import RecordingRow from './recording/RecordingRow'
import { canRecordTab, createRecordingKeeper, isLive, makeClip, stopLiveRecording } from './recording/recordingKeeper'
import { useReplyTime } from './replyTime'
import useGrowingBox from './useGrowingBox'
import useHeldPlace from './useHeldPlace'
import useKeyboardInset from './useKeyboardInset'
import useReportLayout from './useReportLayout'
import useRoomAbove from './useRoomAbove'
import { suggestFaqs } from './answerMatch'
import { loadAnswers, voteHelpful } from './helpAnswers'
import { knownIssueLine } from './knownIssue'
import { collectReportContext, contextLine, foldRows, foldSummary, foldSummaryList } from './reportContext'
import {
  carryDraft, clearDraft, dropUntyped, getDraft, keepReceipt, pictureRemoved, resetDrafts, seenReceipt, sendInFlight, sendSettler,
  setDraft, setPictureRemoved, startSend, startText, tokenFor, unseenReceipt,
} from './reportDraft'
import {
  askOptions, deliver, isOffline, onOutbox, pictureSetting, queueReport, recordingSetting, releaseUpload, retryUpload,
  takeBack, uploadState, waitingReport, watchUpload,
} from './reportOutbox'
import {
  BACK_TO_REPORTS, COUNT_FROM, DONE_LABEL, DROP_HERE, EDIT_LABEL, FOLD_TITLE, KIND_COPY, KIND_SWITCH_NAME, LIMIT_SPOKEN,
  NEVER_SENT_LEAD, NEVER_SENT_REST, NEVER_SENT_WITH_BOTH, NEVER_SENT_WITH_PICTURE, NEVER_SENT_WITH_RECORDING,
  OFFLINE_LINE, PICTURE_FAILED, PICTURE_RETRY, PICTURE_SENDING, PICTURE_SENT, RECORDING_FAILED, RECORDING_RETRY,
  RECORDING_SENDING, RECORDING_SENT, REPORT_KINDS, REPORTS_HREF, REPORTS_TITLE, SEE_REPORTS_LABEL, SEND_FAILED,
  SEND_LABEL, SENDING_LABEL, SENT_WORD, TOO_SHORT, WAITING_LABEL, answersCount, charsLeft, charsLeftSpoken,
  enoughToSend, isMacLike, panelKind, receiptHeading, sendHint,
} from './reportCopy'
import { shotInputs, shotMode } from './shot/shotPolicy'
import css from './ReportPanel.module.css'

/** Where the words go. The one that sends them is reportOutbox.js sendReport (ReportPanel.picture.test.jsx holds the
 *  two addresses equal). */
export const REPORTS_URL = '/api/auth/reports'

const NO_PICTURE = Object.freeze({ shot: 'none', hidden: true, attached: false })
const NO_RECORDING = Object.freeze({ attached: false, hidden: true, seconds: 0 })
const noStore = () => () => {}
const idle = () => 'idle'

// The member's conversations: a chunk of its own, fetched when that page is first asked for.
const Conversations = lazy(() => import('./Conversations'))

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
 * While the tab is being recorded the panel is out of the way: the shortcut stops the recording, and the panel is
 * back with it.
 */
function takeFocus() {
  if (stopLiveRecording()) return true
  const inner = doc()?.querySelector('[data-report-form], [data-report-receipt], [data-report-page]')
  const panel = inner?.closest('[role="dialog"]')
  if (!panel || panel.contains(document.activeElement)) return false
  const target = inner.querySelector('[data-report-text], [data-report-heading], [data-report-focus]')
  target?.focus({ preventScroll: true })
  return panel.contains(document.activeElement)
}

/** The "What we send" fold: a real disclosure (a button that says whether it is open, and the region it opens).
 *  `up`: the panel is anchored to the bottom of the screen, so the rows open ABOVE the row that was pressed and it
 *  stays under the finger. The order in the document is the same either way (the button, then what it opens).
 *  `withPicture`, `withRecording`: a picture, a recording or both go with this report, and the last line says so. */
function WhatWeSend({ rows, up, withPicture, withRecording }) {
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
          {withPicture || withRecording ? (
            <p className={css.never} data-with-picture={withPicture ? '' : undefined} data-with-recording={withRecording ? '' : undefined}>
              {withPicture && withRecording ? NEVER_SENT_WITH_BOTH : withRecording ? NEVER_SENT_WITH_RECORDING : NEVER_SENT_WITH_PICTURE}
            </p>
          ) : <p className={css.never}><strong>{NEVER_SENT_LEAD}</strong> {NEVER_SENT_REST}</p>}
        </div>
      </div>
    </div>
  )
}

/** How a sent report's picture, or its recording, is doing (reportOutbox.js uploadState), followed live. Null when
 *  it had none. */
function useUpload(key) {
  const subscribe = useCallback((fn) => watchUpload(key, fn), [key])
  const read = useCallback(() => uploadState(key), [key])
  return useSyncExternalStore(subscribe, read, read)
}

/** This kind's report in the offline queue, as one word a store can hand out: '' (none), 'waiting', or 'flying'
 *  (a try is on its way). */
const waitingWord = (kind) => {
  const entry = waitingReport(kind)
  return entry ? (entry.flying === true ? 'flying' : 'waiting') : ''
}

/**
 * Problem, idea or question: the member can change their mind without starting over. Three words in a row, the
 * chosen one bright (docs/uct-signature-style.md: text only, no pill, no track, no gold). A radio group: the arrow
 * keys move the choice. `locked` while a send is on its way or waits: the buttons stay where they are and do nothing.
 */
function KindSwitch({ kind, locked, onPick }) {
  const pick = (next, keys) => { if (!locked && next !== kind) onPick(next, keys) }
  const onKeyDown = (e) => {
    const at = REPORT_KINDS.indexOf(kind)
    let to = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (at + 1) % REPORT_KINDS.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (at - 1 + REPORT_KINDS.length) % REPORT_KINDS.length
    if (to < 0) return
    e.preventDefault()
    pick(REPORT_KINDS[to], true)
  }
  return (
    <div role="radiogroup" aria-label={KIND_SWITCH_NAME} className={css.kinds} data-report-kinds="" onKeyDown={onKeyDown}>
      {REPORT_KINDS.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={k === kind} tabIndex={k === kind ? 0 : -1}
          aria-disabled={locked ? 'true' : undefined} data-kind={k} className={css.kind} onClick={() => pick(k, false)}>
          {KIND_COPY[k].short}
        </button>
      ))}
    </div>
  )
}

/**
 * The form and its receipt, for one kind. The shell (the default export, below) mounts it again when the kind
 * changes. `ctx` and `layout` are the shell's; `onKind(next, words, byKeys)` asks for another kind, `onReceiptKind`
 * tells the shell which kind's receipt is on screen (its title), `onSeeReports` opens the member's list in the panel.
 * `recorder`: the shell's recording keeper (recording/recordingKeeper.js), or null where this browser cannot record
 * one tab.
 */
function WriteView({
  kind, prefill = '', ctx, layout, standalone = false, status = null, answers = false, focusKinds = false, fresh = false,
  recorder = null, away = false, onKind, onReceiptKind, onSeeReports, onNavigate, onClose,
}) {
  // a card or a modal on a wide screen; a sheet where a soft keyboard can cover the bottom of the screen
  const wide = layout === 'card' || layout === 'modal'
  // anchored to the bottom of the screen: what opens in it opens upward (the docked pane hangs from the top)
  const fromBottom = layout === 'card' || layout === 'bottom-sheet'

  const where = contextLine(ctx)
  // The bar a chart menu reported (Release 4): its words are made once, from the frozen context, so the block above
  // the text box reads the same in every layout, and when the window crosses 1024 px and the layout changes.
  const [barWords] = useState(() => {
    const line = ctx.bar ? barSentence(ctx.bar) : ''
    return line ? { line, notes: barNotes(ctx.bar) } : null
  })

  // What the last panel left behind (reportDraft.js): the receipt of a send that answered after it closed, shown
  // first whichever door opened this one; or this kind's send still on its way. Read without changing anything (a
  // render may run twice); the effects below take them.
  // `fresh`: the member asked for a new one from their list. A receipt kept for the next panel (its picture was
  // still uploading) stays kept: here they get the empty form they asked for.
  const [late] = useState(() => (fresh ? null : unseenReceipt()))
  const [flying] = useState(() => (late ? null : sendInFlight(kind)))
  // this kind's report that waits for the browser to be online again (reportOutbox.js): { flying } or null
  // (read live from the queue, so a report that goes between this panel's paint and its effects is never missed)
  const readWaiting = useCallback(() => (late ? '' : waitingWord(kind)), [kind, late])
  const waitWord = useSyncExternalStore(onOutbox, readWaiting, readWaiting)
  const waiting = useMemo(() => (waitWord ? { flying: waitWord === 'flying' } : null), [waitWord])
  const [held] = useState(() => (late ? null : waitingReport(kind)))

  // The member's own words are never dropped, and neither is what this panel was opened about (reportDraft.startText).
  const [text, setText] = useState(() => startText(kind, prefill))
  const [sending, setSending] = useState(!!flying)
  // why it did not send (a send that failed while the panel was closed says so when its words are opened again)
  const [problem, setProblem] = useState(() => (late || flying || held ? '' : getDraft(kind)?.line || ''))
  // "Write a few words first." once the words are there: its line keeps its room (nothing moves under the member's
  // typing) and says nothing, until the next Send
  const [spent, setSpent] = useState(false)
  const [receipt, setReceipt] = useState(() => (late ? { ...late, height: 0 } : null))   // { kind, no, words, height }
  const [nudge, setNudge] = useState(0)          // goes up when focus belongs back in the text box
  const textRef = useRef(null)
  const formRef = useRef(null)
  const sendRef = useRef(null)
  const headingRef = useRef(null)
  const pictureRef = useRef(null)
  const alive = useRef(true)
  const watching = useRef(null)
  const shown = useRef(late)                     // the receipt on screen, as reportDraft.js holds it
  const typed = useRef(0)
  const alertId = useId()
  const barId = useId()
  const knownId = useId()
  const hold = useHeldPlace()
  useKeyboardInset(formRef, !wide)
  // when to expect an answer: the measured figure, asked for once when a panel first opens (null: the standing promise)
  const promiseWords = promiseUnderSend(useReplyTime())

  // ── the picture: who gets what (shot/shotPolicy.js), and what the server lets this build do (ruling R3-3) ──────
  const [inputs] = useState(() => shotInputs())
  const [server, setServer] = useState(pictureSetting)        // '' until the server has answered
  const [asking, setAsking] = useState(() => !pictureSetting())
  const [info, setInfo] = useState(NO_PICTURE)                // what the row would send: { shot, hidden, attached }
  // the recording: whether the server lets this build send one ('' until it has answered), and what the row holds
  const [recServer, setRecServer] = useState(recordingSetting)
  const [clipInfo, setClipInfo] = useState(NO_RECORDING)      // { attached, hidden, seconds }
  const [seeded, setSeeded] = useState(null)        // { at, picture }: the picture that waits, and the keeper's drops then
  const crash = ctx.crash === true
  // what this device would do if the server lets it; and what it does (until the server has said, never by itself)
  const own = shotMode({ ...inputs, kind, crash, server: 'auto' })
  const mode = shotMode({ ...inputs, kind, crash, server: server || 'button' })
  const removed = pictureRemoved(kind)
  // The picture, its boxes and what the member did with the row: held here, so the row can be mounted again (the
  // window crossing 1024 px swaps the card for a sheet) without losing them. In memory only; gone when this closes.
  const [keeper] = useState(() => createPictureKeeper({ removed: pictureRemoved(kind), tall: own === 'auto' }))
  useEffect(() => {
    keeper.attach()
    return () => keeper.release()
  }, [keeper])
  // another member took the page while this panel was open: the keeper has dropped its picture, and the one that
  // came back from the queue for the member before goes from here too
  const readDrops = useCallback(() => keeper.get().drops, [keeper])
  const drops = useSyncExternalStore(keeper.subscribe, readDrops, readDrops)
  const seed = seeded && seeded.at === drops ? seeded.picture : null
  // and the bytes themselves are let go of: a picture is not kept in memory for a member who has gone
  useEffect(() => {
    let seen = keeper.get().drops
    return keeper.subscribe(() => {
      if (keeper.get().drops === seen) return
      seen = keeper.get().drops
      setSeeded(null)
    })
  }, [keeper])
  // This panel drew its picture row before the server had said whether pictures are on. If the answer is no, the
  // row's room stays (empty) for as long as this panel is open, so nothing jumps under the member. A panel opened
  // once the answer is known reserves nothing.
  const [reserved] = useState(() => !pictureSetting())
  const typedAt = useCallback(() => typed.current, [])
  const onRemoved = useCallback((v) => setPictureRemoved(kind, v), [kind])

  useEffect(() => {
    if (pictureSetting()) return undefined      // known since an earlier panel: the two states above started with it
    // Nothing about a picture is offered or claimed until the server has said (ruling R3-3): the row shows nothing,
    // at its own height. The row keeps the clock: 3 s after its first paint it offers the button, and an answer that
    // comes later takes nothing by itself (PictureRow.jsx).
    let on = true
    askOptions().then((value) => {
      if (!on) return
      if (value) setServer(value)
      setRecServer(recordingSetting())
      setAsking(false)
    })
    return () => { on = false }
  }, [])

  const rows = useMemo(() => foldRows(ctx, mode === 'none' ? null : info, clipInfo), [ctx, info, mode, clipInfo])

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
  const kindsFirst = useRef(focusKinds)
  useEffect(() => {
    const box = textRef.current
    // the kind was changed with the arrow keys: focus stays on the switch, on the kind now chosen
    if (kindsFirst.current) {
      kindsFirst.current = false
      const chosen = formRef.current?.querySelector('[data-report-kinds] [aria-checked="true"]')
      if (chosen) { chosen.focus({ preventScroll: true }); return }
    }
    const el = box || headingRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    if (!box) return
    try {
      box.setSelectionRange(box.value.length, box.value.length)
      // words taller than the box (a prefill on a phone): the line the caret is on is the one shown
      box.scrollTop = box.scrollHeight
    } catch { /* not a text control here */ }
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

  // ── the box grows with the words, and says when it is nearly full ─────────────────────────────────────────────
  useGrowingBox(textRef, text, layout)
  // The box stops at the server's limit. For the last stretch a quiet counter says how much room is left, so typing
  // never just stops with no reason given.
  const left = SUPPORT_MESSAGE_MAX - text.length
  const counting = left <= COUNT_FROM
  const full = left <= 0
  // Said to a screen reader twice only: the number as the counter appears, and one line when the box is full. (A
  // number that changed on every key would be read out on every key.)
  const [countSaid, setCountSaid] = useState('')
  useEffect(() => {
    setCountSaid((said) => {
      if (full) return LIMIT_SPOKEN
      if (!counting) return ''
      return said === LIMIT_SPOKEN ? '' : said || charsLeftSpoken(left)
    })
    // `left` is read as the counter appears, not followed: see above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counting, full])

  // ── a picture pasted into the panel, or dropped on it ─────────────────────────────────────────────────────────
  // The panel's own element is watched (the card, or the sheet), so a paste or a drop elsewhere on the page stays
  // the page's. The file goes down the road "Choose a picture" takes. While a receipt shows there is no row, and a
  // dropped file is refused instead of opening in the tab.
  const [dropping, setDropping] = useState(false)
  const hasReceipt = !!receipt
  useEffect(() => {
    const inner = formRef.current || headingRef.current
    const panel = inner && typeof inner.closest === 'function' ? inner.closest('[role="dialog"]') : null
    if (!panel) return undefined
    const stop = watchPictures(panel, {
      accepts: () => pictureRef.current?.canAdd?.() === true,
      onFiles: (files) => { pictureRef.current?.addFile?.(firstPicture(files), textRef.current) },
      onOver: (on) => { markDrop(panel, on); setDropping(on) },
    })
    return () => { stop(); markDrop(panel, false) }
    // `away`: while the tab records, the form is in no frame; the frame that comes back is a NEW element, and it is
    // the one watched from then on (a file dropped on it would otherwise open in the tab, and the page would go).
  }, [layout, hasReceipt, away])

  // which kind's receipt is on screen, for the shell's title (a late receipt can be another kind's)
  const shownKind = receipt ? panelKind(receipt.kind) : null
  useLayoutEffect(() => { onReceiptKind?.(shownKind) }, [shownKind, onReceiptKind])

  // ── answers that might already help (2026-12-26) ──────────────────────────────────────────────────────────────
  // For a problem or a question, from the Support page's own Quick Answers, matched here in the browser: nothing the
  // member types leaves it for this. The answers are fetched as code once there are words to match, and shown only
  // above the text box in the layouts that grow upward, so the box does not move (the card, the bottom sheet). With
  // a phone's keyboard up they are one folded line (AnswerSuggestions.jsx).
  const [faqs, setFaqs] = useState(null)
  const [query, setQuery] = useState('')
  // the two effects below hold the box's place from a timer and from a promise: they read the latest `hold` here
  const holdRef = useRef(hold)
  useLayoutEffect(() => { holdRef.current = hold })
  const [answersHidden, setAnswersHidden] = useState(false)
  const roomy = useRoomAbove(layout)
  const wantAnswers = answers && !standalone && kind !== 'idea' && !ctx.bar && !ctx.crash
  useEffect(() => {
    if (!wantAnswers) return undefined
    // the answers come and go above the box: where the panel is as tall as it may be, the box keeps its place
    const t = setTimeout(() => { holdRef.current(textRef.current); setQuery(text) }, 250)
    return () => clearTimeout(t)
  }, [text, wantAnswers])
  const needAnswers = wantAnswers && !faqs && enoughToSend(query)
  useEffect(() => {
    if (!needAnswers) return undefined
    let on = true
    loadAnswers().then((list) => { if (on && list) { holdRef.current(textRef.current); setFaqs(list) } })
    return () => { on = false }
    // `query`: a load that failed is asked for again as the member types on (one that is still out is the same one)
  }, [needAnswers, query])
  const matches = useMemo(
    () => (wantAnswers && faqs && !answersHidden ? suggestFaqs(query, faqs, 3) : []),
    [wantAnswers, faqs, answersHidden, query],
  )
  // "Hide these answers": gone for this panel, and focus is back in the box (the button went with them)
  const hideAnswers = () => {
    hold(textRef.current)
    setAnswersHidden(true)
    textRef.current?.focus({ preventScroll: true })
  }
  const answered = (faqId) => {
    voteHelpful(faqId)
    clearDraft(kind)            // the question is answered: its words are not kept for the next panel
    onClose?.()
  }
  // A link inside an answer was pressed: the panel gets out of the way so the member lands on that page. Their
  // words are not cleared: they are a draft, there again when the panel is next opened.
  const leaveForAnswer = () => onClose?.()

  const ready = enoughToSend(text)

  /** The alert line appears, changes or goes: Send (the control under the finger) keeps its place. */
  const say = (line) => {
    hold(sendRef.current)
    setProblem(line)
    setSpent(false)
  }

  /** A send has answered, by either road (its own flight, or the queue it waited in): the receipt, or why not. */
  const arrived = (result) => {
    if (!alive.current || shown.current) return
    if (result.receipt) {
      seenReceipt(result.receipt)
      shown.current = result.receipt
      // the recording went with it (its upload has its own copy): the next report from this panel starts without one
      recorder?.set({ clip: null, line: '' })
      // the receipt takes the form's place at the form's own height: nothing on screen moves as it arrives
      const height = Math.round(formRef.current?.getBoundingClientRect?.().height || 0)
      setReceipt({ ...result.receipt, height })
    } else if ('line' in result) {
      say(result.line || SEND_FAILED)
      setNudge((n) => n + 1)
    }
  }
  const arrivedRef = useRef(arrived)
  useLayoutEffect(() => { arrivedRef.current = arrived })

  /** This panel follows a send to its answer. A panel that has closed by then does nothing (reportDraft keeps it). */
  const watch = (flight) => {
    if (watching.current === flight) return
    watching.current = flight
    flight.then((result) => {
      if (!alive.current || watching.current !== flight) return
      watching.current = null
      setSending(false)
      arrivedRef.current(result)
    })
  }
  // opened while this kind's send was still on its way: the same send, never a second one. (`watch` reads only refs
  // and setters, so the effect has nothing else to follow.)
  useEffect(() => { if (flying) watch(flying) }, [flying])

  // The report that waits (offline) has finally gone: this panel shows its answer.
  useEffect(() => {
    if (late) return undefined
    return onOutbox((event) => {
      if (alive.current && event && event.kind === kind && event.result) arrivedRef.current(event.result)
    })
  }, [kind, late])
  // Opened while one waits: the row shows the picture that waits with it (the flattened one; the page has moved on).
  useEffect(() => {
    const picture = held?.picture
    if (!picture) return undefined
    let on = true
    const at = keeper.get().drops                   // a change of member after this point leaves the row without it
    Promise.resolve(picture.flat).then((blob) => {
      if (on && blob) setSeeded({ at, picture: { blob, width: picture.width, height: picture.height, source: picture.source, hidden: picture.hidden } })
    }, () => {})
    return () => { on = false }
  }, [held, keeper])

  // And the recording that waits with it: the row shows it, locked, until the report has gone.
  useEffect(() => {
    const clip = held?.recording
    if (!clip?.blob || !recorder || recorder.get().clip) return
    recorder.set({ clip: makeClip(clip.blob, clip.seconds, clip.hidden, { waited: true }) })
  }, [held, recorder])

  // The sent report's picture (B6): followed while this panel shows the receipt. When the panel closes, an upload
  // still running keeps going and its receipt is shown again by the next panel; a failed one is dropped (R3-8).
  const uploadKey = receipt?.upload || ''
  const upload = useUpload(uploadKey)
  useEffect(() => {
    if (!uploadKey) return undefined
    const kept = shown.current
    return () => releaseUpload(uploadKey, () => keepReceipt(kept))
  }, [uploadKey])
  // and its recording, the same way
  const clipKeyOf = receipt?.clip || ''
  const clipUpload = useUpload(clipKeyOf)
  useEffect(() => {
    if (!clipKeyOf) return undefined
    const kept = shown.current
    return () => releaseUpload(clipKeyOf, () => keepReceipt(kept))
  }, [clipKeyOf])

  const onText = (e) => {
    const next = e.target.value
    typed.current = typeof performance !== 'undefined' ? performance.now() : 0
    setText(next)
    setDraft(kind, next, typeof prefill === 'string' ? prefill : '')
    if (problem === TOO_SHORT && enoughToSend(next)) setSpent(true)
  }

  function send() {
    if (sending || waiting) return
    if (!enoughToSend(text)) {
      say(TOO_SHORT)
      setNudge((n) => n + 1)
      return
    }
    say('')
    const words = text
    // The row hands over what goes: the word for the report, and the flattened picture (or none). A capture that is
    // not done is stopped here: the words never wait for a picture.
    const { shot, picture } = pictureRef.current?.forSend() ?? { shot: 'none', picture: null }
    // and the recording, when the member made one and left it there
    const clip = recorder?.get().clip || null
    const recording = clip ? { blob: clip.blob, seconds: clip.seconds, hidden: clip.hidden !== false } : null
    const report = { kind, message: words, token: tokenFor(kind, words), context: { ...ctx, shot }, picture, recording }
    // Made on the press: it belongs to the member who pressed. (One made after the words had answered would belong
    // to whoever is on the page by then, and would hand them this member's report.)
    const settle = sendSettler(kind)
    if (isOffline()) {
      queueReport(report, settle)
      return
    }
    setSending(true)
    // A send that fails because the connection went waits, on the same token, instead of asking the member again:
    // deliver puts it in the queue itself, and does nothing at all once another member has taken the page.
    watch(startSend(kind, () => deliver(report, { waitWith: settle })))
  }

  /** "Edit": the report that waits comes back out of the queue, and the words can be changed. */
  const edit = () => {
    if (!takeBack(kind)) return
    setNudge((n) => n + 1)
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
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return   // a new tab is the member's call
    if (typeof onSeeReports === 'function') {
      // the list opens here, in the panel: the page under it stays where it is
      e.preventDefault()
      onSeeReports()
      return
    }
    if (standalone || typeof onNavigate !== 'function') return   // a plain link: the page loads fresh
    e.preventDefault()
    onNavigate(REPORTS_HREF)
    onClose?.()
  }

  const retryPicture = () => {
    // the button goes while the picture is on its way again: focus is moved first, so it never falls to the body
    headingRef.current?.focus({ preventScroll: true })
    retryUpload(uploadKey)
  }
  const retryRecording = () => {
    headingRef.current?.focus({ preventScroll: true })
    retryUpload(clipKeyOf)
  }

  const busy = sending || !!waiting?.flying
  const said = problem && !spent
  const contextEl = where ? <p className={css.context}>{where}</p> : null
  // The reported bar, directly above the text box in every layout: which bar, its values as the chart drew them,
  // and then only the notes that apply. The text box is described by it (and by the alert, when one shows).
  const barEl = barWords ? (
    <div id={barId} className={css.bar} data-report-bar="">
      <p className={css.barLine}>{barWords.line}</p>
      {barWords.notes.map((note) => <p key={note} className={css.barNote}>{note}</p>)}
    </div>
  ) : null
  // Said up front when something is known to be wrong (the owner's notice, or a part of the service that is not
  // working): a member about to report it reads that we know. It is there before the box takes focus, so a screen
  // reader hears it as the box's description (a line that mounts with its words is not announced by itself).
  const knownLine = knownIssueLine(status)
  const known = knownLine ? <p id={knownId} role="status" className={css.known} data-report-known="">{knownLine}</p> : null
  const describedBy = [knownLine ? knownId : '', barWords ? barId : '', said ? alertId : ''].filter(Boolean).join(' ') || undefined
  // A report opened about one thing (a bar, a crash) is that kind and no other.
  const kinds = typeof onKind === 'function' && !barWords && !crash
    ? <KindSwitch kind={kind} locked={sending || !!waiting} onPick={(next, keys) => onKind(next, text, keys)} />
    : null
  const suggest = matches.length
    ? <AnswerSuggestions matches={matches} roomy={roomy} onHide={hideAnswers} onAnswered={answered} onLeave={leaveForAnswer} />
    : null
  // The box, and what is drawn over its foot: the counter, or the line for a file being dragged over the panel. The
  // notes take no room of their own (ReportPanel.module.css .boxNotes), so nothing moves when either shows.
  const box = (
    <>
      <Textarea ref={textRef} className={css.text} rows={4} value={text} onChange={onText} onKeyDown={onKeyDown}
        placeholder={barWords ? BAR_COPY.placeholder : copy.placeholder} aria-label={copy.ask} aria-describedby={describedBy}
        maxLength={SUPPORT_MESSAGE_MAX} readOnly={sending || !!waiting} data-report-text=""
        data-counting={counting ? '' : undefined} />
      <div className={css.boxNotes} data-report-box-notes="">
        {dropping ? <span className={css.dropLine} data-report-drop-line="">{DROP_HERE}</span>
          : counting ? (
            <span className={css.count} aria-hidden="true" data-report-count="" data-full={full ? '' : undefined}>{charsLeft(left)}</span>
          ) : null}
      </div>
    </>
  )
  // 'off': the server said no after the row was drawn. It keeps its room and shows nothing (PictureRow.jsx).
  const rowMode = mode !== 'none' ? mode : reserved && own !== 'none' ? 'off' : ''
  const picture = rowMode ? (
    <PictureRow ref={pictureRef} keeper={keeper} className={css.picture} mode={rowMode} pending={asking && own !== 'none'}
      tall={own === 'auto'} removed={removed} locked={sending || !!waiting} seed={seed} typedAt={typedAt}
      onChange={setInfo} onRemoved={onRemoved} />
  ) : null
  // The recording row: only where this browser can record one tab and the server lets a recording be sent. Until
  // the server has said, it shows nothing; 'off' is the answer no for a panel that had already drawn the row.
  const recMode = !recorder ? '' : recServer === 'on' ? 'on' : asking ? 'pending' : reserved ? 'off' : ''
  const record = recMode ? (
    <RecordingRow keeper={recorder} className={css.record} mode={recMode} locked={sending || !!waiting} onChange={setClipInfo} />
  ) : null
  // side by side while each is one quiet button; one under the other once either has more to show
  const attach = picture || record ? (
    <div className={css.attach} data-tall={own === 'auto' ? '' : undefined} data-report-attach="">{picture}{record}</div>
  ) : null
  const fold = <WhatWeSend rows={rows} up={fromBottom} withPicture={mode !== 'none' && info.attached} withRecording={clipInfo.attached} />
  let alert = null
  if (said) alert = <p id={alertId} role="alert" className={css.problem}>{problem}</p>
  else if (problem) alert = <p className={css.problem} data-spent="" aria-hidden="true">{problem}</p>
  // said while a report waits for the connection; it takes room only while it says something
  const offline = <p role="status" className={css.offline}>{waiting ? OFFLINE_LINE : ''}</p>
  const off = sending || !ready || !!waiting
  const sendRow = (
    <div className={css.sendRow}>
      {/* never `disabled`: a disabled button drops the focus it holds. Pressed with too little to send, it says so. */}
      <button ref={sendRef} type="button" className={css.send} onClick={send} aria-disabled={off ? 'true' : undefined}>
        {busy ? SENDING_LABEL : waiting ? WAITING_LABEL : SEND_LABEL}
      </button>
      {/* "Edit" stays where it is while a try is on its way (it only dims), so the focus it holds is never dropped */}
      {waiting ? (
        <button type="button" className={css.btn} onClick={edit} aria-disabled={waiting.flying ? 'true' : undefined}>
          {EDIT_LABEL}
        </button>
      ) : null}
      {wide && !waiting ? <span className={css.hint}>{sendHint(isMacLike())}</span> : null}
    </div>
  )
  const promise = <p className={css.promise} data-report-promise="">{promiseWords}</p>
  // said to a screen reader as it starts (the button's own words change too, which not every reader announces), and
  // as answers come up over the box ("2 answers that might help"). One line that is always there: words that change
  // inside it are announced, a line that arrives with its words may not be. The second line is the counter's, for
  // the same reason.
  const statusLine = (
    <>
      <p role="status" className={css.srOnly} data-report-status="">{busy ? SENDING_LABEL : answersCount(matches.length)}</p>
      <p role="status" className={css.srOnly} data-report-count-said="">{countSaid}</p>
    </>
  )

  let body
  if (receipt) {
    const failed = upload?.state === 'failed'
    body = (
      <div className={css.receipt} data-report-receipt="" style={receipt.height ? { minHeight: receipt.height } : undefined}>
        <span className={css.sentMark}><UIcon name="check" size={20} gold={false} /></span>
        <h3 ref={headingRef} tabIndex={-1} className={css.receiptHeading} data-report-heading="">
          {receiptHeading(receipt.kind, receipt.no)}
        </h3>
        <p className={css.receiptPromise} data-report-promise="">{promiseWords}</p>
        <div className={css.quiet}>
          <span className={css.sentWord}>{SENT_WORD}</span>
          <p className={css.quietWords}>{receipt.words}</p>
        </div>
        {upload ? (
          <div className={css.pictureState} data-picture-state={upload.state}>
            <p role="status" className={css.pictureLine}>
              {upload.state === 'sending' ? PICTURE_SENDING : upload.state === 'sent' ? PICTURE_SENT : ''}
            </p>
            {failed ? (
              <p role="alert" className={css.problem}>{upload.extra ? `${PICTURE_FAILED} ${upload.extra}` : PICTURE_FAILED}</p>
            ) : null}
            {failed && upload.canRetry ? (
              <button type="button" className={css.btn} onClick={retryPicture}>{PICTURE_RETRY}</button>
            ) : null}
          </div>
        ) : null}
        {clipUpload ? (
          <div className={css.pictureState} data-recording-state={clipUpload.state}>
            <p role="status" className={css.pictureLine}>
              {clipUpload.state === 'sending' ? RECORDING_SENDING : clipUpload.state === 'sent' ? RECORDING_SENT : ''}
            </p>
            {clipUpload.state === 'sending' ? (
              <span className={css.progress} aria-hidden="true">
                <span className={css.progressFill} style={{ transform: `scaleX(${Math.max(0.02, clipUpload.progress / 100)})` }} />
              </span>
            ) : null}
            {clipUpload.state === 'failed' ? (
              <p role="alert" className={css.problem}>{clipUpload.extra ? `${RECORDING_FAILED} ${clipUpload.extra}` : RECORDING_FAILED}</p>
            ) : null}
            {clipUpload.state === 'failed' && clipUpload.canRetry ? (
              <button type="button" className={css.btn} onClick={retryRecording}>{RECORDING_RETRY}</button>
            ) : null}
          </div>
        ) : null}
        <div className={css.receiptActions}>
          <a className={css.btn} href={REPORTS_HREF} onClick={seeReports}>{SEE_REPORTS_LABEL}</a>
          <button type="button" className={css.btnBright} onClick={() => onClose?.()}>{DONE_LABEL}</button>
        </div>
      </div>
    )
  } else if (layout === 'card') {
    // the card: its head carries the context line; the words, the picture and the fold scroll if they must; Send
    // never moves
    body = (
      <div ref={formRef} className={css.form} data-report-form="">
        <div className={css.scroll} data-report-scroll="">{known}{kinds}{suggest}{barEl}{box}{attach}{fold}</div>
        <div className={css.foot}>{offline}{alert}{sendRow}{promise}{statusLine}</div>
      </div>
    )
  } else if (wide) {
    body = (
      <div ref={formRef} className={css.stack} data-report-form="">
        {contextEl}{known}{kinds}{barEl}{box}{suggest}{attach}{fold}{offline}{alert}{sendRow}{promise}{statusLine}
      </div>
    )
  } else {
    // a sheet over a soft keyboard: Send sits right under the words, so it stays above the keyboard, and the picture
    // comes after it. A line goes on the side the panel grows toward, so Send does not move when it appears: ABOVE
    // Send in the bottom sheet (it grows upward), under it in the docked pane (it hangs from the top).
    body = (
      <div ref={formRef} className={css.stack} data-report-form="">
        {known}{kinds}{fromBottom ? suggest : null}{barEl}{box}{fromBottom ? offline : null}{fromBottom ? alert : null}{sendRow}
        {fromBottom ? null : offline}{fromBottom ? null : alert}{fromBottom ? null : suggest}{attach}{contextEl}{fold}{promise}{statusLine}
      </div>
    )
  }

  return body
}

/** While the conversations' code loads: it holds focus (the control that asked for the page is gone), so Escape
 *  still closes the panel and focus never visits the page under it. */
function PageWait() {
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  return <div ref={ref} tabIndex={-1} className={css.pageWait} data-report-page="" data-report-focus="" aria-busy="true" />
}

/**
 * The panel: one frame, and in it the form for a kind, or the member's conversations.
 *   kind      'problem' | 'idea' | 'question': what the form opens as
 *   view      'reports': open on the member's conversations instead of the form
 *   status    GET /api/support/status as the host has it (the notice, and what is not working), or null
 *   answers   may the form offer Quick Answers as the member types (the host says: a member with a plan)
 */
export default function ReportPanel({
  kind: asked = 'problem', view = '', prefill = '', context = null, returnTo = null, overModal = false,
  standalone = false, status = null, answers = false, onNavigate, onClose,
}) {
  const layout = useReportLayout(overModal)
  // Collected ONCE, as the panel opens, and frozen: what the fold shows is what Send sends. (The one word that says
  // what became of the picture, `shot`, is set at Send from the row: reportContext.js SHOT_WORDS.)
  const [ctx] = useState(() => collectReportContext(context))
  const [first] = useState(() => panelKind(asked))
  // the kind being written, and whether it was chosen with the arrow keys (focus then stays on the switch)
  // `moved`: the member has changed kind, or come back from their list: what the panel was opened with (the prefill)
  // has had its turn, and from here the box holds their own words only
  const [chosen, setChosen] = useState({ kind: first, keys: false, moved: false })
  const kind = chosen.kind
  const [receiptKind, setReceiptKind] = useState(null)
  // which page is on screen: { name: 'write' | 'reports', from } ('from' the list: the form shows a way back to it)
  const [page, setPage] = useState(() => ({ name: view === 'reports' && !standalone ? 'reports' : 'write', from: '' }))
  // the conversations page names itself: "Your reports", or the report that is open
  const [head, setHead] = useState({ title: REPORTS_TITLE, onBack: null })
  // closing: what the panel was opened with, where nobody typed over it, is not a draft (reportDraft.js carryDraft)
  useEffect(() => () => dropUntyped(), [])

  // The recorder, where this browser can record one tab (never from the error screen: there is no app to show).
  // It is the shell's, so a recording outlives a change of kind and the panel stepping out of the way for it.
  const [recorder] = useState(() => (!standalone && ctx.crash !== true && canRecordTab() ? createRecordingKeeper() : null))
  useEffect(() => {
    if (!recorder) return undefined
    recorder.attach()
    return () => recorder.release()
  }, [recorder])
  const readPhase = useCallback(() => recorder.get().phase, [recorder])
  const phase = useSyncExternalStore(recorder ? recorder.subscribe : noStore, recorder ? readPhase : idle, recorder ? readPhase : idle)
  // the tab is being recorded: the panel is out of the way, and the bar with Stop is on the page in its place
  const away = isLive(phase)

  const switchKind = useCallback((next, words, keys) => {
    if (!REPORT_KINDS.includes(next) || next === kind) return
    carryDraft(kind, next, words)
    setReceiptKind(null)
    setChosen({ kind: next, keys: keys === true, moved: true })
  }, [kind])
  const openReports = useCallback(() => setPage({ name: 'reports', from: '' }), [])
  const writeNew = useCallback((as) => {
    setChosen((c) => ({ kind: REPORT_KINDS.includes(as) ? as : c.kind, keys: false, moved: true }))
    setReceiptKind(null)
    setPage({ name: 'write', from: 'reports' })
  }, [])

  if (page.name === 'reports') {
    return (
      <ReportFrame title={head.title} layout={layout} overModal={overModal} returnTo={returnTo} tall
        onBack={head.onBack || undefined} backLabel={BACK_TO_REPORTS} onClose={onClose}>
        <Suspense fallback={<PageWait />}>
          <Conversations layout={layout} status={status} onHead={setHead} onWrite={writeNew} onNavigate={onNavigate}
            onClose={onClose} />
        </Suspense>
      </ReportFrame>
    )
  }
  return (
    <ReportFrame title={KIND_COPY[receiptKind || kind].title} subtitle={layout === 'card' ? contextLine(ctx) : ''}
      layout={layout} overModal={overModal} returnTo={returnTo} away={away} aside={away ? <RecordingBar keeper={recorder} /> : null}
      onBack={page.from === 'reports' && !receiptKind ? openReports : undefined} backLabel={BACK_TO_REPORTS} onClose={onClose}>
      <WriteView key={kind} kind={kind} prefill={chosen.moved ? '' : prefill} ctx={ctx} layout={layout}
        fresh={page.from === 'reports'} recorder={recorder} away={away}
        standalone={standalone} status={status} answers={answers} focusKinds={chosen.keys}
        onKind={switchKind} onReceiptKind={setReceiptKind} onSeeReports={standalone ? undefined : openReports}
        onNavigate={onNavigate} onClose={onClose} />
    </ReportFrame>
  )
}

// The host reaches the loaded chunk through these two (HelpHost.jsx). It may not import this file or reportDraft.js
// itself: that would put the panel's code in the entry.
//   resetDrafts  another member has taken the page: every draft, receipt and send still out is dropped
//   takeFocus    the shortcut pressed while a panel is open and focus is elsewhere in the page
//   stopRecording  a Help door pressed while the tab is being recorded: the recording stops (what it has is kept) and
//                the panel comes back. True when there was one.
ReportPanel.resetDrafts = resetDrafts
ReportPanel.takeFocus = takeFocus
ReportPanel.stopRecording = stopLiveRecording
