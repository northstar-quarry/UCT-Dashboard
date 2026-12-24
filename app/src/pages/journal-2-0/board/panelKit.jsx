// The pieces every window of the Journal's boards is made of: the window itself, a row that ticks, a row that chooses.
import { useEffect, useRef } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import s from './Board.module.css'

// A floating panel: Escape closes it and focus goes back to whatever opened it.
export function Panel({ title, onClose, children, foot, testId, opener, wide = false }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.querySelector('input, button')?.focus({ preventScroll: true })
    return () => { if (opener?.isConnected) opener.focus() }
  }, [opener])
  return (
    <div ref={ref} className={`${s.panel}${wide ? ` ${s.panelWide}` : ''}`} role="dialog" aria-label={title} data-testid={testId}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className={s.panelHead}>
        <h2 className={s.panelTitle}>{title}</h2>
        <button type="button" className={s.wBtn} style={{ opacity: 1 }} aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className={s.panelBody}>{children}</div>
      {foot && <div className={s.panelFoot}>{foot}</div>}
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
