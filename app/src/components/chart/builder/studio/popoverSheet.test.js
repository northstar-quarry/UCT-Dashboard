// ⭐ Design A4: on the touch tier (<= 1024 px) the chip popover is a bottom sheet. jsdom cannot apply media queries,
// so this holds the rule itself. Mutant that must turn this red: drop the fixed bottom placement, or widen the tier.
import { it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

it('the chip popover is a fixed, full-width bottom sheet at <= 1024 px', () => {
  const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'IndicatorStudio.module.css'), 'utf8')
  const blocks = [...css.matchAll(/@media \(max-width: 1024px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1])
  const sheet = blocks.find((b) => /\.popHost \{/.test(b))
  expect(sheet).toBeTruthy()
  const host = /\.popHost \{([^}]*)\}/.exec(sheet)[1]
  expect(host).toMatch(/position: fixed/)
  expect(host).toMatch(/bottom: 0/)
  expect(host).toMatch(/left: 0 !important/)
  expect(/\.popHost \.popover \{([^}]*)\}/.exec(sheet)[1]).toMatch(/width: 100%/)
})
