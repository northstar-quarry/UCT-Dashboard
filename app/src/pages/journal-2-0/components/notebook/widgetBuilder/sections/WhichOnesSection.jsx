import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../../../../components/chart/ChoiceMenu'
import Section, { AddBtn, OpenBtn, PickerHead, PickRow, PickerSearch, RemoveBtn, SEARCH_FROM, matches } from './Section'
import {
  filterSentence, filterProblem, opLabel, valueArity, valueLabel, rangeText, rangeIsUnbounded, reasonOf,
  isRightNow, sourceOf, VOCAB_FIELDS, refKindOf, refName, refusedRangesOf, REF_KINDS, ID_NAMED_FIELDS,
  propertyFieldFor, propertyFilterable, propertyTypeOf, NAME_WORDS,
} from '../builderCatalog'
import { loadVocabulary } from '../../../../lib/builtWidgets'
import { loadPropertyDefs } from '../propertyDefs'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/** "last 90 days" as the setting shows it: "Last 90 days". */
const asTitle = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s)

/**
 * "Which ones": the date range first, then the filters as rows (spec 5.2). Each row is a button NAMED BY ITS
 * SENTENCE ("Setup is Flag or VCP") that opens it for editing, beside its own "Remove filter: <sentence>" button
 * (spec 5.11). Open positions have no range: they are what is open right now (ruling R-17). A filter may be on one of
 * the member's own row fields (wave 10, Task 10.16: `formula:<id>`): the sheet hands this section a catalog whose
 * fields include them (`formulaFields.withFormulaFields`), so its row, its editor and "Add a filter" treat it as a field.
 */
export default function WhichOnesSection({ cat, plan, accounts, toolNames, onOpenRange, onAddFilter, onEditFilter, onRemoveFilter }) {
  const src = sourceOf(cat, plan)
  const full = plan.filters.length >= cat.maxFilters
  const id = useId()
  const range = asTitle(rangeText(cat, plan.range))
  return (
    <Section id="which" title="Which ones" end={(
      <AddBtn disabled={full} aria-describedby={full ? id : undefined} onClick={(e) => onAddFilter(e.currentTarget)}>
        Add a filter
      </AddBtn>
    )}>
      <div className={p.setting}>
        <span className={p.settingName}>Date range</span>
        {isRightNow(cat, plan) ? <span className={p.note}>Right now</span> : (
          <OpenBtn aria-label={`Date range: ${range}. Change`} onClick={(e) => onOpenRange(e.currentTarget)}>{range}</OpenBtn>
        )}
      </div>
      {plan.filters.length > 0 && (
        <ul className={p.list}>
          {plan.filters.map((f, i) => {
            const sentence = filterSentence(src?.fields.get(f.field), f, { accounts, toolNames })
            const badgeId = `${id}-b${i}`
            return (
              // Index keys: two filters can read the same; a filter's place in the plan is its identity here.
              // eslint-disable-next-line react/no-array-index-key
              <li key={i} className={p.row}>
                {/* Named by its sentence alone (spec 5.11); the badge is its description. */}
                <button type="button" className={p.rowMain} aria-label={sentence}
                  aria-describedby={f.overridable ? badgeId : undefined}
                  onClick={(e) => onEditFilter(i, e.currentTarget)}>
                  <span className={styles.sentence}>{sentence}</span>
                  {f.overridable && <span className={p.rowEnd} id={badgeId}>Changeable in the note</span>}
                </button>
                <RemoveBtn aria-label={`Remove filter: ${sentence}`} onClick={() => onRemoveFilter(i)} />
              </li>
            )
          })}
        </ul>
      )}
      {full && <p className={p.note} id={id}>{reasonOf(cat, 'too_many_filters')}</p>}
    </Section>
  )
}

/** The date range picker: every relative range, then "Fixed dates". With "Number with comparison" set to the period
 *  before, a range that has no period before it (all time, the last N trades) is disabled with the engine's own
 *  sentence (ruling R-12). A routine or tracker source counts days, not trades: its "last N trades" ranges are
 *  aria-disabled with the engine's sentence (plan.S_UNKNOWN_RANGE, wave 9). */
