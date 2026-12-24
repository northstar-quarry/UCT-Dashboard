// EVERY WIDGET WEARS THE BOARD'S LOOK, AND SO DOES ITS COPY IN A NOTE (owner 2026-12-23).
//
// "Match the chart" and "Apply to all widgets" walk a list of types, and the frame's colours come from another. Indexes,
// Market Context and Period Sort were on neither: they stayed black on a cream board, with a white title on cream. So
// this reads the types from the board's own table and the note widgets from their folder; none is typed here.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { patchWidgetOptsWithTheme, WIDGET_GLOBAL_PREF_KEYS } from '../../components/chart/chartThemes'
import { parseColor, luminance } from '../../utils/dividerColor'
import { widgetOwnChrome } from './widgetChrome'
import { basicLookStyle } from './density/basicLookStyle'
import FrozenList from '../journal-2-0/components/notebook/FrozenList'

const CREAM = { id: 'x', bg: '#fcf3cf', bgGradient: null, up: '#0a7d32', down: '#b3261e' }
const host = fs.readFileSync(path.join(process.cwd(), 'src/pages/charts/WidgetHost.jsx'), 'utf8')
const table = host.slice(host.indexOf('export const WORKSPACE_WIDGETS'), host.indexOf('\n}\n', host.indexOf('export const WORKSPACE_WIDGETS')))
const TYPES = [...table.matchAll(/^ {2}(\w+): \{/gm)].map((m) => m[1])

describe('every board widget type can wear the chart\'s look', () => {
  it('CONTROL: the table was read', () => {
    for (const t of ['chart', 'watchlist', 'indexes', 'marketcontext', 'periodsort']) expect(TYPES).toContain(t)
    expect(patchWidgetOptsWithTheme('not-a-widget', {}, CREAM, null).settings).toBeUndefined()
  })
  it.each(TYPES.filter((t) => t !== 'chart' && !WIDGET_GLOBAL_PREF_KEYS[t]))('%s: the look is written, and the frame takes its canvas', (type) => {
    const opts = patchWidgetOptsWithTheme(type, {}, CREAM, null)
    expect(opts.settings?.bg).toBe('#fcf3cf')
    expect(widgetOwnChrome({ id: 'w', type, opts }, null)?.canvas).toBe('#fcf3cf')
  })
})

describe('basicLookStyle', () => {
  const L = (c) => luminance(parseColor(c))
  it.each([['#fcf3cf', true], ['#0b2a4a', false]])('on %s the tiles and the text stand apart, with or without a chosen text colour', (bg, light) => {
    for (const s of [{ bg }, { bg, textColor: light ? '#1f2328' : '#ffe9a8' }]) {
      const v = basicLookStyle(s)
      expect(L(v['--bg-elevated']) > 0.5).toBe(light)
      expect(Math.abs(L(v['--bg-elevated']) - L(v['--text']))).toBeGreaterThan(0.5)
    }
  })
  it('an untouched widget still follows the theme', () => { expect(basicLookStyle(null)).toBeNull() })
})

describe('every note widget that has a twin on the board follows it', () => {
  const dir = path.join(process.cwd(), 'src/pages/journal-2-0/components/notebook')
  // Each reads its own look preference inside the widget itself.
  const OWN_PREF = { 'BreadthEmbed.jsx': 'breadth', 'FundamentalsEmbed.jsx': 'fundamentals', 'AiSearchEmbed.jsx': 'aisearch' }
  const twins = fs.readdirSync(dir).filter((f) => /Embed\.jsx$/.test(f))
    .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')])
    .filter(([, s]) => /charts\/widgets\/\w+Widget'|\.\/FrozenList'/.test(s))
    // the one host of the kinds in boardLists.js / boardPlots.js
    .concat([['FrozenBoardWidget.jsx', fs.readFileSync(path.join(dir, 'FrozenBoardWidget.jsx'), 'utf8')]])
  it('CONTROL: the folder was read', () => { expect(twins.map(([f]) => f)).toEqual(expect.arrayContaining(['IndexesEmbed.jsx', 'WatchlistEmbed.jsx'])) })
  it.each(twins)('%s', (f, s) => {
    if (OWN_PREF[f]) { expect(WIDGET_GLOBAL_PREF_KEYS[OWN_PREF[f]]).toBeTruthy(); return }
    expect(s).toMatch(/const look = use(BoardWidgetLook\((?:'\w+'|type)\)|ThemesLook\(\))/)
    expect(s).toMatch(/look=\{look\}|settings: look/)
  })
})

describe('a list in a note', () => {
  const rows = [{ sym: 'NVDA', price: 100, chgPct: 1.2 }]
  it('wears the look it is handed, and none without one', () => {
    const { container, rerender } = render(<FrozenList title="L" rows={rows} look={{ bg: '#fcf3cf', textColor: '#1f2328' }} />)
    expect(container.firstChild.style.background).toBe('rgb(252, 243, 207)')
    expect(container.firstChild.style.getPropertyValue('--text')).toBe('#1f2328')
    rerender(<FrozenList title="L" rows={rows} />)
    expect(container.firstChild.getAttribute('style') || '').toBe('')
  })
})

describe('text that sits on a canvas takes its ink from the canvas, not from the site theme', () => {
  const css = (f) => fs.readFileSync(path.join(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
  const rule = (src, sel) => src.slice(src.indexOf(`\n${sel} {`)).split('}')[0]
  it('the chart\'s 3M / 6M and A / L buttons, at rest and hovered', () => {
    const c = css('components/StockChart.module.css')
    expect(rule(c, '.rangeBtn')).toMatch(/color: var\(--chart-panel-ink-low/)
    expect(rule(c, '.rangeBtn:hover')).toMatch(/color: var\(--chart-panel-ink-hover-low/)
    expect(rule(c, '.scaleToggleBtn')).toMatch(/color: var\(--chart-panel-ink-low/)
    expect(css('components/StockChart.jsx')).toMatch(/'--chart-panel-ink-low': cbLow\.icon/)
  })
  it('the coverage receipt inside a widget', () => {
    expect(rule(css('components/provenance/CoverageLine.module.css'), '.line')).toMatch(/color: var\(--widget-text, var\(--text-muted\)\)/)
  })
})
