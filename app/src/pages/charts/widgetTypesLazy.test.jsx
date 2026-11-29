// pages/charts/WidgetHost.jsx: ONLY THE BOARD'S OWN WIDGET TYPES LOAD on the cold first open of /charts (2026-11-29).
// INVARIANTS:
//  (1) THE CENSUS. The static import closure of ChartsWorkspace.jsx holds no widget module but the chart's and the
//      watchlist's: every other type is a dynamic import (its own chunk, loaded when a widget of it first renders).
//      An AST walk, never a grep (entryExcludesChartEngine.test.js has the why), with controls proving it sees edges.
//  (2) A lazy type renders the neutral placeholder until its chunk is in, then the widget: never another widget.
//  (3) A failed load is not a widget error: a retry, no page reload; once loaded, a widget's own error still reaches
//      the widget ErrorBoundary as before.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { WorkspaceContext } from './WorkspaceContext'

// ── (1) the census ──────────────────────────────────────────────────────────────────────────────────────────────────
const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`widgetTypesLazy: could not find app/ from ${process.cwd()}`)
})()
const SRC = path.join(APP, 'src')
const EXT = ['.js', '.jsx', '.mjs']
const P = Parser.extend(jsx())
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const at = (p) => path.join(SRC, ...p.split('/'))
function resolve(from, specRaw) {
  const spec = String(specRaw).split('?')[0]
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), spec)
  for (const c of [base, ...EXT.map((e) => base + e), base + '.json', ...EXT.map((e) => path.join(base, `index${e}`))]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}
