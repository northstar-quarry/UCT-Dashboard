// ⛔ A MENU THAT OPENS AT THE POINTER IS WHOLE ON THE SCREEN, BY ITS OWN MEASURED SIZE. EVERY ONE.
//
// Owner 12-31: right-clicking a stock in a widget low on the screen opened a menu whose foot was past the bottom
// edge ("that can never happen"). The watchlist row menu was placed at the raw pointer with no check at all; the
// list and title menus beside it were clamped by a guess (`innerHeight - 300`), and so was the multi-chart cell
// (`- 186`). Eight menus had each written their own placement, and the ones nobody had looked at low on a screen
// were the wrong ones. A guess is right until the menu grows a row.
//
// The rule: a file that opens a menu from `clientX / clientY` calls `useKeepOnScreen` on it, or is named below
// with the proof that it measures itself (or hands the menu to a component that does).
//
// What this cannot see: a menu opened at an ELEMENT (a button's rect), and a pointer passed through a helper
// before it reaches the setter. Those are `useKeepOnScreen`'s other callers and `ContextPopover`, which is held
// to the hook here as well.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const SRC = path.resolve(globalThis.process.cwd(), 'src')

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'testing' || entry.name.startsWith('.')) continue
      sourceFiles(full, out)
    } else if (/\.(jsx|js)$/.test(entry.name) && !/\.(test|stories)\./.test(entry.name)) out.push(full)
  }
  return out
}

// CODE, NEVER PROSE: a comment that quotes the shape is not the shape. Strings end at the line they start on, so
// an apostrophe in JSX text cannot swallow the code after it.
export function code(src) {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; out += ' '; continue }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, Math.min(j + 1, src.length)); i = j + 1; continue
    }
    out += c; i++
  }
  return out
}

const OPENS_AT_POINTER = /\bset\w*(?:Menu|Ctx|Popover)\w*\(\s*\{[^}]*?\bclient[XY]\b/
const HOOK = ['useKeep', 'OnScreen('].join('')           // built, so this file never finds itself
const GUESSED_HEIGHT = /Math\.min\(\s*[\w.]*(?:clientY|\by)(?:\s*[+-]\s*\d+)?\s*,\s*(?:\w+\.)?innerHeight\s*-\s*\d{2,}\s*\)/

// Opens at the pointer and does NOT call the hook: each names what keeps it on the screen, and the words that
// prove it are still in the file's code. A file that stops opening a menu at the pointer must leave this list.
const KEPT_ANOTHER_WAY = {
  'components/TickerActions.jsx': ['box.getBoundingClientRect()', 'View.innerHeight', 'ResizeObserver(fit)'],
  'pages/screener/workspace/StockMenu.jsx': ['box.offsetHeight', 'View.innerHeight', 'ResizeObserver(fit)'],
  'components/chart/ChartDrawingOverlay.jsx': ['el?.offsetHeight', 'window.innerHeight - h - M'],
  'pages/charts/widgets/ChartWidget.jsx': ['el.getBoundingClientRect()', 'innerHeight - M - r.height'],
  // handed to ChartContextMenu, which measures itself (held below)
  'pages/journal-2-0/GlobalAddPositionProvider.jsx': ['<ChartContextMenu'],
  'pages/journal-2-0/components/accounts/AccountSelector.jsx': ['<ContextPopover'],
  // these hand the pointer to CaptureMenu, which is a ContextPopover (both held below)
  'pages/charts/widgets/AiSearchWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/BreadthWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/IndexesWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/MarketContextWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/ScannerResults.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/CalendarWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/FundamentalsWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/NewsWidget.jsx': ['<CaptureMenu'],
  'pages/charts/widgets/JournalDoor.jsx': ['<CaptureMenu'],
}

const rel = (full) => path.relative(SRC, full).split(path.sep).join('/')
const FILES = sourceFiles(SRC).map((full) => ({ name: rel(full), text: code(fs.readFileSync(full, 'utf8')) }))
const atPointer = FILES.filter((f) => OPENS_AT_POINTER.test(f.text))

describe('a menu opened at the pointer stays whole on the screen', () => {
  it('the sweep can see one, and does not read comments', () => {
    const real = 'const open = (e) => setRowMenu({ sym, x: e.clientX, y: e.clientY })'
    expect(OPENS_AT_POINTER.test(code(real))).toBe(true)
    expect(OPENS_AT_POINTER.test(code(`// ${real}\n/* ${real} */\nconst a = 1`))).toBe(false)
    expect(code(`${HOOK}ref, open)`).includes(HOOK)).toBe(true)
    expect(code(`// ${HOOK}ref, open)`).includes(HOOK)).toBe(false)
    expect(atPointer.length).toBeGreaterThan(8)          // the app has many; none found means the sweep is blind
  })

  it('every file that opens one keeps it on the screen', () => {
    const loose = atPointer
      .filter((f) => !f.text.includes(HOOK) && !KEPT_ANOTHER_WAY[f.name])
      .map((f) => f.name)
    expect(loose, 'these open a menu at the pointer and nothing keeps it on the screen: call useKeepOnScreen(ref, open) on the menu').toEqual([])
  })

  it('a file kept another way still has what keeps it', () => {
    const broken = []
    for (const [name, proof] of Object.entries(KEPT_ANOTHER_WAY)) {
      const f = FILES.find((x) => x.name === name)
      if (!f) { broken.push(`${name}: gone`); continue }
      if (!OPENS_AT_POINTER.test(f.text)) broken.push(`${name}: no longer opens a menu at the pointer, take it off the list`)
      for (const words of proof) if (!f.text.includes(words)) broken.push(`${name}: lost "${words}"`)
    }
    expect(broken).toEqual([])
  })

  it('the shared menus the others hand over to are held to the hook', () => {
    const text = (name) => FILES.find((f) => f.name === name)?.text || ''
    expect(text('pages/journal-2-0/components/CaptureMenu.jsx')).toContain('<ContextPopover')
    expect(text('components/mobile/ContextPopover.jsx')).toContain(HOOK)
    expect(text('components/chart/ChartContextMenu.jsx')).toContain('window.innerHeight - M - r.height')
  })

  it('no menu is clamped by a guessed height', () => {
    expect(GUESSED_HEIGHT.test('const y = Math.min(e.clientY, window.innerHeight - 300)')).toBe(true)
    expect(GUESSED_HEIGHT.test('y: Math.min(e.clientY + 2, win.innerHeight - 186)')).toBe(true)
    expect(GUESSED_HEIGHT.test('const top = Math.min(y, win.innerHeight - box.offsetHeight - 8)')).toBe(false)
    const guessed = FILES.filter((f) => GUESSED_HEIGHT.test(f.text)).map((f) => f.name)
    expect(guessed, 'a menu is as tall as its rows: measure it (useKeepOnScreen), never assume a height').toEqual([])
  })
})
