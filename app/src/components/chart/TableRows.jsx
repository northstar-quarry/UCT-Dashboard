// app/src/components/chart/TableRows.jsx
//
// One table's own settings in an indicator's panel: shown, and which corner it stands in.
// The tables are the ones the chart drew last (`engine/drawnTables.js`), whichever lane drew them.
import { useSyncExternalStore } from 'react'
import Switch from '../ui/Switch'
import { TABLE_PLACES, subscribeTables, tableChoice, tablesDrawn } from './engine/drawnTables'

const words = (p) => { const t = p.replace('_', ' ').replace('middle center', 'center'); return t[0].toUpperCase() + t.slice(1) }

export default function TableRows({ inst, label, styles, onWrite }) {
  const homes = useSyncExternalStore(subscribeTables, () => tablesDrawn(inst.instanceId))
  return homes.flatMap((home) => {
    const name = homes.length > 1 ? `Table (${words(home).toLowerCase()})` : 'Table'
    const { hidden, position } = tableChoice(inst, home)
    return [
      <div className={styles.insField} data-field={`__tableShown__:${home}`} data-measure="compact" key={`shown-${home}`}>
        <span className={styles.insFieldLabel}>{`${name} shown`}</span>
        <span className={styles.insFieldCtl}>
          <Switch checked={!hidden} aria-label={`${label} ${name} shown`} className={styles.soft} checkedClassName={styles.softOn}
            knobClassName={styles.softKnob} onClick={() => onWrite(home, 'hidden', hidden ? null : true)} />
        </span>
      </div>,
      <div className={styles.insField} data-field={`__tablePlace__:${home}`} data-measure="medium" key={`place-${home}`}>
        <span className={styles.insFieldLabel}>{`${name} position`}</span>
        <span className={styles.insFieldCtl}>
          <select className={styles.indSelect} value={position || home} aria-label={`${label} ${name} position`}
            onChange={(e) => onWrite(home, 'position', e.target.value === home ? null : e.target.value)}>
            {TABLE_PLACES.map((p) => <option key={p} value={p}>{words(p)}</option>)}
          </select>
        </span>
      </div>,
    ]
  })
}
