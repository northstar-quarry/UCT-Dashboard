// H15 "Everywhere" (2026-11-30) — THE MEMBER'S OWN INDICATOR OVER TODAY'S WIRE NAMES, IN THE APP ONLY.
//
// Under the Morning Wire's rundown, a member with saved indicators picks one and sees it over the wire's Top picks: one
// tile per name, its value on the newest CLOSED daily bar, a Yes / No for a signal, or the refusal by name.
//
// ⛔ ONE ENGINE: every tile is G11's server cell (`useIndicatorColumns` → POST /api/user-definitions/columns), drawn
// through G11's own cell view (`watchlist/indicatorColumns.cellView`); nothing here computes. The indicators offered are
// the member's own entries of the server's column catalog (`ind:u_…` keys), never a house list and never another
// member's.
// ⛔ PRIVATE AND IN-APP ONLY: it renders in the member's own page from their own session's reads; nothing is posted,
// sent, published or shared anywhere (no Discord, no Substack, no X, no email), and the wire itself is never changed.
import { useContext, useMemo, useState } from 'react'
import { AuthContext } from '../../context/AuthContext'
import useIndicatorColumns, { useIndicatorColumnCatalog } from '../../hooks/useIndicatorColumns'
import { cellView } from '../../pages/watchlist/indicatorColumns'
import styles from './WireIndicatorStrip.module.css'

/** A member's own saved indicator column (never a house one). */
export const MEMBER_KEY = /^ind:u_[0-9a-f]{12}\.[A-Za-z][A-Za-z0-9_]*$/
const storeKey = (userId) => `uct.wire.indicator.${userId}`

/** The picker's entries in catalog order: a one-output indicator as one option, a many-output one as an `<optgroup>`
 *  under its name holding each output's own label (the catalog's `indicator` / `output`, `indicator_columns.
 *  labels_for`). An entry that carries neither stays one option under its full label. Pure. */
export function pickerGroups(entries) {
  const out = []
  const byIndicator = new Map()
  for (const c of entries || []) {
    if (c && c.output && c.indicator) {
      const id = c.defId || c.indicator
      let g = byIndicator.get(id)
      if (!g) { g = { label: c.indicator, options: [] }; byIndicator.set(id, g); out.push(g) }
      g.options.push({ key: c.key, label: c.output })
    } else if (c) {
      out.push({ key: c.key, label: c.label })
    }
  }
  return out
}

function readChoice(userId) {
  try { return window.localStorage.getItem(storeKey(userId)) || null } catch { return null }
}
function writeChoice(userId, key) {
  try { window.localStorage.setItem(storeKey(userId), key) } catch { /* the choice is kept for this view only */ }
}

export default function WireIndicatorStrip({ syms }) {
  const user = useContext(AuthContext)?.user || null
  const userId = user ? (user.id ?? null) : null
  const names = useMemo(() => [...new Set((syms || []).map((s) => String(s || '').toUpperCase()).filter(Boolean))], [syms])
  const catalog = useIndicatorColumnCatalog(userId != null && names.length > 0)
  const mine = useMemo(() => catalog.filter((c) => MEMBER_KEY.test(c.key)), [catalog])
  const [picked, setPicked] = useState(() => (userId != null ? readChoice(userId) : null))
  const chosen = mine.find((c) => c.key === picked) || mine[0] || null
  const columns = useIndicatorColumns(chosen ? [chosen.key] : [], chosen ? names : [])
  if (!chosen || !names.length) return null
  const col = columns && columns[chosen.key]
  const pick = (key) => { setPicked(key); if (userId != null) writeChoice(userId, key) }
  return (
    <section className={styles.strip} data-testid="wire-indicator-strip" aria-label="Your indicator on today's wire names">
      <div className={styles.head}>
        <span className={styles.title}>Your indicator on today&rsquo;s picks</span>
        <select className={styles.select} value={chosen.key} onChange={(e) => pick(e.target.value)} aria-label="Your indicator">
          {pickerGroups(mine).map((g) => (g.options
            ? <optgroup key={`g:${g.options[0].key}`} label={g.label}>
                {g.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </optgroup>
            : <option key={g.key} value={g.key}>{g.label}</option>))}
        </select>
        <span className={styles.note}>Private to you · newest closed daily bar</span>
      </div>
      <ul className={styles.grid}>
        {names.map((sym) => {
          const cell = col ? (col.refused || (col.cells && col.cells[sym])) : null
          const v = cellView(cell)
          const state = cell && cell.state ? cell.state : 'pending'
          return (
            <li key={sym} className={styles.tile} data-sym={sym} data-state={state} title={v.title}>
              <span className={styles.sym}>{sym}</span>
              <span className={styles.value}>{v.t}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
