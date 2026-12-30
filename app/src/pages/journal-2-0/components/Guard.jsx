/**
 * What keeps one broken piece from taking the whole page with it (Charts does the same per widget: pages/charts/WidgetHost.jsx).
 * What throws while it draws says so where it stood; the bar, the board and every other card stay. ErrorBoundary reports what it
 * caught, and a file that a deploy replaced still reloads the page once (utils/staleChunk.js).
 *
 *   <Guard name="Recent trades" resetKey={card}>...</Guard>        a card or a page: one line in its place
 *   <WindowGuard open={which} onClose={close}>...</WindowGuard>    a window: it is closed, and a message says so
 *
 * `resetKey` / `open`: when it changes, what broke is tried again.
 */
import { useState } from 'react'
import ErrorBoundary from '../../../components/ErrorBoundary'
import { isStaleChunkError, recoverFromStaleChunk } from '../../../utils/staleChunk'
import LoadFailed from './LoadFailed'
import Toast from './Toast'

export const WINDOW_STOPPED = 'That window stopped working, so it was closed. Open it again.'
// (offline a reload would end on the browser's own page; ErrorBoundary's onError reloads once the connection is back)
const reload = () => { if (globalThis.navigator?.onLine !== false) globalThis.location.reload() }

export default function Guard({ name, resetKey, children }) {
  const [tries, setTries] = useState(0)
  return (
    <ErrorBoundary key={tries} resetKey={resetKey} onError={recoverFromStaleChunk} fallback={({ error }) => (
      isStaleChunkError(error)
        // the browser remembers a file it could not fetch: only a fresh page asks for it again
        ? <LoadFailed what={name} error={error} onRetry={reload} />
        : <LoadFailed what={name} error={error} sentence={`${name[0].toUpperCase()}${name.slice(1)} stopped working.`} onRetry={() => setTries((n) => n + 1)} />
    )}>
      {children}
    </ErrorBoundary>
  )
}

export function WindowGuard({ open, onClose, children }) {
  const [said, setSaid] = useState('')
  const failed = (error) => {
    if (!recoverFromStaleChunk(error)) setSaid(WINDOW_STOPPED)
    onClose()
  }
  return (
    <>
      <ErrorBoundary resetKey={open} onError={failed} fallback={() => null}>{children}</ErrorBoundary>
      <Toast message={said} tone="error" onDismiss={() => setSaid('')} />
    </>
  )
}
