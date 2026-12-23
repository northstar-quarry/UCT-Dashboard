import { useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import haptics from '../../../components/mobile/haptics'
import { tfLabel, tfSortKey, makeTfCode, isValidTf, tfSpokenLabel } from '../../../components/chart/timeframes'
import { TF_ORDER } from '../../../components/chart/keyboardShortcuts'
import styles from './MobileCharts.module.css'
import ts from './MobileTfSheet.module.css'

/* Timeframe picker — a bottom-sheet grid of the 8 native timeframes plus any
 * custom intervals the user has built in chart settings (desktop and phone see
 * the same list; customs come from cs.header.customTimeframes). The active code
 * is gold. One tap commits + closes.
 *
 * ⭐ "+ Custom" (ROUND-3 #7, lane CH): the desktop timeframe menu's "Add custom interval" on the phone, the same
 * model: a count and a unit become a code through `makeTfCode` (45 minutes → '45', 2 hours → '120', 3 days → '3D'),
 * refused unless `isValidTf`. With `onAddCustom` (the host's writer of `header.customTimeframes`, the desktop's own
 * `addCustomTf` shape: save the code, then switch to it) the code joins the list; without one the chart still
 * switches to it, and the grid keeps showing the current code.
 */
const UNITS = [['minutes', 'Min'], ['hours', 'Hours'], ['days', 'Days'], ['weeks', 'Weeks'], ['months', 'Months']]

export default function MobileTfSheet({ open, onClose, tf, onTf, customTfs = [], onAddCustom = null, className = '' }) {
  const codes = [...new Set([...TF_ORDER, ...customTfs, ...(tf ? [tf] : [])])]
    .sort((a, b) => tfSortKey(a) - tfSortKey(b))
  const [adding, setAdding] = useState(false)

  return (
    <Sheet open={open} onClose={() => { setAdding(false); onClose() }} variant="bottom-sheet" title="Timeframe" ariaLabel="Timeframe picker" className={className}>
      <div className={styles.tfGrid} role="listbox" aria-label="Timeframes">
        {codes.map((code) => (
          <button
            key={code}
            type="button"
            role="option"
            aria-selected={code === tf}
            className={`${styles.tfCell} ${code === tf ? styles.tfCellActive : ''}`}
            onClick={() => { haptics.tap(); onTf(code); onClose() }}
          >
            {tfLabel(code)}
          </button>
        ))}
      </div>
      {!adding && (
        <button type="button" className={styles.row} data-testid="tf-add-custom"
          aria-expanded="false" onClick={() => { haptics.tap(); setAdding(true) }}>
          <span className={styles.rowLabel}>+ Custom interval</span>
        </button>
      )}
      {adding && (
        <CustomAdder
          onPick={(code) => {
            haptics.tap()
            if (onAddCustom) onAddCustom(code)
            else onTf(code)
            setAdding(false)
            onClose()
          }}
        />
      )}
    </Sheet>
  )
}

function CustomAdder({ onPick }) {
  const [unit, setUnit] = useState('minutes')
  const [count, setCount] = useState('')
  const n = parseInt(count, 10)
  const code = n >= 1 ? makeTfCode(unit, n) : null
  const ok = !!code && isValidTf(code)
  return (
    <div className={ts.adder} role="group" aria-label="Add custom interval">
      <div className={ts.adderTitle}>Add custom interval</div>
      <div className={ts.adderRow}>
        <input className={ts.count} type="number" inputMode="numeric" min="1" placeholder="#" value={count}
          aria-label="Interval count" enterKeyHint="done"
          onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter' && ok) onPick(code) }}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus />
        <button type="button" className={ts.add} disabled={!ok} onClick={() => ok && onPick(code)}>
          {ok ? `Add ${tfLabel(code)}` : 'Add'}
        </button>
      </div>
      <div className={ts.units} role="radiogroup" aria-label="Interval unit">
        {UNITS.map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={unit === v}
            className={`${ts.unit} ${unit === v ? ts.unitOn : ''}`} onClick={() => setUnit(v)}>{label}</button>
        ))}
      </div>
      {ok && <div className={ts.preview}>{tfSpokenLabel(code)} candles</div>}
    </div>
  )
}
