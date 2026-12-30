// Full-page fallback UI rendered when the app-level ErrorBoundary catches
// a render error in any routed page. Designed to be informative without
// leaking error.message (which can contain user data).
//
// In dev (import.meta.env.DEV) we show the full stack so the engineer
// can debug; in prod we show only error.name to give support tickets
// a usable identifier without spilling sensitive data.

// "Report this" (Help, Release 2): the report panel over this screen, with the crash marked on the report. Inside the
// shell the Help host opens it. When the whole app has fallen there is no host, so this screen loads the panel's
// chunk itself (it needs no router and no session hook); if that chunk cannot load either, a plain link to the
// Support page. The panel's words live in its own chunk: the three strings here are this screen's own.

import { Suspense, useEffect, useRef, useState } from 'react'
import UIcon from './ui/UIcon'
import { feedbackMenuMounted, openReport } from './feedbackDoor'
import { DoorBody, DoorBoundary, lazyDoor } from './lazyDoor'

const reportDoor = lazyDoor(() => import('./help/ReportPanel'))
const CRASH = { crash: true }
const REPORT_LABEL = 'Report this'
const REPORT_LINK_LABEL = 'Report this on the Support page'
const REPORT_LINK_HREF = '/support?view=new'
// The link that stands in when the panel cannot load takes focus as it appears (a stable ref: once, on mount).
const focusLink = (el) => { el?.focus() }

// Inside the shell the page's own background shows through, so the words are the page's too: until 2026-12-28 they were
// cream on white in every light theme. The whole-app screen keeps a dark page and inks of its own: the stylesheet that
// names the theme's colours may be the very thing that did not load.
const OWN = { page: '#0e0f0d', text: '#e5e1d3', quiet: '#a8a290', chip: '#1a1b18', edge: '#3a3a36', gold: '#c9a84c', onGold: '#0e0f0d' }
const SHELL = { page: 'transparent', text: 'var(--text-bright)', quiet: 'var(--text-muted)', chip: 'var(--bg-elevated)', edge: 'var(--border-accent)', gold: 'var(--ut-gold)', onGold: 'var(--bg)' }

const quietButton = (c) => ({
  background: 'transparent',
  color: c.text,
  border: `1px solid ${c.edge}`,
  padding: '10px 20px',
  minHeight: '44px',
  borderRadius: '4px',
  fontSize: '13px',
  fontWeight: 600,
  cursor: 'pointer',
  letterSpacing: '0.3px',
})

const online = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)

export default function AppErrorFallback({ error, inShell = false }) {
  const isDev = import.meta.env.DEV
  const c = inShell ? SHELL : OWN
  const errorName = error?.name || 'Error'
  // QA pass 3 (2026-12-21): offline, a page that was never opened cannot load its code. That is no error of the page:
  // say so, and the page opens by itself when the connection is back (utils/staleChunk.js reloads on 'online').
  const [isOffline, setOffline] = useState(() => !online())
  useEffect(() => {
    const sync = () => setOffline(!online())
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync) }
  }, [])

  const goHome = () => { window.location.href = '/charts' }
  const reload = () => { window.location.reload() }

  // null: closed. Otherwise { n, returnTo }: the nth press (each one is a fresh try at the panel's chunk) and its button.
  const [reporting, setReporting] = useState(null)
  const presses = useRef(0)
  const report = (e) => {
    const returnTo = e.currentTarget
    if (feedbackMenuMounted()) {
      openReport({ kind: 'problem', context: CRASH, returnTo })
      return
    }
    reportDoor.reset()
    presses.current += 1
    setReporting({ n: presses.current, returnTo })
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      // inShell: inside Layout's <main>, under the top bar and above the tab bar, so it never covers them
      minHeight: inShell ? '60vh' : '100vh',
      // inShell: the page's own background shows through (no darker box ending at 60vh)
      background: c.page,
      color: c.text,
      fontFamily: 'Inter, system-ui, sans-serif',
      padding: '24px',
      textAlign: 'center',
    }}>
      <div style={{ fontSize: '48px', marginBottom: '16px' }}><UIcon name="warning" size={48} /></div>
      <h1 style={{ fontSize: '20px', fontWeight: 600, margin: '0 0 8px', letterSpacing: '0.5px' }}>
        {isOffline ? 'You are offline' : 'Something went wrong on this page'}
      </h1>
      {isOffline ? (
        <p role="status" style={{ fontSize: '13px', color: c.quiet, margin: '0 0 24px', maxWidth: '480px' }}>
          This page needs a connection to open. It opens by itself when you are back online.
        </p>
      ) : (
        <p style={{ fontSize: '13px', color: c.quiet, margin: '0 0 24px', maxWidth: '480px' }}>
          Error type: <code style={{ background: c.chip, padding: '2px 6px', borderRadius: '3px' }}>{errorName}</code>
        </p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '12px' }}>
        <button
          onClick={reload}
          style={{
            background: c.gold,
            color: c.onGold,
            border: 'none',
            padding: '10px 20px',
            minHeight: '44px',
            borderRadius: '4px',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
            letterSpacing: '0.3px',
          }}
        >
          {isOffline ? 'Try again' : 'Reload page'}
        </button>
        <button onClick={goHome} style={quietButton(c)}>
          Back to dashboard
        </button>
        <button type="button" onClick={report} style={quietButton(c)}>
          {REPORT_LABEL}
        </button>
      </div>
      {reporting && (
        <DoorBoundary key={reporting.n} door={reportDoor}
          fallback={() => (
            <div role="status">
              <a ref={focusLink} href={REPORT_LINK_HREF} data-report-fallback=""
                style={{ display: 'inline-flex', alignItems: 'center', minHeight: '44px', marginTop: '12px', fontSize: '13px', color: c.text }}>
                {REPORT_LINK_LABEL}
              </a>
            </div>
          )}>
          <Suspense fallback={null}>
            <DoorBody door={reportDoor} standalone kind="problem" context={CRASH} returnTo={reporting.returnTo}
              onClose={() => setReporting(null)} />
          </Suspense>
        </DoorBoundary>
      )}
      {isDev && error?.stack && (
        <pre style={{
          marginTop: '32px',
          padding: '16px',
          background: c.chip,
          color: c.quiet,
          fontSize: '11px',
          fontFamily: 'var(--font-mono)',
          maxWidth: '90vw',
          overflow: 'auto',
          textAlign: 'left',
          borderRadius: '4px',
        }}>
          {error.stack}
        </pre>
      )}
    </div>
  )
}
