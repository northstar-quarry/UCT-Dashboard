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
// A page inside the panel that has somewhere to go back to (one conversation, back to the list) gets a back button
// before the title, in the card and in the sheet alike. `tall`: the conversations get a card of a set height, so
// the list and a thread scroll inside it and the card does not change size as they load.
// ONE CONTENT, WHICHEVER FRAME IS AROUND IT (2026-12-26). The card and the Sheet are different trees, so a window
// crossing 1024 (a rotated tablet) swaps one for the other. What the panel holds must not be mounted again when
// that happens: a picture taken, the words of an alert and an open conversation would all be lost. So the content is
// rendered ONCE, into a node this file owns (a portal), and whichever frame is up takes that node in (Slot). The
// frame can change, and the pages inside can change, and neither remounts the other. Two things follow:
//   - a key pressed in the content does not pass through the card in React's tree, so the card's Escape is also
//     heard on the content's own wrapper (the Sheet listens on the document and needs nothing);
//   - focus that was in the content when the frame changed is put back once the new frame has it;
//   - an event in the content reaches React's handlers ABOVE this frame twice: once through the portal that renders
//     the content, and once from the node the frame took it into. Nothing above the Help host handles events today
//     (HelpHost.jsx is mounted beside the page, not around it). A handler added up there must not count on running
//     once for one press; handlers inside the content, on the card and on the Sheet run once each.
// OUT OF THE WAY (2026-12-26). While the tab is being recorded for the report (recording/screenRecorder.js) the
// panel must not be in the recording, and the page under it must be usable. `away` takes the frame down and leaves
// the content rendered in its own node, in no frame at all: nothing in it is mounted again, so the words, the
// picture and the recorder itself are all still there when the frame comes back. `aside` is what stands on the page
// meanwhile (recording/RecordingBar.jsx).
// Focus: the panel focuses its own text box; closing hands focus back to the opener when it is still on the page.
// The card can hold focus itself (tabIndex -1): a press on its own padding leaves focus in the card, never on the
// page's body, where Escape would be dead.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { menusOf } from '../chart/menusOf'
import Sheet from '../mobile/Sheet'
import { MODAL_Z, openerLayer } from '../mobile/backgroundInert'
import { SheetSkin } from '../mobile/sheetSkin'
import UIcon from '../ui/UIcon'
import { BACK_LABEL, CLOSE_LABEL } from './reportCopy'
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

function BackButton({ label, onBack }) {
  return (
    <button type="button" className={css.back} aria-label={label} data-report-back="" onClick={() => onBack?.()}>
      <UIcon name="chevronLeft" size={18} gold={false} />
    </button>
  )
}

/** Escape closes the card, unless something inside already answered the key or an input method is composing. */
function escapeCloses(e, onClose) {
  if (e.key !== 'Escape' || e.defaultPrevented || composing(e)) return
  e.stopPropagation()
  onClose?.()
}

/** Where the content sits in the frame that is up: an empty box of the frame's own, which takes the content's node
 *  in when it mounts and lets go of it when it leaves. */
function Slot({ node, className, skip = false }) {
  const hostRef = useRef(null)
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || !node) return undefined
    host.appendChild(node)
    return () => { if (node.parentNode === host) host.removeChild(node) }
  }, [node])
  return <div ref={hostRef} className={className} data-report-skip={skip ? '' : undefined} />
}

function Card({ title, subtitle, returnTo, before, lift, tall, onBack, backLabel, onClose, node, skin }) {
  const titleId = useId()
  const cardRef = useRef(null)
  // `before`: where focus was before the PANEL took it (read once by the frame, below): the fallback when no opener
  // was named (the command bar). Not read here, as this card mounts: a card that comes back after a recording
  // mounts while the recording's bar holds focus, and the bar is gone by the time the panel closes.
  const returnRef = useRef(returnTo)
  useLayoutEffect(() => { returnRef.current = returnTo }, [returnTo])
  // what the cleanup below took focus from (see there)
  const took = useRef(null)

  // Closing, however it closes (Close, Escape, the shortcut, the host): focus goes back to the opener, but only when
  // it was in the card. A member who has clicked back into the page keeps their place.
  // ⛔ A layout effect: its cleanup runs while the card is still in the document, so "was focus inside it" can be read.
  // In development React runs this cleanup once on a card that STAYS (to prove it can be run again), which would hand
  // the opener the focus of a card that never closed. So the cleanup notes what it took focus from, and the effect,
  // when it runs again on the same card, gives it back. A card that really closed never runs the effect again.
  useLayoutEffect(() => {
    const card = cardRef.current
    const from = took.current
    took.current = null
    if (from && from.isConnected && card && card.contains(from) && typeof from.focus === 'function') from.focus({ preventScroll: true })
    return () => {
      const at = activeEl()
      if (at && at !== document.body && !(card && card.contains(at))) return
      const named = returnRef.current
      const back = named && named.isConnected ? named : before
      if (back && back.isConnected && back !== document.body && typeof back.focus === 'function') {
        took.current = at && at !== document.body ? at : null
        // (without moving the page: the member may have scrolled it with the card open, and the card also leaves
        // when a recording starts, when a jump to its opener would be the recording's first picture)
        back.focus({ preventScroll: true })
      }
    }
  }, [before])

  // keys pressed in the head; the content's own reach the same function through its wrapper (ReportFrame, below)
  const onKeyDown = (e) => escapeCloses(e, onClose)

  return createPortal(
    <div ref={cardRef} className={`uct-sig ${css.card}`} role="dialog" aria-modal="false" aria-labelledby={titleId}
      tabIndex={-1} data-report-card="" data-report-skip="" data-tall={tall ? '' : undefined}
      style={lift != null ? { zIndex: lift } : undefined} onKeyDown={onKeyDown} {...skin}>
      <div className={css.cardHead} data-back={onBack ? '' : undefined}>
        {onBack ? <BackButton label={backLabel} onBack={onBack} /> : null}
        <div className={css.headText}>
          <h2 id={titleId} className={css.title}>{title}</h2>
          {subtitle ? <p className={css.context}>{subtitle}</p> : null}
        </div>
        <button type="button" className={css.close} aria-label={CLOSE_LABEL} onClick={() => onClose?.()}>
          <UIcon name="x" size={18} gold={false} />
        </button>
      </div>
      <Slot node={node} className={css.cardBody} />
    </div>,
    document.body,
  )
}

