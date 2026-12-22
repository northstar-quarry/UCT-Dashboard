// app/src/components/chart/builder/studio/SavedVersionsList.jsx
//
// ⭐ E4 NAMED VERSIONS AND COMPARE — the dock's "Saved versions" list (2026-12-09).
//
// One row per stored version, newest first (`restoreVersion.savedVersionRows`). Each row shows the member's own name
// for that version, or its date; "Name this version" edits the name in place (Enter saves, Escape cancels); "Compare"
// opens, under the row, what differs between that version and the current one (`authoring/versionDiff.js`, computed
// here from the two documents the history already served); "Use this" brings it back as before.

import { useId, useMemo, useRef, useState, useEffect } from 'react'
import { GO_BACK } from './studioWords'
import { restoreNote } from '../authoring/restoreVersion'
import { versionDiff, lineHunks, NO_DIFFERENCES } from '../authoring/versionDiff'
import { historyRows, whenWords } from '../authoring/versionSummary'
import studio from './IndicatorStudio.module.css'
import styles from './SavedVersionsList.module.css'

export const LABEL_MAX = 60

// ⭐ VERSION HISTORY AND UNDO (2026-12-12): the date AND time of a save, so two saves on one day read apart
const dateWords = whenWords

/** The version the others are compared against: the one the draft opened from, else the newest that is not deleted. */
function currentRowOf(rows) {
  return rows.find((r) => r.current && r.def) || rows.find((r) => r.def && r.why !== 'deleted') || null
}

