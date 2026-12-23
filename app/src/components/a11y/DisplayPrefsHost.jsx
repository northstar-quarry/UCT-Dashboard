// app/src/components/a11y/DisplayPrefsHost.jsx
//
// Applies the signed-in member's display preferences to <html> on every page (lib/displayPrefs.js). Mounted once by
// App.jsx, lazily, so the entry bundle carries only its import line. Renders nothing.
//
// Signed out, or another member signing in: the attribute is removed first, so one member's choice never paints the
// next member's screen.

import { useEffect } from 'react'
import { useAuth } from '../../context/AuthContext'
import usePreferences from '../../hooks/usePreferences'
import { applyUpDown } from '../../lib/displayPrefs'

// every preference key this host's render reads
export const DISPLAY_PREF_KEYS = ['updown_colors']

function ForMember() {
  const { prefs } = usePreferences(true, { keys: DISPLAY_PREF_KEYS })
  const upDown = prefs?.updown_colors
  useEffect(() => {
    const el = typeof document !== 'undefined' ? document.documentElement : null
    applyUpDown(el, upDown)
  }, [upDown])
  useEffect(() => () => { applyUpDown(typeof document !== 'undefined' ? document.documentElement : null, null) }, [])
  return null
}

export default function DisplayPrefsHost() {
  const { loading, user } = useAuth()
  if (loading || !user) return null
  return <ForMember key={user.id ?? user.email ?? 'member'} />
}
