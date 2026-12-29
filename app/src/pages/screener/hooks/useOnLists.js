// Which of the ready-made lists each stock is on, for the "Also on" line of "Why it's here". One request for the page, however
// many widgets ask: the server works it out from the lists as they are now (api/services/screener/on_lists.py) and answers for
// every stock at once, so going down a list asks nothing. While none has come the line is left out; one that fails later leaves
// the last one standing.
import useSWR from 'swr'

export const ON_LISTS_URL = '/api/screener/on-lists'
/** The ready-made scan made of this number; its card says "On 7 lists" instead of "Also on". */
export const SEVERAL_LISTS = 'starter_on_several_lists'

const fetcher = async url => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`on-lists ${r.status}`)
  return r.json()
}

export default function useOnLists(enabled = true) {
  const { data } = useSWR(enabled ? ON_LISTS_URL : null, fetcher, {
    refreshInterval: 60_000, dedupingInterval: 20_000, revalidateOnFocus: false,
    // SWR's minute stops at an answer that failed (the site restarting), for as long as the page is open: asked until one comes.
    onErrorRetry: (_error, _key, _config, ask, { retryCount }) => { setTimeout(() => ask({ retryCount }), 20_000) },
  })
  return data || null
}

/** The lists `ticker` is on, as the menu's own items, without the one that is open: [{ id, name, spec, … }]. A list this
 *  member's menu does not have is not named. */
export function listsOf(answer, ticker, starters, openId = null) {
  const menu = new Map((starters || []).filter(s => !s.hidden).map(s => [String(s.id), s]))
  return (answer?.on?.[ticker] || []).map(i => menu.get(String(answer.lists?.[i]?.id))).filter(s => s && String(s.id) !== String(openId))
}
