// app/src/components/chart/pane/OlderBarsNote.jsx
//
// ⭐⭐ (2026-12-22) A MULTI-CHART CELL HAS NO NOTES STRIP (`AttachedPineDisclosures` sits under a `ChartPane`, and a cell
// draws `StockChart` alone), so a script that stays short of history there left a gap and no word. This is that one
// sentence, on the cell. `engine/olderBars.js` decides when it is true and owns the words; the strip says the same ones.
import { useSyncExternalStore } from 'react'
import * as defaultRegistry from '../engine/nativeRegistry'
import { OLDER_BARS_SENTENCE, shortOfOlderBars, onOlderBarsChange } from '../engine/olderBars'
import { attachedInstanceIds, withoutHouseInstances } from './AttachedPineDisclosures'
import styles from './OlderBarsNote.module.css'

export default function OlderBarsNote({ settings = null, noticeScope = '', registry = defaultRegistry }) {
  const read = () => {
    const noted = withoutHouseInstances(settings, registry)
    const short = new Set(shortOfOlderBars(attachedInstanceIds(noted), noticeScope))
    if (!short.size) return ''
    const names = noted.indicatorInstances.filter((i) => i && short.has(i.instanceId))
      .map((i) => { const d = registry.getDefinition(i.defId); return (d && d.meta && d.meta.name) || 'This script' })
    return [...new Set(names)].join(', ')
  }
  const names = useSyncExternalStore(onOlderBarsChange, read)
  if (!names) return null
  return (
    <div className={styles.host}>
      <p className={styles.note} data-testid="older-bars-note">
        <b className={styles.name}>{names}: </b><span className={styles.said}>{OLDER_BARS_SENTENCE}</span>
      </p>
    </div>
  )
}