/**
 * `layout` comes from useReportLayout.js (the panel reads it too, for the order of its parts); without it the frame
 * works it out. `subtitle` is the context line under the title, drawn by the card only: in a sheet the panel places
 * it itself.
 */
export default function ReportFrame({
  title, subtitle, layout, overModal = false, returnTo = null, tall = false, away = false, aside = null, onBack,
  backLabel = BACK_LABEL, onClose, children,
}) {
  const own = useReportLayout(overModal)
  const where = away ? 'away' : layout || own
  // Read once, as the panel opens, from the opener: the element the door named, else whatever holds focus (nothing in
  // the panel has taken it yet).
  const [lift] = useState(() => {
    const opener = returnTo || activeEl()
    return { card: liftAbove(opener, CARD_Z), sheet: liftAbove(opener, MODAL_Z) }
  })
  // Where focus was as the panel opened, read once: where it goes back to when no opener was named. Whichever
  // frame is up when the panel closes uses this one, also a frame that came back after a recording.
  const [origin] = useState(activeEl)
  // (the Sheet takes a ref or an element; an element that has left the page is passed over for its own record)
  const sheetReturn = returnTo || (origin && origin !== document.body ? origin : null)
  // Graphite on every theme, except where the page's own windows wear the member's theme (the Journal): opened from there this one
  // does too, and so does what opens from it (SheetSkin). Read once, as it opens: it stays up over a change of page.
  const [skin] = useState(() => {
    const menus = menusOf(returnTo)
    return menus ? { 'data-menus': menus } : null
  })
  // The content's own node, made once: it has no box (display: contents), so the content is laid out by whichever
  // frame holds it, exactly as if it were written there.
  const [node] = useState(() => {
    const el = document.createElement('div')
    el.className = css.slot
    el.setAttribute('data-report-content', '')
    return el
  })
  // The frame is about to change (the window crossed 1024): what holds focus in the content now is read here, while
  // the old frame is still in the page, and takes focus again once the new one has the content. A passive effect:
  // it runs after the frame that left has handed focus to its opener.
  const [frame, setFrame] = useState({ where, held: null })
  if (frame.where !== where) {
    const at = activeEl()
    setFrame({ where, held: at && node.contains(at) ? at : null })
  }
  useEffect(() => {
    const el = frame.held
    // (out of the way, the content is in no frame and can hold no focus: what is on the page meanwhile takes it)
    if (frame.where === 'away') return
    if (el && node.contains(el) && activeEl() !== el && typeof el.focus === 'function') el.focus({ preventScroll: true })
  }, [frame, node])

  const content = createPortal(
    <div className={css.slot} onKeyDown={where === 'card' ? (e) => escapeCloses(e, onClose) : undefined}>{children}</div>,
    node,
  )
  if (where === 'away') return <SheetSkin.Provider value={skin}>{aside}{content}</SheetSkin.Provider>
  if (where === 'card') {
    return (
      <SheetSkin.Provider value={skin}>
        <Card title={title} subtitle={subtitle} returnTo={returnTo} before={origin} lift={lift.card} tall={tall} onBack={onBack}
          backLabel={backLabel} onClose={onClose} node={node} skin={skin} />
        {content}
      </SheetSkin.Provider>
    )
  }
  return (
    <SheetSkin.Provider value={skin}>
    <Sheet open onClose={onClose} variant={where} maxWidth={420} labelledByTitle returnFocusTo={sheetReturn}
      zIndex={lift.sheet ?? undefined}
      // with a back button in the head, the dialog is named by the title's words alone (never "Back ... Your reports")
      ariaLabel={onBack && typeof title === 'string' ? title : undefined}
      title={onBack ? (
        <span className={css.sheetHead}>
          <BackButton label={backLabel} onBack={onBack} />
          <h2 className={css.sheetTitle}>{title}</h2>
        </span>
      ) : <h2 className={css.sheetTitle}>{title}</h2>}
      className={`uct-sig ${css.sheet} ${where === 'bottom-sheet' ? css.sheetBottom : ''} ${tall ? css.sheetTall : ''}`}
      bodyClassName={css.sheetBody}>
      {/* The mark a picture of the page looks for (shot/pageShot.js skipSet): the Sheet's own nodes are not the
          panel's to mark, so what the panel puts inside carries it, and the capture leaves out the whole layer that
          holds it. The wrapper has no box (display: contents): the Sheet lays the panel out as before. */}
      <Slot node={node} className={css.skip} skip />
    </Sheet>
    {content}
    </SheetSkin.Provider>
  )
}
