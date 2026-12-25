// Where the report panel sits (Release 2 spec B4).
//   wider than 1024      a small card in the bottom right corner, 16 px in: no scrim, nothing inert, no scroll lock, the
//                        page behind it stays live (the thing being reported is still on screen and still works)
//   1024 or narrower     the app's Sheet: docked beside the page in a landscape tablet window, else a bottom sheet
//   another dialog is up a modal Sheet over it (a card would sit under that dialog's scrim)
// Above its opener: a panel opened from inside a layer drawn above the app's own rungs (the ticker popup, z 8600)
// is lifted one above that layer. The Sheet cannot work this out for the panel (it looks from where it is rendered,
// and the panel is rendered in the Help host, under the page), so the frame does, from the opener.
// The same for a layer INSIDE the page that is drawn above every Sheet (Release 4: on a phone Create Indicator's panel
// is a bottom sheet at z 8500, in the same place as this panel's own, and covered it).
// A picture of the page (Release 3) leaves the panel out: the card, and what it puts inside a Sheet, carry
// data-report-skip (shot/pageShot.js).
// Focus: the panel focuses its own text box; closing hands focus back to the opener when it is still on the page.
// The card can hold focus itself (tabIndex -1): a press on its own padding leaves focus in the card, never on the
// page's body, where Escape would be dead.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Sheet from '../mobile/Sheet'
import { MODAL_Z, openerLayer } from '../mobile/backgroundInert'
import UIcon from '../ui/UIcon'
import { CLOSE_LABEL } from './reportCopy'
import useReportLayout from './useReportLayout'
import css from './ReportPanel.module.css'

const activeEl = () => (typeof document !== 'undefined' ? document.activeElement : null)

/** The card's own rung (--z-drawer, tokens.css). */
const CARD_Z = 400

/** A computed value that is set to something (jsdom gives '' where a browser gives 'none'). */
const isSet = (v) => !!v && v !== 'none'

/**
 * How high a layer INSIDE the page is drawn, read from the opener (`openerLayer` reads only <body> portals): the
 * z-index of the opener's OUTERMOST positioned ancestor that has one, since what is inside that ancestor is drawn inside
 * its layer. An ancestor that makes a layer of its own with no z-index (a transform, an opacity, a filter, isolation)
 * holds what is inside it at the page's own level: 0. null: no such ancestor, or the opener is not in the page (#root).
 */
function pageLayerZ(opener) {
  const root = typeof document !== 'undefined' ? document.getElementById('root') : null
  if (!root || !opener || !opener.isConnected || !root.contains(opener)) return null
  let z = null
  for (let n = opener; n && n !== root; n = n.parentElement) {
    const cs = getComputedStyle(n)
    const own = parseInt(cs.zIndex, 10)
    if (Number.isFinite(own) && !!cs.position && cs.position !== 'static') z = own
    else if (z !== null && (isSet(cs.transform) || isSet(cs.filter) || cs.isolation === 'isolate' || (cs.opacity !== '' && Number(cs.opacity) < 1))) z = 0
  }
  return z
}

/** One above the layer the opener sits in, when that layer is at or above `own` (the panel's usual rung); else null.
 *  A layer inside the page counts only when it is drawn above every Sheet (`MODAL_Z`): under that, the panel's own
 *  rungs are as they were. */
function liftAbove(opener, own) {
  const z = openerLayer(opener)?.z
  if (Number.isFinite(z)) return z >= own ? z + 1 : null
  const inPage = pageLayerZ(opener)
  return Number.isFinite(inPage) && inPage > MODAL_Z ? inPage + 1 : null
}

/** An input method is composing: the key (Escape cancels the composition) is its own. Safari reports only keyCode 229. */
const composing = (e) => !!e.nativeEvent?.isComposing || e.keyCode === 229

function Card({ title, subtitle, returnTo, lift, onClose, children }) {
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
    if (e.key !== 'Escape' || e.defaultPrevented || composing(e)) return
    e.stopPropagation()
    onClose?.()
  }

  return createPortal(
    <div ref={cardRef} className={`uct-sig ${css.card}`} role="dialog" aria-modal="false" aria-labelledby={titleId}
      tabIndex={-1} data-report-card="" data-report-skip="" style={lift != null ? { zIndex: lift } : undefined}
      onKeyDown={onKeyDown}>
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
  // Read once, as the panel opens, from the opener: the element the door named, else whatever holds focus (nothing in
  // the panel has taken it yet).
  const [lift] = useState(() => {
    const opener = returnTo || activeEl()
    return { card: liftAbove(opener, CARD_Z), sheet: liftAbove(opener, MODAL_Z) }
  })
  if (where === 'card') {
    return (
      <Card title={title} subtitle={subtitle} returnTo={returnTo} lift={lift.card} onClose={onClose}>{children}</Card>
    )
  }
  return (
    <Sheet open onClose={onClose} variant={where} maxWidth={420} labelledByTitle returnFocusTo={returnTo}
      zIndex={lift.sheet ?? undefined}
      title={<h2 className={css.sheetTitle}>{title}</h2>}
      className={`uct-sig ${css.sheet} ${where === 'bottom-sheet' ? css.sheetBottom : ''}`}
      bodyClassName={css.sheetBody}>
      {/* The mark a picture of the page looks for (shot/pageShot.js skipSet): the Sheet's own nodes are not the
          panel's to mark, so what the panel puts inside carries it, and the capture leaves out the whole layer that
          holds it. The wrapper has no box (display: contents): the Sheet lays the panel out as before. */}
      <div className={css.skip} data-report-skip="">{children}</div>
    </Sheet>
  )
}
