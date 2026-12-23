// app/src/components/search/SearchRowActions.jsx — the two things a member does with a symbol without opening it
// (lane SR, 2026-12-23, top-tier audit round 3: "each result needs add-to-watchlist and set-alert actions"):
//   ☆ put it on (or take it off) the Flagged list, the list onboarding and the ticker sheet use (useFlagged);
//   🔔 a price alert, set right here (useWatchlistAlerts: the same create call and refusal text as the ticker sheet).
// The alert form mounts only when asked for, so the alerts list is read only then.
import { useState } from 'react'
import UIcon from '../ui/UIcon'
import useWatchlistAlerts from '../../hooks/useWatchlistAlerts'
import { alertRefusal } from '../../lib/priceAlert'
import styles from './SearchRowActions.module.css'

export function StarButton({ sym, flagged, onToggle }) {
  return (
    <button type="button" className={`${styles.act} ${flagged ? styles.on : ''}`} tabIndex={-1}
      aria-pressed={flagged} aria-label={flagged ? `Remove ${sym} from Flagged` : `Add ${sym} to Flagged`}
      data-testid={`search-star-${sym}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); onToggle(sym) }}>
      <UIcon name={flagged ? 'star-fill' : 'star'} size={16} gold={flagged} />
    </button>
  )
}

export function BellButton({ sym, open, onToggle }) {
  return (
    <button type="button" className={`${styles.act} ${open ? styles.on : ''}`} tabIndex={-1}
      aria-expanded={open} aria-label={`Set a price alert for ${sym}`} data-testid={`search-bell-${sym}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); onToggle(sym) }}>
      <UIcon name="bell" size={16} gold={open} />
    </button>
  )
}

/** The inline alert form under a result row. `price` seeds the field (the row's live price), never submitted unasked. */
export function AlertForm({ sym, price, onDone }) {
  const { createAlert } = useWatchlistAlerts()
  const [dir, setDir] = useState('above')
  const [value, setValue] = useState(Number.isFinite(price) ? String(price) : '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const submit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const p = parseFloat(value)
    if (!Number.isFinite(p) || p <= 0) { setMsg('Enter a price above 0.'); return }
    setBusy(true)
    const refused = alertRefusal(await createAlert(sym, p, dir))
    setBusy(false)
    if (refused) { setMsg(refused); return }
    setMsg(`Alert set: ${sym} ${dir} ${p}.`)
    onDone?.(true)
  }
  return (
    <form className={styles.form} onSubmit={submit} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }}
      aria-label={`Price alert for ${sym}`} data-testid={`search-alert-form-${sym}`}>
      <span className={styles.formLabel}>Alert when {sym} is</span>
      <select className={styles.sel} value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Direction">
        <option value="above">above</option>
        <option value="below">below</option>
      </select>
      <input className={styles.inp} inputMode="decimal" enterKeyHint="done" value={value} aria-label="Price"
        onChange={(e) => setValue(e.target.value)} />
      <button type="submit" className={styles.set} disabled={busy}>{busy ? 'Setting…' : 'Set'}</button>
      {msg && <span className={styles.msg} role="status">{msg}</span>}
    </form>
  )
}
