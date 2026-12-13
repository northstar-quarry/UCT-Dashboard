// app/src/components/chart/IndicatorVersionHistory.jsx
//
// ⭐ VERSION HISTORY AND UNDO (2026-12-12) — the "Version history" card in a member's own indicator's settings.
//
// Every save of a member indicator already appends a version (its program, settings and values are one document;
// a script is stored beside its version). This card lists them, newest first, each with its time and one line of
// what that save changed (`versionSummary.historyRows`), and restores any of them in one click: the server saves
// that version again as a NEW version on top (`restoreDefinitionVersion`), so nothing is ever deleted and a restore
// is itself undoable. The list is read only when the member opens the card.

import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchDefinitionHistory, restoreDefinitionVersion } from '../../hooks/useUserDefinitions'
import { historyRows, whenWords } from './builder/authoring/versionSummary'
import css from './IndicatorVersionHistory.module.css'

/**
 * @param {{defId: string, readHistory?: Function, restore?: Function}} p — the two calls are injectable for tests only;
 *   the product passes neither.
 */
export default function IndicatorVersionHistory({ defId, readHistory = fetchDefinitionHistory, restore = restoreDefinitionVersion }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState({ loading: false, rows: null, older: 0, max: null, error: null })
  const [busy, setBusy] = useState(null)
  const [notice, setNotice] = useState(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    const r = await readHistory(defId)
    if (!alive.current) return
    if (r && r.ok) {
      setState({ loading: false, rows: historyRows(r.versions, { olderVersions: r.olderVersions || 0 }),
        older: r.olderVersions || 0, max: r.maxVersions || null, error: null })
    } else {
      setState((s) => ({ ...s, loading: false, error: (r && r.error) || 'The version history could not be read.' }))
    }
  }, [defId, readHistory])

  useEffect(() => { if (open) load() }, [open, load])

  const rows = state.rows || []
  const current = rows.find((r) => r.current) || null

  const onRestore = async (row) => {
    if (busy !== null) return
    setBusy(row.version); setNotice(null)
    const r = await restore(defId, row.version, { baseVersion: current ? current.version : null })
    if (!alive.current) return
    setBusy(null)
    if (r && r.ok) {
      const v = r.row && Number.isInteger(r.row.version) ? r.row.version : null
      setNotice({ ok: true, text: v ? `Restored version ${row.version} as version ${v}.` : `Restored version ${row.version}.` })
    } else if (r && r.conflict) {
      setNotice({ ok: false, text: 'This indicator was changed somewhere else, so nothing was restored. The list is up to date now.' })
    } else {
      setNotice({ ok: false, text: (r && r.error) || 'That version could not be restored.' })
    }
    load()
  }

  return (
    <section className={css.section} data-section="versions" data-testid="indicator-version-history">
      <button type="button" className={css.toggle} aria-expanded={open} onClick={() => setOpen((o) => !o)}
        data-testid="indicator-version-history-toggle">
        Version history
      </button>
      {open && (
        <div className={css.card}>
          {state.loading && !state.rows && <p className={css.note}>Reading the saved versions…</p>}
          {state.error && <p className={css.err} role="alert">{state.error}</p>}
          {notice && <p className={notice.ok ? css.ok : css.err} role={notice.ok ? 'status' : 'alert'}
            data-testid="indicator-version-notice">{notice.text}</p>}
          {state.rows && (
            <ul className={css.list}>
              {rows.map((row) => (
                <li key={row.version} className={css.row} data-testid="indicator-version-row" data-version={row.version}>
                  <span className={css.what}>
                    <span className={css.when}>{whenWords(row.at) || `Version ${row.version}`}</span>
                    <span className={css.meta}> Version {row.version}{row.current ? ' (current)' : ''}{row.label ? ` · ${row.label}` : ''}</span>
                    <span className={css.change} data-testid="indicator-version-change">{row.change}</span>
                  </span>
                  {!row.current && !row.deleted && (
                    <button type="button" className={css.restore} disabled={busy !== null}
                      aria-label={`Restore version ${row.version}`} data-testid="indicator-version-restore"
                      onClick={() => onRestore(row)}>
                      {busy === row.version ? 'Restoring…' : 'Restore'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {state.rows && state.older > 0 && (
            <p className={css.note} data-testid="indicator-version-older">
              {state.older} older version{state.older === 1 ? ' is' : 's are'} kept but not listed: the history shows the newest {state.max || rows.length}.
            </p>
          )}
          {state.rows && <p className={css.note}>Restoring saves that version again as the newest one. Nothing is deleted.</p>}
        </div>
      )}
    </section>
  )
}
