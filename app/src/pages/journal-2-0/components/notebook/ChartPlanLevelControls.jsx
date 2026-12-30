/**
 * ChartPlanLevelControls -- the keyboard and screen-reader door to a chart plan's levels
 * (lane FIN-A11Y, review R4 finding I-6). Rendered by ChartPlanPanel, and only there.
 *
 * Before this file a plan level could only be made or moved by drawing on the chart canvas
 * with a pointer, and everything downstream (R:R, size, alerts, the Setups board) needs a
 * level. A horizontal line at a price does not depend on the path of a pointer, so it gets a
 * typed door (WCAG 2.1.1):
 *
 *   RoleChoice        what the level is, Entry, Stop, Target or none yet, in the app's one
 *                     "pick one" control: ONE Tab stop, the arrow keys in its list.
 *   LevelPriceField   a level's price as a number field. Type and press Enter (or leave the
 *                     field) to move the line; ArrowUp / ArrowDown step one tick and
 *                     PageUp / PageDown ten, writing at once so the line moves as you step.
 *                     Escape puts back the price the line is at.
 *   AlertButton       sets an alert at a level. Which side to watch comes from the plan; where
 *                     it cannot, the button asks: when the price crosses above, or below.
 *   AddLevelForm      "Add a level at price": a number, a role, a button.
 *
 * ⛔ These are controls only. They compute nothing about the plan and write nothing
 * themselves: the panel owns the write (`moveLevel` / `addLevel` in lib/chartPlan.js, then the
 * member's own `updateAttributes`). Nothing here touches StockChart or the drawing overlay.
 */
import { useEffect, useId, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import MenuButton from '../../board/MenuButton'
import { PRICE_ROLES } from '../../lib/planLevels'
import { levelStep, roundToStep } from '../../lib/chartPlan'
import styles from './ChartPlanPanel.module.css'

const ROLE_LABEL = { entry: 'Entry', stop: 'Stop', target: 'Target' }
const ROLE_CHOICES = [{ value: '', label: 'No role yet' }, ...PRICE_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))]

/** A price as the number field shows it (two places from a dollar up). */
const fieldPrice = (p) => (Number.isFinite(p) ? (p >= 1 ? p.toFixed(2) : String(p)) : '')

const validPrice = (raw) => {
  if (raw === '' || raw == null) return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function RoleChoice({ role, label, onChange }) {
  return <ChoiceMenu ariaLabel={label} value={role} options={ROLE_CHOICES} onChange={onChange} btnClassName={styles.role} />
}

export function LevelPriceField({ price, label, onCommit, onInvalid }) {
  const shown = fieldPrice(price)
  const [draft, setDraft] = useState(shown)
  useEffect(() => { setDraft(shown) }, [shown])
  const step = levelStep(price)

  const commit = (raw, viaStep = false) => {
    const n = validPrice(raw)
    if (n == null) {
      setDraft(shown)
      onInvalid?.()
      return
    }
    const next = roundToStep(n, step)
    if (next === price) { setDraft(shown); return }
    setDraft(fieldPrice(next))
    onCommit(next, viaStep)
  }

  const onKeyDown = (e) => {
    const steps = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key]
    if (steps) {
      e.preventDefault()
      const base = validPrice(draft) ?? price
      const next = roundToStep(base + steps * step, step)
      if (next > 0) commit(String(next), true)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      commit(draft)
    } else if (e.key === 'Escape' && draft !== shown) {
      e.stopPropagation()
      setDraft(shown)
    }
  }

  return (
    <input
      type="number"
      inputMode="decimal"
      className={styles.priceInput}
      aria-label={label}
      min="0"
      step={step}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => { if (draft !== shown) commit(draft) }}
      data-level-price=""
    />
  )
}

/** `ask`: the plan does not say which side to watch, so the button's menu does. */
export function AlertButton({ at, ask, busy, onArm, buttonProps }) {
  const label = `Set an alert at ${at}`
  if (!ask) {
    return (
      <button type="button" className={styles.btn} disabled={busy} aria-label={label} onClick={() => onArm(null)} {...buttonProps}>
        <UIcon name="bell" size={16} gold={false} />
        {busy ? 'Setting it…' : 'Set an alert'}
      </button>
    )
  }
  return (
    <MenuButton label={label} title={null} icon="bell" size={14} className={styles.btn} testId="plan-alert-menu" buttonProps={{ disabled: busy, ...buttonProps }} items={[
      { label: `When it crosses above ${at}`, icon: 'chevronUp', run: () => onArm('above') },
      { label: `When it crosses below ${at}`, icon: 'chevronDown', run: () => onArm('below') },
    ]}>
      {busy ? 'Setting it…' : 'Set an alert'}
    </MenuButton>
  )
}

export function AddLevelForm({ onAdd, onInvalid }) {
  const id = useId()
  const inputRef = useRef(null)
  const [price, setPrice] = useState('')
  const [role, setRole] = useState('')
  const submit = (e) => {
    e.preventDefault()
    const n = validPrice(price)
    if (n == null) {
      onInvalid?.()
      inputRef.current?.focus()
      return
    }
    onAdd(roundToStep(n, levelStep(n)), role || null)
    setPrice('')
    setRole('')
  }
  return (
    <form className={styles.addLevel} onSubmit={submit} noValidate data-add-level="">
      <RoleChoice role={role} label="Role of the new level" onChange={setRole} />
      <label className={styles.unseen} htmlFor={`${id}price`}>Add a level at price</label>
      <input
        ref={inputRef}
        id={`${id}price`}
        type="number"
        inputMode="decimal"
        className={styles.priceInput}
        placeholder="Price"
        min="0"
        step="0.01"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <button type="submit" className={styles.btn} title="Enter adds it">Add level</button>
    </form>
  )
}
