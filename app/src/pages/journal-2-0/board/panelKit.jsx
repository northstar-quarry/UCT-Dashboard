// The pieces every window of the Journal's boards is made of: the window itself, a row that ticks, a row that chooses.
import { useEffect, useRef } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import s from './Board.module.css'

// A floating panel: Escape closes it and focus goes back to whatever opened it. `tabs`: a <PanelTabs> under its name; a
// window with tabs keeps one height, so going from one to another never moves its edge. `start`: what has the keyboard when it opens.
export function Panel({ title, onClose, children, foot, testId, opener, tabs = null, start = 'input, button' }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.querySelector(start)?.focus({ preventScroll: true })
    return () => { if (opener?.isConnected) opener.focus() }
  }, [opener, start])
  // The page's floating button (the Compass dot at the right edge) stands aside while a panel is there (FloatingOrb.module.css).
  useEffect(() => {
    const root = document.documentElement
    root.dataset.sidePanel = String((Number(root.dataset.sidePanel) || 0) + 1)
    return () => {
      const left = (Number(root.dataset.sidePanel) || 1) - 1
      if (left > 0) root.dataset.sidePanel = String(left)
      else delete root.dataset.sidePanel
    }
  }, [])
  return (
    <div ref={ref} className={s.panel} role="dialog" aria-label={title} tabIndex={-1} data-testid={testId} data-menus="theme" data-tabbed={tabs ? '' : undefined}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className={s.panelHead}>
        <h2 className={s.panelTitle}>{title}</h2>
        <button type="button" className={s.wBtn} aria-label="Close" onClick={onClose}><UIcon name="x" size={14} gold={false} /></button>
      </div>
      {tabs}
      <div className={s.panelBody}>{children}</div>
      {foot && <div className={s.panelFoot}>{foot}</div>}
    </div>
  )
}

/** The parts of one window, side by side: `tabs` is `[[id, name]]`. The arrow keys move between them. */
export function PanelTabs({ tabs, value, onChange, label }) {
  const onKey = (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const to = tabs[(tabs.findIndex(t => t[0] === value) + step + tabs.length) % tabs.length][0]
    const strip = e.currentTarget
    onChange(to)
    requestAnimationFrame(() => strip.querySelector('[aria-selected="true"]')?.focus())
  }
  return (
    <div className={s.panelTabs} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map(([id, name]) => <button key={id} type="button" role="tab" className={s.panelTab} aria-selected={id === value} tabIndex={id === value ? 0 : -1} onClick={() => onChange(id)}>{name}</button>)}
    </div>
  )
}

export function Tick({ checked, onChange, name, hint }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className={s.row} onClick={() => onChange(!checked)}>
      <span className={s.tick} aria-hidden="true">✓</span>
      <span className={s.rowText}><span className={s.rowName}>{name}</span>{hint && <span className={s.rowHint}>{hint}</span>}</span>
    </button>
  )
}

export function Choice({ name, hint, value, options, onChange }) {
  return (
    <div className={s.row} data-choice={name}>
      <span className={s.rowText}><span className={s.rowName}>{name}</span>{hint && <span className={s.rowHint}>{hint}</span>}</span>
      <ChoiceMenu ariaLabel={name} value={value} options={options.map(([v, label]) => ({ value: v, label }))} onChange={onChange} />
    </div>
  )
}
