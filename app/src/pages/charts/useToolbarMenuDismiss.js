// ⭐ (2026-12-28) THE WORKSPACE TOOLBAR'S MENUS CLOSE THE WAY A MENU DOES. Add widget, the layouts ▾, Tools and Sync
// each closed only when the pointer LEFT the menu or its button was pressed again. Escape did nothing, a click
// anywhere else did nothing, and a menu the pointer never entered (opened from the keyboard, or by a tap) stayed open
// over whatever came next, a dialog included. While one is open: Escape closes it (unless a modal layer above the page
// owns the press), and so does a press anywhere that is not the menu, a menu button (its own click decides), or the
// guide's card (the guide asks for the menu open).
import { useEffect } from 'react'
import { registerShortcuts } from '../command/shortcutRegistry'
import { modalLayerOpen } from '../../lib/topLayer'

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
    const onDown = (e) => { if (!keepsToolbarMenuOpen(e.target, menuClass)) close() }
    // Escape, through the one shortcut registry (TERM-063), as the screener's layout menu binds it: a modal layer above
    // the page (the palette, a dialog) owns the press; otherwise the menu closes and claims it (window capture), so
    // nothing else answers it. ⛔ a refused registration never takes the toolbar down (rule H14): the press-elsewhere
    // half below still closes the menu.
    const onEscape = (e) => {
      if (modalLayerOpen()) return
      e.stopPropagation()
      close()
    }
    let offKey = null
    try { offKey = registerShortcuts({ 'workspace.toolbarMenuEscape': onEscape }) } catch { offKey = null }
    // capture: a widget that stops the press from bubbling (a chart, a grid drag handle) still closes the menu
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      offKey?.()
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [open, close, menuClass])
}
