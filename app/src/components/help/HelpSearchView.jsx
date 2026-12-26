// "Search help" inside the Help menu (2026-12-26): what the menu shows in place of its rows when that row is
// pressed. A box to type in, the Support page's own Quick Answers that match (each opens in place), and a foot that
// turns what was typed into a question for the team. Before anything is typed it lists the answers about the page
// the member is on. The menu stays open around it: a popover wider than 1024, the house bottom sheet at 1024 and
// narrower (HelpMenu.jsx decides which, as it does for "What's new", whose frame this shares).
//
// A lazy chunk of its own. Matching happens here in the browser (answerMatch.js): nothing typed is sent anywhere.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import UIcon from '../ui/UIcon'
import { HELP_SEARCH_HREF } from '../helpAnchors'
import { suggestFaqs, termsOf } from './answerMatch'
import { answersForPath, loadAnswers } from './helpAnswers'
import {
  HELP_SEARCH_TITLE, SEARCH_ALL, SEARCH_ASK, SEARCH_ASK_LEAD, SEARCH_FAILED, SEARCH_HERE, SEARCH_HINT, SEARCH_LABEL,
  SEARCH_NONE, SEARCH_PLACEHOLDER, SEARCH_RETRY, resultsLine,
} from './helpSearchCopy'
import { BACK_NAME, CLOSE_NAME } from './whatsNewCopy'
import frame from './WhatsNewView.module.css'
import css from './HelpSearchView.module.css'

/** A search starts at this many letters: fewer match half the list. */
const MIN_LETTERS = 3
const RESULTS_MAX = 8

/**
 * @param {string}   pathname   the page the member is on (its answers are listed before anything is typed)
 * @param {Function} onBack     back to the Help menu's rows
 * @param {Function} onAsk      (words) => void: the foot's "Ask a question", carrying what was typed
 * @param {Function} onGo       (href) => void: a link out of the menu (the Support page)
 * @param {Function} onLeave    a link inside an answer was pressed: the menu closes behind it
 * @param {Function} [onClose]  given in the bottom sheet only: draws the sheet's own close button in the head
 */
export default function HelpSearchView({ pathname = '', onBack, onAsk, onGo, onLeave, onClose }) {
  const titleId = useId()
  const uid = useId()
  const inputRef = useRef(null)
  const scrollRef = useRef(null)
  const [faqs, setFaqs] = useState(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState(null)

  // Arriving puts focus in the box: the member came here to type.
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    let on = true
    loadAnswers().then((list) => {
      if (!on) return
      if (list) setFaqs(list)
      else setFailed(true)
    })
    return () => { on = false }
  }, [tries])

  const typed = q.trim()
  // "how do I" is three words that say nothing yet: the member is still on their way to the word that does
  const searching = typed.length >= MIN_LETTERS && termsOf(typed).length > 0
  const results = useMemo(() => {
    if (!faqs) return []
    return searching ? suggestFaqs(typed, faqs, RESULTS_MAX, { prefix: true }) : answersForPath(faqs, pathname)
  }, [faqs, searching, typed, pathname])

  // Up and Down walk from the box through the answers and back.
  function onKeyDown(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const stops = [inputRef.current, ...Array.from(scrollRef.current?.querySelectorAll('[data-help-answer]') || [])].filter(Boolean)
    const at = stops.indexOf(document.activeElement)
    if (at < 0) return
    const to = stops[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (!to) return
    e.preventDefault()
    to.focus()
  }
  const toSupport = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return   // a new tab is the member's call
    if (typeof onGo !== 'function') return
    e.preventDefault()
    onGo(HELP_SEARCH_HREF)
  }
  // a link inside an answer goes to its page: the menu does not stay open over it
  const onAnswerClick = (e) => { if (e.target?.closest?.('a')) onLeave?.() }

  return (
    <div className={frame.view} data-help-search="" onKeyDown={onKeyDown}>
      <div className={frame.head}>
        <button type="button" className={frame.iconBtn} aria-label={BACK_NAME} data-help-search-back="" onClick={() => onBack?.()}>
          <UIcon name="chevronLeft" size={18} gold={false} />
        </button>
        <h2 id={titleId} className={frame.title}>{HELP_SEARCH_TITLE}</h2>
        {onClose ? (
          <button type="button" className={frame.iconBtn} aria-label={CLOSE_NAME} onClick={() => onClose()}>
            <UIcon name="x" size={18} gold={false} />
          </button>
        ) : null}
      </div>

      <div className={css.box}>
        <UIcon name="search" size={15} gold={false} className={css.boxIcon} />
        <input ref={inputRef} type="search" className={css.input} value={q} placeholder={SEARCH_PLACEHOLDER}
          aria-label={SEARCH_LABEL} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
          data-help-search-input="" onChange={(e) => { setQ(e.target.value); setOpenId(null) }} />
      </div>

      <div ref={scrollRef} className={`${frame.scroll} ${css.results}`} role="region" aria-labelledby={titleId}
        aria-busy={!faqs && !failed ? 'true' : undefined}>
        {/* said politely as the answers change under the box */}
        <p role="status" className={css.srOnly}>{faqs && searching ? resultsLine(results.length) : ''}</p>
        {failed && !faqs ? (
          <div className={frame.note} role="alert">
            <p className={frame.noteLine}>{SEARCH_FAILED}</p>
            <button type="button" className={frame.btn} onClick={() => { setFailed(false); setTries((n) => n + 1) }}>{SEARCH_RETRY}</button>
          </div>
        ) : !faqs ? (
          <div className={frame.wait} aria-hidden="true">
            <span className={frame.bar} />
            <span className={frame.bar} />
            <span className={frame.bar} />
          </div>
        ) : (
          <>
            {!searching && results.length > 0 ? <p className={css.kicker}>{SEARCH_HERE}</p> : null}
            {!searching && results.length === 0 ? <p className={frame.noteLine}>{SEARCH_HINT}</p> : null}
            {searching && results.length === 0 ? <p className={frame.noteLine} data-help-search-none="">{SEARCH_NONE}</p> : null}
            {results.length > 0 ? (
              <ul className={css.list}>
                {results.map((f) => {
                  const open = openId === f.id
                  const regionId = `${uid}-${f.id}`
                  return (
                    <li key={f.id} className={css.item} data-open={open ? '' : undefined}>
                      <button type="button" className={css.q} aria-expanded={open} aria-controls={regionId}
                        data-help-answer={f.id} onClick={() => setOpenId(open ? null : f.id)}>
                        <UIcon name="chevronRight" size={14} gold={false} className={css.chevron} />
                        <span className={css.words}>{f.q}</span>
                      </button>
                      <div id={regionId} className={css.a} hidden={!open} onClick={onAnswerClick}>
                        {open ? f.a : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : null}
            <a className={css.all} href={HELP_SEARCH_HREF} onClick={toSupport}>{SEARCH_ALL}</a>
          </>
        )}
      </div>

      <div className={frame.foot}>
        <span className={frame.ask}>{SEARCH_ASK_LEAD}</span>
        <button type="button" className={frame.btn} data-help-search-ask="" onClick={() => onAsk?.(typed)}>{SEARCH_ASK}</button>
      </div>
    </div>
  )
}
