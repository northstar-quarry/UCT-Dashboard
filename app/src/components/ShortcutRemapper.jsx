// Custom chart shortcuts, app-wide (owner's pick B, 2026-12-06). When the member presses one of their own chords
// (lib/shortcutOverrides.js), the press is stopped and the command's DEFAULT key is replayed on the same element,
// so the chart's own matchers handle it exactly as if the default key had been pressed. Nothing is listened for
// when the member has no custom shortcuts; mounted through ShortcutRemapGate.jsx (lazy). Never remaps while typing in a field.
import { useEffect, useMemo } from 'react'
import { buildRemap, chordOfEvent, eventInitFor, readOverrides } from '../lib/shortcutOverrides'
import { registerShortcuts } from '../pages/command/shortcutRegistry'

const typing = (t) => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))

export function ShortcutRemap({ overrides }) {
  const remap = useMemo(() => buildRemap(overrides), [overrides])
  useEffect(() => {
    if (!remap.size) return undefined
    // Through the app's key registry (pages/command/shortcutRegistry.js, `charts.customKeys`): window, capture
    // phase, never in a text field. The two bindings answer Alt / Alt+Shift + an allowed key; only a saved chord acts.
    const replay = (e) => {
      if (e.__uctRemapped) return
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
    return registerShortcuts({ 'charts.customKeys': replay, 'charts.customKeysShift': replay })
  }, [remap])
  return null
}

/** Lazy-loaded by ShortcutRemapGate.jsx only when the member has custom keys. */
export function ShortcutRemapForPref({ raw }) {
  const overrides = useMemo(() => readOverrides(raw), [raw])
  return <ShortcutRemap overrides={overrides} />
}
