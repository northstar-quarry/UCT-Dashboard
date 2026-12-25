// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.b4bColourCast.test.js
//
// ─── U-BUILTIN B4b (2026-11-21) — `color(x)` OF A COLOUR IS THAT COLOUR, ON THE CAPTURES THAT NEED IT ─────
//
// bolingger-bands-inside-bar-boxes (committed, MPL) draws every box with `border_color = color(bgColor)`, an
// `input.color`. The runtime lane refused the cast `pine:function`, so its drawing program never built (DRAW-1) and the
// grade read DIVERGE on all three captures: "TradingView holds 51 drawing object(s) at the last bar and our script has
// no drawing program". The reference (`color()`): "The value of the argument after casting to color". Now the program
// builds and every plot still MATCHes.
// ⭐ ENGINE 149 — and so do the boxes, more than the script's max count: which of the oldest TradingView keeps was read
// (`hist-check-269` to `-278`, `-360` to `-394`), so they are drawn, where they were withheld at `objects:count-at-cap`.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import path from 'node:path'

import { loadCapture, gradeCapture } from './harness'
import { setOffListingCurtainEnabled as __e102Curtain } from '../../runtime/runtimeColumns.js'
import { beforeAll as __e102BeforeAll, afterAll as __e102AfterAll } from 'vitest'
// ⛔ (e102, 2026-11-27) the off-listing curtain is OFF in production (`runtimeCurtainOff.rail.test.js`): these rails
// test its machinery, so they turn it on for this file
__e102BeforeAll(() => { __e102Curtain(true) })
__e102AfterAll(() => { __e102Curtain(false) })

const REPO = path.resolve(process.cwd(), '..')
const IDS = ['bolingger-bands-inside-bar-boxes-rddt-1d-2026-11-14', 'bolingger-bands-inside-bar-boxes-rddt-1d-2026-11-17',
  'bolingger-bands-inside-bar-boxes-spy-1d-2026-11-17']
const cap = (id) => loadCapture(path.join(REPO, 'tests/fixtures/vendor/harness', `${id}.json`)).capture

beforeAll(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
})
afterAll(() => { vi.unstubAllEnvs() })

describe('⭐⭐ B4b — bolingger-bands-inside-bar-boxes on the runtime lane: the program draws, and its boxes are TradingView\'s', () => {
  for (const id of IDS) {
    it(id, () => {
      const c = cap(id)
      expect(c.source.text).toMatch(/border_color = color\(bgColor\)/)          // the witness uses the cast
      expect(c.objects.records.boxes.length).toBeGreaterThan(0)                  // and TradingView drew boxes
      const g = gradeCapture(c)
      expect(g.ours && g.ours.ok, JSON.stringify(g.ours && g.ours.refusal)).toBe(true)
      const ob = g.ours.objects
      expect(ob && ob.lane).toBe('runtime')
      expect(ob.drawsObjects).toBe(true)                                         // ⛔ was: no drawing program at all
      expect(ob.withheldGuards || []).toEqual([])                                // was: the boxes, `objects:count-at-cap`
      expect(ob.counts.boxes).toBe(c.objects.counts.boxes)
      expect(g.verdict.objects.verdict, g.verdict.objects.reason).toBe('MATCH')
      for (const p of g.verdict.plots) expect(p.verdict, p.title).toBe('MATCH')
      expect(g.verdict.verdict).toBe('MATCH')
    })
  }
})
