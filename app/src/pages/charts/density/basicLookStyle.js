// Theme-variable overrides for a widget given look settings by density/BasicLookSettings.
import { mergeNhnlSettings } from '../widgets/nhnlSettings'

/** Theme-variable overrides for a customized widget; null (follow the theme) until it is changed. */
export function basicLookStyle(saved) {
  if (!saved || typeof saved !== 'object') return null
  const s = mergeNhnlSettings(saved)
  const fs = Number(s.fontSize) || 11
  const ink = s.textColor
  return {
    background: s.bgMode === 'gradient' ? `linear-gradient(180deg, ${s.bgGradient.top}, ${s.bgGradient.bottom})` : s.bg,
    '--bg-surface': 'transparent',
    '--text': ink,
    '--text-bright': ink,
    '--text-muted': `color-mix(in srgb, ${ink} 62%, transparent)`,
    '--success-ink': s.upColor,
    '--danger-ink': s.downColor,
    '--fs-xs': `${fs}px`,
    '--fs-sm': `${fs + 1}px`,
    '--fs-md': `${fs + 4}px`,
  }
}
