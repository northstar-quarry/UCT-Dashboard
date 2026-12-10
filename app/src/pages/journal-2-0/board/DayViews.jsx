// Two ways the board draws a result split by day (or month), over the SAME engine payload a bar view gets:
// upright columns around a zero line, and a calendar heat map. Every mark is a drill door with the keyboard the
// Notebook's views have (cellGroup). Gain and loss are never colour alone: a column points up or down, and a
// losing day's cell is hatched.
import { useState } from 'react'
import { tableModelOf, measuresOf, cellSpeech, periodText, spansYears } from '../components/notebook/widgets/builtViews/builtModel'
import { useCellGroup, drillFor } from '../components/notebook/widgets/builtViews/cellGroup'
import { columnsOf, weeksOf, valueOf, stepOf, WEEKDAYS } from './dayMath'
import s from './Board.module.css'

const NO_ROWS = 'No rows to show.'

export function ColumnsView({ params, onDrill }) {
  const model = tableModelOf(params || {})
  const m = measuresOf(params || {})[0]
  const group = useCellGroup()
  // The column under the pointer or the keyboard: its day and figure are written under the chart, between the ends.
  const [at, setAt] = useState(null)
  if (!model.rows.length || !m) return <p className={s.wNote}>{NO_ROWS}</p>
  const { zero, columns } = columnsOf(model.rows)
  const first = columns[0].row.label
  const last = columns[columns.length - 1].row.label
  const years = spansYears([first, last])
  const shown = label => periodText(label, years)
  const cur = at !== null && columns[at] ? columns[at] : null
  return (
    <div className={s.cols} data-testid="columns-view">
      <div className={s.colsPlot} role="group" aria-label={`${m.label || 'Value'} by ${first === last ? 'day' : 'period'}`} {...group.groupProps}>
        <span className={s.colsZero} style={{ top: `${zero * 100}%` }} aria-hidden="true" />
        {columns.map(({ row, value, share }, i) => {
          const speech = `${row.label}: ${cellSpeech(row.values[0], m)}`
          const up = value != null && value >= 0
          const item = group.itemProps(i, drillFor(onDrill, row, row.label), speech)
          return (
            <div key={row.key} className={s.col} data-at={at === i ? '' : undefined} {...item}
              onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(a => (a === i ? null : a))}
              onFocus={(e) => { item.onFocus?.(e); setAt(i) }} onBlur={(e) => { item.onBlur?.(e); setAt(a => (a === i ? null : a)) }}>
              {value != null && (
                <span className={up ? s.colUp : s.colDown} data-dir={up ? 'up' : 'down'}
                  style={up ? { bottom: `${(1 - zero) * 100}%`, height: `${share * 100}%` } : { top: `${zero * 100}%`, height: `${share * 100}%` }} />
              )}
            </div>
          )
        })}
      </div>
      <div className={s.colsEnds} aria-hidden="true">
        <span>{shown(first)}</span>
        {cur && (
          <span className={s.colsAt} data-testid="columns-readout">
            {shown(cur.row.label)}{' '}
            <b data-dir={cur.value == null ? undefined : cur.value >= 0 ? 'up' : 'down'}>{cur.row.values[0]?.text ?? ''}</b>
          </span>
        )}
        {last !== first && <span>{shown(last)}</span>}
      </div>
    </div>
  )
}

export function MonthHeatView({ params, onDrill }) {
  const model = tableModelOf(params || {})
  const m = measuresOf(params || {})[0]
  const group = useCellGroup()
  // The day under the pointer or the keyboard: written out under the grid, where the key to the shades rests.
  const [at, setAt] = useState(null)
  const { weeks, rowsShown, max, months } = weeksOf(model.rows)
  if (!weeks.length || !m) return <p className={s.wNote}>{NO_ROWS}</p>
  const years = spansYears([weeks[0][0].day, weeks[weeks.length - 1][6].day])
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
            const item = group.itemProps(order.get(day), drillFor(onDrill, row, day), speech)
            const here = { day, weekday: wd, text: row.values[0]?.text ?? '', dir: value == null ? undefined : value >= 0 ? 'up' : 'down' }
            const leave = () => setAt(a => (a?.day === day ? null : a))
            return (
              <span key={day} className={s.heatCell} data-step={stepOf(value, max)} data-dir={here.dir} data-at={at?.day === day ? '' : undefined}
                {...item} onPointerEnter={() => setAt(here)} onPointerLeave={leave}
                onFocus={(e) => { item.onFocus?.(e); setAt(here) }} onBlur={(e) => { item.onBlur?.(e); leave() }} />
            )
          }),
        ])}
      </div>
      <div className={s.heatFoot} aria-hidden="true">
        {at ? (
          <span className={s.colsAt} data-testid="heat-readout">{`${at.weekday}, ${periodText(at.day, years)}`}{' '}<b data-dir={at.dir}>{at.text}</b></span>
        ) : (
          <span className={s.heatKey} data-testid="heat-key">
            Smaller{[1, 2, 3, 4].map(k => <i key={k} className={s.heatCell} data-step={k} data-dir="up" />)}larger
            <i className={s.heatCell} data-step="3" data-dir="down" />a losing day
          </span>
        )}
      </div>
    </div>
  )
}

export const LOOKS = Object.freeze({ columns: ColumnsView, months: MonthHeatView })
