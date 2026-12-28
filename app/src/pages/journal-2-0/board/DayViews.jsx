// Two ways the board draws a result split by day (or month), over the SAME engine payload a bar view gets:
// upright columns around a zero line, and a calendar heat map. Every mark is a drill door with the keyboard the
// Notebook's views have (cellGroup). Gain and loss are never colour alone: a column points up or down, and a
// losing day's cell carries a minus.
import { useState } from 'react'
import { tableModelOf, measuresOf, cellSpeech, periodText, spansYears } from '../components/notebook/widgets/builtViews/builtModel'
import { useCellGroup, drillFor } from '../components/notebook/widgets/builtViews/cellGroup'
import { useChartWidth, niceTicks, axisText, axisPicks, textW, clamp } from '../components/notebook/widgets/builtViews/svg'
import { columnsOf, weeksOf, valueOf, stepOf, WEEKDAYS } from './dayMath'
import s from './Board.module.css'

const NO_ROWS = 'No rows to show.'

export function ColumnsView({ params, onDrill }) {
  const model = tableModelOf(params || {})
  const m = measuresOf(params || {})[0]
  const group = useCellGroup()
  // The column under the pointer or the keyboard: its day and figure are written under the chart, between the ends.
  const [at, setAt] = useState(null)
  const [boxRef, width] = useChartWidth()
  if (!model.rows.length || !m) return <p className={s.wNote}>{NO_ROWS}</p>
  const { zero, columns, top, bottom } = columnsOf(model.rows)
  // The same scale the board's lines have: round values on the right, a hairline at each.
  const marks = m.fmt === 'private' ? [] : niceTicks(bottom, top, 4)
  const step = marks.length > 1 ? marks[1] - marks[0] : 0
  const gutter = Math.ceil(Math.max(0, ...marks.map(v => textW(axisText(v, m.fmt, step), 11)))) + 8
  const yOf = v => ((top - v) / ((top - bottom) || 1)) * 100
  const slot = Math.max(1, (width - gutter) / columns.length)
  const barW = Math.round(clamp(slot * 0.66, 3, 44))
  const mid = i => ((i + 0.5) / columns.length) * 100
  const first = columns[0].row.label
  const last = columns[columns.length - 1].row.label
  const years = spansYears([first, last])
  const shown = label => periodText(label, years)
  const cur = at !== null && columns[at] ? columns[at] : null
  return (
    <div className={s.cols} data-testid="columns-view" ref={boxRef} style={{ '--gutter': `${gutter}px` }}>
      <div className={s.colsPlot} role="group" aria-label={`${m.label || 'Value'} by ${first === last ? 'day' : 'period'}`} {...group.groupProps}>
        {marks.map(v => <span key={v} className={v === 0 ? s.colsZero : s.colsRule} style={{ top: `${yOf(v)}%` }} aria-hidden="true"><i>{axisText(v, m.fmt, step)}</i></span>)}
        {!marks.includes(0) && <span className={s.colsZero} style={{ top: `${zero * 100}%` }} aria-hidden="true" />}
        {columns.map(({ row, value, share }, i) => {
          const name = shown(row.label)
          const speech = `${name}: ${cellSpeech(row.values[0], m)}`
          const up = value != null && value >= 0
          const item = group.itemProps(i, drillFor(onDrill, row, name), speech)
          return (
            <div key={row.key} className={s.col} data-at={at === i ? '' : undefined} {...item}
              onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(a => (a === i ? null : a))}
              onFocus={(e) => { item.onFocus?.(e); setAt(i) }} onBlur={(e) => { item.onBlur?.(e); setAt(a => (a === i ? null : a)) }}>
              {value != null && (
                <span className={up ? s.colUp : s.colDown} data-dir={up ? 'up' : 'down'}
                  style={{ width: barW, ...(up ? { bottom: `${(1 - zero) * 100}%`, height: `${share * 100}%` } : { top: `${zero * 100}%`, height: `${share * 100}%` }) }} />
              )}
            </div>
          )
        })}
        {/* What the column under the pointer is, over it and never past the plot's edge. */}
        {cur && (
          <span className={s.colsTip} aria-hidden="true" data-testid="columns-readout" data-side={mid(at) > 66 ? 'end' : mid(at) < 34 ? 'start' : undefined}
            style={{ left: `${mid(at)}%` }}>
            {shown(cur.row.label)}{' '}
            <b data-dir={cur.value == null ? undefined : cur.value >= 0 ? 'up' : 'down'}>{cur.row.values[0]?.text ?? ''}</b>
          </span>
        )}
      </div>
      <div className={s.colsDays} aria-hidden="true">
        {axisPicks(columns.length, width - gutter, 70).map((i, n, all) => (
          <span key={i} data-side={columns.length <= 14 ? undefined : n === all.length - 1 ? 'end' : i === 0 ? 'start' : undefined}
            style={{ left: columns.length <= 14 ? `${mid(i)}%` : n === all.length - 1 ? '100%' : i === 0 ? 0 : `${mid(i)}%` }}>{shown(columns[i].row.label)}</span>
        ))}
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
            const name = `${wd}, ${periodText(day, years)}`
            const speech = `${name}: ${cellSpeech(row.values[0], m)}`
            const item = group.itemProps(order.get(day), drillFor(onDrill, row, name), speech)
            const here = { day, name, text: row.values[0]?.text ?? '', dir: value == null ? undefined : value >= 0 ? 'up' : 'down' }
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
          <span className={s.colsAt} data-testid="heat-readout">{at.name}{' '}<b data-dir={at.dir}>{at.text}</b></span>
        ) : (
          <span className={s.heatKey} data-testid="heat-key">
            Loss{[4, 3, 2, 1].map(k => <i key={`d${k}`} className={s.heatCell} data-step={k} data-dir="down" />)}
            {[1, 2, 3, 4].map(k => <i key={`u${k}`} className={s.heatCell} data-step={k} data-dir="up" />)}Gain
          </span>
        )}
      </div>
    </div>
  )
}

export const LOOKS = Object.freeze({ columns: ColumnsView, months: MonthHeatView })
