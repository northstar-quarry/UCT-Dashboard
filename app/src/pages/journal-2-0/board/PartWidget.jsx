// A board widget that is a piece of the Journal itself (parts.js). Loaded only when a board shows it.
// Every chunk goes through lazyChunk, which retries a stale chunk in place after a deploy.
import { Suspense } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useScope from '../hooks/useScope'
import lazyChunk from '../lib/lazyChunk'
import { BoardPartContext } from '../lib/tabHotkey'
import { BoardFiltersContext } from '../lib/boardScope'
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
const OpenBookSummary = lazyChunk(() => import('../components/OpenBookStats').then(m => ({ default: m.OpenBookSummary })))
const MetricsDashboard = lazyChunk(() => import('../components/metrics/MetricsDashboard'))
// The four whole pages below are the SAME surfaces their own Journal routes draw (the paid gate, the new
// account window and all), so a board can hold everything the old tabs did and nothing is built twice.
const InsightsSurface = lazyChunk(() => import('../surfaces/InsightsSurface'))
const CompassSurface = lazyChunk(() => import('../surfaces/CompassSurface'))
const AccountsSurface = lazyChunk(() => import('../surfaces/AccountsSurface'))
const CommunitySurface = lazyChunk(() => import('../surfaces/CommunitySurface'))
// The market widgets are the Charts board's own (pages/charts/widgets): same data, same settings, same look.
// `journalDoor={false}`: their "Send to Journal" door would send a widget into the page it already sits on.
const BreadthWidget = lazyChunk(() => import('../../charts/widgets/BreadthWidget'))
const MarketContextWidget = lazyChunk(() => import('../../charts/widgets/MarketContextWidget'))
const IndexesWidget = lazyChunk(() => import('../../charts/widgets/IndexesWidget'))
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
  'open-summary': ({ settings }) => <OpenBookSummary settings={settings} />,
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
  'market-breadth': ({ opts, onOptsChange }) => <BreadthWidget opts={opts} onOptsChange={onOptsChange} journalDoor={false} />,
  'market-context': () => <MarketContextWidget journalDoor={false} />,
  'market-indexes': ({ opts, onOptsChange }) => <IndexesWidget opts={opts} onOptsChange={onOptsChange} journalDoor={false} />,
}
export const BOUND_PARTS = Object.freeze(Object.keys(BOUND))
const MARKET_PARTS = new Set(['market-breadth', 'market-context', 'market-indexes'])

// `opts` / `onOptsChange`: the board widget's own saved options, for a market widget's choices (hidden tiles,
// tile style). The Journal's own pieces keep theirs where they always did and ignore both.
// `filters`: the board's one filter bar (lib/boardScope.js), which every piece that reads closed trades follows.
export default function PartWidget({ part, opts = null, onOptsChange = null, filters = null }) {
  const ctx = useOutletContext()
  const { accountId, account } = useJ2SelectedAccount()
  const navigate = useNavigate()
  const Draw = BOUND[part]
  if (!Draw) return null
  return (
    <div className={s.part} data-jboard-part="" data-testid="part-widget" data-part={part} data-market={MARKET_PARTS.has(part) ? '' : undefined}>
      <Suspense fallback={<p className={s.wNote} role="status">{LOADING_SENTENCE}</p>}>
        <BoardPartContext.Provider value>
          <BoardFiltersContext.Provider value={filters}>
          <Draw settings={ctx?.settings} accountId={accountId} account={account} toClosed={() => navigate(CLOSED_TRADES_HREF)}
            opts={opts} onOptsChange={onOptsChange} />
          </BoardFiltersContext.Provider>
        </BoardPartContext.Provider>
      </Suspense>
    </div>
  )
}
