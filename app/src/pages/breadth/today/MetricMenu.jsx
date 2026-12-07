import { useEffect, useRef, useState } from 'react'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { createPortal } from 'react-dom'
import cm from '../../../components/chart/ChoiceMenu.module.css'
import { MONITOR_UNIVERSES } from '../monitorUniverses'
import { GROUPS, PANEL_CATALOG, CUSTOM_GROUP, customCatalog, panelDef, metricInUniverse, universeShort } from './intradayPanels'
import useCustomMetrics from './useCustomMetrics'
import CustomMetricBuilder from './CustomMetricBuilder'
import styles from './IntradayGrid.module.css'

const Caret = () => (
  <svg className={styles.quietCaret} width="9" height="6" viewBox="0 0 9 6" aria-hidden="true" data-snapshot-skip="">
    <path d="M1 1l3.5 3.5L8 1" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
)

/**
 * A pick-one list on ChoiceMenu's dark menu (the gold ✓ on the chosen row), with optional section
 * labels and disabled rows carrying a faint hint. `button` is the trigger's content; `buttonClass`
 * its look; `trigger(open)` replaces the button entirely (the click is the wrapper's). `isOn(value)` marks several
 * rows (a settings menu: one ✓ per section); then every pick calls `onChange`.
 */
export function PopList({ sections, value, onChange, ariaLabel, buttonLabel, button, buttonClass, trigger, width = 260, isOn = null }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const menuRef = useRef(null)

  // Placed when it opens (an event handler may read the button's box; render may not).
  const toggle = () => {
    if (open || !btnRef.current) { setOpen(false); return }
    const r = btnRef.current.getBoundingClientRect()
    const win = btnRef.current.ownerDocument.defaultView || window
    const H = Math.min(440, win.innerHeight - 12)
    const left = Math.max(6, Math.min(r.left, win.innerWidth - width - 6))
    const below = win.innerHeight - r.bottom - 10
    // (owner 2026-12-02) flip up only when the menu's OWN height does not fit below, and then sit right above the
    // button (anchored by its bottom edge) — placing it by the 440px cap put a short list far above its chip.
    const need = Math.min(H, 8 + sections.reduce((t, sec) => t + (sec.label ? 26 : 0) + sec.options.length * (sec.options.some(o => o.note) ? 44 : 34), 0))
    const above = r.top - 10
    const fitsBelow = below >= need || below >= above
    setPos({
      left: Math.round(left),
      ...(fitsBelow ? { top: Math.round(r.bottom + 4) } : { bottom: Math.round(win.innerHeight - r.top + 4) }),
      maxHeight: Math.round(Math.min(H, fitsBelow ? below : above)), target: btnRef.current.ownerDocument.body,
    })
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return undefined
    const doc = btnRef.current?.ownerDocument || document
    const onDown = e => {
      if (menuRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return
      setOpen(false)
    }
    doc.addEventListener('mousedown', onDown, true)
    return () => doc.removeEventListener('mousedown', onDown, true)
  }, [open])
  // Escape closes the menu and returns focus to its button (through the shortcut registry, TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try {
      return registerShortcuts({ 'breadth.popoverEscape': guardEscape(e => { e?.stopPropagation?.(); setOpen(false); btnRef.current?.focus?.() }) })
    } catch { return undefined }
  }, [open])

  const pick = o => {
    setOpen(false)
    if (!trigger) btnRef.current?.focus?.()
    if (isOn || o.value !== value) onChange?.(o.value)
  }

  return (
    <>
      {trigger ? (
        <span ref={btnRef} className={styles.menuTrigger} onClick={toggle}>{trigger(open)}</span>
      ) : (
        <button ref={btnRef} type="button" className={buttonClass} onClick={toggle}
                aria-haspopup="listbox" aria-expanded={open} aria-label={buttonLabel}>
          {button}
        </button>
      )}
      {open && pos && createPortal(
        <div ref={menuRef} className={`${cm.menu} ${styles.metricMenu}`} role="listbox" aria-label={ariaLabel}
             data-choice-menu="" style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width, maxHeight: pos.maxHeight }}>
          {sections.map((sec, si) => {
            const rows = sec.options.map(o => {
              const on = isOn ? isOn(o.value) : o.value === value
              return (
                <button key={o.value} type="button" role="option" aria-selected={on} disabled={!!o.disabled}
                        className={`${cm.item}${on ? ` ${cm.itemOn}` : ''} ${styles.metricItem}`}
                        title={o.title} onClick={() => pick(o)}>
                  <span className={cm.label}>
                    {o.label}
                    {o.note && <span className={styles.menuNote}>{o.note}</span>}
                  </span>
                  {o.hint && <span className={styles.menuHint} aria-hidden="true">{o.hint}</span>}
                  {on && <span className={cm.check} aria-hidden="true">✓</span>}
                </button>
              )
            })
            return sec.label ? (
              <div key={sec.label} role="group" aria-label={sec.label}>
                <div className={styles.menuGroup}>{sec.label}</div>
                {rows}
              </div>
            ) : <div key={si}>{rows}</div>
          })}
        </div>,
        pos.target,
      )}
    </>
  )
}

