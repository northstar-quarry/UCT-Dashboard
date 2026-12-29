/**
 * Journal 2.0 — per-trade rule-adherence hook (P5-A4).
 *
 * SWR over `GET /api/j2/trades/{tradeId}/adherence` (returns the stored record
 * `{tradeRef, setup, checkedRuleIds, totalRules, adherencePct, updatedAt}` or
 * null when none exists yet). `save({setup, checkedRuleIds, totalRules})` PUTs
 * to the same endpoint: on the page at once, then as the server stored it, and
 * back to the server's own when it was not saved. It answers whether it was.
 * Every tick sends the whole list, so the saves of one trade go one after the
 * other, and neither an answer nor a read that was on its way takes back a tick
 * that came after it. The last of them is told to the whole Journal: the boards count how often the rules were kept.
 *
 * Fetch is skipped entirely when `tradeId` is null (the caller passes null when
 * the adherence feature flag is off), so a hidden card never hits the network.
 */

import { useCallback } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { createLine } from '../lib/inLine'
import { invalidateJournal } from '../lib/invalidateJournal'
import { sendJson } from '../lib/sendJson'

const inLine = createLine()
const newest = new Map()      // address -> { record, was }: the last list sent to it, and what the server had before that
const laidOver = (cur, record) => ({ ...(cur || {}), ...record, adherencePct: record.totalRules > 0 ? record.checkedRuleIds.length / record.totalRules : 0 })

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useJ2Adherence(tradeId) {
  const url = tradeId
    ? `/api/j2/trades/${encodeURIComponent(tradeId)}/adherence`
    : null

  const { data, error, isLoading } = useSWR(url, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  // By address, never by useSWR's own `mutate`: that one writes to the trade on screen by then (lib/tradeSaves.js).
  const { mutate: everywhere } = useSWRConfig()

  const save = useCallback(async ({ setup, checkedRuleIds, totalRules }) => {
    if (!url) return false
    const checked = Array.isArray(checkedRuleIds) ? checkedRuleIds : []
    const total = Number.isFinite(totalRules) ? totalRules : 0
    const record = { setup: setup ?? null, checkedRuleIds: checked, totalRules: total }
    let was = newest.get(url)?.was
    everywhere(url, (cur) => {
      if (!newest.has(url)) was = cur
      return laidOver(cur, record)
    }, { revalidate: false })
    newest.set(url, { record, was })
    const last = () => newest.get(url)?.record === record && newest.delete(url)
    return inLine(url, async () => {
      try {
        const saved = await sendJson(url, 'PUT', record, { keepalive: true })
        if (last()) { everywhere(url, saved, { revalidate: false }); invalidateJournal(everywhere) }
        return true
      } catch (e) {
        console.error('[journal] the checklist of a trade was not saved', e)
        if (last()) everywhere(url, was ?? null)
        return false
      }
    })
  }, [url, everywhere])

  const onItsWay = url && newest.get(url)?.record
  return {
    adherence: onItsWay ? laidOver(data, onItsWay) : data ?? null,
    isLoading,
    error,
    save,
  }
}
