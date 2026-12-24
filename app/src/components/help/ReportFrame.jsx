// Where the report panel sits (Release 2 spec B4).
//   wider than 1024      a small card in the bottom right corner, 16 px in: no scrim, nothing inert, no scroll lock, the
//                        page behind it stays live (the thing being reported is still on screen and still works)
//   1024 or narrower     the app's Sheet: docked beside the page in a landscape tablet window, else a bottom sheet
//   another dialog is up a modal Sheet over it (a card would sit under that dialog's scrim)
// Focus: the panel focuses its own text box; closing hands focus back to the opener when it is still on the page.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Sheet from '../mobile/Sheet'
import UIcon from '../ui/UIcon'
import { CLOSE_LABEL } from './reportCopy'
import useReportLayout from './useReportLayout'
import css from './ReportPanel.module.css'

const activeEl = () => (typeof document !== 'undefined' ? document.activeElement : null)

function Card({ title, subtitle, returnTo, onClose, children }) {
  const titleId = useId()
  const cardRef = useRef(null)
  // where focus was before the card took it: the fallback when no opener was named (the command bar)
  const [before] = useState(activeEl)
  const returnRef = useRef(returnTo)
  useLayoutEffect(() => { returnRef.current = returnTo }, [returnTo])

  // Closing, however it closes (Close, Escape, the shortcut, the host): focus goes back to the opener, but only when
  // it was in the card. A member who has clicked back into the page keeps their place.
  // ⛔ A layout effect: its cleanup runs while the card is still in the document, so "was focus inside it" can be read.
  useLayoutEffect(() => {
    const card = cardRef.current
    return () => {
      const at = activeEl()
      if (at && at !== document.body && !(card && card.contains(at))) return
      const named = returnRef.current
      const back = named && named.isConnected ? named : before
      if (back && back.isConnected && back !== document.body && typeof back.focus === 'function') back.focus()
    }
  }, [before])

  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.stopPropagation()
    onClose?.()
  }

  return createPortal(
    <div ref={cardRef} className={`uct-sig ${css.card}`} role="dialog" aria-modal="false" aria-labelledby={titleId}
      data-report-card="" onKeyDown={onKeyDown}>
      <div className={css.cardHead}>
        <div className={css.headText}>
          <h2 id={titleId} className={css.title}>{title}</h2>
          {subtitle ? <p className={css.context}>{subtitle}</p> : null}
        </div>
        <button type="button" className={css.close} aria-label={CLOSE_LABEL} onClick={() => onClose?.()}>
          <UIcon name="x" size={18} gold={false} />
        </button>
      </div>
      <div className={css.cardBody}>{children}</div>
    </div>,
    document.body,
  )
}

/**
 * `layout` comes from useReportLayout.js (the panel reads it too, for the order of its parts); without it the frame
 * works it out. `subtitle` is the context line under the title, drawn by the card only: in a sheet the panel places
 * it itself.
 */
export default function ReportFrame({ title, subtitle, layout, overModal = false, returnTo = null, onClose, children }) {
  const own = useReportLayout(overModal)
  const where = layout || own
  if (where === 'card') {
    return <Card title={title} subtitle={subtitle} returnTo={returnTo} onClose={onClose}>{children}</Card>
  }
  return (
    <Sheet open onClose={onClose} variant={where} maxWidth={420} labelledByTitle returnFocusTo={returnTo}
      title={<h2 className={css.sheetTitle}>{title}</h2>}
      className={`uct-sig ${css.sheet} ${where === 'bottom-sheet' ? css.sheetBottom : ''}`}
      bodyClassName={css.sheetBody}>
      {children}
    </Sheet>
  )
}
