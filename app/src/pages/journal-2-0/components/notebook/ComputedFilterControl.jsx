import { useEffect, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import p from './library/parts.module.css'
import styles from './NotesTableView.module.css'

const OPS = [
  { value: 'gt', label: 'is above' },
  { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is below' },
  { value: 'lte', label: 'is at most' },
  { value: 'eq', label: 'equals' },
  { value: 'neq', label: 'is not' },
  { value: 'is_not_empty', label: 'has a value' },
  { value: 'is_empty', label: 'is empty' },
]
const NEEDS_NUMBER = new Set(['gt', 'gte', 'lt', 'lte', 'eq', 'neq'])

/** The words a filter condition reads as, e.g. "R is above 1". */
export function describeComputedFilter(name, cond) {
  if (!cond) return ''
  const op = OPS.find((o) => o.value === cond.op)?.label || cond.op
  return NEEDS_NUMBER.has(cond.op) ? `${name} ${op} ${cond.value}` : `${name} ${op}`
}

/**
 * Wave 11 (lane 11B): filter the table by a formula or rollup value. A small
 * dialog off the column header: a condition, a number, then Show or Clear.
 * Escape, a press outside it or its own button close it; focus returns there.
 * `cond` is the active condition for this column (or null); `onChange(cond|null)`.
 * `words`: the button carries the column's name (a phone, where no header does).
 */
export default function ComputedFilterControl({ name, cond, onChange, words = false }) {
  const [open, setOpen] = useState(false)
  const [op, setOp] = useState(cond?.op || 'gt')
  const [num, setNum] = useState(cond?.value ?? '')
  const [error, setError] = useState(null)
  const boxRef = useRef(null)
  const btnRef = useRef(null)
  const popRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    setOp(cond?.op || 'gt')
    setNum(cond?.value ?? '')
    setError(null)
    const raf = requestAnimationFrame(() => popRef.current?.querySelector('input, button')?.focus())
    // The list of conditions is drawn on the page's root, and belongs to this dialog.
    const away = (e) => {
      if (!boxRef.current?.contains(e.target) && !e.target.closest?.('[data-choice-menu]')) setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    return () => { cancelAnimationFrame(raf); document.removeEventListener('pointerdown', away) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setOpen(false)
    requestAnimationFrame(() => btnRef.current?.focus())
  }
  const apply = () => {
    if (NEEDS_NUMBER.has(op)) {
      const n = Number(num)
      if (num === '' || !Number.isFinite(n)) { setError('Type a number to compare with.'); return }
      onChange({ op, value: n })
    } else {
      onChange({ op })
    }
    close()
  }
  const clear = () => { onChange(null); close() }

  return (
    <span className={styles.filterWrap} ref={boxRef} data-words={words ? '' : undefined} onClick={(e) => e.stopPropagation()}>
      <button
        ref={btnRef}
        type="button"
        className={`${p.btn} ${words ? '' : p.icon}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={cond ? `Filter ${name}: ${describeComputedFilter(name, cond)}` : `Filter ${name}`}
        title={cond ? describeComputedFilter(name, cond) : `Filter ${name}`}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {words ? (cond ? describeComputedFilter(name, cond) : `Filter ${name}`) : <UIcon name="sliders" {...TOOLBAR_ICON} />}
        {cond && <span className={p.dot} aria-hidden="true" data-filter-on="" />}
      </button>
      {open && (
        <div
          ref={popRef}
          className={styles.filterPop}
          role="dialog"
          aria-label={`Filter ${name}`}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}
        >
          <p className={p.note}>{`Show notes where ${name}`}</p>
          <div className={styles.filterFields}>
            <ChoiceMenu ariaLabel="Condition" value={op} onChange={(next) => { setOp(next); setError(null) }} options={OPS} />
            {NEEDS_NUMBER.has(op) && (
              <input className={p.input} type="number" inputMode="decimal" value={num} aria-label="Number"
                aria-invalid={error ? true : undefined}
                onChange={(e) => { setNum(e.target.value); setError(null) }}
                onKeyDown={(e) => { if (e.key === 'Enter') apply() }} />
            )}
          </div>
          {error && <p className={p.error} role="alert">{error}</p>}
          <div className={p.foot}>
            {cond && <button type="button" className={`${p.btn} ${p.ghost}`} onClick={clear}>Clear</button>}
            <button type="button" className={`${p.btn} ${p.main}`} onClick={apply}>Show</button>
          </div>
        </div>
      )}
    </span>
  )
}
