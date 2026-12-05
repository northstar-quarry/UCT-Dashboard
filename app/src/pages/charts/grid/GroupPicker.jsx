// app/src/pages/charts/grid/GroupPicker.jsx
//
// Groups picker for the Multi Charts menu. Pick a theme -> the grid repopulates
// with its today's-move leaders (top-N for the CURRENT grid size; no resize).
import { useEffect, useMemo, useState } from 'react'
import { fetchGroups } from './groupsApi'
import { getRecents } from './groupRecents'
import { pickGroup } from './gridGroupActions'
import styles from './MultiChartGrid.module.css'

export default function GroupPicker({ mc, onClose }) {
  const [groups, setGroups] = useState([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')

  useEffect(() => { let live = true; fetchGroups().then(g => { if (live) setGroups(g) }); return () => { live = false } }, [])

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return groups
    return groups.filter(g => (g.name || '').toLowerCase().includes(s))
  }, [groups, q])

  const recents = useMemo(() => {
    const byId = new Map(groups.map(g => [g.id, g]))
    return getRecents().map(id => byId.get(id)).filter(Boolean)
  }, [groups])

  // the fetch-and-fill is gridGroupActions.pickGroup — the same function the UCT Agent runs
  const pick = async (g) => {
    setBusy(g.id)
    await pickGroup(mc, g)
    setBusy('')
    onClose?.()
  }

  const curId = mc.state.group?.id
  const Row = ({ g, k }) => (
    <button key={k} type="button" className={styles.mcRow} disabled={busy === g.id} onClick={() => pick(g)}>
      <span className={styles.mcRowName}>{g.name}</span>
      <span className={styles.mcCount}>{g.chartable}</span>
      {curId === g.id && (
        <span className={`${styles.mcCheck} ${styles.mcCheckGold}`} aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 12 12"><path d="M2.5 6.4l2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      )}
    </button>
  )

  return (
    <div className={styles.groupPicker}>
      <div className={styles.mcLabel}>Groups</div>
      <input
        className={styles.mcSearch}
        placeholder="Search groups…"
        value={q}
        onChange={e => setQ(e.target.value)}
        aria-label="Search groups"
      />
      {!q.trim() && recents.length > 0 && (
        <>
          <div className={styles.mcLabel}>Recent</div>
          <div>{recents.map(g => Row({ g, k: `r-${g.id}` }))}</div>
          <div className={styles.mcLabel}>All groups</div>
        </>
      )}
      <div className={styles.groupList}>
        {shown.map(g => Row({ g, k: g.id }))}
        {shown.length === 0 && <div className={styles.groupEmpty}>No groups</div>}
      </div>
    </div>
  )
}
