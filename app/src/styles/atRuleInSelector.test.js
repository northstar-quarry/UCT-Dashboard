// ⛔ AN AT-RULE NEVER SITS INSIDE A SELECTOR LIST (`.a, @container (...) { .b { … } }`). A browser cannot read that
// selector, so it drops the WHOLE block, silently: the build passes and the style is simply never applied. The scan
// board's stock count was meant to leave a widget narrower than 300 px and never did (2026-11-17 to 2026-12-24).
import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from 'vitest'

const ROOT = path.resolve(globalThis.process.cwd(), 'src')

/** Every selector of a stylesheet that holds an at-rule after its start. */
export function atRuleInSelector(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"\n]*"|'[^'\n]*'/g, '""')
  return [...text.matchAll(/([^{};]+)\{/g)].map((m) => m[1].trim()).filter((s) => /@[a-z]/i.test(s.slice(1)))
}

test('the check sees the dropped rule, and passes its fix', () => {
  expect(atRuleInSelector('.a > *, @container (max-width: 300px) { .b { display: none; } }')).toHaveLength(1)
  expect(atRuleInSelector('@container (max-width: 300px) { .b { display: none; } }')).toEqual([])
  expect(atRuleInSelector('/* a, @media x { */ .a[href="x, @media"] { x: 1 }\n@media print { .c { y: 2 } }')).toEqual([])
})

test('no stylesheet of the app holds one', () => {
  const files = fs.readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.css'))
  expect(files.length).toBeGreaterThan(300)
  const bad = files.flatMap((f) => atRuleInSelector(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((s) => `${f}: ${s.slice(0, 120)}`))
  expect(bad).toEqual([])
})
