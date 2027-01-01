// The Journal board's look, from the Charts board's own look system (charts/density/boardDensity.js): the same ready
// looks, saved looks, setting-by-setting Customize and UCT theme, so a Journal board and a Charts board are one family.
//
// WHERE IT LIVES. By default the Journal FOLLOWS the Charts board: it reads and writes `charts_density`, so changing the
// look on either page changes both (owner 2026-12-19: "all connected"). "This Journal's own" keeps a separate copy in
// `journal_density` (same shape, same updaters). The choice itself is a board setting (`lookFrom`), saved with the boards.
import { useCallback, useEffect, useMemo } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import {
  DEFAULT_DENSITY, resolveDensity, mergeDensity, savedLooksOf, saveLook, deleteLook, boardThemeOf, setBoardTheme, densityAttrs, gapFor, lookOnly,
} from '../../charts/density/boardDensity'
import { themeColours } from './widgetColours'
import { applyUpDown, upDownPalette } from '../../../lib/displayPrefs'

export const LOOK_FROM = Object.freeze([['charts', 'Same as my Charts board'], ['own', 'This Journal\'s own']])
export const CHARTS_DENSITY_PREF = 'charts_density'
export const JOURNAL_DENSITY_PREF = 'journal_density'
/** Which preference the look is read from and written to. Anything but 'own' follows the Charts board. */
export const lookFromOf = settings => (settings?.lookFrom === 'own' ? 'own' : 'charts')
export const prefKeyFor = from => (from === 'own' ? JOURNAL_DENSITY_PREF : CHARTS_DENSITY_PREF)

/** The up and down colours the member reads by: their pick in Settings, or blue and orange where only the Journal was set
 *  to it (`settings.palette`, from before the app had the choice). */
export const pairFor = (settings, updown) => {
  const picked = upDownPalette(updown)
  return picked === 'green-red' && settings?.palette === 'blue' ? 'blue-orange' : picked
}

/** Where that pair is not the one the rest of the app is on, it goes on <html> while the Journal is open: a window hangs
 *  on <body>, a page is beside the boards, and a canvas chart reads <html>, so nothing narrower would reach them all. */
function useJournalPair(pair, updown) {
  useEffect(() => {
    if (pair === upDownPalette(updown)) return undefined
    const root = document.documentElement
    applyUpDown(root, pair)
    return () => applyUpDown(root, updown)
  }, [pair, updown])
}

/**
 * The look the board draws with, and the writers the shared settings page (charts/density/BoardPage) calls through
 * its context. `settings` is the boards' settings bag (lookFrom).
 */
export default function useJournalLook(settings) {
  const from = lookFromOf(settings)
  const key = prefKeyFor(from)
  const { prefs, setPref, setPrefMerged } = usePreferences(true, { keys: [CHARTS_DENSITY_PREF, JOURNAL_DENSITY_PREF, 'updown_colors'] })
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
    // "Restore UCT defaults": the standard look and no widget theme; the looks the member saved stay
    restoreLook: () => write(was => setBoardTheme(null)(mergeDensity(lookOnly(DEFAULT_DENSITY))(was))),
  }), [density, savedLooks, boardTheme, write])
  const pair = pairFor(settings, prefs?.updown_colors)
  useJournalPair(pair, prefs?.updown_colors)
  return {
    from, look,
    attrs: densityAttrs(density),
    gap: gapFor(density, false),
    // What a UCT theme picked for the board gives every card (widgetColours.frameLook): the page keeps the app's theme.
    colours: useMemo(() => themeColours(boardTheme?.id), [boardTheme]),
    pair,
    // The whole app's setting (Settings, Appearance): a choice made here is made there.
    setPair: useCallback((v) => { if (typeof setPref === 'function') setPref('updown_colors', upDownPalette(v)) }, [setPref]),
  }
}
