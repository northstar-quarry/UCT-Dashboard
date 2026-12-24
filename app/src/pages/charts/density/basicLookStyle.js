// Theme-variable overrides for a widget given look settings by density/BasicLookSettings (Indexes, Market Context), and
// for a list saved in a note (FrozenList).
import { mergeNhnlSettings, NHNL_LIGHT_OVERRIDES } from '../widgets/nhnlSettings'
import { chromeFor, dividerFor, luminance, parseColor, toolbarFor } from '../../../utils/dividerColor'

/** Theme-variable overrides for a customized widget; null (follow the theme) until it is changed. */
export function basicLookStyle(saved) {
  if (!saved || typeof saved !== 'object') return null
  const s = mergeNhnlSettings(saved)
  const fs = Number(s.fontSize) || 11
  const gradient = s.bgMode === 'gradient'
  // Everything that sits ON the canvas is worked out from the canvas, never left to the site theme: a cream widget on
  // the dark site kept black tiles under its dark text (2026-12-23).
  const canvas = gradient ? s.bgGradient.top : s.bg
  const rgb = parseColor(canvas)
  const light = !!rgb && luminance(rgb) > 0.5
  const ink = s.textColor || (chromeFor(canvas)?.textStrong || 'var(--text-bright)')
  const surface = toolbarFor(canvas)
  return {
    background: gradient ? `linear-gradient(180deg, ${s.bgGradient.top}, ${s.bgGradient.bottom})` : s.bg,
    '--bg-surface': 'transparent',
    ...(surface ? { '--bg-elevated': surface.bg, '--bg-hover': surface.bgHover, '--border': dividerFor(canvas) } : {}),
    '--text': ink,
    '--text-bright': ink,
    '--text-muted': `color-mix(in srgb, ${ink} ${light ? 72 : 62}%, transparent)`,
    '--success-ink': s.upColor || (light ? NHNL_LIGHT_OVERRIDES.upColor : 'var(--gain)'),
    '--danger-ink': s.downColor || (light ? NHNL_LIGHT_OVERRIDES.downColor : 'var(--loss)'),
    '--fs-xs': `${fs}px`,
    '--fs-sm': `${fs + 1}px`,
    '--fs-md': `${fs + 4}px`,
  }
}
