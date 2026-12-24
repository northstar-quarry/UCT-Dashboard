// app/src/components/chart/engine/ast/historyReadInRequest.test.js
//
// ⭐⭐⭐ ENGINE 152 — `x[count]` INSIDE A REQUEST, the count changing from bar to bar (`hist-check-444`). A count proved readable is
// read on the requested bars; any other still withholds the line. The cases are hand-written in
// `tests/fixtures/ast/history_read_in_request.json`; the Python twin (`tests/test_pine_history_read_in_request.py`) reads the same file.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { interpret, historyReadMask } from './interpret'

const FIX = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/ast/history_read_in_request.json'), 'utf8'))
const BARS = FIX.days.map((t, i) => ({ t, o: i + 0.5, h: i + 1.5, l: i, c: i + 1, v: 100 }))

describe('a changing look-back inside a request', () => {
  for (const c of FIX.cases) {
    it(c.name, () => {
      const col = interpret(c.tree, BARS, {}, undefined, undefined, { tf: 'D', newestBarIsForming: false, historyFromListing: c.fromListing })
      expect(Array.from(col, (v) => (Number.isFinite(v) ? v : null))).toEqual(c.want)
    })
  }
  // (other masks withhold some of these too: this one answers for the read itself)
  it('the read alone answers for every bar it cannot vouch for', () => {
    const said = Object.fromEntries(FIX.cases.map((c) => {
      const m = historyReadMask(c.tree, BARS, {}, undefined, undefined, { tf: 'D', newestBarIsForming: false, historyFromListing: c.fromListing })
      return [c.name, m === null ? 0 : Array.from(m).filter(Boolean).length]
    }))
    expect(said).toEqual({
      "a count read off the requested bar's number": 0,
      'a count chosen on the requested bar': 0,
      "Pine's na reads the requested bar itself": 0,
      'a sum of two counts': 0,
      'off the listing, what stands before the first requested bar is not known': 9,
      'off the listing, a count that is always nought asks for nothing before': 0,
      'a count nothing proves': 15,
      'a count that could be negative': 15,
      'a fraction': 15,
      'a count past the buffer': 15,
      'a running total of it inside the request': 0,
      'a running total of the request': 0,
      'off the listing, a running total inside the request is never known': 15,
      'a request inside a request': 15,
      'off the listing, a window over the request waits for bars it knows': 11,
      'off the listing, a running total of the request is never known': 15,
    })
  })
})
