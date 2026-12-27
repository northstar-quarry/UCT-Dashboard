/**
 * "Check this bar" in the admin conversation drawer (Release 4): one reported bar beside our data provider's.
 *
 * It sits directly under "What was sent", above the developers' block, on a report that carries a bar. It shows the
 * sentence the member read when they sent the report (`barLine`, the server's), and one button. Pressed, it asks the
 * server to compare that one bar and prints the answer as the server worded it: the headline, a table of what the
 * member saw, what we have stored now and what the provider has, the notes, and a reply the owner can put in the
 * reply box.
 *
 * ⛔ NOTHING HERE IS WORKED OUT IN THE BROWSER. Which values differ, whether the bar "matches", every sentence: the
 * server's. This file lays them out. A value that differs is bold AND says "differs" (never colour alone).
 * ⛔ READ ONLY, AND IT SENDS NOTHING. The check changes no stored bar. "Use this reply" hands the text to the
 * drawer's reply box for the owner to edit; only his own press on Send sends it. The way to correct stored bars is
 * printed as text, the server's two sentences: what to ask the developers for, then (smaller) the developers' own
 * line. No button, no link, and nothing here runs it.
 * A REFUSAL IS FINAL. When the server answers 403 or 404 (this account cannot run a check; the report is gone or has
 * no bar), its own sentence is printed and the button is taken away for that report: a second press would get the
 * same answer. Every other failure keeps the button.
 *
 * props: ticketId, barLine (the sentence), onUseReply(text) (the drawer's reply box takes the text; false when it
 * could not, because an internal note is half written).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { EDIT_FIRST_NOTE_OPEN } from './handoffCopy'
import s from './BarCheck.module.css'

const CHECK = 'Check this bar'
const CHECK_AGAIN = 'Check again'
const CHECK_HINT = 'Compares this one bar with our data provider. Read only: nothing is changed and nothing is sent.'
const CHECKING = 'Checking this bar...'
const TOO_MANY = 'That is 20 checks this hour. Try again later.'
const FAILED = 'The check did not finish. Nothing was changed. Try again.'
// a 403 or a 404 whose body carries no sentence of the server's
const REFUSED = 'The check cannot run for this report. Nothing was changed.'
const SUGGESTED = 'Suggested reply'
const USE_REPLY = 'Use this reply'
const USE_HINT = 'Puts this text in the reply box for you to edit. Nothing is sent until you press Send.'
const DIFFERS = 'differs'
const NONE = 'None'
const ROWS = [['o', 'Open'], ['h', 'High'], ['l', 'Low'], ['c', 'Close'], ['vol', 'Volume']]

const words = (v) => (typeof v === 'string' ? v.trim() : '')

/** "12:00:05 ET" for the second the server made its answer (it keeps one for a minute, so a second press can show
 *  the first press's answer: the time says which). Nothing for no time. */
function clockOf(seconds) {
  if (!Number.isFinite(seconds)) return ''
  try {
    return `${new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(new Date(seconds * 1000))} ET`
  } catch { return '' }
}

/** The server's own sentence from a refusal ({ detail: "This report was not found" }), with its full stop; '' when
 *  the body carries none. */
function sentenceOf(body) {
  const said = words(body && typeof body === 'object' ? body.detail : '').slice(0, 200)
  if (!said) return ''
  return /[.!?]$/.test(said) ? said : `${said}.`
}

/** The server's answer as this file prints it, or null for a body that is not one. Only its strings are kept. */
function answerOf(body) {
  if (!body || typeof body !== 'object') return null
  const headline = words(body.headline)
  if (!headline) return null
  const fix = body.fix_action && typeof body.fix_action === 'object' ? body.fix_action : {}
  return {
    headline,
    caption: words(body.caption),
    columns: (Array.isArray(body.columns) ? body.columns : [])
      .filter(c => c && typeof c === 'object' && words(c.title))
      .map(c => ({
        key: words(c.key) || words(c.title),
        title: words(c.title),
        values: c.values && typeof c.values === 'object' ? c.values : {},
        differs: Array.isArray(c.differs) ? c.differs : [],
        empty: words(c.empty),
      })),
    notes: (Array.isArray(body.notes) ? body.notes : []).map(words).filter(Boolean),
    reply: words(body.reply),
    // the way to correct stored bars, in the server's words: what to ask for, then the developers' own line
    fix: words(fix.how),
    fixDetail: words(fix.how) ? words(fix.detail) : '',
    checked: clockOf(body.checked_at),
  }
}

/** One column's cells, top to bottom. A value: { text, differs }. A run of rows with no value is ONE cell over the
 *  run ({ span, text }): the column's own words when the run starts at the top ("Not on this server."), else
 *  "None" (a bar with no volume). The rows under a spanning cell hold null. */
function cellsOf(column) {
  const has = (i) => Boolean(words(column.values[ROWS[i][0]]))
  const cells = []
  for (let i = 0; i < ROWS.length; i += 1) {
    if (has(i)) {
      cells.push({ text: words(column.values[ROWS[i][0]]), differs: column.differs.includes(ROWS[i][0]) })
      continue
    }
    let end = i
    while (end + 1 < ROWS.length && !has(end + 1)) end += 1
    cells.push({ span: end - i + 1, text: (i === 0 && column.empty) || NONE })
    for (; i < end; i += 1) cells.push(null)
  }
  return cells
}

