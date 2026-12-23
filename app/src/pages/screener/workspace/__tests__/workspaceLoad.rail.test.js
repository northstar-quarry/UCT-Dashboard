// The Screener's boards use the Charts frame, grid rules and chart, and never the Charts PAGE: importing
// that module would load the whole of /charts, UCT Agent's dock included, for a member who opened the
// Screener. Same walk as focus/board/scanBoardLoad.rail.test.js. It reads source and mounts nothing.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { expect, it } from 'vitest'

const SRC = path.join(process.cwd(), 'src')
const EDGE = /(?:^|[^\w.])(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^\w.])import\s+['"]([^'"]+)['"]/g
const bare = t => t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\/])\/\/[^\n]*/g, '$1 ')
function importsOf(file) {
  const abs = path.join(SRC, file)
  return [...bare(fs.readFileSync(abs, 'utf8')).matchAll(EDGE)].map(m => m[1] || m[2] || m[3]).filter(s => s?.startsWith('.')).flatMap(s => {
    const base = path.resolve(path.dirname(abs), s.split('?')[0])
    const hit = ['', '.js', '.jsx', '/index.js', '/index.jsx'].map(e => base + e).find(p => fs.existsSync(p) && fs.statSync(p).isFile())
    return hit ? [path.relative(SRC, hit).split(path.sep).join('/')] : []
  })
}
function closure(root) {
  const seen = new Set(), queue = [root]
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f) || !/\.jsx?$/.test(f)) continue
    seen.add(f)
    queue.push(...importsOf(f))
  }
  return seen
}
const PAGE = 'pages/screener/workspace/ScreenerWorkspace.jsx'
const CHARTS_PAGE = 'pages/charts/ChartsWorkspace.jsx'

it('CONTROL: the walk follows static and lazy imports, and does find the Charts page from its own route', () => {
  expect(closure(PAGE)).toContain('pages/charts/WidgetHost.jsx')
  expect(closure(PAGE)).toContain('pages/charts/density/WidgetSettingsWindow.jsx') // a lazy one
  expect(closure('App.jsx')).toContain(CHARTS_PAGE)
})
it('nothing the boards load reaches the Charts page', () => {
  expect([...closure(PAGE)]).not.toContain(CHARTS_PAGE)
})
it('the page is its own chunk: Screener.jsx only ever loads it lazily, through the door, so a phone does not load the list of its files', () => {
  const text = bare(fs.readFileSync(path.join(SRC, 'pages/Screener.jsx'), 'utf8'))
  expect(text).toMatch(/lazy\(\(\) => import\('\.\/screener\/workspace\/door'\)\.then\(m => m\.open\(\)\)\)/)
  expect(text).not.toContain('workspace/ScreenerWorkspace')
  expect(importsOf('pages/screener/workspace/door.js')).toEqual([PAGE])
  expect(bare(fs.readFileSync(path.join(SRC, 'pages/screener/workspace/door.js'), 'utf8'))).toMatch(/open = \(\) => import\(/)
  expect(text).not.toMatch(/import [^\n]*from '\.\/screener\/workspace\/(?!workspaceFlag)/)
})
it('the older page has a door of its own too, for the same reason', () => {
  const text = bare(fs.readFileSync(path.join(SRC, 'pages/Screener.jsx'), 'utf8')), door = 'pages/screener/shell/door.js'
  expect(text).toMatch(/lazy\(\(\) => import\('\.\/screener\/shell\/door'\)\.then\(m => m\.open\(\)\)\)/)
  expect(text).not.toContain('shell/ScannerShell')
  expect(importsOf(door)).toEqual(['pages/screener/shell/ScannerShell.jsx'])
  expect(bare(fs.readFileSync(path.join(SRC, door), 'utf8'))).toMatch(/open = \(\) => import\(/)
})
