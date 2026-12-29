/**
 * The day's checklist: what the member wants to tick off, on the day's page and on Today. It is saved with the day's notes,
 * and only the list is sent (the server keeps the rest).
 */

import { useState } from 'react'
import { uid } from '../../../../utils/uid'
import UIcon from '../../../../components/ui/UIcon'
import Input from '../../../../components/ui/Input'
import RemovedLine from './RemovedLine'
import p from '../pageParts.module.css'
import styles from './DayRulesChecklist.module.css'

const MAX_RULES = 25
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase()

export default function DayRulesChecklist({
  title = null,     // written over the list, with the count; a board's card has its own title
  rules = [],
  onSave,
  // The member's standing rules (labels), offered for a day that does not have them yet.
  myRules = [],
}) {
  const [newLabel, setNewLabel] = useState('')
  const [error, setError] = useState(null)
  const [removed, setRemoved] = useState(null)   // { at, item }
  // The list as it was changed here, while its saves are on their way: they go one after another, so a second tick right
  // after the first would otherwise be worked out from a list without the first.
  const [held, setHeld] = useState(null)         // { list, saves }
  const list = held?.list ?? rules

  const change = async (next, failed) => {
    setError(null)
    setHeld((h) => ({ list: next, saves: (h?.saves ?? 0) + 1 }))
    const ok = await onSave({ rules: next })
    setHeld((h) => (h && h.saves > 1 ? { ...h, saves: h.saves - 1 } : null))
    if (!ok) setError(failed)
    return ok
  }

  const add = async () => {
    const label = newLabel.trim()
    if (!label) return
    setRemoved(null)
    setNewLabel('')
    if (!(await change([...list, { id: uid(), label, checked: false }], 'Couldn’t save this item. Try again.'))) setNewLabel((now) => now || label)
  }
  const toggle = (at) => change(list.map((r, i) => (i === at ? { ...r, checked: !r.checked } : r)), 'Couldn’t save the tick. Try again.')
  const remove = async (at) => {
    setRemoved(null)
    if (await change(list.filter((_, i) => i !== at), 'Couldn’t remove this item. Try again.')) setRemoved({ at, item: list[at] })
  }
  const undo = () => {
    const { at, item } = removed
    setRemoved(null)
    change([...list.slice(0, at), item, ...list.slice(at)], 'Couldn’t put it back. Try again.')
  }

  const offered = myRules.filter((l) => l && !list.some((r) => same(r.label, l))).slice(0, Math.max(0, MAX_RULES - list.length))
  const addMine = () => {
    setRemoved(null)
    change([...list, ...offered.map((label) => ({ id: uid(), label, checked: false }))], 'Couldn’t add your rules. Try again.')
  }

  const isFull = list.length >= MAX_RULES
  const done = list.filter((r) => r.checked).length

  return (
    <div>
      {title && (
        <div className={styles.head}>
          <h2 className={p.title}>{title}</h2>
          {list.length > 0 && <span className={styles.count}>{done} of {list.length} done</span>}
        </div>
      )}

      {list.length > 0 && (
        <ul className={styles.list}>
          {list.map((r, i) => (
            <li key={r.id} className={styles.item} data-done={r.checked ? '' : undefined}>
              <label className={styles.label}>
                <input type="checkbox" checked={r.checked} onChange={() => toggle(i)} />
                <span>{r.label}</span>
              </label>
              <button type="button" className={styles.remove} onClick={() => remove(i)} aria-label={`Remove ${r.label}`} title="Remove">
                <UIcon name="x" size={13} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.length === 0 && <p className={`${p.quiet} ${styles.empty}`}>What do you want to tick off before and after you trade?</p>}
      {removed && <RemovedLine what={removed.item.label} onUndo={undo} onDone={() => setRemoved(null)} />}
      {error && <p className={`${p.wrong} ${styles.wrong}`} role="alert">{error}</p>}

      {!isFull && (
        <div className={styles.add}>
          <Input aria-label="New item"
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
            placeholder="e.g. Sized at 1R"
            className={styles.input}
          />
          <button type="button" className={p.btn} onClick={add} disabled={!newLabel.trim()}>Add</button>
          {offered.length > 0 && (
            <button type="button" className={p.btn} onClick={addMine}>
              {offered.length === 1 ? 'Add my rule to this list' : `Add my ${offered.length} rules to this list`}
            </button>
          )}
        </div>
      )}
      {isFull && <p className={p.quiet}>This list is full: it holds {MAX_RULES} items.</p>}
    </div>
  )
}
