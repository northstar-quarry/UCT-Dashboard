// ⚡ (2026-11-30, the smoothness sweep) no overlay rendered over the /charts board uses a backdrop blur.
// A backdrop-filter over the live board is re-filtered on every chart tick: with the symbol search open every
// frame took ~65 ms (run 46466983195), its keystrokes' INP 150-340 ms with the main thread idle. Overlays use a
// solid translucent scrim instead.
//   N1 every CSS module and component under components/chart and pages/charts, and the app-wide overlays that open
//      over the board, declare no backdrop-filter outside the named exceptions below
//   N2 each exception still exists (an exception that matches nothing is a stale gate)
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIRS = ['components/chart', 'pages/charts']
const FILES = [
  'components/StockChart.module.css',
  'components/CommandPalette.module.css',
  'components/TickerPopup.module.css',
  'components/voice/AgentPicker.module.css',
  'components/voice/VisionAttachButton.module.css',
  'components/intro/IntroAnimation.module.css',
]
// file -> selectors allowed a backdrop-filter, each with its reason
const EXCEPT = {
  // the pane chrome (always shown, small regions): the legend washes are owner-tuned for legibility over candles
  // (see `.studyStack`'s comment); measured separately before any change
  'components/StockChart.module.css': ['.rangeBar', '.paneLegend,\n.volLegend', '.toPresentBtn', '.barInfo', '.studyStack', '.scaleToggle'],
  // the phone layout's glass bars (not over the desktop board). MobileDrawBar's `.bar` left 2026-12-19: it is solid now (D14).
  'pages/charts/mobile/MobileCharts.module.css': ['.toolbar'],
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(SRC, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) walk(rel, out)
    else if (/\.(css|jsx|js)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(rel)
  }
  return out
}

/** [{ file, selector }] of every backdrop blur declared (comments stripped; `none` is no blur). */
function blursIn(rel) {
  const raw = fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')
  const text = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  const found = []
  if (rel.endsWith('.css')) {
    const re = /(?:^|[;{\s])(?:-webkit-)?backdrop-filter\s*:\s*([^;}]+)/g
    let m
    while ((m = re.exec(text))) {
      if (/^\s*none\s*$/.test(m[1])) continue
      const open = text.lastIndexOf('{', m.index)
      const prevClose = Math.max(text.lastIndexOf('}', open), text.lastIndexOf(';', open))
      // the selector: the text between the previous rule's end and this block's `{`
      const sel = text.slice(text.lastIndexOf('}', open) + 1, open).trim()
      found.push({ file: rel, selector: sel, at: prevClose })
    }
  } else {
    const re = /(?:WebkitBackdropFilter|backdropFilter)\s*:\s*(['"`])([^'"`]*)\1/g
    let m
    while ((m = re.exec(text))) if (m[2].trim() !== 'none') found.push({ file: rel, selector: '(inline style)' })
  }
  return found
}

const ALL = [...DIRS.flatMap((d) => walk(d)), ...FILES]

describe('no backdrop blur over the /charts board', () => {
  it('N1 only the named exceptions declare a backdrop-filter', () => {
    const bad = []
    for (const rel of ALL) for (const b of blursIn(rel)) {
      if (!(EXCEPT[rel] || []).includes(b.selector)) bad.push(`${b.file} ${b.selector}`)
    }
    expect(ALL.length, 'NON-VACUITY: files scanned').toBeGreaterThan(50)
    expect(bad).toEqual([])
  })

  it('N2 every exception still declares one (no stale gate)', () => {
    for (const [rel, sels] of Object.entries(EXCEPT)) {
      const have = new Set(blursIn(rel).map((b) => b.selector))
      for (const s of sels) expect(have.has(s), `${rel} ${s}`).toBe(true)
    }
  })
})
