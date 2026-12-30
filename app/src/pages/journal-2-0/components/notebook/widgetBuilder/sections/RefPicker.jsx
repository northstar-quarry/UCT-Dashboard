import { useEffect, useId, useRef, useState } from 'react'
import { PickerHead, PickRow } from './Section'
import { refQuestion, reasonOf } from '../builderCatalog'
import { loadVocabulary } from '../../../../lib/builtWidgets'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/**
 * Wave 9 (Task 9.17): "Which routine" / "Which tracker", the step a filter or split on a field that names one asks
 * first. The list is the member's own (`GET /vocabulary?field=routine|tracker`, `{id, name}`), read again on each
 * open so a routine made in My tools since is there.
 *
 * A widget can look at one routine and one tracker (plan.py `_one_ref_per_kind`): when the plan already names one of
 * this kind (`taken`), every other is aria-disabled with the engine's own sentence.
 */
export default function RefPicker({ cat, kind, taken = null, current = null, onLoaded, onPick, onBack }) {
  const reasonId = useId()
  // "Try again" goes with the failure it stands beside, so it hands focus to the heading.
  const rootRef = useRef(null)
  const [state, setState] = useState(null)        // null while loading, then {list, failed}
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setState(null)
    loadVocabulary(kind, { fresh: true }).then(
      (values) => {
        if (!alive) return
        const list = (Array.isArray(values) ? values : [])
          .filter((v) => v && typeof v === 'object' && v.id != null)
          .map((v) => ({ id: String(v.id), name: typeof v.name === 'string' && v.name ? v.name : String(v.id) }))
        setState({ list, failed: false })
        onLoaded?.(kind, list)
      },
      () => { if (alive) setState({ list: [], failed: true }) },
    )
    return () => { alive = false }
    // onLoaded is the sheet's merge; a new identity must not re-read the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, tick])
  const noun = kind === 'tracker' ? 'trackers' : 'routines'
  const blocked = (id) => !!taken && taken !== id
  const anyBlocked = !!state?.list.some((r) => blocked(r.id))
  return (
    <div ref={rootRef} className={styles.page}>
      <PickerHead title={refQuestion(kind)} onBack={onBack} />
      {state === null && <p className={p.note} role="status">{`Loading your ${noun}…`}</p>}
      {state?.failed && (
        <div className={p.actions}>
          <p className={p.error} role="alert">{`Couldn't load your ${noun}.`}</p>
          <button type="button" className={p.btn}
            onClick={() => { rootRef.current?.querySelector('[data-picker-heading]')?.focus(); setTick((n) => n + 1) }}>
            Try again
          </button>
        </div>
      )}
      {state && !state.failed && state.list.length === 0 && (
        <p className={p.note}>{`You don't have a ${kind} yet. Make one in My tools.`}</p>
      )}
      {anyBlocked && <p className={p.note} id={reasonId}>{reasonOf(cat, 'one_ref')}</p>}
      {state && state.list.length > 0 && (
        <ul className={p.list} aria-label={kind === 'tracker' ? 'Trackers' : 'Routines'}>
          {state.list.map((r) => {
            const off = blocked(r.id)
            return (
              <li key={r.id}>
                <PickRow on={current === r.id} off={off} label={r.name} why={off ? reasonId : undefined}
                  onClick={() => { if (!off) onPick(r.id, r.name) }} />
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
