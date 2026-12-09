// Two ways the board draws a result split by day (or month), over the SAME engine payload a bar view gets:
// upright columns around a zero line, and a calendar heat map. Every mark is a drill door with the keyboard the
// Notebook's views have (cellGroup). Gain and loss are never colour alone: a column points up or down, and a
// losing day's cell is hatched.
import { tableModelOf, measuresOf, cellSpeech } from '../components/notebook/widgets/builtViews/builtModel'
import { useCellGroup, drillFor } from '../components/notebook/widgets/builtViews/cellGroup'
import { columnsOf, weeksOf, valueOf, stepOf, WEEKDAYS } from './dayMath'
import s from './Board.module.css'

const NO_ROWS = 'No rows to show.'

export function ColumnsView({ params, onDrill }) {
  const model = tableModelOf(params || {})
  const m = measuresOf(params || {})[0]
  const group = useCellGroup()
  if (!model.rows.length || !m) return <p className={s.wNote}>{NO_ROWS}</p>
  const { zero, columns } = columnsOf(model.rows)
  const first = columns[0].row.label
  const last = columns[columns.length - 1].row.label
  return (
    <div className={s.cols} data-testid="columns-view">
      <div className={s.colsPlot} role="group" aria-label={`${m.label || 'Value'} by ${first === last ? 'day' : 'period'}`} {...group.groupProps}>
        <span className={s.colsZero} style={{ top: `${zero * 100}%` }} aria-hidden="true" />
        {columns.map(({ row, value, share }, i) => {
          const speech = `${row.label}: ${cellSpeech(row.values[0], m)}`
          const up = value != null && value >= 0
          return (
            <div key={row.key} className={s.col} title={speech} {...group.itemProps(i, drillFor(onDrill, row, row.label), speech)}>
              {value != null && (
                <span className={up ? s.colUp : s.colDown} data-dir={up ? 'up' : 'down'}
                  style={up ? { bottom: `${(1 - zero) * 100}%`, height: `${share * 100}%` } : { top: `${zero * 100}%`, height: `${share * 100}%` }} />
              )}
            </div>
          )
        })}
      </div>
      <div className={s.colsEnds} aria-hidden="true"><span>{first}</span>{last !== first && <span>{last}</span>}</div>
    </div>
  )
}

export function MonthHeatView({ params, onDrill }) {
  const model = tableModelOf(params || {})
  const m = measuresOf(params || {})[0]
  const group = useCellGroup()
  const { weeks, rowsShown, max, months } = weeksOf(model.rows)
  if (!weeks.length || !m) return <p className={s.wNote}>{NO_ROWS}</p>
  // Each traded day's place among the doors, in reading order down the weekday rows (the arrow keys follow it).
  const order = new Map()
  for (let d = 0; d < rowsShown; d += 1) for (const w of weeks) if (w[d].row) order.set(w[d].day, order.size)
  return (
    <div className={s.heat} data-testid="month-heat-view">
      <div className={s.heatGrid} role="group" aria-label={`${m.label || 'Value'} by day`} {...group.groupProps}
        style={{ gridTemplateColumns: `auto repeat(${weeks.length}, minmax(12px, 1fr))`, gridTemplateRows: `auto repeat(${rowsShown}, minmax(12px, 1fr))` }}>
        <span />
        {months.map((name, i) => <span key={`m${i}`} className={s.heatHead} aria-hidden="true">{name}</span>)}
        {WEEKDAYS.slice(0, rowsShown).map((wd, d) => [
          <span key={wd} className={s.heatSide} aria-hidden="true">{wd}</span>,
          ...weeks.map((w) => {
            const { day, row } = w[d]
            if (!row) return <span key={day} className={s.heatCell} data-step="0" />
            const value = valueOf(row)
            const speech = `${day}: ${cellSpeech(row.values[0], m)}`
            return (
              <span key={day} className={s.heatCell} title={speech} data-step={stepOf(value, max)}
                data-dir={value == null ? undefined : value >= 0 ? 'up' : 'down'}
                {...group.itemProps(order.get(day), drillFor(onDrill, row, day), speech)} />
            )
          }),
        ])}
      </div>
    </div>
  )
}

export const LOOKS = Object.freeze({ columns: ColumnsView, months: MonthHeatView })
