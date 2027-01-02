// What comes before a board, only when there is something to say: a trading lock and what could not be read on any board,
// once the offer of the simpler set of boards (boardModel.tidied), and on the Today board the first steps of a member with
// no trades and the first edge report.
import { Suspense, useEffect, useState } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import DisciplineLockStrip from '../components/DisciplineLockStrip'
import LoadFailed from '../components/LoadFailed'
import Toast from '../components/Toast'
import useFirstReport from '../hooks/useFirstReport'
import useTodayState from '../hooks/useTodayState'
import lazyChunk from '../lib/lazyChunk'
import { TodayZeroCompact, onboardingDismissed } from '../surfaces/today/TodayZeroData'
import UIcon from '../../../components/ui/UIcon'
import s from './Board.module.css'

export const REPORT_READY = 'Your first edge report is ready: what your trades already say about how you trade.'
const FirstEdgeReport = lazyChunk(() => import('../components/onboarding/FirstEdgeReport'))
const LogExtraDialog = lazyChunk(() => import('../components/LogExtraDialog'))

/** What could not be read: one sentence with one "Try again" for all of it. A refusal that says why ("Busy right now…",
 *  useBoardData.js) keeps its words, in a line of its own. */
function Unread({ list }) {
  const failed = list.filter((f) => f?.error)
  const plain = failed.filter((f) => !f.error.reason)
  return (
    <>
      <LoadFailed failures={plain} />
      {failed.filter((f) => f.error.reason).map((f) => <LoadFailed key={f.what} failures={[f]} sentence={f.error.reason} />)}
    </>
  )
}

function TodayLead({ accountId, onLogTrade, onKnown, unread }) {
  const { zeroData, isLoading, failed, failures } = useTodayState()
  const { show, dismiss } = useFirstReport()
  const { prefs, setPref } = usePreferences()
  const [importing, setImporting] = useState(false)
  const [said, setSaid] = useState('')
  const [reading, setReading] = useState(false)
  // What there is to say is known, or has changed (closed, read): the room held for it becomes its own height again.
  const says = isLoading ? null : failed ? 'failed' : show ? (reading ? 'report' : 'ready') : zeroData && !onboardingDismissed(prefs) ? 'steps' : ''
  useEffect(() => { if (says !== null) onKnown?.() }, [says, onKnown])
  return (
    <>
      <Unread list={failed ? [...failures, unread] : [unread]} />
      {/* One line until it is asked for: the report is longer than the screen, and the board is what they came for. */}
      {says === 'ready' && (
        <div className={s.leadLine} role="region" aria-label="First edge report">
          <span>{REPORT_READY}</span>
          <button type="button" className={s.btn} onClick={() => setReading(true)}>Read it</button>
          <button type="button" className={s.wBtn} style={{ opacity: 1 }} aria-label="Close" onClick={dismiss}><UIcon name="x" size={14} gold={false} /></button>
        </div>
      )}
      {says === 'report' && <div><Suspense fallback={null}><FirstEdgeReport accountId={accountId} onDismiss={dismiss} /></Suspense></div>}
      {says === 'steps' && <div><TodayZeroCompact logMenu onImport={() => setImporting(true)} onLogTrade={onLogTrade} onDismiss={() => setPref('journal_onboarding_dismissed', '1')} /></div>}
      {/* The bar's own import, which says how many trades came in. Not inside the first steps: they go with the first trade, and took the words along. */}
      {importing && <Suspense fallback={null}><LogExtraDialog kind="import" say={setSaid} onClose={() => setImporting(false)} /></Suspense>}
      <Toast message={said} tone="success" onDismiss={() => setSaid('')} />
    </>
  )
}

export const NEW_BOARDS = 'Today, Calendar and Performance have a simpler layout. Your own versions stay, after the new ones.'
/** `unread`: the board's own figures, when their one request failed: `{ what, error, retry, stale }`. */
export default function BoardLead({ accountId, today, onLogTrade, onKnown, unread = null, offer = false, onTake, onKeep }) {
  return (
    <>
      <DisciplineLockStrip accountId={accountId} />
      {offer && (
        <div className={s.leadLine} data-two="" role="region" aria-label="A simpler set of boards">
          <span>{NEW_BOARDS}</span>
          <button type="button" className={s.btn} onClick={onTake}>Use the new ones</button>
          <button type="button" className={s.quiet} onClick={onKeep}>Keep mine</button>
        </div>
      )}
      {today ? <TodayLead accountId={accountId} onLogTrade={onLogTrade} onKnown={onKnown} unread={unread} /> : <Unread list={[unread]} />}
    </>
  )
}
