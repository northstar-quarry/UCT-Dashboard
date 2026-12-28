// ⭐ (2026-12-28) THE WORKSPACE TOOLBAR'S MENUS CLOSE THE WAY A MENU DOES. Add widget, the layouts ▾, Tools and Sync
// each closed only when the pointer LEFT the menu or its button was pressed again. Escape did nothing, a click
// anywhere else did nothing, and a menu the pointer never entered (opened from the keyboard, or by a tap) stayed open
// over whatever came next, a dialog included. While one is open: Escape closes it, and so does a press anywhere that
// is not the menu, a menu button (its own click decides), or the guide's card (the guide asks for the menu open).
import { useEffect } from 'react'

/** Does a press on `target` leave an open toolbar menu alone? `menuClass` is the menus' (hashed) class name. */
export function keepsToolbarMenuOpen(target, menuClass) {
  if (!target || typeof target.closest !== 'function') return false
  return !!((menuClass && target.closest(`.${menuClass}`))
    || target.closest('[aria-haspopup="menu"]')
    || target.closest('[data-testid="guide-card"]'))
}

export default function useToolbarMenuDismiss(open, close, menuClass) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') close() }
    const onDown = (e) => { if (!keepsToolbarMenuOpen(e.target, menuClass)) close() }
    document.addEventListener('keydown', onKey)
    // capture: a widget that stops the press from bubbling (a chart, a grid drag handle) still closes the menu
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [open, close, menuClass])
}
