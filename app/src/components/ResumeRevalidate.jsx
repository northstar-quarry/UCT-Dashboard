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
// Quotes: the shared store (hooks/livePriceStore.js) polls at once on visibilitychange and every few seconds while
// visible, so it is not asked here (a dynamic import of it cost the Notebook first open ~400 B in Vite's preload map).

export default function ResumeRevalidate() {
  const { mutate } = useSWRConfig()
  useEffect(() => {
    if (!isMobileApp() && !touchTier()) return undefined // parity:counterpart the desktop app's return is MemberSync (lib/memberSync.js, deskVisibility); iOS and Android share this bridge onResume
    return createResumeRevalidator({ revalidate: () => mutate(isResumeKey), onResume: onAppResume })
  }, [mutate])
  return null
}
