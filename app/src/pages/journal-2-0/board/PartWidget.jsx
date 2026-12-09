// A board widget that is a piece of the Journal itself (parts.js). Loaded only when a board shows it.
import { Suspense, lazy } from 'react'
import { useOutletContext } from 'react-router-dom'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import { LOADING_SENTENCE } from './boardWords'
import s from './Board.module.css'

const TradeJournalTab = lazy(() => import('../tabs/TradeJournalTab'))
const OpenPositionsTab = lazy(() => import('../tabs/OpenPositionsTab'))
const CalendarTab = lazy(() => import('../tabs/CalendarTab'))
const CoachStrip = lazy(() => import('../components/CoachStrip'))
const TodayWeekStrip = lazy(() => import('../surfaces/today/TodayWeekStrip'))
const GoalProgress = lazy(() => import('../components/accounts/GoalProgress'))
const ChecklistTodayPanel = lazy(() => import('../surfaces/today/panels/ChecklistTodayPanel'))
const MyRulesPanel = lazy(() => import('../surfaces/today/panels/MyRulesPanel'))
const RegimePanel = lazy(() => import('../surfaces/today/panels/RegimePanel'))
const TodayNotePanel = lazy(() => import('../surfaces/today/panels/TodayNotePanel'))
const NoticesPanel = lazy(() => import('../surfaces/today/panels/NoticesPanel'))

// part -> what draws it. `settings` is the Journal's own (the layout hands it to every section).
const BOUND = {
  'trade-log': ({ settings }) => <TradeJournalTab settings={settings} />,
  'open-book': ({ settings }) => <OpenPositionsTab settings={settings} />,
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
}
export const BOUND_PARTS = Object.freeze(Object.keys(BOUND))

export default function PartWidget({ part }) {
  const ctx = useOutletContext()
  const { accountId, account } = useJ2SelectedAccount()
  const Draw = BOUND[part]
  if (!Draw) return null
  return (
    <div className={s.part} data-testid="part-widget" data-part={part}>
      <Suspense fallback={<p className={s.wNote} role="status">{LOADING_SENTENCE}</p>}>
        <Draw settings={ctx?.settings} accountId={accountId} account={account} />
      </Suspense>
    </div>
  )
}
