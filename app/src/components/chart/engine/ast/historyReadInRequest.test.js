// app/src/components/chart/engine/ast/historyReadInRequest.test.js
//
// ⭐⭐⭐ ENGINE 152 — `x[count]` INSIDE A REQUEST, the count changing from bar to bar (`hist-check-444`). A count proved readable is
// read on the requested bars; any other still withholds the line. The cases are hand-written in
// `tests/fixtures/ast/history_read_in_request.json`; the Python twin (`tests/test_pine_history_read_in_request.py`) reads the same file.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { interpret } from './interpret'

const FIX = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/ast/history_read_in_request.json'), 'utf8'))
const BARS = FIX.days.map((t, i) => ({ t, o: i + 0.5, h: i + 1.5, l: i, c: i + 1, v: 100 }))

describe('a changing look-back inside a request', () => {
  for (const c of FIX.cases) {
    it(c.name, () => {
      const col = interpret(c.tree, BARS, {}, undefined, undefined, { tf: 'D', newestBarIsForming: false, historyFromListing: c.fromListing })
      expect(Array.from(col, (v) => (Number.isFinite(v) ? v : null))).toEqual(c.want)
    })
  }
})
