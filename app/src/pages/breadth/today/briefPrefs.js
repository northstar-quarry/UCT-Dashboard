// The Breadth summary's own settings (owner 2026-12-03: "put some settings in market brief under 3 dots for users to
// customize"), kept on this device under one exact key.
import { useCallback, useState } from 'react'

export const BRIEF_PREFS_KEY = 'uct.breadth.today.brief.v1'
export const BRIEF_DEFAULTS = Object.freeze({ chips: 4, watch: true, history: true, size: 'regular' })

export function sanitizeBriefPrefs(v) {
  const o = v && typeof v === 'object' ? v : {}
  return {
    chips: [0, 2, 4].includes(o.chips) ? o.chips : BRIEF_DEFAULTS.chips,
    watch: typeof o.watch === 'boolean' ? o.watch : BRIEF_DEFAULTS.watch,
    history: typeof o.history === 'boolean' ? o.history : BRIEF_DEFAULTS.history,
    size: o.size === 'compact' ? 'compact' : 'regular',
  }
}

export function loadBriefPrefs(storage = globalThis.localStorage) {
  try { return sanitizeBriefPrefs(JSON.parse(storage?.getItem(BRIEF_PREFS_KEY) ?? 'null')) } catch { return { ...BRIEF_DEFAULTS } }
}

export function useBriefPrefs() {
  const [prefs, setPrefs] = useState(loadBriefPrefs)
  const update = useCallback(patch => {
    setPrefs(prev => {
      const next = sanitizeBriefPrefs({ ...prev, ...patch })
      try { globalThis.localStorage?.setItem(BRIEF_PREFS_KEY, JSON.stringify(next)) } catch { /* blocked: this visit only */ }
      return next
    })
  }, [])
  return [prefs, update]
}
