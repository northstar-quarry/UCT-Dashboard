import { appThemeToChartTheme, appThemeSurface, CHART_THEME_BY_ID } from '../../../components/chart/chartThemes'

// ⚡ ITS OWN MODULE SO THE TODAY TAB DOES NOT CARRY THE CHART ENGINE (2026-12-27, phone speed).
// Today (the tab a phone lands on) only needs the app theme's chart colours. It used to import
// `appLook` from drillTheme.js, which also imports chartDefaults.js, and chartDefaults pulls the
// chart engine's native registry and the Pine runtime: about 735 KB compressed of JavaScript that
// Breadth's first paint downloaded and compiled for three colours. The drill window (lazy) still
// gets it through drillTheme.js, which re-exports it from here. The rail is
// pages/breadth/breadthFirstPaintBundle.test.js.

/** The chart theme that matches `appTheme`, on the app's own surface tone. Same
 *  resolution /charts uses for a widget placed under that app theme. */
export function appLook(appTheme) {
  const surf = appThemeSurface(appTheme)
  // An app theme with no chart twin (Carbon; the base Light theme, whose chart
  // id has no gallery entry) takes its family's default: Paper or Graphite.
  const fallback = surf?.family === 'light' ? 'paper' : 'graphite'
  const id = appThemeToChartTheme(appTheme)
  const theme = CHART_THEME_BY_ID[id] || CHART_THEME_BY_ID[fallback]
  if (!theme) return null
  return surf ? { ...theme, bg: surf.bg, bgGradient: null } : theme
}
