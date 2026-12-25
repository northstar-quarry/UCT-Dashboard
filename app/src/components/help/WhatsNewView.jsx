// The "What's new" list (Release 6 spec B6): what the Help menu shows in place of its rows when that row is pressed.
// A head that stays put (back, title), the weeks newest first in a part that scrolls, and a foot that asks for a
// report. The menu stays open around it: a popover wider than 1024, the house bottom sheet at 1024 and narrower
// (HelpMenu.jsx decides which and hands this the same props).
//
// A lazy chunk of its own, loaded on the first press of the row. It fetches nothing: HelpMenu reads the weeks
// (useWhatsNew.js) and passes them in.
import { useEffect, useId, useRef } from 'react'
import UIcon from '../ui/UIcon'
import WhatsNewWeek from './WhatsNewWeek'
import {
  BACK_NAME, CLOSE_NAME, EMPTY_LINE, FAILED_LINE, FOOT_ASK, FOOT_REPORT, RETRY_LABEL, WHATS_NEW_TITLE, weekHeading,
} from './whatsNewCopy'
import styles from './WhatsNewView.module.css'

/**
 * @param {Array}    weeks     [{ week, label, groups }] newest first (whatsNewCopy.js cleanWeeks)
 * @param {string}   state     'loading' | 'failed' | 'ready'
 * @param {Function} onBack    back to the Help menu's rows
 * @param {Function} onReport  the foot's "Report a problem"
 * @param {Function} onRetry   "Try again" after a failed load
 * @param {Function} [onShown] called once, when the list itself is on screen (the row's dot goes then)
 * @param {Function} [onClose] given in the bottom sheet only: draws the sheet's own close button in the head
 * @param {number}   [thisYear] the year a week's heading leaves out (tests pin it)
 */
export default function WhatsNewView({ weeks, state = 'loading', onBack, onReport, onRetry, onShown, onClose, thisYear }) {
  const titleId = useId()
  const titleRef = useRef(null)
  const list = Array.isArray(weeks) ? weeks : []

  // Arriving puts focus on the title: a screen reader says where the member now is, and Escape and Tab start here.
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }) }, [])

  // The list has been shown: said once, however often it is drawn again.
  const said = useRef(false)
  const shown = state === 'ready' && list.length > 0
  useEffect(() => {
    if (!shown || said.current) return
    said.current = true
    onShown?.()
  }, [shown, onShown])

  return (
    <div className={styles.view} data-whats-new-view="" data-whats-new-state={state}>
      <div className={styles.head}>
        <button type="button" className={styles.iconBtn} aria-label={BACK_NAME} data-whats-new-back="" onClick={() => onBack?.()}>
          <UIcon name="chevronLeft" size={18} gold={false} />
        </button>
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className={styles.title}>{WHATS_NEW_TITLE}</h2>
        {onClose ? (
          <button type="button" className={styles.iconBtn} aria-label={CLOSE_NAME} data-whats-new-close="" onClick={() => onClose()}>
            <UIcon name="x" size={18} gold={false} />
          </button>
        ) : null}
      </div>

      {/* the part that scrolls: a keyboard can reach it, so the arrow keys scroll a long list */}
      <div className={styles.scroll} role="region" aria-labelledby={titleId} tabIndex={0} data-whats-new-scroll=""
        aria-busy={state === 'loading' ? 'true' : undefined}>
        {state === 'loading' && (
          <div className={styles.wait} data-whats-new-wait="" aria-hidden="true">
            <span className={styles.bar} />
            <span className={styles.bar} />
            <span className={styles.bar} />
          </div>
        )}
        {state === 'failed' && (
          <div className={styles.note} role="alert">
            <p className={styles.noteLine}>{FAILED_LINE}</p>
            <button type="button" className={styles.btn} onClick={() => onRetry?.()}>{RETRY_LABEL}</button>
          </div>
        )}
        {state === 'ready' && !list.length && (
          <div className={styles.note}><p className={styles.noteLine}>{EMPTY_LINE}</p></div>
        )}
        {shown && list.map((w) => (
          <WhatsNewWeek key={w.week} label={weekHeading(w.week, w.label, thisYear)} groups={w.groups} level={3} />
        ))}
      </div>

      <div className={styles.foot}>
        <span className={styles.ask}>{FOOT_ASK}</span>
        <button type="button" className={styles.btn} data-whats-new-report="" onClick={() => onReport?.()}>{FOOT_REPORT}</button>
      </div>
    </div>
  )
}
