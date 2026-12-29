// "Saved to Notebook" stood in a small amber box in bold 10px letters, the look of a warning, and on a widget in a light theme its words
// were the dark widget's white on the page's white (2026-12-29). It wears the house's quiet look, ground and words from one set of names.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it("the small message is quiet, and its words come from the same set as its ground", () => {
  const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/journal-2-0/lib/useJournalToast.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  expect(css).toMatch(/background: var\(--set-raised\);/)
  expect(css).toMatch(/color: var\(--set-(bright|text)\);/)
  expect(css).toMatch(/border: 1px solid var\(--set-edge\);/)
  expect(css).not.toMatch(/--(set-warn|ut-gold|text|bg)[a-z-]*\)|letter-spacing|text-transform|font-weight: [6-9]00/)
})
