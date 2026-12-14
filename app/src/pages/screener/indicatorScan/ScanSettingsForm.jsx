// app/src/pages/screener/indicatorScan/ScanSettingsForm.jsx
//
// ⭐ (2026-12-12, plan item 4 UI) THE INDICATOR'S SETTINGS FOR A SCAN, AS THE CHART'S SETTINGS PANEL SHOWS THEM.
//
// ⛔ NOT A SECOND GENERATOR. The controls come from `fieldsForInstance` (the call the chart's settings dialog makes,
// `IndicatorSettingsDialog.jsx`) over the definition with its attached parameters declared (`withParamInputs`, the
// chart's load-time projection), and they wear the dialog's own styles. Only the Inputs half is shown: a colour or a
// line width changes how a line LOOKS, never what a scan reads. A setting a scan cannot carry (a `source`, chosen
// from what else is on a chart) is shown at its default and says so.
import { useId, useMemo, useState } from 'react'
import { evalActiveWhen, timeInputText, timeInputMs } from '../../../components/chart/indicatorRegistry'
import { settingsModel } from './builderModel'
import Switch from '../../../components/ui/Switch'
import dialog from '../../../components/chart/IndicatorSettingsDialog.module.css'
import styles from './IndicatorScan.module.css'
import Input from '../../../components/ui/Input'
import Select from '../../../components/ui/Select'

const SUPPORTED = new Set(['number', 'select', 'toggle', 'text', 'session', 'datetime', 'pick', 'date'])

const clamp = (f, n) => {
  let v = f.isInt ? Math.round(n) : n
  if (Number.isFinite(f.min) && v < f.min) v = f.min
  if (Number.isFinite(f.max) && v > f.max) v = f.max
  return v
}

/**
 * @param {object} props
 * @param {object} props.def the scan-facing definition (`scanDefinition`)
 * @param {object} props.values the member's values so far (`{key: value}`)
 * @param {Function} props.onChange `(nextValues) => void`
 */
export default function ScanSettingsForm({ def, values, onChange }) {
  const uid = useId()
  const model = useMemo(() => settingsModel(def, values), [def, values])
  const [drafts, setDrafts] = useState({})
  if (!model.fields.length) {
    return <p className={styles.muted} data-testid="scan-settings-none">This indicator has no settings to change.</p>
  }
  const shown = model.values
  const set = (key, v) => onChange({ ...(values || {}), [key]: v })
  const commitNumber = (f) => {
    const raw = drafts[f.key]
    if (raw === undefined) return
    const n = Number(raw)
    setDrafts((d) => { const x = { ...d }; delete x[f.key]; return x })
    if (raw === '' || !Number.isFinite(n)) return
    set(f.key, clamp(f, n))
  }
  return (
    <div className={`${dialog.root} ${styles.settings}`} data-testid="scan-settings">
      {model.fields.map((f) => {
        const id = `${uid}-${f.key}`
        const active = !f.disabled && evalActiveWhen(f.activeWhen, shown)
        const value = shown[f.key]
        const tipId = f.tooltip ? `${id}-tip` : (typeof f.disabled === 'string' ? `${id}-tip` : null)
        const aria = { id, disabled: !active, 'aria-describedby': tipId || undefined }
        return (
          <div className={dialog.row} key={f.key} data-input-key={f.key}>
            <label className={`${dialog.label} ${active ? '' : dialog.labelOff}`} htmlFor={id}>{f.label}</label>
            <span className={dialog.control}>
              {f.type === 'number' && (
                <Input type="number" className={dialog.num} {...aria} min={f.min} max={f.max} step={f.step}
                  value={drafts[f.key] !== undefined ? drafts[f.key] : (value ?? '')}
                  onChange={(e) => setDrafts((d) => ({ ...d, [f.key]: e.target.value }))}
                  onBlur={() => commitNumber(f)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitNumber(f) } }} />
              )}
              {f.type === 'select' && (
                <Select className={dialog.sel} {...aria} value={value ?? ''}
                  onChange={(e) => {
                    const opt = (f.options || []).find(([v]) => String(v) === e.target.value)
                    set(f.key, opt ? opt[0] : e.target.value)
                  }}>
                  {(f.options || []).map(([v, l, extra]) => (
                    <option key={String(v)} value={v} disabled={!!(extra && extra.disabled)}>{l}</option>
                  ))}
                </Select>
              )}
              {f.type === 'toggle' && (
                <Switch {...aria} checked={f.numeric ? Number(value) === 1 : value !== false}
                  className={dialog.toggle} checkedClassName={dialog.toggleOn} knobClassName={dialog.toggleKnob}
                  onClick={() => set(f.key, f.numeric ? (Number(value) === 1 ? 0 : 1) : value === false)} />
              )}
              {(f.type === 'text' || f.type === 'session' || f.type === 'pick') && (
                <Input type="text" className={f.type === 'session' ? dialog.when : dialog.text} {...aria}
                  autoComplete="off" spellCheck={false}
                  placeholder={f.type === 'session' ? '0930-1600' : f.placeholder}
                  value={drafts[f.key] !== undefined ? drafts[f.key] : (value ?? '')}
                  onChange={(e) => setDrafts((d) => ({ ...d, [f.key]: e.target.value }))}
                  onBlur={() => {
                    const raw = drafts[f.key]
                    if (raw === undefined) return
                    setDrafts((d) => { const x = { ...d }; delete x[f.key]; return x })
                    set(f.key, raw)
                  }} />
              )}
              {f.type === 'date' && (
                // ⭐⭐ (2026-12-13) a script's date setting: a calendar day stored as "YYYY-MM-DD"
                <Input type="date" className={dialog.when} {...aria} value={typeof value === 'string' ? value : ''}
                  onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) set(f.key, e.target.value) }} />
              )}
              {f.type === 'datetime' && (
                <>
                  <Input type="datetime-local" step="60" className={dialog.when} {...aria} value={timeInputText(value)}
                    onChange={(e) => { const ms = timeInputMs(e.target.value); if (ms !== null) set(f.key, ms) }} />
                  <span className={dialog.unit} aria-hidden="true">UTC</span>
                </>
              )}
              {!SUPPORTED.has(f.type) && (
                <span className={styles.muted} data-unsupported-setting={f.key}>
                  At its default (chosen on a chart, not in a scan)
                </span>
              )}
            </span>
            {(f.tooltip || typeof f.disabled === 'string') && (
              <span className={dialog.tip} id={tipId}>{typeof f.disabled === 'string' ? f.disabled : f.tooltip}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}
