// Release 4 ("Report this bar"), spec H1: the SOURCE rail. The row is built in ONE place (StockChart's openMenuAt, through
// chart/barReport.js) and handed ready-made to each of the three menus a chart can open. These read the sources so a
// second builder, a menu that forgot the row, or a second copy of the label fails by name.
//   R1  StockChart builds the row once, hands it to BOTH hand-offs, and the "..." door says it is the door
//   R2  the app-root menu (GlobalAddPositionProvider, a Notebook file) is NOT edited: the row rides in the sections it is sent
//   R3  the two /charts menus (ChartWidget, GridChartCell) each take the row and draw it
//   R4  the label's words live in ONE non-test file (lib/barWords.js)
//   R5  the touch scrub hook knows nothing of the feature (the memory of the held bar is StockChart's)
//   R6  chart/barReport.js stays out of the Help panel's lazy chunk: the door, the clock helpers and the words only
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
// (a Windows checkout has CRLF in some of these files; the rail reads lines, so it reads them as LF)
const read = (rel) => readFileSync(join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
const posix = (p) => p.split(sep).join('/')

/** The text between the brace at `open` and its partner (strings and comments skipped). */
function braced(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) break; continue }
    if (ch === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i) + 1; continue }
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i += 1; i < text.length && text[i] !== ch; i++) if (text[i] === '\\') i += 1
      continue
    }
    if (ch === '{') depth += 1
    if (ch === '}') { depth -= 1; if (depth === 0) return text.slice(open, i + 1) }
  }
  throw new Error('braced: no partner for the brace at ' + open)
}
/** The object literal that directly follows `anchor` (the anchor ends with its opening brace). */
function objectAfter(text, anchor) {
  const at = text.indexOf(anchor)
  expect(at, 'not found: ' + anchor).toBeGreaterThan(-1)
  expect(text.indexOf(anchor, at + 1), 'found twice: ' + anchor).toBe(-1)
  return braced(text, at + anchor.length - 1)
}
/** Every import source a module names (static, dynamic and re-export). */
const importsOf = (text) => [...text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1])
/** A property written `reportItem,` or `reportItem: ...` at the top level of an object literal's text. */
const hasOwnKey = (objectText, key) => {
  let depth = 0
  for (let i = 0; i < objectText.length; i++) {
    const ch = objectText[i]
    if (ch === '{' || ch === '(' || ch === '[') depth += 1
    else if (ch === '}' || ch === ')' || ch === ']') depth -= 1
    else if (depth === 1 && objectText.startsWith(key, i) && /[\s,{]/.test(objectText[i - 1]) && /^\s*[,:]/.test(objectText.slice(i + key.length))) return true
  }
  return false
}

const chart = read('components/StockChart.jsx')
const provider = read('pages/journal-2-0/GlobalAddPositionProvider.jsx')
const widget = read('pages/charts/widgets/ChartWidget.jsx')
const cell = read('pages/charts/grid/GridChartCell.jsx')

describe('R1 StockChart builds the row once and hands it to every menu', () => {
  it('one call of the builder, one of the picker, both imported from chart/barReport', () => {
    expect(chart.split('chartReportItem(').length - 1).toBe(1)
    expect(chart.split('pickReportBar(').length - 1).toBe(1)
    expect(chart).toMatch(/^import \{ chartReportItem, markersCarryAmounts, pickReportBar, withReportRow \} from '\.\/chart\/barReport'$/m)
  })
  it('the host menu hand-off (onBarContextMenu) carries reportItem', () => {
    expect(hasOwnKey(objectAfter(chart, 'onBarContextMenu({'), 'reportItem')).toBe(true)
  })
  it('the app-root menu hand-off (the uct:chart-contextmenu event) carries the row INSIDE its sections, once', () => {
    const event = objectAfter(chart, "new CustomEvent('uct:chart-contextmenu', {")
    const detail = braced(event, event.indexOf('{', event.indexOf('detail:')))
    expect(detail).toContain('sections: withReportRow(sections, reportItem),')
    expect(chart.split('withReportRow(').length - 1).toBe(1)
    // not ALSO as a key of its own: a menu that learned to read that key later would draw the row twice
    expect(hasOwnKey(detail, 'reportItem')).toBe(false)
    expect(hasOwnKey(detail, 'sections')).toBe(true)
  })
  it('the "..." door opens the same menu and says it is the door; the hold and the right click do not', () => {
    const calls = chart.split('\n').filter((l) => /^\s*openMenuAt\(/.test(l)).map((l) => l.trim())
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(calls.filter((l) => l.endsWith('{ door: true })'))).toHaveLength(1)
    const door = objectAfter(chart, 'chartMenuDoorRef.current = (btn) => {')
    expect(door).toMatch(/openMenuAt\([^\n]*, null, \{ door: true \}\)\n/)
  })
  it('the builder runs inside a try, so a failure leaves no row and the menu still opens; never on a Study chart', () => {
    const at = chart.indexOf('chartReportItem(')
    const before = chart.slice(chart.lastIndexOf('let reportItem = null', at), at)
    expect(before).toMatch(/let reportItem = null\n\s*if \(!studyMode\) \{ try \{/)
    expect(chart.slice(at, at + 600)).toMatch(/\} catch \{ reportItem = null \} \}/)
  })
  it('CONTROL the readers find what is there and miss what is not', () => {
    expect(hasOwnKey('{ a, reportItem, b }', 'reportItem')).toBe(true)
    expect(hasOwnKey('{ a, reportItem: x }', 'reportItem')).toBe(true)
    expect(hasOwnKey('{ a, inner: { reportItem, b } }', 'reportItem')).toBe(false)
    expect(hasOwnKey('{ a, call({ reportItem: 1 }), b }', 'reportItem')).toBe(false)
    expect(hasOwnKey('{ a, noreportItem, b }', 'reportItem')).toBe(false)
    expect(hasOwnKey('{ a, reportItems, b }', 'reportItem')).toBe(false)
    expect(braced('x { a: "}", b: { c: 1 } } y', 2)).toBe('{ a: "}", b: { c: 1 } }')
    expect(importsOf("import a from './a'\nexport { b } from \"../b\"\nconst c = () => import('./c')\nimport './d.css'")).toEqual(['./a', '../b', './c', './d.css'])
  })
})

describe('R2 the app-root menu is not edited for this feature', () => {
  it('it knows nothing of the row: the file never names it', () => {
    expect(provider.length).toBeGreaterThan(2000)
    expect(provider).not.toMatch(/reportItem|report-bar|withReportRow/)
  })
  it('it still draws the sections it is sent, with the view group LAST (what the row relies on)', () => {
    expect(provider).toContain("const viewSections = (menu?.sections || []).filter((s) => s.id === 'view')")
    const at = provider.indexOf('const menuSections = [')
    expect(at).toBeGreaterThan(-1)
    const list = provider.slice(at, provider.indexOf('\n  ]', at))
    const rows = list.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'))
    expect(rows.at(-1)).toBe('...viewSections,')
  })
  it('imports nothing of the feature: no words, no builder, no Help file', () => {
    const named = importsOf(provider)
    expect(named.length).toBeGreaterThan(3)
    expect(named.filter((s) => /barReport|barWords|components\/help|feedbackDoor/.test(s))).toEqual([])
    expect(provider).not.toMatch(/Report this/)
  })
})

describe('R3 the two /charts menus take the row and draw it', () => {
  for (const [name, text] of [['ChartWidget.jsx', widget], ['GridChartCell.jsx', cell]]) {
    it(name, () => {
      expect(text).toContain('reportItem: p.reportItem || null,')
      expect(text.split('data-menu-id="report-bar"').length - 1).toBe(1)
      expect(text).toMatch(/\{ctxMenu\.reportItem && \(/)
      expect(text).toContain('{ctxMenu.reportItem.label}')
      // the menu closes first, then the row acts (the panel opens over a closed menu)
      expect(text).toMatch(/const it = ctxMenu\.reportItem; closeCtx\(\); it\.onSelect\(\)|const it = ctxMenu\.reportItem; setCtxMenu\(null\); it\.onSelect\(\)/)
      expect(importsOf(text).filter((s) => /barReport|barWords|components\/help/.test(s))).toEqual([])
    })
  }
})

describe('R4 the label has one home', () => {
  const WORDS = ['Report', 'this', 'bar'].join(' ')
  const CODE = /\.(jsx?|tsx?|mjs|cjs|css|json|html|md)$/
  const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/
  const walk = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '__tests__' || name === '__fixtures__' || name === '__snapshots__') continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full, out)
      else if (CODE.test(name) && !TEST.test(name)) out.push(full)
    }
    return out
  }
  it('the words are written in exactly one non-test file under app/src: lib/barWords.js', () => {
    const files = walk(SRC)
    expect(files.length, 'NON-VACUITY: the walk found the app').toBeGreaterThan(1500)
    const holders = files.filter((f) => readFileSync(f, 'utf8').includes(WORDS)).map((f) => posix(relative(SRC, f)))
    expect(holders).toEqual(['lib/barWords.js'])
  })
})

describe('R5 the touch scrub hook is not part of this', () => {
  it('names no part of the feature (the held bar is remembered by StockChart, from the crosshair it already follows)', () => {
    const scrub = read('components/chart/useTouchScrub.js')
    expect(scrub.length).toBeGreaterThan(3000)
    expect(scrub).not.toMatch(/reportItem|barReport|barWords|openReport|feedbackDoor|lastPointed|Report this/)
    expect(importsOf(scrub)).toEqual(['react', '../mobile/haptics'])
  })
})

describe('R6 the builder is light: the door, the bar clock and the words', () => {
  it('chart/barReport.js imports only those three', () => {
    expect(importsOf(read('components/chart/barReport.js')).sort()).toEqual(['../../lib/barWords', '../feedbackDoor', './barTime'])
  })
  it('lib/barWords.js imports nothing', () => {
    expect(importsOf(read('lib/barWords.js'))).toEqual([])
  })
})
