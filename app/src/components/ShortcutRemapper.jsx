// Custom chart shortcuts, app-wide (owner's pick B, 2026-12-06). When the member presses one of their own chords
// (lib/shortcutOverrides.js), the press is stopped and the command's DEFAULT key is replayed on the same element,
// so the chart's own matchers handle it exactly as if the default key had been pressed. Nothing is listened for
// when the member has no custom shortcuts. Never remaps while typing in a field.
import { useEffect, useMemo } from 'react'
import { useAuth } from '../context/AuthContext'
import usePreferences from '../hooks/usePreferences'
import { buildRemap, chordOfEvent, eventInitFor, readOverrides } from '../lib/shortcutOverrides'

const typing = (t) => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))

export function ShortcutRemap({ overrides }) {
  const remap = useMemo(() => buildRemap(overrides), [overrides])
  useEffect(() => {
    if (!remap.size) return undefined
    const onKey = (e) => {
      if (!e.isTrusted && e.__uctRemapped) return
      if (typing(e.target)) return
      if (document.body?.dataset?.uctShortcutCapture) return   // Settings is recording a new key
      const chord = chordOfEvent(e)
      const target = chord && remap.get(chord)
      if (!target) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const ev = new KeyboardEvent('keydown', eventInitFor(target))
      ev.__uctRemapped = true
      ;(e.target || document).dispatchEvent(ev)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [remap])
  return null
}

function ShortcutRemapForMember() {
  const { prefs } = usePreferences()
  const overrides = useMemo(() => readOverrides(prefs?.shortcut_overrides), [prefs?.shortcut_overrides])
  return <ShortcutRemap overrides={overrides} />
}

/** Mounted once at the app root; reads preferences only for a signed-in member (see GlobalVoiceGate in App.jsx). */
export default function ShortcutRemapper() {
  const { loading, user } = useAuth()
  if (loading || !user) return null
  return <ShortcutRemapForMember />
}
