/**
 * The year as twelve small months: every day a square, tinted like the days of the month view. A square opens its day and
 * a month's name opens that month. On a phone a square is too small to press, so the whole month opens.
 */

import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { buildMonthGrid, cellBackground, dayInWords, fmtSignedDollar, fmtSignedPct, fmtSignedR, monthLabel, todayET } from '../../lib/calendar'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import styles from './YearView.module.css'

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
const STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
const shift = (date, n) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) }
const ALL_ROWS = 42   // six weeks to every month, so the months of a row end on one line
const tint = (bg) => (bg === 'transparent' ? undefined : { background: bg })

/**
 * @param {boolean} [props.known]  - the days are read: until then a square without a tint is not "no trades"
 * @param {(month: number) => void} [props.onMonth]  - open one month
 * @param {Set<string>} [props.noted]  - the days with a note
 */
export default function YearView({ year, days = [], mode = 'pct', known = true, noted = null, onMonth }) {
  const navigate = useNavigate()
  const here = useLocation()
  const phone = useIsPhone()
  const privacy = usePrivacyOn()   // privacy mode: what a day and a month say leaves the dollars out
  const today = todayET()
  const byDate = useMemo(() => {
    const m = {}
    for (const d of days) m[d.date] = d
    return m
  }, [days])
  const sums = useMemo(() => {
    const m = {}
    for (const d of days) {
      const at = (m[Number(d.date.slice(5, 7))] ||= { dollar: 0, r: 0, trades: 0, rated: false })
      at.dollar += d.pnlDollar || 0; at.r += d.rSum || 0; at.trades += d.tradeCount || 0; at.rated ||= d.tradeCount > 0 && d.rSum != null
    }
    for (const at of Object.values(m)) if (at.trades > 0 && !at.rated) at.r = null      // none of its trades had an R: a dash, not 0
    return m
  }, [days])
  // One stop for the Tab key: the arrow keys walk the days from there.
  const [stop, setStop] = useState(null)
  const at = stop?.startsWith(String(year)) ? stop : today.startsWith(String(year)) ? today : `${year}-01-01`
  const gridRef = useRef(null)
  const [tip, setTip] = useState(null)   // { date, x, y, below, body }

  const said = (date) => {
    const d = byDate[date]
    const money = d && (privacy ? 'P&L hidden' : /* privacy: label switched by usePrivacyOn */ fmtSignedDollar(d.pnlDollar))
    return [
      dayInWords(date),
      money,
      d && (mode === 'r' ? fmtSignedR(d.rSum) || '—' : fmtSignedPct(d.pnlPercent)),
      d?.tradeCount > 0 && `${d.tradeCount} trade${d.tradeCount === 1 ? '' : 's'}`,
      !d && known && date <= today && 'no trades',
      (noted?.has(date) || d?.hasNotes) && 'has a note',
    ].filter(Boolean)
  }
  const show = (e) => {
    const el = e.target.closest?.('[data-date]')
    if (!el || e.pointerType === 'touch') { setTip(null); return }
    const r = el.getBoundingClientRect()
    const win = el.ownerDocument.defaultView || window
    setTip({ date: el.dataset.date, x: Math.min(Math.max(r.left + r.width / 2, 130), win.innerWidth - 130), y: r.top > 60 ? r.top - 6 : r.bottom + 6, below: r.top <= 60, body: el.ownerDocument.body })
  }
  const hide = () => setTip(null)
  const open = (date) => navigate(`/journal-2-0/calendar/${date}`, { state: { from: here.pathname + here.search } })
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { hide(); return }
    if (!STEP[e.key] || !e.target.dataset?.date) return
    e.preventDefault()
    const to = shift(e.target.dataset.date, STEP[e.key])
    if (!to.startsWith(String(year))) return
    setStop(to)
    gridRef.current?.querySelector(`[data-date="${to}"]`)?.focus()
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.months} ref={gridRef} onPointerOver={phone ? undefined : show} onPointerLeave={hide} onFocus={phone ? undefined : show} onBlur={hide} onKeyDown={onKeyDown}>
        {MONTHS.map((m) => {
          const sum = sums[m]
          const name = monthLabel(year, m)
          const dir = !sum ? 0 : mode === 'r' ? sum.r : sum.dollar
          const cells = buildMonthGrid(year, m).flat()
          const squares = Array.from({ length: ALL_ROWS }, (_, i) => cells[i] || null).map((cell, i) => {
            if (!cell) return <span key={`b-${i}`} />
            const d = byDate[cell.date]
            const tile = tint(cellBackground(mode === 'dollar' ? d?.pnlDollar : mode === 'r' ? d?.rSum : d?.pnlPercent, mode))
            const Square = phone ? 'span' : 'button'
            const door = phone ? null : { type: 'button', tabIndex: cell.date === at ? 0 : -1, 'aria-label': said(cell.date).join(', '), onClick: () => open(cell.date) }
            return (
              <Square key={cell.date} className={styles.square} style={tile} data-private-tone={tile ? '' : undefined} data-date={cell.date}
                data-today={cell.date === today ? '' : undefined} data-note={noted?.has(cell.date) || d?.hasNotes ? '' : undefined} {...door}>
                {cell.date === today && <span className={styles.num}>{cell.day}</span>}
              </Square>
            )
          })
          const head = (
            <>
              <span className={styles.monthName}>{name.split(' ')[0]}</span>
              {sum && <span className={styles.monthSum} data-dir={dir > 0 ? 'up' : dir < 0 ? 'down' : undefined} data-private={mode === 'r' ? undefined : true}>{mode === 'r' ? fmtSignedR(sum.r) || '—' : fmtSignedDollar(sum.dollar, 0)}</span>}
            </>
          )
          const label = ['Open', name].join(' ')
          return phone ? (
            <button key={m} type="button" className={styles.month} aria-label={label} onClick={() => onMonth?.(m)}>
              <span className={styles.monthHead}>{head}</span>
              <span className={styles.days} aria-hidden="true">{squares}</span>
            </button>
          ) : (
            <div key={m} className={styles.month}>
              <button type="button" className={styles.monthHead} aria-label={label} title={label} onClick={() => onMonth?.(m)}>{head}</button>
              <div className={styles.days}>{squares}</div>
            </div>
          )
        })}
      </div>
      <Legend mode={mode} />
      {tip && createPortal(
        <span role="tooltip" className={styles.tip} data-below={tip.below ? '' : undefined} style={{ left: tip.x, top: tip.y }}>
          {said(tip.date).map((part, i) => <span key={i}>{part}</span>)}
        </span>, tip.body)}
    </div>
  )
}

function Legend({ mode }) {
  const labels =
    mode === 'pct' ? ['Over 1% down', '0.5 to 1% down', '0.1 to 0.5% down', 'About even', '0.1 to 0.5% up', '0.5 to 1% up', 'Over 1% up']
    : mode === 'r' ? ['Over 2R down', '1R to 2R down', '0.5R to 1R down', 'About even', '0.5R to 1R up', '1R to 2R up', 'Over 2R up']
    : ['Over $1,000 down', '$250 to $1,000 down', '$50 to $250 down', 'About even', '$50 to $250 up', '$250 to $1,000 up', 'Over $1,000 up']
  const steps = mode === 'pct' ? [0.02, 0.007, 0.002] : mode === 'r' ? [3, 1.5, 0.7] : [1500, 500, 100]
  const samples = [-steps[0], -steps[1], -steps[2], 0, steps[2], steps[1], steps[0]]
  return (
    <div className={styles.key} data-testid="year-key">
      <span>Loss</span>
      {samples.map((v, i) => <span key={labels[i]} className={styles.keyStep} style={tint(cellBackground(v, mode))} data-private-tone title={labels[i]} />)}
      <span>Gain</span>
    </div>
  )
}
