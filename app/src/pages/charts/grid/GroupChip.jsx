// app/src/pages/charts/grid/GroupChip.jsx
//
// Peer group option 1 (owner 2026-12-21): the loaded group lives in the top bar as a chip right after Peer fill, not as
// a strip above the grid. The chip shows the group's name and how many of its names are on the grid. Its menu holds
// what the strip did: the heat summary, the other groups the typed ticker is in (click to switch), plus Refresh and
// Clear. Quiet Pro (docs/uct-signature-style.md §2c): a ghost button, a green dot for "a group is loaded", no gold.

import { useEffect, useRef, useState } from 'react'
import { summarizeHeat } from './GroupHeatHeader'
import styles from './GroupChip.module.css'

function pct(n) { return `${n > 0 ? '+' : ''}${n.toFixed(1)}%` }

const Chev = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
)

export default function GroupChip({ groupName, seed = null, total = null, shown = 0, holdings, alsoIn, onSwitch, onRefresh, onClear, onPageAll = null }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [open])

  const { green, count, avg, leader } = summarizeHeat(holdings)
  const switches = (Array.isArray(alsoIn) ? alsoIn : []).filter(g => g && g.id && g.name).slice(0, 6)
  const countLabel = Number.isFinite(total) && total > shown ? `${shown} of ${total}` : null
  const run = (fn) => () => { setOpen(false); fn?.() }

  return (
    // Escape is element-scoped (onKeyDown), as in ModeMenu: no raw document key listener (TERM-063 key-listener census).
    <div className={styles.root} ref={rootRef} data-testid="grid-group-chip" data-guide="workspace.gridGroup"
      onKeyDown={(e) => { if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }}>
      <button
        type="button"
        className={`${styles.chip}${open ? ' ' + styles.chipOpen : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Peer group: ${groupName}`}
        title={`Peer group: ${groupName}`}
        onClick={() => setOpen(o => !o)}
      >
        <span className={styles.dot} aria-hidden="true" />
        <span className={styles.name}>{groupName}</span>
        {countLabel && <span className={styles.count}>{countLabel}</span>}
        <span className={styles.chev}><Chev /></span>
      </button>
      {open && (
        <div className={styles.menu} role="menu" aria-label={`${groupName} group`}>
          <div className={styles.head}>
            <span className={styles.title}>{groupName}</span>
            {count > 0 && (
              <span className={styles.stats}>
                <span>{green} of {count} green</span>
                <span className={avg >= 0 ? styles.up : styles.dn}>avg {pct(avg)}</span>
                {leader && <span>leader {leader.sym} {pct(leader.changePct)}</span>}
              </span>
            )}
          </div>
          {switches.length > 0 && onSwitch && (
            <>
              <div className={styles.sep} />
              <div className={styles.section}>{seed ? `${seed} is also in` : 'Also in'}</div>
              {switches.map(g => (
                <button key={g.id} type="button" role="menuitem" className={styles.item} onClick={run(() => onSwitch(g.id, g.name))}>
                  {g.name}
                </button>
              ))}
            </>
          )}
          <div className={styles.sep} />
          {countLabel && <div className={styles.note}>Showing the top {shown} of {total}</div>}
          {/* Paging (owner 2026-12-23): Peer fill shows a group's leaders; this flips through the whole group. */}
          {onPageAll && countLabel && <button type="button" role="menuitem" className={styles.item} onClick={run(onPageAll)}>Scan all {total}</button>}
          {onRefresh && <button type="button" role="menuitem" className={styles.item} onClick={run(onRefresh)}>Refresh the group</button>}
          {onClear && <button type="button" role="menuitem" className={`${styles.item} ${styles.muted}`} onClick={run(onClear)}>Clear the group</button>}
        </div>
      )}
    </div>
  )
}
