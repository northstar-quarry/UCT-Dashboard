import { useEffect, useId, useState } from 'react'
import ChoiceMenu from '../../../../../../components/chart/ChoiceMenu'
import Section, { OpenBtn, PickerHead, PickRow } from './Section'
import { VIEW_LABELS, viewReason, autoView, rangeIsUnbounded, reasonOf } from '../builderCatalog'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'
import { ViewGlyph } from './ViewGlyph'
import { unitWord } from '../../widgets/builtViews/builtModel'

const ACCENT_NAMES = new Map([
  ['gold', 'Gold'], ['green', 'Green'], ['red', 'Red'], ['blue', 'Blue'], ['purple', 'Purple'], ['teal', 'Teal'],
  ['orange', 'Orange'],
])

/**
 * "Show it as": the view, then its own settings: what a comparison is against, a progress bar's target, the accent
 * colour and whether each figure shows its count.
 */
export default function ViewSection({ cat, plan, unit = 'trades', onOpen, onCompare, onDisplay }) {
  // The W10.3 walk fix: the source's OWN served unit, through the one noun table (notes say notes).
  const noun = unitWord(unit)
  const prevReasonId = useId()
  const view = new Map(VIEW_LABELS).get(plan.view.type) || plan.view.type
  const cmp = plan.compare || null
  // "Dates I pick" is applied only once both dates make a span: an unfinished pair never reaches the preview.
  const [picking, setPicking] = useState(false)
  const rangeOn = cmp?.mode === 'range' || picking
  const unbounded = rangeIsUnbounded(cat, plan.range)
  const [target, setTarget] = useState(plan.display.target === null ? '' : String(plan.display.target))
  useEffect(() => { setTarget(plan.display.target === null ? '' : String(plan.display.target)) }, [plan.display.target])
  const setCompare = (mode) => {
    if (mode === 'range') { setPicking(cmp?.mode !== 'range'); return }
    setPicking(false)
    onCompare({ mode })
  }
  return (
    <Section id="view" title="Show it as" end={(
      <OpenBtn aria-label={`Show it as: ${view}. Change`} onClick={(e) => onOpen(e.currentTarget)}>{view}</OpenBtn>
    )}>
      <div>
        {plan.view.type === 'compare' && (
          <div className={styles.block}>
            <div className={p.setting}>
              <span className={p.settingName}>Compare with</span>
              <ChoiceMenu ariaLabel="Compare with" value={rangeOn ? 'range' : cmp?.mode || 'previous'} onChange={setCompare}
                options={[
                  { value: 'previous', label: 'The period before', disabled: unbounded },
                  { value: 'all', label: 'All time' },
                  { value: 'range', label: 'Dates I pick' },
                ]} />
            </div>
            {unbounded && <p className={p.note} id={prevReasonId}>{reasonOf(cat, 'no_earlier')}</p>}
            {rangeOn && (
              <CompareDates cat={cat} cmp={cmp?.mode === 'range' ? cmp : null}
                onCompare={(c) => { setPicking(false); onCompare(c) }} />
            )}
          </div>
        )}
        <label className={p.setting}>
          <span className={p.settingName}>Target for a progress bar</span>
          <input type="number" inputMode="decimal" className={`${p.input} ${styles.short}`} value={target}
            onChange={(e) => {
              setTarget(e.target.value)
              const raw = e.target.value.trim()
              if (raw === '') onDisplay({ target: null })
              else if (Number.isFinite(Number(raw))) onDisplay({ target: Number(raw) })
            }} />
        </label>
        {cat.accents.length > 0 && (
          <div className={p.setting}>
            <span className={p.settingName}>Color</span>
            <ChoiceMenu ariaLabel="Color" value={plan.display.accent} onChange={(a) => onDisplay({ accent: a })}
              options={cat.accents.map((a) => ({
                value: a, label: ACCENT_NAMES.get(a) || a, icon: <span className={styles.swatch} data-accent={a} />,
              }))} />
          </div>
        )}
        <label className={`${p.tick} ${styles.lineTick}`}>
          <input type="checkbox" checked={plan.display.showN} onChange={(e) => onDisplay({ showN: e.target.checked })} />
          <span>{`Show how many ${noun} each figure is from`}</span>
        </label>
        <p className={p.note}>Averages and rates always show it.</p>
      </div>
    </Section>
  )
}

/** The views a widget can be drawn as, with a small picture each and the suggested one marked. A view that cannot show
 *  what was picked says why with the engine's own line. A comparison is judged by what picking it compares with
 *  (`fitView`: all time where the range has no period before it), so such a range does not refuse it. */
export function ViewPicker({ cat, plan, onPick, onBack }) {
  const suggested = autoView(cat, plan)
  const compared = plan.compare ? plan
    : { ...plan, compare: { mode: rangeIsUnbounded(cat, plan.range) ? 'all' : 'previous' } }
  return (
    <div className={styles.page}>
      <PickerHead title="Show it as" onBack={onBack} />
      <ul className={p.list} aria-label="Views">
        {VIEW_LABELS.filter(([k]) => cat.views.includes(k)).map(([key, label]) => {
          const reason = viewReason(cat, key === 'compare' ? compared : plan, key)
          return (
            <li key={key}>
              <PickRow on={plan.view.type === key} off={!!reason} picture={<ViewGlyph view={key} />} label={label}
                hint={reason || (key === suggested ? 'Suggested for what you picked.' : '')}
                onClick={() => { if (!reason) onPick(key) }} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function CompareDates({ cat, cmp, onCompare }) {
  const badId = useId()
  const [from, setFrom] = useState(cmp?.from || '')
  const [to, setTo] = useState(cmp?.to || '')
  const bad = from && to && from > to
  const apply = (f, t) => { if (f && t && f <= t) onCompare({ mode: 'range', from: f, to: t }) }
  return (
    <>
      <div className={styles.pair}>
        <label className={p.field}>
          From
          <input type="date" className={p.input} value={from} aria-describedby={bad ? badId : undefined}
            onChange={(e) => { setFrom(e.target.value); apply(e.target.value, to) }} />
        </label>
        <label className={p.field}>
          To
          <input type="date" className={p.input} value={to}
            onChange={(e) => { setTo(e.target.value); apply(from, e.target.value) }} />
        </label>
      </div>
      {bad && <p className={p.error} id={badId}>{reasonOf(cat, 'start_after_end')}</p>}
    </>
  )
}
