// A member's LIGHT chart on a DARK page (2026-12-29). Since 2026-12-19 a pane off the /charts board paints its title row with the
// chart's own canvas, but in the ticker window, the phone's sheet and a stock's page older rules still gave its words the page's inks:
// the symbol, the clock and the day's change stood white on white. While its bars loaded the chart was a dark block, and its round
// corners showed the page as a dark speck at each end of the row.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { parseColor as readColour } from '../../../pages/terminal/a11y/__tests__/terminalContrast'
import { contrast } from '../../../styles/__tests__/contrastMath'
import { CHART_THEMES } from '../chartThemes'
import { isDarkCanvas } from './headerChrome'
import { UPDOWN_DEFAULT, UPDOWN_PALETTES } from '../../../lib/displayPrefs'

const read = (p) => readFileSync(join(globalThis.process.cwd(), 'src', p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const WS = read('pages/charts/ChartsWorkspace.module.css')
const TOKENS = read('styles/tokens.css')
/** The declarations of the rule whose whole selector is `head`. */
const block = (css, head) => {
  const at = css.indexOf(`${head} {`)
  if (at < 0) return new Map()
  return new Map([...css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).matchAll(/(--[\w-]+|[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}
const ROW = block(WS, ":global(:root:not([data-theme='light'])) .widgetIntegrated.paneHeadScope[data-light-canvas]")
/** Every light canvas a member can pick in Chart settings: a plain one, and the top of one that runs from colour to colour. */
const LIGHT = CHART_THEMES.map((t) => [t.id, t.bgGradient?.top || t.bg]).filter(([, bg]) => bg && !isDarkCanvas(bg))
const PAPER = block(TOKENS, ':root')
const rgb = (v) => readColour(/^var\((--paper-[\w-]+)\)$/.test(v) ? PAPER.get(v.slice(4, -1)) : v).rgb
const ratio = (ink, ground) => contrast(rgb(ink), rgb(ground))

describe('the title row of a light chart on a dark page', () => {
  it('there are light charts to pick, and the row has inks of its own there', () => {
    expect(LIGHT.length).toBeGreaterThan(8)
    expect(ROW.size).toBeGreaterThan(8)
    const light = block(TOKENS, '[data-theme="light"]')
    for (const [name, v] of ROW) {
      const own = PAPER.get(v.slice(4, -1))   // a name for a light surface, styles/tokens.css
      expect(own, `${name}: ${v}`).toBeTruthy()
      if (!/-ink$|^--accent$/.test(name)) expect(own, `${name} in the light theme`).toBe(light.get(name))
    }
  })

  it('every app token the older rules give its words is one of them', () => {
    const asked = new Set()
    for (const m of WS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\[data-ticker-(hub|popup)-chart\]\) \.(chartHeaderTop \[|chartMetaVal|chartDayGainExt|clock)/.test(m[1])) continue
      for (const v of m[2].matchAll(/var\((--[\w-]+)/g)) asked.add(v[1])
    }
    expect([...asked].sort()).toEqual(['--bg-surface', '--danger-ink', '--success-ink', '--text-bright', '--text-muted', '--ut-gold'])
    for (const t of asked) expect(ROW.has(t), t).toBe(true)
  })

  it.each(LIGHT)('%s: the symbol, the figures, the clock and the badge read on it', (_, ground) => {
    for (const t of ['--text-bright', '--text', '--text-muted', '--ut-gold']) expect(ratio(ROW.get(t), ground), t).toBeGreaterThanOrEqual(4.5)
  })

  it.each(UPDOWN_PALETTES.map((p) => p.id))("%s: a gain and a loss read on every light chart, and are the member's own two", (pair) => {
    expect([ROW.get('--success-ink'), ROW.get('--danger-ink')]).toEqual(['var(--paper-up)', 'var(--paper-down)'])
    const of = pair === UPDOWN_DEFAULT ? block(TOKENS, ':root') : block(TOKENS, `:root[data-updown="${pair}"]`)
    const [up, down] = [of.get('--paper-up'), of.get('--paper-down')]
    expect(up).not.toBe(down)
    for (const ink of [up, down]) {
      for (const [id, ground] of LIGHT) expect(ratio(ink, ground), `${ink} on ${id}`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(ink, ROW.get('--bg-surface')), `${ink} in the pre-market pill`).toBeGreaterThanOrEqual(4.5)
    }
    // the light themes' own inks for that pair, so the row reads the same there and here
    const light = pair === UPDOWN_DEFAULT ? block(TOKENS, '[data-theme="light"]') : block(TOKENS, `:root[data-updown="${pair}"][data-theme="light"]`)
    expect(up).toBe(light.get('--success-ink'))
    expect(down).toBe((light.get('--danger-ink') === 'var(--loss)' ? light.get('--loss') : light.get('--danger-ink')))
  })

  it("control: a dark page's inks fail on white", () => {
    expect(ratio('#f8f7f3', '#ffffff')).toBeLessThan(1.2)
    expect(ratio('#2faf68', '#ffffff')).toBeLessThan(3)
  })
})

describe('the frame under that row', () => {
  it('meets it square: a round corner showed the page', () => {
    expect(read('components/StockChart.module.css')).toMatch(/:global\(\[data-chart-head-scope\]\) ~ \* > \.wrapper \{ border-top-left-radius: 0; border-top-right-radius: 0; \}/)
  })

  it('waits for its bars on the colour they will be drawn on, with a band that shows on white', () => {
    const css = read('components/chart/ChartSkeleton.module.css')
    expect(css).toMatch(/background: rgb\(from var\(--chart-panel-bg, var\(--widget-canvas, #17181a\)\) r g b \/ 1\);/)   // `/ 1`: the colour itself, not its 88%
    expect(css).toMatch(/var\(--chart-panel-hover, rgba\(255, 255, 255, 0\.05\)\) 50%/)
    // the names are the ones the chart's frame sets, round the skeleton
    const chart = readFileSync(join(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    for (const name of ["'--chart-panel-bg': p.bg", "'--chart-panel-hover': p.hover"]) expect(chart).toContain(name)
  })
})

// ── which row says it ────────────────────────────────────────────────────────────────────────────────────────────────
vi.mock('../../StockChart', () => ({ default: (props) => <span data-testid="chart-sym">{props.sym}</span> }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
let mockPrefs = {}
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: mockPrefs, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: null }) }))
import ChartPane from './ChartPane'

describe('the pane says its canvas is a light one', () => {
  const row = (chart) => {
    mockPrefs = { chart_settings: chart }
    const { container, unmount } = render(<ChartPane sym="NVDA" tf="D" stored={null} onTfChange={() => {}} />)
    const said = container.querySelector('[data-chart-head-scope]').hasAttribute('data-light-canvas')
    unmount()
    return said
  }
  it.each([
    [{ background: '#ffffff', bgMode: 'solid' }, true],
    [{ background: '#17181a', bgMode: 'solid' }, false],
    [{}, false],
    [{ background: '#17181a', bgMode: 'gradient', bgGradient: { top: '#fdf6e3', bottom: '#eee8d5' } }, true],
    [{ background: '#ffffff', bgMode: 'gradient', bgGradient: { top: '#16233b', bottom: '#17181a' } }, false],
  ])('%j: %s', (chart, light) => { expect(row(chart)).toBe(light) })
})