export function RangePicker({ cat, plan, onPick, onBack }) {
  const fixed = plan.range && plan.range.from ? plan.range : null
  const [from, setFrom] = useState(fixed?.from || '')
  const [to, setTo] = useState(fixed?.to || '')
  const reasonId = useId()
  const toolReasonId = useId()
  const fixedReasonId = useId()
  const refusedTokens = refusedRangesOf(cat, plan.source)
  const tool = refusedTokens.length > 0
  const previous = plan.view?.type === 'compare' && (plan.compare?.mode || 'previous') === 'previous'
  const badSpan = from && to && from > to
  return (
    <div className={styles.page}>
      <PickerHead title="Date range" onBack={onBack} />
      {previous && <p className={p.note} id={reasonId}>{reasonOf(cat, 'no_earlier')}</p>}
      {tool && <p className={p.note} id={toolReasonId}>{reasonOf(cat, 'unknown_range')}</p>}
      <ul className={p.list} aria-label="Date ranges">
        {cat.ranges.map((r) => {
          const unbounded = previous && rangeIsUnbounded(cat, { token: r.token })
          const refused = refusedTokens.includes(r.token)
          const off = unbounded || refused
          return (
            <li key={r.token}>
              <PickRow on={plan.range?.token === r.token} off={off} label={asTitle(rangeText(cat, { token: r.token }))}
                why={[unbounded ? reasonId : null, refused ? toolReasonId : null].filter(Boolean).join(' ') || undefined}
                onClick={() => { if (!off) onPick({ token: r.token }) }} />
            </li>
          )
        })}
      </ul>
      <fieldset className={styles.fieldset}>
        <legend className={p.label}>Fixed dates</legend>
        <div className={styles.pair}>
          <label className={p.field}>
            From
            <input type="date" className={p.input} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className={p.field}>
            To
            <input type="date" className={p.input} value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        {badSpan && <p className={p.error} id={fixedReasonId}>{reasonOf(cat, 'start_after_end')}</p>}
        <div className={p.actions}>
          <button type="button" className={p.btn} disabled={!from || !to || badSpan}
            aria-describedby={badSpan ? fixedReasonId : undefined} onClick={() => onPick({ from, to })}>
            Use these dates
          </button>
        </div>
      </fieldset>
    </div>
  )
}

/** "Add a filter", step one: which field. */
export function FieldPicker({ cat, plan, onPick, onBack }) {
  const [query, setQuery] = useState('')
  // A split-only field (be `filter: false`, routine history's Item) is never offered here.
  const all = [...(sourceOf(cat, plan)?.fields.values() || [])].filter((f) => f.filter !== false)
  const fields = all.filter((f) => matches(query, f.label))
  return (
    <div className={styles.page}>
      <PickerHead title="Filter by" onBack={onBack} />
      {all.length > SEARCH_FROM && <PickerSearch label="Search fields" value={query} onChange={setQuery} />}
      <ul className={p.list} aria-label="Fields">
        {fields.map((f) => (
          <li key={f.key}>
            <PickRow label={f.label} hint={f.needsTimes ? 'Only trades with entry and exit times' : ''}
              onClick={() => onPick(f.key)} />
          </li>
        ))}
      </ul>
      {!fields.length && <p className={p.note}>Nothing by that name.</p>}
    </div>
  )
}

/** The fields whose loaded list also names the ids in the builder's chips (`onToolNames`). */
const NAMED_LISTS = Object.freeze([...REF_KINDS, ...ID_NAMED_FIELDS])

/** The member's own values for a field, or the catalog's fixed list, as `[{value, label}]`; null while loading. A note
 *  property filter's field is not a value list: its values are the named property's (`PropertyFilterEditor`). */
