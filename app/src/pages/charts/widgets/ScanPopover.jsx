import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import styles from './ScanBuilder.module.css'

// The Scanner widget's floating panel and dropdown (UCT Signature), shared by the scan builder and
// the "As of" day picker.

// ── a small floating menu, placed under its anchor, closed by an outside press or Escape ──
export function Pop({ anchor, onClose, children, width = 260, className = '' }) {
  const ref = useRef(null)
  const [pos, setPos] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !anchor) return
    const r = anchor.getBoundingClientRect()
    const win = el.ownerDocument.defaultView || window
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(r.left, win.innerWidth - width - 8))
    const top = r.bottom + 4 + h > win.innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4
    // placed from its own measured size before the first paint (same as the rail's ⋯ menu)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPos({ left, top })
  }, [anchor, width])
  useEffect(() => {
    const doc = ref.current?.ownerDocument || document
    // a press inside another of these panels (a dropdown opened from this one) is not "outside"
    const onDown = (e) => { if (!ref.current?.contains(e.target) && !anchor?.contains(e.target) && !e.target.closest?.('[data-scan-pop]')) onClose() }
    doc.addEventListener('mousedown', onDown, true)
    return () => { doc.removeEventListener('mousedown', onDown, true) }
  }, [anchor, onClose])
  return createPortal(
    // Escape closes it from anything focused inside (a React handler on the panel: no raw document key listener,
    // the TERM-063 ratchet in pages/command/keyListenerCensus.test.js)
    <div ref={ref} data-scan-pop="" className={`${styles.pop} ${className}`} style={{ width, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>{children}</div>,
    document.body,
  )
}

// A dropdown button (UCT Signature: soft button, grey chevron, gold ✓ on the chosen row).
export function Choice({ value, options, onChange, label, wide = false }) {
  const [anchor, setAnchor] = useState(null)
  const cur = options.find((o) => o.value === value)
  return (
    <>
      <button type="button" className={`${styles.choice}${wide ? ' ' + styles.choiceWide : ''}`} aria-haspopup="listbox" aria-label={label}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <span className={styles.choiceText}>{cur?.label ?? 'Choose…'}</span>
        <UIcon name="chevronDown" size={11} gold={false} />
      </button>
      {anchor && (
        <Pop anchor={anchor} onClose={() => setAnchor(null)} width={200}>
          <div role="listbox" aria-label={label} className={styles.menuList}>
            {options.map((o) => (
              <button key={String(o.value)} type="button" role="option" aria-selected={o.value === value}
                className={`${styles.menuRow}${o.value === value ? ' ' + styles.menuRowOn : ''}`}
                onClick={() => { onChange(o.value); setAnchor(null) }}>
                <span>{o.label}</span>{o.value === value && <span className={styles.tick}>✓</span>}
              </button>
            ))}
          </div>
        </Pop>
      )}
    </>
  )
}
