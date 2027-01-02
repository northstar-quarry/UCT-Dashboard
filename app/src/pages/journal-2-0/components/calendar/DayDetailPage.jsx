/**
 * One day of the Journal, at /journal-2-0/calendar/:date: its date with the way back, what it made, its trades, and the
 * member's note, attachments and checklist for it. The small month stands beside them; a touch screen opens it with a button.
 *
 * The note is the Notebook's daily note (DayNote.jsx), behind the switch `journalDayNoteEnabled`. Off, the page has its four boxes
 * (DayReflection.jsx) as it had until 2027-01-02.
 */

import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { AuthContext } from '../../../../context/AuthContext'
import useJ2DayDetail from '../../hooks/useJ2DayDetail'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJournalRules from '../../hooks/useJournalRules'
import usePreferences from '../../../../hooks/usePreferences'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import { effectiveDayBasis } from '../../lib/dayBasis'
import useJ2DayNotesMutation from '../../hooks/useJ2DayNotesMutation'
import useDailyNote from '../../hooks/useDailyNote'
import MiniMonthNav from './MiniMonthNav'
import DayNote from './DayNote'
import DayReflection from './DayReflection'
import DayAttachments from './DayAttachments'
import DayRulesChecklist from './DayRulesChecklist'
import DayTrades, { DayExpiring } from './DayTrades'
import FigureStrip, { Figure } from './FigureStrip'
import TradeDrawer from '../TradeDrawer'
import { optionClosedToRow, strategyFace } from '../../lib/optionCalcs'
import { dayInWords, fmtSignedDollar, fmtSignedPct, fmtSignedR, todayET } from '../../lib/calendar'
import { sendAllWords } from '../../lib/dayWords'
import { RESULTS } from '../../lib/tradeLog'
import { useWayBack } from '../../lib/wayBack'
import { useFeatureFlag } from '../../featureFlags'
import { renderDayCardPng } from '../../lib/dayCardPng'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import PrivacyShareNote from '../../../../components/a11y/PrivacyShareNote'
import { downloadBlob, copyBlobToClipboard } from '../../../../components/chart/chartScreenshot'
import UIcon from '../../../../components/ui/UIcon'
import MenuButton from '../../board/MenuButton'
import Waiting from '../../board/Waiting'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import p from '../pageParts.module.css'
import styles from './DayDetailPage.module.css'

/** The day's option trades in words, for the note: the member puts them in with a press. */
function optionsInWords(strategies) {
  const { closed = [], expiring = [] } = strategies || {}
  const lines = []
  if (closed.length > 0) {
    lines.push(`Closed ${closed.length} option ${closed.length === 1 ? 'strategy' : 'strategies'}:`)
    for (const s of closed) {
      const pnl = fmtSignedDollar(s.pnlDollar) || '—' // privacy: a draft the member puts in their own note on request
      const r = s.rMultiple == null ? '' : ` (${fmtSignedR(s.rMultiple, 2)})`
      lines.push(`- ${strategyFace(s).symbol}: ${pnl}${r}, ${RESULTS[s.result] || s.status}`)
    }
  }
  if (expiring.length > 0) {
    if (lines.length) lines.push('')
    lines.push(`Expiring today (${expiring.length}):`)
    for (const s of expiring) lines.push(`- ${strategyFace(s).symbol}`)
  }
  return lines.join('\n')
}