function useValueList(field, onToolNames) {
  const fixed = Array.isArray(field?.values) ? field.values : null
  const own = !fixed && !field?.prop && !field?.propertyOf && VOCAB_FIELDS.includes(field?.key)
  const [state, setState] = useState(() => (fixed ? { list: fixed, failed: false } : null))
  useEffect(() => {
    if (fixed || !own) return undefined
    let alive = true
    setState(null)
    // A routine or tracker list is read again on each open (one made in My tools since is listed).
    loadVocabulary(field.key, { fresh: REF_KINDS.includes(field.key) }).then(
      (values) => {
        if (!alive) return
        const fallback = field.key === 'account' ? 'Account' : null
        const list = values.map((v) => (v && typeof v === 'object'
          ? { value: String(v.id), label: typeof v.name === 'string' && v.name ? v.name : fallback || String(v.id) }
          : { value: v, label: String(v) }))
        setState({ list, failed: false })
        // Fix 1, I-2: a routine or tracker list names the ids in every sentence the builder shows (the chips and the
        // live preview line read the same `toolNames`); so does a strategy, folder or note kind list (wave 10).
        if (NAMED_LISTS.includes(field.key)) onToolNames?.(field.key, list.map((o) => ({ id: o.value, name: o.label })))
      },
      () => {
        if (!alive) return
        setState({ list: [], failed: true })
        if (NAMED_LISTS.includes(field.key)) onToolNames?.(field.key, null)     // W9-R51
      },
    )
    return () => { alive = false }
    // onToolNames is the sheet's merge; a new identity must not re-read the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field?.key, fixed, own])
  if (fixed) return { list: fixed, failed: false, loading: false }
  if (!own) return { list: null, failed: false, loading: false }
  return { list: state?.list || [], failed: !!state?.failed, loading: state === null }
}

/**
 * One filter, new or being edited. A note property filter (the catalog field with `prop: true`, wave 10) is two steps:
 * which property, then its comparison and value (`PropertyFilterEditor`); every other field is one
 * (`FieldFilterEditor`).
 */
export function FilterEditor(props) {
  const field = sourceOf(props.cat, props.plan)?.fields.get(props.fieldKey)
  return field?.prop === true ? <PropertyFilterEditor {...props} field={field} /> : <FieldFilterEditor {...props} />
}

/**
 * Wave 10 (Task 10.17): a filter on one of the member's note properties. Step one, "Which property": the member's own
 * properties by name (`GET /vocabulary?field=property`, the notes source's own rule; read again on each open), of a
 * type the catalog says a filter can ask (the field's served `propertyTypes`, W10-R66). Step two: the comparison and a
 * value picker typed by the property's type, with "Change property" back to step one. Several property filters may sit
 * in one widget. The definitions read here (names, types, a select's options) are handed to the builder
 * (`onToolNames('propertyDefs', ...)`) so the chips name the property and its value.
 *
 * Focus never falls to the page (fix 1, I-3): each step change puts it on the new step's heading, and "Change
 * property" puts it back on the property that was picked.
 */
export function PropertyFilterEditor(props) {
  const { initial, onBack, onToolNames, field } = props
  const [prop, setProp] = useState(typeof initial?.prop === 'string' && initial.prop ? initial.prop : null)
  const [state, setState] = useState(null)       // null while loading, then {list, defs, failed}
  const [tick, setTick] = useState(0)
  const rootRef = useRef(null)
  const lastProp = useRef(prop)
  useEffect(() => {
    let alive = true
    setState(null)
    Promise.allSettled([loadVocabulary('property', { fresh: true }), loadPropertyDefs()]).then(([v, d]) => {
      if (!alive) return
      const defs = d.status === 'fulfilled' ? d.value : null
      if (defs) onToolNames?.('propertyDefs', defs)
      const list = v.status === 'fulfilled' && Array.isArray(v.value)
        ? v.value.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && x.id)
          .map((x) => ({ id: x.id, name: typeof x.name === 'string' && x.name ? x.name : '', type: x.type }))
          .filter((x) => x.name && propertyFilterable(field, x.type))
        : []
      setState({ list, defs, failed: v.status !== 'fulfilled' })
    })
    return () => { alive = false }
    // onToolNames is the sheet's merge; a new identity must not re-read the lists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])

  const row = prop ? state?.list.find((x) => x.id === prop) || null : null
  const known = state?.defs instanceof Map ? state.defs.get(prop) : undefined
  const def = known || (row ? { name: row.name, type: row.type, options: [] } : null)
  // a type whose value is picked from its options: the served table says so (`valueType: 'enum'`)
  const needsOptions = propertyTypeOf(field, def?.type)?.valueType === 'enum'
  // the first step while it (re)loads is its own step, so a "Try again" that removes itself hands focus on (fix 2)
  let step = state === null ? 'pick-loading' : 'pick'
  if (prop) {
    if (state === null) step = 'loading'
    else if (state.defs instanceof Map && !known && !row) step = 'removed'
    else if (!def || (needsOptions && !known)) step = 'failed'
    else if (!propertyFilterable(field, def.type)) step = 'unusable'
    else step = 'edit'
  }
  // A step change moves focus off the control that started it; it lands on the next one, never on the page.
  const stepKey = `${step}:${prop || ''}`
  const firstStep = useRef(true)
  useLayoutEffect(() => {
    if (firstStep.current) { firstStep.current = false; return }
    const root = rootRef.current
    if (!root || root.contains(document.activeElement)) return
    const back = !prop && lastProp.current
      ? [...root.querySelectorAll('[data-prop-id]')].find((b) => b.getAttribute('data-prop-id') === lastProp.current) : null
    ;(back || root.querySelector('[data-picker-heading]'))?.focus()
    lastProp.current = prop || lastProp.current
  }, [stepKey])

  const retry = <button type="button" className={p.btn} onClick={() => setTick((n) => n + 1)}>Try again</button>
  const change = <button type="button" className={p.btn} onClick={() => { lastProp.current = prop; setProp(null) }}>Change property</button>
  const failed = (text) => (
    <div className={p.actions}>
      <p className={p.error} role="alert">{text}</p>
      {retry}
    </div>
  )
  let body
  if (step === 'pick' || step === 'pick-loading') {
    body = (
      <>
        <PickerHead title="Which property" onBack={onBack} />
        {state === null && <p className={p.note} role="status">Loading your properties…</p>}
        {state?.failed && failed("Couldn't load your properties.")}
        {state && !state.failed && state.list.length === 0 && (
          <p className={p.note}>{"You don't have a note property to filter by yet."}</p>
        )}
        {state && state.list.length > 0 && (
          <ul className={p.list} aria-label="Properties">
            {state.list.map((x) => (
              <li key={x.id}>
                <PickRow data-prop-id={x.id} label={x.name} hint={propertyTypeOf(field, x.type)?.label || ''}
                  onClick={() => setProp(x.id)} />
              </li>
            ))}
          </ul>
        )}
      </>
    )
  } else if (step !== 'edit') {
    const title = step === 'removed' ? NAME_WORDS.property.removed : def?.name || field.label
    body = (
      <>
        <PickerHead title={title} onBack={onBack} />
        {step === 'loading' && <p className={p.note} role="status">Loading your properties…</p>}
        {step === 'removed' && <p className={p.note}>This property was removed. Pick another one.</p>}
        {step === 'failed' && failed("Couldn't load this property.")}
        {step === 'unusable' && <p className={p.note}>{"This property can't be used to filter a widget."}</p>}
        <div className={p.actions}>{change}</div>
      </>
    )
  } else {
    // A filter on another property keeps none of this one's comparison or values.
    const same = initial && initial.prop === prop
    const start = initial ? { ...initial, ...(same ? {} : { op: undefined, values: [] }) } : undefined
    body = (
      <FieldFilterEditor key={prop} {...props} initial={start} draft={undefined} field={propertyFieldFor(field, def)}
        prop={prop} onChangeProp={() => { lastProp.current = prop; setProp(null) }} />
    )
  }
  return <div ref={rootRef} className={step === 'edit' ? undefined : styles.page}>{body}</div>
}

/**
 * One filter, new or being edited: its comparison, its values, and whether a note may change it. Values come from a
 * list wherever one exists (the member's own setups, tags, symbols and accounts; a field's fixed buckets), never a
 * blank text box where a list exists (spec 5.2). `field` (a note property as one field, wave 10) replaces the
 * catalog's, and the filter carries `prop`.
 */
function FieldFilterEditor({
  cat, plan, fieldKey, initial, draft, refValue, accounts, toolNames, onApply, onRemove, onBack, onChangeRef, onToolNames,
  field: given = null, prop = null, onChangeProp,
}) {
  const field = given || sourceOf(cat, plan)?.fields.get(fieldKey)
  // Wave 9: a field that names a routine or tracker carries which one (picked in the step before, or the filter's).
  const refKind = refKindOf(field)
  const ref = refKind ? (refValue ?? initial?.ref ?? null) : null
  const ops = Array.isArray(field?.ops) && field.ops.length ? field.ops : ['in']
  // Fix 1, M-5: back from "Change routine", the editor starts from what was picked before (`draft`), keeping every
  // value the new routine or tracker can still have (a fixed list keeps only its own values).
  const start = draft || initial
  const keepable = (vs) => {
    const list = Array.isArray(field?.values) ? field.values.map((x) => x?.value) : null
    return list ? vs.filter((v) => list.includes(v)) : vs
  }
  const [op, setOp] = useState(start?.op && ops.includes(start.op) ? start.op : ops[0])
  const [values, setValues] = useState(Array.isArray(start?.values) ? keepable(start.values) : [])
  const [overridable, setOverridable] = useState(start?.overridable === true)
  const [query, setQuery] = useState('')
  const [typed, setTyped] = useState('')
  const nameId = useId()
  const problemId = useId()
  const overId = useId()
  const listState = useValueList(field, onToolNames)
  const arity = valueArity(op)
  const type = field?.type
  // Only one filter may be changed from the note (plan.py MAX_OVERRIDABLE): another one already is.
  const otherOver = plan.filters.some((f, i) => f.overridable && (initial?.index === undefined || i !== initial.index))
  // A number box holds what was typed ("1.", "-"); the filter holds numbers, and an unfinished one is caught by
  // filterProblem rather than shown as NaN.
  const clean = type === 'number' ? values.map((v) => (v === '' || v === null || v === undefined ? '' : Number(v))) : values
  const filter = { field: fieldKey, op, values: clean, overridable, ...(ref ? { ref } : {}), ...(prop ? { prop } : {}) }
  const problem = filterProblem(cat, field, filter)
  const shown = useMemo(() => {
    const list = listState.list || []
    const q = query.trim().toLowerCase()
    return q ? list.filter((x) => String(x.label).toLowerCase().includes(q)) : list
  }, [listState.list, query])

  if (!field) return null
  const setOpTo = (next) => {
    setOp(next)
    const a = valueArity(next)
    // Keep what still fits the new comparison: a list stays a list, a pair keeps its two, one keeps its first.
    setValues((vs) => (a === 'many' ? vs : vs.slice(0, a)))
  }
  const toggle = (v) => setValues((vs) => (vs.includes(v) ? vs.filter((x) => x !== v) : [...vs, v]))
  const pick = (v) => setValues((vs) => (arity === 'many' ? (vs.includes(v) ? vs : [...vs, v]) : [v]))
  const addTyped = () => {
    const t = typed.trim()
    if (!t) return
    pick(t)
    setTyped('')
  }
  const sentence = filterSentence(field, filter, { accounts, toolNames })
  // What the filter is about: the routine or tracker it names (W9-R51 wording when the list failed), else the field.
  const subject = ref ? refName(field, ref, toolNames) : field.label

  let body
  if (type === 'bool') {
    const opts = Array.isArray(field.values) ? field.values : [{ value: true, label: 'Yes' }, { value: false, label: 'No' }]
    body = (
      <div role="radiogroup" aria-label={field.label}>
        {opts.map((o) => (
          <label key={String(o.value)} className={`${p.tick} ${styles.lineTick}`}>
            <input type="radio" name={nameId} checked={values[0] === o.value} onChange={() => setValues([o.value])} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    )
  } else if (type === 'number' || type === 'day') {
    const kind = type === 'day' ? 'date' : 'number'
    const set = (i, raw) => setValues((vs) => {
      const next = [...vs]
      next[i] = raw
      return next.slice(0, arity === 2 ? 2 : 1)
    })
    const box = (i, label) => (
      <label className={p.field}>
        {label}
        <input type={kind} inputMode={kind === 'number' ? 'decimal' : undefined} className={p.input}
          value={values[i] ?? ''} onChange={(e) => set(i, e.target.value)} />
      </label>
    )
    body = (
      <div className={styles.pair}>
        {box(0, arity === 2 ? (kind === 'date' ? 'From' : 'Low') : 'Value')}
        {arity === 2 && box(1, kind === 'date' ? 'To' : 'High')}
      </div>
    )
  } else if (listState.list && op !== 'contains') {
    body = (
      <div>
        {listState.list.length > SEARCH_FROM && <PickerSearch label="Search" value={query} onChange={setQuery} />}
        {listState.loading && <p className={p.note} role="status">Loading your values…</p>}
        {listState.failed && <p className={p.error}>{"Couldn't load your values. Type one instead."}</p>}
        {!listState.loading && !listState.failed && listState.list.length === 0 && (
          <p className={p.note}>Nothing to pick from yet.</p>
        )}
        <ul className={p.list} aria-label={`${field.label} values`}>
          {shown.map((o) => (
            <li key={String(o.value)}>
              <PickRow on={values.includes(o.value)} label={o.label}
                onClick={() => (arity === 'many' ? toggle(o.value) : setValues([o.value]))} />
            </li>
          ))}
        </ul>
        {listState.failed && (
          <TypedValue typed={typed} setTyped={setTyped} onAdd={addTyped} label={field.label} />
        )}
      </div>
    )
  } else {
    // A typed value only where the values are genuinely open (a symbol "contains"), or the list could not load;
    // a month is picked with the browser's month picker (fix 1, I-8).
    body = (
      <div>
        {field.input === 'month'
          ? <TypedValue typed={typed} setTyped={setTyped} onAdd={addTyped} label={field.label} type="month"
            title={`Pick a ${field.label.toLowerCase()}`} />
          : <TypedValue typed={typed} setTyped={setTyped} onAdd={addTyped} label={field.label} />}
        {values.length > 0 && (
          <ul className={p.list} aria-label="Values">
            {values.map((v) => {
              const label = valueLabel(field, v, { accounts, toolNames })
              return (
                <li key={String(v)} className={p.row}>
                  <span className={p.rowMain}>{label}</span>
                  <RemoveBtn aria-label={`Remove ${label}`} onClick={() => setValues((vs) => vs.filter((x) => x !== v))} />
                </li>
              )
            })}
          </ul>
        )}
      </div>
    )
  }
  const locked = otherOver && !overridable

  return (
    <div className={styles.page}>
      <PickerHead title={subject} onBack={onBack} />
      {ref && onChangeRef && (
        <div className={p.actions}>
          <button type="button" className={p.btn} onClick={() => onChangeRef({ op, values, overridable })}>
            {refKind === 'tracker' ? 'Change tracker' : 'Change routine'}
          </button>
        </div>
      )}
      {prop && onChangeProp && (
        <div className={p.actions}>
          <button type="button" className={p.btn} onClick={onChangeProp}>Change property</button>
        </div>
      )}
      {ops.length > 1 && (
        <div className={p.setting}>
          <span className={p.settingName}>Comparison</span>
          <ChoiceMenu ariaLabel="Comparison" value={op} onChange={setOpTo}
            options={ops.map((o) => ({ value: o, label: `${subject} ${opLabel(o, type)}` }))} />
        </div>
      )}
      {body}
      <div>
        <label className={p.tick}>
          <input type="checkbox" checked={overridable} disabled={locked} aria-describedby={locked ? overId : undefined}
            onChange={(e) => setOverridable(e.target.checked)} />
          <span>Let each note change this filter</span>
        </label>
        {locked && <p className={p.note} id={overId}>{reasonOf(cat, 'one_overridable')}</p>}
      </div>
      <p className={problem ? p.note : p.factsLead} id={problemId}>{problem || sentence}</p>
      <div className={p.actions}>
        <button type="button" className={`${p.btn} ${p.main}`} disabled={!!problem} aria-describedby={problemId}
          onClick={() => onApply(filter)}>
          {initial?.index === undefined ? 'Add filter' : 'Update filter'}
        </button>
        {initial?.index !== undefined && (
          <button type="button" className={`${p.btn} ${p.ghost}`} onClick={onRemove}>Remove filter</button>
        )}
      </div>
    </div>
  )
}

/** "Setup" -> "setup", but an acronym keeps its case ("ET hour", "R bucket"): the server's own _lower_first. */
export function lowerFirst(s) {
  const t = String(s || '')
  return t.length >= 2 && t[0] === t[0].toUpperCase() && t[1] !== t[1].toUpperCase() ? t[0].toLowerCase() + t.slice(1) : t
}

/** "a" or "an" before a word, by its SOUND: "an emotion", "a setup", and for an acronym the letter's name
 *  ("an ET hour", "an R bucket", "a P&L"). */
export function article(word) {
  const w = String(word || '').trim()
  const acronym = /^[A-Z](?:[A-Z&]|\b|$)/.test(w)
  if (acronym) return 'AEFHILMNORSX'.includes(w[0]) ? 'an' : 'a'
  return /^[aeiou]/i.test(w) ? 'an' : 'a'
}

/** "Type a setup", "Type an ET hour". */
export const typePrompt = (label) => `Type ${article(lowerFirst(label))} ${lowerFirst(label)}`

function TypedValue({ typed, setTyped, onAdd, label, type = 'text', title }) {
  const id = useId()
  return (
    <div className={p.field}>
      <label htmlFor={id}>{title || typePrompt(label)}</label>
      <div className={styles.typedRow}>
        <input id={id} type={type} className={p.input} value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onAdd() } }} />
        <button type="button" className={p.btn} onClick={onAdd} disabled={!typed.trim()}>Add</button>
      </div>
    </div>
  )
}
