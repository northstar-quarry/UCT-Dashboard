/**
 * Today after the close: the recap Compass wrote of the day, or the button that asks for one, and the way to the day's own page.
 *
 * Props:
 *   account   the selected account (concrete, non-null)
 *   overview  coach overview payload (today.date)
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import useJ2EODRecaps from '../../hooks/useJ2EODRecaps'
import EODRecap from '../../components/EODRecap'
import LoadFailed from '../../components/LoadFailed'
import { todayET } from '../../lib/calendar'
import p from '../../components/pageParts.module.css'
import s from './leads.module.css'

// Why there is no recap: Compass is switched off for the account, today's share of it is used up, or it did not work.
const NOT_WRITTEN = {
  403: 'Compass is turned off for this account. Turn it on in Account settings.',
  429: 'You have used today’s recaps. There are more after midnight, New York time.',
}

export default function TodayPostCloseLead({ account, overview }) {
  const { recaps, isLoading, error, refresh, generate, regenerate, feedback, forget } = useJ2EODRecaps(account?.id)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState(null)      // { words, wrong }
  const today = overview?.today?.date || todayET()
  const recap = recaps.find((r) => (r.day || r.metadata?.day) === today)

  const write = async () => {
    setSaid(null)
    setBusy(true)
    try {
      const out = await generate()
      if (out?.skipped) setSaid({ words: 'There is nothing to recap: you closed no trade today and hold no position.' })
    } catch (e) {
      console.error('Failed to generate EOD recap:', e)
      setSaid({ wrong: true, words: NOT_WRITTEN[e?.status] || 'Couldn’t write today’s recap. Try again.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={p.card} data-testid="today-postclose" aria-label="End-of-day recap">
      <div className={s.head}>
        <h2 className={p.title}>Today’s recap</h2>
        <div className={p.btns}>
          <Link to={`/journal-2-0/calendar/${today}`} state={{ from: '/journal' }} className={p.btn}>Write today’s notes</Link>
          {!recap && !error && <button type="button" className={`${p.btn} ${s.main}`} onClick={write} disabled={busy || isLoading}>{busy ? 'Writing…' : 'Generate today’s recap'}</button>}
        </div>
      </div>
      {recap ? (
        <EODRecap recap={recap} accountId={account?.id} onFeedback={(v) => feedback(recap.id, v)}
          onRegenerate={() => regenerate(recap.id)} onForget={() => forget(recap.id)} />
      ) : error ? <LoadFailed compact what="today’s recap" error={error} onRetry={refresh} /> : (
        <p className={p.quiet}>{isLoading ? 'Loading today’s recap…' : 'Compass can write up what you traded today and what stood out.'}</p>
      )}
      {said && <p role={said.wrong ? 'alert' : 'status'} className={said.wrong ? p.wrong : p.quiet}>{said.words}</p>}
    </section>
  )
}
