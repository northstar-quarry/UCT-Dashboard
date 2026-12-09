// Chart settings → Widgets: how every widget on the /charts board looks and how much room its
// controls take. A gallery of ready-made looks (each card draws a small preview of itself), then
// every setting on its own under Customize. Applies at once and is saved (the board's
// `charts_density` preference, through WidgetLookContext).
//
// Rendered inside ChartSettingsModal; it reuses that modal's section / card / field styles (`ms`) so
// it reads as one more section of the same window (UCT Signature: gold only on what is chosen).
import { createContext, useContext, useState } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import { GROUPS, SETTINGS, PRESETS, DEFAULT_DENSITY, presetValues, matchPreset } from './boardDensity'
import styles from './WidgetSettingsSection.module.css'

/** `{ density, setDensity }` from the /charts board. Absent ⇒ no Widgets section (a chart off the board). */
export const WidgetLookContext = createContext(null)
export const useWidgetLook = () => useContext(WidgetLookContext)

const HEADER_PX = { standard: 9, roomy: 11, compact: 7, tight: 5, hover: 0 }
const ROW_PX = { standard: 7, relaxed: 9, compact: 5, dense: 4 }
const GAP_PX = { standard: 3, roomy: 5, tight: 2, hairline: 1 }
const RADIUS = { standard: 5, soft: 3, square: 0 }

/** A tiny two-widget board drawn from a look's values, so a card shows what it does. */
// The mini board's ink, a share of the menu text (a token, so a theme can reach it).
const PV_INK = (pct) => `color-mix(in srgb, var(--menu-text) ${pct}%, transparent)`

function LookPreview({ v }) {
  const head = HEADER_PX[v.header]
  const sub = v.subrow === 'hover' ? 0 : v.subrow === 'tight' ? 3 : v.subrow === 'compact' ? 4 : 5
  const foot = v.footer === 'hidden' || v.footer === 'hover' ? 0 : v.footer === 'slim' ? 3 : 5
  const colh = v.colhead === 'hidden' ? 0 : v.colhead === 'slim' ? 2 : 3
  const rowH = ROW_PX[v.rows]
  const avail = 54 - head - sub - foot - colh
  const rows = Math.max(1, Math.floor(avail / rowH))
  const pane = (key) => (
    <div key={key} className={styles.pvPane} style={{
      borderRadius: RADIUS[v.corners],
      borderColor: v.borders === 'none' ? 'transparent' : v.borders === 'subtle' ? PV_INK(6) : PV_INK(13),
      boxShadow: v.shadows === 'none' ? 'none' : '0 2px 5px color-mix(in srgb, black 45%, transparent)',
    }}>
      {head > 0 && <div className={styles.pvHead} style={{ height: head }}>{v.headerIcon !== 'hidden' && <i />}</div>}
      {sub > 0 && <div className={styles.pvSub} style={{ height: sub }} />}
      {colh > 0 && <div className={styles.pvCol} style={{ height: colh }} />}
      <div className={styles.pvRows}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={styles.pvRow} style={{
            height: rowH,
            borderBottomColor: v.dividers === 'none' ? 'transparent' : PV_INK(6),
            background: v.stripes === 'on' && i % 2 ? PV_INK(4) : 'transparent',
          }}>
            {v.logos !== 'hidden' && <b style={{ width: v.logos === 'small' ? 2 : 3, height: v.logos === 'small' ? 2 : 3 }} />}
            <span style={{ height: v.text === 'large' ? 2.5 : v.text === 'small' ? 1.5 : 2 }} />
          </div>
        ))}
      </div>
      {foot > 0 && <div className={styles.pvFoot} style={{ height: foot }} />}
    </div>
  )
  return <div className={styles.pv} style={{ gap: GAP_PX[v.gap], padding: GAP_PX[v.gap] }} aria-hidden="true">{pane('a')}{pane('b')}</div>
}

// `part` (Widget Settings window): 'looks' = the gallery alone; a GROUPS id = that group alone;
// absent = everything (the Chart settings section).
export default function WidgetSettingsSection({ ms, part = null }) {
  const look = useWidgetLook()
  const [customOpen, setCustomOpen] = useState(null)   // null = follow the board (open on your own mix)
  if (!look) return null
  const { density, setDensity } = look
  const current = matchPreset(density)
  const showCustom = customOpen ?? !current
  const groupOnly = part && part !== 'looks' ? part : null
  const changed = SETTINGS.filter(s => density[s.id] !== DEFAULT_DENSITY[s.id]).length

  return (
    <div data-testid="widget-settings">
      {!groupOnly && <section className={ms.section}>
        <div className={ms.sectionLabel}>
          Looks <span className={ms.sectionHint}>{current ? PRESETS.find(p => p.id === current).label : 'Your own mix'}</span>
        </div>
        <div className={styles.gallery} role="radiogroup" aria-label="Widget looks">
          {PRESETS.map(p => {
            const on = current === p.id
            return (
              <button key={p.id} type="button" role="radio" aria-checked={on} data-preset={p.id}
                className={`${styles.look} ${on ? styles.lookOn : ''}`} onClick={() => setDensity(presetValues(p.id))}>
                <LookPreview v={presetValues(p.id)} />
                <span className={styles.lookName}>
                  {p.label}
                  {on && <UIcon name="check" size={12} gold={false} className={styles.lookCheck} />}
                </span>
                <span className={styles.lookBlurb}>{p.blurb}</span>
              </button>
            )
          })}
        </div>
      </section>}

      {!part && <button type="button" className={styles.customToggle} aria-expanded={showCustom} data-testid="widget-customize"
        onClick={() => setCustomOpen(!showCustom)}>
        <span>Customize</span>
        <span className={styles.customSub}>{current ? 'Fine-tune any look, setting by setting' : `Your own mix · ${changed} change${changed === 1 ? '' : 's'} from Standard`}</span>
        <UIcon name="chevronDown" size={13} gold={false} className={showCustom ? styles.chevOpen : styles.chev} />
      </button>}

      {(groupOnly ? GROUPS.filter(g => g.id === groupOnly) : (!part && showCustom ? GROUPS : [])).map(g => (
        <section key={g.id} className={ms.section}>
          <div className={ms.sectionLabel}>{g.label}</div>
          <div className={ms.card}>
            {SETTINGS.filter(s => s.group === g.id).map(s => (
              <div key={s.id} className={ms.field} data-setting={s.id} title={s.hint}>
                <span className={styles.fieldText}>
                  <span className={ms.fieldLabel}>{s.label}</span>
                  <span className={styles.fieldHint}>{s.hint}</span>
                </span>
                <ChoiceMenu ariaLabel={s.label} value={density[s.id]}
                  options={s.options.map(([value, label]) => ({ value, label }))}
                  onChange={(v) => setDensity({ [s.id]: v })} />
              </div>
            ))}
          </div>
        </section>
      ))}

      <div className={styles.foot}>
        <span>Applies to every widget on this board, on every device.</span>
        {changed > 0 && (
          <button type="button" className={styles.reset} onClick={() => setDensity({ ...DEFAULT_DENSITY })}>Reset to Standard</button>
        )}
      </div>
    </div>
  )
}
