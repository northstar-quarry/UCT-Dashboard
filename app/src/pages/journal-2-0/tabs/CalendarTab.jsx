/**
 * Calendar Tab — Year/Month/Week views over closed-trade history.
 * Spec: docs/superpowers/specs/2026-04-18-calendar-design.md
 */

import { useContext, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import useJ2Calendar from '../hooks/useJ2Calendar'
import { useFeatureFlag } from '../featureFlags'
import { renderMonthCardPng } from '../lib/monthCardPng'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import PrivacyShareNote from '../../../components/a11y/PrivacyShareNote'
import { downloadBlob, copyBlobToClipboard } from '../../../components/chart/chartScreenshot'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useScope from '../hooks/useScope'
import usePreferences from '../../../hooks/usePreferences'
import { effectiveDayBasis, isBrokerAccount } from '../lib/dayBasis'
import ScopeBar from '../components/scope/ScopeBar'
import CalendarHeader from '../components/calendar/CalendarHeader'
import MonthView from '../components/calendar/MonthView'
import YearView from '../components/calendar/YearView'
import WeekView from '../components/calendar/WeekView'
import { monthLabel, todayET, weekDays, weekOf } from '../lib/calendar'
import useCardMenu from '../lib/cardMenu'
import { BoardPartContext } from '../lib/tabHotkey'
import MenuButton from '../board/MenuButton'
import LoadFailed, { SaveFailed } from '../components/LoadFailed'
import styles from './CalendarTab.module.css'

const MODE_STORAGE_KEY = 'uct.j2.calendar.mode'
const two = (n) => String(n).padStart(2, '0')

export default function CalendarTab() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [mode, setMode] = useState(
    () => localStorage.getItem(MODE_STORAGE_KEY) || 'pct',
  )

  // Default: this month in ET
  const today = todayET()
  const [defaultYear, defaultMonth] = useMemo(() => {
    const [y, m] = today.split('-')
    return [Number(y), Number(m)]
  }, [today])

  const view = searchParams.get('view') || 'month'
  const month = Number(searchParams.get('m')) || defaultMonth
  // A week with no number in the address is the one we are in.
  const thisWeek = view === 'week' && !Number(searchParams.get('w')) ? weekOf(today) : null
  const week = thisWeek ? thisWeek.week : Number(searchParams.get('w')) || undefined
  const year = thisWeek ? thisWeek.year : Number(searchParams.get('y')) || defaultYear

  const { account } = useJ2SelectedAccount()
  const isBroker = isBrokerAccount(account)
  const { prefs, setPref } = usePreferences()
  const effectiveBasis = effectiveDayBasis(account, prefs)

  // The calendar navigates its OWN dates (view/year/month/week), so the global
  // Scope date facet does NOT apply here — strip `date_from`/`date_to` and pass
  // only the non-date facets (symbol/sides/setups/tags + account_id, which the
  // scope's `apiParams` already carries) into the fetch. The A3 backend also
  // strips dates itself; omitting them here keeps the URL honest too.
  const { scope, apiParams } = useScope()
  const calendarScopeParams = useMemo(() => {
    const { date_from: _from, date_to: _to, ...rest } = apiParams
    return rest
  }, [apiParams])

  const { days, totals, noted, basis: serverBasis, isLoading, error, failed, refresh } = useJ2Calendar({
    view, year, month, week, basis: effectiveBasis, scopeParams: calendarScopeParams,
  })
  // The server downgrades account→closed when no broker snapshots exist. Cells
  // key their $-display off the ACTUAL data basis (serverBasis); the header
  // toggle keeps showing the user's chosen preference (effectiveBasis).
  const dataBasis = serverBasis || effectiveBasis

  const setView = (newView, at = null) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('view', newView)
      next.delete('m'); next.delete('w')
      next.set('y', String(year))
      // It opens on what was being looked at: this week from this month, the month's first week from another one, and
      // the month most of a week is in from that week.
      if (newView === 'week') {
        const w = weekOf(year === defaultYear && month === defaultMonth ? today : `${year}-${two(month)}-01`)
        next.set('y', String(w.year)); next.set('w', String(w.week))
      }
      if (newView === 'month') {
        const [y, m] = view === 'week' ? weekDays(year, week)[3].split('-').map(Number) : [year, at || defaultMonth]
        next.set('y', String(y)); next.set('m', String(m))
      }
      return next
    }, { replace: true })
  }

  const setPeriod = ({ year: ny, month: nm, week: nw }) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (ny != null) next.set('y', String(ny))
      if (nm != null) next.set('m', String(nm))
      if (nw != null) next.set('w', String(nw))
      return next
    }, { replace: true })
  }

  const hasTrades = !!(totals && totals.tradeCount > 0)
  // A new account's calendar says what will be in it, on its own page: on a board the board says so.
  const onBoard = useContext(BoardPartContext)
  const atNow = year === defaultYear && (view !== 'month' || month === defaultMonth)
  const showFirstRun = !onBoard && !isLoading && !error && !hasTrades && atNow

  // The month's picture (Save, Copy): off while the switch of the picture family is, held in privacy mode.
  const pictures = useFeatureFlag('tradePng')
  const privacy = usePrivacyOn()   // privacy mode holds an image of the member's amounts
  const [busy, setBusy] = useState(false)
  const [pictureError, setPictureError] = useState(null)
  const picture = async (deliver) => {
    setPictureError(null)
    setBusy(true)
    try {
      await deliver(await renderMonthCardPng(monthLabel(year, month), days, totals))
    } catch {
      setPictureError('Couldn’t make the picture. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const run = useRef({})
  run.current = {
    mode: (m) => { setMode(m); localStorage.setItem(MODE_STORAGE_KEY, m) },
    basis: (b) => setPref('j2_calendar_pnl_basis', b),
    save: () => picture((b) => downloadBlob(b, `month-${year}-${two(month)}.png`)),
    copy: () => picture(async (b) => {
      if (!(await copyBlobToClipboard(b))) setPictureError('This browser can’t copy a picture. Save it instead.')
    }),
  }
  const pictureOff = busy || !hasTrades || privacy
  const items = useMemo(() => {
    const held = privacy ? ' (off in privacy mode)' : ''
    return [
      { label: 'Color by percent', on: mode === 'pct', run: () => run.current.mode('pct') },
      { label: 'Color by dollars', on: mode === 'dollar', run: () => run.current.mode('dollar') },
      { label: 'Color by R', on: mode === 'r', run: () => run.current.mode('r') },
      ...(isBroker ? [
        { label: 'P&L from the account balance', on: effectiveBasis === 'account', line: true, run: () => run.current.basis('account') },
        { label: 'P&L from closed trades', on: effectiveBasis === 'closed', run: () => run.current.basis('closed') },
      ] : []),
      ...(pictures && view === 'month' ? [
        { label: `Save image${held}`, icon: 'download', line: true, off: pictureOff, run: () => run.current.save() },
        { label: `Copy image${held}`, icon: 'copy', off: pictureOff, run: () => run.current.copy() },
      ] : []),
    ]
  }, [mode, isBroker, effectiveBasis, pictures, view, pictureOff, privacy])
  const inCard = useCardMenu(items)

  return (
    <div className={styles.wrap} data-menus="theme">
      <ScopeBar surface="calendar" dateApplies={false} />
      <CalendarHeader
        view={view}
        year={year}
        month={month}
        week={week}
        totals={totals}
        unread={failed}
        onViewChange={setView}
        onPeriodChange={setPeriod}
        basis={effectiveBasis}
        showBasis={isBroker && effectiveBasis !== 'account'}
        onBasisChange={(b) => run.current.basis(b)}
        tools={inCard ? null : <MenuButton label="Options for the calendar" menuLabel="Calendar" title="Options" items={items}
          foot={pictures && privacy && view === 'month' ? <PrivacyShareNote /> : null} />}
      />

      <SaveFailed message={pictureError} onDismiss={() => setPictureError(null)} />
      <LoadFailed what="your calendar" error={error} onRetry={refresh} stale={!failed} />

      {showFirstRun && (
        <p className={styles.firstRun} role="status" data-testid="calendar-first-run">
          A day shows what you made on it once a trade is closed. Log or import a trade to start.
        </p>
      )}

      {view === 'month' && (
        <MonthView year={year} month={month} days={days} mode={mode} basis={dataBasis} noted={noted} />
      )}
      {view === 'year' && (
        <YearView year={year} days={days} mode={mode} known={!!totals} noted={noted} onMonth={(m) => setView('month', m)} />
      )}
      {view === 'week' && (
        <WeekView year={year} week={week} days={days} mode={mode} basis={dataBasis} known={!!totals} scopeParams={calendarScopeParams} scope={scope} noted={noted} />
      )}

      {isLoading && days.length === 0 && <p className="sr-only" role="status">Loading calendar…</p>}
    </div>
  )
}
