// Two board widgets that show what Compass has already written: the latest weekly review and the
// latest end-of-day recap, drawn by the same components the Compass page uses (so the thumbs, the
// rewrite and "forget" behave the same). Older ones are a press away, and one that is due and not
// written yet can be asked for here.
import { useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { dateShort } from '../../../lib/journal-2-0'
import { todayET } from '../lib/calendar'
import useJ2CoachReviews from '../hooks/useJ2CoachReviews'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import CompassReview from '../components/CompassReview'
import EODRecap from '../components/EODRecap'
import useJ2TraderProfile from '../hooks/useJ2TraderProfile'
import TraderProfileEditor from '../components/TraderProfileEditor'
import { lastClosedWeek } from '../lib/coachWeek'
import s from './Board.module.css'

export const WORDS = Object.freeze({
  loading: 'Loading',
  weekNone: 'No weekly review yet. Compass writes one each Sunday from your closed trades.',
  dayNone: 'No recap yet. Compass writes one after the close on a day you traded, or you can ask for today\'s now.',
  failed: 'This could not be read. Try again in a moment.',
  quiet: 'You did not trade today, so there is nothing to recap.',
  writeWeek: 'Write last week\'s review',
  writeDay: 'Write today\'s recap',
  writing: 'Writing',
  failedWrite: 'It could not be written. Nothing was lost. Try again in a moment.',
})

// One list, newest first: the latest is shown and the arrows reach the older ones.
function Reads({ list, isLoading, error, none, draw, onWrite, write, when }) {
  const [at, setAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const i = Math.min(at, Math.max(0, list.length - 1))
  const run = async () => {
    setBusy(true); setSaid('')
    try { const out = await onWrite(); if (out?.skipped) setSaid(WORDS.quiet); else setAt(0) } catch { setSaid(WORDS.failedWrite) }
    setBusy(false)
  }
  if (!list.length && isLoading) return <p className={s.wNote} role="status">{WORDS.loading}</p>
  if (!list.length && error) return <p className={s.wNote} style={{ padding: '8px 4px' }}>{WORDS.failed}</p>
  const ask = onWrite && <button type="button" className={s.btn} disabled={busy} onClick={run}>{busy ? WORDS.writing : write}</button>
  // Nothing written yet: the sentence and what to do about it, together in the middle of the card.
  if (!list.length) return <div className={s.readsNone}><p className={s.wNote}>{none}</p>{ask}{said && <p className={s.wNote} role="status">{said}</p>}</div>
  return (
    <div className={s.reads}>
      <div className={s.readsBar}>
        {list.length > 1 && <>
          <button type="button" className={s.wBtn} style={{ opacity: 1 }} aria-label="Older" disabled={i >= list.length - 1} onClick={() => setAt(i + 1)}><UIcon name="chevronLeft" size={14} gold={false} /></button>
          <button type="button" className={s.wBtn} style={{ opacity: 1 }} aria-label="Newer" disabled={i <= 0} onClick={() => setAt(i - 1)}><UIcon name="chevronRight" size={14} gold={false} /></button>
          <span className={s.rowCount}>{`${when(list[i])} · ${i + 1} of ${list.length}`}</span>
        </>}
        <span className={s.wSpace} />
        {ask}
      </div>
      {said && <p className={s.wNote} role="status">{said}</p>}
      {draw(list[i])}
    </div>
  )
}

const day = iso => (iso ? dateShort(iso) : '')
export function WeekReview({ accountId }) {
  const { reviews, isLoading, error, generate, regenerate, feedback, forget } = useJ2CoachReviews(accountId)
  const week = lastClosedWeek(todayET())
  const have = reviews.some(r => (r.week_start || r.metadata?.week_start) === week)
  return <Reads list={reviews} isLoading={isLoading} error={error} none={WORDS.weekNone} when={r => `Week of ${day(r.week_start || r.metadata?.week_start)}`}
    onWrite={have ? null : () => generate(week)} write={WORDS.writeWeek} draw={r => (
      <CompassReview key={r.id} review={r} accountId={accountId} onFeedback={v => feedback(r.id, v)}
        onRegenerate={() => regenerate(r.id).catch(() => {})} onForget={() => forget(r.id)} />
    )} />
}

export function DayRecap({ accountId }) {
  const { recaps, isLoading, error, generate, regenerate, feedback, forget } = useJ2EODRecaps(accountId)
  const today = todayET()
  const have = recaps.some(r => (r.day || r.metadata?.day) === today)
  return <Reads list={recaps} isLoading={isLoading} error={error} none={WORDS.dayNone} when={r => day(r.day || r.metadata?.day)}
    onWrite={have ? null : () => generate()} write={WORDS.writeDay} draw={r => (
      <EODRecap key={r.id} recap={r} accountId={accountId} onFeedback={v => feedback(r.id, v)}
        onRegenerate={() => regenerate(r.id).catch(() => {})} onForget={() => forget(r.id)} />
    )} />
}

// What the coach has learnt about the member, which it reads before every answer.
export function TraderProfile({ accountId }) {
  const { profile, save } = useJ2TraderProfile(accountId)
  return <TraderProfileEditor profile={profile} onSave={save} onClear={() => save('')} alone />
}
