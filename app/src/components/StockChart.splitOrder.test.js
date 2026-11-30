// (review of #3191) THE SPLIT HIDDEN PASS'S CLOSURES NEVER MEET `_applyData` IN ITS TEMPORAL DEAD ZONE. updateChart's split
// block (`if (_splitQ) {`) builds the step / flush closures that apply queued series through `_applyData`; today they run
// only in later tasks, but a synchronous flush would throw a ReferenceError if `_applyData` were declared after the block.
// Pinned by source order: `_applyData`, and everything it reads, is declared before the block.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { it, expect } from 'vitest'

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'StockChart.jsx'), 'utf8')

it('updateChart declares _applyData (and what it reads) above the split block that calls it', () => {
  const block = SRC.indexOf('    if (_splitQ) {')
  expect(block, 'NON-VACUITY: the split block is there').toBeGreaterThan(0)
  for (const decl of ['const _applyData = ', 'const _noop = ', 'const _incr = ', 'const _splitQ = ']) {
    const at = SRC.indexOf(decl)
    expect(at, `${decl} is declared`).toBeGreaterThan(0)
    expect(at, `${decl} must come before the split block`).toBeLessThan(block)
  }
})
