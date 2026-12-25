// The preview of a report's picture (Release 3 spec B5, D): the member looks at what will be sent and marks it.
// A lazy chunk of its own, loaded when View is pressed (PictureRow.jsx, through components/lazyDoor.jsx).
//
// Two tools and nothing else: "Highlight" points at something, "Hide" covers it in black. No colours, no text, no
// crop, no zoom. The boxes are fractions of the picture (pictureBoxes.js); they belong to the row, which draws them
// over the thumbnail and flattens them into the file that is sent.
//
// Pointer and touch: press and drag on the picture draws a box of the tool that is on. Boxes take no pointer events,
// so a new box can start over an old one; a wrong one is taken back with Undo.
// Keyboard: Enter or Space on a tool adds a box of it in the middle and focuses it; the arrow keys move a focused
// box, Shift and the arrow keys resize it, Delete or Backspace removes it; Ctrl or Cmd with Z is Undo.
// Honest limit: with a screen reader on a touch device a box can be added in the middle (press the tool that is
// already on) and removed, not moved.
// ⛔ Every key handler is a JSX onKeyDown inside the dialog. No window or document listener is added.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useIsPhone } from '../../hooks/useBreakpoint'
import Sheet from '../mobile/Sheet'
import { addBox, canUndo, moveBox, removeBox, resizeBox, undo } from './pictureBoxes'
import {
  BOX_HELP, BOX_REMOVED, PREVIEW_DONE, PREVIEW_HINT, PREVIEW_TITLE, TOOL_HIDE, TOOL_HIGHLIGHT, TOOL_UNDO, UNDONE,
  boxAdded, boxName,
} from './reportCopy'
import css from './PicturePreview.module.css'

/** One press of an arrow key: 1 percent of the picture. */
const STEP = 0.01
/** A box added from the keyboard: in the middle, 30 percent wide and 20 percent tall. */
const MIDDLE = Object.freeze({ x: 0.35, y: 0.4, w: 0.3, h: 0.2 })
/** A drag shorter than this (in pixels, or 1 percent of a side when that is more) is not a box. */
const MIN_DRAG_PX = 8

