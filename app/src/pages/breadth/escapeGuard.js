// app/src/pages/breadth/escapeGuard.js — the Breadth popovers' Escape, as the registry's surface Escapes behave
// (pages/command/shortcutRegistry.js SURFACE_ESCAPES): a modal layer above the page (the palette, a dialog) owns the
// key; otherwise the popover closes and claims the press, so nothing else answers it.
import { modalLayerOpen } from '../../lib/topLayer'

export const guardEscape = (fn) => (e) => {
  if (modalLayerOpen()) return
  e?.stopPropagation?.()
  fn(e)
}
