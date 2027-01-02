/**
 * SWR hook for Compass EOD recaps per account.
 * Exposes: list, generate, regenerate, feedback, forget, markViewed.
 */

import useSWR from 'swr'
import { sendJson } from '../lib/sendJson'
import { compassScope } from './compassScope'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useJ2EODRecaps(accountId) {
  const scope = compassScope(accountId)
  const url = `/api/j2/accounts/${scope}/coach/eod-recaps`
  const { data, error, isLoading, mutate } = useSWR(url, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const base = url

  return {
    recaps: data?.recaps ?? [],
    isLoading,
    error,
    refresh: () => mutate(),
    generate: async (day) => {
      const out = await sendJson(`${base}/generate`, 'POST', day ? { day } : undefined)
      await mutate()
      return out
    },
    regenerate: async (recapId) => {
      const out = await sendJson(`${base}/${recapId}/regenerate`)
      await mutate()
      return out
    },
    feedback: async (recapId, value) => {
      await sendJson(`${base}/${recapId}/feedback`, 'POST', { feedback: value })
      await mutate()
    },
    forget: async (recapId) => {
      await sendJson(`${base}/${recapId}/forget`)
      await mutate()
    },
    markViewed: async (recapId) => {
      await sendJson(`${base}/${recapId}/viewed`)
      await mutate()
    },
  }
}
