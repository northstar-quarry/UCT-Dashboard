// One alert row's headline for every alert list, with a member's own formula NAMED (components/chart/alertLabel.js)
// instead of its `u_…` address.
//
// ⛔ READS, NEVER FETCHES. The names come from the definitions list the CHART already loaded this session (SWR's cache
// under `useUserDefinitions`' key, read here with no fetcher, so no request is made). Importing that hook would pull
// the chart engine's modules into every alert list's chunk, and fetching would add a request to screens whose rail
// says they make exactly one (IndicatorAlertManager.test.jsx). Not loaded yet: "Custom indicator", never the id.
import { useCallback } from 'react'
import useSWR from 'swr'
import { friendlyIndicatorLabel, headline, isUserAddressLabel } from '../components/chart/alertLabel'

// = hooks/useUserDefinitions.js USER_DEFINITIONS_KEY (railed equal: hooks/useAlertHeadline.test.jsx)
export const DEFINITIONS_CACHE_KEY = '/api/user-definitions'

/** `(alert) => string`: the alert manager's `headline`, with a user address replaced by the formula's name. */
export default function useAlertHeadline() {
  const { data } = useSWR(DEFINITIONS_CACHE_KEY, null, { revalidateOnMount: false, revalidateOnFocus: false, revalidateOnReconnect: false })
  const rows = Array.isArray(data) ? data : null
  return useCallback((a) => {
    const label = a && (a.instance_label || a.indicator)
    if (!isUserAddressLabel(label)) return headline(a)
    return headline({ ...a, instance_label: friendlyIndicatorLabel(label, rows) })
  }, [rows])
}
