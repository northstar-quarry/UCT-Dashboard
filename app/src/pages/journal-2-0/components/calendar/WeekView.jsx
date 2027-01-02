/**
 * Week view: Sunday to Saturday, a column a day with what it made and the trades that made it. Where a column would be too
 * narrow to read (a phone, a small card) the days are rows. The whole day opens its page.
 */

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  dayAmount,
  dayInWords,
  dayMarks,
  dayTile,
  dowLabels,
  fmtSignedDollar,
  fmtSignedPct,
  fmtSignedR,
  isWeekend,
  todayET,
  tradeDay,
  weekDays,
} from '../../lib/calendar'
import { optionClosedToRow, optionFits } from '../../lib/optionCalcs'
import { useFeatureFlag } from '../../featureFlags'
import useJ2OptionStrategies from '../../hooks/useJ2OptionStrategies'
import useJ2Trades from '../../hooks/useJ2Trades'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import LoadFailed from '../LoadFailed'
import { Marks } from './DayCell'
import useNarrowDays from './useNarrowDays'
import { watchSize } from '../../lib/watchers'
import styles from './WeekView.module.css'

const DOWS = dowLabels().map((d) => d.charAt(0) + d.slice(1).toLowerCase())
const ROW_PX = 26   // .trade

/** The day's trades, the biggest result first, as many as the column has room for, then "2 more". An option goes by its stock. */
function TradeList({ trades, count, inR, narrow }) {
  const ref = useRef(null)
  const [room, setRoom] = useState(8)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const read = () => { if (el.clientHeight) setRoom(Math.max(1, Math.floor(el.clientHeight / ROW_PX))) }
    read()
    return watchSize(el, read)
  }, [])
  const total = Math.max(count, trades.length)
  const shown = trades.slice(0, total > room ? Math.max(1, room - 1) : room)
  const more = total - shown.length
  const cents = narrow || shown.some((t) => Math.abs(t.pnlDollarNet) >= 10_000) ? 0 : 2      // else the amount eats the symbol
  return (
    <span className={styles.list} ref={ref}>
      {shown.map((t) => (
        <span key={`${t.isOption ? 'o' : 's'}-${t.id}`} className={styles.trade}>
          <span className={styles.symbol}>{t.underlying ?? t.symbol}</span>
          <span className={styles.made} data-private={inR ? undefined : true}>{inR ? fmtSignedR(t.rMultiple) || '—' : fmtSignedDollar(t.pnlDollarNet, cents)}</span>
        </span>
      ))}
      {more > 0 && shown.length > 0 && room > 1 && <span className={styles.more}>{more} more</span>}
    </span>
  )
}

/**
 * @param {boolean} [props.known]  - the days are read: until then a day without a line is not "No trades"
 * @param {Object} [props.scopeParams]  - the calendar's own filters, for the trades under each day
 * @param {Object} [props.scope]  - the same as they are chosen: the option trades are held to them here
 * @param {Set<string>} [props.noted]  - the days with a note
 */
