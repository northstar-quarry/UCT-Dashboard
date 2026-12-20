// The Journal board's look, from the Charts board's own look system (charts/density/boardDensity.js): the same ready
// looks, saved looks, setting-by-setting Customize and UCT theme, so a Journal board and a Charts board are one family.
//
// WHERE IT LIVES. By default the Journal FOLLOWS the Charts board: it reads and writes `charts_density`, so changing the
// look on either page changes both (owner 2026-12-19: "all connected"). "This Journal's own" keeps a separate copy in
// `journal_density` (same shape, same updaters). The choice itself is a board setting (`lookFrom`), saved with the boards.
import { useCallback, useMemo } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import {
  resolveDensity, mergeDensity, savedLooksOf, saveLook, deleteLook, boardThemeOf, setBoardTheme, densityAttrs, gapFor,
} from '../../charts/density/boardDensity'
import { CHART_THEME_BY_ID } from '../../../components/chart/chartThemes'

export const LOOK_FROM = Object.freeze([['charts', 'Same as my Charts board'], ['own', 'This Journal\'s own']])
export const CHARTS_DENSITY_PREF = 'charts_density'
export const JOURNAL_DENSITY_PREF = 'journal_density'
/** Which preference the look is read from and written to. Anything but 'own' follows the Charts board. */
export const lookFromOf = settings => (settings?.lookFrom === 'own' ? 'own' : 'charts')
export const prefKeyFor = from => (from === 'own' ? JOURNAL_DENSITY_PREF : CHARTS_DENSITY_PREF)

const HEX = /^#[0-9a-f]{3,8}$/i
// Ink that reads on a background (the themes' own rule: light ink on a dark card, dark ink on a light one).
function inkFor(hex) {
  const h = String(hex || '').replace('#', '')
  if (h.length < 6) return '#ededed'
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.55 ? '#16171a' : '#ededed'
}

/** CSS custom properties a UCT theme puts on the Journal board: the card's colour (or gradient), its ink, and the up and
 *  down colours every signed number and chart on a board reads. Null: no theme, the Signature look. */
export function themeVars(themeId) {
  const t = themeId ? CHART_THEME_BY_ID[themeId] : null
  if (!t) return null
  const top = t.bgGradient ? t.bgGradient.top : t.bg
  const card = t.bgGradient ? `linear-gradient(180deg, ${t.bgGradient.top}, ${t.bgGradient.bottom})` : t.bg
  const ink = inkFor(top)
  const vars = { '--jb-card': card, '--jb-ink': ink, '--text': ink, '--text-bright': ink, '--text-muted': `color-mix(in srgb, ${ink} 66%, transparent)` }
  if (HEX.test(t.up || '')) Object.assign(vars, { '--info': t.up, '--success-ink': t.up, '--gain': t.up })
  if (HEX.test(t.down || '')) Object.assign(vars, { '--ind-warn': t.down, '--danger-ink': t.down, '--loss': t.down })
  return vars
}

/**
 * The look the board draws with, and the writers the shared settings page (charts/density/BoardPage) calls through
 * its context. `settings` is the boards' settings bag (lookFrom).
 */
export default function useJournalLook(settings) {
  const from = lookFromOf(settings)
  const key = prefKeyFor(from)
  const { prefs, setPrefMerged } = usePreferences(true, { keys: [CHARTS_DENSITY_PREF, JOURNAL_DENSITY_PREF] })
  const stored = prefs?.[key]
  const density = useMemo(() => resolveDensity(stored), [stored])
  const savedLooks = useMemo(() => savedLooksOf(stored), [stored])
  const boardTheme = useMemo(() => boardThemeOf(stored), [stored])
  const write = useCallback((updater) => { if (typeof setPrefMerged === 'function') setPrefMerged(key, updater) }, [setPrefMerged, key])
  const look = useMemo(() => ({
    density, savedLooks, boardTheme,
    setDensity: change => write(mergeDensity(change)),
    setBoardTheme: t => write(setBoardTheme(t)),
    saveLook: name => write(saveLook(name, density)),
    deleteLook: id => write(deleteLook(id)),
  }), [density, savedLooks, boardTheme, write])
  return {
    from, look,
    attrs: densityAttrs(density),
    gap: gapFor(density, false),
    themeStyle: themeVars(boardTheme?.id),
  }
}
