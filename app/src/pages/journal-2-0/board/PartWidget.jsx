// A board widget that is a piece of the Journal itself (parts.js). Loaded only when a board shows it.
// Every chunk goes through lazyChunk, which retries a stale chunk in place after a deploy.
import { Suspense } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useScope from '../hooks/useScope'
import lazyChunk from '../lib/lazyChunk'
import { BoardPartContext } from '../lib/tabHotkey'
import { LOADING_SENTENCE } from './boardWords'
import s from './Board.module.css'

const TradeJournalTab = lazyChunk(() => import('../tabs/TradeJournalTab'))
const OpenPositionsTab = lazyChunk(() => import('../tabs/OpenPositionsTab'))
const CalendarTab = lazyChunk(() => import('../tabs/CalendarTab'))
const CoachStrip = lazyChunk(() => import('../components/CoachStrip'))
const TodayWeekStrip = lazyChunk(() => import('../surfaces/today/TodayWeekStrip'))
const GoalProgress = lazyChunk(() => import('../components/accounts/GoalProgress'))
const ChecklistTodayPanel = lazyChunk(() => import('../surfaces/today/panels/ChecklistTodayPanel'))
const MyRulesPanel = lazyChunk(() => import('../surfaces/today/panels/MyRulesPanel'))
const RegimePanel = lazyChunk(() => import('../surfaces/today/panels/RegimePanel'))
const TodayNotePanel = lazyChunk(() => import('../surfaces/today/panels/TodayNotePanel'))
const NoticesPanel = lazyChunk(() => import('../surfaces/today/panels/NoticesPanel'))
const WeekReview = lazyChunk(() => import('./CoachReads').then(m => ({ default: m.WeekReview })))
const DayRecap = lazyChunk(() => import('./CoachReads').then(m => ({ default: m.DayRecap })))
const MetricsDashboard = lazyChunk(() => import('../components/metrics/MetricsDashboard'))
// The four whole pages below are the SAME surfaces their own Journal routes draw (the paid gate, the new
// account window and all), so a board can hold everything the old tabs did and nothing is built twice.
const InsightsSurface = lazyChunk(() => import('../surfaces/InsightsSurface'))
const CompassSurface = lazyChunk(() => import('../surfaces/CompassSurface'))
const AccountsSurface = lazyChunk(() => import('../surfaces/AccountsSurface'))
const CommunitySurface = lazyChunk(() => import('../surfaces/CommunitySurface'))
// Where a trade just written from the open book is shown: the closed trades, as on the Trades page.
export const CLOSED_TRADES_HREF = '/journal/trades?seg=closed'

// "My metrics" is the dashboard a member composed on Insights, before boards: the same cards and
// their own KPIs, read from the same saved list, so nothing they built is left behind.
function MyMetrics() {
  const { apiParams } = useScope()
  return <MetricsDashboard apiParams={apiParams} />
}

// part -> what draws it. `settings` is the Journal's own (the layout hands it to every section).
const BOUND = {
  'trade-log': ({ settings }) => <TradeJournalTab settings={settings} />,
  'open-book': ({ settings, toClosed }) => <OpenPositionsTab settings={settings} onTradeWritten={toClosed} />,
  'month-calendar': () => <CalendarTab />,
  'coach-strip': ({ accountId }) => <CoachStrip accountId={accountId} />,
  'week-strip': () => <TodayWeekStrip />,
  // Goals belong to ONE account: with All accounts chosen there is nothing to draw.
  goals: ({ account }) => (account ? <GoalProgress account={account} /> : null),
  'checklist-today': ({ account, accountId }) => <ChecklistTodayPanel account={account} accountId={accountId} />,
  'my-rules': ({ account, accountId }) => <MyRulesPanel account={account} accountId={accountId} />,
  regime: () => <RegimePanel />,
  'today-note': () => <TodayNotePanel />,
  notices: () => <NoticesPanel />,
  'my-metrics': () => <MyMetrics />,
  'week-review': ({ accountId }) => <WeekReview accountId={accountId} />,
  'day-recap': ({ accountId }) => <DayRecap accountId={accountId} />,
  'insights-page': () => <InsightsSurface />,
  'compass-page': () => <CompassSurface />,
  'accounts-page': () => <AccountsSurface />,
  'community-page': () => <CommunitySurface />,
}
export const BOUND_PARTS = Object.freeze(Object.keys(BOUND))

export default function PartWidget({ part }) {
  const ctx = useOutletContext()
  const { accountId, account } = useJ2SelectedAccount()
  const navigate = useNavigate()
  const Draw = BOUND[part]
  if (!Draw) return null
  return (
    <div className={s.part} data-jboard-part="" data-testid="part-widget" data-part={part}>
      <Suspense fallback={<p className={s.wNote} role="status">{LOADING_SENTENCE}</p>}>
        <BoardPartContext.Provider value>
          <Draw settings={ctx?.settings} accountId={accountId} account={account} toClosed={() => navigate(CLOSED_TRADES_HREF)} />
        </BoardPartContext.Provider>
      </Suspense>
    </div>
  )
}
