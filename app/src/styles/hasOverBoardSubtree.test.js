// ⛔ NO `:has()` WHOSE SUBJECT IS A BOARD-SCALE CONTAINER (a grid item, a widget, a chart pane, its header, the app
// shell). Name the state with a class or attribute the component sets instead.
//
// Measured 2026-11-29 (cloud rig trace 46274393172, COV-def-dd-typed with Chromium's invalidation tracking): a typed
// press paid a 246 ms forced style recalc (504 elements), and 13-28 ms on every other press. Three of the rules in
// play were `:has()` over a whole widget: `.react-grid-item:has(.widgetUct) .rzCorner`, `.widget:has(.chartWidget) >
// .widgetHeader` and `.chartHeaderTop:has(> .tfBar)`. For a `:has()` the browser has to re-check the SUBJECT whenever
// something inside it that could match the argument changes, and a grid item's subtree is a whole chart (hundreds of
// svg and canvas nodes, re-rendered on every switch). WidgetHost now marks its grid item (`data-uct-frame`,
// `data-uct-merged`) and sets `.widgetHasChart`; ChartIdentityRow sets `.chartHeaderTopOneRow`.
//
// A `:has()` on a small subject (a settings row, a menu, a header slot) is fine and is not listed here. Every other
// `:has()` in app CSS is counted per file below, so a new one is a deliberate edit to this list, with its reason.
import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from 'vitest'

const ROOT = path.resolve(globalThis.process.cwd(), 'src')

function cssFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      out.push(...cssFiles(full))
    } else if (entry.name.endsWith('.css')) out.push(full)
  }
  return out
}

// a subject compound naming one of these is board-scale: its subtree holds a whole chart or the whole app
const BOARD_SCALE = /(?:react-grid-item|\.widget(?![\w-])|\.widgetUct\b|\.widgetMerged\b|\.widgetIntegrated\b|\.chartWidget\b|\.chartHeaderTop\b|\.workspaceBody\w*|\.shell\b|:root\b|^\s*(?:html|body)\b)/

/** Every `:has(` of a stylesheet, with the compound it is attached to (its subject). */
export function hasSubjects(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  const re = /:has\(/g
  let m
  while ((m = re.exec(text))) {
    // the subject: back from `:has(` to the previous combinator, selector-list comma or block boundary
    let i = m.index
    let depth = 0
    while (i > 0) {
      const c = text[i - 1]
      if (c === ')') depth++
      else if (c === '(') { if (depth === 0) break; depth-- }
      else if (depth === 0 && /[\s>+~,{};]/.test(c)) break
      i--
    }
    out.push(text.slice(i, m.index))
  }
  return out
}

export function boardScaleHas(css) {
  return hasSubjects(css).filter((s) => BOARD_SCALE.test(s))
}

// Board-scale subjects kept on purpose, each with its reason. (Empty: add one only with a measurement.)
const BOARD_SCALE_ALLOWED = {
  // the app shell's nav scrim: the argument is a :hover on the sidebar nav (an element feature, not a subtree
  // mutation inside the board); not on a chart switch's path. Not measured: listed so it is a known exception.
  'components/Layout.module.css': 1,
}

test('the detector finds a board-scale subject and passes a small one (control)', () => {
  expect(boardScaleHas(':global(.react-grid-item):has(.widgetUct) .rzCorner::after { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.widget:has(.chartWidget) > .widgetHeader { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.widgetIntegrated .chartHeaderTop:has(> .tfBar) { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.insRow:has(.insRowPrimary:focus-visible) { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('.uctHeader:has(> .uctSlot:not(:empty)) .uctTitle { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('/* .widget:has(.x) */ .a { x: 1 }')).toHaveLength(0)
})

test('no `:has()` in app CSS is attached to a board-scale container (beyond the listed exceptions)', () => {
  const found = {}
  for (const file of cssFiles(ROOT)) {
    const n = boardScaleHas(fs.readFileSync(file, 'utf8')).length
    if (n) found[path.relative(ROOT, file).split(path.sep).join('/')] = n
  }
  expect(found).toEqual(BOARD_SCALE_ALLOWED)
})
