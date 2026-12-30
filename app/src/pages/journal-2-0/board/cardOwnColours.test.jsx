// A card with colours of its own (a board theme, or one picked for it) on a page of the opposite kind: a dark board in a light
// app, a light board in a dark one (2026-12-29). A chart's title row had the card's ground and the app's words, its company panel
// the chart's ground and the card's words, and a list's symbols the page's colour: dark on dark, all three.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const screenKind = vi.hoisted(() => ({ touch: false }))
vi.mock('../../../hooks/useBreakpoint', async (real) => ({ ...(await real()), useIsTouch: () => screenKind.touch }))
vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('./PartWidget', () => ({ default: ({ part }) => <div data-part={part} />, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import { boardFromPreset } from './boardModel'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'
import { colourVars, themeColours } from './widgetColours'
import { CHART_THEMES } from '../../../components/chart/chartThemes'
import { contrastRatio } from '../../../lib/theme'

const BOARD = boardFromPreset(PRESETS.find(p => p.id === 'trades'), 'b-1', TYPES)
const VIEW = { range: { kind: 'all' }, accountId: 'acc-1', scope: null }
const app = (kind) => document.documentElement.setAttribute('data-theme', kind)
const board = (theme) => <MemoryRouter><JournalBoard board={BOARD} cards={{}} view={VIEW} api={{}} onSettings={() => {}}
  pageLook={{ attrs: {}, colours: theme ? themeColours(theme) : null, pair: 'green-red' }} /></MemoryRouter>
/** [what the chart's card says it is, what any other card says] */
const said = () => {
  const cards = screen.getAllByTestId('board-widget')
  return [cards.find(c => c.hasAttribute('data-chart')).getAttribute('data-theme'), ...new Set(cards.filter(c => !c.hasAttribute('data-chart')).map(c => c.getAttribute('data-theme')))]
}
afterEach(() => { cleanup(); screenKind.touch = false; document.documentElement.removeAttribute('data-theme') })

describe("the page a chart's title row and company panel read is the card they stand on", () => {
  it.each([
    ['oled', null, null], ['oled', 'ember', null], ['oled', 'sunlight', 'light'],
    ['light', null, null], ['light', 'ember', 'light'], ['light', 'sunlight', 'light'],
  ])('app %s, board theme %s: the chart\'s card is marked %s, no other card is', (kind, theme, mark) => {
    app(kind)
    render(board(theme))
    expect(said()).toEqual([mark, null])
  })

  it('it follows the app when its theme changes under an open board', async () => {
    app('oled')
    render(board('ember'))
    expect(said()).toEqual([null, null])
    await act(async () => { app('light'); await Promise.resolve() })
    expect(said()).toEqual(['light', null])
  })

  it('by finger the chart takes the card\'s colours whole, so nothing is marked', () => {
    app('light'); screenKind.touch = true
    render(board('ember'))
    expect(said()).toEqual([null, null])
  })
})

const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const read = (p) => strip(readFileSync(join(globalThis.process.cwd(), 'src', p), 'utf8'))
describe('what the mark relies on', () => {
  it("Charts says the page's colours again on whatever is marked light, not on the page alone", () => {
    const css = read('pages/charts/ChartsWorkspace.module.css')
    const said = css.match(/(?:^|})\s*:global\(\[data-theme='light'\]\) \{([^}]*)\}/)
    expect(said, 'the --pg- names are declared by the bare attribute').toBeTruthy()
    for (const n of ['--pg-text: var(--text);', '--pg-text-muted: var(--text-muted);', '--pg-text-bright: var(--text-bright);', '--pg-ut-gold: var(--ut-gold);']) expect(said[1]).toContain(n)
    expect(read('pages/charts/widgets/ChartDetailDock.module.css')).toContain(":global([data-theme='light']) .onChart[data-canvas='dark'] {")
  })

  it("the title row is the card's own colour, and every card's words read on it", () => {
    expect(read('pages/journal-2-0/board/Board.module.css')).toContain(":global([data-theme='light']) .chartHost[data-charts-theme='default'] { --pg-bg-elevated: var(--jb-top, var(--set-card)); }")
    const low = []
    let measured = 0
    for (const t of CHART_THEMES) {
      const v = colourVars(themeColours(t.id)), top = v['--jb-top']
      if (!top) continue
      measured += 1
      for (const n of ['--text', '--text-bright', '--text-muted', '--ut-gold', '--success-ink', '--danger-ink']) if (contrastRatio(v[n], top) < 4.5) low.push([t.id, n])
    }
    expect(low).toEqual([])
    expect(measured).toBeGreaterThan(40)
    expect(colourVars({ bg: '#3a0e13', bg2: '#0d0507' })['--jb-top']).toBe('#3a0e13')
  })

  it("a word that is given no colour takes the card's, not the page's", () => {
    expect(read('pages/journal-2-0/board/Board.module.css')).toContain('.w[data-own-colours] { color: var(--text); }')
    for (const f of ['ember', 'sunlight']) expect(colourVars(themeColours(f))['--text']).toMatch(/^#/)
  })
})
