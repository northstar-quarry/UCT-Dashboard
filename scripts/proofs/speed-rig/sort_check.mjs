// scripts/proofs/speed-rig/sort_check.mjs: `node scripts/proofs/speed-rig/sort_check.mjs` (exits 1 on a failure).
// The live-sort verdict (interactions.mjs sortVerdict) on hand-made entries, each rule able to fail (review of #3441).
import { sortVerdict, OPEN_PROBE_JS } from './interactions.mjs'

const T = 1000
const L = (over = {}) => new Map([['A', { at: T - 20, top0: 200, top: 200, same: true, ...over }]])
const row = (dy, over = {}) => ({ list: 'A', dx: 0, dy, dw: 0, dh: 0, rowH: 27, ...over })
const cases = [
  ['a two-row swap in a list that stayed put: SORT', sortVerdict([row(-27), row(27)], L(), T, T - 500), true],
  ['whole-row moves after a reorder while the LIST moved (a block grew above it): a shift', sortVerdict([row(-27), row(27)], L({ top: 227 }), T, T - 500), false],
  ['a re-sort reported as a SUBSET (both sources moved up, diag 46432518190): SORT', sortVerdict([row(-27), row(-137)], L(), T, T - 500), true],
  ['rows moved after a reorder but the list holds other rows now (added / removed): a shift', sortVerdict([row(27), row(27)], L({ same: false }), T, T - 500), false],
  ['a move that is not a whole row: a shift', sortVerdict([row(-20), row(20)], L(), T, T - 500), false],
  ['a sideways move: a shift', sortVerdict([row(-27, { dx: 4 }), row(27)], L(), T, T - 500), false],
  ['no reorder in the 150 ms before: a shift', sortVerdict([row(-27), row(27)], L({ at: T - 400 }), T, T - 500), false],
  ['no quote in the 5 s before: a shift', sortVerdict([row(-27), row(27)], L(), T, T - 9000), false],
  ['a source that is not a row: a shift', sortVerdict([row(-27), row(27, { list: null })], L(), T, T - 500), false],
]
let bad = 0
for (const [name, got, want] of cases) { if (got !== want) { bad++; console.error(`FAIL ${name}: got ${got}, want ${want}`) } }
if (!/const sortVerdict = function sortVerdict|const sortVerdict = sortVerdict|function sortVerdict/.test(OPEN_PROBE_JS)) { bad++; console.error('FAIL the page probe does not carry sortVerdict') }
if (bad) process.exit(1)
console.log(`sort_check: ok (${cases.length} cases)`)
