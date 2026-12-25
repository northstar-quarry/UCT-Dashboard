// ⭐⭐ (2026-12-22, rig sets x / n / c2) THE BROWSER ENGINE READS bar.past OF A NAME BUILT FROM A STRING BY THAT NAME.
// The door's shape check refused `bar.past('c' + i, 1)` as "a value worked out on THIS bar" and now passes it
// (`script_js_conversation.built_series_name`). That is right only while the engine reads the built name as the series
// it names: each of our own programs is run here beside the same program written with literal names, bar for bar
// (`tests/test_door_shape_built_names.py` runs the same file through the server lane).
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import '../../engine/jsLane/install.js'

const here = dirname(fileURLToPath(import.meta.url))
const FIX = JSON.parse(readFileSync(join(here, '../../../../../../tests/fixtures/door_shape_built_names.json'), 'utf8'))
const BARS = Array.from({ length: 140 }, (_, i) => ({
  t: 1700000000 + 86400 * i, o: 100 + (i * 7) % 11, h: 104 + (i * 7) % 11, l: 97 + (i * 5) % 9, c: 101 + (i * 3) % 13,
  v: 1e6 + (i * 37) % 1000,
}))

let Q
beforeAll(async () => { Q = await loadSandbox() })

describe('bar.past of a built series name', () => {
  it('the fixture holds the six pairs', () => { expect(FIX.pairs).toHaveLength(6) })
  FIX.pairs.forEach((pair, n) => {
    it(`pair ${n + 1}: the built name reads the series the literal name does, on every bar`, () => {
      const got = runScript(Q, pair.built, { bars: BARS }).columns
      const want = runScript(Q, pair.literal, { bars: BARS }).columns
      for (const key of ['a', 'b', 'c']) {
        expect(Array.from(got[key])).toEqual(Array.from(want[key]))
        expect(Array.from(got[key]).filter((v) => Number.isFinite(v)).length).toBeGreaterThan(100)
      }
    })
  })
})
