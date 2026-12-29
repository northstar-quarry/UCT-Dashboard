// Which of the ready-made lists each stock is on, for the "Also on" line of "Why it's here". One request for the page, however
// many widgets ask: the server works it out from the lists as they are now (api/services/screener/on_lists.py) and answers for
// every stock at once, so going down a list asks nothing. While none has come the line is left out; one that fails later leaves
// the last one standing.
import useMobileSWR from '../../../hooks/useMobileSWR'
import jsonFetcher from '../../../utils/jsonFetcher'

export const ON_LISTS_URL = '/api/screener/on-lists'
/** The ready-made scan made of this number; its card says "On 7 lists" instead of "Also on". */
export const SEVERAL_LISTS = 'starter_on_several_lists'

/** Asked every minute while prices move, every ten minutes while they do not. */
export default function useOnLists(enabled = true) {
  const { data } = useMobileSWR(enabled ? ON_LISTS_URL : null, jsonFetcher, { refreshInterval: 60_000, marketHoursOnly: true, dedupingInterval: 20_000 })
  return data || null
}

/** The lists `ticker` is on, as the menu's own items, without the one that is open: [{ id, name, spec, … }]. A list this
 *  member's menu does not have is not named. */
export function listsOf(answer, ticker, starters, openId = null) {
  const menu = new Map((starters || []).filter(s => !s.hidden).map(s => [String(s.id), s]))
  return (answer?.on?.[ticker] || []).map(i => menu.get(String(answer.lists?.[i]?.id))).filter(s => s && String(s.id) !== String(openId))
}