/** The menu row that opens the custom-metric builder (owner 2026-12-04); never a panel id. */
export const NEW_CUSTOM = '__custom_new__'

// The member's own metrics first, with the way to make one; they read UCT's universe only.
const customSection = () => ({
  label: CUSTOM_GROUP,
  options: [
    ...customCatalog().map(p => {
      // (owner 2026-12-06) a custom metric counts its own universe: it fits any card, the hint names its universe
      return { value: p.id, label: p.label, hint: universeShort(p.universe ?? 'uct'), title: p.about }
    }),
    { value: NEW_CUSTOM, label: '+ New metric…', title: 'Describe your own breadth metric in plain English' },
  ],
})

const metricSections = universe => [customSection(universe), ...GROUPS.map(g => ({
  label: g,
  options: PANEL_CATALOG.filter(p => p.group === g).map(p => {
    const allowed = metricInUniverse(p, universe)
    return {
      value: p.id, label: p.label, note: p.note, disabled: !allowed, hint: allowed ? null : 'UCT only',
      title: allowed ? p.note : `${universeShort(universe)} does not publish this intraday — UCT only`,
    }
  }),
}))]

/**
 * The panel's metric picker: a quiet text button (calm cards) opening the catalog in sections —
 * Participation · Momentum · Highs & lows · Trend · Volume · Price. A metric the panel's universe does
 * not publish is listed but disabled, with a faint "UCT only". `trigger` replaces the button
 * ("+ Add chart").
 */
export default function MetricMenu({ value, universe = 'uct', onChange, ariaLabel = 'Panel metric', trigger }) {
  useCustomMetrics()                              // re-render when the member's custom metrics change
  const [building, setBuilding] = useState(false)
  const cur = value ? panelDef(value) : null
  const pick = v => (v === NEW_CUSTOM ? setBuilding(true) : onChange?.(v))
  return (
    <>
      <PopList sections={metricSections(universe)} value={value} onChange={pick} ariaLabel={ariaLabel}
               trigger={trigger} buttonClass={styles.quietBtn} buttonLabel={`${ariaLabel}: ${cur?.label ?? ''}`}
               button={<><span className={styles.quietLabel}>{cur?.label ?? 'Choose a metric'}</span><Caret /></>} />
      {building && (
        <CustomMetricBuilder onClose={() => setBuilding(false)}
                             onCreated={key => { setBuilding(false); onChange?.(key) }} />
      )}
    </>
  )
}

/** The panel's universe, as a small chip beside the metric ("UCT ▾"). A metric recorded for UCT only
 *  disables the other three, saying why. */
export function UniverseMenu({ value = 'uct', def, onChange }) {
  // (owner 2026-12-06) a custom metric counts the universe it was built for: the chip shows it, the others say so
  const own = def?.custom ? (def.universe ?? 'uct') : null
  const ownLabel = def?.custom ? (def.universeLabel ?? universeShort(own)) : null
  const shown = own ?? value
  const options = MONITOR_UNIVERSES.map(u => {
    if (own) {
      const mine = u.id === own
      return { value: u.id, label: u.label, disabled: !mine, hint: mine ? null : 'Set in the metric',
               title: mine ? u.hint : `${def.label} counts ${universeShort(own)}. Edit the metric to change it.` }
    }
    const allowed = metricInUniverse(def, u.id)
    return {
      value: u.id, label: u.label, disabled: !allowed, hint: allowed ? null : 'UCT only',
      title: allowed ? u.hint : `${def.label} is recorded for UCT only`,
    }
  })
  return (
    <PopList sections={[{ options }]} value={shown} onChange={own ? () => {} : onChange} ariaLabel="Universe" width={200}
             buttonClass={styles.uniChip} buttonLabel={`Universe: ${ownLabel ?? universeShort(shown)}`}
             button={<>{ownLabel ?? universeShort(shown)}<Caret /></>} />
  )
}
