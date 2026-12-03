/** Small shared pieces of the Breadth Lab's modes. */
import ReactECharts from 'echarts-for-react'
import Select from '../../../components/ui/Select'
import { MEASURES } from './labMath'
import { HORIZONS } from './labMath'
import { UnderlineTabs } from '../signature/sigKit'
import styles from './Lab.module.css'

export function Signed({ v, digits = 1 }) {
  if (v == null || !Number.isFinite(v)) return <span className={styles.faint}>—</span>
  const cls = v > 0.05 ? styles.up : v < -0.05 ? styles.down : ''
  return <span className={cls}>{`${v > 0 ? '+' : ''}${v.toFixed(digits)}%`.replace('-', '−')}</span>
}

// eslint-disable-next-line react-refresh/only-export-components -- shared with the Lab
export const share = v => (v == null ? '—' : `${Math.round(v * 100)}%`)

const GROUPS = [...new Set(MEASURES.map(m => m.group))]

export function MeasureSelect({ value, onChange, label, testId, className = '' }) {
  return (
    <Select className={`${styles.select} ${className}`} value={value} aria-label={label}
      onChange={e => onChange(e.target.value)} data-testid={testId}>
      {GROUPS.map(g => (
        <optgroup key={g} label={g}>
          {MEASURES.filter(m => m.group === g).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </optgroup>
      ))}
    </Select>
  )
}

export function HorizonPick({ value, onChange }) {
  return (
    <UnderlineTabs small value={value} onChange={onChange} ariaLabel="How far ahead"
      options={HORIZONS.map(h => ({ value: h.key, label: h.short, title: h.label }))} />
  )
}

export function LabChart({ option, height, onEvents, onChartReady, testId, label }) {
  return (
    <div role="img" aria-label={label} data-testid={testId}>
      <ReactECharts option={option} notMerge lazyUpdate style={{ height, width: '100%' }} onEvents={onEvents} onChartReady={onChartReady}
        opts={{ renderer: 'canvas' }} />
    </div>
  )
}
