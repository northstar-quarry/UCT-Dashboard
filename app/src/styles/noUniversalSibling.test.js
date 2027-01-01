// ⛔ NO SIBLING RULE THAT STARTS AT "ANY ELEMENT" AND ENDS AT "ANY ELEMENT" (`.card > * + *`, `.head h2 + *`), ANYWHERE IN THE APP.
//
// Measured 2027-01-01 (Charts page, eight linked charts, the first click after a page load, with Chromium's invalidation
// tracking): every step that prepares a hidden chart restyled 6,470 elements, the WHOLE document, for 25 to 68 ms. Three
// or four of eight charts were ready at the click, which then took 100 to 265 ms. The record names the cause: three
// children of <body> (portals that React takes away) were removed, and three rules made that a restyle of everything:
//   ChartSettingsIndicators `.card > * + *`, ChartIqSwitches `.card > * + *`, PeriodSortPanel `.cfgBody > * + *`.
//
// WHY. When a node is added or removed, Blink asks which rules look at its siblings. It finds them by what stands on the
// LEFT of the `+` or `~`: a class, an id, an attribute. Where nothing of that kind stands there (`*`, `h2`), the rule
// goes into ONE set for the whole document, which is asked for EVERY node, wherever it is. With a bare `*` on the right
// that set says "everything below may change", and the parent of the node restyles its whole subtree. For a menu, a
// tooltip or a dialog that is a child of <body>, the parent is the page. Where `.card` stands does not matter: the sheet
// only has to be loaded. Counted in Chromium 159 on a page of 5,000 elements, one removed child of <body>:
// 5,007 restyled with `.card > * + *`, 1 without it, 1 with the form below.
//
// INSTEAD: `.card > :where(:not(:first-child))`. The same elements ("every child but the first"), and the same weight
// (`:where` adds none, as `*`). For one known neighbour: a class on it, or the margin on the other one.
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

/** `text` cut at each of `marks` that stands outside every bracket. */
function cut(text, marks) {
  const out = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (!depth && marks.includes(c)) { out.push(text.slice(from, i)); from = i + 1 }
  }
  out.push(text.slice(from))
  return out
}

/** A selector as [compound, combinator, compound, ...], the combinators ' ', '>', '+', '~'. */
function parts(sel) {
  const out = []
  let depth = 0
  let word = ''
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    if (!depth && /[\s>+~]/.test(c)) {
      let sign = ' '
      for (; i < sel.length && /[\s>+~]/.test(sel[i]); i++) if (/[>+~]/.test(sel[i])) sign = sel[i]
      i--
      if (word) out.push(word)
      word = ''
      out.push(sign)
    } else word += c
  }
  if (word) out.push(word)
  return out
}

const inBrackets = (compound) => [...compound.matchAll(/:(?:is|where|not|has|global|local)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)].map((m) => m[1])
// what Blink can look a compound up by. What stands inside :is(), :where(), :not() and CSS modules' :global() counts too.
const named = (compound) => /[.#[]/.test(compound)
// ... and for the element at the end its tag as well
const narrowed = (compound) => {
  const own = compound.replace(/::?[\w-]+(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?/g, '')
  return named(compound) || /^[a-z]/i.test(own) || inBrackets(compound).some((list) => cut(list, ',').some((s) => /(?:^|[\s>+~])[a-z]/i.test(s)))
}

/** The selectors of a stylesheet that restyle a whole parent whenever any node is added or removed. */
export function universalSiblings(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const bad = []
  for (const m of text.matchAll(/([^{};]+)\{/g)) {
    if (m[1].trim().startsWith('@')) continue
    for (const whole of cut(m[1], ',')) {
      // the selector itself, and each one that stands in its brackets
      const all = [whole.trim()]
      for (const s of all) for (const list of inBrackets(s)) all.push(...cut(list, ',').map((x) => x.trim()))
      const hit = all.some((s) => {
        const p = parts(s)
        for (let i = 1; i < p.length - 1; i++) {
          if ((p[i] === '+' || p[i] === '~') && !named(p[i - 1] || '') && !narrowed(p[p.length - 1])) return true
        }
        return false
      })
      if (hit) bad.push(whole.trim().replace(/\s+/g, ' '))
    }
  }
  return bad
}

test('the check sees the rules that restyled the whole page, and passes their new form', () => {
  expect(universalSiblings('.card > * + * { border-top: 1px solid red }')).toEqual(['.card > * + *'])
  expect(universalSiblings('.head h2 + * { margin-left: auto }')).toHaveLength(1)
  expect(universalSiblings('.note > * + *::before { content: "x" }\n.a ~ .b, .list > * ~ * { y: 2 }')).toEqual(['.note > * + *::before', '.list > * ~ *'])
  expect(universalSiblings('@media (max-width: 9px) { .box [class*="legend"] > * + * { display: none } }')).toHaveLength(1)
  expect(universalSiblings('.x :is(h2 + *, .y) { z: 1 }')).toHaveLength(1)
  expect(universalSiblings('.card > * + :not(:last-child) { z: 1 }')).toHaveLength(1)
  for (const fine of [
    '.card > :where(:not(:first-child)) { border-top: 1px solid red }',
    '.note > :where(:not(:first-child))::before { content: "x" }',
    '.row + * { x: 1 }', '.row ~ .row { x: 1 }', '.row:hover + * { x: 1 }', '[data-open] + * { x: 1 }',
    '.list li + li { x: 1 }', '.found dl + :is(div, p) { x: 1 }', '.head h2 + .more { x: 1 }',
    'input:checked + .track { x: 1 }', '.a { width: calc(100% + 2px) }', '/* .card > * + * */ .y { z: 1 }',
  ]) expect(universalSiblings(fine), fine).toEqual([])
})

test('no stylesheet in the app has a sibling rule from any element to any element', () => {
  const found = []
  const files = cssFiles(ROOT)
  for (const f of files) {
    for (const s of universalSiblings(fs.readFileSync(f, 'utf8'))) found.push(`${path.relative(ROOT, f)}: ${s}`)
  }
  expect(files.length, 'the sheets of the app were read').toBeGreaterThan(200)
  expect(found, 'write `> :where(:not(:first-child))` instead: each of these restyles the whole page whenever a menu, tooltip or dialog goes').toEqual([])
})
