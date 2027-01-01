/**
 * One option trade by its id, whichever account it is in (the lists are of the selected account).
 *   strategy   the trade as the server sends it, or null
 *   gone       there is none with this id (any more)
 *   error      it could not be read; `retry` asks again
 * No id: nothing is asked for.
 */
import useMobileSWR from '../../../hooks/useMobileSWR'

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const ONCE = { refreshInterval: 0, revalidateOnFocus: false, shouldRetryOnError: false }

export default function useJ2OptionStrategy(id) {
  const { data, error, mutate } = useMobileSWR(id ? `/api/j2/options/${encodeURIComponent(id)}` : null, fetcher, ONCE)
  const gone = Boolean(id) && (error?.message === '404' || (data !== undefined && !data?.id))
  return { strategy: data?.id ? data : null, gone, error: gone ? null : error, retry: () => mutate() }
}
