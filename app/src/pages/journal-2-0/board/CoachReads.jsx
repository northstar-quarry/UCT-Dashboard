// Two board widgets that show what Compass has already written: the latest weekly review and the
// latest end-of-day recap, drawn by the same components the Compass page uses (so the thumbs, the
// rewrite and "forget" behave the same). Nothing is written from here: a member with none yet is
// pointed at Compass, which is where one is asked for.
import { Link } from 'react-router-dom'
import useJ2CoachReviews from '../hooks/useJ2CoachReviews'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import CompassReview from '../components/CompassReview'
import EODRecap from '../components/EODRecap'
import { COMPASS_ROUTE } from '../components/coachLock'
import s from './Board.module.css'

export const WORDS = Object.freeze({
  loading: 'Loading',
  weekNone: 'No weekly review yet. Compass writes one each Sunday from your closed trades.',
  dayNone: 'No recap yet. Compass writes one after the close on a day you traded.',
  failed: 'This could not be read. Try again in a moment.',
  open: 'Open Compass',
})

function Note({ text }) {
  return <p className={s.wNote} style={{ padding: '8px 4px' }}>{text} <Link className={s.wLink} to={COMPASS_ROUTE}>{WORDS.open}</Link></p>
}

function Latest({ list, isLoading, error, none, draw }) {
  if (list.length) return draw(list[0])
  if (isLoading) return <p className={s.wNote} role="status">{WORDS.loading}</p>
  return <Note text={error ? WORDS.failed : none} />
}

export function WeekReview({ accountId }) {
  const { reviews, isLoading, error, regenerate, feedback, forget } = useJ2CoachReviews(accountId)
  return <Latest list={reviews} isLoading={isLoading} error={error} none={WORDS.weekNone} draw={r => (
    <CompassReview review={r} accountId={accountId} onFeedback={v => feedback(r.id, v)}
      onRegenerate={() => regenerate(r.id).catch(() => {})} onForget={() => forget(r.id)} />
  )} />
}

export function DayRecap({ accountId }) {
  const { recaps, isLoading, error, regenerate, feedback, forget } = useJ2EODRecaps(accountId)
  return <Latest list={recaps} isLoading={isLoading} error={error} none={WORDS.dayNone} draw={r => (
    <EODRecap recap={r} accountId={accountId} onFeedback={v => feedback(r.id, v)}
      onRegenerate={() => regenerate(r.id).catch(() => {})} onForget={() => forget(r.id)} />
  )} />
}
