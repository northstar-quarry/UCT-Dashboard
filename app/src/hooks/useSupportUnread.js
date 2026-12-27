// How many of the member's support conversations have a reply they have not opened (2026-12-10). The Support entry in
// the sidebar and the phone menu shows it, so a reply is noticed in the app as well as by email. One SWR key, so
// every surface that shows it (the sidebar, the phone menu, the phone top bar) shares a single request and a single
// cached answer; Support.jsx revalidates it when a thread is opened.
import useMobileSWR from './useMobileSWR'

export const SUPPORT_UNREAD_KEY = '/api/auth/tickets/unread-count'
const getCount = (url) => fetch(url).then((r) => (r.ok ? r.json() : { count: 0 }))

export default function useSupportUnread(enabled) {
  const { data } = useMobileSWR(enabled ? SUPPORT_UNREAD_KEY : null, getCount, { refreshInterval: 120_000 })
  return data?.count || 0
}

/** "1 new reply", "3 new replies"; '' when nothing is unread. */
export function newReplyWords(count) {
  const n = Math.floor(Number(count)) || 0
  return n > 0 ? `${n} new ${n === 1 ? 'reply' : 'replies'}` : ''
}

/** A control's accessible name with the unread count after it ("Support, 1 new reply"); the bare name for none. */
export function withNewReplies(name, count) {
  const words = newReplyWords(count)
  return words ? `${name}, ${words}` : name
}

// A sign-out on ANY page forgets the half-written words the Support page keeps on this device
// (pages/support/supportDrafts.js). That module is in the page's lazy chunk and hears a sign-out only once it has
// loaded; this file is loaded with the app's own menu, so the store's name and the event are spelled here too, in a
// few bytes, instead of pulling the store into the first load. useSupportUnread.test.jsx holds both equal to the
// store's own.
export const SUPPORT_DRAFTS_STORE_NAME = 'uct.support.drafts.v1'
// The same for the owner's half-written replies in the Support inbox (components/admin/supportDrafts.js, in the
// Admin page's lazy chunk): a sign-out on a page that never opened Admin drops them too.
export const ADMIN_SUPPORT_DRAFTS_STORE_NAME = 'uct.admin.supportDrafts.v1'
export const SIGNED_OUT_EVENT = 'uct:signed-out'
if (typeof window !== 'undefined') {
  window.addEventListener(SIGNED_OUT_EVENT, () => {
    try { localStorage.removeItem(SUPPORT_DRAFTS_STORE_NAME) } catch { /* storage blocked: nothing was kept either */ }
    try { localStorage.removeItem(ADMIN_SUPPORT_DRAFTS_STORE_NAME) } catch { /* the same */ }
  })
}
