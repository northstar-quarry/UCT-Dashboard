// How many of the member's support conversations have a reply they have not opened (2026-12-10). The Support entry in
// the sidebar and the phone menu shows it, so a reply is noticed in the app as well as by email. One SWR key, so the
// two surfaces share a single request; Support.jsx revalidates it when a thread is opened.
import useMobileSWR from './useMobileSWR'

export const SUPPORT_UNREAD_KEY = '/api/auth/tickets/unread-count'
const getCount = (url) => fetch(url).then((r) => (r.ok ? r.json() : { count: 0 }))

export default function useSupportUnread(enabled) {
  const { data } = useMobileSWR(enabled ? SUPPORT_UNREAD_KEY : null, getCount, { refreshInterval: 120_000 })
  return data?.count || 0
}
