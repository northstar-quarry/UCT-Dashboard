/**
 * The whole of Compass on one page: the chat, and beside it one card with what there is to read, a part at a time: how
 * things stand now, the week in review, the day recap, and what Compass knows about the member. Where there is no room for
 * two, the card is under the chat.
 *
 *   - With All accounts chosen it coaches all accounts together, and says which.
 *   - `?part=week|day|you` in the address opens that part: "Read recap" and the weekly e-mail lead to what they name.
 *   - Today's recap and Sunday's review are read aloud for a member who asked for that in the voice settings.
 */
import { useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { CardMenuContext } from '../lib/cardMenu'
import { todayET } from '../lib/calendar'
import { DayRecap, TraderProfile, WeekReview } from '../board/CoachReads'
import MenuButton from '../board/MenuButton'
import Waiting from '../board/Waiting'
import useNamedPiece, { useArrival } from '../board/useNamedPiece'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useJ2Accounts from '../hooks/useJ2Accounts'
import useJ2CoachReviews from '../hooks/useJ2CoachReviews'
import useCompassOff from '../hooks/useCompassOff'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import useHandsFreeEodRecap from '../hooks/useHandsFreeEodRecap'
import useHandsFreeWeeklyReview from '../hooks/useHandsFreeWeeklyReview'
import useInterventions from '../hooks/useInterventions'
import useProfileSuggestions from '../hooks/useProfileSuggestions'
import useCompassOverview from '../hooks/useCompassOverview'
import CompassChat from '../components/CompassChat'
import CompassOverview from '../components/CompassOverview'
import ConfirmModal from '../components/ConfirmModal'
import InterventionBanner from '../components/InterventionBanner'
import LoadFailed, { SaveFailed } from '../components/LoadFailed'
import CompassOff from '../components/compass/CompassOff'
import PageTabs from '../components/compass/PageTabs'
import p from '../components/analytics/parts.module.css'
import { renderInline } from '../lib/coachMarkdown'
import w from '../components/CoachWriting.module.css'
import c from '../components/compass/compass.module.css'

const PARTS = [['now', 'Now'], ['week', 'Week in review'], ['day', 'Day recap'], ['you', 'About you']]
const GO_THROUGH = 'Let us go through what you want to add to what you know about me.'
const FIRST = 3          // of what it wants to go through: the chat goes through all of it

/** How things stand now. What Compass wants to add to its notes is gone through in the chat (`onAsk`), or put aside. */
function Now({ accountId, onAsk }) {
  const { overview, isLoading, error, refresh } = useCompassOverview(accountId)
  const { interventions, dismiss: dismissHeadsUp } = useInterventions(accountId)
  const { suggestions, dismiss: dismissSuggestion } = useProfileSuggestions(accountId)
  const [asking, setAsking] = useState(false)
  const [failed, setFailed] = useState(null)
  const ask = async () => {
    setFailed(null)
    const why = await onAsk(GO_THROUGH)
    if (why) setFailed(why)
  }
  const putAside = async (work) => {
    setFailed(null)
    try { await work() } catch { setFailed('It could not be dismissed. Try again.') }
  }
  if (isLoading && !overview) return <Waiting kind="list" />
  return (
    <>
      <LoadFailed compact what="how things stand" error={error} onRetry={refresh} stale={!!overview} />
      <CompassOverview overview={overview}>
        {interventions.length > 0 && <li><InterventionBanner interventions={interventions} onDismiss={dismissHeadsUp} /></li>}
        {suggestions.length > 0 && (
          <li>
            <h3>Compass would like to go through this with you</h3>
            <ul className={w.list}>
              {suggestions.slice(0, FIRST).map((s) => (s.said || s.suggestion) && <li key={s.id}>{renderInline(s.said || s.suggestion)}</li>)}
              {suggestions.length > FIRST && <li>And {suggestions.length - FIRST} more</li>}
            </ul>
            <div className={w.foot}>
              <button type="button" className={w.act} onClick={ask}>Go through it in the chat</button>
              <button type="button" className={w.act} onClick={() => setAsking(true)}>Dismiss</button>
            </div>
          </li>
        )}
        {failed && <li><SaveFailed message={failed} /></li>}
      </CompassOverview>
      {asking && (
        <ConfirmModal
          title="Dismiss this?" body="Compass does not add it to what it knows about you, and does not ask again." confirmLabel="Dismiss"
          onConfirm={() => putAside(() => Promise.all(suggestions.map((s) => dismissSuggestion(s.id))))} onClose={() => setAsking(false)}
        />
      )}
    </>
  )
}

/** One part at a time, by name; what can be done with it stands in the "…" at the end of the names. */
function Reading({ accountId, onAsk }) {
  const { search, key } = useLocation()
  const named = new URLSearchParams(search).get('part')
  const asked = PARTS.some(([id]) => id === named) ? named : null
  const [part, setPart] = useState(asked || 'now')
  const [came, setCame] = useState(key)          // each arrival is answered once: after it the member's own choice stands
  if (came !== key) { setCame(key); if (asked) setPart(asked) }
  const me = useRef(null)
  const arrival = useArrival()
  useNamedPiece(me, asked && arrival ? arrival.key : null)      // under the chat on a phone
  const [items, setItems] = useState(null)
  const name = PARTS.find(([id]) => id === part)[1]
  return (
    <section ref={me} className={c.card} aria-label="What Compass wrote">
      <div className={c.strip}>
        <PageTabs tabs={PARTS} value={part} onChange={setPart} label="What Compass wrote" className={c.tabs} />
        <MenuButton label={`Options for ${name}`} title="Options" items={items || []} className={p.icon} testId="compass-menu" />
      </div>
      <CardMenuContext.Provider value={setItems}>
        <div className={c.shown} role="tabpanel" aria-label={name}>
          {part === 'now' && <Now accountId={accountId} onAsk={onAsk} />}
          {part === 'week' && <WeekReview accountId={accountId} />}
          {part === 'day' && <DayRecap accountId={accountId} />}
          {part === 'you' && <TraderProfile accountId={accountId} />}
        </div>
      </CardMenuContext.Provider>
    </section>
  )
}

export default function CompassTab() {
  const { accountId, isAllAccounts } = useJ2SelectedAccount()
  const { accounts } = useJ2Accounts()
  const { off, openSettings } = useCompassOff(accountId)
  const { recaps } = useJ2EODRecaps(accountId)
  const { reviews } = useJ2CoachReviews(accountId)
  const today = todayET()
  useHandsFreeEodRecap({ accountId, todaysEodRecap: recaps.find((r) => (r?.day || r?.metadata?.day) === today) })
  useHandsFreeWeeklyReview({ accountId, latestReview: reviews[0] })
  const chat = useRef(null)

  if (off) return <CompassOff openSettings={openSettings} />
  const inScope = isAllAccounts ? accounts.filter((a) => a.compassEnabled !== false).map((a) => a.name) : []
  return (
    <CardMenuContext.Provider value={null}>
      <div className={c.page}>
        {inScope.length > 1 && <p className={c.all}>Coaching across every account: {inScope.join(', ')}.</p>}
        <div className={c.cols}>
          <div className={c.card} data-chat=""><CompassChat key={accountId ?? 'all'} accountId={accountId} ref={chat} /></div>
          <Reading accountId={accountId} onAsk={(words) => chat.current?.ask(words)} />
        </div>
      </div>
    </CardMenuContext.Provider>
  )
}
