// ── MARGIN-ARROW COLOR PICKER (owner 12-02) ───────────────────────────────────────────────────────────────────────
// What a right-click (or a touch long-press) on a margin arrow opens: the arrow color "in the settings and via right
// click easily". Writes the same `scaleTime.handleColor` Chart Settings does (null = Auto: the canvas-fitted ink of
// marginArrowInk.js), and offers to reset the margin under the arrow that was clicked.
// Railed: ChartMarginColorMenu.test.jsx.
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import styles from './ChartMarginColorMenu.module.css'
import { MARGIN_ARROW_PRESETS } from './marginArrowInk'

const MENU_W = 196, MENU_H = 150, EDGE = 6

// `doc`: the chart's own document (a popped-out chart lives in another window: the menu opens, listens and clamps there).
export default function ChartMarginColorMenu({ x, y, current = null, onPick, onResetMargin, onClose, doc = document }) {
  const ref = useRef(null)
  const customRef = useRef(null)
  const pickRef = useRef(onPick)
  useEffect(() => { pickRef.current = onPick })
  // The native picker fires `input` on every drag tick and `change` once when the member commits: save on `change` only
  // (each save re-renders the chart and writes the settings; ColorPanel throttles its own ticks for the same reason).
  useEffect(() => {
    const el = customRef.current
    if (!el) return undefined
    const fn = () => pickRef.current?.(el.value)
    el.addEventListener('change', fn)
    return () => el.removeEventListener('change', fn)
  }, [])
  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose?.() }
    doc.addEventListener('pointerdown', onDown, true)
    return () => doc.removeEventListener('pointerdown', onDown, true)
  }, [onClose, doc])
  // Escape is the menu's own key, not the page's (TERM-063: no raw document key listener): the menu takes focus when it
  // opens, as a menu does, and Escape stops at it so the chart's own Escape never fires underneath.
  useEffect(() => { ref.current?.focus?.({ preventScroll: true }) }, [])
  const onKeyDown = (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    e.nativeEvent?.stopImmediatePropagation?.()
    onClose?.()
  }

  const win = doc.defaultView || window
  const left = Math.max(EDGE, Math.min(x, win.innerWidth - MENU_W - EDGE))
  const top = Math.max(EDGE, Math.min(y, win.innerHeight - MENU_H - EDGE))
  const pick = (v) => { onPick?.(v); onClose?.() }

  return createPortal(
    <div ref={ref} role="menu" aria-label="Margin arrow color" tabIndex={-1} onKeyDown={onKeyDown} className={styles.menu} style={{ left: `${left}px`, top: `${top}px` }}>
      <div className={styles.title}>Arrow color</div>
      <div className={styles.swatches}>
        {MARGIN_ARROW_PRESETS.map((c) => (
          <button key={c} type="button" role="menuitemradio" aria-checked={current === c ? 'true' : 'false'}
            aria-label={`Arrow color ${c}`} title={c} className={styles.swatch} style={{ background: c }}
            onClick={() => pick(c)} />
        ))}
      </div>
      <label className={styles.row}>
        <span>Custom...</span>
        <input ref={customRef} type="color" aria-label="Custom..." className={styles.custom} defaultValue={current || '#c9a227'} />
      </label>
      <button type="button" role="menuitem" className={styles.row} aria-current={current == null ? 'true' : undefined}
        onClick={() => pick(null)}>Auto color</button>
      <button type="button" role="menuitem" className={styles.row} onClick={() => { onResetMargin?.(); onClose?.() }}>
        Reset this margin
      </button>
    </div>,
    doc.body,
  )
}
