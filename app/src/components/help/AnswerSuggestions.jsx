// Answers that might already help, shown with the words a member is typing in the report panel (2026-12-26).
// Each is one of the Support page's Quick Answers: a row that opens in place, and under the answer one button,
// "That answered it", which closes the panel with nothing sent. Typing on, or pressing Send, ignores them.
//
// The head is a button: it folds the answers away and brings them back. Where there is room above the text box
// (the card; a sheet with no keyboard over it) they start open. With a phone's keyboard up there is room for one
// line only, so they start folded: "This might answer it  2". Pressing that line takes focus off the box, the
// keyboard goes down, and the answers open in the room it leaves.
//
// ⛔ A LINK INSIDE AN ANSWER LEAVES THE PANEL. An answer can point at a page ("Settings, then Billing"). On a phone
// the panel is a sheet over the whole page, so the page changing behind it looked like a dead link. A plain press
// of one tells the panel (`onLeave`), which closes with the member's words kept as a draft, and they land on the
// page. A press that opens somewhere else (a modifier key, a new tab, an email) leaves the panel where it is.
import { useId, useState } from 'react'
import UIcon from '../ui/UIcon'
import { MIGHT_ANSWER_TITLE } from '../../lib/supportWords'
import useHeldPlace from './useHeldPlace'
import { ANSWERED_LABEL, ANSWERS_HIDE } from './reportCopy'
import css from './ReportPanel.module.css'

/** Is this press a link that takes THIS page somewhere else? */
function leavesThePage(e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return false   // a new tab is the member's call
  const link = e.target?.closest?.('a[href]')
  if (!link) return false
  const target = String(link.getAttribute('target') || '').toLowerCase()
  if (target && target !== '_self') return false
  return !/^(mailto|tel):/i.test(link.getAttribute('href') || '')
}

export default function AnswerSuggestions({ matches, roomy = true, onHide, onAnswered, onLeave }) {
  const [openId, setOpenId] = useState(null)
  // null: follow the room there is. true / false: what the member chose with the head, until the room goes again.
  const [chosen, setChosen] = useState(null)
  const [wasRoomy, setWasRoomy] = useState(roomy)
  if (wasRoomy !== roomy) {
    setWasRoomy(roomy)
    if (!roomy) setChosen(null)      // the keyboard came up: back to one line
  }
  const uid = useId()
  const hold = useHeldPlace()
  if (!matches || matches.length === 0) return null
  const expanded = chosen ?? roomy
  const listId = `${uid}-list`
  return (
    <section className={css.suggest} aria-label={MIGHT_ANSWER_TITLE} data-report-answers="" data-open={expanded ? '' : undefined}>
      <div className={css.suggestHead}>
        <button type="button" className={css.suggestToggle} aria-expanded={expanded} aria-controls={listId}
          data-report-answers-toggle="" onClick={(e) => { hold(e.currentTarget); setChosen(!expanded) }}>
          <UIcon name="chevronRight" size={14} gold={false} className={css.suggestChevron} />
          <span className={css.suggestTitle}>{MIGHT_ANSWER_TITLE}</span>
          <span className={css.suggestCount} aria-hidden="true">{matches.length}</span>
        </button>
        <button type="button" className={css.suggestHide} aria-label={ANSWERS_HIDE} onClick={onHide}>
          <UIcon name="x" size={14} gold={false} />
        </button>
      </div>
      {/* that they appeared, and how many, is said by the form's own status line (ReportPanel.jsx): it is there before
          these are, so a screen reader announces it */}
      <div id={listId} hidden={!expanded}>
        {expanded ? matches.map((f) => {
          const open = openId === f.id
          const regionId = `${uid}-${f.id}`
          return (
            <div key={f.id} className={css.suggestItem} data-open={open ? '' : undefined}>
              <button type="button" className={css.suggestQ} aria-expanded={open} aria-controls={regionId}
                data-report-answer={f.id} onClick={(e) => { hold(e.currentTarget); setOpenId(open ? null : f.id) }}>
                <UIcon name="chevronRight" size={14} gold={false} className={css.suggestChevron} />
                <span className={css.suggestWords}>{f.q}</span>
              </button>
              <div id={regionId} className={css.suggestA} hidden={!open}>
                {open ? (
                  <>
                    <div className={css.answerText} data-report-answer-text=""
                      onClick={(e) => { if (leavesThePage(e)) onLeave?.() }}>{f.a}</div>
                    <button type="button" className={css.btn} data-report-answered="" onClick={() => onAnswered?.(f.id)}>{ANSWERED_LABEL}</button>
                  </>
                ) : null}
              </div>
            </div>
          )
        }) : null}
      </div>
    </section>
  )
}
