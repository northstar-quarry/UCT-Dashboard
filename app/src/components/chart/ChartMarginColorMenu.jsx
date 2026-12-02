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

export default function ChartMarginColorMenu({ x, y, current = null, onPick, onResetMargin, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose?.() }
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const left = Math.max(EDGE, Math.min(x, window.innerWidth - MENU_W - EDGE))
  const top = Math.max(EDGE, Math.min(y, window.innerHeight - MENU_H - EDGE))
  const pick = (v) => { onPick?.(v); onClose?.() }

  return createPortal(
    <div ref={ref} role="menu" aria-label="Margin arrow color" className={styles.menu} style={{ left: `${left}px`, top: `${top}px` }}>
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
        <input type="color" aria-label="Custom..." className={styles.custom} value={current || '#c9a227'}
          onChange={(e) => onPick?.(e.target.value)} />
      </label>
      <button type="button" role="menuitem" className={styles.row} aria-current={current == null ? 'true' : undefined}
        onClick={() => pick(null)}>Auto color</button>
      <button type="button" role="menuitem" className={styles.row} onClick={() => { onResetMargin?.(); onClose?.() }}>
        Reset this margin
      </button>
    </div>,
    document.body,
  )
}
