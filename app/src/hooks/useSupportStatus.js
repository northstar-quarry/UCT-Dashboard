// The public service status (GET /api/support/status): which parts are working, and the one-line notice the owner
// can post for members ("Charts are slow right now. We are on it."). Asked for only while something that shows it
// is open (the Help menu, the report panel, the Support page), and shared between them: one SWR key, one request.
import useMobileSWR from './useMobileSWR'

export const SUPPORT_STATUS_KEY = '/api/support/status'
const getStatus = (url) => fetch(url).then((r) => (r.ok ? r.json() : null))

/** The status body ({ status, components, notice }), or null while it is unknown. */
export default function useSupportStatus(enabled) {
  const { data } = useMobileSWR(enabled ? SUPPORT_STATUS_KEY : null, getStatus, { refreshInterval: 120_000 })
  return data || null
}
