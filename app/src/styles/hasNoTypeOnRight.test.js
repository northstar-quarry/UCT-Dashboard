// ⛔ NO TYPE SELECTOR TO THE RIGHT OF A `:has()` (`X:has(.a) .icon svg`), ANYWHERE IN THE APP.
//
// Measured 2026-11-29 (cloud rig trace 46277921028, COV-def-d30-typed, Chromium's invalidation tracking): typed presses
// paid single style recalcs of 136-226 ms, "Invalidation set matched tagName svg" x864-994. Blink keeps ONE invalidation
// set for `:has()` per document: the union of the right-hand parts of every `:has()` rule. Its list read
// `classes: [...], tagNames: ['svg']`, the `svg` from ONE rule (ContextPopover's
// `.menu.signature:not(:has([data-legend-head="readout"])) .icon svg`). From then on, whenever ANY `:has()` subject was
// invalidated (there: Layout's `.shell:has(nav:hover)`, re-checked on DOM changes under the shell), every svg below it
// restyled. A class in that position is scoped (only elements with the class); a type is every element of that type.
// Same family as styles/stateUniversalDescendant.test.js (the `:hover` set).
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

// split a selector list on top-level commas
function splitList(s) {
  const out = []; let depth = 0, cur = ''
  for (const c of s) {
    if (c === '(') depth++
    else if (c === ')') depth--
    if (c === ',' && depth === 0) { out.push(cur); cur = '' } else cur += c
  }
  out.push(cur)
  return out
}

/** The selectors of a stylesheet that name a type (an element name) anywhere after a `:has(...)`. */
export function typeAfterHas(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const bad = []
  const re = /([^{};]+)\{/g
  let m
  while ((m = re.exec(text))) {
    if (/^\s*@/.test(m[1])) continue
    for (const sel of splitList(m[1])) {
      const at = sel.lastIndexOf(':has(')
      if (at < 0) continue
      let depth = 0, j = at + 5
      for (; j < sel.length; j++) {
        if (sel[j] === '(') depth++
        else if (sel[j] === ')') { if (depth === 0) break; depth-- }
      }
      // the part after the last :has(...), with every functional pseudo's argument removed (a `:not(svg)` adds nothing)
      let rest = sel.slice(j + 1)
      for (let k = 0; k < 4; k++) rest = rest.replace(/:[\w-]+\([^()]*\)/g, '')
      rest = rest.replace(/\[[^\]]*\]/g, '')
      if (/(^|[\s>+~])[a-zA-Z][\w-]*/.test(rest.replace(/::?[\w-]+/g, ''))) bad.push(sel.trim())
    }
  }
  return bad
}

// ⛔ (2026-12-02) AND NO FEATURE-LESS COMPOUND THERE EITHER (`X:has(.a) .icon > *`, `X:has(.a) > :hover`).
// A compound with no class, id or attribute (a `*`, only pseudos) cannot be scoped at all, so Blink marks the shared
// `:has()` set "invalidates subtree": every `:has()` re-check anywhere then restyles its anchor's WHOLE subtree. (A
// `:not(.b)` is scoped by the class inside it: measured below, so it passes.) Pan trace (rig run 46967344880,
// invalidation tracking): 109 of 146 style recalcs were 4,632 elements, ~95 ms each at 4x, "Invalidation set invalidates subtree" on the app shell, the set from ContextPopover's
// `.menu.signature:not(:has(...)) .icon > *` (the fix for the `svg` above, which made it worse). Local repro on the
// built CSS (headless Chromium, one node inserted in the shell): 6,510 elements as built; 1,319 with ContextPopover's `*`
// scoped (only elements carrying a class of the set); still 6,510 with ONLY NoteEditorPage's `> :not(.phoneIconLabel)`
// scoped, so that one was never the cause; 17 with the shell's `:has()` gone as well.
/** The selectors of a stylesheet with a compound after a `:has(...)` (past a combinator) that has no class, id or attribute
 *  (a `:not()`, `:is()` or `:where()` lends it the ones inside it). */