function DiffList({ title, items, testid }) {
  if (!items.length) return null
  return (
    <div className={styles.section} data-testid={testid}>
      <span className={styles.sectionTitle}>{title}</span>
      <ul className={styles.items}>
        {items.map((it, i) => (
          <li key={i}>
            {typeof it === 'string' ? it : (
              <>{it.what}: <span className={styles.old}>{it.from}</span> <span aria-hidden="true">-&gt;</span><span className={styles.sr}> changed to </span> <span className={styles.new}>{it.to}</span></>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The compact side-by-side: what this version had, what the current one has. */
export function VersionCompare({ row, against, onClose }) {
  const diff = useMemo(() => versionDiff(row.def, against.def), [row.def, against.def])
  const hunks = useMemo(() => (diff.script ? lineHunks(diff.script.ops) : []), [diff])
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.focus() }, [])
  return (
    <div ref={ref} tabIndex={-1} className={styles.compare} role="region" data-testid="create-indicator-version-compare"
      aria-label={`Version ${row.version} compared with version ${against.version}`}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className={styles.compareHead}>
        <span>Version {row.version} <span aria-hidden="true">-&gt;</span><span className={styles.sr}> compared with </span> version {against.version}{against.current ? ' (current)' : ''}</span>
        <button type="button" className={studio.linkBtn} onClick={onClose} data-testid="create-indicator-version-compare-close"
          aria-label={`Close the comparison of version ${row.version}`}>Close</button>
      </div>
      {diff.same ? <p className={studio.replyNote} data-testid="create-indicator-version-compare-same">{NO_DIFFERENCES}</p> : (
        <>
          <DiffList title="Outputs added" items={diff.outputsAdded} testid="compare-outputs-added" />
          <DiffList title="Outputs removed" items={diff.outputsRemoved} testid="compare-outputs-removed" />
          <DiffList title="Settings" items={diff.settings} testid="compare-settings" />
          <DiffList title="Colours and styles" items={diff.looks} testid="compare-looks" />
          <DiffList title="Also" items={diff.other} testid="compare-other" />
          {diff.script && (
            <div className={styles.section} data-testid="compare-script">
              <span className={styles.sectionTitle}>{diff.script.lane === 'js' ? 'JavaScript' : 'Pine'} source: {diff.script.added} added, {diff.script.removed} removed</span>
              <pre className={styles.code} tabIndex={0} aria-label="Source lines that changed">
                {hunks.map((h, i) => (h.op === 'gap'
                  ? <span key={i} className={styles.gap}>{`… ${h.count} unchanged line${h.count === 1 ? '' : 's'}\n`}</span>
                  : <span key={i} className={h.op === 'add' ? styles.add : h.op === 'del' ? styles.del : undefined} data-op={h.op}>
                    {`${h.op === 'add' ? '+' : h.op === 'del' ? '-' : ' '} ${h.text}\n`}
                  </span>))}
              </pre>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function NameEditor({ row, onSave, onCancel }) {
  const [text, setText] = useState(row.label || '')
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const inputId = useId()
  const errId = useId()
  const save = async () => {
    if (busy) return
    setBusy(true); setErr(null)
    const r = await onSave(text)
    setBusy(false)
    if (r && r.ok) onCancel()
    else setErr((r && r.error) || 'The name could not be saved.')
  }
  return (
    <div className={styles.nameEdit}>
      <label htmlFor={inputId} className={styles.sr}>Name for version {row.version}</label>
      <input id={inputId} className={styles.nameInput} value={text} maxLength={LABEL_MAX} autoFocus disabled={busy}
        aria-describedby={err ? errId : undefined} aria-invalid={err ? true : undefined} placeholder="Name this version"
        data-testid="create-indicator-version-name-input"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); save() }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() }
        }} />
      <button type="button" className={studio.ghost} disabled={busy} onClick={save} data-testid="create-indicator-version-name-save">Save name</button>
      <button type="button" className={studio.linkBtn} disabled={busy} onClick={onCancel}>Cancel</button>
      {err && <p id={errId} className={styles.err} role="alert" data-testid="create-indicator-version-name-error">{err}</p>}
    </div>
  )
}

/**
 * @param {{rows: object[], busy?: boolean, onUse: (version:number) => void, onLabel?: (version:number, label:string) => Promise<{ok, error?}>}} p
 */
export default function SavedVersionsList({ rows, busy = false, onUse, onLabel = null }) {
  const [naming, setNaming] = useState(null)
  const [comparing, setComparing] = useState(null)
  const against = useMemo(() => currentRowOf(rows), [rows])
  // ⭐ VERSION HISTORY AND UNDO (2026-12-12): one line per version of what that save changed (`versionSummary`)
  const changes = useMemo(() => new Map(historyRows(rows.map((r) => ({
    version: r.version, created_at: r.at, definition: r.def, deleted_at: r.why === 'deleted' ? 1 : null,
    restored_from: r.restoredFrom,
  }))).map((h) => [h.version, h.change])), [rows])
  return (
    <ul className={studio.historyList}>
      {rows.map((v, i) => {
        const when = dateWords(v.at)
        const title = v.label || when || `Version ${v.version}`
        const note = v.usable ? restoreNote(v.lines) : v.text
        const canCompare = !!(against && v.def && v.version !== against.version)
        return (
          <li key={v.version} className={styles.row} data-testid="create-indicator-version" data-version={v.version} data-usable={v.usable ? 'yes' : 'no'}>
            <div className={studio.historyRow}>
              <span className={studio.historyWhat}>
                <span className={styles.title} data-testid="create-indicator-version-title">{title}</span>
                <span className={studio.replyNote}> Version {v.version} of {rows.length}{i === 0 ? ' (current)' : ''}{v.label && when ? `, ${when}` : ''}</span>
                {changes.get(v.version) ? <span className={studio.replyNote} data-testid="create-indicator-version-change"> {changes.get(v.version)}.</span> : null}
                {note ? <span className={studio.replyNote} data-testid="create-indicator-version-note"> {note}</span> : null}
              </span>
              <span className={styles.actions}>
                {onLabel && naming !== v.version && (
                  <button type="button" className={studio.linkBtn} data-testid="create-indicator-version-name"
                    aria-label={`${v.label ? 'Rename' : 'Name'} version ${v.version}`} onClick={() => setNaming(v.version)}>
                    {v.label ? 'Rename' : 'Name this version'}
                  </button>
                )}
                {canCompare && (
                  <button type="button" className={studio.linkBtn} data-testid="create-indicator-version-compare-open"
                    aria-expanded={comparing === v.version} aria-label={`Compare version ${v.version} with the current version`}
                    onClick={() => setComparing((c) => (c === v.version ? null : v.version))}>Compare</button>
                )}
                {v.usable && <button type="button" className={studio.ghost} disabled={busy} data-testid="create-indicator-version-use"
                  aria-label={`${GO_BACK}: version ${v.version}`} onClick={() => onUse(v.version)}>{GO_BACK}</button>}
              </span>
            </div>
            {naming === v.version && onLabel && (
              <NameEditor row={v} onSave={(text) => onLabel(v.version, text)} onCancel={() => setNaming(null)} />
            )}
            {comparing === v.version && canCompare && (
              <VersionCompare row={v} against={against} onClose={() => setComparing(null)} />
            )}
          </li>
        )
      })}
    </ul>
  )
}
