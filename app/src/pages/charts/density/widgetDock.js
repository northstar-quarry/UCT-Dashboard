// Widget Settings window — the dock (spike, 2026-12-07).
//
// The window does not re-implement any widget's settings. It shows each widget's OWN ⚙ panel,
// docked into the window: the widget renders its panel as it always has, and the panel's
// placement hook (useWidgetMenuPlacement) puts it over the window's settings column instead of
// beside the widget. Same rows, same handlers, same saved values; the board updates live.
//
//   WidgetDockContext  — provided by ChartsWorkspace: { open(id|null), dockedId, slotRef }
//   WidgetIdContext    — provided by WidgetHost around the SHOWN tab's body: the slot's id
//                        (null for previews and hidden tabs, so they never dock)
import { createContext, useCallback, useContext, useState } from 'react'

export const WidgetDockContext = createContext(null)
export const WidgetIdContext = createContext(null)

/** The dock slot's element when THIS widget's settings are docked into the window, else null. */
export function useDockSlot() {
  const dock = useContext(WidgetDockContext)
  const id = useContext(WidgetIdContext)
  if (!dock || !id || dock.dockedId !== id) return null
  return dock.slotEl || null
}

/**
 * Drop-in for a widget's `useState(false)` settings-open state.
 * - Docked in the window → reads as open (the panel renders, docked).
 * - Opening it (the ⚙) on the board → opens the Widget Settings window on this widget.
 * - Off the board (no window: pop-outs, tests) → plain local state, exactly as before.
 */
export function useDockedSettingsState() {
  const [raw, setRaw] = useState(false)
  const dock = useContext(WidgetDockContext)
  const id = useContext(WidgetIdContext)
  const docked = !!(dock && id && dock.dockedId === id)
  const set = useCallback((v) => {
    if (dock && id) {
      const next = typeof v === 'function' ? v(docked) : v
      if (next) dock.open(id)
      return
    }
    setRaw(v)
  }, [dock, id, docked])
  return [docked || raw, set]
}

/** For a widget's ⚙ panel: docked = drawn inside the Widget settings window's settings column
 *  (portalled into it, in the flow, no floating position), else portalled to <body> as before. */
export function useDockedPanel() {
  const slot = useDockSlot()
  const dock = useContext(WidgetDockContext)
  const id = useContext(WidgetIdContext)
  // Docked, the reset button names what it resets: "Reset Theme Tracker" when every widget of
  // the type shares one set of settings, else "Reset this widget".
  const resetLabel = slot ? (dock.resetLabelOf?.(id) || 'Reset this widget') : 'Reset'
  return { docked: !!slot, resetLabel, portalTarget: slot || (typeof document !== 'undefined' ? document.body : null) }
}
