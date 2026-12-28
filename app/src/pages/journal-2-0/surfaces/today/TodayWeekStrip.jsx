/**
 * "This week": a column a day with what it made, Sunday to Saturday like the calendar's own week (lib/calendar.js). A
 * weekend day has a column only when something was traded on it. A day opens its page.
 * On a Sunday the new week holds nothing yet: the week that just ended stays, until something is traded that day.
 */
import { useContext, useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import usePreferences from '../../../../hooks/usePreferences'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2Calendar from '../../hooks/useJ2Calendar'
import { dayAmount, dayInWords, dowLabels, fmtSignedDollar, isWeekend, todayET, weekDays, weekOf } from '../../lib/calendar'
import { effectiveDayBasis } from '../../lib/dayBasis'
import { BoardPartContext } from '../../lib/tabHotkey'
import { WHOLE_FROM } from '../../components/notebook/widgets/builtViews/builtModel'
import LoadFailed from '../../components/LoadFailed'
import useNarrowDays from '../../components/calendar/useNarrowDays'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import p from '../../components/pageParts.module.css'
import styles from './TodayWeekStrip.module.css'

const NOTHING_ASKED = Object.freeze({})
const isSunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0
const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
const DOWS = dowLabels().map((d) => d.charAt(0) + d.slice(1).toLowerCase())

export default function TodayWeekStrip() {
  const navigate = useNavigate()
  const here = useLocation()
  const privacy = usePrivacyOn()   // privacy mode: the label never says the dollars either
  const onBoard = useContext(BoardPartContext)
  const { accountId, account } = useJ2SelectedAccount()
  const { prefs } = usePreferences()

  const today = todayET()
  const sunday = isSunday(today)
  const now = weekOf(today)
  const ended = weekOf(dayBefore(today))
  const asked = { view: 'week', accountId, basis: effectiveDayBasis(account, prefs) }
  const thisWeek = useJ2Calendar({ ...asked, ...now })
  const lastWeek = useJ2Calendar(sunday ? { ...asked, ...ended } : NOTHING_ASKED)   // mostly the same month: no second request
  const looksBack = sunday && !thisWeek.days.some((d) => d.date === today && d.tradeCount > 0)
  const { year, week } = looksBack ? ended : now
  const dates = useMemo(() => weekDays(year, week), [year, week])
  const { days, basis, isLoading, failed, error, refresh } = looksBack ? lastWeek : thisWeek
  const byDate = useMemo(() => Object.fromEntries(days.map((d) => [d.date, d])), [days])

  const open = dates.filter((date) => !isWeekend(date) || byDate[date]?.tradeCount > 0)
  // Six or seven columns are too many for a phone: there a day is a line, up to today.
  const lines = useIsPhone() && open.length > 5
  const shown = lines ? open.filter((date) => date <= today || byDate[date]) : open
  const rowRef = useRef(null)
  const narrow = useNarrowDays(rowRef, 1, failed ? 0 : lines ? -1 : shown.length)
  // Written one way in every day, as the largest amount needs it: whole dollars from $1,000 or in a narrow column, short ones
  // where a column has no room for "+$11,280" either.
  const most = Math.max(...shown.map((date) => Math.abs(byDate[date]?.pnlDollar ?? 0)))
  const room = narrow === 'tight' && most >= 1e4 ? 'tight' : narrow || most >= WHOLE_FROM ? 'narrow' : ''
  // Until the week is read a day without a line is not a day without a trade.
  const nothing = (date) => {
    if (date > today) return ''
    if (isLoading || basis === 'account') return '—'
    return date === today ? 'No trades yet' : 'No trades'
  }

  return (
    <section className={onBoard ? styles.strip : `${styles.strip} ${p.card}`} aria-label="This week">
      {!onBoard && <h3 className={p.title}>This week</h3>}
      {failed ? <LoadFailed compact what="this week" error={error} onRetry={refresh} /> : (
        <div className={styles.row} ref={rowRef} data-lines={lines ? '' : undefined}>
          {shown.map((date) => {
            const s = byDate[date]
            const count = s?.tradeCount || 0
            const showPnl = count > 0 || (basis === 'account' && Number.isFinite(s?.pnlDollar))
            return (
              <button
                key={date}
                type="button"
                data-testid="week-cell"
                className={`${styles.cell} ${date === today ? styles.today : ''}`}
                onClick={() => navigate(`/journal-2-0/calendar/${date}`, { state: { from: here.pathname + here.search } })}
                aria-label={`${dayInWords(date)}${showPnl ? (privacy ? ', P&L hidden' : `, ${/* privacy: label switched by usePrivacyOn */ fmtSignedDollar(s.pnlDollar)}`) : nothing(date).startsWith('No') ? `, ${nothing(date).toLowerCase()}` : ''}`}
              >
                <span className={styles.day}>{DOWS[new Date(`${date}T00:00:00Z`).getUTCDay()]} <span className={styles.num}>{Number(date.slice(8))}</span></span>
                {showPnl
                  ? <span className={`${styles.pnl} ${s.pnlDollar > 0 ? styles.pos : s.pnlDollar < 0 ? styles.neg : ''}`} data-private>{dayAmount(s.pnlDollar, room)}</span>
                  : <span className={styles.none}>{nothing(date)}</span>}
                {count > 0 && <span className={styles.count}>{count} trade{count === 1 ? '' : 's'}</span>}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
