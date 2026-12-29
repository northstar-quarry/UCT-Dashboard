// A board widget that is a piece of the Journal itself (parts.js). Loaded only when a board shows it.
// Every chunk goes through lazyChunk, which retries a stale chunk in place after a deploy.
import { Suspense, useContext } from 'react'
import { useNavigate } from 'react-router-dom'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useScope from '../hooks/useScope'
import { useIsPaid } from '../../../context/AuthContext'
import { useBillingMode } from '../../../lib/billingMode'
import lazyChunk from '../lib/lazyChunk'
import { BoardPartContext } from '../lib/tabHotkey'
import { BoardFiltersContext } from '../lib/boardScope'
import Waiting from './Waiting'
import { JournalSettingsContext } from './settingsContext'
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
const CoachChat = lazyChunk(() => import('../components/CompassChat'))
const TraderProfile = lazyChunk(() => import('./CoachReads').then(m => ({ default: m.TraderProfile })))
const WeekReview = lazyChunk(() => import('./CoachReads').then(m => ({ default: m.WeekReview })))
const DayRecap = lazyChunk(() => import('./CoachReads').then(m => ({ default: m.DayRecap })))
const OpenBookSummary = lazyChunk(() => import('../components/OpenBookStats').then(m => ({ default: m.OpenBookSummary })))
const MetricsDashboard = lazyChunk(() => import('../components/metrics/MetricsDashboard'))
// The four whole pages below are the SAME surfaces their own Journal routes draw (the paid gate, the new
// account window and all), so a board can hold everything the old tabs did and nothing is built twice.
const InsightsSurface = lazyChunk(() => import('../surfaces/InsightsSurface'))
const CompassTab = lazyChunk(() => import('../tabs/CompassTab'))
const NotebookSurface = lazyChunk(() => import('../surfaces/NotebookSurface'))
const AccountsSurface = lazyChunk(() => import('../surfaces/AccountsSurface'))
const CommunitySurface = lazyChunk(() => import('../surfaces/CommunitySurface'))
// The market widgets are the Charts board's own (pages/charts/widgets), with the same data. `card`: here they wear the
// card they stand on and keep their choices in its one menu, like every other piece. `journalDoor={false}`: their
// "Send to Journal" door would send a widget into the page it already sits on.
const BreadthWidget = lazyChunk(() => import('../../charts/widgets/BreadthWidget'))
const MarketContextWidget = lazyChunk(() => import('../../charts/widgets/MarketContextWidget'))
const IndexesWidget = lazyChunk(() => import('../../charts/widgets/IndexesWidget'))
const JournalChart = lazyChunk(() => import('./JournalChart'))
// Where a trade just written from the open book is shown: the closed trades, as on the Trades page.
export const CLOSED_TRADES_HREF = '/journal/trades?seg=closed'

// "My metrics" is the dashboard a member composed on Insights, before boards: the same cards and
// their own KPIs, read from the same saved list, so nothing they built is left behind.
function MyMetrics() {
  const { apiParams } = useScope()
  return <MetricsDashboard apiParams={apiParams} />
}

// Compass is part of a paid plan. Its own page sends an account without it away or offers the upgrade; a widget only
// says so, and in the phone apps names no plan (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22).
export const COACH_PAID = 'Compass, your trading coach, comes with a paid plan.'
export const COACH_NONE = 'Compass is not part of this account.'
function CoachOnly({ children }) {
  const paid = useIsPaid()
  const sells = useBillingMode() === 'web'
  return paid ? children : <p className={s.wNote}>{sells ? COACH_PAID : COACH_NONE}</p>
}

