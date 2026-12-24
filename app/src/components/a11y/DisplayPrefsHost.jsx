// app/src/components/a11y/DisplayPrefsHost.jsx
//
// Applies the signed-in member's display preferences to <html> on every page: the up/down colours
// (lib/displayPrefs.js) and privacy mode (lib/privacyMode.js). Mounted once by App.jsx, lazily, so the entry bundle
// carries only its import line. Renders nothing.
//
// Signed out, or another member signing in: both attributes are removed first, so one member's choice never paints
// the next member's screen.
//
// ⛔ PRIVACY WAITS FOR THE ACCOUNT'S ANSWER. While the preferences load, `privacy_mode` reads as unset, and applying
// that would UNMASK a page index.html masked from this device's copy: the balance would flash. So privacy is applied
// (and the device copy rewritten) only once the preferences have loaded.

import { useEffect } from 'react'
import { useAuth } from '../../context/AuthContext'
import usePreferences from '../../hooks/usePreferences'
import { applyUpDown } from '../../lib/displayPrefs'
import { PRIVACY_PREF, applyPrivacy, cachePrivacy, privacyOn } from '../../lib/privacyMode'

// every preference key this host's render reads
export const DISPLAY_PREF_KEYS = ['updown_colors', PRIVACY_PREF]

const root = () => (typeof document !== 'undefined' ? document.documentElement : null)

function ForMember() {
  const { prefs, loading } = usePreferences(true, { keys: DISPLAY_PREF_KEYS })
  const upDown = prefs?.updown_colors
  const privacy = prefs?.[PRIVACY_PREF]
  useEffect(() => { applyUpDown(root(), upDown) }, [upDown])
  useEffect(() => {
    if (loading) return
    const on = privacyOn(privacy)
    applyPrivacy(root(), on)
    cachePrivacy(on)
  }, [privacy, loading])
  useEffect(() => () => { applyUpDown(root(), null); applyPrivacy(root(), false) }, [])
  return null
}

export default function DisplayPrefsHost() {
  const { loading, user } = useAuth()
  const signedOut = !loading && !user
  // a visitor's page has no member money; take off a mask index.html put on from this device's copy
  useEffect(() => { if (signedOut) applyPrivacy(root(), false) }, [signedOut])
  if (loading || !user) return null
  return <ForMember key={user.id ?? user.email ?? 'member'} />
}
