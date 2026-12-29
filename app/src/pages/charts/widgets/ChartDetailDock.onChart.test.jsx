// The company panel, the earnings strip and the folded rail stand on the CHART's own background, which a member picks apart
// from the app's theme. With the page's inks on it, a light theme put brown and dark green on a black chart, and a dark theme
// white on a white one (2026-12-28). So the pieces say which kind of background is under them (`data-canvas`), and
// ChartDetailDock.module.css gives them inks for it. Measured here for every chart theme in every app theme.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('./DockProfile', () => ({ default: () => <div data-testid="tab-overview" /> }))
vi.mock('./DockEarnings', () => ({ default: () => <div /> }))
vi.mock('./dockPrefetch', () => ({ prefetchPanel: () => {}, clearNewsPrefetch: () => {} }))

import ChartDetailDock from './ChartDetailDock'
import { normalizeDock } from './chartDock'
import { dockInkVars } from './dockThemeColors'
import { mergeChartSettings } from '../../../components/chart/chartDefaults'
import { CHART_THEMES, applyThemeToSettings } from '../../../components/chart/chartThemes'
import { canvasEntry, chartCanvasColor, chromeStyleVars, isDarkCanvas } from '../../../components/chart/pane/headerChrome'
import { parseColor, resolveVars, signatureThemes } from '../../terminal/a11y/__tests__/terminalContrast'
import { contrast } from '../../../styles/__tests__/contrastMath'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/pages/charts/widgets/ChartDetailDock.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const DARK = ":global([data-theme='light']) .onChart[data-canvas='dark']"
const LIGHT = ".onChart[data-canvas='light']"
/** The names one rule sets, by the exact text of its selector. */
function names(selector) {
  const at = CSS.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return new Map([...CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at)).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const SHARED = names(`${DARK},\n${LIGHT}`)
const APPS = Object.entries(signatureThemes()).map(([id, vars]) => ({ id, vars, light: resolveVars('var(--text)', vars) === '#1f2328' }))
const CHARTS = [{ id: 'the default', cs: mergeChartSettings({}) }, ...CHART_THEMES.map((t) => ({ id: t.id, cs: applyThemeToSettings(mergeChartSettings({}), t) }))]
  .map((c) => ({ ...c, canvas: chartCanvasColor(c.cs, 'default') }))
/** What a piece on this chart in this app theme reads its colours from. */
function scope({ cs, canvas }, app, { fixed = true } = {}) {
  const page = { up: resolveVars('var(--success-ink)', app.vars), down: resolveVars('var(--danger-ink)', app.vars), bad: resolveVars('var(--error-ink)', app.vars) }
  const vars = new Map([...app.vars, ...Object.entries(chromeStyleVars(canvasEntry(canvas))), ...Object.entries(dockInkVars(cs, canvas, page))])
  const dark = isDarkCanvas(canvas)
  if (!fixed || (dark && !app.light)) return vars
  return new Map([...vars, ...names(dark ? DARK : LIGHT), ...SHARED])
}
const INKS = [...SHARED.keys()].filter((n) => /^--(text|accent|ut-gold|warn|success-ink|danger-ink|error-ink|menu-text)/.test(n))
const colour = (name, vars) => parseColor(resolveVars(`var(${name})`, vars)).rgb
function worst(charts, apps, grounds, how) {
  let low = { ratio: 99 }
  for (const chart of charts) for (const app of apps) {
    const vars = scope(chart, app, how)
    for (const ground of grounds) for (const ink of INKS) {
      const ratio = contrast(colour(ink, vars), ground === 'canvas' ? parseColor(chart.canvas).rgb : colour(ground, vars))
      if (ratio < low.ratio) low = { ratio: +ratio.toFixed(2), ink, ground, chart: chart.id, app: app.id }
    }
  }
  return low
}
const lightCharts = CHARTS.filter((c) => !isDarkCanvas(c.canvas))
const darkCharts = CHARTS.filter((c) => isDarkCanvas(c.canvas))
const lightApps = APPS.filter((a) => a.light)

describe('what stands on a chart reads on that chart', () => {
  it('looks at light and dark charts, and at light and dark pages', () => {
    expect(lightCharts.length).toBeGreaterThan(8)
    expect(darkCharts.length).toBeGreaterThan(20)
    expect(lightApps.length).toBeGreaterThan(5)
    expect(INKS.length).toBeGreaterThan(14)
  })
  it('a light chart, in any app theme', () => {
    const low = worst(lightCharts, APPS, ['canvas'])
    expect(low.ratio, JSON.stringify(low)).toBeGreaterThanOrEqual(4.5)
    const raised = worst(lightCharts, APPS, ['--bg-surface', '--bg-elevated', '--bg-hover'])
    expect(raised.ratio, JSON.stringify(raised)).toBeGreaterThanOrEqual(3.8)
  })
  it('a dark chart, in a light app theme', () => {
    const low = worst(darkCharts, lightApps, ['canvas'])
    expect(low.ratio, JSON.stringify(low)).toBeGreaterThanOrEqual(4.5)
    const raised = worst(darkCharts, lightApps, ['--bg-surface', '--bg-elevated', '--bg-hover'])
    expect(raised.ratio, JSON.stringify(raised)).toBeGreaterThanOrEqual(3.8)
  })
  it('control: with the page\'s own inks neither does', () => {
    expect(worst(lightCharts, APPS, ['canvas'], { fixed: false }).ratio).toBeLessThan(1.5)
    expect(worst(darkCharts, lightApps, ['canvas'], { fixed: false }).ratio).toBeLessThan(1.5)
  })
  it('an icon is gold for the chart, not for the page', () => {
    // (a light page gives every gold icon darker golds: components/ui/UIcon.jsx, styles/tokens.css)
    const given = [...APPS.find((a) => a.id === 'light').vars.keys()].filter((n) => n.startsWith('--icon-gold')).sort()
    expect(given.length).toBeGreaterThan(5)
    for (const family of [DARK, LIGHT]) expect([...names(family).keys()].filter((n) => n.startsWith('--icon-gold')).sort(), family).toEqual(given)
    for (const n of given) expect(names(DARK).get(n), n).toBe('initial')
  })
  it('both kinds give the same names, and every name the shared rule reads is given', () => {
    const own = (sel) => [...names(sel).keys()].filter((n) => n.startsWith('--on')).sort()
    expect(own(DARK)).toEqual(own(LIGHT))
    const read = new Set([...SHARED.values(), ...names(LIGHT).values()].flatMap((v) => [...v.matchAll(/var\((--on[\w-]*)/g)].map((m) => m[1])))
    expect([...read].filter((n) => !own(DARK).includes(n))).toEqual([])
    expect(own(DARK).filter((n) => !read.has(n)), 'a name nothing reads').toEqual([])
  })
})

describe('the pieces say which background is under them', () => {
  afterEach(cleanup)
  const dock = (d, canvas, settings) => render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ChartDetailDock sym="PLTR" dock={normalizeDock(d)} setDock={() => {}} canvas={canvas} chartSettings={settings}><div /></ChartDetailDock>
    </SWRConfig>)
  it.each([['#ffffff', 'light'], ['#f5efe7', 'light'], ['#17181a', 'dark'], [undefined, 'dark']])('a chart on %s', (canvas, kind) => {
    const { container, unmount } = dock({ company: true, open: true, strip: true }, canvas)
    const marked = [...container.querySelectorAll('[data-canvas]')]
    expect(marked.length).toBeGreaterThanOrEqual(2)
    expect(marked.every((el) => el.dataset.canvas === kind)).toBe(true)
    expect(marked.some((el) => el.contains(screen.getByTestId('company-panel')) || el === screen.getByTestId('company-panel'))).toBe(true)
    unmount()
    dock({ company: true, open: false }, canvas)
    expect(screen.getByTestId('company-rail').closest('[data-canvas]').dataset.canvas).toBe(kind)
  })
})