export default function BarCheck({ ticketId, barLine, onUseReply }) {
  const [busy, setBusy] = useState(false)             // a check is out
  const [answer, setAnswer] = useState(null)          // { of: the report it is about, ...answerOf() }
  const [failure, setFailure] = useState(null)        // { of, text, final }: final is a refusal (403, 404)
  const [refused, setRefused] = useState('')          // the reply box could not take the text
  const busyRef = useRef(false)                       // the same, readable inside the press that set it
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  // The report on screen now, for an answer that arrives after the drawer moved to another one.
  const ticketRef = useRef(ticketId)
  useEffect(() => { ticketRef.current = ticketId }, [ticketId])
  const onUseReplyRef = useRef(onUseReply)
  useEffect(() => { onUseReplyRef.current = onUseReply }, [onUseReply])
  // A refusal takes the button away. When the button held the keyboard focus, the sentence takes it (never lost).
  const buttonRef = useRef(null)
  const failureRef = useRef(null)
  const focusFailureRef = useRef(false)
  useEffect(() => {
    if (!focusFailureRef.current) return
    focusFailureRef.current = false
    failureRef.current?.focus()
  }, [failure])
  const id = useId()
  const hintId = `${id}-hint`
  const useHintId = `${id}-use`

  const line = words(barLine)
  if (!ticketId || !line) return null
  // An answer, and a failure, is shown only on the report it was made for.
  const shown = answer && answer.of === ticketId ? answer : null
  const failed = failure && failure.of === ticketId ? failure : null
  const grid = shown ? shown.columns.map(cellsOf) : []

  async function check() {
    if (busyRef.current) return
    const asked = ticketId
    busyRef.current = true
    setBusy(true)
    setAnswer(null)
    setFailure(null)
    setRefused('')
    let got = null
    let said = FAILED
    let final = false
    try {
      // The server takes a JSON object and nothing else. The report's id is the only thing in the address.
      const r = await fetch(`/api/auth/admin/tickets/${encodeURIComponent(asked)}/bar-check`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      if (r.status === 429) said = TOO_MANY
      else if (r.status === 403 || r.status === 404) {
        final = true
        said = REFUSED                                    // stands when the body cannot be read
        said = sentenceOf(await r.json()) || REFUSED
      } else if (r.ok) got = answerOf(await r.json())
    } catch { /* no answer: said below */ }
    busyRef.current = false
    if (!aliveRef.current) return
    setBusy(false)
    if (ticketRef.current !== asked) return
    if (got) { setAnswer({ of: asked, ...got }); return }
    focusFailureRef.current = final && !!buttonRef.current && document.activeElement === buttonRef.current
    setFailure({ of: asked, text: said, final })
  }

  function handReply() {
    const took = onUseReplyRef.current?.(shown.reply)
    setRefused(took === false ? EDIT_FIRST_NOTE_OPEN : '')
  }

  return (
    <div className={s.panel} data-bar-check="">
      <p className={s.line}>{line}</p>
      {/* Always in the page, so a screen reader hears it change: "Checking this bar...", then the answer's headline. */}
      <p className={s.headline} role="status">{busy ? CHECKING : shown ? shown.headline : ''}</p>

      {shown && shown.columns.length > 0 && (
        <table className={s.table}>
          {shown.caption && <caption>{shown.caption}</caption>}
          <thead>
            <tr>
              <td className={s.corner} />
              {shown.columns.map(c => <th key={c.key} scope="col">{c.title}</th>)}
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([key, label], r) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                {shown.columns.map((c, i) => {
                  const cell = grid[i][r]
                  if (!cell) return null
                  if (cell.span) return <td key={c.key} rowSpan={cell.span} className={s.empty}>{cell.text}</td>
                  return (
                    <td key={c.key} data-differs={cell.differs ? '' : undefined}>
                      {cell.differs
                        ? <><strong>{cell.text}</strong> <span className={s.differs}>{DIFFERS}</span></>
                        : cell.text}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {shown && shown.notes.length > 0 && (
        <ul className={s.notes}>{shown.notes.map(n => <li key={n}>{n}</li>)}</ul>
      )}
      {shown && shown.reply && (
        <div className={s.reply}>
          <h3 className={s.label}>{SUGGESTED}</h3>
          <p className={s.ready}>{shown.reply}</p>
          <div className={s.buttons}>
            <button type="button" className={s.btnPrimary} aria-describedby={useHintId} onClick={handReply}>{USE_REPLY}</button>
          </div>
          <p className={s.small} id={useHintId}>{USE_HINT}</p>
          {refused && <p className={s.bad} role="alert">{refused}</p>}
        </div>
      )}
      {shown && shown.fix && (
        <div className={s.fix} data-fix-action="">
          <p className={s.detail}>{shown.fix}</p>
          {shown.fixDetail && <p className={s.small}>{shown.fixDetail}</p>}
        </div>
      )}
      {shown && shown.checked && <p className={s.small}>Checked at {shown.checked}.</p>}

      {failed && <p className={s.bad} role="alert" ref={failureRef} tabIndex={failed.final ? -1 : undefined}>{failed.text}</p>}
      {/* a refusal is the server's last word on this report: nothing to press again */}
      {!(failed && failed.final) && (
        <>
          <div className={s.buttons}>
            {/* aria-disabled, never the disabled attribute: the button keeps focus while the check is out */}
            <button type="button" ref={buttonRef} className={shown ? s.btn : s.btnPrimary} aria-disabled={busy ? 'true' : undefined}
              aria-describedby={hintId} onClick={check}>
              {shown ? CHECK_AGAIN : CHECK}
            </button>
          </div>
          <p className={s.small} id={hintId}>{CHECK_HINT}</p>
        </>
      )}
    </div>
  )
}