/** A YYYY-MM-DD that is a day of the calendar (2026-02-31 is not one). */
function isValidDate(s) {
  const d = new Date(`${s}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** The day `by` days further. */
function dayFrom(date, by) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10)
}

/** Where "back" goes by the address alone: the page the day was opened from, else the day's own month. `from` is router
 *  state: only a page of the Journal is honoured, so the link never leaves the section. */
function backTarget(from, date = null) {
  const own = typeof from === 'string' && /^\/journal(?=$|[/?])/.test(from)
  if (own && from.startsWith('/journal/boards')) return { to: from, label: 'Boards' }
  if (own && /^\/journal(\/calendar|\?(.*&)?j2tab=calendar)/.test(from)) return { to: from, label: 'Calendar' }
  if (own && /^\/journal\/?(\?|$)/.test(from)) return { to: from, label: 'Today' }
  const [y, m] = date ? date.split('-').map(Number) : []
  return { to: `/journal?j2tab=calendar${date ? `&view=month&y=${y}&m=${m}` : ''}`, label: 'Calendar' }
}

/** The way back. A board is called by its own name (lib/wayBack.js), which also knows the way after one of the day's trades
 *  was looked at on its page. */
function BackLink({ from, date }) {
  const place = useWayBack(null)
  const { to, label } = place && (!from || from === place.to) ? place : backTarget(from, date)
  return (
    <Link to={to} className={p.back}>
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 8H3m4.5-4.5L3 8l4.5 4.5" /></svg>
      {label}
    </Link>
  )
}

/** The page itself. The Journal's frame (JournalLayout.jsx, which hands its pages a context) gives the space beside it; on
 *  its own the page keeps some. */
function Page({ children }) {
  return <div className={`${p.page} ${styles.page}`} data-framed={useOutletContext() ? '' : undefined}>{children}</div>
}

export default function DayDetailPage() {
  const { date } = useParams()
  const { from, turned } = useLocation().state ?? {}
  if (isValidDate(date || '')) return <Day date={date} from={from} turned={turned} />
  return (
    <Page>
      <div className={p.top}><BackLink from={from} /></div>
      <h1 className={styles.date}>Day not found</h1>
      <p className={p.quiet}>There is no day at this address. Pick one in the calendar.</p>
    </Page>
  )
}

/** @param {-1|1} [turned] - the arrow that led here */
function Day({ date, from, turned }) {
  const navigate = useNavigate()
  const touch = useIsTouch()
  const [monthOpen, setMonthOpen] = useState(false)
  const [drawerTrade, setDrawerTrade] = useState(null)
  const [pictureError, setPictureError] = useState(null)
  const { accountId, account } = useJ2SelectedAccount()
  const { prefs } = usePreferences()
  const effectiveBasis = effectiveDayBasis(account, prefs)
  const { metrics, trades, strategies, notes, isLoading, error, failed, refresh } = useJ2DayDetail(date, accountId, effectiveBasis)
  const { save } = useJ2DayNotesMutation(date)
  // Read once, when the page opens: a switch that is turned while somebody writes never takes the page away under the words.
  const auth = useContext(AuthContext)
  const [oneNote] = useState(auth?.journalDayNoteEnabled === true)
  const dailyNote = useDailyNote(oneNote ? null : date)
  // With the switch off, letters that the note's card left on this device go to the boxes too: nobody else would send or show them.
  const member = auth?.user?.id
  const readDay = useRef(refresh)
  useEffect(() => { readDay.current = refresh })
  useEffect(() => {
    if (oneNote || !member) return undefined
    const t = setTimeout(() => { sendAllWords(member).then((days) => { if (days.includes(date)) readDay.current() }) }, 0)
    return () => clearTimeout(t)
  }, [oneNote, member, date])
  const Attachments = oneNote ? OldAttachments : DayAttachments
  // The rules this account trades by, offered for the day's checklist.
  const { rules: standing } = useJournalRules(accountId)
  const myRules = useMemo(() => (standing || []).map((r) => r?.label).filter((l) => typeof l === 'string' && l.trim()), [standing])

  // Another day keeps the way back. The page is drawn anew for it: an arrow that was pressed has the focus again, any other
  // way (a key, the small month) lands on the date (lib/routeFocus.jsx).
  const openDay = useCallback((d, by) => {
    setMonthOpen(false)
    setPictureError(null)
    navigate(`/journal-2-0/calendar/${d}`, { state: by ? { from, turned: by, keepFocus: true } : { from } })
  }, [navigate, from])

  // The left and right arrow keys turn the day, unless the key belongs to a field, a menu, a window or the note's open editor (the handle
  // of its paragraphs and that handle's menu stand outside the page's own tree).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const el = e.target instanceof Element ? e.target : null
      if (el?.closest('input, textarea, select, [contenteditable], [role="menu"], [role="listbox"], [role="dialog"], [data-day-note], .uctBlockHandle, .uctBlockMoveMenu')) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      openDay(dayFrom(date, e.key === 'ArrowLeft' ? -1 : 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [date, openDay])

  // ⛔ The writing boxes, the attachments and the checklist wait for the day to be read: drawn before the read, or after a
  // failed one, they hold blanks, and a save from one of them writes over what the member had there. Each box saves
  // only its own field, and each date gets its own boxes (`key={date}`): words typed for one day never show on another.
  // The note reads itself, so it does not wait for the trades.
  const dayRead = !isLoading && !failed
  const toCome = date > todayET()
  // What each made is said after its fees, as the trade log and the week say it.
  const rows = [
    ...trades.map((t) => ({ ...t, pnlDollar: t.pnlDollarNet ?? t.pnlDollar })),
    ...(strategies?.closed ?? []).map(optionClosedToRow),
  ]
  const expiring = strategies?.expiring ?? []
  const [weekday, day] = dayInWords(date, { year: true }).split(/, (.*)/)
  const month = <MiniMonthNav date={date} onDay={(d) => openDay(d)} />

  return (
    <Page>
      <div className={p.top}><BackLink from={from} date={date} /></div>

      <header className={`${p.head} ${styles.head}`}>
        <span className={styles.arrows}>
          <button type="button" className={p.act} autoFocus={turned === -1} onClick={() => openDay(dayFrom(date, -1), -1)} aria-label="Previous day" title="Previous day (left arrow key)">
            <UIcon name="chevronLeft" size={15} gold={false} />
          </button>
          <button type="button" className={p.act} autoFocus={turned === 1} onClick={() => openDay(dayFrom(date, 1), 1)} aria-label="Next day" title="Next day (right arrow key)">
            <UIcon name="chevronRight" size={15} gold={false} />
          </button>
        </span>
        <h1 className={styles.date} tabIndex={-1} data-route-landing="" aria-live="polite">
          <span className={styles.weekday}>{weekday}<span className={styles.comma}>, </span></span>{day}
        </h1>
        <div className={p.acts}>
          {touch && (
            <button type="button" className={p.act} onClick={() => setMonthOpen((x) => !x)} aria-expanded={monthOpen} data-open={monthOpen ? '' : undefined}
              aria-label="Month" title="Pick another day">
              <UIcon name="calendar" size={16} gold={false} />
            </button>
          )}
          <DayPicture date={date} metrics={metrics} trades={rows} onError={setPictureError} />
        </div>
      </header>

      <SaveFailed message={pictureError} onDismiss={() => setPictureError(null)} />
      {touch && monthOpen && <div className={`${p.card} ${styles.month}`}>{month}</div>}

      <div className={styles.layout}>
        <div className={styles.main}>
          <LoadFailed what="this day" error={error} onRetry={refresh} stale={!failed} />

          {isLoading && (
            <>
              <div className={p.card}><Waiting kind="table" /></div>
              {!oneNote && <div className={p.card} aria-hidden="true"><Waiting kind="list" /></div>}
            </>
          )}

          {/* A failed read is not a day without trades. */}
          {dayRead && (
            <div className={`${p.card} ${styles.result}`} data-testid="day-result">
              <DayFigures m={metrics} />
              {rows.length > 0
                ? <DayTrades trades={rows} onOpen={(t) => (t.isOption ? setDrawerTrade(t) : navigate(`/journal-2-0/trade/${t.id}`))} />
                : <p className={p.quiet}>{toCome ? 'No trades yet. Write the plan before you trade it.' : 'No trades on this day.'}</p>}
            </div>
          )}

          {expiring.length > 0 && <DayExpiring strategies={expiring} date={date} />}

          {/* Each date has its own note here too. Not under the key of the parts below: two with one key, and React draws both twice. */}
          {oneNote && <DayNote key={`note ${date}`} date={date} toCome={toCome} options={dayRead ? optionsInWords(strategies) : ''} />}

          {dayRead && (
            <Fragment key={date}>
              {!oneNote && (
                <DayReflection
                  initialNotes={notes?.notes ?? ''}
                  initialPrep={notes?.prepNotes ?? ''}
                  initialMidDay={notes?.midDayNotes ?? ''}
                  initialRecap={notes?.recapNotes ?? ''}
                  onSave={save}
                  optionsActivity={optionsInWords(strategies)}
                  date={date}
                  toCome={toCome}
                  dailyNote={dailyNote}
                />
              )}
              <Attachments date={date} attachments={notes?.attachments ?? []} onSave={save} />
              <section className={p.card} aria-label="Checklist">
                <DayRulesChecklist title="Checklist" rules={notes?.rules ?? []} onSave={save} myRules={myRules} />
              </section>
            </Fragment>
          )}
        </div>

        {!touch && <aside className={`${p.card} ${styles.month}`} aria-label="Month">{month}</aside>}
      </div>

      <TradeDrawer trade={drawerTrade} accountId={accountId} onClose={() => setDrawerTrade(null)} />
    </Page>
  )
}

/** With one note for the day a new picture goes into the note, so this card is for a day that has some already. It stays while the page is
 *  open: the last one that is taken off can be put back. */
function OldAttachments(props) {
  const [had] = useState(props.attachments.length > 0)
  return had || props.attachments.length > 0 ? <DayAttachments {...props} /> : null
}

/** The day as a picture to keep or send (lib/dayCardPng.js), in the page's one menu. A day without a trade has none. */
function DayPicture({ date, metrics, trades, onError }) {
  const on = useFeatureFlag('tradePng')
  const privacy = usePrivacyOn()   // privacy mode holds an image of the member's amounts
  const [busy, setBusy] = useState(false)
  if (!on || !metrics?.tradeCount) return null

  const make = async (deliver) => {
    onError(null)
    setBusy(true)
    try {
      await deliver(await renderDayCardPng(dayInWords(date, { year: true }), metrics, trades))
    } catch {
      onError('Couldn’t make the picture. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const held = privacy ? ' (off in privacy mode)' : ''
  return (
    <MenuButton label="Options for this day" menuLabel="This day" title="Options" className={p.act} foot={privacy ? <PrivacyShareNote /> : null} items={[
      { label: `Save image${held}`, icon: 'download', off: busy || privacy, run: () => make((b) => downloadBlob(b, `day-${date}.png`)) },
      { label: `Copy image${held}`, icon: 'copy', off: busy || privacy, run: () => make(async (b) => {
        if (!(await copyBlobToClipboard(b))) onError('This browser can’t copy a picture. Save it instead.')
      }) },
    ]} />
  )
}

/** What the day made. A day without a trade has no figures, except a broker account's change of balance. */
function DayFigures({ m }) {
  const byAccount = m?.basis === 'account'
  const traded = m?.tradeCount > 0
  if (!traded && !byAccount) return null
  const decided = (m.winners || 0) + (m.losers || 0)
  return (
    <FigureStrip>
      {byAccount ? (
        <>
          <Figure label="Balance change" value={fmtSignedDollar(m.accountBalanceChange) || '—'} sign={m.accountBalanceChange} money />
          <Figure label="Realized" value={fmtSignedDollar(m.realizedPnl) || '—'} sign={m.realizedPnl} money />
          <Figure label="Open positions" value={fmtSignedDollar(m.unrealizedChange) || '—'} sign={m.unrealizedChange} money />
        </>
      ) : (
        <Figure label="Net P&L" value={fmtSignedDollar(m.netPnlDollar) || '—'} note={fmtSignedPct(m.pnlPercent)} sign={m.netPnlDollar} money />
      )}
      {traded && (
        <>
          <Figure label="Trades" value={m.tradeCount} />
          <Figure label="Win rate" value={m.winRate == null ? '—' : `${(m.winRate * 100).toFixed(0)}%`} note={decided > 0 ? `(${m.winners} of ${decided})` : null} />
          <Figure label="R" value={fmtSignedR(m.rSum) || '—'} sign={m.rSum} />
        </>
      )}
    </FigureStrip>
  )
}
