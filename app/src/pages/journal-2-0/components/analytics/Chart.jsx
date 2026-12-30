/** One chart of an Insights section. `money`: it draws the member's own dollars, so privacy mode blurs it. */
import { useMemo } from 'react'
import ReactECharts from 'echarts-for-react'
import { onNarrow } from './charts'
import s from './parts.module.css'

export default function Chart({ option, label, height = 220, money = false }) {
  const drawn = useMemo(() => onNarrow(option), [option])
  return (
    <div className={s.chart} role="img" aria-label={label} data-private-chart={money || undefined}>
      <ReactECharts option={drawn} style={{ height, width: '100%' }} notMerge />
    </div>
  )
}
