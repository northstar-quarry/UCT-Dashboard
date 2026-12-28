/**
 * What there is to look at, over the open positions: one line ("4 things to look at") that opens to a row each; one thing
 * alone is the line itself. A reminder can be put off for an hour (nudges.js), the broker's trades without a setup can be
 * closed until the page is opened again.
 */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import UIcon from '../../../components/ui/UIcon'
import { nudgeItems, readSnoozed, reviewWords, snooze } from './nudges'
import p from './pageParts.module.css'
import s from './NudgesBanner.module.css'

const CLOSED_TRADES = '/journal/trades?seg=closed'
const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : { total: 0 }))

export default function NudgesBanner({ accountId, state }) {
  const navigate = useNavigate()
  const [snoozed, setSnoozed] = useState(() => readSnoozed(accountId))
  const [open, setOpen] = useState(false)
  const [reviewClosed, setReviewClosed] = useState(false)
  const { data } = useSWR('/api/j2/broker/unreviewed', fetcher, { refreshInterval: 60_000, revalidateOnFocus: false, shouldRetryOnError: false })
  const review = reviewClosed ? 0 : data?.total ?? 0

  useEffect(() => { setSnoozed(readSnoozed(accountId)) }, [accountId])

  const items = useMemo(() => {
    const out = nudgeItems(state, snoozed)
    if (review > 0) out.push({ key: 'review', sev: 'warning', icon: 'edit', message: reviewWords(review) })
    return out
  }, [state, snoozed, review])
  if (items.length === 0) return null

  const many = items.length > 1
  return (
    <div className={s.box} role="region" aria-label="Things to look at">
      {many && (
        <button type="button" className={s.head} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <UIcon name="chevronRight" size={13} gold={false} />
          <span className={s.count}>{items.length} things to look at</span>
          {!open && <span className={s.first}>{items[0].message}</span>}
        </button>
      )}
      {(open || !many) && (
        <ul className={s.list}>
          {items.map((n) => (
            <li key={n.key} className={s.row} data-sev={n.sev}>
              <UIcon name={n.icon} size={14} gold={false} />
              <span className={s.words}>{n.message}</span>
              {n.key === 'review' ? (
                <>
                  <button type="button" className={p.btn} onClick={() => navigate(CLOSED_TRADES)}>Add setups</button>
                  <button type="button" className={s.close} aria-label="Dismiss" title="Dismiss" onClick={() => setReviewClosed(true)}><UIcon name="x" size={13} gold={false} /></button>
                </>
              ) : (
                <button type="button" className={p.btn} aria-label={n.snoozeName} title="It comes back in an hour" onClick={() => setSnoozed(snooze(accountId, n.key, snoozed))}>Snooze 1 hour</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
