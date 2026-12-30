// Custom-Period Sort — the config popover shown right after you drag-highlight a period.
// Shows the (editable) start/end dates + the highlighted symbol's % change over the span,
// then Sort / Cancel. ⚡ The ranking starts loading the moment this opens (usePeriodStocks, the results table's own read),
// so by the time the member presses Sort it is usually there.
import { useEffect, useId, useState } from 'react'
import Input from '../../components/ui/Input'
import ChoiceMenu from '../../components/chart/ChoiceMenu'
import Checkbox from '../../components/ui/Checkbox'
import FieldError from '../../components/ui/FieldError'
import { usePeriodGroups, usePeriodStocks } from './widgets/periodSortScan'
import styles from './PeriodSortPanel.module.css'

const DATE_REST_MS = 500   // a typed date passes through others on its way: only the one it rests on is loaded
const GROUPS = [{ value: 'theme', label: 'Themes' }, { value: 'sector', label: 'Sectors' }, { value: 'industry', label: 'Industries' }]
const TIMEFRAMES = [{ value: 'D', label: 'Daily' }, { value: 'W', label: 'Weekly' }, { value: 'M', label: 'Monthly' }]
const MARKS = [{ value: 'off', label: 'Off' }, { value: 'line', label: 'Gold vertical line' }, { value: 'candle', label: 'Gold start candle' }]

const ymdToInput = (ymd) => { const s = String(ymd); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` }
const inputToYmd = (v) => parseInt(String(v).replace(/-/g, ''), 10)

// `lists` (optional, [{ id, name }]): lists of the host's own that can be ranked by themselves; `onSort` is given `list:<id>`.
export default function PeriodSortConfig({ sel, onSort, onCancel, lists = [] }) {
  const [start, setStart] = useState(ymdToInput(sel.start))
  const [end, setEnd] = useState(ymdToInput(sel.end))
  const [replay, setReplay] = useState(false)
  const [markStart, setMarkStart] = useState('off')  // off | line (gold vertical line) | candle (gold start-date candle)
  const [groupBy, setGroupBy] = useState('stocks')   // stocks | theme | sector | industry | list:<id>
  const [tf, setTf] = useState('D')                  // D | W | M — linked charts switch to this
  const valid = start && end && inputToYmd(start) < inputToYmd(end)
  // TERM-067: every control here is named by its visible label, and the one rule the
  // Sort button enforces is said in words beside the field that breaks it.
  const uid = useId()
  const ids = { start: `${uid}-start`, end: `${uid}-end` }
  const endError = start && end && !valid ? 'End must be after start.' : null

  const want = valid ? `${inputToYmd(start)}:${inputToYmd(end)}` : ''
  const [ahead, setAhead] = useState(want)
  useEffect(() => {
    if (want === ahead) return undefined
    const t = setTimeout(() => setAhead(want), DATE_REST_MS)
    return () => clearTimeout(t)
  }, [want, ahead])
  const [aStart, aEnd] = ahead ? ahead.split(':').map(Number) : [null, null]
  usePeriodStocks(aStart, aEnd)
  usePeriodGroups(aStart, aEnd, GROUPS.some((g) => g.value === groupBy) ? groupBy : null)

  const sort = () => { if (valid) onSort(inputToYmd(start), inputToYmd(end), replay, groupBy === 'stocks' ? null : groupBy, tf, markStart) }

  return (
    <div className={styles.cfgBackdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <div className={styles.cfg} role="dialog" aria-label="Custom-Period Sort">
        <div className={styles.cfgHead}>Custom-Period Sort</div>
        <div className={styles.cfgBody}>
          <div className={styles.cfgRow}>
            <span className={styles.cfgLabel}>Sort</span>
            <ChoiceMenu ariaLabel="Sort" value={groupBy} onChange={setGroupBy}
              options={[{ value: 'stocks', label: 'US common stocks' }, ...lists.map((l) => ({ value: `list:${l.id}`, label: l.name })), ...GROUPS]} />
          </div>
          <div className={styles.cfgRow}>
            <label className={styles.cfgLabel} htmlFor={ids.start}>Start</label>
            <Input id={ids.start} type="date" className={styles.cfgDate} value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div className={styles.cfgRow}>
            <label className={styles.cfgLabel} htmlFor={ids.end}>End</label>
            <Input id={ids.end} type="date" className={styles.cfgDate} value={end} error={endError} onChange={(e) => setEnd(e.target.value)} />
          </div>
          <FieldError forId={ids.end} className={styles.cfgError}>{endError}</FieldError>
          <div className={styles.cfgRow}>
            <span className={styles.cfgLabel}>Timeframe</span>
            <ChoiceMenu ariaLabel="Timeframe" value={tf} onChange={setTf} options={TIMEFRAMES} />
          </div>
          {/* Replay mode: charts linked to the results cut off every bar past the End date
              (TradingView-style), re-framed to default zoom, until you exit replay mode. */}
          <label className={styles.cfgReplay}>
            <Checkbox checked={replay} onChange={(e) => setReplay(e.target.checked)} />
            <span>Replay mode<span className={styles.cfgReplayHint}>Hide bars after the end date on linked charts</span></span>
          </label>
          {/* Mark start date on every linked chart (cleared on exit replay): a thin gold
              vertical line, or paint the start-date candle gold. */}
          <div className={styles.cfgRow}>
            <span className={styles.cfgLabel}>Mark start</span>
            <ChoiceMenu ariaLabel="Mark start" value={markStart} onChange={setMarkStart} options={MARKS} />
          </div>
        </div>
        <div className={styles.cfgActions}>
          <button type="button" className={`${styles.cfgBtn} ${styles.cfgBtnGhost}`} onClick={onCancel}>Cancel</button>
          <button type="button" className={`${styles.cfgBtn} ${styles.cfgBtnMain}`} disabled={!valid} onClick={sort}>Sort</button>
        </div>
      </div>
    </div>
  )
}
