// What Compass has written, one piece at a time: the latest weekly review, the latest day recap, and what it knows about the
// member. The same three are board cards of their own and the parts of the Compass page. The older ones are a press away, and
// one that is due and not written yet can be asked for here, unless Compass is turned off for the account.
import { useMemo, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { todayET } from '../lib/calendar'
import useCompassOff from '../hooks/useCompassOff'
import useOutliving from '../hooks/useOutliving'
import useJ2CoachReviews from '../hooks/useJ2CoachReviews'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import useReviewDrafts from '../hooks/useReviewDrafts'
import CompassReview from '../components/CompassReview'
import EODRecap from '../components/EODRecap'
import CompassOff from '../components/compass/CompassOff'
import KnowsYou from '../components/compass/KnowsYou'
import More from '../components/compass/More'
import LoadFailed, { SaveFailed } from '../components/LoadFailed'
import p from '../components/analytics/parts.module.css'
import w from '../components/CoachWriting.module.css'
import c from '../components/compass/compass.module.css'
import Waiting from './Waiting'
import { lastClosedWeek } from '../lib/coachWeek'
import { whyNot } from '../lib/coachWords'

export const WORDS = Object.freeze({
  weekNone: 'No weekly review yet. Compass writes one each Sunday from your closed trades.',
  dayNone: 'No recap yet. Compass writes one after the close on a day you traded, or you can ask for today\'s now.',
  quiet: 'You did not trade today, so there is nothing to recap.',
  writeWeek: 'Write last week\'s review',
  writeDay: 'Write today\'s recap',
  writing: 'Writing…',
  failedWrite: 'It could not be written. Nothing was lost. Try again in a moment.',
})

// Nothing is on screen to act on yet: the notes that can be drafted are still offered.
function Drafts({ accountId, day = false }) {
  const { drafting, failed, dayItems, weekItems } = useReviewDrafts(accountId)
  const items = useMemo(() => (day ? dayItems() : weekItems()).map((d) => ({ ...d, off: drafting })), [day, dayItems, weekItems, drafting])
  return <><More items={items} label="Notes to draft" />{failed && <SaveFailed message={failed} />}</>
}

// One list, newest first: the latest is shown and the arrows reach the older ones. `off`: hooks/useCompassOff.js. `asks`: what is
// written when it is asked for, by name: the page may show something else while it is, and must not offer it a second time.
const IDLE = Object.freeze({ busy: false, said: '' })
const writing = (was) => (was.busy ? was : IDLE)      // what came of it is said once
function Reads({ asks, list, isLoading, error, refresh, what, none, draw, onWrite, write, drafts, off }) {
  const [at, setAt] = useState(0)
  const [{ busy, said }, setWork] = useOutliving(asks, IDLE, writing)
  const i = Math.min(at, Math.max(0, list.length - 1))
  const run = async () => {
    setWork({ busy: true, said: '' })
    try {
      const out = await onWrite()
      setAt(0)
      setWork(out?.skipped ? { busy: false, said: WORDS.quiet } : IDLE)
    } catch (e) { setWork({ busy: false, said: whyNot(e, WORDS.failedWrite) }) }
  }
  if (!list.length && isLoading) return <Waiting kind="list" />
  const unread = error && <LoadFailed what={what} error={error} onRetry={refresh} stale={list.length > 0} />
  if (!list.length && error) return unread
  if (!list.length && off.off) return <CompassOff openSettings={off.openSettings}>{drafts}</CompassOff>
  const ask = onWrite && !off.off && <button type="button" className={w.act} disabled={busy} onClick={run}>{busy ? WORDS.writing : write}</button>
  // Nothing written yet: the sentence and what to do about it, together in the middle of the card.
  if (!list.length) return <div className={c.none}><p>{none}</p>{ask}{said && <p role="status">{said}</p>}{drafts}</div>
  return (
    <div className={c.reads}>
      {unread}
      {(list.length > 1 || ask) && (
        <div className={c.bar}>
          {list.length > 1 && (
            <div className={c.turn}>
              <button type="button" className={p.icon} aria-label="Older" title="Older" disabled={i >= list.length - 1} onClick={() => setAt(i + 1)}><UIcon name="chevronLeft" size={14} gold={false} /></button>
              <button type="button" className={p.icon} aria-label="Newer" title="Newer" disabled={i <= 0} onClick={() => setAt(i - 1)}><UIcon name="chevronRight" size={14} gold={false} /></button>
              <span>{`${i + 1} of ${list.length}`}</span>
            </div>
          )}
          {ask}
        </div>
      )}
      {said && <p className={c.note} role="status">{said}</p>}
      {draw(list[i])}
    </div>
  )
}

export function WeekReview({ accountId }) {
  const off = useCompassOff(accountId)
  const { reviews, isLoading, error, refresh, generate, regenerate, feedback, forget } = useJ2CoachReviews(accountId)
  const week = lastClosedWeek(todayET())
  const have = reviews.some(r => (r.week_start || r.metadata?.week_start) === week)
  return <Reads asks={`week:${accountId ?? 'all'}:${week}`} list={reviews} isLoading={isLoading} error={error} refresh={refresh} what="your weekly reviews" none={WORDS.weekNone} off={off}
    onWrite={have ? null : () => generate(week)} write={WORDS.writeWeek} drafts={<Drafts accountId={accountId} />} draw={r => (
      <CompassReview key={r.id} review={r} accountId={accountId} onFeedback={v => feedback(r.id, v)} onRegenerate={off.off ? null : () => regenerate(r.id)} onForget={() => forget(r.id)} />
    )} />
}

export function DayRecap({ accountId }) {
  const off = useCompassOff(accountId)
  const { recaps, isLoading, error, refresh, generate, regenerate, feedback, forget } = useJ2EODRecaps(accountId)
  const today = todayET()
  const have = recaps.some(r => (r.day || r.metadata?.day) === today)
  return <Reads asks={`day:${accountId ?? 'all'}:${today}`} list={recaps} isLoading={isLoading} error={error} refresh={refresh} what="your day recaps" none={WORDS.dayNone} off={off}
    onWrite={have ? null : () => generate()} write={WORDS.writeDay} drafts={<Drafts accountId={accountId} day />} draw={r => (
      <EODRecap key={r.id} recap={r} accountId={accountId} onFeedback={v => feedback(r.id, v)} onRegenerate={off.off ? null : () => regenerate(r.id)} onForget={() => forget(r.id)} />
    )} />
}

// What Compass has learnt about the member, which it reads before every answer.
export function TraderProfile({ accountId }) {
  return <KnowsYou key={accountId ?? 'all'} accountId={accountId} />
}
