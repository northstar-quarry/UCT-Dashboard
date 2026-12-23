// The palette is an always-mounted chunk on every page (docs/test-data/phone-perf-budgets.json, always_mounted), so what
// it imports statically is paid on every phone page. Its quote cells need only quoteCore's four helpers (quoteCore is in
// the entry already, the ticker hub's); quoteFormat's richer half rides along only if the palette names quoteFormat.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from 'vitest'

const SRC = join(process.cwd(), 'src')
const staticFrom = (src) => [...src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])

test('the palette imports the quote helpers from quoteCore, never quoteFormat', () => {
  const from = staticFrom(readFileSync(join(SRC, 'components/CommandPalette.jsx'), 'utf8'))
  expect(from).toContain('../lib/presentation/quoteCore')
  expect(from.filter((s) => /quoteFormat$/.test(s))).toEqual([])
})
