// app/src/components/chart/builder/RecheckNotice.jsx
//
// H8 (2026-11-29) — THE NIGHTLY RE-CHECK, TOLD TO THE MEMBER.
//
// Every night the server re-computes each saved indicator on the same closed bars it computed the night before
// (`api/services/definition_recheck.py`). The served row carries its answer as `recheck`:
//   { status: 'checked' | 'not-rechecked', reason, checked_at, version,
//     changes: [{ id, reason, sentence, findings, sym, tf }] }
// `changes` are the values that moved, in the server's own sentence (the bars, old vs new, and why); `reason` on a
// `not-rechecked` row is why the server could not compute it, said by name, never shown as "unchanged".
//
// Two faces: `RecheckBadge` on the definition's row in "Your indicators", and `RecheckNotice` in the editor, with
// a dismiss that marks the notices read (the change rows stay on the server).
import UIcon from '../../ui/UIcon'
import styles from './BuilderSheet.module.css'

const changesOf = (recheck) => (recheck && Array.isArray(recheck.changes) ? recheck.changes : [])

/** The row's compact mark: values moved (with the count), or nothing. */
export function RecheckBadge({ recheck }) {
  const changes = changesOf(recheck)
  if (!changes.length) return null
  return (
    <span className={styles.recheckBadge} data-testid="recheck-badge" title={changes[0].sentence}>
      <UIcon name="refresh" size={12} />
      {changes.length === 1 ? 'Values moved' : `Values moved (${changes.length})`}
    </span>
  )
}

/** A bar's time as the store keys it (YYYYMMDD, or unix seconds) in words. */
export function barText(t) {
  if (Number.isInteger(t) && t >= 19000101 && t <= 99991231) {
    const s = String(t)
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
  }
  if (Number.isFinite(t)) return new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  return String(t)
}

/** A value as the re-check's sentences print it (`%.6g`), or "no value". */
export function valueText(v) {
  return Number.isFinite(v) ? String(Number(v.toPrecision(6))) : 'no value'
}

/**
 * H9 - the engine this version was proved on, and what each engine upgrade did to its recent values (before and
 * after, on the same bars; `definition_recheck.upgrade_record`). Nothing renders before the first nightly check.
 */
export function EnginePin({ pin }) {
  if (!pin || typeof pin !== 'object' || !pin.proved_on) return null
  const upgrades = Array.isArray(pin.upgrades) ? [...pin.upgrades].reverse() : []
  return (
    <div className={styles.recheckQuiet} role="status" data-testid="engine-pin">
      <p className={styles.recheckQuiet}>
        Proved on engine {pin.proved_on}
        {pin.checked_on && pin.checked_on !== pin.proved_on ? `; last checked on engine ${pin.checked_on}` : ''}.
      </p>
      {upgrades.map((u) => (
        <div key={`${u.at}-${u.to}`} data-testid="engine-upgrade" data-state={u.state}>
          <p className={styles.recheckQuiet}>{u.sentence}</p>
          {Array.isArray(u.rows) && u.rows.length > 0 && (
            <table className={styles.recheckTable} aria-label={`Before and after engine ${u.to}`}>
              <thead><tr><th scope="col">Output</th><th scope="col">Bar</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
              <tbody>
                {u.rows.map((r) => (
                  <tr key={`${r.output}-${r.t}`} data-moved={r.moved ? 'yes' : 'no'}>
                    <td>{r.output}</td><td>{barText(r.t)}</td><td>{valueText(r.before)}</td><td>{valueText(r.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  )
}

/** The editor's notice: each change in the server's words, or why it was not re-checked; and the engine pin (H9). */
export function RecheckNotice({ recheck, onDismiss }) {
  if (!recheck || typeof recheck !== 'object') return null
  const pin = <EnginePin pin={recheck.engine_pin} />
  return <>{changesNotice(recheck, onDismiss)}{pin}</>
}

function changesNotice(recheck, onDismiss) {
  const changes = changesOf(recheck)
  if (changes.length) {
    return (
      <div className={styles.pickerNote} role="status" data-testid="recheck-notice">
        <p className={styles.recheckHead}>
          <UIcon name="refresh" size={13} /> Nightly re-check: this indicator's values moved
        </p>
        <ul className={styles.recheckList}>
          {changes.map((c) => <li key={c.id}>{c.sentence}</li>)}
        </ul>
        {onDismiss && (
          <button type="button" className={styles.rowTextBtn} data-testid="recheck-dismiss" onClick={onDismiss}>
            Got it
          </button>
        )}
      </div>
    )
  }
  if (recheck.status === 'not-rechecked' && typeof recheck.reason === 'string') {
    return (
      <p className={styles.recheckQuiet} role="status" data-testid="recheck-not-rechecked">
        Nightly re-check: {recheck.reason.replace(/^not re-checked on the server: /, 'not re-checked on the server, ')}
      </p>
    )
  }
  return null
}
