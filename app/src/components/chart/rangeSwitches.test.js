// app/src/components/chart/rangeSwitches.test.js
//
// (2026-12-29) What each range / Origin switch says with no word from the browser, with '0', with '1', and with no storage at all.
// `place` (Origin moves the render window) is the one that is off until it is asked for: see rangeSwitches.js.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rangeOn } from './rangeSwitches'

const KEY = { asked: 'uct.chart.rangeAsked', ahead: 'uct.chart.rangeReadAhead', reads: 'uct.chart.rangeReads',
  wait: 'uct.chart.rangeWait', origin: 'uct.chart.originWait', place: 'uct.chart.originPlace' }
const OFF_UNLESS_ASKED = ['place']

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

describe('the range and Origin switches', () => {
  for (const [name, key] of Object.entries(KEY)) {
    const byDefault = !OFF_UNLESS_ASKED.includes(name)
    it(`${name}: ${byDefault ? 'on unless the browser says 0' : 'off unless the browser says 1'}`, () => {
      localStorage.clear()
      expect(rangeOn(name), 'no word').toBe(byDefault)
      localStorage.setItem(key, '0')
      expect(rangeOn(name), "'0'").toBe(false)
      localStorage.setItem(key, '1')
      expect(rangeOn(name), "'1'").toBe(true)
      localStorage.setItem(key, 'yes')
      expect(rangeOn(name), 'another word').toBe(byDefault)
    })
    it(`${name}: a browser with no storage, or one that refuses it, is a browser that said nothing`, () => {
      vi.stubGlobal('localStorage', undefined)
      expect(rangeOn(name), 'no storage').toBe(byDefault)
      vi.stubGlobal('localStorage', { getItem: () => { throw new Error('refused') } })
      expect(rangeOn(name), 'refused').toBe(byDefault)
    })
  }
})
