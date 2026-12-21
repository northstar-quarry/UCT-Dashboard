import { useLocation } from 'react-router-dom'
import ErrorBoundary from './ErrorBoundary'
import AppErrorFallback from './AppErrorFallback'
import { recoverFromStaleChunk } from '../utils/staleChunk'

// ⭐ (2026-11-30, page switches: rig 46461779439) NO KEY: the shell under this boundary is never remounted by a navigation
// (it was keyed by the pathname, which remounted Layout, its route <Suspense> and the Charts workspace host on every switch:
// a new boundary shows its fallback even in a transition, so a page whose chunk was still loading painted an empty <main>).
// The routed PAGE is still remounted per path, below the shell's own boundary (Layout keys its <Outlet>:
// lib/routePageKey.js). A caught error still clears on any change of pathname (`resetKey`).
// `inShell`: the boundary Layout puts around the routed page inside <main> (QA pass 3 follow-up, O12), so a page that
// cannot load (offline: its chunk was never fetched) shows the fallback IN the shell and the tab bar stays; a tap on a
// tab is a new pathname, which resets the boundary and tries that page (offline: the same page again).
export default function RouteErrorBoundary({ children, inShell = false }) {
  const { pathname } = useLocation()
  return (
    <ErrorBoundary
      resetKey={pathname}
      // A deploy that lands while a tab is open deletes the chunk filenames
      // that tab still believes in, so a lazy import 404s and lands here on an
      // app that is perfectly healthy. Reload once instead of blaming the page;
      // anything else, or a second failure, shows the error as before.
      onError={recoverFromStaleChunk}
      fallback={<AppErrorFallback inShell={inShell} />}
    >
      {children}
    </ErrorBoundary>
  )
}
