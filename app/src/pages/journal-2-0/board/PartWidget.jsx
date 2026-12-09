// A board widget that is a piece of the Journal itself (parts.js). Loaded only when a board shows it.
import { Suspense, lazy } from 'react'
import { useOutletContext } from 'react-router-dom'
import { LOADING_SENTENCE } from './boardWords'
import s from './Board.module.css'

const TradeJournalTab = lazy(() => import('../tabs/TradeJournalTab'))
const OpenPositionsTab = lazy(() => import('../tabs/OpenPositionsTab'))
const CalendarTab = lazy(() => import('../tabs/CalendarTab'))

// part -> what draws it. `settings` is the Journal's own (the layout hands it to every section).
const BOUND = {
  'trade-log': ({ settings }) => <TradeJournalTab settings={settings} />,
  'open-book': ({ settings }) => <OpenPositionsTab settings={settings} />,
  'month-calendar': () => <CalendarTab />,
}
export const BOUND_PARTS = Object.freeze(Object.keys(BOUND))

export default function PartWidget({ part }) {
  const ctx = useOutletContext()
  const Draw = BOUND[part]
  if (!Draw) return null
  return (
    <div className={s.part} data-testid="part-widget" data-part={part}>
      <Suspense fallback={<p className={s.wNote} role="status">{LOADING_SENTENCE}</p>}>
        <Draw settings={ctx?.settings} />
      </Suspense>
    </div>
  )
}
