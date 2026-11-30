// app/src/components/chart/builder/UsesNotice.jsx
//
// H4 (2026-11-29) - INDICATORS ON INDICATORS, TOLD TO THE MEMBER.
//
// A definition built on another saved indicator carries a pinned copy of that output (`api/services/
// definition_uses.py`). The served row carries each pin's state as `uses`:
//   [{ def_id, name, output, pinned, latest, state, sentence, offer_update }]
// `state` is 'current' | 'same-maths' | 'changed' | 'source-deleted' | 'source-unusable'. Only 'changed' offers an
// update, and only the member's click applies it (a new version is saved); nothing here changes a value by itself.
//
// `BuildOnThis` is the other door: build a NEW indicator on one of this one's outputs (as is, or an EMA / SMA of it).
import { useState } from 'react'
import styles from './BuilderSheet.module.css'
import { composeOnDefinition, updateDefinitionUses } from '../../../hooks/useUserDefinitions'

/** The editor's list of what this indicator is built on, with the update offer. */
export function UsesNotice({ uses, onUpdate, busy = false, error = null }) {
  const list = Array.isArray(uses) ? uses.filter((u) => u && typeof u.sentence === 'string') : []
  if (!list.length) return null
  return (
    <div className={styles.pickerNote} role="status" data-testid="uses-notice">
      <p className={styles.recheckHead}>Built on other indicators</p>
      <ul className={styles.usesList}>
        {list.map((u) => (
          <li key={`${u.def_id}-${u.output}`} data-state={u.state}>
            {u.sentence}
            {u.offer_update && onUpdate && (
              <>
                {' '}
                <button type="button" className={styles.rowTextBtn} disabled={busy}
                  data-testid="uses-update" onClick={() => onUpdate(u.def_id)}>
                  Update to version {u.latest}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <p className={styles.recheckQuiet} role="alert" data-testid="uses-error">{error}</p>}
    </div>
  )
}

const WRAPS = [['none', 'as it is'], ['ema', 'EMA of it'], ['sma', 'SMA of it']]

/** Build a new indicator on one of `row`'s outputs. `onCompose(source, wrap, length)` makes the request. */
export function BuildOnThis({ row, onCompose, busy = false, error = null }) {
  const plots = (row && row.definition && Array.isArray(row.definition.plots) ? row.definition.plots : [])
    .filter((p) => p && p.key && p.style !== 'hlines')
  const [output, setOutput] = useState(plots[0] ? plots[0].key : '')
  const [wrap, setWrap] = useState('none')
  const [length, setLength] = useState(10)
  if (!row || !row.def_id || !plots.length || !onCompose) return null
  return (
    <div className={styles.buildOn} data-testid="build-on-this">
      <span>Use in a new indicator:</span>
      {plots.length > 1 && (
        <select aria-label="Output to build on" value={output} onChange={(e) => setOutput(e.target.value)}>
          {plots.map((p) => <option key={p.key} value={p.key}>{p.title || p.key}</option>)}
        </select>
      )}
      <select aria-label="How to use it" value={wrap} onChange={(e) => setWrap(e.target.value)}>
        {WRAPS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
      {wrap !== 'none' && (
        <input type="number" aria-label="Length" min={1} max={500} value={length}
          onChange={(e) => setLength(Number(e.target.value))} />
      )}
      <button type="button" className={styles.rowTextBtn} disabled={busy} data-testid="build-on-this-go"
        onClick={() => onCompose(`${row.def_id}.${output || plots[0].key}`, wrap, wrap === 'none' ? null : Math.round(length))}>
        Build
      </button>
      {error && <span role="alert" data-testid="build-on-this-error">{error}</span>}
    </div>
  )
}

/** The open definition's H4 panel: its pins (with the update offer) and the door to build on it. Owns the requests. */
export function UsesPanel({ row }) {
  const [busy, setBusy] = useState(false)
  const [usesError, setUsesError] = useState(null)
  const [buildError, setBuildError] = useState(null)
  const [built, setBuilt] = useState(null)
  if (!row) return null
  const update = async (source) => {
    setBusy(true); setUsesError(null)
    const out = await updateDefinitionUses(row.def_id, source)
    setBusy(false)
    if (!out.ok) setUsesError(out.detail)
  }
  const compose = async (source, wrap, length) => {
    setBusy(true); setBuildError(null); setBuilt(null)
    const out = await composeOnDefinition(source, wrap, length)
    setBusy(false)
    if (!out.ok) setBuildError(out.detail)
    else setBuilt(out.row || {})
  }
  const builtName = built && built.definition && built.definition.meta && built.definition.meta.name
  return (
    <>
      <UsesNotice uses={row.uses} busy={busy} error={usesError} onUpdate={update} />
      <BuildOnThis row={row} busy={busy} error={buildError} onCompose={compose} />
      {built && (
        <p className={styles.recheckQuiet} role="status" data-testid="build-on-this-done">
          Saved {builtName ? `"${builtName}"` : 'a new indicator'}, pinned to version {row.version} of this one. It is
          {' '}in your indicators.
        </p>
      )}
    </>
  )
}
