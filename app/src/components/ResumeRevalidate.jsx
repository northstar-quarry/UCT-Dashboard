// app/src/components/ResumeRevalidate.jsx — the return-to-the-app refresh (lib/resumeRevalidate.js), on the touch tier and
// inside the phone app. Rides the lazy MemberSync leaf (signed in only), so the entry pays nothing; renders nothing.
//
// A desktop browser is left out on purpose: there a window regains focus all day, and focus revalidation is off app-wide
// for exactly that storm (App.jsx SWR_CONFIG). The desktop app has its own return path (MemberSync, deskVisibility).
import { useEffect } from 'react'
import { useSWRConfig } from 'swr'
import { createResumeRevalidator, isResumeKey } from '../lib/resumeRevalidate'
import { isMobileApp, onAppResume } from '../lib/nativeBridge'
import { MQ } from '../styles/breakpoints'

const touchTier = () => { try { return window.matchMedia(MQ.touchDown).matches } catch { return false } }
// The shared quote store polls on visibilitychange by itself; a native resume alone may not fire one, so ask it. A
// dynamic import: the store is already loaded wherever quotes are on screen, and nothing is fetched for it here.
const pollQuotes = () => { import('../hooks/livePriceStore').then((m) => m.pollNow()).catch(() => {}) }

export default function ResumeRevalidate() {
  const { mutate } = useSWRConfig()
  useEffect(() => {
    if (!isMobileApp() && !touchTier()) return undefined
    return createResumeRevalidator({ revalidate: () => mutate(isResumeKey), pollQuotes, onResume: onAppResume })
  }, [mutate])
  return null
}
