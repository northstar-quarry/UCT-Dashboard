import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import Section, { AddBtn, PickerHead, PickRow, PickerSearch, RemoveBtn, SEARCH_FROM, matches } from './Section'
import { THEMES, measuresFor, coverageText, reasonOf, propTypesOf } from '../builderCatalog'
import { measureLabel, measureId } from '../formulaFields'
import { loadVocabulary } from '../../../../lib/builtWidgets'
import { loadPropertyDefs } from '../propertyDefs'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/**
 * "What to measure": the picked measures (1 to 3) as rows, each with its coverage on this member's data when it
 * needs a per-row value ("R known on 23 of 47 trades", from the last preview), and "Add a measure" to open the picker.
 * The last measure has no cross: a widget measures something. A measure may be one of the member's own fields
 * (wave 10, Task 10.16), named by its own name ("Exit efficiency (average)"); it is added and taken out from "Your own
 * fields", and its row opens the same picker.
 */
export default function MeasureSection({ cat, plan, byNeed, toolNames, onOpen, onRemove }) {
  const only = plan.measures.length <= 1
  const full = plan.measures.length >= cat.maxMeasures
  return (
    <Section id="measure" title="What to measure"
      end={!full && <AddBtn onClick={(e) => onOpen(e.currentTarget)}>Add a measure</AddBtn>}>
      <ul className={p.list}>
        {plan.measures.map((pm, i) => {
          const label = measureLabel(cat, plan, pm, toolNames)
          const cov = coverageText(cat, pm.key ? cat.measures.get(pm.key) : null, byNeed)
          return (
            <li key={measureId(pm)} className={p.row}>
              <button type="button" className={p.rowMain} aria-label={`${label}. Change measures`}
                onClick={(e) => onOpen(e.currentTarget)}>
                <span className={p.rowName}>{label}</span>
                {cov && <span className={p.rowHint}>{cov}</span>}
              </button>
              {!only && <RemoveBtn aria-label={`Remove measure: ${label}`} onClick={() => onRemove(i)} />}
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

/**
 * Wave 10 (Task 10.17): "Sum of a property" adds up ONE of the member's properties, picked here by name: the member's
 * properties (`GET /vocabulary?field=property`, the notes source's own rule, read again on each open) of a type the
 * measure's catalog row says it adds up (`prop.types`, W10-R66: be sources.PROP_SUM_TYPES). Each toggles a sum of that
 * property in or out (`{key, prop}`); several may be summed side by side. The definitions read with them are handed to
 * the builder so the rows name the property.
 */
export function PropertyMeasurePicker({ cat, plan, measureKey, onToggle, onToolNames, onBack }) {
  const [state, setState] = useState(null)       // null while loading, then {list, failed}
  const [tick, setTick] = useState(0)
  const fullId = useId()
  const types = propTypesOf(cat.measures.get(measureKey)) || []
  // Fix 2, m-new-3: a "Try again" removes itself; focus goes to the list's heading, never the page.
  const rootRef = useRef(null)
  const firstLoad = useRef(true)
  const loading = state === null
  useLayoutEffect(() => {
    if (firstLoad.current) { firstLoad.current = false; return }
    const root = rootRef.current
    if (!root || root.contains(document.activeElement)) return
    root.querySelector('[data-picker-heading]')?.focus()
  }, [loading])
  useEffect(() => {
    let alive = true
    setState(null)
    Promise.allSettled([loadVocabulary('property', { fresh: true }), loadPropertyDefs()]).then(([v, d]) => {
      if (!alive) return
      if (d.status === 'fulfilled') onToolNames?.('propertyDefs', d.value)
      const list = v.status === 'fulfilled' && Array.isArray(v.value)
        ? v.value.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && x.id && types.includes(x.type)
          && typeof x.name === 'string' && x.name)
        : []
      setState({ list, failed: v.status !== 'fulfilled' })
    })
    return () => { alive = false }
    // onToolNames is the sheet's merge; a new identity must not re-read the lists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])
  const m = cat.measures.get(measureKey)
  const on = (id) => plan.measures.some((x) => x.key === measureKey && x.prop === id)
  const full = plan.measures.length >= cat.maxMeasures
  return (
    <div ref={rootRef} className={styles.page}>
      <PickerHead title={m?.label || measureKey} back="Back to the measures" onBack={onBack} />
      {m?.meaning && <p className={p.note}>{m.meaning}</p>}
      {full && <p className={p.note} id={fullId}>{reasonOf(cat, 'too_many_measures')}</p>}
      {state === null && <p className={p.note} role="status">Loading your properties…</p>}
      {state?.failed && (
        <div className={p.actions}>
          <p className={p.error} role="alert">{"Couldn't load your properties."}</p>
          <button type="button" className={p.btn} onClick={() => setTick((n) => n + 1)}>Try again</button>
        </div>
      )}
      {state && !state.failed && state.list.length === 0 && (
        <p className={p.note}>{"You don't have a property this can add up yet."}</p>
      )}
      {state && state.list.length > 0 && (
        <ul className={p.list} aria-label="Properties to add up">
          {state.list.map((x) => {
            const picked = on(x.id)
            const off = picked ? plan.measures.length <= 1 : full
            return (
              <li key={x.id}>
                <PickRow on={picked} off={off} label={x.name} why={off && !picked ? fullId : undefined}
                  onClick={() => { if (!off) onToggle({ key: measureKey, prop: x.id }) }} />
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * The measure picker, grouped by theme (Results, Win/loss, Risk, Time, Process), each with its one-line meaning. Each
 * measure toggles in or out (at most three). A measure that adds up one of the member's properties (wave 10) opens its
 * property list instead (`PropertyMeasurePicker`).
 */
export function MeasurePicker({ cat, plan, byNeed, onToggle, onToolNames, onBack }) {
  const [propFor, setPropFor] = useState(null)
  const [query, setQuery] = useState('')
  // Fix 1, I-3: opening a property list puts focus on its heading; leaving it, back on the measure that opened it.
  const rootRef = useRef(null)
  const lastFor = useRef(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return }
    const root = rootRef.current
    if (!root) return
    const back = !propFor && lastFor.current
      ? [...root.querySelectorAll('[data-measure-key]')].find((b) => b.getAttribute('data-measure-key') === lastFor.current)
      : null
    ;(back || root.querySelector('[data-picker-heading]'))?.focus()
    if (propFor) lastFor.current = propFor
  }, [propFor])
  const fullId = useId()
  const picked = new Set(plan.measures.map((m) => m.key))
  const full = plan.measures.length >= cat.maxMeasures
  const all = measuresFor(cat, plan.source)
  const byTheme = new Map(THEMES.map(([k]) => [k, []]))
  for (const m of all.filter((x) => matches(query, x.label, x.meaning))) {
    if (!byTheme.has(m.theme)) byTheme.set(m.theme, [])
    byTheme.get(m.theme).push(m)
  }
  const groups = [...byTheme.entries()].filter(([, list]) => list.length)
  const themeLabel = new Map(THEMES)

  if (propFor) {
    return (
      <div ref={rootRef}>
        <PropertyMeasurePicker cat={cat} plan={plan} measureKey={propFor} onToggle={onToggle}
          onToolNames={onToolNames} onBack={() => setPropFor(null)} />
      </div>
    )
  }
  return (
    <div ref={rootRef} className={styles.page}>
      <PickerHead title="What to measure" onBack={onBack} />
      {all.length > SEARCH_FROM && <PickerSearch label="Search measures" value={query} onChange={setQuery} />}
      <p className={p.note} id={fullId}>
        {full ? `${plan.measures.length} picked. Take one out to pick another.` : `Pick up to ${cat.maxMeasures}. Picked ${plan.measures.length}.`}
      </p>
      {groups.map(([theme, list]) => (
        <div key={theme} className={p.group} role="group" aria-label={themeLabel.get(theme) || theme}>
          <div className={p.groupHead}><h4 className={p.label}>{themeLabel.get(theme) || theme}</h4></div>
          <ul className={p.list}>
            {list.map((m) => {
              const on = picked.has(m.key)
              // A property sum is picked per property, in its own list: never full or the last one here.
              const perProp = propTypesOf(m) !== null
              const off = !perProp && (on ? plan.measures.length <= 1 : full)
              const cov = coverageText(cat, m, byNeed)
              return (
                <li key={m.key}>
                  <PickRow on={on} off={off} label={m.label} hint={[m.meaning, cov].filter(Boolean).join(' ')}
                    why={off && !on ? fullId : undefined} data-measure-key={m.key}
                    onClick={() => {
                      if (perProp) setPropFor(m.key)
                      else if (!off) onToggle(m.key)
                    }} />
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {!groups.length && <p className={p.note}>Nothing by that name.</p>}
    </div>
  )
}
