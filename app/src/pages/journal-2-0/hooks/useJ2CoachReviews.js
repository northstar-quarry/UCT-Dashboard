/**
 * SWR hook for Compass weekly reviews per account.
 * Exposes: list, generate, regenerate, feedback, forget.
 */

import useSWR from 'swr'
import { sendJson } from '../lib/sendJson'
import { compassScope } from './compassScope'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useJ2CoachReviews(accountId) {
  const scope = compassScope(accountId)
  const url = `/api/j2/accounts/${scope}/coach/weekly-reviews`
  const { data, error, isLoading, mutate } = useSWR(url, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const base = url

  return {
    reviews: data?.reviews ?? [],
    isLoading,
    error,
    refresh: () => mutate(),
    generate: async (weekStart) => {
      const out = await sendJson(`${base}/generate`, 'POST', weekStart ? { weekStart } : undefined)
      await mutate()
      return out
    },
    regenerate: async (reviewId) => {
      const out = await sendJson(`${base}/${reviewId}/regenerate`)
      await mutate()
      return out
    },
    feedback: async (reviewId, value) => {
      await sendJson(`${base}/${reviewId}/feedback`, 'POST', { feedback: value })
      await mutate()
    },
    forget: async (reviewId) => {
      await sendJson(`${base}/${reviewId}/forget`)
      await mutate()
    },
  }
}
