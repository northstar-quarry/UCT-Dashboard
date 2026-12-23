// "Show on my widget" (uct-ios lane WG, bridge v12 `widget-config`): inside the iOS / Android app only, a list's menu
// marks which of the member's lists the Home Screen watchlist widget shows when that widget has no list of its own
// (iOS 17 "Edit Widget" and Android's configuration screen can still pick one per widget). The current one carries a
// check; "Follow default" hands the choice back to the server's default (Flagged, else the most recently edited list).
//
// Lazy-loaded from the list menu (pages/Watchlists.jsx) and only when hasNativeCapability('widget-config'), so a browser
// and the desktop app never fetch this chunk. No credential crosses the bridge: the app reads the quotes itself with its
// own scoped token; the page only says which list (the website's own watchlist id).
import React, { useEffect, useState } from 'react'
import { getWidgetConfig, hasNativeCapability, setWidgetDefaultList } from '../../lib/nativeBridge'
import { showAppToast } from '../../lib/appToast'

const LIST_ID = /^[A-Za-z0-9_-]{1,64}$/

function normalize(r) {
  const d = r && r.defaultList
  const defaultList = d && typeof d.id === 'string' && LIST_ID.test(d.id)
    ? { id: d.id, name: typeof d.name === 'string' ? d.name : '' } : null
  const placed = r && Number.isInteger(r.placed) && r.placed >= 0 ? r.placed : null
  return { defaultList, placed }
}

// The page calls Flagged 'flagged'; the widget (and the server) know it by its row id.
async function flaggedRowId() {
  try {
    const r = await fetch('/api/watchlists/flagged', { credentials: 'same-origin' })
    if (!r.ok) return null
    const body = await r.json()
    const id = body && body.id != null ? String(body.id) : ''
    return LIST_ID.test(id) ? id : null
  } catch {
    return null
  }
}

/**
 * @param {{ listId: string, listName: string, itemClassName?: string, onDone?: () => void }} props
 *   listId: the website's watchlist id, or 'flagged'. onDone closes the menu after a choice.
 */
export default function WidgetListChoice({ listId, listName, itemClassName, onDone }) {
  const [state, setState] = useState(null) // { id, config } once both are known
  const can = hasNativeCapability('widget-config')

  useEffect(() => {
    if (!can) return undefined
    let live = true
    const idP = listId === 'flagged' ? flaggedRowId() : Promise.resolve(LIST_ID.test(String(listId)) ? String(listId) : null)
    Promise.all([idP, getWidgetConfig()]).then(([id, cfg]) => {
      if (live && id) setState({ id, config: normalize(cfg) })
    })
    return () => { live = false }
  }, [can, listId])

  if (!can || !state) return null
  const name = String(listName || '').trim() || 'This list'
  const current = state.config.defaultList
  const isCurrent = !!current && current.id === state.id

  const choose = async () => {
    if (isCurrent) { onDone?.(); return }
    const ok = await setWidgetDefaultList({ id: state.id, name })
    onDone?.()
    if (!ok) { showAppToast("Your widget didn't change. Try again."); return }
    showAppToast(state.config.placed === 0
      ? `${name} will show on your widget. Add the UCT widget from your Home Screen.`
      : `${name} is on your widget.`)
  }
  const follow = async () => {
    const ok = await setWidgetDefaultList(null)
    onDone?.()
    showAppToast(ok ? "Your widget shows Today's list." : "Your widget didn't change. Try again.")
  }

  return (
    <>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={isCurrent}
        className={itemClassName}
        data-testid="widget-list-choice"
        onClick={choose}
      >{isCurrent ? '\u2713 On my widget' : 'Show on my widget'}</button>
      {current && (
        <button type="button" className={itemClassName} data-testid="widget-list-follow-default" onClick={follow}>
          Follow default
        </button>
      )}
    </>
  )
}
