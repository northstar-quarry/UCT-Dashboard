// Settings > Charts: the chart's keyboard shortcuts, grouped and searchable (owner's pick B, 2026-12-06).
// Read-only and read straight from `components/chart/keyboardShortcuts.js` SHORTCUTS, the same table the chart's
// `?` overlay shows, so the two cannot disagree. Rebinding is deliberately not offered here: a chord is matched in
// several places in the chart (see the head of keyboardShortcuts.js), and changing one is a chart change.
import { useMemo, useState } from 'react'
import { SHORTCUTS } from '../../components/chart/keyboardShortcuts'
import styles from './ShortcutsCard.module.css'

const GROUPS = [['tf:', 'Timeframes'], ['tool:', 'Drawing'], ['toggle:', 'Show and hide'], ['replay:', 'Replay']]
export const groupOf = (command) => (GROUPS.find(([p]) => String(command).startsWith(p)) || [null, 'Other'])[1]
const ORDER = [...GROUPS.map((g) => g[1]), 'Other']

export default function ShortcutsCard() {
  const [q, setQ] = useState('')
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const hit = SHORTCUTS.filter((s) => !needle || `${s.description} ${s.keys}`.toLowerCase().includes(needle))
    return ORDER.map((name) => [name, hit.filter((s) => groupOf(s.command) === name)]).filter(([, rows]) => rows.length)
  }, [q])
  return (
    <div className={styles.wrap}>
      <input type="search" aria-label="Search shortcuts" className={styles.search} placeholder="Search shortcuts…"
        value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.length === 0 && <div className={styles.empty}>No shortcut matches.</div>}
      <div className={styles.cols}>
        {groups.map(([name, rows]) => (
          <section key={name} className={styles.group}>
            <h4 className={styles.cap}>{name}</h4>
            <div role="table" aria-label={name}>
              {rows.map((s) => (
                <div role="row" key={s.command + s.keys} className={styles.row}>
                  <span role="cell">{s.description}</span>
                  <span role="cell" className={styles.keys}>
                    {String(s.keys).split(/\+(?=.)/).map((k, i) => <kbd key={i}>{k}</kbd>)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className={styles.hint}>Press <kbd>?</kbd> on any chart to see these there.</p>
    </div>
  )
}
