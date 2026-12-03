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
// (2026-12-02) + the workspace and board family, and the page-scale panes (Dashboard's cockpit, the Notebook's note pane)
const BOARD_SCALE = /(?:react-grid-item|\.widget(?![\w-])|\.widgetUct\b|\.widgetMerged\b|\.widgetIntegrated\b|\.chartWidget\b|\.chartHeaderTop\b|\.workspace\w*|\.board\w*|\.shell\b|\.desktopOnly\b|\.notePane\b|\.mainSplit\b|:root\b|^\s*(?:html|body)\b)/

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

/** Like hasSubjects, but a `:has(` nested in a functional pseudo (`.row:not(:has(+ .row))`) climbs out to the compound
 *  that holds it: that compound is the subject. */
function hasCompounds(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  const re = /:has\(/g
  let m
  while ((m = re.exec(text))) {
    let i = m.index
    let depth = 0
    while (i > 0) {
      const c = text[i - 1]
      if (c === ')') depth++
      else if (c === '(') { if (depth > 0) depth-- }   // at 0: the pseudo that holds this :has(, climb out to its compound
      else if (depth === 0 && /[\s>+~,{};]/.test(c)) break
      i--
    }
    out.push(text.slice(i, m.index))
  }
  return out
}

/** A subject with no class, id, attribute or type (`> :has(~ .x)`, `:global(*):has(+ .x)`, `:hover:has(...)`): the rule
 *  sits in the universal bucket, so its `:has()` is tested against EVERY element of the document on every restyle, and
 *  sibling inserts anywhere re-check it. (2026-12-02: ChartsWorkspace's `.workspaceHeader[...] > :has(~ .tbSpacer)` and
 *  ColumnsMenu's `:global(*):has(+ .root)`; the local repro's insert cost fell 17 -> 1 element with both gone.) */
export function untypedHas(css) {
  return hasCompounds(css).filter((s) => {
    let t = s.replace(/:global\(([^()]*)\)/g, '$1')
    for (let k = 0; k < 4; k++) t = t.replace(/:[\w-]+\([^()]*\)/g, '')
    t = t.replace(/::?[\w-]+/g, '').replace(/\*/g, '')
    return !/[.#[]|^[a-zA-Z]/.test(t.trim())
  })
}

// Board-scale subjects kept on purpose, each with its reason. (Empty: add one only with a measurement.)
// ⚰️ `components/Layout.module.css: 1` (the shell's nav scrim) was listed here as "not measured" until 2026-12-02. Measured
// (rig run 46967344880's pan trace): a text node replaced ANYWHERE in the app re-checked the shell's `:has()`, and each
// re-check restyled 4,632 elements (~95 ms at 4x), 109 times in one pan. Whatever the argument, the SUBJECT decides the cost.
const BOARD_SCALE_ALLOWED = {
  // Dashboard's cockpit: `--zone-b: 0px` when TheWeek renders nothing (`.zoneB:empty`), a decision the child makes, so a
  // class would need it lifted. Not on the board's path, and since 2026-12-02 the shared `:has()` set has no subtree-wide
  // part, so a re-check restyles the cockpit and the classes of the set, not every element. Listed so it stays a choice.
  'pages/Dashboard.module.css': 1,
  // the Notebook's note pane: the focus ring for the visually hidden landmark (`[data-note-landmark]:focus-visible`), a
  // state CSS reads and JS cannot (`:focus-visible` heuristics). Same reasoning; the editor's own doc already measured it
  // (~131 elements per insert, NoteEditorPage.jsx, before the shared set lost its subtree-wide part).
  'pages/journal-2-0/tabs/NotebookTab.module.css': 1,
}

test('the detector finds a board-scale subject and passes a small one (control)', () => {
  expect(boardScaleHas(':global(.react-grid-item):has(.widgetUct) .rzCorner::after { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.widget:has(.chartWidget) > .widgetHeader { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.widgetIntegrated .chartHeaderTop:has(> .tfBar) { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('.insRow:has(.insRowPrimary:focus-visible) { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('.uctHeader:has(> .uctSlot:not(:empty)) .uctTitle { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('/* .widget:has(.x) */ .a { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('.shell:has(nav[data-testid="nav-sidebar"]:hover) .navScrim { x: 1 }')).toHaveLength(1)
  expect(boardScaleHas('nav[data-testid="nav-sidebar"]:hover ~ .navScrim { x: 1 }')).toHaveLength(0)
  expect(boardScaleHas('.workspaceHeader:has(.x) { x: 1 }')).toHaveLength(1)
})

test('the untyped-subject detector finds a universal or pseudo-only subject and passes a typed one (control)', () => {
  expect(untypedHas('.workspaceHeader[data-layouts-pending] > :has(~ .tbSpacer) { x: 1 }')).toHaveLength(1)
  expect(untypedHas(':global(*):has(+ .root) { x: 1 }')).toHaveLength(1)
  expect(untypedHas('.a > *:hover:has(.b) { x: 1 }')).toHaveLength(1)
  expect(untypedHas('.insRow:has(.insRowPrimary:focus-visible) { x: 1 }')).toHaveLength(0)
  expect(untypedHas(':global([data-guide="chart.chipMenu"]):has(.legCard) { x: 1 }')).toHaveLength(0)
  expect(untypedHas('.rows > [data-note-row]:has(:focus-visible) { x: 1 }')).toHaveLength(0)
  expect(untypedHas('.widgetIntegrated .symbolSlot span:has(> [data-testid=sym-label]) { x: 1 }')).toHaveLength(0)
  expect(untypedHas('.panel .row:not(:has(+ .row)) { x: 1 }')).toHaveLength(0)
  expect(untypedHas('/* > :has(~ .x) */ .a { x: 1 }')).toHaveLength(0)
})

test('no `:has()` in app CSS has an untyped subject', () => {
  const found = []
  for (const file of cssFiles(ROOT)) {
    for (const s of untypedHas(fs.readFileSync(file, 'utf8'))) found.push(`${path.relative(ROOT, file).split(path.sep).join('/')}: ${s.trim() || '(nothing)'}:has(`)
  }
  expect(found).toEqual([])
})

test('no `:has()` in app CSS is attached to a board-scale container (beyond the listed exceptions)', () => {
  const found = {}
  for (const file of cssFiles(ROOT)) {
    const n = boardScaleHas(fs.readFileSync(file, 'utf8')).length
    if (n) found[path.relative(ROOT, file).split(path.sep).join('/')] = n
  }
  expect(found).toEqual(BOARD_SCALE_ALLOWED)
})