// part -> what draws it. `settings` is the Journal's own (the layout hands it to every section).
const BOUND = {
  'trade-log': ({ settings }) => <TradeJournalTab settings={settings} />,
  'open-book': ({ settings, toClosed }) => <OpenPositionsTab settings={settings} onTradeWritten={toClosed} />,
  'open-summary': ({ settings }) => <OpenBookSummary settings={settings} />,
  'month-calendar': () => <CalendarTab />,
  'coach-strip': ({ accountId }) => <CoachStrip accountId={accountId} />,
  'week-strip': () => <TodayWeekStrip />,
  goals: ({ account }) => <GoalProgress account={account} />,
  'checklist-today': ({ account, accountId }) => <ChecklistTodayPanel account={account} accountId={accountId} />,
  'my-rules': ({ account, accountId }) => <MyRulesPanel account={account} accountId={accountId} />,
  regime: () => <RegimePanel />,
  'today-note': () => <TodayNotePanel />,
  notices: () => <NoticesPanel />,
  'my-metrics': () => <MyMetrics />,
  'coach-chat': ({ accountId }) => <CoachOnly><CoachChat key={accountId ?? 'all'} accountId={accountId} fill /></CoachOnly>,
  'week-review': ({ accountId }) => <CoachOnly><WeekReview accountId={accountId} /></CoachOnly>,
  'day-recap': ({ accountId }) => <CoachOnly><DayRecap accountId={accountId} /></CoachOnly>,
  'trader-profile': ({ accountId }) => <CoachOnly><TraderProfile accountId={accountId} /></CoachOnly>,
  'insights-page': () => <InsightsSurface />,
  'compass-page': () => <CoachOnly><CompassTab /></CoachOnly>,
  'notebook-page': () => <NotebookSurface />,
  'accounts-page': () => <AccountsSurface />,
  'community-page': () => <CommunitySurface />,
  chart: ({ id, opts, chrome, phone }) => <JournalChart id={id} pinned={opts?.pin === true} chrome={chrome} phone={phone} />,
  'market-breadth': ({ opts, onOptsChange }) => <BreadthWidget card opts={opts} onOptsChange={onOptsChange} journalDoor={false} />,
  'market-context': () => <MarketContextWidget card journalDoor={false} />,
  'market-indexes': ({ opts, onOptsChange }) => <IndexesWidget card opts={opts} onOptsChange={onOptsChange} journalDoor={false} />,
}
export const BOUND_PARTS = Object.freeze(Object.keys(BOUND))
const MARKET_PARTS = new Set(['market-breadth', 'market-context', 'market-indexes'])
// These are given the card's height: they scroll inside themselves, or spread to fill it (the month, the week).
const FILL_PARTS = new Set(['coach-chat', 'notebook-page', 'chart', 'month-calendar', 'week-strip'])

// These may end as one sentence ("No open positions."): on a phone a taller wait would pull the cards under it up.
const LINE_PARTS = new Set(['open-summary'])

// `opts` / `onOptsChange`: the board widget's own saved options, for a market widget's choices (hidden tiles,
// tile style). The Journal's own pieces keep theirs where they always did and ignore both.
// `filters`: the board's one filter bar (lib/boardScope.js), which every piece that reads closed trades follows.
// `id`: the board widget's own. `chrome`: its controls, for a piece that draws them in its own title row (the chart).
export default function PartWidget({ part, id = null, opts = null, onOptsChange = null, filters = null, chrome = null, phone = false }) {
  const settings = useContext(JournalSettingsContext)
  const { accountId, account } = useJ2SelectedAccount()
  const navigate = useNavigate()
  const Draw = BOUND[part]
  if (!Draw) return null
  // The chart is the Charts board's, drawn exactly as there: none of the Journal's own tones or sizes reach into it.
  const chart = part === 'chart'
  return (
    <div className={chart ? s.partBare : s.part} data-jboard-part={chart ? undefined : ''} data-testid="part-widget" data-part={part} data-market={MARKET_PARTS.has(part) ? '' : undefined} data-fill={FILL_PARTS.has(part) ? '' : undefined}>
      <Suspense fallback={<Waiting kind={chart ? 'chart' : LINE_PARTS.has(part) ? 'line' : 'part'} />}>
        <BoardPartContext.Provider value>
          <BoardFiltersContext.Provider value={filters}>
          <Draw settings={settings || undefined} accountId={accountId} account={account} toClosed={() => navigate(CLOSED_TRADES_HREF)}
            id={id} opts={opts} onOptsChange={onOptsChange} chrome={chrome} phone={phone} />
          </BoardFiltersContext.Provider>
        </BoardPartContext.Provider>
      </Suspense>
    </div>
  )
}
