// The Portfolio widget's small menus: over everything, in the page the widget stands in (a popped-out window too).
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../../components/ui/UIcon'
import useKeepOnScreen from '../../../../hooks/useKeepOnScreen'
import s from './PortfolioWidget.module.css'

export function MenuItem({ icon, on, red, extra, onClick, children, ...rest }) {
  return (
    <button type="button" role={on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={on === undefined ? undefined : on} className={`${s.item} ${red ? s.redItem : ''}`} onClick={onClick} {...rest}>
      {on !== undefined && <span className={`${s.check} ${on ? s.checked : ''}`}>{on && <UIcon name="check" size={10} strokeWidth={3.4} gold={false} />}</span>}
      {icon && <UIcon name={icon} size={14} gold={false} />}
      <span>{children}</span>{extra && <small>{extra}</small>}
    </button>
  )
}

/** What the eye offers, in the Portfolio widget and in the "My positions" list. */
export function HideItems({ hide, set }) {
  return (
    <>
      <MenuItem on={hide.hideUsd} onClick={() => set({ hideUsd: !hide.hideUsd })}>Hide dollars and share counts</MenuItem>
      <MenuItem on={hide.hidePct} onClick={() => set({ hidePct: !hide.hidePct })}>Hide P&L percentages</MenuItem>
      <hr />
      <MenuItem on={hide.shareUsd} onClick={() => set({ shareUsd: !hide.shareUsd })}>Show dollars in shared pictures</MenuItem>
    </>
  )
}

export default function PortfolioMenu({ anchor, label, onClose, children }) {
  const ref = useRef(null)
  const doc = anchor.ownerDocument
  const r = anchor.getBoundingClientRect()
  useKeepOnScreen(ref, true, { current: anchor })
  useEffect(() => {
    ref.current?.querySelector('button')?.focus({ preventScroll: true })
    const down = (e) => { if (!ref.current?.contains(e.target) && !anchor.contains(e.target)) onClose() }
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchor.focus?.() }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const all = [...(ref.current?.querySelectorAll('button:not(:disabled)') || [])]
      const next = all[(all.indexOf(doc.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]
      if (next) { e.preventDefault(); e.stopPropagation(); next.focus() }
    }
    doc.addEventListener('pointerdown', down, true)
    doc.addEventListener('keydown', key, true)
    return () => { doc.removeEventListener('pointerdown', down, true); doc.removeEventListener('keydown', key, true) }
  }, [doc, anchor, onClose])
  return createPortal(<div ref={ref} role="menu" aria-label={label} className={`${s.menu} charts-no-drag`} style={{ left: Math.round(r.left), top: Math.round(r.bottom + 4) }}>{children}</div>, doc.body)
}
