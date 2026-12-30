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
import {
  GROUPS, SETTINGS, PRESETS, DEFAULT_DENSITY, presetValues, matchPreset, matchSavedLook, savedLookValues,
  MAX_SAVED_LOOKS, SAVED_LOOK_NAME_MAX, LOOK_SETTINGS, CHART_SETTINGS, lookOnly, customBlurb } from './boardDensity'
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

export function LookPreview({ v, height }) {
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
  return <div className={styles.pv} style={{ gap: GAP_PX[v.gap], padding: GAP_PX[v.gap], height }} aria-hidden="true">{pane('a')}{pane('b')}</div>
}

/** Your looks — the member's own named mixes (saved in the board's look preference), and "Save this mix". */
function YourLooks({ ms, setDensity, looks, savedOn, onSave, onDelete }) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const full = looks.length >= MAX_SAVED_LOOKS
  const replacing = looks.find(l => l.name.toLowerCase() === name.trim().toLowerCase())
  const close = () => { setNaming(false); setName('') }
  const save = () => {
    if (!name.trim() || (full && !replacing)) return
    onSave(name)
    close()
  }
  return (
    <section className={ms.section} data-testid="your-looks">
      <div className={ms.sectionLabel}>
        Your looks <span className={ms.sectionHint}>{looks.length ? `${looks.length} saved` : 'Save any mix under a name'}</span>
      </div>
      {looks.length > 0 && (
        <div className={styles.gallery} role="radiogroup" aria-label="Your looks">
          {looks.map(l => {
            const on = savedOn === l.id
            return (
              <div key={l.id} className={styles.savedWrap}>
                <button type="button" role="radio" aria-checked={on} data-saved-look={l.id}
                  className={`${styles.look} ${on ? styles.lookOn : ''}`} onClick={() => setDensity(savedLookValues(l))}>
                  <LookPreview v={savedLookValues(l)} />
                  <span className={styles.lookName}>
                    {l.name}
                    {on && <UIcon name="check" size={12} gold={false} className={styles.lookCheck} />}
                  </span>
                </button>
                <button type="button" className={styles.savedDelete} aria-label={`Delete the look ${l.name}`}
                  title="Delete this look" onClick={() => onDelete(l.id)}>✕</button>
              </div>
            )
          })}
        </div>
      )}
      {naming ? (
        <form className={styles.saveRow} onSubmit={(e) => { e.preventDefault(); save() }}>
          <input className={styles.saveInput} autoFocus maxLength={SAVED_LOOK_NAME_MAX} value={name}
            onChange={e => setName(e.target.value)} placeholder="Name this look" aria-label="Name this look" />
          <button type="submit" className={styles.savePrimary} disabled={!name.trim() || (full && !replacing)}>
            {replacing ? 'Replace' : 'Save'}
          </button>
          <button type="button" className={styles.saveGhost} onClick={close}>Cancel</button>
          {full && !replacing && <span className={styles.saveNote}>{MAX_SAVED_LOOKS} saved looks at most. Delete one first.</span>}
        </form>
      ) : (
        <button type="button" className={styles.saveGhost} data-testid="save-look" onClick={() => setNaming(true)}>
          + Save this mix as a look
        </button>
      )}
    </section>
  )
}

// `part` (Widget Settings window): 'looks' = the gallery alone; a GROUPS id = that group alone;
// absent = the whole board look: every group but Charts, which Chart settings owns (ChartsOnBoardSection).
const LOOK_GROUPS = GROUPS.filter(g => g.id !== 'charts')

/** One setting row: label, hint and its choice list. */
function SettingRow({ ms, s, value, onChange }) {
  return (
    <div className={ms.field} data-setting={s.id} title={s.hint}>
      <span className={styles.fieldText}>
        <span className={ms.fieldLabel}>{s.label}</span>
        <span className={styles.fieldHint}>{s.hint}</span>
      </span>
      <ChoiceMenu ariaLabel={s.label} value={value}
        options={s.options.map(([v, label]) => ({ value: v, label }))} onChange={onChange} />
    </div>
  )
}