export default function WeekView({ year, week, days = [], mode = 'pct', basis = 'closed', known = true, scopeParams = null, scope, noted = null }) {
  const navigate = useNavigate()
  const here = useLocation()
  const privacy = usePrivacyOn()   // privacy mode: the label never says the dollars either
  const tiltOn = useFeatureFlag('psychology')
  const dates = useMemo(() => weekDays(year, week), [year, week])
  const summaryByDate = useMemo(() => {
    const m = {}
    for (const d of days) m[d.date] = d
    return m
  }, [days])
  const params = useMemo(() => ({ ...scopeParams, date_from: dates[0], date_to: dates[6] }), [scopeParams, dates])
  const { trades, error: tradesError, failed: tradesFailed, refresh: tradesAgain } = useJ2Trades(params)
  // A day's figures count the option trades; the list of trades is shares alone.
  const { strategies, error: optionsError, failed: optionsFailed, refresh: optionsAgain } = useJ2OptionStrategies({ status: 'ended' })
  const tradesByDate = useMemo(() => {
    const m = {}
    const options = strategies.filter((o) => optionFits(o, { ...scope, exact: !!scopeParams?.symbol_exact })).map(optionClosedToRow)
    for (const t of [...trades, ...options]) (m[tradeDay(t.exitDate)] ||= []).push(t)
    for (const list of Object.values(m)) list.sort((a, b) => Math.abs(b.pnlDollarNet || 0) - Math.abs(a.pnlDollarNet || 0))
    return m
  }, [trades, strategies, scope, scopeParams])
  const today = todayET()
  // The market is shut at the weekend: those two columns are narrow, unless something was traded in one.
  const wide = days.some((d) => d.tradeCount > 0 && isWeekend(d.date))
  const rowRef = useRef(null)
  const narrow = useNarrowDays(rowRef, 1, wide)   // Sunday first: a Monday
  const nothing = (date) => {
    if (!known || date > today || isWeekend(date)) return ''
    if (basis === 'account') return '—'
    return date === today ? 'No trades yet' : 'No trades'
  }

  return (
    <>
      <LoadFailed compact failures={[
        { what: 'the trades of this week', error: tradesError, retry: tradesAgain, stale: !tradesFailed },
        { what: tradesError ? 'its option trades' : 'the option trades of this week', error: optionsError, retry: optionsAgain, stale: !optionsFailed },
      ]} />
      <div className={styles.week}><div className={styles.row} ref={rowRef} data-weekends={wide ? 'wide' : undefined} data-narrow={narrow || undefined}>
        {dates.map((date, i) => {
          const summary = summaryByDate[date]
          const value =
            mode === 'dollar' ? summary?.pnlDollar :
            mode === 'r'      ? summary?.rSum :
                                summary?.pnlPercent
          // Account basis: every snapshot day has a real change of the account, so it is shown even with no closed trades
          // (open positions still mark to market).
          const count = summary?.tradeCount || 0
          const showPnl = count > 0 || (basis === 'account' && Number.isFinite(summary?.pnlDollar))
          const figure = !showPnl ? '' : mode === 'r' ? fmtSignedR(summary.rSum) || '—' : mode === 'pct' ? fmtSignedPct(summary.pnlPercent) : ''
          const tile = dayTile(value, mode)
          const marks = dayMarks(summary, { noted: !!noted?.has(date), tilt: tiltOn })
          const list = tradesByDate[date] || []
          const symbols = [...new Set(list.map((t) => t.underlying ?? t.symbol))]
          const said = [
            dayInWords(date),
            showPnl ? (privacy ? 'P&L hidden' : `P&L ${/* privacy: label switched by usePrivacyOn */ fmtSignedDollar(summary.pnlDollar)}`) : nothing(date) === '—' ? '' : nothing(date),
            count > 0 && `${count} trade${count === 1 ? '' : 's'}`,
            ...marks.map((m) => m.words),
          ].filter(Boolean).join(', ')
          return (
            <div key={date} className={`${styles.day} ${date === today ? styles.today : ''}`} data-date={date}>
              <div className={styles.top} style={tile} data-private-tone={tile ? '' : undefined} data-quiet={showPnl ? undefined : ''}>
                <button
                  type="button"
                  className={styles.headBtn}
                  onClick={() => navigate(`/journal-2-0/calendar/${date}`, { state: { from: here.pathname + here.search } })}
                  aria-label={said}
                >
                  <span className={styles.dow}>{DOWS[i]}</span>
                  <span className={styles.num}>{Number(date.slice(8))}</span>
                  <Marks marks={marks} />
                </button>
                {symbols.length > 0 && <span className={styles.symbols}>{symbols.join(', ')}</span>}
                {showPnl ? (
                  <span className={styles.sum}>
                    <span className={styles.pnl} data-private>{dayAmount(summary.pnlDollar, narrow)}</span>
                    {(count > 0 || figure) && (
                      <span className={styles.small}>
                        {count > 0 && <span>{count} trade{count === 1 ? '' : 's'}</span>}
                        {figure && <span>{figure}</span>}
                      </span>
                    )}
                  </span>
                ) : <span className={styles.empty}>{nothing(date)}</span>}
              </div>
              {list.length > 0 && <TradeList trades={list} count={count} inR={mode === 'r'} narrow={narrow} />}
            </div>
          )
        })}
      </div></div>
    </>
  )
}
