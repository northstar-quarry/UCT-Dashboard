// The ink a drawn chart (H/L Pulse, Market Map) puts straight on the widget's canvas: axis numbers, legend, grid. It comes
// from the CANVAS once the widget wears its own, never from the site theme: a cream board on a dark site printed pale axis
// text on cream (2026-12-23). `customBg` is the canvas the widget publishes; without one the theme's inks stand.
// The tooltip is its own box in the theme's colours, so its two inks (`bright`, `elevated`) are not touched.
import { chromeFor } from '../../../utils/dividerColor'

export function canvasInk(themeInk, settings, customBg) {
  if (!customBg) return themeInk
  const solid = settings.bgMode === 'gradient' ? (settings.bgGradient?.top || settings.bg) : settings.bg
  const c = chromeFor(solid)
  return c ? { ...themeInk, text: settings.textColor || c.textStrong, muted: c.text, bg: solid } : themeInk
}
