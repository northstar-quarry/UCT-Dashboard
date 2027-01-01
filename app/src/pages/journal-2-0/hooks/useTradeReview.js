/**
 * Compass's review of one closed trade: the stored one, read as the trade is opened, and writing it.
 *
 * Returns: { review, reading, fresh, isLoading, error, generate, regenerate, feedback, forget }
 *   - reading: the server has not said yet whether there is one. When that read fails there is nothing to say: asking for a review
 *     answers with the stored one.
 *   - fresh: it was written just now, for the member who is waiting for it (it may be read aloud; an old one is not).
 *   - isLoading: it is being written, for the first time or again. That, and why it failed, belong to the trade: they are there again
 *     when the trade is opened again, and never under the next one.
 */
import { useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { whyNot } from '../lib/coachWords'
import { sendJson } from '../lib/sendJson'
import useOutliving from './useOutliving'

const IDLE = Object.freeze({ busy: false, error: null })
const writing = (was) => (was.busy ? was : IDLE)      // why it failed is said once
const read = async (url) => {
  const r = await fetch(url, { credentials: 'include' })
  if (!r.ok) throw Object.assign(new Error(`${r.status}`), { status: r.status })
  return r.json()
}

export default function useTradeReview(accountId, tradeId) {
  const base = accountId && tradeId ? `/api/j2/accounts/${accountId}/coach/trade-reviews` : null
  const key = base && `${base}?trade_id=${encodeURIComponent(tradeId)}`
  const { data, isLoading: reading } = useSWR(key, read, { revalidateOnFocus: false, shouldRetryOnError: false })
  const { mutate: write } = useSWRConfig()
  const [{ busy, error }, setWork] = useOutliving(`trade-review:${tradeId}`, IDLE, writing)
  const [written, setWritten] = useState(null)      // the id of the one written while this was open
  const review = data?.reviews?.[0] ?? null
  const keep = (next) => write(key, { reviews: next ? [next] : [] }, { revalidate: false })      // by address: the answer may come late

  const ask = async (path, body, sentence) => {
    if (!base) return null
    setWork({ busy: true, error: null })
    try {
      const next = await sendJson(`${base}/${path}`, 'POST', body)
      if (next?.error) throw new Error(next.error)       // answered, and it says why there is none
      await keep(next)
      setWritten(next?.id ?? null)
      setWork(IDLE)
      return next
    } catch (e) {
      console.error('Compass trade review:', e)
      setWork({ busy: false, error: whyNot(e, sentence) })
      return null
    }
  }
  const tell = async (id, path, body, then, sentence) => {
    if (!base || !id) return
    setWork((was) => ({ ...was, error: null }))
    try {
      await sendJson(`${base}/${id}/${path}`, 'POST', body)
      await then()
    } catch (e) {
      console.error('Compass trade review:', e)
      setWork((was) => ({ ...was, error: sentence }))
    }
  }

  return {
    review, reading, isLoading: busy, error,
    fresh: written !== null && written === review?.id,
    generate: () => ask('generate', { trade_id: tradeId }, "Compass couldn't review this trade. Try again."),
    regenerate: (id) => ask(`${id}/regenerate`, undefined, "Compass couldn't regenerate this review. Nothing was changed — try again."),
    feedback: (id, value) => tell(id, 'feedback', { feedback: value }, () => keep({ ...review, feedback: value }), "Couldn't save your feedback. Try again."),
    forget: (id) => tell(id, 'forget', undefined, () => keep(null), "Couldn't remove this review. Try again."),
  }
}
