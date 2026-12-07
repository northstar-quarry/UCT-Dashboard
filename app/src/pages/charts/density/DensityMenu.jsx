// The board's Density menu (top bar): ready-made looks, then every setting on its own.
// UCT Signature: graphite panel, card of hairline rows, gold only on the chosen ✓ / current look.
// Every pick applies at once and is saved (`onChange` → the `charts_density` preference).
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import { SETTINGS, PRESETS, DEFAULT_DENSITY, presetValues, matchPreset, optionLabel } from './boardDensity'
import styles from './DensityMenu.module.css'

export default function DensityMenu({ density, onChange, anchorRef, onClose }) {
  const panelRef = useRef(null)
  const [openId, setOpenId] = useState(null)
  const [pos, setPos] = useState(null)
  const current = matchPreset(density)

  useEffect(() => {
    const a = anchorRef?.current?.getBoundingClientRect?.()
    if (a) setPos({ top: a.bottom + 6, right: Math.max(8, window.innerWidth - a.right) })
  }, [anchorRef])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || anchorRef?.current?.contains(e.target)) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown, true)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown, true) }
  }, [onClose, anchorRef])

  if (!pos) return null
  const changed = SETTINGS.filter(s => density[s.id] !== DEFAULT_DENSITY[s.id]).length

  return createPortal(
    <div ref={panelRef} className={styles.panel} style={{ top: pos.top, right: pos.right }} role="dialog" aria-label="Board density" data-testid="density-menu">
      <div className={styles.head}>
        <span className={styles.title}>Density</span>
        <span className={styles.sub}>{current ? PRESETS.find(p => p.id === current).label : 'Your own mix'}</span>
      </div>

      <div className={styles.section}>Looks</div>
      <div className={styles.card}>
        {PRESETS.map(p => (
          <button key={p.id} type="button" className={styles.row} role="menuitemradio" aria-checked={current === p.id}
            data-preset={p.id} onClick={() => onChange(presetValues(p.id))}>
            <span className={styles.rowMain}>
              <span className={styles.rowLabel}>{p.label}</span>
              <span className={styles.rowHint}>{p.blurb}</span>
            </span>
            <span className={styles.check} aria-hidden="true">{current === p.id ? <UIcon name="check" size={13} gold={false} /> : null}</span>
          </button>
        ))}
      </div>

      <div className={styles.section}>
        Customize
        {changed > 0 && (
          <button type="button" className={styles.reset} onClick={() => onChange({ ...DEFAULT_DENSITY })}>Reset to Standard</button>
        )}
      </div>
      <div className={styles.card}>
        {SETTINGS.map(s => {
          const open = openId === s.id
          return (
            <div key={s.id} className={styles.setting} data-setting={s.id}>
              <button type="button" className={styles.row} aria-expanded={open} onClick={() => setOpenId(open ? null : s.id)} title={s.hint}>
                <span className={styles.rowMain}>
                  <span className={styles.rowLabel}>{s.label}</span>
                  <span className={styles.rowHint}>{s.hint}</span>
                </span>
                <span className={styles.value}>{optionLabel(s.id, density[s.id])}</span>
                <UIcon name="chevronDown" size={12} gold={false} className={open ? styles.chevOpen : styles.chev} />
              </button>
              {open && (
                <div className={styles.choices} role="menu">
                  {s.options.map(([v, label]) => (
                    <button key={v} type="button" role="menuitemradio" aria-checked={density[s.id] === v}
                      className={styles.choice} data-value={v}
                      onClick={() => onChange({ [s.id]: v })}>
                      <span>{label}</span>
                      <span className={styles.check} aria-hidden="true">{density[s.id] === v ? <UIcon name="check" size={12} gold={false} /> : null}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className={styles.foot}>Applies to every widget on this board, on every device.</div>
    </div>,
    document.body,
  )
}
