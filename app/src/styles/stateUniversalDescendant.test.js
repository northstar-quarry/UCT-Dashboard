// ⛔ NO STATE PSEUDO-CLASS WITH A UNIVERSAL DESCENDANT (`X:hover svg *`, `X:hover > *`, ...), ANYWHERE IN THE APP.
//
// Measured 2026-11-29 (cloud rig trace 46270895146, zoomed-out m1 arrows, with Chromium's invalidation tracking): every
// flip restyled 1,428 + 624 elements. The cause was ONE rule in ChartSettingsModal.module.css,
// `.side .sideFoot .tplBtn:hover svg * { … }`. Blink keeps ONE invalidation set per pseudo-class for the WHOLE
// document, the union of every `:hover` rule's descendant part, and a universal `*` there makes it
// "allDescendantsMightBeInvalid": from then on EVERY element whose :hover state changes restyles its whole subtree.
// A flip moves :hover from one chart's wrapper to the other's (the pointer sits on the chart), so both charts' DOM
// restyled on each press; every mouse move across the app paid the same. Counted in Chromium (the same 1,000-element
// page): 2 elements restyled per hover change without the rule, 2,002 with it, 2 again with the `*` replaced by an
// explicit list (`svg :is(path, line, …)`).
//
// A type or class in that position is fine (it is a scoped feature); only a bare `*` compound poisons the set. The
// same holds for every state pseudo-class Blink tracks this way (:hover, :active, :focus, :focus-within,
// :focus-visible, :checked, :disabled, :enabled, :target, :placeholder-shown).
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

const STATE = String.raw`:(?:hover|active|focus|focus-within|focus-visible|checked|disabled|enabled|target|placeholder-shown)\b`

/** The selectors of a stylesheet that put a bare `*` compound anywhere after a state pseudo-class. */
export function universalAfterState(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const bad = []
  // every selector list: the text before a `{` back to the previous `}` / `{` / `;`
  const re = /([^{};]+)\{/g
  let m
  while ((m = re.exec(text))) {
    for (const sel of m[1].split(',')) {
      const s = sel.trim()
      if (!s || s.startsWith('@')) continue
      const at = s.search(new RegExp(STATE))
      if (at < 0) continue
      const rest = s.slice(at)
      // a combinator (space, >, +, ~) followed by a compound that is `*` alone, or `*` with only pseudo-classes or a
      // pseudo-element after it (`*`, `*::before`, `*:not(.x)` still matches every element)
      if (new RegExp(String.raw`(?:\s|>|\+|~)\s*\*(?![\w.#\[])`).test(rest)) bad.push(s)
    }
  }
  return bad
}

test('the check sees the rule that restyled every chart on each flip, and passes its fix', () => {
  expect(universalAfterState('.side .sideFoot .tplBtn:hover svg * { stroke: currentColor }')).toHaveLength(1)
  expect(universalAfterState('.a:hover > * { x: 1 }\n.b:focus-visible ~ *::after { y: 2 }')).toHaveLength(2)
  expect(universalAfterState('.side .sideFoot .tplBtn:hover svg :is(path, line) { stroke: currentColor }')).toEqual([])
  expect(universalAfterState('.wrap:hover .badge { opacity: 1 }\n.row:hover td { color: red }\n* { box-sizing: border-box }')).toEqual([])
  expect(universalAfterState('/* .x:hover * */ .y { z: 1 }')).toEqual([])
})

test('no stylesheet in the app has a state pseudo-class followed by a universal descendant', () => {
  const found = []
  for (const f of cssFiles(ROOT)) {
    for (const s of universalAfterState(fs.readFileSync(f, 'utf8'))) found.push(`${path.relative(ROOT, f)}: ${s}`)
  }
  expect(found, 'each of these makes every :hover (or :focus...) change restyle its whole subtree').toEqual([])
})
