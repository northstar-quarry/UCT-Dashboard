// Full-page fallback UI rendered when the app-level ErrorBoundary catches
// a render error in any routed page. Designed to be informative without
// leaking error.message (which can contain user data).
//
// In dev (import.meta.env.DEV) we show the full stack so the engineer
// can debug; in prod we show only error.name to give support tickets
// a usable identifier without spilling sensitive data.

import { useEffect, useState } from 'react'
import UIcon from './ui/UIcon'

const online = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)

export default function AppErrorFallback({ error, inShell = false }) {
  const isDev = import.meta.env.DEV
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

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      // inShell: inside Layout's <main>, under the top bar and above the tab bar, so it never covers them
      minHeight: inShell ? '60vh' : '100vh',
      // inShell: the page's own background shows through (no darker box ending at 60vh)
      background: inShell ? 'transparent' : '#0e0f0d',
      color: '#e5e1d3',
      fontFamily: 'Inter, system-ui, sans-serif',
      padding: '24px',
      textAlign: 'center',
    }}>
      <div style={{ fontSize: '48px', marginBottom: '16px' }}><UIcon name="warning" size={48} /></div>
      <h1 style={{ fontSize: '20px', fontWeight: 600, margin: '0 0 8px', letterSpacing: '0.5px' }}>
        {isOffline ? 'You are offline' : 'Something went wrong on this page'}
      </h1>
      {isOffline ? (
        <p role="status" style={{ fontSize: '13px', color: '#a8a290', margin: '0 0 24px', maxWidth: '480px' }}>
          This page needs a connection to open. It opens by itself when you are back online.
        </p>
      ) : (
        <p style={{ fontSize: '13px', color: '#a8a290', margin: '0 0 24px', maxWidth: '480px' }}>
          Error type: <code style={{ background: '#1a1b18', padding: '2px 6px', borderRadius: '3px' }}>{errorName}</code>
        </p>
      )}
      <div style={{ display: 'flex', gap: '12px' }}>
        <button
          onClick={reload}
          style={{
            background: '#c9a84c',
            color: '#0e0f0d',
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
        <button
          onClick={goHome}
          style={{
            background: 'transparent',
            color: '#e5e1d3',
            border: '1px solid #3a3a36',
            padding: '10px 20px',
            minHeight: '44px',
            borderRadius: '4px',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
            letterSpacing: '0.3px',
          }}
        >
          Back to dashboard
        </button>
      </div>
      {isDev && error?.stack && (
        <pre style={{
          marginTop: '32px',
          padding: '16px',
          background: '#1a1b18',
          color: '#a8a290',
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