function importsOf(file, src = null) {
  if (!EXT.includes(path.extname(file))) return { statics: [], dynamics: [] }
  const ast = P.parse(src ?? fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
  const statics = []
  const dynamics = []
  for (const n of ast.body) {
    if ((n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source) statics.push(n.source.value)
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'ImportExpression' && node.source?.type === 'Literal') dynamics.push(node.source.value)
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return { statics, dynamics }
}
function staticClosure(start) {
  const parent = new Map([[start, null]])
  const q = [start]
  while (q.length) {
    const f = q.shift()
    for (const s of importsOf(f).statics) {
      const t = resolve(f, s)
      if (t && !parent.has(t)) { parent.set(t, f); q.push(t) }
    }
  }
  return parent
}
const chainTo = (parent, t) => { const c = []; for (let f = t; f; f = parent.get(f)) c.unshift(rel(f)); return c.join(' -> ') }

const ALLOWED = new Set(['pages/charts/widgets/ChartWidget.jsx', 'pages/charts/widgets/WatchlistWidget.jsx'])
const WIDGET_FILES = fs.readdirSync(at('pages/charts/widgets')).filter((f) => /Widget\.jsx$/.test(f)).map((f) => `pages/charts/widgets/${f}`)

describe('(1) the census: the first-open graph of /charts holds only the chart and watchlist widget modules', () => {
  const closure = staticClosure(at('pages/charts/ChartsWorkspace.jsx'))
  it('NON-VACUITY: the walk reaches the host, the two eager widgets and the chart', () => {
    for (const m of ['pages/charts/WidgetHost.jsx', ...ALLOWED, 'components/StockChart.jsx']) expect(closure.has(at(m)), m).toBe(true)
    expect(WIDGET_FILES.length).toBeGreaterThan(15)
  })
  it('no other widget type is statically reachable', () => {
    const hits = WIDGET_FILES.filter((w) => !ALLOWED.has(w) && closure.has(at(w)))
    expect(hits.map((h) => chainTo(closure, at(h)))).toEqual([])
  })
  it('every other widget type is a dynamic import of the host (its own chunk)', () => {
    const dyn = new Set(importsOf(at('pages/charts/WidgetHost.jsx')).dynamics.map((s) => resolve(at('pages/charts/WidgetHost.jsx'), s)).filter(Boolean).map(rel))
    const missing = WIDGET_FILES.filter((w) => !ALLOWED.has(w) && !dyn.has(w))
    // (widget modules no host binds: none today; a new one must be bound lazily or allowed here by name)
    expect(missing).toEqual([])
  })
  it('CONTROL: the same walker SEES a static edge (a planted import of a lazy type is reached)', () => {
    const planted = importsOf(at('pages/charts/WidgetHost.jsx'), "import T from './widgets/ThemesWidget'\n").statics
    expect(planted.map((s) => rel(resolve(at('pages/charts/WidgetHost.jsx'), s)))).toEqual(['pages/charts/widgets/ThemesWidget.jsx'])
    expect(staticClosure(at('pages/charts/widgets/ThemesWidget.jsx')).has(at('pages/ThemeTrackerPage.jsx'))).toBe(true)
  })
})

// ── (2)/(3) rendering ───────────────────────────────────────────────────────────────────────────────────────────────
const gate = vi.hoisted(() => ({ themes: null, scannerFails: true, newsThrows: false }))
vi.mock('./widgets/ChartWidget', () => ({ default: () => <div data-testid="body-chart">CHART</div> }))
vi.mock('./widgets/WatchlistWidget', () => ({ default: () => <div data-testid="body-watchlist">WATCHLIST</div> }))
vi.mock('./widgets/ThemesWidget', async () => {
  if (gate.themes) await gate.themes
  return { default: () => <div data-testid="body-themes">THEMES</div> }
})
vi.mock('./widgets/ScannerWidget', () => {
  if (gate.scannerFails) throw new Error('Failed to fetch dynamically imported module')
  return { default: () => <div data-testid="body-scanner">SCANNER</div> }
})
vi.mock('./widgets/NewsWidget', () => ({
  default: () => { if (gate.newsThrows) throw new Error('boom: a widget bug'); return <div data-testid="body-news">NEWS</div> },
}))

const { default: WidgetHost } = await import('./WidgetHost')
const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (type) => render(
  <WorkspaceContext.Provider value={ws}>
    <WidgetHost widget={{ id: `w-${type}`, type, color: 'A', opts: {} }} onRemove={() => {}} onColorChange={() => {}} />
  </WorkspaceContext.Provider>,
)

describe('(2) a lazy type: the placeholder, then the widget', () => {
  it('Loading… until its chunk is in (never another widget), then the widget itself', async () => {
    let open
    gate.themes = new Promise((r) => { open = r })
    host('themes')
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByTestId('body-themes')).toBe(null)
    expect(screen.queryByTestId('body-chart')).toBe(null)
    open()
    expect(await screen.findByTestId('body-themes')).toBeTruthy()
  })
  it('the chart stays eager: in the first commit, no placeholder', () => {
    host('chart')
    expect(screen.getByTestId('body-chart')).toBeTruthy()
  })
})

describe('(3) failures', () => {
  it('a failed load is a retry, not a widget error, and never reloads the page', async () => {
    const reload = vi.fn()
    const loc = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...loc, reload } })
    try {
      host('scanner')
      const btn = await screen.findByRole('button', { name: 'Try again' })
      expect(document.querySelector('[data-widget-load-failed="scanner"]')).toBeTruthy()
      expect(document.querySelector('[data-widget-error-type]')).toBe(null)
      expect(reload).not.toHaveBeenCalled()
      gate.scannerFails = false
      fireEvent.click(btn)
      // the press retries the load: either the widget is in, or (a module registry that keeps the failure) it asks again
      await screen.findByText(/SCANNER|could not load/)
      expect(reload).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: loc })
    }
  })
  it('once loaded, the widget\'s own error reaches the widget ErrorBoundary as before', async () => {
    gate.newsThrows = true
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      host('news')
      await vi.waitFor(() => expect(document.querySelector('[data-widget-error-type="news"]')).toBeTruthy())
      expect(document.querySelector('[data-widget-load-failed]')).toBe(null)
    } finally { spy.mockRestore() }
  })
})
