import { useEffect, useId, useState } from 'react'
import ChoiceMenu from '../../../../../../components/chart/ChoiceMenu'
import Section, { OpenBtn, PickerHead, PickRow, PickerSearch, RemoveBtn, SEARCH_FROM, matches } from './Section'
import { splitFields, reasonOf, thenAllowed, refKindOf, refName } from '../builderCatalog'
import { measureLabel } from '../formulaFields'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/** The choice that leaves the groups as they come. */
const OWN_ORDER = 'own'

/**
 * "Split it by": optional, one field, and a second ("Then by") for tables only. With a split the member can order
 * the groups by a measure and keep the top N (at most 40). A second split is offered while the view is a table or
 * still the suggested one (it then becomes a table); otherwise it is disabled with the engine's own sentence.
 * The member's own row fields that give text or yes/no split too (wave 10, Task 10.16): the sheet hands this section
 * a catalog whose fields include them (`formulaFields.withFormulaFields`), and they read by their own names.
 */
export default function SplitSection({ cat, plan, toolNames, onOpen, onClear, onSort }) {
  const thenReasonId = useId()
  const fields = new Map(splitFields(cat, plan).map((f) => [f.key, f]))
  const split = plan.split
  // A field that names a routine or tracker reads as that one ("Split by Sleep"), wave 9.
  const labelOf = (key, ref) => {
    const f = fields.get(key)
    return refKindOf(f) && ref ? refName(f, ref, toolNames) : f?.label || key
  }
  const byLabel = split ? labelOf(split.by, split.ref) : null
  const thenLabel = split?.then ? labelOf(split.then, split.ref2) : null
  const thenOff = !thenAllowed(cat, plan) && !split?.then
  const orders = plan.measures.flatMap((pm, i) => {
    const label = measureLabel(cat, plan, pm, toolNames)
    return [
      { value: `${i}:desc`, label: `${label}, highest first` },
      { value: `${i}:asc`, label: `${label}, lowest first` },
    ]
  })
  const setOrder = (v) => {
    if (v === OWN_ORDER) { onSort(null); return }
    const [mi, dir] = v.split(':')
    onSort({ measure: Number(mi), dir, top: plan.sort?.top ?? 10 })
  }
  return (
    <Section id="split" title="Split it by" end={(
      <span className={styles.ends}>
        {split && <RemoveBtn beside aria-label={`Remove split: ${byLabel}`} onClick={() => onClear('by')} />}
        <OpenBtn onClick={(e) => onOpen('by', e.currentTarget)}
          aria-label={split ? `Split by ${byLabel}. Change` : 'No split. Pick one'}>
          {split ? byLabel : 'No split'}
        </OpenBtn>
      </span>
    )}>
      {split && (
        <div>
          <div className={p.setting}>
            <span className={p.settingName}>Then by</span>
            <span className={styles.ends}>
              {split.then && <RemoveBtn beside aria-label={`Remove second split: ${thenLabel}`} onClick={() => onClear('then')} />}
              <OpenBtn disabled={thenOff} aria-describedby={thenOff ? thenReasonId : undefined}
                onClick={(e) => onOpen('then', e.currentTarget)}
                aria-label={split.then ? `Then by ${thenLabel}. Change` : 'No second split. Pick one'}>
                {split.then ? thenLabel : 'Nothing'}
              </OpenBtn>
            </span>
          </div>
          {thenOff && <p className={p.note} id={thenReasonId}>{reasonOf(cat, 'then_table_only')}</p>}
          <div className={p.setting}>
            <span className={p.settingName}>Order</span>
            <ChoiceMenu ariaLabel="Order" value={plan.sort ? `${plan.sort.measure}:${plan.sort.dir}` : OWN_ORDER}
              onChange={setOrder} options={[{ value: OWN_ORDER, label: 'In their own order' }, ...orders]} />
          </div>
          {plan.sort && (
            <label className={p.setting}>
              <span className={p.settingName}>Show the top</span>
              <TopInput max={cat.topMax} value={plan.sort.top ?? 10} onCommit={(n) => onSort({ ...plan.sort, top: n })} />
            </label>
          )}
        </div>
      )}
    </Section>
  )
}

/** The split picker: "No split" (for the first) or "Nothing" (for the second), then every field that can split. */
export function SplitPicker({ cat, plan, slot, onPick, onBack }) {
  const [query, setQuery] = useState('')
  const all = splitFields(cat, plan).filter((f) => slot === 'by' || f.key !== plan.split?.by)
  const fields = all.filter((f) => matches(query, f.label))
  const current = slot === 'by' ? plan.split?.by || null : plan.split?.then || null
  return (
    <div className={styles.page}>
      <PickerHead title={slot === 'by' ? 'Split it by' : 'Then split by'} onBack={onBack} />
      {all.length > SEARCH_FROM && <PickerSearch label="Search fields" value={query} onChange={setQuery} />}
      <ul className={p.list} aria-label="Fields">
        {!query.trim() && (
          <li>
            <PickRow on={current === null} label={slot === 'by' ? 'No split' : 'Nothing'} onClick={() => onPick(null)} />
          </li>
        )}
        {fields.map((f) => (
          <li key={f.key}><PickRow on={current === f.key} label={f.label} onClick={() => onPick(f.key)} /></li>
        ))}
      </ul>
      {!fields.length && <p className={p.note}>Nothing by that name.</p>}
    </div>
  )
}

/** "Show the top": what was typed is kept while it is typed (a box that snaps back on every key cannot be cleared to
 *  type 25); a whole number from 1 to the cap is applied, anything else goes back to the last good value on blur. */
function TopInput({ max, value, onCommit }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  const valid = (t) => /^\d+$/.test(t) && Number(t) >= 1 && Number(t) <= max
  return (
    <input type="number" aria-label="Show the top" inputMode="numeric" min={1} max={max} className={`${p.input} ${styles.short}`} value={text}
      onChange={(e) => { setText(e.target.value); if (valid(e.target.value)) onCommit(Number(e.target.value)) }}
      onBlur={() => { if (!valid(text)) setText(String(value)) }} />
  )
}