/** Chart settings → Header & legend → "Every chart on this board": chart header, drawing tools, legend and range
 *  buttons for the board's charts (owner 12-09: chart options belong in Chart settings, not Widget settings).
 *  Same `charts_density` values as before; absent off the /charts board. */
export function ChartsOnBoardSection({ ms }) {
  const look = useWidgetLook()
  if (!look) return null
  const { density, setDensity } = look
  return (
    <section className={ms.section} data-testid="charts-on-board">
      <div className={ms.sectionLabel}>Every chart on this board</div>
      <div className={ms.card}>
        {CHART_SETTINGS.map(s => (
          <SettingRow key={s.id} ms={ms} s={s} value={density[s.id]} onChange={(v) => setDensity({ [s.id]: v })} />
        ))}
      </div>
    </section>
  )
}

// `skip`: settings that would change nothing on the page it is on, by id. `words`: { groups, hints } by id and { foot }, where
// the Charts board's words would be wrong (BoardPage.jsx).
export default function WidgetSettingsSection({ ms, part = null, skip = null, words = null }) {
  const look = useWidgetLook()
  const [customOpen, setCustomOpen] = useState(null)   // null = follow the board (open on your own mix)
  if (!look) return null
  const { density, setDensity } = look
  const current = matchPreset(density)
  const savedOn = current ? null : matchSavedLook(density, look.savedLooks || [])
  const savedName = savedOn ? (look.savedLooks || []).find(l => l.id === savedOn)?.name : null
  const showCustom = customOpen ?? (!current && !savedOn)
  // 'more' = the Board page's Customize fold (owner 12-09): every setting one by one; no gallery, no toggle.
  const isMore = part === 'more'
  const changed = LOOK_SETTINGS.filter(s => density[s.id] !== DEFAULT_DENSITY[s.id]).length   // anything off Standard: offer the reset
  const groupOnly = part && part !== 'looks' && !isMore ? part : null

  return (
    <div data-testid="widget-settings">
      {!groupOnly && !isMore && <section className={ms.section}>
        <div className={ms.sectionLabel}>
          Looks <span className={ms.sectionHint}>{current ? PRESETS.find(p => p.id === current).label : savedName || 'Your own mix'}</span>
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

      {!groupOnly && !isMore && typeof look.saveLook === 'function' && (
        <YourLooks ms={ms} setDensity={setDensity} looks={look.savedLooks || []}
          savedOn={savedOn} onSave={look.saveLook} onDelete={look.deleteLook} />
      )}

      {!part && <button type="button" className={styles.customToggle} aria-expanded={showCustom} data-testid="widget-customize"
        onClick={() => setCustomOpen(!showCustom)}>
        <span>Customize</span>
        <span className={styles.customSub}>{current ? 'Fine-tune any look, setting by setting' : `Your own mix · ${customBlurb(density)}`}</span>
        <UIcon name="chevronDown" size={13} gold={false} className={showCustom ? styles.chevOpen : styles.chev} />
      </button>}

      {(groupOnly ? GROUPS.filter(g => g.id === groupOnly) : ((!part && showCustom) || isMore ? LOOK_GROUPS : [])).map(g => (
        <section key={g.id} className={ms.section}>
          <div className={ms.sectionLabel}>{words?.groups?.[g.id] || g.label}</div>
          <div className={ms.card}>
            {SETTINGS.filter(s => s.group === g.id && !skip?.includes(s.id)).map(s => (
              <SettingRow key={s.id} ms={ms} s={words?.hints?.[s.id] ? { ...s, hint: words.hints[s.id] } : s} value={density[s.id]} onChange={(v) => setDensity({ [s.id]: v })} />
            ))}
          </div>
        </section>
      ))}

      <div className={styles.foot}>
        <span>{words?.foot || 'Applies to every widget on this board, on every device.'}</span>
        {changed > 0 && (
          <button type="button" className={styles.reset} onClick={() => setDensity(lookOnly(DEFAULT_DENSITY))}>Reset to Standard</button>
        )}
      </div>
    </div>
  )
}