const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const percent = (b) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` })

/**
 *   url, width, height   the picture as the row holds it (before the boxes)
 *   state, onChange      the boxes (pictureBoxes.js): the row owns them, so they outlive this preview
 *   onClose              Done, Escape, the Sheet's own close: the marks are kept
 *   returnFocusTo        the row's View button
 *   zIndex               set when the panel the row is in was lifted above another layer
 */
/** A touch on the picture belongs to the picture (see setStage). */
const ownTouch = (e) => { if (e.cancelable) e.preventDefault() }

export default function PicturePreview({ url, width, height, state, onChange, onClose, returnFocusTo, zIndex }) {
  const phone = useIsPhone()
  const [tool, setTool] = useState('highlight')
  const [said, setSaid] = useState('')
  const [draft, setDraft] = useState(null)       // the box being dragged out, in fractions
  const stageRef = useRef(null)
  const drag = useRef(null)
  const boxEls = useRef(new Map())
  const toolEls = useRef({})
  const focusBox = useRef(null)                  // the id of a box to focus once it is on the page
  const focusTool = useRef(false)
  const helpId = useId()

  // A box made from the keyboard takes focus; when the focused box goes, focus goes to its tool (never to the body).
  useLayoutEffect(() => {
    if (focusBox.current != null) {
      const el = boxEls.current.get(focusBox.current)
      focusBox.current = null
      el?.focus?.({ preventScroll: true })
    } else if (focusTool.current) {
      focusTool.current = false
      toolEls.current[tool]?.focus?.({ preventScroll: true })
    }
  })
  useEffect(() => () => { drag.current = null }, [])

  // A finger that lifts while it still moves is a fling to the browser, and Chrome then swallows the next tap to stop
  // it: Hide or Done pressed right after a quick box did nothing (measured on the real screen at 390 px). Cancelling
  // the touch says the gesture is the picture's own; the pointer events that draw the box still come. React binds
  // its touch listeners passive, where a cancel is ignored, so these two are bound by hand as the picture mounts.
  const setStage = useCallback((el) => {
    const was = stageRef.current
    if (was) {
      was.removeEventListener('touchstart', ownTouch)
      was.removeEventListener('touchmove', ownTouch)
    }
    stageRef.current = el
    if (el) {
      el.addEventListener('touchstart', ownTouch, { passive: false })
      el.addEventListener('touchmove', ownTouch, { passive: false })
    }
  }, [])

  const add = (which, rect) => {
    const next = addBox(state, which, rect)
    onChange(next)
    setSaid(boxAdded(which))
    return next.boxes[next.boxes.length - 1]
  }

  /** A press on a tool. From the keyboard it also adds a box in the middle and focuses it; so does a press on the
   *  tool that is already on (the way in for a screen reader on a touch screen, where a drag is not on offer). */
  const pressTool = (which) => (e) => {
    const byKey = e.detail === 0
    const again = tool === which
    setTool(which)
    if (!byKey && !again) return
    focusBox.current = add(which, MIDDLE).id
  }

  const doUndo = () => {
    if (!canUndo(state)) return
    onChange(undo(state))
    setSaid(UNDONE)
  }

  const onKeys = (e) => {
    if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      doUndo()
    }
  }

  const onBoxKey = (box) => (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (dir) {
      e.preventDefault()
      e.stopPropagation()
      const change = e.shiftKey ? resizeBox : moveBox
      onChange(change(state, box.id, dir[0] * STEP, dir[1] * STEP))
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      const at = state.boxes.findIndex((b) => b.id === box.id)
      const next = removeBox(state, box.id)
      const neighbour = next.boxes[Math.min(at, next.boxes.length - 1)]
      if (neighbour) focusBox.current = neighbour.id
      else focusTool.current = true
      onChange(next)
      setSaid(BOX_REMOVED)
    }
  }

  // ── drawing with a pointer ────────────────────────────────────────────────────────────────────────────────────
  const pointIn = (e) => {
    const r = stageRef.current.getBoundingClientRect()
    return {
      x: r.width ? between((e.clientX - r.left) / r.width, 0, 1) : 0,
      y: r.height ? between((e.clientY - r.top) / r.height, 0, 1) : 0,
    }
  }
  const rectOf = (d, p) => ({ x: Math.min(d.x, p.x), y: Math.min(d.y, p.y), w: Math.abs(p.x - d.x), h: Math.abs(p.y - d.y) })

  const onPointerDown = (e) => {
    if (e.button > 0 || drag.current) return
    const p = pointIn(e)
    drag.current = { id: e.pointerId, x: p.x, y: p.y }
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* no capture here */ }
    setDraft({ x: p.x, y: p.y, w: 0, h: 0 })
    e.preventDefault()        // no text selection, no image drag, no scroll from this press
  }
  const onPointerMove = (e) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    setDraft(rectOf(d, pointIn(e)))
  }
  const endDrag = (keep) => (e) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    setDraft(null)
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* already released */ }
    if (!keep) return
    const rect = rectOf(d, pointIn(e))
    const r = stageRef.current.getBoundingClientRect()
    const minW = Math.max(MIN_DRAG_PX, r.width * 0.01)
    const minH = Math.max(MIN_DRAG_PX, r.height * 0.01)
    // (to a hundredth of a pixel: 8 px must not read as 7.999 after the trip through fractions)
    const px = (fraction, side) => Math.round(fraction * side * 100) / 100
    if (px(rect.w, r.width) < minW || px(rect.h, r.height) < minH) return      // a tap, or a slip of the finger
    add(tool, rect)
  }

  const ratio = (Number(width) || 16) / (Number(height) || 9)
  const stageStyle = { aspectRatio: `${Number(width) || 16} / ${Number(height) || 9}`, width: `min(100%, calc((100dvh - 220px) * ${ratio}))` }

  const footer = (
    <div className={css.tools} onKeyDown={onKeys}>
      <button ref={(el) => { toolEls.current.highlight = el }} type="button" className={css.tool} data-tool="highlight"
        aria-pressed={tool === 'highlight'} onClick={pressTool('highlight')}>
        <span className={css.swatch} data-tool="highlight" aria-hidden="true" />{TOOL_HIGHLIGHT}
      </button>
      <button ref={(el) => { toolEls.current.hide = el }} type="button" className={css.tool} data-tool="hide"
        aria-pressed={tool === 'hide'} onClick={pressTool('hide')}>
        <span className={css.swatch} data-tool="hide" aria-hidden="true" />{TOOL_HIDE}
      </button>
      <button type="button" className={css.tool} aria-disabled={canUndo(state) ? undefined : 'true'} onClick={doUndo}>{TOOL_UNDO}</button>
      <button type="button" className={css.done} onClick={() => onClose?.()}>{PREVIEW_DONE}</button>
    </div>
  )

  return (
    <Sheet open onClose={onClose} variant={phone ? 'fullscreen' : 'modal'} maxWidth={960} labelledByTitle
      returnFocusTo={returnFocusTo} zIndex={zIndex}
      title={<h2 className={css.title}>{PREVIEW_TITLE}</h2>}
      className={`uct-sig ${css.sheet}`} bodyClassName={css.body} footer={footer}>
      <div className={css.inner} data-report-skip="" data-picture-preview="" onKeyDown={onKeys}>
        <p className={css.hint}>{PREVIEW_HINT}</p>
        <div className={css.fit}>
          <div ref={setStage} className={css.stage} style={stageStyle} data-picture-stage="" data-tool={tool}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag(true)} onPointerCancel={endDrag(false)}>
            <img className={css.picture} src={url} alt="" draggable={false} />
            {state.boxes.map((b, i) => (
              <div key={b.id} ref={(el) => { if (el) boxEls.current.set(b.id, el); else boxEls.current.delete(b.id) }}
                className={css.box} data-tool={b.tool} data-picture-box="" style={percent(b)} tabIndex={0} role="group"
                aria-label={boxName(b.tool, i + 1)} aria-describedby={helpId} onKeyDown={onBoxKey(b)} />
            ))}
            {draft ? <div className={css.box} data-tool={tool} data-draft="" style={percent(draft)} aria-hidden="true" /> : null}
          </div>
        </div>
        <p id={helpId} className={css.srOnly}>{BOX_HELP}</p>
        <p role="status" className={css.srOnly}>{said}</p>
      </div>
    </Sheet>
  )
}
