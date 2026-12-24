// The member's pinned screens, one list for every place on the page that shows them: a pin made in
// one Results widget is there in the next. Kept in this browser.
import { useMemo, useSyncExternalStore } from 'react'
import { parsePref } from '../../../hooks/usePreferences'
import { migratePinned } from './screenGroups'

const PIN_KEY = 'uct.screener.pinned'
const listeners = new Set()
let unsaved = null // this visit's pins, when the browser will not store them (private mode, full)
const read = () => { if (unsaved !== null) return unsaved; try { return localStorage.getItem(PIN_KEY) } catch { return null } }
const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
function write(ids) {
  const text = JSON.stringify(ids)
  try { localStorage.setItem(PIN_KEY, text); unsaved = null } catch { unsaved = text }
  listeners.forEach(fn => fn())
}

export default function usePinnedScreens(prefs, starters) {
  const raw = useSyncExternalStore(subscribe, read)
  const pinned = useMemo(() => { try { const v = JSON.parse(raw ?? 'null'); return Array.isArray(v) ? v.map(String) : null } catch { return null } }, [raw])
  // Until the member pins something here, Pinned is migrated from the old favourites and
  // chip prefs (read only; nothing is written back to them).
  const shown = useMemo(() => pinned ?? migratePinned({
    favorites: parsePref(prefs.screener_favorite_screens, []).filter(k => typeof k === 'string' && k.startsWith('starter:')).map(k => k.slice(8)),
    chipPrefs: parsePref(prefs.screener_preset_chips, []).filter(k => typeof k === 'string'),
    starters,
  }), [pinned, prefs.screener_favorite_screens, prefs.screener_preset_chips, starters])
  const toggle = id => {
    const k = String(id)
    write(shown.includes(k) ? shown.filter(x => x !== k) : [...shown, k])
  }
  return [shown, toggle]
}