export function featurelessAfterHas(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const bad = []
  const re = /([^{};]+)\{/g
  let m
  while ((m = re.exec(text))) {
    if (/^\s*@/.test(m[1])) continue
    for (const sel of splitList(m[1])) {
      const at = sel.lastIndexOf(':has(')
      if (at < 0) continue
      let depth = 0, j = at + 5
      for (; j < sel.length; j++) {
        if (sel[j] === '(') depth++
        else if (sel[j] === ')') { if (depth === 0) break; depth-- }
      }
      // what follows the :has(...): first the rest of its own compound (the anchor's: ignored), then compounds after combinators
      let rest = sel.slice(j + 1).replace(/^\)+/, '')
      for (let k = 0; k < 4; k++) rest = rest.replace(/:has\([^()]*\)/g, ':neg').replace(/:(?:not|is|where)\(([^()]*)\)/g, (_, a) => a.replace(/[\s>+~,]+/g, ''))
      const parts = rest.split(/\s*[>+~]\s*|\s+/)
      for (const c of parts.slice(1)) {
        if (!c.trim()) continue
        if (!/[.#[]/.test(c)) { bad.push(sel.trim()); break }
      }
    }
  }
  return bad
}

test('the feature-less detector finds `*` and a pseudo-only compound after :has(), and passes scoped ones (control)', () => {
  expect(featurelessAfterHas('.menu:not(:has([data-x])) .icon > * { a: 1 }')).toHaveLength(1)
  expect(featurelessAfterHas('.btn:has(> .lbl) > :not(*) { a: 1 }')).toHaveLength(1)
  expect(featurelessAfterHas('.btn:has(> .lbl) > :not(.lbl) { a: 1 }')).toHaveLength(0)  // measured: scoped by `.lbl`
  expect(featurelessAfterHas('.btn:has(> .lbl) > :is(.a, .b) { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('.x:has(.y) ~ :hover { a: 1 }')).toHaveLength(1)
  expect(featurelessAfterHas('.menu.sig .icon > * { a: 1 }')).toHaveLength(0)            // no :has(): not this rail's business
  expect(featurelessAfterHas('.uctHeader:has(> .uctSlot:not(:empty)) .uctTitle { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('.row:has(input:checked):hover { a: 1 }')).toHaveLength(0)   // the anchor's own compound
  expect(featurelessAfterHas('.x:has(.y)::after { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('.bar:has(> .brand) ~ .toolbar { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('.a:has(.b) [data-x] { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('.menu.signature:not(:has([data-x])) .item:hover:not(:disabled) { a: 1 }')).toHaveLength(0)
  expect(featurelessAfterHas('/* .a:has(.b) > * */ .c { a: 1 }')).toHaveLength(0)
})

test('no rule in app CSS puts a feature-less compound to the right of a :has()', () => {
  const found = []
  for (const file of cssFiles(ROOT)) {
    for (const sel of featurelessAfterHas(fs.readFileSync(file, 'utf8'))) found.push(`${path.relative(ROOT, file).split(path.sep).join('/')}: ${sel}`)
  }
  expect(found).toEqual([])
})

test('the detector finds a type after :has() and passes classes, pseudos and negations (control)', () => {
  expect(typeAfterHas('.menu:not(:has([data-x])) .icon svg { a: 1 }')).toHaveLength(1)
  expect(typeAfterHas('.btn:has(> .lbl) > svg { a: 1 }')).toHaveLength(1)
  expect(typeAfterHas('.row:has(.a) span.x { a: 1 }')).toHaveLength(1)
  expect(typeAfterHas('.menu:not(:has([data-x])) .icon > * { a: 1 }')).toHaveLength(0)
  expect(typeAfterHas('.btn:has(> .lbl) > :not(.lbl) { a: 1 }')).toHaveLength(0)
  expect(typeAfterHas('.row:has(input:checked):hover { a: 1 }')).toHaveLength(0)
  expect(typeAfterHas('.uctHeader:has(> .uctSlot:not(:empty)) .uctTitle { a: 1 }')).toHaveLength(0)
  expect(typeAfterHas('.x:has(.y)::after { a: 1 }')).toHaveLength(0)
  expect(typeAfterHas('/* .a:has(.b) svg */ .c { a: 1 }')).toHaveLength(0)
})

test('no rule in app CSS names a type to the right of a :has()', () => {
  const found = []
  for (const file of cssFiles(ROOT)) {
    for (const sel of typeAfterHas(fs.readFileSync(file, 'utf8'))) found.push(`${path.relative(ROOT, file).split(path.sep).join('/')}: ${sel}`)
  }
  expect(found).toEqual([])
})
